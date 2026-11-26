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
        { path: '/inventory/goods-receipts', name: 'user.inventory.goods-receipts', component: GoodsReceiptListView },
        { path: '/inventory/goods-receipts/:id', name: 'user.inventory.goods-receipts.detail', component: placeholder('Direct GR Detail') },
        { path: '/inventory/stock', name: 'user.inventory.stock', component: placeholder('Stock Workspace') },
        { path: '/inventory/companies/:companyId/shipments/:shipmentId/record-receipt', name: 'user.inventory.po-goods-receipts.record', component: PoGoodsReceiptCreateView },
        { path: '/inventory/companies/:companyId/goods-receipts/:receiptId', name: 'user.inventory.po-goods-receipts.detail', component: PoGoodsReceiptDetailView },
        { path: '/inventory/exim/customs-queue', name: 'user.inventory.exim.customs-queue', component: EximCustomsQueueView },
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

        // 1. Warehouse (create + read) opens PO Detail -> Pengiriman -> clicks "Catat Penerimaan PO"
        await page.evaluate(() => {
            window.setAuthUser({
                id: 101,
                account_type: 'employee',
                employee: { company_id: 10, company: { id: 10, name: 'PT Pilot A' } },
                roles: [],
                all_permissions: ['goods-receipts.create', 'goods-receipts.read'],
            })
            return window.navigateTo({ name: 'user.purchasing.orders.detail', params: { id: 1 }, query: { tab: 'delivery' } })
        })

        const recordLink = page.getByRole('link', { name: 'Catat Penerimaan PO' })
        await recordLink.waitFor({ timeout: 10000 })
        await recordLink.click()

        await page.getByRole('heading', { name: 'Catat Penerimaan Barang PO' }).waitFor()
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${viewport.name}: create GR overflow`)

        // Fill LOT-10 (10 accepted, 0 rejected) and LOT-18 (18 accepted, 2 rejected + reason)
        await page.locator('#acc-0-0').fill('10')
        await page.locator('#acc-0-1').fill('18')
        await page.locator('#rej-0-1').fill('2')
        await page.locator('#reason-0-1').fill('Kemasan basah')

        // First submit hits simulated 503 -> recovery banner appears -> retry sends IDENTICAL UUID!
        await page.getByRole('button', { name: 'Simpan Goods Receipt PO' }).click()
        await page.getByText('Hasil Pencatatan GR Belum Pasti').waitFor()
        await page.getByRole('button', { name: 'Coba Ulang Pencatatan' }).click()
        await page.getByRole('link', { name: /Buka Detail GRN-2026-0091/ }).waitFor()
        const uuids = backend.getCapturedGrUuids()
        assert.equal(uuids.length, 2, 'Expected 2 POST attempts for retry')
        assert.equal(uuids[0], uuids[1], 'Retry MUST reuse identical client_request_id')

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

        // 5. Direct Purchase & BAST regression check on GoodsReceiptListView
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.goods-receipts' }))
        await page.locator('text=GRN-DP-0501 >> visible=true').first().waitFor()
        await page.getByRole('button', { name: 'Serah Terima Borongan (BAST)' }).waitFor()
        await page.getByRole('button', { name: 'Catat Penerimaan Barang Baru' }).waitFor()
        await page.getByRole('link', { name: 'Antrean BC Exim' }).waitFor()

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
    }
} finally {
    if (browser) await browser.close()
    await server.close()
}
