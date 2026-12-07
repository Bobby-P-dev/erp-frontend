<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { AlertCircle, CheckCircle2, Loader2, PackageCheck, RefreshCw, RotateCcw } from '@lucide/vue'
import DocumentDetailModal from '../../ui/DocumentDetailModal.vue'
import BaseTable from '../../ui/BaseTable.vue'
import BaseButton from '../../ui/BaseButton.vue'
import { useAuthStore } from '../../../stores/auth.js'
import {
    createInterWarehouseReceipt,
    listInterWarehouseReceipts,
} from '../../../services/interWarehouseTransferServices.js'
import {
    canAccessStockWorkspace,
    listStockItems,
} from '../../../services/stockInventoryServices.js'
import {
    IWT_ACTION_KINDS,
    IWT_CROSS_TAB_CHANNEL,
    parseScaledDecimal,
    formatScaledDecimal,
    validateReceiptForm,
    inspectIwtPendingSnapshot,
    inspectIwtConfirmedMarker,
    findUnfinalizedIwtConfirmedEntry,
    getIwtProvenConfirmation,
    finalizeConfirmedIwtSnapshot,
    coordinateIwtActionSubmit,
    reconcileIwtPendingSnapshot,
} from '../../../utils/interWarehouseTransfer.js'
import { formatStockQuantity, formatEntityLabel } from '../../../utils/stockQuantity.js'
import { generateUuidV4 } from '../../../utils/uuid.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: [Number, String], required: true },
    transfer: { type: Object, required: true },
    returnFocusTo: { type: Object, default: null },
})

const emit = defineEmits(['close', 'confirmed', 'reload-requested'])

const authStore = useAuthStore()
const currentUserId = computed(() =>
    Number(authStore.user?.id ?? authStore.profile?.user_id ?? authStore.profile?.id ?? 0)
)
const canLookupItems = computed(() => canAccessStockWorkspace(authStore))
const transferId = computed(() => Number(props.transfer?.id || 0))
const expectedVersion = computed(() => Number(props.transfer?.version || 0))

const actionContext = computed(() => ({
    kind: IWT_ACTION_KINDS.receive,
    userId: currentUserId.value,
    companyId: Number(props.companyId),
    targetId: transferId.value,
}))

const columns = [
    { key: 'item', label: 'Barang', minWidth: '200px' },
    { key: 'shipped', label: 'Dikirim', minWidth: '100px', align: 'right', class: 'text-right' },
    { key: 'remaining', label: 'Sisa Transit', minWidth: '110px', align: 'right', class: 'text-right' },
    { key: 'qty', label: 'Diterima Sekarang', minWidth: '160px', align: 'right', class: 'text-right' },
]

const quantities = ref({})
const note = ref('')
const allowsFractionByItemId = ref(new Map())
const clientRequestId = ref(generateUuidV4())
const loadedConfirmedMarker = ref(null)

const submitting = ref(false)
const reconciling = ref(false)
const pendingSnapshot = ref(null)
const cleanupPendingEvidence = ref(null)
const cleanupPendingData = ref(null)
const fieldErrors = ref({})
const lineErrors = ref({})
const conflictError = ref('')
const generalError = ref('')
const recoveryNotice = ref('')

let channel = null
let fractionLookupToken = 0

const hasPendingSnapshot = computed(() => Boolean(pendingSnapshot.value))
const hasPendingRecovery = computed(() => Boolean(pendingSnapshot.value || cleanupPendingEvidence.value))
const receivableLines = computed(() =>
    (props.transfer?.lines || []).filter((line) => (parseScaledDecimal(line?.remaining_quantity) ?? 0n) > 0n)
)

async function loadFractionRules() {
    const token = ++fractionLookupToken
    allowsFractionByItemId.value = new Map()
    if (!props.open || !canLookupItems.value || !props.companyId) return
    try {
        const res = await listStockItems(props.companyId, { per_page: 100 })
        if (token !== fractionLookupToken) return
        const map = new Map()
        for (const entry of res?.data || []) {
            if (entry?.item?.id && typeof entry.allows_fraction === 'boolean') {
                map.set(Number(entry.item.id), entry.allows_fraction)
            }
        }
        allowsFractionByItemId.value = map
    } catch {
        // Optional hint: backend remains source of truth
    }
}

function initFormInputs() {
    const next = {}
    for (const line of props.transfer?.lines || []) {
        next[line.id] = ''
    }
    quantities.value = next
    note.value = ''
    fieldErrors.value = {}
    lineErrors.value = {}
    conflictError.value = ''
    generalError.value = ''
    cleanupPendingEvidence.value = null
    cleanupPendingData.value = null
}

function fillAllRemaining() {
    if (hasPendingRecovery.value || submitting.value) return
    const next = { ...quantities.value }
    for (const line of props.transfer?.lines || []) {
        const rem = parseScaledDecimal(line?.remaining_quantity) ?? 0n
        next[line.id] = rem > 0n ? formatScaledDecimal(rem) : ''
    }
    quantities.value = next
}

function hydrateFromSnapshot(snapshot) {
    const next = {}
    for (const line of props.transfer?.lines || []) {
        next[line.id] = ''
    }
    for (const row of snapshot?.payload?.lines || []) {
        next[row.transfer_line_id] = String(row.quantity ?? '')
    }
    quantities.value = next
    note.value = snapshot?.payload?.note || ''
    clientRequestId.value = snapshot?.payload?.client_request_id || clientRequestId.value
}

function syncFromStorage() {
    if (!props.open || !transferId.value) return
    const markerInfo = inspectIwtConfirmedMarker(actionContext.value)
    loadedConfirmedMarker.value = markerInfo.status === 'valid' ? markerInfo.marker : null

    const snapInfo = inspectIwtPendingSnapshot(actionContext.value)
    if (snapInfo.status === 'valid') {
        pendingSnapshot.value = snapInfo.snapshot
        hydrateFromSnapshot(snapInfo.snapshot)
        const snapUuid = snapInfo.snapshot.payload.client_request_id
        const markerEntry = markerInfo.status === 'valid' ? markerInfo.data?.confirmedByUuid?.[snapUuid] : null
        const sessionProven = getIwtProvenConfirmation(actionContext.value, snapUuid)
        if (sessionProven?.evidence) {
            cleanupPendingEvidence.value = sessionProven.evidence
            cleanupPendingData.value = sessionProven.data ?? cleanupPendingData.value
        } else if (markerEntry) {
            cleanupPendingEvidence.value = {
                clientRequestId: snapUuid,
                documentId: markerEntry.documentId ?? null,
                documentNumber: markerEntry.documentNumber ?? null,
                status: markerEntry.status ?? null,
                transferId: transferId.value,
            }
        }
        if (cleanupPendingEvidence.value?.clientRequestId === snapUuid) {
            if (!recoveryNotice.value) {
                recoveryNotice.value = `Penerimaan sudah terkonfirmasi di server (UUID ${snapUuid}), namun pembersihan snapshot lokal belum selesai. Klik "Selesaikan Pembersihan (Tanpa POST)" setelah storage pulih.`
            }
        } else {
            cleanupPendingEvidence.value = null
            cleanupPendingData.value = null
            recoveryNotice.value = 'Terdapat pencatatan penerimaan yang hasilnya belum pasti. Periksa status terbaru atau coba lagi dengan UUID asli.'
        }
    } else if (snapInfo.status === 'empty') {
        pendingSnapshot.value = null
        const unfinalized = findUnfinalizedIwtConfirmedEntry(actionContext.value)
        if (unfinalized) {
            const unfinalizedUuid = unfinalized.evidence.clientRequestId
            const sessionProven = getIwtProvenConfirmation(actionContext.value, unfinalizedUuid)
            cleanupPendingEvidence.value = sessionProven?.evidence || unfinalized.evidence
            cleanupPendingData.value = sessionProven?.data ?? cleanupPendingData.value
            recoveryNotice.value = `Penerimaan sudah terkonfirmasi di server (UUID ${unfinalizedUuid}), namun pembersihan lokal belum selesai diverifikasi. Klik "Selesaikan Pembersihan (Tanpa POST)" setelah storage pulih.`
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
            emit('confirmed', { data: provenData, reconciled: true })
            return
        }
        recoveryNotice.value = `Penerimaan sudah terkonfirmasi di server, namun pembersihan snapshot lokal masih gagal (${fin.error}). Setelah storage pulih, klik "Selesaikan Pembersihan (Tanpa POST)" tanpa POST tambahan.`
        return
    }

    const res = await reconcileIwtPendingSnapshot({
        context: actionContext.value,
        snapshot: pendingSnapshot.value,
        fetchReadOnlyFn: async (snap) => {
            const list = await listInterWarehouseReceipts(props.companyId, transferId.value, {
                client_request_id: snap.payload.client_request_id,
                per_page: 5,
            })
            return list.data || []
        },
    })

    reconciling.value = false

    if (res.status === 'confirmed') {
        pendingSnapshot.value = null
        cleanupPendingEvidence.value = null
        cleanupPendingData.value = null
        recoveryNotice.value = ''
        emit('confirmed', { data: res.data, reconciled: true })
        return
    }

    if (res.status === 'cleanup_failed' || res.status === 'marker_error') {
        cleanupPendingEvidence.value = res.evidence || null
        cleanupPendingData.value = res.data || null
        recoveryNotice.value = `Penerimaan sudah terkonfirmasi di server, namun pembersihan snapshot lokal gagal (${res.error}). Setelah storage pulih, klik "Selesaikan Pembersihan (Tanpa POST)" tanpa POST tambahan.`
        return
    }

    if (res.status === 'not_found') {
        recoveryNotice.value = res.error
        return
    }

    generalError.value = res.error || 'Gagal memeriksa histori penerimaan.'
}

async function handleSubmit(isRetry = false) {
    if (submitting.value || reconciling.value) return
    if (cleanupPendingEvidence.value) return
    fieldErrors.value = {}
    lineErrors.value = {}
    conflictError.value = ''
    generalError.value = ''

    let payload
    if (isRetry && pendingSnapshot.value) {
        payload = pendingSnapshot.value.payload
    } else {
        const validation = validateReceiptForm(props.transfer?.lines || [], quantities.value, {
            note: note.value,
            allowsFractionByItemId: allowsFractionByItemId.value,
        })
        if (!validation.valid) {
            fieldErrors.value = validation.errors
            lineErrors.value = validation.lineErrors
            return
        }
        if (!expectedVersion.value) {
            generalError.value = 'Versi dokumen transfer tidak tersedia. Muat ulang detail terlebih dahulu.'
            return
        }
        payload = {
            client_request_id: clientRequestId.value,
            expected_version: expectedVersion.value,
            note: validation.note,
            lines: validation.lines,
        }
    }

    submitting.value = true
    const result = await coordinateIwtActionSubmit({
        context: actionContext.value,
        payload,
        transferId: transferId.value,
        isRetry,
        loadedConfirmedMarker: loadedConfirmedMarker.value,
        submitFn: async (body) => await createInterWarehouseReceipt(props.companyId, transferId.value, body),
    })
    submitting.value = false

    if (result.outcome === 'confirmed') {
        pendingSnapshot.value = null
        recoveryNotice.value = ''
        emit('confirmed', { data: result.data, reconciled: false })
        return
    }

    if (result.outcome === 'already_confirmed_elsewhere') {
        pendingSnapshot.value = null
        recoveryNotice.value = ''
        emit('confirmed', { data: null, reconciled: true })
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
        recoveryNotice.value = `Hasil pencatatan penerimaan belum pasti (${result.error}). Snapshot UUID ${payload.client_request_id} dipertahankan. Periksa status terbaru atau klik Coba Lagi.`
        return
    }

    if (result.outcome === 'retry_rejected') {
        pendingSnapshot.value = result.snapshot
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
            hydrateFromSnapshot(result.snapshot)
        }
        recoveryNotice.value = result.error
        return
    }

    if (result.outcome === 'rejected') {
        if (result.status === 409) {
            conflictError.value = result.error
        } else {
            generalError.value = result.error
        }
        clientRequestId.value = generateUuidV4()
        return
    }

    generalError.value = result.error
}

function handleCrossTabUpdate(msg) {
    if (!props.open || submitting.value || !msg) return
    if (Number(msg.companyId) !== Number(props.companyId)) return
    if (Number(msg.transferId || 0) === transferId.value) {
        syncFromStorage()
        if (msg.type === 'confirmed') {
            conflictError.value = 'Tab lain baru saja mengonfirmasi perubahan pada transfer ini. Muat ulang detail terbaru sebelum mencatat penerimaan baru.'
        }
    }
}

watch(
    () => [props.open, props.companyId, transferId.value, props.transfer?.version],
    ([isOpen]) => {
        if (!isOpen) return
        clientRequestId.value = generateUuidV4()
        initFormInputs()
        loadFractionRules()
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
        :title="`Catat Penerimaan — ${transfer?.transfer_number || ''}`"
        :return-focus-to="returnFocusTo"
        @close="emit('close')"
    >
        <div class="space-y-4">
            <!-- Guidance Banner -->
            <div class="rounded-xl border border-blue-200/80 bg-blue-50/70 p-3.5 text-xs text-slate-700 space-y-1">
                <p class="font-medium text-[#014BAA]">
                    Penerimaan Fisik di Tujuan (Transit → {{ transfer?.destination_location?.code || 'Tujuan' }})
                </p>
                <p>
                    Masukkan hanya kuantitas barang baik yang tiba. Baris tanpa barang tiba boleh dikosongkan dan sisa yang belum diterima tetap terbuka di lokasi Transit.
                    Versi transfer acuan: <span class="font-mono font-semibold">v{{ expectedVersion }}</span>.
                </p>
            </div>

            <!-- 409 Conflict Banner -->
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
                        <p class="text-rose-700">Muat ulang detail transfer terlebih dahulu sebelum mengulangi penerimaan.</p>
                    </div>
                </div>
                <BaseButton variant="secondary" size="sm" @click="emit('reload-requested')">
                    <RefreshCw class="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Muat Ulang Detail</span>
                </BaseButton>
            </div>

            <!-- Recovery Banner -->
            <div
                v-if="recoveryNotice"
                role="status"
                class="rounded-xl border border-blue-200 bg-blue-50/80 p-4 text-xs text-slate-800 space-y-2.5"
            >
                <p class="font-semibold text-[#014BAA]">Pemulihan Penerimaan Tertunda</p>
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

            <!-- General / Lines Error -->
            <div
                v-if="generalError || fieldErrors.lines"
                role="alert"
                class="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 flex items-start gap-2"
            >
                <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{{ generalError || fieldErrors.lines }}</span>
            </div>

            <!-- Quick Fill Action -->
            <div class="flex items-center justify-between gap-2">
                <p class="text-xs font-medium text-slate-700">Daftar Barang Dalam Transit</p>
                <BaseButton
                    v-if="!hasPendingRecovery && receivableLines.length > 0"
                    variant="secondary"
                    size="sm"
                    :disabled="submitting"
                    @click="fillAllRemaining"
                >
                    <CheckCircle2 class="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                    <span>Isi Semua Sisa</span>
                </BaseButton>
            </div>

            <!-- Desktop Table -->
            <div class="hidden sm:block rounded-xl border border-slate-200/80 overflow-hidden">
                <BaseTable :columns="columns" min-width="540px" label="Form kuantitas penerimaan transfer antargudang">
                    <tr v-for="line in transfer?.lines || []" :key="line.id">
                        <td>
                            <p class="font-medium text-slate-900">{{ formatEntityLabel(line.item, 'Item') }}</p>
                            <p class="text-xs text-slate-500">{{ line.unit?.code || line.unit?.name || '-' }}</p>
                        </td>
                        <td class="text-right tabular-nums text-slate-600 whitespace-nowrap">
                            {{ formatStockQuantity(line.shipped_quantity, line.unit?.code || '') }}
                        </td>
                        <td class="text-right font-medium tabular-nums text-amber-700 whitespace-nowrap">
                            {{ formatStockQuantity(line.remaining_quantity, line.unit?.code || '') }}
                        </td>
                        <td class="text-right">
                            <input
                                :id="`iwt-rec-qty-${line.id}`"
                                v-model="quantities[line.id]"
                                type="text"
                                inputmode="decimal"
                                :aria-label="`Kuantitas diterima ${line.item?.name || line.id}`"
                                :disabled="submitting || hasPendingRecovery || (parseScaledDecimal(line.remaining_quantity) ?? 0n) <= 0n"
                                placeholder="0 (lewati)"
                                class="w-32 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-right text-sm tabular-nums text-slate-800 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-50 disabled:text-slate-400"
                            />
                            <p v-if="lineErrors[line.id]" class="mt-1 text-xs text-rose-600 text-left">
                                {{ lineErrors[line.id] }}
                            </p>
                        </td>
                    </tr>
                </BaseTable>
            </div>

            <!-- Mobile Cards -->
            <div class="space-y-3 sm:hidden">
                <article
                    v-for="line in transfer?.lines || []"
                    :key="`m-${line.id}`"
                    class="rounded-xl border border-slate-200/80 p-3.5 space-y-2.5"
                >
                    <div>
                        <p class="text-sm font-medium text-slate-900">{{ formatEntityLabel(line.item, 'Item') }}</p>
                        <p class="text-xs text-slate-500 tabular-nums">
                            Dikirim: {{ formatStockQuantity(line.shipped_quantity, line.unit?.code || '') }}
                            · Sisa: <span class="font-medium text-amber-700">{{ formatStockQuantity(line.remaining_quantity, line.unit?.code || '') }}</span>
                        </p>
                    </div>
                    <div>
                        <label :for="`iwt-rec-qty-m-${line.id}`" class="block text-xs font-medium text-slate-600 mb-1">
                            Diterima Sekarang ({{ line.unit?.code || line.unit?.name || '-' }})
                        </label>
                        <input
                            :id="`iwt-rec-qty-m-${line.id}`"
                            v-model="quantities[line.id]"
                            type="text"
                            inputmode="decimal"
                            :aria-label="`Kuantitas diterima mobile ${line.item?.name || line.id}`"
                            :disabled="submitting || hasPendingRecovery || (parseScaledDecimal(line.remaining_quantity) ?? 0n) <= 0n"
                            placeholder="Kosongkan jika belum tiba"
                            class="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-right text-sm tabular-nums text-slate-800 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-50 disabled:text-slate-400"
                        />
                        <p v-if="lineErrors[line.id]" class="mt-1 text-xs text-rose-600">
                            {{ lineErrors[line.id] }}
                        </p>
                    </div>
                </article>
            </div>

            <!-- Note -->
            <div>
                <label for="iwt-receipt-note" class="block text-xs font-medium text-slate-700 mb-1.5">
                    Catatan Penerimaan (Opsional)
                </label>
                <textarea
                    id="iwt-receipt-note"
                    v-model="note"
                    rows="2"
                    maxlength="2000"
                    :disabled="submitting || hasPendingRecovery"
                    placeholder="Contoh: Batch 1 tiba baik 6 kg, sisa 4 kg menyusul."
                    class="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-50 disabled:text-slate-500"
                />
                <p v-if="fieldErrors.note" class="mt-1 text-xs text-rose-600">{{ fieldErrors.note }}</p>
            </div>
        </div>

        <template #footer-actions>
            <BaseButton
                v-if="!hasPendingRecovery"
                variant="primary"
                size="sm"
                :disabled="submitting || reconciling"
                @click="handleSubmit(false)"
            >
                <Loader2 v-if="submitting" class="w-4 h-4 animate-spin" aria-hidden="true" />
                <PackageCheck v-else class="w-4 h-4" aria-hidden="true" />
                <span>Simpan Penerimaan</span>
            </BaseButton>
        </template>
    </DocumentDetailModal>
</template>
