<script setup>
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import { X, Plus, Trash2, AlertCircle, RefreshCw, ShieldAlert } from '@lucide/vue'
import {
    listWorkOrderMaterialIssues,
    listProductionBatchQcResults,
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
    generateUuidV4,
    formatEditableDecimal,
    parsePositiveSafeId,
    isUnknownManufacturingOutcome,
    isReplayAccessBlockedOutcome,
    shouldClearPendingCreateOnError,
} from '../../../utils/manufacturing.js'
import {
    PRODUCTION_ACTION_LABELS,
    REVERSAL_SOURCE_TYPE_LABELS,
    REVERSAL_DEPENDENCY_HINTS,
    isPositiveDecimal4,
    getWorkOrderCloseBlockers,
    isWorkOrderOutputBelowTarget,
    filterActiveLocationsByType,
    extractPositiveWipAllocations,
    mergeUniqueAllocations,
    mapProductionServerValidationErrors,
    validateMaterialIssueForm,
    buildMaterialIssuePayload,
    validateProductionBatchForm,
    buildProductionBatchPayload,
    validateMaterialReturnForm,
    buildMaterialReturnPayload,
    validateProductionQcResultForm,
    buildProductionQcResultPayload,
    validateProductionPutawayForm,
    buildProductionPutawayPayload,
    validateProductionReversalForm,
    buildProductionReversalPayload,
    validateWorkOrderCloseForm,
    buildWorkOrderClosePayload,
    validateWorkOrderReopenForm,
    buildWorkOrderReopenPayload,
    loadPendingProductionOperation,
    acquirePendingProductionOperation,
    markPendingProductionOperationUncertain,
    clearPendingProductionOperation,
    withPendingProductionOperationMutex,
    subscribePendingProductionOperationsForWorkOrder,
} from '../../../utils/manufacturingProduction.js'
import { showSuccess, showError } from '../../../utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    actionType: { type: String, default: '' },
    companyId: { type: [Number, String], required: true },
    userId: { type: [Number, String], default: null },
    workOrder: { type: Object, default: null },
    batch: { type: Object, default: null },
    reversalTarget: { type: Object, default: null }, // { sourceType, sourceId, label }
    locations: { type: Array, default: () => [] },
    locationsLoading: { type: Boolean, default: false },
    locationLookupError: { type: String, default: '' },
    stockItemsById: { type: Object, default: () => new Map() },
})

const emit = defineEmits(['close', 'completed', 'pending-changed', 'conflict-reload', 'scope-lost'])

const rawMaterialLocations = computed(() => filterActiveLocationsByType(props.locations, 'raw_material'))
const wipLocations = computed(() => filterActiveLocationsByType(props.locations, 'work_in_progress'))
const finishedGoodsLocations = computed(() => filterActiveLocationsByType(props.locations, 'finished_goods'))
const qcLocations = computed(() => filterActiveLocationsByType(props.locations, 'quality_control'))
const quarantineLocations = computed(() => filterActiveLocationsByType(props.locations, 'quarantine'))

const woLinesById = computed(() => {
    const map = new Map()
    for (const line of props.workOrder?.lines || []) {
        const id = parsePositiveSafeId(line?.id)
        if (id) map.set(id, line)
    }
    return map
})

const targetKey = computed(() => {
    if (props.actionType === 'qc_result' || props.actionType === 'putaway') {
        const bid = parsePositiveSafeId(props.batch?.id)
        return bid ? `b${bid}` : ''
    }
    if (props.actionType === 'production_reversal') {
        const sid = parsePositiveSafeId(props.reversalTarget?.sourceId)
        const st = String(props.reversalTarget?.sourceType || '').trim()
        return st && sid ? `${st}_${sid}` : ''
    }
    return ''
})

const modalTitle = computed(() => PRODUCTION_ACTION_LABELS[props.actionType] || 'Aksi Produksi')
const closeBlockers = computed(() => getWorkOrderCloseBlockers(props.workOrder))
const isUnderTarget = computed(() => isWorkOrderOutputBelowTarget(props.workOrder))

// Form state
const form = ref({})
const clientRequestId = ref('')
const activePending = ref(null)
const submitting = ref(false)
const fieldErrors = ref({})
const lineErrors = ref({})
const formError = ref('')
const conflictMessage = ref('')

// Paginated WIP allocations (for production_batch & material_return)
const allocations = ref([])
const allocPage = ref(1)
const allocLastPage = ref(1)
const allocTotal = ref(0)
const allocLoading = ref(false)
const allocLoadingMore = ref(false)
const allocError = ref('')
let allocSeq = 0

// Active QC results for putaway
const qcResults = ref([])
const qcResultsLoading = ref(false)
const qcResultsError = ref('')
let qcSeq = 0

let unsubscribePending = () => {}

const allocationsById = computed(() => {
    const map = new Map()
    for (const a of allocations.value) {
        map.set(Number(a.material_issue_line_id), a)
    }
    return map
})

const activeQcResults = computed(() =>
    qcResults.value.filter((q) => !q.is_reversed && !q.reversed_at && isPositiveDecimal4(q.passed_pending_putaway_quantity))
)

const selectedQcResult = computed(() => {
    const id = parsePositiveSafeId(form.value.qc_result_id)
    return id ? activeQcResults.value.find((q) => Number(q.id) === id) ?? null : null
})

const requiresLocationLookup = computed(() => {
    if (['material_issue', 'production_batch', 'material_return', 'putaway'].includes(props.actionType)) {
        return true
    }
    if (props.actionType === 'qc_result') {
        return isPositiveDecimal4(form.value?.failed_quantity)
    }
    return false
})

const locationBlocked = computed(() => Boolean(requiresLocationLookup.value && props.locationLookupError))

function syncActivePending() {
    if (!props.open || !props.actionType || !props.workOrder?.id) {
        activePending.value = null
        return
    }
    activePending.value = loadPendingProductionOperation(
        props.userId,
        props.companyId,
        props.workOrder.id,
        props.actionType,
        { targetKey: targetKey.value },
    )
}

function bindPendingSync() {
    unsubscribePending()
    if (!props.open || !props.actionType || !props.workOrder?.id) {
        activePending.value = null
        return
    }
    unsubscribePending = subscribePendingProductionOperationsForWorkOrder(
        props.userId,
        props.companyId,
        props.workOrder.id,
        () => { syncActivePending() },
    )
    syncActivePending()
}

onBeforeUnmount(() => {
    unsubscribePending()
})

async function fetchWipAllocations(page = 1, append = false) {
    const cid = parsePositiveSafeId(props.companyId)
    const wid = parsePositiveSafeId(props.workOrder?.id)
    if (!cid || !wid) return
    const seq = ++allocSeq
    const reqAction = props.actionType

    if (append) {
        allocLoadingMore.value = true
        allocError.value = ''
    } else {
        allocLoading.value = true
        allocError.value = ''
        allocations.value = []
        allocPage.value = 1
        allocLastPage.value = 1
        allocTotal.value = 0
    }

    try {
        const res = await listWorkOrderMaterialIssues(cid, wid, { page, per_page: 25 })
        if (
            seq !== allocSeq
            || !props.open
            || parsePositiveSafeId(props.companyId) !== cid
            || parsePositiveSafeId(props.workOrder?.id) !== wid
            || props.actionType !== reqAction
        ) {
            return
        }
        const incoming = extractPositiveWipAllocations(res.data)
        allocations.value = append ? mergeUniqueAllocations(allocations.value, incoming) : incoming
        allocPage.value = res.meta.current_page
        allocLastPage.value = res.meta.last_page
        allocTotal.value = res.meta.total
    } catch (err) {
        if (seq !== allocSeq) return
        const parsed = extractApiError(err, 'Gagal memuat alokasi WIP dari histori pengeluaran bahan.')
        allocError.value = parsed.message
    } finally {
        if (seq === allocSeq) {
            allocLoading.value = false
            allocLoadingMore.value = false
        }
    }
}

async function fetchBatchActiveQcResults() {
    const cid = parsePositiveSafeId(props.companyId)
    const wid = parsePositiveSafeId(props.workOrder?.id)
    const bid = parsePositiveSafeId(props.batch?.id)
    if (!cid || !wid || !bid) return
    const seq = ++qcSeq
    qcResultsLoading.value = true
    qcResultsError.value = ''
    qcResults.value = []

    try {
        const res = await listProductionBatchQcResults(cid, wid, bid, { page: 1, per_page: 50 })
        if (
            seq !== qcSeq
            || !props.open
            || parsePositiveSafeId(props.companyId) !== cid
            || parsePositiveSafeId(props.workOrder?.id) !== wid
            || parsePositiveSafeId(props.batch?.id) !== bid
        ) {
            return
        }
        qcResults.value = res.data
        const active = res.data.filter((q) => !q.is_reversed && !q.reversed_at && isPositiveDecimal4(q.passed_pending_putaway_quantity))
        if (!form.value.qc_result_id && active.length === 1) {
            form.value.qc_result_id = String(active[0].id)
            if (!form.value.quantity) {
                form.value.quantity = formatEditableDecimal(active[0].passed_pending_putaway_quantity)
            }
        }
    } catch (err) {
        if (seq !== qcSeq) return
        qcResultsError.value = extractApiError(err, 'Gagal memuat hasil inspeksi QC batch.').message
    } finally {
        if (seq === qcSeq) qcResultsLoading.value = false
    }
}

function hydrateForm() {
    fieldErrors.value = {}
    lineErrors.value = {}
    formError.value = ''
    conflictMessage.value = ''
    clientRequestId.value = generateUuidV4()

    if (props.actionType === 'material_issue') {
        const defaultLines = (props.workOrder?.lines || [])
            .filter((l) => isPositiveDecimal4(l.quantity_remaining_to_issue ?? l.quantity_required))
            .map((l) => ({
                work_order_line_id: String(l.id),
                quantity: '',
            }))
        form.value = {
            source_location_id: rawMaterialLocations.value[0]?.id ? String(rawMaterialLocations.value[0].id) : '',
            wip_location_id: wipLocations.value[0]?.id ? String(wipLocations.value[0].id) : '',
            note: '',
            lines: defaultLines.length > 0 ? defaultLines : [{ work_order_line_id: '', quantity: '' }],
        }
    } else if (props.actionType === 'production_batch') {
        form.value = {
            destination_mode: 'finished_goods',
            finished_goods_location_id: finishedGoodsLocations.value[0]?.id ? String(finishedGoodsLocations.value[0].id) : '',
            qc_location_id: qcLocations.value[0]?.id ? String(qcLocations.value[0].id) : '',
            output_quantity: '',
            note: '',
            lines: [{ material_issue_line_id: '', quantity: '' }],
        }
        fetchWipAllocations(1, false)
    } else if (props.actionType === 'material_return') {
        form.value = {
            destination_location_id: rawMaterialLocations.value[0]?.id ? String(rawMaterialLocations.value[0].id) : '',
            note: '',
            lines: [{ material_issue_line_id: '', quantity: '' }],
        }
        fetchWipAllocations(1, false)
    } else if (props.actionType === 'qc_result') {
        form.value = {
            passed_quantity: formatEditableDecimal(props.batch?.output_quantity),
            failed_quantity: '0',
            quarantine_location_id: quarantineLocations.value[0]?.id ? String(quarantineLocations.value[0].id) : '',
            note: '',
        }
    } else if (props.actionType === 'putaway') {
        form.value = {
            qc_result_id: '',
            finished_goods_location_id: finishedGoodsLocations.value[0]?.id ? String(finishedGoodsLocations.value[0].id) : '',
            quantity: '',
            note: '',
        }
        fetchBatchActiveQcResults()
    } else if (props.actionType === 'production_reversal') {
        form.value = {
            source_type: props.reversalTarget?.sourceType || '',
            source_id: props.reversalTarget?.sourceId ? String(props.reversalTarget.sourceId) : '',
            reason: '',
        }
    } else if (props.actionType === 'close' || props.actionType === 'reopen') {
        form.value = {
            reason: '',
        }
    } else {
        form.value = {}
    }
}

const dialogRef = ref(null)
let previousFocusedEl = null

function handleDialogKeydown(event) {
    if (!props.open) return
    if (document.querySelector('[role="alertdialog"]')) return
    if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!submitting.value) emit('close')
        return
    }
    if (event.key !== 'Tab' || !dialogRef.value) return
    const focusable = [...dialogRef.value.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]')].filter((el) => el.getClientRects().length)
    if (focusable.length === 0) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!dialogRef.value.contains(document.activeElement) || (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault()
        first?.focus()
    } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
    }
}

watch(
    () => props.open,
    async (isOpen, wasOpen) => {
        if (isOpen && !wasOpen) {
            previousFocusedEl = document.activeElement
            document.addEventListener('keydown', handleDialogKeydown)
            await nextTick()
            const firstField = dialogRef.value?.querySelector('input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled)')
            firstField?.focus()
        } else if (!isOpen && wasOpen) {
            document.removeEventListener('keydown', handleDialogKeydown)
            if (previousFocusedEl?.isConnected) {
                previousFocusedEl.focus()
            }
            previousFocusedEl = null
        }
    }
)

onBeforeUnmount(() => {
    document.removeEventListener('keydown', handleDialogKeydown)
})

watch(
    () => [props.open, props.actionType, props.companyId, props.userId, props.workOrder?.id, props.batch?.id, props.reversalTarget?.sourceType, props.reversalTarget?.sourceId],
    (next, prev) => {
        if (prev && next.every((val, idx) => val === prev[idx])) {
            return
        }
        const [isOpen] = next
        allocSeq++
        qcSeq++
        if (!isOpen) {
            unsubscribePending()
            activePending.value = null
            return
        }
        hydrateForm()
        bindPendingSync()
    },
    { immediate: true },
)

// Auto-fill location defaults when locations finish loading if user hasn't picked yet
watch(
    () => props.locations,
    () => {
        if (!props.open) return
        if (props.actionType === 'material_issue') {
            if (!form.value.source_location_id && rawMaterialLocations.value[0]?.id) {
                form.value.source_location_id = String(rawMaterialLocations.value[0].id)
            }
            if (!form.value.wip_location_id && wipLocations.value[0]?.id) {
                form.value.wip_location_id = String(wipLocations.value[0].id)
            }
        } else if (props.actionType === 'production_batch') {
            if (!form.value.finished_goods_location_id && finishedGoodsLocations.value[0]?.id) {
                form.value.finished_goods_location_id = String(finishedGoodsLocations.value[0].id)
            }
            if (!form.value.qc_location_id && qcLocations.value[0]?.id) {
                form.value.qc_location_id = String(qcLocations.value[0].id)
            }
        } else if (props.actionType === 'material_return') {
            if (!form.value.destination_location_id && rawMaterialLocations.value[0]?.id) {
                form.value.destination_location_id = String(rawMaterialLocations.value[0].id)
            }
        } else if (props.actionType === 'qc_result') {
            if (!form.value.quarantine_location_id && quarantineLocations.value[0]?.id) {
                form.value.quarantine_location_id = String(quarantineLocations.value[0].id)
            }
        } else if (props.actionType === 'putaway') {
            if (!form.value.finished_goods_location_id && finishedGoodsLocations.value[0]?.id) {
                form.value.finished_goods_location_id = String(finishedGoodsLocations.value[0].id)
            }
        }
    },
)

function addRow() {
    if (props.actionType === 'material_issue') {
        form.value.lines.push({ work_order_line_id: '', quantity: '' })
    } else if (props.actionType === 'production_batch' || props.actionType === 'material_return') {
        form.value.lines.push({ material_issue_line_id: '', quantity: '' })
    }
}

function removeRow(idx) {
    if (!Array.isArray(form.value.lines) || form.value.lines.length <= 1) return
    form.value.lines.splice(idx, 1)
}

function formatAllocationOption(alloc) {
    const loc = alloc.wip_location?.code ? ` · WIP ${alloc.wip_location.code}` : ''
    return `Alokasi #${alloc.material_issue_line_id} (Pengeluaran #${alloc.material_issue_id}) · ${alloc.item_code} — ${alloc.item_name} · Sisa ${formatStockQuantity(alloc.wip_quantity_remaining, alloc.unit_code || '')}${loc}`
}

async function dispatchOperationApi(reqCompanyId, reqWorkOrderId, reqActionType, reqBatchId, reqPayload) {
    switch (reqActionType) {
        case 'material_issue':
            return createWorkOrderMaterialIssue(reqCompanyId, reqWorkOrderId, reqPayload)
        case 'production_batch':
            return createWorkOrderProductionBatch(reqCompanyId, reqWorkOrderId, reqPayload)
        case 'material_return':
            return createWorkOrderMaterialReturn(reqCompanyId, reqWorkOrderId, reqPayload)
        case 'qc_result':
            return createProductionBatchQcResult(reqCompanyId, reqWorkOrderId, reqBatchId, reqPayload)
        case 'putaway':
            return createProductionBatchPutaway(reqCompanyId, reqWorkOrderId, reqBatchId, reqPayload)
        case 'production_reversal':
            return createWorkOrderProductionReversal(reqCompanyId, reqWorkOrderId, reqPayload)
        case 'close':
            return closeManufacturingWorkOrder(reqCompanyId, reqWorkOrderId, reqPayload)
        case 'reopen':
            return reopenManufacturingWorkOrder(reqCompanyId, reqWorkOrderId, reqPayload)
        default:
            throw new Error(`Aksi produksi tidak dikenal: ${reqActionType}`)
    }
}

function buildOperationSummary(actionType, payload) {
    if (actionType === 'material_issue') {
        return `${payload.lines.length} baris pengeluaran · v${payload.expected_version}`
    }
    if (actionType === 'production_batch') {
        const dest = payload.qc_location_id ? 'Jalur QC' : 'Barang Jadi'
        return `Output ${formatStockQuantity(payload.output_quantity, props.workOrder?.product_unit_code || '')} (${dest}) · v${payload.expected_version}`
    }
    if (actionType === 'material_return') {
        return `${payload.lines.length} alokasi dikembalikan · v${payload.expected_version}`
    }
    if (actionType === 'qc_result') {
        return `Batch #${props.batch?.id} · Lulus ${formatStockQuantity(payload.passed_quantity)}, Gagal ${formatStockQuantity(payload.failed_quantity)}`
    }
    if (actionType === 'putaway') {
        return `Batch #${props.batch?.id} · Putaway ${formatStockQuantity(payload.quantity, props.workOrder?.product_unit_code || '')}`
    }
    if (actionType === 'production_reversal') {
        const label = REVERSAL_SOURCE_TYPE_LABELS[payload.source_type] || payload.source_type
        return `Balik ${label} #${payload.source_id}`
    }
    if (actionType === 'close') {
        return `Tutup WO · v${payload.expected_version}`
    }
    if (actionType === 'reopen') {
        return `Buka kembali WO · v${payload.expected_version}`
    }
    return null
}

function validateAndBuildPayload(expectedVersion, uuid) {
    if (props.actionType === 'material_issue') {
        const check = validateMaterialIssueForm(form.value, { woLinesById: woLinesById.value, stockItemsById: props.stockItemsById })
        if (!check.isValid) return { check, payload: null }
        return { check, payload: buildMaterialIssuePayload(form.value, expectedVersion, uuid) }
    }
    if (props.actionType === 'production_batch') {
        const check = validateProductionBatchForm(form.value, {
            allocationsById: allocationsById.value,
            productStockItemId: props.workOrder?.product_stock_item_id,
            stockItemsById: props.stockItemsById,
        })
        if (!check.isValid) return { check, payload: null }
        return { check, payload: buildProductionBatchPayload(form.value, expectedVersion, uuid) }
    }
    if (props.actionType === 'material_return') {
        const check = validateMaterialReturnForm(form.value, {
            allocationsById: allocationsById.value,
            stockItemsById: props.stockItemsById,
        })
        if (!check.isValid) return { check, payload: null }
        return { check, payload: buildMaterialReturnPayload(form.value, expectedVersion, uuid) }
    }
    if (props.actionType === 'qc_result') {
        const check = validateProductionQcResultForm(form.value, {
            batchOutputQuantity: props.batch?.output_quantity,
            productStockItemId: props.workOrder?.product_stock_item_id,
            stockItemsById: props.stockItemsById,
        })
        if (!check.isValid) return { check, payload: null }
        return { check, payload: buildProductionQcResultPayload(form.value, expectedVersion, uuid) }
    }
    if (props.actionType === 'putaway') {
        const check = validateProductionPutawayForm(form.value, {
            maxPendingPutaway: selectedQcResult.value?.passed_pending_putaway_quantity ?? null,
            productStockItemId: props.workOrder?.product_stock_item_id,
            stockItemsById: props.stockItemsById,
        })
        if (!check.isValid) return { check, payload: null }
        return { check, payload: buildProductionPutawayPayload(form.value, expectedVersion, uuid) }
    }
    if (props.actionType === 'production_reversal') {
        const check = validateProductionReversalForm(form.value)
        if (!check.isValid) return { check, payload: null }
        return { check, payload: buildProductionReversalPayload(form.value, expectedVersion, uuid) }
    }
    if (props.actionType === 'close') {
        const check = validateWorkOrderCloseForm(form.value, { isUnderTarget: isUnderTarget.value })
        if (!check.isValid) return { check, payload: null }
        return { check, payload: buildWorkOrderClosePayload(form.value, expectedVersion, uuid) }
    }
    if (props.actionType === 'reopen') {
        const check = validateWorkOrderReopenForm(form.value)
        if (!check.isValid) return { check, payload: null }
        return { check, payload: buildWorkOrderReopenPayload(form.value, expectedVersion, uuid) }
    }
    return { check: { isValid: false, fieldErrors: {}, lineErrors: {} }, payload: null }
}

async function replayActivePending() {
    if (submitting.value || !activePending.value) return
    const snap = activePending.value
    const reqUserId = parsePositiveSafeId(snap.userId ?? props.userId)
    const reqCompanyId = parsePositiveSafeId(snap.companyId ?? props.companyId)
    const reqWorkOrderId = parsePositiveSafeId(snap.workOrderId ?? props.workOrder?.id)
    const reqActionType = snap.actionType
    const reqTargetKey = snap.targetKey || ''
    const reqBatchId = parsePositiveSafeId(snap.batchId ?? props.batch?.id)
    const reqUuid = snap.clientRequestId
    const reqPayload = JSON.parse(JSON.stringify({ ...snap.payload, client_request_id: reqUuid }))

    const isSameContext = () => props.open
        && parsePositiveSafeId(props.userId) === reqUserId
        && parsePositiveSafeId(props.companyId) === reqCompanyId
        && parsePositiveSafeId(props.workOrder?.id) === reqWorkOrderId
        && props.actionType === reqActionType
        && targetKey.value === reqTargetKey

    submitting.value = true
    formError.value = ''
    conflictMessage.value = ''

    try {
        const result = await withPendingProductionOperationMutex(
            reqUserId,
            reqCompanyId,
            reqWorkOrderId,
            reqActionType,
            reqTargetKey,
            () => dispatchOperationApi(reqCompanyId, reqWorkOrderId, reqActionType, reqBatchId, reqPayload),
        )
        clearPendingProductionOperation(reqUserId, reqCompanyId, reqWorkOrderId, reqActionType, {
            targetKey: reqTargetKey,
            expectedClientRequestId: reqUuid,
        })
        emit('pending-changed')
        if (!isSameContext()) return
        syncActivePending()
        const title = result.status === 200
            ? `${PRODUCTION_ACTION_LABELS[reqActionType]} dipulihkan (Replay)`
            : `${PRODUCTION_ACTION_LABELS[reqActionType]} berhasil dicatat`
        showSuccess(title, 'Terkonfirmasi dengan UUID dan payload asli.')
        emit('completed', {
            actionType: reqActionType,
            batchId: reqBatchId,
            status: result.status,
            data: result.data,
            companyId: reqCompanyId,
            workOrderId: reqWorkOrderId,
        })
        emit('close')
    } catch (err) {
        const parsed = extractApiError(err, `Gagal memulihkan ${PRODUCTION_ACTION_LABELS[reqActionType] || 'aksi produksi'}.`)
        if (!shouldClearPendingCreateOnError(parsed, { hasPriorUncertainAttempt: true })) {
            markPendingProductionOperationUncertain(reqUserId, reqCompanyId, reqWorkOrderId, reqActionType, reqUuid, {
                targetKey: reqTargetKey,
            })
            emit('pending-changed')
            if (isSameContext()) {
                syncActivePending()
                if (isUnknownManufacturingOutcome(parsed)) {
                    formError.value = 'Respons server masih belum pasti. UUID, payload, dan versi asli tetap dipertahankan untuk percobaan ulang.'
                } else if (isReplayAccessBlockedOutcome(parsed)) {
                    formError.value = `Pengiriman ulang tertahan oleh akses/cakupan (${parsed.status}): ${parsed.message} Transaksi awal mungkin sudah tersimpan di server, sehingga pemulihan pending tetap dipertahankan.`
                } else {
                    formError.value = `${parsed.message} Karena percobaan sebelumnya belum terkonfirmasi, pending (UUID & payload asli) tetap dipertahankan agar tidak terjadi duplikasi.`
                }
            }
            return
        }
    } finally {
        submitting.value = false
    }
}

async function handleSubmit() {
    if (submitting.value) return
    fieldErrors.value = {}
    lineErrors.value = {}
    formError.value = ''
    conflictMessage.value = ''

    syncActivePending()
    if (activePending.value) {
        await replayActivePending()
        return
    }

    if (locationBlocked.value) {
        formError.value = props.locationLookupError || 'Daftar lokasi gudang tidak dapat diakses (403). Aksi ini diblokir sampai izin baca master gudang tersedia.'
        return
    }

    const reqUserId = parsePositiveSafeId(props.userId)
    const reqCompanyId = parsePositiveSafeId(props.companyId)
    const reqWorkOrderId = parsePositiveSafeId(props.workOrder?.id)
    const reqActionType = props.actionType
    const reqTargetKey = targetKey.value
    const reqBatchId = parsePositiveSafeId(props.batch?.id)
    const reqExpectedVersion = Number(props.workOrder?.version)

    if (!reqCompanyId || !reqWorkOrderId || !Number.isInteger(reqExpectedVersion) || reqExpectedVersion < 1) {
        return
    }

    const { check, payload: candidatePayload } = validateAndBuildPayload(reqExpectedVersion, clientRequestId.value)
    if (!check.isValid || !candidatePayload) {
        fieldErrors.value = check.fieldErrors || {}
        lineErrors.value = check.lineErrors || {}
        formError.value = 'Periksa kembali isian formulir operasional produksi.'
        return
    }

    const isSameContext = () => props.open
        && parsePositiveSafeId(props.userId) === reqUserId
        && parsePositiveSafeId(props.companyId) === reqCompanyId
        && parsePositiveSafeId(props.workOrder?.id) === reqWorkOrderId
        && props.actionType === reqActionType
        && targetKey.value === reqTargetKey

    let reqUuid = null
    let hasPriorUncertainAttempt = false

    submitting.value = true
    try {
        const acquisition = await withPendingProductionOperationMutex(
            reqUserId,
            reqCompanyId,
            reqWorkOrderId,
            reqActionType,
            reqTargetKey,
            () => {
                if (!isSameContext()) {
                    return { acquired: false, existing: null, record: null, reused: false, reason: 'context_changed' }
                }
                return acquirePendingProductionOperation(
                    reqUserId,
                    reqCompanyId,
                    reqWorkOrderId,
                    reqActionType,
                    candidatePayload,
                    {
                        targetKey: reqTargetKey,
                        batchId: reqBatchId,
                        sourceType: reqActionType === 'production_reversal' ? candidatePayload.source_type : null,
                        sourceId: reqActionType === 'production_reversal' ? candidatePayload.source_id : null,
                        summary: buildOperationSummary(reqActionType, candidatePayload),
                    },
                )
            },
        )

        if (acquisition.reason === 'context_changed') return

        if (!acquisition.acquired && acquisition.existing) {
            activePending.value = acquisition.existing
            emit('pending-changed')
            if (isSameContext()) {
                formError.value = 'Masih ada pengiriman aksi produksi sebelumnya yang belum terkonfirmasi. Pulihkan pengiriman awal dengan UUID dan payload asli.'
            }
            return
        }

        if (!acquisition.acquired || !acquisition.record?.payload) {
            if (isSameContext()) {
                formError.value = 'Penyimpanan browser tidak tersedia untuk mencatat status pemulihan transaksi produksi. Transaksi belum dikirim ke server; coba kembali setelah penyimpanan browser tersedia.'
            }
            return
        }

        const reqPayload = acquisition.record.payload
        reqUuid = reqPayload.client_request_id
        hasPriorUncertainAttempt = Boolean(acquisition.reused || acquisition.record.state === 'uncertain')
        clientRequestId.value = reqUuid
        activePending.value = acquisition.record
        emit('pending-changed')

        const result = await dispatchOperationApi(reqCompanyId, reqWorkOrderId, reqActionType, reqBatchId, reqPayload)
        clearPendingProductionOperation(reqUserId, reqCompanyId, reqWorkOrderId, reqActionType, {
            targetKey: reqTargetKey,
            expectedClientRequestId: reqUuid,
        })
        emit('pending-changed')
        if (!isSameContext()) return
        syncActivePending()

        const title = result.status === 200
            ? `${PRODUCTION_ACTION_LABELS[reqActionType]} dipulihkan (Replay)`
            : `${PRODUCTION_ACTION_LABELS[reqActionType]} berhasil dicatat`
        showSuccess(title, 'Data Work Order dan histori diperbarui dari server.')
        emit('completed', {
            actionType: reqActionType,
            batchId: reqBatchId,
            status: result.status,
            data: result.data,
            companyId: reqCompanyId,
            workOrderId: reqWorkOrderId,
        })
        emit('close')
    } catch (err) {
        const parsed = extractApiError(err, `Gagal memproses ${PRODUCTION_ACTION_LABELS[reqActionType] || 'aksi produksi'}.`)
        if (!reqUuid) {
            if (isSameContext()) formError.value = parsed.message
            return
        }

        if (!shouldClearPendingCreateOnError(parsed, { hasPriorUncertainAttempt })) {
            markPendingProductionOperationUncertain(reqUserId, reqCompanyId, reqWorkOrderId, reqActionType, reqUuid, {
                targetKey: reqTargetKey,
            })
            emit('pending-changed')
            if (isSameContext()) {
                syncActivePending()
                if (isUnknownManufacturingOutcome(parsed)) {
                    formError.value = 'Respons server belum pasti (timeout/jaringan/5xx). UUID, payload, dan expected_version asli disimpan untuk dicoba ulang tanpa membuat duplikat.'
                } else if (isReplayAccessBlockedOutcome(parsed)) {
                    formError.value = `Pengiriman ulang tertahan oleh akses/cakupan (${parsed.status}): ${parsed.message} Pending (UUID & payload asli) tetap dipertahankan.`
                } else {
                    formError.value = `${parsed.message} Pending (UUID & payload asli) tetap dipertahankan karena percobaan sebelumnya belum terkonfirmasi.`
                }
            }
            return
        }

        // Definitive rejection on first attempt (no prior unconfirmed attempt) -> clear matching UUID
        clearPendingProductionOperation(reqUserId, reqCompanyId, reqWorkOrderId, reqActionType, {
            targetKey: reqTargetKey,
            expectedClientRequestId: reqUuid,
        })
        emit('pending-changed')
        if (!isSameContext()) return
        syncActivePending()
        clientRequestId.value = generateUuidV4()

        if (parsed.status === 422) {
            const mapped = mapProductionServerValidationErrors(parsed.errors)
            fieldErrors.value = mapped.fieldErrors
            lineErrors.value = mapped.lineErrors
            formError.value = parsed.message
        } else if (parsed.status === 409) {
            conflictMessage.value = `${parsed.message} Data Work Order, versi, progres, dan histori sedang dimuat ulang. Tinjau kondisi terbaru sebelum mengirim ulang.`
            emit('conflict-reload', {
                actionType: reqActionType,
                batchId: reqBatchId,
                companyId: reqCompanyId,
                workOrderId: reqWorkOrderId,
            })
        } else if (parsed.status === 403) {
            formError.value = parsed.message || 'Anda tidak memiliki izin atau penugasan gudang untuk aksi ini.'
        } else if (parsed.status === 404) {
            showError('Tidak ditemukan / di luar cakupan', parsed.message)
            emit('scope-lost', { status: 404, message: parsed.message, companyId: reqCompanyId })
            emit('close')
        } else {
            formError.value = parsed.message
        }
    } finally {
        submitting.value = false
    }
}
</script>

<template>
    <div
        v-if="open && workOrder"
        class="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4"
        role="dialog"
        aria-modal="true"
        data-nested-dialog="true"
        data-testid="wo-op-form-modal"
    >
        <div ref="dialogRef" class="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl sm:p-7">
            <div class="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                    <h3 class="text-lg font-semibold text-slate-900" data-testid="wo-op-form-title">{{ modalTitle }}</h3>
                    <p class="mt-0.5 text-xs text-slate-500">
                        {{ workOrder.wo_number }} · Versi v{{ workOrder.version }} · Gudang {{ workOrder.warehouse?.code || `#${workOrder.warehouse_id}` }}
                    </p>
                </div>
                <button
                    type="button"
                    class="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                    aria-label="Tutup form aksi produksi"
                    @click="emit('close')"
                >
                    <X class="size-5" />
                </button>
            </div>

            <div class="mt-4 space-y-4">
                <!-- Pending Lock Banner (NO Abaikan button) -->
                <div
                    v-if="activePending"
                    class="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900"
                    data-testid="wo-op-form-pending-lock"
                >
                    <div class="flex items-start gap-2">
                        <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                        <div>
                            <p class="font-semibold">Pengiriman {{ modalTitle }} Sebelumnya Belum Terkonfirmasi</p>
                            <p class="mt-0.5">
                                Pembuatan transaksi baru dengan UUID berbeda diblokir agar tidak terjadi duplikasi.
                                UUID asli: <code>{{ activePending.clientRequestId }}</code>
                                · Versi beku: <code>v{{ activePending.payload?.expected_version }}</code>
                            </p>
                        </div>
                    </div>
                    <div>
                        <button
                            type="button"
                            class="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50"
                            :disabled="submitting"
                            data-testid="wo-op-form-retry-pending-btn"
                            @click="replayActivePending"
                        >
                            <RefreshCw class="size-3.5" /> {{ submitting ? 'Mengulang...' : 'Ulangi Kirim (UUID & Payload Asli)' }}
                        </button>
                    </div>
                </div>

                <!-- Location lookup 403 block banner -->
                <div
                    v-if="locationBlocked"
                    class="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900"
                    data-testid="wo-op-form-location-blocked"
                >
                    <ShieldAlert class="mt-0.5 size-4 shrink-0 text-amber-700" />
                    <span>{{ locationLookupError }} Submit diblokir karena aksi ini memerlukan pilihan lokasi gudang aktif.</span>
                </div>

                <!-- 409 Conflict Banner -->
                <div
                    v-if="conflictMessage"
                    class="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900"
                    data-testid="wo-op-form-conflict"
                >
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                    <span>{{ conflictMessage }}</span>
                </div>

                <!-- General Form Error -->
                <div
                    v-if="formError"
                    class="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
                    data-testid="wo-op-form-error"
                >
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-rose-600" />
                    <span>{{ formError }}</span>
                </div>

                <!-- 1. MATERIAL ISSUE FORM -->
                <template v-if="actionType === 'material_issue'">
                    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                            <label class="block text-xs font-medium text-slate-700">Lokasi Bahan Baku Asal *</label>
                            <select
                                v-model="form.source_location_id"
                                :disabled="locationsLoading || locationBlocked"
                                class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                                data-testid="wo-issue-source-location"
                            >
                                <option value="">-- Pilih Lokasi Bahan Baku --</option>
                                <option v-for="loc in rawMaterialLocations" :key="loc.id" :value="String(loc.id)">
                                    {{ loc.code }} — {{ loc.name }}
                                </option>
                            </select>
                            <p v-if="fieldErrors.source_location_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.source_location_id }}</p>
                        </div>
                        <div>
                            <label class="block text-xs font-medium text-slate-700">Lokasi WIP Tujuan *</label>
                            <select
                                v-model="form.wip_location_id"
                                :disabled="locationsLoading || locationBlocked"
                                class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                                data-testid="wo-issue-wip-location"
                            >
                                <option value="">-- Pilih Lokasi WIP --</option>
                                <option v-for="loc in wipLocations" :key="loc.id" :value="String(loc.id)">
                                    {{ loc.code }} — {{ loc.name }}
                                </option>
                            </select>
                            <p v-if="fieldErrors.wip_location_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.wip_location_id }}</p>
                        </div>
                    </div>

                    <div class="space-y-2">
                        <div class="flex items-center justify-between">
                            <label class="text-xs font-semibold text-slate-700">Baris Pengeluaran Bahan (per Baris WO)</label>
                            <button
                                type="button"
                                class="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                data-testid="wo-issue-add-line-btn"
                                @click="addRow"
                            >
                                <Plus class="size-3.5" /> Tambah Baris
                            </button>
                        </div>
                        <p v-if="fieldErrors.lines" class="text-xs text-rose-600">{{ fieldErrors.lines }}</p>
                        <div
                            v-for="(row, idx) in form.lines"
                            :key="idx"
                            class="rounded-xl border border-slate-200 bg-slate-50/60 p-3"
                            :data-testid="`wo-issue-line-row-${idx}`"
                        >
                            <div class="grid grid-cols-1 gap-2 sm:grid-cols-12">
                                <div class="sm:col-span-7">
                                    <select
                                        v-model="row.work_order_line_id"
                                        class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                                        :data-testid="`wo-issue-line-select-${idx}`"
                                    >
                                        <option value="">-- Pilih Bahan WO --</option>
                                        <option v-for="wl in workOrder.lines || []" :key="wl.id" :value="String(wl.id)">
                                            {{ wl.component_item_code }} — {{ wl.component_item_name }} (Sisa jatah: {{ formatStockQuantity(wl.quantity_remaining_to_issue ?? wl.quantity_required, wl.unit_code || '') }})
                                        </option>
                                    </select>
                                    <p v-if="lineErrors[idx]?.work_order_line_id" class="mt-1 text-xs text-rose-600" :data-testid="`wo-issue-line-err-id-${idx}`">
                                        {{ lineErrors[idx].work_order_line_id }}
                                    </p>
                                </div>
                                <div class="sm:col-span-4">
                                    <input
                                        v-model="row.quantity"
                                        type="text"
                                        inputmode="decimal"
                                        placeholder="Kuantitas"
                                        class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs tabular-nums"
                                        :data-testid="`wo-issue-line-qty-${idx}`"
                                    />
                                    <p v-if="lineErrors[idx]?.quantity" class="mt-1 text-xs text-rose-600" :data-testid="`wo-issue-line-err-qty-${idx}`">
                                        {{ lineErrors[idx].quantity }}
                                    </p>
                                </div>
                                <div class="flex items-start justify-end sm:col-span-1">
                                    <button
                                        type="button"
                                        class="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                                        :disabled="form.lines.length <= 1"
                                        aria-label="Hapus baris"
                                        @click="removeRow(idx)"
                                    >
                                        <Trash2 class="size-4" />
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div>
                        <label class="block text-xs font-medium text-slate-700">Catatan (Opsional)</label>
                        <textarea v-model="form.note" rows="2" maxlength="1000" class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" data-testid="wo-op-note" />
                    </div>
                </template>

                <!-- 2. PRODUCTION BATCH FORM -->
                <template v-else-if="actionType === 'production_batch'">
                    <div class="rounded-xl border border-blue-100 bg-blue-50/70 p-3 text-xs text-blue-900">
                        <p class="font-medium">Tujuan Output Batch (Dipilih Eksplisit)</p>
                        <p class="mt-0.5 text-blue-800">
                            Flag <code>requires_qc</code> produk tidak diekspos pada katalog operator; pilih jalur tujuan yang sesuai dan server akan memvalidasinya terhadap konfigurasi item stok produk.
                        </p>
                        <div class="mt-2 flex flex-wrap gap-3">
                            <label class="inline-flex cursor-pointer items-center gap-1.5 font-medium">
                                <input v-model="form.destination_mode" type="radio" value="finished_goods" data-testid="wo-batch-dest-fg-radio" />
                                Jalur Langsung → Barang Jadi
                            </label>
                            <label class="inline-flex cursor-pointer items-center gap-1.5 font-medium">
                                <input v-model="form.destination_mode" type="radio" value="qc" data-testid="wo-batch-dest-qc-radio" />
                                Jalur QC → Lokasi QC
                            </label>
                        </div>
                    </div>

                    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div v-if="form.destination_mode === 'finished_goods'">
                            <label class="block text-xs font-medium text-slate-700">Lokasi Barang Jadi Tujuan *</label>
                            <select
                                v-model="form.finished_goods_location_id"
                                :disabled="locationsLoading || locationBlocked"
                                class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                                data-testid="wo-batch-fg-location"
                            >
                                <option value="">-- Pilih Lokasi Barang Jadi --</option>
                                <option v-for="loc in finishedGoodsLocations" :key="loc.id" :value="String(loc.id)">
                                    {{ loc.code }} — {{ loc.name }}
                                </option>
                            </select>
                            <p v-if="fieldErrors.finished_goods_location_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.finished_goods_location_id }}</p>
                        </div>
                        <div v-else>
                            <label class="block text-xs font-medium text-slate-700">Lokasi QC Tujuan *</label>
                            <select
                                v-model="form.qc_location_id"
                                :disabled="locationsLoading || locationBlocked"
                                class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                                data-testid="wo-batch-qc-location"
                            >
                                <option value="">-- Pilih Lokasi QC --</option>
                                <option v-for="loc in qcLocations" :key="loc.id" :value="String(loc.id)">
                                    {{ loc.code }} — {{ loc.name }}
                                </option>
                            </select>
                            <p v-if="fieldErrors.qc_location_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.qc_location_id }}</p>
                        </div>

                        <div>
                            <label class="block text-xs font-medium text-slate-700">Kuantitas Output ({{ workOrder.product_unit_code }}) *</label>
                            <input
                                v-model="form.output_quantity"
                                type="text"
                                inputmode="decimal"
                                placeholder="Contoh: 18"
                                class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                                data-testid="wo-batch-output-qty"
                            />
                            <p class="mt-0.5 text-[11px] text-slate-500">Sisa target: {{ formatStockQuantity(workOrder.quantity_remaining_to_produce ?? workOrder.target_quantity, workOrder.product_unit_code || '') }}</p>
                            <p v-if="fieldErrors.output_quantity" class="mt-1 text-xs text-rose-600">{{ fieldErrors.output_quantity }}</p>
                        </div>
                    </div>

                    <!-- Paginated WIP Allocation Selector -->
                    <div class="space-y-2">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <label class="text-xs font-semibold text-slate-700">Rincian Konsumsi Alokasi WIP (material_issue_line_id)</label>
                                <p class="text-[11px] text-slate-500" data-testid="wo-op-alloc-pagination-info">
                                    Alokasi aktif dimuat: {{ allocations.length }} (halaman {{ allocPage }} dari {{ allocLastPage }})
                                </p>
                            </div>
                            <div class="flex items-center gap-2">
                                <button
                                    v-if="allocPage < allocLastPage"
                                    type="button"
                                    class="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                                    :disabled="allocLoadingMore"
                                    data-testid="wo-op-alloc-load-more-btn"
                                    @click="fetchWipAllocations(allocPage + 1, true)"
                                >
                                    <RefreshCw class="size-3" :class="{ 'animate-spin': allocLoadingMore }" />
                                    {{ allocLoadingMore ? 'Memuat...' : 'Muat Alokasi Halaman Berikutnya' }}
                                </button>
                                <button
                                    type="button"
                                    class="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                    data-testid="wo-batch-add-line-btn"
                                    @click="addRow"
                                >
                                    <Plus class="size-3.5" /> Tambah Baris
                                </button>
                            </div>
                        </div>

                        <p v-if="allocError" class="text-xs text-rose-600">{{ allocError }}</p>
                        <p v-if="fieldErrors.lines" class="text-xs text-rose-600">{{ fieldErrors.lines }}</p>
                        <p v-if="!allocLoading && allocations.length === 0" class="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                            Belum ada alokasi bahan WIP aktif dengan sisa positif pada Work Order ini. Lakukan pengeluaran bahan terlebih dahulu.
                        </p>

                        <div
                            v-for="(row, idx) in form.lines"
                            :key="idx"
                            class="rounded-xl border border-slate-200 bg-slate-50/60 p-3"
                            :data-testid="`wo-batch-line-row-${idx}`"
                        >
                            <div class="grid grid-cols-1 gap-2 sm:grid-cols-12">
                                <div class="sm:col-span-7">
                                    <select
                                        v-model="row.material_issue_line_id"
                                        :disabled="allocLoading"
                                        class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                                        :data-testid="`wo-batch-line-alloc-${idx}`"
                                    >
                                        <option value="">-- Pilih Alokasi WIP --</option>
                                        <option v-for="alloc in allocations" :key="alloc.material_issue_line_id" :value="String(alloc.material_issue_line_id)">
                                            {{ formatAllocationOption(alloc) }}
                                        </option>
                                    </select>
                                    <p v-if="lineErrors[idx]?.material_issue_line_id" class="mt-1 text-xs text-rose-600" :data-testid="`wo-batch-line-err-id-${idx}`">
                                        {{ lineErrors[idx].material_issue_line_id }}
                                    </p>
                                </div>
                                <div class="sm:col-span-4">
                                    <input
                                        v-model="row.quantity"
                                        type="text"
                                        inputmode="decimal"
                                        placeholder="Jumlah konsumsi"
                                        class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs tabular-nums"
                                        :data-testid="`wo-batch-line-qty-${idx}`"
                                    />
                                    <p v-if="lineErrors[idx]?.quantity" class="mt-1 text-xs text-rose-600" :data-testid="`wo-batch-line-err-qty-${idx}`">
                                        {{ lineErrors[idx].quantity }}
                                    </p>
                                </div>
                                <div class="flex items-start justify-end sm:col-span-1">
                                    <button
                                        type="button"
                                        class="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                                        :disabled="form.lines.length <= 1"
                                        aria-label="Hapus baris"
                                        @click="removeRow(idx)"
                                    >
                                        <Trash2 class="size-4" />
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div>
                        <label class="block text-xs font-medium text-slate-700">Catatan (Opsional)</label>
                        <textarea v-model="form.note" rows="2" maxlength="1000" class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" data-testid="wo-op-note" />
                    </div>
                </template>

                <!-- 3. MATERIAL RETURN FORM -->
                <template v-else-if="actionType === 'material_return'">
                    <div>
                        <label class="block text-xs font-medium text-slate-700">Lokasi Bahan Baku Tujuan *</label>
                        <select
                            v-model="form.destination_location_id"
                            :disabled="locationsLoading || locationBlocked"
                            class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                            data-testid="wo-return-dest-location"
                        >
                            <option value="">-- Pilih Lokasi Bahan Baku --</option>
                            <option v-for="loc in rawMaterialLocations" :key="loc.id" :value="String(loc.id)">
                                {{ loc.code }} — {{ loc.name }}
                            </option>
                        </select>
                        <p v-if="fieldErrors.destination_location_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.destination_location_id }}</p>
                    </div>

                    <div class="space-y-2">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <label class="text-xs font-semibold text-slate-700">Rincian Alokasi WIP Dikembalikan (material_issue_line_id)</label>
                                <p class="text-[11px] text-slate-500" data-testid="wo-op-alloc-pagination-info">
                                    Alokasi aktif dimuat: {{ allocations.length }} (halaman {{ allocPage }} dari {{ allocLastPage }})
                                </p>
                            </div>
                            <div class="flex items-center gap-2">
                                <button
                                    v-if="allocPage < allocLastPage"
                                    type="button"
                                    class="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                                    :disabled="allocLoadingMore"
                                    data-testid="wo-op-alloc-load-more-btn"
                                    @click="fetchWipAllocations(allocPage + 1, true)"
                                >
                                    <RefreshCw class="size-3" :class="{ 'animate-spin': allocLoadingMore }" />
                                    {{ allocLoadingMore ? 'Memuat...' : 'Muat Alokasi Halaman Berikutnya' }}
                                </button>
                                <button
                                    type="button"
                                    class="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                    data-testid="wo-return-add-line-btn"
                                    @click="addRow"
                                >
                                    <Plus class="size-3.5" /> Tambah Baris
                                </button>
                            </div>
                        </div>

                        <p v-if="allocError" class="text-xs text-rose-600">{{ allocError }}</p>
                        <p v-if="fieldErrors.lines" class="text-xs text-rose-600">{{ fieldErrors.lines }}</p>

                        <div
                            v-for="(row, idx) in form.lines"
                            :key="idx"
                            class="rounded-xl border border-slate-200 bg-slate-50/60 p-3"
                            :data-testid="`wo-return-line-row-${idx}`"
                        >
                            <div class="grid grid-cols-1 gap-2 sm:grid-cols-12">
                                <div class="sm:col-span-7">
                                    <select
                                        v-model="row.material_issue_line_id"
                                        :disabled="allocLoading"
                                        class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                                        :data-testid="`wo-return-line-alloc-${idx}`"
                                    >
                                        <option value="">-- Pilih Alokasi WIP --</option>
                                        <option v-for="alloc in allocations" :key="alloc.material_issue_line_id" :value="String(alloc.material_issue_line_id)">
                                            {{ formatAllocationOption(alloc) }}
                                        </option>
                                    </select>
                                    <p v-if="lineErrors[idx]?.material_issue_line_id" class="mt-1 text-xs text-rose-600" :data-testid="`wo-return-line-err-id-${idx}`">
                                        {{ lineErrors[idx].material_issue_line_id }}
                                    </p>
                                </div>
                                <div class="sm:col-span-4">
                                    <input
                                        v-model="row.quantity"
                                        type="text"
                                        inputmode="decimal"
                                        placeholder="Jumlah kembali"
                                        class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs tabular-nums"
                                        :data-testid="`wo-return-line-qty-${idx}`"
                                    />
                                    <p v-if="lineErrors[idx]?.quantity" class="mt-1 text-xs text-rose-600" :data-testid="`wo-return-line-err-qty-${idx}`">
                                        {{ lineErrors[idx].quantity }}
                                    </p>
                                </div>
                                <div class="flex items-start justify-end sm:col-span-1">
                                    <button
                                        type="button"
                                        class="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                                        :disabled="form.lines.length <= 1"
                                        aria-label="Hapus baris"
                                        @click="removeRow(idx)"
                                    >
                                        <Trash2 class="size-4" />
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div>
                        <label class="block text-xs font-medium text-slate-700">Catatan (Opsional)</label>
                        <textarea v-model="form.note" rows="2" maxlength="1000" class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" data-testid="wo-op-note" />
                    </div>
                </template>

                <!-- 4. QC RESULT FORM -->
                <template v-else-if="actionType === 'qc_result'">
                    <div class="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                        <p class="font-semibold text-slate-900">Batch #{{ batch?.id }} — Output {{ formatStockQuantity(batch?.output_quantity, workOrder.product_unit_code || '') }}</p>
                        <p class="mt-0.5">Jumlah Lulus + Gagal harus sama persis dengan output batch ({{ formatStockQuantity(batch?.output_quantity, workOrder.product_unit_code || '') }}).</p>
                    </div>
                    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                            <label class="block text-xs font-medium text-slate-700">Kuantitas Lulus QC *</label>
                            <input
                                v-model="form.passed_quantity"
                                type="text"
                                inputmode="decimal"
                                class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                                data-testid="wo-qc-passed-qty"
                            />
                            <p v-if="fieldErrors.passed_quantity" class="mt-1 text-xs text-rose-600">{{ fieldErrors.passed_quantity }}</p>
                        </div>
                        <div>
                            <label class="block text-xs font-medium text-slate-700">Kuantitas Gagal QC *</label>
                            <input
                                v-model="form.failed_quantity"
                                type="text"
                                inputmode="decimal"
                                class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                                data-testid="wo-qc-failed-qty"
                            />
                            <p v-if="fieldErrors.failed_quantity" class="mt-1 text-xs text-rose-600">{{ fieldErrors.failed_quantity }}</p>
                        </div>
                    </div>

                    <div v-if="isPositiveDecimal4(form.failed_quantity)">
                        <label class="block text-xs font-medium text-slate-700">Lokasi Karantina Tujuan (Wajib karena gagal &gt; 0) *</label>
                        <select
                            v-model="form.quarantine_location_id"
                            :disabled="locationsLoading || locationBlocked"
                            class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                            data-testid="wo-qc-quarantine-location"
                        >
                            <option value="">-- Pilih Lokasi Karantina --</option>
                            <option v-for="loc in quarantineLocations" :key="loc.id" :value="String(loc.id)">
                                {{ loc.code }} — {{ loc.name }}
                            </option>
                        </select>
                        <p v-if="fieldErrors.quarantine_location_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.quarantine_location_id }}</p>
                    </div>

                    <div>
                        <label class="block text-xs font-medium text-slate-700">Catatan Inspeksi (Opsional)</label>
                        <textarea v-model="form.note" rows="2" maxlength="1000" class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" data-testid="wo-op-note" />
                    </div>
                </template>

                <!-- 5. PUTAWAY FORM -->
                <template v-else-if="actionType === 'putaway'">
                    <div class="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                        <p class="font-semibold text-slate-900">Putaway Batch #{{ batch?.id }}</p>
                        <p class="mt-0.5">Mendukung putaway parsial hingga sisa hasil lulus QC yang menunggu putaway.</p>
                    </div>
                    <p v-if="qcResultsError" class="text-xs text-rose-600">{{ qcResultsError }}</p>

                    <div>
                        <label class="block text-xs font-medium text-slate-700">Hasil QC Aktif (qc_result_id) *</label>
                        <select
                            v-model="form.qc_result_id"
                            :disabled="qcResultsLoading"
                            class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                            data-testid="wo-putaway-qc-result"
                        >
                            <option value="">-- Pilih Hasil QC Aktif --</option>
                            <option v-for="q in activeQcResults" :key="q.id" :value="String(q.id)">
                                QC #{{ q.id }} · Lulus {{ formatStockQuantity(q.passed_quantity) }} · Sisa Putaway {{ formatStockQuantity(q.passed_pending_putaway_quantity, q.unit_code || workOrder.product_unit_code || '') }}
                            </option>
                        </select>
                        <p v-if="fieldErrors.qc_result_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.qc_result_id }}</p>
                    </div>

                    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                            <label class="block text-xs font-medium text-slate-700">Lokasi Barang Jadi Tujuan *</label>
                            <select
                                v-model="form.finished_goods_location_id"
                                :disabled="locationsLoading || locationBlocked"
                                class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                                data-testid="wo-putaway-fg-location"
                            >
                                <option value="">-- Pilih Lokasi Barang Jadi --</option>
                                <option v-for="loc in finishedGoodsLocations" :key="loc.id" :value="String(loc.id)">
                                    {{ loc.code }} — {{ loc.name }}
                                </option>
                            </select>
                            <p v-if="fieldErrors.finished_goods_location_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.finished_goods_location_id }}</p>
                        </div>
                        <div>
                            <label class="block text-xs font-medium text-slate-700">Kuantitas Putaway *</label>
                            <input
                                v-model="form.quantity"
                                type="text"
                                inputmode="decimal"
                                class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
                                data-testid="wo-putaway-qty"
                            />
                            <p v-if="selectedQcResult" class="mt-0.5 text-[11px] text-slate-500">
                                Maksimal sisa lulus: {{ formatStockQuantity(selectedQcResult.passed_pending_putaway_quantity, selectedQcResult.unit_code || workOrder.product_unit_code || '') }}
                            </p>
                            <p v-if="fieldErrors.quantity" class="mt-1 text-xs text-rose-600">{{ fieldErrors.quantity }}</p>
                        </div>
                    </div>

                    <div>
                        <label class="block text-xs font-medium text-slate-700">Catatan Putaway (Opsional)</label>
                        <textarea v-model="form.note" rows="2" maxlength="1000" class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" data-testid="wo-op-note" />
                    </div>
                </template>

                <!-- 6. PRODUCTION REVERSAL FORM -->
                <template v-else-if="actionType === 'production_reversal'">
                    <div class="rounded-xl border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-900" data-testid="wo-reversal-confirm-info">
                        <p class="font-semibold">
                            Konfirmasi Pembalikan: {{ REVERSAL_SOURCE_TYPE_LABELS[form.source_type] || form.source_type }} #{{ form.source_id }}
                        </p>
                        <p v-if="reversalTarget?.label" class="mt-0.5">{{ reversalTarget.label }}</p>
                        <p class="mt-1.5 text-rose-800">{{ REVERSAL_DEPENDENCY_HINTS[form.source_type] }}</p>
                    </div>
                    <div>
                        <label class="block text-xs font-medium text-slate-700">Alasan Pembalikan (Wajib) *</label>
                        <textarea
                            v-model="form.reason"
                            rows="3"
                            maxlength="1000"
                            placeholder="Jelaskan alasan koreksi/pembalikan dokumen..."
                            class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                            data-testid="wo-reversal-reason"
                        />
                        <p v-if="fieldErrors.reason" class="mt-1 text-xs text-rose-600">{{ fieldErrors.reason }}</p>
                        <p v-if="fieldErrors.source_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.source_id }}</p>
                    </div>
                </template>

                <!-- 7. CLOSE WO FORM -->
                <template v-else-if="actionType === 'close'">
                    <div
                        v-if="closeBlockers.length > 0"
                        class="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900"
                        data-testid="wo-close-blockers"
                    >
                        <p class="font-semibold">Kondisi Penghambat Penutupan Work Order:</p>
                        <ul class="mt-1 list-disc space-y-0.5 pl-4">
                            <li v-for="(msg, i) in closeBlockers" :key="i">{{ msg }}</li>
                        </ul>
                    </div>
                    <div v-else class="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900" data-testid="wo-close-ready">
                        <p class="font-semibold">Work Order siap ditutup.</p>
                        <p class="mt-0.5">
                            Output diproduksi: {{ formatStockQuantity(workOrder.quantity_produced ?? '0') }} / {{ formatStockQuantity(workOrder.target_quantity, workOrder.product_unit_code || '') }}.
                            WIP alokasi nol, inspeksi QC selesai, dan hasil lulus sudah di-putaway.
                        </p>
                    </div>

                    <div>
                        <label class="block text-xs font-medium text-slate-700">
                            Alasan Penutupan {{ isUnderTarget ? '(Wajib karena output di bawah target) *' : '(Opsional)' }}
                        </label>
                        <textarea
                            v-model="form.reason"
                            rows="3"
                            maxlength="1000"
                            placeholder="Alasan penutupan Work Order..."
                            class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                            data-testid="wo-close-reason"
                        />
                        <p v-if="fieldErrors.reason" class="mt-1 text-xs text-rose-600" data-testid="wo-close-reason-error">{{ fieldErrors.reason }}</p>
                    </div>
                </template>

                <!-- 8. REOPEN WO FORM -->
                <template v-else-if="actionType === 'reopen'">
                    <div class="rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">
                        Work Order yang dibuka kembali akan berstatus <strong>Dirilis</strong> sehingga mutasi atau pembalikan produksi dapat dilakukan kembali.
                    </div>
                    <div>
                        <label class="block text-xs font-medium text-slate-700">Alasan Pembukaan Kembali (Wajib) *</label>
                        <textarea
                            v-model="form.reason"
                            rows="3"
                            maxlength="1000"
                            placeholder="Jelaskan alasan membuka kembali Work Order..."
                            class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                            data-testid="wo-reopen-reason"
                        />
                        <p v-if="fieldErrors.reason" class="mt-1 text-xs text-rose-600" data-testid="wo-reopen-reason-error">{{ fieldErrors.reason }}</p>
                    </div>
                </template>
            </div>

            <div class="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
                <button
                    type="button"
                    class="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                    :disabled="submitting"
                    @click="emit('close')"
                >
                    Batal
                </button>
                <button
                    type="button"
                    class="rounded-xl bg-[#014BAA] px-4 py-2 text-sm font-medium text-white hover:bg-[#013C89] disabled:opacity-50"
                    :disabled="submitting || (!activePending && locationBlocked)"
                    data-testid="wo-op-submit-btn"
                    @click="handleSubmit"
                >
                    {{ submitting ? 'Memproses...' : (activePending ? 'Ulangi Kirim (UUID Asli)' : 'Konfirmasi & Kirim') }}
                </button>
            </div>
        </div>
    </div>
</template>
