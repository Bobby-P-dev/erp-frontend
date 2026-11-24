import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
    getSupplierPortalPurchaseOrderShipments,
    createSupplierPortalPurchaseOrderShipment,
    cancelSupplierPortalPurchaseOrderShipment,
} from '../src/services/supplierPortalServices.js'
import {
    buildShipmentPayload,
    clearPendingShipmentSnapshot,
    evaluateShipmentEligibility,
    extractValidShipmentId,
    formatScaledQuantity,
    getPendingShipmentStorageKey,
    getShippableLines,
    lineAllowsFraction,
    loadPendingShipmentSnapshot,
    matchPendingSnapshotWithHistory,
    parseScaledQuantity,
    parseShipmentSubmitError,
    savePendingShipmentSnapshot,
    scaledToCanonicalString,
    validateShipmentForm,
} from '../src/utils/supplierPurchaseOrderShipment.js'

const makeMemoryStorage = () => {
    const store = new Map()
    return {
        getItem: (key) => (store.has(key) ? store.get(key) : null),
        setItem: (key, val) => store.set(key, String(val)),
        removeItem: (key) => store.delete(key),
        _store: store,
    }
}

const makeResinLine = (overrides = {}) => ({
    purchase_order_item_id: 101,
    item_id: 10,
    item_name: 'Resin ABS Granule',
    fulfillment_type: 'goods',
    fulfillment_type_label: 'Barang',
    unit_id: 2,
    unit_code: 'KG',
    unit_name: 'Kilogram',
    ordered_quantity: '50.0000',
    shipped_quantity: '0.0000',
    remaining_quantity: '50.0000',
    line_shipping_progress: 'not_shipped',
    line_shipping_progress_label: 'Belum dikirim',
    ...overrides,
})

const makeBasePo = (overrides = {}) => ({
    id: 501,
    po_number: 'PO-2026-000501',
    status: 'acknowledged',
    status_label: 'Dikonfirmasi Supplier',
    receiving_destination_snapshot: {
        warehouse_id: 1,
        warehouse_code: 'WH-RM',
        warehouse_name: 'Gudang Bahan Baku',
        location_id: 11,
        location_code: 'RCV-01',
        location_name: 'Area Receiving 01',
    },
    needs_destination_verification: false,
    items: [
        { id: 101, item_name: 'Resin ABS Granule', fulfillment_type: 'goods', quantity: '50.0000' },
    ],
    ...overrides,
})

describe('Supplier Portal Shipment Services Contract', () => {
    it('exports history, create, and cancel shipment functions', () => {
        assert.equal(typeof getSupplierPortalPurchaseOrderShipments, 'function')
        assert.equal(typeof createSupplierPortalPurchaseOrderShipment, 'function')
        assert.equal(typeof cancelSupplierPortalPurchaseOrderShipment, 'function')
    })
})

describe('BigInt Scale-4 Quantity Parsing & Formatting (No Float Math)', () => {
    it('parses canonical decimal strings accurately without float drift', () => {
        const a = parseScaledQuantity('0.1')
        const b = parseScaledQuantity('0.2')
        const c = parseScaledQuantity('0.3')
        assert.equal(a + b, c)

        const lot1 = parseScaledQuantity('12.5')
        const lot2 = parseScaledQuantity('17.5')
        const total = parseScaledQuantity('30')
        assert.equal(lot1 + lot2, total)
        assert.equal(scaledToCanonicalString(lot1), '12.5000')
        assert.equal(scaledToCanonicalString(total), '30.0000')
        assert.equal(formatScaledQuantity(lot1), '12,5')
        assert.equal(formatScaledQuantity(parseScaledQuantity('12.3456')), '12,3456')
    })

    it('rejects negative, malformed, or more than 4 decimal places', () => {
        assert.equal(parseScaledQuantity(''), null)
        assert.equal(parseScaledQuantity('-5'), null)
        assert.equal(parseScaledQuantity('1.23456'), null)
        assert.equal(parseScaledQuantity('abc'), null)
        assert.equal(parseScaledQuantity('12.34.56'), null)
    })

    it('detects integer-only PCS/Pieces units vs fractional units like KG', () => {
        assert.equal(lineAllowsFraction({ unit_code: 'KG', unit_name: 'Kilogram' }), true)
        assert.equal(lineAllowsFraction({ unit_code: 'LTR', unit_name: 'Liter' }), true)
        assert.equal(lineAllowsFraction({ unit_code: 'PCS', unit_name: 'Pieces' }), false)
        assert.equal(lineAllowsFraction({ unit_code: 'EA', unit_name: 'pcs' }), false)
    })
})

describe('Shipment Eligibility Guard (Phase 3 Contract)', () => {
    const loadedHistory = (lines = [makeResinLine()], summaryOverrides = {}) => ({
        loaded: true,
        loading: false,
        error: '',
        data: {
            receiving_destination: makeBasePo().receiving_destination_snapshot,
            summary: {
                shipping_progress: 'not_shipped',
                goods_line_count: 1,
                service_line_count: 0,
                unclassified_line_count: 0,
                lines,
                ...summaryOverrides,
            },
        },
    })

    it('enables Catat Pengiriman when PO is acknowledged, destination valid, goods classified, and remaining > 0', () => {
        const res = evaluateShipmentEligibility(makeBasePo(), loadedHistory())
        assert.equal(res.canRecord, true)
        assert.equal(res.shippableLines.length, 1)
    })

    it('enables Catat Pengiriman for partially_received PO with remaining > 0', () => {
        const res = evaluateShipmentEligibility(
            makeBasePo({ status: 'partially_received' }),
            loadedHistory([makeResinLine({ shipped_quantity: '30.0000', remaining_quantity: '20.0000' })])
        )
        assert.equal(res.canRecord, true)
    })

    it('blocks unacknowledged issued PO', () => {
        const res = evaluateShipmentEligibility(makeBasePo({ status: 'issued' }), loadedHistory())
        assert.equal(res.canRecord, false)
        assert.match(res.reason, /Konfirmasi kesanggupan pesanan \(PO\)/i)
    })

    it('blocks pure service PO', () => {
        const po = makeBasePo({
            receiving_destination_snapshot: null,
            items: [{ id: 201, item_name: 'Jasa Kalibrasi', fulfillment_type: 'service', quantity: '1.0000' }],
        })
        const res = evaluateShipmentEligibility(
            po,
            loadedHistory(
                [{
                    purchase_order_item_id: 201,
                    item_name: 'Jasa Kalibrasi',
                    fulfillment_type: 'service',
                    ordered_quantity: '1.0000',
                    shipped_quantity: '0.0000',
                    remaining_quantity: '0.0000',
                }],
                { goods_line_count: 0, service_line_count: 1, shipping_progress: 'not_applicable' }
            )
        )
        assert.equal(res.canRecord, false)
        assert.match(res.reason, /PO jasa murni/i)
    })

    it('blocks historical PO without valid warehouse destination or needing verification', () => {
        const po = makeBasePo({
            receiving_destination_snapshot: null,
            needs_destination_verification: true,
        })
        const history = loadedHistory()
        history.data.receiving_destination = null
        const res = evaluateShipmentEligibility(po, history)
        assert.equal(res.canRecord, false)
        assert.match(res.reason, /Purchasing/i)
    })

    it('blocks when unclassified lines exist, history failed, or remaining is 0', () => {
        const unclassified = evaluateShipmentEligibility(
            makeBasePo(),
            loadedHistory([makeResinLine()], { unclassified_line_count: 1 })
        )
        assert.equal(unclassified.canRecord, false)
        assert.match(unclassified.reason, /belum terklasifikasi/i)

        const failedHistory = evaluateShipmentEligibility(makeBasePo(), {
            loaded: false,
            loading: false,
            error: 'Network error',
            data: null,
        })
        assert.equal(failedHistory.canRecord, false)

        const fullyShipped = evaluateShipmentEligibility(
            makeBasePo(),
            loadedHistory([makeResinLine({ shipped_quantity: '50.0000', remaining_quantity: '0.0000' })])
        )
        assert.equal(fullyShipped.canRecord, false)
        assert.match(fullyShipped.reason, /dikirim lengkap/i)
    })

    it('filters mixed PO to only goods lines with positive remaining quantity', () => {
        const lines = getShippableLines({
            lines: [
                makeResinLine({ purchase_order_item_id: 101, remaining_quantity: '20.0000' }),
                { purchase_order_item_id: 102, item_name: 'Jasa Ongkir', fulfillment_type: 'service', remaining_quantity: '1.0000' },
                makeResinLine({ purchase_order_item_id: 103, remaining_quantity: '0.0000' }),
            ],
        })
        assert.deepEqual(lines.map((l) => l.purchase_order_item_id), [101])
    })
})

describe('Shipment Form Validation & Payload Builder', () => {
    it('accepts 50 kg PO shipped 30 kg across 12,5 kg and 17,5 kg lots with BC reference', () => {
        const shippableLines = [makeResinLine({ ordered_quantity: '50.0000', remaining_quantity: '50.0000' })]
        const validation = validateShipmentForm({
            header: {
                delivery_note_number: 'SJ-2026-001',
                customs_document_number: 'BC-23-000555',
                shipping_carrier: 'Ekspedisi Nusantara',
                tracking_number: '',
                shipped_at: '',
                estimated_arrival_date: '',
                notes: 'Kirim batch 1',
            },
            lineInputs: [
                {
                    purchase_order_item_id: 101,
                    selected: true,
                    quantity_input: '30',
                    notes: '',
                    lots: [
                        { lot_number: 'LOT-ABS-01', quantity_input: '12,5', manufacture_date: '2026-11-01', expiry_date: '', notes: '' },
                        { lot_number: 'LOT-ABS-02', quantity_input: '17,5', manufacture_date: '', expiry_date: '2027-11-01', notes: '' },
                    ],
                },
            ],
            shippableLines,
        })

        assert.equal(validation.valid, true)
        assert.equal(validation.validatedItems.length, 1)

        const payload = buildShipmentPayload({
            clientRequestId: '11111111-2222-4333-8444-555555555555',
            header: {
                delivery_note_number: ' SJ-2026-001 ',
                customs_document_number: ' BC-23-000555 ',
                shipping_carrier: 'Ekspedisi Nusantara',
                tracking_number: '   ',
                notes: 'Kirim batch 1',
            },
            validatedItems: validation.validatedItems,
        })

        assert.equal(payload.client_request_id, '11111111-2222-4333-8444-555555555555')
        assert.equal(payload.delivery_note_number, 'SJ-2026-001')
        assert.equal(payload.customs_document_number, 'BC-23-000555')
        assert.equal(payload.shipping_carrier, 'Ekspedisi Nusantara')
        assert.equal('tracking_number' in payload, false)
        assert.deepEqual(payload.items, [
            {
                purchase_order_item_id: 101,
                unit_id: 2,
                quantity_shipped: '30.0000',
                lots: [
                    { lot_number: 'LOT-ABS-01', quantity: '12.5000', manufacture_date: '2026-11-01' },
                    { lot_number: 'LOT-ABS-02', quantity: '17.5000', expiry_date: '2027-11-01' },
                ],
            },
        ])
    })

    it('rejects 21 kg when remaining is 20 kg and accepts 20 kg', () => {
        const shippableLines = [makeResinLine({ shipped_quantity: '30.0000', remaining_quantity: '20.0000' })]
        const over = validateShipmentForm({
            header: { delivery_note_number: 'SJ-002' },
            lineInputs: [{ purchase_order_item_id: 101, selected: true, quantity_input: '21', lots: [] }],
            shippableLines,
        })
        assert.equal(over.valid, false)
        assert.match(over.lineErrors[101].quantity, /melebihi sisa kirim/i)

        const exact = validateShipmentForm({
            header: { delivery_note_number: 'SJ-002' },
            lineInputs: [{ purchase_order_item_id: 101, selected: true, quantity_input: '20', lots: [] }],
            shippableLines,
        })
        assert.equal(exact.valid, true)
    })

    it('rejects lot sum mismatch, case-insensitive duplicate lot numbers, and decimal on PCS unit', () => {
        const shippableLines = [makeResinLine()]
        const mismatch = validateShipmentForm({
            header: { delivery_note_number: 'SJ-003' },
            lineInputs: [
                {
                    purchase_order_item_id: 101,
                    selected: true,
                    quantity_input: '30',
                    lots: [
                        { lot_number: 'LOT-A', quantity_input: '12,5' },
                        { lot_number: 'LOT-B', quantity_input: '17' },
                    ],
                },
            ],
            shippableLines,
        })
        assert.equal(mismatch.valid, false)
        assert.match(mismatch.lineErrors[101].lotsSummary, /harus sama persis dengan jumlah kirim/i)

        const duplicateLot = validateShipmentForm({
            header: { delivery_note_number: 'SJ-003' },
            lineInputs: [
                {
                    purchase_order_item_id: 101,
                    selected: true,
                    quantity_input: '30',
                    lots: [
                        { lot_number: 'LOT-ABS-01', quantity_input: '15' },
                        { lot_number: 'lot-abs-01', quantity_input: '15' },
                    ],
                },
            ],
            shippableLines,
        })
        assert.equal(duplicateLot.valid, false)
        assert.match(duplicateLot.lineErrors[101].lots[1].lot_number, /tidak boleh duplikat/i)

        const pcsFraction = validateShipmentForm({
            header: { delivery_note_number: 'SJ-004' },
            lineInputs: [{ purchase_order_item_id: 102, selected: true, quantity_input: '1,5', lots: [] }],
            shippableLines: [makeResinLine({ purchase_order_item_id: 102, unit_code: 'PCS', unit_name: 'Pieces' })],
        })
        assert.equal(pcsFraction.valid, false)
        assert.match(pcsFraction.lineErrors[102].quantity, /bilangan bulat/i)
    })

    it('enforces required delivery_note_number and max 100 char limits', () => {
        const res = validateShipmentForm({
            header: {
                delivery_note_number: '   ',
                customs_document_number: 'X'.repeat(101),
            },
            lineInputs: [{ purchase_order_item_id: 101, selected: true, quantity_input: '10', lots: [] }],
            shippableLines: [makeResinLine()],
        })
        assert.equal(res.valid, false)
        assert.ok(res.errors.delivery_note_number)
        assert.ok(res.errors.customs_document_number)
    })
})

describe('Idempotent Retry Snapshot Isolation & Reconciliation (sessionStorage)', () => {
    it('isolates pending snapshot per accountKey and poId, and clears only matching UUID', () => {
        const storage = makeMemoryStorage()
        const payload = {
            client_request_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
            delivery_note_number: 'SJ-RETRY-01',
            items: [{ purchase_order_item_id: 101, unit_id: 2, quantity_shipped: '30.0000' }],
        }

        const saved = savePendingShipmentSnapshot('user-7', 501, payload, { 101: { item_name: 'Resin ABS', unit_code: 'KG' } }, storage)
        assert.equal(saved.ok, true)
        assert.equal(getPendingShipmentStorageKey('user-7', 501), 'supplierPortal.poShipment.pending.v1:auser-7:po501')

        // Same account & PO restores exact UUID and payload
        const loaded = loadPendingShipmentSnapshot('user-7', 501, storage)
        assert.equal(loaded.payload.client_request_id, payload.client_request_id)
        assert.deepEqual(loaded.payload, payload)

        // Different PO or different supplier account cannot see it
        assert.equal(loadPendingShipmentSnapshot('user-7', 502, storage), null)
        assert.equal(loadPendingShipmentSnapshot('user-8', 501, storage), null)

        // Mismatched UUID must NOT clear the active snapshot (stale response guard)
        const clearedWrong = clearPendingShipmentSnapshot('user-7', 501, '99999999-bbbb-4ccc-8ddd-eeeeeeeeeeee', storage)
        assert.equal(clearedWrong, false)
        assert.ok(loadPendingShipmentSnapshot('user-7', 501, storage))

        // Matching UUID clears the snapshot
        const clearedMatch = clearPendingShipmentSnapshot('user-7', 501, payload.client_request_id.toUpperCase(), storage)
        assert.equal(clearedMatch, true)
        assert.equal(loadPendingShipmentSnapshot('user-7', 501, storage), null)
    })

    it('fails closed on corrupted JSON, unavailable storage, or throwing setItem without throwing', () => {
        const storage = makeMemoryStorage()
        storage.setItem(getPendingShipmentStorageKey('user-7', 501), '{bad-json')
        assert.equal(loadPendingShipmentSnapshot('user-7', 501, storage), null)

        const brokenStorage = {
            getItem() { throw new Error('SecurityError') },
            setItem() { throw new Error('QuotaExceededError') },
            removeItem() { throw new Error('SecurityError') },
        }
        assert.equal(loadPendingShipmentSnapshot('user-7', 501, brokenStorage), null)
        const failedSave = savePendingShipmentSnapshot(
            'user-7',
            501,
            { client_request_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', delivery_note_number: 'SJ', items: [{ purchase_order_item_id: 1, unit_id: 2, quantity_shipped: '10.0000' }] },
            {},
            brokenStorage
        )
        assert.equal(failedSave.ok, false)
        assert.match(failedSave.reason, /sessionStorage/i)

        const missingStorageSave = savePendingShipmentSnapshot(
            'user-7',
            501,
            { client_request_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', delivery_note_number: 'SJ', items: [{ purchase_order_item_id: 1, unit_id: 2, quantity_shipped: '10.0000' }] },
            {},
            null
        )
        assert.equal(missingStorageSave.ok, false)
        assert.doesNotThrow(() => clearPendingShipmentSnapshot('user-7', 501, null, brokenStorage))
    })

    it('validates shipment ID extraction strictly (rejecting booleans, arrays, objects, unsafe/non-decimal values) and history reconciliation', () => {
        // Valid positive safe integers & decimal digit strings
        assert.equal(extractValidShipmentId({ data: { id: 1 } }), 1)
        assert.equal(extractValidShipmentId({ data: { id: 42 } }), 42)
        assert.equal(extractValidShipmentId({ data: { id: Number.MAX_SAFE_INTEGER } }), Number.MAX_SAFE_INTEGER)
        assert.equal(extractValidShipmentId({ data: { id: '42' } }), 42)
        assert.equal(extractValidShipmentId({ data: { id: String(Number.MAX_SAFE_INTEGER) } }), Number.MAX_SAFE_INTEGER)
        assert.equal(extractValidShipmentId({ data: { shipment: { id: 7 } } }), 7)
        assert.equal(extractValidShipmentId({ data: { shipment: { id: '7' } } }), 7)

        // Rejected invalid IDs (boolean, array, object, empty, zero, negative, float, scientific, whitespace/sign, unsafe integer)
        const invalidIds = [
            true,
            false,
            [1],
            ['1'],
            {},
            { valueOf: () => 1 },
            null,
            undefined,
            '',
            '   ',
            0,
            '0',
            -1,
            '-1',
            1.5,
            '1.5',
            '1e2',
            '+1',
            ' 1',
            '1 ',
            '0x10',
            NaN,
            Infinity,
            Number.MAX_SAFE_INTEGER + 1,
            '9007199254740992',
            '99999999999999999999',
        ]
        for (const badId of invalidIds) {
            assert.equal(extractValidShipmentId({ data: { id: badId } }), null, `expected reject for id=${JSON.stringify(badId)}`)
        }
        assert.equal(extractValidShipmentId({ data: {} }), null)
        assert.equal(extractValidShipmentId({ data: { id: true, shipment: { id: 99 } } }), null)

        const snapshot = {
            poId: 501,
            payload: {
                client_request_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
                delivery_note_number: 'SJ-REC-01',
                customs_document_number: 'BC-23-001',
                items: [
                    {
                        purchase_order_item_id: 101,
                        unit_id: 2,
                        quantity_shipped: '20.0000',
                        lots: [{ lot_number: 'LOT-1', quantity: '20.0000' }],
                    },
                ],
            },
        }

        // Empty history -> not_found
        assert.equal(matchPendingSnapshotWithHistory(snapshot, { shipments: [] }).status, 'not_found')

        // History with matching UUID & payload but invalid shipment ID (true, [1], "1e2", unsafe int) -> insufficient (never confirmed!)
        for (const badHistoryId of [true, [1], '1e2', {}, 0, -5, '9007199254740992']) {
            const invalidHistoryMatch = matchPendingSnapshotWithHistory(snapshot, {
                shipments: [{
                    id: badHistoryId,
                    shipment_number: 'SHP-2026-000055',
                    client_request_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
                    delivery_note_number: 'SJ-REC-01',
                    customs_document_number: 'BC-23-001',
                    items: [{
                        purchase_order_item_id: 101,
                        unit_id: 2,
                        quantity_shipped: '20.0000',
                        lots: [{ lot_number: 'LOT-1', quantity: '20.0000' }],
                    }],
                }],
            })
            assert.equal(invalidHistoryMatch.status, 'insufficient', `expected insufficient for history id=${JSON.stringify(badHistoryId)}`)
        }

        // Full matching history with valid numeric or decimal-digit string ID -> confirmed
        const confirmed = matchPendingSnapshotWithHistory(snapshot, {
            shipments: [{
                id: '55',
                shipment_number: 'SHP-2026-000055',
                client_request_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
                delivery_note_number: 'SJ-REC-01',
                customs_document_number: 'BC-23-001',
                items: [{
                    purchase_order_item_id: 101,
                    unit_id: 2,
                    quantity_shipped: '20.0000',
                    lots: [{ lot_number: 'LOT-1', quantity: '20.0000' }],
                }],
            }],
        })
        assert.equal(confirmed.status, 'confirmed')
        assert.equal(confirmed.shipment.id, '55')

        // History missing lots detail when payload had lots -> insufficient
        const insufficient = matchPendingSnapshotWithHistory(snapshot, {
            shipments: [{
                id: 55,
                shipment_number: 'SHP-2026-000055',
                client_request_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
                delivery_note_number: 'SJ-REC-01',
                customs_document_number: 'BC-23-001',
                items: [{
                    purchase_order_item_id: 101,
                    unit_id: 2,
                    quantity_shipped: '20.0000',
                }],
            }],
        })
        assert.equal(insufficient.status, 'insufficient')

        // History with same UUID but different BC -> conflict
        const conflict = matchPendingSnapshotWithHistory(snapshot, {
            shipments: [{
                id: 55,
                shipment_number: 'SHP-2026-000055',
                client_request_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
                delivery_note_number: 'SJ-REC-01',
                customs_document_number: 'BC-99-DIFF',
                items: [{
                    purchase_order_item_id: 101,
                    unit_id: 2,
                    quantity_shipped: '20.0000',
                    lots: [{ lot_number: 'LOT-1', quantity: '20.0000' }],
                }],
            }],
        })
        assert.equal(conflict.status, 'conflict')
    })
})

describe('Shipment Submit Error Classification', () => {
    it('classifies timeout/network/5xx as unknown outcome, 409 as conflict, and 422 with remaining refresh', () => {
        assert.equal(parseShipmentSubmitError({ code: 'ECONNABORTED' }).isUnknownOutcome, true)
        assert.equal(parseShipmentSubmitError({ response: { status: 502 } }).isUnknownOutcome, true)
        assert.equal(parseShipmentSubmitError({ response: { status: 409, data: { message: 'Konflik UUID' } } }).isConflict, true)

        const v422 = parseShipmentSubmitError({
            response: {
                status: 422,
                data: {
                    message: 'Validasi gagal',
                    errors: { 'items.0.quantity_shipped': ['Melebihi sisa kirim PO.'] },
                },
            },
        })
        assert.equal(v422.isValidation, true)
        assert.equal(v422.shouldRefreshRemaining, true)
        assert.equal(v422.fieldErrors['items.0.quantity_shipped'], 'Melebihi sisa kirim PO.')

        assert.equal(parseShipmentSubmitError({ response: { status: 403 } }).isForbidden, true)
        assert.equal(parseShipmentSubmitError({ response: { status: 404 } }).isNotFound, true)
    })
})
