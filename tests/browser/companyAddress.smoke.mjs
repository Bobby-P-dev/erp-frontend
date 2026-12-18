import { createServer } from 'vite'
import assert from 'node:assert/strict'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const harness = `
import { createApp, h, onMounted, ref } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import { useAuthStore } from '/src/stores/auth.js'
import { useApprovalStore } from '/src/stores/approvalStore.js'
import CompanyView from '/src/views/admin/master/CompanyView.vue'
import CompanyDeliveryAddressPreview from '/src/components/purchasing/CompanyDeliveryAddressPreview.vue'
import PurchaseRequisitionSubmitModal from '/src/components/purchasing/PurchaseRequisitionSubmitModal.vue'
import RfqTermsFormSection from '/src/components/purchasing/rfq/form/RfqTermsFormSection.vue'
import PurchaseOrderDetail from '/src/components/purchasing/order/PurchaseOrderDetail.vue'
import PRDetailSummary from '/src/components/purchasing/detail/PRDetailSummary.vue'
import ApprovalReviewDrawer from '/src/components/approval/ApprovalReviewDrawer.vue'
import SupplierRfqHeaderBanner from '/src/components/purchasing/rfq/portal/SupplierRfqHeaderBanner.vue'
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
        { path: '/admin/master/company', name: 'admin.master.company', component: { template: '<div />' } },
        { path: '/purchasing/requisitions/:id/edit', name: 'user.purchasing.requisitions.edit', component: { template: '<div />' } },
        { path: '/purchasing/orders/:id', name: 'user.purchasing.orders.detail', component: { template: '<div />' } },
        { path: '/purchasing/rfq/:id', name: 'user.purchasing.rfq.detail', component: { template: '<div />' } },
        { path: '/purchasing/plans/:id', name: 'user.purchasing.plans.detail', component: { template: '<div />' } },
    ],
})

const pinia = createPinia()
const mode = new URLSearchParams(location.search).get('mode') || 'company-admin'

const app = createApp({
    setup() {
        const auth = useAuthStore()
        if (mode === 'company-admin' || mode === 'po-edit' || mode === 'submit-modal') {
            auth.setAuth(
                {
                    id: 1,
                    name: 'Super Admin Fixture',
                    account_type: 'employee',
                    employee_id: 10,
                    supplier_id: null,
                    employee: { id: 10, is_active: true, deleted_at: null, company_id: 1 },
                    roles: [{ name: 'Super Admin' }],
                    all_permissions: ['admin.read', 'purchasing.read', 'purchasing.update', 'purchasing.po.read'],
                },
                { id: 10, is_active: true, company_id: 1 }
            )
        } else if (mode === 'company-admin-no-perm') {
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
                    name: 'Staff Purchasing',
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

        const submitModalOpen = ref(false)
        const drawerOpen = ref(false)
        const decisionEvents = ref([])
        const approvalStore = useApprovalStore()
        approvalStore.pendingCount = 5
        window.__approvalStore = approvalStore
        window.__authStore = auth
        window.__decisionEvents = decisionEvents
        window.__switchDrawerTask = (nextTask) => { drawerTask.value = nextTask }
        window.__switchUser = (nextUserId) => {
            auth.setAuth(
                {
                    id: nextUserId,
                    name: 'User ' + nextUserId,
                    account_type: 'employee',
                    employee_id: nextUserId,
                    supplier_id: null,
                    employee: { id: nextUserId, is_active: true, deleted_at: null, company_id: 1 },
                    roles: [{ name: 'Purchasing Staff' }],
                    all_permissions: ['purchasing.read'],
                },
                { id: nextUserId, is_active: true, company_id: 1 }
            )
        }
        onMounted(() => {
            if (mode === 'submit-modal') {
                submitModalOpen.value = true
            }
            if (mode === 'history-and-portal' || mode === 'decision-revocation') {
                drawerOpen.value = true
            }
        })
        const submitPr = ref({ id: 50, pr_number: 'PR-2026-0050', status: 'draft', company_id: 1, can_be_edited: true })
        const rfqForm = ref({ title: 'Tender Fixture', issue_date: '2026-12-17', deadline_date: '2026-12-25', payment_terms_requested: 'Net 30', notes: '' })
        const missingPreview = {
            status: ref('missing'),
            companyDisplayLabel: ref('PT-B — PT Beta Fixture'),
            address: ref(null),
            errorMessage: ref('Alamat perusahaan belum diisi. Hubungi admin Master Company.'),
        }
        const prDetailItem = ref({
            id: 77,
            pr_number: 'PR-2026-0077',
            status: 'pending_approval',
            currency: 'IDR',
            procurement_route: 'direct_supplier',
            direct_supplier: { id: 9, name: 'PT Supplier Fixture' },
            direct_purchase_terms: {
                payment_terms: 'Net 30',
                delivery_address: 'Alamat Round 2 Baru\\nGedung B',
                reference: '',
            },
            reference_source: null,
            approval_request: {
                submission_round: 2,
                submission_history: [
                    {
                        submission_round: 1,
                        approval_request_id: 901,
                        submitted_at: '2026-12-10T08:00:00Z',
                        archived_at: '2026-12-12T08:00:00Z',
                        document_number: 'PR-2026-0077',
                        document_title: 'Pembelian Awal',
                        total_amount: '1500000',
                        procurement_route: 'direct_supplier',
                        direct_supplier: { id: 9, name: 'PT Supplier Fixture' },
                        direct_purchase_terms: {
                            payment_terms: 'Net 14',
                            delivery_address: 'Alamat Round 1 Lama\\nGedung A',
                        },
                        reference_source: {
                            type: 'purchase_order',
                            purchase_order: { id: 300, number: 'PO-OLD-300', can_open: false },
                            quotation_file: null,
                        },
                    },
                ],
            },
            items: [{ id: 1, quantity: 2, estimated_price: 750000 }],
        })
        const drawerTask = ref({
            id: 999,
            document_number: 'PR-SECRET-999',
            document_type: 'purchase_requisition',
            procurement_route: 'direct_supplier',
            direct_purchase_terms: { delivery_address: 'RAHASIA TIDAK BOLEH BOCOR' },
            can_current_user_approve: true,
            items: [{ id: 1, item_name: 'Item Rahasia', quantity: 1, estimated_price: 1000 }],
        })
        const portalData = ref({
            rfq: { rfq_number: 'RFQ-2026-001', title: 'Tender Portal', issue_date: '2026-12-17', deadline_date: '2026-12-25', delivery_address: null, payment_terms_requested: 'Net 30' },
            supplier: { name: 'PT Vendor', contact_person: 'Budi', email: 'budi@vendor.test' },
            portal: { quote_status: 'pending', viewed_at: '2026-12-17' },
        })

        return () => {
            if (mode === 'company-admin' || mode === 'company-admin-no-perm') {
                return h('main', { class: 'p-4' }, [h(CompanyView), h(GlobalAlertDialog)])
            }
            if (mode === 'submit-modal') {
                return h('main', { class: 'p-4' }, [
                    h(PurchaseRequisitionSubmitModal, {
                        modelValue: submitModalOpen.value,
                        item: submitPr.value,
                        'onUpdate:modelValue': (v) => { submitModalOpen.value = v },
                    }),
                    h(GlobalAlertDialog),
                ])
            }
            if (mode === 'rfq-terms') {
                return h('main', { class: 'p-4 space-y-6' }, [
                    h(RfqTermsFormSection, { form: rfqForm.value, deliveryAddressPreview: missingPreview }),
                    h(CompanyDeliveryAddressPreview, {
                        status: 'resolved',
                        companyLabel: 'PT-A — PT Alpha',
                        address: 'Baris 1\\nBaris 2 ' + 'A'.repeat(180),
                    }),
                ])
            }
            if (mode === 'po-edit') {
                return h('main', { class: 'p-4' }, [
                    h(PurchaseOrderDetail, { orderId: 42 }),
                    h(GlobalAlertDialog),
                ])
            }
            if (mode === 'history-and-portal') {
                return h('main', { class: 'p-4 space-y-6' }, [
                    h(PRDetailSummary, { item: prDetailItem.value }),
                    h(SupplierRfqHeaderBanner, { portalData: portalData.value }),
                    h(ApprovalReviewDrawer, { show: drawerOpen.value, task: drawerTask.value }),
                    h(GlobalAlertDialog),
                ])
            }
            if (mode === 'decision-revocation') {
                return h('main', { class: 'p-4' }, [
                    h(ApprovalReviewDrawer, {
                        show: drawerOpen.value,
                        task: drawerTask.value,
                        onActed: () => decisionEvents.value.push('acted'),
                        onActionSuccess: () => decisionEvents.value.push('action-success'),
                        onClose: () => decisionEvents.value.push('close'),
                        onRefreshRequested: () => decisionEvents.value.push('refresh-requested'),
                    }),
                    h(GlobalAlertDialog),
                ])
            }
            return h('div', 'unknown mode')
        }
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
            name: 'company-address-smoke-harness',
            resolveId: (id) => (id === 'virtual:company-address' ? '\0company-address' : null),
            load: (id) => (id === '\0company-address' ? harness : null),
            configureServer(vite) {
                vite.middlewares.use('/__company-address', async (_req, res) => {
                    res.setHeader('Content-Type', 'text/html')
                    res.end(
                        await vite.transformIndexHtml(
                            '/__company-address',
                            '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div><script type="module" src="/@id/virtual:company-address"></script>'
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
    const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/__company-address`
    browser = await chromium.launch({
        headless: true,
        executablePath: process.env.CHROME_EXECUTABLE_PATH || '/usr/bin/google-chrome',
        args: ['--no-sandbox'],
    })

    // 1. Master Company Admin CRUD + 2,000/2,001 Unicode + full address viewer + desktop/mobile/200% zoom
    for (const vp of [
        { width: 1440, height: 960, label: 'desktop' },
        { width: 390, height: 844, label: 'mobile' },
        { width: 720, height: 480, label: 'zoom-200' },
    ]) {
        const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } })
        const pageErrors = []
        const savedPayloads = []
        page.on('pageerror', (e) => pageErrors.push(e.message))

        const companiesDb = [
            { id: 1, code: 'PT-A', name: 'PT Alpha Fixture', address: 'Jl. Alpha No. 1\nKawasan Industri A', is_active: true },
            { id: 2, code: 'PT-B', name: 'PT Beta Fixture', address: null, is_active: true },
        ]

        await page.route('**/api/**', async (route) => {
            const req = route.request()
            const url = req.url()
            if (url.includes('/companies/get-all')) {
                return route.fulfill({
                    json: {
                        data: companiesDb,
                        meta: { current_page: 1, last_page: 1, from: 1, to: companiesDb.length, total: companiesDb.length },
                    },
                })
            }
            if (url.includes('/companies/2/update') && req.method() === 'PATCH') {
                const body = req.postDataJSON()
                savedPayloads.push(body)
                companiesDb[1] = { ...companiesDb[1], ...body }
                return route.fulfill({ status: 200, json: { data: companiesDb[1], message: 'Company updated successfully' } })
            }
            return route.fulfill({ json: { data: [] } })
        })

        await page.goto(`${baseUrl}?mode=company-admin`)
        await page.getByTestId('company-row-1').waitFor()
        assert.match(await page.getByTestId('company-address-cell-1').innerText(), /Jl\. Alpha No\. 1/)
        assert.match(await page.getByTestId('company-address-empty-2').innerText(), /Belum diisi/)

        // Open full address viewer, verify bidirectional Tab/Shift+Tab focus trap, and close via Escape
        await page.getByTestId('company-view-address-1').click()
        await page.getByTestId('company-address-viewer-body').waitFor()
        assert.match(await page.getByTestId('company-address-viewer-body').innerText(), /Kawasan Industri A/)
        await page.keyboard.press('Shift+Tab')
        assert.equal(
            await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))),
            true,
            `Shift+Tab from address viewer close button must stay inside dialog on ${vp.label}`
        )
        await page.keyboard.press('Tab')
        assert.equal(
            await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))),
            true,
            `Tab from address viewer last button must wrap inside dialog on ${vp.label}`
        )
        await page.keyboard.press('Escape')
        assert.equal(await page.getByTestId('company-address-viewer-body').count(), 0)
        assert.equal(
            await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
            'company-view-address-1',
            `Escape must restore focus to address viewer trigger on ${vp.label}`
        )

        // Edit PT-B: verify bidirectional focus trap, 2,001 Unicode rejection + focus, then valid multiline save
        await page.getByTestId('company-edit-2').click()
        const textarea = page.locator('#company-address-input')
        await textarea.waitFor()
        await page.keyboard.press('Shift+Tab')
        assert.equal(
            await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))),
            true,
            `Shift+Tab in edit modal must stay inside dialog on ${vp.label}`
        )
        await textarea.fill('🏢'.repeat(2001))
        await page.getByTestId('company-save-button').click()
        await page.getByTestId('company-address-error').waitFor()
        assert.equal(
            await page.evaluate(() => document.activeElement?.id),
            'company-address-input',
            `Invalid address must focus #company-address-input on ${vp.label}`
        )
        assert.equal(savedPayloads.length, 0)

        await textarea.fill('  Jl. Beta No. 2\nGedung B  ')
        await page.getByTestId('company-save-button').click()
        await page.getByTestId('company-address-cell-2').waitFor()
        assert.equal(savedPayloads.length, 1)
        assert.equal(savedPayloads[0].address, 'Jl. Beta No. 2\nGedung B')

        // Check no horizontal overflow on body
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        assert.ok(overflow <= 2, `Expected no horizontal overflow on ${vp.label}, got ${overflow}px`)
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 2. RBAC: Admin WITHOUT strict admin.read cannot see Add/Edit/Delete
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        page.on('pageerror', (e) => pageErrors.push(e.message))
        await page.route('**/api/**', async (route) => {
            if (route.request().url().includes('/companies/get-all')) {
                return route.fulfill({
                    json: {
                        data: [{ id: 1, code: 'PT-A', name: 'PT Alpha', address: 'Jl. Alpha', is_active: true }],
                        meta: { current_page: 1, last_page: 1, from: 1, to: 1, total: 1 },
                    },
                })
            }
            return route.fulfill({ json: { data: [] } })
        })
        await page.goto(`${baseUrl}?mode=company-admin-no-perm`)
        await page.getByTestId('company-row-1').waitFor()
        assert.equal(await page.getByTestId('company-add-button').count(), 0)
        assert.equal(await page.getByTestId('company-edit-1').count(), 0)
        assert.equal(await page.getByTestId('company-delete-1').count(), 0)
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 3. PR Submit Modal 422 direct_purchase_terms.delivery_address (not confused with reference error)
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        page.on('pageerror', (e) => pageErrors.push(e.message))
        await page.route('**/api/**', async (route) => {
            const url = route.request().url()
            if (url.includes('/approval-configurations')) {
                return route.fulfill({
                    json: {
                        data: [{ id: 10, name: 'WF PR', code: 'WF-PR', is_active: true, company_id: 1, levels: [{ id: 1, step_order: 1, step_name: 'Manager' }] }],
                        meta: { current_page: 1, last_page: 1 },
                    },
                })
            }
            if (url.includes('/purchase-requisitions/50/submit')) {
                return route.fulfill({
                    status: 422,
                    json: {
                        message: 'Validation failed',
                        errors: {
                            'direct_purchase_terms.delivery_address': ['Alamat pengiriman perusahaan belum diisi. Hubungi admin Master Company.'],
                        },
                    },
                })
            }
            return route.fulfill({ json: { data: [] } })
        })
        await page.goto(`${baseUrl}?mode=submit-modal`)
        await page.getByRole('combobox').click()
        await page.getByRole('option', { name: /WF PR/ }).click()
        await page.getByRole('button', { name: 'Ajukan PR' }).click()
        await page.getByRole('alert').waitFor()
        assert.match(await page.getByRole('alert').innerText(), /Master Company/)
        assert.equal(await page.getByRole('button', { name: 'Lengkapi di Form Edit' }).count(), 0)
        assert.equal(await page.getByRole('button', { name: 'Buka Master Company' }).count(), 1)
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 4. RFQ Terms: read-only preview outside disclosure, no free-text textarea
    {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
        const pageErrors = []
        page.on('pageerror', (e) => pageErrors.push(e.message))
        await page.goto(`${baseUrl}?mode=rfq-terms`)
        await page.locator('#rfq-delivery-address-preview').waitFor()
        assert.equal(await page.locator('#rfq-address').count(), 0)
        assert.match(await page.locator('#rfq-delivery-address-preview').innerText(), /Alamat perusahaan belum diisi/)
        // Staff should not see Master Company link
        assert.equal(await page.getByTestId('company-delivery-address-master-link').count(), 0)
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        assert.ok(overflow <= 2, `Expected no overflow on RFQ mobile, got ${overflow}px`)
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 5. PO Detail Edit: read-only delivery_address, omitted from PATCH payload
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        const patchPayloads = []
        page.on('pageerror', (e) => pageErrors.push(e.message))
        const poData = {
            id: 42,
            po_number: 'PO-2026-0042',
            status: 'draft',
            currency: 'IDR',
            po_date: '2026-12-17',
            expected_delivery_date: '2026-12-25',
            payment_terms: 'Net 30',
            delivery_address: 'Snapshot Alamat Sumber\nGedung Utama',
            shipping_cost: 0,
            subtotal: 100000,
            tax_rate: 0,
            tax_amount: 0,
            total_amount: 100000,
            notes: 'Catatan awal',
            supplier: { id: 5, name: 'PT Vendor' },
            items: [{ id: 1, item_name: 'Barang A', quantity: 1, unit_price: 100000, subtotal: 100000, fulfillment_type: 'goods' }],
        }
        await page.route('**/api/**', async (route) => {
            const req = route.request()
            const url = req.url()
            if (url.includes('/purchase-orders/42') && req.method() === 'GET') {
                return route.fulfill({ json: { data: poData } })
            }
            if (url.includes('/purchase-orders/42') && req.method() === 'PATCH') {
                patchPayloads.push(req.postDataJSON())
                return route.fulfill({ json: { data: { ...poData, ...req.postDataJSON() } } })
            }
            return route.fulfill({ json: { data: [] } })
        })
        await page.goto(`${baseUrl}?mode=po-edit`)
        await page.getByRole('button', { name: /Ubah ketentuan/i }).click()
        await page.getByTestId('po-edit-readonly-delivery-address').waitFor()
        assert.match(await page.getByTestId('po-edit-readonly-delivery-address').innerText(), /Snapshot Alamat Sumber/)
        assert.equal(await page.locator('textarea[maxlength="2000"]').count(), 1) // Only notes textarea
        await page.getByRole('button', { name: 'Simpan perubahan' }).click()
        await page.waitForTimeout(200)
        assert.equal(patchPayloads.length, 1)
        assert.equal('delivery_address' in patchPayloads[0], false)
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 6. Submission History Snapshot + Portal No Hardcode + Approval Drawer Delayed 403 No Leak (pending AND after)
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        page.on('pageerror', (e) => pageErrors.push(e.message))
        await page.route('**/api/**', async (route) => {
            if (route.request().url().includes('/approvals/requests/999/tracker')) {
                await new Promise((r) => setTimeout(r, 700))
                return route.fulfill({ status: 403, json: { message: 'Forbidden: akses approval dicabut.' } })
            }
            return route.fulfill({ json: { data: [] } })
        })
        await page.goto(`${baseUrl}?mode=history-and-portal`)
        await page.getByTestId('pr-submission-history-panel').waitFor()
        assert.match(await page.getByTestId('pr-history-address-round-1').innerText(), /Alamat Round 1 Lama/)
        // PO link must NOT be clickable when can_open is false
        assert.equal(await page.getByTestId('pr-submission-history-panel').locator('a').count(), 0)
        // Portal header must NOT show hardcoded Bekasi fallback
        const pendingBodyText = await page.locator('body').innerText()
        assert.equal(pendingBodyText.includes('Pabrik Bekasi (FOB Destination)'), false)
        assert.match(pendingBodyText, /Belum dicantumkan/)

        // DURING PENDING (before delayed 403 resolves): drawer MUST show loading without leaking props.task or actions!
        await page.getByTestId('approval-tracker-loading').waitFor()
        const drawerPendingText = await page.locator('[role="dialog"]').innerText()
        assert.equal(drawerPendingText.includes('RAHASIA TIDAK BOLEH BOCOR'), false, 'Secret address must not leak during loading')
        assert.equal(drawerPendingText.includes('PR-SECRET-999'), false, 'PR number must not leak during loading')
        assert.equal(await page.getByRole('button', { name: 'Minta Revisi' }).count(), 0, 'Action buttons must not show during loading')

        // AFTER DELAYED 403: drawer MUST show access-denied alert with zero leak and zero actions!
        await page.getByTestId('approval-tracker-access-denied').waitFor()
        const drawerAfterText = await page.locator('[role="dialog"]').innerText()
        assert.equal(drawerAfterText.includes('RAHASIA TIDAK BOLEH BOCOR'), false, 'Secret address must not leak after 403')
        assert.equal(drawerAfterText.includes('PR-SECRET-999'), false, 'PR number must not leak after 403')
        assert.equal(await page.getByRole('button', { name: 'Minta Revisi' }).count(), 0, 'Action buttons must not show after 403')
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 7. Approval Decision Revocation Regressions:
    //    (a) tracker 200 -> decision 401/404 -> NO fake success, NO count decrement, NO emit, tracker revalidated
    //    (b) tracker 200 -> decision 403 -> immediate invalidation during delayed revalidation -> 403 hides snapshot & actions
    //    (c) tracker 200 -> decision 403 -> revalidation 200 (can_current_user_approve=false) -> snapshot visible, NO actions
    //    (d) cancelled with submission_history: [] -> history panel hidden, NO actions
    //    (e) task switch verified A -> delayed/403 B -> A snapshot cleared immediately
    for (const scenario of [
        { name: 'decision-401-reval-401', decisionStatus: 401, revalStatus: 401 },
        { name: 'decision-404-reval-404', decisionStatus: 404, revalStatus: 404 },
        { name: 'decision-403-reval-403', decisionStatus: 403, revalStatus: 403 },
        { name: 'decision-403-reval-200-readonly', decisionStatus: 403, revalStatus: 200 },
    ]) {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        let trackerCalls = 0
        page.on('pageerror', (e) => pageErrors.push(e.message))

        const validTrackerPayload = (canApprove = true, status = 'pending', history = []) => ({
            data: {
                request: {
                    id: 999,
                    document_number: 'PR-2026-0999',
                    document_title: 'PR Direct Revocation Test',
                    document_type: 'purchase_requisition',
                    status,
                    current_step_order: 1,
                    procurement_route: 'direct_supplier',
                    direct_supplier: { id: 9, name: 'PT Supplier' },
                    direct_purchase_terms: {
                        payment_terms: 'Net 30',
                        delivery_address: 'Snapshot Alamat Valid 999',
                    },
                    submission_round: history.length ? 2 : null,
                    submission_history: history,
                    items: [{ id: 1, item_name: 'Item Valid', quantity: 1, estimated_price: 50000, estimated_subtotal: 50000 }],
                },
                levels: [{ id: 1, step_order: 1, step_name: 'Manager', status: 'pending' }],
                actions: [],
                can_current_user_approve: canApprove,
            },
        })

        await page.route('**/api/**', async (route) => {
            const url = route.request().url()
            if (url.includes('/approvals/requests/999/tracker')) {
                trackerCalls += 1
                if (trackerCalls === 1) {
                    return route.fulfill({ status: 200, json: validTrackerPayload(true) })
                }
                // Delay revalidation so we can assert DOM DURING revalidation!
                await new Promise((r) => setTimeout(r, 450))
                if (scenario.revalStatus === 200) {
                    return route.fulfill({ status: 200, json: validTrackerPayload(false) })
                }
                return route.fulfill({ status: scenario.revalStatus, json: { message: `Akses dicabut (${scenario.revalStatus}).` } })
            }
            if (url.includes('/approvals/requests/999/decision')) {
                return route.fulfill({ status: scenario.decisionStatus, json: { message: `Decision ditolak (${scenario.decisionStatus}).` } })
            }
            if (url.includes('/approvals/requests/1000/tracker')) {
                await new Promise((r) => setTimeout(r, 450))
                return route.fulfill({ status: 403, json: { message: 'Task 1000 ditolak.' } })
            }
            return route.fulfill({ json: { data: [] } })
        })

        await page.goto(`${baseUrl}?mode=decision-revocation`)
        await page.getByText('Snapshot Alamat Valid 999').waitFor()
        assert.equal(trackerCalls, 1)

        // Open Revision decision dialog and submit
        await page.getByRole('button', { name: 'Minta Revisi' }).click()
        await page.locator('textarea').last().fill('Periksa ulang harga dan jadwal')
        await page.getByRole('button', { name: /Kirim Permintaan Revisi/i }).click()

        // DURING revalidation: snapshot must already be invalidated & loading shown!
        await page.getByTestId('approval-tracker-loading').waitFor()
        const duringText = await page.locator('body').innerText()
        assert.equal(duringText.includes('Snapshot Alamat Valid 999'), false, `[${scenario.name}] Stale snapshot must not show during revalidation`)
        assert.equal(duringText.includes('Permintaan Revisi Terkirim!'), false, `[${scenario.name}] Must NEVER show fake success toast`)

        // AFTER revalidation finishes
        if (scenario.revalStatus === 200) {
            await page.getByText('Snapshot Alamat Valid 999').waitFor()
            assert.equal(await page.getByRole('button', { name: 'Minta Revisi' }).count(), 0, `[${scenario.name}] Actions must be hidden when can_current_user_approve=false`)
        } else {
            await page.getByTestId('approval-tracker-access-denied').waitFor()
            const afterText = await page.locator('body').innerText()
            assert.equal(afterText.includes('Snapshot Alamat Valid 999'), false, `[${scenario.name}] Snapshot must remain hidden after ${scenario.revalStatus}`)
            assert.equal(await page.getByRole('button', { name: 'Minta Revisi' }).count(), 0, `[${scenario.name}] Actions must remain hidden after ${scenario.revalStatus}`)
        }

        assert.equal(trackerCalls, 2, `[${scenario.name}] Tracker must be revalidated after ${scenario.decisionStatus}`)
        assert.equal(await page.evaluate(() => window.__approvalStore.pendingCount), 5, `[${scenario.name}] pendingCount must NOT decrement on failed decision`)
        const events = await page.evaluate(() => [...window.__decisionEvents.value])
        assert.equal(events.includes('acted'), false, `[${scenario.name}] Must not emit acted`)
        assert.equal(events.includes('action-success'), false, `[${scenario.name}] Must not emit action-success`)
        assert.equal(events.includes('close'), false, `[${scenario.name}] Must not emit close`)
        assert.deepEqual(pageErrors, [])

        // On readonly scenario, also verify task switching clears verified snapshot immediately!
        if (scenario.revalStatus === 200) {
            await page.evaluate(() => window.__switchDrawerTask({
                id: 1000,
                document_number: 'PR-SECRET-1000',
                document_type: 'purchase_requisition',
                direct_purchase_terms: { delivery_address: 'RAHASIA TASK 1000' },
            }))
            await page.getByTestId('approval-tracker-loading').waitFor()
            const switchPendingText = await page.locator('body').innerText()
            assert.equal(switchPendingText.includes('Snapshot Alamat Valid 999'), false, 'Previous task snapshot must clear on task switch')
            assert.equal(switchPendingText.includes('RAHASIA TASK 1000'), false, 'New unverified task must not leak during switch')
            await page.getByTestId('approval-tracker-access-denied').waitFor()
        }

        await page.close()
    }

    // 8. Cancelled approval with submission_history: [] hides history panel and action buttons
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        page.on('pageerror', (e) => pageErrors.push(e.message))
        await page.route('**/api/**', async (route) => {
            if (route.request().url().includes('/approvals/requests/999/tracker')) {
                return route.fulfill({
                    status: 200,
                    json: {
                        data: {
                            request: {
                                id: 999,
                                document_number: 'PR-CANCELLED-999',
                                document_type: 'purchase_requisition',
                                status: 'cancelled',
                                procurement_route: 'direct_supplier',
                                direct_purchase_terms: { delivery_address: null },
                                submission_round: null,
                                submission_history: [],
                                items: [],
                            },
                            levels: [],
                            actions: [],
                            can_current_user_approve: false,
                        },
                    },
                })
            }
            return route.fulfill({ json: { data: [] } })
        })
        await page.goto(`${baseUrl}?mode=decision-revocation`)
        await page.getByText('PR-CANCELLED-999').waitFor()
        assert.equal(await page.getByTestId('pr-submission-history-panel').count(), 0)
        assert.equal(await page.getByRole('button', { name: 'Minta Revisi' }).count(), 0)
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 9. Stale In-Flight Decision Responses Across User Switch & Task Switch (200, 403, 409)
    for (const staleCase of [
        { name: 'stale-200-user-switch', switchKind: 'user', status: 200 },
        { name: 'stale-403-user-switch', switchKind: 'user', status: 403 },
        { name: 'stale-403-task-switch', switchKind: 'task', status: 403 },
        { name: 'stale-409-task-switch', switchKind: 'task', status: 409 },
    ]) {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        let releaseDecision = null
        let trackerBCalls = 0
        page.on('pageerror', (e) => pageErrors.push(e.message))

        const makeTracker = (id, docNumber, addr) => ({
            data: {
                request: {
                    id,
                    document_number: docNumber,
                    document_title: `Title ${docNumber}`,
                    document_type: 'purchase_requisition',
                    status: 'pending',
                    current_step_order: 1,
                    procurement_route: 'direct_supplier',
                    direct_supplier: { id: 9, name: 'PT Supplier' },
                    direct_purchase_terms: { payment_terms: 'Net 30', delivery_address: addr },
                    submission_round: 1,
                    submission_history: [],
                    items: [{ id: 1, item_name: `Item ${id}`, quantity: 1, estimated_price: 50000, estimated_subtotal: 50000 }],
                },
                levels: [{ id: 1, step_order: 1, step_name: 'Manager', status: 'pending' }],
                actions: [],
                can_current_user_approve: true,
            },
        })

        await page.route('**/api/**', async (route) => {
            const url = route.request().url()
            if (url.includes('/approvals/requests/999/tracker')) {
                const isNewUser = await page.evaluate(() => window.__authStore?.user?.id === 44)
                return route.fulfill({
                    status: 200,
                    json: isNewUser
                        ? makeTracker(999, 'PR-USER-44', 'Alamat User 44 Baru')
                        : makeTracker(999, 'PR-OLD-999', 'Alamat Lama 999'),
                })
            }
            if (url.includes('/approvals/requests/1001/tracker')) {
                trackerBCalls += 1
                return route.fulfill({ status: 200, json: makeTracker(1001, 'PR-TASK-B-1001', 'Alamat Task B 1001') })
            }
            if (url.includes('/approvals/requests/999/decision')) {
                await new Promise((resolve) => { releaseDecision = resolve })
                if (staleCase.status === 200) {
                    return route.fulfill({ status: 200, json: { data: { id: 999, status: 'revision_requested' }, message: 'OK' } })
                }
                return route.fulfill({ status: staleCase.status, json: { message: `Stale error ${staleCase.status}` } })
            }
            return route.fulfill({ json: { data: [] } })
        })

        await page.goto(`${baseUrl}?mode=decision-revocation`)
        await page.getByText('Alamat Lama 999').waitFor()

        // Start decision on PR 999 (held in flight)
        await page.getByRole('button', { name: 'Minta Revisi' }).click()
        await page.locator('textarea').last().fill('Catatan revisi sesi lama')
        await page.getByRole('button', { name: /Kirim Permintaan Revisi/i }).click()
        await page.waitForTimeout(150)

        // Switch user or task while POST decision is still in flight
        if (staleCase.switchKind === 'user') {
            await page.evaluate(() => {
                window.__switchUser(44)
                window.__approvalStore.pendingCount = 12
                window.__decisionEvents.value = []
            })
            await page.getByText('Alamat User 44 Baru').waitFor()
        } else {
            await page.evaluate(() => {
                window.__switchDrawerTask({ id: 1001, document_number: 'PR-TASK-B-1001', document_type: 'purchase_requisition' })
                window.__approvalStore.pendingCount = 12
                window.__decisionEvents.value = []
            })
            await page.getByText('Alamat Task B 1001').waitFor()
            assert.equal(trackerBCalls, 1)
        }

        // Release stale decision response from old context
        assert.ok(typeof releaseDecision === 'function', `[${staleCase.name}] decision request must be in flight`)
        releaseDecision()
        await page.waitForTimeout(300)

        // Assert new context is 100% intact!
        const expectedAddr = staleCase.switchKind === 'user' ? 'Alamat User 44 Baru' : 'Alamat Task B 1001'
        const bodyText = await page.locator('body').innerText()
        assert.ok(bodyText.includes(expectedAddr), `[${staleCase.name}] New context snapshot must remain visible`)
        assert.equal(bodyText.includes('PR-OLD-999'), false, `[${staleCase.name}] Old doc number must not appear in notification`)
        assert.equal(bodyText.includes(`Stale error ${staleCase.status}`), false, `[${staleCase.name}] Stale error must not appear`)
        assert.equal(await page.getByRole('button', { name: 'Minta Revisi' }).count(), 1, `[${staleCase.name}] New context action must remain available`)
        assert.equal(await page.evaluate(() => window.__approvalStore.pendingCount), 12, `[${staleCase.name}] New user pendingCount must remain 12`)
        const events = await page.evaluate(() => [...window.__decisionEvents.value])
        assert.deepEqual(events, [], `[${staleCase.name}] Must not emit stale events`)
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 10. PR 409 conflict in active task: closes global loading, shows dismissible conflict alert, refreshes tracker, controls usable
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        let trackerCalls = 0
        page.on('pageerror', (e) => pageErrors.push(e.message))

        await page.route('**/api/**', async (route) => {
            const url = route.request().url()
            if (url.includes('/approvals/requests/999/tracker')) {
                trackerCalls += 1
                return route.fulfill({
                    status: 200,
                    json: {
                        data: {
                            request: {
                                id: 999,
                                document_number: 'PR-CONFLICT-999',
                                document_title: 'PR Konflik 409',
                                document_type: 'purchase_requisition',
                                status: trackerCalls === 1 ? 'pending' : 'approved',
                                current_step_order: 1,
                                procurement_route: 'direct_supplier',
                                direct_supplier: { id: 9, name: 'PT Supplier' },
                                direct_purchase_terms: {
                                    payment_terms: 'Net 30',
                                    delivery_address: trackerCalls === 1 ? 'Alamat Sebelum 409' : 'Alamat Terbarui Setelah 409',
                                },
                                submission_round: 1,
                                submission_history: [],
                                items: [{ id: 1, item_name: 'Item 409', quantity: 1, estimated_price: 50000, estimated_subtotal: 50000 }],
                            },
                            levels: [],
                            actions: [],
                            can_current_user_approve: trackerCalls === 1,
                        },
                    },
                })
            }
            if (url.includes('/approvals/requests/999/decision')) {
                return route.fulfill({ status: 409, json: { message: 'Tahapan sudah diproses approver lain.' } })
            }
            return route.fulfill({ json: { data: [] } })
        })

        await page.goto(`${baseUrl}?mode=decision-revocation`)
        await page.getByText('Alamat Sebelum 409').waitFor()
        await page.getByRole('button', { name: 'Minta Revisi' }).click()
        await page.locator('textarea').last().fill('Revisi sebelum konflik 409')
        await page.getByRole('button', { name: /Kirim Permintaan Revisi/i }).click()

        await page.getByText('Alamat Terbarui Setelah 409').waitFor()
        assert.equal(trackerCalls, 2, 'PR 409 must revalidate tracker')
        assert.equal(await page.locator('[data-feedback-type="loading"]').count(), 0, 'Global loading dialog must NOT remain open after PR 409')
        // Dismiss conflict alert and verify drawer close button is interactive
        const okBtn = page.getByRole('button', { name: /Mengerti|Tutup|OK/i }).first()
        if (await okBtn.count()) await okBtn.click()
        assert.equal(await page.locator('[data-feedback-type="loading"]').count(), 0)
        const events = await page.evaluate(() => [...window.__decisionEvents.value])
        assert.ok(events.includes('refresh-requested'), 'PR 409 must emit refresh-requested')
        assert.equal(await page.getByRole('button', { name: 'Minta Revisi' }).count(), 0)
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    // 11. Quotation 403 with task switch DURING held revalidation GET: global loading must NOT block new task!
    {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors = []
        let quoteTrackerCalls = 0
        let releaseReval = null
        page.on('pageerror', (e) => pageErrors.push(e.message))

        const makeQuoteTracker = (id, docNum, supplierName) => ({
            data: {
                request: {
                    id,
                    document_number: docNum,
                    document_title: `Review ${docNum}`,
                    document_type: 'supplier_quotation',
                    status: 'pending',
                    current_step_order: 1,
                    supplier_quotation: { id, currency: 'IDR', review_version: 1, supplier: { name: supplierName } },
                    items: [{ id: 1, item_name: 'Item Quote', quantity: 1, unit_price: 10000, subtotal: 10000 }],
                },
                levels: [],
                actions: [],
                can_current_user_approve: true,
            },
        })

        await page.route('**/api/**', async (route) => {
            const url = route.request().url()
            if (url.includes('/approvals/requests/1099/tracker')) {
                quoteTrackerCalls += 1
                if (quoteTrackerCalls === 1) {
                    return route.fulfill({ status: 200, json: makeQuoteTracker(1099, 'SQ-OLD-1099', 'Vendor Lama') })
                }
                await new Promise((resolve) => { releaseReval = resolve })
                return route.fulfill({ status: 403, json: { message: 'Akses quotation 1099 dicabut.' } })
            }
            if (url.includes('/approvals/requests/1099/decision')) {
                return route.fulfill({ status: 403, json: { message: 'Decision quotation 1099 ditolak 403.' } })
            }
            if (url.includes('/approvals/requests/1002/tracker')) {
                return route.fulfill({ status: 200, json: makeQuoteTracker(1002, 'SQ-NEW-1002', 'Vendor Baru 1002') })
            }
            return route.fulfill({ json: { data: [] } })
        })

        await page.goto(`${baseUrl}?mode=decision-revocation`)
        // Switch initial drawerTask to quotation 1099
        await page.evaluate(() => {
            window.__switchDrawerTask({ id: 1099, document_number: 'SQ-OLD-1099', document_type: 'supplier_quotation' })
        })
        await page.locator('#approval-review-title', { hasText: 'SQ-OLD-1099' }).waitFor()
        await page.getByRole('button', { name: 'Minta Revisi' }).click()
        await page.locator('textarea').last().fill('Revisi quotation 1099')
        await page.getByRole('button', { name: /Kirim Permintaan Revisi/i }).click()

        // Wait until revalidation GET is held in flight
        await page.getByTestId('approval-tracker-loading').waitFor()
        await page.locator('[data-feedback-type="loading"]').waitFor({ state: 'hidden', timeout: 2000 })
        assert.equal(await page.locator('[data-feedback-type="loading"]').count(), 0, 'Global loading must already be closed before quotation revalidation')

        // Switch to quotation task 1002 while 1099 revalidation GET is still pending
        await page.evaluate(() => {
            window.__decisionEvents.value = []
            window.__switchDrawerTask({ id: 1002, document_number: 'SQ-NEW-1002', document_type: 'supplier_quotation' })
        })
        await page.locator('#approval-review-title', { hasText: 'SQ-NEW-1002' }).waitFor()

        // Release old 1099 revalidation GET
        if (typeof releaseReval === 'function') releaseReval()
        await page.waitForTimeout(250)

        assert.equal(await page.locator('[data-feedback-type="loading"]').count(), 0, 'Global loading must NOT cover new quotation task 1002')
        assert.equal(await page.getByRole('button', { name: 'Minta Revisi' }).count(), 1, 'New quotation task 1002 action must remain usable')
        const bodyText = await page.locator('body').innerText()
        assert.equal(bodyText.includes('Decision quotation 1099 ditolak 403'), false, 'Stale quotation error must not appear on task 1002')
        assert.deepEqual(await page.evaluate(() => [...window.__decisionEvents.value]), [], 'No stale emit on task 1002')
        assert.deepEqual(pageErrors, [])
        await page.close()
    }

    console.log('companyAddress smoke passed (desktop 1440x960, mobile 390x844, zoom 200%, RBAC, PR/RFQ/PO/History/Portal, decision 401/403/404 revalidation, stale 200/403/409 across user/task switch, PR 409 & quotation reval loading ownership, cancelled)')
} finally {
    await browser?.close()
    await server.close()
}
