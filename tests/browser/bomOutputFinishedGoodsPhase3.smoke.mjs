// Targeted Playwright smoke suite for Inventory BOM Finished Goods Fase 3 — Validasi Produk Keluaran BOM & P3 Paginasi.
// Uses an in-process Vite server + stateful simulated API matching Laravel Fase 1-3 contracts (paginate 25).
// Desktop (1440x960) & Mobile (390x844).

import assert from 'node:assert/strict'
import { createServer } from 'vite'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const harness = `
import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createWebHistory, RouterView } from 'vue-router'
import { registerRouterGuards } from '/src/routers/guards.js'
import ManufacturingBomView from '/src/views/inventory/ManufacturingBomView.vue'
import { useAuthStore } from '/src/stores/auth.js'
import { dialogState, closeGlobalDialog } from '/src/composables/useFeedback.js'
import api from '/src/services/api.js'
import '/src/style.css'

api.defaults.baseURL = location.origin

const placeholder = (label) => ({ render: () => h('div', { class: 'p-6 text-sm text-slate-700' }, label) })

const router = createRouter({
    history: createWebHistory(),
    routes: [
        { path: '/', name: 'user.dashboard', component: placeholder('Dashboard'), meta: { requiresAuth: true } },
        { path: '/login', name: 'login', component: placeholder('Login'), meta: { guest: true } },
        { path: '/inventory', name: 'user.inventory', component: placeholder('Inventory Hub'), meta: { requiresAuth: true } },
        { path: '/inventory/boms', name: 'user.inventory.boms', component: ManufacturingBomView, meta: { requiresAuth: true } },
    ],
})

const app = createApp({ render: () => h(RouterView) })
const pinia = createPinia()
app.use(pinia)
const authStore = useAuthStore(pinia)
registerRouterGuards(router, authStore)

window.setSmokeUser = (u) => {
    authStore.user = u
    authStore.profile = u?.employee || null
    authStore.isAuthenticated = Boolean(u)
}
window.navigateTo = (loc) => router.push(loc)
window.getFeedbackDialog = () => ({
    isOpen: dialogState.value.isOpen,
    title: dialogState.value.title,
    text: dialogState.value.text,
    type: dialogState.value.type,
})
window.closeFeedbackDialog = () => closeGlobalDialog(true)

app.use(router)
router.isReady().then(() => app.mount('#app'))
`

function makeGate() {
    let entered
    let release
    const enteredPromise = new Promise((r) => { entered = r })
    const releasePromise = new Promise((r) => { release = r })
    return { entered, release, enteredPromise, releasePromise }
}

function createMockState() {
    const unitPcs = { id: 1, code: 'PCS', name: 'Pieces' }
    const unitKg = { id: 2, code: 'KG', name: 'Kilogram' }

    const companies = [
        { id: 1, code: 'PSI', name: 'PT Padma Soode' },
        { id: 2, code: 'PSB', name: 'PT Cabang Tanpa FG' },
        { id: 3, code: 'PSC', name: 'PT Cabang Tiga' },
    ]

    // Company 1: exactly 29 catalog items (3 Raw Material + 26 Finished Goods), matching Laravel paginate(25)
    const company1Items = [
        { id: 101, company_id: 1, item_id: 1, stock_unit_id: 2, allows_fraction: true, item: { id: 1, code: 'RM-01', name: 'Plat Besi', item_type: 'Raw Material', deleted_at: null }, unit: unitKg },
        { id: 102, company_id: 1, item_id: 2, stock_unit_id: 1, allows_fraction: false, item: { id: 2, code: 'RM-02', name: 'Baut Baja', item_type: 'Raw Material', deleted_at: null }, unit: unitPcs },
        { id: 103, company_id: 1, item_id: 3, stock_unit_id: 2, allows_fraction: true, item: { id: 3, code: 'RM-03', name: 'Lem Industri', item_type: 'Raw Material', deleted_at: null }, unit: unitKg },
    ]
    for (let i = 1; i <= 25; i += 1) {
        const num = String(i).padStart(3, '0')
        company1Items.push({
            id: 109 + i,
            company_id: 1,
            item_id: 100 + i,
            stock_unit_id: 1,
            allows_fraction: false,
            item: {
                id: 100 + i,
                code: `FG-${num}`,
                name: i === 1 ? 'Sub Assembly Panel' : `Produk Jadi ${num}`,
                item_type: 'Finished Goods',
                deleted_at: null,
            },
            unit: unitPcs,
        })
    }
    // 26th Finished Goods item (id 135): zero-balance SKU on page 2 (pageSize = 25)
    company1Items.push({
        id: 135,
        company_id: 1,
        item_id: 126,
        stock_unit_id: 1,
        allows_fraction: false,
        item: { id: 126, code: 'FG-ZERO-P2', name: 'Panel Rak Saldo Nol', item_type: 'Finished Goods', deleted_at: null },
        unit: unitPcs,
    })

    const stockItemsByCompany = {
        1: company1Items,
        2: [
            { id: 201, company_id: 2, item_id: 20, stock_unit_id: 2, allows_fraction: true, item: { id: 20, code: 'RM-C2-01', name: 'Bahan Baku Cabang 2', item_type: 'Raw Material', deleted_at: null }, unit: unitKg },
        ],
        3: [
            { id: 301, company_id: 3, item_id: 30, stock_unit_id: 2, allows_fraction: true, item: { id: 30, code: 'RM-C3-01', name: 'Bahan Baku Cabang 3', item_type: 'Raw Material', deleted_at: null }, unit: unitKg },
            { id: 302, company_id: 3, item_id: 32, stock_unit_id: 1, allows_fraction: false, item: { id: 32, code: 'SRV-C3-01', name: 'Jasa Cabang Tiga', item_type: 'Service', deleted_at: null }, unit: unitPcs },
            { id: 310, company_id: 3, item_id: 31, stock_unit_id: 1, allows_fraction: false, item: { id: 31, code: 'FG-C3-01', name: 'Produk Cabang Tiga', item_type: 'Finished Goods', deleted_at: null }, unit: unitPcs },
        ],
    }

    const legacyRm = stockItemsByCompany[1][0]
    const legacyComp = stockItemsByCompany[1][1]
    const boms = [
        {
            id: 1,
            company_id: 1,
            product_stock_item_id: legacyRm.id,
            product_stock_item: { ...legacyRm, stock_unit: legacyRm.unit, stock_unit_id: legacyRm.stock_unit_id },
            product_unit_id: legacyRm.stock_unit_id,
            product_unit: legacyRm.unit,
            revision: 1,
            base_output_quantity: '10.0000',
            status: 'active',
            version: 2,
            note: 'BOM lama aktif RM',
            created_by_user: { id: 103, name: 'Super Admin' },
            activated_by_user: { id: 103, name: 'Super Admin' },
            lines: [
                { id: 1, bom_id: 1, component_stock_item_id: legacyComp.id, component_stock_item: { ...legacyComp, stock_unit: legacyComp.unit, stock_unit_id: legacyComp.stock_unit_id }, unit_id: legacyComp.stock_unit_id, unit: legacyComp.unit, quantity: '4.0000' },
            ],
        },
        {
            id: 2,
            company_id: 1,
            product_stock_item_id: legacyRm.id,
            product_stock_item: { ...legacyRm, stock_unit: legacyRm.unit, stock_unit_id: legacyRm.stock_unit_id },
            product_unit_id: legacyRm.stock_unit_id,
            product_unit: legacyRm.unit,
            revision: 2,
            base_output_quantity: '10.0000',
            status: 'draft',
            version: 1,
            note: 'BOM draft lama RM',
            created_by_user: { id: 103, name: 'Super Admin' },
            lines: [
                { id: 2, bom_id: 2, component_stock_item_id: legacyComp.id, component_stock_item: { ...legacyComp, stock_unit: legacyComp.unit, stock_unit_id: legacyComp.stock_unit_id }, unit_id: legacyComp.stock_unit_id, unit: legacyComp.unit, quantity: '5.0000' },
            ],
        },
    ]

    let nextBomId = 10
    let nextLineId = 50
    const stockItemRequests = []
    const bomListRequests = []
    const bomCreateRequests = []
    const bomPatchRequests = []
    const bomActivateRequests = []

    return {
        companies,
        stockItemsByCompany,
        boms,
        stockItemRequests,
        bomListRequests,
        bomCreateRequests,
        bomPatchRequests,
        bomActivateRequests,
        nextBomId: () => ++nextBomId,
        nextLineId: () => ++nextLineId,
        failNextFgLookupStatus: null,
        failNextFgPage2Status: null,
        failNextCompPage2Status: null,
        failNextBomCreate422Product: false,
        failNextBomHistoryLookupStatus: null,
        holdCompany1FgGate: null,
        holdNextFgPage2Gate: null,
        holdNextCompPage2Gate: null,
        holdNextFgPage1Gate: null,
        holdNextCompPage1Gate: null,
        holdBomHistoryGate: null,
    }
}

async function dismissSwal(page) {
    const confirm = page.locator('.swal2-confirm')
    if (await confirm.count() > 0 && await confirm.first().isVisible()) {
        await confirm.first().click()
        await page.locator('.swal2-container').waitFor({ state: 'hidden' }).catch(() => {})
    }
}

async function runViewportSuite(baseUrl, viewportName, viewport) {
    const state = createMockState()
    const superAdmin = {
        id: 103,
        name: 'Super Admin',
        account_type: 'employee',
        roles: [{ name: 'Super Admin' }],
        all_permissions: ['warehouse-master.read', 'manufacturing-boms.view', 'manufacturing-boms.manage-draft', 'manufacturing-boms.manage-status'],
        employee: { id: 13, company_id: 1, name: 'Super Admin', company: { id: 1, code: 'PSI', name: 'PT Padma Soode' } },
    }

    const browser = await chromium.launch({
        headless: true,
        executablePath: process.env.CHROME_EXECUTABLE_PATH || '/usr/bin/google-chrome',
    })

    try {
        const context = await browser.newContext({ viewport })
        const page = await context.newPage()
        const pageErrors = []
        page.on('pageerror', (err) => pageErrors.push(err.message || String(err)))

        await page.route('**/api/v1/**', async (route) => {
            const req = route.request()
            const url = new URL(req.url())
            const p = url.pathname
            const method = req.method()
            const body = req.postData() ? JSON.parse(req.postData()) : {}
            const json = (status, data) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) }).catch(() => {})

            if (p === '/api/v1/companies/search' && method === 'GET') {
                return json(200, { data: state.companies })
            }

            const compMatch = /^\/api\/v1\/inventory\/companies\/(\d+)(\/.*)$/.exec(p)
            if (!compMatch) return json(404, { message: `Unhandled ${method} ${p}` })
            const companyId = Number(compMatch[1])
            const sub = compMatch[2]

            if (sub === '/stock-items' && method === 'GET') {
                const itemType = url.searchParams.get('item_type') || ''
                const search = (url.searchParams.get('search') || '').trim()
                const pageNum = Math.max(1, Number(url.searchParams.get('page') || '1'))
                state.stockItemRequests.push({ companyId, item_type: itemType || null, search, page: pageNum })

                if (companyId === 1 && itemType === 'Finished Goods' && state.holdCompany1FgGate) {
                    const gate = state.holdCompany1FgGate
                    state.holdCompany1FgGate = null
                    gate.entered()
                    await gate.releasePromise
                }

                if (itemType === 'Finished Goods' && pageNum === 2 && state.holdNextFgPage2Gate) {
                    const gate = state.holdNextFgPage2Gate
                    state.holdNextFgPage2Gate = null
                    gate.entered()
                    await gate.releasePromise
                }

                if (!itemType && pageNum === 2 && state.holdNextCompPage2Gate) {
                    const gate = state.holdNextCompPage2Gate
                    state.holdNextCompPage2Gate = null
                    gate.entered()
                    await gate.releasePromise
                }

                if (itemType === 'Finished Goods' && pageNum === 1 && state.holdNextFgPage1Gate) {
                    const gate = state.holdNextFgPage1Gate
                    state.holdNextFgPage1Gate = null
                    gate.entered()
                    await gate.releasePromise
                }

                if (!itemType && pageNum === 1 && state.holdNextCompPage1Gate) {
                    const gate = state.holdNextCompPage1Gate
                    state.holdNextCompPage1Gate = null
                    gate.entered()
                    await gate.releasePromise
                }

                if (itemType === 'Finished Goods' && pageNum === 2 && state.failNextFgPage2Status) {
                    const status = state.failNextFgPage2Status
                    state.failNextFgPage2Status = null
                    return json(status, { message: 'Gagal memuat halaman kedua Produk Keluaran.' })
                }

                if (!itemType && pageNum === 2 && state.failNextCompPage2Status) {
                    const status = state.failNextCompPage2Status
                    state.failNextCompPage2Status = null
                    return json(status, { message: 'Gagal memuat halaman kedua item bahan.' })
                }

                if (itemType === 'Finished Goods' && state.failNextFgLookupStatus) {
                    const status = state.failNextFgLookupStatus
                    state.failNextFgLookupStatus = null
                    return json(status, {
                        message: status === 403 ? 'Akses item stok ditolak.' : 'Server katalog sedang bermasalah.',
                    })
                }

                let list = [...(state.stockItemsByCompany[companyId] || [])]
                if (itemType) {
                    list = list.filter((r) => r.item.item_type === itemType)
                }
                if (search) {
                    const q = search.toLowerCase()
                    list = list.filter((r) => r.item.code.toLowerCase().includes(q) || r.item.name.toLowerCase().includes(q))
                }

                // Exact Laravel paginate(25) page size
                const pageSize = 25
                const total = list.length
                const lastPage = Math.max(1, Math.ceil(total / pageSize))
                const offset = (pageNum - 1) * pageSize
                const sliced = list.slice(offset, offset + pageSize)
                return json(200, {
                    data: sliced,
                    meta: { current_page: pageNum, last_page: lastPage, per_page: pageSize, total, from: sliced.length ? offset + 1 : 0, to: offset + sliced.length },
                    links: {},
                })
            }

            if (sub === '/boms' && method === 'GET') {
                const st = url.searchParams.get('status') || null
                const prodParam = url.searchParams.get('product_stock_item_id')
                const prod = prodParam ? Number(prodParam) : null
                const perPage = Math.max(1, Number(url.searchParams.get('per_page') || '25'))
                const pageNum = Math.max(1, Number(url.searchParams.get('page') || '1'))
                state.bomListRequests.push({ companyId, status: st, product_stock_item_id: prod, per_page: perPage, page: pageNum })

                if (
                    state.holdBomHistoryGate
                    && !st
                    && perPage === 1
                    && state.holdBomHistoryGate.companyId === companyId
                    && state.holdBomHistoryGate.productId === prod
                ) {
                    const { gate } = state.holdBomHistoryGate
                    state.holdBomHistoryGate = null
                    gate.entered()
                    await gate.releasePromise
                }

                if (!st && perPage === 1 && prod && state.failNextBomHistoryLookupStatus) {
                    const status = state.failNextBomHistoryLookupStatus
                    state.failNextBomHistoryLookupStatus = null
                    return json(status, { message: 'Gagal memeriksa riwayat BOM produk.' })
                }

                let list = state.boms.filter((b) => b.company_id === companyId)
                if (st) list = list.filter((b) => b.status === st)
                if (prod) list = list.filter((b) => b.product_stock_item_id === prod)
                list = [...list].sort((a, b) => b.id - a.id)
                const total = list.length
                const lastPage = Math.max(1, Math.ceil(total / perPage))
                const offset = (pageNum - 1) * perPage
                const sliced = list.slice(offset, offset + perPage)
                return json(200, {
                    data: sliced,
                    meta: { current_page: pageNum, last_page: lastPage, per_page: perPage, total, from: sliced.length ? offset + 1 : 0, to: offset + sliced.length },
                    links: {},
                })
            }

            if (sub === '/boms' && method === 'POST') {
                state.bomCreateRequests.push({ companyId, body })
                if (state.failNextBomCreate422Product) {
                    state.failNextBomCreate422Product = false
                    return json(422, {
                        message: 'Produk keluaran BOM harus bertipe Finished Goods (Barang Jadi).',
                        errors: { product_stock_item_id: ['Produk keluaran BOM harus bertipe Finished Goods (Barang Jadi).'] },
                    })
                }
                const items = state.stockItemsByCompany[companyId] || []
                const prod = items.find((i) => i.id === Number(body.product_stock_item_id))
                if (!prod || prod.item.item_type !== 'Finished Goods') {
                    return json(422, {
                        message: 'Produk keluaran BOM harus bertipe Finished Goods (Barang Jadi).',
                        errors: { product_stock_item_id: ['Produk keluaran BOM harus bertipe Finished Goods (Barang Jadi).'] },
                    })
                }
                const bomId = state.nextBomId()
                const rev = state.boms.filter((b) => b.company_id === companyId && b.product_stock_item_id === prod.id).reduce((m, b) => Math.max(m, b.revision), 0) + 1
                const bom = {
                    id: bomId,
                    company_id: companyId,
                    product_stock_item_id: prod.id,
                    product_stock_item: { ...prod, stock_unit: prod.unit, stock_unit_id: prod.stock_unit_id },
                    product_unit_id: prod.stock_unit_id,
                    product_unit: prod.unit,
                    revision: rev,
                    base_output_quantity: body.base_output_quantity,
                    status: 'draft',
                    version: 1,
                    note: body.note ?? null,
                    created_by_user: { id: 103, name: 'Super Admin' },
                    lines: (body.lines || []).map((l) => {
                        const c = items.find((i) => i.id === Number(l.component_stock_item_id))
                        return {
                            id: state.nextLineId(),
                            bom_id: bomId,
                            component_stock_item_id: c.id,
                            component_stock_item: { ...c, stock_unit: c.unit, stock_unit_id: c.stock_unit_id },
                            unit_id: c.stock_unit_id,
                            unit: c.unit,
                            quantity: l.quantity,
                        }
                    }),
                }
                state.boms.push(bom)
                return json(201, { data: bom })
            }

            const bomMatch = /^\/boms\/(\d+)(\/activate|\/retire)?$/.exec(sub)
            if (bomMatch) {
                const bomId = Number(bomMatch[1])
                const action = bomMatch[2] || ''
                const bom = state.boms.find((b) => b.company_id === companyId && b.id === bomId)
                if (!bom) return json(404, { message: 'Dokumen BOM tidak ditemukan.' })
                if (!action && method === 'GET') return json(200, { data: bom })
                if (!action && method === 'PATCH') {
                    state.bomPatchRequests.push({ companyId, bomId, body })
                    if (Number(body.expected_version) !== Number(bom.version)) {
                        return json(409, { message: 'Versi BOM sudah berubah. Muat ulang detail terlebih dahulu.' })
                    }
                    bom.note = body.note ?? bom.note
                    bom.version += 1
                    return json(200, { data: bom })
                }
                if (action === '/activate' && method === 'POST') {
                    state.bomActivateRequests.push({ companyId, bomId, body })
                    if (bom.product_stock_item.item.item_type !== 'Finished Goods') {
                        return json(422, {
                            message: 'Produk keluaran BOM harus bertipe Finished Goods (Barang Jadi).',
                            errors: { product_stock_item_id: ['Produk keluaran BOM harus bertipe Finished Goods (Barang Jadi).'] },
                        })
                    }
                    if (Number(body.expected_version) !== Number(bom.version)) {
                        return json(409, { message: 'Versi BOM berubah sebelum aktivasi.' })
                    }
                    const currentActive = state.boms.find((b) => b.company_id === companyId && b.product_stock_item_id === bom.product_stock_item_id && b.status === 'active')
                    const currentActiveId = currentActive ? currentActive.id : null
                    const expectedActiveId = body.expected_active_bom_id === null || body.expected_active_bom_id === undefined ? null : Number(body.expected_active_bom_id)
                    if (currentActiveId !== expectedActiveId) {
                        return json(409, { message: 'BOM aktif produk telah berubah.' })
                    }
                    if (currentActive) {
                        currentActive.status = 'retired'
                        currentActive.version += 1
                        currentActive.retired_by_user = { id: 103, name: 'Super Admin' }
                    }
                    bom.status = 'active'
                    bom.version += 1
                    bom.activated_by_user = { id: 103, name: 'Super Admin' }
                    return json(200, { data: bom })
                }
                if (action === '/retire' && method === 'POST') {
                    if (Number(body.expected_version) !== Number(bom.version)) {
                        return json(409, { message: 'Versi BOM berubah sebelum penghentian.' })
                    }
                    bom.status = 'retired'
                    bom.version += 1
                    bom.retired_by_user = { id: 103, name: 'Super Admin' }
                    return json(200, { data: bom })
                }
            }

            return json(404, { message: `Unhandled ${method} ${p}` })
        })

        await page.goto(`${baseUrl}/__smoke.html`, { waitUntil: 'networkidle' })
        await page.waitForFunction(() => typeof window.setSmokeUser === 'function')
        await page.evaluate((u) => window.setSmokeUser(u), superAdmin)
        await page.evaluate(() => window.navigateTo('/inventory/boms'))
        await page.waitForSelector('[data-testid="bom-row-1"]')
        // Ensure parent initialStockItems (25 of 29) has finished loading
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="bom-filter-product"] option').length === 26)

        // 1. History filter on ManufacturingBomView still includes legacy Raw Material product (RM-01)
        const filterOptions = await page.locator('[data-testid="bom-filter-product"] option').allTextContents()
        assert.equal(filterOptions.some((t) => t.includes('RM-01')), true, 'History filter must retain legacy Raw Material product')
        await page.selectOption('[data-testid="bom-filter-product"]', '101')
        await page.waitForSelector('[data-testid="bom-row-1"]')
        await page.waitForSelector('[data-testid="bom-row-2"]')
        await page.selectOption('[data-testid="bom-filter-product"]', '')

        // 2. Legacy draft BOM (RM-01) remains readable, editable, and rejected 422 on activate without mutating state
        await page.click('[data-testid="bom-detail-btn-2"]')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        await page.click('[data-testid="bom-edit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]')
        assert.equal(await page.isDisabled('[data-testid="bom-product-select"]'), true)
        assert.match(await page.locator('[data-testid="bom-product-select"] option:checked').textContent(), /RM-01/)
        await page.fill('[data-testid="bom-note-input"]', 'Catatan edit draft lama tetap jalan')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        await page.click('[data-testid="bom-open-activate-btn"]')
        await page.waitForSelector('[data-testid="bom-confirm-activate-btn"]')
        await page.click('[data-testid="bom-confirm-activate-btn"]')
        await page.waitForSelector('[data-testid="bom-detail-error"]')
        assert.match(await page.textContent('[data-testid="bom-detail-error"]'), /Finished Goods/i)
        assert.equal((await page.textContent('[data-testid="bom-detail-status"]')).trim(), 'Draft')
        assert.equal(state.boms.find((b) => b.id === 1).status, 'active')
        assert.equal(state.boms.find((b) => b.id === 2).status, 'draft')
        await page.click('[aria-label="Tutup detail BOM"]')

        // 3. P3 Pagination & Search Regression (29 items total = 3 RM + 26 FG, Laravel pageSize=25)
        const postsBeforeCreateFlow = state.bomCreateRequests.length
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]')
        await page.waitForSelector('[data-testid="bom-product-load-more"]')
        // 3a. Initial 25 component options from parent STILL fetches metadata -> Muat Halaman Berikutnya visible!
        await page.waitForSelector('[data-testid="bom-stock-item-load-more"]')

        const prodOptPage1 = await page.locator('[data-testid="bom-product-select"] option').allTextContents()
        assert.equal(prodOptPage1.length - 1, 25, 'Product page 1 must have 25 Finished Goods options')
        assert.equal(prodOptPage1.some((t) => t.includes('RM-01')), false, 'RM-01 must NOT appear in Produk Keluaran')
        assert.equal(prodOptPage1.some((t) => t.includes('RM-02')), false, 'RM-02 must NOT appear in Produk Keluaran')
        assert.equal(prodOptPage1.some((t) => t.includes('RM-03')), false, 'RM-03 must NOT appear in Produk Keluaran')
        assert.equal(prodOptPage1.some((t) => t.includes('FG-001')), true)
        assert.equal(prodOptPage1.some((t) => t.includes('FG-ZERO-P2')), false, 'FG-ZERO-P2 is on page 2 initially')

        const compOptPage1 = await page.locator('[data-testid="bom-line-item-0"] option').allTextContents()
        assert.equal(compOptPage1.length - 1, 25, 'Component page 1 must start with 25 options')
        assert.equal(compOptPage1.some((t) => t.includes('RM-01')), true, 'Raw Material must remain selectable as component')
        assert.equal(compOptPage1.some((t) => t.includes('FG-001')), true, 'Finished Goods must remain selectable as component')

        // Select initial product (FG-001) & component (RM-01) to prove preservation across pagination & search
        await page.selectOption('[data-testid="bom-product-select"]', '110')
        await page.selectOption('[data-testid="bom-line-item-0"]', '101')

        // 3b. Component page 2 failure keeps 25 page-1 options intact; Coba Lagi retries page=2 (query='') and adds 4 -> 29 total!
        state.failNextCompPage2Status = 500
        await page.click('[data-testid="bom-stock-item-load-more"]')
        await page.waitForSelector('[data-testid="bom-component-lookup-error"]')
        assert.equal((await page.locator('[data-testid="bom-line-item-0"] option').count()) - 1, 25, 'Failed page 2 must preserve 25 page-1 component options')
        const reqsBeforeCompRetry = state.stockItemRequests.length
        await page.click('[data-testid="bom-component-retry-btn"]')
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="bom-line-item-0"] option').length === 30)
        const compRetryReqs = state.stockItemRequests.slice(reqsBeforeCompRetry)
        assert.deepEqual(compRetryReqs, [{ companyId: 1, item_type: null, search: '', page: 2 }])
        assert.equal(await page.locator('[data-testid="bom-stock-item-load-more"]').count(), 0, 'Load more hides after page 2 of 2')
        assert.equal(await page.inputValue('[data-testid="bom-line-item-0"]'), '101', 'Selected RM-01 must stay preserved after component page 2')
        const compValuesAfterPage2 = await page.locator('[data-testid="bom-line-item-0"] option').evaluateAll((opts) => opts.map((o) => o.value).filter(Boolean))
        assert.equal(compValuesAfterPage2.length, 29, 'Component catalog must have 29 options after page 2 (25 + 4)')
        assert.equal(new Set(compValuesAfterPage2).size, 29, 'Component options must have 0 duplicates')

        // 3c. Produk Keluaran dirty input guard: typing FG-ZERO-P2 disables Muat Produk Berikutnya -> 0 requests until Enter/Cari
        const reqsBeforeDirtyProd = state.stockItemRequests.length
        await page.fill('[data-testid="bom-product-search"]', 'FG-ZERO-P2')
        assert.equal(await page.isDisabled('[data-testid="bom-product-load-more"]'), true, 'Dirty product search must disable Muat Produk Berikutnya')
        await page.click('[data-testid="bom-product-load-more"]', { force: true })
        await page.waitForTimeout(150)
        assert.equal(state.stockItemRequests.length, reqsBeforeDirtyProd, 'Clicking disabled Muat Produk Berikutnya must trigger 0 requests')
        assert.equal(state.bomCreateRequests.length, postsBeforeCreateFlow, 'Dirty product search must trigger 0 POST BOM')

        // Enter executes page=1 search for FG-ZERO-P2 with item_type=Finished Goods and 0 POST BOM
        await page.locator('[data-testid="bom-product-search"]').press('Enter')
        await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="bom-product-select"] option')].some((o) => o.textContent.includes('FG-ZERO-P2')))
        const searchFgZeroReq = state.stockItemRequests.slice(reqsBeforeDirtyProd)
        assert.deepEqual(searchFgZeroReq, [{ companyId: 1, item_type: 'Finished Goods', search: 'FG-ZERO-P2', page: 1 }])
        assert.equal(state.bomCreateRequests.length, postsBeforeCreateFlow, 'Enter in product search must trigger 0 POST BOM')
        assert.equal(await page.inputValue('[data-testid="bom-product-select"]'), '110', 'Previously selected FG-001 must remain preserved')

        // Clearing product search input and pressing Enter sends page=1 with search='' and restores pagination
        const reqsBeforeClearProd = state.stockItemRequests.length
        await page.fill('[data-testid="bom-product-search"]', '')
        await page.locator('[data-testid="bom-product-search"]').press('Enter')
        await page.waitForSelector('[data-testid="bom-product-load-more"]')
        assert.deepEqual(state.stockItemRequests.slice(reqsBeforeClearProd), [{ companyId: 1, item_type: 'Finished Goods', search: '', page: 1 }])
        assert.equal(state.bomCreateRequests.length, postsBeforeCreateFlow)

        // 3d. Multi-page product search ("FG-" -> 26 items = 2 pages) + Page 2 failure + Retry (exact query & page=2) + deduplication
        const reqsBeforeMultiProd = state.stockItemRequests.length
        await page.fill('[data-testid="bom-product-search"]', 'FG-')
        await page.click('[data-testid="bom-product-search-btn"]')
        await page.waitForSelector('[data-testid="bom-product-load-more"]:not([disabled])')
        assert.deepEqual(state.stockItemRequests.slice(reqsBeforeMultiProd), [{ companyId: 1, item_type: 'Finished Goods', search: 'FG-', page: 1 }])

        state.failNextFgPage2Status = 500
        await page.click('[data-testid="bom-product-load-more"]')
        await page.waitForSelector('[data-testid="bom-product-lookup-error"]')
        assert.equal((await page.locator('[data-testid="bom-product-select"] option').count()) - 1, 25, 'Failed product page 2 must keep 25 page-1 options')
        const reqsBeforeProdRetry = state.stockItemRequests.length
        await page.click('[data-testid="bom-product-retry-btn"]')
        await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="bom-product-select"] option')].some((o) => o.textContent.includes('FG-ZERO-P2')))
        assert.deepEqual(state.stockItemRequests.slice(reqsBeforeProdRetry), [{ companyId: 1, item_type: 'Finished Goods', search: 'FG-', page: 2 }])
        const prodValuesAfterSearchP2 = await page.locator('[data-testid="bom-product-select"] option').evaluateAll((opts) => opts.map((o) => o.value).filter(Boolean))
        assert.equal(prodValuesAfterSearchP2.length, 26, 'Multi-page FG- search must yield 26 unique Finished Goods')
        assert.equal(new Set(prodValuesAfterSearchP2).size, 26, 'Multi-page FG- search must have 0 duplicates')
        assert.equal(await page.inputValue('[data-testid="bom-product-select"]'), '110', 'Selected FG-001 must stay preserved after product search page 2')

        // 3e. Component multi-page search ("FG-" -> 26 items = 2 pages) + dirty input guard ("RM-03") + Enter page=1 + clear search + page 2
        const reqsBeforeCompMulti = state.stockItemRequests.length
        await page.fill('[data-testid="bom-stock-item-search"]', 'FG-')
        await page.locator('[data-testid="bom-stock-item-search"]').press('Enter')
        await page.waitForSelector('[data-testid="bom-stock-item-load-more"]:not([disabled])')
        assert.deepEqual(state.stockItemRequests.slice(reqsBeforeCompMulti), [{ companyId: 1, item_type: null, search: 'FG-', page: 1 }])
        assert.equal(state.bomCreateRequests.length, postsBeforeCreateFlow, 'Enter in component search must trigger 0 POST BOM')

        // Type RM-03 without searching -> Muat Halaman Berikutnya disabled -> 0 requests
        const reqsBeforeDirtyComp = state.stockItemRequests.length
        await page.fill('[data-testid="bom-stock-item-search"]', 'RM-03')
        assert.equal(await page.isDisabled('[data-testid="bom-stock-item-load-more"]'), true, 'Dirty component search must disable Muat Halaman Berikutnya')
        await page.click('[data-testid="bom-stock-item-load-more"]', { force: true })
        await page.waitForTimeout(150)
        assert.equal(state.stockItemRequests.length, reqsBeforeDirtyComp, 'Clicking disabled component load-more must send 0 requests')

        // Press Enter -> sends page=1 search=RM-03; then clear input & click Cari -> page=1 search=''
        await page.locator('[data-testid="bom-stock-item-search"]').press('Enter')
        await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="bom-line-item-0"] option')].some((o) => o.textContent.includes('RM-03')))
        assert.deepEqual(state.stockItemRequests.slice(reqsBeforeDirtyComp), [{ companyId: 1, item_type: null, search: 'RM-03', page: 1 }])
        assert.equal(await page.inputValue('[data-testid="bom-line-item-0"]'), '101', 'Selected RM-01 must stay preserved across component search')

        const reqsBeforeCompClear = state.stockItemRequests.length
        await page.fill('[data-testid="bom-stock-item-search"]', '')
        await page.click('[data-testid="bom-stock-item-search-btn"]')
        await page.waitForSelector('[data-testid="bom-stock-item-load-more"]:not([disabled])')
        assert.deepEqual(state.stockItemRequests.slice(reqsBeforeCompClear), [{ companyId: 1, item_type: null, search: '', page: 1 }])

        // Re-test component multi-page search ("FG-") page 2 success without duplicates
        await page.fill('[data-testid="bom-stock-item-search"]', 'FG-')
        await page.click('[data-testid="bom-stock-item-search-btn"]')
        await page.waitForSelector('[data-testid="bom-stock-item-load-more"]:not([disabled])')
        const reqsBeforeCompFgP2 = state.stockItemRequests.length
        await page.click('[data-testid="bom-stock-item-load-more"]')
        await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="bom-line-item-0"] option')].some((o) => o.textContent.includes('FG-ZERO-P2')))
        assert.deepEqual(state.stockItemRequests.slice(reqsBeforeCompFgP2), [{ companyId: 1, item_type: null, search: 'FG-', page: 2 }])
        assert.equal(await page.inputValue('[data-testid="bom-line-item-0"]'), '101', 'Selected RM-01 still preserved after FG- page 2')

        // 3f. P3 Interruptible Search While Lookup In Flight (Enter, Cari button, dedup same page=1, cross-field independence)
        // 3f-1. Produk Keluaran: hold page=2 -> type FG-ZERO-P2 -> Enter ONCE -> page=1 sent BEFORE gate release -> release gate -> state remains FG-ZERO-P2
        await page.fill('[data-testid="bom-product-search"]', '')
        await page.click('[data-testid="bom-product-search-btn"]')
        await page.waitForSelector('[data-testid="bom-product-load-more"]:not([disabled])')

        const fgP2Gate = makeGate()
        state.holdNextFgPage2Gate = fgP2Gate
        await page.click('[data-testid="bom-product-load-more"]')
        await fgP2Gate.enteredPromise
        const reqsAfterFgP2Hold = state.stockItemRequests.length
        assert.equal(await page.isDisabled('[data-testid="bom-product-search-btn"]'), false, 'Cari Produk must remain enabled while page=2 is in flight')

        await page.fill('[data-testid="bom-product-search"]', 'FG-ZERO-P2')
        await page.locator('[data-testid="bom-product-search"]').press('Enter')
        await page.waitForFunction(() => {
            const vals = [...document.querySelectorAll('[data-testid="bom-product-select"] option')].map((o) => o.value).filter(Boolean)
            return vals.length === 2 && vals.includes('110') && vals.includes('135')
        })
        assert.deepEqual(
            state.stockItemRequests.slice(reqsAfterFgP2Hold),
            [{ companyId: 1, item_type: 'Finished Goods', search: 'FG-ZERO-P2', page: 1 }],
            'Single Enter while page=2 is held must immediately send FG-ZERO-P2 page=1 BEFORE old gate releases',
        )
        assert.equal(await page.locator('[data-testid="bom-product-load-more"]').count(), 0, 'New single-page search must clear load-more button')

        fgP2Gate.release()
        await page.waitForTimeout(200)
        const fgValsAfterLateP2 = await page.locator('[data-testid="bom-product-select"] option').evaluateAll((opts) => opts.map((o) => o.value).filter(Boolean))
        assert.deepEqual(fgValsAfterLateP2, ['110', '135'], 'Late page=2 response must NOT overwrite latest FG-ZERO-P2 options')
        assert.equal(await page.locator('[data-testid="bom-product-load-more"]').count(), 0, 'Late page=2 response must NOT restore pagination metadata')
        assert.equal(await page.locator('[data-testid="bom-product-lookup-error"]').count(), 0, 'Late page=2 response must NOT surface error/retry state')
        assert.equal(await page.inputValue('[data-testid="bom-product-select"]'), '110', 'Selected FG-001 must remain preserved')
        assert.equal(state.bomCreateRequests.length, postsBeforeCreateFlow, 'Interruptible Enter in Produk Keluaran must trigger 0 POST BOM')

        // 3f-2. Produk Keluaran: hold page=2 (with late 500) -> click Cari Produk while page=2 in flight -> restarts page=1 for same query ''
        await page.fill('[data-testid="bom-product-search"]', '')
        await page.click('[data-testid="bom-product-search-btn"]')
        await page.waitForSelector('[data-testid="bom-product-load-more"]:not([disabled])')

        const fgP2BtnGate = makeGate()
        state.holdNextFgPage2Gate = fgP2BtnGate
        state.failNextFgPage2Status = 500
        await page.click('[data-testid="bom-product-load-more"]')
        await fgP2BtnGate.enteredPromise
        const reqsAfterFgP2BtnHold = state.stockItemRequests.length
        assert.equal(await page.isDisabled('[data-testid="bom-product-search-btn"]'), false, 'Cari Produk must be clickable to restart page=1 while page=2 is loading')

        await page.click('[data-testid="bom-product-search-btn"]')
        await page.waitForSelector('[data-testid="bom-product-load-more"]:not([disabled])')
        assert.deepEqual(
            state.stockItemRequests.slice(reqsAfterFgP2BtnHold),
            [{ companyId: 1, item_type: 'Finished Goods', search: '', page: 1 }],
            'Clicking Cari Produk during page=2 must restart page=1 immediately',
        )
        fgP2BtnGate.release()
        await page.waitForTimeout(200)
        assert.equal(await page.locator('[data-testid="bom-product-lookup-error"]').count(), 0, 'Late 500 from aborted page=2 must NOT trigger error/Coba Lagi')
        assert.equal(await page.locator('[data-testid="bom-product-load-more"]:not([disabled])').count(), 1, 'Pagination metadata must stay ready after late aborted 500')

        // 3f-3. Produk Keluaran: repeated Enter & Cari Produk for the SAME in-flight page=1 query must NOT send duplicate requests
        const fgP1DedupGate = makeGate()
        state.holdNextFgPage1Gate = fgP1DedupGate
        await page.fill('[data-testid="bom-product-search"]', 'FG-002')
        const reqsBeforeFgDedup = state.stockItemRequests.length
        await page.locator('[data-testid="bom-product-search"]').press('Enter')
        await fgP1DedupGate.enteredPromise
        assert.equal(await page.isDisabled('[data-testid="bom-product-search-btn"]'), true, 'Cari Produk must disable while identical page=1 query is in flight')
        await page.locator('[data-testid="bom-product-search"]').press('Enter')
        await page.locator('[data-testid="bom-product-search"]').press('Enter')
        await page.click('[data-testid="bom-product-search-btn"]', { force: true })
        await page.waitForTimeout(150)
        assert.deepEqual(
            state.stockItemRequests.slice(reqsBeforeFgDedup),
            [{ companyId: 1, item_type: 'Finished Goods', search: 'FG-002', page: 1 }],
            'Repeated Enter/Cari for same in-flight page=1 product query must NOT duplicate request',
        )
        fgP1DedupGate.release()
        await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="bom-product-select"] option')].some((o) => o.textContent.includes('FG-002')))
        await page.waitForSelector('[data-testid="bom-product-search-btn"]:not([disabled])')

        // 3f-4. Komposisi Bahan: hold page=2 -> type RM-03 -> Enter ONCE -> page=1 sent BEFORE gate release -> release gate -> state remains RM-03
        await page.fill('[data-testid="bom-stock-item-search"]', '')
        await page.click('[data-testid="bom-stock-item-search-btn"]')
        await page.waitForSelector('[data-testid="bom-stock-item-load-more"]:not([disabled])')

        const compP2Gate = makeGate()
        state.holdNextCompPage2Gate = compP2Gate
        await page.click('[data-testid="bom-stock-item-load-more"]')
        await compP2Gate.enteredPromise
        const reqsAfterCompP2Hold = state.stockItemRequests.length
        assert.equal(await page.isDisabled('[data-testid="bom-stock-item-search-btn"]'), false, 'Cari Bahan must remain enabled while page=2 is in flight')

        await page.fill('[data-testid="bom-stock-item-search"]', 'RM-03')
        await page.locator('[data-testid="bom-stock-item-search"]').press('Enter')
        await page.waitForFunction(() => {
            const vals = [...document.querySelectorAll('[data-testid="bom-line-item-0"] option')].map((o) => o.value).filter(Boolean)
            return vals.length === 2 && vals.includes('101') && vals.includes('103')
        })
        assert.deepEqual(
            state.stockItemRequests.slice(reqsAfterCompP2Hold),
            [{ companyId: 1, item_type: null, search: 'RM-03', page: 1 }],
            'Single Enter while component page=2 is held must immediately send RM-03 page=1 BEFORE old gate releases',
        )
        assert.equal(await page.locator('[data-testid="bom-stock-item-load-more"]').count(), 0, 'New single-page component search must clear load-more button')

        compP2Gate.release()
        await page.waitForTimeout(200)
        const compValsAfterLateP2 = await page.locator('[data-testid="bom-line-item-0"] option').evaluateAll((opts) => opts.map((o) => o.value).filter(Boolean))
        assert.deepEqual(compValsAfterLateP2, ['101', '103'], 'Late component page=2 response must NOT overwrite latest RM-03 options')
        assert.equal(await page.locator('[data-testid="bom-stock-item-load-more"]').count(), 0, 'Late component page=2 must NOT restore load-more metadata')
        assert.equal(await page.locator('[data-testid="bom-component-lookup-error"]').count(), 0, 'Late component page=2 must NOT surface error/retry state')
        assert.equal(await page.inputValue('[data-testid="bom-line-item-0"]'), '101', 'Selected RM-01 must remain preserved')
        assert.equal(state.bomCreateRequests.length, postsBeforeCreateFlow, 'Interruptible Enter in Komposisi Bahan must trigger 0 POST BOM')

        // 3f-5. Komposisi Bahan: click Cari during held page=2 (late 500 ignored) + repeated Enter dedup + cross-field independence
        await page.fill('[data-testid="bom-stock-item-search"]', '')
        await page.click('[data-testid="bom-stock-item-search-btn"]')
        await page.waitForSelector('[data-testid="bom-stock-item-load-more"]:not([disabled])')

        const compP2BtnGate = makeGate()
        state.holdNextCompPage2Gate = compP2BtnGate
        state.failNextCompPage2Status = 500
        await page.click('[data-testid="bom-stock-item-load-more"]')
        await compP2BtnGate.enteredPromise
        const reqsAfterCompP2BtnHold = state.stockItemRequests.length
        assert.equal(await page.isDisabled('[data-testid="bom-stock-item-search-btn"]'), false, 'Cari Bahan must be clickable during page=2')

        await page.click('[data-testid="bom-stock-item-search-btn"]')
        await page.waitForSelector('[data-testid="bom-stock-item-load-more"]:not([disabled])')
        assert.deepEqual(
            state.stockItemRequests.slice(reqsAfterCompP2BtnHold),
            [{ companyId: 1, item_type: null, search: '', page: 1 }],
            'Clicking Cari Bahan during page=2 must restart page=1 immediately',
        )
        compP2BtnGate.release()
        await page.waitForTimeout(200)
        assert.equal(await page.locator('[data-testid="bom-component-lookup-error"]').count(), 0, 'Late 500 from aborted component page=2 must NOT trigger Coba Lagi')

        // Repeated Enter on same in-flight page=1 component query + concurrent search in Produk Keluaran must NOT abort component lookup
        const compP1DedupGate = makeGate()
        state.holdNextCompPage1Gate = compP1DedupGate
        await page.fill('[data-testid="bom-stock-item-search"]', 'RM-02')
        const reqsBeforeCompDedup = state.stockItemRequests.length
        await page.locator('[data-testid="bom-stock-item-search"]').press('Enter')
        await compP1DedupGate.enteredPromise
        assert.equal(await page.isDisabled('[data-testid="bom-stock-item-search-btn"]'), true, 'Cari Bahan must disable while identical page=1 query is in flight')
        await page.locator('[data-testid="bom-stock-item-search"]').press('Enter')
        await page.locator('[data-testid="bom-stock-item-search"]').press('Enter')
        await page.click('[data-testid="bom-stock-item-search-btn"]', { force: true })
        await page.waitForTimeout(150)
        assert.deepEqual(
            state.stockItemRequests.slice(reqsBeforeCompDedup),
            [{ companyId: 1, item_type: null, search: 'RM-02', page: 1 }],
            'Repeated Enter/Cari for same in-flight page=1 component query must NOT duplicate request',
        )

        // Search Produk Keluaran while Komposisi Bahan page=1 is still held -> must NOT abort Komposisi Bahan
        await page.fill('[data-testid="bom-product-search"]', 'FG-003')
        await page.locator('[data-testid="bom-product-search"]').press('Enter')
        await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="bom-product-select"] option')].some((o) => o.textContent.includes('FG-003')))

        compP1DedupGate.release()
        await page.waitForFunction(() => {
            const vals = [...document.querySelectorAll('[data-testid="bom-line-item-0"] option')].map((o) => o.value).filter(Boolean)
            return vals.length === 2 && vals.includes('101') && vals.includes('102')
        })
        await page.waitForSelector('[data-testid="bom-stock-item-search-btn"]:not([disabled])')
        assert.equal(state.bomCreateRequests.length, postsBeforeCreateFlow, 'All interruptible/dedup search checks must produce 0 POST BOM')

        // Restore full page-1 component list so FG-001 (110) is selectable for line 1 below
        await page.fill('[data-testid="bom-stock-item-search"]', '')
        await page.click('[data-testid="bom-stock-item-search-btn"]')
        await page.waitForSelector('[data-testid="bom-stock-item-load-more"]:not([disabled])')

        // Empty product search shows bom-product-empty-search (NOT bom-product-empty-company)
        await page.fill('[data-testid="bom-product-search"]', 'TIDAK-ADA-FG')
        await page.click('[data-testid="bom-product-search-btn"]')
        await page.waitForSelector('[data-testid="bom-product-empty-search"]')
        assert.equal(await page.locator('[data-testid="bom-product-empty-company"]').count(), 0)

        // Search FG-ZERO-P2 -> select FG-ZERO-P2 + RM-01 + FG-001 -> test 422 product error -> create 201 -> activate 200
        await page.fill('[data-testid="bom-product-search"]', 'FG-ZERO-P2')
        await page.click('[data-testid="bom-product-search-btn"]')
        await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="bom-product-select"] option')].some((o) => o.textContent.includes('FG-ZERO-P2')))
        await page.selectOption('[data-testid="bom-product-select"]', '135')
        await page.fill('[data-testid="bom-base-output-input"]', '10')
        await page.fill('[data-testid="bom-line-qty-0"]', '2,5')
        await page.click('[data-testid="bom-add-line-btn"]')
        await page.selectOption('[data-testid="bom-line-item-1"]', '110')
        await page.fill('[data-testid="bom-line-qty-1"]', '1')

        state.failNextBomCreate422Product = true
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-product-error"]')
        assert.match(await page.textContent('[data-testid="bom-product-error"]'), /Finished Goods/i)

        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        await page.click('[data-testid="bom-open-activate-btn"]')
        await page.waitForSelector('[data-testid="bom-confirm-activate-btn"]')
        await page.click('[data-testid="bom-confirm-activate-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-detail-status"]')?.textContent?.trim() === 'Aktif')
        await dismissSwal(page)
        await page.click('[aria-label="Tutup detail BOM"]')

        // 4. Company 2 (0 Finished Goods): 500 + retry -> empty-company message, 403 -> permission denied
        await page.selectOption('[data-testid="bom-company-select"]', '2')
        await page.waitForSelector('[data-testid="bom-empty-state"]')

        state.failNextFgLookupStatus = 500
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-product-lookup-error"]')
        await page.click('[data-testid="bom-product-retry-btn"]')
        await page.waitForSelector('[data-testid="bom-product-empty-company"]')
        const c2ProdOpts = await page.locator('[data-testid="bom-product-select"] option').allTextContents()
        assert.equal(c2ProdOpts.some((t) => t.includes('RM-C2-01')), false, 'RM-C2-01 must NOT leak into Produk Keluaran')
        const c2CompOpts = await page.locator('[data-testid="bom-line-item-0"] option').allTextContents()
        assert.equal(c2CompOpts.some((t) => t.includes('RM-C2-01')), true, 'RM-C2-01 must still be in Component options')
        await page.click('[aria-label="Tutup modal"]')

        state.failNextFgLookupStatus = 403
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-product-lookup-denied"]')
        await page.waitForSelector('[data-testid="bom-lookup-error"]')
        assert.equal(await page.locator('[data-testid="bom-product-empty-company"]').count(), 0)
        await page.click('[aria-label="Tutup modal"]')

        // 5. Company switch while Company 1 Finished Goods lookup is in flight -> stale Company 1 products must NOT appear in Company 3
        await page.selectOption('[data-testid="bom-company-select"]', '1')
        await page.waitForSelector('[data-testid="bom-row-1"]')
        const c1Gate = makeGate()
        state.holdCompany1FgGate = c1Gate
        await page.click('[data-testid="bom-create-btn"]')
        await c1Gate.enteredPromise
        await page.click('[aria-label="Tutup modal"]')
        await page.selectOption('[data-testid="bom-company-select"]', '3')
        await page.waitForSelector('[data-testid="bom-empty-state"]')
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="bom-product-select"] option')].some((o) => o.textContent.includes('FG-C3-01')))
        c1Gate.release()
        await page.waitForTimeout(250)
        const c3ProdOpts = await page.locator('[data-testid="bom-product-select"] option').allTextContents()
        assert.equal(c3ProdOpts.some((t) => t.includes('FG-C3-01')), true)
        assert.equal(c3ProdOpts.some((t) => t.includes('FG-001')), false, 'Stale Company 1 FG-001 must NOT appear in Company 3')
        assert.equal(c3ProdOpts.some((t) => t.includes('RM-C3-01')), false, 'Company 3 Raw Material must NOT appear in Produk Keluaran')
        assert.equal(c3ProdOpts.some((t) => t.includes('SRV-C3-01')), false, 'Company 3 Service must NOT appear in Produk Keluaran')
        await page.click('[aria-label="Tutup modal"]')

        // 6. Fase 4 — Label BOM Awal & Revisi, hide Versi column, optimistic version locking, retired history, stale product/company guards
        await page.selectOption('[data-testid="bom-company-select"]', '1')
        await page.waitForSelector('[data-testid="bom-row-1"]')

        // 6a. Table omits technical "Versi" column & header button says "Buat BOM"
        const tableHeaders = (await page.locator('[data-testid="bom-table"] thead th').allTextContents()).map((t) => t.trim())
        assert.deepEqual(tableHeaders, ['Produk', 'Revisi', 'Kuantitas Dasar', 'Status', 'Aksi'], 'Operational BOM table must hide Versi column')
        assert.equal((await page.textContent('[data-testid="bom-create-btn"]')).trim(), 'Buat BOM')
        assert.equal((await page.textContent('[data-testid="bom-row-revision-1"]')).trim(), 'BOM Awal')
        assert.equal((await page.textContent('[data-testid="bom-row-revision-2"]')).trim(), 'Revisi 2')

        // 6b. Brand-new SKU A (FG-001, id=110) -> Buat BOM -> revision=1 -> BOM Awal -> edit with 409 conflict & version reload -> Aktifkan BOM
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-form-title"]')).trim(), 'Buat BOM')
        assert.equal((await page.textContent('[data-testid="bom-submit-btn"]')).trim(), 'Buat BOM')

        const histReqsBeforeSkuA = state.bomListRequests.length
        await page.selectOption('[data-testid="bom-product-select"]', '110')
        await page.waitForSelector('[data-testid="bom-form-revision-context"]')
        const skuAHistReq = state.bomListRequests.slice(histReqsBeforeSkuA).find((r) => r.product_stock_item_id === 110 && r.per_page === 1)
        assert.ok(skuAHistReq, 'Selecting SKU A must query BOM history for active company & SKU')
        assert.equal(skuAHistReq.status, null, 'BOM history lookup must include all statuses (including retired)')
        assert.equal((await page.textContent('[data-testid="bom-form-title"]')).trim(), 'Buat BOM')
        assert.equal((await page.textContent('[data-testid="bom-submit-btn"]')).trim(), 'Buat BOM')
        assert.match(await page.textContent('[data-testid="bom-form-revision-context"]'), /BOM Awal/)

        await page.fill('[data-testid="bom-base-output-input"]', '10')
        await page.selectOption('[data-testid="bom-line-item-0"]', '101')
        await page.fill('[data-testid="bom-line-qty-0"]', '2')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]', { state: 'detached' })
        const skuABom1 = state.boms.find((b) => b.company_id === 1 && b.product_stock_item_id === 110 && b.revision === 1)
        assert.ok(skuABom1, 'SKU A first BOM must have numeric revision = 1')
        const skuACreateFeedback = await page.evaluate(() => window.getFeedbackDialog())
        assert.equal(skuACreateFeedback.title, 'BOM Awal dibuat')
        assert.equal(skuACreateFeedback.text, 'BOM Awal berhasil dicatat.')
        await page.evaluate(() => window.closeFeedbackDialog())

        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-detail-revision"]')).trim(), 'BOM Awal')
        assert.equal((await page.textContent('[data-testid="bom-open-activate-btn"]')).trim(), 'Aktifkan BOM')

        // Edit SKU A BOM Awal -> simulate concurrent version bump (409) -> reload -> save with actual version 2 -> version 3
        await page.click('[data-testid="bom-edit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-form-title"]')).trim(), 'Ubah Draft BOM Awal')
        skuABom1.version = 2 // concurrent server change
        await page.fill('[data-testid="bom-note-input"]', 'Edit dengan konflik versi')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-conflict"]')
        assert.equal(state.bomPatchRequests.at(-1).body.expected_version, 1, 'PATCH must keep sending optimistic expected_version even when Versi column is hidden')
        await page.click('[data-testid="bom-form-conflict"] button')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        await page.click('[data-testid="bom-edit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]')
        await page.fill('[data-testid="bom-note-input"]', 'Edit setelah muat ulang versi')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]', { state: 'detached' })
        assert.equal(state.bomPatchRequests.at(-1).body.expected_version, 2, 'Reloaded edit must send updated expected_version = 2')
        assert.equal(skuABom1.version, 3)
        const skuAEditFeedback = await page.evaluate(() => window.getFeedbackDialog())
        assert.equal(skuAEditFeedback.title, 'Draft BOM Awal diperbarui')
        await page.evaluate(() => window.closeFeedbackDialog())

        // Activate SKU A BOM Awal -> confirmation uses BOM Awal & Ya, Aktifkan BOM, sends actual version 3
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        const skuAActivateBeforeOpen = state.bomActivateRequests.length
        await page.click('[data-testid="bom-open-activate-btn"]')
        await page.waitForSelector('[data-testid="bom-activate-no-active-info"]')
        assert.equal((await page.textContent('[data-testid="bom-activate-panel-title"]')).trim(), 'Konfirmasi Aktivasi BOM Awal')
        assert.equal(
            (await page.textContent('[data-testid="bom-activate-no-active-info"]')).replace(/\s+/g, ' ').trim(),
            'Saat ini tidak ada BOM aktif untuk produk ini. BOM Awal akan menjadi BOM aktif.',
        )
        assert.equal(state.bomActivateRequests.length, skuAActivateBeforeOpen, 'Opening Aktifkan BOM panel must send 0 POST requests')
        assert.equal((await page.textContent('[data-testid="bom-confirm-activate-btn"]')).trim(), 'Ya, Aktifkan BOM')
        await page.click('[data-testid="bom-confirm-activate-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-detail-status"]')?.textContent?.trim() === 'Aktif')
        const skuAActivateFeedback = await page.evaluate(() => window.getFeedbackDialog())
        assert.equal(skuAActivateFeedback.title, 'BOM Awal diaktifkan')
        assert.equal(skuAActivateFeedback.text, 'BOM Awal sekarang berstatus Aktif.')
        await page.evaluate(() => window.closeFeedbackDialog())
        assert.equal(state.bomActivateRequests.length, skuAActivateBeforeOpen + 1)
        assert.equal(state.bomActivateRequests.at(-1).body.expected_version, 3)
        assert.equal(state.bomActivateRequests.at(-1).body.expected_active_bom_id, null)
        await page.click('[aria-label="Tutup detail BOM"]')
        assert.equal((await page.textContent(`[data-testid="bom-row-revision-${skuABom1.id}"]`)).trim(), 'BOM Awal')

        // 6c. Brand-new SKU B (FG-002, id=111) -> Buat BOM -> revision=1 -> BOM Awal & Aktifkan BOM
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]')
        await page.selectOption('[data-testid="bom-product-select"]', '111')
        await page.waitForSelector('[data-testid="bom-form-revision-context"]')
        assert.equal((await page.textContent('[data-testid="bom-form-title"]')).trim(), 'Buat BOM')
        await page.fill('[data-testid="bom-base-output-input"]', '5')
        await page.selectOption('[data-testid="bom-line-item-0"]', '101')
        await page.fill('[data-testid="bom-line-qty-0"]', '1')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        const skuBBom1 = state.boms.find((b) => b.company_id === 1 && b.product_stock_item_id === 111 && b.revision === 1)
        assert.ok(skuBBom1, 'SKU B first BOM must have numeric revision = 1')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-detail-revision"]')).trim(), 'BOM Awal')
        assert.equal((await page.textContent('[data-testid="bom-open-activate-btn"]')).trim(), 'Aktifkan BOM')
        await page.click('[data-testid="bom-open-activate-btn"]')
        await page.waitForSelector('[data-testid="bom-confirm-activate-btn"]')
        await page.click('[data-testid="bom-confirm-activate-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-detail-status"]')?.textContent?.trim() === 'Aktif')
        await dismissSwal(page)
        await page.click('[aria-label="Tutup detail BOM"]')
        assert.equal((await page.textContent(`[data-testid="bom-row-revision-${skuBBom1.id}"]`)).trim(), 'BOM Awal')

        // 6d. Second recipe for SKU A while parent table is filtered to status=retired -> still switches to Buat Revisi -> Revisi 2 & Aktifkan Revisi; SKU B stays BOM Awal
        await page.selectOption('[data-testid="bom-filter-status"]', 'retired')
        await page.waitForSelector('[data-testid="bom-empty-state"]')
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-form-title"]')).trim(), 'Buat BOM', 'Form must start as Buat BOM before product is chosen')
        await page.selectOption('[data-testid="bom-product-select"]', '110')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-form-title"]')?.textContent?.trim() === 'Buat Revisi')
        assert.equal((await page.textContent('[data-testid="bom-submit-btn"]')).trim(), 'Buat Revisi')
        await page.fill('[data-testid="bom-base-output-input"]', '10')
        await page.selectOption('[data-testid="bom-line-item-0"]', '101')
        await page.fill('[data-testid="bom-line-qty-0"]', '3')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]', { state: 'detached' })
        const skuARev2CreateFeedback = await page.evaluate(() => window.getFeedbackDialog())
        assert.equal(skuARev2CreateFeedback.title, 'Revisi 2 dibuat')
        assert.equal(skuARev2CreateFeedback.text, 'Revisi 2 berhasil dicatat.')
        await page.evaluate(() => window.closeFeedbackDialog())

        const skuABom2 = state.boms.find((b) => b.company_id === 1 && b.product_stock_item_id === 110 && b.revision === 2)
        assert.ok(skuABom2, 'SKU A second BOM must have numeric revision = 2')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-detail-revision"]')).trim(), 'Revisi 2')
        assert.equal((await page.textContent('[data-testid="bom-open-activate-btn"]')).trim(), 'Aktifkan Revisi')
        await page.waitForSelector(`[data-testid="bom-history-chip-${skuABom1.id}"]`)
        assert.match(await page.textContent(`[data-testid="bom-history-chip-${skuABom1.id}"]`), /BOM Awal/)
        assert.match(await page.textContent(`[data-testid="bom-history-chip-${skuABom2.id}"]`), /Revisi 2/)

        await page.click('[data-testid="bom-open-activate-btn"]')
        await page.waitForSelector('[data-testid="bom-activate-replace-info"]')
        assert.equal((await page.textContent('[data-testid="bom-activate-panel-title"]')).trim(), 'Konfirmasi Aktivasi Revisi 2')
        assert.match(await page.textContent('[data-testid="bom-activate-replace-info"]'), /BOM Awal/)
        assert.equal((await page.textContent('[data-testid="bom-confirm-activate-btn"]')).trim(), 'Ya, Aktifkan Revisi')
        await page.click('[data-testid="bom-confirm-activate-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-detail-status"]')?.textContent?.trim() === 'Aktif')
        const skuARev2ActivateFeedback = await page.evaluate(() => window.getFeedbackDialog())
        assert.equal(skuARev2ActivateFeedback.title, 'Revisi 2 diaktifkan')
        assert.equal(skuARev2ActivateFeedback.text, 'Revisi 2 sekarang berstatus Aktif.')
        await page.evaluate(() => window.closeFeedbackDialog())
        await page.click('[aria-label="Tutup detail BOM"]')

        // Clear status filter & verify SKU A has BOM Awal + Revisi 2 while SKU B remains BOM Awal
        await page.selectOption('[data-testid="bom-filter-status"]', '')
        await page.waitForSelector(`[data-testid="bom-row-revision-${skuABom2.id}"]`)
        assert.equal((await page.textContent(`[data-testid="bom-row-revision-${skuABom1.id}"]`)).trim(), 'BOM Awal')
        assert.equal((await page.textContent(`[data-testid="bom-row-revision-${skuABom2.id}"]`)).trim(), 'Revisi 2')
        assert.equal((await page.textContent(`[data-testid="bom-row-revision-${skuBBom1.id}"]`)).trim(), 'BOM Awal')

        // 6e. Retire SKU B BOM Awal -> SKU with ONLY retired BOM still enters Buat Revisi flow -> Revisi 2
        await page.click(`[data-testid="bom-detail-btn-${skuBBom1.id}"]`)
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-open-retire-btn"]')).trim(), 'Hentikan BOM')
        await page.click('[data-testid="bom-open-retire-btn"]')
        await page.waitForSelector('[data-testid="bom-retire-panel"]')
        assert.equal((await page.textContent('[data-testid="bom-retire-panel-title"]')).trim(), 'Konfirmasi Penghentian BOM Awal')
        assert.equal((await page.textContent('[data-testid="bom-confirm-retire-btn"]')).trim(), 'Ya, Hentikan BOM')
        await page.click('[data-testid="bom-confirm-retire-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-detail-status"]')?.textContent?.trim() === 'Pensiun')
        const skuBRetireFeedback = await page.evaluate(() => window.getFeedbackDialog())
        assert.equal(skuBRetireFeedback.title, 'BOM Awal dihentikan')
        assert.equal(skuBRetireFeedback.text, 'BOM Awal sekarang berstatus Pensiun.')
        await page.evaluate(() => window.closeFeedbackDialog())
        await page.click('[aria-label="Tutup detail BOM"]')

        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]')
        await page.selectOption('[data-testid="bom-product-select"]', '111')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-form-title"]')?.textContent?.trim() === 'Buat Revisi')
        assert.equal((await page.textContent('[data-testid="bom-submit-btn"]')).trim(), 'Buat Revisi')
        await page.fill('[data-testid="bom-base-output-input"]', '5')
        await page.selectOption('[data-testid="bom-line-item-0"]', '101')
        await page.fill('[data-testid="bom-line-qty-0"]', '1,5')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        const skuBBom2 = state.boms.find((b) => b.company_id === 1 && b.product_stock_item_id === 111 && b.revision === 2)
        assert.ok(skuBBom2, 'SKU B after retired BOM Awal must create numeric revision = 2')
        assert.equal(skuBBom1.status, 'retired', 'SKU B BOM Awal must remain Pensiun')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-detail-revision"]')).trim(), 'Revisi 2')
        assert.equal((await page.textContent('[data-testid="bom-open-activate-btn"]')).trim(), 'Aktifkan Revisi')
        await page.waitForSelector(`[data-testid="bom-history-chip-${skuBBom1.id}"]`)
        assert.match(await page.textContent(`[data-testid="bom-history-chip-${skuBBom1.id}"]`), /BOM Awal/)
        assert.match(await page.textContent(`[data-testid="bom-history-chip-${skuBBom1.id}"]`), /Pensiun/)

        // Open Aktifkan Revisi when BOM Awal is Pensiun (no active BOM) -> 0 POST on open, exact clean copy, 1 POST on confirm
        const skuBRev2ActivateBeforeOpen = state.bomActivateRequests.length
        const expectedSkuBRev2Version = skuBBom2.version
        await page.click('[data-testid="bom-open-activate-btn"]')
        await page.waitForSelector('[data-testid="bom-activate-no-active-info"]')
        const skuBRev2NoActiveText = (await page.textContent('[data-testid="bom-activate-no-active-info"]')).replace(/\s+/g, ' ').trim()
        assert.equal(
            skuBRev2NoActiveText,
            'Saat ini tidak ada BOM aktif untuk produk ini. Revisi 2 akan menjadi BOM aktif.',
        )
        assert.equal(skuBRev2NoActiveText.includes('expected_active_bom_id'), false, 'Technical parameter must not appear in activation copy')
        assert.equal(state.bomActivateRequests.length, skuBRev2ActivateBeforeOpen, 'Opening Aktifkan Revisi panel must trigger 0 POST activation requests')
        assert.equal((await page.textContent('[data-testid="bom-confirm-activate-btn"]')).trim(), 'Ya, Aktifkan Revisi')

        await page.click('[data-testid="bom-confirm-activate-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-detail-status"]')?.textContent?.trim() === 'Aktif')
        const skuBRev2ActivateFeedback = await page.evaluate(() => window.getFeedbackDialog())
        assert.equal(skuBRev2ActivateFeedback.title, 'Revisi 2 diaktifkan')
        assert.equal(skuBRev2ActivateFeedback.text, 'Revisi 2 sekarang berstatus Aktif.')
        await page.evaluate(() => window.closeFeedbackDialog())
        assert.equal(state.bomActivateRequests.length, skuBRev2ActivateBeforeOpen + 1, 'Confirming Aktifkan Revisi must send exactly 1 POST')
        assert.equal(state.bomActivateRequests.at(-1).bomId, skuBBom2.id)
        assert.equal(state.bomActivateRequests.at(-1).body.expected_active_bom_id, null)
        assert.equal(state.bomActivateRequests.at(-1).body.expected_version, expectedSkuBRev2Version)
        assert.equal(skuBBom2.status, 'active')
        await page.click('[aria-label="Tutup detail BOM"]')

        // 6f. Slow stale history response when switching product (FG-001 with history -> FG-004 brand new) must NOT flip FG-004 to Buat Revisi
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]')
        const staleProdHistGate = makeGate()
        state.holdBomHistoryGate = { companyId: 1, productId: 110, gate: staleProdHistGate }
        await page.selectOption('[data-testid="bom-product-select"]', '110')
        await staleProdHistGate.enteredPromise
        assert.equal((await page.textContent('[data-testid="bom-form-title"]')).trim(), 'Buat BOM', 'While history lookup is loading, title must stay general Buat BOM')

        await page.selectOption('[data-testid="bom-product-select"]', '113') // FG-004 (0 BOMs)
        await page.waitForSelector('[data-testid="bom-form-revision-context"]')
        staleProdHistGate.release()
        await page.waitForTimeout(200)
        assert.equal((await page.textContent('[data-testid="bom-form-title"]')).trim(), 'Buat BOM', 'Stale SKU A history response must NOT switch brand-new FG-004 to Buat Revisi')
        assert.equal((await page.textContent('[data-testid="bom-submit-btn"]')).trim(), 'Buat BOM')

        // 6g. Slow stale history response across company switch (Company 1 FG-001 -> Company 3 FG-C3-01) + lookup 500 fallback keeps Buat BOM & saves cleanly
        const staleCompanyHistGate = makeGate()
        state.holdBomHistoryGate = { companyId: 1, productId: 110, gate: staleCompanyHistGate }
        await page.selectOption('[data-testid="bom-product-select"]', '110')
        await staleCompanyHistGate.enteredPromise
        await page.click('[aria-label="Tutup modal"]')
        await page.selectOption('[data-testid="bom-company-select"]', '3')
        await page.waitForSelector('[data-testid="bom-empty-state"]')
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="bom-product-select"] option')].some((o) => o.textContent.includes('FG-C3-01')))
        state.failNextBomHistoryLookupStatus = 500
        await page.selectOption('[data-testid="bom-product-select"]', '310')
        staleCompanyHistGate.release()
        await page.waitForTimeout(250)
        assert.equal((await page.textContent('[data-testid="bom-form-title"]')).trim(), 'Buat BOM', 'Stale Company 1 history & 500 lookup failure must keep general Buat BOM title')
        assert.equal((await page.textContent('[data-testid="bom-submit-btn"]')).trim(), 'Buat BOM')
        await page.fill('[data-testid="bom-base-output-input"]', '1')
        await page.selectOption('[data-testid="bom-line-item-0"]', '301')
        await page.fill('[data-testid="bom-line-qty-0"]', '1')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-modal"]', { state: 'detached' })
        const c3FallbackFeedback = await page.evaluate(() => window.getFeedbackDialog())
        assert.equal(c3FallbackFeedback.title, 'BOM Awal dibuat', 'After fallback save, toast must use authoritative API revision = 1 (BOM Awal)')
        await page.evaluate(() => window.closeFeedbackDialog())
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-detail-revision"]')).trim(), 'BOM Awal')
        assert.equal((await page.textContent('[data-testid="bom-open-activate-btn"]')).trim(), 'Aktifkan BOM')
        await page.click('[aria-label="Tutup detail BOM"]')

        assert.equal(pageErrors.length, 0, `Unexpected page errors on ${viewportName}: ${pageErrors.join('; ')}`)
        console.log(`PASS [${viewportName} ${viewport.width}x${viewport.height}] Fase 3 + Fase 4 BOM Finished Goods, pagination/interrupt, & BOM Awal/Revisi labels verified (0 pageerror)`)
    } finally {
        await browser.close()
    }
}

const server = await createServer({
    root: '/var/www/erp-frontend',
    server: { host: '127.0.0.1', port: 0, strictPort: false },
    logLevel: 'silent',
    plugins: [
        {
            name: 'smoke-phase3-bom-harness',
            resolveId(id) { return id === '/__smoke.js' ? '\0bom_p3_smoke.js' : null },
            load(id) { return id === '\0bom_p3_smoke.js' ? harness : null },
            configureServer(viteServer) {
                viteServer.middlewares.use((req, res, next) => {
                    if (req.url === '/__smoke.html' || req.url?.startsWith('/inventory/boms')) {
                        res.setHeader('Content-Type', 'text/html')
                        res.end('<!doctype html><html><body><div id="app"></div><script type="module" src="/__smoke.js"></script></body></html>')
                        return
                    }
                    next()
                })
            },
        },
    ],
})

try {
    await server.listen()
    const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}`
    await runViewportSuite(baseUrl, 'desktop', { width: 1440, height: 960 })
    await runViewportSuite(baseUrl, 'mobile', { width: 390, height: 844 })
} finally {
    await server.close()
}
