<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import {
    AlertCircle,
    ArrowRight,
    ArrowUpRight,
    Ban,
    Eye,
    Loader2,
    PackageCheck,
    Pencil,
    RefreshCw,
    RotateCcw,
    Send,
    Truck,
} from '@lucide/vue'
import DocumentDetailModal from '../../ui/DocumentDetailModal.vue'
import BaseTable from '../../ui/BaseTable.vue'
import StatusBadge from '../../ui/StatusBadge.vue'
import Pagination from '../../ui/Pagination.vue'
import BaseButton from '../../ui/BaseButton.vue'
import { useAuthStore } from '../../../stores/auth.js'
import { useFormatter } from '../../../composables/useFormatter.js'
import {
    getInterWarehouseTransfer,
    listInterWarehouseReceipts,
    updateInterWarehouseTransfer,
    dispatchInterWarehouseTransfer,
} from '../../../services/interWarehouseTransferServices.js'
import {
    canAccessStockWorkspace,
    extractApiError,
} from '../../../services/stockInventoryServices.js'
import {
    IWT_ACTION_KINDS,
    IWT_CROSS_TAB_CHANNEL,
    getIwtStatusMeta,
    getIwrStatusMeta,
    isUnknownIwtOutcome,
    inspectIwtPendingSnapshot,
    inspectIwtConfirmedMarker,
    findUnfinalizedIwtConfirmedEntry,
    listUnfinalizedIwtEntriesForTransfer,
    getIwtProvenConfirmation,
    finalizeConfirmedIwtSnapshot,
    listPendingIwtSnapshotsForTransfer,
    coordinateIwtActionSubmit,
    reconcileIwtPendingSnapshot,
} from '../../../utils/interWarehouseTransfer.js'
import {
    formatStockQuantity,
    formatEntityLabel,
    formatLocationType,
} from '../../../utils/stockQuantity.js'
import { generateUuidV4 } from '../../../utils/uuid.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: [Number, String], required: true },
    transferId: { type: [Number, String], default: null },
    refreshKey: { type: Number, default: 0 },
    returnFocusTo: { type: Object, default: null },
})

const emit = defineEmits([
    'close',
    'mutated',
    'edit-draft',
    'open-receive',
    'open-reverse-dispatch',
    'open-reverse-receipt',
    'open-preview-receipt',
    'open-ledger-posting',
])

const authStore = useAuthStore()
const { formatDateTime } = useFormatter()

const currentUserId = computed(() =>
    Number(authStore.user?.id ?? authStore.profile?.user_id ?? authStore.profile?.id ?? 0)
)
const canAccessLedger = computed(() => canAccessStockWorkspace(authStore))
const numericTransferId = computed(() => Number(props.transferId || 0))

const dispatchContext = computed(() => ({
    kind: IWT_ACTION_KINDS.dispatch,
    userId: currentUserId.value,
    companyId: Number(props.companyId),
    targetId: numericTransferId.value,
}))

const lineColumns = [
    { key: 'item', label: 'Barang', minWidth: '210px' },
    { key: 'planned', label: 'Direncanakan', minWidth: '110px', align: 'right', class: 'text-right' },
    { key: 'shipped', label: 'Dikirim', minWidth: '100px', align: 'right', class: 'text-right' },
    { key: 'received', label: 'Diterima', minWidth: '100px', align: 'right', class: 'text-right' },
    { key: 'remaining', label: 'Tersisa', minWidth: '100px', align: 'right', class: 'text-right' },
]

const receiptColumns = [
    { key: 'receipt_number', label: 'No. IWR', minWidth: '150px' },
    { key: 'status', label: 'Status', minWidth: '120px' },
    { key: 'received_at', label: 'Waktu & Petugas', minWidth: '180px' },
    { key: 'ledger', label: 'Ledger', minWidth: '130px' },
    { key: 'actions', label: 'Aksi', minWidth: '180px', align: 'right', class: 'text-right' },
]

const loading = ref(false)
const loadError = ref({ status: null, message: '' })
const transfer = ref(null)

const receiptsLoading = ref(false)
const receiptsError = ref('')
const receipts = ref([])
const receiptsPagination = ref({ current_page: 1, last_page: 1, per_page: 10, total: 0, from: 0, to: 0 })

// Inline Dispatch Panel State
const showDispatchPanel = ref(false)
const dispatchReference = ref('')
const dispatchClientRequestId = ref(generateUuidV4())
const dispatchLoadedMarker = ref(null)
const dispatchPendingSnapshot = ref(null)
const dispatchCleanupPendingEvidence = ref(null)
const dispatchCleanupPendingData = ref(null)
const dispatchSubmitting = ref(false)
const dispatchReconciling = ref(false)
const dispatchError = ref('')
const dispatchConflictError = ref('')
const dispatchRecoveryNotice = ref('')

// Inline Cancel Draft State
const showCancelPanel = ref(false)
const cancelSubmitting = ref(false)
const cancelError = ref('')
const cancelConflictError = ref('')
const cancelLostOutcome = ref(false)

// Cross-tab pending snapshot & unfinalized confirmed marker list on this transfer
const pendingTransferSnapshots = ref([])
const unfinalizedTransferActions = ref([])
const crossTabStaleNotice = ref('')

let detailReqToken = 0
let receiptsReqToken = 0
let channel = null

const statusMeta = computed(() => getIwtStatusMeta(transfer.value?.status))
const showDispatchLedgerLink = computed(() =>
    Boolean(transfer.value?.can_view_ledger && canAccessLedger.value && transfer.value?.dispatch_stock_posting_id)
)
const showTransferReversalId = computed(() =>
    Boolean(transfer.value?.can_view_ledger && canAccessLedger.value && transfer.value?.stock_reversal_id)
)
const hasPendingDispatchRecovery = computed(() =>
    Boolean(dispatchPendingSnapshot.value || dispatchCleanupPendingEvidence.value)
)
const hasBlockingPendingOnTransfer = computed(() =>
    pendingTransferSnapshots.value.length > 0 || unfinalizedTransferActions.value.length > 0
)
const hasPendingReceiveSnapshot = computed(() =>
    pendingTransferSnapshots.value.some((s) => s.kind === IWT_ACTION_KINDS.receive)
    || unfinalizedTransferActions.value.some((e) => e.kind === IWT_ACTION_KINDS.receive)
)
const hasPendingReverseDispatchSnapshot = computed(() =>
    pendingTransferSnapshots.value.some((s) => s.kind === IWT_ACTION_KINDS.reverseDispatch)
    || unfinalizedTransferActions.value.some((e) => e.kind === IWT_ACTION_KINDS.reverseDispatch)
)
const pendingReverseReceiptIds = computed(() =>
    new Set([
        ...pendingTransferSnapshots.value
            .filter((s) => s.kind === IWT_ACTION_KINDS.reverseReceipt)
            .map((s) => Number(s.targetId)),
        ...unfinalizedTransferActions.value
            .filter((e) => e.kind === IWT_ACTION_KINDS.reverseReceipt)
            .map((e) => Number(e.targetId)),
    ])
)

function refreshPendingSnapshots() {
    if (!props.open || !props.companyId || !numericTransferId.value || !currentUserId.value) {
        pendingTransferSnapshots.value = []
        unfinalizedTransferActions.value = []
        dispatchPendingSnapshot.value = null
        dispatchCleanupPendingEvidence.value = null
        dispatchCleanupPendingData.value = null
        return
    }

    pendingTransferSnapshots.value = listPendingIwtSnapshotsForTransfer({
        userId: currentUserId.value,
        companyId: props.companyId,
        transferId: numericTransferId.value,
    })
    unfinalizedTransferActions.value = listUnfinalizedIwtEntriesForTransfer({
        userId: currentUserId.value,
        companyId: props.companyId,
        transferId: numericTransferId.value,
    })

    const markerInfo = inspectIwtConfirmedMarker(dispatchContext.value)
    dispatchLoadedMarker.value = markerInfo.status === 'valid' ? markerInfo.marker : null

    const snapInfo = inspectIwtPendingSnapshot(dispatchContext.value)
    if (snapInfo.status === 'valid') {
        dispatchPendingSnapshot.value = snapInfo.snapshot
        dispatchReference.value = snapInfo.snapshot.payload.dispatch_reference || ''
        dispatchClientRequestId.value = snapInfo.snapshot.payload.client_request_id
        showDispatchPanel.value = true
        const snapUuid = snapInfo.snapshot.payload.client_request_id
        const markerEntry = markerInfo.status === 'valid' ? markerInfo.data?.confirmedByUuid?.[snapUuid] : null
        const sessionProven = getIwtProvenConfirmation(dispatchContext.value, snapUuid)
        if (sessionProven?.evidence) {
            dispatchCleanupPendingEvidence.value = sessionProven.evidence
            dispatchCleanupPendingData.value = sessionProven.data ?? dispatchCleanupPendingData.value
        } else if (markerEntry) {
            dispatchCleanupPendingEvidence.value = {
                clientRequestId: snapUuid,
                documentId: markerEntry.documentId ?? numericTransferId.value,
                documentNumber: markerEntry.documentNumber ?? transfer.value?.transfer_number ?? null,
                status: markerEntry.status ?? null,
                transferId: numericTransferId.value,
            }
        }
        if (dispatchCleanupPendingEvidence.value?.clientRequestId === snapUuid) {
            if (!dispatchRecoveryNotice.value) {
                dispatchRecoveryNotice.value = `Pengiriman sudah terkonfirmasi di server (UUID ${snapUuid}), namun pembersihan snapshot lokal belum selesai. Klik "Selesaikan Pembersihan (Tanpa POST)" setelah storage pulih.`
            }
        } else {
            dispatchCleanupPendingEvidence.value = null
            dispatchCleanupPendingData.value = null
            dispatchRecoveryNotice.value = 'Terdapat pengiriman yang hasilnya belum pasti. Periksa status terbaru (GET) atau coba lagi dengan UUID asli.'
        }
    } else if (snapInfo.status === 'empty') {
        dispatchPendingSnapshot.value = null
        const unfinalizedDispatch = findUnfinalizedIwtConfirmedEntry(dispatchContext.value)
        if (unfinalizedDispatch) {
            const unfinalizedUuid = unfinalizedDispatch.evidence.clientRequestId
            const sessionProven = getIwtProvenConfirmation(dispatchContext.value, unfinalizedUuid)
            dispatchCleanupPendingEvidence.value = sessionProven?.evidence || unfinalizedDispatch.evidence
            dispatchCleanupPendingData.value = sessionProven?.data ?? dispatchCleanupPendingData.value
            showDispatchPanel.value = true
            dispatchRecoveryNotice.value = `Pengiriman sudah terkonfirmasi di server (UUID ${unfinalizedUuid}), namun pembersihan lokal belum selesai diverifikasi. Klik "Selesaikan Pembersihan (Tanpa POST)" setelah storage pulih.`
        } else {
            dispatchCleanupPendingEvidence.value = null
            dispatchCleanupPendingData.value = null
            dispatchRecoveryNotice.value = ''
        }
    } else {
        dispatchPendingSnapshot.value = null
        dispatchCleanupPendingEvidence.value = null
        dispatchCleanupPendingData.value = null
        dispatchRecoveryNotice.value = ''
    }
}

async function fetchDetail({ reconcileDispatchIfPending = false } = {}) {
    if (!props.open || !props.companyId || !numericTransferId.value) return
    const token = ++detailReqToken
    loading.value = true
    loadError.value = { status: null, message: '' }
    crossTabStaleNotice.value = ''
    dispatchConflictError.value = ''
    cancelConflictError.value = ''

    try {
        const res = await getInterWarehouseTransfer(props.companyId, numericTransferId.value)
        if (token !== detailReqToken) return
        transfer.value = res
        refreshPendingSnapshots()

        if (reconcileDispatchIfPending && hasPendingDispatchRecovery.value) {
            await reconcilePendingDispatch()
        }
    } catch (error) {
        if (token !== detailReqToken) return
        const parsed = extractApiError(error, 'Gagal memuat detail transfer antargudang.')
        loadError.value = { status: parsed.status, message: parsed.message }
        transfer.value = null
    } finally {
        if (token === detailReqToken) loading.value = false
    }
}

async function fetchReceipts(page = 1) {
    if (!props.open || !props.companyId || !numericTransferId.value) return
    const token = ++receiptsReqToken
    receiptsLoading.value = true
    receiptsError.value = ''
    try {
        const res = await listInterWarehouseReceipts(props.companyId, numericTransferId.value, {
            page,
            per_page: 10,
        })
        if (token !== receiptsReqToken) return
        receipts.value = res.data || []
        receiptsPagination.value = res.meta
    } catch (error) {
        if (token !== receiptsReqToken) return
        receiptsError.value = extractApiError(error, 'Gagal memuat histori penerimaan antargudang.').message
        receipts.value = []
    } finally {
        if (token === receiptsReqToken) receiptsLoading.value = false
    }
}

async function reloadAll() {
    await Promise.all([
        fetchDetail({ reconcileDispatchIfPending: true }),
        fetchReceipts(receiptsPagination.value.current_page || 1),
    ])
}

async function reconcilePendingDispatch() {
    if (!hasPendingDispatchRecovery.value || dispatchReconciling.value) return
    dispatchReconciling.value = true
    dispatchError.value = ''
    dispatchConflictError.value = ''

    // If server success was already proven (e.g., marker write or snapshot removal failed),
    // complete cleanup directly from proven evidence with ZERO POST.
    if (dispatchCleanupPendingEvidence.value) {
        const fin = await finalizeConfirmedIwtSnapshot(dispatchContext.value, dispatchCleanupPendingEvidence.value)
        dispatchReconciling.value = false
        if (fin.ok) {
            const provenTransfer = dispatchCleanupPendingData.value
            dispatchPendingSnapshot.value = null
            dispatchCleanupPendingEvidence.value = null
            dispatchCleanupPendingData.value = null
            dispatchRecoveryNotice.value = ''
            showDispatchPanel.value = false
            if (provenTransfer) {
                transfer.value = provenTransfer
            } else {
                await fetchDetail({ reconcileDispatchIfPending: false })
            }
            refreshPendingSnapshots()
            emit('mutated', { kind: 'dispatch', transfer: transfer.value })
            return
        }
        dispatchRecoveryNotice.value = `Pengiriman sudah terkonfirmasi di server, namun pembersihan snapshot lokal masih gagal (${fin.error}). Setelah storage pulih, klik "Selesaikan Pembersihan (Tanpa POST)" tanpa POST tambahan.`
        return
    }

    const res = await reconcileIwtPendingSnapshot({
        context: dispatchContext.value,
        snapshot: dispatchPendingSnapshot.value,
        fetchReadOnlyFn: async () => await getInterWarehouseTransfer(props.companyId, numericTransferId.value),
    })

    dispatchReconciling.value = false

    if (res.status === 'confirmed') {
        dispatchPendingSnapshot.value = null
        dispatchCleanupPendingEvidence.value = null
        dispatchCleanupPendingData.value = null
        dispatchRecoveryNotice.value = ''
        showDispatchPanel.value = false
        if (res.data) {
            transfer.value = res.data
        } else {
            await fetchDetail({ reconcileDispatchIfPending: false })
        }
        refreshPendingSnapshots()
        emit('mutated', { kind: 'dispatch', transfer: transfer.value })
        return
    }

    if (res.status === 'cleanup_failed' || res.status === 'marker_error') {
        dispatchCleanupPendingEvidence.value = res.evidence || null
        dispatchCleanupPendingData.value = res.data || null
        dispatchRecoveryNotice.value = `Pengiriman sudah terkonfirmasi di server, namun pembersihan snapshot lokal gagal (${res.error}). Setelah storage pulih, klik "Selesaikan Pembersihan (Tanpa POST)" tanpa POST tambahan.`
        return
    }

    if (res.status === 'not_found') {
        dispatchRecoveryNotice.value = res.error
        return
    }

    dispatchError.value = res.error || 'Gagal memeriksa status pengiriman.'
}

async function submitDispatch(isRetry = false) {
    if (dispatchSubmitting.value || dispatchReconciling.value || !transfer.value) return
    if (dispatchCleanupPendingEvidence.value) return
    dispatchError.value = ''
    dispatchConflictError.value = ''

    let payload
    if (isRetry && dispatchPendingSnapshot.value) {
        payload = dispatchPendingSnapshot.value.payload
    } else {
        const refTrimmed = dispatchReference.value.trim()
        if (refTrimmed.length > 255) {
            dispatchError.value = 'Referensi pengiriman maksimal 255 karakter.'
            return
        }
        payload = {
            client_request_id: dispatchClientRequestId.value,
            expected_version: Number(transfer.value.version),
            dispatch_reference: refTrimmed || null,
        }
    }

    dispatchSubmitting.value = true
    const result = await coordinateIwtActionSubmit({
        context: dispatchContext.value,
        payload,
        transferId: numericTransferId.value,
        isRetry,
        loadedConfirmedMarker: dispatchLoadedMarker.value,
        submitFn: async (body) => await dispatchInterWarehouseTransfer(props.companyId, numericTransferId.value, body),
    })
    dispatchSubmitting.value = false

    if (result.outcome === 'confirmed') {
        dispatchPendingSnapshot.value = null
        dispatchRecoveryNotice.value = ''
        showDispatchPanel.value = false
        transfer.value = result.data
        refreshPendingSnapshots()
        emit('mutated', { kind: 'dispatch', transfer: result.data })
        return
    }

    if (result.outcome === 'already_confirmed_elsewhere') {
        dispatchPendingSnapshot.value = null
        dispatchRecoveryNotice.value = ''
        showDispatchPanel.value = false
        await reloadAll()
        emit('mutated', { kind: 'dispatch', transfer: transfer.value })
        return
    }

    if (result.outcome === 'stale_confirmed_elsewhere') {
        dispatchConflictError.value = result.error
        return
    }

    if (result.outcome === 'cleanup_pending') {
        dispatchPendingSnapshot.value = result.snapshot
        dispatchCleanupPendingEvidence.value = result.evidence || null
        dispatchCleanupPendingData.value = result.data || null
        dispatchRecoveryNotice.value = result.error
        refreshPendingSnapshots()
        return
    }

    if (result.outcome === 'uncertain') {
        dispatchPendingSnapshot.value = result.snapshot
        refreshPendingSnapshots()
        dispatchRecoveryNotice.value = `Hasil konfirmasi pengiriman belum pasti (${result.error}). Snapshot UUID ${payload.client_request_id} dipertahankan. Periksa status terbaru atau klik Coba Lagi.`
        return
    }

    if (result.outcome === 'retry_rejected') {
        dispatchPendingSnapshot.value = result.snapshot
        refreshPendingSnapshots()
        if (result.status === 409) {
            dispatchConflictError.value = result.error
        } else {
            dispatchError.value = result.error
        }
        return
    }

    if (result.outcome === 'pending_snapshot_exists' || result.outcome === 'conflicting_pending_action') {
        refreshPendingSnapshots()
        dispatchRecoveryNotice.value = result.error
        return
    }

    if (result.outcome === 'rejected') {
        if (result.status === 409) {
            dispatchConflictError.value = result.error
        } else {
            dispatchError.value = result.error
        }
        dispatchClientRequestId.value = generateUuidV4()
        return
    }

    dispatchError.value = result.error
}

async function submitCancelDraft() {
    if (cancelSubmitting.value || !transfer.value) return
    cancelError.value = ''
    cancelConflictError.value = ''
    cancelLostOutcome.value = false

    cancelSubmitting.value = true
    try {
        const updated = await updateInterWarehouseTransfer(props.companyId, numericTransferId.value, {
            expected_version: Number(transfer.value.version),
            status: 'cancelled',
        })
        transfer.value = updated
        showCancelPanel.value = false
        emit('mutated', { kind: 'cancel', transfer: updated })
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal membatalkan draft transfer.')
        if (parsed.status === 409) {
            cancelConflictError.value = parsed.message
        } else if (isUnknownIwtOutcome(parsed)) {
            cancelLostOutcome.value = true
            cancelError.value = `Respons pembatalan hilang (${parsed.message}). Klik "Muat Ulang Detail" untuk memastikan status dokumen terbaru.`
        } else {
            cancelError.value = parsed.message
        }
    } finally {
        cancelSubmitting.value = false
    }
}

function handleCrossTabUpdate(msg) {
    if (!props.open || dispatchSubmitting.value || !msg) return
    if (Number(msg.companyId) !== Number(props.companyId)) return
    if (Number(msg.transferId || 0) === numericTransferId.value) {
        refreshPendingSnapshots()
        if (msg.type === 'confirmed') {
            crossTabStaleNotice.value = 'Tab lain baru saja mengonfirmasi perubahan pada transfer ini. Klik "Muat Ulang" untuk melihat data terbaru.'
        }
    }
}

function handleStorageEvent(event) {
    if (!props.open || !event?.key) return
    if (event.key.includes(`:u${currentUserId.value}:c${props.companyId}:`)) {
        refreshPendingSnapshots()
    }
}

watch(
    () => [props.open, props.companyId, numericTransferId.value, props.refreshKey],
    ([isOpen]) => {
        if (isOpen && numericTransferId.value) {
            showDispatchPanel.value = false
            showCancelPanel.value = false
            dispatchReference.value = ''
            dispatchClientRequestId.value = generateUuidV4()
            dispatchCleanupPendingEvidence.value = null
            dispatchCleanupPendingData.value = null
            dispatchError.value = ''
            dispatchConflictError.value = ''
            cancelError.value = ''
            cancelConflictError.value = ''
            cancelLostOutcome.value = false
            fetchDetail({ reconcileDispatchIfPending: true })
            fetchReceipts(1)
        } else if (!isOpen) {
            detailReqToken++
            receiptsReqToken++
            transfer.value = null
            receipts.value = []
        }
    },
    { immediate: true }
)

onMounted(() => {
    if (typeof window !== 'undefined') {
        window.addEventListener('storage', handleStorageEvent)
        if (typeof window.BroadcastChannel === 'function') {
            channel = new window.BroadcastChannel(IWT_CROSS_TAB_CHANNEL)
            channel.onmessage = (event) => handleCrossTabUpdate(event?.data)
        }
    }
})

onBeforeUnmount(() => {
    if (typeof window !== 'undefined') {
        window.removeEventListener('storage', handleStorageEvent)
    }
    if (channel) {
        channel.close()
        channel = null
    }
})
</script>

<template>
    <DocumentDetailModal
        v-if="open"
        :title="transfer ? `Detail Transfer ${transfer.transfer_number}` : 'Detail Transfer Antargudang'"
        :return-focus-to="returnFocusTo"
        @close="emit('close')"
    >
        <div class="space-y-5">
            <!-- Loading -->
            <div v-if="loading && !transfer" role="status" class="py-12 text-center text-xs text-slate-500 space-y-2">
                <Loader2 class="w-5 h-5 animate-spin text-[#014BAA] mx-auto" aria-hidden="true" />
                <div>Memuat detail transfer antargudang…</div>
            </div>

            <!-- Load Error -->
            <div
                v-else-if="loadError.message"
                role="alert"
                class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 space-y-2.5"
            >
                <div class="flex items-start gap-2">
                    <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                        <p class="font-semibold">
                            Gagal memuat detail transfer
                            <span v-if="loadError.status">(HTTP {{ loadError.status }})</span>
                        </p>
                        <p class="mt-0.5">{{ loadError.message }}</p>
                    </div>
                </div>
                <BaseButton variant="secondary" size="sm" @click="reloadAll">
                    <RefreshCw class="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Coba Lagi</span>
                </BaseButton>
            </div>

            <template v-else-if="transfer">
                <!-- Cross-Tab Stale Banner -->
                <div
                    v-if="crossTabStaleNotice"
                    role="status"
                    class="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2"
                >
                    <span>{{ crossTabStaleNotice }}</span>
                    <BaseButton variant="secondary" size="sm" @click="reloadAll">
                        <RefreshCw class="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Muat Ulang</span>
                    </BaseButton>
                </div>

                <!-- Pending Action Guard Notice -->
                <div
                    v-if="hasBlockingPendingOnTransfer && !hasPendingDispatchRecovery"
                    role="status"
                    class="rounded-xl border border-blue-200 bg-blue-50/80 p-3.5 text-xs text-slate-800 flex flex-wrap items-center justify-between gap-2"
                >
                    <span>
                        Ada tindakan tertunda yang belum terkonfirmasi pada transfer ini. Selesaikan pemulihan tindakan tersebut sebelum melakukan aksi baru.
                    </span>
                    <div class="flex flex-wrap items-center gap-2">
                        <BaseButton
                            v-if="hasPendingReceiveSnapshot"
                            variant="primary"
                            size="sm"
                            @click="emit('open-receive', transfer)"
                        >
                            <span>Lanjutkan Pemulihan Penerimaan</span>
                        </BaseButton>
                        <BaseButton
                            v-if="hasPendingReverseDispatchSnapshot"
                            variant="danger"
                            size="sm"
                            @click="emit('open-reverse-dispatch', transfer)"
                        >
                            <span>Lanjutkan Pemulihan Balik Kirim</span>
                        </BaseButton>
                    </div>
                </div>

                <!-- Header Identity -->
                <div class="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-slate-100 pb-4">
                    <div class="space-y-1">
                        <div class="flex flex-wrap items-center gap-2">
                            <h3 class="text-lg font-semibold text-slate-900 font-mono">
                                {{ transfer.transfer_number }}
                            </h3>
                            <StatusBadge :variant="statusMeta.variant" :label="statusMeta.label" size="sm" :dot="false" />
                            <span class="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600">
                                v{{ transfer.version }}
                            </span>
                        </div>
                        <p class="text-xs text-slate-500">
                            Dibuat oleh <span class="font-medium text-slate-700">{{ transfer.created_by_user?.name || '-' }}</span>
                            <template v-if="transfer.dispatched_at">
                                · Dikirim pada <span class="font-medium text-slate-700">{{ formatDateTime(transfer.dispatched_at) }}</span>
                                oleh <span class="font-medium text-slate-700">{{ transfer.dispatched_by_user?.name || '-' }}</span>
                            </template>
                        </p>
                        <p v-if="transfer.dispatch_reference" class="text-xs text-slate-600">
                            Referensi kirim: <span class="font-medium text-slate-800">{{ transfer.dispatch_reference }}</span>
                        </p>
                    </div>

                    <div class="flex flex-wrap items-center gap-2">
                        <button
                            v-if="showDispatchLedgerLink"
                            type="button"
                            class="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-[#014BAA] hover:bg-blue-100 transition-colors cursor-pointer"
                            @click="emit('open-ledger-posting', { sourceType: 'stock_inter_warehouse_dispatch', postingId: transfer.dispatch_stock_posting_id })"
                        >
                            <span>Posting Kirim #{{ transfer.dispatch_stock_posting_id }}</span>
                            <ArrowUpRight class="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <span
                            v-if="showTransferReversalId"
                            class="inline-flex items-center rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700"
                        >
                            Reversal #{{ transfer.stock_reversal_id }}
                        </span>
                        <BaseButton variant="secondary" size="sm" :disabled="loading" @click="reloadAll">
                            <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': loading }" aria-hidden="true" />
                            <span>Muat Ulang</span>
                        </BaseButton>
                    </div>
                </div>

                <!-- Route Summary: Origin -> Transit -> Destination -->
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div class="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5 space-y-1">
                        <p class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Gudang &amp; Lokasi Asal</p>
                        <p class="text-sm font-semibold text-slate-900">{{ formatEntityLabel(transfer.source_warehouse, 'Gudang') }}</p>
                        <p class="text-xs text-slate-600">
                            {{ formatEntityLabel(transfer.source_location, 'Lokasi') }}
                            <span v-if="transfer.source_location?.type" class="text-slate-400">
                                ({{ formatLocationType(transfer.source_location.type) }})
                            </span>
                        </p>
                    </div>

                    <div class="rounded-xl border border-blue-200/70 bg-blue-50/40 p-3.5 space-y-1">
                        <div class="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#014BAA]">
                            <Truck class="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Lokasi Transit</span>
                        </div>
                        <p v-if="transfer.transit_location" class="text-sm font-semibold text-slate-900">
                            {{ formatEntityLabel(transfer.transit_location, 'Transit') }}
                        </p>
                        <p v-else class="text-xs text-slate-500">
                            Ditetapkan otomatis oleh backend saat konfirmasi kirim.
                        </p>
                        <p v-if="transfer.transit_location?.type" class="text-xs text-slate-500">
                            Tipe: {{ formatLocationType(transfer.transit_location.type) }}
                        </p>
                    </div>

                    <div class="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5 space-y-1">
                        <p class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Gudang &amp; Lokasi Tujuan</p>
                        <p class="text-sm font-semibold text-slate-900">{{ formatEntityLabel(transfer.destination_warehouse, 'Gudang') }}</p>
                        <p class="text-xs text-slate-600">
                            {{ formatEntityLabel(transfer.destination_location, 'Lokasi') }}
                            <span v-if="transfer.destination_location?.type" class="text-slate-400">
                                ({{ formatLocationType(transfer.destination_location.type) }})
                            </span>
                        </p>
                    </div>
                </div>

                <!-- Note -->
                <div v-if="transfer.note" class="rounded-xl border border-slate-200/80 bg-white p-3.5 text-xs text-slate-700">
                    <span class="font-semibold text-slate-600">Catatan:</span> {{ transfer.note }}
                </div>

                <!-- Action Buttons (strictly gated by resource flags) -->
                <div
                    v-if="transfer.can_edit || transfer.can_cancel || transfer.can_dispatch || transfer.can_receive || transfer.can_reverse"
                    class="flex flex-wrap items-center gap-2 pt-1"
                >
                    <BaseButton
                        v-if="transfer.can_dispatch"
                        variant="primary"
                        size="sm"
                        :disabled="hasBlockingPendingOnTransfer && !hasPendingDispatchRecovery"
                        @click="showDispatchPanel = !showDispatchPanel; showCancelPanel = false"
                    >
                        <Send class="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Konfirmasi Kirim</span>
                    </BaseButton>

                    <BaseButton
                        v-if="transfer.can_edit"
                        variant="secondary"
                        size="sm"
                        :disabled="hasBlockingPendingOnTransfer"
                        @click="emit('edit-draft', transfer)"
                    >
                        <Pencil class="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Edit Draft</span>
                    </BaseButton>

                    <BaseButton
                        v-if="transfer.can_cancel"
                        variant="danger"
                        size="sm"
                        :disabled="hasBlockingPendingOnTransfer"
                        @click="showCancelPanel = !showCancelPanel; showDispatchPanel = false"
                    >
                        <Ban class="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Batalkan Draft</span>
                    </BaseButton>

                    <BaseButton
                        v-if="transfer.can_receive"
                        variant="primary"
                        size="sm"
                        :disabled="hasBlockingPendingOnTransfer && !hasPendingReceiveSnapshot"
                        @click="emit('open-receive', transfer)"
                    >
                        <PackageCheck class="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Catat Penerimaan</span>
                    </BaseButton>

                    <BaseButton
                        v-if="transfer.can_reverse"
                        variant="danger"
                        size="sm"
                        :disabled="hasBlockingPendingOnTransfer && !hasPendingReverseDispatchSnapshot"
                        @click="emit('open-reverse-dispatch', transfer)"
                    >
                        <RotateCcw class="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Balikkan Pengiriman</span>
                    </BaseButton>
                </div>

                <!-- Inline Confirm Dispatch Panel -->
                <div
                    v-if="showDispatchPanel && (transfer.can_dispatch || hasPendingDispatchRecovery)"
                    class="rounded-xl border border-blue-200 bg-blue-50/50 p-4 space-y-3"
                >
                    <div class="space-y-1">
                        <p class="text-sm font-semibold text-[#014BAA]">Konfirmasi Pengiriman (Asal → Transit)</p>
                        <p class="text-xs text-slate-600">
                            Mengonfirmasi pengiriman memposting pengurangan stok lokasi asal dan penambahan ke lokasi Transit gudang asal.
                            Versi acuan: <span class="font-mono font-semibold">v{{ transfer.version }}</span>.
                        </p>
                    </div>

                    <div v-if="dispatchConflictError" role="alert" class="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 space-y-2">
                        <p class="font-semibold">Konflik Versi / Status (409): {{ dispatchConflictError }}</p>
                        <BaseButton variant="secondary" size="sm" @click="reloadAll">
                            <RefreshCw class="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Muat Ulang Detail</span>
                        </BaseButton>
                    </div>

                    <div v-if="dispatchRecoveryNotice" role="status" class="rounded-lg border border-blue-200 bg-white p-3 text-xs text-slate-800 space-y-2">
                        <p class="font-semibold text-[#014BAA]">Pemulihan Pengiriman Tertunda</p>
                        <p>{{ dispatchRecoveryNotice }}</p>
                        <p v-if="dispatchPendingSnapshot || dispatchCleanupPendingEvidence" class="font-mono text-[11px] text-slate-600">
                            UUID Asli: {{ dispatchPendingSnapshot?.payload?.client_request_id || dispatchCleanupPendingEvidence?.clientRequestId }}
                            <template v-if="dispatchPendingSnapshot"> · Versi Asli: v{{ dispatchPendingSnapshot.payload.expected_version }}</template>
                        </p>
                        <div class="flex flex-wrap gap-2">
                            <BaseButton variant="secondary" size="sm" :disabled="dispatchReconciling || dispatchSubmitting" @click="reconcilePendingDispatch">
                                <Loader2 v-if="dispatchReconciling" class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                                <RefreshCw v-else class="w-3.5 h-3.5" aria-hidden="true" />
                                <span>{{ dispatchCleanupPendingEvidence ? 'Selesaikan Pembersihan (Tanpa POST)' : 'Periksa Status Terbaru' }}</span>
                            </BaseButton>
                            <BaseButton v-if="!dispatchCleanupPendingEvidence" variant="primary" size="sm" :disabled="dispatchSubmitting || dispatchReconciling" @click="submitDispatch(true)">
                                <Loader2 v-if="dispatchSubmitting" class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                                <RotateCcw v-else class="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Coba Lagi dengan UUID Asli</span>
                            </BaseButton>
                        </div>
                    </div>

                    <div v-if="dispatchError" role="alert" class="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                        {{ dispatchError }}
                    </div>

                    <div>
                        <label for="iwt-dispatch-ref" class="block text-xs font-medium text-slate-700 mb-1">
                            Referensi Pengiriman / Surat Jalan Internal (Opsional)
                        </label>
                        <input
                            id="iwt-dispatch-ref"
                            v-model="dispatchReference"
                            type="text"
                            maxlength="255"
                            :disabled="dispatchSubmitting || hasPendingDispatchRecovery"
                            placeholder="Contoh: SJ-INT-2026-01"
                            class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-50"
                        />
                    </div>

                    <div v-if="!hasPendingDispatchRecovery" class="flex flex-wrap items-center gap-2">
                        <BaseButton variant="primary" size="sm" :disabled="dispatchSubmitting" @click="submitDispatch(false)">
                            <Loader2 v-if="dispatchSubmitting" class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            <Send v-else class="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Ya, Konfirmasi Kirim</span>
                        </BaseButton>
                        <BaseButton variant="secondary" size="sm" :disabled="dispatchSubmitting" @click="showDispatchPanel = false">
                            Batal
                        </BaseButton>
                    </div>
                </div>

                <!-- Inline Cancel Draft Panel -->
                <div
                    v-if="showCancelPanel && transfer.can_cancel"
                    class="rounded-xl border border-rose-200 bg-rose-50/70 p-4 space-y-3"
                >
                    <p class="text-sm font-semibold text-rose-900">Konfirmasi Pembatalan Draft</p>
                    <p class="text-xs text-rose-800">
                        Draft yang dibatalkan tidak dapat diedit atau dikirim lagi. Tidak ada mutasi stok yang terjadi.
                    </p>
                    <div v-if="cancelConflictError" role="alert" class="rounded-lg border border-rose-300 bg-white p-3 text-xs text-rose-800 space-y-2">
                        <p class="font-semibold">Konflik Versi / Status (409): {{ cancelConflictError }}</p>
                        <BaseButton variant="secondary" size="sm" @click="reloadAll">
                            <RefreshCw class="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Muat Ulang Detail</span>
                        </BaseButton>
                    </div>
                    <div v-if="cancelError" role="alert" class="rounded-lg border border-rose-300 bg-white p-3 text-xs text-rose-800 space-y-2">
                        <p>{{ cancelError }}</p>
                        <BaseButton v-if="cancelLostOutcome" variant="secondary" size="sm" @click="reloadAll">
                            <RefreshCw class="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Muat Ulang Detail</span>
                        </BaseButton>
                    </div>
                    <div class="flex flex-wrap items-center gap-2">
                        <BaseButton variant="danger" size="sm" :disabled="cancelSubmitting" @click="submitCancelDraft">
                            <Loader2 v-if="cancelSubmitting" class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            <Ban v-else class="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Ya, Batalkan Draft</span>
                        </BaseButton>
                        <BaseButton variant="secondary" size="sm" :disabled="cancelSubmitting" @click="showCancelPanel = false">
                            Tutup
                        </BaseButton>
                    </div>
                </div>

                <!-- Lines Breakdown -->
                <section class="space-y-2.5" aria-label="Rincian barang transfer">
                    <div class="flex items-center justify-between gap-2">
                        <h4 class="text-sm font-semibold text-slate-900">Rincian Kuantitas per Baris</h4>
                        <span class="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-600 tabular-nums">
                            {{ transfer.lines?.length || 0 }} barang
                        </span>
                    </div>

                    <div class="hidden sm:block rounded-xl border border-slate-200/80 overflow-hidden">
                        <BaseTable :columns="lineColumns" min-width="580px" label="Rincian baris transfer antargudang">
                            <tr v-for="line in transfer.lines || []" :key="line.id">
                                <td>
                                    <p class="font-medium text-slate-900">{{ formatEntityLabel(line.item, 'Item') }}</p>
                                    <p class="text-xs text-slate-500">{{ line.unit?.code || line.unit?.name || '-' }}</p>
                                </td>
                                <td class="text-right tabular-nums text-slate-600 whitespace-nowrap">
                                    {{ formatStockQuantity(line.planned_quantity ?? line.quantity, line.unit?.code || '') }}
                                </td>
                                <td class="text-right tabular-nums text-slate-800 whitespace-nowrap">
                                    {{ formatStockQuantity(line.shipped_quantity, line.unit?.code || '') }}
                                </td>
                                <td class="text-right font-medium tabular-nums text-emerald-700 whitespace-nowrap">
                                    {{ formatStockQuantity(line.received_quantity, line.unit?.code || '') }}
                                </td>
                                <td class="text-right font-medium tabular-nums text-amber-700 whitespace-nowrap">
                                    {{ formatStockQuantity(line.remaining_quantity, line.unit?.code || '') }}
                                </td>
                            </tr>
                        </BaseTable>
                    </div>

                    <div class="space-y-2.5 sm:hidden">
                        <article
                            v-for="line in transfer.lines || []"
                            :key="`m-line-${line.id}`"
                            class="rounded-xl border border-slate-200/80 p-3.5 space-y-2"
                        >
                            <p class="text-sm font-medium text-slate-900">{{ formatEntityLabel(line.item, 'Item') }}</p>
                            <dl class="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2.5 text-xs tabular-nums">
                                <div>
                                    <dt class="text-slate-500">Direncanakan</dt>
                                    <dd class="font-medium text-slate-700">{{ formatStockQuantity(line.planned_quantity ?? line.quantity, line.unit?.code || '') }}</dd>
                                </div>
                                <div>
                                    <dt class="text-slate-500">Dikirim</dt>
                                    <dd class="font-medium text-slate-900">{{ formatStockQuantity(line.shipped_quantity, line.unit?.code || '') }}</dd>
                                </div>
                                <div>
                                    <dt class="text-emerald-700">Diterima</dt>
                                    <dd class="font-semibold text-emerald-700">{{ formatStockQuantity(line.received_quantity, line.unit?.code || '') }}</dd>
                                </div>
                                <div>
                                    <dt class="text-amber-700">Tersisa</dt>
                                    <dd class="font-semibold text-amber-700">{{ formatStockQuantity(line.remaining_quantity, line.unit?.code || '') }}</dd>
                                </div>
                            </dl>
                        </article>
                    </div>
                </section>

                <!-- Receipts History (IWR) -->
                <section class="space-y-3 border-t border-slate-100 pt-4" aria-label="Histori penerimaan IWR">
                    <div class="flex items-center justify-between gap-2">
                        <h4 class="text-sm font-semibold text-slate-900">Histori Penerimaan (IWR)</h4>
                        <span class="text-xs text-slate-500 tabular-nums">{{ receiptsPagination.total }} dokumen</span>
                    </div>

                    <div v-if="receiptsError" role="alert" class="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 flex items-center justify-between gap-2">
                        <span>{{ receiptsError }}</span>
                        <BaseButton variant="secondary" size="sm" @click="fetchReceipts(receiptsPagination.current_page || 1)">
                            Coba Lagi
                        </BaseButton>
                    </div>

                    <div v-else-if="receiptsLoading && receipts.length === 0" class="py-6 text-center text-xs text-slate-500">
                        Memuat histori penerimaan…
                    </div>

                    <div v-else-if="receipts.length === 0" class="rounded-xl border border-slate-200/80 bg-slate-50/50 p-5 text-center text-xs text-slate-500">
                        Belum ada dokumen penerimaan (IWR) untuk transfer ini.
                    </div>

                    <template v-else>
                        <div class="hidden sm:block rounded-xl border border-slate-200/80 overflow-hidden">
                            <BaseTable :columns="receiptColumns" min-width="640px" label="Histori penerimaan antargudang">
                                <tr v-for="rec in receipts" :key="rec.id">
                                    <td>
                                        <button
                                            type="button"
                                            class="font-mono text-xs font-semibold text-[#014BAA] hover:underline cursor-pointer"
                                            @click="emit('open-preview-receipt', { receiptId: rec.id, transfer })"
                                        >
                                            {{ rec.receipt_number }}
                                        </button>
                                    </td>
                                    <td>
                                        <StatusBadge
                                            :variant="getIwrStatusMeta(rec.status).variant"
                                            :label="getIwrStatusMeta(rec.status).label"
                                            size="sm"
                                            :dot="false"
                                        />
                                    </td>
                                    <td class="text-xs text-slate-600">
                                        <p>{{ rec.received_at ? formatDateTime(rec.received_at) : '-' }}</p>
                                        <p class="text-slate-400">{{ rec.received_by_user?.name || '-' }}</p>
                                    </td>
                                    <td>
                                        <button
                                            v-if="rec.can_view_ledger && canAccessLedger && rec.stock_posting_id"
                                            type="button"
                                            class="inline-flex items-center gap-1 text-xs font-medium text-[#014BAA] hover:underline cursor-pointer"
                                            @click="emit('open-ledger-posting', { sourceType: 'stock_inter_warehouse_receipt', postingId: rec.stock_posting_id })"
                                        >
                                            <span>Posting #{{ rec.stock_posting_id }}</span>
                                            <ArrowUpRight class="w-3 h-3" aria-hidden="true" />
                                        </button>
                                        <span v-else class="text-xs text-slate-400">—</span>
                                    </td>
                                    <td class="text-right whitespace-nowrap">
                                        <div class="inline-flex items-center justify-end gap-1.5">
                                            <BaseButton
                                                variant="secondary"
                                                size="sm"
                                                @click="emit('open-preview-receipt', { receiptId: rec.id, transfer })"
                                            >
                                                <Eye class="w-3.5 h-3.5" aria-hidden="true" />
                                                <span>Preview</span>
                                            </BaseButton>
                                            <BaseButton
                                                v-if="rec.can_reverse || pendingReverseReceiptIds.has(Number(rec.id))"
                                                variant="danger"
                                                size="sm"
                                                :disabled="hasBlockingPendingOnTransfer && !pendingReverseReceiptIds.has(Number(rec.id))"
                                                @click="emit('open-reverse-receipt', { receipt: rec, transfer })"
                                            >
                                                <RotateCcw class="w-3.5 h-3.5" aria-hidden="true" />
                                                <span>{{ pendingReverseReceiptIds.has(Number(rec.id)) ? 'Pulihkan Balik' : 'Balikkan' }}</span>
                                            </BaseButton>
                                        </div>
                                    </td>
                                </tr>
                            </BaseTable>
                        </div>

                        <div class="space-y-2.5 sm:hidden">
                            <article
                                v-for="rec in receipts"
                                :key="`m-rec-${rec.id}`"
                                class="rounded-xl border border-slate-200/80 p-3.5 space-y-2"
                            >
                                <div class="flex items-center justify-between gap-2">
                                    <button
                                        type="button"
                                        class="font-mono text-xs font-semibold text-[#014BAA] hover:underline cursor-pointer"
                                        @click="emit('open-preview-receipt', { receiptId: rec.id, transfer })"
                                    >
                                        {{ rec.receipt_number }}
                                    </button>
                                    <StatusBadge
                                        :variant="getIwrStatusMeta(rec.status).variant"
                                        :label="getIwrStatusMeta(rec.status).label"
                                        size="sm"
                                        :dot="false"
                                    />
                                </div>
                                <p class="text-xs text-slate-500">
                                    {{ rec.received_at ? formatDateTime(rec.received_at) : '-' }} · {{ rec.received_by_user?.name || '-' }}
                                </p>
                                <div class="flex flex-wrap items-center gap-2 pt-1">
                                    <BaseButton
                                        variant="secondary"
                                        size="sm"
                                        @click="emit('open-preview-receipt', { receiptId: rec.id, transfer })"
                                    >
                                        <Eye class="w-3.5 h-3.5" aria-hidden="true" />
                                        <span>Preview</span>
                                    </BaseButton>
                                    <BaseButton
                                        v-if="rec.can_reverse || pendingReverseReceiptIds.has(Number(rec.id))"
                                        variant="danger"
                                        size="sm"
                                        :disabled="hasBlockingPendingOnTransfer && !pendingReverseReceiptIds.has(Number(rec.id))"
                                        @click="emit('open-reverse-receipt', { receipt: rec, transfer })"
                                    >
                                        <RotateCcw class="w-3.5 h-3.5" aria-hidden="true" />
                                        <span>{{ pendingReverseReceiptIds.has(Number(rec.id)) ? 'Pulihkan Balik' : 'Balikkan' }}</span>
                                    </BaseButton>
                                </div>
                            </article>
                        </div>

                        <Pagination
                            v-if="receiptsPagination.last_page > 1"
                            :pagination="receiptsPagination"
                            @change-page="fetchReceipts"
                        />
                    </template>
                </section>
            </template>
        </div>
    </DocumentDetailModal>
</template>
