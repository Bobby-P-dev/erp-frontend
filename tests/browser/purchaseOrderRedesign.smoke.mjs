// Real Vue components with isolated API fixtures; never mutates live procurement data.
import assert from 'node:assert/strict'
import { createServer } from 'vite'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const harness = `
import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createMemoryHistory, RouterView } from 'vue-router'
import List from '/src/views/purchasing/PurchaseOrderListView.vue'
import Detail from '/src/views/purchasing/PurchaseOrderDetailView.vue'
import Feedback from '/src/components/ui/GlobalAlertDialog.vue'
import { useAuthStore } from '/src/stores/auth.js'
import api from '/src/services/api.js'
import '/src/style.css'
api.defaults.baseURL = location.origin
const router = createRouter({ history: createMemoryHistory(), routes: [
 { path: '/', name: 'user.purchasing.orders', component: List },
 { path: '/orders/:id', name: 'user.purchasing.orders.detail', component: Detail },
 ...['user.dashboard', 'user.purchasing', 'user.purchasing.rfq', 'user.purchasing.rfq.detail'].map((name, i) => ({ path: '/destination' + i + '/:id?', name, component: { render: () => h('p', 'Destination') } })),
] })
const pinia = createPinia()
const app = createApp({ render: () => h('main', { style: 'padding:24px' }, [h(RouterView), h(Feedback)]) })
app.use(pinia).use(router)
window.setAuthUser = (user) => {
 const auth = useAuthStore(pinia)
 auth.setAuth(user, null)
}
router.isReady().then(async () => {
 const params = new URLSearchParams(location.search)
 if (params.has('direct')) {
  const id = params.get('id') || '1'
  const tab = params.get('tab')
  await router.push(tab ? '/orders/' + id + '?tab=' + tab : '/orders/' + id)
 }
 app.mount('#app')
})
`
const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, plugins: [{
    name: 'po-redesign-smoke',
    resolveId: id => id === 'virtual:po-smoke' ? '\0po-smoke' : null,
    load: id => id === '\0po-smoke' ? harness : null,
    configureServer(vite) { vite.middlewares.use('/__po_smoke', async (req, res) => {
        res.setHeader('Content-Type', 'text/html')
        res.end(await vite.transformIndexHtml('/__po_smoke', '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="/@id/virtual:po-smoke"></script></body></html>'))
    }) },
}] })
const fixture = status => ({ id: 1, po_number: 'PO-2026-000004', currency: 'USD', status, status_label: status === 'draft' ? 'Draf PO' : status,
    supplier: { name: 'PT Pemasok Peralatan Industri Indonesia', supplier_code: 'SUP-010' },
    po_date: '2026-11-11', expected_delivery_date: '2026-11-18', payment_terms: 'Tempo 60 hari', delivery_address: 'Kawasan Industri Bekasi Blok C-12',
    subtotal: 950, discount_amount: 50, tax_rate: 11, tax_amount: 99, shipping_cost: 20, total_amount: 1019,
    notes: 'Pastikan kemasan aman.', created_at: '2026-11-11T04:44:00Z',
    rfq: { id: 8, rfq_number: 'RFQ-2026-000006', title: 'Pengadaan bahan produksi' },
    supplier_quotation: { quotation_number: 'SQ-2026-000007' },
    items: [{ id: 1, item_name: 'Plat besi', quantity: 50, unit: { name: 'Meter' }, unit_price: 19, subtotal: 950, item_specifications: 'Plat besi sesuai kebutuhan produksi', brand: 'Fixture', source_pr_number: 'PR-2026-000035', lead_time_days: 7 }],
})
let browser
try {
    await server.listen()
    browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE_PATH ? { executablePath: process.env.CHROME_EXECUTABLE_PATH } : {}) })
    const base = `http://127.0.0.1:${server.httpServer.address().port}/__po_smoke`
    for (const width of [1440, 1024, 390]) {
        const page = await browser.newPage({ viewport: { width, height: 1000 } })
        const errors = [], requests = [], mutations = []
        page.on('pageerror', error => errors.push(error.message))
        let po = fixture('draft'), failed = false
        await page.route('**/api/**', async route => {
            const request = route.request(), url = new URL(request.url())
            requests.push(url.pathname + url.search)
            if (request.method() === 'PATCH') { mutations.push(request.postDataJSON()); po = { ...po, ...request.postDataJSON() } }
            if (url.pathname.endsWith('/issue')) po = { ...po, status: 'issued', status_label: 'Diterbitkan', issued_at: '2026-11-11T06:00:00Z' }
            if (url.pathname.endsWith('/cancel')) { mutations.push(request.postDataJSON()); po = { ...po, status: 'cancelled', status_label: 'Dibatalkan' } }
            if (failed && /purchase-orders\/1$/.test(url.pathname)) return route.fulfill({ status: 500, json: { message: 'Fixture gagal memuat detail' } })
            const isList = url.pathname.endsWith('/purchase-orders')
            await route.fulfill({ status: 200, json: isList ? { data: [po], meta: { total: 12, current_page: Number(url.searchParams.get('page') || 1), last_page: 2, per_page: 10 } } : { data: po } })
        })
        await page.goto(base)
        await page.getByRole('button', { name: 'PO-2026-000004', exact: true }).waitFor()
        assert.equal(await page.locator('thead th').count(), 6)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
        await page.screenshot({ path: `/tmp/po-list-${width}.png`, fullPage: true })
        await page.getByRole('button', { name: '2', exact: true }).click()
        await page.waitForFunction(() => document.body.innerText.includes('11 sampai'))
        assert(requests.some(url => url.includes('page=2')))
        await page.getByRole('combobox').selectOption('partially_received')
        await page.getByRole('button', { name: 'PO-2026-000004', exact: true }).waitFor()
        assert(requests.some(url => url.includes('status=partially_received') && url.includes('page=1')))
        const opener = page.getByRole('button', { name: 'PO-2026-000004', exact: true })
        await opener.click()
        const dialog = page.getByRole('dialog')
        await dialog.getByRole('heading', { name: 'Barang yang dipesan' }).waitFor()
        assert.equal(await page.locator('#app').evaluate(el => el.inert), true)
        assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden')
        assert((await dialog.innerText()).includes('US$'))
        await dialog.locator('summary:visible').click()
        await dialog.locator('details:visible').getByText('Plat besi sesuai kebutuhan produksi', { exact: true }).waitFor()
        await page.screenshot({ path: `/tmp/po-detail-${width}.png`, fullPage: true })
        assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth), false)
        await dialog.getByRole('button', { name: 'Pengiriman', exact: true }).click()
        await dialog.getByText('Kawasan Industri Bekasi Blok C-12', { exact: true }).waitFor()
        await dialog.getByRole('button', { name: 'Ubah ketentuan' }).click()
        await dialog.getByLabel('Syarat pembayaran', { exact: true }).fill('Tempo 30 hari')
        await dialog.getByRole('button', { name: 'Simpan perubahan' }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Mengerti' }).click()
        assert.equal(mutations[0].payment_terms, 'Tempo 30 hari')
        await dialog.getByRole('button', { name: 'Terbitkan PO', exact: true }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Terbitkan PO' }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Mengerti' }).click()
        assert.equal(await dialog.getByRole('button', { name: 'Terbitkan PO', exact: true }).count(), 0)
        await dialog.getByRole('button', { name: 'Dokumen & proses' }).click()
        await dialog.getByRole('button', { name: 'Batalkan PO', exact: true }).click()
        await page.getByRole('alertdialog').getByLabel('Alasan / Keterangan:').fill('Kebutuhan dibatalkan')
        await page.getByRole('alertdialog').getByRole('button', { name: 'Batalkan PO' }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Mengerti' }).click()
        assert.equal(mutations.at(-1).reason, 'Kebutuhan dibatalkan')
        await dialog.getByRole('button', { name: 'Tutup', exact: true }).focus()
        await page.keyboard.press('Tab')
        assert.equal(await dialog.getByRole('button', { name: 'Tutup detail', exact: true }).evaluate(el => el === document.activeElement), true)
        await page.keyboard.press('Escape')
        assert.equal(await page.getByRole('dialog').count(), 0)
        assert.equal(await page.locator('#app').evaluate(el => el.inert), false)
        assert.equal(await opener.evaluate(el => el === document.activeElement), true)
        failed = true
        await opener.click()
        await dialog.getByText('Fixture gagal memuat detail', { exact: true }).waitFor()
        failed = false
        await dialog.getByRole('button', { name: 'Coba lagi' }).click()
        await dialog.getByRole('heading', { name: 'Barang yang dipesan' }).waitFor()
        await page.keyboard.press('Escape')
        po = fixture('acknowledged')
        await page.goto(base + '?direct=1')
        await page.getByRole('dialog').getByRole('heading', { name: 'Barang yang dipesan' }).waitFor()
        assert.equal(await page.getByRole('button', { name: 'Terbitkan PO', exact: true }).count(), 0)
        assert.deepEqual(errors, [])
        console.log(`PASS ${width}px: list, pagination, status, modal, currency, disclosures, edit, issue, cancel, focus, retry, direct URL`)
        await page.close()
    }

    // Inventory Sprint 3 Phase 4 comprehensive desktop (1440px) & mobile (390px) scenarios
    for (const width of [1440, 390]) {
        const page = await browser.newPage({ viewport: { width, height: 960 } })
        const errors = [], patchPayloads = [], verifyPayloads = [], redirectPayloads = []
        page.on('pageerror', error => errors.push(error.message))

        const warehousesData = [
            { id: 10, company_id: 1, code: 'WH-01', name: 'Gudang Utama Cikarang', is_active: true },
            { id: 11, company_id: 1, code: 'WH-02', name: 'Gudang Cabang Bekasi', is_active: true },
            { id: 12, company_id: 1, code: 'WH-OLD', name: 'Gudang Nonaktif', is_active: false },
            { id: 99, company_id: 2, code: 'WH-PT2', name: 'Gudang Perusahaan Lain', is_active: true },
        ]
        const locationsByWarehouse = {
            10: [
                { id: 101, warehouse_id: 10, code: 'RCV-01', name: 'Dock Penerimaan 1', type: 'receiving', is_active: true },
                { id: 102, warehouse_id: 10, code: 'RAW-01', name: 'Rak Bahan Baku', type: 'raw_material', is_active: true },
            ],
            11: [
                { id: 201, warehouse_id: 11, code: 'RCV-02', name: 'Dock Penerimaan Bekasi', type: 'receiving', is_active: true },
                { id: 202, warehouse_id: 11, code: 'RCV-OFF', name: 'Dock Nonaktif', type: 'receiving', is_active: false },
            ],
        }

        let warehouseLookup403 = true
        let shipmentHistoryFails = true
        let shipmentListMode = 'empty' // 'empty' | 'cancelled_only' | 'partial_two_lots'
        let draftPo = {
            id: 20, company_id: 1, po_number: 'PO-2026-000020', currency: 'IDR', status: 'draft', status_label: 'Draf PO',
            direct_requisition_id: 88, supplier: { name: 'PT Bahan Baku Prima', supplier_code: 'SUP-20' },
            po_date: '2026-11-24', expected_delivery_date: '2026-12-01', payment_terms: 'Net 30', delivery_address: 'Jl. Industri Raya 1',
            subtotal: 5000000, discount_amount: 0, tax_rate: 11, tax_amount: 550000, shipping_cost: 0, total_amount: 5550000,
            receiving_warehouse_id: null, receiving_location_id: null, receiving_destination: null, receiving_destination_snapshot: null,
            requires_receiving_destination: true, has_unclassified_items: false, needs_destination_verification: false,
            items: [
                { id: 201, item_id: 50, fulfillment_type: 'goods', fulfillment_type_label: 'Barang', item_name: 'Resin Polimer', quantity: 50, ordered_quantity_decimal: '50.0000', received_quantity: 0, unit: { id: 1, code: 'kg', name: 'Kilogram' }, unit_price: 80000, subtotal: 4000000 },
                { id: 202, item_id: null, fulfillment_type: 'goods', fulfillment_type_label: 'Barang', item_name: 'Jasa Kalibrasi Custom', quantity: 1, ordered_quantity_decimal: '1.0000', received_quantity: 0, unit: { id: 2, code: 'lot', name: 'Lot' }, unit_price: 1000000, subtotal: 1000000 },
            ],
        }
        let servicePo = {
            id: 21, company_id: 1, po_number: 'PO-2026-000021', currency: 'IDR', status: 'draft', status_label: 'Draf PO',
            supplier: { name: 'CV Konsultan Kalibrasi', supplier_code: 'SUP-21' },
            po_date: '2026-11-24', expected_delivery_date: '2026-12-01', payment_terms: 'Net 14', delivery_address: 'Site Pabrik',
            subtotal: 2000000, discount_amount: 0, tax_rate: 0, tax_amount: 0, shipping_cost: 0, total_amount: 2000000,
            receiving_warehouse_id: null, receiving_location_id: null, receiving_destination: null, receiving_destination_snapshot: null,
            requires_receiving_destination: false, has_unclassified_items: false, needs_destination_verification: false,
            items: [{ id: 211, item_id: 60, fulfillment_type: 'service', fulfillment_type_label: 'Jasa', item_name: 'Jasa Maintenance Tahunan', quantity: 1, ordered_quantity_decimal: '1.0000', received_quantity: 0, unit: { id: 3, code: 'paket', name: 'Paket' }, unit_price: 2000000, subtotal: 2000000 }],
        }
        let historicalPo = {
            id: 22, company_id: 1, po_number: 'PO-2025-000099', currency: 'IDR', status: 'issued', status_label: 'Diterbitkan',
            supplier: { name: 'PT Supplier Lama', supplier_code: 'SUP-22' },
            po_date: '2025-10-01', expected_delivery_date: '2025-10-15', payment_terms: 'Net 30', delivery_address: 'Pabrik Lama',
            subtotal: 1000000, discount_amount: 0, tax_rate: 0, tax_amount: 0, shipping_cost: 0, total_amount: 1000000,
            receiving_warehouse_id: null, receiving_location_id: null, receiving_destination: null, receiving_destination_snapshot: null,
            requires_receiving_destination: false, has_unclassified_items: true, needs_destination_verification: true,
            items: [{ id: 221, item_id: null, fulfillment_type: null, fulfillment_type_label: null, item_name: 'Bahan Khusus Historis', quantity: 10, ordered_quantity_decimal: '10.0000', received_quantity: 0, unit: { id: 1, code: 'kg', name: 'Kilogram' }, unit_price: 100000, subtotal: 1000000 }],
        }
        let shippedPo = {
            id: 23, company_id: 1, po_number: 'PO-2026-000023', currency: 'IDR', status: 'acknowledged', status_label: 'Dikonfirmasi Vendor',
            supplier: { name: 'PT Polimer Nusantara', supplier_code: 'SUP-23' },
            po_date: '2026-11-20', expected_delivery_date: '2026-11-30', payment_terms: 'Net 30', delivery_address: 'Kawasan Industri Cikarang',
            subtotal: 5000000, discount_amount: 0, tax_rate: 0, tax_amount: 0, shipping_cost: 0, total_amount: 5000000,
            receiving_warehouse_id: 10, receiving_location_id: 101,
            receiving_destination: { warehouse_id: 10, warehouse_code: 'WH-01', warehouse_name: 'Gudang Utama Cikarang', location_id: 101, location_code: 'RCV-01', location_name: 'Dock Penerimaan 1', resolved_from: 'company_default' },
            receiving_destination_snapshot: { warehouse_id: 10, warehouse_code: 'WH-01', warehouse_name: 'Gudang Utama Cikarang', location_id: 101, location_code: 'RCV-01', location_name: 'Dock Penerimaan 1', resolved_from: 'company_default' },
            requires_receiving_destination: true, has_unclassified_items: false, needs_destination_verification: false,
            items: [{ id: 231, item_id: 70, fulfillment_type: 'goods', fulfillment_type_label: 'Barang', item_name: 'Resin Polimer Grade A', quantity: 50, ordered_quantity_decimal: '50.0000', received_quantity: 0, unit: { id: 1, code: 'kg', name: 'Kilogram' }, unit_price: 100000, subtotal: 5000000 }],
        }

        const poById = { 20: () => draftPo, 21: () => servicePo, 22: () => historicalPo, 23: () => shippedPo }

        await page.route('**/api/**', async route => {
            const request = route.request(), url = new URL(request.url())

            // Warehouse & location lookup
            if (/\/inventory\/companies\/1\/warehouses$/.test(url.pathname)) {
                if (warehouseLookup403) return route.fulfill({ status: 403, json: { message: 'Anda tidak memiliki izin akses master gudang.' } })
                return route.fulfill({ status: 200, json: { data: warehousesData } })
            }
            const locMatch = url.pathname.match(/\/inventory\/companies\/1\/warehouses\/(\d+)\/locations$/)
            if (locMatch) {
                const whId = Number(locMatch[1])
                // Simulate slower response for WH 10 to verify stale response guard when switching to WH 11
                if (whId === 10) await new Promise(r => setTimeout(r, 120))
                return route.fulfill({ status: 200, json: { data: locationsByWarehouse[whId] || [] } })
            }

            // Shipments history
            const shipMatch = url.pathname.match(/\/purchase-orders\/(\d+)\/shipments$/)
            if (shipMatch) {
                const id = Number(shipMatch[1])
                if (id === 23 && shipmentHistoryFails) {
                    return route.fulfill({ status: 500, json: { message: 'Layanan riwayat kiriman sementara tidak tersedia.' } })
                }
                if (id === 23 && shipmentListMode === 'partial_two_lots') {
                    return route.fulfill({
                        status: 200,
                        json: {
                            success: true,
                            data: {
                                purchase_order_id: 23,
                                po_number: shippedPo.po_number,
                                status: shippedPo.status,
                                receiving_destination: shippedPo.receiving_destination_snapshot,
                                summary: {
                                    shipping_progress: 'partially_shipped',
                                    shipping_progress_label: 'Dikirim sebagian',
                                    goods_line_count: 1, service_line_count: 0, unclassified_line_count: 0,
                                    active_shipment_count: 1, cancelled_shipment_count: 1,
                                    lines: [{
                                        purchase_order_item_id: 231, item_id: 70, item_name: 'Resin Polimer Grade A',
                                        fulfillment_type: 'goods', fulfillment_type_label: 'Barang',
                                        unit_id: 1, unit_code: 'kg', unit_name: 'Kilogram',
                                        ordered_quantity: '50.0000', shipped_quantity: '30.0000', remaining_quantity: '20.0000',
                                        line_shipping_progress: 'partially_shipped', line_shipping_progress_label: 'Dikirim sebagian',
                                    }],
                                },
                                shipments: [
                                    {
                                        id: 901, shipment_number: 'SHP-2026-000002', status: 'active', status_label: 'Aktif',
                                        delivery_note_number: 'SJ-SUP-002', customs_document_number: 'BC-23-000123',
                                        shipping_carrier: 'Ekspedisi Nusantara', tracking_number: 'TRK-889',
                                        shipped_at: '2026-11-24T03:00:00Z', estimated_arrival_date: '2026-11-26',
                                        receiving_destination: { warehouse_code: 'WH-01', warehouse_name: 'Gudang Utama Cikarang', location_code: 'RCV-01', location_name: 'Dock Penerimaan 1' },
                                        items: [{
                                            id: 9011, purchase_order_item_id: 231, item_name: 'Resin Polimer Grade A',
                                            unit_code: 'kg', unit_name: 'Kilogram', quantity_shipped: '30.0000',
                                            lots: [
                                                { id: 1, lot_number: 'LOT-26A', quantity: '12.5000', manufacture_date: '2026-11-01', expiry_date: '2027-11-01' },
                                                { id: 2, lot_number: 'LOT-26B', quantity: '17.5000', manufacture_date: '2026-11-02', expiry_date: '2027-11-02' },
                                            ],
                                        }],
                                    },
                                    {
                                        id: 900, shipment_number: 'SHP-2026-000001', status: 'cancelled', status_label: 'Dibatalkan',
                                        delivery_note_number: 'SJ-SUP-001', customs_document_number: null,
                                        shipped_at: '2026-11-23T02:00:00Z', cancelled_at: '2026-11-23T04:00:00Z',
                                        cancellation_reason: 'Salah ketik nomor surat jalan',
                                        receiving_destination: { warehouse_code: 'WH-01', warehouse_name: 'Gudang Utama Cikarang', location_code: 'RCV-01', location_name: 'Dock Penerimaan 1' },
                                        items: [{ id: 9001, purchase_order_item_id: 231, item_name: 'Resin Polimer Grade A', unit_code: 'kg', quantity_shipped: '10.0000', lots: [] }],
                                    },
                                ],
                            },
                        },
                    })
                }
                if (id === 23 && shipmentListMode === 'cancelled_only') {
                    return route.fulfill({
                        status: 200,
                        json: {
                            success: true,
                            data: {
                                purchase_order_id: 23, po_number: shippedPo.po_number, status: shippedPo.status,
                                receiving_destination: shippedPo.receiving_destination_snapshot,
                                summary: { shipping_progress: 'not_shipped', shipping_progress_label: 'Belum dikirim', goods_line_count: 1, service_line_count: 0, unclassified_line_count: 0, active_shipment_count: 0, cancelled_shipment_count: 1, lines: [] },
                                shipments: [{ id: 900, shipment_number: 'SHP-2026-000001', status: 'cancelled', status_label: 'Dibatalkan', delivery_note_number: 'SJ-SUP-001', cancellation_reason: 'Batal', receiving_destination: shippedPo.receiving_destination_snapshot, items: [] }],
                            },
                        },
                    })
                }
                return route.fulfill({
                    status: 200,
                    json: {
                        success: true,
                        data: {
                            purchase_order_id: id, po_number: poById[id]?.()?.po_number, status: poById[id]?.()?.status,
                            receiving_destination: poById[id]?.()?.receiving_destination_snapshot,
                            summary: { shipping_progress: 'not_shipped', shipping_progress_label: 'Belum dikirim', goods_line_count: 1, service_line_count: 0, unclassified_line_count: 0, active_shipment_count: 0, cancelled_shipment_count: 0, lines: [] },
                            shipments: [],
                        },
                    },
                })
            }

            // Issue PO
            const issueMatch = url.pathname.match(/\/purchase-orders\/(\d+)\/issue$/)
            if (issueMatch) {
                const id = Number(issueMatch[1])
                if (id === 20 && !draftPo.receiving_location_id) {
                    return route.fulfill({ status: 422, json: { message: 'Validasi gagal.', errors: { receiving_location_id: ['Pilih gudang dan lokasi Penerimaan aktif sebelum menerbitkan PO barang.'] } } })
                }
                if (id === 20) draftPo = { ...draftPo, status: 'issued', status_label: 'Diterbitkan', receiving_destination_snapshot: draftPo.receiving_destination }
                if (id === 21) servicePo = { ...servicePo, status: 'issued', status_label: 'Diterbitkan' }
                return route.fulfill({ status: 200, json: { data: poById[id]() } })
            }

            // Patch Draft Destination
            const patchMatch = url.pathname.match(/\/purchase-orders\/(\d+)$/)
            if (request.method() === 'PATCH' && patchMatch) {
                const body = request.postDataJSON()
                patchPayloads.push(body)
                if (Number(patchMatch[1]) === 20) {
                    draftPo = {
                        ...draftPo,
                        receiving_warehouse_id: body.receiving_warehouse_id,
                        receiving_location_id: body.receiving_location_id,
                        receiving_destination: { warehouse_id: 11, warehouse_code: 'WH-02', warehouse_name: 'Gudang Cabang Bekasi', location_id: 201, location_code: 'RCV-02', location_name: 'Dock Penerimaan Bekasi', resolved_from: null },
                        items: draftPo.items.map(it => {
                            const updated = (body.item_classifications || []).find(c => c.purchase_order_item_id === it.id)
                            return updated ? { ...it, fulfillment_type: updated.fulfillment_type, fulfillment_type_label: updated.fulfillment_type === 'service' ? 'Jasa' : 'Barang' } : it
                        }),
                    }
                }
                return route.fulfill({ status: 200, json: { data: poById[Number(patchMatch[1])]() } })
            }

            // Verify Historical Destination
            if (request.method() === 'PUT' && /\/purchase-orders\/22\/receiving-destination$/.test(url.pathname)) {
                const body = request.postDataJSON()
                verifyPayloads.push(body)
                historicalPo = {
                    ...historicalPo,
                    needs_destination_verification: false,
                    has_unclassified_items: false,
                    receiving_warehouse_id: body.receiving_warehouse_id,
                    receiving_location_id: body.receiving_location_id,
                    receiving_destination_verified_at: '2026-11-24T04:00:00Z',
                    receiving_destination_verified_by_user: { name: 'Buyer Purchasing' },
                    receiving_destination_snapshot: { warehouse_code: 'WH-02', warehouse_name: 'Gudang Cabang Bekasi', location_code: 'RCV-02', location_name: 'Dock Penerimaan Bekasi', resolved_from: 'historical_verification' },
                    items: historicalPo.items.map(it => ({ ...it, fulfillment_type: 'goods', fulfillment_type_label: 'Barang' })),
                }
                return route.fulfill({ status: 200, json: { data: historicalPo } })
            }

            // Redirect Destination
            if (request.method() === 'POST' && /\/purchase-orders\/23\/receiving-destination\/redirect$/.test(url.pathname)) {
                const body = request.postDataJSON()
                redirectPayloads.push(body)
                shippedPo = {
                    ...shippedPo,
                    receiving_warehouse_id: body.receiving_warehouse_id,
                    receiving_location_id: body.receiving_location_id,
                    receiving_destination: { warehouse_id: 11, warehouse_code: 'WH-02', warehouse_name: 'Gudang Cabang Bekasi', location_id: 201, location_code: 'RCV-02', location_name: 'Dock Penerimaan Bekasi', resolved_from: 'destination_redirected' },
                    receiving_destination_snapshot: { warehouse_id: 11, warehouse_code: 'WH-02', warehouse_name: 'Gudang Cabang Bekasi', location_id: 201, location_code: 'RCV-02', location_name: 'Dock Penerimaan Bekasi', resolved_from: 'destination_redirected' },
                }
                return route.fulfill({ status: 200, json: { data: shippedPo } })
            }

            if (url.pathname.endsWith('/purchase-orders')) {
                return route.fulfill({ status: 200, json: { data: [draftPo, servicePo, historicalPo, shippedPo], meta: { total: 4, current_page: 1, last_page: 1, per_page: 10 } } })
            }
            const detailMatch = url.pathname.match(/\/purchase-orders\/(\d+)$/)
            if (detailMatch && poById[Number(detailMatch[1])]) {
                return route.fulfill({ status: 200, json: { data: poById[Number(detailMatch[1])]() } })
            }
            return route.fulfill({ status: 200, json: { data: [] } })
        })

        // 1. Non-admin Purchasing user (no verify permission yet) issues draft PO without destination from list -> 422 -> opens Pengiriman tab
        await page.goto(base)
        await page.evaluate(() => window.setAuthUser({ id: 5, name: 'Buyer Purchasing', account_type: 'employee', roles: ['Purchasing'], all_permissions: ['rfq.create'] }))
        await page.getByRole('button', { name: 'Terbitkan PO PO-2026-000020', exact: true }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Terbitkan PO', exact: true }).click()
        await page.getByRole('alertdialog').getByText(/Pilih gudang dan lokasi Penerimaan aktif/).waitFor()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Buka tab Pengiriman', exact: true }).click()
        const detailDialog = page.getByRole('dialog', { name: 'Detail pesanan pembelian' })
        await detailDialog.getByText(/PO belum dapat diterbitkan/).waitFor()

        // Open destination picker -> verify 403 lookup guidance message
        await detailDialog.getByRole('button', { name: 'Pilih tujuan penerimaan' }).click()
        const destDialog = page.getByRole('dialog', { name: 'Pilih tujuan penerimaan' })
        await destDialog.getByText(/warehouse-master\.read/).waitFor()
        await destDialog.getByRole('button', { name: 'Batal', exact: true }).click()

        // Grant warehouse lookup permission -> select WH-01 then quickly WH-02 (stale guard + reset location) + classify custom line as service
        warehouseLookup403 = false
        await detailDialog.getByRole('button', { name: 'Pilih tujuan penerimaan' }).click()
        await destDialog.getByRole('radiogroup', { name: /Jasa Kalibrasi Custom/ }).getByRole('radio', { name: 'Jasa' }).check()
        const whPicker = destDialog.getByRole('combobox', { name: /Gudang tujuan/ })
        await whPicker.click()
        assert.equal(await page.getByRole('option', { name: /Gudang Nonaktif/ }).count(), 0)
        assert.equal(await page.getByRole('option', { name: /Gudang Perusahaan Lain/ }).count(), 0)
        await page.getByRole('option', { name: /Gudang Utama Cikarang/ }).click()
        await whPicker.click()
        await page.getByRole('option', { name: /Gudang Cabang Bekasi/ }).click()
        const locPicker = destDialog.getByRole('combobox', { name: /Lokasi Penerimaan/ })
        await locPicker.click()
        assert.equal(await page.getByRole('option', { name: /Dock Nonaktif/ }).count(), 0)
        await page.getByRole('option', { name: /Dock Penerimaan Bekasi/ }).click()
        await destDialog.getByRole('button', { name: 'Simpan tujuan' }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Mengerti' }).click()
        assert.deepEqual(patchPayloads[0], {
            receiving_warehouse_id: 11,
            receiving_location_id: 201,
            item_classifications: [{ purchase_order_item_id: 202, fulfillment_type: 'service' }],
        })
        // Now issue PO succeeds
        await detailDialog.getByRole('button', { name: 'Terbitkan PO', exact: true }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Terbitkan PO', exact: true }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Mengerti' }).click()
        await page.getByRole('alertdialog').waitFor({ state: 'hidden' })
        assert.equal(await detailDialog.getByRole('button', { name: 'Terbitkan PO', exact: true }).count(), 0)
        await detailDialog.getByRole('button', { name: 'Tutup', exact: true }).click()
        await detailDialog.waitFor({ state: 'hidden' })

        // 2. Pure service PO: no warehouse selector needed, can issue directly
        await page.getByRole('button', { name: 'PO-2026-000021', exact: true }).click()
        await detailDialog.getByRole('button', { name: 'Pengiriman', exact: true }).click()
        await detailDialog.getByText(/PO jasa murni/).first().waitFor()
        assert.equal(await detailDialog.getByRole('button', { name: 'Pilih tujuan penerimaan' }).count(), 0)
        await detailDialog.getByRole('button', { name: 'Terbitkan PO', exact: true }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Terbitkan PO', exact: true }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Mengerti' }).click()
        await page.getByRole('alertdialog').waitFor({ state: 'hidden' })
        await detailDialog.getByRole('button', { name: 'Tutup', exact: true }).click()
        await detailDialog.waitFor({ state: 'hidden' })

        // 3. Historical PO: hidden without verify permission, works once permission is granted
        await page.getByRole('button', { name: 'PO-2025-000099', exact: true }).click()
        await detailDialog.getByRole('button', { name: 'Pengiriman', exact: true }).click()
        assert.equal(await detailDialog.getByRole('button', { name: 'Verifikasi tujuan' }).count(), 0)
        await detailDialog.getByText(/purchase-orders\.destination\.verify/).waitFor()
        await page.evaluate(() => window.setAuthUser({ id: 5, name: 'Buyer Purchasing', account_type: 'employee', roles: ['Purchasing'], all_permissions: ['rfq.create', 'warehouse-master.read', 'purchase-orders.destination.verify'] }))
        await detailDialog.getByRole('button', { name: 'Verifikasi tujuan' }).click()
        const verifyDialog = page.getByRole('dialog', { name: 'Verifikasi tujuan PO historis' })
        await verifyDialog.getByRole('radiogroup', { name: /Bahan Khusus Historis/ }).getByRole('radio', { name: 'Barang' }).check()
        await verifyDialog.getByRole('combobox', { name: /Gudang tujuan/ }).click()
        await page.getByRole('option', { name: /Gudang Cabang Bekasi/ }).click()
        await verifyDialog.getByRole('combobox', { name: /Lokasi Penerimaan/ }).click()
        await page.getByRole('option', { name: /Dock Penerimaan Bekasi/ }).click()
        await verifyDialog.getByLabel(/Catatan verifikasi/).fill('Verifikasi PO lama')
        await verifyDialog.getByRole('button', { name: 'Simpan verifikasi' }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Mengerti' }).click()
        await page.getByRole('alertdialog').waitFor({ state: 'hidden' })
        assert.equal(verifyPayloads[0].receiving_location_id, 201)
        assert.deepEqual(verifyPayloads[0].item_classifications, [{ purchase_order_item_id: 221, fulfillment_type: 'goods' }])
        await detailDialog.getByRole('button', { name: 'Tutup', exact: true }).click()
        await detailDialog.waitFor({ state: 'hidden' })

        // 4. PO 50 kg: history load error hides Redirect -> Reload (0 shipments) shows Redirect -> Redirect works -> Cancelled-only hides Redirect -> 30/50 kg 2 lots + BC reference
        await page.getByRole('button', { name: 'PO-2026-000023', exact: true }).click()
        await detailDialog.getByRole('button', { name: 'Pengiriman', exact: true }).click()
        await detailDialog.getByText(/Layanan riwayat kiriman sementara tidak tersedia/).waitFor()
        assert.equal(await detailDialog.getByRole('button', { name: 'Alihkan tujuan' }).count(), 0)

        shipmentHistoryFails = false
        await detailDialog.getByRole('button', { name: 'Muat ulang', exact: true }).first().click()
        await detailDialog.getByRole('button', { name: 'Alihkan tujuan' }).waitFor()
        await detailDialog.getByRole('button', { name: 'Alihkan tujuan' }).click()
        const redirectDialog = page.getByRole('dialog', { name: 'Alihkan tujuan penerimaan' })
        await redirectDialog.getByText(/WH-01 — Gudang Utama Cikarang/).waitFor()
        await redirectDialog.getByRole('combobox', { name: /Gudang tujuan/ }).click()
        await page.getByRole('option', { name: /Gudang Cabang Bekasi/ }).click()
        await redirectDialog.getByRole('combobox', { name: /Lokasi Penerimaan/ }).click()
        await page.getByRole('option', { name: /Dock Penerimaan Bekasi/ }).click()
        await redirectDialog.getByLabel(/Alasan pengalihan tujuan/).fill('Dock utama sedang renovasi')
        await redirectDialog.getByRole('button', { name: 'Alihkan tujuan' }).click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Mengerti' }).click()
        assert.equal(redirectPayloads[0].reason, 'Dock utama sedang renovasi')

        // Cancelled shipment only -> Redirect MUST disappear
        shipmentListMode = 'cancelled_only'
        await detailDialog.getByRole('button', { name: 'Muat ulang', exact: true }).first().click()
        await detailDialog.getByText('SJ-SUP-001').waitFor()
        assert.equal(await detailDialog.getByRole('button', { name: 'Alihkan tujuan' }).count(), 0)

        // 50 kg ordered, 30 kg shipped in 2 lots (12,5 kg & 17,5 kg), 20 kg remaining, BC reference + cancelled shipment
        shipmentListMode = 'partial_two_lots'
        await detailDialog.getByRole('button', { name: 'Muat ulang', exact: true }).first().click()
        await detailDialog.locator('td:visible, dd:visible').filter({ hasText: /^50 kg$/ }).first().waitFor()
        await detailDialog.locator('td:visible, dd:visible').filter({ hasText: /^30 kg$/ }).first().waitFor()
        await detailDialog.locator('td:visible, dd:visible').filter({ hasText: /^20 kg$/ }).first().waitFor()
        await detailDialog.getByText(/BC-23-000123/).waitFor()
        await detailDialog.getByText(/Salah ketik nomor surat jalan/).waitFor()
        assert.equal(await detailDialog.getByRole('button', { name: 'Alihkan tujuan' }).count(), 0)
        // Expand collapsible lot details
        await detailDialog.locator('summary', { hasText: /Rincian material & lot \(1 baris · 2 lot\)/ }).click()
        await detailDialog.getByText('LOT-26A').waitFor()
        await detailDialog.getByText('12,5 kg').waitFor()
        await detailDialog.getByText('LOT-26B').waitFor()
        await detailDialog.getByText('17,5 kg').waitFor()
        assert.equal(await detailDialog.evaluate(el => el.scrollWidth > el.clientWidth), false)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
        assert.deepEqual(errors, [])
        console.log(`PASS Phase 4 ${width}px: 422 issue->Pengiriman, 403 lookup, stale reset, service/mixed/historical, redirect before/after shipments, 30/50 kg 2 lots + BC + cancelled`)
        await page.close()
    }
} finally { await browser?.close(); await server.close() }
