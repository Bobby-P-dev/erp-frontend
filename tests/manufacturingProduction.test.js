import test from 'node:test'
import assert from 'node:assert/strict'

import {
    WO_STATUSES,
    MANUFACTURING_WO_PERMISSIONS,
    PRODUCTION_REVERSAL_SOURCE_TYPES,
} from '../src/services/manufacturingServices.js'

import {
    getWoStatusMeta,
    generateUuidV4,
    MANUFACTURING_PENDING_PREFIX,
    shouldClearPendingCreateOnError,
} from '../src/utils/manufacturing.js'

import {
    PRODUCTION_OP_PENDING_PREFIX,
    parseNonNegativeScaledDecimal4,
    normalizeNonNegativeDecimal4String,
    validateNonNegativeDecimal4Input,
    compareDecimal4,
    resolveWorkOrderCapabilities,
    getWorkOrderCloseBlockers,
    isWorkOrderOutputBelowTarget,
    summarizeWorkOrderAvailability,
    resolveWorkOrderActionPlan,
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
    getPendingProductionOperationKey,
    acquirePendingProductionOperation,
    loadPendingProductionOperation,
    listPendingProductionOperationsForWorkOrder,
    markPendingProductionOperationUncertain,
    clearPendingProductionOperation,
} from '../src/utils/manufacturingProduction.js'

function makeMemoryStorage() {
    const map = new Map()
    return {
        get length() { return map.size },
        key(i) { return Array.from(map.keys())[i] ?? null },
        getItem(k) { return map.has(k) ? map.get(k) : null },
        setItem(k, v) { map.set(k, String(v)) },
        removeItem(k) { map.delete(k) },
    }
}

test('Sprint 9 constants, closed WO status, and strict can_* capability resolution', () => {
    assert.equal(WO_STATUSES.closed, 'closed')
    assert.equal(getWoStatusMeta('closed').label, 'Ditutup')
    assert.equal(MANUFACTURING_WO_PERMISSIONS.issueMaterials, 'manufacturing-work-orders.issue-materials')
    assert.equal(MANUFACTURING_WO_PERMISSIONS.manageClosure, 'manufacturing-work-orders.manage-closure')
    assert.equal(PRODUCTION_REVERSAL_SOURCE_TYPES.putaway, 'putaway')

    // Missing or false capability fields MUST resolve to false
    const emptyCaps = resolveWorkOrderCapabilities({ id: 1 })
    assert.equal(emptyCaps.canIssueMaterials, false)
    assert.equal(emptyCaps.canPostProductionBatches, false)
    assert.equal(emptyCaps.canReturnMaterials, false)
    assert.equal(emptyCaps.canInspectProduction, false)
    assert.equal(emptyCaps.canPutawayProduction, false)
    assert.equal(emptyCaps.canReverseProduction, false)
    assert.equal(emptyCaps.canClose, false)
    assert.equal(emptyCaps.canReopen, false)

    const partialCaps = resolveWorkOrderCapabilities({ can_issue_materials: true, can_close: false, can_reopen: 'true' })
    assert.equal(partialCaps.canIssueMaterials, true)
    assert.equal(partialCaps.canClose, false)
    assert.equal(partialCaps.canReopen, false) // strict boolean === true
})

test('non-negative decimal scale-4 parser and validator respect DECIMAL(18,4) bounds and allows_fraction', () => {
    assert.equal(parseNonNegativeScaledDecimal4('0'), 0n)
    assert.equal(parseNonNegativeScaledDecimal4('0.0000'), 0n)
    assert.equal(parseNonNegativeScaledDecimal4('0,5'), 5000n)
    assert.equal(normalizeNonNegativeDecimal4String('0,5'), '0.5000')
    assert.equal(normalizeNonNegativeDecimal4String('0.5'), '0.5000')
    assert.notEqual(validateNonNegativeDecimal4Input('0,5', { allowsFraction: false }), null)
    assert.notEqual(validateNonNegativeDecimal4Input('0,12345', { allowsFraction: true }), null)
    assert.notEqual(validateNonNegativeDecimal4Input('', { allowsFraction: true }), null)
    assert.equal(parseNonNegativeScaledDecimal4('17.5'), 175000n)
    assert.equal(parseNonNegativeScaledDecimal4('-1'), null)
    assert.equal(parseNonNegativeScaledDecimal4('1.12345'), null)
    assert.equal(parseNonNegativeScaledDecimal4('99999999999999.9999'), 999999999999999999n)
    assert.equal(parseNonNegativeScaledDecimal4('100000000000000.0000'), null)

    assert.equal(validateNonNegativeDecimal4Input('0', { allowsFraction: false }), null)
    assert.ok(validateNonNegativeDecimal4Input('0.5', { allowsFraction: false }))
    assert.equal(validateNonNegativeDecimal4Input('0.5000', { allowsFraction: true }), null)
    assert.equal(compareDecimal4('18.0000', '25.0000'), -1)
    assert.equal(compareDecimal4('18', '18.0000'), 0)
})

test('material issue, production batch (single destination), and material return validators & payload builders preserve row order and allocation IDs', () => {
    const stockItemsById = new Map([
        [1, { id: 1, allows_fraction: false }],
        [2, { id: 2, allows_fraction: true }],
        [3, { id: 3, allows_fraction: false }],
    ])
    const woLinesById = new Map([
        [101, { id: 101, component_stock_item_id: 2 }],
        [102, { id: 102, component_stock_item_id: 3 }],
    ])

    // Material issue rejects fraction on integer item (row index 1)
    const badIssue = validateMaterialIssueForm({
        source_location_id: '10',
        wip_location_id: '20',
        lines: [
            { work_order_line_id: '101', quantity: '8.0000' },
            { work_order_line_id: '102', quantity: '40.5' },
        ],
    }, { woLinesById, stockItemsById })
    assert.equal(badIssue.isValid, false)
    assert.ok(badIssue.lineErrors[1]?.quantity)

    const uuid1 = generateUuidV4()
    const issuePayload = buildMaterialIssuePayload({
        source_location_id: '10',
        wip_location_id: '20',
        note: 'Issue parsial',
        lines: [
            { work_order_line_id: '101', quantity: '8' },
            { work_order_line_id: '102', quantity: '40' },
        ],
    }, 2, uuid1)
    assert.equal(issuePayload.client_request_id, uuid1)
    assert.equal(issuePayload.expected_version, 2)
    assert.deepEqual(issuePayload.lines, [
        { work_order_line_id: 101, quantity: '8.0000' },
        { work_order_line_id: 102, quantity: '40.0000' },
    ])

    // Production batch sends EXACTLY ONE destination key & uses material_issue_line_id
    const allocationsById = new Map([
        [501, { material_issue_line_id: 501, stock_item_id: 2, wip_quantity_remaining: '8.0000', unit_code: 'KG' }],
        [502, { material_issue_line_id: 502, stock_item_id: 3, wip_quantity_remaining: '40.0000', unit_code: 'PCS' }],
    ])

    const directForm = {
        destination_mode: 'finished_goods',
        finished_goods_location_id: '30',
        qc_location_id: '40',
        output_quantity: '18',
        note: 'Batch 1',
        lines: [
            { material_issue_line_id: '501', quantity: '7.5' },
            { material_issue_line_id: '502', quantity: '38' },
        ],
    }
    assert.equal(validateProductionBatchForm(directForm, { allocationsById, productStockItemId: 1, stockItemsById }).isValid, true)
    const directPayload = buildProductionBatchPayload(directForm, 3, uuid1)
    assert.equal(directPayload.finished_goods_location_id, 30)
    assert.equal('qc_location_id' in directPayload, false)
    assert.equal(directPayload.output_quantity, '18.0000')
    assert.equal(directPayload.lines[0].material_issue_line_id, 501)
    assert.equal(directPayload.lines[0].quantity, '7.5000')

    const qcPayload = buildProductionBatchPayload({ ...directForm, destination_mode: 'qc' }, 3, uuid1)
    assert.equal(qcPayload.qc_location_id, 40)
    assert.equal('finished_goods_location_id' in qcPayload, false)

    // Material return enforces <= wip_quantity_remaining
    const overReturn = validateMaterialReturnForm({
        destination_location_id: '10',
        lines: [{ material_issue_line_id: '501', quantity: '9.0000' }],
    }, { allocationsById, stockItemsById })
    assert.equal(overReturn.isValid, false)
    assert.ok(overReturn.lineErrors[0]?.quantity)

    const validRet = buildMaterialReturnPayload({
        destination_location_id: '10',
        note: 'Sisa WIP',
        lines: [{ material_issue_line_id: '501', quantity: '0.5' }],
    }, 4, uuid1)
    assert.deepEqual(validRet.lines, [{ material_issue_line_id: 501, quantity: '0.5000' }])
})

test('QC result, putaway, reversal, close, and reopen validators enforce exact rules & blockers', () => {
    const stockItemsById = new Map([[1, { id: 1, allows_fraction: false }]])

    // QC: passed + failed MUST equal batch output; quarantine required only when failed > 0
    const badSum = validateProductionQcResultForm({ passed_quantity: '16', failed_quantity: '1', quarantine_location_id: '50' }, { batchOutputQuantity: '18.0000', productStockItemId: 1, stockItemsById })
    assert.equal(badSum.isValid, false)

    const missingQuarantine = validateProductionQcResultForm({ passed_quantity: '17', failed_quantity: '1', quarantine_location_id: '' }, { batchOutputQuantity: '18.0000', productStockItemId: 1, stockItemsById })
    assert.equal(missingQuarantine.isValid, false)
    assert.ok(missingQuarantine.fieldErrors.quarantine_location_id)

    const allPassNoQuarantine = validateProductionQcResultForm({ passed_quantity: '18', failed_quantity: '0', quarantine_location_id: '' }, { batchOutputQuantity: '18.0000', productStockItemId: 1, stockItemsById })
    assert.equal(allPassNoQuarantine.isValid, true)
    const allPassPayload = buildProductionQcResultPayload({ passed_quantity: '18', failed_quantity: '0', quarantine_location_id: '50', note: '' }, 5, generateUuidV4())
    assert.equal(allPassPayload.quarantine_location_id, null)

    const splitPayload = buildProductionQcResultPayload({ passed_quantity: '17', failed_quantity: '1', quarantine_location_id: '50', note: '1 cacat' }, 5, generateUuidV4())
    assert.equal(splitPayload.passed_quantity, '17.0000')
    assert.equal(splitPayload.failed_quantity, '1.0000')
    assert.equal(splitPayload.quarantine_location_id, 50)

    // Putaway partial <= maxPendingPutaway
    assert.equal(validateProductionPutawayForm({ qc_result_id: '9', finished_goods_location_id: '30', quantity: '10' }, { maxPendingPutaway: '17.0000', productStockItemId: 1, stockItemsById }).isValid, true)
    assert.equal(validateProductionPutawayForm({ qc_result_id: '9', finished_goods_location_id: '30', quantity: '18' }, { maxPendingPutaway: '17.0000', productStockItemId: 1, stockItemsById }).isValid, false)
    const putPayload = buildProductionPutawayPayload({ qc_result_id: '9', finished_goods_location_id: '30', quantity: '10', note: null }, 6, generateUuidV4())
    assert.equal(putPayload.qc_result_id, 9)
    assert.equal(putPayload.quantity, '10.0000')

    // Reversal requires valid source_type and non-empty reason
    assert.equal(validateProductionReversalForm({ source_type: 'putaway', source_id: '12', reason: '' }).isValid, false)
    assert.equal(validateProductionReversalForm({ source_type: 'putaway', source_id: '12', reason: 'Salah lokasi' }).isValid, true)
    assert.equal(buildProductionReversalPayload({ source_type: 'putaway', source_id: '12', reason: 'Salah lokasi' }, 7, generateUuidV4()).source_id, 12)

    // Close blockers & under-target reason requirement
    const blockedWo = {
        target_quantity: '25.0000',
        quantity_produced: '18.0000',
        quantity_pending_qc: '2.0000',
        quantity_passed_pending_putaway: '5.0000',
        product_unit_code: 'PCS',
        lines: [{ component_item_code: 'RM-A', quantity_in_wip: '0.5000', unit_code: 'KG' }],
    }
    assert.equal(getWorkOrderCloseBlockers(blockedWo).length, 3)
    assert.equal(isWorkOrderOutputBelowTarget(blockedWo), true)
    assert.equal(validateWorkOrderCloseForm({ reason: '' }, { isUnderTarget: true }).isValid, false)
    assert.equal(validateWorkOrderCloseForm({ reason: 'Sisa bahan habis' }, { isUnderTarget: true }).isValid, true)
    assert.equal(validateWorkOrderCloseForm({ reason: '' }, { isUnderTarget: false }).isValid, true)
    assert.equal(buildWorkOrderClosePayload({ reason: '' }, 8, generateUuidV4()).reason, null)

    // Reopen always requires reason
    assert.equal(validateWorkOrderReopenForm({ reason: '' }).isValid, false)
    assert.equal(validateWorkOrderReopenForm({ reason: 'Koreksi batch' }).isValid, true)
    assert.equal(buildWorkOrderReopenPayload({ reason: 'Koreksi batch' }, 9, generateUuidV4()).reason, 'Koreksi batch')
})

test('allocation extraction, paginated merge, location filtering, and server 422 row mapping', () => {
    const locs = [
        { id: 1, type: 'raw_material', is_active: true },
        { id: 2, type: 'raw_material', is_active: false },
        { id: 3, type: 'work_in_progress', is_active: true },
    ]
    assert.deepEqual(filterActiveLocationsByType(locs, 'raw_material').map((l) => l.id), [1])

    const page1 = extractPositiveWipAllocations([
        { id: 1, is_reversed: false, wip_location_id: 3, lines: [{ id: 11, work_order_line_id: 1, quantity: '8.0000', wip_quantity_remaining: '2.0000' }, { id: 12, work_order_line_id: 2, quantity: '5.0000', wip_quantity_remaining: '0.0000' }] },
        { id: 2, is_reversed: true, wip_location_id: 3, lines: [{ id: 13, work_order_line_id: 1, quantity: '4.0000', wip_quantity_remaining: '4.0000' }] },
    ])
    assert.deepEqual(page1.map((a) => a.material_issue_line_id), [11])

    const page2 = extractPositiveWipAllocations([
        { id: 3, is_reversed: false, wip_location_id: 3, lines: [{ id: 26, work_order_line_id: 1, quantity: '3.0000', wip_quantity_remaining: '3.0000' }] },
    ])
    const merged = mergeUniqueAllocations(page1, page2)
    assert.deepEqual(merged.map((a) => a.material_issue_line_id), [11, 26])

    const mapped = mapProductionServerValidationErrors({
        source_location_id: ['Lokasi asal tidak aktif.'],
        'lines.1.quantity': ['Saldo tidak mencukupi.'],
    })
    assert.equal(mapped.fieldErrors.source_location_id, 'Lokasi asal tidak aktif.')
    assert.equal(mapped.lineErrors[1].quantity, 'Saldo tidak mencukupi.')
})

test('operational pending storage is isolated from Sprint 8 create pending, blocks QuotaExceededError, and preserves frozen UUID & expected_version', () => {
    assert.notEqual(PRODUCTION_OP_PENDING_PREFIX, MANUFACTURING_PENDING_PREFIX)
    const storage = makeMemoryStorage()
    const uuid1 = generateUuidV4()
    const uuid2 = generateUuidV4()

    const key = getPendingProductionOperationKey(101, 1, 55, 'putaway', 'b9')
    assert.equal(key, 'inventory.manufacturing.pendingOperation.v1:u101:c1:wo55:putaway:b9')

    const payload = { client_request_id: uuid1, expected_version: 4, qc_result_id: 7, finished_goods_location_id: 30, quantity: '10.0000', note: null }
    const acq = acquirePendingProductionOperation(101, 1, 55, 'putaway', payload, { targetKey: 'b9', batchId: 9, storage })
    assert.equal(acq.acquired, true)
    assert.equal(acq.record.payload.expected_version, 4)
    assert.equal(acq.record.batchId, 9)

    // Cannot overwrite with different UUID
    const blocked = acquirePendingProductionOperation(101, 1, 55, 'putaway', { ...payload, client_request_id: uuid2 }, { targetKey: 'b9', batchId: 9, storage })
    assert.equal(blocked.acquired, false)
    assert.equal(blocked.reason, 'existing_pending')
    assert.equal(blocked.existing.clientRequestId, uuid1)

    // Mark uncertain keeps exact frozen payload & expected_version
    const unc = markPendingProductionOperationUncertain(101, 1, 55, 'putaway', uuid1, { targetKey: 'b9', storage })
    assert.equal(unc.state, 'uncertain')
    assert.equal(unc.payload.expected_version, 4)

    // Isolated by WO, company, and user
    assert.equal(listPendingProductionOperationsForWorkOrder(101, 1, 55, { storage }).length, 1)
    assert.equal(listPendingProductionOperationsForWorkOrder(101, 1, 56, { storage }).length, 0)
    assert.equal(listPendingProductionOperationsForWorkOrder(101, 2, 55, { storage }).length, 0)
    assert.equal(listPendingProductionOperationsForWorkOrder(102, 1, 55, { storage }).length, 0)

    // Replay 403/404/409 MUST preserve pending
    assert.equal(shouldClearPendingCreateOnError({ status: 404 }, { hasPriorUncertainAttempt: true }), false)
    assert.equal(shouldClearPendingCreateOnError({ status: 403 }, { hasPriorUncertainAttempt: true }), false)
    assert.equal(shouldClearPendingCreateOnError({ status: 409 }, { hasPriorUncertainAttempt: true }), false)

    // Mismatched UUID does not clear; matching UUID clears cleanly
    assert.equal(clearPendingProductionOperation(101, 1, 55, 'putaway', { targetKey: 'b9', expectedClientRequestId: uuid2, storage }), false)
    assert.ok(loadPendingProductionOperation(101, 1, 55, 'putaway', { targetKey: 'b9', storage }))
    assert.equal(clearPendingProductionOperation(101, 1, 55, 'putaway', { targetKey: 'b9', expectedClientRequestId: uuid1, storage }), true)
    assert.equal(loadPendingProductionOperation(101, 1, 55, 'putaway', { targetKey: 'b9', storage }), null)

    // QuotaExceededError fails acquisition cleanly without returning record
    const quotaStorage = {
        getItem() { return null },
        setItem() { throw new Error('QuotaExceededError') },
        removeItem() {},
    }
    const failed = acquirePendingProductionOperation(101, 1, 55, 'material_issue', { client_request_id: uuid1, expected_version: 2 }, { storage: quotaStorage })
    assert.equal(failed.acquired, false)
    assert.equal(failed.record, null)
    assert.equal(failed.reason, 'storage_failed')
})

test('availability summary and role-aware action plan adapt cleanly across roles and WO lifecycle without hiding partial actions', () => {
    assert.equal(summarizeWorkOrderAvailability({
        lines: [
            { availability_status: 'comparable', quantity_shortage: '0.0000', quantity_required: '4.0000', quantity_in_wip: '0.0000' },
        ],
    }).status, 'sufficient')
    assert.equal(summarizeWorkOrderAvailability({
        lines: [
            { availability_status: 'comparable', quantity_shortage: '2.0000', quantity_required: '10.0000', quantity_in_wip: '0.0000' },
        ],
    }).status, 'shortage')
    assert.equal(summarizeWorkOrderAvailability({
        lines: [
            { availability_status: 'not_comparable', quantity_shortage: null, quantity_required: '10.0000' },
        ],
    }).status, 'not_comparable')

    const fullCaps = {
        canUpdate: true,
        canRelease: true,
        canCancel: true,
        canIssueMaterials: true,
        canPostProductionBatches: true,
        canReturnMaterials: true,
        canInspectProduction: true,
        canPutawayProduction: true,
        canReverseProduction: true,
        canClose: true,
        canReopen: true,
    }

    // Draft -> Release primary, Edit & Cancel secondary
    const draftPlan = resolveWorkOrderActionPlan({ status: 'draft' }, fullCaps)
    assert.equal(draftPlan.primary?.key, 'release')
    assert.deepEqual(draftPlan.secondary.map((a) => a.key), ['edit', 'cancel'])

    // Freshly released (0 WIP, 0 output) -> Keluarkan Bahan primary
    const freshReleased = {
        status: 'released',
        target_quantity: '10.0000',
        quantity_produced: '0.0000',
        quantity_pending_qc: '0.0000',
        quantity_passed_pending_putaway: '0.0000',
        lines: [{ quantity_required: '4.0000', quantity_in_wip: '0.0000', quantity_remaining_to_issue: '4.0000' }],
    }
    const freshPlan = resolveWorkOrderActionPlan(freshReleased, fullCaps)
    assert.equal(freshPlan.primary?.key, 'material_issue')
    assert.equal(freshPlan.secondary.some((a) => a.key === 'production_batch'), true)
    assert.equal(freshPlan.secondary.some((a) => a.key === 'close'), true)

    // Role-specific operators on freshly released WO
    const warehousePlan = resolveWorkOrderActionPlan(freshReleased, { ...resolveWorkOrderCapabilities({}), canIssueMaterials: true })
    assert.equal(warehousePlan.primary?.key, 'material_issue')
    assert.equal(warehousePlan.secondary.length, 0)

    const prodOperatorPlan = resolveWorkOrderActionPlan(freshReleased, { ...resolveWorkOrderCapabilities({}), canPostProductionBatches: true })
    assert.equal(prodOperatorPlan.primary?.key, 'production_batch')

    const qcPlan = resolveWorkOrderActionPlan(freshReleased, { ...resolveWorkOrderCapabilities({}), canInspectProduction: true })
    assert.equal(qcPlan.primary?.key, 'qc_inspect')

    const viewerPlan = resolveWorkOrderActionPlan(freshReleased, resolveWorkOrderCapabilities({}))
    assert.equal(viewerPlan.primary, null)
    assert.equal(viewerPlan.secondary.length, 0)

    // Partial WIP (WIP > 0, still remaining to issue) -> Catat Batch primary, Keluarkan Bahan still available in secondary
    const partialWipWo = {
        ...freshReleased,
        lines: [{ quantity_required: '10.0000', quantity_in_wip: '4.0000', quantity_remaining_to_issue: '6.0000' }],
    }
    const partialPlan = resolveWorkOrderActionPlan(partialWipWo, fullCaps)
    assert.equal(partialPlan.primary?.key, 'production_batch')
    assert.equal(partialPlan.secondary.some((a) => a.key === 'material_issue'), true)

    // Pending QC -> Inspeksi QC primary
    const pendingQcWo = { ...partialWipWo, quantity_produced: '18.0000', quantity_pending_qc: '18.0000' }
    assert.equal(resolveWorkOrderActionPlan(pendingQcWo, fullCaps).primary?.key, 'qc_inspect')

    // Pending Putaway -> Putaway Lulus QC primary
    const pendingPutawayWo = { ...partialWipWo, quantity_produced: '18.0000', quantity_pending_qc: '0.0000', quantity_passed_pending_putaway: '17.0000' }
    assert.equal(resolveWorkOrderActionPlan(pendingPutawayWo, fullCaps).primary?.key, 'qc_putaway')

    // Reconciled (WIP=0, QC=0, Putaway=0, Produced>0) -> Tutup WO primary
    const readyToCloseWo = {
        status: 'released',
        target_quantity: '25.0000',
        quantity_produced: '18.0000',
        quantity_pending_qc: '0.0000',
        quantity_passed_pending_putaway: '0.0000',
        lines: [{ quantity_required: '10.0000', quantity_in_wip: '0.0000', quantity_remaining_to_issue: '2.0000' }],
    }
    assert.equal(resolveWorkOrderActionPlan(readyToCloseWo, fullCaps).primary?.key, 'close')

    // Closed -> Buka Kembali WO primary
    assert.equal(resolveWorkOrderActionPlan({ status: 'closed' }, fullCaps).primary?.key, 'reopen')
})
