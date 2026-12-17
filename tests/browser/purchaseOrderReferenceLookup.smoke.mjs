import { createServer } from 'vite'
import assert from 'node:assert/strict'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const harness = `
import { createApp, h, ref } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import PRProcurementRouteSection from '/src/components/purchasing/requisition/form/PRProcurementRouteSection.vue'
import PurchaseRequisitionCreateView from '/src/views/purchasing/PurchaseRequisitionCreateView.vue'
import GlobalAlertDialog from '/src/components/ui/GlobalAlertDialog.vue'
import { useAuthStore } from '/src/stores/auth.js'
import api from '/src/services/api.js'
import '/src/style.css'

api.defaults.baseURL = location.origin

const mode = new URLSearchParams(location.search).get('mode') || 'component'

if (mode === 'component') {
    const pinia = createPinia()
    const compApp = createApp({
        setup() {
            const form = ref({
                company_id: null,
                procurement_route: 'standard',
                direct_supplier_id: null,
                direct_supplier_name: '',
                direct_purchase_terms: { reference: '', payment_terms: 'Net 30', delivery_address: 'Gudang Utama' },
                reference_source_mode: '',
                reference_po_id: null,
                reference_po_number: '',
                reference_note: '',
            })
            const readonlyForm = ref({
                company_id: 7,
                procurement_route: 'direct_supplier',
                direct_supplier_id: 42,
                direct_supplier_name: 'PT Sumber Makmur',
                direct_purchase_terms: { reference: 'PO-2025-999', payment_terms: 'Net 14', delivery_address: 'Gudang Lama' },
            })
            const errors = ref({})
            const showEditable = ref(true)
            window.__state = { form, readonlyForm, errors, showEditable }
            return () => h('main', { class: 'mx-auto max-w-4xl space-y-6 p-4' }, [
                showEditable.value ? h(PRProcurementRouteSection, { form: form.value, errors: errors.value }) : null,
                h(PRProcurementRouteSection, { form: readonlyForm.value, readonly: true }),
                h(GlobalAlertDialog),
            ])
        },
    })
    compApp.use(pinia)
    compApp.mount('#app')
} else {
    const pinia = createPinia()
    const DummyList = { render: () => h('div', { 'data-testid': 'pr-list' }, 'PR List') }
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: '/user/dashboard', name: 'user.dashboard', component: DummyList },
            { path: '/user/purchasing', name: 'user.purchasing', component: DummyList },
            { path: '/user/purchasing/requisitions', name: 'user.purchasing.requisitions', component: DummyList },
            { path: '/user/purchasing/requisitions/create', name: 'user.purchasing.requisitions.create', component: PurchaseRequisitionCreateView },
            { path: '/user/purchasing/requisitions/:id/edit', name: 'user.purchasing.requisitions.edit', component: PurchaseRequisitionCreateView },
        ],
    })
    const initialPath = new URLSearchParams(location.search).get('path') || '/user/purchasing/requisitions/create'
    const app = createApp({
        render: () => h('div', [h(RouterView), h(GlobalAlertDialog)]),
    })
    app.use(pinia)
    app.use(router)

    const authStore = useAuthStore(pinia)
    authStore.user = { id: 10, name: 'Budi Buyer', email: 'budi@example.com' }
    authStore.profile = {
        name: 'Budi Buyer',
        company_id: 7,
        division_id: 3,
        company: { id: 7, name: 'PT Nusantara' },
        division: { id: 3, name: 'Operasional' },
        position: { name: 'Staff Purchasing' },
    }
    window.__router = router
    router.push(initialPath).then(() => router.isReady()).then(() => app.mount('#app'))
}
`

const allPoFixture = [
    ...Array.from({ length: 12 }, (_, idx) => {
        const num = 12 - idx
        const padded = String(num).padStart(3, '0')
        return {
            id: 100 + num,
            po_number: num === 1 ? 'PO-2026-900' : `PO-2026-${padded}`,
            po_date: `2026-11-${String(10 + (num % 15)).padStart(2, '0')}`,
            status: num % 2 === 0 ? 'issued' : 'completed',
            status_label: num % 2 === 0 ? 'Diterbitkan' : 'Selesai',
            company_id: 7,
            supplier_id: 42,
        }
    }),
    {
        id: 201,
        po_number: 'PO-2026-S43-01',
        po_date: '2026-11-28',
        status: 'issued',
        status_label: 'Diterbitkan',
        company_id: 7,
        supplier_id: 43,
    },
    {
        id: 301,
        po_number: 'PO-2026-C8-01',
        po_date: '2026-12-01',
        status: 'issued',
        status_label: 'Diterbitkan',
        company_id: 8,
        supplier_id: 88,
    },
]

function createGate() {
    let resolveReached
    let resolveRelease
    let resolveSettled
    const reached = new Promise(resolve => { resolveReached = resolve })
    const released = new Promise(resolve => { resolveRelease = resolve })
    const settled = new Promise(resolve => { resolveSettled = resolve })
    return {
        reached,
        released,
        settled,
        markReached: (value) => resolveReached(value),
        release: () => resolveRelease(),
        markSettled: () => resolveSettled(),
    }
}

const server = await createServer({
    server: { host: '127.0.0.1', port: 0 },
    plugins: [{
        name: 'po-reference-lookup-test',
        resolveId: id => id === 'virtual:po-ref-test' ? '\0po-ref-test' : null,
        load: id => id === '\0po-ref-test' ? harness : null,
        configureServer(vite) {
            vite.middlewares.use('/__po-ref', async (_req, res) => {
                res.setHeader('Content-Type', 'text/html')
                res.end(await vite.transformIndexHtml(
                    '/__po-ref',
                    '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div><script type="module" src="/@id/virtual:po-ref-test"></script>'
                ))
            })
        },
    }],
})

let browser
try {
    await server.listen()
    const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}`
    browser = await chromium.launch({
        headless: true,
        executablePath: process.env.CHROME_EXECUTABLE_PATH || '/usr/bin/google-chrome',
        args: ['--no-sandbox'],
    })

    // =========================================================================
    // 1. Component-level matrix (1440x960 & 390x844):
    //    context, access, search/pagination, page-2 retry with active query,
    //    deterministic stale-response gates (supplier/company/unmount), errors
    // =========================================================================
    for (const viewport of [{ width: 1440, height: 960 }, { width: 390, height: 844 }]) {
        const page = await browser.newPage({ viewport })
        const pageErrors = []
        const poLookupRequests = []
        let poMode = 'normal'
        let activeGate = null
        let newContextGate = null

        page.on('pageerror', err => pageErrors.push(err.message))

        await page.route('**/api/**', async route => {
            const url = new URL(route.request().url())
            if (url.pathname === '/api/v1/suppliers') {
                const cid = Number(url.searchParams.get('company_id') || 7)
                const suppliers = cid === 8
                    ? [{ id: 88, company_id: 8, name: 'PT Delapan Jaya', is_active: true }]
                    : [
                        { id: 42, company_id: 7, name: 'PT Sumber Makmur', is_active: true },
                        { id: 43, company_id: 7, name: 'CV Mitra Baru', is_active: true },
                    ]
                return route.fulfill({
                    json: {
                        data: suppliers,
                        meta: { current_page: 1, last_page: 1 },
                    },
                })
            }
            if (url.pathname === '/api/v1/purchase-orders') {
                poLookupRequests.push(url)
                const search = url.searchParams.get('search') ?? ''
                const pg = Number(url.searchParams.get('page') || 1)
                const perPage = Number(url.searchParams.get('per_page') || 10)
                const cid = Number(url.searchParams.get('company_id'))
                const sid = Number(url.searchParams.get('supplier_id'))

                if (poMode === 'hold-then-fail' && search === 'HOLD') {
                    const gate = activeGate
                    gate?.markReached(url)
                    await gate?.released
                    await route.fulfill({ status: 500, json: { message: 'Delayed server error' } })
                    gate?.markSettled()
                    return
                }
                if (poMode === 'hold-page-2-stale' && pg === 2) {
                    const gate = activeGate
                    poMode = 'normal'
                    gate?.markReached(url)
                    await gate?.released
                    await route.fulfill({
                        json: {
                            data: [{ id: 999, po_number: 'PO-STALE-999', po_date: '2026-01-01', status_label: 'Selesai', company_id: cid, supplier_id: sid }],
                            meta: { current_page: 2, last_page: 2 },
                        },
                    })
                    gate?.markSettled()
                    return
                }
                if (newContextGate && (sid === 43 || sid === 88) && pg === 1) {
                    const gate = newContextGate
                    newContextGate = null
                    gate.markReached(url)
                    await gate.released
                }
                if (poMode === 'error-500-page-2-once' && pg === 2) {
                    poMode = 'normal'
                    return route.fulfill({ status: 500, json: { message: 'Temporary page 2 failure' } })
                }
                if (poMode === 'empty-restricted') {
                    return route.fulfill({ json: { data: [], meta: { current_page: 1, last_page: 1 } } })
                }
                if (poMode === 'error-403') {
                    return route.fulfill({ status: 403, json: { message: 'Forbidden' } })
                }
                if (poMode === 'error-422') {
                    return route.fulfill({ status: 422, json: { message: 'Company tidak valid.' } })
                }

                const filtered = allPoFixture.filter(po =>
                    po.company_id === Number(url.searchParams.get('company_id'))
                    && po.supplier_id === Number(url.searchParams.get('supplier_id'))
                    && (!search || po.po_number.toLowerCase().includes(search.toLowerCase()))
                )
                const start = (pg - 1) * perPage
                const slice = filtered.slice(start, start + perPage)
                const lastPage = Math.max(1, Math.ceil(filtered.length / perPage))
                return route.fulfill({
                    json: {
                        data: slice,
                        meta: { current_page: pg, last_page: lastPage },
                    },
                })
            }
            return route.fulfill({ json: { data: [] } })
        })

        await page.goto(`${baseUrl}/__po-ref?mode=component`)
        assert.equal(poLookupRequests.length, 0)

        // Direct supplier without company/supplier -> select Pakai PO sebelumnya -> disabled + hint + 0 GETs
        await page.getByRole('radio', { name: /Supplier sudah ditentukan/ }).check()
        await page.getByRole('radio', { name: /Pakai PO sebelumnya/ }).check()
        await page.getByText('Pilih supplier tujuan dulu untuk mencari PO.').waitFor()
        const poTrigger = page.getByRole('combobox', { name: /Cari PO sebelumnya|Ganti PO/ })
        assert.equal(await poTrigger.isDisabled(), true)
        assert.equal(poLookupRequests.length, 0)

        await page.evaluate(() => { window.__state.form.value.company_id = 7 })
        assert.equal(await poTrigger.isDisabled(), true)
        assert.equal(poLookupRequests.length, 0)

        await page.getByRole('combobox', { name: 'Pilih supplier tujuan' }).click()
        await page.getByRole('button', { name: 'PT Sumber Makmur', exact: true }).click()
        assert.equal(await poTrigger.isDisabled(), false)
        assert.equal(poLookupRequests.length, 0)

        // Open PO lookup -> page 1 with newest POs
        await poTrigger.click()
        await page.getByRole('button', { name: 'PO-2026-012', exact: true }).waitFor()
        assert.equal(poLookupRequests.length, 1)
        assert.equal(poLookupRequests[0].searchParams.get('reference_only'), 'true')
        assert.equal(poLookupRequests[0].searchParams.get('company_id'), '7')
        assert.equal(poLookupRequests[0].searchParams.get('supplier_id'), '42')
        assert.equal(poLookupRequests[0].searchParams.get('per_page'), '10')
        assert.equal(poLookupRequests[0].searchParams.get('page'), '1')
        assert.equal(poLookupRequests[0].searchParams.has('search'), false)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)

        // Active query spanning 2 pages ("PO-2026") -> fail page 2 (500) -> Retry sends identical search & page=2
        const poSearchInput = page.getByRole('searchbox', { name: 'Cari PO sebelumnya' })
        await poSearchInput.fill('PO-2026')
        await page.waitForTimeout(320)
        await page.getByRole('button', { name: 'PO-2026-012', exact: true }).waitFor()
        poMode = 'error-500-page-2-once'
        await page.getByRole('button', { name: 'Berikutnya' }).click()
        await page.getByText(/belum dapat dimuat/i).waitFor()
        const failedPage2Url = poLookupRequests.at(-1)
        assert.equal(failedPage2Url.searchParams.get('search'), 'PO-2026')
        assert.equal(failedPage2Url.searchParams.get('page'), '2')
        const countBeforeRetry = poLookupRequests.length
        await page.getByRole('button', { name: 'Coba lagi' }).click()
        await page.getByRole('button', { name: 'PO-2026-900', exact: true }).waitFor()
        assert.equal(poLookupRequests.length, countBeforeRetry + 1)
        const retryUrl = poLookupRequests.at(-1)
        assert.equal(retryUrl.searchParams.get('search'), 'PO-2026')
        assert.equal(retryUrl.searchParams.get('page'), '2')
        assert.equal(retryUrl.searchParams.get('company_id'), '7')
        assert.equal(retryUrl.searchParams.get('supplier_id'), '42')
        assert.equal(retryUrl.searchParams.get('reference_only'), 'true')

        // Back to page 1 preserves search
        await page.getByRole('button', { name: 'Sebelumnya', exact: true }).click()
        await page.getByRole('button', { name: 'PO-2026-012', exact: true }).waitFor()
        assert.equal(poLookupRequests.at(-1).searchParams.get('search'), 'PO-2026')
        assert.equal(poLookupRequests.at(-1).searchParams.get('page'), '1')

        // Fragment "0" sent server-side
        await poSearchInput.fill('0')
        await page.waitForTimeout(320)
        assert.equal(poLookupRequests.at(-1).searchParams.get('search'), '0')
        assert.equal(poLookupRequests.at(-1).searchParams.get('page'), '1')

        // Unique PO outside page 1 with trim -> binds reference_po_id & reference_po_number
        await poSearchInput.fill(' 900 ')
        await page.getByRole('button', { name: 'PO-2026-900', exact: true }).waitFor()
        assert.equal(poLookupRequests.at(-1).searchParams.get('search'), '900')
        await page.getByRole('button', { name: 'PO-2026-900', exact: true }).click()
        assert.equal(await page.evaluate(() => window.__state.form.value.reference_po_number), 'PO-2026-900')
        assert.equal(await page.evaluate(() => window.__state.form.value.reference_po_id), 101)

        // Stale delayed failure gate: query HOLD -> change to 012 -> release delayed 500 -> 012 stays intact
        await poTrigger.click()
        activeGate = createGate()
        poMode = 'hold-then-fail'
        await poSearchInput.fill('HOLD')
        await activeGate.reached
        poMode = 'normal'
        await poSearchInput.fill('012')
        await page.getByRole('button', { name: 'PO-2026-012', exact: true }).waitFor()
        activeGate.release()
        await page.waitForTimeout(100)
        assert.equal(await page.getByRole('button', { name: 'PO-2026-012', exact: true }).isVisible(), true)

        // Stale page-2 response gate + supplier switch with OVERLAPPING new-context lookup:
        // Start supplier 43 lookup BEFORE releasing stale supplier 42 page-2 response.
        await poSearchInput.fill('')
        await page.waitForTimeout(320)
        await page.getByRole('button', { name: 'PO-2026-012', exact: true }).waitFor()
        activeGate = createGate()
        poMode = 'hold-page-2-stale'
        await page.getByRole('button', { name: 'Berikutnya' }).click()
        await activeGate.reached
        await page.keyboard.press('Escape')
        await page.getByRole('combobox', { name: 'Pilih supplier tujuan' }).click()
        await page.getByRole('button', { name: 'CV Mitra Baru', exact: true }).click()
        await page.getByRole('button', { name: 'Ya, Ganti Supplier' }).click()
        assert.equal(await page.evaluate(() => window.__state.form.value.reference_po_id), null)
        assert.equal(await page.evaluate(() => window.__state.form.value.reference_po_number), '')
        assert.equal(await page.evaluate(() => window.__state.form.value.direct_purchase_terms.payment_terms), 'Net 30')
        assert.equal(await page.evaluate(() => window.__state.form.value.direct_purchase_terms.delivery_address), 'Gudang Utama')
        // Open supplier 43 lookup (held on newContextGate) BEFORE releasing stale supplier 42 page-2 response
        const supplier43Gate = createGate()
        newContextGate = supplier43Gate
        await poTrigger.click()
        await supplier43Gate.reached
        await page.getByText('Mencari…').waitFor()
        activeGate.release()
        await activeGate.settled
        await page.waitForTimeout(80)
        // Stale response MUST NOT clear loading, inject PO-STALE-999, or show stale error/pagination
        assert.equal(await page.getByText('Mencari…').isVisible(), true)
        assert.equal(await page.getByRole('button', { name: 'PO-STALE-999', exact: true }).count(), 0)
        assert.equal(await page.getByRole('button', { name: 'Coba lagi' }).count(), 0)
        supplier43Gate.release()
        await page.getByRole('button', { name: 'PO-2026-S43-01', exact: true }).waitFor()
        assert.equal(await page.getByRole('button', { name: 'PO-STALE-999', exact: true }).count(), 0)
        assert.equal(await page.getByRole('button', { name: 'Berikutnya' }).count(), 0)
        await page.keyboard.press('Escape')

        // 403 / 422 / empty restricted -> note input remains usable
        poMode = 'error-403'
        await poTrigger.click()
        await page.getByText(/Akses pencarian PO sebelumnya ditolak/i).waitFor()
        assert.equal(await page.getByRole('button', { name: 'Coba lagi' }).count(), 0)
        await page.keyboard.press('Escape')
        await page.locator('#pr-reference-note').fill('NOTE-403-OK')
        assert.equal(await page.evaluate(() => window.__state.form.value.reference_note), 'NOTE-403-OK')

        poMode = 'error-422'
        await poTrigger.click()
        await page.getByText(/Company tidak valid/i).waitFor()
        assert.equal(await page.getByRole('button', { name: 'Coba lagi' }).count(), 0)
        await page.keyboard.press('Escape')

        poMode = 'empty-restricted'
        await poTrigger.click()
        await page.getByText(/Belum ada PO historis/i).waitFor()
        await page.keyboard.press('Escape')
        await page.locator('#pr-reference-note').fill('')

        // Stale page-2 response gate + company switch with OVERLAPPING new-context lookup:
        // Start company 8 / supplier 88 lookup BEFORE releasing stale company 7 page-2 response.
        poMode = 'normal'
        await page.getByRole('combobox', { name: 'Pilih supplier tujuan' }).click()
        await page.getByRole('button', { name: 'PT Sumber Makmur', exact: true }).click()
        await poTrigger.click()
        await page.getByRole('button', { name: 'PO-2026-012', exact: true }).waitFor()
        activeGate = createGate()
        poMode = 'hold-page-2-stale'
        await page.getByRole('button', { name: 'Berikutnya' }).click()
        await activeGate.reached
        await page.evaluate(() => { window.__state.form.value.company_id = 8 })
        assert.equal(await page.evaluate(() => window.__state.form.value.direct_supplier_id), null)
        assert.equal(await page.evaluate(() => window.__state.form.value.reference_po_id), null)
        await page.getByRole('combobox', { name: 'Pilih supplier tujuan' }).click()
        await page.getByRole('button', { name: 'PT Delapan Jaya', exact: true }).click()
        await page.getByRole('radio', { name: /PO sebelumnya/ }).check()
        const company8Gate = createGate()
        newContextGate = company8Gate
        await poTrigger.click()
        await company8Gate.reached
        await page.getByText('Mencari…').waitFor()
        activeGate.release()
        await activeGate.settled
        await page.waitForTimeout(80)
        assert.equal(await page.getByText('Mencari…').isVisible(), true)
        assert.equal(await page.getByRole('button', { name: 'PO-STALE-999', exact: true }).count(), 0)
        assert.equal(await page.getByRole('button', { name: 'Coba lagi' }).count(), 0)
        company8Gate.release()
        await page.getByRole('button', { name: 'PO-2026-C8-01', exact: true }).waitFor()
        assert.equal(await page.getByRole('button', { name: 'PO-STALE-999', exact: true }).count(), 0)
        assert.equal(await page.getByRole('button', { name: 'Berikutnya' }).count(), 0)
        await page.keyboard.press('Escape')

        // Stale page-2 response gate + panel exit (unmount) -> settle stale -> remount & reopen clean
        await page.evaluate(() => { window.__state.form.value.company_id = 7 })
        await page.getByRole('combobox', { name: 'Pilih supplier tujuan' }).click()
        await page.getByRole('button', { name: 'PT Sumber Makmur', exact: true }).click()
        await page.getByRole('radio', { name: /PO sebelumnya/ }).check()
        await poTrigger.click()
        await page.getByRole('button', { name: 'PO-2026-012', exact: true }).waitFor()
        activeGate = createGate()
        poMode = 'hold-page-2-stale'
        await page.getByRole('button', { name: 'Berikutnya' }).click()
        await activeGate.reached
        await page.evaluate(() => { window.__state.showEditable.value = false })
        activeGate.release()
        await activeGate.settled
        await page.waitForTimeout(80)
        // Re-mount panel and re-open lookup -> verify clean page-1 state without stale PO-STALE-999 or error
        await page.evaluate(() => { window.__state.showEditable.value = true })
        await poTrigger.click()
        await page.getByRole('button', { name: 'PO-2026-012', exact: true }).waitFor()
        assert.equal(await page.getByRole('button', { name: 'PO-STALE-999', exact: true }).count(), 0)
        assert.equal(await page.getByRole('button', { name: 'Coba lagi' }).count(), 0)

        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // =========================================================================
    // 2. Full PurchaseRequisitionCreateView:
    //    - Keyboard Tab from reference input -> trigger on Desktop (1440) & Mobile (390)
    //    - Explicit Create POST (picker PO & manual text)
    //    - Explicit Edit PUT (draft picker & manual text, revision_requested)
    //    - Unicode 255/256 code-point boundary (BMP & non-BMP, hydrated 130 emoji)
    //    - 422 bounce-back from Step 3 & focus on #pr-direct-reference
    //    - Standard route null payload
    // =========================================================================
    const buildPrMock = (overrides = {}) => ({
        id: 77,
        pr_number: 'PR-2026-077',
        status: 'draft',
        can_be_edited: true,
        company_id: 7,
        division_id: 3,
        requester_id: 10,
        procurement_route: 'direct_supplier',
        direct_supplier_id: 42,
        direct_supplier: { id: 42, name: 'PT Sumber Makmur' },
        direct_purchase_terms: {
            reference: 'PO-LEGACY-001',
            payment_terms: 'Net 30',
            delivery_address: 'Gudang Bekasi',
        },
        request_date: '2026-12-14',
        required_date: '2026-12-21',
        purpose: 'Pengadaan rutin',
        currency: 'IDR',
        exchange_rate: 1,
        items: [{
            item_id: 50,
            item_name: 'Kertas A4',
            unit_id: 1,
            quantity: 5,
            estimated_price: 55000,
        }],
        ...overrides,
    })

    const attachViewRoutes = async (page, state) => {
        await page.route('**/api/**', async route => {
            const req = route.request()
            const url = new URL(req.url())
            const method = req.method()

            if (url.pathname === '/api/v1/companies') {
                return route.fulfill({ json: { data: [{ id: 7, name: 'PT Nusantara' }] } })
            }
            if (url.pathname === '/api/v1/divisions') {
                return route.fulfill({ json: { data: [{ id: 3, name: 'Operasional', company_id: 7 }] } })
            }
            if (url.pathname === '/api/v1/currencies') {
                return route.fulfill({ json: { data: [{ code: 'IDR', name: 'Rupiah', is_base: true, exchange_rate: 1 }] } })
            }
            if (url.pathname === '/api/v1/items' || url.pathname === '/api/v1/item/search') {
                return route.fulfill({ json: { data: [{ id: 50, code: 'ITM-01', name: 'Kertas A4', unit_id: 1, unit: { id: 1, name: 'Rim' } }] } })
            }
            if (url.pathname === '/api/v1/units' || url.pathname === '/api/v1/unit/search') {
                return route.fulfill({ json: { data: [{ id: 1, name: 'Rim', code: 'RIM' }] } })
            }
            if (url.pathname === '/api/v1/approval-configurations' || url.pathname.includes('approval')) {
                return route.fulfill({ json: { data: [] } })
            }
            if (url.pathname.includes('accounting')) {
                return route.fulfill({ json: { data: [] } })
            }
            if (url.pathname === '/api/v1/suppliers') {
                return route.fulfill({
                    json: {
                        data: [{ id: 42, company_id: 7, name: 'PT Sumber Makmur', is_active: true }],
                        meta: { current_page: 1, last_page: 1 },
                    },
                })
            }
            if (url.pathname === '/api/v1/purchase-orders') {
                const search = url.searchParams.get('search') ?? ''
                const filtered = allPoFixture.filter(po =>
                    po.company_id === Number(url.searchParams.get('company_id'))
                    && po.supplier_id === Number(url.searchParams.get('supplier_id'))
                    && (!search || po.po_number.toLowerCase().includes(search.toLowerCase()))
                )
                return route.fulfill({
                    json: {
                        data: filtered.slice(0, 10),
                        meta: { current_page: 1, last_page: Math.max(1, Math.ceil(filtered.length / 10)) },
                    },
                })
            }
            if (url.pathname === '/api/v1/purchase-requisitions' && method === 'POST') {
                state.postPayloads.push(req.postDataJSON())
                return route.fulfill({ status: 201, json: { data: { id: 77, pr_number: 'PR-2026-077' } } })
            }
            if (url.pathname === '/api/v1/purchase-requisitions/77' && method === 'GET') {
                return route.fulfill({ json: { data: state.draft77 } })
            }
            if (url.pathname === '/api/v1/purchase-requisitions/78' && method === 'GET') {
                return route.fulfill({ json: { data: state.revision78 } })
            }
            if (url.pathname === '/api/v1/purchase-requisitions/77' && method === 'PUT') {
                if (state.fail422NextPut) {
                    state.fail422NextPut = false
                    return route.fulfill({
                        status: 422,
                        json: {
                            message: 'Referensi PO tidak valid.',
                            errors: { 'direct_purchase_terms.reference': ['Referensi PO melebihi batas atau tidak valid.'] },
                        },
                    })
                }
                state.putPayloads.push({ id: 77, body: req.postDataJSON() })
                return route.fulfill({ status: 200, json: { data: { id: 77, pr_number: 'PR-2026-077' } } })
            }
            if (url.pathname === '/api/v1/purchase-requisitions/78' && method === 'PUT') {
                state.putPayloads.push({ id: 78, body: req.postDataJSON() })
                return route.fulfill({ status: 200, json: { data: { id: 78, pr_number: 'PR-2026-078' } } })
            }
            return route.fulfill({ json: { data: [] } })
        })
    }

    // 2A. Keyboard Tab-to-trigger + 0 POST/PUT on Enter/Escape on Desktop (1440x960) & Mobile (390x844)
    for (const viewport of [{ width: 1440, height: 960 }, { width: 390, height: 844 }]) {
        const page = await browser.newPage({ viewport })
        const pageErrors = []
        const state = { postPayloads: [], putPayloads: [], draft77: buildPrMock(), revision78: buildPrMock({ id: 78 }), fail422NextPut: false }
        page.on('pageerror', err => pageErrors.push(err.message))
        await attachViewRoutes(page, state)

        await page.goto(`${baseUrl}/__po-ref?mode=view&path=/user/purchasing/requisitions/create`)
        await page.getByRole('radio', { name: /Supplier sudah ditentukan/ }).waitFor()
        await page.getByRole('radio', { name: /Supplier sudah ditentukan/ }).check()
        await page.getByRole('combobox', { name: 'Pilih supplier tujuan' }).click()
        await page.getByRole('button', { name: 'PT Sumber Makmur', exact: true }).click()
        await page.getByRole('radio', { name: /PO sebelumnya/ }).check()

        // Focus "Cari PO sebelumnya" via Tab from radio group
        const poTrigger = page.getByRole('combobox', { name: /Cari PO sebelumnya|Ganti PO/ })
        await poTrigger.focus()
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Cari PO sebelumnya')

        // Open with Enter, focus lands on searchbox, Enter on searchbox => 0 POST, ArrowDown + Enter selects
        await page.keyboard.press('Enter')
        const searchBox = page.getByRole('searchbox', { name: 'Cari PO sebelumnya' })
        await searchBox.waitFor()
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Cari PO sebelumnya')
        await page.keyboard.type('011')
        await page.getByRole('button', { name: 'PO-2026-011', exact: true }).waitFor()
        await page.keyboard.press('Enter')
        assert.equal(state.postPayloads.length, 0)
        assert.equal(state.putPayloads.length, 0)
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('Enter')
        await page.getByText('PO-2026-011').first().waitFor()
        assert.equal(state.postPayloads.length, 0)

        // Open with Space, press Escape -> returns focus to trigger ("Ganti PO") with 0 POST/PUT
        await poTrigger.focus()
        await page.keyboard.press('Space')
        await searchBox.waitFor()
        await page.keyboard.press('Escape')
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Ganti PO')
        assert.equal(state.postPayloads.length, 0)
        assert.equal(state.putPayloads.length, 0)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)

        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 2B. Full Create (picker + manual), Edit draft (picker + manual), Edit revision_requested,
    //     Unicode 130/255/256 BMP & non-BMP, 422 bounce-back & focus, standard route null
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        const state = {
            postPayloads: [],
            putPayloads: [],
            draft77: buildPrMock(),
            revision78: buildPrMock({
                id: 78,
                pr_number: 'PR-2026-078',
                status: 'revision_requested',
                direct_purchase_terms: {
                    reference: 'PO-REV-OLD',
                    payment_terms: 'Net 14',
                    delivery_address: 'Gudang Tangerang',
                },
                items: [{
                    item_id: 50,
                    item_name: 'Kertas A4',
                    unit_id: 1,
                    quantity: 4,
                    estimated_price: 52000,
                }],
            }),
            fail422NextPut: false,
        }
        page.on('pageerror', err => pageErrors.push(err.message))
        await attachViewRoutes(page, state)

        const fillStep2CatalogItem = async (qty, price) => {
            await page.getByText('Ketik kode atau nama barang katalog...').click()
            await page.getByText('Kertas A4').first().click()
            await page.locator('input[type="number"]').first().fill(String(qty))
            await page.locator('#item-price-0').fill(String(price))
            await page.locator('#item-price-0').blur()
        }

        // --- Create PR #1: Picker PO -> explicit Simpan Draft (exact 1 POST) ---
        await page.goto(`${baseUrl}/__po-ref?mode=view&path=/user/purchasing/requisitions/create`)
        await page.getByRole('radio', { name: /Supplier sudah ditentukan/ }).check()
        await page.getByRole('combobox', { name: 'Pilih supplier tujuan' }).click()
        await page.getByRole('button', { name: 'PT Sumber Makmur', exact: true }).click()
        await page.getByRole('radio', { name: /PO sebelumnya/ }).check()
        await page.getByRole('combobox', { name: 'Cari PO sebelumnya' }).click()
        await page.getByRole('button', { name: 'PO-2026-011', exact: true }).click()
        await page.locator('#pr-reference-note').fill('Kontrak Q4')
        await page.getByLabel('Ketentuan pembayaran').fill('Net 45')
        await page.getByLabel('Alamat pengiriman').fill('Gudang Cikarang')
        await page.locator('#input-purpose').fill('Repeat order kertas via picker')
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await fillStep2CatalogItem(3, 60000)
        await page.getByRole('button', { name: /Lanjut ke Review/i }).click()
        await page.getByText('PO-2026-011').waitFor()
        await page.getByRole('button', { name: /Simpan Draft/i }).click()
        await page.getByTestId('pr-list').waitFor()

        assert.equal(state.postPayloads.length, 1)
        assert.equal(state.postPayloads[0].direct_supplier_id, 42)
        assert.deepEqual(state.postPayloads[0].reference_source, {
            type: 'purchase_order',
            po_id: 111,
            note: 'Kontrak Q4',
        })
        assert.equal(state.postPayloads[0].direct_purchase_terms.payment_terms, 'Net 45')
        assert.equal(state.postPayloads[0].direct_purchase_terms.delivery_address, 'Gudang Cikarang')
        assert.equal(state.postPayloads[0].items[0].estimated_price, 60000)

        // --- Create PR #2: Note Unicode 255/256 BMP & non-BMP (space, U+200B, U+0085) validation -> explicit Simpan Draft (exact 1 POST) ---
        await page.goto(`${baseUrl}/__po-ref?mode=view&path=/user/purchasing/requisitions/create`)
        await page.getByRole('radio', { name: /Supplier sudah ditentukan/ }).check()
        await page.getByRole('combobox', { name: 'Pilih supplier tujuan' }).click()
        await page.getByRole('button', { name: 'PT Sumber Makmur', exact: true }).click()
        await page.getByRole('radio', { name: /PO sebelumnya/ }).check()
        await page.locator('#input-purpose').fill('Repeat order note unicode')

        // 256 BMP blocked on Step 1
        await page.locator('#pr-reference-note').fill('A'.repeat(256))
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByText('Catatan referensi maksimal 255 karakter.').waitFor()

        // 256 non-BMP (emoji) with surrounding spaces still blocked on Step 1
        await page.locator('#pr-reference-note').fill(` ${'😀'.repeat(256)} `)
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByText('Catatan referensi maksimal 255 karakter.').waitFor()

        // 255 BMP with leading/trailing spaces passes Step 1 (matches Laravel TrimStrings)
        await page.locator('#pr-reference-note').fill(` ${'B'.repeat(255)} `)
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Kembali/i }).click()

        // 255 non-BMP + trailing space (511 UTF-16 units, 255 code points trimmed) passes Step 1
        const emoji255WithSpace = `${'😀'.repeat(255)} `
        await page.locator('#pr-reference-note').fill(emoji255WithSpace)
        assert.equal(await page.locator('#pr-reference-note').inputValue(), emoji255WithSpace)
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Kembali/i }).click()

        // 255 non-BMP + leading/trailing U+200B (zero-width space) passes Step 1; 256 + U+200B is rejected
        const zwsp = '\u200B'
        await page.locator('#pr-reference-note').fill(`${zwsp}${'😀'.repeat(256)}${zwsp}`)
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByText('Catatan referensi maksimal 255 karakter.').waitFor()
        await page.locator('#pr-reference-note').fill(`${zwsp}${'😀'.repeat(255)}${zwsp}`)
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Kembali/i }).click()

        // U+0085 (NEXT LINE): trimmed at start/end for 255, rejected for 256 and when counted in middle
        const nel = '\u0085'
        await page.locator('#pr-reference-note').fill(`${nel}${'😀'.repeat(256)}${nel}`)
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByText('Catatan referensi maksimal 255 karakter.').waitFor()
        await page.locator('#pr-reference-note').fill(`${'😀'.repeat(127)}${nel}${'😀'.repeat(128)}`)
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByText('Catatan referensi maksimal 255 karakter.').waitFor()
        await page.locator('#pr-reference-note').fill(`${nel}${'😀'.repeat(255)}`)
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Kembali/i }).click()
        await page.locator('#pr-reference-note').fill(`${'😀'.repeat(255)}${nel}`)
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Kembali/i }).click()

        // Final note text + save draft
        await page.locator('#pr-reference-note').fill('Penawaran Manual 14 Des')
        await page.getByLabel('Ketentuan pembayaran').fill('COD')
        await page.getByLabel('Alamat pengiriman').fill('Gudang Surabaya')
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await fillStep2CatalogItem(2, 48000)
        await page.getByRole('button', { name: /Lanjut ke Review/i }).click()
        await page.getByText('Penawaran Manual 14 Des').waitFor()
        await page.getByRole('button', { name: /Simpan Draft/i }).click()
        await page.getByTestId('pr-list').waitFor()

        assert.equal(state.postPayloads.length, 2)
        assert.deepEqual(state.postPayloads[1].reference_source, {
            type: 'purchase_order',
            po_id: null,
            note: 'Penawaran Manual 14 Des',
        })
        assert.equal(state.postPayloads[1].direct_purchase_terms.payment_terms, 'COD')
        assert.equal(state.postPayloads[1].direct_purchase_terms.delivery_address, 'Gudang Surabaya')
        assert.equal(state.postPayloads[1].items[0].estimated_price, 48000)

        // --- Edit Draft #1: Hydrated 130-emoji draft (260 UTF-16 units) passes Step 1 -> Simpan Perubahan (exact 1 PUT) ---
        const emoji130 = '😀'.repeat(130)
        state.draft77 = buildPrMock({
            direct_purchase_terms: {
                reference: emoji130,
                payment_terms: 'Net 30',
                delivery_address: 'Gudang Bekasi',
            },
        })
        await page.goto(`${baseUrl}/__po-ref?mode=view&path=/user/purchasing/requisitions/77/edit`)
        await page.locator('#pr-direct-reference').waitFor()
        assert.equal(await page.locator('#pr-direct-reference').inputValue(), emoji130)
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Lanjut ke Review/i }).click()
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()

        assert.equal(state.putPayloads.length, 1)
        assert.equal(state.putPayloads[0].id, 77)
        assert.equal(state.putPayloads[0].body.direct_purchase_terms.reference, emoji130)
        assert.equal(state.putPayloads[0].body.items[0].estimated_price, 55000)

        // --- Edit Draft #2: Switch legacy -> Picker PO selection -> Simpan Perubahan (exact 1 PUT) ---
        state.draft77 = buildPrMock()
        await page.goto(`${baseUrl}/__po-ref?mode=view&path=/user/purchasing/requisitions/77/edit`)
        await page.locator('#pr-direct-reference').waitFor()
        assert.equal(await page.locator('#pr-direct-reference').inputValue(), 'PO-LEGACY-001')
        await page.getByRole('radio', { name: /PO sebelumnya/ }).click()
        await page.getByRole('button', { name: 'Ya, Ganti' }).click()
        await page.getByRole('combobox', { name: 'Cari PO sebelumnya' }).click()
        await page.getByRole('button', { name: 'PO-2026-012', exact: true }).click()
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Lanjut ke Review/i }).click()
        await page.getByText('PO-2026-012').waitFor()
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()

        assert.equal(state.putPayloads.length, 2)
        assert.deepEqual(state.putPayloads[1].body.reference_source, {
            type: 'purchase_order',
            po_id: 112,
            note: null,
        })
        assert.equal(state.putPayloads[1].body.direct_purchase_terms.payment_terms, 'Net 30')
        assert.equal(state.putPayloads[1].body.direct_purchase_terms.delivery_address, 'Gudang Bekasi')
        assert.equal(state.putPayloads[1].body.items[0].estimated_price, 55000)

        // --- Edit Draft #3: Manual reference text -> Simpan Perubahan (exact 1 PUT) ---
        await page.goto(`${baseUrl}/__po-ref?mode=view&path=/user/purchasing/requisitions/77/edit`)
        await page.locator('#pr-direct-reference').waitFor()
        await page.locator('#pr-direct-reference').fill('Quote Manual Edit')
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Lanjut ke Review/i }).click()
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()

        assert.equal(state.putPayloads.length, 3)
        assert.equal(state.putPayloads[2].body.direct_purchase_terms.reference, 'Quote Manual Edit')
        assert.equal(state.putPayloads[2].body.direct_purchase_terms.payment_terms, 'Net 30')
        assert.equal(state.putPayloads[2].body.direct_purchase_terms.delivery_address, 'Gudang Bekasi')

        // --- Edit Draft #4: Save + Reopen cycle with 255 emoji + leading/trailing U+200B (server TrimStrings stores 255 emoji) ---
        const emoji255 = '😀'.repeat(255)
        const emoji255WithZwsp = `\u200B${emoji255}\u200B`
        await page.goto(`${baseUrl}/__po-ref?mode=view&path=/user/purchasing/requisitions/77/edit`)
        await page.locator('#pr-direct-reference').waitFor()
        await page.locator('#pr-direct-reference').fill(emoji255WithZwsp)
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Lanjut ke Review/i }).click()
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()

        assert.equal(state.putPayloads.length, 4)
        assert.equal(state.putPayloads[3].body.direct_purchase_terms.reference, emoji255WithZwsp)
        // Simulate Laravel TrimStrings persisting the trimmed 255 code point string, then reopen draft
        state.draft77 = buildPrMock({
            direct_purchase_terms: {
                reference: emoji255,
                payment_terms: 'Net 30',
                delivery_address: 'Gudang Bekasi',
            },
        })
        await page.goto(`${baseUrl}/__po-ref?mode=view&path=/user/purchasing/requisitions/77/edit`)
        await page.locator('#pr-direct-reference').waitFor()
        assert.equal(await page.locator('#pr-direct-reference').inputValue(), emoji255)
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Kembali/i }).click()
        assert.equal(await page.locator('#pr-direct-reference').inputValue(), emoji255)

        // --- Edit PR revision_requested: Switch legacy -> Picker PO -> Simpan Perubahan (exact 1 PUT to /78) ---
        await page.goto(`${baseUrl}/__po-ref?mode=view&path=/user/purchasing/requisitions/78/edit`)
        await page.locator('#pr-direct-reference').waitFor()
        assert.equal(await page.locator('#pr-direct-reference').inputValue(), 'PO-REV-OLD')
        await page.getByRole('radio', { name: /PO sebelumnya/ }).click()
        await page.getByRole('button', { name: 'Ya, Ganti' }).click()
        await page.getByRole('combobox', { name: 'Cari PO sebelumnya' }).click()
        await page.getByRole('button', { name: 'PO-2026-010', exact: true }).click()
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Lanjut ke Review/i }).click()
        await page.getByText('PO-2026-010').waitFor()
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()

        assert.equal(state.putPayloads.length, 5)
        assert.equal(state.putPayloads[4].id, 78)
        assert.deepEqual(state.putPayloads[4].body.reference_source, {
            type: 'purchase_order',
            po_id: 110,
            note: null,
        })
        assert.equal(state.putPayloads[4].body.direct_purchase_terms.payment_terms, 'Net 14')
        assert.equal(state.putPayloads[4].body.direct_purchase_terms.delivery_address, 'Gudang Tangerang')
        assert.equal(state.putPayloads[4].body.items[0].estimated_price, 52000)

        // --- 422 bounce-back from Step 3 -> Step 1 + focus #pr-direct-reference, then switch to standard -> null payload ---
        state.fail422NextPut = true
        await page.goto(`${baseUrl}/__po-ref?mode=view&path=/user/purchasing/requisitions/77/edit`)
        await page.locator('#pr-direct-reference').waitFor()
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Lanjut ke Review/i }).click()
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByRole('button', { name: 'Mengerti' }).click()
        await page.getByText('Referensi PO melebihi batas atau tidak valid.').waitFor()
        await page.waitForFunction(() => document.activeElement?.id === 'pr-direct-reference', null, { timeout: 2000 })
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'pr-direct-reference')

        await page.getByRole('radio', { name: /Cari supplier melalui pengadaan/ }).click()
        await page.getByRole('button', { name: 'Ya, Pindah' }).click()
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Lanjut ke Review/i }).click()
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()
        assert.equal(state.putPayloads.length, 6)
        assert.equal(state.putPayloads[5].body.procurement_route, 'standard')
        assert.equal(state.putPayloads[5].body.direct_supplier_id, null)
        assert.equal(state.putPayloads[5].body.direct_purchase_terms, null)

        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    console.log('PASS purchaseOrderReferenceLookup smoke: context, access, search/pagination, page-2 retry, stale gates, keyboard (1440/390), create/edit/revision, unicode 255/256, 422')
} finally {
    await browser?.close()
    await server.close()
}
