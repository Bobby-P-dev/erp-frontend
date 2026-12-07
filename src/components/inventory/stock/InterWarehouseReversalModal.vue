<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { AlertCircle, AlertTriangle, CheckCircle2, Loader2, RefreshCw, RotateCcw } from '@lucide/vue'
import DocumentDetailModal from '../../ui/DocumentDetailModal.vue'
import BaseButton from '../../ui/BaseButton.vue'
import { useAuthStore } from '../../../stores/auth.js'
import {
    getInterWarehouseTransfer,
    getInterWarehouseReceipt,
    reverseInterWarehouseDispatch,
    reverseInterWarehouseReceipt,
} from '../../../services/interWarehouseTransferServices.js'
import {
    IWT_ACTION_KINDS,
    IWT_CROSS_TAB_CHANNEL,
    validateReversalForm,
    inspectIwtPendingSnapshot,
    inspectIwtConfirmedMarker,
    findUnfinalizedIwtConfirmedEntry,
    getIwtProvenConfirmation,
    finalizeConfirmedIwtSnapshot,
    coordinateIwtActionSubmit,
    reconcileIwtPendingSnapshot,
} from '../../../utils/interWarehouseTransfer.js'
import { generateUuidV4 } from '../../../utils/uuid.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    mode: { type: String, required: true }, // 'reverse_receipt' | 'reverse_dispatch'
    companyId: { type: [Number, String], required: true },
    transfer: { type: Object, required: true },
    receipt: { type: Object, default: null },
    returnFocusTo: { type: Object, default: null },
})

const emit = defineEmits(['close', 'confirmed', 'reload-requested'])

const authStore = useAuthStore()
const currentUserId = computed(() =>
    Number(authStore.user?.id ?? authStore.profile?.user_id ?? authStore.profile?.id ?? 0)
)

const isReceiptMode = computed(() => props.mode === 'reverse_receipt')
const actionKind = computed(() =>
    isReceiptMode.value ? IWT_ACTION_KINDS.reverseReceipt : IWT_ACTION_KINDS.reverseDispatch
)
const targetId = computed(() =>
    isReceiptMode.value ? Number(props.receipt?.id || 0) : Number(props.transfer?.id || 0)
)
const transferId = computed(() => Number(props.transfer?.id || 0))
const actionContext = computed(() => ({
    kind: actionKind.value,
    userId: currentUserId.value,
    companyId: Number(props.companyId),
    targetId: targetId.value,
}))

const modalTitle = computed(() =>
    isReceiptMode.value
        ? `Balikkan Penerimaan ${props.receipt?.receipt_number || ''}`.trim()
        : `Balikkan Pengiriman ${props.transfer?.transfer_number || ''}`.trim()
)

const physicalFlowDescription = computed(() => {
    if (isReceiptMode.value) {
        const dest = props.transfer?.destination_location
            ? `${props.transfer.destination_location.code} — ${props.transfer.destination_location.name}`
            : 'Lokasi Tujuan'
        const transit = props.transfer?.transit_location
            ? `${props.transfer.transit_location.code} — ${props.transfer.transit_location.name}`
            : 'Lokasi Transit'
        return `Pembalikan penerimaan memindahkan stok penuh dari Tujuan (${dest}) kembali ke Transit (${transit}) dan memulihkan sisa pengiriman pada transfer induk.`
    }
    const transit = props.transfer?.transit_location
        ? `${props.transfer.transit_location.code} — ${props.transfer.transit_location.name}`
        : 'Lokasi Transit'
    const src = props.transfer?.source_location
        ? `${props.transfer.source_location.code} — ${props.transfer.source_location.name}`
        : 'Lokasi Asal'
    return `Pembalikan pengiriman memindahkan stok penuh dari Transit (${transit}) kembali ke Asal (${src}) dan menutup dokumen transfer menjadi Dibalikkan.`
})

const physicalCheckboxLabel = computed(() =>
    isReceiptMode.value
        ? 'Saya mengonfirmasi kondisi fisik barang di lokasi tujuan masih tersedia dan sesuai untuk dikembalikan ke Transit (Tujuan → Transit).'
        : 'Saya mengonfirmasi barang secara fisik telah kembali ke gudang/lokasi asal dan siap dibalikkan dari Transit (Transit → Asal).'
)

const reason = ref('')
const confirmPhysicalState = ref(false)
const clientRequestId = ref(generateUuidV4())
const loadedConfirmedMarker = ref(null)

const submitting = ref(false)
const reconciling = ref(false)
const pendingSnapshot = ref(null)
const cleanupPendingEvidence = ref(null)
const cleanupPendingData = ref(null)
const fieldErrors = ref({})
const conflictError = ref('')
const generalError = ref('')
const recoveryNotice = ref('')
const isRetryRejected = ref(false)

let channel = null

const hasPendingSnapshot = computed(() => Boolean(pendingSnapshot.value))
const hasPendingRecovery = computed(() => Boolean(pendingSnapshot.value || cleanupPendingEvidence.value))
const expectedVersion = computed(() => Number(props.transfer?.version || 0))

function syncFromStorage() {
    if (!props.open || !targetId.value) return
    const markerInfo = inspectIwtConfirmedMarker(actionContext.value)
    loadedConfirmedMarker.value = markerInfo.status === 'valid' ? markerInfo.marker : null

    const snapInfo = inspectIwtPendingSnapshot(actionContext.value)
    if (snapInfo.status === 'valid') {
        pendingSnapshot.value = snapInfo.snapshot
        reason.value = snapInfo.snapshot.payload.reason || ''
        confirmPhysicalState.value = Boolean(snapInfo.snapshot.payload.confirm_physical_state)
        clientRequestId.value = snapInfo.snapshot.payload.client_request_id
        const snapUuid = snapInfo.snapshot.payload.client_request_id
        const markerEntry = markerInfo.status === 'valid' ? markerInfo.data?.confirmedByUuid?.[snapUuid] : null
        const sessionProven = getIwtProvenConfirmation(actionContext.value, snapUuid)
        if (sessionProven?.evidence) {
            cleanupPendingEvidence.value = sessionProven.evidence
            cleanupPendingData.value = sessionProven.data ?? cleanupPendingData.value
        } else if (markerEntry) {
            cleanupPendingEvidence.value = {
                clientRequestId: snapUuid,
                documentId: markerEntry.documentId ?? targetId.value,
                documentNumber: markerEntry.documentNumber ?? null,
                status: markerEntry.status ?? 'reversed',
                transferId: transferId.value,
            }
        }
        if (cleanupPendingEvidence.value?.clientRequestId === snapUuid) {
            if (!recoveryNotice.value) {
                recoveryNotice.value = `Pembalikan sudah terkonfirmasi di server (UUID ${snapUuid}), namun pembersihan snapshot lokal belum selesai. Klik "Selesaikan Pembersihan (Tanpa POST)" setelah storage pulih.`
            }
        } else {
            cleanupPendingEvidence.value = null
            cleanupPendingData.value = null
            recoveryNotice.value = 'Terdapat permintaan pembalikan yang hasilnya belum pasti. Periksa status terbaru terlebih dahulu atau coba lagi dengan UUID asli.'
        }
    } else if (snapInfo.status === 'empty') {
        pendingSnapshot.value = null
        const unfinalized = findUnfinalizedIwtConfirmedEntry(actionContext.value)
        if (unfinalized) {
            const unfinalizedUuid = unfinalized.evidence.clientRequestId
            const sessionProven = getIwtProvenConfirmation(actionContext.value, unfinalizedUuid)
            cleanupPendingEvidence.value = sessionProven?.evidence || unfinalized.evidence
            cleanupPendingData.value = sessionProven?.data ?? cleanupPendingData.value
            recoveryNotice.value = `Pembalikan sudah terkonfirmasi di server (UUID ${unfinalizedUuid}), namun pembersihan lokal belum selesai diverifikasi. Klik "Selesaikan Pembersihan (Tanpa POST)" setelah storage pulih.`
        } else {
            cleanupPendingEvidence.value = null
            cleanupPendingData.value = null
            recoveryNotice.value = ''
        }
    } else {
        pendingSnapshot.value = null
        generalError.value = snapInfo.error
    }
}

async function reconcilePending() {
    if ((!pendingSnapshot.value && !cleanupPendingEvidence.value) || reconciling.value) return
    reconciling.value = true
    generalError.value = ''
    conflictError.value = ''

    // If server success was already proven (e.g., marker write, snapshot removal, or verify read-back failed),
    // finish cleanup directly from proven evidence with ZERO POST.
    if (cleanupPendingEvidence.value) {
        const fin = await finalizeConfirmedIwtSnapshot(actionContext.value, cleanupPendingEvidence.value)
        reconciling.value = false
        if (fin.ok) {
            const provenData = cleanupPendingData.value || (fin.evidence?.documentId
                ? { id: fin.evidence.documentId, receipt_number: fin.evidence.documentNumber ?? null }
                : null)
            pendingSnapshot.value = null
            cleanupPendingEvidence.value = null
            cleanupPendingData.value = null
            recoveryNotice.value = ''
            emit('confirmed', { mode: props.mode, data: provenData, reconciled: true })
            return
        }
        recoveryNotice.value = `Pembalikan sudah terkonfirmasi di server, namun pembersihan snapshot lokal masih gagal (${fin.error}). Setelah storage pulih, klik "Selesaikan Pembersihan (Tanpa POST)" tanpa POST tambahan.`
        return
    }

    const res = await reconcileIwtPendingSnapshot({
        context: actionContext.value,
        snapshot: pendingSnapshot.value,
        fetchReadOnlyFn: async () => {
            if (isReceiptMode.value) {
                return await getInterWarehouseReceipt(props.companyId, transferId.value, targetId.value)
            }
            return await getInterWarehouseTransfer(props.companyId, transferId.value)
        },
    })

    reconciling.value = false

    if (res.status === 'confirmed') {
        pendingSnapshot.value = null
        cleanupPendingEvidence.value = null
        cleanupPendingData.value = null
        recoveryNotice.value = ''
        emit('confirmed', { mode: props.mode, data: res.data, reconciled: true })
        return
    }

    if (res.status === 'cleanup_failed' || res.status === 'marker_error') {
        cleanupPendingEvidence.value = res.evidence || null
        cleanupPendingData.value = res.data || null
        recoveryNotice.value = `Pembalikan sudah terkonfirmasi di server, namun pembersihan snapshot lokal gagal (${res.error}). Setelah storage pulih, klik "Selesaikan Pembersihan (Tanpa POST)" tanpa POST tambahan.`
        return
    }

    if (res.status === 'not_found') {
        recoveryNotice.value = res.error
        return
    }

    generalError.value = res.error || 'Gagal memeriksa status pembalikan.'
}

async function handleSubmit(isRetry = false) {
    if (submitting.value || reconciling.value) return
    if (cleanupPendingEvidence.value) return
    fieldErrors.value = {}
    conflictError.value = ''
    generalError.value = ''

    let payload
    if (isRetry && pendingSnapshot.value) {
        payload = pendingSnapshot.value.payload
    } else {
        const validation = validateReversalForm({
            reason: reason.value,
            confirmPhysicalState: confirmPhysicalState.value,
        })
        if (!validation.valid) {
            fieldErrors.value = validation.errors
            return
        }
        if (!expectedVersion.value) {
            generalError.value = 'Versi dokumen transfer tidak tersedia. Muat ulang detail terlebih dahulu.'
            return
        }
        payload = {
            client_request_id: clientRequestId.value,
            expected_version: expectedVersion.value,
            reason: validation.reason,
            confirm_physical_state: true,
        }
    }

    submitting.value = true
    const result = await coordinateIwtActionSubmit({
        context: actionContext.value,
        payload,
        transferId: transferId.value,
        isRetry,
        loadedConfirmedMarker: loadedConfirmedMarker.value,
        submitFn: async (body) => {
            if (isReceiptMode.value) {
                return await reverseInterWarehouseReceipt(props.companyId, transferId.value, targetId.value, body)
            }
            return await reverseInterWarehouseDispatch(props.companyId, transferId.value, body)
        },
    })
    submitting.value = false

    if (result.outcome === 'confirmed') {
        pendingSnapshot.value = null
        recoveryNotice.value = ''
        isRetryRejected.value = false
        emit('confirmed', { mode: props.mode, data: result.data, reconciled: false })
        return
    }

    if (result.outcome === 'already_confirmed_elsewhere') {
        pendingSnapshot.value = null
        recoveryNotice.value = ''
        emit('confirmed', { mode: props.mode, data: null, reconciled: true })
        return
    }

    if (result.outcome === 'stale_confirmed_elsewhere') {
        conflictError.value = result.error
        return
    }

    if (result.outcome === 'cleanup_pending') {
        pendingSnapshot.value = result.snapshot
        cleanupPendingEvidence.value = result.evidence || null
        cleanupPendingData.value = result.data || null
        recoveryNotice.value = result.error
        return
    }

    if (result.outcome === 'uncertain') {
        pendingSnapshot.value = result.snapshot
        isRetryRejected.value = false
        recoveryNotice.value = `Hasil pembalikan belum pasti (${result.error}). Snapshot UUID ${payload.client_request_id} dipertahankan. Periksa status terbaru atau klik Coba Lagi.`
        return
    }

    if (result.outcome === 'retry_rejected') {
        pendingSnapshot.value = result.snapshot
        isRetryRejected.value = true
        if (result.status === 409) {
            conflictError.value = result.error
        } else {
            generalError.value = result.error
        }
        return
    }

    if (result.outcome === 'pending_snapshot_exists' || result.outcome === 'conflicting_pending_action') {
        if (result.outcome === 'pending_snapshot_exists') {
            pendingSnapshot.value = result.snapshot
        }
        recoveryNotice.value = result.error
        return
    }

    if (result.outcome === 'rejected') {
        if (result.status === 409) {
            conflictError.value = result.error
        } else if (result.errors && Object.keys(result.errors).length > 0) {
            fieldErrors.value = {
                reason: result.errors.reason?.[0] || '',
                confirm_physical_state: result.errors.confirm_physical_state?.[0] || '',
            }
            generalError.value = result.error
        } else {
            generalError.value = result.error
        }
        // Fresh UUID for next new attempt after definitive first-attempt rejection
        clientRequestId.value = generateUuidV4()
        return
    }

    // locks_unavailable, locked_by_other_tab, storage_error, marker_error
    generalError.value = result.error
}

function handleCrossTabUpdate(msg) {
    if (!props.open || submitting.value || !msg) return
    if (Number(msg.companyId) !== Number(props.companyId)) return
    if (Number(msg.transferId || 0) === transferId.value || Number(msg.targetId || 0) === targetId.value) {
        syncFromStorage()
        if (msg.type === 'confirmed') {
            conflictError.value = 'Tab lain baru saja mengonfirmasi perubahan pada dokumen ini. Muat ulang detail terbaru.'
        }
    }
}

watch(
    () => [props.open, props.mode, props.companyId, transferId.value, targetId.value],
    ([isOpen]) => {
        if (!isOpen) return
        fieldErrors.value = {}
        conflictError.value = ''
        generalError.value = ''
        cleanupPendingEvidence.value = null
        cleanupPendingData.value = null
        isRetryRejected.value = false
        reason.value = ''
        confirmPhysicalState.value = false
        clientRequestId.value = generateUuidV4()
        syncFromStorage()
        if (pendingSnapshot.value || cleanupPendingEvidence.value) {
            reconcilePending()
        }
    },
    { immediate: true }
)

onMounted(() => {
    if (typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function') {
        channel = new window.BroadcastChannel(IWT_CROSS_TAB_CHANNEL)
        channel.onmessage = (event) => handleCrossTabUpdate(event?.data)
    }
})

onBeforeUnmount(() => {
    if (channel) {
        channel.close()
        channel = null
    }
})
</script>

<template>
    <DocumentDetailModal
        v-if="open"
        :title="modalTitle"
        :return-focus-to="returnFocusTo"
        @close="emit('close')"
    >
        <div class="space-y-4">
            <!-- Direction Explanation -->
            <div class="rounded-xl border border-amber-200 bg-amber-50/80 p-4 text-sm text-amber-950 space-y-1.5">
                <div class="flex items-center gap-2 font-semibold text-amber-900">
                    <AlertTriangle class="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
                    <span>{{ isReceiptMode ? 'Arah Pembalikan: Tujuan → Transit' : 'Arah Pembalikan: Transit → Asal' }}</span>
                </div>
                <p class="text-xs leading-relaxed text-amber-900">
                    {{ physicalFlowDescription }}
                </p>
                <p class="text-xs text-amber-800">
                    Versi transfer acuan: <span class="font-mono font-semibold">v{{ expectedVersion }}</span>
                </p>
            </div>

            <!-- 409 Version / Status Conflict Banner -->
            <div
                v-if="conflictError"
                role="alert"
                class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 space-y-2.5"
            >
                <div class="flex items-start gap-2">
                    <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <div class="space-y-1">
                        <p class="font-semibold">Konflik Versi / Status (409)</p>
                        <p>{{ conflictError }}</p>
                        <p class="text-rose-700">Muat ulang detail terbaru sebelum mengulangi tindakan. Aplikasi tidak otomatis mengirim ulang dengan versi baru.</p>
                    </div>
                </div>
                <div>
                    <BaseButton variant="secondary" size="sm" @click="emit('reload-requested')">
                        <RefreshCw class="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Muat Ulang Detail</span>
                    </BaseButton>
                </div>
            </div>

            <!-- Pending Snapshot Recovery Banner -->
            <div
                v-if="recoveryNotice"
                role="status"
                class="rounded-xl border border-blue-200 bg-blue-50/80 p-4 text-xs text-slate-800 space-y-2.5"
            >
                <p class="font-semibold text-[#014BAA]">Pemulihan Tindakan Pembalikan Tertunda</p>
                <p class="leading-relaxed">{{ recoveryNotice }}</p>
                <p v-if="pendingSnapshot || cleanupPendingEvidence" class="font-mono text-[11px] text-slate-600">
                    UUID Asli: {{ pendingSnapshot?.payload?.client_request_id || cleanupPendingEvidence?.clientRequestId }}
                    <template v-if="pendingSnapshot"> · Versi Asli: v{{ pendingSnapshot.payload.expected_version }}</template>
                </p>
                <div class="flex flex-wrap items-center gap-2 pt-1">
                    <BaseButton
                        variant="secondary"
                        size="sm"
                        :disabled="reconciling || submitting"
                        @click="reconcilePending"
                    >
                        <Loader2 v-if="reconciling" class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        <RefreshCw v-else class="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{{ cleanupPendingEvidence ? 'Selesaikan Pembersihan (Tanpa POST)' : 'Periksa Status Terbaru' }}</span>
                    </BaseButton>
                    <BaseButton
                        v-if="!cleanupPendingEvidence"
                        variant="primary"
                        size="sm"
                        :disabled="submitting || reconciling"
                        @click="handleSubmit(true)"
                    >
                        <Loader2 v-if="submitting" class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        <RotateCcw v-else class="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Coba Lagi dengan UUID Asli</span>
                    </BaseButton>
                </div>
            </div>

            <!-- General Error -->
            <div
                v-if="generalError"
                role="alert"
                class="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 flex items-start gap-2"
            >
                <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{{ generalError }}</span>
            </div>

            <!-- Form Fields -->
            <div class="space-y-4">
                <div>
                    <label for="iwt-reversal-reason" class="block text-xs font-medium text-slate-700 mb-1.5">
                        Alasan Pembalikan <span class="text-rose-600">*</span>
                    </label>
                    <textarea
                        id="iwt-reversal-reason"
                        v-model="reason"
                        rows="3"
                        maxlength="255"
                        :disabled="submitting || hasPendingRecovery"
                        placeholder="Jelaskan alasan koreksi / pembalikan (maks. 255 karakter)..."
                        class="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-50 disabled:text-slate-500"
                    />
                    <p v-if="fieldErrors.reason" class="mt-1 text-xs text-rose-600">{{ fieldErrors.reason }}</p>
                </div>

                <label class="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 cursor-pointer">
                    <input
                        v-model="confirmPhysicalState"
                        type="checkbox"
                        :disabled="submitting || hasPendingRecovery"
                        class="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#014BAA] focus:ring-[#014BAA]"
                    />
                    <span class="text-xs leading-relaxed text-slate-700">
                        {{ physicalCheckboxLabel }}
                    </span>
                </label>
                <p v-if="fieldErrors.confirm_physical_state" class="text-xs text-rose-600">
                    {{ fieldErrors.confirm_physical_state }}
                </p>
            </div>
        </div>

        <template #footer-actions>
            <BaseButton
                v-if="!hasPendingRecovery"
                variant="danger"
                size="sm"
                :disabled="submitting || reconciling"
                @click="handleSubmit(false)"
            >
                <Loader2 v-if="submitting" class="w-4 h-4 animate-spin" aria-hidden="true" />
                <RotateCcw v-else class="w-4 h-4" aria-hidden="true" />
                <span>{{ isReceiptMode ? 'Konfirmasi Balik Penerimaan' : 'Konfirmasi Balik Pengiriman' }}</span>
            </BaseButton>
        </template>
    </DocumentDetailModal>
</template>
