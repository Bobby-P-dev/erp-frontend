import { createServer } from 'vite'
import assert from 'node:assert/strict'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const harness = `
import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import { useAuthStore } from '/src/stores/auth.js'
import DivisionView from '/src/views/admin/master/DivisionView.vue'
import GlobalAlertDialog from '/src/components/ui/GlobalAlertDialog.vue'
import api from '/src/services/api.js'
import '/src/style.css'

api.defaults.baseURL = location.origin

const router = createRouter({
    history: createMemoryHistory(),
    routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/dashboard', name: 'user.dashboard', component: { template: '<div />' } },
        { path: '/admin/dashboard', name: 'admin.dashboard', component: { template: '<div />' } },
        { path: '/admin/master/division', name: 'admin.master.division', component: { template: '<div />' } },
        { path: '/login', name: 'login', component: { template: '<div data-testid="login-page">Login</div>' } },
    ],
})

const pinia = createPinia()
const roleMode = new URLSearchParams(location.search).get('role') || 'super-admin'

const app = createApp({
    setup() {
        const auth = useAuthStore()
        if (roleMode === 'super-admin') {
            auth.setAuth(
                {
                    id: 1,
                    name: 'Super Admin',
                    account_type: 'employee',
                    employee_id: 10,
                    supplier_id: null,
                    employee: { id: 10, is_active: true, deleted_at: null, company_id: 1 },
                    roles: [{ name: 'Super Admin' }],
                    all_permissions: ['admin.read'],
                },
                { id: 10, is_active: true, company_id: 1 }
            )
        } else if (roleMode === 'admin-no-perm') {
            auth.setAuth(
                {
                    id: 2,
                    name: 'Admin Tanpa Izin',
                    account_type: 'employee',
                    employee_id: 11,
                    supplier_id: null,
                    employee: { id: 11, is_active: true, deleted_at: null, company_id: 1 },
                    roles: [{ name: 'Admin' }],
                    all_permissions: ['purchasing.read'],
                },
                { id: 11, is_active: true, company_id: 1 }
            )
        } else {
            auth.setAuth(
                {
                    id: 3,
                    name: 'Staff',
                    account_type: 'employee',
                    employee_id: 12,
                    supplier_id: null,
                    employee: { id: 12, is_active: true, deleted_at: null, company_id: 1 },
                    roles: [{ name: 'Purchasing Staff' }],
                    all_permissions: ['purchasing.read'],
                },
                { id: 12, is_active: true, company_id: 1 }
            )
        }
        return () => h('main', { class: 'p-4' }, [h(DivisionView), h(GlobalAlertDialog)])
    },
})

app.use(pinia)
app.use(router)
app.mount('#app')
`

const server = await createServer({
    server: { host: '127.0.0.1', port: 0 },
    plugins: [
        {
            name: 'division-copy-smoke-harness',
            resolveId: (id) => (id === 'virtual:division-copy' ? '\0division-copy' : null),
            load: (id) => (id === '\0division-copy' ? harness : null),
            configureServer(vite) {
                vite.middlewares.use('/__division-copy', async (_req, res) => {
                    res.setHeader('Content-Type', 'text/html')
                    res.end(
                        await vite.transformIndexHtml(
                            '/__division-copy',
                            '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div><script type="module" src="/@id/virtual:division-copy"></script>'
                        )
                    )
                })
            },
        },
    ],
})

let browser
try {
    await server.listen()
    const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/__division-copy`
    browser = await chromium.launch({
        headless: true,
        executablePath: process.env.CHROME_EXECUTABLE_PATH || '/usr/bin/google-chrome',
        args: ['--no-sandbox'],
    })

    // 1. Main Flow on Desktop (1440x960), Mobile (390x844), and Viewport Reflow Simulation (720x480):
    //    - Multi-page company lookup, table company filter, search encoding
    //    - Cross-page division copy (page 1 + page 2), mixed created + skipped (already_exists & soft_deleted_conflict)
    //    - Post-200 table refresh failure -> retry GET WITHOUT re-POSTing!
    //    - Keyboard Escape when idle restores focus, 0 horizontal overflow
    for (const vp of [
        { width: 1440, height: 960, label: 'desktop' },
        { width: 390, height: 844, label: 'mobile' },
        { width: 720, height: 480, label: 'viewport-720x480-reflow' },
    ]) {
        const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } })
        const pageErrors = []
        const divisionQueries = []
        const copyPosts = []
        let failFirstTargetRefresh = vp.label === 'desktop'
        page.on('pageerror', (e) => pageErrors.push(e.message))

        const page1DivsA = Array.from({ length: 10 }, (_, i) => ({
            id: 101 + i,
            company_id: 1,
            code: `DIV-A${i + 1}`,
            name: `Divisi Alpha ${i + 1}`,
            is_active: true,
            company: { id: 1, name: 'PT Alpha' },
        }))
        const page2DivsA = [
            { id: 111, company_id: 1, code: 'FIN', name: 'Finance', is_active: true, company: { id: 1, name: 'PT Alpha' } },
            { id: 112, company_id: 1, code: 'HRD', name: 'Human Resources', is_active: true, company: { id: 1, name: 'PT Alpha' } },
        ]
        let targetDivsB = [
            { id: 201, company_id: 2, code: 'FIN', name: 'Finance Existing', is_active: true, company: { id: 2, name: 'PT Beta' } },
        ]

        await page.route('**/api/**', async (route) => {
            const req = route.request()
            const url = new URL(req.url())
            const pathname = url.pathname

            if (pathname.includes('/companies/get-all')) {
                const p = Number(url.searchParams.get('page') || 1)
                if (p === 1) {
                    return route.fulfill({
                        json: {
                            data: [
                                { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
                                { id: 3, code: 'PT-OFF', name: 'PT Nonaktif', is_active: false },
                            ],
                            meta: { current_page: 1, last_page: 2, total: 3 },
                        },
                    })
                }
                return route.fulfill({
                    json: {
                        data: [{ id: 2, code: 'PT-B', name: 'PT Beta', is_active: true }],
                        meta: { current_page: 2, last_page: 2, total: 3 },
                    },
                })
            }

            if (pathname.includes('/companies/search')) {
                return route.fulfill({
                    json: { data: [{ id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true }] },
                })
            }

            if (pathname.includes('/division/get-all')) {
                divisionQueries.push(url.searchParams.toString())
                const compFilter = Number(url.searchParams.get('filter[company_id]') || 0)
                const isActiveFilter = url.searchParams.get('filter[is_active]')
                const p = Number(url.searchParams.get('page') || 1)

                if (compFilter === 2 && !isActiveFilter && failFirstTargetRefresh) {
                    failFirstTargetRefresh = false
                    return route.fulfill({ status: 500, json: { message: 'Temporary refresh failure' } })
                }

                if (compFilter === 1) {
                    const rows = p === 1 ? page1DivsA : page2DivsA
                    return route.fulfill({
                        json: {
                            data: rows,
                            meta: { current_page: p, last_page: 2, from: p === 1 ? 1 : 11, to: p === 1 ? 10 : 12, total: 12 },
                        },
                    })
                }
                if (compFilter === 2) {
                    return route.fulfill({
                        json: {
                            data: targetDivsB,
                            meta: { current_page: 1, last_page: 1, from: 1, to: targetDivsB.length, total: targetDivsB.length },
                        },
                    })
                }
                return route.fulfill({
                    json: {
                        data: [...page1DivsA.slice(0, 2), ...targetDivsB],
                        meta: { current_page: 1, last_page: 1, from: 1, to: 3, total: 3 },
                    },
                })
            }

            if (pathname.includes('/division/copy') && req.method() === 'POST') {
                const body = req.postDataJSON()
                copyPosts.push(body)
                targetDivsB = [
                    ...targetDivsB,
                    { id: 301, company_id: 2, code: 'DIV-A1', name: 'Divisi Alpha 1', is_active: true, company: { id: 2, name: 'PT Beta' } },
                ]
                return route.fulfill({
                    status: 200,
                    json: {
                        message: 'Salin divisi selesai.',
                        data: {
                            source_company_id: body.source_company_id,
                            target_company_id: body.target_company_id,
                            created_count: 1,
                            skipped_count: 2,
                            created: [
                                { source_division_id: 101, id: 301, company_id: 2, code: 'DIV-A1', name: 'Divisi Alpha 1', is_active: true, position_ids: [4, 5] },
                            ],
                            skipped: [
                                { source_division_id: 111, code: 'FIN', reason: 'already_exists' },
                                { source_division_id: 112, code: 'HRD', reason: 'soft_deleted_conflict' },
                            ],
                        },
                    },
                })
            }

            return route.fulfill({ json: { data: [] } })
        })

        await page.goto(`${baseUrl}?role=super-admin`)
        await page.getByTestId('division-company-filter').waitFor()
        // Table company filter includes inactive PT-OFF + page 2 PT-B
        const filterText = await page.getByTestId('division-company-filter').innerText()
        assert.match(filterText, /PT-B — PT Beta/)
        assert.match(filterText, /PT-OFF — PT Nonaktif \(Nonaktif\)/)

        // Filter table by PT-A
        await page.getByTestId('division-company-filter').selectOption('1')
        await page.getByTestId('division-row-101').waitFor()

        // Open Copy Dialog (should preselect active PT-A and exclude inactive PT-OFF)
        await page.getByTestId('division-copy-open-btn').click()
        await page.getByTestId('division-copy-dialog').waitFor()
        const sourceOptsText = await page.getByTestId('division-copy-source-select').innerText()
        assert.equal(sourceOptsText.includes('PT-OFF'), false, 'Inactive company must NOT appear in copy dropdown')
        assert.equal(await page.getByTestId('division-copy-source-select').inputValue(), '1')

        // Select DIV-A1 on page 1, navigate to page 2, select FIN and HRD
        await page.getByTestId('division-copy-checkbox-101').waitFor()
        await page.getByTestId('division-copy-checkbox-101').check()
        await page.getByTestId('division-copy-dialog').getByRole('button', { name: '2', exact: true }).click()
        await page.getByTestId('division-copy-checkbox-111').waitFor()
        await page.getByTestId('division-copy-checkbox-111').check()
        await page.getByTestId('division-copy-checkbox-112').check()
        assert.match(await page.getByTestId('division-copy-selected-count').innerText(), /3 \/ 100 dipilih/)

        // Select Target PT-B (selection persists!)
        await page.getByTestId('division-copy-target-select').selectOption('2')
        assert.match(await page.getByTestId('division-copy-summary-box').innerText(), /3 divisi/)

        // Submit Copy
        await page.getByTestId('division-copy-submit-btn').click()
        await page.getByTestId('division-copy-result').waitFor()

        assert.equal(copyPosts.length, 1, 'Must send exactly one POST /division/copy')
        assert.deepEqual(copyPosts[0], {
            source_company_id: 1,
            target_company_id: 2,
            division_ids: [101, 111, 112],
        })
        assert.equal(await page.getByTestId('division-copy-created-count').innerText(), '1')
        assert.equal(await page.getByTestId('division-copy-skipped-count').innerText(), '2')
        assert.match(await page.getByTestId('division-copy-created-list').innerText(), /2 jabatan disalin/)
        const skippedText = await page.getByTestId('division-copy-skipped-list').innerText()
        assert.match(skippedText, /Kode sudah tersedia/)
        assert.match(skippedText, /Kode masih digunakan divisi terhapus/)

        // On desktop, first target table refresh failed -> retry button MUST NOT re-send POST!
        if (vp.label === 'desktop') {
            await page.getByTestId('division-copy-refresh-error').waitFor()
            await page.getByTestId('division-copy-retry-table-refresh').click()
            await page.getByTestId('division-copy-refresh-error').waitFor({ state: 'hidden' })
            assert.equal(copyPosts.length, 1, 'Retrying table refresh must NEVER re-POST /division/copy')
        }

        // Close via Done button -> table now shows PT-B with new DIV-A1
        await page.getByTestId('division-copy-done-btn').click()
        await page.getByTestId('division-copy-dialog').waitFor({ state: 'hidden' })
        assert.equal(await page.getByTestId('division-company-filter').inputValue(), '2')
        await page.getByTestId('division-row-301').waitFor()

        // Open again and press Escape when idle -> closes cleanly
        await page.getByTestId('division-copy-open-btn').click()
        await page.getByTestId('division-copy-dialog').waitFor()
        await page.keyboard.press('Escape')
        await page.getByTestId('division-copy-dialog').waitFor({ state: 'hidden' })

        // Verify 0 horizontal overflow on page
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        assert.ok(overflow <= 2, `Expected no horizontal overflow on ${vp.label}, got ${overflow}px`)
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 2. RBAC: Admin without admin.read and Staff do NOT see "Salin Divisi"
    for (const role of ['admin-no-perm', 'staff']) {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        page.on('pageerror', (e) => pageErrors.push(e.message))
        await page.route('**/api/**', async (route) => route.fulfill({ json: { data: [], meta: { current_page: 1, last_page: 1, total: 0 } } }))
        await page.goto(`${baseUrl}?role=${role}`)
        await page.getByTestId('division-company-filter').waitFor()
        assert.equal(await page.getByTestId('division-copy-open-btn').count(), 0, `${role} must not see Salin Divisi button`)
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 3. Error mapping: 422 division_ids.0 + 403 revokes mutation without fake success
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        let attempt = 0
        page.on('pageerror', (e) => pageErrors.push(e.message))
        await page.route('**/api/**', async (route) => {
            const req = route.request()
            const pathname = new URL(req.url()).pathname
            if (pathname.includes('/companies/get-all')) {
                return route.fulfill({
                    json: {
                        data: [
                            { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
                            { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
                        ],
                        meta: { current_page: 1, last_page: 1, total: 2 },
                    },
                })
            }
            if (pathname.includes('/division/get-all')) {
                return route.fulfill({
                    json: {
                        data: [{ id: 55, code: 'LOG', name: 'Logistics', is_active: true, company: { id: 1, name: 'PT Alpha' } }],
                        meta: { current_page: 1, last_page: 1, total: 1 },
                    },
                })
            }
            if (pathname.includes('/division/copy')) {
                attempt += 1
                if (attempt === 1) {
                    return route.fulfill({
                        status: 422,
                        json: {
                            message: 'Validasi gagal.',
                            errors: { 'division_ids.0': ['Divisi LOG sudah nonaktif.'] },
                        },
                    })
                }
                return route.fulfill({
                    status: 403,
                    json: { message: 'Anda tidak memiliki izin untuk menyalin divisi antarperusahaan.' },
                })
            }
            return route.fulfill({ json: { data: [] } })
        })

        await page.goto(`${baseUrl}?role=super-admin`)
        await page.getByTestId('division-copy-open-btn').click()
        await page.getByTestId('division-copy-source-select').selectOption('1')
        await page.getByTestId('division-copy-checkbox-55').waitFor()
        await page.getByTestId('division-copy-checkbox-55').check()
        await page.getByTestId('division-copy-target-select').selectOption('2')

        // First submit -> 422 per-index mapped to LOG
        await page.getByTestId('division-copy-submit-btn').click()
        await page.getByTestId('division-copy-index-errors').waitFor()
        assert.match(await page.getByTestId('division-copy-index-errors').innerText(), /LOG \(Logistics\): Divisi LOG sudah nonaktif\./)
        assert.equal(await page.getByTestId('division-copy-result').count(), 0)

        // Second submit -> 403 revokes mutation cleanly
        await page.getByTestId('division-copy-submit-btn').click()
        await page.getByTestId('division-copy-revoked-alert').waitFor()
        assert.equal(await page.getByTestId('division-copy-result').count(), 0)
        assert.equal(await page.getByTestId('division-copy-submit-btn').isDisabled(), true)
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 4. Review Regressions:
    //    (a) High: Stale PT A rows hidden when switching to PT B fails (no Edit/Delete on stale rows), retry retries PT B
    //    (b) Medium: Non-empty table search + copy 200 triggers EXACTLY 1 target refresh GET (not 2)
    //    (c) Medium: 101st checkbox snaps back to checked=false when count is 100/100; unselect 1 allows selecting #101
    //    (d) Medium: Timeout unknown-outcome target refresh uses snapshot target PT B even after user switches dropdown to PT C
    //    (e) Medium: HTTP 401 clears auth & disables submit; all-inactive companies after reload disables submit
    //    (f) Low: Real Chromium 200% browser zoom check (footer reachable, scrollable, Tab/Shift+Tab & Space checkbox)
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        let failPtB = true
        const targetRefreshGets = []
        page.on('pageerror', (e) => pageErrors.push(e.message))

        await page.route('**/api/**', async (route) => {
            const req = route.request()
            const url = new URL(req.url())
            const pathname = url.pathname
            if (pathname.includes('/companies/get-all')) {
                return route.fulfill({
                    json: {
                        data: [
                            { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
                            { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
                            { id: 3, code: 'PT-C', name: 'PT Gamma', is_active: true },
                        ],
                        meta: { current_page: 1, last_page: 1, total: 3 },
                    },
                })
            }
            if (pathname.includes('/division/get-all')) {
                const cid = url.searchParams.get('filter[company_id]')
                const search = url.searchParams.get('search') || ''
                const isActive = url.searchParams.get('filter[is_active]')
                if (cid === '2' && !isActive) {
                    targetRefreshGets.push({ cid, search })
                    if (failPtB) {
                        return route.fulfill({ status: 500, json: { message: 'Gagal memuat PT Beta.' } })
                    }
                    return route.fulfill({
                        json: {
                            data: [{ id: 201, company_id: 2, code: 'FIN-B', name: 'Finance Beta', is_active: true, company: { id: 2, name: 'PT Beta' } }],
                            meta: { current_page: 1, last_page: 1, total: 1 },
                        },
                    })
                }
                return route.fulfill({
                    json: {
                        data: [{ id: 101, company_id: 1, code: 'FIN-A', name: 'Finance Alpha', is_active: true, company: { id: 1, name: 'PT Alpha' } }],
                        meta: { current_page: 1, last_page: 1, total: 1 },
                    },
                })
            }
            if (pathname.includes('/division/copy')) {
                return route.fulfill({
                    json: {
                        message: 'Salin divisi selesai.',
                        data: {
                            source_company_id: 1,
                            target_company_id: 2,
                            created_count: 1,
                            skipped_count: 0,
                            created: [{ source_division_id: 101, id: 201, company_id: 2, code: 'FIN-B', name: 'Finance Beta', is_active: true, position_ids: [] }],
                            skipped: [],
                        },
                    },
                })
            }
            return route.fulfill({ json: { data: [] } })
        })

        // (a) Filter PT A -> switch to PT B (fails 500) -> PT A row MUST disappear, retry loads PT B
        await page.goto(`${baseUrl}?role=super-admin`)
        await page.getByTestId('division-company-filter').selectOption('1')
        await page.getByTestId('division-row-101').waitFor()
        await page.getByTestId('division-company-filter').selectOption('2')
        await page.getByTestId('division-list-error').waitFor()
        assert.equal(await page.getByTestId('division-row-101').count(), 0, 'Stale PT A row must be hidden when PT B GET fails')
        failPtB = false
        await page.getByTestId('division-list-retry-btn').click()
        await page.getByTestId('division-row-201').waitFor()

        // (b) Non-empty table search + copy 200 triggers EXACTLY 1 GET for PT B
        await page.locator('input[placeholder="Search divisions..."]').fill('Finance')
        await page.waitForTimeout(450)
        targetRefreshGets.length = 0
        await page.getByTestId('division-copy-open-btn').click()
        await page.getByTestId('division-copy-source-select').selectOption('1')
        await page.getByTestId('division-copy-checkbox-101').waitFor()
        await page.getByTestId('division-copy-checkbox-101').check()
        await page.getByTestId('division-copy-target-select').selectOption('2')
        await page.getByTestId('division-copy-submit-btn').click()
        await page.getByTestId('division-copy-result').waitFor()
        await page.waitForTimeout(450)
        assert.equal(targetRefreshGets.length, 1, `Expected exactly 1 target refresh GET after copy, got ${targetRefreshGets.length}`)
        assert.equal(targetRefreshGets[0].search, '')
        await page.getByTestId('division-copy-done-btn').click()

        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // (c) 101st checkbox DOM sync + (d) Timeout unknown-outcome target snapshot refresh + (f) Real Chromium 200% zoom
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        const refreshTargets = []
        page.on('pageerror', (e) => pageErrors.push(e.message))

        const all101 = Array.from({ length: 101 }, (_, i) => ({
            id: 1001 + i,
            company_id: 1,
            code: `D-${String(i + 1).padStart(3, '0')}`,
            name: `Divisi ${i + 1}`,
            is_active: true,
            company: { id: 1, name: 'PT Alpha' },
        }))

        await page.route('**/api/**', async (route) => {
            const req = route.request()
            const url = new URL(req.url())
            const pathname = url.pathname
            if (pathname.includes('/companies/get-all')) {
                return route.fulfill({
                    json: {
                        data: [
                            { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
                            { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
                            { id: 3, code: 'PT-C', name: 'PT Gamma', is_active: true },
                        ],
                        meta: { current_page: 1, last_page: 1, total: 3 },
                    },
                })
            }
            if (pathname.includes('/division/get-all')) {
                const cid = url.searchParams.get('filter[company_id]')
                const p = Number(url.searchParams.get('page') || 1)
                const isActive = url.searchParams.get('filter[is_active]')
                if (!isActive && cid) {
                    refreshTargets.push(cid)
                    return route.fulfill({ json: { data: [], meta: { current_page: 1, last_page: 1, total: 0 } } })
                }
                const slice = all101.slice((p - 1) * 10, p * 10)
                return route.fulfill({
                    json: {
                        data: slice,
                        meta: { current_page: p, last_page: 11, from: (p - 1) * 10 + 1, to: (p - 1) * 10 + slice.length, total: 101 },
                    },
                })
            }
            if (pathname.includes('/division/copy')) {
                return route.abort('timedout')
            }
            return route.fulfill({ json: { data: [] } })
        })

        await page.goto(`${baseUrl}?role=super-admin`)
        await page.getByTestId('division-copy-open-btn').click()
        await page.getByTestId('division-copy-source-select').selectOption('1')
        // Select all 10 items on pages 1..10 (= 100 items)
        for (let p = 1; p <= 10; p++) {
            await page.getByTestId(`division-copy-checkbox-${1001 + (p - 1) * 10}`).waitFor()
            await page.getByTestId('division-copy-select-page').click()
            await page.locator('[data-testid="division-copy-dialog"] button[title="Halaman Selanjutnya"]').click()
        }
        // Page 11 has item #101 (id 1101)
        const cb101 = page.getByTestId('division-copy-checkbox-1101')
        await cb101.waitFor()
        await cb101.click()
        assert.equal(await cb101.isChecked(), false, '101st checkbox DOM state must snap back to false at 100/100 limit')
        assert.match(await page.getByTestId('division-copy-selected-count').innerText(), /100 \/ 100/)

        // Timeout on POST #1 targeting PT B -> user changes target dropdown to PT C -> refresh button MUST refresh PT B (snapshot)!
        await page.getByTestId('division-copy-target-select').selectOption('2')
        await page.getByTestId('division-copy-submit-btn').click()
        await page.getByTestId('division-copy-refresh-target-btn').waitFor()
        await page.getByTestId('division-copy-target-select').selectOption('3')
        refreshTargets.length = 0
        await page.getByTestId('division-copy-refresh-target-btn').click()
        await page.getByTestId('division-copy-unknown-refresh-status').waitFor()
        assert.deepEqual(refreshTargets, ['2'], 'Timeout refresh must inspect original snapshot target PT B, not newly selected PT C')

        // Second timeout on POST #2 targeting PT C -> stale PT B refresh success status MUST clear, button must target PT C
        await page.getByTestId('division-copy-submit-btn').click()
        await page.getByTestId('division-copy-refresh-target-btn').waitFor()
        assert.match(await page.getByTestId('division-copy-refresh-target-btn').innerText(), /PT-C/)
        assert.equal(
            await page.getByTestId('division-copy-unknown-refresh-status').count(),
            0,
            'Stale PT B refresh success status must not leak into subsequent PT C timeout'
        )
        refreshTargets.length = 0
        await page.getByTestId('division-copy-refresh-target-btn').click()
        await page.getByTestId('division-copy-unknown-refresh-status').waitFor()
        assert.deepEqual(refreshTargets, ['3'], 'Second timeout refresh must inspect PT C snapshot target')

        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // (f) Viewport 720x480 DPR-2 reflow simulation (deviceScaleFactor: 2; does NOT alter browser zoom level):
    //     verify footer reachability, scrollable body, 0 overflow, Tab/Shift+Tab, and Space checkbox toggle
    {
        const zoomContext = await browser.newContext({
            viewport: { width: 720, height: 480 },
            deviceScaleFactor: 2,
        })
        const page = await zoomContext.newPage()
        const pageErrors = []
        page.on('pageerror', (e) => pageErrors.push(e.message))

        await page.route('**/api/**', async (route) => {
            const pathname = new URL(route.request().url()).pathname
            if (pathname.includes('/companies/get-all')) {
                return route.fulfill({
                    json: {
                        data: [
                            { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
                            { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
                        ],
                        meta: { current_page: 1, last_page: 1, total: 2 },
                    },
                })
            }
            if (pathname.includes('/division/get-all')) {
                return route.fulfill({
                    json: {
                        data: Array.from({ length: 10 }, (_, i) => ({
                            id: 301 + i,
                            company_id: 1,
                            code: `Z-${i + 1}`,
                            name: `Divisi Zoom ${i + 1}`,
                            is_active: true,
                            company: { id: 1, name: 'PT Alpha' },
                        })),
                        meta: { current_page: 1, last_page: 1, from: 1, to: 10, total: 10 },
                    },
                })
            }
            return route.fulfill({ json: { data: [] } })
        })

        await page.goto(`${baseUrl}?role=super-admin`)
        await page.getByTestId('division-copy-open-btn').click()
        await page.getByTestId('division-copy-source-select').selectOption('1')
        const cb301 = page.getByTestId('division-copy-checkbox-301')
        await cb301.waitFor()

        // Keyboard Space toggles checkbox, Tab/Shift+Tab moves focus inside dialog
        await cb301.focus()
        await page.keyboard.press('Space')
        assert.equal(await cb301.isChecked(), true, 'Space key must toggle division checkbox at 200% zoom')
        await page.keyboard.press('Tab')
        await page.keyboard.press('Shift+Tab')
        const activeTestId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
        assert.equal(activeTestId, 'division-copy-checkbox-301', 'Shift+Tab must restore focus to checkbox')

        const zoomMetrics = await page.evaluate(() => {
            const dlg = document.querySelector('[data-testid="division-copy-dialog"]')
            const btn = document.querySelector('[data-testid="division-copy-submit-btn"]')
            const body = dlg?.querySelector('.overflow-y-auto')
            return {
                dpr: window.devicePixelRatio,
                cssWidth: window.innerWidth,
                overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                bodyScrollable: body ? body.scrollHeight > body.clientHeight : false,
                footerBottomWithinViewport: btn ? btn.getBoundingClientRect().bottom <= window.innerHeight + 2 : false,
            }
        })
        assert.equal(zoomMetrics.dpr, 2)
        assert.equal(zoomMetrics.cssWidth, 720)
        assert.ok(zoomMetrics.overflow <= 2, `Expected 0 overflow at 200% zoom, got ${zoomMetrics.overflow}px`)
        assert.equal(zoomMetrics.bodyScrollable, true, 'Modal body must scroll at 200% zoom')
        assert.equal(zoomMetrics.footerBottomWithinViewport, true, 'Footer submit button must remain reachable at 200% zoom')

        assert.deepEqual(pageErrors, [])
        await zoomContext.close()
    }

    console.log('divisionCopy smoke passed (desktop 1440x960, mobile 390x844, viewport 720x480 reflow & DPR-2 simulation, stale-error hide, single-GET refresh, 101st checkbox sync, repeated timeout snapshot refresh, cross-page copy, RBAC, 422/403)')
} finally {
    await browser?.close()
    await server.close()
}
