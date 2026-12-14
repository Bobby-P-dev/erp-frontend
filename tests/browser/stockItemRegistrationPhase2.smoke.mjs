// Targeted Playwright smoke suite for Inventory BOM Finished Goods Fase 2 — UI Pendaftaran Barang Jadi ke Stok.
// Uses an in-process Vite server + stateful simulated API matching Laravel Fase 1 contracts.
// Desktop (1440x960) & Mobile (390x844).

import assert from 'node:assert/strict'
import { createServer } from 'vite'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const harness = `
import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createWebHistory, RouterView } from 'vue-router'
import { registerRouterGuards } from '/src/routers/guards.js'
import AdminLayouts from '/src/layouts/AdminLayouts.vue'
import ItemView from '/src/views/admin/master/ItemView.vue'
import UnitView from '/src/views/admin/master/UnitView.vue'
import { useAuthStore } from '/src/stores/auth.js'
import api from '/src/services/api.js'
import '/src/style.css'

api.defaults.baseURL = location.origin

const placeholder = (label) => ({ render: () => h('div', { class: 'p-6 text-sm text-slate-700', 'data-testid': 'placeholder' }, label) })

const router = createRouter({
    history: createWebHistory(),
    routes: [
        { path: '/', name: 'user.dashboard', component: placeholder('Dashboard'), meta: { requiresAuth: true } },
        { path: '/login', name: 'login', component: placeholder('Login'), meta: { guest: true } },
        {
            path: '/admin',
            name: 'admin',
            component: AdminLayouts,
            meta: { requiresAuth: true, permission: 'admin.read' },
            children: [
                { path: 'dashboard', name: 'admin.dashboard', component: placeholder('Admin Dashboard') },
                { path: 'master/company', name: 'admin.master.company', component: placeholder('Company') },
                { path: 'master/division', name: 'admin.master.division', component: placeholder('Division') },
                { path: 'master/position', name: 'admin.master.position', component: placeholder('Position') },
                { path: 'master/permission-category', name: 'admin.master.permission-category', component: placeholder('PermCat') },
                { path: 'master/permission', name: 'admin.master.permission', component: placeholder('Perm') },
                { path: 'master/roles', name: 'admin.master.role', component: placeholder('Roles') },
                { path: 'master/job-levels', name: 'admin.master.job-level', component: placeholder('JobLevels') },
                { path: 'master/employees', name: 'admin.master.employee', component: placeholder('Employees') },
                { path: 'master/accounting-category', name: 'admin.master.accounting-category', component: placeholder('AccCat') },
                { path: 'master/accounting-subcategory', name: 'admin.master.accounting-subcategory', component: placeholder('AccSub') },
                { path: 'master/accounting-account', name: 'admin.master.accounting-account', component: placeholder('Acc') },
                { path: 'master/currencies', name: 'admin.master.currency', component: placeholder('Currencies') },
                { path: 'master/taxes', name: 'admin.master.tax', component: placeholder('Taxes') },
                { path: 'master/suppliers', name: 'admin.master.supplier', component: placeholder('Suppliers') },
                { path: 'master/items', name: 'admin.master.item', component: ItemView },
                { path: 'master/units', name: 'admin.master.unit', component: UnitView },
                { path: 'master/warehouses', name: 'admin.master.warehouses', component: placeholder('Warehouses') },
                { path: 'master/users', name: 'admin.master.user', component: placeholder('Users') },
                { path: 'audit-logs', name: 'admin.audit-logs', component: placeholder('Audit') },
                { path: 'settings/approvals', name: 'admin.settings.approval', component: placeholder('Approvals') },
            ],
        },
    ],
})

const app = createApp({ render: () => h(RouterView) })
const pinia = createPinia()
app.use(pinia)
const authStore = useAuthStore(pinia)
registerRouterGuards(router, authStore)

const storedUser = sessionStorage.getItem('__smoke_user')
if (storedUser) {
    authStore.user = JSON.parse(storedUser)
    authStore.profile = authStore.user.employee || null
    authStore.isAuthenticated = true
}

window.setSmokeUser = (u) => {
    sessionStorage.setItem('__smoke_user', JSON.stringify(u))
    authStore.user = u
    authStore.profile = u?.employee || null
    authStore.isAuthenticated = Boolean(u)
}
window.navigateTo = (loc) => router.push(loc)

app.use(router)
router.isReady().then(() => app.mount('#app'))
`

function makeUsers() {
    return {
        viewerNoManage: {
            id: 101,
            name: 'Viewer Master',
            account_type: 'employee',
            roles: [{ name: 'Viewer' }],
            all_permissions: ['admin.read', 'warehouse-master.read'],
            employee: { id: 101, company_id: 1, company: { id: 1, code: 'CMP-A', name: 'PT Alpha' } },
        },
        companyOperator: {
            id: 102,
            name: 'Operator Gudang Alpha',
            account_type: 'employee',
            roles: [{ name: 'Warehouse Admin' }],
            all_permissions: ['admin.read', 'warehouse-master.read', 'warehouse-master.manage'],
            employee: { id: 102, company_id: 1, company: { id: 1, code: 'CMP-A', name: 'PT Alpha' } },
        },
        superAdmin: {
            id: 103,
            name: 'Super Admin Internal',
            account_type: 'employee',
            roles: [{ name: 'Super Admin' }],
            all_permissions: ['admin.read', 'warehouse-master.read', 'warehouse-master.manage'],
            employee: { id: 103, company_id: 1, company: { id: 1, code: 'CMP-A', name: 'PT Alpha' } },
        },
    }
}

function createMockState() {
    const units = [
        { id: 1, code: 'PCS', name: 'Pieces' },
        { id: 2, code: 'KG', name: 'Kilogram' },
        { id: 3, code: 'SET', name: 'Set' },
    ]
    const companies = [
        { id: 1, code: 'CMP-A', name: 'PT Alpha' },
        { id: 2, code: 'CMP-B', name: 'PT Beta' },
        { id: 3, code: 'CMP-C', name: 'PT Charlie' },
        { id: 4, code: 'CMP-D', name: 'PT Delta' },
        { id: 5, code: 'CMP-E', name: 'PT Echo' },
        { id: 6, code: 'CMP-F', name: 'PT Foxtrot Manufaktur' },
    ]
    const items = [
        { id: 10, code: 'FG-NEW-01', name: 'Panel Kontrol A', item_type: 'Finished Goods', unit_id: 1, unit: units[0], accounting_account: null },
        { id: 20, code: 'FG-01', name: 'Panel Halaman Dua', item_type: 'Finished Goods', unit_id: 2, unit: units[1], accounting_account: null },
        { id: 30, code: 'FG-ERR-01', name: 'Panel Lookup Gagal', item_type: 'Finished Goods', unit_id: 2, unit: units[1], accounting_account: null },
        { id: 40, code: 'FG-CONF-01', name: 'Panel Konflik 422', item_type: 'Finished Goods', unit_id: 2, unit: units[1], accounting_account: null },
        { id: 50, code: 'FG-403-01', name: 'Panel Forbidden', item_type: 'Finished Goods', unit_id: 2, unit: units[1], accounting_account: null },
        { id: 60, code: 'FG-404-01', name: 'Panel Not Found', item_type: 'Finished Goods', unit_id: 2, unit: units[1], accounting_account: null },
        { id: 65, code: 'FG-KEY-01', name: 'Panel Keyboard PCS ke KG', item_type: 'Finished Goods', unit_id: 1, unit: units[0], accounting_account: null },
        { id: 66, code: 'FG-C6-01', name: 'Panel Perusahaan Keenam', item_type: 'Finished Goods', unit_id: 2, unit: units[1], accounting_account: null },
        { id: 67, code: 'FG-KB-01', name: 'Panel Keyboard Perusahaan Keenam', item_type: 'Finished Goods', unit_id: 2, unit: units[1], accounting_account: null },
        { id: 70, code: 'RM-STEEL-01', name: 'Baja Lembaran', item_type: 'Raw Material', unit_id: 2, unit: units[1], accounting_account: null },
        { id: 80, code: 'SRV-INST-01', name: 'Jasa Instalasi', item_type: 'Service', unit_id: 1, unit: units[0], accounting_account: null },
    ]

    let nextStockItemId = 500
    // Map: `${companyId}:${itemId}` -> stockItem record
    const stockItems = new Map()
    // Pre-seed FG-01 (id 20) in company 1
    stockItems.set('1:20', {
        id: 205,
        company_id: 1,
        item: { id: 20, code: 'FG-01', name: 'Panel Halaman Dua', item_type: 'Finished Goods' },
        unit: units[1],
        allows_fraction: true,
    })

    return {
        units,
        companies,
        items,
        stockItems,
        nextStockItemId: () => ++nextStockItemId,
        lookupCalls: [],
        companySearchCalls: [],
        putCalls: [],
        failLookupOnceForCode: new Set(['FG-ERR-01']),
        failCompanySearchCount: 0,
        companySearchDelayByQuery: new Map(),
        companySearchGateByQuery: new Map(),
        conflictTriggered: false,
        delayCompany1LookupMs: 0,
        delayPutMs: 0,
        force200ForKey: new Set(),
    }
}

async function runViewportSuite(baseUrl, viewportName, viewport) {
    const state = createMockState()
    const users = makeUsers()
    const browser = await chromium.launch({
        headless: true,
        executablePath: process.env.CHROME_EXECUTABLE_PATH || '/usr/bin/google-chrome-stable',
    })

    try {
        const context = await browser.newContext({ viewport })
        const page = await context.newPage()
        const pageErrors = []
        page.on('pageerror', (err) => {
            console.error('[pageerror]', err.message || String(err))
            pageErrors.push(err.message || String(err))
        })

        await page.route('**/api/v1/**', async (route) => {
            const req = route.request()
            const url = new URL(req.url())
            const path = url.pathname
            const method = req.method()

            const json = (status, body) =>
                route.fulfill({
                    status,
                    contentType: 'application/json',
                    body: JSON.stringify(body),
                })

            if (path === '/api/v1/items' && method === 'GET') {
                return json(200, {
                    data: state.items,
                    current_page: 1,
                    last_page: 1,
                    from: 1,
                    to: state.items.length,
                    total: state.items.length,
                })
            }

            if (path === '/api/v1/unit/search' && method === 'GET') {
                const q = (url.searchParams.get('search') || '').toLowerCase()
                const filtered = state.units.filter(
                    (u) => !q || u.code.toLowerCase().includes(q) || u.name.toLowerCase().includes(q)
                )
                return json(200, { data: filtered })
            }

            if (path === '/api/v1/accounting-account/search' && method === 'GET') {
                return json(200, { data: [] })
            }

            if (path === '/api/v1/approval-requests/pending-count' && method === 'GET') {
                return json(200, { data: { count: 0 } })
            }

            if (path === '/api/v1/units' && method === 'GET') {
                return json(200, {
                    data: state.units,
                    meta: { current_page: 1, last_page: 1, per_page: 10, total: state.units.length, from: 1, to: state.units.length },
                })
            }

            if (path === '/api/v1/companies/search' && method === 'GET') {
                const rawQuery = (url.searchParams.get('search') || '').trim()
                state.companySearchCalls.push(rawQuery)
                const delayMs = state.companySearchDelayByQuery.get(rawQuery) || 0
                if (delayMs > 0) {
                    await new Promise((r) => setTimeout(r, delayMs))
                }
                const gatePromise = state.companySearchGateByQuery.get(rawQuery)
                if (gatePromise) {
                    await gatePromise
                }
                if (state.failCompanySearchCount > 0) {
                    state.failCompanySearchCount -= 1
                    return json(500, { message: 'Gagal memuat daftar perusahaan dari server.' })
                }
                const q = rawQuery.toLowerCase()
                const filtered = state.companies
                    .filter((c) => !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q))
                    .slice(0, 5)
                return json(200, { data: filtered })
            }

            const stockListMatch = path.match(/^\/api\/v1\/inventory\/companies\/(\d+)\/stock-items$/)
            if (stockListMatch && method === 'GET') {
                const companyId = Number(stockListMatch[1])
                const search = url.searchParams.get('search') || ''
                const pageNum = Number(url.searchParams.get('page') || '1')
                state.lookupCalls.push({ companyId, search, page: pageNum })

                if (companyId === 1 && state.delayCompany1LookupMs > 0) {
                    await new Promise((r) => setTimeout(r, state.delayCompany1LookupMs))
                }

                if (state.failLookupOnceForCode.has(search)) {
                    state.failLookupOnceForCode.delete(search)
                    return json(500, { message: 'Gagal menghubungi server stok sementara.' })
                }

                // Multi-page simulation for FG-01: page 1 has only similar SKU codes, page 2 has exact item.id 20
                if (companyId === 1 && search === 'FG-01') {
                    if (pageNum === 1) {
                        return json(200, {
                            data: [
                                { id: 901, item: { id: 901, code: 'FG-010', name: 'Panel Mirip 10', item_type: 'Finished Goods' }, unit: state.units[0], allows_fraction: false },
                                { id: 902, item: { id: 902, code: 'FG-011', name: 'Panel Mirip 11', item_type: 'Finished Goods' }, unit: state.units[0], allows_fraction: false },
                            ],
                            meta: { current_page: 1, last_page: 2, total: 3 },
                        })
                    }
                    const exact = state.stockItems.get('1:20')
                    return json(200, {
                        data: exact ? [exact] : [],
                        meta: { current_page: 2, last_page: 2, total: 3 },
                    })
                }

                const matching = []
                for (const [key, record] of state.stockItems.entries()) {
                    if (!key.startsWith(`${companyId}:`)) continue
                    if (!search || record.item.code.toLowerCase().includes(search.toLowerCase())) {
                        matching.push(record)
                    }
                }
                return json(200, {
                    data: matching,
                    meta: { current_page: pageNum, last_page: 1, total: matching.length },
                })
            }

            const putMatch = path.match(/^\/api\/v1\/inventory\/companies\/(\d+)\/stock-items\/(\d+)$/)
            if (putMatch && method === 'PUT') {
                const companyId = Number(putMatch[1])
                const itemId = Number(putMatch[2])
                const body = JSON.parse(req.postData() || '{}')
                state.putCalls.push({ companyId, itemId, body })

                if (state.delayPutMs > 0) {
                    await new Promise((r) => setTimeout(r, state.delayPutMs))
                }

                if (itemId === 50) {
                    return json(403, { message: 'Anda tidak memiliki izin mengelola stok perusahaan ini.' })
                }
                if (itemId === 60) {
                    return json(404, { message: 'Master Item tidak ditemukan.' })
                }
                if (itemId === 40 && !state.conflictTriggered) {
                    state.conflictTriggered = true
                    // Simulate another actor already registered item 40 with SET / integer-only
                    state.stockItems.set(`${companyId}:40`, {
                        id: 409,
                        company_id: companyId,
                        item: { id: 40, code: 'FG-CONF-01', name: 'Panel Konflik 422', item_type: 'Finished Goods' },
                        unit: state.units[2],
                        allows_fraction: false,
                    })
                    return json(422, {
                        message: 'Item ini sudah terdaftar dengan pengaturan stok yang berbeda.',
                        errors: {
                            stock_unit_id: ['Item ini sudah terdaftar dengan pengaturan stok yang berbeda.'],
                        },
                    })
                }

                const item = state.items.find((i) => i.id === itemId)
                const unit = state.units.find((u) => u.id === Number(body.stock_unit_id))
                if (unit?.code?.toLowerCase() === 'pcs' && body.allows_fraction) {
                    return json(422, {
                        message: 'Satuan pcs harus bilangan bulat.',
                        errors: { allows_fraction: ['Satuan pcs harus bilangan bulat.'] },
                    })
                }

                const key = `${companyId}:${itemId}`
                const existing = state.stockItems.get(key)
                if (existing) {
                    return json(200, { data: existing })
                }
                const created = {
                    id: state.nextStockItemId(),
                    company_id: companyId,
                    item: { id: item.id, code: item.code, name: item.name, item_type: item.item_type },
                    unit,
                    allows_fraction: Boolean(body.allows_fraction),
                }
                state.stockItems.set(key, created)
                const status = state.force200ForKey.has(key) ? 200 : 201
                return json(status, { data: created })
            }

            return json(404, { message: `Unhandled route ${method} ${path}` })
        })

        // 1. User without warehouse-master.manage cannot see action buttons
        await page.goto(`${baseUrl}/__smoke.html`, { waitUntil: 'networkidle' })
        await page.waitForFunction(() => typeof window.setSmokeUser === 'function')
        await page.evaluate((u) => window.setSmokeUser(u), users.viewerNoManage)
        await page.evaluate(() => window.navigateTo('/admin/master/items'))
        await page.getByText('FG-NEW-01').waitFor({ state: 'visible' })
        assert.equal(await page.locator('[data-testid^="register-stock-item-btn-"]').count(), 0, 'Viewer without manage permission must see 0 register buttons')

        // 2. Operator with warehouse-master.manage sees buttons ONLY on Finished Goods
        await page.evaluate((u) => window.setSmokeUser(u), users.companyOperator)
        await page.reload({ waitUntil: 'networkidle' })
        await page.getByText('FG-NEW-01').waitFor({ state: 'visible' })
        assert.equal(await page.getByTestId('register-stock-item-btn-10').isVisible(), true)
        assert.equal(await page.getByTestId('register-stock-item-btn-70').count(), 0, 'Raw Material must not show button')
        assert.equal(await page.getByTestId('register-stock-item-btn-80').count(), 0, 'Service must not show button')

        // 3. New registration (201) + PCS rule + double submit guard + persistence after reload
        state.delayPutMs = 180
        await page.getByTestId('register-stock-item-btn-10').click()
        await page.getByTestId('register-stock-item-dialog').waitFor({ state: 'visible' })
        await page.getByTestId('stock-reg-company-readonly').waitFor({ state: 'visible' })
        assert.match(await page.getByTestId('stock-reg-company-readonly').textContent(), /PT Alpha/)
        await page.getByTestId('stock-reg-status-unregistered').waitFor({ state: 'visible' })
        await page.getByTestId('stock-reg-pcs-hint').waitFor({ state: 'visible' })
        assert.equal(await page.getByTestId('stock-reg-allows-fraction').isDisabled(), true, 'PCS must disable fraction checkbox')
        assert.equal(await page.getByTestId('stock-reg-allows-fraction').isChecked(), false, 'PCS fraction checkbox must be unchecked')

        // Attempt rapid double submit (UI click + immediate programmatic form submit while PUT is in flight)
        const submitBtn = page.getByTestId('stock-reg-submit-btn')
        await submitBtn.click()
        assert.equal(await submitBtn.isDisabled(), true, 'Submit button must disable immediately while submitting')
        await page.evaluate(() => {
            const form = document.querySelector('[data-testid="stock-reg-status-unregistered"]')
            form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        })
        await page.getByTestId('stock-reg-status-registered').waitFor({ state: 'visible' })
        await page.getByTestId('stock-reg-success-alert').waitFor({ state: 'visible' })
        assert.equal(state.putCalls.filter((c) => c.companyId === 1 && c.itemId === 10).length, 1, 'Double submit must send only 1 PUT')
        assert.deepEqual(state.putCalls[0].body, { stock_unit_id: 1, allows_fraction: false })
        state.delayPutMs = 0

        // Dismiss SweetAlert if shown, then reload page and confirm status remains Terdaftar
        await page.reload({ waitUntil: 'networkidle' })
        await page.getByText('FG-NEW-01').waitFor({ state: 'visible' })
        await page.getByTestId('register-stock-item-btn-10').click()
        await page.getByTestId('stock-reg-status-registered').waitFor({ state: 'visible' })
        assert.match(await page.getByTestId('stock-reg-saved-unit').textContent(), /PCS/)
        assert.match(await page.getByTestId('stock-reg-saved-fraction').textContent(), /Hanya Bilangan Bulat/)
        await page.getByTestId('stock-reg-close-btn').click()
        await page.getByTestId('register-stock-item-dialog').waitFor({ state: 'hidden' })

        // 4. SKU detected on page 2 (ignoring similar codes FG-010/FG-011 on page 1)
        await page.getByTestId('register-stock-item-btn-20').click()
        await page.getByTestId('stock-reg-status-registered').waitFor({ state: 'visible' })
        assert.match(await page.getByTestId('stock-reg-saved-id').textContent(), /#205/)
        assert.match(await page.getByTestId('stock-reg-saved-unit').textContent(), /KG/)
        assert.match(await page.getByTestId('stock-reg-saved-fraction').textContent(), /Diizinkan/)
        const page2Calls = state.lookupCalls.filter((c) => c.search === 'FG-01')
        assert.equal(page2Calls.some((c) => c.page === 1) && page2Calls.some((c) => c.page === 2), true, 'Must scan page 1 and page 2')
        await page.getByTestId('stock-reg-close-btn').click()
        await page.getByTestId('register-stock-item-dialog').waitFor({ state: 'hidden' })

        // 5. Lookup failure shows error + retry (never misclassifies as unregistered)
        await page.getByTestId('register-stock-item-btn-30').click()
        await page.getByTestId('stock-reg-status-error').waitFor({ state: 'visible' })
        assert.equal(await page.getByTestId('stock-reg-status-unregistered').count(), 0)
        await page.getByTestId('stock-reg-retry-lookup-btn').click()
        await page.getByTestId('stock-reg-status-unregistered').waitFor({ state: 'visible' })
        await page.getByRole('button', { name: 'Batal' }).click()
        await page.getByTestId('register-stock-item-dialog').waitFor({ state: 'hidden' })

        // 6. 422 Config conflict reloads actual saved config
        await page.getByTestId('register-stock-item-btn-40').click()
        await page.getByTestId('stock-reg-status-unregistered').waitFor({ state: 'visible' })
        assert.equal(await page.getByTestId('stock-reg-allows-fraction').isDisabled(), false, 'KG allows toggling fraction')
        await page.getByTestId('stock-reg-allows-fraction').check()
        await page.getByTestId('stock-reg-submit-btn').click()
        await page.getByTestId('stock-reg-status-registered').waitFor({ state: 'visible' })
        await page.getByTestId('stock-reg-conflict-alert').waitFor({ state: 'visible' })
        assert.match(await page.getByTestId('stock-reg-saved-unit').textContent(), /SET/)
        assert.match(await page.getByTestId('stock-reg-saved-fraction').textContent(), /Hanya Bilangan Bulat/)
        await page.getByTestId('stock-reg-close-btn').click()
        await page.getByTestId('register-stock-item-dialog').waitFor({ state: 'hidden' })

        // 7. 403 and 404 submit handling
        await page.getByTestId('register-stock-item-btn-50').click()
        await page.getByTestId('stock-reg-status-unregistered').waitFor({ state: 'visible' })
        await page.getByTestId('stock-reg-submit-btn').click()
        await page.getByTestId('stock-reg-submit-error').waitFor({ state: 'visible' })
        assert.match(await page.getByTestId('stock-reg-submit-error').textContent(), /tidak memiliki izin/i)
        await page.getByRole('button', { name: 'Batal' }).click()
        await page.getByTestId('register-stock-item-dialog').waitFor({ state: 'hidden' })

        await page.getByTestId('register-stock-item-btn-60').click()
        await page.getByTestId('stock-reg-status-unregistered').waitFor({ state: 'visible' })
        await page.getByTestId('stock-reg-submit-btn').click()
        await page.getByTestId('stock-reg-submit-error').waitFor({ state: 'visible' })
        assert.match(await page.getByTestId('stock-reg-submit-error').textContent(), /tidak ditemukan/i)
        await page.getByRole('button', { name: 'Batal' }).click()
        await page.getByTestId('register-stock-item-dialog').waitFor({ state: 'hidden' })

        // 8. Internal Super Admin: company isolation, stale response suppression, and 200 idempotent success
        await page.evaluate((u) => window.setSmokeUser(u), users.superAdmin)
        await page.reload({ waitUntil: 'networkidle' })
        await page.getByText('FG-NEW-01').waitFor({ state: 'visible' })

        state.delayCompany1LookupMs = 350
        await page.getByTestId('register-stock-item-btn-10').click()
        const companyPicker = page.getByTestId('stock-reg-company-picker')
        await companyPicker.waitFor({ state: 'visible' })
        // Immediately switch to Company 2 while Company 1 lookup is still in flight
        await companyPicker.getByText('PT Alpha (CMP-A)').click()
        await companyPicker.getByText('PT Beta (CMP-B)').click()
        await page.getByTestId('stock-reg-status-unregistered').waitFor({ state: 'visible' })
        // Wait past Company 1 delay to prove late Company 1 (registered) response did NOT overwrite Company 2 (unregistered)
        await page.waitForTimeout(450)
        assert.equal(await page.getByTestId('stock-reg-status-unregistered').isVisible(), true, 'Stale Company 1 response must be ignored')
        state.delayCompany1LookupMs = 0

        // Register in Company 2 treating HTTP 200 as success too
        state.force200ForKey.add('2:10')
        await page.getByTestId('stock-reg-submit-btn').click()
        await page.getByTestId('stock-reg-status-registered').waitFor({ state: 'visible' })
        assert.match(await page.getByTestId('stock-reg-success-alert').textContent(), /konfigurasi yang sama/i)
        assert.equal(state.putCalls.some((c) => c.companyId === 2 && c.itemId === 10), true)
        await page.getByTestId('stock-reg-close-btn').click()
        await page.getByTestId('register-stock-item-dialog').waitFor({ state: 'hidden' })

        // 9. P2.1: Enter in unit SearchableSelect does NOT submit PCS; selecting KG + Enter on submit button submits KG
        const putsBeforeP21 = state.putCalls.length
        await page.getByTestId('register-stock-item-btn-65').click()
        await page.getByTestId('stock-reg-status-unregistered').waitFor({ state: 'visible' })
        await page.getByTestId('stock-reg-status-unregistered').getByText('PCS - Pieces').click()
        const unitSearchInput = page.locator('input[placeholder="Cari kode atau nama satuan..."]')
        await unitSearchInput.fill('KG')
        await unitSearchInput.press('Enter')
        await page.waitForTimeout(250)
        assert.equal(state.putCalls.length, putsBeforeP21, 'P2.1: Enter inside unit search must trigger 0 PUT')
        assert.equal(await page.getByTestId('stock-reg-status-unregistered').isVisible(), true, 'P2.1: Form must remain open')

        // Confirm KG selection, enable fraction, focus submit button, and submit with Enter key
        await page.getByTestId('stock-reg-status-unregistered').getByText('KG - Kilogram').click()
        assert.equal(await page.getByTestId('stock-reg-allows-fraction').isDisabled(), false, 'KG allows toggling fraction')
        await page.getByTestId('stock-reg-allows-fraction').check()
        const submitKeyboardBtn = page.getByTestId('stock-reg-submit-btn')
        await submitKeyboardBtn.focus()
        await page.keyboard.press('Enter')
        await page.getByTestId('stock-reg-status-registered').waitFor({ state: 'visible' })
        const p21Puts = state.putCalls.slice(putsBeforeP21)
        assert.equal(p21Puts.length, 1, 'P2.1: Exactly 1 PUT after keyboard submit on button')
        assert.deepEqual(p21Puts[0].body, { stock_unit_id: 2, allows_fraction: true })
        await page.getByTestId('stock-reg-close-btn').click()
        await page.getByTestId('register-stock-item-dialog').waitFor({ state: 'hidden' })

        // 10. P2.2: Fresh page as Super Admin when GET /companies/search returns 500 -> blocks registration + Retry works
        state.failCompanySearchCount = 1
        await page.reload({ waitUntil: 'networkidle' })
        await page.getByText('FG-C6-01').waitFor({ state: 'visible' })
        const lookupsBeforeP22 = state.lookupCalls.length
        const putsBeforeP22 = state.putCalls.length
        await page.getByTestId('register-stock-item-btn-66').click()
        await page.getByTestId('stock-reg-companies-error').waitFor({ state: 'visible' })
        await page.getByTestId('stock-reg-retry-companies-btn').waitFor({ state: 'visible' })
        await page.waitForTimeout(250)
        assert.equal(await page.getByTestId('stock-reg-submit-btn').count(), 0, 'P2.2: Submit button must not be active when company list failed')
        assert.equal(state.lookupCalls.length, lookupsBeforeP22, 'P2.2: Must NOT silently check stock-items on fallback own company')
        assert.equal(state.putCalls.length, putsBeforeP22, 'P2.2: Must send 0 PUT while destination company is unavailable')

        // Click Coba Lagi -> succeeds and loads status for displayed Company 1
        await page.getByTestId('stock-reg-retry-companies-btn').click()
        await page.getByTestId('stock-reg-company-picker').waitFor({ state: 'visible' })
        await page.getByTestId('stock-reg-status-unregistered').waitFor({ state: 'visible' })
        assert.match(await page.getByTestId('stock-reg-company-picker').textContent(), /PT Alpha \(CMP-A\)/)
        assert.equal(state.lookupCalls.slice(lookupsBeforeP22).some((c) => c.companyId === 1 && c.search === 'FG-C6-01'), true)

        // 11. P3: 6 active companies (backend take 5) -> search Company 6, preserve selection while typing, ignore stale search response
        const pickerP3 = page.getByTestId('stock-reg-company-picker')
        const lookupsBeforeSearchP3 = state.lookupCalls.length
        // Open company picker: initial 5 do NOT contain Company 6
        await pickerP3.getByText('PT Alpha (CMP-A)').click()
        const companySearchInput = page.locator('input[placeholder="Cari nama atau kode perusahaan..."]')
        await companySearchInput.waitFor({ state: 'visible' })
        assert.equal(await pickerP3.getByText('PT Foxtrot Manufaktur (CMP-F)').count(), 0, 'P3: Company 6 is outside initial 5 results')

        // Delay slow query "CMP-C", then quickly replace with "CMP-F" to prove stale response does not overwrite results or selection
        state.companySearchDelayByQuery.set('CMP-C', 450)
        await companySearchInput.fill('CMP-C')
        await page.waitForTimeout(350) // debounce fires slow CMP-C request
        await companySearchInput.fill('CMP-F')
        await pickerP3.getByText('PT Foxtrot Manufaktur (CMP-F)').waitFor({ state: 'visible' })
        // Typing alone must NOT change selected company or trigger GET /stock-items
        assert.equal(state.lookupCalls.length, lookupsBeforeSearchP3, 'P3: Typing company search must NOT trigger stock-items lookup')
        // Wait past slow CMP-C response to confirm stale search response did not wipe CMP-F option
        await page.waitForTimeout(500)
        assert.equal(await pickerP3.getByText('PT Foxtrot Manufaktur (CMP-F)').isVisible(), true, 'P3: Stale CMP-C response must be ignored')
        state.companySearchDelayByQuery.clear()

        // Confirm selection of Company 6 -> GET status & PUT must use companyId = 6
        await pickerP3.getByText('PT Foxtrot Manufaktur (CMP-F)').click()
        await page.getByTestId('stock-reg-status-unregistered').waitFor({ state: 'visible' })
        assert.equal(state.lookupCalls.slice(lookupsBeforeSearchP3).some((c) => c.companyId === 6 && c.search === 'FG-C6-01'), true, 'P3: GET stock-items must target company 6')

        const putsBeforeP3 = state.putCalls.length
        await page.getByTestId('stock-reg-submit-btn').click()
        await page.getByTestId('stock-reg-status-registered').waitFor({ state: 'visible' })
        const p3Puts = state.putCalls.slice(putsBeforeP3)
        assert.equal(p3Puts.length, 1)
        assert.equal(p3Puts[0].companyId, 6, 'P3: PUT must register into company 6')
        assert.equal(p3Puts[0].itemId, 66)
        await page.getByTestId('stock-reg-close-btn').click()
        await page.getByTestId('register-stock-item-dialog').waitFor({ state: 'hidden' })

        // 12. P3 Keyboard-only Company Picker (Tab -> Space/Enter -> search CMP-F -> ArrowDown/ArrowUp -> Enter -> Escape -> Tab to submit -> Enter)
        await page.getByTestId('register-stock-item-btn-67').click()
        await page.getByTestId('register-stock-item-dialog').waitFor({ state: 'visible' })
        await page.getByTestId('stock-reg-status-unregistered').waitFor({ state: 'visible' })

        const kbPicker = page.getByTestId('stock-reg-company-picker')
        const kbTrigger = kbPicker.locator('#stock-reg-company')
        const kbSearchInput = kbPicker.locator('input[role="combobox"]')
        const kbListbox = kbPicker.locator('[role="listbox"]')

        // Reach Perusahaan Tujuan trigger strictly via Tab (no click/focus shortcut)
        let reachedTriggerViaTab = false
        for (let i = 0; i < 12; i += 1) {
            await page.keyboard.press('Tab')
            const activeId = await page.evaluate(() => document.activeElement?.id || '')
            if (activeId === 'stock-reg-company') {
                reachedTriggerViaTab = true
                break
            }
        }
        assert.equal(reachedTriggerViaTab, true, 'P3-KB: Perusahaan Tujuan trigger must be reachable via Tab')
        assert.equal(await kbTrigger.getAttribute('aria-haspopup'), 'listbox')
        assert.equal(await kbTrigger.getAttribute('aria-expanded'), 'false')
        assert.equal(await page.getByLabel('Perusahaan Tujuan').getAttribute('id'), 'stock-reg-company')

        // Open dropdown with Space -> focus moves to search input; Enter on empty search results does NOT submit
        const lookupsBeforeKb = state.lookupCalls.length
        const putsBeforeKb = state.putCalls.length
        await page.keyboard.press('Space')
        await kbListbox.waitFor({ state: 'visible' })
        assert.equal(await kbTrigger.getAttribute('aria-expanded'), 'true')
        assert.equal(await kbListbox.getAttribute('aria-label'), 'Perusahaan Tujuan')
        assert.equal(
            await page.evaluate(() => document.activeElement?.getAttribute('role')),
            'combobox',
            'P3-KB: Opening dropdown via Space must focus search input'
        )
        assert.equal(await kbSearchInput.inputValue(), '', 'P3-KB: Space must not insert whitespace into search input')

        await page.keyboard.type('ZZZ-NONE')
        await kbListbox.getByText('Tidak ditemukan data yang sesuai.').waitFor({ state: 'visible' })
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('Enter')
        await page.waitForTimeout(150)
        assert.equal(state.lookupCalls.length, lookupsBeforeKb, 'P3-KB: Enter on empty results must trigger 0 GET stock-items')
        assert.equal(state.putCalls.length, putsBeforeKb, 'P3-KB: Enter on empty results must trigger 0 PUT')
        assert.equal(await kbListbox.isVisible(), true, 'P3-KB: Dropdown stays open when Enter has no valid option')

        // Press Escape -> closes dropdown, keeps PT Alpha selection, keeps dialog open, restores focus to trigger
        await page.keyboard.press('Escape')
        await kbListbox.waitFor({ state: 'hidden' })
        assert.equal(await page.getByTestId('register-stock-item-dialog').isVisible(), true, 'P3-KB: Escape on open dropdown must keep dialog open')
        assert.equal(await kbTrigger.getAttribute('aria-expanded'), 'false')
        assert.match(await kbTrigger.textContent(), /PT Alpha \(CMP-A\)/)
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'stock-reg-company', 'P3-KB: Escape must restore focus to trigger')
        assert.equal(state.lookupCalls.length, lookupsBeforeKb)
        assert.equal(state.putCalls.length, putsBeforeKb)

        // Open dropdown with Enter -> search CMP-F (gated) -> Enter while loading does NOT submit -> ArrowDown/ArrowUp -> Enter selects CMP-F
        let releaseCmpFSearch = null
        state.companySearchGateByQuery.set('CMP-F', new Promise((resolve) => {
            releaseCmpFSearch = resolve
        }))
        await page.keyboard.press('Enter')
        await kbListbox.waitFor({ state: 'visible' })
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'combobox')
        await page.keyboard.type('CMP-F')
        // Wait for debounce to trigger loading state, then press Enter while still loading
        await kbListbox.getByText('Mencari...').waitFor({ state: 'visible' })
        await page.keyboard.press('Enter')
        assert.equal(state.lookupCalls.length, lookupsBeforeKb, 'P3-KB: Enter while loading must trigger 0 GET stock-items')
        assert.equal(state.putCalls.length, putsBeforeKb, 'P3-KB: Enter while loading must trigger 0 PUT')
        assert.equal(await kbListbox.isVisible(), true, 'P3-KB: Dropdown stays open when Enter pressed while loading')
        state.companySearchGateByQuery.delete('CMP-F')
        releaseCmpFSearch?.()

        const cmpFOption = kbListbox.locator('[role="option"]', { hasText: 'PT Foxtrot Manufaktur (CMP-F)' })
        await cmpFOption.waitFor({ state: 'visible' })
        assert.equal(state.lookupCalls.length, lookupsBeforeKb, 'P3-KB: Typing CMP-F must trigger 0 extra GET stock-items')
        assert.equal(state.putCalls.length, putsBeforeKb, 'P3-KB: Typing CMP-F must trigger 0 PUT')

        // Navigate with ArrowDown and ArrowUp -> verify highlight & aria-activedescendant, still 0 GET & 0 PUT
        await page.keyboard.press('ArrowDown')
        assert.equal(await cmpFOption.getAttribute('data-highlighted'), 'true')
        const highlightedOptionId = await cmpFOption.getAttribute('id')
        assert.ok(highlightedOptionId, 'P3-KB: Option must have an id for aria-activedescendant')
        assert.equal(await kbSearchInput.getAttribute('aria-activedescendant'), highlightedOptionId)
        await page.keyboard.press('ArrowUp')
        assert.equal(await cmpFOption.getAttribute('data-highlighted'), 'true')
        assert.equal(state.lookupCalls.length, lookupsBeforeKb, 'P3-KB: Arrow navigation must trigger 0 extra GET stock-items')
        assert.equal(state.putCalls.length, putsBeforeKb, 'P3-KB: Arrow navigation must trigger 0 PUT')

        // Select CMP-F with Enter -> label updates, GET stock-items uses companyId 6, PUT stays 0, focus returns to trigger
        await page.keyboard.press('Enter')
        await kbListbox.waitFor({ state: 'hidden' })
        await page.getByTestId('stock-reg-status-unregistered').waitFor({ state: 'visible' })
        assert.match(await kbTrigger.textContent(), /PT Foxtrot Manufaktur \(CMP-F\)/)
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'stock-reg-company', 'P3-KB: Selecting option via Enter must restore focus to trigger')
        const kbLookupsAfterSelect = state.lookupCalls.slice(lookupsBeforeKb)
        assert.equal(kbLookupsAfterSelect.length, 1, 'P3-KB: Selecting CMP-F must trigger exactly 1 GET stock-items')
        assert.equal(kbLookupsAfterSelect[0].companyId, 6, 'P3-KB: GET stock-items must use CMP-F companyId 6')
        assert.equal(kbLookupsAfterSelect[0].search, 'FG-KB-01')
        assert.equal(state.putCalls.length, putsBeforeKb, 'P3-KB: Selecting CMP-F must trigger 0 PUT')

        // Escape check after CMP-F selected: reopen via Enter, press Escape -> keeps CMP-F, dialog stays open, focus returns to trigger
        const lookupsAfterCmpF = state.lookupCalls.length
        await page.keyboard.press('Enter')
        await kbListbox.waitFor({ state: 'visible' })
        await page.keyboard.press('Escape')
        await kbListbox.waitFor({ state: 'hidden' })
        assert.equal(await page.getByTestId('register-stock-item-dialog').isVisible(), true)
        assert.match(await kbTrigger.textContent(), /PT Foxtrot Manufaktur \(CMP-F\)/)
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'stock-reg-company')
        assert.equal(state.lookupCalls.length, lookupsAfterCmpF, 'P3-KB: Escape reopen/close must trigger 0 extra GET stock-items')
        assert.equal(state.putCalls.length, putsBeforeKb, 'P3-KB: Escape reopen/close must trigger 0 PUT')

        // Tab from Perusahaan Tujuan trigger to Daftarkan ke Stok submit button, then press Enter
        let reachedSubmitViaTab = false
        for (let i = 0; i < 10; i += 1) {
            await page.keyboard.press('Tab')
            const activeTestId = await page.evaluate(() => document.activeElement?.getAttribute?.('data-testid') || '')
            if (activeTestId === 'stock-reg-submit-btn') {
                reachedSubmitViaTab = true
                break
            }
        }
        assert.equal(reachedSubmitViaTab, true, 'P3-KB: Must reach Daftarkan ke Stok submit button via Tab from company trigger')
        await page.keyboard.press('Enter')
        await page.getByTestId('stock-reg-status-registered').waitFor({ state: 'visible' })
        const kbPuts = state.putCalls.slice(putsBeforeKb)
        assert.equal(kbPuts.length, 1, 'P3-KB: Keyboard submit must send exactly 1 PUT')
        assert.equal(kbPuts[0].companyId, 6, 'P3-KB: PUT must target CMP-F companyId 6')
        assert.equal(kbPuts[0].itemId, 67, 'P3-KB: PUT must target itemId 67')
        assert.deepEqual(kbPuts[0].body, { stock_unit_id: 2, allows_fraction: false })
        await page.getByTestId('stock-reg-close-btn').click()
        await page.getByTestId('register-stock-item-dialog').waitFor({ state: 'hidden' })

        // 13. AdminLayouts mobile sidebar drawer & cross-page navigation (ItemView <-> UnitView) + desktop sidebar intact
        if (viewport.width < 1024) {
            const mainWidth = await page.evaluate(() => document.querySelector('main')?.getBoundingClientRect().width || 0)
            assert.ok(mainWidth >= 340, `Mobile main content must use full viewport width on initial load (got ${mainWidth}px)`)
            await page.getByTestId('admin-mobile-menu-btn').waitFor({ state: 'visible' })
            assert.equal(await page.getByTestId('admin-mobile-menu-btn').getAttribute('aria-expanded'), 'false')
            await page.getByTestId('admin-mobile-menu-btn').click()
            await page.getByTestId('admin-mobile-drawer').waitFor({ state: 'visible' })
            assert.equal(await page.getByTestId('admin-mobile-menu-btn').getAttribute('aria-expanded'), 'true')

            // Escape closes drawer and restores focus to toggle button
            await page.keyboard.press('Escape')
            await page.getByTestId('admin-mobile-drawer').waitFor({ state: 'hidden' })
            assert.equal(await page.evaluate(() => document.activeElement?.getAttribute?.('data-testid')), 'admin-mobile-menu-btn')

            // Open drawer and navigate to Units (another AdminLayouts page) -> drawer closes automatically & Units renders full width
            await page.getByTestId('admin-mobile-menu-btn').click()
            await page.getByTestId('admin-mobile-drawer').waitFor({ state: 'visible' })
            await page.getByTestId('admin-mobile-drawer').getByRole('link', { name: 'Units' }).click()
            await page.waitForURL('**/admin/master/units')
            await page.getByTestId('admin-mobile-drawer').waitFor({ state: 'hidden' })
            const unitsMainWidth = await page.evaluate(() => document.querySelector('main')?.getBoundingClientRect().width || 0)
            assert.ok(unitsMainWidth >= 340, `Mobile Units page must also get full viewport width (got ${unitsMainWidth}px)`)

            // Navigate back to Items via mobile drawer
            await page.getByTestId('admin-mobile-menu-btn').click()
            await page.getByTestId('admin-mobile-drawer').waitFor({ state: 'visible' })
            await page.getByTestId('admin-mobile-drawer').getByRole('link', { name: 'Items' }).click()
            await page.waitForURL('**/admin/master/items')
            await page.getByTestId('admin-mobile-drawer').waitFor({ state: 'hidden' })
        } else {
            assert.equal(await page.getByTestId('admin-mobile-menu-btn').isVisible(), false, 'Desktop must hide mobile menu toggle button')
            const asideWidth = await page.evaluate(() => document.querySelector('aside')?.getBoundingClientRect().width || 0)
            assert.equal(asideWidth, 320, 'Desktop sidebar must remain expanded at 320px initially')
            await page.locator('aside button[aria-label="Ciutkan atau lebarkan sidebar"]').click()
            await page.waitForFunction(() => Math.round(document.querySelector('aside')?.getBoundingClientRect().width || 0) === 80)
            await page.locator('aside button[aria-label="Ciutkan atau lebarkan sidebar"]').click()
            await page.waitForFunction(() => Math.round(document.querySelector('aside')?.getBoundingClientRect().width || 0) === 320)
            await page.locator('aside').getByRole('link', { name: 'Units' }).click()
            await page.waitForURL('**/admin/master/units')
        }

        assert.equal(pageErrors.length, 0, `Unexpected page errors on ${viewportName}: ${pageErrors.join('; ')}`)
        console.log(`PASS [${viewportName} ${viewport.width}x${viewport.height}] all 13 Fase 2 UI + P2.1/P2.2/P3/Keyboard/MobileSidebar scenarios verified (0 pageerror)`)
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
            name: 'smoke-phase2-harness',
            resolveId(id) {
                if (id === '/__smoke.js') return '\0fg_p2_smoke_entry.js'
                return null
            },
            load(id) {
                if (id === '\0fg_p2_smoke_entry.js') return harness
                return null
            },
            configureServer(viteServer) {
                viteServer.middlewares.use((req, res, next) => {
                    if (req.url === '/__smoke.html' || req.url?.startsWith('/admin')) {
                        res.setHeader('Content-Type', 'text/html')
                        res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="app"></div><script type="module" src="/__smoke.js"></script></body></html>')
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
    const addr = server.httpServer.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`
    await runViewportSuite(baseUrl, 'desktop', { width: 1440, height: 960 })
    await runViewportSuite(baseUrl, 'mobile', { width: 390, height: 844 })
} finally {
    await server.close()
}
