import { createServer } from 'vite'
import assert from 'node:assert/strict'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const harness = `
import { createApp, h, ref } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import PurchaseRequisitionCreateView from '/src/views/purchasing/PurchaseRequisitionCreateView.vue'
import PRDetailSummary from '/src/components/purchasing/detail/PRDetailSummary.vue'
import PurchaseRequisitionDetailModal from '/src/components/purchasing/PurchaseRequisitionDetailModal.vue'
import ApprovalReviewSummary from '/src/components/approval/ApprovalReviewSummary.vue'
import PurchaseRequisitionSubmitModal from '/src/components/purchasing/PurchaseRequisitionSubmitModal.vue'
import GlobalAlertDialog from '/src/components/ui/GlobalAlertDialog.vue'
import { useAuthStore } from '/src/stores/auth.js'
import api from '/src/services/api.js'
import '/src/style.css'

api.defaults.baseURL = location.origin

const params = new URLSearchParams(location.search)
const mode = params.get('mode') || 'form'
const initialPath = params.get('path') || '/user/purchasing/requisitions/create'

const pinia = createPinia()
const DummyList = { render: () => h('div', { 'data-testid': 'pr-list' }, 'PR List') }
const DummyPoDetail = { render: () => h('div', { 'data-testid': 'po-detail' }, 'PO Detail') }

const SummaryHarness = {
    setup() {
        const detailItem = ref({
            id: 77,
            pr_number: 'PR-2026-077',
            status: 'pending_approval',
            procurement_route: 'direct_supplier',
            currency: 'IDR',
            total_estimated_amount: 165000,
            request_date: '2026-12-15',
            required_date: '2026-12-22',
            purpose: 'Repeat order dengan PDF penawaran',
            direct_supplier: { id: 42, name: 'PT Sumber Makmur' },
            direct_purchase_terms: {
                payment_terms: 'Net 30',
                delivery_address: 'Gudang Bekasi',
                reference: 'QUO-2026-88',
            },
            reference_source: {
                type: 'supplier_quotation',
                note: 'QUO-2026-88',
                purchase_order: null,
                quotation_file: {
                    name: 'penawaran-panjang-pt-sumber-makmur-desember-2026.pdf',
                    size: 245760,
                    download_path: '/api/v1/purchase-requisitions/77/reference-quotation',
                },
            },
            items: [{ quantity: 3, estimated_price: 55000 }],
        })
        const approvalDoc = ref({
            id: 901,
            approvable_id: 77,
            procurement_route: 'direct_supplier',
            purpose: 'Repeat order approval snapshot',
            total_amount: 165000,
            request_date: '2026-12-15',
            direct_supplier: { id: 42, name: 'PT Sumber Makmur' },
            direct_purchase_terms: {
                payment_terms: 'Net 30',
                delivery_address: 'Gudang Bekasi',
                reference: 'PO-2026-012',
            },
            reference_source: {
                type: 'purchase_order',
                note: 'Harga kontrak lama',
                purchase_order: { id: 112, number: 'PO-2026-012', can_open: true },
                quotation_file: null,
            },
        })
        const detailModalOpen = ref(false)
        const submitModalOpen = ref(false)
        const submitItem = ref({
            id: 77,
            pr_number: 'PR-2026-077',
            status: 'draft',
            can_be_edited: true,
            company_id: 7,
            approval_configuration_id: 1,
        })
        window.__summary = { detailItem, detailModalOpen, approvalDoc, submitModalOpen, submitItem }
        return () => h('main', { class: 'mx-auto max-w-4xl space-y-6 p-4' }, [
            h('section', { 'data-testid': 'detail-section' }, [h(PRDetailSummary, { item: detailItem.value })]),
            h('section', { 'data-testid': 'approval-section' }, [
                h(ApprovalReviewSummary, { document: approvalDoc.value, currency: 'IDR', formatDate: d => d || '-' }),
            ]),
            h(PurchaseRequisitionDetailModal, {
                modelValue: detailModalOpen.value,
                'onUpdate:modelValue': v => { detailModalOpen.value = v },
                item: detailItem.value,
            }),
            h(PurchaseRequisitionSubmitModal, {
                modelValue: submitModalOpen.value,
                'onUpdate:modelValue': v => { submitModalOpen.value = v },
                item: submitItem.value,
            }),
            h(GlobalAlertDialog),
        ])
    },
}

const router = createRouter({
    history: createMemoryHistory(),
    routes: [
        { path: '/user/dashboard', name: 'user.dashboard', component: DummyList },
        { path: '/user/purchasing', name: 'user.purchasing', component: DummyList },
        { path: '/user/purchasing/requisitions', name: 'user.purchasing.requisitions', component: DummyList },
        { path: '/user/purchasing/requisitions/create', name: 'user.purchasing.requisitions.create', component: PurchaseRequisitionCreateView },
        { path: '/user/purchasing/requisitions/:id/edit', name: 'user.purchasing.requisitions.edit', component: PurchaseRequisitionCreateView },
        { path: '/user/purchasing/orders/:id', name: 'user.purchasing.orders.detail', component: DummyPoDetail },
        { path: '/__summary', name: 'summary.harness', component: SummaryHarness },
    ],
})

const app = createApp({
    render: () => h('div', [h(RouterView), h(GlobalAlertDialog)]),
})
app.use(pinia)
app.use(router)

const authStore = useAuthStore(pinia)
authStore.user = {
    id: 10,
    name: 'Budi Buyer',
    email: 'budi@example.com',
    account_type: 'employee',
    is_internal_employee: true,
    employee: { id: 5, status: 'active', is_active: true },
    permissions: ['rfq.read', 'purchase_requisition.create', 'purchase_requisition.update'],
    all_permissions: ['rfq.read', 'purchase_requisition.create', 'purchase_requisition.update'],
}
authStore.profile = {
    id: 5,
    name: 'Budi Buyer',
    status: 'active',
    is_active: true,
    company_id: 7,
    division_id: 3,
    company: { id: 7, name: 'PT Nusantara' },
    division: { id: 3, name: 'Operasional' },
    position: { name: 'Staff Purchasing' },
}
window.__authStore = authStore
window.__router = router

const startPath = mode === 'summary' ? '/__summary' : initialPath
router.push(startPath).then(() => router.isReady()).then(() => app.mount('#app'))
`

const server = await createServer({
    server: { host: '127.0.0.1', port: 0 },
    plugins: [{
        name: 'pr-reference-source-phase-3-smoke',
        resolveId: id => id === 'virtual:pr-ref-src' ? '\0pr-ref-src' : null,
        load: id => id === '\0pr-ref-src' ? harness : null,
        configureServer(vite) {
            vite.middlewares.use('/__pr-ref-src', async (_req, res) => {
                res.setHeader('Content-Type', 'text/html')
                res.end(await vite.transformIndexHtml(
                    '/__pr-ref-src',
                    '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div><script type="module" src="/@id/virtual:pr-ref-src"></script>'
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

    for (const viewport of [{ width: 1440, height: 960 }, { width: 390, height: 844 }]) {
        // =====================================================================
        // A. Form workflows: Multipart create/update, 413/422 retry, JSON delete,
        //    unchanged omit, clear to null, confirmation cancel/confirm, draft vs submit
        // =====================================================================
        const page = await browser.newPage({ viewport })
        const pageErrors = []
        const requests = []
        let nextPostStatus = 201
        let draft77 = {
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
                payment_terms: 'Net 30',
                delivery_address: 'Gudang Bekasi',
                reference: 'QUO-SAVED-01',
            },
            reference_source: {
                type: 'supplier_quotation',
                note: 'QUO-SAVED-01',
                purchase_order: null,
                quotation_file: {
                    name: 'penawaran-tersimpan.pdf',
                    size: 123456,
                    download_path: '/api/v1/purchase-requisitions/77/reference-quotation',
                },
            },
            request_date: '2026-12-15',
            required_date: '2026-12-22',
            purpose: 'Edit PR dengan PDF tersimpan',
            currency: 'IDR',
            exchange_rate: 1,
            items: [{ item_id: 50, item_name: 'Kertas A4', unit_id: 1, quantity: 3, estimated_price: 55000 }],
        }

        page.on('pageerror', err => pageErrors.push(err.message))

        await page.route('**/api/**', async route => {
            const req = route.request()
            const url = new URL(req.url())
            const method = req.method()

            if (url.pathname === '/api/v1/purchase-requisition-quotation-uploads/capabilities') {
                return route.fulfill({ json: { data: { transport: 'multipart', max_bytes: 10485760 } } })
            }
            if (url.pathname === '/api/v1/companies') return route.fulfill({ json: { data: [{ id: 7, name: 'PT Nusantara' }] } })
            if (url.pathname === '/api/v1/divisions') return route.fulfill({ json: { data: [{ id: 3, name: 'Operasional', company_id: 7 }] } })
            if (url.pathname === '/api/v1/currencies') return route.fulfill({ json: { data: [{ code: 'IDR', name: 'Rupiah', is_base: true, exchange_rate: 1 }] } })
            if (url.pathname === '/api/v1/items' || url.pathname === '/api/v1/item/search') {
                return route.fulfill({ json: { data: [{ id: 50, code: 'ITM-01', name: 'Kertas A4', unit_id: 1, unit: { id: 1, name: 'Rim' } }] } })
            }
            if (url.pathname === '/api/v1/units' || url.pathname === '/api/v1/unit/search') {
                return route.fulfill({ json: { data: [{ id: 1, name: 'Rim', code: 'RIM' }] } })
            }
            if (url.pathname.includes('approval') || url.pathname.includes('accounting')) return route.fulfill({ json: { data: [] } })
            if (url.pathname === '/api/v1/suppliers') {
                return route.fulfill({
                    json: { data: [{ id: 42, company_id: 7, name: 'PT Sumber Makmur', is_active: true }], meta: { current_page: 1, last_page: 1 } },
                })
            }
            if (url.pathname === '/api/v1/purchase-orders') {
                return route.fulfill({
                    json: {
                        data: [{ id: 112, po_number: 'PO-2026-012', po_date: '2026-11-20', status: 'issued', status_label: 'Diterbitkan', company_id: 7, supplier_id: 42 }],
                        meta: { current_page: 1, last_page: 1 },
                    },
                })
            }
            if (url.pathname === '/api/v1/purchase-requisitions' && method === 'POST') {
                const headers = req.headers()
                const contentType = headers['content-type'] || ''
                const rawBody = req.postData() || ''
                requests.push({ method, path: url.pathname, contentType, rawBody, json: contentType.includes('application/json') ? req.postDataJSON() : null })

                if (nextPostStatus === 413) {
                    nextPostStatus = 422
                    return route.fulfill({ status: 413, json: { message: 'Payload Too Large' } })
                }
                if (nextPostStatus === 422) {
                    nextPostStatus = 201
                    return route.fulfill({ status: 422, json: { message: 'Validasi PDF gagal.', errors: { quotation_pdf: ['Isi file PDF tidak valid.'] } } })
                }
                return route.fulfill({ status: 201, json: { data: { id: 77, pr_number: 'PR-2026-077' } } })
            }
            if (url.pathname === '/api/v1/purchase-requisitions/77' && method === 'GET') {
                return route.fulfill({ json: { data: draft77 } })
            }
            if (url.pathname === '/api/v1/purchase-requisitions/77' && (method === 'PUT' || method === 'POST')) {
                const headers = req.headers()
                const contentType = headers['content-type'] || ''
                const rawBody = req.postData() || ''
                requests.push({ method, path: url.pathname, contentType, rawBody, json: contentType.includes('application/json') ? req.postDataJSON() : null })
                return route.fulfill({ status: 200, json: { data: { id: 77, pr_number: 'PR-2026-077' } } })
            }
            return route.fulfill({ json: { data: [] } })
        })

        // Helper: activate visible "Pilih file PDF" / "Ganti PDF" via real click or Enter and supply file via filechooser
        const pickPdfViaButton = async (buttonName, filePayload, viaEnter = false) => {
            const btn = page.getByRole('button', { name: buttonName })
            await btn.waitFor()
            const chooserPromise = page.waitForEvent('filechooser')
            if (viaEnter) {
                await btn.focus()
                await page.keyboard.press('Enter')
            } else {
                await btn.click()
            }
            const chooser = await chooserPromise
            await chooser.setFiles(filePayload)
        }

        // --- 1. Create PR with PDF: client-side reject non-PDF & >10MiB, accept valid PDF via visible buttons (click & Enter), survive steps, 413 -> 422 -> 201 ---
        await page.goto(`${baseUrl}/__pr-ref-src?mode=form&path=/user/purchasing/requisitions/create`)
        await page.getByRole('radio', { name: /Supplier sudah ditentukan/ }).waitFor()
        // Standard route has 0 reference source controls
        assert.equal(await page.getByText('Referensi pembelian (opsional)').count(), 0)

        await page.getByRole('radio', { name: /Supplier sudah ditentukan/ }).check()
        await page.getByRole('combobox', { name: 'Pilih supplier tujuan' }).click()
        await page.getByRole('button', { name: 'PT Sumber Makmur', exact: true }).click()
        // Regression [Low]: Selected supplier name inside "Supplier tujuan" trigger must be >= 16px
        const supplierFontSize = await page.getByRole('combobox', { name: 'Pilih supplier tujuan' }).evaluate(el => parseFloat(getComputedStyle(el).fontSize))
        assert.equal(supplierFontSize >= 16, true, `Expected supplier trigger font-size >= 16px, got ${supplierFontSize}`)

        const pdfRadio = page.getByRole('radio', { name: /Unggah penawaran PDF/ })
        await pdfRadio.check()

        // Regression [Low]: Tab from "Unggah penawaran PDF" radio must skip hidden sr-only input and land on visible "Pilih file PDF" button
        await pdfRadio.focus()
        await page.keyboard.press('Tab')
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'pr-quotation-pdf-trigger')
        assert.equal(await page.evaluate(() => document.activeElement.getBoundingClientRect().width > 20), true)

        // Regression [High + Medium]: Activate "Pilih file PDF" via Enter (filechooser) with long unbroken filename (134 chars) -> 0 overflow on 390px & 720px
        const longPdfName = `penawaran-${'a'.repeat(120)}.pdf`
        await pickPdfViaButton('Pilih file PDF', { name: longPdfName, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') }, true)
        await page.getByText(longPdfName).first().waitFor()
        assert.equal(requests.length, 0)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
        if (viewport.width === 1440) {
            await page.setViewportSize({ width: 720, height: 480 })
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
            await page.setViewportSize(viewport)
        }
        await page.getByRole('button', { name: 'Hapus PDF' }).click()
        // Re-select via click after delete: reject non-PDF, reject > 10 MiB, then pick & replace via Enter on "Ganti PDF"
        await pickPdfViaButton('Pilih file PDF', { name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from('PNGDATA') }, false)
        await page.getByText(/harus berupa file PDF/i).waitFor()

        await pickPdfViaButton('Pilih file PDF', { name: 'oversize.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(10 * 1024 * 1024 + 1, 0x25) }, false)
        await page.getByRole('alert').filter({ hasText: /maksimal 10 MB/i }).waitFor()

        await pickPdfViaButton('Pilih file PDF', { name: 'penawaran-awal.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') }, false)
        await page.getByText('penawaran-awal.pdf').first().waitFor()
        await pickPdfViaButton('Ganti PDF', { name: 'penawaran-baru.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF') }, true)
        await page.getByText('penawaran-baru.pdf').first().waitFor()
        assert.equal(requests.length, 0)
        await page.locator('#pr-reference-note').fill('QUO-2026-NEW')
        await page.getByLabel('Ketentuan pembayaran').fill('Net 30')
        await page.getByLabel('Alamat pengiriman barang').fill('Gudang Cikarang')
        await page.locator('#input-purpose').fill('PR repeat order dengan PDF')

        // Confirmation guard on BOTH radio groups -> Cancel restores checked state & preserves PDF/note with 0 save requests!
        await page.getByRole('radio', { name: /Lanjut tanpa referensi/ }).click()
        await page.getByRole('button', { name: 'Batal' }).click()
        assert.equal(await page.getByRole('radio', { name: /Unggah penawaran PDF/ }).isChecked(), true)
        assert.equal(await page.getByRole('radio', { name: /Lanjut tanpa referensi/ }).isChecked(), false)
        await page.getByText('penawaran-baru.pdf').first().waitFor()
        assert.equal(await page.locator('#pr-reference-note').inputValue(), 'QUO-2026-NEW')

        await page.getByRole('radio', { name: /Cari supplier melalui pengadaan/ }).click()
        await page.getByRole('button', { name: 'Batal' }).click()
        assert.equal(await page.getByRole('radio', { name: /Supplier sudah ditentukan/ }).isChecked(), true)
        assert.equal(await page.getByRole('radio', { name: /Cari supplier melalui pengadaan/ }).isChecked(), false)
        await page.getByText('penawaran-baru.pdf').first().waitFor()
        assert.equal(requests.length, 0)

        // Responsive check with filled form (normal + 200% zoom check on desktop)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
        if (viewport.width === 1440) {
            await page.setViewportSize({ width: 720, height: 480 })
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
            await page.setViewportSize(viewport)
        }

        // Move to Step 2, fill item, move to Step 3, verify local PDF survives and shows in review
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByText('Ketik kode atau nama barang katalog...').click()
        await page.getByText('Kertas A4').first().click()
        await page.locator('input[type="number"]').first().fill('3')
        await page.locator('#item-price-0').fill('55000')
        await page.locator('#item-price-0').blur()
        await page.getByRole('button', { name: /Lanjut ke Review/i }).click()
        await page.getByText('penawaran-baru.pdf').first().waitFor()
        await page.getByText('QUO-2026-NEW').waitFor()

        // Back to Step 1 -> local PDF still attached!
        await page.getByRole('button', { name: 'Ubah Data' }).click()
        await page.getByText('penawaran-baru.pdf').first().waitFor()
        await page.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await page.getByRole('button', { name: /Lanjut ke Review/i }).click()

        // Trigger 413 -> returns to Step 1, keeps local PDF & note, focuses VISIBLE #pr-quotation-pdf-trigger (NOT sr-only)
        nextPostStatus = 413
        await page.getByRole('button', { name: /Simpan Draft/i }).click()
        await page.getByRole('button', { name: 'Mengerti' }).click()
        await page.getByText(/melebihi batas/i).first().waitFor()
        await page.waitForFunction(() => document.activeElement?.id === 'pr-quotation-pdf-trigger', null, { timeout: 2000 })
        assert.equal(await page.evaluate(() => document.activeElement.getBoundingClientRect().width > 20), true)
        await page.getByText('penawaran-baru.pdf').first().waitFor()
        assert.equal(await page.locator('#pr-reference-note').inputValue(), 'QUO-2026-NEW')

        // Retry -> triggers 422 -> focuses VISIBLE #pr-quotation-pdf-trigger & keeps local PDF & note
        await page.getByRole('button', { name: /Simpan Draft/i }).click()
        await page.getByRole('button', { name: 'Mengerti' }).click()
        await page.getByText('Isi file PDF tidak valid.').waitFor()
        await page.waitForFunction(() => document.activeElement?.id === 'pr-quotation-pdf-trigger', null, { timeout: 2000 })
        assert.equal(await page.evaluate(() => document.activeElement.getBoundingClientRect().width > 20), true)
        await page.getByText('penawaran-baru.pdf').first().waitFor()

        // Retry -> succeeds 201 with multipart/form-data; boundary=...
        await page.getByRole('button', { name: /Simpan Draft/i }).click()
        await page.getByTestId('pr-list').waitFor()
        const createMultipart = requests.at(-1)
        assert.equal(createMultipart.method, 'POST')
        assert.match(createMultipart.contentType, /^multipart\/form-data;\s*boundary=/)
        assert.equal(createMultipart.rawBody.includes('name="payload"'), true)
        assert.equal(createMultipart.rawBody.includes('name="quotation_pdf"'), true)
        assert.equal(createMultipart.rawBody.includes('penawaran-baru.pdf'), true)
        assert.equal(createMultipart.rawBody.includes('name="_method"'), false)

        // --- 2. Edit PR with saved PDF: unchanged omits reference_source ---
        requests.length = 0
        await page.goto(`${baseUrl}/__pr-ref-src?mode=form&path=/user/purchasing/requisitions/77/edit`)
        await page.getByText('penawaran-tersimpan.pdf').first().waitFor()
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()
        assert.equal(requests.length, 1)
        assert.equal(requests[0].method, 'PUT')
        assert.equal('reference_source' in requests[0].json, false)

        // --- 3. Edit PR: verify Buka PDF button >= 44px on saved PDF, then replace PDF via visible "Ganti PDF" click -> multipart POST + _method=PUT, NO remove_quotation_file ---
        requests.length = 0
        await page.goto(`${baseUrl}/__pr-ref-src?mode=form&path=/user/purchasing/requisitions/77/edit`)
        await page.getByText('penawaran-tersimpan.pdf').first().waitFor()
        const openPdfHeight = await page.getByRole('button', { name: /Buka PDF/ }).first().evaluate(el => el.getBoundingClientRect().height)
        assert.equal(openPdfHeight >= 44, true, `Expected Buka PDF button height >= 44px, got ${openPdfHeight}`)
        await pickPdfViaButton('Ganti PDF', {
            name: 'penawaran-pengganti.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from('%PDF-1.4\n%%EOF'),
        }, false)
        await page.getByText('penawaran-pengganti.pdf').first().waitFor()
        assert.equal(requests.length, 0)
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()
        assert.equal(requests.length, 1)
        assert.equal(requests[0].method, 'POST')
        assert.match(requests[0].contentType, /^multipart\/form-data;\s*boundary=/)
        assert.equal(requests[0].rawBody.includes('name="_method"'), true)
        assert.equal(requests[0].rawBody.includes('PUT'), true)
        assert.equal(requests[0].rawBody.includes('penawaran-pengganti.pdf'), true)
        assert.equal(requests[0].rawBody.includes('remove_quotation_file'), false)

        // --- 4. Edit PR: delete saved PDF without upload -> JSON PUT with remove_quotation_file: true ---
        requests.length = 0
        await page.goto(`${baseUrl}/__pr-ref-src?mode=form&path=/user/purchasing/requisitions/77/edit`)
        await page.getByText('penawaran-tersimpan.pdf').first().waitFor()
        await page.getByRole('button', { name: 'Hapus PDF' }).click()
        await page.getByRole('button', { name: 'Pilih file PDF' }).waitFor()
        assert.equal(requests.length, 0)
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()
        assert.equal(requests.length, 1)
        assert.equal(requests[0].method, 'PUT')
        assert.equal(requests[0].json.reference_source.remove_quotation_file, true)

        // --- 4B. Regression: Saved PDF -> Lanjut tanpa referensi (confirm) -> back to Unggah penawaran PDF -> old PDF stays deleted & PUT sends remove_quotation_file: true ---
        requests.length = 0
        await page.goto(`${baseUrl}/__pr-ref-src?mode=form&path=/user/purchasing/requisitions/77/edit`)
        await page.getByText('penawaran-tersimpan.pdf').first().waitFor()
        await page.getByRole('radio', { name: /Lanjut tanpa referensi/ }).click()
        await page.getByRole('button', { name: 'Ya, Ganti' }).click()
        await page.getByRole('radio', { name: /Unggah penawaran PDF/ }).check()
        await page.getByRole('button', { name: 'Pilih file PDF' }).waitFor()
        assert.equal(requests.length, 0)
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()
        assert.equal(requests.length, 1)
        assert.equal(requests[0].method, 'PUT')
        assert.equal(requests[0].json.reference_source.type, 'supplier_quotation')
        assert.equal(requests[0].json.reference_source.remove_quotation_file, true)

        // --- 4C. Regression: Saved PDF -> Hapus PDF -> pick local replacement -> Hapus PDF on local -> old PDF stays deleted & PUT sends remove_quotation_file: true ---
        requests.length = 0
        await page.goto(`${baseUrl}/__pr-ref-src?mode=form&path=/user/purchasing/requisitions/77/edit`)
        await page.getByText('penawaran-tersimpan.pdf').first().waitFor()
        await page.getByRole('button', { name: 'Hapus PDF' }).click()
        await pickPdfViaButton('Pilih file PDF', {
            name: 'sementara.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from('%PDF-1.4\n%%EOF'),
        }, false)
        await page.getByText('sementara.pdf').first().waitFor()
        await page.getByRole('button', { name: 'Hapus PDF' }).click()
        await page.getByRole('button', { name: 'Pilih file PDF' }).waitFor()
        assert.equal(requests.length, 0)
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()
        assert.equal(requests.length, 1)
        assert.equal(requests[0].method, 'PUT')
        assert.equal(requests[0].json.reference_source.remove_quotation_file, true)

        // --- 4D. Direct replace (without deleting first) -> cancel local replacement restores saved PDF ---
        requests.length = 0
        await page.goto(`${baseUrl}/__pr-ref-src?mode=form&path=/user/purchasing/requisitions/77/edit`)
        await page.getByText('penawaran-tersimpan.pdf').first().waitFor()
        await pickPdfViaButton('Ganti PDF', {
            name: 'batal-ganti.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from('%PDF-1.4\n%%EOF'),
        }, true)
        await page.getByText('batal-ganti.pdf').first().waitFor()
        await page.getByRole('button', { name: 'Hapus PDF' }).click()
        await page.getByText('Sudah tersimpan').waitFor()
        await page.getByText('penawaran-tersimpan.pdf').first().waitFor()
        assert.equal(requests.length, 0)

        // --- 4E. Regression [Medium]: Saved PDF -> confirm switch to standard -> back to direct_supplier -> same supplier -> Unggah penawaran PDF -> 0 req before save, 1 PUT with remove_quotation_file: true, reopen stays empty ---
        requests.length = 0
        await page.goto(`${baseUrl}/__pr-ref-src?mode=form&path=/user/purchasing/requisitions/77/edit`)
        await page.getByText('penawaran-tersimpan.pdf').first().waitFor()
        await page.getByRole('radio', { name: /Cari supplier melalui pengadaan/ }).click()
        await page.getByRole('button', { name: 'Ya, Pindah' }).click()
        await page.getByRole('radio', { name: /Supplier sudah ditentukan/ }).check()
        await page.getByRole('combobox', { name: 'Pilih supplier tujuan' }).click()
        await page.getByRole('button', { name: 'PT Sumber Makmur', exact: true }).click()
        await page.getByRole('radio', { name: /Unggah penawaran PDF/ }).check()
        await page.getByRole('button', { name: 'Pilih file PDF' }).waitFor()
        assert.equal(requests.length, 0)
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()
        assert.equal(requests.length, 1)
        assert.equal(requests[0].method, 'PUT')
        assert.deepEqual(requests[0].json.reference_source, {
            type: 'supplier_quotation',
            note: null,
            remove_quotation_file: true,
        })
        // Reopen with backend state reflecting removed PDF -> must still show empty upload control
        const originalSavedFile = draft77.reference_source.quotation_file
        draft77 = {
            ...draft77,
            reference_source: { ...draft77.reference_source, note: null, quotation_file: null },
        }
        await page.goto(`${baseUrl}/__pr-ref-src?mode=form&path=/user/purchasing/requisitions/77/edit`)
        await page.getByRole('button', { name: 'Pilih file PDF' }).waitFor()
        assert.equal(await page.getByText('penawaran-tersimpan.pdf').count(), 0)
        draft77 = {
            ...draft77,
            reference_source: { ...draft77.reference_source, note: 'QUO-SAVED-01', quotation_file: originalSavedFile },
        }

        // --- 5. Edit PR: switch to "Lanjut tanpa referensi" -> JSON PUT with reference_source: null ---
        requests.length = 0
        await page.goto(`${baseUrl}/__pr-ref-src?mode=form&path=/user/purchasing/requisitions/77/edit`)
        await page.getByText('penawaran-tersimpan.pdf').first().waitFor()
        await page.getByRole('radio', { name: /Lanjut tanpa referensi/ }).click()
        await page.getByRole('button', { name: 'Ya, Ganti' }).click()
        await page.getByRole('button', { name: /Simpan Perubahan/i }).click()
        await page.getByTestId('pr-list').waitFor()
        assert.equal(requests.length, 1)
        assert.equal(requests[0].method, 'PUT')
        assert.equal(requests[0].json.reference_source, null)
        assert.equal(requests[0].json.direct_purchase_terms.reference, '')

        assert.deepEqual(pageErrors, [])
        await page.close()

        // =====================================================================
        // B. Detail PR + Approval Summary + Submit Modal (1440x960 & 390x844):
        //    Buka PO permission/can_open, Buka PDF blob/revoke/403/404/500+retry,
        //    approval null download_path, Submit modal 422 -> Lengkapi di Form Edit
        // =====================================================================
        const summaryPage = await browser.newPage({ viewport })
        const summaryErrors = []
        let pdfMode = '500-once'
        const pdfRequests = []

        summaryPage.on('pageerror', err => summaryErrors.push(err.message))
        await summaryPage.addInitScript(() => {
            window.__revokedUrls = []
            const origRevoke = URL.revokeObjectURL.bind(URL)
            URL.revokeObjectURL = (url) => {
                window.__revokedUrls.push(url)
                return origRevoke(url)
            }
        })

        await summaryPage.route('**/api/**', async route => {
            const url = new URL(route.request().url())
            if (url.pathname === '/api/v1/purchase-requisitions/77/reference-quotation/download-url') {
                if (pdfMode === '403') {
                    return route.fulfill({ status: 403, json: { message: 'Forbidden' } })
                }
                if (pdfMode === '404') {
                    return route.fulfill({ status: 404, json: { code: 'quotation_file_missing', message: 'File PDF penawaran tidak tersedia di penyimpanan.' } })
                }
                return route.fulfill({
                    json: {
                        data: {
                            transport: 'stream',
                            download_path: '/api/v1/purchase-requisitions/77/reference-quotation',
                        },
                    },
                })
            }
            if (url.pathname === '/api/v1/purchase-requisitions/77/reference-quotation') {
                pdfRequests.push(url.pathname)
                if (pdfMode === '500-once') {
                    pdfMode = 'ok'
                    return route.fulfill({ status: 500, json: { message: 'Temporary failure' } })
                }
                if (pdfMode === '403') {
                    return route.fulfill({ status: 403, json: { message: 'Forbidden' } })
                }
                if (pdfMode === '404') {
                    return route.fulfill({ status: 404, json: { message: 'Not Found' } })
                }
                return route.fulfill({
                    status: 200,
                    contentType: 'application/pdf',
                    body: Buffer.from('%PDF-1.4\n%%EOF'),
                })
            }
            if (url.pathname.includes('approval')) {
                return route.fulfill({
                    json: {
                        data: [{
                            id: 1,
                            name: 'Workflow Standar',
                            code: 'WF-01',
                            company_id: 7,
                            is_active: true,
                            document_type: 'purchase_requisition',
                            levels: [{ step_order: 1, step_name: 'Manager' }],
                        }],
                    },
                })
            }
            if (url.pathname === '/api/v1/purchase-requisitions/77/submit') {
                return route.fulfill({
                    status: 422,
                    json: {
                        message: 'Lampiran PDF penawaran wajib diisi sebelum mengajukan PR.',
                        errors: { quotation_pdf: ['Lampiran PDF penawaran wajib diisi sebelum mengajukan PR.'] },
                    },
                })
            }
            return route.fulfill({ json: { data: [] } })
        })

        await summaryPage.goto(`${baseUrl}/__pr-ref-src?mode=summary`)
        await summaryPage.getByText('penawaran-panjang-pt-sumber-makmur-desember-2026.pdf').waitFor()
        assert.equal(await summaryPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)

        // Regression [Medium]: Long unbroken saved PDF filename in Detail & Approval summaries must not overflow on 390px or 720px (200% zoom)
        const longSummaryPdf = `penawaran-${'b'.repeat(120)}.pdf`
        await summaryPage.evaluate((name) => {
            window.__summary.detailItem.value = {
                ...window.__summary.detailItem.value,
                reference_source: {
                    ...window.__summary.detailItem.value.reference_source,
                    quotation_file: { ...window.__summary.detailItem.value.reference_source.quotation_file, name },
                },
            }
        }, longSummaryPdf)
        await summaryPage.getByText(longSummaryPdf).waitFor()
        assert.equal(await summaryPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
        if (viewport.width === 1440) {
            await summaryPage.setViewportSize({ width: 720, height: 480 })
            assert.equal(await summaryPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
            await summaryPage.setViewportSize(viewport)
        }

        // Approval PO with can_open: true + rfq.read renders Buka PO link
        const approvalSection = summaryPage.getByTestId('approval-section')
        assert.equal(await approvalSection.getByRole('link', { name: /Buka PO/ }).count(), 1)

        // Revoking rfq.read hides Buka PO link (falls back to plain text)
        await summaryPage.evaluate(() => { window.__authStore.user.all_permissions = [] })
        assert.equal(await approvalSection.getByRole('link', { name: /Buka PO/ }).count(), 0)
        await approvalSection.getByText('PO-2026-012').waitFor()

        // Approval historical PDF with download_path: null keeps name without Buka PDF button
        await summaryPage.evaluate(() => {
            window.__summary.approvalDoc.value = {
                ...window.__summary.approvalDoc.value,
                reference_source: {
                    type: 'supplier_quotation',
                    note: 'Catatan versi diajukan',
                    purchase_order: null,
                    quotation_file: { name: 'penawaran-historis.pdf', size: 8192, download_path: null },
                },
            }
        })
        await approvalSection.getByText('penawaran-historis.pdf').waitFor()
        await approvalSection.getByText('Catatan versi diajukan').waitFor()
        assert.equal(await approvalSection.getByRole('button', { name: /Buka PDF/ }).count(), 0)

        // Detail PR: Buka PDF -> 500 shows Coba Lagi -> Retry succeeds -> modal dialog opens with visible focus,
        // Escape immediately closes + revokes Object URL + restores focus to Buka PDF trigger,
        // and Tab/Shift+Tab stay trapped inside the modal on both 1440x960 and 390x844
        const detailSection = summaryPage.getByTestId('detail-section')
        const detailOpenPdfButton = detailSection.getByRole('button', { name: /Buka PDF/ })
        const pdfDialog = summaryPage.getByRole('dialog', { name: 'Pratinjau PDF penawaran supplier' })

        await detailOpenPdfButton.click()
        await detailSection.getByRole('button', { name: 'Coba Lagi' }).click()
        await pdfDialog.waitFor()

        const initialFocus = await summaryPage.evaluate(() => {
            const active = document.activeElement
            const dialog = document.querySelector('[role="dialog"]')
            const rect = active?.getBoundingClientRect?.()
            return {
                tag: active?.tagName || '',
                ariaLabel: active?.getAttribute?.('aria-label') || '',
                insideDialog: Boolean(dialog && active && dialog.contains(active)),
                visible: Boolean(rect && rect.width > 0 && rect.height > 0),
            }
        })
        assert.notEqual(initialFocus.tag, 'BODY', `Expected focus on visible control inside PDF modal, got BODY (${viewport.width}x${viewport.height})`)
        assert.equal(initialFocus.insideDialog, true, 'Expected initial focus inside PDF modal dialog')
        assert.equal(initialFocus.visible, true, 'Expected initial focused control inside PDF modal to be visible')
        assert.equal(initialFocus.ariaLabel, 'Tutup pratinjau PDF')

        // Immediate Escape closes modal without needing prior click, revokes Object URL, and restores focus to trigger
        await summaryPage.keyboard.press('Escape')
        await pdfDialog.waitFor({ state: 'hidden' })
        assert.equal(await summaryPage.evaluate(() => window.__revokedUrls.length >= 1), true)
        const focusAfterEscape = await summaryPage.evaluate(() => ({
            tag: document.activeElement?.tagName || '',
            text: (document.activeElement?.textContent || '').trim(),
        }))
        assert.equal(focusAfterEscape.tag, 'BUTTON', `Expected focus restored to Buka PDF button after Escape (${viewport.width}x${viewport.height})`)
        assert.match(focusAfterEscape.text, /Buka PDF/)

        // Re-open via Enter on focused trigger -> verify Tab & Shift+Tab trap inside modal -> close via Tutup button
        await summaryPage.keyboard.press('Enter')
        await pdfDialog.waitFor()

        const describeModalFocus = () => summaryPage.evaluate(() => {
            const active = document.activeElement
            const dialog = document.querySelector('[role="dialog"]')
            return {
                tag: active?.tagName || '',
                text: (active?.textContent || '').trim(),
                ariaLabel: active?.getAttribute?.('aria-label') || '',
                insideDialog: Boolean(dialog && active && dialog.contains(active)),
            }
        })

        assert.equal((await describeModalFocus()).ariaLabel, 'Tutup pratinjau PDF')

        await summaryPage.keyboard.press('Tab')
        const afterTab1 = await describeModalFocus()
        assert.equal(afterTab1.insideDialog, true, 'Tab must stay trapped inside PDF modal')
        assert.match(afterTab1.text, /Tab Baru/)

        await summaryPage.keyboard.press('Tab')
        const afterTab2 = await describeModalFocus()
        assert.equal(afterTab2.insideDialog, true, 'Second Tab must wrap inside PDF modal')
        assert.equal(afterTab2.ariaLabel, 'Tutup pratinjau PDF')

        await summaryPage.keyboard.press('Shift+Tab')
        const afterShiftTab1 = await describeModalFocus()
        assert.equal(afterShiftTab1.insideDialog, true, 'Shift+Tab must stay trapped inside PDF modal')
        assert.match(afterShiftTab1.text, /Tab Baru/)

        await summaryPage.keyboard.press('Shift+Tab')
        const afterShiftTab2 = await describeModalFocus()
        assert.equal(afterShiftTab2.insideDialog, true, 'Second Shift+Tab must wrap inside PDF modal')
        assert.equal(afterShiftTab2.ariaLabel, 'Tutup pratinjau PDF')

        await summaryPage.getByRole('button', { name: 'Tutup pratinjau PDF' }).click()
        await pdfDialog.waitFor({ state: 'hidden' })
        assert.equal(await summaryPage.evaluate(() => window.__revokedUrls.length >= 2), true)
        const focusAfterCloseButton = await summaryPage.evaluate(() => ({
            tag: document.activeElement?.tagName || '',
            text: (document.activeElement?.textContent || '').trim(),
        }))
        assert.equal(focusAfterCloseButton.tag, 'BUTTON')
        assert.match(focusAfterCloseButton.text, /Buka PDF/)

        // Regression [Medium]: Real PurchaseRequisitionDetailModal (BaseModal) -> Buka PDF:
        // First Escape closes ONLY the top PDF modal, keeps Detail PR open, revokes Object URL,
        // and restores focus to Buka PDF inside Detail PR. Tab/Shift+Tab stay trapped, Tutup works,
        // and second Escape closes PurchaseRequisitionDetailModal cleanly on both 1440x960 and 390x844.
        pdfMode = 'ok'
        await summaryPage.evaluate(() => { window.__summary.detailModalOpen.value = true })
        const detailModalRoot = summaryPage.locator('[data-base-modal-root="true"]').first()
        await detailModalRoot.waitFor()
        const modalOpenPdfButton = detailModalRoot.getByRole('button', { name: /Buka PDF/ })
        await modalOpenPdfButton.click()
        await pdfDialog.waitFor()

        assert.equal((await describeModalFocus()).ariaLabel, 'Tutup pratinjau PDF')
        await summaryPage.keyboard.press('Tab')
        assert.equal((await describeModalFocus()).insideDialog, true)
        await summaryPage.keyboard.press('Shift+Tab')
        assert.equal((await describeModalFocus()).ariaLabel, 'Tutup pratinjau PDF')

        const revokedBeforeNestedEscape = await summaryPage.evaluate(() => window.__revokedUrls.length)
        await summaryPage.keyboard.press('Escape')
        await pdfDialog.waitFor({ state: 'hidden' })
        assert.equal(
            await summaryPage.evaluate(() => window.__summary.detailModalOpen.value),
            true,
            `First Escape must keep PurchaseRequisitionDetailModal open (${viewport.width}x${viewport.height})`
        )
        assert.equal(await detailModalRoot.isVisible(), true)
        assert.equal(
            await summaryPage.evaluate(prev => window.__revokedUrls.length >= prev + 1, revokedBeforeNestedEscape),
            true
        )
        const nestedFocusAfterEscape = await summaryPage.evaluate(() => {
            const active = document.activeElement
            const modalRoot = document.querySelector('[data-base-modal-root="true"]')
            return {
                tag: active?.tagName || '',
                text: (active?.textContent || '').trim(),
                insideDetailModal: Boolean(modalRoot && active && modalRoot.contains(active)),
            }
        })
        assert.equal(nestedFocusAfterEscape.tag, 'BUTTON', `Focus must return to Buka PDF after nested Escape (${viewport.width}x${viewport.height})`)
        assert.match(nestedFocusAfterEscape.text, /Buka PDF/)
        assert.equal(nestedFocusAfterEscape.insideDetailModal, true)

        // Re-open via Enter, close via Tutup button -> Detail PR still open + focus back on Buka PDF
        await summaryPage.keyboard.press('Enter')
        await pdfDialog.waitFor()
        await summaryPage.getByRole('button', { name: 'Tutup pratinjau PDF' }).click()
        await pdfDialog.waitFor({ state: 'hidden' })
        assert.equal(await summaryPage.evaluate(() => window.__summary.detailModalOpen.value), true)
        const nestedFocusAfterTutup = await summaryPage.evaluate(() => ({
            tag: document.activeElement?.tagName || '',
            text: (document.activeElement?.textContent || '').trim(),
        }))
        assert.equal(nestedFocusAfterTutup.tag, 'BUTTON')
        assert.match(nestedFocusAfterTutup.text, /Buka PDF/)

        // Second Escape now closes PurchaseRequisitionDetailModal
        await summaryPage.keyboard.press('Escape')
        await detailModalRoot.waitFor({ state: 'hidden' })
        assert.equal(
            await summaryPage.evaluate(() => window.__summary.detailModalOpen.value),
            false,
            `Second Escape must close PurchaseRequisitionDetailModal (${viewport.width}x${viewport.height})`
        )

        // 403 and 404 show specific error without Coba Lagi
        pdfMode = '403'
        await detailSection.getByRole('button', { name: /Buka PDF/ }).click()
        await detailSection.getByText(/tidak memiliki akses/i).waitFor()
        assert.equal(await detailSection.getByRole('button', { name: 'Coba Lagi' }).count(), 0)

        pdfMode = '404'
        await detailSection.getByRole('button', { name: /Buka PDF/ }).click()
        await detailSection.getByText(/tidak lagi tersedia/i).waitFor()
        assert.equal(await detailSection.getByRole('button', { name: 'Coba Lagi' }).count(), 0)

        // Submit modal 422 on quotation_pdf shows specific error + "Lengkapi di Form Edit" button
        await summaryPage.evaluate(() => { window.__summary.submitModalOpen.value = true })
        await summaryPage.getByRole('combobox').click()
        await summaryPage.getByText('Workflow Standar').first().click()
        await summaryPage.getByRole('button', { name: 'Ajukan PR' }).click()
        await summaryPage.getByText('Lampiran PDF penawaran wajib diisi sebelum mengajukan PR.').waitFor()
        await summaryPage.getByRole('button', { name: 'Lengkapi di Form Edit' }).waitFor()

        assert.deepEqual(summaryErrors, [])
        await summaryPage.close()

        // =====================================================================
        // C. Presigned Transport (Core Files Fase 1): Local PDF preview (0 network),
        //    capabilities -> initiate -> storage POST (fields before file) -> complete ->
        //    ambiguous save network drop -> Coba simpan lagi replay (200),
        //    and presigned GET download with single refresh on storage 403 + structured 404
        // =====================================================================
        const presignedPage = await browser.newPage({ viewport })
        const presignedErrors = []
        const presignedTrace = []
        let failFirstSaveNetwork = true
        let storageUploadKeysOrder = []
        const savePayloads = []
        const uploadSessionId = '550e8400-e29b-41d4-a716-446655440099'

        presignedPage.on('pageerror', err => presignedErrors.push(err.message))
        await presignedPage.addInitScript(() => {
            window.__revokedUrls = []
            const origRevoke = URL.revokeObjectURL.bind(URL)
            URL.revokeObjectURL = (url) => {
                window.__revokedUrls.push(url)
                return origRevoke(url)
            }
        })

        await presignedPage.route('**/__fake-storage/**', async route => {
            const req = route.request()
            const url = new URL(req.url())
            presignedTrace.push(`${req.method()} ${url.pathname}${url.search}`)
            if (url.pathname === '/__fake-storage/upload' && req.method() === 'POST') {
                const bodyText = req.postData() || ''
                const matches = Array.from(bodyText.matchAll(/\bname="([^"]+)"/g)).map(m => m[1])
                storageUploadKeysOrder = matches
                return route.fulfill({ status: 204, body: '' })
            }
            if (url.pathname === '/__fake-storage/download' && req.method() === 'GET') {
                if (url.searchParams.get('attempt') === '1') {
                    return route.fulfill({ status: 403, body: 'Expired' })
                }
                return route.fulfill({
                    status: 200,
                    contentType: 'application/pdf',
                    body: Buffer.from('%PDF-1.4\nPRESIGNED-OK\n%%EOF'),
                })
            }
            return route.fulfill({ status: 404, body: '' })
        })

        let downloadUrlCalls = 0
        let presignedDownloadMode = 'refresh-once'
        await presignedPage.route('**/api/**', async route => {
            const req = route.request()
            const url = new URL(req.url())
            const method = req.method()
            if (url.pathname === '/api/v1/companies') return route.fulfill({ json: { data: [{ id: 7, name: 'PT Nusantara' }] } })
            if (url.pathname === '/api/v1/divisions') return route.fulfill({ json: { data: [{ id: 3, name: 'Operasional', company_id: 7 }] } })
            if (url.pathname === '/api/v1/currencies') return route.fulfill({ json: { data: [{ code: 'IDR', name: 'Rupiah', is_base: true, exchange_rate: 1 }] } })
            if (url.pathname === '/api/v1/items' || url.pathname === '/api/v1/item/search') {
                return route.fulfill({ json: { data: [{ id: 50, code: 'ITM-01', name: 'Kertas A4', unit_id: 1, unit: { id: 1, name: 'Rim' } }] } })
            }
            if (url.pathname === '/api/v1/units' || url.pathname === '/api/v1/unit/search') {
                return route.fulfill({ json: { data: [{ id: 1, name: 'Rim', code: 'RIM' }] } })
            }
            if (url.pathname.includes('approval') || url.pathname.includes('accounting')) return route.fulfill({ json: { data: [] } })
            if (url.pathname === '/api/v1/suppliers') {
                return route.fulfill({
                    json: { data: [{ id: 42, company_id: 7, name: 'PT Sumber Makmur', is_active: true }], meta: { current_page: 1, last_page: 1 } },
                })
            }
            if (url.pathname === '/api/v1/purchase-requisition-quotation-uploads/capabilities') {
                presignedTrace.push('GET capabilities')
                return route.fulfill({ json: { data: { transport: 'presigned', max_bytes: 10485760 } } })
            }
            if (url.pathname === '/api/v1/purchase-requisition-quotation-uploads' && method === 'POST') {
                presignedTrace.push('POST initiate')
                const body = req.postDataJSON()
                assert.match(body.sha256, /^[a-f0-9]{64}$/)
                assert.equal(body.company_id, 7)
                assert.equal(body.supplier_id, 42)
                return route.fulfill({
                    status: 201,
                    json: {
                        data: {
                            upload_id: uploadSessionId,
                            status: 'pending',
                            expires_at: new Date(Date.now() + 600_000).toISOString(),
                            upload: {
                                method: 'POST',
                                url: `${baseUrl}/__fake-storage/upload`,
                                fields: { key: 'staging/penawaran-presigned.pdf', policy: 'mock-policy' },
                                expires_at: new Date(Date.now() + 300_000).toISOString(),
                            },
                        },
                    },
                })
            }
            if (url.pathname === `/api/v1/purchase-requisition-quotation-uploads/${uploadSessionId}/complete` && method === 'POST') {
                presignedTrace.push('POST complete')
                return route.fulfill({
                    status: 200,
                    json: {
                        data: {
                            upload_id: uploadSessionId,
                            status: 'ready',
                            expires_at: new Date(Date.now() + 600_000).toISOString(),
                        },
                    },
                })
            }
            if (url.pathname === '/api/v1/purchase-requisitions' && method === 'POST') {
                presignedTrace.push('POST purchase-requisitions')
                const contentType = req.headers()['content-type'] || ''
                assert.equal(contentType.includes('application/json'), true, 'Presigned PR save must use JSON, not multipart')
                const body = req.postDataJSON()
                savePayloads.push(body)
                if (failFirstSaveNetwork) {
                    failFirstSaveNetwork = false
                    return route.abort('failed')
                }
                return route.fulfill({
                    status: 200,
                    json: {
                        data: {
                            id: 88,
                            pr_number: 'PR-2026-088',
                            status: 'draft',
                            reference_source: {
                                type: 'supplier_quotation',
                                note: 'QUO-PRESIGNED',
                                purchase_order: null,
                                quotation_file: {
                                    name: 'penawaran-presigned.pdf',
                                    size: 20,
                                    download_path: '/api/v1/purchase-requisitions/88/reference-quotation',
                                },
                            },
                        },
                    },
                })
            }
            if (url.pathname === '/api/v1/purchase-requisitions/77/reference-quotation/download-url') {
                downloadUrlCalls++
                if (presignedDownloadMode === '403') {
                    return route.fulfill({ status: 403, json: { message: 'Forbidden' } })
                }
                if (presignedDownloadMode === '404-structured') {
                    return route.fulfill({ status: 404, json: { code: 'quotation_file_missing', message: 'Berkas hilang' } })
                }
                return route.fulfill({
                    json: {
                        data: {
                            transport: 'presigned',
                            url: `${baseUrl}/__fake-storage/download?attempt=${downloadUrlCalls}`,
                            expires_at: new Date(Date.now() + 60_000).toISOString(),
                        },
                    },
                })
            }
            if (url.pathname === '/api/v1/purchase-requisitions/77/reference-quotation') {
                presignedTrace.push('LEGACY-STREAM-CALLED')
                return route.fulfill({ status: 500, json: { message: 'Should not fall back' } })
            }
            return route.fulfill({ json: { data: [] } })
        })

        await presignedPage.goto(`${baseUrl}/__pr-ref-src?mode=form&path=/user/purchasing/requisitions/create`)
        await presignedPage.getByRole('radio', { name: /Supplier sudah ditentukan/ }).waitFor()
        await presignedPage.getByRole('radio', { name: /Supplier sudah ditentukan/ }).check()
        await presignedPage.getByRole('combobox', { name: 'Pilih supplier tujuan' }).click()
        await presignedPage.getByRole('button', { name: 'PT Sumber Makmur', exact: true }).click()
        await presignedPage.getByRole('radio', { name: /Unggah penawaran PDF/ }).check()

        const [presignedChooser] = await Promise.all([
            presignedPage.waitForEvent('filechooser'),
            presignedPage.getByRole('button', { name: 'Pilih file PDF' }).click(),
        ])
        await presignedChooser.setFiles({
            name: 'penawaran-presigned.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from('%PDF-1.4\nLOCAL-PREVIEW'),
        })

        // Local unsaved PDF preview opens modal with 0 upload/download requests and revokes Object URL on Escape
        assert.equal(presignedTrace.length, 0)
        await presignedPage.getByRole('button', { name: /Buka PDF/ }).click()
        const localDialog = presignedPage.getByRole('dialog', { name: 'Pratinjau PDF penawaran supplier' })
        await localDialog.waitFor()
        await presignedPage.keyboard.press('Escape')
        await localDialog.waitFor({ state: 'hidden' })
        assert.equal(await presignedPage.evaluate(() => window.__revokedUrls.length >= 1), true)
        assert.equal(presignedTrace.length, 0, 'Local preview must not trigger any network request')

        await presignedPage.locator('#pr-reference-note').fill('QUO-PRESIGNED')
        await presignedPage.getByLabel('Ketentuan pembayaran').fill('Net 30')
        await presignedPage.getByLabel('Alamat pengiriman barang').fill('Gudang Bekasi')
        await presignedPage.locator('#input-purpose').fill('Uji presigned upload dan replay')
        await presignedPage.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
        await presignedPage.getByText('Ketik kode atau nama barang katalog...').click()
        await presignedPage.getByText('Kertas A4').first().click()
        await presignedPage.locator('input[type="number"]').first().fill('2')
        await presignedPage.locator('#item-price-0').fill('55000')
        await presignedPage.locator('#item-price-0').blur()
        await presignedPage.getByRole('button', { name: /Simpan Draft/i }).click()

        // First save aborted by network -> error modal -> close -> payload inputs MUST be locked -> click "Coba simpan lagi" -> 200 replay succeeds!
        await presignedPage.getByRole('button', { name: 'Mengerti' }).click()
        assert.equal(
            await presignedPage.locator('#item-price-0').isDisabled(),
            true,
            `Item price input must be locked during save recovery (${viewport.width}x${viewport.height})`
        )
        await presignedPage.getByRole('button', { name: 'Coba simpan lagi' }).click()
        await presignedPage.getByTestId('pr-list').waitFor()

        assert.deepEqual(storageUploadKeysOrder, ['key', 'policy', 'file'])
        assert.equal(savePayloads.length, 2, 'Expected 1 aborted save + 1 identical replay save')
        assert.deepEqual(savePayloads[1], savePayloads[0], 'Retry snapshot must send exact same JSON payload')
        assert.equal(savePayloads[0].reference_source.quotation_upload_id, uploadSessionId)
        assert.equal(presignedTrace.filter(t => t === 'POST initiate').length, 1, 'Retry save must not re-initiate upload')
        assert.equal(presignedTrace.filter(t => t === 'POST /__fake-storage/upload').length, 1, 'Retry save must not re-upload file')

        // Presigned GET download: 403 expired on attempt 1 -> automatic single refresh -> 200 opens modal
        await presignedPage.goto(`${baseUrl}/__pr-ref-src?mode=summary`)
        await presignedPage.getByText('penawaran-panjang-pt-sumber-makmur-desember-2026.pdf').waitFor()
        const presignedDetail = presignedPage.getByTestId('detail-section')
        await presignedDetail.getByRole('button', { name: /Buka PDF/ }).click()
        const presignedPdfDialog = presignedPage.getByRole('dialog', { name: 'Pratinjau PDF penawaran supplier' })
        await presignedPdfDialog.waitFor()
        assert.equal(downloadUrlCalls, 2, 'Expected exactly 1 automatic refresh after storage 403')
        await presignedPage.keyboard.press('Escape')
        await presignedPdfDialog.waitFor({ state: 'hidden' })

        // Structured 404 does NOT fall back to legacy stream
        presignedDownloadMode = '404-structured'
        await presignedDetail.getByRole('button', { name: /Buka PDF/ }).click()
        await presignedDetail.getByText(/tidak lagi tersedia/i).waitFor()
        assert.equal(presignedTrace.includes('LEGACY-STREAM-CALLED'), false)

        // Revoked access (403 on ERP download-url) stops auto-retry
        const callsBefore403 = downloadUrlCalls
        presignedDownloadMode = '403'
        await presignedDetail.getByRole('button', { name: /Buka PDF/ }).click()
        await presignedDetail.getByText(/tidak memiliki akses/i).waitFor()
        assert.equal(downloadUrlCalls, callsBefore403 + 1)

        // Regression [Medium]: Same-PR replacement PDF metadata while GET is pending must cancel old preview
        let releaseSlowDownloadUrl = null
        presignedDownloadMode = 'hold-once'
        await presignedPage.unroute('**/api/**')
        await presignedPage.route('**/api/**', async route => {
            const url = new URL(route.request().url())
            if (url.pathname === '/api/v1/purchase-requisitions/77/reference-quotation/download-url' && presignedDownloadMode === 'hold-once') {
                presignedDownloadMode = 'ok'
                await new Promise(resolve => { releaseSlowDownloadUrl = resolve })
                return route.fulfill({
                    json: {
                        data: {
                            transport: 'presigned',
                            url: `${baseUrl}/__fake-storage/download?attempt=99`,
                            expires_at: new Date(Date.now() + 60_000).toISOString(),
                        },
                    },
                })
            }
            return route.fulfill({ json: { data: [] } })
        })
        await presignedDetail.getByRole('button', { name: /Buka PDF/ }).click()
        await presignedPage.waitForTimeout(100)
        // Update PDF metadata on the SAME PR (same id=77 & same download_path, new filename/size)
        await presignedPage.evaluate(() => {
            window.__summary.detailItem.value = {
                ...window.__summary.detailItem.value,
                reference_source: {
                    ...window.__summary.detailItem.value.reference_source,
                    quotation_file: {
                        name: 'penawaran-pengganti-v2.pdf',
                        size: 99999,
                        download_path: '/api/v1/purchase-requisitions/77/reference-quotation',
                    },
                },
            }
        })
        await presignedDetail.getByText('penawaran-pengganti-v2.pdf').waitFor()
        if (releaseSlowDownloadUrl) releaseSlowDownloadUrl()
        await presignedPage.waitForTimeout(250)
        assert.equal(
            await presignedPdfDialog.count(),
            0,
            `Stale PDF GET after same-PR attachment replacement must NOT open old preview (${viewport.width}x${viewport.height})`
        )

        assert.deepEqual(presignedErrors, [])
        await presignedPage.close()
    }

    // =========================================================================
    // D. Presigned Audit Regressions (1440x960):
    //    1) Stale save response after leaving form does NOT hijack navigation
    //    2) 503 storage_unavailable on save locks inputs & replays exact snapshot (0 re-init/upload/complete)
    //    3) Route switch while capabilities pending releases isSubmitting immediately
    //    4) 410 on first save -> Mulai sesi unggah baru; 410 on recovery retry -> Periksa Daftar PR
    //    5) 429 Retry-After on complete blocks Simpan Draft during cooldown, then resumes at complete (0 re-upload)
    // =========================================================================
    {
        const regPage = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const regErrors = []
        regPage.on('pageerror', err => regErrors.push(err.message))

        const regState = {
            capMode: 'ok',
            capCount: 0,
            holdCapResolve: null,
            initMode: 'ok',
            initSha256s: [],
            initClientRequestIds: [],
            completeMode: 'ok',
            saveMode: 'ok',
            holdSaveResolve: null,
            initCount: 0,
            uploadCount: 0,
            completeCount: 0,
            savePayloads: [],
        }

        await regPage.route('**/__fake-storage/**', async route => {
            regState.uploadCount++
            return route.fulfill({ status: 204, body: '' })
        })

        await regPage.route('**/api/**', async route => {
            const req = route.request()
            const url = new URL(req.url())
            const method = req.method()
            if (url.pathname === '/api/v1/companies') return route.fulfill({ json: { data: [{ id: 7, name: 'PT Nusantara' }] } })
            if (url.pathname === '/api/v1/divisions') return route.fulfill({ json: { data: [{ id: 3, name: 'Operasional', company_id: 7 }] } })
            if (url.pathname === '/api/v1/currencies') return route.fulfill({ json: { data: [{ code: 'IDR', name: 'Rupiah', is_base: true, exchange_rate: 1 }] } })
            if (url.pathname === '/api/v1/items' || url.pathname === '/api/v1/item/search') {
                return route.fulfill({ json: { data: [{ id: 50, code: 'ITM-01', name: 'Kertas A4', unit_id: 1, unit: { id: 1, name: 'Rim' } }] } })
            }
            if (url.pathname === '/api/v1/units' || url.pathname === '/api/v1/unit/search') {
                return route.fulfill({ json: { data: [{ id: 1, name: 'Rim', code: 'RIM' }] } })
            }
            if (url.pathname.includes('approval') || url.pathname.includes('accounting')) return route.fulfill({ json: { data: [] } })
            if (url.pathname === '/api/v1/suppliers') {
                return route.fulfill({
                    json: { data: [{ id: 42, company_id: 7, name: 'PT Sumber Makmur', is_active: true }], meta: { current_page: 1, last_page: 1 } },
                })
            }
            if (url.pathname === '/api/v1/purchase-requisition-quotation-uploads/capabilities') {
                regState.capCount++
                if (regState.capMode === 'hold') {
                    await new Promise(resolve => { regState.holdCapResolve = resolve })
                }
                if (regState.capMode === '503-then-multipart') {
                    regState.capMode = 'multipart'
                    return route.fulfill({
                        status: 503,
                        json: { code: 'storage_unavailable', message: 'Storage sementara sibuk saat cek capability.' },
                    })
                }
                if (regState.capMode === '503-then-404') {
                    regState.capMode = '404'
                    return route.fulfill({
                        status: 503,
                        json: { code: 'storage_unavailable', message: 'Storage sementara sibuk saat cek capability.' },
                    })
                }
                if (regState.capMode === '429-then-multipart') {
                    regState.capMode = 'multipart'
                    return route.fulfill({
                        status: 429,
                        headers: { 'Retry-After': '2' },
                        json: { message: 'Terlalu banyak permintaan capability.' },
                    })
                }
                if (regState.capMode === '429-then-404') {
                    regState.capMode = '404'
                    return route.fulfill({
                        status: 429,
                        headers: { 'Retry-After': '2' },
                        json: { message: 'Terlalu banyak permintaan capability.' },
                    })
                }
                if (regState.capMode === 'multipart') {
                    return route.fulfill({ json: { data: { transport: 'multipart', max_bytes: 10485760 } } })
                }
                if (regState.capMode === '404') {
                    return route.fulfill({ status: 404, json: { message: 'Not Found' } })
                }
                return route.fulfill({ json: { data: { transport: 'presigned', max_bytes: 10485760 } } })
            }
            if (url.pathname === '/api/v1/purchase-requisition-quotation-uploads' && method === 'POST') {
                regState.initCount++
                const reqBody = req.postDataJSON()
                if (reqBody?.sha256) regState.initSha256s.push(reqBody.sha256)
                if (reqBody?.client_request_id) regState.initClientRequestIds.push(reqBody.client_request_id)
                if (regState.initMode === 'abort-once') {
                    regState.initMode = 'ok'
                    return route.abort('failed')
                }
                if (regState.initMode === 'disabled-on-second' && regState.initCount >= 2) {
                    return route.fulfill({
                        status: 409,
                        json: { code: 'presigned_upload_disabled', message: 'Unggahan PDF langsung ke storage sedang tidak aktif.' },
                    })
                }
                if (regState.initMode === '422-supplier-once') {
                    regState.initMode = 'ok'
                    return route.fulfill({
                        status: 422,
                        json: {
                            message: 'The given data was invalid.',
                            errors: {
                                supplier_id: ['Supplier tidak valid atau tidak aktif pada perusahaan yang dipilih.'],
                            },
                        },
                    })
                }
                const uid = `550e8400-e29b-41d4-a716-44665544010${regState.initCount}`
                return route.fulfill({
                    status: 201,
                    json: {
                        data: {
                            upload_id: uid,
                            status: 'pending',
                            expires_at: new Date(Date.now() + 600_000).toISOString(),
                            upload: {
                                method: 'POST',
                                url: `${baseUrl}/__fake-storage/upload`,
                                fields: { key: `staging/${uid}.pdf`, policy: 'p' },
                                expires_at: new Date(Date.now() + 300_000).toISOString(),
                            },
                        },
                    },
                })
            }
            if (/\/api\/v1\/purchase-requisition-quotation-uploads\/[^/]+\/complete$/.test(url.pathname) && method === 'POST') {
                regState.completeCount++
                if (regState.completeMode === '429-once') {
                    regState.completeMode = 'ok'
                    return route.fulfill({
                        status: 429,
                        headers: { 'Retry-After': '2' },
                        json: { message: 'Terlalu banyak permintaan verifikasi.' },
                    })
                }
                if (regState.completeMode === '503-once') {
                    regState.completeMode = 'ok'
                    return route.fulfill({
                        status: 503,
                        json: { code: 'storage_unavailable', message: 'Storage sementara sibuk saat verifikasi.' },
                    })
                }
                if (regState.completeMode === '410-once-then-flip-multipart') {
                    regState.completeMode = 'ok'
                    regState.capMode = 'multipart'
                    return route.fulfill({
                        status: 410,
                        json: { code: 'upload_session_expired', message: 'Sesi unggah kedaluwarsa saat verifikasi.' },
                    })
                }
                if (regState.completeMode === '410-once-then-flip-404') {
                    regState.completeMode = 'ok'
                    regState.capMode = '404'
                    return route.fulfill({
                        status: 410,
                        json: { code: 'upload_session_expired', message: 'Sesi unggah kedaluwarsa saat verifikasi.' },
                    })
                }
                if (regState.completeMode === '410-always') {
                    return route.fulfill({
                        status: 410,
                        json: { code: 'upload_session_expired', message: 'Sesi unggah kedaluwarsa saat verifikasi.' },
                    })
                }
                const uid = url.pathname.split('/')[4]
                return route.fulfill({
                    status: 200,
                    json: { data: { upload_id: uid, status: 'ready', expires_at: new Date(Date.now() + 600_000).toISOString() } },
                })
            }
            if (url.pathname === '/api/v1/purchase-requisitions' && method === 'POST') {
                const ct = req.headers()['content-type'] || ''
                regState.savePayloads.push(ct.includes('application/json') ? req.postDataJSON() : { __multipart: true })
                if (regState.saveMode === 'hold') {
                    await new Promise(resolve => { regState.holdSaveResolve = resolve })
                } else if (regState.saveMode === '503-once') {
                    regState.saveMode = 'ok'
                    return route.fulfill({
                        status: 503,
                        json: { code: 'storage_unavailable', message: 'Storage sementara sibuk.' },
                    })
                } else if (regState.saveMode === '410-once') {
                    regState.saveMode = 'ok'
                    return route.fulfill({
                        status: 410,
                        json: { code: 'upload_session_expired', message: 'Sesi unggah kedaluwarsa.' },
                    })
                } else if (regState.saveMode === 'abort-then-410') {
                    regState.saveMode = '410-recovery'
                    return route.abort('failed')
                } else if (regState.saveMode === '410-recovery') {
                    regState.saveMode = 'ok'
                    return route.fulfill({
                        status: 410,
                        json: { code: 'upload_session_expired', message: 'Sesi unggah kedaluwarsa.' },
                    })
                }
                return route.fulfill({ status: 201, json: { data: { id: 91, pr_number: 'PR-2026-091', status: 'draft' } } })
            }
            return route.fulfill({ json: { data: [] } })
        })

        const setupFormWithPdf = async () => {
            regState.capCount = 0
            regState.initCount = 0
            regState.initSha256s = []
            regState.initClientRequestIds = []
            regState.uploadCount = 0
            regState.completeCount = 0
            regState.savePayloads = []
            regState.initMode = 'ok'
            regState.completeMode = 'ok'
            regState.saveMode = 'ok'
            regState.capMode = 'ok'
            await regPage.goto(`${baseUrl}/__pr-ref-src?mode=form&path=/user/purchasing/requisitions/create`)
            await regPage.getByRole('radio', { name: /Supplier sudah ditentukan/ }).check()
            await regPage.getByRole('combobox', { name: 'Pilih supplier tujuan' }).click()
            await regPage.getByRole('button', { name: 'PT Sumber Makmur', exact: true }).click()
            await regPage.getByRole('radio', { name: /Unggah penawaran PDF/ }).check()
            const [ch] = await Promise.all([
                regPage.waitForEvent('filechooser'),
                regPage.getByRole('button', { name: 'Pilih file PDF' }).click(),
            ])
            await ch.setFiles({ name: 'reg.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nREG') })
            await regPage.getByLabel('Ketentuan pembayaran').fill('Net 30')
            await regPage.getByLabel('Alamat pengiriman barang').fill('Gudang Reg')
            await regPage.locator('#input-purpose').fill('Uji regresi audit')
            await regPage.getByRole('button', { name: /Lanjut ke Daftar Item/i }).click()
            await regPage.getByText('Ketik kode atau nama barang katalog...').click()
            await regPage.getByText('Kertas A4').first().click()
            await regPage.locator('input[type="number"]').first().fill('2')
            await regPage.locator('#item-price-0').fill('55000')
            await regPage.locator('#item-price-0').blur()
        }

        // D1: 503 storage_unavailable on save locks payload inputs & replays EXACT snapshot (0 re-init/upload/complete)
        await setupFormWithPdf()
        regState.saveMode = '503-once'
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.getByRole('button', { name: 'Mengerti' }).click()
        assert.equal(await regPage.locator('#item-price-0').isDisabled(), true, 'Inputs must be locked after 503 on save')
        await regPage.getByRole('button', { name: 'Coba simpan lagi' }).click()
        await regPage.getByTestId('pr-list').waitFor()
        assert.equal(regState.initCount, 1)
        assert.equal(regState.uploadCount, 1)
        assert.equal(regState.completeCount, 1)
        assert.equal(regState.savePayloads.length, 2)
        assert.deepEqual(regState.savePayloads[1], regState.savePayloads[0])

        // D2: Route change while capabilities is pending releases isSubmitting immediately
        await setupFormWithPdf()
        await regPage.getByRole('button', { name: /Kembali/i }).click()
        regState.capMode = 'hold'
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.waitForTimeout(150)
        assert.equal(await regPage.getByRole('button', { name: /Simpan Draft/i }).isDisabled(), true)
        await regPage.getByRole('radio', { name: /Cari supplier melalui pengadaan/ }).click()
        await regPage.getByRole('button', { name: 'Ya, Pindah', exact: true }).click()
        assert.equal(await regPage.getByRole('button', { name: /Simpan Draft/i }).isDisabled(), false, 'Lock must release immediately after route switch cancels pending capability')
        if (regState.holdCapResolve) regState.holdCapResolve()
        regState.capMode = 'ok'

        // D3: 410 on first save -> Mulai sesi unggah baru (starts fresh session & saves);
        //     410 on recovery retry -> Periksa Daftar PR guidance
        await setupFormWithPdf()
        regState.saveMode = '410-once'
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.getByRole('button', { name: 'Mengerti' }).click()
        await regPage.getByRole('button', { name: 'Mulai sesi unggah baru' }).click()
        await regPage.getByTestId('pr-list').waitFor()
        assert.equal(regState.initCount, 2, '410 on first save must allow starting a fresh session')

        await setupFormWithPdf()
        regState.saveMode = 'abort-then-410'
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.getByRole('button', { name: 'Mengerti' }).click()
        await regPage.getByRole('button', { name: 'Coba simpan lagi' }).click()
        await regPage.getByRole('button', { name: 'Mengerti' }).click()
        await regPage.getByRole('link', { name: 'Periksa Daftar PR' }).waitFor()

        // D4: 429 Retry-After on complete blocks Simpan Draft during cooldown, then resumes at complete (0 re-upload)
        await setupFormWithPdf()
        regState.completeMode = '429-once'
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.getByRole('button', { name: 'Mengerti' }).click()
        const completeBeforeCooldownClick = regState.completeCount
        const uploadBeforeCooldownClick = regState.uploadCount
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.waitForTimeout(150)
        assert.equal(regState.completeCount, completeBeforeCooldownClick, 'Simpan Draft must respect Retry-After cooldown')
        assert.equal(regState.uploadCount, uploadBeforeCooldownClick)
        await regPage.waitForTimeout(2100)
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.getByTestId('pr-list').waitFor()
        assert.equal(regState.uploadCount, 1, 'After 429 on complete, retry must resume at complete without re-uploading')
        assert.equal(regState.completeCount, 2)

        // D5: Stale save completion after leaving form to PO detail does NOT hijack navigation to pr-list
        await setupFormWithPdf()
        regState.saveMode = 'hold'
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.waitForFunction(() => true)
        // Wait until save request is actually held
        for (let i = 0; i < 40 && !regState.holdSaveResolve; i++) {
            await regPage.waitForTimeout(50)
        }
        assert.ok(regState.holdSaveResolve, 'Expected held save request')
        await regPage.evaluate(() => window.__router.push({ name: 'user.purchasing.orders.detail', params: { id: 112 } }))
        await regPage.getByTestId('po-detail').waitFor()
        regState.holdSaveResolve()
        await regPage.waitForTimeout(300)
        assert.equal(await regPage.getByTestId('po-detail').isVisible(), true, 'Stale save completion must NOT hijack navigation away from PO detail')
        assert.equal(await regPage.getByTestId('pr-list').count(), 0)

        // D6: Replacing PDF with DIFFERENT content but IDENTICAL name, size, and lastModified must invalidate old session
        await setupFormWithPdf()
        await regPage.getByRole('button', { name: /Kembali/i }).click()
        const fixedLastModified = 1734300000000
        await regPage.evaluate((lm) => {
            const input = document.getElementById('pr-quotation-pdf-input')
            const dt = new DataTransfer()
            dt.items.add(new File(['%PDF-1.4\nCONTENT-AAA'], 'same-meta.pdf', { type: 'application/pdf', lastModified: lm }))
            input.files = dt.files
            input.dispatchEvent(new Event('change', { bubbles: true }))
        }, fixedLastModified)
        regState.completeMode = '503-once'
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.getByRole('button', { name: 'Mengerti' }).click()
        assert.equal(regState.initCount, 1)
        assert.equal(regState.uploadCount, 1)
        assert.equal(regState.completeCount, 1)

        // Replace with brand-new File object having exact same name, size (20 bytes), and lastModified, but different bytes
        await regPage.evaluate((lm) => {
            const input = document.getElementById('pr-quotation-pdf-input')
            const dt = new DataTransfer()
            dt.items.add(new File(['%PDF-1.4\nCONTENT-BBB'], 'same-meta.pdf', { type: 'application/pdf', lastModified: lm }))
            input.files = dt.files
            input.dispatchEvent(new Event('change', { bubbles: true }))
        }, fixedLastModified)
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.getByTestId('pr-list').waitFor()
        assert.equal(regState.initCount, 2, 'Same-metadata replacement PDF must start a new upload session')
        assert.equal(regState.uploadCount, 2, 'Same-metadata replacement PDF must upload new bytes')
        assert.equal(regState.completeCount, 2)
        assert.notEqual(regState.initSha256s[1], regState.initSha256s[0], 'Replacement PDF must compute new SHA-256')
        assert.equal(regState.savePayloads[0].reference_source.quotation_upload_id, '550e8400-e29b-41d4-a716-446655440102')

        // D7: Consecutive 410 from complete must stop after 1 automatic replacement session (max 2 init/upload/complete, 0 save)
        await setupFormWithPdf()
        regState.completeMode = '410-always'
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.getByRole('button', { name: 'Mengerti' }).click()
        assert.equal(regState.initCount, 2, 'Consecutive 410 must cap auto-recovery to 1 fresh session (total 2 inits)')
        assert.equal(regState.uploadCount, 2)
        assert.equal(regState.completeCount, 2)
        assert.equal(regState.savePayloads.length, 0, 'Consecutive 410 must not send any PR save request')
        await regPage.getByRole('button', { name: 'Mulai sesi unggah baru' }).waitFor()
        await regPage.getByText('reg.pdf').first().waitFor()
        assert.equal(await regPage.getByRole('button', { name: /Simpan Draft/i }).isDisabled(), false)

        // D8: 422 with errors.supplier_id from initiate maps to direct_supplier_id on Step 1, shows message, focuses picker, 0 upload/save
        await setupFormWithPdf()
        regState.initMode = '422-supplier-once'
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.getByRole('button', { name: 'Mengerti' }).click()
        await regPage.getByText('Supplier tidak valid atau tidak aktif pada perusahaan yang dipilih.').waitFor()
        await regPage.waitForFunction(
            () => document.activeElement?.getAttribute?.('role') === 'combobox'
                && document.activeElement?.getAttribute?.('aria-label') === 'Pilih supplier tujuan',
            null,
            { timeout: 2000 }
        )
        assert.equal(regState.uploadCount, 0, '422 supplier_id on initiate must not upload PDF')
        assert.equal(regState.savePayloads.length, 0, '422 supplier_id on initiate must not save PR')

        // D9: Capability changing to multipart or 404 during retry of an active presigned session MUST NOT switch to multipart;
        //     it must verify the existing presigned session directly and save via JSON token.
        //     Fresh upload with capability=404 (no active session) still falls back to multipart.
        for (const flippedCapMode of ['multipart', '404']) {
            await setupFormWithPdf()
            regState.completeMode = '503-once'
            await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
            await regPage.getByRole('button', { name: 'Mengerti' }).click()
            assert.equal(regState.initCount, 1)
            assert.equal(regState.uploadCount, 1)
            assert.equal(regState.completeCount, 1)

            regState.capMode = flippedCapMode
            await regPage.getByRole('button', { name: 'Coba lagi' }).click()
            await regPage.getByTestId('pr-list').waitFor()
            assert.equal(regState.initCount, 1, `Retry with capability=${flippedCapMode} must keep existing session`)
            assert.equal(regState.uploadCount, 1, `Retry with capability=${flippedCapMode} must not re-upload`)
            assert.equal(regState.completeCount, 2, `Retry with capability=${flippedCapMode} must resume at complete`)
            assert.equal(regState.savePayloads.length, 1)
            assert.equal(regState.savePayloads[0].__multipart, undefined, `Retry with capability=${flippedCapMode} must save JSON with token, never multipart`)
            assert.equal(regState.savePayloads[0].reference_source.quotation_upload_id, '550e8400-e29b-41d4-a716-446655440101')
        }

        // Fresh upload (no active presigned session) with capability=404 falls back cleanly to multipart
        await setupFormWithPdf()
        regState.capMode = '404'
        await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
        await regPage.getByTestId('pr-list').waitFor()
        assert.equal(regState.initCount, 0)
        assert.equal(regState.uploadCount, 0)
        assert.equal(regState.savePayloads.length, 1)
        assert.equal(regState.savePayloads[0].__multipart, true, 'Fresh upload with capability=404 must fall back to multipart')

        // D10: 410 from complete during auto-recovery MUST preserve presigned transport (no capability re-check, 0 multipart saves)
        for (const mode of ['410-once-then-flip-multipart', '410-once-then-flip-404']) {
            await setupFormWithPdf()
            regState.completeMode = mode
            await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
            await regPage.getByTestId('pr-list').waitFor()
            assert.equal(regState.capCount, 1, `${mode} must not re-check capabilities during 410 auto-recovery`)
            assert.equal(regState.initCount, 2, `${mode} must create 1 replacement presigned session`)
            assert.equal(regState.uploadCount, 2)
            assert.equal(regState.completeCount, 2)
            assert.equal(regState.savePayloads.length, 1)
            assert.equal(regState.savePayloads[0].__multipart, undefined, `${mode} must NOT fall back to multipart`)
            assert.equal(regState.savePayloads[0].reference_source.quotation_upload_id, '550e8400-e29b-41d4-a716-446655440102')
        }

        // D10b: If presigned service is disabled (409 presigned_upload_disabled) during 410 auto-recovery ->
        //       shows upload-service error (NOT PR save conflict / NO "Periksa Daftar PR"), keeps PDF,
        //       and clicking Simpan Draft next with capability=multipart or 404 MUST NOT silently send multipart!
        for (const nextCap of ['multipart', '404']) {
            await setupFormWithPdf()
            regState.completeMode = nextCap === 'multipart' ? '410-once-then-flip-multipart' : '410-once-then-flip-404'
            regState.initMode = 'disabled-on-second'
            await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
            await regPage.getByText('Layanan Unggah PDF Tidak Aktif').waitFor()
            await regPage.getByRole('button', { name: 'Mengerti' }).click()
            assert.equal(await regPage.getByRole('link', { name: 'Periksa Daftar PR' }).count(), 0, '409 presigned_upload_disabled must NOT ask user to check PR list')
            assert.equal(regState.savePayloads.length, 0)
            assert.equal(regState.capCount, 1)
            await regPage.getByText('reg.pdf').first().waitFor()

            // Subsequent Simpan Draft click while capability is multipart/404 must still stay on presigned (0 multipart save)
            await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
            await regPage.getByText('Layanan Unggah PDF Tidak Aktif').waitFor()
            await regPage.getByRole('button', { name: 'Mengerti' }).click()
            assert.equal(regState.capCount, 1, `Subsequent Simpan Draft (${nextCap}) must not re-check capabilities`)
            assert.equal(regState.initCount, 3, `Subsequent Simpan Draft (${nextCap}) must retry presigned initiate`)
            assert.equal(regState.savePayloads.length, 0, `Subsequent Simpan Draft (${nextCap}) must NOT send multipart save`)
        }

        // D11: Lost init response (network abort on initiate, client_request_id stored, uploadId=null)
        //      + capability flip to multipart or 404 on retry -> MUST resend initiate with SAME client_request_id, 0 multipart saves
        for (const flippedCap of ['multipart', '404']) {
            await setupFormWithPdf()
            regState.initMode = 'abort-once'
            await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
            await regPage.getByRole('button', { name: 'Mengerti' }).click()
            assert.equal(regState.initCount, 1)
            assert.equal(regState.initClientRequestIds.length, 1)
            assert.equal(regState.uploadCount, 0)

            regState.capMode = flippedCap
            await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
            await regPage.getByTestId('pr-list').waitFor()
            assert.equal(regState.capCount, 1, `Lost-init retry (${flippedCap}) must not re-check capabilities`)
            assert.equal(regState.initCount, 2, `Lost-init retry (${flippedCap}) must resend initiate`)
            assert.equal(regState.initClientRequestIds[1], regState.initClientRequestIds[0], 'Lost-init retry must reuse exact same client_request_id')
            assert.equal(regState.uploadCount, 1)
            assert.equal(regState.completeCount, 1)
            assert.equal(regState.savePayloads.length, 1)
            assert.equal(regState.savePayloads[0].__multipart, undefined, `Lost-init retry (${flippedCap}) must NOT fall back to multipart`)
        }

        // D12: After first save returns 410 upload_session_expired, clicking "Mulai sesi unggah baru"
        //      when capabilities flips to multipart or 404 MUST stay on presigned transport (new init+upload+complete+JSON save, 0 multipart)
        for (const flippedCap of ['multipart', '404']) {
            await setupFormWithPdf()
            regState.saveMode = '410-once'
            await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
            await regPage.getByRole('button', { name: 'Mengerti' }).click()
            assert.equal(regState.initCount, 1)
            assert.equal(regState.savePayloads.length, 1)

            regState.capMode = flippedCap
            await regPage.getByRole('button', { name: 'Mulai sesi unggah baru' }).click()
            await regPage.getByTestId('pr-list').waitFor()
            assert.equal(regState.capCount, 1, `Mulai sesi unggah baru (${flippedCap}) must not re-check capabilities`)
            assert.equal(regState.initCount, 2, `Mulai sesi unggah baru (${flippedCap}) must initiate replacement presigned session`)
            assert.equal(regState.uploadCount, 2)
            assert.equal(regState.completeCount, 2)
            assert.equal(regState.savePayloads.length, 2)
            assert.equal(regState.savePayloads[1].__multipart, undefined, `Mulai sesi unggah baru (${flippedCap}) must NOT send multipart`)
            assert.equal(regState.savePayloads[1].reference_source.quotation_upload_id, '550e8400-e29b-41d4-a716-446655440102')
        }

        // D13: Retry button after 503 or 429 on initial capability check (before transport was ever chosen)
        //      MUST re-check capabilities and fall back cleanly to multipart when server returns multipart or 404,
        //      with 0 init, 0 storage POST, and 0 complete requests.
        for (const mode of ['503-then-multipart', '503-then-404']) {
            await setupFormWithPdf()
            regState.capMode = mode
            await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
            await regPage.getByRole('button', { name: 'Mengerti' }).click()
            assert.equal(regState.capCount, 1)
            assert.equal(regState.initCount, 0)

            await regPage.getByRole('button', { name: 'Coba lagi' }).click()
            await regPage.getByTestId('pr-list').waitFor()
            assert.equal(regState.capCount, 2, `${mode} must re-check capabilities on retry`)
            assert.equal(regState.initCount, 0, `${mode} must NOT initiate presigned session`)
            assert.equal(regState.uploadCount, 0)
            assert.equal(regState.completeCount, 0)
            assert.equal(regState.savePayloads.length, 1)
            assert.equal(regState.savePayloads[0].__multipart, true, `${mode} must fall back to multipart`)
        }

        for (const mode of ['429-then-multipart', '429-then-404']) {
            await setupFormWithPdf()
            regState.capMode = mode
            await regPage.getByRole('button', { name: /Simpan Draft/i }).click()
            await regPage.getByRole('button', { name: 'Mengerti' }).click()
            assert.equal(regState.capCount, 1)
            assert.equal(regState.initCount, 0)

            // Wait for Retry-After: 2 cooldown, then click retry button
            await regPage.waitForTimeout(2100)
            await regPage.getByRole('button', { name: 'Coba unggah lagi' }).click()
            await regPage.getByTestId('pr-list').waitFor()
            assert.equal(regState.capCount, 2, `${mode} must re-check capabilities after 429 cooldown`)
            assert.equal(regState.initCount, 0, `${mode} must NOT initiate presigned session`)
            assert.equal(regState.uploadCount, 0)
            assert.equal(regState.completeCount, 0)
            assert.equal(regState.savePayloads.length, 1)
            assert.equal(regState.savePayloads[0].__multipart, true, `${mode} must fall back to multipart`)
        }

        assert.deepEqual(regErrors, [])
        await regPage.close()
    }

    console.log('PASS purchaseRequisitionReferenceSource Phase 3 + Core Files Fase 1 smoke (1440x960 & 390x844): multipart & presigned create/update/replay, local & signed GET preview, audit regressions (D1-D13 including capability 503/429 retry fallback)')
} finally {
    await browser?.close()
    await server.close()
}
