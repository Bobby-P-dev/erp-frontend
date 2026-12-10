<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import {
    PackagePlus,
    Factory,
    Undo2,
    ShieldCheck,
    ArrowRightLeft,
    RotateCcw,
    Lock,
    Unlock,
    AlertCircle,
    RefreshCw,
    ExternalLink,
    ChevronDown,
    ChevronUp,
} from '@lucide/vue'
import WorkOrderOperationFormModal from './WorkOrderOperationFormModal.vue'
import {
    canLookupInventoryCatalog,
    listCatalogWarehouseLocations,
    listCatalogStockItems,
    listWorkOrderMaterialIssues,
    listWorkOrderProductionBatches,
    listWorkOrderMaterialReturns,
    listProductionBatchQcResults,
    listProductionBatchPutaways,
    listWorkOrderProductionReversals,
    listWorkOrderClosureEvents,
    createWorkOrderMaterialIssue,
    createWorkOrderProductionBatch,
    createWorkOrderMaterialReturn,
    createProductionBatchQcResult,
    createProductionBatchPutaway,
    createWorkOrderProductionReversal,
    closeManufacturingWorkOrder,
    reopenManufacturingWorkOrder,
} from '../../../services/manufacturingServices.js'
import { extractApiError } from '../../../services/stockInventoryServices.js'
import { formatStockQuantity } from '../../../utils/stockQuantity.js'
import {
    parsePositiveSafeId,
    isUnknownManufacturingOutcome,
    isReplayAccessBlockedOutcome,
    shouldClearPendingCreateOnError,
} from '../../../utils/manufacturing.js'
import {
    PRODUCTION_ACTION_LABELS,
    REVERSAL_SOURCE_TYPE_LABELS,
    PRODUCTION_LEDGER_SOURCE_TYPES,
    resolveWorkOrderCapabilities,
    isPositiveDecimal4,
    getWorkOrderCloseBlockers,
    listPendingProductionOperationsForWorkOrder,
    markPendingProductionOperationUncertain,
    clearPendingProductionOperation,
    withPendingProductionOperationMutex,
    subscribePendingProductionOperationsForWorkOrder,
} from '../../../utils/manufacturingProduction.js'
import { showSuccess, showError } from '../../../utils/swal.js'

const props = defineProps({
    companyId: { type: [Number, String], required: true },
    userId: { type: [Number, String], default: null },
    authStore: { type: Object, required: true },
    workOrder: { type: Object, required: true },
    activeDetailTab: { type: String, default: 'summary' },
})

const emit = defineEmits(['refresh-wo', 'scope-lost'])

const capabilities = computed(() => resolveWorkOrderCapabilities(props.workOrder))
const canAccessLedger = computed(() => canLookupInventoryCatalog(props.authStore))
const closeBlockers = computed(() => getWorkOrderCloseBlockers(props.workOrder))

const showQcSummary = computed(() =>
    isPositiveDecimal4(props.workOrder?.quantity_pending_qc)
    || isPositiveDecimal4(props.workOrder?.quantity_passed_pending_putaway)
    || isPositiveDecimal4(props.workOrder?.quantity_failed)
    || capabilities.value.canInspectProduction
    || capabilities.value.canPutawayProduction
    || (historyState.value.production_batches?.data || []).some((b) => b.qc_required)
)

const hasAnyLocationDependentAction = computed(() =>
    capabilities.value.canIssueMaterials
    || capabilities.value.canPostProductionBatches
    || capabilities.value.canReturnMaterials
    || capabilities.value.canInspectProduction
    || capabilities.value.canPutawayProduction
)

// Lookup state (locations & stock items for allows_fraction)
const locations = ref([])
const locationsLoading = ref(false)
const locationLookupError = ref('')
const stockItemsById = ref(new Map())
let lookupSeq = 0

// Pending operational actions for this WO
const pendingOperations = ref([])
const retryingKey = ref('')
const pendingReplayErrors = ref({})
let contextEpoch = 0
let unmounted = false
let unsubscribePending = () => {}

// Operation form modal state
const opFormOpen = ref(false)
const opFormAction = ref('')
const opFormBatch = ref(null)
const opFormReversalTarget = ref(null)

// Paginated History Tabs (lazy-loaded on demand)
const HISTORY_TABS = [
    { id: 'material_issues', label: 'Pengeluaran Bahan' },
    { id: 'production_batches', label: 'Batch Produksi & QC' },
    { id: 'material_returns', label: 'Pengembalian Bahan' },
    { id: 'production_reversals', label: 'Pembalikan Produksi' },
    { id: 'closure_events', label: 'Penutupan & Pembukaan' },
]

const activeHistoryTab = ref('')
const historyState = ref({
    material_issues: { loaded: false, loading: false, error: '', data: [], meta: { current_page: 1, last_page: 1, total: 0 } },
    production_batches: { loaded: false, loading: false, error: '', data: [], meta: { current_page: 1, last_page: 1, total: 0 } },
    material_returns: { loaded: false, loading: false, error: '', data: [], meta: { current_page: 1, last_page: 1, total: 0 } },
    production_reversals: { loaded: false, loading: false, error: '', data: [], meta: { current_page: 1, last_page: 1, total: 0 } },
    closure_events: { loaded: false, loading: false, error: '', data: [], meta: { current_page: 1, last_page: 1, total: 0 } },
})
const historySeq = {
    material_issues: 0,
    production_batches: 0,
    material_returns: 0,
    production_reversals: 0,
    closure_events: 0,
}

// Per-batch QC & Putaway lazy sub-histories
const expandedBatchIds = ref({})
const batchSubHistory = ref({})
const batchSubSeq = {}

function isSameContext(reqUserId, reqCompanyId, reqWorkOrderId, reqEpoch) {
    return !unmounted
        && reqEpoch === contextEpoch
        && parsePositiveSafeId(props.userId) === reqUserId
        && parsePositiveSafeId(props.companyId) === reqCompanyId
        && parsePositiveSafeId(props.workOrder?.id) === reqWorkOrderId
}

function syncPendingOperations() {
    pendingOperations.value = listPendingProductionOperationsForWorkOrder(
        props.userId,
        props.companyId,
        props.workOrder?.id,
    )
    const activeKeys = new Set(pendingOperations.value.map((r) => r.key))
    for (const k of Object.keys(pendingReplayErrors.value)) {
        if (!activeKeys.has(k)) delete pendingReplayErrors.value[k]
    }
}

function bindPendingSync() {
    unsubscribePending()
    if (!props.workOrder?.id) {
        pendingOperations.value = []
        return
    }
    unsubscribePending = subscribePendingProductionOperationsForWorkOrder(
        props.userId,
        props.companyId,
        props.workOrder.id,
        (records) => {
            pendingOperations.value = records
            const activeKeys = new Set(records.map((r) => r.key))
            for (const k of Object.keys(pendingReplayErrors.value)) {
                if (!activeKeys.has(k)) delete pendingReplayErrors.value[k]
            }
        },
    )
    syncPendingOperations()
}

function resetHistories() {
    for (const key of Object.keys(historyState.value)) {
        historySeq[key]++
        historyState.value[key] = {
            loaded: false,
            loading: false,
            error: '',
            data: [],
            meta: { current_page: 1, last_page: 1, total: 0 },
        }
    }
    expandedBatchIds.value = {}
    batchSubHistory.value = {}
}

async function fetchOperationalLookups() {
    const cid = parsePositiveSafeId(props.companyId)
    const wid = parsePositiveSafeId(props.workOrder?.warehouse_id)
    const woId = parsePositiveSafeId(props.workOrder?.id)
    if (!cid || !wid || !woId) return
    const seq = ++lookupSeq
    const reqEpoch = contextEpoch
    const reqUserId = parsePositiveSafeId(props.userId)

    locations.value = []
    locationLookupError.value = ''
    stockItemsById.value = new Map()

    if (!canAccessLedger.value) {
        locationLookupError.value = 'Akses daftar lokasi gudang ditolak (403). Diperlukan izin warehouse-master.read untuk memilih lokasi.'
        return
    }

    locationsLoading.value = true
    try {
        const [locRes, stockRes] = await Promise.allSettled([
            listCatalogWarehouseLocations(cid, wid),
            listCatalogStockItems(cid, { page: 1, per_page: 100 }),
        ])
        if (seq !== lookupSeq || !isSameContext(reqUserId, cid, woId, reqEpoch)) return

        if (locRes.status === 'fulfilled') {
            locations.value = locRes.value
        } else {
            const parsed = extractApiError(locRes.reason, 'Gagal memuat daftar lokasi gudang.')
            locationLookupError.value = parsed.status === 403
                ? 'Akses daftar lokasi gudang ditolak (403). Diperlukan izin warehouse-master.read.'
                : parsed.message
        }

        if (stockRes.status === 'fulfilled') {
            const map = new Map()
            for (const item of stockRes.value.data || []) {
                const sid = parsePositiveSafeId(item?.id)
                if (sid) map.set(sid, item)
            }
            stockItemsById.value = map
        }
    } finally {
        if (seq === lookupSeq) locationsLoading.value = false
    }
}

watch(
    () => [props.companyId, props.userId, props.workOrder?.id, props.workOrder?.warehouse_id],
    ([nextCid, nextUid, nextWoId], [prevCid, prevUid, prevWoId] = []) => {
        const identityChanged = String(nextCid) !== String(prevCid)
            || String(nextUid) !== String(prevUid)
            || String(nextWoId) !== String(prevWoId)
        if (!identityChanged) return

        contextEpoch++
        lookupSeq++
        opFormOpen.value = false
        opFormAction.value = ''
        opFormBatch.value = null
        opFormReversalTarget.value = null
        pendingReplayErrors.value = {}
        activeHistoryTab.value = ''
        resetHistories()
        bindPendingSync()
        if (hasAnyLocationDependentAction.value) {
            fetchOperationalLookups()
        }
    },
    { immediate: true },
)

onBeforeUnmount(() => {
    unmounted = true
    contextEpoch++
    unsubscribePending()
})

async function loadHistoryTab(tabId, page = 1) {
    const cid = parsePositiveSafeId(props.companyId)
    const wid = parsePositiveSafeId(props.workOrder?.id)
    const uid = parsePositiveSafeId(props.userId)
    if (!cid || !wid || !historyState.value[tabId]) return

    const reqEpoch = contextEpoch
    const seq = ++historySeq[tabId]
    historyState.value[tabId].loading = true
    historyState.value[tabId].error = ''

    try {
        let res
        if (tabId === 'material_issues') {
            res = await listWorkOrderMaterialIssues(cid, wid, { page, per_page: 25 })
        } else if (tabId === 'production_batches') {
            res = await listWorkOrderProductionBatches(cid, wid, { page, per_page: 25 })
        } else if (tabId === 'material_returns') {
            res = await listWorkOrderMaterialReturns(cid, wid, { page, per_page: 25 })
        } else if (tabId === 'production_reversals') {
            res = await listWorkOrderProductionReversals(cid, wid, { page, per_page: 25 })
        } else if (tabId === 'closure_events') {
            res = await listWorkOrderClosureEvents(cid, wid, { page, per_page: 25 })
        }
        if (seq !== historySeq[tabId] || !isSameContext(uid, cid, wid, reqEpoch)) return
        historyState.value[tabId].data = res.data
        historyState.value[tabId].meta = res.meta
        historyState.value[tabId].loaded = true
    } catch (err) {
        if (seq !== historySeq[tabId] || !isSameContext(uid, cid, wid, reqEpoch)) return
        historyState.value[tabId].error = extractApiError(err, 'Gagal memuat histori produksi.').message
    } finally {
        if (seq === historySeq[tabId]) {
            historyState.value[tabId].loading = false
        }
    }
}

function selectHistoryTab(tabId) {
    activeHistoryTab.value = tabId
    if (!historyState.value[tabId]?.loaded && !historyState.value[tabId]?.loading) {
        loadHistoryTab(tabId, 1)
    }
}

async function ensureProductionBatchesLoaded() {
    if (!historyState.value.production_batches.loaded && !historyState.value.production_batches.loading) {
        await loadHistoryTab('production_batches', 1)
    }
}

async function openQuickBatchAction(actionType) {
    await ensureProductionBatchesLoaded()
    const batches = historyState.value.production_batches.data || []
    const eligible = batches.filter((b) => {
        if (!b.qc_required || b.is_reversed) return false
        if (actionType === 'qc_result') return isPositiveDecimal4(b.quantity_pending_qc)
        if (actionType === 'putaway') return isPositiveDecimal4(b.quantity_passed_pending_putaway)
        return false
    })
    if (eligible.length === 1) {
        openActionModal(actionType, { batch: eligible[0] })
    }
}

function handleHistoryTabKeydown(event, idx) {
    let nextIdx = null
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % HISTORY_TABS.length
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + HISTORY_TABS.length) % HISTORY_TABS.length
    else if (event.key === 'Home') nextIdx = 0
    else if (event.key === 'End') nextIdx = HISTORY_TABS.length - 1
    if (nextIdx === null) return
    event.preventDefault()
    const nextTab = HISTORY_TABS[nextIdx]
    selectHistoryTab(nextTab.id)
    const btn = event.currentTarget?.parentElement?.querySelector(`[data-testid="wo-history-tab-${nextTab.id}"]`)
    btn?.focus()
}

watch(
    () => props.activeDetailTab,
    (tab) => {
        if (tab === 'production') {
            ensureProductionBatchesLoaded()
        }
    },
    { immediate: true }
)

async function loadBatchSubHistory(batchId, kind, page = 1) {
    const cid = parsePositiveSafeId(props.companyId)
    const wid = parsePositiveSafeId(props.workOrder?.id)
    const uid = parsePositiveSafeId(props.userId)
    const bid = parsePositiveSafeId(batchId)
    if (!cid || !wid || !bid) return

    const reqEpoch = contextEpoch
    const seqKey = `${bid}:${kind}`
    const seq = (batchSubSeq[seqKey] = (batchSubSeq[seqKey] || 0) + 1)

    if (!batchSubHistory.value[bid]) {
        batchSubHistory.value[bid] = {
            qc: { loaded: false, loading: false, error: '', data: [], meta: { current_page: 1, last_page: 1, total: 0 } },
            putaways: { loaded: false, loading: false, error: '', data: [], meta: { current_page: 1, last_page: 1, total: 0 } },
        }
    }

    batchSubHistory.value[bid][kind].loading = true
    batchSubHistory.value[bid][kind].error = ''

    try {
        const res = kind === 'qc'
            ? await listProductionBatchQcResults(cid, wid, bid, { page, per_page: 25 })
            : await listProductionBatchPutaways(cid, wid, bid, { page, per_page: 25 })
        if (seq !== batchSubSeq[seqKey] || !isSameContext(uid, cid, wid, reqEpoch)) return
        batchSubHistory.value[bid][kind].data = res.data
        batchSubHistory.value[bid][kind].meta = res.meta
        batchSubHistory.value[bid][kind].loaded = true
    } catch (err) {
        if (seq !== batchSubSeq[seqKey] || !isSameContext(uid, cid, wid, reqEpoch)) return
        batchSubHistory.value[bid][kind].error = extractApiError(err, 'Gagal memuat sub-histori batch.').message
    } finally {
        if (seq === batchSubSeq[seqKey] && batchSubHistory.value[bid]?.[kind]) {
            batchSubHistory.value[bid][kind].loading = false
        }
    }
}

function toggleBatchSubHistory(batchId) {
    const bid = parsePositiveSafeId(batchId)
    if (!bid) return
    const next = !expandedBatchIds.value[bid]
    expandedBatchIds.value[bid] = next
    if (next) {
        loadBatchSubHistory(bid, 'qc', 1)
        loadBatchSubHistory(bid, 'putaways', 1)
    }
}

function openActionModal(actionType, { batch = null, reversalTarget = null } = {}) {
    if (locations.value.length === 0 && !locationsLoading.value && !locationLookupError.value) {
        fetchOperationalLookups()
    }
    opFormAction.value = actionType
    opFormBatch.value = batch
    opFormReversalTarget.value = reversalTarget
    opFormOpen.value = true
}

function refreshLoadedHistories(hintActionType = null, hintBatchId = null) {
    for (const tabId of Object.keys(historyState.value)) {
        if (historyState.value[tabId].loaded) {
            loadHistoryTab(tabId, historyState.value[tabId].meta.current_page || 1)
        }
    }
    if (hintActionType === 'material_issue' && !historyState.value.material_issues.loaded && activeHistoryTab.value === 'material_issues') {
        loadHistoryTab('material_issues', 1)
    }
    if (hintBatchId && expandedBatchIds.value[hintBatchId]) {
        loadBatchSubHistory(hintBatchId, 'qc', 1)
        loadBatchSubHistory(hintBatchId, 'putaways', 1)
    } else {
        for (const [bidStr, expanded] of Object.entries(expandedBatchIds.value)) {
            if (expanded) {
                loadBatchSubHistory(Number(bidStr), 'qc', 1)
                loadBatchSubHistory(Number(bidStr), 'putaways', 1)
            }
        }
    }
}

function handleOperationCompleted(event) {
    syncPendingOperations()
    emit('refresh-wo', { workOrderId: event.workOrderId, companyId: event.companyId })
    refreshLoadedHistories(event.actionType, event.batchId)
}

function handleOperationConflictReload(event) {
    emit('refresh-wo', { workOrderId: event.workOrderId, companyId: event.companyId })
    refreshLoadedHistories(event.actionType, event.batchId)
}

async function dispatchPendingReplay(reqCompanyId, reqWorkOrderId, record) {
    switch (record.actionType) {
        case 'material_issue':
            return createWorkOrderMaterialIssue(reqCompanyId, reqWorkOrderId, record.payload)
        case 'production_batch':
            return createWorkOrderProductionBatch(reqCompanyId, reqWorkOrderId, record.payload)
        case 'material_return':
            return createWorkOrderMaterialReturn(reqCompanyId, reqWorkOrderId, record.payload)
        case 'qc_result':
            return createProductionBatchQcResult(reqCompanyId, reqWorkOrderId, record.batchId, record.payload)
        case 'putaway':
            return createProductionBatchPutaway(reqCompanyId, reqWorkOrderId, record.batchId, record.payload)
        case 'production_reversal':
            return createWorkOrderProductionReversal(reqCompanyId, reqWorkOrderId, record.payload)
        case 'close':
            return closeManufacturingWorkOrder(reqCompanyId, reqWorkOrderId, record.payload)
        case 'reopen':
            return reopenManufacturingWorkOrder(reqCompanyId, reqWorkOrderId, record.payload)
        default:
            throw new Error(`Aksi replay tidak dikenal: ${record.actionType}`)
    }
}

async function replayPendingRecord(record) {
    if (!record || retryingKey.value) return
    const reqUserId = parsePositiveSafeId(record.userId ?? props.userId)
    const reqCompanyId = parsePositiveSafeId(record.companyId ?? props.companyId)
    const reqWorkOrderId = parsePositiveSafeId(record.workOrderId ?? props.workOrder?.id)
    const reqActionType = record.actionType
    const reqTargetKey = record.targetKey || ''
    const reqBatchId = parsePositiveSafeId(record.batchId)
    const reqUuid = record.clientRequestId
    const reqKey = record.key
    const reqEpoch = contextEpoch
    const frozenRecord = JSON.parse(JSON.stringify(record))

    retryingKey.value = reqKey
    delete pendingReplayErrors.value[reqKey]

    try {
        const result = await withPendingProductionOperationMutex(
            reqUserId,
            reqCompanyId,
            reqWorkOrderId,
            reqActionType,
            reqTargetKey,
            () => dispatchPendingReplay(reqCompanyId, reqWorkOrderId, frozenRecord),
        )
        clearPendingProductionOperation(reqUserId, reqCompanyId, reqWorkOrderId, reqActionType, {
            targetKey: reqTargetKey,
            expectedClientRequestId: reqUuid,
        })
        syncPendingOperations()
        if (!isSameContext(reqUserId, reqCompanyId, reqWorkOrderId, reqEpoch)) return

        const title = result.status === 200
            ? `${PRODUCTION_ACTION_LABELS[reqActionType]} dipulihkan (Replay)`
            : `${PRODUCTION_ACTION_LABELS[reqActionType]} berhasil dicatat`
        showSuccess(title, 'Terkonfirmasi dengan UUID dan payload asli.')
        emit('refresh-wo', { workOrderId: reqWorkOrderId, companyId: reqCompanyId })
        refreshLoadedHistories(reqActionType, reqBatchId)
    } catch (err) {
        const parsed = extractApiError(err, `Gagal mengulang ${PRODUCTION_ACTION_LABELS[reqActionType] || 'aksi produksi'}.`)
        if (!shouldClearPendingCreateOnError(parsed, { hasPriorUncertainAttempt: true })) {
            markPendingProductionOperationUncertain(reqUserId, reqCompanyId, reqWorkOrderId, reqActionType, reqUuid, {
                targetKey: reqTargetKey,
            })
        }
        syncPendingOperations()
        if (!isSameContext(reqUserId, reqCompanyId, reqWorkOrderId, reqEpoch)) return

        if (isUnknownManufacturingOutcome(parsed)) {
            pendingReplayErrors.value[reqKey] = 'Respons server masih belum pasti. UUID, payload, dan versi asli tetap dipertahankan untuk percobaan ulang.'
            showError('Pengiriman ulang belum terkonfirmasi', pendingReplayErrors.value[reqKey])
        } else if (isReplayAccessBlockedOutcome(parsed)) {
            pendingReplayErrors.value[reqKey] = `Pengiriman ulang tertahan oleh akses/cakupan (${parsed.status}): ${parsed.message} Transaksi awal mungkin sudah tersimpan di server, sehingga pending tetap dipertahankan sampai akses dipulihkan.`
            showError('Pengiriman ulang tertahan akses', pendingReplayErrors.value[reqKey])
        } else {
            pendingReplayErrors.value[reqKey] = `${parsed.message} Pending (UUID & payload asli) tetap dipertahankan karena percobaan sebelumnya belum terkonfirmasi.`
            showError('Pengiriman ulang gagal', pendingReplayErrors.value[reqKey])
        }
    } finally {
        if (retryingKey.value === reqKey) retryingKey.value = ''
    }
}

function formatDateTime(iso) {
    if (!iso) return '-'
    try {
        return new Date(iso).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })
    } catch {
        return iso
    }
}

function ledgerLinkLocation(sourceType, postingId) {
    const cid = parsePositiveSafeId(props.workOrder?.company_id ?? props.companyId)
    const query = {
        tab: 'history',
        source_type: sourceType,
        posting_id: String(postingId),
    }
    if (cid) {
        query.company_id = String(cid)
    }
    return {
        name: 'user.inventory.stock',
        query,
    }
}

defineExpose({
    openActionModal,
    openQuickBatchAction,
    ensureProductionBatchesLoaded,
    selectHistoryTab,
})
</script>

<template>
    <div class="space-y-4" data-testid="wo-operations-panel">
        <!-- Pending Operational Recovery Banners (always visible across ALL tabs, NO Abaikan button) -->
        <div
            v-for="rec in pendingOperations"
            :key="rec.key"
            class="flex flex-col justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3.5 sm:flex-row sm:items-center"
            data-testid="wo-op-pending-recovery-banner"
        >
            <div class="flex items-start gap-2.5 text-xs text-amber-900">
                <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                <div>
                    <p class="font-semibold">
                        Pengiriman {{ PRODUCTION_ACTION_LABELS[rec.actionType] || rec.actionType }} Belum Terkonfirmasi
                    </p>
                    <p class="mt-0.5 break-all">
                        UUID: <code>{{ rec.clientRequestId }}</code>
                        · Versi beku: <code>v{{ rec.payload?.expected_version }}</code>
                        <span v-if="rec.summary"> · {{ rec.summary }}</span>
                    </p>
                    <p
                        v-if="pendingReplayErrors[rec.key]"
                        class="mt-1 text-rose-700"
                        data-testid="wo-op-pending-replay-error"
                    >
                        {{ pendingReplayErrors[rec.key] }}
                    </p>
                </div>
            </div>
            <div class="flex shrink-0 flex-wrap gap-2">
                <button
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50"
                    :disabled="retryingKey === rec.key"
                    :data-testid="`wo-op-retry-pending-btn-${rec.actionType}`"
                    @click="replayPendingRecord(rec)"
                >
                    <RefreshCw class="size-3.5" /> {{ retryingKey === rec.key ? 'Mengulang...' : 'Ulangi Kirim (UUID Asli)' }}
                </button>
            </div>
        </div>

        <!-- Location lookup 403 / error status notice (always visible across ALL tabs when relevant) -->
        <div
            v-if="locationLookupError && hasAnyLocationDependentAction"
            class="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
            data-testid="wo-op-location-lookup-error"
        >
            <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
            <span>
                {{ locationLookupError }} Aksi yang memerlukan pemilihan lokasi gudang (pengeluaran, batch, pengembalian, putaway, dan inspeksi dengan gagal &gt; 0) diblokir; pembalikan, penutupan, pembukaan kembali, serta inspeksi lulus penuh tetap dapat digunakan.
            </span>
        </div>

        <slot />

        <!-- TAB: PRODUKSI & QC -->
        <div
            v-if="activeDetailTab === 'production'"
            id="wo-tabpanel-production"
            role="tabpanel"
            aria-labelledby="wo-tab-btn-production"
            class="space-y-4"
            data-testid="wo-panel-production"
        >
            <!-- Output & QC Progress Cards -->
            <div class="rounded-xl border border-slate-200 bg-white p-4" data-testid="wo-output-progress">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-600">Progres Output &amp; QC</h3>
                    <span class="text-[11px] text-slate-500">
                        Masuk Barang Jadi menampilkan progres produksi WO; saldo stok terkini mengikuti ledger.
                    </span>
                </div>
                <div class="mt-3 grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3">
                    <div class="rounded-lg border border-slate-100 bg-slate-50 p-2.5">
                        <p class="text-[11px] text-slate-500">Diproduksi</p>
                        <p class="mt-0.5 font-semibold tabular-nums text-slate-900" data-testid="wo-progress-produced">
                            {{ formatStockQuantity(workOrder.quantity_produced ?? '0', workOrder.product_unit_code || '') }}
                        </p>
                    </div>
                    <div class="rounded-lg border border-emerald-100 bg-emerald-50/50 p-2.5">
                        <p class="text-[11px] text-emerald-700">Masuk Barang Jadi (Progres)</p>
                        <p class="mt-0.5 font-semibold tabular-nums text-emerald-900" data-testid="wo-progress-finished-goods">
                            {{ formatStockQuantity(workOrder.quantity_finished_goods ?? '0', workOrder.product_unit_code || '') }}
                        </p>
                    </div>
                    <div class="rounded-lg border border-slate-100 bg-slate-50 p-2.5">
                        <p class="text-[11px] text-slate-500">Sisa Target</p>
                        <p class="mt-0.5 font-semibold tabular-nums text-slate-900" data-testid="wo-progress-remaining">
                            {{ formatStockQuantity(workOrder.quantity_remaining_to_produce ?? workOrder.target_quantity, workOrder.product_unit_code || '') }}
                        </p>
                    </div>
                    <template v-if="showQcSummary">
                        <div class="rounded-lg border border-indigo-100 bg-indigo-50/50 p-2.5">
                            <p class="text-[11px] text-indigo-700">Menunggu Inspeksi QC</p>
                            <p class="mt-0.5 font-semibold tabular-nums text-indigo-900" data-testid="wo-progress-pending-qc">
                                {{ formatStockQuantity(workOrder.quantity_pending_qc ?? '0', workOrder.product_unit_code || '') }}
                            </p>
                        </div>
                        <div class="rounded-lg border border-amber-100 bg-amber-50/50 p-2.5">
                            <p class="text-[11px] text-amber-800">Lulus Tunggu Putaway</p>
                            <p class="mt-0.5 font-semibold tabular-nums text-amber-900" data-testid="wo-progress-pending-putaway">
                                {{ formatStockQuantity(workOrder.quantity_passed_pending_putaway ?? '0', workOrder.product_unit_code || '') }}
                            </p>
                        </div>
                        <div class="rounded-lg border border-rose-100 bg-rose-50/50 p-2.5">
                            <p class="text-[11px] text-rose-700">Gagal di Karantina</p>
                            <p class="mt-0.5 font-semibold tabular-nums text-rose-900" data-testid="wo-progress-failed">
                                {{ formatStockQuantity(workOrder.quantity_failed ?? '0', workOrder.product_unit_code || '') }}
                            </p>
                        </div>
                    </template>
                </div>
            </div>

            <!-- Batches Section -->
            <div class="space-y-3" data-testid="wo-production-batches-section">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-600">
                        Batch Produksi
                        <span v-if="historyState.production_batches.loaded" class="font-normal text-slate-500">({{ historyState.production_batches.meta.total }})</span>
                    </h3>
                    <button
                        type="button"
                        class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                        :disabled="historyState.production_batches.loading"
                        @click="loadHistoryTab('production_batches', historyState.production_batches.meta.current_page)"
                    >
                        <RefreshCw class="size-3" /> Muat Ulang
                    </button>
                </div>

                <div v-if="historyState.production_batches.loading" class="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-500">
                    Memuat batch produksi...
                </div>
                <div v-else-if="historyState.production_batches.error" class="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                    {{ historyState.production_batches.error }}
                </div>
                <div v-else-if="historyState.production_batches.data.length === 0" class="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-500">
                    Belum ada batch produksi yang dicatat pada Work Order ini.
                </div>
                <div v-else class="space-y-3">
                    <div
                        v-for="batch in historyState.production_batches.data"
                        :key="batch.id"
                        class="rounded-xl border border-slate-200 bg-white p-3.5 text-xs"
                        :data-testid="`wo-batch-card-${batch.id}`"
                    >
                        <div class="flex flex-wrap items-start justify-between gap-2">
                            <div class="min-w-0">
                                <div class="flex flex-wrap items-center gap-2">
                                    <span class="font-semibold text-slate-900">Batch #{{ batch.id }} — Output {{ formatStockQuantity(batch.output_quantity, batch.product_unit_code || '') }}</span>
                                    <span
                                        :class="batch.qc_required ? 'border-indigo-200 bg-indigo-50 text-indigo-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'"
                                        class="rounded-full border px-2 py-0.5 text-[11px] font-medium"
                                        :data-testid="`wo-batch-qc-mode-${batch.id}`"
                                    >
                                        {{ batch.qc_required ? 'Jalur QC (Snapshot)' : 'Jalur Langsung FG (Snapshot)' }}
                                    </span>
                                    <span
                                        v-if="batch.is_reversed"
                                        class="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700"
                                        :data-testid="`wo-batch-reversed-badge-${batch.id}`"
                                    >
                                        Dibalik ({{ formatDateTime(batch.reversed_at) }})
                                    </span>
                                </div>
                                <p class="mt-0.5 text-slate-600">
                                    Tujuan:
                                    <span v-if="batch.qc_required">QC {{ batch.qc_location?.code || `#${batch.qc_location_id}` }}</span>
                                    <span v-else>Barang Jadi {{ batch.finished_goods_location?.code || `#${batch.finished_goods_location_id}` }}</span>
                                    · Oleh {{ batch.posted_by_user?.name || '-' }} · {{ formatDateTime(batch.posted_at) }}
                                </p>
                                <p class="mt-0.5 text-slate-500">
                                    Posting Ledger:
                                    <RouterLink
                                        v-if="canAccessLedger && batch.stock_posting_id"
                                        :to="ledgerLinkLocation(PRODUCTION_LEDGER_SOURCE_TYPES.production_batch, batch.stock_posting_id)"
                                        class="inline-flex items-center gap-0.5 font-medium text-blue-700 hover:underline"
                                    >
                                        #{{ batch.stock_posting_id }} <ExternalLink class="size-3" />
                                    </RouterLink>
                                    <span v-else>#{{ batch.stock_posting_id || '-' }}</span>
                                    <span v-if="batch.note"> · Catatan: {{ batch.note }}</span>
                                </p>
                            </div>

                            <div class="flex flex-wrap gap-1.5">
                                <button
                                    v-if="capabilities.canInspectProduction && batch.qc_required && !batch.is_reversed && isPositiveDecimal4(batch.quantity_pending_qc)"
                                    type="button"
                                    class="inline-flex items-center gap-1 rounded-lg bg-indigo-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-800"
                                    :data-testid="`wo-batch-inspect-btn-${batch.id}`"
                                    @click="openActionModal('qc_result', { batch })"
                                >
                                    <ShieldCheck class="size-3" /> Inspeksi QC
                                </button>
                                <button
                                    v-if="capabilities.canPutawayProduction && batch.qc_required && !batch.is_reversed && isPositiveDecimal4(batch.quantity_passed_pending_putaway)"
                                    type="button"
                                    class="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-800"
                                    :data-testid="`wo-batch-putaway-btn-${batch.id}`"
                                    @click="openActionModal('putaway', { batch })"
                                >
                                    <ArrowRightLeft class="size-3" /> Putaway Lulus QC
                                </button>
                                <button
                                    v-if="capabilities.canReverseProduction && !batch.is_reversed"
                                    type="button"
                                    class="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
                                    :data-testid="`wo-reverse-batch-btn-${batch.id}`"
                                    @click="openActionModal('production_reversal', { reversalTarget: { sourceType: 'production_batch', sourceId: batch.id, label: `Batch #${batch.id} (${formatStockQuantity(batch.output_quantity, batch.product_unit_code || '')})` } })"
                                >
                                    <RotateCcw class="size-3" /> Balik Batch
                                </button>
                                <button
                                    v-if="batch.qc_required"
                                    type="button"
                                    class="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                                    :data-testid="`wo-batch-toggle-qc-history-${batch.id}`"
                                    @click="toggleBatchSubHistory(batch.id)"
                                >
                                    <ChevronUp v-if="expandedBatchIds[batch.id]" class="size-3" />
                                    <ChevronDown v-else class="size-3" />
                                    Histori QC &amp; Putaway
                                </button>
                            </div>
                        </div>

                        <!-- Batch Output Progress Strip (shows QC details when batch uses QC or has non-zero QC metrics) -->
                        <div
                            v-if="batch.qc_required || isPositiveDecimal4(batch.quantity_pending_qc) || isPositiveDecimal4(batch.quantity_passed_pending_putaway) || isPositiveDecimal4(batch.quantity_failed)"
                            class="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2 text-[11px] sm:grid-cols-4"
                        >
                            <div>
                                <span class="text-slate-500">Menunggu QC:</span>
                                <span class="ml-1 font-semibold tabular-nums" :data-testid="`wo-batch-pending-qc-${batch.id}`">{{ formatStockQuantity(batch.quantity_pending_qc) }}</span>
                            </div>
                            <div>
                                <span class="text-slate-500">Lulus Tunggu Putaway:</span>
                                <span class="ml-1 font-semibold tabular-nums" :data-testid="`wo-batch-pending-putaway-${batch.id}`">{{ formatStockQuantity(batch.quantity_passed_pending_putaway) }}</span>
                            </div>
                            <div>
                                <span class="text-slate-500">Masuk FG (Progres):</span>
                                <span class="ml-1 font-semibold tabular-nums text-emerald-700" :data-testid="`wo-batch-fg-${batch.id}`">{{ formatStockQuantity(batch.quantity_finished_goods) }}</span>
                            </div>
                            <div>
                                <span class="text-slate-500">Gagal Karantina:</span>
                                <span class="ml-1 font-semibold tabular-nums text-rose-700" :data-testid="`wo-batch-failed-${batch.id}`">{{ formatStockQuantity(batch.quantity_failed) }}</span>
                            </div>
                        </div>

                        <!-- Consumed Allocation Lines (responsive without horizontal scroll) -->
                        <div class="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-100">
                            <div
                                v-for="line in batch.lines || []"
                                :key="line.id"
                                class="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                            >
                                <div class="min-w-0">
                                    <span class="font-medium text-slate-800">{{ line.item_code }} — {{ line.item_name }}</span>
                                    <span class="ml-1.5 text-[11px] text-slate-500">Alokasi #{{ line.material_issue_line_id }} · WIP {{ line.wip_location?.code || '-' }}</span>
                                </div>
                                <span class="font-semibold tabular-nums text-slate-900">{{ formatStockQuantity(line.quantity, line.unit_code || '') }}</span>
                            </div>
                        </div>

                        <!-- Expanded Batch QC Results & Putaways Sub-Histories -->
                        <div v-if="expandedBatchIds[batch.id]" class="mt-3 space-y-3 border-t border-slate-200 pt-3" :data-testid="`wo-batch-subhistory-${batch.id}`">
                            <div>
                                <p class="font-semibold text-slate-700">Histori Inspeksi QC (Batch #{{ batch.id }})</p>
                                <p v-if="batchSubHistory[batch.id]?.qc?.loading" class="mt-1 text-slate-500">Memuat hasil QC...</p>
                                <p v-else-if="batchSubHistory[batch.id]?.qc?.error" class="mt-1 text-rose-700">{{ batchSubHistory[batch.id].qc.error }}</p>
                                <p v-else-if="(batchSubHistory[batch.id]?.qc?.data || []).length === 0" class="mt-1 text-slate-500">Belum ada hasil inspeksi QC pada batch ini.</p>
                                <div v-else class="mt-1.5 space-y-1.5">
                                    <div
                                        v-for="qc in batchSubHistory[batch.id].qc.data"
                                        :key="qc.id"
                                        class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5"
                                        :data-testid="`wo-qc-row-${qc.id}`"
                                    >
                                        <div>
                                            <span class="font-semibold text-slate-900">QC #{{ qc.id }}</span>
                                            · Lulus <strong>{{ formatStockQuantity(qc.passed_quantity) }}</strong>, Gagal <strong>{{ formatStockQuantity(qc.failed_quantity, qc.unit_code || '') }}</strong>
                                            (Sisa Putaway: {{ formatStockQuantity(qc.passed_pending_putaway_quantity) }})
                                            <span v-if="qc.quarantine_location"> · Karantina {{ qc.quarantine_location.code }}</span>
                                            <span v-if="qc.is_reversed" class="ml-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">Dibalik</span>
                                            <div class="text-[11px] text-slate-500">
                                                Oleh {{ qc.posted_by_user?.name || '-' }} · {{ formatDateTime(qc.posted_at) }}
                                                <span v-if="qc.stock_posting_id">
                                                    · Posting:
                                                    <RouterLink
                                                        v-if="canAccessLedger"
                                                        :to="ledgerLinkLocation(PRODUCTION_LEDGER_SOURCE_TYPES.qc_result, qc.stock_posting_id)"
                                                        class="text-blue-700 hover:underline"
                                                    >
                                                        #{{ qc.stock_posting_id }}
                                                    </RouterLink>
                                                    <span v-else>#{{ qc.stock_posting_id }}</span>
                                                </span>
                                            </div>
                                        </div>
                                        <button
                                            v-if="capabilities.canReverseProduction && !qc.is_reversed"
                                            type="button"
                                            class="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
                                            :data-testid="`wo-reverse-qc-btn-${qc.id}`"
                                            @click="openActionModal('production_reversal', { reversalTarget: { sourceType: 'qc_result', sourceId: qc.id, label: `Hasil QC #${qc.id} pada Batch #${batch.id}` } })"
                                        >
                                            <RotateCcw class="size-3" /> Balik QC
                                        </button>
                                    </div>
                                </div>
                            </div>

                            <div>
                                <p class="font-semibold text-slate-700">Histori Putaway Barang Jadi (Batch #{{ batch.id }})</p>
                                <p v-if="batchSubHistory[batch.id]?.putaways?.loading" class="mt-1 text-slate-500">Memuat putaway...</p>
                                <p v-else-if="batchSubHistory[batch.id]?.putaways?.error" class="mt-1 text-rose-700">{{ batchSubHistory[batch.id].putaways.error }}</p>
                                <p v-else-if="(batchSubHistory[batch.id]?.putaways?.data || []).length === 0" class="mt-1 text-slate-500">Belum ada putaway pada batch ini.</p>
                                <div v-else class="mt-1.5 space-y-1.5">
                                    <div
                                        v-for="pw in batchSubHistory[batch.id].putaways.data"
                                        :key="pw.id"
                                        class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5"
                                        :data-testid="`wo-putaway-row-${pw.id}`"
                                    >
                                        <div>
                                            <span class="font-semibold text-slate-900">Putaway #{{ pw.id }}</span>
                                            · {{ formatStockQuantity(pw.quantity, pw.unit_code || '') }} (QC #{{ pw.qc_result_id }})
                                            → FG {{ pw.finished_goods_location?.code || `#${pw.finished_goods_location_id}` }}
                                            <span v-if="pw.is_reversed" class="ml-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">Dibalik</span>
                                            <div class="text-[11px] text-slate-500">
                                                Oleh {{ pw.posted_by_user?.name || '-' }} · {{ formatDateTime(pw.posted_at) }}
                                                · Posting:
                                                <RouterLink
                                                    v-if="canAccessLedger && pw.stock_posting_id"
                                                    :to="ledgerLinkLocation(PRODUCTION_LEDGER_SOURCE_TYPES.putaway, pw.stock_posting_id)"
                                                    class="text-blue-700 hover:underline"
                                                >
                                                    #{{ pw.stock_posting_id }}
                                                </RouterLink>
                                                <span v-else>#{{ pw.stock_posting_id || '-' }}</span>
                                            </div>
                                        </div>
                                        <button
                                            v-if="capabilities.canReverseProduction && !pw.is_reversed"
                                            type="button"
                                            class="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
                                            :data-testid="`wo-reverse-putaway-btn-${pw.id}`"
                                            @click="openActionModal('production_reversal', { reversalTarget: { sourceType: 'putaway', sourceId: pw.id, label: `Putaway #${pw.id} (${formatStockQuantity(pw.quantity, pw.unit_code || '')})` } })"
                                        >
                                            <RotateCcw class="size-3" /> Balik Putaway
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div
                        v-if="historyState.production_batches.loaded && historyState.production_batches.meta.last_page > 1"
                        class="flex items-center justify-between text-xs text-slate-600"
                    >
                        <span>
                            Halaman {{ historyState.production_batches.meta.current_page }} dari {{ historyState.production_batches.meta.last_page }}
                            ({{ historyState.production_batches.meta.total }} batch)
                        </span>
                        <div class="flex gap-2">
                            <button
                                type="button"
                                class="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium disabled:opacity-40"
                                :disabled="historyState.production_batches.meta.current_page <= 1 || historyState.production_batches.loading"
                                @click="loadHistoryTab('production_batches', historyState.production_batches.meta.current_page - 1)"
                            >
                                Sebelumnya
                            </button>
                            <button
                                type="button"
                                class="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium disabled:opacity-40"
                                :disabled="historyState.production_batches.meta.current_page >= historyState.production_batches.meta.last_page || historyState.production_batches.loading"
                                @click="loadHistoryTab('production_batches', historyState.production_batches.meta.current_page + 1)"
                            >
                                Berikutnya
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <!-- TAB: RIWAYAT (Dokumen Operasi, Pembalikan & Audit Penutupan) -->
        <div v-else-if="activeDetailTab === 'history'" class="space-y-3" data-testid="wo-history-operations-section">
            <div class="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2" role="tablist" aria-label="Jenis dokumen histori produksi">
                <button
                    v-for="(tab, idx) in HISTORY_TABS"
                    :key="tab.id"
                    type="button"
                    role="tab"
                    :aria-selected="activeHistoryTab === tab.id"
                    :tabindex="activeHistoryTab === tab.id || (!activeHistoryTab && idx === 0) ? 0 : -1"
                    :class="[
                        'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                        activeHistoryTab === tab.id
                            ? 'bg-[#014BAA] text-white'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200',
                    ]"
                    :data-testid="`wo-history-tab-${tab.id}`"
                    @click="selectHistoryTab(tab.id)"
                    @keydown="handleHistoryTabKeydown($event, idx)"
                >
                    {{ tab.label }}
                    <span v-if="historyState[tab.id].loaded" class="ml-1 opacity-80">({{ historyState[tab.id].meta.total }})</span>
                </button>
            </div>

            <!-- Prompt to open history tab lazily -->
            <p v-if="!activeHistoryTab" class="text-xs text-slate-500">
                Pilih jenis dokumen di atas untuk memuat histori pengeluaran bahan, batch produksi/QC, pengembalian bahan, pembalikan, atau jejak penutupan secara berpaginasi.
            </p>

            <!-- Active History Tab Content -->
            <div v-else class="space-y-3" :data-testid="`wo-history-panel-${activeHistoryTab}`">
            <div v-if="historyState[activeHistoryTab].loading" class="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-500">
                Memuat histori...
            </div>
            <div v-else-if="historyState[activeHistoryTab].error" class="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                {{ historyState[activeHistoryTab].error }}
            </div>
            <div v-else-if="historyState[activeHistoryTab].data.length === 0" class="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-500">
                Belum ada catatan pada histori ini.
            </div>

            <!-- 1. MATERIAL ISSUES LIST -->
            <div v-else-if="activeHistoryTab === 'material_issues'" class="space-y-2.5">
                <div
                    v-for="issue in historyState.material_issues.data"
                    :key="issue.id"
                    class="rounded-xl border border-slate-200 bg-white p-3.5 text-xs"
                    :data-testid="`wo-issue-card-${issue.id}`"
                >
                    <div class="flex flex-wrap items-start justify-between gap-2">
                        <div>
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="font-semibold text-slate-900">Pengeluaran #{{ issue.id }}</span>
                                <span
                                    v-if="issue.is_reversed"
                                    class="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700"
                                    :data-testid="`wo-issue-reversed-badge-${issue.id}`"
                                >
                                    Dibalik ({{ formatDateTime(issue.reversed_at) }})
                                </span>
                                <span v-else class="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                                    Aktif
                                </span>
                            </div>
                            <p class="mt-0.5 text-slate-600">
                                {{ issue.source_location?.code || `#${issue.source_location_id}` }} → WIP {{ issue.wip_location?.code || `#${issue.wip_location_id}` }}
                                · Oleh {{ issue.posted_by_user?.name || '-' }} · {{ formatDateTime(issue.posted_at) }}
                            </p>
                            <p class="mt-0.5 text-slate-500">
                                Posting Ledger:
                                <RouterLink
                                    v-if="canAccessLedger && issue.stock_posting_id"
                                    :to="ledgerLinkLocation(PRODUCTION_LEDGER_SOURCE_TYPES.material_issue, issue.stock_posting_id)"
                                    class="inline-flex items-center gap-0.5 font-medium text-blue-700 hover:underline"
                                    :data-testid="`wo-issue-ledger-link-${issue.id}`"
                                >
                                    #{{ issue.stock_posting_id }} <ExternalLink class="size-3" />
                                </RouterLink>
                                <span v-else>#{{ issue.stock_posting_id || '-' }}</span>
                                <span v-if="issue.note"> · Catatan: {{ issue.note }}</span>
                            </p>
                        </div>
                        <button
                            v-if="capabilities.canReverseProduction && !issue.is_reversed"
                            type="button"
                            class="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
                            :data-testid="`wo-reverse-issue-btn-${issue.id}`"
                            @click="openActionModal('production_reversal', { reversalTarget: { sourceType: 'material_issue', sourceId: issue.id, label: `Pengeluaran #${issue.id} (${issue.source_location?.code || ''} → ${issue.wip_location?.code || ''})` } })"
                        >
                            <RotateCcw class="size-3" /> Balik Pengeluaran
                        </button>
                    </div>

                    <div class="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-100">
                        <div
                            v-for="line in issue.lines || []"
                            :key="line.id"
                            class="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                        >
                            <div class="min-w-0">
                                <span class="font-medium text-slate-800">{{ line.item_code }} — {{ line.item_name }}</span>
                                <span class="ml-1.5 font-mono text-[11px] text-slate-500">Alokasi #{{ line.id }}</span>
                            </div>
                            <div class="flex items-center gap-3 tabular-nums">
                                <span class="text-slate-600">Keluar: <strong class="text-slate-900">{{ formatStockQuantity(line.quantity, line.unit_code || '') }}</strong></span>
                                <span class="text-slate-600">Sisa WIP: <strong class="text-blue-800">{{ formatStockQuantity(line.wip_quantity_remaining, line.unit_code || '') }}</strong></span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 2. PRODUCTION BATCHES & QC SUB-HISTORIES -->
            <div v-else-if="activeHistoryTab === 'production_batches'" class="space-y-3">
                <div
                    v-for="batch in historyState.production_batches.data"
                    :key="batch.id"
                    class="rounded-xl border border-slate-200 bg-white p-3.5 text-xs"
                    :data-testid="`wo-batch-card-${batch.id}`"
                >
                    <div class="flex flex-wrap items-start justify-between gap-2">
                        <div>
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="font-semibold text-slate-900">Batch #{{ batch.id }} — Output {{ formatStockQuantity(batch.output_quantity, batch.product_unit_code || '') }}</span>
                                <span
                                    :class="batch.qc_required ? 'border-indigo-200 bg-indigo-50 text-indigo-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'"
                                    class="rounded-full border px-2 py-0.5 text-[11px] font-medium"
                                    :data-testid="`wo-batch-qc-mode-${batch.id}`"
                                >
                                    {{ batch.qc_required ? 'Jalur QC (Snapshot)' : 'Jalur Langsung FG (Snapshot)' }}
                                </span>
                                <span
                                    v-if="batch.is_reversed"
                                    class="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700"
                                    :data-testid="`wo-batch-reversed-badge-${batch.id}`"
                                >
                                    Dibalik ({{ formatDateTime(batch.reversed_at) }})
                                </span>
                            </div>
                            <p class="mt-0.5 text-slate-600">
                                Tujuan:
                                <span v-if="batch.qc_required">QC {{ batch.qc_location?.code || `#${batch.qc_location_id}` }}</span>
                                <span v-else>Barang Jadi {{ batch.finished_goods_location?.code || `#${batch.finished_goods_location_id}` }}</span>
                                · Oleh {{ batch.posted_by_user?.name || '-' }} · {{ formatDateTime(batch.posted_at) }}
                            </p>
                            <p class="mt-0.5 text-slate-500">
                                Posting Ledger:
                                <RouterLink
                                    v-if="canAccessLedger && batch.stock_posting_id"
                                    :to="ledgerLinkLocation(PRODUCTION_LEDGER_SOURCE_TYPES.production_batch, batch.stock_posting_id)"
                                    class="inline-flex items-center gap-0.5 font-medium text-blue-700 hover:underline"
                                >
                                    #{{ batch.stock_posting_id }} <ExternalLink class="size-3" />
                                </RouterLink>
                                <span v-else>#{{ batch.stock_posting_id || '-' }}</span>
                                <span v-if="batch.note"> · Catatan: {{ batch.note }}</span>
                            </p>
                        </div>

                        <div class="flex flex-wrap gap-1.5">
                            <button
                                v-if="capabilities.canInspectProduction && batch.qc_required && !batch.is_reversed && isPositiveDecimal4(batch.quantity_pending_qc)"
                                type="button"
                                class="inline-flex items-center gap-1 rounded-lg bg-indigo-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-800"
                                :data-testid="`wo-batch-inspect-btn-${batch.id}`"
                                @click="openActionModal('qc_result', { batch })"
                            >
                                <ShieldCheck class="size-3" /> Inspeksi QC
                            </button>
                            <button
                                v-if="capabilities.canPutawayProduction && batch.qc_required && !batch.is_reversed && isPositiveDecimal4(batch.quantity_passed_pending_putaway)"
                                type="button"
                                class="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-800"
                                :data-testid="`wo-batch-putaway-btn-${batch.id}`"
                                @click="openActionModal('putaway', { batch })"
                            >
                                <ArrowRightLeft class="size-3" /> Putaway Lulus QC
                            </button>
                            <button
                                v-if="capabilities.canReverseProduction && !batch.is_reversed"
                                type="button"
                                class="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
                                :data-testid="`wo-reverse-batch-btn-${batch.id}`"
                                @click="openActionModal('production_reversal', { reversalTarget: { sourceType: 'production_batch', sourceId: batch.id, label: `Batch #${batch.id} (${formatStockQuantity(batch.output_quantity, batch.product_unit_code || '')})` } })"
                            >
                                <RotateCcw class="size-3" /> Balik Batch
                            </button>
                            <button
                                v-if="batch.qc_required"
                                type="button"
                                class="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                                :data-testid="`wo-batch-toggle-qc-history-${batch.id}`"
                                @click="toggleBatchSubHistory(batch.id)"
                            >
                                <ChevronUp v-if="expandedBatchIds[batch.id]" class="size-3" />
                                <ChevronDown v-else class="size-3" />
                                Histori QC & Putaway
                            </button>
                        </div>
                    </div>

                    <!-- Batch Output Progress Strip -->
                    <div class="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2 text-[11px] sm:grid-cols-4">
                        <div>
                            <span class="text-slate-500">Menunggu QC:</span>
                            <span class="ml-1 font-semibold tabular-nums" :data-testid="`wo-batch-pending-qc-${batch.id}`">{{ formatStockQuantity(batch.quantity_pending_qc) }}</span>
                        </div>
                        <div>
                            <span class="text-slate-500">Lulus Tunggu Putaway:</span>
                            <span class="ml-1 font-semibold tabular-nums" :data-testid="`wo-batch-pending-putaway-${batch.id}`">{{ formatStockQuantity(batch.quantity_passed_pending_putaway) }}</span>
                        </div>
                        <div>
                            <span class="text-slate-500">Masuk FG (Progres):</span>
                            <span class="ml-1 font-semibold tabular-nums text-emerald-700" :data-testid="`wo-batch-fg-${batch.id}`">{{ formatStockQuantity(batch.quantity_finished_goods) }}</span>
                        </div>
                        <div>
                            <span class="text-slate-500">Gagal Karantina:</span>
                            <span class="ml-1 font-semibold tabular-nums text-rose-700" :data-testid="`wo-batch-failed-${batch.id}`">{{ formatStockQuantity(batch.quantity_failed) }}</span>
                        </div>
                    </div>

                    <!-- Consumed Allocation Lines -->
                    <div class="mt-2 overflow-x-auto rounded-lg border border-slate-100">
                        <table class="min-w-full divide-y divide-slate-100 text-xs">
                            <thead class="bg-slate-50 text-left text-[11px] font-medium text-slate-500">
                                <tr>
                                    <th class="px-2.5 py-1">Alokasi Asal</th>
                                    <th class="px-2.5 py-1">Bahan</th>
                                    <th class="px-2.5 py-1">WIP Asal</th>
                                    <th class="px-2.5 py-1 text-right">Dikonsumsi</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-100">
                                <tr v-for="line in batch.lines || []" :key="line.id">
                                    <td class="px-2.5 py-1 font-mono text-slate-600">#{{ line.material_issue_line_id }}</td>
                                    <td class="px-2.5 py-1 text-slate-800">{{ line.item_code }} — {{ line.item_name }}</td>
                                    <td class="px-2.5 py-1 text-slate-600">{{ line.wip_location?.code || '-' }}</td>
                                    <td class="px-2.5 py-1 text-right tabular-nums">{{ formatStockQuantity(line.quantity, line.unit_code || '') }}</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <!-- Expanded Batch QC Results & Putaways Sub-Histories -->
                    <div v-if="expandedBatchIds[batch.id]" class="mt-3 space-y-3 border-t border-slate-200 pt-3" :data-testid="`wo-batch-subhistory-${batch.id}`">
                        <!-- QC Results -->
                        <div>
                            <p class="font-semibold text-slate-700">Histori Inspeksi QC (Batch #{{ batch.id }})</p>
                            <p v-if="batchSubHistory[batch.id]?.qc?.loading" class="mt-1 text-slate-500">Memuat hasil QC...</p>
                            <p v-else-if="batchSubHistory[batch.id]?.qc?.error" class="mt-1 text-rose-700">{{ batchSubHistory[batch.id].qc.error }}</p>
                            <p v-else-if="(batchSubHistory[batch.id]?.qc?.data || []).length === 0" class="mt-1 text-slate-500">Belum ada hasil inspeksi QC.</p>
                            <div v-else class="mt-1.5 space-y-1.5">
                                <div
                                    v-for="qc in batchSubHistory[batch.id].qc.data"
                                    :key="qc.id"
                                    class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5"
                                    :data-testid="`wo-qc-row-${qc.id}`"
                                >
                                    <div>
                                        <span class="font-semibold text-slate-900">QC #{{ qc.id }}</span>
                                        · Lulus <strong>{{ formatStockQuantity(qc.passed_quantity) }}</strong>, Gagal <strong>{{ formatStockQuantity(qc.failed_quantity, qc.unit_code || '') }}</strong>
                                        (Sisa Putaway: {{ formatStockQuantity(qc.passed_pending_putaway_quantity) }})
                                        <span v-if="qc.quarantine_location"> · Karantina {{ qc.quarantine_location.code }}</span>
                                        <span v-if="qc.is_reversed" class="ml-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">Dibalik</span>
                                        <div class="text-[11px] text-slate-500">
                                            Oleh {{ qc.posted_by_user?.name || '-' }} · {{ formatDateTime(qc.posted_at) }}
                                            <span v-if="qc.stock_posting_id">
                                                · Posting:
                                                <RouterLink
                                                    v-if="canAccessLedger"
                                                    :to="ledgerLinkLocation(PRODUCTION_LEDGER_SOURCE_TYPES.qc_result, qc.stock_posting_id)"
                                                    class="text-blue-700 hover:underline"
                                                >
                                                    #{{ qc.stock_posting_id }}
                                                </RouterLink>
                                                <span v-else>#{{ qc.stock_posting_id }}</span>
                                            </span>
                                        </div>
                                    </div>
                                    <button
                                        v-if="capabilities.canReverseProduction && !qc.is_reversed"
                                        type="button"
                                        class="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
                                        :data-testid="`wo-reverse-qc-btn-${qc.id}`"
                                        @click="openActionModal('production_reversal', { reversalTarget: { sourceType: 'qc_result', sourceId: qc.id, label: `Hasil QC #${qc.id} pada Batch #${batch.id}` } })"
                                    >
                                        <RotateCcw class="size-3" /> Balik QC
                                    </button>
                                </div>
                            </div>
                        </div>

                        <!-- Putaways -->
                        <div>
                            <p class="font-semibold text-slate-700">Histori Putaway Barang Jadi (Batch #{{ batch.id }})</p>
                            <p v-if="batchSubHistory[batch.id]?.putaways?.loading" class="mt-1 text-slate-500">Memuat putaway...</p>
                            <p v-else-if="batchSubHistory[batch.id]?.putaways?.error" class="mt-1 text-rose-700">{{ batchSubHistory[batch.id].putaways.error }}</p>
                            <p v-else-if="(batchSubHistory[batch.id]?.putaways?.data || []).length === 0" class="mt-1 text-slate-500">Belum ada putaway pada batch ini.</p>
                            <div v-else class="mt-1.5 space-y-1.5">
                                <div
                                    v-for="pw in batchSubHistory[batch.id].putaways.data"
                                    :key="pw.id"
                                    class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5"
                                    :data-testid="`wo-putaway-row-${pw.id}`"
                                >
                                    <div>
                                        <span class="font-semibold text-slate-900">Putaway #{{ pw.id }}</span>
                                        · {{ formatStockQuantity(pw.quantity, pw.unit_code || '') }} (QC #{{ pw.qc_result_id }})
                                        → FG {{ pw.finished_goods_location?.code || `#${pw.finished_goods_location_id}` }}
                                        <span v-if="pw.is_reversed" class="ml-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">Dibalik</span>
                                        <div class="text-[11px] text-slate-500">
                                            Oleh {{ pw.posted_by_user?.name || '-' }} · {{ formatDateTime(pw.posted_at) }}
                                            · Posting:
                                            <RouterLink
                                                v-if="canAccessLedger && pw.stock_posting_id"
                                                :to="ledgerLinkLocation(PRODUCTION_LEDGER_SOURCE_TYPES.putaway, pw.stock_posting_id)"
                                                class="text-blue-700 hover:underline"
                                            >
                                                #{{ pw.stock_posting_id }}
                                            </RouterLink>
                                            <span v-else>#{{ pw.stock_posting_id || '-' }}</span>
                                        </div>
                                    </div>
                                    <button
                                        v-if="capabilities.canReverseProduction && !pw.is_reversed"
                                        type="button"
                                        class="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
                                        :data-testid="`wo-reverse-putaway-btn-${pw.id}`"
                                        @click="openActionModal('production_reversal', { reversalTarget: { sourceType: 'putaway', sourceId: pw.id, label: `Putaway #${pw.id} (${formatStockQuantity(pw.quantity, pw.unit_code || '')})` } })"
                                    >
                                        <RotateCcw class="size-3" /> Balik Putaway
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 3. MATERIAL RETURNS LIST -->
            <div v-else-if="activeHistoryTab === 'material_returns'" class="space-y-2.5">
                <div
                    v-for="ret in historyState.material_returns.data"
                    :key="ret.id"
                    class="rounded-xl border border-slate-200 bg-white p-3.5 text-xs"
                    :data-testid="`wo-return-card-${ret.id}`"
                >
                    <div class="flex flex-wrap items-start justify-between gap-2">
                        <div>
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="font-semibold text-slate-900">Pengembalian #{{ ret.id }}</span>
                                <span v-if="ret.is_reversed" class="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700">
                                    Dibalik ({{ formatDateTime(ret.reversed_at) }})
                                </span>
                                <span v-else class="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                                    Aktif
                                </span>
                            </div>
                            <p class="mt-0.5 text-slate-600">
                                Tujuan Bahan Baku: {{ ret.destination_location?.code || `#${ret.destination_location_id}` }}
                                · Oleh {{ ret.posted_by_user?.name || '-' }} · {{ formatDateTime(ret.posted_at) }}
                            </p>
                            <p class="mt-0.5 text-slate-500">
                                Posting Ledger:
                                <RouterLink
                                    v-if="canAccessLedger && ret.stock_posting_id"
                                    :to="ledgerLinkLocation(PRODUCTION_LEDGER_SOURCE_TYPES.material_return, ret.stock_posting_id)"
                                    class="inline-flex items-center gap-0.5 font-medium text-blue-700 hover:underline"
                                >
                                    #{{ ret.stock_posting_id }} <ExternalLink class="size-3" />
                                </RouterLink>
                                <span v-else>#{{ ret.stock_posting_id || '-' }}</span>
                                <span v-if="ret.note"> · Catatan: {{ ret.note }}</span>
                            </p>
                        </div>
                        <button
                            v-if="capabilities.canReverseProduction && !ret.is_reversed"
                            type="button"
                            class="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
                            :data-testid="`wo-reverse-return-btn-${ret.id}`"
                            @click="openActionModal('production_reversal', { reversalTarget: { sourceType: 'material_return', sourceId: ret.id, label: `Pengembalian Bahan #${ret.id}` } })"
                        >
                            <RotateCcw class="size-3" /> Balik Pengembalian
                        </button>
                    </div>
                    <div class="mt-2 overflow-x-auto rounded-lg border border-slate-100">
                        <table class="min-w-full divide-y divide-slate-100 text-xs">
                            <thead class="bg-slate-50 text-left text-[11px] font-medium text-slate-500">
                                <tr>
                                    <th class="px-2.5 py-1">Alokasi Asal</th>
                                    <th class="px-2.5 py-1">Bahan</th>
                                    <th class="px-2.5 py-1">WIP Asal</th>
                                    <th class="px-2.5 py-1 text-right">Dikembalikan</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-100">
                                <tr v-for="line in ret.lines || []" :key="line.id">
                                    <td class="px-2.5 py-1 font-mono text-slate-600">#{{ line.material_issue_line_id }}</td>
                                    <td class="px-2.5 py-1 text-slate-800">{{ line.item_code }} — {{ line.item_name }}</td>
                                    <td class="px-2.5 py-1 text-slate-600">{{ line.wip_location?.code || '-' }}</td>
                                    <td class="px-2.5 py-1 text-right tabular-nums">{{ formatStockQuantity(line.quantity, line.unit_code || '') }}</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>

            <!-- 4. PRODUCTION REVERSALS LIST -->
            <div v-else-if="activeHistoryTab === 'production_reversals'" class="space-y-2">
                <div
                    v-for="rev in historyState.production_reversals.data"
                    :key="rev.id"
                    class="rounded-xl border border-slate-200 bg-white p-3.5 text-xs"
                    :data-testid="`wo-reversal-card-${rev.id}`"
                >
                    <p class="font-semibold text-slate-900">
                        Pembalikan #{{ rev.id }} · {{ REVERSAL_SOURCE_TYPE_LABELS[rev.source_type] || rev.source_type }} #{{ rev.source_id }}
                    </p>
                    <p class="mt-0.5 text-slate-700">Alasan: {{ rev.reason }}</p>
                    <p class="mt-0.5 text-slate-500">
                        Oleh {{ rev.posted_by_user?.name || '-' }} · {{ formatDateTime(rev.posted_at) }}
                        <span v-if="rev.original_stock_posting_id"> · Posting Asal #{{ rev.original_stock_posting_id }}</span>
                        <span v-if="rev.stock_posting_id">
                            · Posting Pembalik:
                            <RouterLink
                                v-if="canAccessLedger"
                                :to="ledgerLinkLocation(PRODUCTION_LEDGER_SOURCE_TYPES.production_reversal, rev.stock_posting_id)"
                                class="text-blue-700 hover:underline"
                            >
                                #{{ rev.stock_posting_id }}
                            </RouterLink>
                            <span v-else>#{{ rev.stock_posting_id }}</span>
                        </span>
                    </p>
                </div>
            </div>

            <!-- 5. CLOSURE EVENTS LIST -->
            <div v-else-if="activeHistoryTab === 'closure_events'" class="space-y-2">
                <div
                    v-for="ev in historyState.closure_events.data"
                    :key="ev.id"
                    class="rounded-xl border border-slate-200 bg-white p-3.5 text-xs"
                    :data-testid="`wo-closure-event-${ev.id}`"
                >
                    <p class="font-semibold text-slate-900">
                        {{ ev.event_type === 'reopen' ? 'Pembukaan Kembali' : 'Penutupan' }} ({{ ev.from_status }} → {{ ev.to_status }}, v{{ ev.work_order_version }})
                    </p>
                    <p v-if="ev.reason" class="mt-0.5 text-slate-700">Alasan: {{ ev.reason }}</p>
                    <p class="mt-0.5 text-slate-500">
                        Oleh {{ ev.acted_by_user?.name || '-' }} · {{ formatDateTime(ev.acted_at) }}
                    </p>
                </div>
            </div>

            <!-- History Pagination Controls -->
            <div
                v-if="historyState[activeHistoryTab].loaded && historyState[activeHistoryTab].meta.last_page > 1"
                class="flex items-center justify-between text-xs text-slate-600"
            >
                <span>
                    Halaman {{ historyState[activeHistoryTab].meta.current_page }} dari {{ historyState[activeHistoryTab].meta.last_page }}
                    ({{ historyState[activeHistoryTab].meta.total }} catatan)
                </span>
                <div class="flex gap-2">
                    <button
                        type="button"
                        class="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium disabled:opacity-40"
                        :disabled="historyState[activeHistoryTab].meta.current_page <= 1 || historyState[activeHistoryTab].loading"
                        @click="loadHistoryTab(activeHistoryTab, historyState[activeHistoryTab].meta.current_page - 1)"
                    >
                        Sebelumnya
                    </button>
                    <button
                        type="button"
                        class="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium disabled:opacity-40"
                        :disabled="historyState[activeHistoryTab].meta.current_page >= historyState[activeHistoryTab].meta.last_page || historyState[activeHistoryTab].loading"
                        @click="loadHistoryTab(activeHistoryTab, historyState[activeHistoryTab].meta.current_page + 1)"
                    >
                        Berikutnya
                    </button>
                </div>
            </div>
        </div>
        </div>

        <!-- Operational Action Form Modal -->
        <WorkOrderOperationFormModal
            :open="opFormOpen"
            :action-type="opFormAction"
            :company-id="companyId"
            :user-id="userId"
            :work-order="workOrder"
            :batch="opFormBatch"
            :reversal-target="opFormReversalTarget"
            :locations="locations"
            :locations-loading="locationsLoading"
            :location-lookup-error="locationLookupError"
            :stock-items-by-id="stockItemsById"
            @close="opFormOpen = false"
            @completed="handleOperationCompleted"
            @pending-changed="syncPendingOperations"
            @conflict-reload="handleOperationConflictReload"
            @scope-lost="emit('scope-lost', $event)"
        />
    </div>
</template>
