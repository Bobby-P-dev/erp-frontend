// Real Vue components (Sprint 4 Fase 5) with stateful simulated API routes matching Laravel Fase 2-4 contracts.
// Never mutates live application database.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const harness = `
import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createMemoryHistory, RouterView } from 'vue-router'
import PurchaseOrderDetailView from '/src/views/purchasing/PurchaseOrderDetailView.vue'
import PoGoodsReceiptCreateView from '/src/views/inventory/PoGoodsReceiptCreateView.vue'
import PoGoodsReceiptDetailView from '/src/views/inventory/PoGoodsReceiptDetailView.vue'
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
        { path: '/inventory/companies/:companyId/shipments/:shipmentId/record-receipt', name: 'user.inventory.po-goods-receipts.record', component: PoGoodsReceiptCreateView },
        { path: '/inventory/companies/:companyId/goods-receipts/:receiptId', name: 'user.inventory.po-goods-receipts.detail', component: PoGoodsReceiptDetailView },
        { path: '/inventory/exim/customs-queue', name: 'user.inventory.exim.customs-queue', component: EximCustomsQueueView },
        { path: '/inventory/qc/queue', name: 'user.inventory.qc.queue', component: placeholder('QC Queue') },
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

function makeStatefulBackend() {
    let poStatus = 'acknowledged'
    let poAccepted = '0.0000'
    let poRejected = '0.0000'
    let lot10Received = '0.0000'
    let lot18Received = '0.0000'
    let failFirstGrPost = true
    let failNextReceiptRead = false
    let heldReceiptReadResolver = null
    let failFirstReleaseWithQc = true
    let commitThen503NextRelease = false
    let commitThenInvalid201IdTrueNextRelease = false
    let commitThen408NextRelease = false
    let failFirstReversalWithSourceLocation = true
    let nextReleaseId = 1
    const capturedGrUuids = []
    const capturedBcPuts = []
    const capturedReleasePosts = []
    let receipts = []
    let releases = []

    const companyId = 10
    const primaryCompany = { id: companyId, code: 'PSI', name: 'PT Padma Soode Indonesia' }
    const otherCompany = { id: 11, code: 'CMP-B', name: 'PT Pilot B' }
    const poBase = () => ({
        id: 1,
        po_number: 'PO-2026-S4P5-01',
        company_id: companyId,
        status: poStatus,
        status_label: poStatus === 'partially_received' ? 'Diterima Sebagian' : 'Dikonfirmasi Pemasok',
        currency: 'IDR',
        po_date: '2026-11-24',
        expected_delivery_date: '2026-11-30',
        subtotal: 500000,
        total_amount: 500000,
        supplier: { id: 3, name: 'PT Pemasok Pilot', supplier_code: 'SUP-01' },
        receiving_warehouse_id: 5,
        receiving_location_id: 11,
        receiving_destination_snapshot: {
            warehouse_id: 5,
            warehouse_code: 'WH-A',
            warehouse_name: 'Gudang Utama A',
            location_id: 11,
            location_code: 'REC-A',
            location_name: 'Penerimaan A',
            location_type: 'receiving',
            resolved_from: 'company_default',
        },
        items: [{
            id: 36,
            item_id: 9,
            item_name: 'Resin ABS Pilot',
            fulfillment_type: 'goods',
            fulfillment_type_label: 'Barang',
            quantity: '50.0000',
            ordered_quantity_decimal: '50.0000',
            received_quantity: poAccepted,
            unit_id: 1,
            unit: { id: 1, code: 'kg', name: 'Kilogram' },
            unit_price: 10000,
            subtotal: 500000,
        }],
    })

    const shipmentsPayload = () => ({
        summary: {
            shipping_progress: 'partially_shipped',
            shipping_progress_label: 'Dikirim sebagian',
            active_shipment_count: 1,
            cancelled_shipment_count: 0,
            goods_line_count: 1,
            service_line_count: 0,
            unclassified_line_count: 0,
            lines: [{
                purchase_order_item_id: 36,
                item_name: 'Resin ABS Pilot',
                fulfillment_type: 'goods',
                fulfillment_type_label: 'Barang',
                unit_code: 'kg',
                unit_name: 'Kilogram',
                ordered_quantity: '50.0000',
                shipped_quantity: '30.0000',
                remaining_quantity: '20.0000',
                line_shipping_progress: 'partially_shipped',
                line_shipping_progress_label: 'Dikirim sebagian',
            }],
        },
        shipments: [{
            id: 14,
            shipment_number: 'SHP-2026-0001',
            company_id: companyId,
            purchase_order_id: 1,
            status: 'active',
            status_label: 'Aktif',
            delivery_note_number: 'SJ-PILOT-30',
            customs_document_number: 'BC-SUP-HDR-01',
            shipped_at: '2026-11-24T08:00:00Z',
            receiving_warehouse_id: 5,
            receiving_location_id: 11,
            receiving_destination: poBase().receiving_destination_snapshot,
            items: [{
                id: 51,
                purchase_order_item_id: 36,
                item_id: 9,
                item_name: 'Resin ABS Pilot',
                unit_code: 'kg',
                unit_name: 'Kilogram',
                quantity_shipped: '30.0000',
                lots: [
                    { id: 77, lot_number: 'LOT-10', quantity: '10.0000' },
                    { id: 78, lot_number: 'LOT-18', quantity: '20.0000' },
                ],
            }],
        }],
    })

    const receiptSummaryPayload = () => {
        const totalPhysical = (Number(lot10Received) + Number(lot18Received)).toFixed(4)
        const remShip = (30 - Number(totalPhysical)).toFixed(4)
        const remPo = (50 - Number(poAccepted)).toFixed(4)
        return {
            shipment: {
                id: 14,
                shipment_number: 'SHP-2026-0001',
                status: 'active',
                delivery_note_number: 'SJ-PILOT-30',
                supplier_customs_document_number: 'BC-SUP-HDR-01',
                receiving_warehouse_id: 5,
                receiving_location_id: 11,
                receiving_destination: poBase().receiving_destination_snapshot,
            },
            purchase_order: {
                id: 1,
                po_number: 'PO-2026-S4P5-01',
                status: poStatus,
                supplier_id: 3,
                supplier_name: 'PT Pemasok Pilot',
            },
            shipment_summary: [{
                purchase_order_shipment_item_id: 51,
                purchase_order_item_id: 36,
                item_id: 9,
                item_name: 'Resin ABS Pilot',
                unit_id: 1,
                unit_code: 'kg',
                unit_name: 'Kilogram',
                shipped_quantity: '30.0000',
                received_quantity: totalPhysical,
                accepted_quantity: poAccepted,
                rejected_quantity: poRejected,
                remaining_quantity: remShip,
                has_supplier_lots: true,
                lots: [
                    { purchase_order_shipment_item_lot_id: 77, lot_number: 'LOT-10', shipped_quantity: '10.0000', received_quantity: lot10Received, remaining_quantity: (10 - Number(lot10Received)).toFixed(4) },
                    { purchase_order_shipment_item_lot_id: 78, lot_number: 'LOT-18', shipped_quantity: '20.0000', received_quantity: lot18Received, remaining_quantity: (20 - Number(lot18Received)).toFixed(4) },
                ],
            }],
            purchase_order_summary: [{
                purchase_order_item_id: 36,
                item_id: 9,
                item_name: 'Resin ABS Pilot',
                unit_code: 'kg',
                unit_name: 'Kilogram',
                ordered_quantity: '50.0000',
                received_quantity: totalPhysical,
                accepted_quantity: poAccepted,
                rejected_quantity: poRejected,
                remaining_quantity: remPo,
            }],
            goods_receipts: receipts,
        }
    }

    function buildQueueRows(filterStatus) {
        const all = []
        receipts.forEach((gr) => {
            gr.items.forEach((item) => {
                item.details.forEach((d) => {
                    if (filterStatus === 'pending' && d.customs_status !== 'pending') return
                    if (filterStatus === 'assigned' && d.customs_status !== 'assigned') return
                    all.push({
                        ...d,
                        goods_receipt_id: gr.id,
                        grn_number: gr.grn_number,
                        receipt_date: gr.receipt_date,
                        po_number: gr.po_number,
                        shipment_number: gr.shipment_number,
                        supplier_customs_document_number: gr.supplier_customs_document_number,
                        item_description: item.item_description,
                        unit_code: item.unit.code,
                        unit_name: item.unit.name,
                        can_edit_customs: Number(d.quantity_released) === 0,
                    })
                })
            })
        })
        return all
    }

    function findDetailById(detailId) {
        for (const gr of receipts) {
            for (const item of gr.items) {
                const found = item.details.find((d) => Number(d.id) === Number(detailId))
                if (found) return found
            }
        }
        return null
    }

    return {
        getCapturedGrUuids: () => capturedGrUuids,
        getCapturedBcPuts: () => capturedBcPuts,
        getCapturedReleasePosts: () => capturedReleasePosts,
        getReleases: () => releases,
        commitThen503Once() {
            commitThen503NextRelease = true
        },
        commitThenInvalid201IdTrueOnce() {
            commitThenInvalid201IdTrueNextRelease = true
        },
        commitThen408Once() {
            commitThen408NextRelease = true
        },
        simulateOtherEximAssign(detailId, bcNumber) {
            const d = findDetailById(detailId)
            d.customs_status = 'assigned'
            d.customs_document_number = bcNumber
            d.version = Number(d.version || 1) + 1
        },
        simulateConcurrentLockOnDetail(detailId, bcNumber, releasedQty) {
            const d = findDetailById(detailId)
            d.customs_status = 'assigned'
            d.customs_document_number = bcNumber
            d.quantity_released = releasedQty
            d.quantity_held = (Number(d.quantity_accepted) - Number(releasedQty)).toFixed(4)
            d.version = Number(d.version || 1) + 1
        },
        clearSimulatedLockOnDetail(detailId, bcNumber) {
            const d = findDetailById(detailId)
            d.customs_status = 'assigned'
            d.customs_document_number = bcNumber
            d.quantity_released = '0.0000'
            d.quantity_held = Number(d.quantity_accepted).toFixed(4)
        },
        failNextReceiptReadOnce() {
            failNextReceiptRead = true
        },
        holdNextReceiptRead() {
            let releaseFn
            const gate = new Promise((resolve) => {
                releaseFn = resolve
            })
            heldReceiptReadResolver = gate
            return () => releaseFn()
        },
        async handleRoute(route) {
            const req = route.request()
            const url = new URL(req.url())
            const path = url.pathname
            const method = req.method()

            if (path === '/api/v1/purchase-orders/1' && method === 'GET') {
                return route.fulfill({ status: 200, json: { data: poBase() } })
            }
            if (path === '/api/v1/purchase-orders/1/shipments' && method === 'GET') {
                return route.fulfill({ status: 200, json: { success: true, data: shipmentsPayload() } })
            }
            if (path === '/api/v1/companies/search' && method === 'GET') {
                const search = (url.searchParams.get('search') || '').toLowerCase()
                const companies = [otherCompany, primaryCompany]
                const data = companies.filter(({ code, name }) => `${code} ${name}`.toLowerCase().includes(search))
                return route.fulfill({ status: 200, json: { data } })
            }
            if (path === `/api/v1/inventory/companies/${companyId}/purchase-order-shipments/pending-receipts` && method === 'GET') {
                const summary = receiptSummaryPayload()
                const search = url.searchParams.get('search') || ''
                const pending = Number(summary.shipment_summary[0].remaining_quantity) > 0
                    && summary.purchase_order.po_number.includes(search)
                const data = pending ? [{
                    ...summary.shipment,
                    po_number: summary.purchase_order.po_number,
                    supplier_name: summary.purchase_order.supplier_name,
                    estimated_arrival_date: '2026-11-30',
                }] : []
                return route.fulfill({ status: 200, json: { data, total: data.length, company: primaryCompany } })
            }
            if (path === `/api/v1/inventory/companies/${companyId}/goods-receipts` && method === 'GET') {
                return route.fulfill({ status: 200, json: { data: receipts, meta: { total: receipts.length }, company: primaryCompany } })
            }
            if (path === '/api/v1/inventory/companies/11/goods-receipts' && method === 'GET') {
                const data = [{ id: 92, grn_number: 'GRN-FILTER-B', status: 'completed' }]
                return route.fulfill({ status: 200, json: { data, meta: { total: 1 }, company: otherCompany } })
            }
            if (path === `/api/v1/inventory/companies/${companyId}/purchase-order-shipments/14/receipt-summary` && method === 'GET') {
                return route.fulfill({ status: 200, json: { success: true, data: receiptSummaryPayload() } })
            }
            if (path === `/api/v1/inventory/companies/${companyId}/purchase-order-shipments/14/goods-receipts` && method === 'POST') {
                const body = req.postDataJSON()
                capturedGrUuids.push(body.client_request_id)
                if (failFirstGrPost) {
                    failFirstGrPost = false
                    return route.fulfill({ status: 503, json: { message: 'Gateway timeout simulasi' } })
                }
                poStatus = 'partially_received'
                poAccepted = '28.0000'
                poRejected = '2.0000'
                lot10Received = '10.0000'
                lot18Received = '20.0000'
                const gr = {
                    id: 91,
                    grn_number: 'GRN-2026-0091',
                    company_id: companyId,
                    purchase_order_id: 1,
                    po_number: 'PO-2026-S4P5-01',
                    po_status: poStatus,
                    purchase_order_shipment_id: 14,
                    shipment_number: 'SHP-2026-0001',
                    client_request_id: body.client_request_id,
                    status: 'completed',
                    posting_status: 'posted',
                    stock_posting_id: 108,
                    receipt_date: body.receipt_date,
                    delivery_note_number: body.delivery_note_number || 'SJ-PILOT-30',
                    supplier_customs_document_number: 'BC-SUP-HDR-01',
                    receiving_warehouse_id: 5,
                    receiving_location_id: 11,
                    receiving_destination: poBase().receiving_destination_snapshot,
                    items: [{
                        id: 201,
                        item_id: 9,
                        item_description: 'Resin ABS Pilot',
                        unit: { id: 1, code: 'kg', name: 'Kilogram' },
                        quantity_received: '30.0000',
                        quantity_accepted: '28.0000',
                        quantity_rejected: '2.0000',
                        details: [
                            {
                                id: 301,
                                purchase_order_shipment_item_lot_id: 77,
                                lot_number: 'LOT-10',
                                quantity_received: '10.0000',
                                quantity_accepted: '10.0000',
                                quantity_rejected: '0.0000',
                                is_stock_tracked: true,
                                customs_status: 'pending',
                                customs_document_number: null,
                                quantity_held: '10.0000',
                                quantity_released: '0.0000',
                                version: 1,
                            },
                            {
                                id: 302,
                                purchase_order_shipment_item_lot_id: 78,
                                lot_number: 'LOT-18',
                                quantity_received: '20.0000',
                                quantity_accepted: '18.0000',
                                quantity_rejected: '2.0000',
                                rejection_reason: 'Kemasan basah',
                                is_stock_tracked: true,
                                customs_status: 'pending',
                                customs_document_number: null,
                                quantity_held: '18.0000',
                                quantity_released: '0.0000',
                                version: 1,
                            },
                        ],
                    }],
                    stock_releases: releases,
                }
                receipts = [gr]
                return route.fulfill({ status: 201, json: { success: true, message: 'Penerimaan barang PO berhasil dicatat.', data: gr } })
            }
            if (path === `/api/v1/inventory/companies/${companyId}/goods-receipt-details` && method === 'GET') {
                const filterStatus = url.searchParams.get('customs_status') || 'pending'
                const rows = buildQueueRows(filterStatus)
                return route.fulfill({ status: 200, json: { data: rows, meta: { current_page: 1, last_page: 1, total: rows.length, per_page: 15 } } })
            }
            const bcPutMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipt-details\/(\d+)\/customs-document$/)
            if (bcPutMatch && method === 'PUT') {
                const detailId = Number(bcPutMatch[1])
                const body = req.postDataJSON()
                const detail = findDetailById(detailId)
                const expectedVersion = Number(body.version)
                const currentVersion = Number(detail.version || 1)

                if (expectedVersion !== currentVersion) {
                    capturedBcPuts.push({ detailId, body, status: 409 })
                    return route.fulfill({
                        status: 409,
                        json: {
                            message: `Versi rincian sudah berubah (versi dikirim: ${expectedVersion}, versi terbaru: ${currentVersion}). Muat ulang data sebelum menyimpan.`,
                        },
                    })
                }
                if (detail.customs_status === 'assigned' && Number(detail.quantity_released) > 0) {
                    capturedBcPuts.push({ detailId, body, status: 422 })
                    return route.fulfill({
                        status: 422,
                        json: {
                            message: 'Nomor BC tidak dapat dikoreksi selama rincian masih dipakai pada pelepasan stok aktif.',
                            errors: { customs_document_number: ['Nomor BC tidak dapat dikoreksi selama rincian masih dipakai pada pelepasan stok aktif.'] },
                        },
                    })
                }
                if (detail.customs_status === 'assigned' && !String(body.reason || '').trim()) {
                    capturedBcPuts.push({ detailId, body, status: 422 })
                    return route.fulfill({
                        status: 422,
                        json: {
                            message: 'Alasan koreksi wajib diisi saat mengubah nomor BC yang sudah ditetapkan.',
                            errors: { reason: ['Alasan koreksi wajib diisi saat mengubah nomor BC yang sudah ditetapkan.'] },
                        },
                    })
                }

                detail.customs_status = 'assigned'
                detail.customs_document_number = body.customs_document_number
                detail.version = currentVersion + 1
                capturedBcPuts.push({ detailId, body, status: 200 })
                return route.fulfill({
                    status: 200,
                    json: {
                        success: true,
                        message: 'Nomor BC rincian penerimaan berhasil disimpan.',
                        data: { ...detail, goods_receipt_id: 91, grn_number: 'GRN-2026-0091', can_edit_customs: Number(detail.quantity_released) === 0 },
                    },
                })
            }
            if (path === `/api/v1/inventory/companies/${companyId}/goods-receipts/91` && method === 'GET') {
                if (failNextReceiptRead) {
                    failNextReceiptRead = false
                    return route.fulfill({ status: 503, json: { message: 'Gagal mengambil rincian GR terbaru (503).' } })
                }
                if (heldReceiptReadResolver) {
                    const gate = heldReceiptReadResolver
                    heldReceiptReadResolver = null
                    await gate
                }
                receipts[0].stock_releases = releases
                return route.fulfill({ status: 200, json: { success: true, data: receipts[0] } })
            }
            if (path === `/api/v1/inventory/companies/${companyId}/warehouses/5/locations` && method === 'GET') {
                return route.fulfill({
                    status: 200,
                    json: {
                        data: [
                            { id: 11, warehouse_id: 5, code: 'REC-A', name: 'Penerimaan A', type: 'receiving', is_active: true },
                            { id: 12, warehouse_id: 5, code: 'RM-A', name: 'Bahan Baku A', type: 'raw_material', is_active: true },
                            { id: 13, warehouse_id: 5, code: 'QC-A', name: 'Karantina QC A', type: 'quality_control', is_active: true },
                        ],
                    },
                })
            }
            if (path === `/api/v1/inventory/companies/${companyId}/goods-receipts/91/stock-releases` && method === 'POST') {
                const body = req.postDataJSON()
                const existing = releases.find((r) => r.client_request_id === body.client_request_id)
                if (existing) {
                    const sameDest = Number(existing.destination_location_id) === Number(body.destination_location_id)
                    const normDetails = (arr) =>
                        JSON.stringify(
                            [...(arr || [])]
                                .map((d) => ({ id: Number(d.goods_receipt_item_detail_id), q: String(d.quantity) }))
                                .sort((a, b) => a.id - b.id)
                        )
                    const sameDetails = normDetails(existing.details) === normDetails(body.details)
                    if (sameDest && sameDetails) {
                        capturedReleasePosts.push({ body, status: 200, releaseId: existing.id, replay: true })
                        return route.fulfill({
                            status: 200,
                            json: { success: true, message: 'Permintaan pelepasan sudah tercatat (replay).', data: existing },
                        })
                    }
                    capturedReleasePosts.push({ body, status: 409, replay: false })
                    return route.fulfill({
                        status: 409,
                        json: { message: 'UUID pelepasan sudah digunakan dengan rincian berbeda.' },
                    })
                }

                if (failFirstReleaseWithQc) {
                    failFirstReleaseWithQc = false
                    capturedReleasePosts.push({ body, status: 422, replay: false })
                    return route.fulfill({
                        status: 422,
                        json: {
                            message: "Material 'Resin ABS Pilot' mensyaratkan pemeriksaan QC, namun bukti kelulusan QC belum tersedia pada sistem sehingga pelepasan ditahan.",
                            errors: {
                                'details.0.goods_receipt_item_detail_id': [
                                    "Material 'Resin ABS Pilot' mensyaratkan pemeriksaan QC, namun bukti kelulusan QC belum tersedia pada sistem sehingga pelepasan ditahan.",
                                ],
                            },
                        },
                    })
                }

                for (const reqLine of body.details || []) {
                    const target = findDetailById(reqLine.goods_receipt_item_detail_id)
                    if (!target || Number(reqLine.quantity) > Number(target.quantity_held)) {
                        capturedReleasePosts.push({ body, status: 422, replay: false })
                        return route.fulfill({
                            status: 422,
                            json: { message: 'Kuantitas pelepasan melebihi sisa tertahan.' },
                        })
                    }
                }

                const relId = nextReleaseId++
                const builtDetails = (body.details || []).map((reqLine, idx) => {
                    const target = findDetailById(reqLine.goods_receipt_item_detail_id)
                    const nextRelQty = (Number(target.quantity_released) + Number(reqLine.quantity)).toFixed(4)
                    const nextHeldQty = (Number(target.quantity_accepted) - Number(nextRelQty)).toFixed(4)
                    target.quantity_released = nextRelQty
                    target.quantity_held = nextHeldQty
                    return {
                        id: relId * 10 + idx + 1,
                        goods_receipt_item_detail_id: Number(reqLine.goods_receipt_item_detail_id),
                        lot_number: target.lot_number,
                        quantity: Number(reqLine.quantity).toFixed(4),
                        customs_document_number_snapshot: target.customs_document_number,
                    }
                })

                const rel = {
                    id: relId,
                    company_id: companyId,
                    goods_receipt_id: 91,
                    destination_location_id: body.destination_location_id,
                    destination_snapshot: { destination_location_code: 'RM-A', destination_location_name: 'Bahan Baku A' },
                    status: 'posted',
                    client_request_id: body.client_request_id,
                    released_at: '2026-11-26T09:00:00Z',
                    released_by_user: { name: 'Gudang Pilot' },
                    stock_posting_id: 209 + relId,
                    details: builtDetails,
                }
                releases = [...releases, rel]

                if (commitThen503NextRelease) {
                    commitThen503NextRelease = false
                    capturedReleasePosts.push({ body, status: 503, committedReleaseId: rel.id, replay: false })
                    return route.fulfill({
                        status: 503,
                        json: { message: 'Gateway timeout simulasi setelah commit pelepasan.' },
                    })
                }
                if (commitThenInvalid201IdTrueNextRelease) {
                    commitThenInvalid201IdTrueNextRelease = false
                    capturedReleasePosts.push({ body, status: 201, malformedId: true, committedReleaseId: rel.id, replay: false })
                    return route.fulfill({
                        status: 201,
                        json: {
                            success: true,
                            message: 'Pelepasan stok berhasil diposting.',
                            data: { ...rel, id: true },
                        },
                    })
                }
                if (commitThen408NextRelease) {
                    commitThen408NextRelease = false
                    capturedReleasePosts.push({ body, status: 408, committedReleaseId: rel.id, replay: false })
                    return route.fulfill({
                        status: 408,
                        json: { message: 'Request Timeout (simulasi browser 408 setelah commit).' },
                    })
                }

                capturedReleasePosts.push({ body, status: 201, releaseId: rel.id, replay: false })
                return route.fulfill({ status: 201, json: { success: true, message: 'Pelepasan stok berhasil diposting.', data: rel } })
            }
            const revRelMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipt-stock-releases\/(\d+)\/reverse$/)
            if (revRelMatch && method === 'POST') {
                const relId = Number(revRelMatch[1])
                const body = req.postDataJSON()
                if (failFirstReversalWithSourceLocation) {
                    failFirstReversalWithSourceLocation = false
                    return route.fulfill({
                        status: 422,
                        json: {
                            message: 'Lokasi asal pelepasan sudah tidak aktif atau bukan lagi lokasi Penerimaan yang valid.',
                            errors: {
                                source_location_id: [
                                    'Lokasi asal pelepasan sudah tidak aktif atau bukan lagi lokasi Penerimaan yang valid. Kembalikan lokasi asal menjadi Penerimaan aktif pada gudang yang sesuai agar reversal pelepasan dapat diproses.',
                                ],
                            },
                        },
                    })
                }
                const targetIdx = releases.findIndex((r) => Number(r.id) === relId)
                const targetRel = releases[targetIdx]
                for (const rd of targetRel.details || []) {
                    const detail = findDetailById(rd.goods_receipt_item_detail_id)
                    const nextRelQty = Math.max(0, Number(detail.quantity_released) - Number(rd.quantity)).toFixed(4)
                    detail.quantity_released = nextRelQty
                    detail.quantity_held = (Number(detail.quantity_accepted) - Number(nextRelQty)).toFixed(4)
                }
                releases[targetIdx] = {
                    ...targetRel,
                    status: 'reversed',
                    reversed_at: '2026-11-26T09:10:00Z',
                    reversed_by_user: { name: 'Gudang Pilot' },
                    reversal_client_request_id: body.client_request_id,
                    reversal_reason: body.reason,
                    reversal_stock_posting_id: 220 + relId,
                    reversal_stock_reversal_id: 14 + relId,
                }
                return route.fulfill({ status: 200, json: { success: true, message: 'Pelepasan stok berhasil dibalikkan.', data: releases[targetIdx] } })
            }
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

const server = await createServer({
    root: '/var/www/erp-frontend',
    server: { host: '127.0.0.1', port: 0 },
    plugins: [{
        name: 's4p5-smoke',
        resolveId: (id) => (id === 'virtual:s4p5-smoke' ? '\0s4p5-smoke' : null),
        load: (id) => (id === '\0s4p5-smoke' ? harness : null),
        configureServer(vite) {
            vite.middlewares.use('/__s4p5_smoke', async (req, res) => {
                res.setHeader('Content-Type', 'text/html')
                res.end(await vite.transformIndexHtml(
                    '/__s4p5_smoke',
                    '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="/@id/virtual:s4p5-smoke"></script></body></html>'
                ))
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
    const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/__s4p5_smoke`

    for (const viewport of [{ name: 'desktop', width: 1440, height: 960 }, { name: 'mobile', width: 390, height: 844 }]) {
        const backend = makeStatefulBackend()
        const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } })
        page.setDefaultTimeout(10000)
        const pageErrors = []
        const apiTrace = []
        page.on('pageerror', (err) => pageErrors.push(err.message))
        await page.route('**/api/**', async (route) => {
            apiTrace.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`)
            return backend.handleRoute(route)
        })

        try {
        await page.goto(baseUrl)

        // A restored company scope has a stable label before the selector is opened.
        await page.evaluate(() => {
            window.setAuthUser({
                id: 99,
                account_type: 'employee',
                employee: { company_id: 11, company: { id: 11, name: 'PT Pilot B' } },
                roles: ['Super Admin'],
                all_permissions: ['goods-receipts.read'],
            })
            return window.navigateTo({ name: 'user.inventory.goods-receipts', query: { view: 'po-history', company_id: '10' } })
        })
        await page.getByText('Belum ada dokumen penerimaan PO yang cocok.').waitFor()
        const companyPicker = page.getByRole('button', { name: 'Perusahaan', exact: true })
        assert.equal((await companyPicker.innerText()).trim(), 'PSI · PT Padma Soode Indonesia')
        const receiptReadsBeforeOpen = apiTrace.filter((entry) => /\/companies\/\d+\/goods-receipts$/.test(entry))
        await companyPicker.click()
        await page.getByRole('option', { name: 'CMP-B · PT Pilot B' }).waitFor()
        assert.equal((await companyPicker.innerText()).trim(), 'PSI · PT Padma Soode Indonesia')
        assert.equal(await page.getByRole('option', { name: 'PSI · PT Padma Soode Indonesia' }).getAttribute('aria-selected'), 'true')
        await Promise.all([
            page.waitForResponse((response) => response.url().includes('/api/v1/companies/search?search=CMP-B')),
            page.getByRole('combobox').fill('CMP-B'),
        ])
        const otherOption = page.getByRole('option', { name: 'CMP-B · PT Pilot B' })
        await otherOption.waitFor()
        assert.equal(await otherOption.getAttribute('aria-selected'), 'false')
        assert.equal((await companyPicker.innerText()).trim(), 'PSI · PT Padma Soode Indonesia')
        assert.deepEqual(apiTrace.filter((entry) => /\/companies\/\d+\/goods-receipts$/.test(entry)), receiptReadsBeforeOpen)

        await Promise.all([
            page.waitForResponse((response) => response.url().includes('/companies/11/goods-receipts')),
            otherOption.click(),
        ])
        const otherReceiptLink = page.getByRole('link', { name: 'Lihat GRN-FILTER-B' })
        await otherReceiptLink.waitFor()
        assert.equal(await otherReceiptLink.getAttribute('href'), '/inventory/companies/11/goods-receipts/92?from=inventory-receipts')
        assert.equal((await companyPicker.innerText()).trim(), 'CMP-B · PT Pilot B')

        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.goods-receipts', query: { view: 'pending-po', company_id: '10' } }))
        await page.getByText('PO-2026-S4P5-01', { exact: true }).waitFor()
        assert.equal((await companyPicker.innerText()).trim(), 'PSI · PT Padma Soode Indonesia')
        await page.evaluate(() => window.navigateTo({ name: 'user.dashboard' }))

        await page.evaluate(() => {
            window.setAuthUser({
                id: 110,
                account_type: 'employee',
                employee: { company_id: 10, company: { id: 10, name: 'PT Pilot A' } },
                roles: [],
                all_permissions: ['goods-receipts.read'],
            })
            return window.navigateTo({ name: 'user.inventory.goods-receipts' })
        })
        await page.getByText('PO-2026-S4P5-01', { exact: true }).waitFor()
        assert.equal(await page.getByRole('link', { name: 'Catat penerimaan SHP-2026-0001' }).count(), 0)

        // 1. Warehouse (create + read, no Purchasing permissions) opens the Inventory receipt queue.
        await page.evaluate(() => {
            window.setAuthUser({
                id: 101,
                account_type: 'employee',
                employee: { company_id: 10, company: { id: 10, name: 'PT Pilot A' } },
                roles: [],
                all_permissions: ['goods-receipts.create', 'goods-receipts.read'],
            })
            return window.navigateTo({ name: 'user.inventory.goods-receipts' })
        })

        await page.getByText('PO-2026-S4P5-01', { exact: true }).waitFor()
        const search = page.getByRole('textbox', { name: 'Cari kiriman PO' })
        await search.fill('PO-UNKNOWN')
        await page.getByText('Tidak ada kiriman PO yang menunggu penerimaan.').waitFor()
        await search.fill('PO-2026-S4P5-01')
        const recordLink = page.getByRole('link', { name: 'Catat penerimaan SHP-2026-0001' })
        await recordLink.waitFor({ timeout: 10000 })
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${viewport.name}: receipt queue overflow`)
        await recordLink.click()

        await page.getByRole('heading', { name: 'Catat Penerimaan Barang PO' }).waitFor()
        await page.getByRole('button', { name: 'Kembali ke Penerimaan Barang' }).click()
        await recordLink.click()
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${viewport.name}: create GR overflow`)

        // Fill LOT-10 (10 accepted, 0 rejected) and LOT-18 (18 accepted, 2 rejected + reason)
        await page.locator('#acc-0-0').fill('10')
        await page.locator('#acc-0-1').fill('18')
        await page.locator('#rej-0-1').fill('2')
        await page.locator('#reason-0-1').fill('Kemasan basah')

        // First submit hits simulated 503 -> recovery banner appears -> NO discard button, inputs locked -> retry sends IDENTICAL UUID!
        await page.getByRole('button', { name: 'Simpan Goods Receipt PO' }).click()
        await page.getByText(/Hasil pencatatan belum pasti/i).waitFor()
        assert.equal(
            await page.getByRole('button', { name: 'Batalkan Snapshot & Edit Ulang' }).count(),
            0,
            'P1 regression: Batalkan Snapshot & Edit Ulang must NOT be rendered while GR submit outcome is uncertain'
        )
        assert.equal(await page.locator('#acc-0-0').isDisabled(), true, 'Inputs must stay locked while GR submit outcome is uncertain')
        await page.getByRole('button', { name: 'Coba Ulang Pencatatan' }).click()
        await page.getByRole('link', { name: /Buka Detail GRN-2026-0091/ }).waitFor()
        const uuids = backend.getCapturedGrUuids()
        assert.equal(uuids.length, 2, 'Expected 2 POST attempts for retry')
        assert.equal(uuids[0], uuids[1], 'Retry MUST reuse identical client_request_id')

        await page.getByRole('link', { name: /Buka Detail GRN-2026-0091/ }).click()
        await page.getByRole('heading', { name: 'GRN-2026-0091' }).waitFor()
        await page.getByRole('button', { name: 'Kembali', exact: true }).click()
        await page.getByRole('link', { name: 'Lihat GRN-2026-0091' }).click()
        await page.getByRole('heading', { name: 'GRN-2026-0091' }).waitFor()
        await page.getByRole('button', { name: 'Kembali', exact: true }).click()
        await page.getByRole('button', { name: 'Menunggu Penerimaan PO' }).click()
        await page.getByText('Tidak ada kiriman PO yang menunggu penerimaan.').waitFor()
        assert.equal(apiTrace.some((entry) => entry.includes('/api/v1/purchase-orders/')), false)

        // 2. Purchasing (rfq.create only) checks PO Detail -> sees 0 kg remaining physical, 22 kg remaining PO, NO Catat Penerimaan button
        await page.evaluate(() => {
            window.setAuthUser({
                id: 102,
                account_type: 'employee',
                employee: { company_id: 10, company: { id: 10, name: 'PT Pilot A' } },
                roles: [],
                all_permissions: ['rfq.create'],
            })
            return window.navigateTo({ name: 'user.purchasing.orders.detail', params: { id: 1 }, query: { tab: 'delivery' } })
        })
        await page.getByText('sisa fisik 0 kg').waitFor()
        await page.locator('text=22 kg >> visible=true').first().waitFor()
        assert.equal(await page.getByRole('link', { name: 'Catat Penerimaan PO' }).count(), 0, 'Purchasing must NOT see Catat Penerimaan PO')
        await page.getByRole('link', { name: 'Lihat Detail GR' }).click()
        await page.getByRole('heading', { name: 'GRN-2026-0091' }).waitFor()
        assert.equal(await page.getByRole('button', { name: 'Tetapkan BC' }).count(), 0, 'Purchasing must NOT see Tetapkan BC')
        assert.equal(await page.getByRole('button', { name: 'Posting Pelepasan ke Bahan Baku' }).count(), 0, 'Purchasing must NOT see Release')
        assert.equal(await page.getByRole('button', { name: 'Balikkan GR PO' }).count(), 0, 'Purchasing must NOT see Reversal')

        // 3. Exim (customs.assign only) opens Exim Queue (Menunggu BC) -> P2 concurrent assignment to BC-EXIM-LAIN (assigned, v2)
        await page.evaluate(() => {
            window.setAuthUser({
                id: 103,
                account_type: 'employee',
                employee: { company_id: 10, company: { id: 10, name: 'PT Pilot A' } },
                roles: [],
                all_permissions: ['goods-receipts.customs.assign'],
            })
            return window.navigateTo({ name: 'user.inventory.exim.customs-queue' })
        })
        await page.getByRole('heading', { name: 'Antrean & Penetapan Nomor BC Exim' }).waitFor()
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${viewport.name}: exim queue overflow`)
        await page.locator('text=BC-SUP-HDR-01 >> visible=true').first().waitFor()
        await page.locator('text=LOT-10 >> visible=true').first().waitFor()

        await page.getByRole('button', { name: 'Tetapkan BC' }).first().click()
        const bcDialog = page.getByRole('dialog')
        await bcDialog.getByText('v1').first().waitFor()

        // Simulate another Exim officer assigning BC-EXIM-LAIN (status -> assigned, version -> 2) & fail first detail reload
        backend.simulateOtherEximAssign(301, 'BC-EXIM-LAIN')
        backend.failNextReceiptReadOnce()

        await page.locator('#exim-bc-number').fill('BC-4.0-LOT10')
        await bcDialog.getByRole('button', { name: 'Simpan Nomor BC' }).click()
        await bcDialog.getByText(/Konflik Versi \(409\)/).waitFor()

        // Queue reloaded in background under Menunggu BC -> LOT-10 exited Menunggu BC while LOT-18 remains!
        await page.waitForFunction(() => {
            const visibleLots = Array.from(document.querySelectorAll('table td, article p'))
                .filter((el) => el.offsetParent !== null)
                .map((el) => el.textContent || '')
            return !visibleLots.some((t) => t.includes('LOT-10')) && visibleLots.some((t) => t.includes('LOT-18'))
        })

        // Reload failed -> error + "Muat ulang rincian" shown, user input preserved, save blocked (0 extra PUT)
        await bcDialog.getByRole('button', { name: 'Muat ulang rincian' }).waitFor()
        assert.equal(await page.locator('#exim-bc-number').inputValue(), 'BC-4.0-LOT10', 'Typed BC input must be preserved')
        assert.equal(await bcDialog.locator('button[type="submit"]').isDisabled(), true, 'Save must be blocked when detail reload fails')
        assert.equal(backend.getCapturedBcPuts().length, 1, 'Reload failure must produce 0 extra PUT requests')

        // Hold next detail reload in flight -> prove save stays disabled while reloading
        const releaseDetailHold = backend.holdNextReceiptRead()
        await bcDialog.getByRole('button', { name: 'Muat ulang rincian' }).click()
        assert.equal(await bcDialog.locator('button[type="submit"]').isDisabled(), true, 'Save must stay disabled while reloading latest detail')
        assert.equal(backend.getCapturedBcPuts().length, 1, 'In-flight reload must produce 0 extra PUT requests')
        releaseDetailHold()

        // Fresh detail arrives -> shows BC-EXIM-LAIN (v2), preserves BC-4.0-LOT10 & BC-SUP-HDR-01, switches to correction mode
        await bcDialog.getByText('BC-EXIM-LAIN').first().waitFor()
        await bcDialog.getByText('BC-SUP-HDR-01').first().waitFor()
        assert.equal(await page.locator('#exim-bc-number').inputValue(), 'BC-4.0-LOT10')
        const saveCorrectionBtn = bcDialog.getByRole('button', { name: 'Simpan Koreksi BC' })
        await saveCorrectionBtn.waitFor()
        assert.equal(await saveCorrectionBtn.isDisabled(), false)

        // Correction reason is mandatory -> clicking without reason sends 0 extra PUT
        await saveCorrectionBtn.click()
        await bcDialog.getByText(/Alasan koreksi wajib diisi/).waitFor()
        assert.equal(backend.getCapturedBcPuts().length, 1, 'Missing correction reason must produce 0 extra PUT requests')

        // Fill reason & submit -> sends version: 2 and succeeds!
        await page.locator('#exim-bc-reason').fill('Koreksi sesuai dokumen BC final LOT-10')
        await saveCorrectionBtn.click()
        await bcDialog.waitFor({ state: 'detached' })
        const lot10Puts = backend.getCapturedBcPuts().filter((p) => p.detailId === 301)
        assert.equal(lot10Puts.length, 2)
        assert.equal(lot10Puts[0].body.version, 1)
        assert.equal(lot10Puts[0].status, 409)
        assert.equal(lot10Puts[1].body.version, 2)
        assert.equal(lot10Puts[1].body.customs_document_number, 'BC-4.0-LOT10')
        assert.equal(lot10Puts[1].body.reason, 'Koreksi sesuai dokumen BC final LOT-10')
        assert.equal(lot10Puts[1].status, 200)

        // 4. Warehouse (release + reverse + warehouse-master.read) opens GR Detail
        //    4a. P1 #1 Regression: Partial release 5 kg of 10 kg held -> commit + 503 -> ONLY retry allowed -> 1 doc 5 kg, held 5 kg
        await page.evaluate(() => {
            window.setAuthUser({
                id: 104,
                account_type: 'employee',
                employee: { company_id: 10, company: { id: 10, name: 'PT Pilot A' } },
                roles: [],
                all_permissions: ['goods-receipts.read', 'goods-receipts.release', 'goods-receipts.reverse', 'warehouse-master.read'],
            })
            return window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 91 } })
        })
        await page.getByRole('heading', { name: 'Lepas Stok dari Penerimaan ke Bahan Baku' }).waitFor()
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${viewport.name}: GR detail overflow`)
        await page.locator('#release-qty-301').fill('5')

        // First release attempt hits simulated QC block (422 definitive first rejection -> snapshot cleared, form unlocked)
        await page.getByRole('button', { name: 'Posting Pelepasan ke Bahan Baku' }).click()
        await page.getByText(/mensyaratkan pemeriksaan QC/).first().waitFor()

        // Second release attempt commits 5 kg (Pelepasan #1) on server, then returns 503!
        backend.commitThen503Once()
        await page.getByRole('button', { name: 'Posting Pelepasan ke Bahan Baku' }).click()
        await page.getByRole('button', { name: 'Coba Ulang Pelepasan' }).waitFor()

        // P1 #1 Guard: User CANNOT discard snapshot or start a new UUID release; inputs stay locked!
        assert.equal(
            await page.getByRole('button', { name: 'Batalkan Snapshot & Edit Ulang' }).count(),
            0,
            'Uncertain release outcome must NOT allow discarding snapshot to submit a duplicate 5 kg release'
        )
        assert.equal(
            await page.getByRole('button', { name: 'Posting Pelepasan ke Bahan Baku' }).count(),
            0,
            'New release submit button must be hidden while pending snapshot is active'
        )
        assert.equal(await page.locator('#release-qty-301').isDisabled(), true)
        assert.equal(await page.locator('#release-destination-location').isDisabled(), true)

        // Retry sends identical UUID & 5 kg payload -> 200 replay of Pelepasan #1 -> 1 doc 5 kg, held 5 kg, form unlocked again
        await page.getByRole('button', { name: 'Coba Ulang Pelepasan' }).click()
        await page.getByText('Pelepasan #1').waitFor()
        await page.getByText('Snapshot BC: BC-4.0-LOT10').waitFor()
        const partialPosts = backend.getCapturedReleasePosts().slice(-2)
        assert.equal(partialPosts[0].status, 503)
        assert.equal(partialPosts[1].status, 200)
        assert.equal(partialPosts[1].replay, true)
        assert.equal(partialPosts[1].releaseId, 1)
        assert.equal(partialPosts[0].body.client_request_id, partialPosts[1].body.client_request_id)
        assert.deepEqual(partialPosts[0].body.details, partialPosts[1].body.details)
        assert.equal(backend.getReleases().length, 1, 'Must produce exactly ONE 5 kg release document')
        assert.equal(backend.getReleases()[0].details[0].quantity, '5.0000')
        await page.locator('text=5 kg >> visible=true').first().waitFor()
        // Form is unlocked again for remaining 5 kg held on LOT-10
        await page.getByRole('button', { name: 'Posting Pelepasan ke Bahan Baku' }).waitFor()
        assert.equal(await page.locator('#release-qty-301').isDisabled(), false)

        // Reverse Pelepasan #1 (5 kg): first attempt hits P1 source_location_id 422; second succeeds -> LOT-10 held returns to 10 kg
        await page.getByRole('button', { name: 'Balikkan Pelepasan' }).click()
        await page.locator('#po-gr-reversal-reason').fill('Uji reversal pelepasan 5 kg')
        await page.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await page.getByText(/Kembalikan lokasi asal menjadi Penerimaan aktif/).first().waitFor()
        await page.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await page.getByRole('dialog').waitFor({ state: 'detached' })
        await page.getByText('Dibalikkan (Reversed)').waitFor()

        //    4a-2. Regression #1: Commit 5 kg of 10 kg held -> returns 201 with data.id: true -> snapshot stays locked -> refresh -> retry -> 1 active doc 5 kg, held 5 kg
        await page.locator('#release-qty-301').fill('5')
        backend.commitThenInvalid201IdTrueOnce()
        await page.getByRole('button', { name: 'Posting Pelepasan ke Bahan Baku' }).click()
        await page.getByRole('button', { name: 'Coba Ulang Pelepasan' }).waitFor()
        assert.equal(
            await page.evaluate(() => sessionStorage.getItem('inventory.poGrAction.pending.v1:stock_release:u104:c10:r91') !== null),
            true,
            '201 with data.id: true must preserve pending snapshot as uncertain outcome'
        )
        assert.equal(
            await page.getByRole('button', { name: 'Posting Pelepasan ke Bahan Baku' }).count(),
            0,
            '201 with data.id: true must NOT expose new release submit button'
        )
        assert.equal(await page.locator('#release-qty-301').isDisabled(), true)

        // Refresh & retry -> full payload & UUID match -> 200 replay same ID (#2) -> clears snapshot -> 1 active doc 5 kg, held 5 kg
        await page.evaluate(async () => {
            await window.navigateTo({ name: 'user.dashboard' })
            await window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 91 } })
        })
        await page.getByRole('button', { name: 'Coba Ulang Pelepasan' }).waitFor()
        assert.equal(await page.getByRole('button', { name: 'Posting Pelepasan ke Bahan Baku' }).count(), 0)
        await page.getByRole('button', { name: 'Coba Ulang Pelepasan' }).click()
        await page.getByText('Pelepasan #2').waitFor()
        await page.waitForFunction(
            () => sessionStorage.getItem('inventory.poGrAction.pending.v1:stock_release:u104:c10:r91') === null
        )
        const invalid201Posts = backend.getCapturedReleasePosts().slice(-2)
        assert.equal(invalid201Posts[0].status, 201)
        assert.equal(invalid201Posts[0].malformedId, true)
        assert.equal(invalid201Posts[0].committedReleaseId, 2)
        assert.equal(invalid201Posts[1].status, 200)
        assert.equal(invalid201Posts[1].replay, true)
        assert.equal(invalid201Posts[1].releaseId, 2)
        assert.equal(invalid201Posts[0].body.client_request_id, invalid201Posts[1].body.client_request_id)
        assert.deepEqual(invalid201Posts[0].body, invalid201Posts[1].body)
        const activeAfterInvalid201 = backend.getReleases().filter((r) => r.status === 'posted')
        assert.equal(activeAfterInvalid201.length, 1, 'Malformed 201 recovery must leave exactly ONE active 5 kg document')
        assert.equal(activeAfterInvalid201[0].id, 2)
        assert.equal(activeAfterInvalid201[0].details[0].quantity, '5.0000')
        await page.locator('text=5 kg >> visible=true').first().waitFor()

        // Reverse Pelepasan #2 back to 10 kg held
        await page.getByRole('button', { name: 'Balikkan Pelepasan' }).click()
        await page.locator('#po-gr-reversal-reason').fill('Reset sesudah uji 201 id:true')
        await page.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await page.getByRole('dialog').waitFor({ state: 'detached' })
        await page.getByRole('button', { name: 'Balikkan Pelepasan' }).waitFor({ state: 'detached' })

        //    4a-3. Regression #2 (browser simulation): Commit 5 kg of 10 kg held -> HTTP 408 -> snapshot stays locked -> refresh -> retry -> 1 active doc 5 kg, held 5 kg
        await page.locator('#release-qty-301').fill('5')
        backend.commitThen408Once()
        await page.getByRole('button', { name: 'Posting Pelepasan ke Bahan Baku' }).click()
        await page.getByRole('button', { name: 'Coba Ulang Pelepasan' }).waitFor()
        assert.equal(
            await page.evaluate(() => sessionStorage.getItem('inventory.poGrAction.pending.v1:stock_release:u104:c10:r91') !== null),
            true,
            'HTTP 408 must preserve pending snapshot as uncertain outcome on first attempt'
        )
        assert.equal(
            await page.getByRole('button', { name: 'Posting Pelepasan ke Bahan Baku' }).count(),
            0,
            'HTTP 408 must NOT expose new release submit button'
        )
        assert.equal(await page.locator('#release-qty-301').isDisabled(), true)

        // Refresh & retry -> full payload & UUID match -> 200 replay same ID (#3) -> clears snapshot -> 1 active doc 5 kg, held 5 kg
        await page.evaluate(async () => {
            await window.navigateTo({ name: 'user.dashboard' })
            await window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 91 } })
        })
        await page.getByRole('button', { name: 'Coba Ulang Pelepasan' }).waitFor()
        assert.equal(await page.getByRole('button', { name: 'Posting Pelepasan ke Bahan Baku' }).count(), 0)
        await page.getByRole('button', { name: 'Coba Ulang Pelepasan' }).click()
        await page.getByText('Pelepasan #3').waitFor()
        await page.waitForFunction(
            () => sessionStorage.getItem('inventory.poGrAction.pending.v1:stock_release:u104:c10:r91') === null
        )
        const http408Posts = backend.getCapturedReleasePosts().slice(-2)
        assert.equal(http408Posts[0].status, 408)
        assert.equal(http408Posts[0].committedReleaseId, 3)
        assert.equal(http408Posts[1].status, 200)
        assert.equal(http408Posts[1].replay, true)
        assert.equal(http408Posts[1].releaseId, 3)
        assert.equal(http408Posts[0].body.client_request_id, http408Posts[1].body.client_request_id)
        assert.deepEqual(http408Posts[0].body, http408Posts[1].body)
        const activeAfter408 = backend.getReleases().filter((r) => r.status === 'posted')
        assert.equal(activeAfter408.length, 1, 'HTTP 408 recovery must leave exactly ONE active 5 kg document')
        assert.equal(activeAfter408[0].id, 3)
        assert.equal(activeAfter408[0].details[0].quantity, '5.0000')
        await page.locator('text=5 kg >> visible=true').first().waitFor()

        // Reverse Pelepasan #3 back to 10 kg held so full 28 kg scenario runs next
        await page.getByRole('button', { name: 'Balikkan Pelepasan' }).click()
        await page.locator('#po-gr-reversal-reason').fill('Reset sesudah uji HTTP 408')
        await page.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await page.getByRole('dialog').waitFor({ state: 'detached' })
        await page.getByRole('button', { name: 'Balikkan Pelepasan' }).waitFor({ state: 'detached' })

        // 4b. Exim opens Detail GR PO -> LOT-18 (302): repeated 409 (v1 -> 409 -> v2 -> 409 -> v3 locked, 0 extra PUT), then unlocked to BC-4.0-LOT18
        await page.evaluate(() => {
            window.setAuthUser({
                id: 103,
                account_type: 'employee',
                employee: { company_id: 10, company: { id: 10, name: 'PT Pilot A' } },
                roles: [],
                all_permissions: ['goods-receipts.customs.assign'],
            })
            return window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 91 } })
        })
        await page.getByRole('heading', { name: 'GRN-2026-0091' }).waitFor()
        await page.getByRole('button', { name: 'Tetapkan BC' }).first().click()
        const lot18Dialog = page.getByRole('dialog')
        backend.simulateOtherEximAssign(302, 'BC-EXIM-2A')
        await page.locator('#exim-bc-number').fill('BC-4.0-LOT18')
        await lot18Dialog.getByRole('button', { name: 'Simpan Nomor BC' }).click()
        await lot18Dialog.getByText('BC-EXIM-2A').first().waitFor()

        backend.simulateConcurrentLockOnDetail(302, 'BC-LOCKED-302', '5.0000')
        await page.locator('#exim-bc-reason').fill('Koreksi final BC LOT-18')
        await lot18Dialog.getByRole('button', { name: 'Simpan Koreksi BC' }).click()
        await lot18Dialog.getByText('BC-LOCKED-302').first().waitFor()
        await lot18Dialog.getByText(/pelepasan stok aktif/i).first().waitFor()
        assert.equal(await lot18Dialog.locator('button[type="submit"]').isDisabled(), true, 'Locked detail must block save')
        assert.equal(backend.getCapturedBcPuts().filter((p) => p.detailId === 302).length, 2, 'Locked detail after 409 must produce 0 extra PUT')
        await lot18Dialog.getByRole('button', { name: 'Batal' }).click()
        await lot18Dialog.waitFor({ state: 'detached' })
        backend.clearSimulatedLockOnDetail(302, 'BC-4.0-LOT18')

        // 4c. P1 #2 Regression: Full 28 kg release (10 kg + 18 kg) -> commit + 503 -> refresh when held = 0 kg -> retry still visible!
        await page.evaluate(() => {
            window.setAuthUser({
                id: 104,
                account_type: 'employee',
                employee: { company_id: 10, company: { id: 10, name: 'PT Pilot A' } },
                roles: [],
                all_permissions: ['goods-receipts.read', 'goods-receipts.release', 'goods-receipts.reverse', 'warehouse-master.read'],
            })
            return window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 91 } })
        })
        await page.getByRole('heading', { name: 'Lepas Stok dari Penerimaan ke Bahan Baku' }).waitFor()
        await page.locator('#release-qty-301').fill('10')
        await page.locator('#release-qty-302').fill('18')
        backend.commitThen503Once()
        await page.getByRole('button', { name: 'Posting Pelepasan ke Bahan Baku' }).click()
        await page.getByRole('button', { name: 'Coba Ulang Pelepasan' }).waitFor()

        // Simulate full page refresh / remount when server held balance is now 0 kg on all details!
        await page.evaluate(async () => {
            await window.navigateTo({ name: 'user.dashboard' })
            await window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 91 } })
        })
        await page.getByRole('heading', { name: 'GRN-2026-0091' }).waitFor()
        assert.equal(
            await page.evaluate(() => sessionStorage.getItem('inventory.poGrAction.pending.v1:stock_release:u104:c10:r91') !== null),
            true,
            'Pending snapshot must still exist in sessionStorage after refresh'
        )
        // Even though held balance is 0 kg, Coba Ulang Pelepasan MUST remain visible!
        const fullRetryBtn = page.getByRole('button', { name: 'Coba Ulang Pelepasan' })
        await fullRetryBtn.waitFor()
        await fullRetryBtn.click()

        // Replay returns 200 with SAME release ID (#4), clears snapshot, and produces a single active 28 kg release!
        await page.getByText('Pelepasan #4').waitFor()
        await page.waitForFunction(
            () => sessionStorage.getItem('inventory.poGrAction.pending.v1:stock_release:u104:c10:r91') === null
        )
        const fullPosts = backend.getCapturedReleasePosts().slice(-2)
        assert.equal(fullPosts[0].status, 503)
        assert.equal(fullPosts[0].committedReleaseId, 4)
        assert.equal(fullPosts[1].status, 200)
        assert.equal(fullPosts[1].replay, true)
        assert.equal(fullPosts[1].releaseId, 4)
        assert.equal(fullPosts[0].body.client_request_id, fullPosts[1].body.client_request_id)
        assert.deepEqual(fullPosts[0].body, fullPosts[1].body)
        const activePostedReleases = backend.getReleases().filter((r) => r.status === 'posted')
        assert.equal(activePostedReleases.length, 1, 'Full 28 kg release must result in ONE active release document')
        assert.equal(activePostedReleases[0].id, 4)
        const totalReleasedKg = activePostedReleases[0].details.reduce((acc, d) => acc + Number(d.quantity), 0)
        assert.equal(totalReleasedKg, 28)

        // 4d. Exim opens Detail GR PO -> LOT-18 now locked by active 28 kg release; stale modal 409 into locked state -> 0 extra PUT
        await page.evaluate(() => {
            window.setAuthUser({
                id: 103,
                account_type: 'employee',
                employee: { company_id: 10, company: { id: 10, name: 'PT Pilot A' } },
                roles: [],
                all_permissions: ['goods-receipts.customs.assign'],
            })
            return window.navigateTo({ name: 'user.inventory.exim.customs-queue' })
        })
        await page.getByRole('tab', { name: /Semua/ }).click()
        await page.locator('text=Terkunci >> visible=true').first().waitFor()
        // Also verify stale modal hitting 409 into locked detail produces 0 extra PUT
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 91 } }))
        await page.getByText('BC terkunci (sudah dilepas)').first().waitFor()

        // 5. Inventory Home hub + Direct Purchase & BAST regression check on GoodsReceiptListView
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory' }))
        await page.getByRole('heading', { name: 'Gudang & Persediaan' }).waitFor()
        await page.locator('[data-menu="customsQueue"]').waitFor()
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${viewport.name}: Inventory home overflow`)

        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.goods-receipts', query: { view: 'direct-purchase' } }))
        await page.locator('text=GRN-DP-0501 >> visible=true').first().waitFor()
        await page.getByRole('button', { name: 'Serah Terima Borongan (BAST)' }).waitFor()
        await page.getByRole('button', { name: 'Catat Penerimaan Barang Baru' }).waitFor()

        assert.deepEqual(pageErrors, [], `${viewport.name}: unexpected page errors: ${pageErrors.join('; ')}`)
        console.log(`PASS [${viewport.name} ${viewport.width}x${viewport.height}]`)
        } catch (err) {
            const alerts = await page.locator('[role="alert"]').allTextContents().catch(() => [])
            const dialogText = await page.getByRole('dialog').textContent().catch(() => '')
            console.error(`FAIL [${viewport.name}] apiTrace:`, apiTrace.slice(-12))
            console.error(`FAIL [${viewport.name}] bcPuts:`, backend.getCapturedBcPuts())
            console.error(`FAIL [${viewport.name}] alerts:`, alerts)
            console.error(`FAIL [${viewport.name}] dialogText:`, dialogText.replace(/\s+/g, ' ').trim())
            console.error(`FAIL [${viewport.name}] pageErrors:`, pageErrors)
            throw err
        }
        await page.close()

        // 6. Cross-tab P1 regression (same browser context/profile):
        //    - Commit 5 kg + 503 on Tab A -> open Tab B -> close Tab A & B -> reopen Tab C -> retry identical UUID & payload (200 replay, 1 GR)
        //    - Isolation: different user / company / shipment must NOT adopt snapshot
        //    - Two already-open tabs racing submit -> ONLY ONE POST & ONE GR
        const xtabCtx = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } })
        const xtabErrors = []
        const xtabPosts = []
        const xtabGrs = new Map() // shipmentId -> array of GRs
        const xtabByUuid = new Map() // `${companyId}:${uuid}` -> gr
        const lotRemaining = new Map([['10:14', 10], ['10:15', 10], ['10:16', 10], ['10:17', 10], ['10:18', 10], ['10:19', 10], ['10:20', 10], ['10:21', 10], ['10:22', 10], ['20:14', 10]])
        let nextXtabGrId = 901
        let inject503OnceForShipment = 14
        let delayOnceForShipment = 15

        await xtabCtx.route('**/api/**', async (route) => {
            const req = route.request()
            const method = req.method()
            const pathname = new URL(req.url()).pathname
            const sumMatch = pathname.match(/^\/api\/v1\/inventory\/companies\/(\d+)\/purchase-order-shipments\/(\d+)\/receipt-summary$/)
            if (sumMatch && method === 'GET') {
                const cId = Number(sumMatch[1])
                const sId = Number(sumMatch[2])
                const rem = lotRemaining.get(`${cId}:${sId}`) ?? 10
                const rec = 10 - rem
                return route.fulfill({
                    status: 200,
                    json: {
                        data: {
                            shipment: {
                                id: sId,
                                shipment_number: `SHP-XT-${sId}`,
                                status: 'active',
                                delivery_note_number: `SJ-XT-${sId}`,
                                supplier_customs_document_number: 'BC-REF',
                                receiving_destination: { warehouse_code: 'WH-A', warehouse_name: 'Gudang A', location_code: 'REC-A', location_name: 'Penerimaan A' },
                            },
                            purchase_order: { id: 1, po_number: 'PO-XT-01', status: rec > 0 ? 'partially_received' : 'acknowledged', supplier_name: 'PT Pemasok' },
                            shipment_summary: [{
                                purchase_order_shipment_item_id: 50 + sId,
                                purchase_order_item_id: 10,
                                item_id: 9,
                                item_name: 'Resin ABS Pilot',
                                unit_code: 'kg',
                                unit_name: 'Kilogram',
                                shipped_quantity: '30.0000',
                                received_quantity: rec.toFixed(4),
                                remaining_quantity: (30 - rec).toFixed(4),
                                has_supplier_lots: true,
                                lots: [
                                    { purchase_order_shipment_item_lot_id: 700 + sId, lot_number: 'LOT-10', shipped_quantity: '10.0000', received_quantity: rec.toFixed(4), remaining_quantity: rem.toFixed(4) },
                                    { purchase_order_shipment_item_lot_id: 800 + sId, lot_number: 'LOT-20', shipped_quantity: '20.0000', received_quantity: '0.0000', remaining_quantity: '20.0000' },
                                ],
                            }],
                            purchase_order_summary: [{
                                purchase_order_item_id: 10,
                                item_name: 'Resin ABS Pilot',
                                unit_code: 'kg',
                                unit_name: 'Kilogram',
                                ordered_quantity: '50.0000',
                                accepted_quantity: rec.toFixed(4),
                                rejected_quantity: '0.0000',
                                remaining_quantity: (50 - rec).toFixed(4),
                            }],
                            goods_receipts: xtabGrs.get(sId) || [],
                        },
                    },
                })
            }
            const postMatch = pathname.match(/^\/api\/v1\/inventory\/companies\/(\d+)\/purchase-order-shipments\/(\d+)\/goods-receipts$/)
            if (postMatch && method === 'POST') {
                const cId = Number(postMatch[1])
                const sId = Number(postMatch[2])
                const body = req.postDataJSON()
                if (delayOnceForShipment === sId) {
                    delayOnceForShipment = null
                    await new Promise((r) => setTimeout(r, 220))
                }
                const uuidKey = `${cId}:${body.client_request_id}`
                if (xtabByUuid.has(uuidKey)) {
                    const existing = xtabByUuid.get(uuidKey)
                    xtabPosts.push({ sId, body, status: 200, grId: existing.id })
                    return route.fulfill({ status: 200, json: { success: true, message: 'Replay GR', data: existing } })
                }
                const qty = Number(body.items?.[0]?.details?.[0]?.quantity_accepted || 0)
                const curRem = lotRemaining.get(`${cId}:${sId}`) ?? 10
                lotRemaining.set(`${cId}:${sId}`, Math.max(0, curRem - qty))
                const gr = {
                    id: nextXtabGrId++,
                    grn_number: `GRN-XT-${nextXtabGrId}`,
                    company_id: cId,
                    purchase_order_shipment_id: sId,
                    client_request_id: body.client_request_id,
                    status: 'completed',
                    posting_status: 'posted',
                    items: [{ id: 1, details: [{ id: 1, quantity_accepted: qty.toFixed(4) }] }],
                }
                xtabByUuid.set(uuidKey, gr)
                xtabGrs.set(sId, [...(xtabGrs.get(sId) || []), gr])
                if (inject503OnceForShipment === sId) {
                    inject503OnceForShipment = null
                    xtabPosts.push({ sId, body, status: 503, committedGrId: gr.id })
                    return route.fulfill({ status: 503, json: { message: 'Gateway timeout simulasi pasca commit' } })
                }
                xtabPosts.push({ sId, body, status: 201, grId: gr.id })
                return route.fulfill({ status: 201, json: { success: true, message: 'GR tercatat', data: gr } })
            }
            return route.fulfill({ status: 200, json: { data: [] } })
        })

        const openXtab = async (userId, cId, sId) => {
            const p = await xtabCtx.newPage()
            p.setDefaultTimeout(10000)
            p.on('pageerror', (e) => xtabErrors.push(e.message))
            await p.goto(baseUrl)
            await p.evaluate(({ uId, compId, shipId }) => {
                window.setAuthUser({
                    id: uId,
                    account_type: 'employee',
                    employee: { company_id: compId, is_active: true, company: { id: compId, name: `PT ${compId}` } },
                    roles: [],
                    all_permissions: ['goods-receipts.create', 'goods-receipts.read'],
                })
                return window.navigateTo({ name: 'user.inventory.po-goods-receipts.record', params: { companyId: compId, shipmentId: shipId } })
            }, { uId: userId, compId: cId, shipId: sId })
            await p.getByRole('heading', { name: 'Catat Penerimaan Barang PO' }).waitFor()
            return p
        }

        // Tab A commits 5 kg + gets 503
        const tabA = await openXtab(101, 10, 14)
        await tabA.locator('#acc-0-0').fill('5')
        await tabA.getByRole('button', { name: 'Simpan Goods Receipt PO' }).click()
        await tabA.getByText(/Hasil pencatatan belum pasti/i).waitFor()
        const s14First = xtabPosts.filter((p) => p.sId === 14)
        assert.equal(s14First.length, 1)
        const expectedUuid = s14First[0].body.client_request_id

        // Tab B opens independently -> sees snapshot & Coba Ulang Pencatatan with Tab A's UUID
        const tabB = await openXtab(101, 10, 14)
        await tabB.getByText(expectedUuid).waitFor()
        assert.equal(await tabB.locator('#acc-0-0').isDisabled(), true)
        assert.equal(await tabB.locator('#acc-0-0').inputValue(), '5.0000')

        // Close Tab A & Tab B, open Tab C -> snapshot survives closing origin tab!
        await tabA.close()
        await tabB.close()
        const tabC = await openXtab(101, 10, 14)
        await tabC.getByText(expectedUuid).waitFor()

        // Isolation checks: other user, other company, other shipment must NOT adopt snapshot
        const tabOtherUser = await openXtab(999, 10, 14)
        assert.equal(await tabOtherUser.getByRole('button', { name: 'Coba Ulang Pencatatan' }).count(), 0)
        await tabOtherUser.close()
        const tabOtherCompany = await openXtab(101, 20, 14)
        assert.equal(await tabOtherCompany.getByRole('button', { name: 'Coba Ulang Pencatatan' }).count(), 0)
        await tabOtherCompany.close()
        const tabOtherShipment = await openXtab(101, 10, 15)
        assert.equal(await tabOtherShipment.getByRole('button', { name: 'Coba Ulang Pencatatan' }).count(), 0)
        await tabOtherShipment.close()

        // Retry from Tab C -> identical payload & UUID -> 200 replay, still only 1 GR!
        await tabC.getByRole('button', { name: 'Coba Ulang Pencatatan' }).click()
        await tabC.getByRole('link', { name: /Buka Detail GRN-XT-/ }).waitFor()
        const s14Posts = xtabPosts.filter((p) => p.sId === 14)
        assert.equal(s14Posts.length, 2)
        assert.deepEqual(s14Posts[0].body, s14Posts[1].body)
        assert.equal(s14Posts[1].status, 200)
        assert.equal((xtabGrs.get(14) || []).length, 1)
        await tabC.close()

        // Two tabs ALREADY OPEN on shipment #15 racing submit simultaneously -> ONLY ONE POST & ONE GR!
        const race1 = await openXtab(101, 10, 15)
        const race2 = await openXtab(101, 10, 15)
        await race1.locator('#acc-0-0').fill('5')
        await race2.locator('#acc-0-0').fill('5')
        await Promise.all([
            race1.getByRole('button', { name: 'Simpan Goods Receipt PO' }).click(),
            race2.getByRole('button', { name: 'Simpan Goods Receipt PO' }).click(),
        ])
        await race1.waitForTimeout(500)
        const s15Posts = xtabPosts.filter((p) => p.sId === 15)
        assert.equal(s15Posts.length, 1, 'Simultaneous two-tab submit must produce ONLY ONE POST')
        assert.equal((xtabGrs.get(15) || []).length, 1)
        assert.equal(await race1.locator('#acc-0-0').inputValue(), '')
        assert.equal(await race2.locator('#acc-0-0').inputValue(), '')
        await race1.close()
        await race2.close()

        // Hardening A (simulated API): Tab A gets 201 for 5 kg, confirmed marker write fails, Tab B's GET summary is held ->
        // Tab B does NOT send new UUID -> storage recovers -> retry original UUID returns 200 SAME GR (1 GR total)!
        const mkTabA = await openXtab(101, 10, 16)
        const mkTabB = await openXtab(101, 10, 16)
        await mkTabA.locator('#acc-0-0').fill('5')
        await mkTabB.locator('#acc-0-0').fill('5')
        await mkTabA.evaluate(() => {
            window.__origSet = Storage.prototype.setItem
            window.__failMarker = true
            Storage.prototype.setItem = function (k, v) {
                if (window.__failMarker && String(k).includes('inventory.poGrAction.confirmed.v1')) {
                    throw new DOMException('Simulated marker quota error', 'QuotaExceededError')
                }
                return window.__origSet.call(this, k, v)
            }
        })
        const mkResolvers = []
        let holdMkB = true
        await mkTabB.route('**/receipt-summary', async (route) => {
            if (holdMkB) await new Promise((r) => mkResolvers.push(r))
            return route.fallback()
        })
        await mkTabA.getByRole('button', { name: 'Simpan Goods Receipt PO' }).click()
        await mkTabA.getByText(/penanda konfirmasi/i).waitFor()
        await mkTabB.waitForTimeout(150)
        assert.equal(await mkTabB.getByRole('button', { name: 'Simpan Goods Receipt PO' }).count(), 0)
        assert.equal(xtabPosts.filter((p) => p.sId === 16).length, 1)

        await mkTabA.evaluate(() => {
            window.__failMarker = false
            Storage.prototype.setItem = window.__origSet
        })
        await mkTabA.getByRole('button', { name: 'Coba Ulang Pencatatan' }).click()
        await mkTabA.getByRole('link', { name: /Buka Detail GRN-XT-/ }).waitFor()
        // Tab B MUST stay locked while its post-confirmation GET summary is still held
        await mkTabB.waitForTimeout(100)
        assert.equal(await mkTabB.getByRole('button', { name: 'Simpan Goods Receipt PO' }).count(), 0)
        holdMkB = false
        while (mkResolvers.length) mkResolvers.shift()()
        await mkTabB.waitForFunction(() => document.querySelector('#acc-0-0')?.value === '')
        const s16Posts = xtabPosts.filter((p) => p.sId === 16)
        assert.equal(s16Posts.length, 2)
        assert.equal(s16Posts[1].status, 200)
        assert.deepEqual(s16Posts[0].body, s16Posts[1].body)
        assert.equal((xtabGrs.get(16) || []).length, 1)
        await mkTabA.close()
        await mkTabB.close()

        // Hardening B (simulated API): Web Locks unavailable on two tabs -> ZERO POST & clear message
        const openNoLocksTab = async (sId) => {
            const p = await xtabCtx.newPage()
            p.setDefaultTimeout(10000)
            p.on('pageerror', (e) => xtabErrors.push(e.message))
            await p.addInitScript(() => {
                Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
            })
            await p.goto(baseUrl)
            await p.evaluate((shipId) => {
                window.setAuthUser({
                    id: 101,
                    account_type: 'employee',
                    employee: { company_id: 10, is_active: true, company: { id: 10, name: 'PT 10' } },
                    roles: [],
                    all_permissions: ['goods-receipts.create', 'goods-receipts.read'],
                })
                return window.navigateTo({ name: 'user.inventory.po-goods-receipts.record', params: { companyId: 10, shipmentId: shipId } })
            }, sId)
            await p.getByRole('heading', { name: 'Catat Penerimaan Barang PO' }).waitFor()
            return p
        }
        const nl1 = await openNoLocksTab(17)
        const nl2 = await openNoLocksTab(17)
        await nl1.getByText(/Web Locks/i).first().waitFor()
        await nl1.locator('#acc-0-0').fill('5')
        await nl2.locator('#acc-0-0').fill('5')
        await Promise.all([
            nl1.getByRole('button', { name: 'Simpan Goods Receipt PO' }).click({ force: true }),
            nl2.getByRole('button', { name: 'Simpan Goods Receipt PO' }).click({ force: true }),
        ])
        await nl1.waitForTimeout(150)
        assert.equal(xtabPosts.filter((p) => p.sId === 17).length, 0, 'Web Locks unavailable must produce 0 POST')
        await nl1.close()
        await nl2.close()

        // Hardening C (simulated API): Storage probe passes, snapshot getItem throws -> 0 POST & snapshot intact
        const reTab = await openXtab(101, 10, 18)
        const reKey = 'inventory.poGrAction.pending.v1:create_po_gr:u101:c10:r18'
        await reTab.evaluate((k) => {
            localStorage.setItem(k, JSON.stringify({
                kind: 'create_po_gr',
                userId: 101,
                companyId: 10,
                resourceId: 18,
                savedAt: new Date().toISOString(),
                payload: {
                    client_request_id: '88888888-8888-4888-8888-888888888888',
                    receipt_date: '2026-11-27',
                    items: [{ purchase_order_shipment_item_id: 68, details: [{ purchase_order_shipment_item_lot_id: 718, quantity_accepted: '5.0000', quantity_rejected: '0.0000' }] }],
                },
            }))
            window.__origGet = Storage.prototype.getItem
            Storage.prototype.getItem = function (key) {
                if (key === k) throw new DOMException('Simulated read fail', 'SecurityError')
                return window.__origGet.call(this, key)
            }
        }, reKey)
        await reTab.locator('#acc-0-0').fill('5')
        await reTab.getByRole('button', { name: 'Simpan Goods Receipt PO' }).click()
        await reTab.locator('[role="alert"]').first().waitFor()
        assert.equal(xtabPosts.filter((p) => p.sId === 18).length, 0)
        const intactUuid = await reTab.evaluate((k) => {
            Storage.prototype.getItem = window.__origGet
            return JSON.parse(localStorage.getItem(k)).payload.client_request_id
        }, reKey)
        assert.equal(intactUuid, '88888888-8888-4888-8888-888888888888')
        await reTab.close()

        // Hardening D (P1 legacy migration race): Tab A has legacy sessionStorage UUID, localStorage has Tab B's active UUID + payload ->
        // Tab A read-only load & retry MUST keep Tab B's active UUID & full payload intact!
        const p1LegKey = 'inventory.poGrAction.pending.v1:create_po_gr:u101:c10:r19'
        const p1LegacyUuid = '11111111-1919-4111-8111-111111111111'
        const p1TabBUuid = '22222222-1919-4222-8222-222222222222'
        const p1TabA = await openXtab(101, 10, 19)
        await p1TabA.evaluate(({ k, legUuid, bUuid }) => {
            sessionStorage.setItem(k, JSON.stringify({
                kind: 'create_po_gr',
                userId: 101,
                companyId: 10,
                resourceId: 19,
                savedAt: new Date().toISOString(),
                payload: {
                    client_request_id: legUuid,
                    receipt_date: '2026-11-27',
                    notes: 'Legacy A',
                    items: [{ purchase_order_shipment_item_id: 69, details: [{ purchase_order_shipment_item_lot_id: 719, quantity_accepted: '5.0000', quantity_rejected: '0.0000' }] }],
                },
            }))
            localStorage.setItem(k, JSON.stringify({
                kind: 'create_po_gr',
                userId: 101,
                companyId: 10,
                resourceId: 19,
                savedAt: new Date().toISOString(),
                payload: {
                    client_request_id: bUuid,
                    receipt_date: '2026-11-27',
                    notes: 'Tab B aktif',
                    items: [{ purchase_order_shipment_item_id: 69, details: [{ purchase_order_shipment_item_lot_id: 719, quantity_accepted: '6.0000', quantity_rejected: '0.0000' }] }],
                },
            }))
        }, { k: p1LegKey, legUuid: p1LegacyUuid, bUuid: p1TabBUuid })
        await p1TabA.evaluate(() => window.navigateTo({ name: 'user.dashboard' }))
        await p1TabA.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.record', params: { companyId: 10, shipmentId: 19 } }))
        await p1TabA.getByText(p1TabBUuid).waitFor()
        assert.equal(await p1TabA.locator('#acc-0-0').inputValue(), '6.0000')
        await p1TabA.getByRole('button', { name: 'Coba Ulang Pencatatan' }).click()
        await p1TabA.getByRole('link', { name: /Buka Detail GRN-XT-/ }).waitFor()
        const s19Posts = xtabPosts.filter((p) => p.sId === 19)
        assert.equal(s19Posts.length, 1)
        assert.equal(s19Posts[0].body.client_request_id, p1TabBUuid)
        assert.equal(s19Posts[0].body.notes, 'Tab B aktif')
        await p1TabA.close()

        // Hardening E (P2 confirmed legacy non-resurrection): Tab A has legacy sessionStorage copy, Tab B replays 200 ->
        // Tab A cleans confirmed legacy without resurrecting to localStorage -> Tab C sees 0 retry & can submit follow-up 5 kg with NEW UUID!
        const p2Key = 'inventory.poGrAction.pending.v1:create_po_gr:u101:c10:r20'
        const p2Uuid = '44444444-2020-4444-8444-444444444444'
        // Pre-commit GR on shipment #20 with p2Uuid so replay returns 200
        const preGr20 = {
            id: nextXtabGrId++,
            grn_number: `GRN-XT-${nextXtabGrId}`,
            company_id: 10,
            purchase_order_shipment_id: 20,
            client_request_id: p2Uuid,
            status: 'completed',
            posting_status: 'posted',
            items: [{ id: 1, details: [{ id: 1, quantity_accepted: '5.0000' }] }],
        }
        xtabByUuid.set(`10:${p2Uuid}`, preGr20)
        xtabGrs.set(20, [preGr20])
        lotRemaining.set('10:20', 5)

        const p2TabA = await openXtab(101, 10, 20)
        await p2TabA.evaluate(({ k, uuid }) => {
            const snap = JSON.stringify({
                kind: 'create_po_gr',
                userId: 101,
                companyId: 10,
                resourceId: 20,
                savedAt: new Date().toISOString(),
                payload: {
                    client_request_id: uuid,
                    receipt_date: '2026-11-27',
                    items: [{ purchase_order_shipment_item_id: 70, details: [{ purchase_order_shipment_item_lot_id: 720, quantity_accepted: '5.0000', quantity_rejected: '0.0000' }] }],
                },
            })
            sessionStorage.setItem(k, snap)
            localStorage.setItem(k, snap)
        }, { k: p2Key, uuid: p2Uuid })
        await p2TabA.evaluate(() => window.navigateTo({ name: 'user.dashboard' }))
        await p2TabA.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.record', params: { companyId: 10, shipmentId: 20 } }))
        await p2TabA.getByText(p2Uuid).waitFor()

        const p2TabB = await openXtab(101, 10, 20)
        await p2TabB.getByRole('button', { name: 'Coba Ulang Pencatatan' }).click()
        await p2TabB.getByRole('link', { name: /Buka Detail GRN-XT-/ }).waitFor()
        await p2TabA.waitForFunction((k) => localStorage.getItem(k) === null && sessionStorage.getItem(k) === null, p2Key)

        const p2TabC = await openXtab(101, 10, 20)
        assert.equal(await p2TabC.getByRole('button', { name: 'Coba Ulang Pencatatan' }).count(), 0)
        assert.equal(await p2TabC.evaluate((k) => localStorage.getItem(k), p2Key), null)
        await p2TabC.locator('#acc-0-0').fill('5')
        await p2TabC.getByRole('button', { name: 'Simpan Goods Receipt PO' }).click()
        await p2TabC.getByRole('link', { name: /Buka Detail GRN-XT-/ }).waitFor()
        const s20Posts = xtabPosts.filter((p) => p.sId === 20)
        assert.equal(s20Posts.length, 2)
        assert.equal(s20Posts[0].status, 200)
        assert.equal(s20Posts[0].grId, preGr20.id)
        assert.equal(s20Posts[1].status, 201)
        assert.notEqual(s20Posts[1].body.client_request_id, p2Uuid)
        await p2TabA.close()
        await p2TabB.close()
        await p2TabC.close()

        // Hardening F (P1 eager legacy migration before retry click):
        // Tab A has an unconfirmed legacy snapshot only in sessionStorage and its summary GET is held.
        // Migration must finish before the GET starts, so Tab B can open while Tab A is still loading.
        // Tab B immediately adopts original UUID & 5 kg payload (0 new UUID POST) and retries 200 SAME GR!
        const fKey = 'inventory.poGrAction.pending.v1:create_po_gr:u101:c10:r21'
        const fUuid = 'f1f1f1f1-2121-4f1f-8f1f-f1f1f1f1f1f1'
        const preGr21 = {
            id: nextXtabGrId++,
            grn_number: `GRN-XT-${nextXtabGrId}`,
            company_id: 10,
            purchase_order_shipment_id: 21,
            client_request_id: fUuid,
            status: 'completed',
            posting_status: 'posted',
            items: [{ id: 1, details: [{ id: 1, quantity_accepted: '5.0000' }] }],
        }
        xtabByUuid.set(`10:${fUuid}`, preGr21)
        xtabGrs.set(21, [preGr21])
        lotRemaining.set('10:21', 5)

        const fTabA = await openXtab(101, 10, 21)
        await fTabA.evaluate(({ k, uuid }) => {
            localStorage.removeItem(k)
            sessionStorage.setItem(k, JSON.stringify({
                kind: 'create_po_gr',
                userId: 101,
                companyId: 10,
                resourceId: 21,
                savedAt: new Date().toISOString(),
                payload: {
                    client_request_id: uuid,
                    receipt_date: '2026-11-27',
                    items: [{ purchase_order_shipment_item_id: 71, details: [{ purchase_order_shipment_item_lot_id: 721, quantity_accepted: '5.0000', quantity_rejected: '0.0000' }] }],
                },
            }))
        }, { k: fKey, uuid: fUuid })
        await fTabA.evaluate(() => window.navigateTo({ name: 'user.dashboard' }))
        let finishFGet
        const holdFGet = new Promise((resolve) => { finishFGet = resolve })
        let startFGet
        const fGetStarted = new Promise((resolve) => { startFGet = resolve })
        await fTabA.route('**/receipt-summary', async (route) => {
            startFGet()
            await holdFGet
            return route.fallback()
        })
        await fTabA.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.record', params: { companyId: 10, shipmentId: 21 } }))
        try {
            await fGetStarted
            assert.equal(await fTabA.evaluate((k) => JSON.parse(localStorage.getItem(k))?.payload.client_request_id, fKey), fUuid)
            assert.equal(xtabPosts.filter((p) => p.sId === 21).length, 0)

            const fTabB = await openXtab(101, 10, 21)
            await fTabB.getByRole('button', { name: 'Coba Ulang Pencatatan' }).waitFor()
            await fTabB.getByText(fUuid).waitFor()
            assert.equal(await fTabB.getByRole('button', { name: 'Simpan Goods Receipt PO' }).count(), 0)
            assert.equal(await fTabB.locator('#acc-0-0').inputValue(), '5.0000')
            await fTabB.getByRole('button', { name: 'Coba Ulang Pencatatan' }).click()
            await fTabB.getByRole('link', { name: /Buka Detail GRN-XT-/ }).waitFor()
            const s21Posts = xtabPosts.filter((p) => p.sId === 21)
            assert.equal(s21Posts.length, 1)
            assert.equal(s21Posts[0].status, 200)
            assert.equal(s21Posts[0].grId, preGr21.id)
            assert.equal(s21Posts[0].body.client_request_id, fUuid)
            assert.equal((xtabGrs.get(21) || []).length, 1)
            assert.equal(lotRemaining.get('10:21'), 5)
            await fTabB.close()
        } finally {
            finishFGet()
        }
        await fTabA.locator('#acc-0-0').waitFor()
        assert.equal(await fTabA.getByRole('button', { name: 'Coba Ulang Pencatatan' }).count(), 0)
        await fTabA.close()

        // Hardening G (P2 multi-UUID non-resurrection):
        // Tab A holds legacy uuidA in sessionStorage while parked on /dashboard ->
        // Tab B replays uuidA (200) AND submits follow-up 5 kg with uuidB (201) ->
        // Tab A returns to shipment -> uuidA is cleaned from sessionStorage & NEVER resurrected to localStorage (0 retry, 0 extra POST)!
        const gKey = 'inventory.poGrAction.pending.v1:create_po_gr:u101:c10:r22'
        const gUuidA = 'a2a2a2a2-2222-4a2a-8a2a-a2a2a2a2a2a2'
        const preGr22 = {
            id: nextXtabGrId++,
            grn_number: `GRN-XT-${nextXtabGrId}`,
            company_id: 10,
            purchase_order_shipment_id: 22,
            client_request_id: gUuidA,
            status: 'completed',
            posting_status: 'posted',
            items: [{ id: 1, details: [{ id: 1, quantity_accepted: '5.0000' }] }],
        }
        xtabByUuid.set(`10:${gUuidA}`, preGr22)
        xtabGrs.set(22, [preGr22])
        lotRemaining.set('10:22', 5)

        const gTabA = await openXtab(101, 10, 22)
        await gTabA.evaluate(({ k, uuid }) => {
            const snap = JSON.stringify({
                kind: 'create_po_gr',
                userId: 101,
                companyId: 10,
                resourceId: 22,
                savedAt: new Date().toISOString(),
                payload: {
                    client_request_id: uuid,
                    receipt_date: '2026-11-27',
                    items: [{ purchase_order_shipment_item_id: 72, details: [{ purchase_order_shipment_item_lot_id: 722, quantity_accepted: '5.0000', quantity_rejected: '0.0000' }] }],
                },
            })
            sessionStorage.setItem(k, snap)
            localStorage.setItem(k, snap)
        }, { k: gKey, uuid: gUuidA })
        await gTabA.evaluate(() => window.navigateTo({ name: 'user.dashboard' }))

        const gTabB = await openXtab(101, 10, 22)
        await gTabB.getByRole('button', { name: 'Coba Ulang Pencatatan' }).click()
        await gTabB.getByRole('link', { name: /Buka Detail GRN-XT-/ }).waitFor()
        await gTabB.locator('#acc-0-0').fill('5')
        await gTabB.getByRole('button', { name: 'Simpan Goods Receipt PO' }).click()
        await gTabB.waitForFunction(() => document.querySelector('#acc-0-0') === null || document.querySelector('#acc-0-0').value === '')
        await gTabB.getByRole('link', { name: /Buka Detail GRN-XT-/ }).waitFor()
        const s22PostsBeforeReturn = xtabPosts.filter((p) => p.sId === 22).length
        assert.equal(s22PostsBeforeReturn, 2)

        // Tab A returns to shipment #22 after UUID B confirmed -> MUST clean legacy uuidA & NEVER resurrect!
        await gTabA.evaluate(() => window.navigateTo({ name: 'user.inventory.po-goods-receipts.record', params: { companyId: 10, shipmentId: 22 } }))
        await gTabA.getByRole('heading', { name: 'Catat Penerimaan Barang PO' }).waitFor()
        await gTabA.waitForFunction((k) => sessionStorage.getItem(k) === null && localStorage.getItem(k) === null, gKey)
        assert.equal(await gTabA.getByRole('button', { name: 'Coba Ulang Pencatatan' }).count(), 0)
        assert.equal(xtabPosts.filter((p) => p.sId === 22).length, 2, 'Tab A return must send 0 extra POST')
        await gTabA.close()
        await gTabB.close()

        assert.deepEqual(xtabErrors, [])
        await xtabCtx.close()
        console.log(`PASS XTAB [${viewport.name} ${viewport.width}x${viewport.height}]`)
    }
} finally {
    if (browser) await browser.close()
    await server.close()
}
