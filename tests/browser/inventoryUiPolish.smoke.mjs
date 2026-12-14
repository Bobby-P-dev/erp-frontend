// Targeted Playwright regression suite for Inventory UI polish:
// 1. GoodsReceiptListView load error vs empty state + retry preserving active search, filters & page.
// 2. Removed "Total Fisik Unit Diterima" KPI card (3-card grid) + unit-preserving item breakdown (no unit mixing).
// 3. PO GR Detail back-navigation from QC & Exim queues (preserving search, filter, location, page, company across reload),
//    permission-safe direct link / unauthorized-origin fallback, and role-gated "Lihat PO" link.
// 4. GoodsReceiptListView read-only Preview modal: loading, 500 error + retry, 403 error hiding detail link,
//    account/company context switch guard, Escape/Tutup focus restoration, and "Buka Detail Lengkap".
// 5. Warehouse master: employee assignment editing, company scope, and stale update recovery.
//
// Desktop (1440x960) & Mobile (390x844), zero pageerror, zero horizontal page overflow, keyboard navigation.

import assert from 'node:assert/strict'
import { createServer } from 'vite'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const harness = `
import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createMemoryHistory, RouterView } from 'vue-router'
import { registerRouterGuards } from '/src/routers/guards.js'
import InventoryHomeView from '/src/views/inventory/InventoryHomeView.vue'
import GoodsReceiptListView from '/src/views/inventory/GoodsReceiptListView.vue'
import GoodsReceiptDetailView from '/src/views/inventory/GoodsReceiptDetailView.vue'
import QcInspectionQueueView from '/src/views/inventory/QcInspectionQueueView.vue'
import EximCustomsQueueView from '/src/views/inventory/EximCustomsQueueView.vue'
import PoGoodsReceiptDetailView from '/src/views/inventory/PoGoodsReceiptDetailView.vue'
import PurchaseOrderDetailView from '/src/views/purchasing/PurchaseOrderDetailView.vue'
import WarehouseMasterView from '/src/views/admin/master/WarehouseMasterView.vue'
import Feedback from '/src/components/ui/GlobalAlertDialog.vue'
import { Toaster } from '/src/components/ui/sonner/index.js'
import { useAuthStore } from '/src/stores/auth.js'
import api from '/src/services/api.js'
import '/src/style.css'

api.defaults.baseURL = location.origin

const placeholder = (label) => ({ render: () => h('div', { class: 'p-6 text-sm text-slate-700' }, label) })

const router = createRouter({
    history: createMemoryHistory(),
    routes: [
        { path: '/', name: 'user.dashboard', component: placeholder('Dashboard Fallback'), meta: { requiresAuth: true } },
        { path: '/login', name: 'login', component: placeholder('Login Page'), meta: { guest: true } },
        { path: '/admin/dashboard', name: 'admin.dashboard', component: placeholder('Admin Dashboard') },
        { path: '/admin/master/warehouses', name: 'admin.master.warehouses', component: WarehouseMasterView, meta: { requiresAuth: true } },
        { path: '/purchasing/orders', name: 'user.purchasing.orders', component: placeholder('PO List'), meta: { requiresAuth: true, permission: 'rfq.read' } },
        { path: '/purchasing/orders/:id', name: 'user.purchasing.orders.detail', component: PurchaseOrderDetailView, meta: { requiresAuth: true, permission: 'rfq.read' } },
        { path: '/purchasing/direct-purchases/:id', name: 'user.purchasing.direct.detail', component: placeholder('Direct Purchase Detail'), meta: { requiresAuth: true } },
        { path: '/purchasing/rfqs/:id', name: 'user.purchasing.rfq.detail', component: placeholder('RFQ Detail'), meta: { requiresAuth: true } },
        { path: '/inventory', name: 'user.inventory', component: InventoryHomeView, meta: { requiresAuth: true } },
        { path: '/inventory/goods-receipts', name: 'user.inventory.goods-receipts', component: GoodsReceiptListView, meta: { requiresAuth: true } },
        { path: '/inventory/goods-receipts/:id', name: 'user.inventory.goods-receipts.detail', component: GoodsReceiptDetailView, meta: { requiresAuth: true } },
        { path: '/inventory/stock', name: 'user.inventory.stock', component: placeholder('Stock Workspace'), meta: { requiresAuth: true } },
        { path: '/inventory/qc/queue', name: 'user.inventory.qc.queue', component: QcInspectionQueueView, meta: { requiresAuth: true } },
        { path: '/inventory/exim/customs-queue', name: 'user.inventory.exim.customs-queue', component: EximCustomsQueueView, meta: { requiresAuth: true } },
        { path: '/inventory/companies/:companyId/goods-receipts/:receiptId', name: 'user.inventory.po-goods-receipts.detail', component: PoGoodsReceiptDetailView, meta: { requiresAuth: true } },
        { path: '/inventory/companies/:companyId/shipments/:shipmentId/record-receipt', name: 'user.inventory.po-goods-receipts.record', component: placeholder('Record GR'), meta: { requiresAuth: true } },
    ],
})
registerRouterGuards(router)

const pinia = createPinia()
const app = createApp({
    render: () => h('div', { class: 'min-h-screen bg-[#f8fafc]' }, [
        h('main', { class: 'mx-auto max-w-[1380px] p-4 sm:p-6' }, [h(RouterView)]),
        h(Feedback),
        h(Toaster),
    ]),
})
app.use(pinia).use(router)

window.setAuthUser = (user) => {
    const auth = useAuthStore(pinia)
    auth.setAuth(user, user?.employee || null)
}
window.navigateTo = async (to) => {
    await router.push(to)
}
window.getRouteSnapshot = () => ({
    name: router.currentRoute.value.name,
    params: router.currentRoute.value.params,
    query: router.currentRoute.value.query,
    fullPath: router.currentRoute.value.fullPath,
})

router.isReady().then(() => {
    app.mount('#app')
})
`

function makeUser(id, { companyId = 10, roles = [], permissions = [], accountType = 'employee' } = {}) {
    return {
        id,
        name: `User ${id}`,
        email: `u${id}@test.local`,
        account_type: accountType,
        roles: roles.map((name) => ({ name })),
        all_permissions: permissions,
        employee: accountType === 'employee'
            ? { id, company_id: companyId, is_active: true, company: { id: companyId, code: `PT-${companyId}`, name: `Perusahaan ${companyId}` } }
            : null,
    }
}

function createApiFixture() {
    const state = {
        listRequests: [],
        detailRequests: [],
        qcQueueRequests: [],
        eximQueueRequests: [],
        failNextList: false,
        emptyOnNextList: false,
        failDetailMode: null, // null | '500' | '403' | 'hold'
        heldDetailResolver: null,
        assignmentIds: [31],
        assignmentWrites: [],
    }
    const employees = [
        { id: 31, company_id: 11, name: 'Pegawai Lama', nik: 'P031', is_active: true },
        { id: 32, company_id: 11, name: 'Pegawai Produksi', nik: 'P032', is_active: true },
        { id: 33, company_id: 11, name: 'Pegawai Tambahan', nik: 'P033', is_active: true },
    ]

    const sampleGr501 = {
        id: 501,
        grn_number: 'GRN-DP-2026-0501',
        receipt_date: '2026-11-29',
        delivery_note_number: 'SJ-POL-501',
        shipping_carrier: 'JNE Cargo',
        status: 'completed',
        handover_status: 'pending_pickup',
        notes: 'Barang dicek lengkap saat tiba.',
        received_by_user: { id: 1, name: 'Dedi Gudang' },
        direct_purchase_id: 71,
        direct_purchase: {
            id: 71,
            dp_number: 'DP-2026-0071',
            merchant_name: 'Toko Teknik Jaya',
            purchase_channel: 'direct_supplier',
            supplier: { id: 3, name: 'PT Polimer Nusantara' },
        },
        purchase_requisition: {
            id: 41,
            pr_number: 'PR-2026-0041',
            requester: { id: 9, name: 'Rina Pemohon' },
            requester_name: 'Rina Pemohon',
        },
        items: [
            {
                id: 1,
                item_description: 'Baut Stainless M8',
                quantity_ordered: 100,
                quantity_received: 100,
                quantity_accepted: 100,
                quantity_rejected: 0,
                unit: { id: 1, code: 'PCS', name: 'Pieces' },
            },
            {
                id: 2,
                item_description: 'Grease Industri NLGI-2',
                quantity_ordered: 3,
                quantity_received: 3,
                quantity_accepted: 2.5,
                quantity_rejected: 0.5,
                rejection_reason: 'Segel kaleng penyok',
                unit: { id: 2, code: 'KG', name: 'Kilogram' },
            },
        ],
    }

    const json = (route, body, status = 200) => route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body),
    })

    async function handleRoute(route) {
        const req = route.request()
        const url = new URL(req.url())
        const path = url.pathname

        if (path.endsWith('/api/v1/companies') || path.endsWith('/api/v1/companies/search')) {
            return json(route, {
                data: [
                    { id: 10, code: 'PT-10', name: 'Perusahaan 10' },
                    { id: 11, code: 'PT-11', name: 'Perusahaan 11' },
                ],
            })
        }

        if (path.endsWith('/api/v1/inventory/goods-receipts')) {
            const params = Object.fromEntries(url.searchParams.entries())
            state.listRequests.push(params)
            if (state.failNextList) {
                state.failNextList = false
                return json(route, { message: 'Koneksi API Penerimaan Barang terputus.' }, 500)
            }
            if (state.emptyOnNextList) {
                state.emptyOnNextList = false
                return json(route, {
                    data: [],
                    meta: { current_page: Number(params.page || 1), last_page: 2, total: 0, per_page: 10, from: 0, to: 0 },
                    counts: { total: 12, pending_pickup: 7, handed_over: 5 },
                })
            }
            const pageNum = Number(params.page || 1)
            const row = pageNum === 2
                ? { ...sampleGr501, id: 502, grn_number: 'GRN-DP-2026-0502', handover_status: 'handed_over' }
                : sampleGr501
            return json(route, {
                data: [row],
                meta: { current_page: pageNum, last_page: 2, total: 12, per_page: 10, from: pageNum === 1 ? 1 : 11, to: pageNum === 1 ? 1 : 12 },
                counts: { total: 12, pending_pickup: 7, handed_over: 5 },
            })
        }

        const grDetailMatch = path.match(/\/api\/v1\/inventory\/goods-receipts\/(\d+)$/)
        if (grDetailMatch) {
            const id = Number(grDetailMatch[1])
            state.detailRequests.push(id)
            if (state.failDetailMode === '500') {
                state.failDetailMode = null
                return json(route, { message: 'Detail GR gagal dimuat dari server.' }, 500)
            }
            if (state.failDetailMode === '403') {
                state.failDetailMode = null
                return json(route, { message: 'Anda tidak berwenang melihat detail GR ini.' }, 403)
            }
            if (state.failDetailMode === 'hold') {
                state.failDetailMode = null
                await new Promise((resolve) => {
                    state.heldDetailResolver = resolve
                })
                return json(route, { data: { ...sampleGr501, id, grn_number: 'GRN-LEAK-CHECK' } })
            }
            return json(route, { data: { ...sampleGr501, id } })
        }

        const whMatch = path.match(/\/api\/v1\/inventory\/companies\/(\d+)\/warehouses$/)
        if (whMatch) {
            const cId = Number(whMatch[1])
            return json(route, {
                data: [{ id: cId === 11 ? 20 : 10, code: `WH-${cId}`, name: `Gudang ${cId}`, is_active: true }],
            })
        }

        if (path.endsWith('/default-receiving-destination')) return json(route, { data: null })

        if (path === '/api/v1/employee/get-all') {
            const companyId = url.searchParams.get('filter[company_id]')
            assert.equal(companyId, '11')
            assert.equal(url.searchParams.get('filter[is_active]'), '1')
            const search = url.searchParams.get('search')?.toLowerCase()
            const matching = employees.filter((employee) => !search
                || employee.name.toLowerCase().includes(search) || employee.nik.toLowerCase().includes(search))
            return json(route, { data: matching, meta: { current_page: 1, last_page: 1 } })
        }

        if (path.endsWith('/employee-assignments')) {
            assert.equal(path, '/api/v1/inventory/companies/11/warehouses/20/employee-assignments')
            if (req.method() === 'PUT') {
                const body = req.postDataJSON()
                state.assignmentWrites.push(body)
                if (body.expected_employee_ids.join() !== state.assignmentIds.join()) {
                    return json(route, { message: 'Daftar penugasan sudah berubah. Muat ulang sebelum menyimpan.' }, 409)
                }
                state.assignmentIds = body.employee_ids
            }
            return json(route, { data: state.assignmentIds.map((id) => ({
                employee_id: id,
                employee: employees.find((employee) => employee.id === id),
            })) })
        }

        const locMatch = path.match(/\/api\/v1\/inventory\/companies\/(\d+)\/warehouses\/(\d+)\/locations$/)
        if (locMatch) {
            const cId = Number(locMatch[1])
            return json(route, {
                data: [
                    { id: cId === 11 ? 22 : 12, code: cId === 11 ? 'QC-11' : 'QC-10', name: `Lokasi QC ${cId}`, type: 'quality_control', is_active: true },
                ],
            })
        }

        const qcMatch = path.match(/\/api\/v1\/inventory\/companies\/(\d+)\/qc-queue$/)
        if (qcMatch) {
            const cId = Number(qcMatch[1])
            const params = Object.fromEntries(url.searchParams.entries())
            state.qcQueueRequests.push({ companyId: cId, params })
            const pageNum = Number(params.page || 1)
            return json(route, {
                data: [{
                    id: 601,
                    goods_receipt_id: 901,
                    grn_number: `GRN-QC-C${cId}-P${pageNum}`,
                    receipt_date: '2026-11-29',
                    po_number: 'PO-2026-0888',
                    shipment_number: 'SHP-888',
                    supplier_name: 'PT Pemasok Uji',
                    item_description: `Material QC ${params.search || 'Umum'}`,
                    lot_number: 'LOT-ABS-B',
                    unit_code: 'KG',
                    unit_name: 'Kilogram',
                    qc_required: true,
                    qc_requirement_status: 'required',
                    customs_status: 'pending',
                    quantity_receiving_held: '0.0000',
                    quantity_qc_pending: '15.0000',
                    quantity_qc_passed: '0.0000',
                    quantity_quarantine_held: '0.0000',
                    quantity_released: '0.0000',
                    stock_allocations: [],
                }],
                meta: { current_page: pageNum, last_page: 2, total: 20, per_page: 15 },
            })
        }

        const eximMatch = path.match(/\/api\/v1\/inventory\/companies\/(\d+)\/goods-receipt-details$/)
        if (eximMatch) {
            const cId = Number(eximMatch[1])
            const params = Object.fromEntries(url.searchParams.entries())
            state.eximQueueRequests.push({ companyId: cId, params })
            const pageNum = Number(params.page || 1)
            return json(route, {
                data: [{
                    id: 701,
                    goods_receipt_id: 902,
                    grn_number: `GRN-EX-C${cId}-P${pageNum}`,
                    receipt_date: '2026-11-28',
                    po_number: 'PO-2026-0889',
                    shipment_number: 'SHP-889',
                    item_description: 'Resin Exim Test',
                    lot_number: 'LOT-EX-1',
                    is_stock_tracked: true,
                    qc_required: false,
                    qc_requirement_status: 'not_required',
                    quantity_accepted: '30.0000',
                    quantity_held: '0.0000',
                    unit_code: 'KG',
                    unit_name: 'Kilogram',
                    supplier_customs_document_number: 'REF-BC-1',
                    customs_document_number: 'BC-4.0-900',
                    customs_status: params.customs_status || 'assigned',
                    version: 1,
                    is_customs_locked: false,
                    can_edit_customs: true,
                }],
                meta: { current_page: pageNum, last_page: 2, total: 20, per_page: 15 },
            })
        }

        const poGrMatch = path.match(/\/api\/v1\/inventory\/companies\/(\d+)\/goods-receipts\/(\d+)$/)
        if (poGrMatch) {
            const cId = Number(poGrMatch[1])
            const receiptId = Number(poGrMatch[2])
            return json(route, {
                data: {
                    id: receiptId,
                    company_id: cId,
                    grn_number: `GRN-PO-${receiptId}`,
                    purchase_order_id: 55,
                    po_number: 'PO-2026-0055',
                    purchase_order_shipment_id: 12,
                    shipment_number: 'SHP-12',
                    receipt_date: '2026-11-29',
                    status: 'completed',
                    posting_status: 'posted',
                    receiving_destination: { warehouse_code: 'WH-A', warehouse_name: 'Gudang A', location_code: 'REC-A', location_name: 'Penerimaan A' },
                    items: [],
                    stock_releases: [],
                    qc_transfers: [],
                },
            })
        }

        const poDetailMatch = path.match(/\/api\/v1\/purchase-orders\/(\d+)$/)
        if (poDetailMatch) {
            return json(route, {
                data: {
                    id: Number(poDetailMatch[1]),
                    company_id: 10,
                    po_number: 'PO-2026-0055',
                    status: 'acknowledged',
                    status_label: 'Dikonfirmasi Vendor',
                    currency: 'IDR',
                    po_date: '2026-11-25',
                    supplier: { id: 3, name: 'PT Polimer Nusantara' },
                    items: [],
                },
            })
        }

        return json(route, { data: [], shipments: [], meta: { current_page: 1, last_page: 1, total: 0 } })
    }

    return { state, handleRoute }
}

const server = await createServer({
    root: process.cwd(),
    server: { port: 0, host: '127.0.0.1' },
    plugins: [{
        name: 'inventory-ui-polish-smoke',
        resolveId: (id) => (id === 'virtual:inv-polish' ? '\0virtual:inv-polish' : null),
        load: (id) => (id === '\0virtual:inv-polish' ? harness : null),
        configureServer(srv) {
            srv.middlewares.use('/__inv_polish', (_req, res) => {
                res.setHeader('Content-Type', 'text/html')
                res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="/@id/virtual:inv-polish"></script></body></html>')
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
    const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/__inv_polish`

    for (const viewport of [{ name: 'desktop', width: 1440, height: 960 }, { name: 'mobile', width: 390, height: 844 }]) {
        const fixture = createApiFixture()
        const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } })
        const page = await context.newPage()
        page.setDefaultTimeout(12000)
        const pageErrors = []
        page.on('pageerror', (err) => pageErrors.push(err.message))
        await page.route('**/api/**', (route) => fixture.handleRoute(route))

        await page.goto(baseUrl)
        await page.waitForFunction(() => typeof window.setAuthUser === 'function')

        const superAdmin = makeUser(1, { companyId: 10, roles: ['Super Admin'] })
        await page.evaluate((u) => window.setAuthUser(u), superAdmin)

        // 1 + 2. GoodsReceiptListView: KPI 3 cards only, unit-aware quantities, fail on page 2 + search + filter -> retry retains ALL active context!
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.goods-receipts', query: { view: 'direct-purchase' } }))
        await page.locator('text=GRN-DP-2026-0501').first().waitFor()
        assert.equal(await page.getByText('Total Fisik Unit Diterima').count(), 0, 'Total Fisik Unit Diterima KPI must be removed')
        await page.getByText('100 PCS Baik').first().waitFor()
        await page.getByText('2,5 KG Baik').first().waitFor()
        await page.getByText('0,5 KG Ditolak').first().waitFor()
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${viewport.name}: GR list overflow`)

        // Apply filter + search, then fail navigating to page 2
        await page.getByLabel('Filter kondisi fisik').selectOption('completed')
        await Promise.all([
            page.waitForResponse((response) => {
                const url = new URL(response.url())
                return url.pathname === '/api/v1/inventory/goods-receipts'
                    && url.searchParams.get('search') === 'GRN-RETRY'
                    && url.searchParams.get('status') === 'completed'
            }),
            page.getByLabel('Cari penerimaan barang').fill('GRN-RETRY'),
        ])
        await page.locator('text=GRN-DP-2026-0501').first().waitFor()
        fixture.state.failNextList = true
        await page.getByRole('button', { name: '2', exact: true }).click()

        // Must render error message + Coba Lagi, NOT empty state
        await page.getByText('Koneksi API Penerimaan Barang terputus.').waitFor()
        assert.equal(await page.getByText(/Belum ada data penerimaan barang|Tidak ada penerimaan barang yang cocok/i).count(), 0)

        // Retry with server succeeding with empty list -> sends search=GRN-RETRY, status=completed, page=2, then shows empty state!
        fixture.state.emptyOnNextList = true
        await page.getByRole('button', { name: 'Coba Lagi' }).click()
        await page.getByText('Tidak ada penerimaan barang yang cocok dengan filter').waitFor()
        const retryReq = fixture.state.listRequests.at(-1)
        assert.equal(retryReq.search, 'GRN-RETRY')
        assert.equal(retryReq.status, 'completed')
        assert.equal(retryReq.page, '2')

        // Reset filter to reload sampleGr501 for preview tests
        await page.getByLabel('Filter kondisi fisik').selectOption('')
        await page.getByLabel('Cari penerimaan barang').fill('')
        await page.locator('text=GRN-DP-2026-0501').first().waitFor()

        // 3. Preview dialog: fail -> Coba Lagi -> read-only summary -> Escape restores focus -> 403 hides full link -> context switch closes cleanly -> Buka Detail Lengkap!
        fixture.state.failDetailMode = '500'
        const grOpener = page.getByRole('button', { name: 'GRN-DP-2026-0501', exact: true })
        await grOpener.focus()
        await page.keyboard.press('Enter')
        const previewDialog = page.getByRole('dialog')
        await previewDialog.getByText('Detail GR gagal dimuat dari server.').waitFor()
        await previewDialog.getByRole('button', { name: 'Coba Lagi' }).click()
        await previewDialog.getByRole('heading', { name: 'GRN-DP-2026-0501' }).waitFor()
        await previewDialog.getByText('SJ-POL-501').waitFor()
        await previewDialog.getByText('DP-2026-0071').waitFor()
        await previewDialog.getByText('PR-2026-0041').waitFor()
        const itemsContainer = viewport.name === 'desktop'
            ? previewDialog.locator('table')
            : previewDialog.locator('article')
        await itemsContainer.getByText('100 PCS').first().waitFor()
        await itemsContainer.getByText('2,5 KG').first().waitFor()
        await itemsContainer.getByText('0,5 KG').first().waitFor()
        await previewDialog.getByText('Sampai di Gudang (Belum Diambil)').first().waitFor()
        await previewDialog.getByRole('link', { name: 'Buka Detail Lengkap' }).waitFor()
        assert.equal(await previewDialog.evaluate((el) => el.scrollWidth > el.clientWidth), false, `${viewport.name}: Preview modal horizontal overflow`)

        // Keyboard Tab stays inside dialog & Escape restores focus to exact opener
        await page.keyboard.press('Tab')
        const focusInsideDialog = await previewDialog.evaluate((el) => el.contains(document.activeElement))
        assert.equal(focusInsideDialog, true, `${viewport.name}: Tab must keep focus inside preview dialog`)
        await page.keyboard.press('Escape')
        assert.equal(await page.getByRole('dialog').count(), 0)
        assert.equal(await page.locator('#app').evaluate((el) => el.inert), false)
        assert.equal(await grOpener.evaluate((el) => el === document.activeElement), true, 'Focus must return to GR opener after closing preview')

        // Eye icon preview opener + 403 error inside preview must hide Buka Detail Lengkap & restore focus on Tutup
        fixture.state.failDetailMode = '403'
        const eyeOpener = page.getByRole('button', { name: 'Lihat ringkasan GRN-DP-2026-0501' }).first()
        await eyeOpener.click()
        await previewDialog.getByText('Akses Detail Ditolak').waitFor()
        assert.equal(await previewDialog.getByRole('link', { name: 'Buka Detail Lengkap' }).count(), 0)
        await previewDialog.getByRole('button', { name: 'Tutup', exact: true }).click()
        assert.equal(await eyeOpener.evaluate((el) => el === document.activeElement), true, 'Focus must return to Eye opener after closing preview')

        // In-flight detail request followed by account/company context switch -> closes dialog & ignores stale response
        fixture.state.failDetailMode = 'hold'
        await grOpener.click()
        await previewDialog.getByText('Memuat ringkasan penerimaan barang…').waitFor()
        await page.evaluate((u) => window.setAuthUser(u), makeUser(2, { companyId: 11, roles: ['Super Admin'] }))
        assert.equal(await page.getByRole('dialog').count(), 0, 'Preview dialog must close when account/company context changes')
        if (fixture.state.heldDetailResolver) fixture.state.heldDetailResolver()
        await page.waitForTimeout(50)
        assert.equal(await page.getByText('GRN-LEAK-CHECK').count(), 0, 'Stale detail response after context switch must be ignored')

        // Open preview & click Buka Detail Lengkap -> navigates to full detail route without stuck inert
        await page.evaluate((u) => window.setAuthUser(u), superAdmin)
        await page.locator('text=GRN-DP-2026-0501').first().waitFor()
        await grOpener.click()
        await previewDialog.getByRole('link', { name: 'Buka Detail Lengkap' }).click()
        await page.getByRole('heading', { name: 'GRN-DP-2026-0501' }).waitFor()
        assert.equal(await page.locator('#app').evaluate((el) => el.inert), false)
        assert.equal((await page.evaluate(() => window.getRouteSnapshot())).name, 'user.inventory.goods-receipts.detail')

        // 4. QC Queue (company 11, stage qc_pending, location 22, search ABS-B, page 2) -> Detail GR -> simulated reload -> Kembali
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.qc.queue' }))
        await page.getByLabel('Pilih perusahaan').selectOption('11')
        await page.getByRole('tab', { name: 'Menunggu QC' }).click()
        await page.getByLabel('Filter lokasi gudang').selectOption('22')
        await page.getByLabel('Cari antrean QC').fill('ABS-B')
        await page.locator('text=GRN-QC-C11-P1 >> visible=true').first().waitFor()
        await page.getByRole('button', { name: '2', exact: true }).click()
        await page.locator('text=GRN-QC-C11-P2 >> visible=true').first().waitFor()

        // Open detail GR via GRN number or Buka Detail GR button
        await page.getByRole('link', { name: 'Buka Detail GR' }).first().click()
        await page.getByRole('heading', { name: 'GRN-PO-901' }).waitFor()
        const detailSnapFromQc = await page.evaluate(() => window.getRouteSnapshot())
        assert.equal(detailSnapFromQc.query.from, 'qc-queue')

        // Simulate full reload at same URL -> detail still renders, Lihat PO visible for Super Admin, Kembali returns with full QC state
        await page.evaluate(async ({ u, snap }) => {
            window.setAuthUser(u)
            await window.navigateTo({ name: 'user.dashboard' })
            await window.navigateTo({ name: snap.name, params: snap.params, query: snap.query })
        }, { u: superAdmin, snap: detailSnapFromQc })
        await page.getByRole('heading', { name: 'GRN-PO-901' }).waitFor()
        await page.getByRole('link', { name: 'Lihat PO' }).waitFor()

        fixture.state.qcQueueRequests.length = 0
        await page.getByRole('button', { name: 'Kembali' }).click()
        await page.locator('text=GRN-QC-C11-P2 >> visible=true').first().waitFor()
        assert.equal(await page.getByLabel('Pilih perusahaan').inputValue(), '11')
        assert.equal(await page.getByLabel('Filter lokasi gudang').inputValue(), '22')
        assert.equal(await page.getByLabel('Cari antrean QC').inputValue(), 'ABS-B')
        assert.equal(await page.getByRole('tab', { name: 'Menunggu QC' }).getAttribute('aria-selected'), 'true')
        const returnedQcReq = fixture.state.qcQueueRequests.at(-1)
        assert.equal(returnedQcReq.companyId, 11)
        assert.equal(returnedQcReq.params.stage, 'qc_pending')
        assert.equal(returnedQcReq.params.warehouse_location_id, '22')
        assert.equal(returnedQcReq.params.search, 'ABS-B')
        assert.equal(returnedQcReq.params.page, '2')

        // Exim Queue (company 11, status assigned, search BC-4.0, page 2) -> Detail GR -> Kembali
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.exim.customs-queue' }))
        await page.getByLabel('Pilih perusahaan').selectOption('11')
        await page.getByRole('tab', { name: /Sudah Ditetapkan/ }).click()
        await page.getByLabel('Cari antrean BC Exim').fill('BC-4.0')
        await page.locator('text=GRN-EX-C11-P1 >> visible=true').first().waitFor()
        await page.getByRole('button', { name: '2', exact: true }).click()
        await page.locator('text=GRN-EX-C11-P2 >> visible=true').first().waitFor()
        if (viewport.name === 'desktop') {
            await page.getByRole('link', { name: /Lihat detail GRN-EX-C11-P2/ }).click()
        } else {
            await page.getByRole('link', { name: 'Detail GR' }).first().click()
        }
        await page.getByRole('heading', { name: 'GRN-PO-902' }).waitFor()
        fixture.state.eximQueueRequests.length = 0
        await page.getByRole('button', { name: 'Kembali' }).click()
        await page.locator('text=GRN-EX-C11-P2 >> visible=true').first().waitFor()
        assert.equal(await page.getByLabel('Pilih perusahaan').inputValue(), '11')
        assert.equal(await page.getByLabel('Cari antrean BC Exim').inputValue(), 'BC-4.0')
        assert.equal(await page.getByRole('tab', { name: /Sudah Ditetapkan/ }).getAttribute('aria-selected'), 'true')
        const returnedEximReq = fixture.state.eximQueueRequests.at(-1)
        assert.equal(returnedEximReq.companyId, 11)
        assert.equal(returnedEximReq.params.customs_status, 'assigned')
        assert.equal(returnedEximReq.params.search, 'BC-4.0')
        assert.equal(returnedEximReq.params.page, '2')

        // Restricted user: QC-only without rfq.read -> Lihat PO hidden, unauthorized ?from=exim-queue falls back safely to QC Queue!
        const qcOnlyUser = makeUser(3, { companyId: 10, permissions: ['goods-receipts.qc.read', 'goods-receipts.qc.inspect'] })
        await page.evaluate(async (u) => {
            window.setAuthUser(u)
            await window.navigateTo({
                name: 'user.inventory.po-goods-receipts.detail',
                params: { companyId: 10, receiptId: 901 },
                query: { from: 'exim-queue', status: 'pending', page: '2' },
            })
        }, qcOnlyUser)
        await page.getByRole('heading', { name: 'GRN-PO-901' }).waitFor()
        assert.equal(await page.getByRole('link', { name: 'Lihat PO' }).count(), 0, 'Lihat PO must be hidden without PO read permission')
        await page.getByRole('button', { name: 'Kembali' }).click()
        await page.getByRole('heading', { name: /Antrean Inspeksi QC/ }).waitFor()
        assert.equal((await page.evaluate(() => window.getRouteSnapshot())).name, 'user.inventory.qc.queue')

        // SuperAdmin opening Lihat PO directly navigates to PO Delivery tab
        await page.evaluate(async (u) => {
            window.setAuthUser(u)
            await window.navigateTo({
                name: 'user.inventory.po-goods-receipts.detail',
                params: { companyId: 10, receiptId: 901 },
            })
        }, superAdmin)
        await page.getByRole('heading', { name: 'GRN-PO-901' }).waitFor()
        await page.getByRole('link', { name: 'Lihat PO' }).click()
        await page.getByRole('heading', { name: 'PO-2026-0055' }).waitFor()
        assert.equal((await page.evaluate(() => window.getRouteSnapshot())).name, 'user.purchasing.orders.detail')

        await page.evaluate(() => window.navigateTo({ name: 'admin.master.warehouses' }))
        await page.getByLabel('Perusahaan', { exact: true }).selectOption('11')
        await page.getByRole('button', { name: 'Kelola Penugasan' }).click()
        const assignments = page.getByRole('dialog', { name: 'Penugasan Pegawai' })
        await assignments.getByRole('button', { name: 'Hapus penugasan Pegawai Lama' }).waitFor()
        await assignments.getByRole('searchbox', { name: 'Cari nama atau NIK' }).fill('P032')
        await assignments.getByRole('button', { name: 'Cari', exact: true }).click()
        await assignments.getByRole('button', { name: 'Tambahkan Pegawai Produksi' }).click()

        // Another admin adds a third employee while the modal is open.
        fixture.state.assignmentIds = [31, 33]
        await assignments.getByRole('button', { name: 'Simpan Penugasan' }).click()
        await assignments.getByRole('alert').filter({ hasText: 'Daftar penugasan sudah berubah' }).waitFor()
        assert.deepEqual(fixture.state.assignmentIds, [31, 33])
        await assignments.getByRole('button', { name: 'Muat Ulang Daftar' }).click()
        await assignments.getByRole('button', { name: 'Hapus penugasan Pegawai Tambahan' }).waitFor()
        await assignments.getByRole('button', { name: 'Tambahkan Pegawai Produksi' }).click()
        await assignments.getByRole('button', { name: 'Simpan Penugasan' }).click()
        await page.getByRole('status').filter({ hasText: 'Penugasan pegawai tersimpan.' }).waitFor()
        assert.deepEqual(fixture.state.assignmentWrites, [
            { employee_ids: [31, 32], expected_employee_ids: [31] },
            { employee_ids: [31, 33, 32], expected_employee_ids: [31, 33] },
        ])

        await page.getByRole('button', { name: 'Kelola Penugasan' }).click()
        await assignments.getByRole('button', { name: 'Hapus penugasan Pegawai Produksi' }).waitFor()
        await assignments.getByRole('button', { name: 'Hapus penugasan Pegawai Lama' }).click()
        await assignments.getByRole('button', { name: 'Simpan Penugasan' }).click()
        await assignments.waitFor({ state: 'hidden' })
        assert.deepEqual(fixture.state.assignmentIds, [33, 32])

        const warehouseReader = makeUser(4, { companyId: 11, permissions: ['admin.read', 'warehouse-master.read'] })
        await page.evaluate((user) => window.setAuthUser(user), warehouseReader)
        assert.equal(await page.getByRole('button', { name: 'Kelola Penugasan' }).count(), 0)

        assert.deepEqual(pageErrors, [], `${viewport.name}: unexpected page errors: ${pageErrors.join('; ')}`)
        await context.close()
        console.log(`PASS [${viewport.name} ${viewport.width}x${viewport.height}] Inventory UI Polish Regression`)
    }
} finally {
    if (browser) await browser.close()
    await server.close()
}
