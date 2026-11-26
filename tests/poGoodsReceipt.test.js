import test from 'node:test'
import assert from 'node:assert/strict'
import {
    PO_GR_PERMISSIONS,
    canReadPoReceiptSummary,
    canCreatePoGoodsReceipt,
    canReadPoGoodsReceipt,
    canReadCustomsQueue,
    canAssignCustomsDocument,
    canReleasePoGoodsReceiptStock,
    canReversePoGoodsReceipt,
    getPoShipmentReceiptSummary,
    createPoGoodsReceipt,
    getPoGoodsReceiptDetail,
    reversePoGoodsReceipt,
    listGoodsReceiptCustomsQueue,
    assignGoodsReceiptCustomsDocument,
    fetchPoGoodsReceiptCustomsDetail,
    createGoodsReceiptStockRelease,
    reverseGoodsReceiptStockRelease,
} from '../src/services/poGoodsReceiptServices.js'
import {
    parseNonNegativeDecimalInput,
    buildInitialReceiptItems,
    validateAndBuildPoReceiptPayload,
    validateAndBuildStockReleasePayload,
    filterActiveRawMaterialLocations,
    summarizePoGoodsReceipt,
    extractCustomsModalDetailFromReceipt,
    isUnknownSubmitOutcome,
    isValidStockReleaseDocument,
    getPendingActionStorageKey,
    savePendingActionSnapshot,
    loadPendingActionSnapshot,
    clearPendingActionSnapshot,
} from '../src/utils/poGoodsReceipt.js'
import { SOURCE_TYPE_LABELS } from '../src/utils/stockQuantity.js'

function makeAuthStore({ accountType = 'employee', supplierId = null, roles = [], permissions = [] } = {}) {
    return {
        user: {
            id: 10,
            account_type: accountType,
            supplier_id: supplierId,
            roles,
            all_permissions: permissions,
        },
        hasStrictPermission(perm) {
            if (roles.includes('Super Admin')) return true
            return permissions.includes(perm)
        },
    }
}

function makeMemoryStorage() {
    const map = new Map()
    return {
        getItem(k) { return map.has(k) ? map.get(k) : null },
        setItem(k, v) { map.set(k, String(v)) },
        removeItem(k) { map.delete(k) },
    }
}

test('poGoodsReceiptServices exports all Sprint 4 Fase 2-4 API functions & stock source labels', () => {
    const fns = [
        getPoShipmentReceiptSummary,
        createPoGoodsReceipt,
        getPoGoodsReceiptDetail,
        reversePoGoodsReceipt,
        listGoodsReceiptCustomsQueue,
        assignGoodsReceiptCustomsDocument,
        createGoodsReceiptStockRelease,
        reverseGoodsReceiptStockRelease,
    ]
    fns.forEach((fn) => assert.equal(typeof fn, 'function'))
    assert.equal(SOURCE_TYPE_LABELS.po_goods_receipt, 'Penerimaan PO')
    assert.equal(SOURCE_TYPE_LABELS.po_goods_receipt_stock_release, 'Pelepasan Stok PO')
})

test('strict permission helpers enforce separation of duties across Warehouse, Exim, Purchasing, and Supplier', () => {
    const warehouseCreate = makeAuthStore({ permissions: [PO_GR_PERMISSIONS.create, PO_GR_PERMISSIONS.read] })
    const warehouseRelease = makeAuthStore({ permissions: [PO_GR_PERMISSIONS.release] })
    const warehouseReverse = makeAuthStore({ permissions: [PO_GR_PERMISSIONS.stockReversalPost] })
    const exim = makeAuthStore({ permissions: [PO_GR_PERMISSIONS.customsAssign] })
    const purchasing = makeAuthStore({ permissions: [PO_GR_PERMISSIONS.rfqCreate] })
    const supplier = makeAuthStore({ accountType: 'supplier', supplierId: 5, permissions: Object.values(PO_GR_PERMISSIONS) })

    assert.equal(canCreatePoGoodsReceipt(warehouseCreate), true)
    assert.equal(canAssignCustomsDocument(warehouseCreate), false)
    assert.equal(canReleasePoGoodsReceiptStock(warehouseCreate), false)
    assert.equal(canReversePoGoodsReceipt(warehouseCreate), false)

    assert.equal(canReleasePoGoodsReceiptStock(warehouseRelease), true)
    assert.equal(canReadPoGoodsReceipt(warehouseRelease), true)
    assert.equal(canCreatePoGoodsReceipt(warehouseRelease), false)

    assert.equal(canReversePoGoodsReceipt(warehouseReverse), true)

    assert.equal(canReadCustomsQueue(exim), true)
    assert.equal(canAssignCustomsDocument(exim), true)
    assert.equal(canReleasePoGoodsReceiptStock(exim), false)
    assert.equal(canReversePoGoodsReceipt(exim), false)

    assert.equal(canReadPoReceiptSummary(purchasing), true)
    assert.equal(canReadPoGoodsReceipt(purchasing), true)
    assert.equal(canCreatePoGoodsReceipt(purchasing), false)
    assert.equal(canAssignCustomsDocument(purchasing), false)
    assert.equal(canReleasePoGoodsReceiptStock(purchasing), false)

    assert.equal(canReadPoReceiptSummary(supplier), false)
    assert.equal(canCreatePoGoodsReceipt(supplier), false)
    assert.equal(canReadCustomsQueue(supplier), false)
    assert.equal(canAssignCustomsDocument(supplier), false)
    assert.equal(canReleasePoGoodsReceiptStock(supplier), false)
    assert.equal(canReversePoGoodsReceipt(supplier), false)
})

test('scale-4 decimal parsing & PO Goods Receipt validation handles 50/30/28(10+18)/2 and enforces quotas & rejection reasons', () => {
    assert.deepEqual(parseNonNegativeDecimalInput('10,25'), {
        valid: true,
        scaled: 102500n,
        canonical: '10.2500',
        error: '',
    })
    assert.equal(parseNonNegativeDecimalInput('1.5', { allowsFraction: false }).valid, false)
    assert.equal(parseNonNegativeDecimalInput('1.12345').valid, false)

    const shipmentSummary = [{
        purchase_order_shipment_item_id: 51,
        purchase_order_item_id: 36,
        item_id: 9,
        item_name: 'Resin ABS Pilot',
        unit_id: 1,
        unit_code: 'kg',
        unit_name: 'Kilogram',
        shipped_quantity: '30.0000',
        received_quantity: '0.0000',
        remaining_quantity: '30.0000',
        has_supplier_lots: true,
        lots: [
            { purchase_order_shipment_item_lot_id: 77, lot_number: 'LOT-10', remaining_quantity: '10.0000' },
            { purchase_order_shipment_item_lot_id: 78, lot_number: 'LOT-18', remaining_quantity: '20.0000' },
        ],
    }]
    const poSummary = [{
        purchase_order_item_id: 36,
        item_name: 'Resin ABS Pilot',
        unit_code: 'kg',
        ordered_quantity: '50.0000',
        remaining_quantity: '50.0000',
    }]

    const initial = buildInitialReceiptItems(shipmentSummary)
    assert.equal(initial.length, 1)
    assert.equal(initial[0].details.length, 2)

    // Missing rejection_reason when rejected = 2 -> invalid
    initial[0].details[0].quantity_accepted = '10'
    initial[0].details[0].quantity_rejected = '0'
    initial[0].details[1].quantity_accepted = '18'
    initial[0].details[1].quantity_rejected = '2'
    initial[0].details[1].rejection_reason = ''

    const missingReason = validateAndBuildPoReceiptPayload(
        { receipt_date: '2026-11-26', items: initial },
        shipmentSummary,
        poSummary,
        '11111111-1111-4111-8111-111111111111'
    )
    assert.equal(missingReason.valid, false)
    assert.ok(missingReason.errors['items.0.details.1.rejection_reason'])

    // Provide rejection_reason -> valid canonical scale-4 payload
    initial[0].details[1].rejection_reason = '2 kg kemasan basah'
    const valid = validateAndBuildPoReceiptPayload(
        { receipt_date: '2026-11-26', items: initial },
        shipmentSummary,
        poSummary,
        '11111111-1111-4111-8111-111111111111'
    )
    assert.equal(valid.valid, true)
    assert.equal(valid.payload.items[0].details[0].purchase_order_shipment_item_lot_id, 77)
    assert.equal(valid.payload.items[0].details[0].quantity_accepted, '10.0000')
    assert.equal(valid.payload.items[0].details[1].quantity_accepted, '18.0000')
    assert.equal(valid.payload.items[0].details[1].quantity_rejected, '2.0000')

    // Over lot remaining (11 > 10) -> invalid
    initial[0].details[0].quantity_accepted = '11'
    const overLot = validateAndBuildPoReceiptPayload(
        { receipt_date: '2026-11-26', items: initial },
        shipmentSummary,
        poSummary,
        '11111111-1111-4111-8111-111111111111'
    )
    assert.equal(overLot.valid, false)
    assert.ok(overLot.errors['items.0.details.0.quantity_accepted'])
})

test('stock release validation supports partial lot release, filters active raw_material locations, and rejects over-held', () => {
    const filtered = filterActiveRawMaterialLocations([
        { id: 1, warehouse_id: 5, type: 'receiving', is_active: true },
        { id: 2, warehouse_id: 5, type: 'raw_material', is_active: true },
        { id: 3, warehouse_id: 5, type: 'raw_material', is_active: false },
        { id: 4, warehouse_id: 6, type: 'raw_material', is_active: true },
        { id: 5, warehouse_id: 5, type: 'quality_control', is_active: true },
    ], 5)
    assert.deepEqual(filtered.map((l) => l.id), [2])

    const ok = validateAndBuildStockReleasePayload({
        destinationLocationId: 2,
        notes: 'Pelepasan parsial',
        clientRequestId: '22222222-2222-4222-8222-222222222222',
        rows: [
            { goods_receipt_item_detail_id: 101, quantity: '4.5', quantity_held: '10.0000', allows_fraction: true, unit_code: 'kg' },
        ],
    })
    assert.equal(ok.valid, true)
    assert.deepEqual(ok.payload.details, [{ goods_receipt_item_detail_id: 101, quantity: '4.5000' }])

    const over = validateAndBuildStockReleasePayload({
        destinationLocationId: 2,
        notes: '',
        clientRequestId: '22222222-2222-4222-8222-222222222222',
        rows: [
            { goods_receipt_item_detail_id: 101, quantity: '10.0001', quantity_held: '10.0000', allows_fraction: true, unit_code: 'kg' },
        ],
    })
    assert.equal(over.valid, false)
    assert.ok(over.errors['details.0.quantity'])
})

test('pending submit recovery snapshots are strictly isolated by kind, account, company, and resource', () => {
    const storage = makeMemoryStorage()
    const ctxA = { kind: 'stock_release', userId: 1, companyId: 10, resourceId: 91 }
    const ctxOtherCompany = { kind: 'stock_release', userId: 1, companyId: 20, resourceId: 91 }
    const ctxOtherUser = { kind: 'stock_release', userId: 2, companyId: 10, resourceId: 91 }
    const ctxOtherResource = { kind: 'stock_release', userId: 1, companyId: 10, resourceId: 92 }
    const ctxOtherKind = { kind: 'reverse_release', userId: 1, companyId: 10, resourceId: 91 }

    assert.notEqual(getPendingActionStorageKey(ctxA), getPendingActionStorageKey(ctxOtherCompany))
    assert.equal(isUnknownSubmitOutcome({ isNetworkError: true, status: null }), true)
    assert.equal(isUnknownSubmitOutcome({ isNetworkError: false, status: 503 }), true)
    assert.equal(isUnknownSubmitOutcome({ isNetworkError: false, status: 422 }), false)

    const payload = {
        client_request_id: '33333333-3333-4333-8333-333333333333',
        destination_location_id: 2,
        details: [{ goods_receipt_item_detail_id: 301, quantity: '5.0000' }],
    }
    const saved = savePendingActionSnapshot(ctxA, payload, storage)
    assert.equal(saved.ok, true)

    assert.equal(loadPendingActionSnapshot(ctxA, storage)?.payload?.client_request_id, payload.client_request_id)
    assert.equal(loadPendingActionSnapshot(ctxOtherCompany, storage), null)
    assert.equal(loadPendingActionSnapshot(ctxOtherUser, storage), null)
    assert.equal(loadPendingActionSnapshot(ctxOtherResource, storage), null)
    assert.equal(loadPendingActionSnapshot(ctxOtherKind, storage), null)

    // Mismatched expectedClientRequestId must NOT clear the active snapshot
    assert.equal(clearPendingActionSnapshot(ctxA, { expectedClientRequestId: 'other-uuid' }, storage), false)
    assert.ok(loadPendingActionSnapshot(ctxA, storage))

    // Matching expectedClientRequestId clears cleanly
    assert.equal(clearPendingActionSnapshot(ctxA, { expectedClientRequestId: payload.client_request_id }, storage), true)
    assert.equal(loadPendingActionSnapshot(ctxA, storage), null)
})

test('summarizePoGoodsReceipt counts BC and active releases without summing across different units', () => {
    const stats = summarizePoGoodsReceipt({
        items: [
            {
                details: [
                    { customs_status: 'assigned', quantity_held: '0.0000', quantity_released: '10.0000' },
                    { customs_status: 'pending', quantity_held: '18.0000', quantity_released: '0.0000' },
                ],
            },
        ],
        stock_releases: [
            { id: 1, status: 'posted' },
            { id: 2, status: 'reversed' },
        ],
    })
    assert.deepEqual(stats, {
        totalDetails: 2,
        pendingBcCount: 1,
        assignedBcCount: 1,
        heldDetailsCount: 1,
        releasedDetailsCount: 1,
        activeReleaseCount: 1,
        hasActiveRelease: true,
    })
})

test('extractCustomsModalDetailFromReceipt resolves latest version, preserves supplier BC separation, and computes lock reasons', () => {
    assert.equal(typeof fetchPoGoodsReceiptCustomsDetail, 'function')

    const baseReceipt = {
        id: 91,
        grn_number: 'GRN-2026-0091',
        status: 'completed',
        po_number: 'PO-2026-01',
        shipment_number: 'SHP-2026-01',
        supplier_customs_document_number: 'BC-SUP-HDR-01',
        items: [
            {
                id: 201,
                item_description: 'Resin ABS Pilot',
                unit: { code: 'kg', name: 'Kilogram' },
                details: [
                    {
                        id: 301,
                        lot_number: 'LOT-10',
                        quantity_accepted: '10.0000',
                        quantity_released: '0.0000',
                        customs_status: 'assigned',
                        customs_document_number: 'BC-EXIM-LAIN',
                        version: 2,
                    },
                    {
                        id: 302,
                        lot_number: 'LOT-18',
                        quantity_accepted: '18.0000',
                        quantity_released: '5.0000',
                        customs_status: 'assigned',
                        customs_document_number: 'BC-LOCKED-302',
                        version: 2,
                    },
                ],
            },
        ],
        stock_releases: [],
    }

    const editable = extractCustomsModalDetailFromReceipt(baseReceipt, 301)
    assert.equal(editable.version, 2)
    assert.equal(editable.customs_document_number, 'BC-EXIM-LAIN')
    assert.equal(editable.supplier_customs_document_number, 'BC-SUP-HDR-01')
    assert.equal(editable.can_edit_customs, true)
    assert.equal(editable.lock_reason, '')

    const releaseLocked = extractCustomsModalDetailFromReceipt(baseReceipt, 302)
    assert.equal(releaseLocked.can_edit_customs, false)
    assert.match(releaseLocked.lock_reason, /pelepasan stok aktif/i)

    const cancelledLocked = extractCustomsModalDetailFromReceipt({ ...baseReceipt, status: 'cancelled' }, 301)
    assert.equal(cancelledLocked.can_edit_customs, false)
    assert.match(cancelledLocked.lock_reason, /dibatalkan\/dibalikkan/i)

    assert.equal(extractCustomsModalDetailFromReceipt(baseReceipt, 999), null)
})

test('isValidStockReleaseDocument rejects malformed 200/201 payloads and enforces company, receipt, and UUID match', () => {
    const validDoc = {
        id: 2,
        company_id: 10,
        goods_receipt_id: 91,
        client_request_id: '44444444-4444-4444-8444-444444444444',
        details: [{ id: 1, goods_receipt_item_detail_id: 301, quantity: '28.0000' }],
    }
    const expectOpts = {
        companyId: 10,
        receiptId: 91,
        clientRequestId: '44444444-4444-4444-8444-444444444444',
    }

    // Valid positive safe integer & pure decimal string IDs within JS safe range
    assert.equal(isValidStockReleaseDocument(validDoc, expectOpts), true)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: 1 }, expectOpts), true)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: Number.MAX_SAFE_INTEGER }, expectOpts), true)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: '42' }, expectOpts), true)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: String(Number.MAX_SAFE_INTEGER) }, expectOpts), true)

    // Reject boolean, array, object, null/undefined, <=0, float, exponent, whitespace, and > MAX_SAFE_INTEGER
    assert.equal(isValidStockReleaseDocument(null, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({}, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: true }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: false }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: [2] }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: { valueOf: () => 2 } }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: 0 }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: -5 }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: 2.5 }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: Number.NaN }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: Number.POSITIVE_INFINITY }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: Number.MAX_SAFE_INTEGER + 1 }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: '0' }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: '-2' }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: '+2' }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: '2.0' }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: '2.5' }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: '1e2' }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: '1E2' }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: ' 2 ' }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, id: '9007199254740992' }, expectOpts), false)

    // Preserve company, receipt, UUID, and non-empty details checks
    assert.equal(isValidStockReleaseDocument({ ...validDoc, company_id: true }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, company_id: 99 }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, goods_receipt_id: [91] }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, goods_receipt_id: 92 }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, client_request_id: 'other-uuid' }, expectOpts), false)
    assert.equal(isValidStockReleaseDocument({ ...validDoc, details: [] }, expectOpts), false)
})
