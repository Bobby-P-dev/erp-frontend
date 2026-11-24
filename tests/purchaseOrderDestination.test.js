import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
    verifyPurchaseOrderDestination,
    redirectPurchaseOrderDestination,
    getPurchaseOrderShipments,
} from '../src/services/purchaseOrderServices.js'
import {
    buildDraftDestinationPayload,
    buildRedirectDestinationPayload,
    buildVerifyDestinationPayload,
    canLookupWarehouseMaster,
    canRedirectDestination,
    canShowVerifyDestination,
    canVerifyOrRedirectDestination,
    computeReceiptStatus,
    extractDestinationApiError,
    extractDestinationIssueError,
    filterActiveCompanyWarehouses,
    filterActiveReceivingLocations,
    formatDestinationLabel,
    getEditableClassificationLines,
    isPureServicePo,
    warehouseLookupForbiddenMessage,
} from '../src/utils/purchaseOrderDestination.js'

const makeAuth = ({ account_type = 'employee', supplier_id = null, roles = [], permissions = [] } = {}) => ({
    user: { account_type, supplier_id, roles, all_permissions: permissions },
    hasStrictPermission(permission) {
        if (roles.some((r) => (typeof r === 'string' ? r : r?.name) === 'Super Admin')) return true
        return permissions.includes(permission)
    },
})

describe('Purchase Order Destination & Shipment Services Contract', () => {
    it('exports Phase 2-3 destination verification, redirect, and shipment history service functions', () => {
        assert.equal(typeof verifyPurchaseOrderDestination, 'function')
        assert.equal(typeof redirectPurchaseOrderDestination, 'function')
        assert.equal(typeof getPurchaseOrderShipments, 'function')
    })
})

describe('Purchase Order Destination Strict Permission Guards', () => {
    it('blocks suppliers even with Super Admin role and enforces explicit permission for non-admin Purchasing', () => {
        const supplierWithAdmin = makeAuth({
            account_type: 'supplier',
            supplier_id: 9,
            roles: ['Super Admin'],
            permissions: ['purchase-orders.destination.verify', 'warehouse-master.read'],
        })
        assert.equal(canVerifyOrRedirectDestination(supplierWithAdmin), false)
        assert.equal(canLookupWarehouseMaster(supplierWithAdmin), false)

        const adminWithoutExplicitPerm = makeAuth({
            account_type: 'employee',
            roles: ['Admin'],
            permissions: [],
        })
        assert.equal(canVerifyOrRedirectDestination(adminWithoutExplicitPerm), false)
        assert.equal(canLookupWarehouseMaster(adminWithoutExplicitPerm), false)

        const purchasingStaffWithPerm = makeAuth({
            account_type: 'employee',
            roles: ['Purchasing'],
            permissions: ['purchase-orders.destination.verify', 'warehouse-master.read'],
        })
        assert.equal(canVerifyOrRedirectDestination(purchasingStaffWithPerm), true)
        assert.equal(canLookupWarehouseMaster(purchasingStaffWithPerm), true)

        const superAdminInternal = makeAuth({
            account_type: 'employee',
            roles: ['Super Admin'],
        })
        assert.equal(canVerifyOrRedirectDestination(superAdminInternal), true)
        assert.equal(canLookupWarehouseMaster(superAdminInternal), true)
    })
})

describe('Purchase Order Destination Classification & Payload Rules', () => {
    it('detects pure service PO, mixed PO, and editable custom/unclassified lines accurately', () => {
        const servicePo = {
            items: [
                { id: 1, item_id: 10, fulfillment_type: 'service' },
                { id: 2, item_id: null, fulfillment_type: 'service' },
            ],
        }
        assert.equal(isPureServicePo(servicePo), true)

        const mixedPo = {
            items: [
                { id: 1, item_id: 10, fulfillment_type: 'goods' },
                { id: 2, item_id: null, fulfillment_type: 'goods' },
                { id: 3, item_id: 11, fulfillment_type: 'service' },
            ],
        }
        assert.equal(isPureServicePo(mixedPo), false)
        assert.deepEqual(getEditableClassificationLines(mixedPo, 'draft').map((i) => i.id), [2])

        const historicalPo = {
            items: [
                { id: 1, item_id: 10, fulfillment_type: 'goods' },
                { id: 2, item_id: null, fulfillment_type: null },
            ],
        }
        assert.deepEqual(getEditableClassificationLines(historicalPo, 'verify').map((i) => i.id), [2])
    })

    it('builds draft destination payload with only destination and changed classifications (no commercial fields)', () => {
        const po = {
            id: 50,
            payment_terms: 'Net 30',
            delivery_address: 'Kawasan Industri',
            shipping_cost: 50000,
            items: [
                { id: 101, item_id: 5, fulfillment_type: 'goods' },
                { id: 102, item_id: null, fulfillment_type: 'goods' },
            ],
        }

        const payload = buildDraftDestinationPayload({
            po,
            warehouseId: '3',
            locationId: '14',
            classifications: { 101: 'goods', 102: 'service' },
        })

        assert.deepEqual(payload, {
            receiving_warehouse_id: 3,
            receiving_location_id: 14,
            item_classifications: [{ purchase_order_item_id: 102, fulfillment_type: 'service' }],
        })
        assert.equal('payment_terms' in payload, false)
        assert.equal('delivery_address' in payload, false)
        assert.equal('shipping_cost' in payload, false)
    })

    it('clears warehouse and location automatically when all draft or historical lines become pure service', () => {
        const customDraftPo = {
            items: [{ id: 102, item_id: null, fulfillment_type: 'goods' }],
        }
        const draftPayload = buildDraftDestinationPayload({
            po: customDraftPo,
            warehouseId: '3',
            locationId: '14',
            classifications: { 102: 'service' },
        })
        assert.deepEqual(draftPayload, {
            receiving_warehouse_id: null,
            receiving_location_id: null,
            item_classifications: [{ purchase_order_item_id: 102, fulfillment_type: 'service' }],
        })

        const historicalServicePo = {
            items: [{ id: 201, item_id: null, fulfillment_type: null }],
        }
        const verifyPayload = buildVerifyDestinationPayload({
            po: historicalServicePo,
            warehouseId: '3',
            locationId: '14',
            classifications: { 201: 'service' },
            notes: '  Jasa kalibrasi mesin  ',
        })
        assert.deepEqual(verifyPayload, {
            receiving_warehouse_id: null,
            receiving_location_id: null,
            item_classifications: [{ purchase_order_item_id: 201, fulfillment_type: 'service' }],
            notes: 'Jasa kalibrasi mesin',
        })
    })

    it('builds redirect payload with trimmed mandatory reason', () => {
        const payload = buildRedirectDestinationPayload({
            warehouseId: '5',
            locationId: '22',
            reason: '  Gudang lama ditutup sementara  ',
        })
        assert.deepEqual(payload, {
            receiving_warehouse_id: 5,
            receiving_location_id: 22,
            reason: 'Gudang lama ditutup sementara',
        })
    })
})

describe('Historical Verification & Redirect Eligibility Rules', () => {
    const authWithVerify = makeAuth({ permissions: ['purchase-orders.destination.verify'] })
    const authWithoutVerify = makeAuth({ permissions: ['rfq.create'] })

    const baseIssuedPo = {
        id: 10,
        status: 'acknowledged',
        receiving_warehouse_id: 1,
        receiving_location_id: 11,
        receiving_destination_snapshot: { warehouse_code: 'WH-01', location_code: 'RCV-01' },
        requires_receiving_destination: true,
        needs_destination_verification: false,
        items: [{ id: 1, fulfillment_type: 'goods', received_quantity: 0 }],
    }

    it('shows Verify Destination only for historical POs needing verification and authorized users', () => {
        const histPo = { ...baseIssuedPo, needs_destination_verification: true, receiving_location_id: null, receiving_destination_snapshot: null }
        assert.equal(canShowVerifyDestination(histPo, authWithVerify), true)
        assert.equal(canShowVerifyDestination(histPo, authWithoutVerify), false)
        assert.equal(canShowVerifyDestination(baseIssuedPo, authWithVerify), false)
    })

    it('allows Redirect Destination only after shipment history succeeds with zero active and zero cancelled shipments', () => {
        const cleanLoaded = { loaded: true, loading: false, error: '', shipments: [], summary: { active_shipment_count: 0, cancelled_shipment_count: 0 } }
        assert.equal(canRedirectDestination(baseIssuedPo, authWithVerify, cleanLoaded), true)
        assert.equal(canRedirectDestination(baseIssuedPo, authWithoutVerify, cleanLoaded), false)

        // Not loaded yet or failed -> MUST NOT show redirect
        assert.equal(canRedirectDestination(baseIssuedPo, authWithVerify, { loaded: false, loading: true, error: '', shipments: [] }), false)
        assert.equal(canRedirectDestination(baseIssuedPo, authWithVerify, { loaded: false, loading: false, error: 'Server error', shipments: [] }), false)

        // Active or cancelled shipment present -> MUST NOT show redirect
        assert.equal(canRedirectDestination(baseIssuedPo, authWithVerify, {
            loaded: true, loading: false, error: '',
            shipments: [{ id: 1, status: 'cancelled' }],
            summary: { active_shipment_count: 0, cancelled_shipment_count: 1 },
        }), false)
        assert.equal(canRedirectDestination(baseIssuedPo, authWithVerify, {
            loaded: true, loading: false, error: '',
            shipments: [{ id: 2, status: 'active' }],
            summary: { active_shipment_count: 1, cancelled_shipment_count: 0 },
        }), false)

        // Already received or pure service -> MUST NOT show redirect
        const receivedPo = { ...baseIssuedPo, items: [{ id: 1, fulfillment_type: 'goods', received_quantity: 5 }] }
        assert.equal(canRedirectDestination(receivedPo, authWithVerify, cleanLoaded), false)
        const servicePo = { ...baseIssuedPo, requires_receiving_destination: false, items: [{ id: 1, fulfillment_type: 'service', received_quantity: 0 }] }
        assert.equal(canRedirectDestination(servicePo, authWithVerify, cleanLoaded), false)
    })
})

describe('Lookup Filtering, 422/403/409 Error Extraction & Formatting', () => {
    it('filters active warehouses of PO company and active receiving locations only', () => {
        const warehouses = [
            { id: 1, company_id: 2, code: 'WH-A', name: 'Aktif PT 2', is_active: true },
            { id: 2, company_id: 2, code: 'WH-B', name: 'Nonaktif PT 2', is_active: false },
            { id: 3, company_id: 9, code: 'WH-C', name: 'PT Lain', is_active: true },
        ]
        assert.deepEqual(filterActiveCompanyWarehouses(warehouses, 2).map((w) => w.id), [1])

        const locations = [
            { id: 11, warehouse_id: 1, code: 'RCV-01', name: 'Dock 1', type: 'receiving', is_active: true },
            { id: 12, warehouse_id: 1, code: 'RAW-01', name: 'Raw', type: 'raw_material', is_active: true },
            { id: 13, warehouse_id: 1, code: 'RCV-02', name: 'Nonaktif', type: 'receiving', is_active: false },
            { id: 14, warehouse_id: 9, code: 'RCV-09', name: 'Gudang Lain', type: 'receiving', is_active: true },
        ]
        assert.deepEqual(filterActiveReceivingLocations(locations, 1).map((l) => l.id), [11])
    })

    it('detects 422 destination issue errors and ignores unrelated 422 errors', () => {
        const destErr = {
            response: {
                status: 422,
                data: {
                    message: 'Validasi gagal.',
                    errors: {
                        receiving_location_id: ['Pilih gudang dan lokasi Penerimaan aktif sebelum menerbitkan PO barang.'],
                        'item_classifications.0.fulfillment_type': ['Lengkapi klasifikasi baris.'],
                    },
                },
            },
        }
        const parsed = extractDestinationIssueError(destErr)
        assert.equal(parsed.isDestinationError, true)
        assert.equal(parsed.fieldErrors.receiving_location_id, 'Pilih gudang dan lokasi Penerimaan aktif sebelum menerbitkan PO barang.')
        assert.equal(parsed.fieldErrors.item_classifications, 'Lengkapi klasifikasi baris.')

        const generic422 = {
            response: { status: 422, data: { message: 'Sumber pembelian perlu diperiksa kembali.' } },
        }
        assert.equal(extractDestinationIssueError(generic422).isDestinationError, false)
    })

    it('formats 403 warehouse lookup guidance, 409 conflicts, destination labels, and receipt status', () => {
        const msg403 = warehouseLookupForbiddenMessage({ response: { status: 403, data: { message: 'Forbidden.' } } })
        assert.match(msg403, /warehouse-master\.read/)
        assert.match(msg403, /warehouse-master\.manage/)

        const conflict = extractDestinationApiError({ response: { status: 409, data: { message: 'Sudah diverifikasi.' } } })
        assert.equal(conflict.isConflict, true)
        assert.equal(conflict.message, 'Sudah diverifikasi.')

        assert.equal(
            formatDestinationLabel({ warehouse_code: 'WH-01', warehouse_name: 'Gudang Utama', location_code: 'RCV-01', location_name: 'Dock A' }),
            'WH-01 — Gudang Utama · RCV-01 — Dock A'
        )
        assert.equal(computeReceiptStatus({ status: 'acknowledged', items: [{ fulfillment_type: 'goods', received_quantity: 0 }] }).label, 'Belum diterima gudang')
        assert.equal(computeReceiptStatus({ status: 'acknowledged', items: [{ fulfillment_type: 'service', received_quantity: 0 }] }).label, 'Tidak perlu penerimaan gudang')
    })
})
