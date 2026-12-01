// Real Vue components (Sprint 6 Fase 5) with stateful simulated API routes matching Laravel Sprint 6 Fase 2-4 contracts.
// Uses Playwright BrowserContext routing so multiple tabs share real localStorage, BroadcastChannel, storage events, and Web Locks.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const harness = `
import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createMemoryHistory, RouterView } from 'vue-router'
import InventoryHomeView from '/src/views/inventory/InventoryHomeView.vue'
import GoodsReceiptListView from '/src/views/inventory/GoodsReceiptListView.vue'
import PoGoodsReceiptDetailView from '/src/views/inventory/PoGoodsReceiptDetailView.vue'
import InventoryStockView from '/src/views/inventory/InventoryStockView.vue'
import PurchaseOrderDetailView from '/src/views/purchasing/PurchaseOrderDetailView.vue'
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
        { path: '/inventory/stock', name: 'user.inventory.stock', component: InventoryStockView },
        { path: '/inventory/stock/opening-balances/create', name: 'user.inventory.stock.opening-balances.create', component: placeholder('Opening Balance') },
        { path: '/inventory/stock/transfers/create', name: 'user.inventory.stock.transfers.create', component: placeholder('Stock Transfer') },
        { path: '/inventory/exim/customs-queue', name: 'user.inventory.exim.customs-queue', component: placeholder('Exim Queue') },
        { path: '/inventory/qc/queue', name: 'user.inventory.qc.queue', component: placeholder('QC Queue') },
        { path: '/inventory/companies/:companyId/shipments/:shipmentId/record-receipt', name: 'user.inventory.po-goods-receipts.record', component: placeholder('Create GR') },
        { path: '/inventory/companies/:companyId/goods-receipts/:receiptId', name: 'user.inventory.po-goods-receipts.detail', component: PoGoodsReceiptDetailView },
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

function toScaled(val) {
    const str = String(val ?? '0').trim()
    const [whole = '0', frac = ''] = str.split('.')
    return BigInt(whole) * 10000n + BigInt(frac.padEnd(4, '0').slice(0, 4))
}

function fromScaled(bi) {
    const neg = bi < 0n
    const abs = neg ? -bi : bi
    const whole = abs / 10000n
    const frac = String(abs % 10000n).padStart(4, '0')
    return `${neg ? '-' : ''}${whole}.${frac}`
}

function makeStatefulBackend() {
    const companyId = 10
    const whId = 5
    const locRec = { id: 11, code: 'RCV-01', name: 'Receiving Bay 1', type: 'receiving', is_active: true }
    const locQc = { id: 21, code: 'QC-01', name: 'Lab QC 1', type: 'quality_control', is_active: true }
    const locRaw = { id: 31, code: 'BB-01', name: 'Gudang Bahan Baku', type: 'raw_material', is_active: true }
    const locQuar1 = { id: 55, code: 'KAR-01', name: 'Karantina Utama', type: 'quarantine', is_active: true }
    const locQuar2 = { id: 56, code: 'KAR-02', name: 'Karantina Sekunder', type: 'quarantine', is_active: true }

    // 28 kg accepted -> 25 kg putaway (BB-01 available) -> 3 kg Karantina (KAR-01)
    let gr101AvailableRaw = toScaled('25.0000')
    const gr101Accepted = toScaled('28.0000')
    const gr101QuarantineInitial = toScaled('3.0000')

    // Per QC result line state for GR #101 and GR #102 (pagination + shared allocation + multi-location)
    const candidateLines = [
        // GR 101: 1 candidate line (3.0000 kg failed -> KAR-01)
        {
            id: 501,
            goods_receipt_qc_result_line_id: 501,
            goods_receipt_qc_result_id: 51,
            goods_receipt_qc_transfer_line_id: 41,
            goods_receipt_qc_transfer_id: 31,
            goods_receipt_id: 101,
            grn_number: 'GRN-2026-0101',
            purchase_order_id: 1,
            purchase_order_item_id: 71,
            po_number: 'PO-2026-S6-01',
            supplier_id: 3,
            supplier_code: 'SUP-01',
            supplier_name: 'PT Pemasok S6',
            goods_receipt_item_id: 1001,
            goods_receipt_item_detail_id: 3001,
            quarantine_allocation_key: '3001:55',
            item_id: 901,
            item_code: 'SKU-ABS-01',
            item_name: 'Resin ABS',
            item_description: 'Resin ABS Grade A',
            allows_fraction: true,
            unit_id: 1,
            unit_code: 'kg',
            unit_name: 'Kilogram',
            lot_number: 'LOT-28KG',
            warehouse_id: whId,
            quarantine_location_id: 55,
            quarantine_location_code: locQuar1.code,
            quarantine_location_name: locQuar1.name,
            quarantine_location: { ...locQuar1 },
            failure_reason: 'Kadar air di atas ambang QC',
            inspected_at: '2026-12-01T08:00:00Z',
            customs_status: 'assigned',
            customs_document_number: 'BC-S6-001',
            quantity_failed: '3.0000',
            quantity_quarantine_held: '3.0000',
            quantity_supplier_returned: '0.0000',
            quantity_remaining_fail: '3.0000',
            quantity_returnable: '3.0000',
        },
        // GR 102: 3 candidates across 2 Quarantine locations + 2 lines sharing allocation 3002:55 (max held 5 kg, each failed 4 kg)
        {
            id: 601,
            goods_receipt_qc_result_line_id: 601,
            goods_receipt_qc_result_id: 61,
            goods_receipt_qc_transfer_line_id: 51,
            goods_receipt_qc_transfer_id: 41,
            goods_receipt_id: 102,
            grn_number: 'GRN-2026-0102',
            purchase_order_id: 2,
            purchase_order_item_id: 81,
            po_number: 'PO-2026-S6-02',
            supplier_id: 3,
            supplier_code: 'SUP-01',
            supplier_name: 'PT Pemasok S6',
            goods_receipt_item_id: 1002,
            goods_receipt_item_detail_id: 3002,
            quarantine_allocation_key: '3002:55',
            item_id: 902,
            item_code: 'SKU-HDPE-02',
            item_name: 'HDPE Pellet',
            item_description: 'HDPE Pellet Batch B',
            allows_fraction: true,
            unit_id: 1,
            unit_code: 'kg',
            unit_name: 'Kilogram',
            lot_number: 'LOT-SHARED-1',
            warehouse_id: whId,
            quarantine_location_id: 55,
            quarantine_location_code: locQuar1.code,
            quarantine_location_name: locQuar1.name,
            quarantine_location: { ...locQuar1 },
            failure_reason: 'Warna tidak merata (QC #61)',
            inspected_at: '2026-12-01T08:15:00Z',
            customs_status: 'pending',
            customs_document_number: null,
            quantity_failed: '4.0000',
            quantity_quarantine_held: '5.0000',
            quantity_supplier_returned: '0.0000',
            quantity_remaining_fail: '4.0000',
            quantity_returnable: '4.0000',
        },
        {
            id: 602,
            goods_receipt_qc_result_line_id: 602,
            goods_receipt_qc_result_id: 62,
            goods_receipt_qc_transfer_line_id: 52,
            goods_receipt_qc_transfer_id: 41,
            goods_receipt_id: 102,
            grn_number: 'GRN-2026-0102',
            purchase_order_id: 2,
            purchase_order_item_id: 81,
            po_number: 'PO-2026-S6-02',
            supplier_id: 3,
            supplier_code: 'SUP-01',
            supplier_name: 'PT Pemasok S6',
            goods_receipt_item_id: 1002,
            goods_receipt_item_detail_id: 3002,
            quarantine_allocation_key: '3002:55',
            item_id: 902,
            item_code: 'SKU-HDPE-02',
            item_name: 'HDPE Pellet',
            item_description: 'HDPE Pellet Batch B',
            allows_fraction: true,
            unit_id: 1,
            unit_code: 'kg',
            unit_name: 'Kilogram',
            lot_number: 'LOT-SHARED-1',
            warehouse_id: whId,
            quarantine_location_id: 55,
            quarantine_location_code: locQuar1.code,
            quarantine_location_name: locQuar1.name,
            quarantine_location: { ...locQuar1 },
            failure_reason: 'Kontaminasi ringan (QC #62)',
            inspected_at: '2026-12-01T08:30:00Z',
            customs_status: 'pending',
            customs_document_number: null,
            quantity_failed: '4.0000',
            quantity_quarantine_held: '5.0000',
            quantity_supplier_returned: '0.0000',
            quantity_remaining_fail: '4.0000',
            quantity_returnable: '4.0000',
        },
        {
            id: 603,
            goods_receipt_qc_result_line_id: 603,
            goods_receipt_qc_result_id: 63,
            goods_receipt_qc_transfer_line_id: 53,
            goods_receipt_qc_transfer_id: 42,
            goods_receipt_id: 102,
            grn_number: 'GRN-2026-0102',
            purchase_order_id: 2,
            purchase_order_item_id: 82,
            po_number: 'PO-2026-S6-02',
            supplier_id: 3,
            supplier_code: 'SUP-01',
            supplier_name: 'PT Pemasok S6',
            goods_receipt_item_id: 1003,
            goods_receipt_item_detail_id: 3003,
            quarantine_allocation_key: '3003:56',
            item_id: 903,
            item_code: 'SKU-PACK-03',
            item_name: 'Carton Box (Integer)',
            item_description: 'Carton Box',
            allows_fraction: false,
            unit_id: 2,
            unit_code: 'pcs',
            unit_name: 'Pieces',
            lot_number: 'LOT-KAR2',
            warehouse_id: whId,
            quarantine_location_id: 56,
            quarantine_location_code: locQuar2.code,
            quarantine_location_name: locQuar2.name,
            quarantine_location: { ...locQuar2 },
            failure_reason: 'Sobek sudut',
            inspected_at: '2026-12-01T08:45:00Z',
            customs_status: 'pending',
            customs_document_number: null,
            quantity_failed: '6.0000',
            quantity_quarantine_held: '6.0000',
            quantity_supplier_returned: '0.0000',
            quantity_remaining_fail: '6.0000',
            quantity_returnable: '6.0000',
        },
        // GR 103: QC Result #52 (LOT-P2-A) has 3 returns (2 reversed, 1 active RET-2026-0901) & QC Result #53 (LOT-P2-B) has 0 returns
        {
            id: 701,
            goods_receipt_qc_result_line_id: 701,
            goods_receipt_qc_result_id: 52,
            goods_receipt_qc_transfer_line_id: 61,
            goods_receipt_qc_transfer_id: 51,
            goods_receipt_id: 103,
            grn_number: 'GRN-2026-0103',
            purchase_order_id: 3,
            purchase_order_item_id: 91,
            po_number: 'PO-2026-S6-03',
            supplier_id: 3,
            supplier_code: 'SUP-01',
            supplier_name: 'PT Pemasok S6',
            goods_receipt_item_id: 1004,
            goods_receipt_item_detail_id: 3004,
            quarantine_allocation_key: '3004:55',
            item_id: 901,
            item_code: 'SKU-ABS-01',
            item_name: 'Resin ABS (P2 Lot A)',
            item_description: 'Resin ABS P2 Lot A',
            allows_fraction: true,
            unit_id: 1,
            unit_code: 'kg',
            unit_name: 'Kilogram',
            lot_number: 'LOT-P2-A',
            warehouse_id: whId,
            quarantine_location_id: 55,
            quarantine_location_code: locQuar1.code,
            quarantine_location_name: locQuar1.name,
            quarantine_location: { ...locQuar1 },
            failure_reason: 'Cacat QC #52',
            inspected_at: '2026-12-01T08:00:00Z',
            customs_status: 'assigned',
            customs_document_number: 'BC-S6-901',
            quantity_failed: '5.0000',
            quantity_quarantine_held: '5.0000',
            quantity_supplier_returned: '1.0000',
            quantity_remaining_fail: '4.0000',
            quantity_returnable: '4.0000',
        },
        // GR 104: Dedicated P1 cross-tab draft/stale-event/held-GET fixture (10.0000 kg returnable)
        {
            id: 702,
            goods_receipt_qc_result_line_id: 702,
            goods_receipt_qc_result_id: 54,
            goods_receipt_qc_transfer_line_id: 62,
            goods_receipt_qc_transfer_id: 52,
            goods_receipt_id: 104,
            grn_number: 'GRN-2026-0104',
            purchase_order_id: 4,
            purchase_order_item_id: 92,
            po_number: 'PO-2026-S6-04',
            supplier_id: 3,
            supplier_code: 'SUP-01',
            supplier_name: 'PT Pemasok S6',
            goods_receipt_item_id: 1005,
            goods_receipt_item_detail_id: 3005,
            quarantine_allocation_key: '3005:55',
            item_id: 901,
            item_code: 'SKU-ABS-01',
            item_name: 'Resin ABS (P1 Cross-Tab)',
            item_description: 'Resin ABS P1 Cross-Tab',
            allows_fraction: true,
            unit_id: 1,
            unit_code: 'kg',
            unit_name: 'Kilogram',
            lot_number: 'LOT-P1-XTAB',
            warehouse_id: whId,
            quarantine_location_id: 55,
            quarantine_location_code: locQuar1.code,
            quarantine_location_name: locQuar1.name,
            quarantine_location: { ...locQuar1 },
            failure_reason: 'Cacat QC #54',
            inspected_at: '2026-12-01T08:00:00Z',
            customs_status: 'assigned',
            customs_document_number: 'BC-S6-902',
            quantity_failed: '10.0000',
            quantity_quarantine_held: '10.0000',
            quantity_supplier_returned: '0.0000',
            quantity_remaining_fail: '10.0000',
            quantity_returnable: '10.0000',
        },
    ]

    let supplierReturns = [
        {
            id: 903,
            company_id: companyId,
            return_number: 'RET-2026-0903',
            goods_receipt_id: 103,
            grn_number: 'GRN-2026-0103',
            goods_receipt_status: 'completed',
            purchase_order_id: 3,
            po_number: 'PO-2026-S6-03',
            supplier_id: 3,
            supplier_code: 'SUP-01',
            supplier_name: 'PT Pemasok S6',
            supplier_snapshot: { id: 3, code: 'SUP-01', name: 'PT Pemasok S6' },
            warehouse_id: whId,
            quarantine_location_id: 55,
            quarantine_location: { ...locQuar1 },
            location_snapshot: { ...locQuar1 },
            status: 'reversed',
            client_request_id: '90300000-0000-4000-8000-000000000903',
            reason: 'Retur ke-3 (sudah dibalikkan)',
            dispatch_reference: 'SJ-903',
            total_quantity: '1.0000',
            posted_by: 8,
            posted_by_user: { id: 8, name: 'Staf Karantina' },
            posted_at: '2026-12-01T08:30:00Z',
            stock_posting_id: 793,
            reversed_at: '2026-12-01T08:35:00Z',
            reversed_by: 8,
            reversed_by_user: { id: 8, name: 'Staf Karantina' },
            reversal_reason: 'Koreksi #3',
            reversal_client_request_id: '90310000-0000-4000-8000-000000000903',
            reversal_stock_posting_id: 794,
            lines: [{
                id: 9031,
                goods_receipt_supplier_return_id: 903,
                goods_receipt_qc_result_line_id: 701,
                goods_receipt_qc_result_id: 52,
                goods_receipt_item_id: 1004,
                goods_receipt_item_detail_id: 3004,
                item_id: 901,
                item_code: 'SKU-ABS-01',
                item_name: 'Resin ABS (P2 Lot A)',
                unit_id: 1,
                unit_code: 'kg',
                lot_number: 'LOT-P2-A',
                quantity: '1.0000',
            }],
        },
        {
            id: 902,
            company_id: companyId,
            return_number: 'RET-2026-0902',
            goods_receipt_id: 103,
            grn_number: 'GRN-2026-0103',
            goods_receipt_status: 'completed',
            purchase_order_id: 3,
            po_number: 'PO-2026-S6-03',
            supplier_id: 3,
            supplier_code: 'SUP-01',
            supplier_name: 'PT Pemasok S6',
            supplier_snapshot: { id: 3, code: 'SUP-01', name: 'PT Pemasok S6' },
            warehouse_id: whId,
            quarantine_location_id: 55,
            quarantine_location: { ...locQuar1 },
            location_snapshot: { ...locQuar1 },
            status: 'reversed',
            client_request_id: '90200000-0000-4000-8000-000000000902',
            reason: 'Retur ke-2 (sudah dibalikkan)',
            dispatch_reference: 'SJ-902',
            total_quantity: '1.0000',
            posted_by: 8,
            posted_by_user: { id: 8, name: 'Staf Karantina' },
            posted_at: '2026-12-01T08:20:00Z',
            stock_posting_id: 791,
            reversed_at: '2026-12-01T08:25:00Z',
            reversed_by: 8,
            reversed_by_user: { id: 8, name: 'Staf Karantina' },
            reversal_reason: 'Koreksi #2',
            reversal_client_request_id: '90210000-0000-4000-8000-000000000902',
            reversal_stock_posting_id: 792,
            lines: [{
                id: 9021,
                goods_receipt_supplier_return_id: 902,
                goods_receipt_qc_result_line_id: 701,
                goods_receipt_qc_result_id: 52,
                goods_receipt_item_id: 1004,
                goods_receipt_item_detail_id: 3004,
                item_id: 901,
                item_code: 'SKU-ABS-01',
                item_name: 'Resin ABS (P2 Lot A)',
                unit_id: 1,
                unit_code: 'kg',
                lot_number: 'LOT-P2-A',
                quantity: '1.0000',
            }],
        },
        {
            id: 901,
            company_id: companyId,
            return_number: 'RET-2026-0901',
            goods_receipt_id: 103,
            grn_number: 'GRN-2026-0103',
            goods_receipt_status: 'completed',
            purchase_order_id: 3,
            po_number: 'PO-2026-S6-03',
            supplier_id: 3,
            supplier_code: 'SUP-01',
            supplier_name: 'PT Pemasok S6',
            supplier_snapshot: { id: 3, code: 'SUP-01', name: 'PT Pemasok S6' },
            warehouse_id: whId,
            quarantine_location_id: 55,
            quarantine_location: { ...locQuar1 },
            location_snapshot: { ...locQuar1 },
            status: 'posted',
            client_request_id: '90100000-0000-4000-8000-000000000901',
            reason: 'Retur ke-1 tertua masih aktif',
            dispatch_reference: 'SJ-901',
            total_quantity: '1.0000',
            posted_by: 8,
            posted_by_user: { id: 8, name: 'Staf Karantina' },
            posted_at: '2026-12-01T08:10:00Z',
            stock_posting_id: 790,
            reversed_at: null,
            reversed_by: null,
            reversed_by_user: null,
            reversal_reason: null,
            reversal_client_request_id: null,
            reversal_stock_posting_id: null,
            lines: [{
                id: 9011,
                goods_receipt_supplier_return_id: 901,
                goods_receipt_qc_result_line_id: 701,
                goods_receipt_qc_result_id: 52,
                goods_receipt_item_id: 1004,
                goods_receipt_item_detail_id: 3004,
                item_id: 901,
                item_code: 'SKU-ABS-01',
                item_name: 'Resin ABS (P2 Lot A)',
                unit_id: 1,
                unit_code: 'kg',
                lot_number: 'LOT-P2-A',
                quantity: '1.0000',
            }],
        },
    ]
    let nextReturnId = 701
    let nextPostingId = 801
    let stockPostings = []

    const capturedReturnPosts = []
    const capturedReturnReversals = []
    const capturedQueryParams = []

    let commitThen503NextReturn = false
    let hideReturnFromGetUuid = null
    let commitThen503NextReverse = false
    let hideReversalUuidForReturnId = null
    let force422LocationInactiveNext = false
    let force409NextReturn = false
    let force409NextReverse = false
    let forceNextGuardError = false
    let delayNextReturnMs = 0

    function activeReturnedForDetail(detailId) {
        let total = 0n
        for (const r of supplierReturns) {
            if (r.status !== 'posted') continue
            for (const ln of r.lines) {
                if (Number(ln.goods_receipt_item_detail_id) === Number(detailId)) {
                    total += toScaled(ln.quantity)
                }
            }
        }
        return total
    }

    function activeReturnedForQcLine(qcLineId) {
        let total = 0n
        for (const r of supplierReturns) {
            if (r.status !== 'posted') continue
            for (const ln of r.lines) {
                if (Number(ln.goods_receipt_qc_result_line_id) === Number(qcLineId)) {
                    total += toScaled(ln.quantity)
                }
            }
        }
        return total
    }

    function computeLiveCandidates(receiptId) {
        const out = []
        for (const base of candidateLines) {
            if (Number(base.goods_receipt_id) !== Number(receiptId)) continue
            const failed = toScaled(base.quantity_failed)
            const returnedLine = activeReturnedForQcLine(base.goods_receipt_qc_result_line_id)
            const remainingFail = failed > returnedLine ? failed - returnedLine : 0n
            const heldBase = toScaled(base.quantity_quarantine_held)
            const returnedDetail = activeReturnedForDetail(base.goods_receipt_item_detail_id)
            const heldNow = heldBase > returnedDetail ? heldBase - returnedDetail : 0n
            const returnable = remainingFail < heldNow ? remainingFail : heldNow
            if (returnable <= 0n || heldNow <= 0n) continue
            out.push({
                ...base,
                quarantine_location: force422LocationInactiveNext
                    ? { ...base.quarantine_location, is_active: false }
                    : base.quarantine_location,
                quantity_supplier_returned: fromScaled(returnedLine),
                quantity_remaining_fail: fromScaled(remainingFail),
                quantity_quarantine_held: fromScaled(heldNow),
                quantity_returnable: fromScaled(returnable),
            })
        }
        return out
    }

    function buildReceiptDoc(id) {
        if (Number(id) === 101) {
            const ret3001 = activeReturnedForDetail(3001)
            const karNow = gr101QuarantineInitial - ret3001
            return {
                id: 101,
                grn_number: 'GRN-2026-0101',
                company_id: companyId,
                purchase_order_id: 1,
                po_number: 'PO-2026-S6-01',
                supplier_name: 'PT Pemasok S6',
                purchase_order_shipment_id: 10,
                shipment_number: 'SHP-S6-0010',
                status: 'completed',
                receipt_date: '2026-12-01',
                delivery_note_number: 'SJ-S6-101',
                supplier_customs_document_number: 'BC-SUP-101',
                receiving_warehouse_id: whId,
                receiving_location_id: locRec.id,
                receiving_destination: {
                    warehouse_id: whId,
                    warehouse_code: 'WH-A',
                    warehouse_name: 'Gudang Utama A',
                    location_id: locRec.id,
                    location_code: locRec.code,
                    location_name: locRec.name,
                    location_type: 'receiving',
                },
                stock_posting_id: 401,
                posting_status: 'posted',
                items: [
                    {
                        id: 1001,
                        purchase_order_item_id: 71,
                        item_id: 901,
                        item_description: 'Resin ABS Grade A',
                        unit: { id: 1, code: 'kg', name: 'Kilogram' },
                        quantity_received: '28.0000',
                        quantity_accepted: fromScaled(gr101Accepted),
                        quantity_rejected: '0.0000',
                        details: [
                            {
                                id: 3001,
                                goods_receipt_item_id: 1001,
                                lot_number: 'LOT-28KG',
                                quantity_received: '28.0000',
                                quantity_accepted: '28.0000',
                                quantity_rejected: '0.0000',
                                is_stock_tracked: true,
                                qc_required: true,
                                qc_requirement_status: 'required',
                                customs_status: 'assigned',
                                customs_status_label: 'BC Ditetapkan',
                                customs_document_number: 'BC-S6-001',
                                quantity_receiving_held: '0.0000',
                                quantity_qc_pending: '0.0000',
                                quantity_qc_passed: '0.0000',
                                quantity_quarantine_held: fromScaled(karNow),
                                quantity_released: fromScaled(gr101AvailableRaw),
                                quantity_supplier_returned: fromScaled(ret3001),
                                qc_stage_summary: {
                                    receiving_held: '0.0000',
                                    qc_pending: '0.0000',
                                    qc_passed: '0.0000',
                                    quarantine_held: fromScaled(karNow),
                                    released: fromScaled(gr101AvailableRaw),
                                    supplier_returned: fromScaled(ret3001),
                                },
                                stock_allocations: karNow > 0n
                                    ? [{
                                        id: 91,
                                        warehouse_location_id: locQuar1.id,
                                        location_code: locQuar1.code,
                                        location_name: locQuar1.name,
                                        location_type: 'quarantine',
                                        stage: 'quarantine_held',
                                        quantity: fromScaled(karNow),
                                    }]
                                    : [],
                                version: 2,
                            },
                        ],
                    },
                ],
                qc_transfers: [
                    {
                        id: 31,
                        goods_receipt_id: 101,
                        company_id: companyId,
                        qc_location_id: locQc.id,
                        status: 'posted',
                        transferred_at: '2026-12-01T07:30:00Z',
                        transferred_by_user: { id: 1, name: 'Admin QC' },
                        location_snapshot: { qc_location_code: locQc.code, source_location_code: locRec.code },
                        lines: [{ id: 41, item_description: 'Resin ABS Grade A', lot_number: 'LOT-28KG', quantity: '28.0000', unit_code: 'kg' }],
                    },
                ],
                qc_results: [
                    {
                        id: 51,
                        goods_receipt_id: 101,
                        goods_receipt_qc_transfer_id: 31,
                        company_id: companyId,
                        qc_location_id: locQc.id,
                        quarantine_location_id: locQuar1.id,
                        status: 'posted',
                        stock_posting_id: 411,
                        inspected_at: '2026-12-01T08:00:00Z',
                        inspected_by_user: { id: 1, name: 'Inspector QC' },
                        location_snapshot: { qc_location_code: locQc.code, quarantine_location_code: locQuar1.code },
                        lines: [
                            {
                                id: 501,
                                goods_receipt_qc_result_id: 51,
                                goods_receipt_item_id: 1001,
                                goods_receipt_item_detail_id: 3001,
                                item_id: 901,
                                item_description: 'Resin ABS Grade A',
                                lot_number: 'LOT-28KG',
                                unit_code: 'kg',
                                quantity_passed: '25.0000',
                                quantity_failed: '3.0000',
                                failure_reason: 'Kadar air di atas ambang QC',
                            },
                        ],
                    },
                ],
                stock_releases: [
                    {
                        id: 21,
                        goods_receipt_id: 101,
                        company_id: companyId,
                        release_type: 'qc_putaway',
                        is_qc_putaway: true,
                        status: 'posted',
                        destination_location_id: locRaw.id,
                        destination_location: { ...locRaw },
                        source_location_id: locQc.id,
                        source_location: { ...locQc },
                        released_at: '2026-12-01T08:10:00Z',
                        released_by_user: { id: 1, name: 'Putaway Staff' },
                        total_quantity: '25.0000',
                        lines: [{ id: 1, item_description: 'Resin ABS Grade A', lot_number: 'LOT-28KG', quantity: '25.0000', unit_code: 'kg' }],
                    },
                ],
            }
        }
        if (Number(id) === 103) {
            const ret3004 = activeReturnedForDetail(3004)
            return {
                id: 103,
                grn_number: 'GRN-2026-0103',
                company_id: companyId,
                purchase_order_id: 3,
                po_number: 'PO-2026-S6-03',
                supplier_name: 'PT Pemasok S6',
                status: 'completed',
                receipt_date: '2026-12-01',
                stock_posting_id: 403,
                posting_status: 'posted',
                receiving_destination: {
                    warehouse_id: whId,
                    warehouse_code: 'WH-A',
                    warehouse_name: 'Gudang Utama A',
                    location_id: locRec.id,
                    location_code: locRec.code,
                    location_name: locRec.name,
                    location_type: 'receiving',
                },
                items: [
                    {
                        id: 1004,
                        purchase_order_item_id: 91,
                        item_id: 901,
                        item_description: 'Resin ABS (P2 Lot A)',
                        unit: { id: 1, code: 'kg', name: 'Kilogram' },
                        quantity_received: '10.0000',
                        quantity_accepted: '10.0000',
                        quantity_rejected: '0.0000',
                        details: [
                            {
                                id: 3004,
                                goods_receipt_item_id: 1004,
                                lot_number: 'LOT-P2-A',
                                is_stock_tracked: true,
                                qc_required: true,
                                qc_requirement_status: 'required',
                                customs_status: 'assigned',
                                customs_document_number: 'BC-S6-901',
                                quantity_accepted: '10.0000',
                                quantity_quarantine_held: fromScaled(toScaled('5.0000') - ret3004),
                                quantity_released: '0.0000',
                                quantity_supplier_returned: fromScaled(ret3004),
                                stock_allocations: [],
                            },
                        ],
                    },
                ],
                qc_transfers: [
                    {
                        id: 51,
                        goods_receipt_id: 103,
                        company_id: companyId,
                        qc_location_id: locQc.id,
                        status: 'posted',
                        transferred_at: '2026-12-01T07:30:00Z',
                        location_snapshot: { qc_location_code: locQc.code, source_location_code: locRec.code },
                        lines: [{ id: 61, item_description: 'Resin ABS (P2 Lot A)', lot_number: 'LOT-P2-A', quantity: '10.0000', unit_code: 'kg' }],
                    },
                ],
                qc_results: [
                    {
                        id: 52,
                        goods_receipt_id: 103,
                        goods_receipt_qc_transfer_id: 51,
                        company_id: companyId,
                        qc_location_id: locQc.id,
                        quarantine_location_id: locQuar1.id,
                        status: 'posted',
                        stock_posting_id: 412,
                        inspected_at: '2026-12-01T08:00:00Z',
                        inspected_by_user: { id: 1, name: 'Inspector QC' },
                        location_snapshot: { qc_location_code: locQc.code, quarantine_location_code: locQuar1.code },
                        lines: [{ id: 701, goods_receipt_qc_result_id: 52, item_id: 901, item_description: 'Resin ABS (P2 Lot A)', lot_number: 'LOT-P2-A', unit_code: 'kg', quantity_passed: '5.0000', quantity_failed: '5.0000', failure_reason: 'Cacat QC #52' }],
                    },
                    {
                        id: 53,
                        goods_receipt_id: 103,
                        goods_receipt_qc_transfer_id: 51,
                        company_id: companyId,
                        qc_location_id: locQc.id,
                        quarantine_location_id: null,
                        status: 'posted',
                        stock_posting_id: 413,
                        inspected_at: '2026-12-01T08:05:00Z',
                        inspected_by_user: { id: 1, name: 'Inspector QC' },
                        location_snapshot: { qc_location_code: locQc.code },
                        lines: [{ id: 702, goods_receipt_qc_result_id: 53, item_id: 901, item_description: 'Resin ABS (P2 Lot B)', lot_number: 'LOT-P2-B', unit_code: 'kg', quantity_passed: '5.0000', quantity_failed: '0.0000' }],
                    },
                ],
                stock_releases: [],
            }
        }
        if (Number(id) === 104) {
            const ret3005 = activeReturnedForDetail(3005)
            return {
                id: 104,
                grn_number: 'GRN-2026-0104',
                company_id: companyId,
                purchase_order_id: 4,
                po_number: 'PO-2026-S6-04',
                supplier_name: 'PT Pemasok S6',
                status: 'completed',
                receipt_date: '2026-12-01',
                stock_posting_id: 404,
                posting_status: 'posted',
                receiving_destination: {
                    warehouse_id: whId,
                    warehouse_code: 'WH-A',
                    warehouse_name: 'Gudang Utama A',
                    location_id: locRec.id,
                    location_code: locRec.code,
                    location_name: locRec.name,
                    location_type: 'receiving',
                },
                items: [
                    {
                        id: 1005,
                        purchase_order_item_id: 92,
                        item_id: 901,
                        item_description: 'Resin ABS (P1 Cross-Tab)',
                        unit: { id: 1, code: 'kg', name: 'Kilogram' },
                        quantity_received: '10.0000',
                        quantity_accepted: '10.0000',
                        quantity_rejected: '0.0000',
                        details: [
                            {
                                id: 3005,
                                goods_receipt_item_id: 1005,
                                lot_number: 'LOT-P1-XTAB',
                                is_stock_tracked: true,
                                qc_required: true,
                                qc_requirement_status: 'required',
                                customs_status: 'assigned',
                                customs_document_number: 'BC-S6-902',
                                quantity_accepted: '10.0000',
                                quantity_quarantine_held: fromScaled(toScaled('10.0000') - ret3005),
                                quantity_released: '0.0000',
                                quantity_supplier_returned: fromScaled(ret3005),
                                stock_allocations: [],
                            },
                        ],
                    },
                ],
                qc_transfers: [],
                qc_results: [],
                stock_releases: [],
            }
        }
        return {
            id: 102,
            grn_number: 'GRN-2026-0102',
            company_id: companyId,
            purchase_order_id: 2,
            po_number: 'PO-2026-S6-02',
            supplier_name: 'PT Pemasok S6',
            status: 'completed',
            receipt_date: '2026-12-01',
            stock_posting_id: 402,
            posting_status: 'posted',
            receiving_destination: {
                warehouse_id: whId,
                warehouse_code: 'WH-A',
                warehouse_name: 'Gudang Utama A',
                location_id: locRec.id,
                location_code: locRec.code,
                location_name: locRec.name,
                location_type: 'receiving',
            },
            items: [
                {
                    id: 1002,
                    purchase_order_item_id: 81,
                    item_id: 902,
                    item_description: 'HDPE Pellet Batch B',
                    unit: { id: 1, code: 'kg', name: 'Kilogram' },
                    quantity_received: '10.0000',
                    quantity_accepted: '10.0000',
                    quantity_rejected: '0.0000',
                    details: [
                        {
                            id: 3002,
                            goods_receipt_item_id: 1002,
                            lot_number: 'LOT-SHARED-1',
                            is_stock_tracked: true,
                            qc_required: true,
                            qc_requirement_status: 'required',
                            customs_status: 'pending',
                            quantity_accepted: '10.0000',
                            quantity_quarantine_held: fromScaled(toScaled('5.0000') - activeReturnedForDetail(3002)),
                            quantity_released: '5.0000',
                            quantity_supplier_returned: fromScaled(activeReturnedForDetail(3002)),
                            stock_allocations: [],
                        },
                    ],
                },
            ],
            qc_transfers: [],
            qc_results: [],
            stock_releases: [],
        }
    }

    return {
        getAvailableRawStock: () => fromScaled(gr101AvailableRaw),
        getCapturedReturnPosts: () => capturedReturnPosts,
        getCapturedReturnReversals: () => capturedReturnReversals,
        getCapturedQueryParams: () => capturedQueryParams,
        getSupplierReturns: () => supplierReturns,
        commitThen503ReturnOnce({ hideOnFirstGetUuid = null } = {}) {
            commitThen503NextReturn = true
            hideReturnFromGetUuid = hideOnFirstGetUuid
        },
        setHiddenReturnUuid(uuid = null) {
            hideReturnFromGetUuid = uuid
        },
        commitThen503ReverseOnce({ hideUuidOnGetId = null } = {}) {
            commitThen503NextReverse = true
            hideReversalUuidForReturnId = hideUuidOnGetId
        },
        setHiddenReversalUuidReturnId(id = null) {
            hideReversalUuidForReturnId = id
        },
        force422InactiveLocationOnce() {
            force422LocationInactiveNext = true
        },
        force409NextReturnOnce() {
            force409NextReturn = true
        },
        force409NextReverseOnce() {
            force409NextReverse = true
        },
        forceNextGuardErrorOnce() {
            forceNextGuardError = true
        },
        delayNextReturnPost(ms) {
            delayNextReturnMs = ms
        },
        async handleRequest(route) {
            const url = new URL(route.request().url())
            const method = route.request().method()
            const path = url.pathname

            const fulfillJson = (status, body) =>
                route.fulfill({
                    status,
                    contentType: 'application/json',
                    body: JSON.stringify(body),
                })

            if (path.endsWith('/notifications/unread-count') || path.includes('/notifications')) {
                return fulfillJson(200, { success: true, count: 0, data: [] })
            }

            if (path === `/api/v1/inventory/companies/${companyId}/warehouses`) {
                return fulfillJson(200, {
                    success: true,
                    data: [{ id: whId, code: 'WH-A', name: 'Gudang Utama A', is_active: true }],
                })
            }

            if (path === `/api/v1/inventory/companies/${companyId}/warehouses/${whId}/locations`) {
                return fulfillJson(200, {
                    success: true,
                    data: [locRec, locQc, locRaw, locQuar1, locQuar2],
                })
            }

            if (path === `/api/v1/inventory/companies/${companyId}/stock-items`) {
                return fulfillJson(200, { success: true, data: [] })
            }

            if (path === `/api/v1/inventory/companies/${companyId}/stock-balances`) {
                return fulfillJson(200, {
                    success: true,
                    data: [
                        {
                            id: 1,
                            warehouse_id: whId,
                            warehouse: { id: whId, code: 'WH-A', name: 'Gudang Utama A' },
                            location: { ...locRaw },
                            item: { id: 901, code: 'SKU-ABS-01', name: 'Resin ABS' },
                            unit: { id: 1, code: 'kg', name: 'Kilogram' },
                            quantity_available: fromScaled(gr101AvailableRaw),
                        },
                    ],
                    meta: { current_page: 1, last_page: 1, per_page: 25, total: 1, from: 1, to: 1 },
                })
            }

            if (path === `/api/v1/inventory/companies/${companyId}/stock-postings`) {
                return fulfillJson(200, {
                    success: true,
                    data: stockPostings,
                    meta: { current_page: 1, last_page: 1, per_page: 25, total: stockPostings.length, from: stockPostings.length ? 1 : 0, to: stockPostings.length },
                })
            }

            const postingMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/stock-postings\/(\d+)$/)
            if (postingMatch && method === 'GET') {
                const pid = Number(postingMatch[1])
                const found = stockPostings.find((p) => Number(p.id) === pid)
                if (!found) {
                    return fulfillJson(404, { success: false, message: 'Posting stok tidak ditemukan.' })
                }
                return fulfillJson(200, { success: true, data: found })
            }

            // GR PO detail
            const grDetailMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipts\/(\d+)$/)
            if (grDetailMatch && method === 'GET') {
                return fulfillJson(200, { success: true, data: buildReceiptDoc(Number(grDetailMatch[1])) })
            }

            // Supplier returns index (candidates / history)
            const srListMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipts\/(\d+)\/supplier-returns$/)
            if (srListMatch && method === 'GET') {
                const receiptId = Number(srListMatch[1])
                const view = url.searchParams.get('view') || 'history'
                const perPage = Math.max(1, Number(url.searchParams.get('per_page') || 25))
                const page = Math.max(1, Number(url.searchParams.get('page') || 1))
                const filterUuid = (url.searchParams.get('client_request_id') || '').trim().toLowerCase()
                capturedQueryParams.push({ receiptId, view, per_page: perPage, page, client_request_id: filterUuid || null })

                if (view === 'history' && perPage === 100 && forceNextGuardError) {
                    forceNextGuardError = false
                    return fulfillJson(500, { success: false, message: 'Gagal membaca guard histori retur (simulasi 500).' })
                }

                const source = view === 'candidates'
                    ? computeLiveCandidates(receiptId)
                    : supplierReturns.filter((r) => {
                        if (Number(r.goods_receipt_id) !== receiptId) return false
                        if (hideReturnFromGetUuid && r.client_request_id === hideReturnFromGetUuid) return false
                        if (filterUuid) return r.client_request_id === filterUuid
                        return true
                    })

                const total = source.length
                const lastPage = Math.max(1, Math.ceil(total / perPage))
                const offset = (page - 1) * perPage
                const slice = source.slice(offset, offset + perPage)
                return fulfillJson(200, {
                    success: true,
                    data: slice,
                    meta: {
                        current_page: page,
                        last_page: lastPage,
                        per_page: perPage,
                        total,
                        from: slice.length ? offset + 1 : 0,
                        to: offset + slice.length,
                    },
                })
            }

            // Supplier return POST
            if (srListMatch && method === 'POST') {
                const receiptId = Number(srListMatch[1])
                const body = JSON.parse(route.request().postData() || '{}')
                capturedReturnPosts.push({ receiptId, body })

                if (delayNextReturnMs > 0) {
                    const ms = delayNextReturnMs
                    delayNextReturnMs = 0
                    await new Promise((r) => setTimeout(r, ms))
                }

                if (force409NextReturn) {
                    force409NextReturn = false
                    return fulfillJson(409, {
                        success: false,
                        message: 'UUID client_request_id sudah dipakai dengan payload berbeda.',
                    })
                }

                if (force422LocationInactiveNext) {
                    force422LocationInactiveNext = false
                    return fulfillJson(422, {
                        success: false,
                        message: 'Lokasi Karantina tidak aktif saat ini.',
                        errors: { quarantine_location_id: ['Lokasi Karantina tidak aktif saat ini.'] },
                    })
                }

                const existing = supplierReturns.find((r) => r.client_request_id === body.client_request_id)
                if (existing) {
                    return fulfillJson(200, {
                        success: true,
                        message: 'Dokumen retur supplier dengan UUID tersebut sudah dicatat (replay idempoten).',
                        data: existing,
                    })
                }

                // Validate server balances & create doc
                let totalScaled = 0n
                const linesBuilt = []
                for (let idx = 0; idx < (body.lines || []).length; idx++) {
                    const inputLn = body.lines[idx]
                    const cand = candidateLines.find((c) => Number(c.goods_receipt_qc_result_line_id) === Number(inputLn.goods_receipt_qc_result_line_id))
                    const reqQty = toScaled(inputLn.quantity)
                    totalScaled += reqQty
                    linesBuilt.push({
                        id: 9000 + nextReturnId * 10 + idx,
                        goods_receipt_supplier_return_id: nextReturnId,
                        goods_receipt_qc_result_line_id: cand.goods_receipt_qc_result_line_id,
                        goods_receipt_qc_result_id: cand.goods_receipt_qc_result_id,
                        goods_receipt_item_id: cand.goods_receipt_item_id,
                        goods_receipt_item_detail_id: cand.goods_receipt_item_detail_id,
                        item_id: cand.item_id,
                        item_code: cand.item_code,
                        item_name: cand.item_name,
                        item_description: cand.item_description,
                        unit_id: cand.unit_id,
                        unit_code: cand.unit_code,
                        unit_name: cand.unit_name,
                        lot_number: cand.lot_number,
                        quantity: fromScaled(reqQty),
                        customs_status_snapshot: cand.customs_status,
                        customs_document_number_snapshot: cand.customs_document_number,
                        qc_failure_reason_snapshot: cand.failure_reason,
                    })
                }

                const postingId = nextPostingId++
                const firstCand = candidateLines.find((c) => Number(c.goods_receipt_qc_result_line_id) === Number(body.lines[0].goods_receipt_qc_result_line_id))
                const doc = {
                    id: nextReturnId++,
                    company_id: companyId,
                    return_number: `RET-2026-${String(nextReturnId - 701).padStart(4, '0')}`,
                    goods_receipt_id: receiptId,
                    grn_number: firstCand.grn_number,
                    goods_receipt_status: 'completed',
                    purchase_order_id: firstCand.purchase_order_id,
                    po_number: firstCand.po_number,
                    supplier_id: firstCand.supplier_id,
                    supplier_code: firstCand.supplier_code,
                    supplier_name: firstCand.supplier_name,
                    supplier_snapshot: { id: 3, code: 'SUP-01', name: 'PT Pemasok S6' },
                    warehouse_id: whId,
                    quarantine_location_id: firstCand.quarantine_location_id,
                    quarantine_location: { ...firstCand.quarantine_location },
                    location_snapshot: { ...firstCand.quarantine_location },
                    status: 'posted',
                    client_request_id: body.client_request_id,
                    reason: body.reason,
                    dispatch_reference: body.dispatch_reference || null,
                    follow_up_note: body.follow_up_note || null,
                    total_quantity: fromScaled(totalScaled),
                    posted_by: 8,
                    posted_by_user: { id: 8, name: 'Staf Karantina' },
                    posted_at: '2026-12-01T09:00:00Z',
                    stock_posting_id: postingId,
                    reversed_at: null,
                    reversed_by: null,
                    reversed_by_user: null,
                    reversal_reason: null,
                    reversal_client_request_id: null,
                    reversal_stock_posting_id: null,
                    lines: linesBuilt,
                }
                supplierReturns = [doc, ...supplierReturns]
                stockPostings = [{
                    id: postingId,
                    company_id: companyId,
                    source_type: 'goods_receipt_supplier_return',
                    source_id: doc.id,
                    posted_at: doc.posted_at,
                    posted_by: 8,
                    movements: linesBuilt.map((ln, i) => ({
                        id: postingId * 10 + i,
                        item: { id: ln.item_id, code: ln.item_code, name: ln.item_name },
                        warehouse: { id: whId, code: 'WH-A', name: 'Gudang Utama A' },
                        location: { ...firstCand.quarantine_location },
                        unit: { id: ln.unit_id, code: ln.unit_code, name: ln.unit_name },
                        quantity_delta: `-${ln.quantity}`,
                    })),
                }, ...stockPostings]

                if (commitThen503NextReturn) {
                    commitThen503NextReturn = false
                    return fulfillJson(503, { message: 'Gateway timeout setelah commit.' })
                }

                return fulfillJson(201, {
                    success: true,
                    message: `Retur supplier ${doc.return_number} berhasil diposting.`,
                    data: doc,
                })
            }

            // Supplier return show
            const srShowMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipt-supplier-returns\/(\d+)$/)
            if (srShowMatch && method === 'GET') {
                const retId = Number(srShowMatch[1])
                const found = supplierReturns.find((r) => Number(r.id) === retId)
                if (!found) {
                    return fulfillJson(404, { success: false, message: 'Dokumen retur supplier tidak ditemukan pada perusahaan ini.' })
                }
                const cloned = JSON.parse(JSON.stringify(found))
                if (hideReversalUuidForReturnId === retId) {
                    cloned.reversal_client_request_id = null
                }
                return fulfillJson(200, { success: true, data: cloned })
            }

            // Supplier return reverse
            const srRevMatch = path.match(/^\/api\/v1\/inventory\/companies\/10\/goods-receipt-supplier-returns\/(\d+)\/reverse$/)
            if (srRevMatch && method === 'POST') {
                const retId = Number(srRevMatch[1])
                const body = JSON.parse(route.request().postData() || '{}')
                capturedReturnReversals.push({ retId, body })

                if (force409NextReverse) {
                    force409NextReverse = false
                    return fulfillJson(409, { success: false, message: 'Konflik UUID reversal pada dokumen retur.' })
                }

                const doc = supplierReturns.find((r) => Number(r.id) === retId)
                if (!doc) return fulfillJson(404, { success: false, message: 'Dokumen retur tidak ditemukan.' })

                if (doc.status === 'reversed' && doc.reversal_client_request_id === body.client_request_id) {
                    return fulfillJson(200, {
                        success: true,
                        message: 'Pembalikan retur supplier sudah diproses (replay idempoten).',
                        data: doc,
                    })
                }

                const revPostingId = nextPostingId++
                doc.status = 'reversed'
                doc.reversed_at = '2026-12-01T10:00:00Z'
                doc.reversed_by = 8
                doc.reversed_by_user = { id: 8, name: 'Staf Karantina' }
                doc.reversal_reason = body.reason
                doc.reversal_client_request_id = body.client_request_id
                doc.reversal_stock_posting_id = revPostingId
                doc.reversal_stock_reversal_id = 900 + retId

                if (commitThen503NextReverse) {
                    commitThen503NextReverse = false
                    return fulfillJson(503, { message: 'Gateway timeout setelah commit reversal.' })
                }

                return fulfillJson(200, {
                    success: true,
                    message: 'Retur supplier berhasil dibalikkan ke lokasi Karantina.',
                    data: doc,
                })
            }

            // Purchase Order detail with TWO separate lines sharing the SAME SKU-ABS-01
            if (path === '/api/v1/purchase-orders/1' && method === 'GET') {
                return fulfillJson(200, {
                    success: true,
                    data: {
                        id: 1,
                        po_number: 'PO-2026-S6-01',
                        company_id: companyId,
                        status: 'partially_received',
                        status_label: 'Diterima Sebagian',
                        currency: 'IDR',
                        po_date: '2026-11-30',
                        supplier: { id: 3, name: 'PT Pemasok S6', supplier_code: 'SUP-01' },
                        receiving_warehouse_id: whId,
                        receiving_location_id: locRec.id,
                        receiving_destination_snapshot: {
                            warehouse_id: whId,
                            warehouse_code: 'WH-A',
                            warehouse_name: 'Gudang Utama A',
                            location_id: locRec.id,
                            location_code: locRec.code,
                            location_name: locRec.name,
                            location_type: 'receiving',
                        },
                        items: [
                            {
                                id: 71,
                                item_id: 901,
                                item_code: 'SKU-ABS-01',
                                item_name: 'Resin ABS Grade A (Baris 1)',
                                fulfillment_type: 'goods',
                                fulfillment_type_label: 'Barang',
                                unit_id: 1,
                                unit: { id: 1, code: 'kg', name: 'Kilogram' },
                                quantity: '30.0000',
                                ordered_quantity_decimal: '30.0000',
                                received_quantity: '28.0000',
                                unit_price: 10000,
                                subtotal: 300000,
                            },
                            {
                                id: 72,
                                item_id: 901,
                                item_code: 'SKU-ABS-01',
                                item_name: 'Resin ABS Grade A (Baris 2)',
                                fulfillment_type: 'goods',
                                fulfillment_type_label: 'Barang',
                                unit_id: 1,
                                unit: { id: 1, code: 'kg', name: 'Kilogram' },
                                quantity: '10.0000',
                                ordered_quantity_decimal: '10.0000',
                                received_quantity: '0.0000',
                                unit_price: 10000,
                                subtotal: 100000,
                            },
                        ],
                    },
                })
            }

            if (path === '/api/v1/purchase-orders/1/shipments' && method === 'GET') {
                return fulfillJson(200, {
                    success: true,
                    data: {
                        summary: {
                            shipping_progress: 'partially_shipped',
                            shipping_progress_label: 'Dikirim sebagian',
                            active_shipment_count: 1,
                            cancelled_shipment_count: 0,
                            goods_line_count: 2,
                            service_line_count: 0,
                            unclassified_line_count: 0,
                            lines: [
                                {
                                    purchase_order_item_id: 71,
                                    item_name: 'Resin ABS Grade A (Baris 1)',
                                    fulfillment_type: 'goods',
                                    fulfillment_type_label: 'Barang',
                                    unit_code: 'kg',
                                    unit_name: 'Kilogram',
                                    ordered_quantity: '30.0000',
                                    shipped_quantity: '28.0000',
                                    remaining_quantity: '2.0000',
                                    line_shipping_progress: 'partially_shipped',
                                    line_shipping_progress_label: 'Dikirim sebagian',
                                },
                                {
                                    purchase_order_item_id: 72,
                                    item_name: 'Resin ABS Grade A (Baris 2)',
                                    fulfillment_type: 'goods',
                                    fulfillment_type_label: 'Barang',
                                    unit_code: 'kg',
                                    unit_name: 'Kilogram',
                                    ordered_quantity: '10.0000',
                                    shipped_quantity: '0.0000',
                                    remaining_quantity: '10.0000',
                                    line_shipping_progress: 'not_shipped',
                                    line_shipping_progress_label: 'Belum dikirim',
                                },
                            ],
                        },
                        shipments: [
                            {
                                id: 10,
                                shipment_number: 'SHP-S6-0010',
                                company_id: companyId,
                                purchase_order_id: 1,
                                status: 'active',
                                status_label: 'Aktif',
                                shipped_at: '2026-11-30T10:00:00Z',
                                delivery_note_number: 'SJ-S6-101',
                                customs_document_number: 'BC-SUP-101',
                                receiving_warehouse_id: whId,
                                receiving_location_id: locRec.id,
                                receiving_destination: {
                                    warehouse_id: whId,
                                    warehouse_code: 'WH-A',
                                    warehouse_name: 'Gudang Utama A',
                                    location_id: locRec.id,
                                    location_code: locRec.code,
                                    location_name: locRec.name,
                                    location_type: 'receiving',
                                },
                                items: [
                                    {
                                        id: 501,
                                        purchase_order_item_id: 71,
                                        item_id: 901,
                                        item_name: 'Resin ABS Grade A (Baris 1)',
                                        quantity_shipped: '28.0000',
                                        unit_code: 'kg',
                                        unit_name: 'Kilogram',
                                        lots: [],
                                    },
                                ],
                            },
                        ],
                    },
                })
            }

            if (path === `/api/v1/inventory/companies/${companyId}/purchase-order-shipments/10/receipt-summary` && method === 'GET') {
                const ret3001 = activeReturnedForDetail(3001)
                return fulfillJson(200, {
                    success: true,
                    data: {
                        shipment: { id: 10, shipment_number: 'SHP-S6-0010', status: 'active' },
                        purchase_order: { id: 1, po_number: 'PO-2026-S6-01', status: 'partially_received' },
                        shipment_summary: [
                            {
                                purchase_order_shipment_item_id: 501,
                                purchase_order_item_id: 71,
                                item_id: 901,
                                item_name: 'Resin ABS Grade A (Baris 1)',
                                unit_code: 'kg',
                                unit_name: 'Kilogram',
                                shipped_quantity: '28.0000',
                                received_quantity: '28.0000',
                                accepted_quantity: '28.0000',
                                rejected_quantity: '0.0000',
                                remaining_quantity: '0.0000',
                                lots: [],
                            },
                        ],
                        purchase_order_summary: [
                            {
                                purchase_order_item_id: 71,
                                item_id: 901,
                                item_code: 'SKU-ABS-01',
                                item_name: 'Resin ABS Grade A (Baris 1)',
                                fulfillment_type: 'goods',
                                fulfillment_type_label: 'Barang',
                                unit_code: 'kg',
                                unit_name: 'Kilogram',
                                ordered_quantity: '30.0000',
                                shipped_quantity: '28.0000',
                                received_quantity: '28.0000',
                                accepted_quantity: '28.0000',
                                rejected_quantity: '0.0000',
                                remaining_quantity: '2.0000',
                                quantity_supplier_returned: fromScaled(ret3001),
                                line_shipping_progress: 'partially_received',
                                line_shipping_progress_label: 'Diterima Sebagian',
                            },
                            {
                                purchase_order_item_id: 72,
                                item_id: 901,
                                item_code: 'SKU-ABS-01',
                                item_name: 'Resin ABS Grade A (Baris 2)',
                                fulfillment_type: 'goods',
                                fulfillment_type_label: 'Barang',
                                unit_code: 'kg',
                                unit_name: 'Kilogram',
                                ordered_quantity: '10.0000',
                                shipped_quantity: '0.0000',
                                received_quantity: '0.0000',
                                accepted_quantity: '0.0000',
                                rejected_quantity: '0.0000',
                                remaining_quantity: '10.0000',
                                quantity_supplier_returned: '0.0000',
                                line_shipping_progress: 'not_shipped',
                                line_shipping_progress_label: 'Belum dikirim',
                            },
                        ],
                        goods_receipts: [buildReceiptDoc(101)],
                    },
                })
            }

            if (path.startsWith('/api/v1/inventory/goods-receipts') && method === 'GET') {
                return fulfillJson(200, {
                    success: true,
                    data: [
                        {
                            id: 501,
                            grn_number: 'GRN-DP-0501',
                            source_type: 'direct_purchase',
                            status: 'completed',
                            receipt_date: '2026-11-28',
                            company: { id: companyId, name: 'PT PSES' },
                            supplier_name: 'PT Toko Besi',
                            po_number: 'DP-2026-0001',
                            total_items: 1,
                        },
                    ],
                    meta: { current_page: 1, last_page: 1, per_page: 15, total: 1, from: 1, to: 1 },
                })
            }

            if (path === `/api/v1/purchasing/orders/1/approvals` || path.includes('/approval')) {
                return fulfillJson(200, { success: true, data: [] })
            }

            return fulfillJson(200, { success: true, data: [] })
        },
    }
}

const makeUser = (id, name, permissions = []) => ({
    id,
    name,
    nik: `EMP-${id}`,
    account_type: 'employee',
    roles: [{ name: 'Operator' }],
    employee: {
        id,
        company_id: 10,
        is_active: true,
        company: { id: 10, code: 'PSES', name: 'PT PSES' },
    },
    all_permissions: permissions,
})

const vitePlugin = {
    name: 'sprint6-phase5-harness',
    resolveId(id) {
        if (id === 'virtual:s6p5-harness.js') return '\0s6p5-harness.js'
    },
    load(id) {
        if (id === '\0s6p5-harness.js') return harness
    },
    configureServer(server) {
        server.middlewares.use('/s6p5.html', (_req, res) => {
            res.setHeader('Content-Type', 'text/html')
            res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="/@id/__x00__s6p5-harness.js"></script></body></html>`)
        })
    },
}

const server = await createServer({
    root: process.cwd(),
    plugins: [vitePlugin],
    server: { port: 4186, strictPort: true },
    logLevel: 'silent',
})

await server.listen()
const baseUrl = 'http://127.0.0.1:4186/s6p5.html'

let browser
try {
    browser = await chromium.launch({
        headless: true,
        executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    })

    const viewports = [
        { name: 'desktop', width: 1440, height: 960, runFullExtended: true },
        { name: 'mobile', width: 390, height: 844, runFullExtended: false },
    ]

    for (const vp of viewports) {
        const backend = makeStatefulBackend()
        const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
        await context.route('**/api/**', (route) => backend.handleRequest(route))

        const page = await context.newPage()
        const pageErrors = []
        page.on('pageerror', (err) => {
            console.error('PAGEERROR:', err)
            pageErrors.push(String(err))
        })

        const fullUser = makeUser(8, 'Staf Retur Lengkap', [
            'goods-receipts.read',
            'goods-receipts.qc.read',
            'goods-receipts.qc.inspect',
            'goods-receipts.reverse',
            'goods-receipts.supplier-return.post',
            'goods-receipts.supplier-return.reverse',
            'warehouse-master.read',
            'rfq.read',
            'goods-receipts.direct-purchase.read',
        ])
        const readOnlyUser = makeUser(9, 'Staf Baca Saja', [
            'goods-receipts.read',
            'goods-receipts.qc.read',
        ])

        await page.goto(baseUrl, { waitUntil: 'networkidle' })
        await page.evaluate((u) => window.setAuthUser(u), fullUser)

        // 1. Navigate to GR #101 (28 kg accepted -> 25 kg putaway -> 3 kg Karantina)
        await page.evaluate(() =>
            window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } })
        )
        await page.getByRole('heading', { name: /Kandidat Karantina/i }).waitFor()
        await page.locator('text=LOT-28KG >> visible=true').first().waitFor()

        // 2. Post partial return #1 (2.0000 kg out of 3.0000 kg)
        const qtyInputSelector = vp.width >= 768 ? '#sr-qty-501' : '#sr-mqty-501'
        await page.locator(qtyInputSelector).fill('2')
        await page.locator('#sr-reason').fill('Mutu tidak lolos inspeksi kadar air')
        await page.locator('#sr-dispatch-ref').fill('SJ-RET-001')
        await page.getByText('Preview Dokumen Retur', { exact: true }).waitFor()
        await page.locator('button:has-text("Posting Retur Supplier")').click()
        await page.locator('text=RET-2026-0001 >> visible=true').first().waitFor()

        // Verify Karantina down to 1 kg, Retur Supplier 2 kg, Raw stock still 25 kg
        assert.equal(backend.getAvailableRawStock(), '25.0000')
        await page.locator('text=1 kg >> visible=true').first().waitFor()
        // QC result & GR reversal held while active return exists
        await page.locator('text=Terkait Retur Supplier Aktif (RET-2026-0001)').first().waitFor()
        assert.equal(await page.getByRole('button', { name: 'GR Ditahan (Retur Aktif)' }).isDisabled(), true)

        // 3. Post remaining 1.0000 kg (full exhaustion -> RET-2026-0002)
        await page.locator(qtyInputSelector).fill('1.0000')
        await page.locator('#sr-reason').fill('Sisa lot Karantina diretur')
        await page.locator('button:has-text("Posting Retur Supplier")').click()
        await page.locator('text=RET-2026-0002 >> visible=true').first().waitFor()
        await page.getByText('Tidak ada saldo gagal QC di lokasi Karantina yang siap diretur.').waitFor()

        // 4. Open Preview modal for RET-2026-0002 -> verify BC notice & clickable posting link
        await page.locator('button:has-text("RET-2026-0002") >> visible=true').first().click()
        await page.getByText(/Kebijakan dokumen BC atas pengembalian retur supplier/i).waitFor()
        await page.locator('button[aria-label="Tutup dialog"], button:has-text("Tutup")').first().click()

        // 5. Reverse RET-2026-0002 (1 kg): verify checkbox + reason required!
        const revBtnSelector = vp.width >= 768
            ? 'tr:has-text("RET-2026-0002") button:has-text("Balikkan Retur")'
            : 'article:has-text("RET-2026-0002") button:has-text("Balikkan")'
        await page.locator(revBtnSelector).first().click()
        const modal = page.getByRole('dialog')
        await modal.waitFor()
        await modal.getByText(/Kebijakan BC pengembalian retur supplier masih menunggu keputusan/i).waitFor()
        const revPostsBefore = backend.getCapturedReturnReversals().length
        await modal.locator('#po-gr-reversal-reason').fill('Supplier minta inspeksi ulang lot 1 kg')
        // First click without checking physical Quarantine box -> 0 POST!
        await modal.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await modal.getByText(/Konfirmasi kondisi fisik lokasi Karantina wajib dicentang/i).waitFor()
        assert.equal(backend.getCapturedReturnReversals().length, revPostsBefore)
        // Now check confirmation box and submit
        await modal.locator('#sr-reversal-quarantine-confirm').check()
        await modal.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await modal.waitFor({ state: 'detached' })

        // Verify final state: 2 kg active returned, 1 kg Quarantine held, 25 kg raw available, 28/30 PO accepted
        await page.locator('text=Dibalikkan >> visible=true').first().waitFor()
        assert.equal(backend.getAvailableRawStock(), '25.0000')
        assert.equal(backend.getSupplierReturns().filter((r) => r.goods_receipt_id === 101 && r.status === 'posted').length, 1)

        // Verify mobile/desktop layout overflow = false
        assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
            false,
            `${vp.name}: PO GR detail overflow`
        )

        // 6. Check PurchaseOrderDetailView (PurchaseOrderShipmentHistory) keeps 2 same-SKU items independent & preserves PO progress
        await page.evaluate(() => window.navigateTo({ name: 'user.purchasing.orders.detail', params: { id: 1 }, query: { tab: 'delivery' } }))
        await page.locator('text=Resin ABS Grade A (Baris 1) >> visible=true').first().waitFor()
        await page.locator('text=Resin ABS Grade A (Baris 2) >> visible=true').first().waitFor()
        await page.locator('text=Retur supplier >> visible=true').first().waitFor()
        await page.locator('text=2 kg >> visible=true').first().waitFor()
        assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
            false,
            `${vp.name}: PO detail overflow`
        )

        // P2 Regression (Desktop & Mobile): Paginated history vs complete QC reversal guard + permissions check (`goods-receipts.qc.inspect`)
        await page.evaluate(() =>
            window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 103 } })
        )
        await page.locator('text=GRN-2026-0103 >> visible=true').first().waitFor()
        const qcSection = page.locator('section:has-text("2. Riwayat Hasil Inspeksi QC & Karantina")').first()
        const qc52Card = qcSection.locator('article').filter({ hasText: 'Hasil QC #52' }).first()
        const qc53Card = qcSection.locator('article').filter({ hasText: 'Hasil QC #53' }).first()
        await qc52Card.waitFor()
        await qc53Card.waitFor()

        // Verify QC #52 held by RET-2026-0901 while QC #53 (no returns) IS enabled with goods-receipts.qc.inspect
        await qc52Card.getByText(/Terkait Retur Supplier Aktif \(RET-2026-0901\)/i).waitFor()
        assert.equal(await qc52Card.getByRole('button', { name: 'Ditahan (Retur Aktif)' }).isDisabled(), true)
        assert.equal(await qc53Card.getByRole('button', { name: 'Balikkan Hasil QC' }).isDisabled(), false)

        // Set history to 2 rows/page -> Page 1 shows ONLY reversed docs (RET-0903, RET-0902); RET-0901 moves to Page 2
        await Promise.all([
            page.waitForResponse((res) => res.url().includes('/goods-receipts/103/supplier-returns') && res.url().includes('view=history') && res.url().includes('per_page=2')),
            page.locator('#sr-history-per-page').selectOption('2'),
        ])
        const historySection = page.getByRole('heading', { name: 'Riwayat Dokumen Retur Supplier' }).locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]')
        await historySection.locator('text=RET-2026-0903 >> visible=true').first().waitFor()
        await historySection.locator('text=RET-2026-0902 >> visible=true').first().waitFor()
        assert.equal(await historySection.locator('text=RET-2026-0901 >> visible=true').count(), 0, 'RET-2026-0901 must be hidden in history section on page 1')
        // P2 Pass Criterion: QC #52 button MUST STAY disabled & active return notice MUST STAY visible on page 1!
        await qc52Card.getByText(/Terkait Retur Supplier Aktif \(RET-2026-0901\)/i).waitFor()
        assert.equal(await qc52Card.getByRole('button', { name: 'Ditahan (Retur Aktif)' }).isDisabled(), true)
        assert.equal(await qc53Card.getByRole('button', { name: 'Balikkan Hasil QC' }).isDisabled(), false)

        // Verify guard error fails closed (disables QC #53 too rather than trusting partial data), then recovers via retry button
        await page.evaluate(() =>
            window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } })
        )
        await page.locator('text=GRN-2026-0101 >> visible=true').first().waitFor()
        backend.forceNextGuardErrorOnce()
        await page.evaluate(() =>
            window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 103 } })
        )
        await qc53Card.getByRole('button', { name: 'Ditahan (Guard Retur Gagal)' }).waitFor()
        assert.equal(await qc53Card.getByRole('button', { name: 'Ditahan (Guard Retur Gagal)' }).isDisabled(), true)
        await page.getByRole('button', { name: 'Muat Ulang Status Retur' }).click()
        await qc53Card.getByRole('button', { name: 'Balikkan Hasil QC' }).waitFor()
        assert.equal(await qc53Card.getByRole('button', { name: 'Balikkan Hasil QC' }).isDisabled(), false)
        assert.equal(await qc52Card.getByRole('button', { name: 'Ditahan (Retur Aktif)' }).isDisabled(), true)

        // Flip back to per_page=2 page 2, reverse RET-2026-0901 -> QC #52 button unlocks!
        await Promise.all([
            page.waitForResponse((res) => res.url().includes('/goods-receipts/103/supplier-returns') && res.url().includes('view=history') && res.url().includes('per_page=2')),
            page.locator('#sr-history-per-page').selectOption('2'),
        ])
        await Promise.all([
            page.waitForResponse((res) => res.url().includes('/goods-receipts/103/supplier-returns') && res.url().includes('page=2')),
            page.locator('button[aria-label="Halaman 2"], button:text-is("2")').first().click(),
        ])
        await page.locator('text=RET-2026-0901 >> visible=true').first().waitFor()
        const p2RevBtn = vp.width >= 768
            ? 'tr:has-text("RET-2026-0901") button:has-text("Balikkan Retur")'
            : 'article:has-text("RET-2026-0901") button:has-text("Balikkan")'
        await page.locator(p2RevBtn).first().click()
        const p2Modal = page.getByRole('dialog')
        await p2Modal.waitFor()
        await p2Modal.locator('#po-gr-reversal-reason').fill('Balikkan retur aktif terakhir RET-0901')
        await p2Modal.locator('#sr-reversal-quarantine-confirm').check()
        await p2Modal.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
        await p2Modal.waitFor({ state: 'detached' })
        await qc52Card.getByRole('button', { name: 'Balikkan Hasil QC' }).waitFor()
        assert.equal(await qc52Card.getByRole('button', { name: 'Balikkan Hasil QC' }).isDisabled(), false)

        // P1 Regression (Desktop & Mobile): Delayed storage event + held/failed GET candidates + stale submit after Tab A confirm on GR #104
        await page.evaluate(() =>
            window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 104 } })
        )
        const p1QtySelector = vp.width >= 768 ? '#sr-qty-702' : '#sr-mqty-702'
        await page.locator(p1QtySelector).fill('1')
        await page.locator('#sr-reason').fill('Draft P1 Tab A')
        await page.locator('#sr-dispatch-ref').fill('SJ-P1-A')

        // Tab B opens GR #104 with hook allowing deterministic delay of storage/BroadcastChannel delivery
        const tabB = await context.newPage()
        tabB.on('pageerror', (err) => {
            console.error('PAGEERROR TabB:', err)
            pageErrors.push(`TabB: ${err}`)
        })
        await tabB.addInitScript(() => {
            window.__s6HoldEvents = false
            window.__s6QueuedEvents = []
            const origAdd = window.addEventListener.bind(window)
            window.addEventListener = function (type, listener, opts) {
                if (type === 'storage' && typeof listener === 'function') {
                    const wrapped = function (ev) {
                        if (window.__s6HoldEvents && ev?.key?.includes('poGrAction')) {
                            window.__s6QueuedEvents.push({ fn: listener, arg: ev })
                            return
                        }
                        return listener.call(this, ev)
                    }
                    return origAdd(type, wrapped, opts)
                }
                return origAdd(type, listener, opts)
            }
            const OrigBC = globalThis.BroadcastChannel
            if (typeof OrigBC === 'function') {
                globalThis.BroadcastChannel = class extends OrigBC {
                    set onmessage(handler) {
                        super.onmessage = function (ev) {
                            if (window.__s6HoldEvents) {
                                window.__s6QueuedEvents.push({ fn: handler, arg: ev })
                                return
                            }
                            return handler.call(this, ev)
                        }
                    }
                    get onmessage() {
                        return super.onmessage
                    }
                }
            }
            window.__s6FlushQueuedEvents = () => {
                window.__s6HoldEvents = false
                const q = window.__s6QueuedEvents.splice(0)
                for (const item of q) {
                    try {
                        item.fn.call(window, item.arg)
                    } catch {
                        // ignore
                    }
                }
            }
        })
        await tabB.goto(baseUrl, { waitUntil: 'networkidle' })
        await tabB.evaluate((u) => window.setAuthUser(u), fullUser)
        await tabB.evaluate(() =>
            window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 104 } })
        )
        await tabB.locator(p1QtySelector).fill('1')
        await tabB.locator('#sr-reason').fill('Draft P1 Tab B')
        await tabB.locator('#sr-dispatch-ref').fill('SJ-P1-B')

        // Delay Tab B event reception while Tab A posts & deletes its snapshot
        await tabB.evaluate(() => { window.__s6HoldEvents = true })
        const p1PostsBeforeA = backend.getCapturedReturnPosts().length
        await page.locator('button:has-text("Posting Retur Supplier")').click()
        await page.locator('text=RET-2026-0003 >> visible=true').first().waitFor()
        assert.equal(backend.getCapturedReturnPosts().length, p1PostsBeforeA + 1)
        const tabAUuid = backend.getCapturedReturnPosts()[p1PostsBeforeA].body.client_request_id

        // Confirm Tab A already cleared its snapshot and persisted confirmed marker in localStorage
        assert.equal(
            await page.evaluate(() => localStorage.getItem('inventory.poGrAction.pending.v1:supplier_return:u8:c10:r104')),
            null
        )
        assert.ok(
            await page.evaluate(() => localStorage.getItem('inventory.poGrAction.confirmed.v1:supplier_return:u8:c10:r104'))
        )

        // Hold Tab B's post-confirmation GET candidates behind a gate before delivering delayed events!
        let releaseTabBCandidates
        let tabBCandidateReqCount = 0
        await tabB.route('**/api/v1/inventory/companies/10/goods-receipts/104/supplier-returns*', async (route) => {
            const url = new URL(route.request().url())
            if (route.request().method() === 'GET' && url.searchParams.get('view') === 'candidates') {
                tabBCandidateReqCount += 1
                await new Promise((resolve) => { releaseTabBCandidates = resolve })
                return route.fulfill({
                    status: 500,
                    contentType: 'application/json',
                    body: JSON.stringify({ success: false, message: 'Kandidat pascakonfirmasi gagal dimuat (500).' }),
                })
            }
            return route.fallback()
        })

        // Deliver delayed storage/BroadcastChannel events to Tab B AFTER snapshot deletion & WHILE GET is held!
        await tabB.evaluate(() => window.__s6FlushQueuedEvents())
        await tabB.getByText(/baru saja terkonfirmasi di tab lain|dari tab lain terdeteksi/i).first().waitFor()
        // Stale draft & form in Tab B must already be cleared and posting blocked while GET is held
        assert.equal(await tabB.locator(p1QtySelector).count(), 0, 'Tab B stale candidate inputs must be cleared while awaiting fresh GET')
        assert.equal(backend.getCapturedReturnPosts().length, p1PostsBeforeA + 1, '0 POST during held GET')

        // Release held GET with 500 failure -> Submit must remain blocked & 0 POST even after failure!
        if (releaseTabBCandidates) releaseTabBCandidates()
        await tabB.getByText(/Kandidat pascakonfirmasi gagal dimuat/i).first().waitFor()
        await tabB.getByRole('button', { name: 'Muat Ulang Kandidat Terbaru' }).waitFor()
        assert.equal(backend.getCapturedReturnPosts().length, p1PostsBeforeA + 1, '0 POST after failed post-confirmation GET')

        // Now restore working GET on Tab B, reload candidates, enter new 1 kg follow-up draft and post cleanly with NEW UUID
        await tabB.unroute('**/api/v1/inventory/companies/10/goods-receipts/104/supplier-returns*')
        await tabB.getByRole('button', { name: 'Muat Ulang Kandidat Terbaru' }).click()
        await tabB.locator(p1QtySelector).waitFor()
        await tabB.locator(p1QtySelector).fill('1')
        await tabB.locator('#sr-reason').fill('Retur Lanjutan Tab B')
        await tabB.locator('button:has-text("Posting Retur Supplier")').click()
        await tabB.locator('text=RET-2026-0004 >> visible=true').first().waitFor()
        assert.equal(backend.getCapturedReturnPosts().length, p1PostsBeforeA + 2)
        const tabBUuid = backend.getCapturedReturnPosts()[p1PostsBeforeA + 1].body.client_request_id
        assert.notEqual(tabBUuid, tabAUuid, 'Follow-up return in Tab B must use a distinct new UUID')

        // P1b: Also verify stale_summary_confirmed_elsewhere guard when Tab B submits BEFORE delayed events arrive!
        await tabB.evaluate(() => { window.__s6HoldEvents = true })
        await tabB.locator(p1QtySelector).fill('1')
        await tabB.locator('#sr-reason').fill('Draft B sebelum event')
        await page.locator(p1QtySelector).fill('1')
        await page.locator('#sr-reason').fill('Konfirmasi Tab A sebelum B klik')
        await page.locator('button:has-text("Posting Retur Supplier")').click()
        await page.locator('text=RET-2026-0005 >> visible=true').first().waitFor()
        const postsBeforeStaleClick = backend.getCapturedReturnPosts().length
        await tabB.locator('button:has-text("Posting Retur Supplier")').click()
        await tabB.getByText(/Kandidat & saldo Karantina terbaru telah dimuat|Retur supplier pada tab lain baru saja terkonfirmasi/i).first().waitFor()
        assert.equal(backend.getCapturedReturnPosts().length, postsBeforeStaleClick, 'stale_summary_confirmed_elsewhere must trigger 0 POST')
        assert.equal(await tabB.locator('#sr-reason').inputValue(), '', 'Stale draft in Tab B must be cleared after stale_summary_confirmed_elsewhere')

        // P1c ("Muat Ulang" path with held events):
        // First wait for stale_summary_confirmed_elsewhere reload to finish binding RET-2026-0005 marker
        await tabB.locator(p1QtySelector).waitFor()
        const tabBCandidatesPanel = tabB
            .getByRole('heading', { name: 'Kandidat Karantina & Retur Supplier' })
            .locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]')

        // Keep events held for the entire Muat Ulang regression!
        await tabB.evaluate(() => { window.__s6HoldEvents = true })
        await tabB.locator(p1QtySelector).fill('1')
        await tabB.locator('#sr-reason').fill('Draft Muat Ulang B1')
        await tabB.locator('#sr-dispatch-ref').fill('SJ-MU-1')

        // Same-marker "Muat Ulang" MUST preserve existing draft!
        await Promise.all([
            tabB.waitForResponse((res) => res.url().includes('/goods-receipts/104/supplier-returns') && res.url().includes('view=candidates') && res.status() === 200),
            tabBCandidatesPanel.getByRole('button', { name: 'Muat Ulang' }).click(),
        ])
        assert.equal(await tabB.locator(p1QtySelector).inputValue(), '1', 'Normal same-marker Muat Ulang must preserve qty draft')
        assert.equal(await tabB.locator('#sr-reason').inputValue(), 'Draft Muat Ulang B1', 'Normal same-marker Muat Ulang must preserve reason draft')

        // Now Tab A posts RET-2026-0006 & deletes snapshot while Tab B events stay held
        await page.locator(p1QtySelector).fill('1')
        await page.locator('#sr-reason').fill('Tab A Sebelum Muat Ulang B1')
        await page.locator('button:has-text("Posting Retur Supplier")').click()
        await page.locator('text=RET-2026-0006 >> visible=true').first().waitFor()
        assert.equal(
            await page.evaluate(() => localStorage.getItem('inventory.poGrAction.pending.v1:supplier_return:u8:c10:r104')),
            null
        )

        // With events STILL held, Tab B clicks Panel "Muat Ulang" -> detects changed marker BEFORE GET completes, wipes draft, loads latest
        const postsBeforeMuatUlang = backend.getCapturedReturnPosts().length
        await Promise.all([
            tabB.waitForResponse((res) => res.url().includes('/goods-receipts/104/supplier-returns') && res.url().includes('view=candidates') && res.status() === 200),
            tabBCandidatesPanel.getByRole('button', { name: 'Muat Ulang' }).click(),
        ])
        await tabB.getByText(/Kandidat & saldo Karantina terbaru telah dimuat/i).first().waitFor()
        assert.equal(await tabB.locator(p1QtySelector).inputValue(), '', 'Tab B qty draft must be cleared by Muat Ulang after external confirmation')
        assert.equal(await tabB.locator('#sr-reason').inputValue(), '', 'Tab B reason draft must be cleared by Muat Ulang')
        assert.equal(await tabB.locator('#sr-dispatch-ref').inputValue(), '', 'Tab B dispatch ref must be cleared by Muat Ulang')
        // Clicking submit now cannot post the old draft (0 POST!)
        await tabB.locator('button:has-text("Posting Retur Supplier")').click()
        await tabB.getByText(/Alasan retur ke supplier wajib diisi/i).first().waitFor()
        assert.equal(backend.getCapturedReturnPosts().length, postsBeforeMuatUlang, 'Muat Ulang cleared draft -> submit attempt must trigger 0 POST')

        // P1c repeat with GET held & failing 500 -> reload -> follow-up POST with NEW UUID
        await tabB.locator(p1QtySelector).fill('1')
        await tabB.locator('#sr-reason').fill('Draft Muat Ulang B2 Held 500')
        await page.locator(p1QtySelector).fill('1')
        await page.locator('#sr-reason').fill('Tab A Posting RET-0007 Sebelum B2 Muat Ulang')
        await page.locator('button:has-text("Posting Retur Supplier")').click()
        await page.locator('text=RET-2026-0007 >> visible=true').first().waitFor()
        const tabA0007Uuid = backend.getCapturedReturnPosts()[backend.getCapturedReturnPosts().length - 1].body.client_request_id

        let releaseMuatUlang500
        await tabB.route('**/api/v1/inventory/companies/10/goods-receipts/104/supplier-returns*', async (route) => {
            const url = new URL(route.request().url())
            if (route.request().method() === 'GET' && url.searchParams.get('view') === 'candidates') {
                await new Promise((resolve) => { releaseMuatUlang500 = resolve })
                return route.fulfill({
                    status: 500,
                    contentType: 'application/json',
                    body: JSON.stringify({ success: false, message: 'Gagal memuat kandidat pasca Muat Ulang (500).' }),
                })
            }
            return route.fallback()
        })

        const postsBeforeMuatUlang500 = backend.getCapturedReturnPosts().length
        await tabBCandidatesPanel.getByRole('button', { name: 'Muat Ulang' }).click()
        await tabB.getByText(/Konfirmasi retur supplier RET-2026-0007 dari tab lain terdeteksi/i).first().waitFor()
        assert.equal(await tabB.locator(p1QtySelector).count(), 0, 'Old draft inputs must be gone while Muat Ulang GET is held')
        assert.equal(backend.getCapturedReturnPosts().length, postsBeforeMuatUlang500, '0 POST while Muat Ulang GET is held')

        if (releaseMuatUlang500) releaseMuatUlang500()
        await tabB.getByText(/Gagal memuat kandidat pasca Muat Ulang/i).first().waitFor()
        await tabB.getByRole('button', { name: 'Muat Ulang Kandidat Terbaru' }).waitFor()
        assert.equal(await tabB.locator(p1QtySelector).count(), 0, 'Guard must remain locked after Muat Ulang GET 500')
        assert.equal(backend.getCapturedReturnPosts().length, postsBeforeMuatUlang500, '0 POST after failed Muat Ulang GET 500')

        await tabB.unroute('**/api/v1/inventory/companies/10/goods-receipts/104/supplier-returns*')
        await tabB.getByRole('button', { name: 'Muat Ulang Kandidat Terbaru' }).click()
        await tabB.locator(p1QtySelector).waitFor()
        await tabB.locator(p1QtySelector).fill('1')
        await tabB.locator('#sr-reason').fill('Retur Lanjutan Pasca Muat Ulang')
        await tabB.locator('button:has-text("Posting Retur Supplier")').click()
        await tabB.locator('text=RET-2026-0008 >> visible=true').first().waitFor()
        assert.equal(backend.getCapturedReturnPosts().length, postsBeforeMuatUlang500 + 1, 'Exactly 1 follow-up POST after fresh reload')
        const tabBMuatUlangUuid = backend.getCapturedReturnPosts()[postsBeforeMuatUlang500].body.client_request_id
        assert.notEqual(tabBMuatUlangUuid, tabA0007Uuid, 'Follow-up POST after Muat Ulang must use a distinct new UUID')

        console.log(`S6P5 P1 [${vp.name}] verified: tabA=${tabAUuid} (RET-2026-0003), tabB_followup=${tabBUuid} (RET-2026-0004), p1b_confirm=RET-2026-0005, postCountAfterHeld=${p1PostsBeforeA + 1}, postCountAfterStaleClick=${postsBeforeStaleClick}, postCountAfterMuatUlang=${postsBeforeMuatUlang}, postCountAfterMuatUlang500=${postsBeforeMuatUlang500}, tabBMuatUlangUuid=${tabBMuatUlangUuid} (RET-2026-0008)`)
        await tabB.evaluate(() => { window.__s6HoldEvents = false })
        await tabB.close()

        assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
            false,
            `${vp.name}: P1/P2 overflow`
        )

        if (vp.runFullExtended) {
            // 7. Pagination & Shared quarantine_allocation_key limit & single-location guard on GR #102
            await page.evaluate(() =>
                window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 102 } })
            )
            await page.locator('#sr-candidates-per-page').selectOption('2')
            await page.locator('text=LOT-SHARED-1 >> visible=true').first().waitFor()
            // Flip to page 2 -> see LOT-KAR2 (loc 56)
            await page.getByRole('button', { name: '2' }).first().click()
            await page.locator('text=LOT-KAR2 >> visible=true').first().waitFor()
            // Flip back to page 1
            await page.getByRole('button', { name: '1' }).first().click()
            await page.locator('#sr-qty-601').fill('3')
            await page.locator('#sr-qty-602').fill('3')
            await page.locator('#sr-reason').fill('Uji batas gabungan')
            const postsBeforeSharedCheck = backend.getCapturedReturnPosts().length
            await page.locator('button:has-text("Posting Retur Supplier")').click()
            await page.getByText(/melebihi saldo Karantina tersedia/i).first().waitFor()
            assert.equal(backend.getCapturedReturnPosts().length, postsBeforeSharedCheck, 'Combined allocation overflow must make 0 POST')

            // Single-location check: page 2 row (loc 56) is disabled because loc 55 selected on page 1
            await page.getByRole('button', { name: '2' }).first().click()
            assert.equal(await page.locator('#sr-qty-603').isDisabled(), true)
            await page.getByText(/Lokasi Karantina berbeda dengan baris terpilih/i).first().waitFor()

            // Fix to valid combined sum 3 + 2 = 5 kg on page 1
            await page.getByRole('button', { name: '1' }).first().click()
            await page.locator('#sr-qty-602').fill('2')

            // 8. 422 Inactive location unlocks form cleanly + reloads candidate badge
            backend.force422InactiveLocationOnce()
            await page.locator('button:has-text("Posting Retur Supplier")').click()
            await page.getByText(/Lokasi Karantina tidak aktif saat ini/i).first().waitFor()
            assert.equal(await page.locator('#sr-reason').isDisabled(), false, 'First-attempt 422 must unlock form')

            // 9. Read-only user without post/reverse/stock permissions
            await page.evaluate((u) => window.setAuthUser(u), readOnlyUser)
            await page.evaluate(() =>
                window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } })
            )
            await page.locator('text=RET-2026-0001 >> visible=true').first().waitFor()
            await page.getByText(/memerlukan izin.*goods-receipts\.supplier-return\.post/i).waitFor()
            assert.equal(await page.locator('button:has-text("Posting Retur Supplier")').count(), 0)
            assert.equal(await page.locator('button:has-text("Balikkan Retur")').count(), 0)
            // Plain text Posting Stok without RouterLink
            assert.equal(await page.locator('a:has-text("Posting Stok #")').count(), 0)

            // 10. Stock History deep-link navigation check for full user
            await page.evaluate((u) => window.setAuthUser(u), fullUser)
            await page.evaluate(() =>
                window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } })
            )
            await page.locator('a:has-text("Posting Stok #") >> visible=true').first().click()
            await page.getByText(/Detail Posting Mutasi/i).waitFor()
            await page.getByRole('dialog').getByText(/Retur Supplier/i).waitFor()
            await page.getByRole('dialog').getByRole('button', { name: 'Tutup' }).first().click()
            await page.getByRole('heading', { name: 'Stok Gudang' }).waitFor()

            // 11. Two-tab near-simultaneous submit coordination + lost response recovery on GR #102
            await page.evaluate(() =>
                window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 102 } })
            )
            await page.locator('#sr-qty-601').waitFor()
            const tabB = await context.newPage()
            tabB.on('pageerror', (err) => pageErrors.push(`TabB: ${err}`))
            await tabB.goto(baseUrl, { waitUntil: 'networkidle' })
            await tabB.evaluate((u) => window.setAuthUser(u), fullUser)
            await tabB.evaluate(() =>
                window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 102 } })
            )
            await tabB.locator('#sr-qty-601').waitFor()

            const postsBeforeDual = backend.getCapturedReturnPosts().length
            backend.delayNextReturnPost(350)
            await page.locator('#sr-qty-601').fill('1')
            await page.locator('#sr-reason').fill('Tab A Submit')
            await tabB.locator('#sr-qty-601').fill('1')
            await tabB.locator('#sr-reason').fill('Tab B Submit')

            await Promise.all([
                page.locator('button:has-text("Posting Retur Supplier")').click(),
                (async () => {
                    await new Promise((r) => setTimeout(r, 80))
                    await tabB.locator('button:has-text("Posting Retur Supplier")').click()
                })(),
            ])
            await page.locator('text=RET-2026-0009 >> visible=true').first().waitFor()
            assert.equal(backend.getCapturedReturnPosts().length, postsBeforeDual + 1, 'Dual-tab concurrent submit must produce at most 1 POST')
            await tabB.close()

            // 12. Lost response (503) on POST -> reload (GET misses) -> 409 stays locked -> Retry original UUID -> 200 confirmed
            await page.evaluate(() =>
                window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 102 } })
            )
            await page.locator('#sr-qty-601').fill('1.5')
            await page.locator('#sr-reason').fill('Uji lost response retry')
            const preLostCount = backend.getCapturedReturnPosts().length
            backend.commitThen503ReturnOnce()
            await page.locator('button:has-text("Posting Retur Supplier")').click()
            await page.getByText(/Mode Pemulihan Idempoten Retur Supplier Aktif/i).waitFor()
            const firstLostUuid = backend.getCapturedReturnPosts()[preLostCount].body.client_request_id

            // Reload while server GET hides that UUID -> 0 auto-POST, snapshot stays locked with original UUID
            backend.setHiddenReturnUuid(firstLostUuid)
            await page.reload({ waitUntil: 'networkidle' })
            await page.evaluate((u) => window.setAuthUser(u), fullUser)
            await page.evaluate(() =>
                window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 102 } })
            )
            await page.getByRole('button', { name: 'Coba Ulang Retur Supplier' }).waitFor()
            assert.equal(backend.getCapturedReturnPosts().length, preLostCount + 1, 'Reload must be strictly read-only (0 auto-POST)')

            // Test 409 on retry keeps snapshot & original UUID locked
            backend.force409NextReturnOnce()
            await page.getByRole('button', { name: 'Coba Ulang Retur Supplier' }).click()
            await page.getByText(/409/).first().waitFor()
            assert.equal(await page.getByRole('button', { name: 'Coba Ulang Retur Supplier' }).count(), 1)

            // Retry now succeeds via 200 idempotent replay with exact identical UUID + payload
            backend.setHiddenReturnUuid(null)
            await page.getByRole('button', { name: 'Coba Ulang Retur Supplier' }).click()
            await page.getByRole('button', { name: 'Posting Retur Supplier' }).waitFor()
            assert.equal(backend.getCapturedReturnPosts().length, preLostCount + 3)
            assert.deepEqual(
                backend.getCapturedReturnPosts()[preLostCount].body,
                backend.getCapturedReturnPosts()[preLostCount + 2].body,
                'Retry after 503 & 409 must send exact original UUID & payload'
            )

            // Also verify History pagination (per_page=2) on GR #102 now that 2+ returns exist!
            await Promise.all([
                page.waitForResponse((res) => res.url().includes('/supplier-returns') && res.url().includes('view=history') && res.url().includes('per_page=2')),
                page.locator('#sr-history-per-page').selectOption('2'),
            ])
            assert.equal(
                backend.getCapturedQueryParams().some((q) => q.receiptId === 102 && q.view === 'history' && q.per_page === 2),
                true,
                'History must pass view=history & per_page=2'
            )

            // 13. Lost response (503) on Supplier Return Reversal -> reload (GET lacks reversal_client_request_id) -> Coba Ulang Reversal with identical UUID!
            await page.evaluate(() =>
                window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } })
            )
            await page.locator('tr:has-text("RET-2026-0001") button:has-text("Balikkan Retur")').first().click()
            const revModal = page.getByRole('dialog')
            await revModal.waitFor()
            const preRevLostCount = backend.getCapturedReturnReversals().length
            await revModal.locator('#po-gr-reversal-reason').fill('Uji lost response reversal')
            await revModal.locator('#sr-reversal-quarantine-confirm').check()
            backend.commitThen503ReverseOnce({ hideUuidOnGetId: 701 })
            await revModal.getByRole('button', { name: 'Konfirmasi Reversal' }).click()
            await revModal.getByText(/Hasil reversal belum pasti/i).first().waitFor()
            const firstRevUuid = backend.getCapturedReturnReversals()[preRevLostCount].body.client_request_id

            // Reload while GET omits reversal_client_request_id -> snapshot must stay locked!
            await page.reload({ waitUntil: 'networkidle' })
            await page.evaluate((u) => window.setAuthUser(u), fullUser)
            await page.evaluate(() =>
                window.navigateTo({ name: 'user.inventory.po-goods-receipts.detail', params: { companyId: 10, receiptId: 101 } })
            )
            await page.locator('tr:has-text("RET-2026-0001") button:has-text("Coba Ulang Reversal")').first().waitFor()
            assert.equal(backend.getCapturedReturnReversals().length, preRevLostCount + 1, 'Reload reversal must be strictly read-only')
            await page.locator('tr:has-text("RET-2026-0001") button:has-text("Coba Ulang Reversal")').first().click()
            const revRetryModal = page.getByRole('dialog')
            await revRetryModal.getByRole('button', { name: 'Coba Ulang Reversal' }).click()
            await revRetryModal.waitFor({ state: 'detached' })
            assert.equal(backend.getCapturedReturnReversals().length, preRevLostCount + 2)
            assert.equal(backend.getCapturedReturnReversals()[preRevLostCount + 1].body.client_request_id, firstRevUuid)

            // 14. Inventory Home & GoodsReceiptListView (Direct Purchase & BAST) regression
            await page.evaluate(() => window.navigateTo({ name: 'user.inventory' }))
            await page.getByRole('heading', { name: 'Gudang & Persediaan' }).waitFor()
            await page.evaluate(() => window.navigateTo({ name: 'user.inventory.goods-receipts' }))
            await page.locator('text=GRN-DP-0501 >> visible=true').first().waitFor()
            await page.getByRole('button', { name: /Serah Terima Borongan \(BAST\)/i }).waitFor()
        }

        assert.deepEqual(pageErrors, [], `Zero uncaught page errors expected on ${vp.name}`)
        console.log(`PASS S6P5 [${vp.name} ${vp.width}x${vp.height}]`)
        await context.close()
    }
} finally {
    if (browser) await browser.close()
    await server.close()
}
