// Real Vue components (Sprint 5 Fase 5 — QC, Warehouse Putaway, Exim, Purchasing) with stateful simulated API
// matching Laravel Fase 2-4 contracts. Never touches live database `erp`.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const harness = `
import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createMemoryHistory, RouterView } from 'vue-router'
import PurchaseOrderDetailView from '/src/views/purchasing/PurchaseOrderDetailView.vue'
import PoGoodsReceiptDetailView from '/src/views/inventory/PoGoodsReceiptDetailView.vue'
import QcInspectionQueueView from '/src/views/inventory/QcInspectionQueueView.vue'
import EximCustomsQueueView from '/src/views/inventory/EximCustomsQueueView.vue'
import GoodsReceiptListView from '/src/views/inventory/GoodsReceiptListView.vue'
import InventoryHomeView from '/src/views/inventory/InventoryHomeView.vue'
import Feedback from '/src/components/ui/GlobalAlertDialog.vue'
import { Toaster } from '/src/components/ui/sonner/index.js'
import { useAuthStore } from '/src/stores/auth.js'
import api from '/src/services/api.js'
import '/src/style.css'

api.defaults.baseURL = location.origin

const placeholder = (label) => ({ render: () => h('p', label) })

const router = createRouter({
    history: createMemoryHistory(),
    routes: [
        { path: '/', name: 'user.dashboard', component: placeholder('Dashboard') },
        { path: '/purchasing/orders', name: 'user.purchasing.orders', component: placeholder('PO List') },
        { path: '/purchasing/orders/:id', name: 'user.purchasing.orders.detail', component: PurchaseOrderDetailView },
        { path: '/purchasing/rfqs/:id', name: 'user.purchasing.rfq.detail', component: placeholder('RFQ') },
        { path: '/inventory', name: 'user.inventory', component: InventoryHomeView },
        { path: '/inventory/goods-receipts', name: 'user.inventory.goods-receipts', component: GoodsReceiptListView },
        { path: '/inventory/goods-receipts/:id', name: 'user.inventory.goods-receipts.detail', component: placeholder('Direct GR Detail') },
        { path: '/inventory/stock', name: 'user.inventory.stock', component: placeholder('Stock Workspace') },
        { path: '/inventory/stock/transfers/create', name: 'user.inventory.stock.transfers.create', component: placeholder('Stock Transfer') },
        { path: '/inventory/companies/:companyId/shipments/:shipmentId/record-receipt', name: 'user.inventory.po-goods-receipts.record', component: placeholder('Record GR') },
        { path: '/inventory/companies/:companyId/goods-receipts/:receiptId', name: 'user.inventory.po-goods-receipts.detail', component: PoGoodsReceiptDetailView },
        { path: '/inventory/exim/customs-queue', name: 'user.inventory.exim.customs-queue', component: EximCustomsQueueView },
        { path: '/inventory/qc/queue', name: 'user.inventory.qc.queue', component: QcInspectionQueueView },
    ],
})

const pinia = createPinia()
const app = createApp({
    render: () => h('main', { style: 'padding:16px' }, [h(RouterView), h(Feedback), h(Toaster)]),
})
app.use(pinia).use(router)

window.setAuthUser = (user) => {
    const auth = useAuthStore(pinia)
    auth.setAuth(user, user?.employee || null)
}
window.navigateTo = async (to) => {
    await router.push(to)
}

router.isReady().then(() => {
    app.mount('#app')
})
`

function toScale4(num) {
    return Number(num).toFixed(4)
}

function makeStatefulBackend() {
    const companyId = 10
    const warehouseId = 5
    const locRec = { id: 51, warehouse_id: warehouseId, code: 'REC-A', name: 'Penerimaan A', type: 'receiving', is_active: true }
    const locQc = { id: 52, warehouse_id: warehouseId, code: 'QC-A', name: 'Area QC A', type: 'quality_control', is_active: true }
    const locQrt = { id: 53, warehouse_id: warehouseId, code: 'QRT-A', name: 'Karantina A', type: 'quarantine', is_active: true }
    const locRm = { id: 54, warehouse_id: warehouseId, code: 'RM-A', name: 'Bahan Baku A', type: 'raw_material', is_active: true }

    let blockWarehousesWith403 = false
    let conflictNextQcRequirementPut = true
    let commitThen503NextPutaway = false
    let commitThenInvalid201NextPutaway = false
    let failNextPutawayReversalWithSourceLoc = true
    let commitThen503NextReleaseReversal = false
    let hideUuidOnGetForReleaseIds = new Set()
    let commitMismatchThen503NextQcResultReversal = false
    let fail503WithoutCommitNextQcTransferReversal = false
    let commitThen503NextGrReversal = false
    let hideUuidOnGetForGrIds = new Set()

    let nextTransferId = 1
    let nextTransferLineId = 101
    let nextResultId = 1
    let nextResultLineId = 201
    let nextReleaseId = 1
    let nextPostingId = 500

    const capturedPutawayPosts = []
    const capturedQcResultPosts = []
    const capturedQcReqPuts = []
    const capturedReleaseReversalPosts = []
    const capturedQcResultReversalPosts = []
    const capturedQcTransferReversalPosts = []
    const capturedGrReversalPosts = []

    // Receipt #101: 28 kg accepted (+ 2 kg unloading rejected), qc_required = true, supplier header BC only
    // Receipt #102: Historical unverified GR (qc_required = null, 12 kg accepted)
    const receipts = {
        101: {
            id: 101,
            grn_number: 'GRN-S5-0101',
            company_id: companyId,
            purchase_order_id: 1,
            po_number: 'PO-2026-S5P5-01',
            purchase_order_shipment_id: 11,
            shipment_number: 'SHP-S5-0011',
            status: 'completed',
            receipt_date: '2026-11-27',
            delivery_note_number: 'SJ-S5-0101',
            supplier_customs_document_number: 'SUP-REF-BC-28',
            receiving_warehouse_id: warehouseId,
            receiving_location_id: locRec.id,
            receiving_destination: {
                warehouse_id: warehouseId,
                warehouse_code: 'WH-A',
                warehouse_name: 'Gudang Utama A',
                location_id: locRec.id,
                location_code: locRec.code,
                location_name: locRec.name,
                location_type: 'receiving',
            },
            stock_posting_id: 401,
            posting_status: 'posted',
            items: [{
                id: 1001,
                purchase_order_item_id: 71,
                item_id: 901,
                item_description: 'Resin Polimer Wajib QC',
                unit: { id: 1, code: 'kg', name: 'Kilogram' },
                quantity_received: '30.0000',
                quantity_accepted: '28.0000',
                quantity_rejected: '2.0000',
                details: [{
                    id: 3001,
                    goods_receipt_item_id: 1001,
                    lot_number: 'LOT-S5-28',
                    quantity_received: '30.0000',
                    quantity_accepted: '28.0000',
                    quantity_rejected: '2.0000',
                    rejection_reason: 'Kemasan sobek saat bongkar',
                    is_stock_tracked: true,
                    qc_required: true,
                    qc_requirement_status: 'required',
                    customs_status: 'pending',
                    customs_status_label: 'Menunggu BC Exim',
                    customs_document_number: null,
                    quantity_held: '28.0000',
                    quantity_released: '0.0000',
                    quantity_receiving_held: '28.0000',
                    quantity_qc_pending: '0.0000',
                    quantity_qc_passed: '0.0000',
                    quantity_quarantine_held: '0.0000',
                    stock_allocations: [
                        { id: 1, warehouse_location_id: locRec.id, location_code: locRec.code, location_name: locRec.name, location_type: 'receiving', stage: 'receiving_held', quantity: '28.0000' },
                    ],
                    version: 1,
                }],
            }],
            qc_transfers: [],
            qc_results: [],
            stock_releases: [],
        },
        102: {
            id: 102,
            grn_number: 'GRN-S5-HIST',
            company_id: companyId,
            purchase_order_id: 1,
            po_number: 'PO-2026-S5P5-01',
            purchase_order_shipment_id: 11,
            shipment_number: 'SHP-S5-0011',
            status: 'completed',
            receipt_date: '2026-11-20',
            delivery_note_number: 'SJ-HIST-01',
            supplier_customs_document_number: null,
            receiving_warehouse_id: warehouseId,
            receiving_location_id: locRec.id,
            receiving_destination: {
                warehouse_id: warehouseId,
                warehouse_code: 'WH-A',
                warehouse_name: 'Gudang Utama A',
                location_id: locRec.id,
                location_code: locRec.code,
                location_name: locRec.name,
                location_type: 'receiving',
            },
            stock_posting_id: 402,
            posting_status: 'posted',
            items: [{
                id: 1002,
                purchase_order_item_id: 71,
                item_id: 901,
                item_description: 'Resin Historis Unverified',
                unit: { id: 1, code: 'kg', name: 'Kilogram' },
                quantity_received: '12.0000',
                quantity_accepted: '12.0000',
                quantity_rejected: '0.0000',
                details: [{
                    id: 3002,
                    goods_receipt_item_id: 1002,
                    lot_number: 'LOT-HIST-12',
                    quantity_received: '12.0000',
                    quantity_accepted: '12.0000',
                    quantity_rejected: '0.0000',
                    is_stock_tracked: true,
                    qc_required: null,
                    qc_requirement_status: 'unverified',
                    customs_status: 'assigned',
                    customs_status_label: 'BC Ditetapkan',
                    customs_document_number: 'BC-HIST-12',
                    quantity_held: '12.0000',
                    quantity_released: '0.0000',
                    quantity_receiving_held: '12.0000',
                    quantity_qc_pending: '0.0000',
                    quantity_qc_passed: '0.0000',
                    quantity_quarantine_held: '0.0000',
                    stock_allocations: [
                        { id: 2, warehouse_location_id: locRec.id, location_code: locRec.code, location_name: locRec.name, location_type: 'receiving', stage: 'receiving_held', quantity: '12.0000' },
                    ],
                    version: 1,
                }],
            }],
            qc_transfers: [],
            qc_results: [],
            stock_releases: [],
        },
        103: {
            id: 103,
            grn_number: 'GRN-S5-NONQC',
            company_id: companyId,
            purchase_order_id: 1,
            po_number: 'PO-2026-S5P5-01',
            purchase_order_shipment_id: 11,
            shipment_number: 'SHP-S5-0011',
            status: 'completed',
            receipt_date: '2026-11-27',
            delivery_note_number: 'SJ-NONQC-01',
            supplier_customs_document_number: null,
            receiving_warehouse_id: warehouseId,
            receiving_location_id: locRec.id,
            receiving_destination: {
                warehouse_id: warehouseId,
                warehouse_code: 'WH-A',
                warehouse_name: 'Gudang Utama A',
                location_id: locRec.id,
                location_code: locRec.code,
                location_name: locRec.name,
                location_type: 'receiving',
            },
            stock_posting_id: 403,
            posting_status: 'posted',
            items: [{
                id: 1003,
                purchase_order_item_id: 72,
                item_id: 902,
                item_description: 'Karton Packing Non-QC',
                unit: { id: 1, code: 'kg', name: 'Kilogram' },
                quantity_received: '10.0000',
                quantity_accepted: '10.0000',
                quantity_rejected: '0.0000',
                details: [{
                    id: 3003,
                    goods_receipt_item_id: 1003,
                    lot_number: 'LOT-NONQC-10',
                    quantity_received: '10.0000',
                    quantity_accepted: '10.0000',
                    quantity_rejected: '0.0000',
                    is_stock_tracked: true,
                    qc_required: false,
                    qc_requirement_status: 'not_required',
                    customs_status: 'assigned',
                    customs_status_label: 'BC Ditetapkan',
                    customs_document_number: 'BC-NONQC-10',
                    quantity_held: '0.0000',
                    quantity_released: '10.0000',
                    quantity_receiving_held: '0.0000',
                    quantity_qc_pending: '0.0000',
                    quantity_qc_passed: '0.0000',
                    quantity_quarantine_held: '0.0000',
                    stock_allocations: [],
                    version: 2,
                }],
            }],
            qc_transfers: [],
            qc_results: [],
            stock_releases: [{
                id: 99,
                company_id: companyId,
                goods_receipt_id: 103,
                warehouse_id: warehouseId,
                source_location_id: locRec.id,
                source_location: { id: locRec.id, code: locRec.code, name: locRec.name, type: locRec.type },
                destination_location_id: locRm.id,
                destination_location: { id: locRm.id, code: locRm.code, name: locRm.name, type: locRm.type },
                destination_snapshot: {
                    release_type: 'receiving_release',
                    source_location_code: locRec.code,
                    source_location_name: locRec.name,
                    destination_location_code: locRm.code,
                    destination_location_name: locRm.name,
                },
                release_type: 'receiving_release',
                is_qc_putaway: false,
                status: 'posted',
                client_request_id: '77777777-7777-4777-8777-777777777777',
                released_at: '2026-11-27T08:00:00Z',
                released_by_user: { name: 'Gudang Pilot' },
                stock_posting_id: 499,
                details: [{
                    id: 9901,
                    goods_receipt_item_detail_id: 3003,
                    lot_number: 'LOT-NONQC-10',
                    quantity: '10.0000',
                    customs_document_number_snapshot: 'BC-NONQC-10',
                }],
            }],
        },
    }

    function syncDetailAllocations(detail) {
        const totals = { receiving_held: 0, qc_pending: 0, qc_passed: 0, quarantine_held: 0 }
        detail.stock_allocations = detail.stock_allocations.filter((a) => Number(a.quantity) > 0)
        for (const a of detail.stock_allocations) {
            totals[a.stage] = (totals[a.stage] || 0) + Number(a.quantity)
        }
        detail.quantity_receiving_held = toScale4(totals.receiving_held)
        detail.quantity_qc_pending = toScale4(totals.qc_pending)
        detail.quantity_qc_passed = toScale4(totals.qc_passed)
        detail.quantity_quarantine_held = toScale4(totals.quarantine_held)
        detail.quantity_held = toScale4(totals.receiving_held + totals.qc_pending + totals.qc_passed + totals.quarantine_held)
    }

    function adjustAllocation(detail, loc, stage, delta) {
        let entry = detail.stock_allocations.find((a) => a.warehouse_location_id === loc.id && a.stage === stage)
        if (!entry) {
            entry = {
                id: Math.floor(Math.random() * 100000) + 10,
                warehouse_location_id: loc.id,
                location_code: loc.code,
                location_name: loc.name,
                location_type: loc.type,
                stage,
                quantity: '0.0000',
            }
            detail.stock_allocations.push(entry)
        }
        entry.quantity = toScale4(Math.max(0, Number(entry.quantity) + Number(delta)))
        syncDetailAllocations(detail)
    }

    function findDetail(detailId) {
        for (const gr of Object.values(receipts)) {
            for (const item of gr.items) {
                const det = item.details.find((d) => Number(d.id) === Number(detailId))
                if (det) return { gr, item, detail: det }
            }
        }
        return null
    }

    let availableRawMaterialKg = 0

    return {
        setBlockWarehouses403: (val) => { blockWarehousesWith403 = val },
        commitThen503NextPutawayOnce: () => { commitThen503NextPutaway = true },
        commitThenInvalid201NextPutawayOnce: () => { commitThenInvalid201NextPutaway = true },
        commitThen503NextReleaseReversalOnce: ({ hideUuidOnGetForReleaseId = null } = {}) => {
            commitThen503NextReleaseReversal = true
            if (hideUuidOnGetForReleaseId != null) hideUuidOnGetForReleaseIds.add(Number(hideUuidOnGetForReleaseId))
        },
        commitMismatchThen503NextQcResultReversalOnce: () => {
            commitMismatchThen503NextQcResultReversal = true
        },
        fail503WithoutCommitNextQcTransferReversalOnce: () => {
            fail503WithoutCommitNextQcTransferReversal = true
        },
        commitThen503NextGrReversalOnce: ({ hideUuidOnGetForGrId = null } = {}) => {
            commitThen503NextGrReversal = true
            if (hideUuidOnGetForGrId != null) hideUuidOnGetForGrIds.add(Number(hideUuidOnGetForGrId))
        },
        getCapturedPutawayPosts: () => capturedPutawayPosts,
        getCapturedQcResultPosts: () => capturedQcResultPosts,
        getCapturedQcReqPuts: () => capturedQcReqPuts,
        getCapturedReleaseReversalPosts: () => capturedReleaseReversalPosts,
        getCapturedQcResultReversalPosts: () => capturedQcResultReversalPosts,
        getCapturedQcTransferReversalPosts: () => capturedQcTransferReversalPosts,
        getCapturedGrReversalPosts: () => capturedGrReversalPosts,
        getAvailableRawMaterialKg: () => toScale4(availableRawMaterialKg),
        getReceipt: (id) => receipts[id],
        async handleRoute(route) {
            const req = route.request()
            const url = new URL(req.url())
            const path = url.pathname
            const method = req.method()

            // Warehouses & Locations
            if (path === `/api/v1/inventory/companies/${companyId}/warehouses` && method === 'GET') {
                if (blockWarehousesWith403) {
                    return route.fulfill({ status: 403, json: { message: 'Forbidden: warehouse-master.read required.' } })
                }
                return route.fulfill({ status: 200, json: { data: [{ id: warehouseId, code: 'WH-A', name: 'Gudang Utama A', is_active: true }] } })
            }
            if (path === `/api/v1/inventory/companies/${companyId}/warehouses/${warehouseId}/locations` && method === 'GET') {
                if (blockWarehousesWith403) {
                    return route.fulfill({ status: 403, json: { message: 'Forbidden: warehouse-master.read required.' } })
                }
                return route.fulfill({ status: 200, json: { data: [locRec, locQc, locQrt, locRm] } })
            }

            // QC Queue
            if (path === `/api/v1/inventory/companies/${companyId}/qc-queue` && method === 'GET') {
                const stage = url.searchParams.get('stage') || 'all'
                const search = (url.searchParams.get('search') || '').trim().toLowerCase()
                const rows = []
                for (const gr of Object.values(receipts)) {
                    if (gr.status !== 'completed') continue
                    for (const item of gr.items) {
                        for (const d of item.details) {
                            if (d.qc_required !== true) continue
                            if (stage === 'qc_passed' && Number(d.quantity_qc_passed) <= 0) continue
                            if (stage === 'qc_pending' && Number(d.quantity_qc_pending) <= 0) continue
                            if (stage === 'quarantine_held' && Number(d.quantity_quarantine_held) <= 0) continue
                            if (stage === 'receiving_held' && Number(d.quantity_receiving_held) <= 0) continue
                            if (search && !`${gr.grn_number} ${gr.po_number} ${item.item_description} ${d.lot_number}`.toLowerCase().includes(search)) continue
                            rows.push({
                                id: d.id,
                                goods_receipt_id: gr.id,
                                grn_number: gr.grn_number,
                                receipt_date: gr.receipt_date,
                                po_number: gr.po_number,
                                shipment_number: gr.shipment_number,
                                item_description: item.item_description,
                                unit_code: item.unit.code,
                                unit_name: item.unit.name,
                                lot_number: d.lot_number,
                                quantity_accepted: d.quantity_accepted,
                                quantity_held: d.quantity_held,
                                quantity_receiving_held: d.quantity_receiving_held,
                                quantity_qc_pending: d.quantity_qc_pending,
                                quantity_qc_passed: d.quantity_qc_passed,
                                quantity_quarantine_held: d.quantity_quarantine_held,
                                quantity_released: d.quantity_released,
                                qc_required: d.qc_required,
                                qc_requirement_status: d.qc_requirement_status,
                                customs_status: d.customs_status,
                                customs_document_number: d.customs_document_number,
                                stock_allocations: d.stock_allocations,
                                active_qc_transfer_lines: [],
                                version: d.version,
                            })
                        }
                    }
                }
                return route.fulfill({
                    status: 200,
                    json: { data: rows, meta: { current_page: 1, last_page: 1, total: rows.length, per_page: 15 } },
                })
            }

            // GR Detail
            const grMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipts\/(\d+)$/)
            if (grMatch && method === 'GET') {
                const gr = receipts[Number(grMatch[1])]
                if (!gr) return route.fulfill({ status: 404, json: { message: 'Not found' } })
                const clone = JSON.parse(JSON.stringify(gr))
                if (hideUuidOnGetForGrIds.has(Number(clone.id))) {
                    clone.reversal_client_request_id = null
                }
                for (const rel of clone.stock_releases || []) {
                    if (hideUuidOnGetForReleaseIds.has(Number(rel.id))) {
                        rel.reversal_client_request_id = null
                    }
                }
                return route.fulfill({ status: 200, json: { success: true, data: clone } })
            }

            // PUT QC requirement
            const qcReqMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipt-details\/(\d+)\/qc-requirement$/)
            if (qcReqMatch && method === 'PUT') {
                const found = findDetail(Number(qcReqMatch[1]))
                const body = req.postDataJSON()
                if (conflictNextQcRequirementPut) {
                    conflictNextQcRequirementPut = false
                    found.detail.qc_required = false
                    found.detail.qc_requirement_status = 'not_required'
                    found.detail.version = 2
                    capturedQcReqPuts.push({ body, status: 409 })
                    return route.fulfill({
                        status: 409,
                        json: { message: 'Versi rincian penerimaan sudah berubah (409). Muat ulang sebelum menyimpan ulang.' },
                    })
                }
                if (Number(body.version) !== Number(found.detail.version)) {
                    capturedQcReqPuts.push({ body, status: 409 })
                    return route.fulfill({ status: 409, json: { message: 'Version mismatch' } })
                }
                found.detail.qc_required = Boolean(body.qc_required)
                found.detail.qc_requirement_status = body.qc_required ? 'required' : 'not_required'
                found.detail.qc_requirement_note = body.reason
                found.detail.version = Number(found.detail.version) + 1
                capturedQcReqPuts.push({ body, status: 200 })
                return route.fulfill({ status: 200, json: { success: true, message: 'Status kewajiban QC disimpan.', data: found.detail } })
            }

            // PUT Exim BC
            const bcMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipt-details\/(\d+)\/customs-document$/)
            if (bcMatch && method === 'PUT') {
                const found = findDetail(Number(bcMatch[1]))
                const body = req.postDataJSON()
                found.detail.customs_status = 'assigned'
                found.detail.customs_status_label = 'BC Ditetapkan'
                found.detail.customs_document_number = body.customs_document_number
                found.detail.version = Number(found.detail.version) + 1
                return route.fulfill({ status: 200, json: { success: true, message: 'Nomor BC Exim disimpan.', data: found.detail } })
            }

            // POST QC Transfer
            const trMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipts\/(\d+)\/qc-transfers$/)
            if (trMatch && method === 'POST') {
                const gr = receipts[Number(trMatch[1])]
                const body = req.postDataJSON()
                const existing = gr.qc_transfers.find((t) => t.client_request_id === body.client_request_id)
                if (existing) {
                    return route.fulfill({ status: 200, json: { success: true, message: 'Replay QC transfer.', data: existing } })
                }
                const trId = nextTransferId++
                const lines = body.details.map((row) => {
                    const found = findDetail(row.goods_receipt_item_detail_id)
                    adjustAllocation(found.detail, locRec, 'receiving_held', -Number(row.quantity))
                    adjustAllocation(found.detail, locQc, 'qc_pending', Number(row.quantity))
                    return {
                        id: nextTransferLineId++,
                        goods_receipt_qc_transfer_id: trId,
                        goods_receipt_item_id: found.item.id,
                        goods_receipt_item_detail_id: found.detail.id,
                        item_id: found.item.item_id,
                        item_description: found.item.item_description,
                        unit_code: found.item.unit.code,
                        unit_name: found.item.unit.name,
                        lot_number: found.detail.lot_number,
                        quantity: row.quantity,
                        quantity_passed: '0.0000',
                        quantity_failed: '0.0000',
                        quantity_remaining: row.quantity,
                    }
                })
                const transfer = {
                    id: trId,
                    company_id: companyId,
                    goods_receipt_id: gr.id,
                    warehouse_id: warehouseId,
                    source_location_id: locRec.id,
                    destination_location_id: body.destination_location_id,
                    destination_snapshot: { destination_location_code: locQc.code, destination_location_name: locQc.name },
                    status: 'posted',
                    client_request_id: body.client_request_id,
                    staged_at: '2026-11-27T08:10:00Z',
                    staged_by_user: { name: 'Gudang Pilot' },
                    stock_posting_id: nextPostingId++,
                    lines,
                }
                gr.qc_transfers.push(transfer)
                return route.fulfill({ status: 201, json: { success: true, message: 'Pengajuan QC diposting.', data: transfer } })
            }

            // POST QC Result
            const resMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/qc-transfers\/(\d+)\/results$/)
            if (resMatch && method === 'POST') {
                const trId = Number(resMatch[1])
                const gr = receipts[101]
                const transfer = gr.qc_transfers.find((t) => t.id === trId)
                const body = req.postDataJSON()
                capturedQcResultPosts.push({ transferId: trId, body })

                const existing = gr.qc_results.find((r) => r.client_request_id === body.client_request_id)
                if (existing) {
                    return route.fulfill({ status: 200, json: { success: true, message: 'Replay QC result.', data: existing } })
                }
                const resId = nextResultId++
                const builtLines = body.lines.map((line) => {
                    assert.ok(Number(line.goods_receipt_qc_transfer_line_id) > 0, 'Must send exact goods_receipt_qc_transfer_line_id')
                    const tLine = transfer.lines.find((l) => l.id === Number(line.goods_receipt_qc_transfer_line_id))
                    const found = findDetail(tLine.goods_receipt_item_detail_id)
                    const passed = Number(line.quantity_passed)
                    const failed = Number(line.quantity_failed)
                    tLine.quantity_passed = toScale4(Number(tLine.quantity_passed) + passed)
                    tLine.quantity_failed = toScale4(Number(tLine.quantity_failed) + failed)
                    tLine.quantity_remaining = toScale4(Number(tLine.quantity) - Number(tLine.quantity_passed) - Number(tLine.quantity_failed))

                    adjustAllocation(found.detail, locQc, 'qc_pending', -(passed + failed))
                    if (passed > 0) adjustAllocation(found.detail, locQc, 'qc_passed', passed)
                    if (failed > 0) adjustAllocation(found.detail, locQrt, 'quarantine_held', failed)

                    return {
                        id: nextResultLineId++,
                        goods_receipt_qc_result_id: resId,
                        goods_receipt_qc_transfer_line_id: tLine.id,
                        goods_receipt_item_id: found.item.id,
                        goods_receipt_item_detail_id: found.detail.id,
                        item_id: found.item.item_id,
                        item_description: found.item.item_description,
                        unit_code: found.item.unit.code,
                        unit_name: found.item.unit.name,
                        lot_number: found.detail.lot_number,
                        quantity_passed: line.quantity_passed,
                        quantity_failed: line.quantity_failed,
                        failure_reason: line.failure_reason || null,
                    }
                })
                const qcResult = {
                    id: resId,
                    company_id: companyId,
                    goods_receipt_id: gr.id,
                    goods_receipt_qc_transfer_id: trId,
                    warehouse_id: warehouseId,
                    qc_location_id: locQc.id,
                    quarantine_location_id: body.quarantine_location_id || null,
                    location_snapshot: {
                        qc_location_code: locQc.code,
                        quarantine_location_code: body.quarantine_location_id ? locQrt.code : null,
                    },
                    status: 'posted',
                    client_request_id: body.client_request_id,
                    inspected_at: '2026-11-27T08:30:00Z',
                    inspected_by_user: { name: 'QC Inspector Pilot' },
                    stock_posting_id: body.quarantine_location_id ? nextPostingId++ : null,
                    lines: builtLines,
                }
                gr.qc_results.push(qcResult)
                return route.fulfill({ status: 201, json: { success: true, message: 'Hasil QC dicatat.', data: qcResult } })
            }

            // POST QC Putaway
            const putMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipts\/(\d+)\/putaways$/)
            if (putMatch && method === 'POST') {
                const gr = receipts[Number(putMatch[1])]
                const body = req.postDataJSON()
                const existing = gr.stock_releases.find((r) => r.client_request_id === body.client_request_id)
                if (existing) {
                    capturedPutawayPosts.push({ body, status: 200, releaseId: existing.id, replay: true })
                    return route.fulfill({ status: 200, json: { success: true, message: 'Putaway QC replay idempoten.', data: existing } })
                }

                const relId = nextReleaseId++
                const builtDetails = body.details.map((row) => {
                    const found = findDetail(row.goods_receipt_item_detail_id)
                    const qty = Number(row.quantity)
                    adjustAllocation(found.detail, locQc, 'qc_passed', -qty)
                    found.detail.quantity_released = toScale4(Number(found.detail.quantity_released) + qty)
                    availableRawMaterialKg += qty
                    return {
                        id: relId * 100 + found.detail.id,
                        goods_receipt_item_detail_id: found.detail.id,
                        lot_number: found.detail.lot_number,
                        quantity: row.quantity,
                        customs_document_number_snapshot: found.detail.customs_document_number,
                    }
                })

                const rel = {
                    id: relId,
                    company_id: companyId,
                    goods_receipt_id: gr.id,
                    warehouse_id: warehouseId,
                    source_location_id: body.source_location_id,
                    source_location: { id: locQc.id, code: locQc.code, name: locQc.name, type: locQc.type },
                    destination_location_id: body.destination_location_id,
                    destination_location: { id: locRm.id, code: locRm.code, name: locRm.name, type: locRm.type },
                    destination_snapshot: {
                        release_type: 'qc_putaway',
                        source_location_code: locQc.code,
                        source_location_name: locQc.name,
                        destination_location_code: locRm.code,
                        destination_location_name: locRm.name,
                    },
                    release_type: 'qc_putaway',
                    is_qc_putaway: true,
                    status: 'posted',
                    client_request_id: body.client_request_id,
                    released_at: '2026-11-27T09:00:00Z',
                    released_by_user: { name: 'Gudang Pilot' },
                    stock_posting_id: nextPostingId++,
                    details: builtDetails,
                }
                gr.stock_releases.push(rel)

                if (commitThen503NextPutaway) {
                    commitThen503NextPutaway = false
                    capturedPutawayPosts.push({ body, status: 503, committedId: rel.id, replay: false })
                    return route.fulfill({ status: 503, json: { message: 'Gateway timeout simulasi pasca commit putaway.' } })
                }
                if (commitThenInvalid201NextPutaway) {
                    commitThenInvalid201NextPutaway = false
                    capturedPutawayPosts.push({ body, status: 201, malformedId: true, committedId: rel.id, replay: false })
                    return route.fulfill({ status: 201, json: { success: true, message: 'Putaway diposting.', data: { ...rel, id: true } } })
                }

                capturedPutawayPosts.push({ body, status: 201, releaseId: rel.id, replay: false })
                return route.fulfill({ status: 201, json: { success: true, message: 'Putaway QC diposting ke Bahan Baku.', data: rel } })
            }

            // Reversal: Putaway / Release
            const revRelMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipt-stock-releases\/(\d+)\/reverse$/)
            if (revRelMatch && method === 'POST') {
                const relId = Number(revRelMatch[1])
                const body = req.postDataJSON()
                if (failNextPutawayReversalWithSourceLoc) {
                    failNextPutawayReversalWithSourceLoc = false
                    capturedReleaseReversalPosts.push({ relId, body, status: 422 })
                    return route.fulfill({
                        status: 422,
                        json: {
                            message: 'Lokasi Quality Control asal putaway sudah tidak aktif atau bukan lagi lokasi Quality Control yang valid.',
                            errors: {
                                source_location_id: [
                                    'Lokasi Quality Control asal putaway sudah tidak aktif atau bukan lagi lokasi Quality Control yang valid. Kembalikan lokasi asal menjadi Quality Control aktif agar reversal dapat diproses.',
                                ],
                            },
                        },
                    })
                }
                let ownerGr = null
                let rel = null
                for (const gr of Object.values(receipts)) {
                    const foundRel = (gr.stock_releases || []).find((r) => r.id === relId)
                    if (foundRel) {
                        ownerGr = gr
                        rel = foundRel
                        break
                    }
                }
                if (rel.status === 'reversed') {
                    if (rel.reversal_client_request_id === body.client_request_id && rel.reversal_reason === body.reason) {
                        hideUuidOnGetForReleaseIds.delete(relId)
                        capturedReleaseReversalPosts.push({ relId, body, status: 200, replay: true })
                        return route.fulfill({ status: 200, json: { success: true, message: 'Pembalikan putaway QC sudah diproses sebelumnya (replay idempoten).', data: rel } })
                    }
                    capturedReleaseReversalPosts.push({ relId, body, status: 409 })
                    return route.fulfill({ status: 409, json: { message: 'Dokumen pelepasan stok ini sudah dibalikkan dengan UUID atau alasan berbeda.' } })
                }
                for (const rd of rel.details) {
                    const found = findDetail(rd.goods_receipt_item_detail_id)
                    const qty = Number(rd.quantity)
                    if (rel.release_type === 'qc_putaway' || rel.is_qc_putaway) {
                        adjustAllocation(found.detail, locQc, 'qc_passed', qty)
                        availableRawMaterialKg = Math.max(0, availableRawMaterialKg - qty)
                    } else {
                        adjustAllocation(found.detail, locRec, 'receiving_held', qty)
                    }
                    found.detail.quantity_released = toScale4(Math.max(0, Number(found.detail.quantity_released) - qty))
                }
                rel.status = 'reversed'
                rel.reversed_at = '2026-11-27T09:20:00Z'
                rel.reversed_by_user = { name: 'Gudang Pilot' }
                rel.reversal_reason = body.reason
                rel.reversal_client_request_id = body.client_request_id
                rel.reversal_stock_posting_id = nextPostingId++
                rel.reversal_stock_reversal_id = 800 + relId

                if (commitThen503NextReleaseReversal) {
                    commitThen503NextReleaseReversal = false
                    capturedReleaseReversalPosts.push({ relId, body, status: 503, committed: true })
                    return route.fulfill({ status: 503, json: { message: 'Gateway timeout simulasi pasca commit reversal pelepasan.' } })
                }
                capturedReleaseReversalPosts.push({ relId, body, status: 200, replay: false })
                return route.fulfill({ status: 200, json: { success: true, message: 'Putaway QC dibalikkan ke lokasi QC.', data: rel } })
            }

            // Reversal: QC Result
            const revQcResMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/qc-results\/(\d+)\/reverse$/)
            if (revQcResMatch && method === 'POST') {
                const resId = Number(revQcResMatch[1])
                const body = req.postDataJSON()
                const gr = receipts[101]
                const hasActivePutaway = gr.stock_releases.some((r) => r.status === 'posted' && r.release_type === 'qc_putaway')
                if (hasActivePutaway) {
                    capturedQcResultReversalPosts.push({ resId, body, status: 422 })
                    return route.fulfill({
                        status: 422,
                        json: {
                            message: 'Hasil QC tidak dapat dibalikkan selama masih ada putaway QC aktif.',
                            errors: { qc_result: ['Balikkan seluruh putaway QC aktif terkait terlebih dahulu sebelum membalikkan hasil QC.'] },
                        },
                    })
                }
                const res = gr.qc_results.find((r) => r.id === resId)
                if (res.status === 'reversed') {
                    if (res.reversal_client_request_id === body.client_request_id && res.reversal_reason === body.reason) {
                        capturedQcResultReversalPosts.push({ resId, body, status: 200, replay: true })
                        return route.fulfill({ status: 200, json: { success: true, message: 'Replay reversal hasil QC.', data: res } })
                    }
                    capturedQcResultReversalPosts.push({ resId, body, status: 409 })
                    return route.fulfill({ status: 409, json: { message: 'Hasil QC sudah dibalikkan sebelumnya dengan UUID atau alasan berbeda (409).' } })
                }
                const tr = gr.qc_transfers.find((t) => t.id === res.goods_receipt_qc_transfer_id)
                for (const line of res.lines) {
                    const tLine = tr.lines.find((l) => l.id === line.goods_receipt_qc_transfer_line_id)
                    const found = findDetail(line.goods_receipt_item_detail_id)
                    const passed = Number(line.quantity_passed)
                    const failed = Number(line.quantity_failed)
                    tLine.quantity_passed = toScale4(Math.max(0, Number(tLine.quantity_passed) - passed))
                    tLine.quantity_failed = toScale4(Math.max(0, Number(tLine.quantity_failed) - failed))
                    tLine.quantity_remaining = toScale4(Number(tLine.quantity) - Number(tLine.quantity_passed) - Number(tLine.quantity_failed))
                    if (passed > 0) adjustAllocation(found.detail, locQc, 'qc_passed', -passed)
                    if (failed > 0) adjustAllocation(found.detail, locQrt, 'quarantine_held', -failed)
                    adjustAllocation(found.detail, locQc, 'qc_pending', passed + failed)
                }
                res.status = 'reversed'
                res.reversed_at = '2026-11-27T09:25:00Z'
                res.reversed_by_user = { name: 'QC Inspector Pilot' }
                res.reversal_reason = commitMismatchThen503NextQcResultReversal ? 'Dibalikkan petugas QC lain' : body.reason
                res.reversal_client_request_id = commitMismatchThen503NextQcResultReversal
                    ? '99999999-9999-4999-8999-999999999999'
                    : body.client_request_id
                if (commitMismatchThen503NextQcResultReversal) {
                    commitMismatchThen503NextQcResultReversal = false
                    capturedQcResultReversalPosts.push({ resId, body, status: 503, committedOtherUuid: true })
                    return route.fulfill({ status: 503, json: { message: 'Gateway timeout simulasi saat petugas lain membalik hasil QC.' } })
                }
                capturedQcResultReversalPosts.push({ resId, body, status: 200, replay: false })
                return route.fulfill({ status: 200, json: { success: true, message: 'Hasil QC dibalikkan.', data: res } })
            }

            // Reversal: QC Transfer
            const revQcTrMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/qc-transfers\/(\d+)\/reverse$/)
            if (revQcTrMatch && method === 'POST') {
                const trId = Number(revQcTrMatch[1])
                const body = req.postDataJSON()
                if (fail503WithoutCommitNextQcTransferReversal) {
                    fail503WithoutCommitNextQcTransferReversal = false
                    capturedQcTransferReversalPosts.push({ trId, body, status: 503, committed: false })
                    return route.fulfill({ status: 503, json: { message: 'Timeout simulasi sebelum commit reversal pengajuan QC.' } })
                }
                const gr = receipts[101]
                const tr = gr.qc_transfers.find((t) => t.id === trId)
                if (tr.status === 'reversed') {
                    if (tr.reversal_client_request_id === body.client_request_id && tr.reversal_reason === body.reason) {
                        capturedQcTransferReversalPosts.push({ trId, body, status: 200, replay: true })
                        return route.fulfill({ status: 200, json: { success: true, message: 'Replay reversal pengajuan QC.', data: tr } })
                    }
                    capturedQcTransferReversalPosts.push({ trId, body, status: 409 })
                    return route.fulfill({ status: 409, json: { message: 'Konflik reversal pengajuan QC (409).' } })
                }
                for (const line of tr.lines) {
                    const found = findDetail(line.goods_receipt_item_detail_id)
                    const qty = Number(line.quantity)
                    adjustAllocation(found.detail, locQc, 'qc_pending', -qty)
                    adjustAllocation(found.detail, locRec, 'receiving_held', qty)
                }
                tr.status = 'reversed'
                tr.reversed_at = '2026-11-27T09:30:00Z'
                tr.reversed_by_user = { name: 'Gudang Pilot' }
                tr.reversal_reason = body.reason
                tr.reversal_client_request_id = body.client_request_id
                capturedQcTransferReversalPosts.push({ trId, body, status: 200, replay: false })
                return route.fulfill({ status: 200, json: { success: true, message: 'Pengajuan QC dibalikkan ke Penerimaan.', data: tr } })
            }

            // Reversal: GR PO
            const revGrMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipts\/(\d+)\/reverse$/)
            if (revGrMatch && method === 'POST') {
                const grId = Number(revGrMatch[1])
                const gr = receipts[grId]
                const body = req.postDataJSON()
                if (gr.status === 'cancelled') {
                    if (gr.reversal_client_request_id === body.client_request_id && gr.reversal_reason === body.reason) {
                        hideUuidOnGetForGrIds.delete(grId)
                        capturedGrReversalPosts.push({ grId, body, status: 200, replay: true })
                        return route.fulfill({ status: 200, json: { success: true, message: 'Replay reversal GR PO.', data: gr } })
                    }
                    capturedGrReversalPosts.push({ grId, body, status: 409 })
                    return route.fulfill({ status: 409, json: { message: 'Konflik reversal GR PO (409).' } })
                }
                gr.status = 'cancelled'
                gr.reversed_at = '2026-11-27T09:35:00Z'
                gr.reversed_by_user = { name: 'Gudang Pilot' }
                gr.reversal_reason = body.reason
                gr.reversal_client_request_id = body.client_request_id
                if (commitThen503NextGrReversal) {
                    commitThen503NextGrReversal = false
                    capturedGrReversalPosts.push({ grId, body, status: 503, committed: true })
                    return route.fulfill({ status: 503, json: { message: 'Timeout simulasi pasca commit reversal GR PO.' } })
                }
                capturedGrReversalPosts.push({ grId, body, status: 200, replay: false })
                return route.fulfill({ status: 200, json: { success: true, message: 'GR PO dibalikkan.', data: gr } })
            }

            // Purchasing PO Detail + Shipments + Receipt Summary
            if (path === '/api/v1/purchase-orders/1' && method === 'GET') {
                return route.fulfill({
                    status: 200,
                    json: {
                        data: {
                            id: 1,
                            po_number: 'PO-2026-S5P5-01',
                            company_id: companyId,
                            status: 'partially_received',
                            status_label: 'Diterima Sebagian',
                            currency: 'IDR',
                            subtotal: 3000000,
                            total_amount: 3000000,
                            receiving_warehouse_id: warehouseId,
                            receiving_location_id: locRec.id,
                            receiving_destination: receipts[101].receiving_destination,
                            shipping_progress: 'fully_shipped',
                            shipping_progress_label: 'Terkirim Lengkap',
                            items: [{
                                id: 71,
                                item_id: 901,
                                item_name: 'Resin Polimer Wajib QC',
                                fulfillment_type: 'goods',
                                fulfillment_type_label: 'Barang',
                                unit: { id: 1, code: 'kg', name: 'Kilogram' },
                                quantity: 30,
                                ordered_quantity_decimal: '30.0000',
                                received_quantity: '28.0000',
                                unit_price: 100000,
                                subtotal: 3000000,
                            }],
                            created_at: '2026-11-25T07:00:00Z',
                        },
                    },
                })
            }
            if (path === '/api/v1/purchase-orders/1/shipments' && method === 'GET') {
                return route.fulfill({
                    status: 200,
                    json: {
                        data: {
                            summary: {
                                shipping_progress: 'fully_shipped',
                                shipping_progress_label: 'Terkirim Lengkap',
                                active_shipment_count: 1,
                                cancelled_shipment_count: 0,
                                goods_line_count: 1,
                                lines: [{
                                    purchase_order_item_id: 71,
                                    item_name: 'Resin Polimer Wajib QC',
                                    fulfillment_type: 'goods',
                                    fulfillment_type_label: 'Barang',
                                    unit_code: 'kg',
                                    unit_name: 'Kilogram',
                                    ordered_quantity: '30.0000',
                                    shipped_quantity: '30.0000',
                                    remaining_quantity: '0.0000',
                                    line_shipping_progress: 'fully_shipped',
                                    line_shipping_progress_label: 'Terkirim Lengkap',
                                }],
                            },
                            shipments: [{
                                id: 11,
                                shipment_number: 'SHP-S5-0011',
                                status: 'active',
                                status_label: 'Aktif',
                                delivery_note_number: 'SJ-S5-0101',
                                customs_document_number: 'SUP-REF-BC-28',
                                shipped_at: '2026-11-26T08:00:00Z',
                                receiving_destination: receipts[101].receiving_destination,
                                items: [{
                                    id: 211,
                                    item_name: 'Resin Polimer Wajib QC',
                                    unit_code: 'kg',
                                    quantity_shipped: '30.0000',
                                    lots: [{ id: 311, lot_number: 'LOT-S5-28', quantity: '30.0000' }],
                                }],
                            }],
                        },
                    },
                })
            }
            if (path === `/api/v1/inventory/companies/${companyId}/purchase-order-shipments/11/receipt-summary` && method === 'GET') {
                return route.fulfill({
                    status: 200,
                    json: {
                        data: {
                            shipment_summary: [{
                                purchase_order_shipment_item_id: 211,
                                item_name: 'Resin Polimer Wajib QC',
                                unit_code: 'kg',
                                remaining_quantity: '0.0000',
                            }],
                            purchase_order_summary: [{
                                purchase_order_item_id: 71,
                                ordered_quantity: '30.0000',
                                received_quantity: '30.0000',
                                accepted_quantity: '28.0000',
                                rejected_quantity: '2.0000',
                                remaining_quantity: '2.0000',
                            }],
                            goods_receipts: [JSON.parse(JSON.stringify(receipts[101]))],
                        },
                    },
                })
            }

            // Direct Purchase & BAST list regression
            if (path === '/api/v1/inventory/goods-receipts' && method === 'GET') {
                return route.fulfill({
                    status: 200,
                    json: {
                        data: [{
                            id: 501,
                            grn_number: 'GRN-DP-0501',
                            status: 'completed',
                            handover_status: 'pending_pickup',
                            receipt_date: '2026-11-25',
                            direct_purchase: { dp_number: 'DP-2026-0001' },
                            items: [{ id: 1, quantity_accepted: 5, quantity_rejected: 0 }],
                        }],
                        meta: { total: 1, current_page: 1, last_page: 1, per_page: 10 },
                        counts: { total: 1, pending_pickup: 1, handed_over: 0 },
                    },
                })
            }

            return route.fulfill({ status: 200, json: { data: [] } })
        },
    }
}

function makeUser(id, name, permissions) {
    return {
        id,
        account_type: 'employee',
        employee_id: id,
        employee: { id, name, company_id: 10, is_active: true, company: { id: 10, name: 'PT Pilot S5' } },
        roles: [],
        all_permissions: permissions,
    }
}

const server = await createServer({
    root: process.cwd(),
    server: { port: 0, host: '127.0.0.1' },
    plugins: [{
        name: 's5p5-smoke',
        resolveId(id) {
            if (id === 'virtual:s5p5-smoke') return '\0virtual:s5p5-smoke'
        },
        load(id) {
            if (id === '\0virtual:s5p5-smoke') return harness
        },
        configureServer(viteServer) {
            viteServer.middlewares.use('/__s5p5_smoke', (_req, res) => {
                res.setHeader('Content-Type', 'text/html')
                res.end(
                    '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="/@id/virtual:s5p5-smoke"></script></body></html>'
                )
            })
        },
    }],
})

let browser
try {
    await server.listen()
    browser = await chromium.launch({
        headless: true,
        ...(process.env.CHROME_EXECUTABLE_PATH ? { executablePath: process.env.CHROME_EXECUTABLE_PATH } : {}),
    })
    const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/__s5p5_smoke`

    for (const viewport of [{ name: 'desktop', width: 1440, height: 960 }, { name: 'mobile', width: 390, height: 844 }]) {
        const backend = makeStatefulBackend()
        const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } })
        page.setDefaultTimeout(12000)
        const pageErrors = []
        page.on('pageerror', (e) => pageErrors.push(String(e)))

        await page.route('**/api/v1/**', (route) => backend.handleRoute(route))
        await page.goto(baseUrl)
        await page.waitForFunction(() => typeof window.setAuthUser === 'function')

        // 1. Unauthorized user denied on QC Queue
        await page.evaluate((u) => window.setAuthUser(u), makeUser(1, 'Staff Biasa', ['goods-receipts.read']))
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.qc.queue' }))
        await page.getByText('Akses Antrean Inspeksi QC Ditolak').waitFor()

        // 2. QC Reader WITHOUT warehouse-master.read -> sees QC queue + clear 403 location notice
        backend.setBlockWarehouses403(true)
        await page.evaluate((u) => window.setAuthUser(u), makeUser(2, 'QC Reader', ['goods-receipts.qc.read']))
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.qc.queue' }))
        await page.locator('text=GRN-S5-0101 >> visible=true').first().waitFor()
        await page.getByText(/warehouse-master\.read/i).waitFor()
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${viewport.name}: QC queue overflow`)
        backend.setBlockWarehouses403(false)

        // 3. Historical GR (qc_required = null) -> shows "Belum diverifikasi" + 409 reload & explicit confirmation
        await page.evaluate((u) => window.setAuthUser(u), makeUser(3, 'QC Inspector', ['goods-receipts.qc.inspect', 'goods-receipts.qc.read', 'warehouse-master.read']))
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 102 } }))
        await page.getByText('QC: Belum diverifikasi').waitFor()
        await page.getByRole('button', { name: 'Verifikasi Wajib QC' }).click()
        const qcReqDialog = page.getByRole('dialog', { name: 'Verifikasi atau Ubah Kewajiban QC' })
        await qcReqDialog.locator('#qc-req-reason').fill('Verifikasi GR historis wajib QC')
        await qcReqDialog.getByRole('button', { name: 'Simpan Kewajiban QC' }).click()
        // 409 triggers reload directly from GR detail & requires explicit confirmation checkbox!
        await qcReqDialog.getByText(/v2/i).first().waitFor()
        assert.equal(await qcReqDialog.getByRole('button', { name: 'Simpan Kewajiban QC' }).isDisabled(), true)
        await qcReqDialog.locator('input[type="checkbox"]').check()
        await qcReqDialog.getByRole('button', { name: 'Simpan Kewajiban QC' }).click()
        await qcReqDialog.waitFor({ state: 'detached' })
        await page.getByText('QC: Wajib QC').waitFor()
        assert.equal(backend.getCapturedQcReqPuts().length, 2)
        assert.equal(backend.getCapturedQcReqPuts()[0].status, 409)
        assert.equal(backend.getCapturedQcReqPuts()[1].body.version, 2)
        assert.equal(backend.getCapturedQcReqPuts()[1].status, 200)

        // 4. Primary 28 kg flow on GR #101: Gudang stages 10 + 18 kg -> QC-A
        await page.evaluate((u) => window.setAuthUser(u), makeUser(4, 'Gudang Stager', ['goods-receipts.read', 'goods-receipts.qc.stage', 'warehouse-master.read']))
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } }))
        await page.getByText('GRN-S5-0101').first().waitFor()
        await page.locator('#qc-stage-qty-3001').fill('10')
        await page.getByRole('button', { name: 'Ajukan ke Lokasi QC' }).click()
        await page.getByText('Pengajuan QC #1').first().waitFor()
        await page.locator('#qc-stage-qty-3001').fill('18')
        await page.getByRole('button', { name: 'Ajukan ke Lokasi QC' }).click()
        await page.getByText('Pengajuan QC #2').first().waitFor()

        // 5. QC Inspector records 7 passed + 3 failed (Quarantine) on Transfer #1, and 18 passed on Transfer #2
        await page.evaluate((u) => window.setAuthUser(u), makeUser(3, 'QC Inspector', ['goods-receipts.qc.inspect', 'goods-receipts.qc.read', 'warehouse-master.read']))
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } }))
        await page.locator('#qc-pass-101').fill('7')
        await page.locator('#qc-fail-101').fill('3')
        // Missing failure_reason blocks client submit
        await page.getByRole('button', { name: 'Simpan Hasil Inspeksi QC' }).click()
        await page.getByText(/Alasan kegagalan QC wajib diisi/i).first().waitFor()
        await page.locator('#qc-fail-reason-101').fill('Kontaminasi permukaan 3 kg')
        await page.getByRole('button', { name: 'Simpan Hasil Inspeksi QC' }).click()
        await page.getByText('Hasil QC #1').first().waitFor()

        // Transfer #2 auto-selected now -> 18 kg passed
        await page.locator('#qc-pass-102').fill('18')
        await page.getByRole('button', { name: 'Simpan Hasil Inspeksi QC' }).click()
        await page.getByText('Hasil QC #2').first().waitFor()
        assert.equal(backend.getCapturedQcResultPosts().length, 2)
        assert.equal(backend.getCapturedQcResultPosts()[0].body.lines[0].goods_receipt_qc_transfer_line_id, 101)
        assert.equal(backend.getAvailableRawMaterialKg(), '0.0000')

        // 6. Gudang sees Putaway blocked BEFORE Exim BC (even though supplier header BC exists)
        await page.evaluate((u) => window.setAuthUser(u), makeUser(5, 'Gudang Release', ['goods-receipts.read', 'goods-receipts.release', 'goods-receipts.reverse', 'warehouse-master.read']))
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } }))
        await page.getByText(/Menunggu penetapan nomor BC definitif dari Exim/i).waitFor()
        assert.equal(await page.getByRole('button', { name: 'Posting Putaway QC ke Bahan Baku' }).isDisabled(), true)

        // 7. Exim assigns definitive BC -> available stock STILL 0 kg
        await page.evaluate((u) => window.setAuthUser(u), makeUser(6, 'Exim Pilot', ['goods-receipts.read', 'goods-receipts.customs.assign']))
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } }))
        await page.getByRole('button', { name: 'Tetapkan BC' }).click()
        const bcDialog = page.getByRole('dialog', { name: 'Tetapkan Nomor BC Exim' })
        await bcDialog.locator('#exim-bc-number').fill('BC-23-S5-28')
        await bcDialog.getByRole('button', { name: 'Simpan Nomor BC' }).click()
        await bcDialog.waitFor({ state: 'detached' })
        await page.getByText('BC Exim: BC-23-S5-28').first().waitFor()
        assert.equal(backend.getAvailableRawMaterialKg(), '0.0000')

        // 8. Putaway #1 (10 kg partial): commit-then-503 -> locked retry with IDENTICAL UUID & payload -> 1 doc
        await page.evaluate((u) => window.setAuthUser(u), makeUser(5, 'Gudang Release', ['goods-receipts.read', 'goods-receipts.release', 'goods-receipts.reverse', 'warehouse-master.read']))
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } }))
        backend.commitThen503NextPutawayOnce()
        await page.locator('#qc-putaway-qty-3001').fill('10')
        await page.getByRole('button', { name: 'Posting Putaway QC ke Bahan Baku' }).click()
        await page.getByText('Permintaan Putaway QC Belum Pasti — Siap Ulangi dengan UUID Sama').waitFor()
        assert.equal(await page.locator('#qc-putaway-qty-3001').isDisabled(), true)
        await page.getByRole('button', { name: 'Coba Ulang Putaway QC' }).click()
        await page.getByText('Putaway QC #1').first().waitFor()
        assert.equal(backend.getCapturedPutawayPosts().length, 2)
        assert.equal(
            backend.getCapturedPutawayPosts()[0].body.client_request_id,
            backend.getCapturedPutawayPosts()[1].body.client_request_id,
            'Partial putaway retry must reuse exact UUID'
        )
        assert.deepEqual(backend.getCapturedPutawayPosts()[0].body, backend.getCapturedPutawayPosts()[1].body)
        assert.equal(backend.getReceipt(101).stock_releases.length, 1)
        assert.equal(backend.getAvailableRawMaterialKg(), '10.0000')

        // 9. Putaway #2 (15 kg full remaining): commit-then-malformed-201 (id:true) -> navigate away & back (refresh with 0 remaining!) -> retry -> 25 kg available!
        backend.commitThenInvalid201NextPutawayOnce()
        await page.locator('#qc-putaway-qty-3001').fill('15')
        await page.getByRole('button', { name: 'Posting Putaway QC ke Bahan Baku' }).click()
        await page.getByText(/Respons server tidak memuat data dokumen putaway QC yang valid/i).waitFor()
        // Simulate refresh by navigating away & back while server qc_passed is NOW 0.0000!
        await page.evaluate(() => window.navigateTo({ name: 'user.dashboard' }))
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } }))
        await page.getByRole('button', { name: 'Coba Ulang Putaway QC' }).waitFor()
        await page.getByRole('button', { name: 'Coba Ulang Putaway QC' }).click()
        await page.getByText('Putaway QC #2').first().waitFor()
        assert.equal(backend.getCapturedPutawayPosts().length, 4)
        assert.equal(
            backend.getCapturedPutawayPosts()[2].body.client_request_id,
            backend.getCapturedPutawayPosts()[3].body.client_request_id,
            'Full putaway retry after refresh must reuse exact UUID'
        )
        assert.deepEqual(backend.getCapturedPutawayPosts()[2].body, backend.getCapturedPutawayPosts()[3].body)
        assert.equal(backend.getReceipt(101).stock_releases.length, 2)
        assert.equal(backend.getAvailableRawMaterialKg(), '25.0000')

        // 10. Purchasing PO Detail: PO progress stays 28 kg; unloading rejected (2 kg), QC failed (3 kg), Quarantine (3 kg), and Released (25 kg) separated!
        await page.evaluate((u) => window.setAuthUser(u), makeUser(7, 'Purchasing Pilot', ['rfq.create', 'goods-receipts.read']))
        await page.evaluate(() => window.navigateTo({ name: 'user.purchasing.orders.detail', params: { id: 1 }, query: { tab: 'delivery' } }))
        await page.getByText('Progres pengiriman per material').waitFor()
        await page.locator('text=Ditolak bongkar >> visible=true').first().waitFor()
        await page.locator('text=Gagal QC >> visible=true').first().waitFor()
        await page.locator('text=Karantina >> visible=true').first().waitFor()
        await page.locator('text=Sudah dilepas >> visible=true').first().waitFor()
        const poSectionText = await page.locator('section[aria-label="Progres pengiriman per material"]').innerText()
        assert.ok(poSectionText.includes('28 kg'), `PO progress accepted quantity must remain 28 kg; got:\n${poSectionText}`)
        assert.ok(poSectionText.includes('25 kg'), `Released quantity 25 kg must be visible; got:\n${poSectionText}`)
        assert.ok(poSectionText.includes('3 kg'), `QC failed / Quarantine 3 kg must be visible; got:\n${poSectionText}`)
        assert.ok(poSectionText.includes('2 kg'), `Unloading rejected / PO remaining 2 kg must be visible; got:\n${poSectionText}`)

        // 11. Reversal dependency guard + 422 source_location_id reload + full chain reversal
        const user8 = makeUser(8, 'All Reverser', [
            'goods-receipts.read',
            'goods-receipts.reverse',
            'goods-receipts.qc.inspect',
            'goods-receipts.qc.stage',
            'warehouse-master.read',
        ])
        const reloadAndOpenGr = async (user, receiptId = 101) => {
            await page.reload()
            await page.waitForFunction(() => typeof window.setAuthUser === 'function')
            await page.evaluate((u) => window.setAuthUser(u), user)
            await page.evaluate((rid) => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: rid } }), receiptId)
        }
        const readStorageKey = (key) => page.evaluate((k) => window.sessionStorage.getItem(k), key)

        await page.evaluate((u) => window.setAuthUser(u), user8)
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } }))

        // Trying to reverse QC Result while Putaway is active -> 422 dependency block!
        await page.getByRole('button', { name: 'Balikkan Hasil QC' }).first().click()
        let revDialog = page.getByRole('dialog')
        await revDialog.locator('#po-gr-reversal-reason').fill('Coba balik hasil QC sebelum putaway')
        await revDialog.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await revDialog.getByText(/Balikkan seluruh putaway QC aktif/i).first().waitFor()
        await revDialog.getByRole('button', { name: 'Muat Ulang Detail GR' }).waitFor()
        await revDialog.getByRole('button', { name: 'Batal' }).click()
        await revDialog.waitFor({ state: 'detached' })

        // P2-A: Reverse Putaway #1 -> 1st gets 422 source_location_id -> 2nd commits then replies 503 -> page.reload() -> GET detail confirms matching UUID -> auto-clears snapshot with ZERO extra POST!
        await page.getByRole('button', { name: 'Balikkan Putaway' }).first().click()
        revDialog = page.getByRole('dialog')
        await revDialog.locator('#po-gr-reversal-reason').fill('Koreksi putaway #1')
        await revDialog.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await revDialog.getByText(/Lokasi Quality Control asal putaway sudah tidak aktif/i).first().waitFor()
        await revDialog.getByRole('button', { name: 'Muat Ulang Detail GR' }).click()

        backend.commitThen503NextReleaseReversalOnce()
        await revDialog.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await revDialog.getByText(/Hasil reversal belum pasti/i).first().waitFor()
        const rel1Key = 'inventory.poGrAction.pending.v1:reverse_release:u8:c10:r1'
        assert.ok(await readStorageKey(rel1Key), 'Snapshot for Putaway #1 reversal must exist after 503')
        const rel1PostsBeforeReload = backend.getCapturedReleaseReversalPosts().filter((p) => p.relId === 1).length

        await reloadAndOpenGr(user8, 101)
        await page.getByText('Putaway QC #1').first().waitFor()
        await page.getByText('Dibalikkan (Reversed)').first().waitFor()
        assert.equal(await readStorageKey(rel1Key), null, 'Matching reversal_client_request_id on GET detail must clear snapshot after reload')
        assert.equal(
            backend.getCapturedReleaseReversalPosts().filter((p) => p.relId === 1).length,
            rel1PostsBeforeReload,
            'Confirmed GET reconciliation must NOT send an extra POST'
        )
        assert.equal(backend.getAvailableRawMaterialKg(), '15.0000')

        // P2-B: Reverse Putaway #2 -> commits then replies 503 AND GET detail omits reversal_client_request_id (unconfirmed!) -> page.reload() -> snapshot kept + Coba Ulang Reversal visible -> retry with IDENTICAL UUID clears snapshot!
        await page.getByRole('button', { name: 'Balikkan Putaway' }).first().click()
        revDialog = page.getByRole('dialog')
        await revDialog.locator('#po-gr-reversal-reason').fill('Koreksi putaway #2')
        backend.commitThen503NextReleaseReversalOnce({ hideUuidOnGetForReleaseId: 2 })
        await revDialog.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await revDialog.getByText(/Hasil reversal belum pasti/i).first().waitFor()
        const rel2Key = 'inventory.poGrAction.pending.v1:reverse_release:u8:c10:r2'
        const rel2SnapBefore = JSON.parse(await readStorageKey(rel2Key))

        await reloadAndOpenGr(user8, 101)
        await page.getByText('Putaway QC #2').first().waitFor()
        assert.ok(await readStorageKey(rel2Key), 'Unconfirmed GET detail (empty UUID) must preserve Putaway #2 reversal snapshot after reload')
        await page.getByRole('button', { name: 'Coba Ulang Reversal' }).first().waitFor()
        await page.getByRole('button', { name: 'Coba Ulang Reversal' }).first().click()
        revDialog = page.getByRole('dialog')
        await revDialog.getByText(rel2SnapBefore.payload.client_request_id).waitFor()
        await revDialog.getByRole('button', { name: 'Coba Ulang Reversal' }).click()
        await revDialog.waitFor({ state: 'detached' })
        assert.equal(await readStorageKey(rel2Key), null, 'Valid replay 200 with matching UUID must clear Putaway #2 snapshot')
        const rel2Posts = backend.getCapturedReleaseReversalPosts().filter((p) => p.relId === 2)
        assert.equal(rel2Posts.length, 2)
        assert.deepEqual(rel2Posts[0].body, rel2Posts[1].body, 'Putaway #2 reversal retry must send identical UUID & reason')
        assert.equal(backend.getAvailableRawMaterialKg(), '0.0000')

        // P2-C: Hasil QC #1 -> server commits DIFFERENT reversal_client_request_id & replies 503 -> page.reload() -> snapshot preserved, mismatch warning shown, retry hits 409 and STILL preserves snapshot!
        await page.getByRole('button', { name: 'Balikkan Hasil QC' }).first().click()
        revDialog = page.getByRole('dialog')
        await revDialog.locator('#po-gr-reversal-reason').fill('Reverse hasil #1')
        backend.commitMismatchThen503NextQcResultReversalOnce()
        await revDialog.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await revDialog.getByText(/Hasil reversal belum pasti/i).first().waitFor()
        const qcRes1Key = 'inventory.poGrAction.pending.v1:reverse_qc_result:u8:c10:r1'
        const qcRes1SnapBefore = JSON.parse(await readStorageKey(qcRes1Key))

        await reloadAndOpenGr(user8, 101)
        await page.getByText('Hasil QC #1').first().waitFor()
        assert.ok(await readStorageKey(qcRes1Key), 'Mismatched server UUID on GET detail must NOT clear snapshot')
        await page.getByText(/UUID reversal server berbeda/i).first().waitFor()
        await page.getByRole('button', { name: 'Coba Ulang Reversal' }).first().click()
        revDialog = page.getByRole('dialog')
        await revDialog.getByRole('button', { name: 'Coba Ulang Reversal' }).click()
        await revDialog.getByText(/409/i).first().waitFor()
        assert.equal(
            JSON.parse(await readStorageKey(qcRes1Key)).payload.client_request_id,
            qcRes1SnapBefore.payload.client_request_id,
            '409 on replay must keep original snapshot UUID locked'
        )
        await revDialog.getByRole('button', { name: 'Tutup dialog' }).click()
        await revDialog.waitFor({ state: 'detached' })

        // Permission & account isolation check:
        // 1) Same user (u8) WITHOUT goods-receipts.qc.inspect must NOT see Coba Ulang Reversal on Hasil QC #1
        const user8NoInspect = makeUser(8, 'Gudang Tanpa Inspect', ['goods-receipts.read', 'goods-receipts.reverse'])
        await page.evaluate((u) => window.setAuthUser(u), user8NoInspect)
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } }))
        await page.getByText('Hasil QC #1').first().waitFor()
        assert.equal(await page.getByRole('button', { name: 'Coba Ulang Reversal' }).count(), 0)
        assert.ok(await readStorageKey(qcRes1Key), 'Losing permission must NOT delete stored snapshot')

        // 2) Different user (u10) WITH goods-receipts.qc.inspect must NOT see u8's Coba Ulang Reversal
        const user10Other = makeUser(10, 'QC Lain', ['goods-receipts.read', 'goods-receipts.qc.inspect', 'goods-receipts.reverse'])
        await page.evaluate((u) => window.setAuthUser(u), user10Other)
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } }))
        await page.getByText('Hasil QC #1').first().waitFor()
        assert.equal(await page.getByRole('button', { name: 'Coba Ulang Reversal' }).count(), 0)

        // Back to user8 -> normal reversal of Hasil QC #2
        await page.evaluate((u) => window.setAuthUser(u), user8)
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } }))
        await page.getByRole('button', { name: 'Balikkan Hasil QC' }).first().click()
        revDialog = page.getByRole('dialog')
        await revDialog.locator('#po-gr-reversal-reason').fill('Reverse hasil #2')
        await revDialog.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await revDialog.waitFor({ state: 'detached' })

        // P2-D1: Pengajuan QC #1 -> 503 without commit (still posted) -> page.reload() -> Coba Ulang Reversal visible -> retry 200 clears snapshot!
        await page.getByRole('button', { name: 'Balikkan Pengajuan QC' }).first().click()
        revDialog = page.getByRole('dialog')
        await revDialog.locator('#po-gr-reversal-reason').fill('Reverse transfer #1')
        backend.fail503WithoutCommitNextQcTransferReversalOnce()
        await revDialog.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await revDialog.getByText(/Hasil reversal belum pasti/i).first().waitFor()
        const qcTr1Key = 'inventory.poGrAction.pending.v1:reverse_qc_transfer:u8:c10:r1'
        assert.ok(await readStorageKey(qcTr1Key))

        await reloadAndOpenGr(user8, 101)
        const tr1Article = page
            .locator('section')
            .filter({ hasText: '3. Riwayat Pengajuan ke Lokasi QC' })
            .locator('article')
            .filter({ hasText: 'Pengajuan QC #1' })
            .first()
        await tr1Article.waitFor()
        await tr1Article.getByRole('button', { name: 'Coba Ulang Reversal' }).click()
        revDialog = page.getByRole('dialog')
        await revDialog.getByRole('button', { name: 'Coba Ulang Reversal' }).click()
        await revDialog.waitFor({ state: 'detached' })
        assert.equal(await readStorageKey(qcTr1Key), null, 'Successful QC transfer reversal retry must clear snapshot')
        const tr1Posts = backend.getCapturedQcTransferReversalPosts().filter((p) => p.trId === 1)
        assert.equal(tr1Posts.length, 2)
        assert.deepEqual(tr1Posts[0].body, tr1Posts[1].body)

        // Normal reversal of Pengajuan QC #2
        await page.getByRole('button', { name: 'Balikkan Pengajuan QC' }).first().click()
        revDialog = page.getByRole('dialog')
        await revDialog.locator('#po-gr-reversal-reason').fill('Reverse transfer #2')
        await revDialog.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await revDialog.waitFor({ state: 'detached' })

        // P2-D2: GR PO #101 -> commit-then-503 with hidden UUID on GET (cancelled + unconfirmed!) -> page.reload() -> normal Balikkan GR PO hidden, Coba Ulang Reversal GR visible -> retry 200 clears snapshot!
        await page.getByRole('button', { name: 'Balikkan GR PO' }).click()
        revDialog = page.getByRole('dialog')
        await revDialog.locator('#po-gr-reversal-reason').fill('Reverse GR penuh')
        backend.commitThen503NextGrReversalOnce({ hideUuidOnGetForGrId: 101 })
        await revDialog.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await revDialog.getByText(/Hasil reversal belum pasti/i).first().waitFor()
        const gr101Key = 'inventory.poGrAction.pending.v1:reverse_gr:u8:c10:r101'
        assert.ok(await readStorageKey(gr101Key))

        await reloadAndOpenGr(user8, 101)
        await page.getByText('Dibatalkan (Reversed)').first().waitFor()
        assert.equal(await page.getByRole('button', { name: 'Balikkan GR PO' }).count(), 0)
        assert.ok(await readStorageKey(gr101Key), 'Unconfirmed GR cancellation must preserve snapshot')
        await page.getByRole('button', { name: 'Coba Ulang Reversal GR' }).click()
        revDialog = page.getByRole('dialog')
        await revDialog.getByRole('button', { name: 'Coba Ulang Reversal' }).click()
        await revDialog.waitFor({ state: 'detached' })
        assert.equal(await readStorageKey(gr101Key), null, 'Valid GR reversal replay must clear snapshot')
        const gr101Posts = backend.getCapturedGrReversalPosts().filter((p) => p.grId === 101)
        assert.equal(gr101Posts.length, 2)
        assert.deepEqual(gr101Posts[0].body, gr101Posts[1].body)

        // P2-D3: Non-QC receiving_release (GR #103, Release #99) -> commit-then-503 -> page.reload() -> GET detail confirms matching UUID -> auto-clears snapshot with 0 extra POST!
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 103 } }))
        await page.getByText('Pelepasan #99').first().waitFor()
        await page.getByRole('button', { name: 'Balikkan Pelepasan' }).first().click()
        revDialog = page.getByRole('dialog')
        await revDialog.locator('#po-gr-reversal-reason').fill('Reverse non-QC #99')
        backend.commitThen503NextReleaseReversalOnce()
        await revDialog.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await revDialog.getByText(/Hasil reversal belum pasti/i).first().waitFor()
        const rel99Key = 'inventory.poGrAction.pending.v1:reverse_release:u8:c10:r99'
        assert.ok(await readStorageKey(rel99Key))
        const rel99PostsBeforeReload = backend.getCapturedReleaseReversalPosts().filter((p) => p.relId === 99).length

        await reloadAndOpenGr(user8, 103)
        await page.getByText('Pelepasan #99').first().waitFor()
        await page.getByText('Dibalikkan (Reversed)').first().waitFor()
        assert.equal(await readStorageKey(rel99Key), null, 'Non-QC release reversal with matching UUID on GET detail must auto-clear snapshot')
        assert.equal(backend.getCapturedReleaseReversalPosts().filter((p) => p.relId === 99).length, rel99PostsBeforeReload)

        // 12. Inventory Home hub + Direct Purchase & BAST regression on GoodsReceiptListView
        await page.evaluate((u) => window.setAuthUser(u), makeUser(9, 'Gudang Full', ['goods-receipts.read', 'goods-receipts.qc.read', 'goods-receipts.customs.assign']))
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory' }))
        await page.getByRole('heading', { name: 'Gudang & Persediaan' }).waitFor()
        await page.locator('a[data-menu="qcQueue"]').waitFor()
        await page.locator('a[data-menu="customsQueue"]').waitFor()
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${viewport.name}: Inventory home overflow`)

        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.goods-receipts' }))
        await page.locator('text=GRN-DP-0501 >> visible=true').first().waitFor()
        await page.getByRole('button', { name: /Serah Terima Borongan \(BAST\)/i }).waitFor()
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${viewport.name}: GR list overflow`)

        assert.deepEqual(pageErrors, [], `Zero uncaught page errors expected on ${viewport.name}`)
        console.log(`PASS S5P5 [${viewport.name} ${viewport.width}x${viewport.height}]`)
        await page.close()
    }
} finally {
    if (browser) await browser.close()
    await server.close()
}
