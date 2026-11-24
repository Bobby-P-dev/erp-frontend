// Real Supplier Portal Vue components with isolated Phase 3 API fixtures; never mutates live data.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const harness = `
import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createWebHistory, RouterView } from 'vue-router'
import Detail from '/src/views/portal/supplier/SupplierPurchaseOrderDetailView.vue'
import Feedback from '/src/components/ui/GlobalAlertDialog.vue'
import { useAuthStore } from '/src/stores/auth.js'
import api from '/src/services/api.js'
import '/src/style.css'

api.defaults.baseURL = location.origin

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/__supplier_smoke/portal/supplier/purchase-orders/:id', name: 'supplier.portal.purchase-orders.detail', component: Detail },
    { path: '/__supplier_smoke/portal/supplier/purchase-orders', name: 'supplier.portal.purchase-orders', component: { render: () => h('p', 'Daftar PO Supplier') } },
    { path: '/__supplier_smoke/portal/supplier/dashboard', name: 'supplier.portal.dashboard', component: { render: () => h('p', 'Dashboard Supplier') } },
  ],
})

const pinia = createPinia()
const app = createApp({
  render: () => h('main', { class: 'min-h-screen bg-slate-100 p-3 sm:p-6' }, [h(RouterView), h(Feedback)]),
})
app.use(pinia).use(router)

const auth = useAuthStore(pinia)
auth.setAuth({
  id: 701,
  name: 'PT Pemasok Resin Utama',
  account_type: 'supplier',
  supplier_id: 88,
  roles: [],
  all_permissions: [],
}, null)

router.isReady().then(() => {
  window.__router = router
  app.mount('#app')
})
`

const server = await createServer({
  server: { host: '127.0.0.1', port: 0 },
  plugins: [
    {
      name: 'supplier-shipment-smoke',
      resolveId: (id) => (id === 'virtual:supplier-shipment-smoke' ? '\0supplier-shipment-smoke' : null),
      load: (id) => (id === '\0supplier-shipment-smoke' ? harness : null),
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          if (req.url && req.url.startsWith('/__supplier_smoke')) {
            res.setHeader('Content-Type', 'text/html')
            vite
              .transformIndexHtml(
                req.url,
                '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="/@id/virtual:supplier-shipment-smoke"></script></body></html>'
              )
              .then((html) => res.end(html))
              .catch(next)
            return
          }
          next()
        })
      },
    },
  ],
})

const toScaled = (val) => {
  const s = String(val ?? '0').trim()
  const [w, f = ''] = s.split('.')
  return BigInt(w || '0') * 10000n + BigInt(f.padEnd(4, '0').slice(0, 4))
}

const fromScaled = (bi) => {
  const whole = bi / 10000n
  const frac = (bi % 10000n).toString().padStart(4, '0')
  return `${whole.toString()}.${frac}`
}

const DEST_WH = {
  warehouse_id: 1,
  warehouse_code: 'WH-RM',
  warehouse_name: 'Gudang Bahan Baku',
  location_id: 11,
  location_code: 'RCV-01',
  location_name: 'Area Receiving 01',
}

function buildState() {
  const pos = new Map()
  const shipmentsByPo = new Map()
  const requestLedger = new Map() // key `${poId}:${uuid}` -> { canonicalBody, shipment }
  let nextShipmentId = 100

  const makePo = ({ id, po_number, status = 'acknowledged', destination = DEST_WH, needsVerify = false, items }) => {
    const po = {
      id,
      po_number,
      status,
      status_label: status === 'issued' ? 'Diterbitkan' : 'Dikonfirmasi Supplier',
      po_date: '2026-11-20',
      expected_delivery_date: '2026-11-28',
      acknowledged_at: status === 'acknowledged' ? '2026-11-21T08:00:00Z' : null,
      acknowledged_by_name: status === 'acknowledged' ? 'Bapak Hendra' : null,
      payment_terms: 'Net 30 Hari',
      delivery_address: 'Jl. Komersial Industri Blok A-9, Bekasi',
      company: { name: 'PT Padma Soode Indonesia' },
      supplier: { id: 88, name: 'PT Pemasok Resin Utama', contact_name: 'Bapak Hendra' },
      subtotal: 5000000,
      tax_rate: 11,
      tax_amount: 550000,
      shipping_cost: 0,
      total_amount: 5550000,
      receiving_destination_snapshot: destination,
      needs_destination_verification: needsVerify,
      items,
    }
    pos.set(id, po)
    shipmentsByPo.set(id, [])
    return po
  }

  // PO 501: 50 kg Resin ABS, starts unacknowledged (issued)
  makePo({
    id: 501,
    po_number: 'PO-2026-000501',
    status: 'issued',
    items: [
      {
        id: 1001,
        item_id: 10,
        item_name: 'Resin ABS Granule',
        item_specifications: 'Grade injection molding',
        brand: 'Chimei',
        fulfillment_type: 'goods',
        fulfillment_type_label: 'Barang',
        quantity: '50.0000',
        unit_id: 2,
        unit: { id: 2, code: 'KG', name: 'Kilogram' },
        unit_price: 100000,
        subtotal: 5000000,
        expected_delivery_date: '2026-11-28',
      },
    ],
  })

  // PO 502: 50 kg Resin ABS with 1 active 30 kg shipment (for separate cancellation test)
  makePo({
    id: 502,
    po_number: 'PO-2026-000502',
    status: 'acknowledged',
    items: [
      {
        id: 1002,
        item_id: 10,
        item_name: 'Resin ABS Granule',
        fulfillment_type: 'goods',
        fulfillment_type_label: 'Barang',
        quantity: '50.0000',
        unit_id: 2,
        unit: { id: 2, code: 'KG', name: 'Kilogram' },
        unit_price: 100000,
        subtotal: 5000000,
      },
    ],
  })
  shipmentsByPo.get(502).push({
    id: 10,
    shipment_number: 'SHP-2026-000010',
    status: 'active',
    status_label: 'Aktif',
    delivery_note_number: 'SJ-CANCEL-01',
    customs_document_number: 'BC-23-000111',
    shipping_carrier: 'Logistik Cepat',
    tracking_number: null,
    shipped_at: '2026-11-24T09:00:00Z',
    estimated_arrival_date: '2026-11-26',
    receiving_destination: DEST_WH,
    notes: 'Kiriman untuk uji batal',
    cancelled_at: null,
    cancellation_reason: null,
    items: [
      {
        id: 2010,
        purchase_order_item_id: 1002,
        item_name: 'Resin ABS Granule',
        unit_code: 'KG',
        unit_name: 'Kilogram',
        quantity_shipped: '30.0000',
        lots: [
          { id: 3010, lot_number: 'LOT-C-01', quantity: '12.5000' },
          { id: 3011, lot_number: 'LOT-C-02', quantity: '17.5000' },
        ],
      },
    ],
  })

  // PO 503: Pure Service PO
  makePo({
    id: 503,
    po_number: 'PO-2026-000503',
    status: 'acknowledged',
    destination: null,
    items: [
      {
        id: 1003,
        item_id: 20,
        item_name: 'Jasa Kalibrasi Mesin Molding',
        fulfillment_type: 'service',
        fulfillment_type_label: 'Jasa',
        quantity: '1.0000',
        unit_id: 9,
        unit: { id: 9, code: 'LOT', name: 'Paket' },
        unit_price: 3000000,
        subtotal: 3000000,
      },
    ],
  })

  // PO 504: Mixed PO (goods + service)
  makePo({
    id: 504,
    po_number: 'PO-2026-000504',
    status: 'acknowledged',
    items: [
      {
        id: 1004,
        item_id: 11,
        item_name: 'Resin Campuran PP',
        fulfillment_type: 'goods',
        fulfillment_type_label: 'Barang',
        quantity: '10.0000',
        unit_id: 2,
        unit: { id: 2, code: 'KG', name: 'Kilogram' },
        unit_price: 80000,
        subtotal: 800000,
      },
      {
        id: 1005,
        item_id: 21,
        item_name: 'Jasa Uji Lab Material',
        fulfillment_type: 'service',
        fulfillment_type_label: 'Jasa',
        quantity: '1.0000',
        unit_id: 9,
        unit: { id: 9, code: 'LOT', name: 'Paket' },
        unit_price: 500000,
        subtotal: 500000,
      },
    ],
  })

  // PO 505: Historical PO without receiving destination
  makePo({
    id: 505,
    po_number: 'PO-2026-000505',
    status: 'acknowledged',
    destination: null,
    needsVerify: true,
    items: [
      {
        id: 1006,
        item_id: 12,
        item_name: 'Baut Stainless M8',
        fulfillment_type: 'goods',
        fulfillment_type_label: 'Barang',
        quantity: '100.0000',
        unit_id: 1,
        unit: { id: 1, code: 'PCS', name: 'Pieces' },
        unit_price: 1500,
        subtotal: 150000,
      },
    ],
  })

  // PO 506: Mobile test PO (50 kg, acknowledged)
  makePo({
    id: 506,
    po_number: 'PO-2026-000506',
    status: 'acknowledged',
    items: [
      {
        id: 1007,
        item_id: 10,
        item_name: 'Resin ABS Granule',
        fulfillment_type: 'goods',
        fulfillment_type_label: 'Barang',
        quantity: '50.0000',
        unit_id: 2,
        unit: { id: 2, code: 'KG', name: 'Kilogram' },
        unit_price: 100000,
        subtotal: 5000000,
      },
    ],
  })

  // PO 507: Storage failure (zero POST) test PO
  makePo({
    id: 507,
    po_number: 'PO-2026-000507',
    status: 'acknowledged',
    items: [
      {
        id: 1008,
        item_id: 10,
        item_name: 'Resin ABS Granule',
        fulfillment_type: 'goods',
        fulfillment_type_label: 'Barang',
        quantity: '50.0000',
        unit_id: 2,
        unit: { id: 2, code: 'KG', name: 'Kilogram' },
        unit_price: 100000,
        subtotal: 5000000,
      },
    ],
  })

  // PO 508: Rejected retry (422) & conflict (409) persistence test PO
  makePo({
    id: 508,
    po_number: 'PO-2026-000508',
    status: 'acknowledged',
    items: [
      {
        id: 1009,
        item_id: 10,
        item_name: 'Resin ABS Granule',
        fulfillment_type: 'goods',
        fulfillment_type_label: 'Barang',
        quantity: '50.0000',
        unit_id: 2,
        unit: { id: 2, code: 'KG', name: 'Kilogram' },
        unit_price: 100000,
        subtotal: 5000000,
      },
    ],
  })

  // PO 509: Stale response after switching to another PO
  makePo({
    id: 509,
    po_number: 'PO-2026-000509',
    status: 'acknowledged',
    items: [
      {
        id: 1010,
        item_id: 10,
        item_name: 'Resin ABS Granule',
        fulfillment_type: 'goods',
        fulfillment_type_label: 'Barang',
        quantity: '50.0000',
        unit_id: 2,
        unit: { id: 2, code: 'KG', name: 'Kilogram' },
        unit_price: 100000,
        subtotal: 5000000,
      },
    ],
  })

  // PO 510: Late 502 from Shipment A must NOT overwrite Shipment B snapshot on same PO
  makePo({
    id: 510,
    po_number: 'PO-2026-000510',
    status: 'acknowledged',
    items: [
      {
        id: 1011,
        item_id: 10,
        item_name: 'Resin ABS Granule',
        fulfillment_type: 'goods',
        fulfillment_type_label: 'Barang',
        quantity: '50.0000',
        unit_id: 2,
        unit: { id: 2, code: 'KG', name: 'Kilogram' },
        unit_price: 100000,
        subtotal: 5000000,
      },
    ],
  })

  // PO 511: Late 201 without valid ID from Shipment C must NOT overwrite Shipment D snapshot on same PO
  makePo({
    id: 511,
    po_number: 'PO-2026-000511',
    status: 'acknowledged',
    items: [
      {
        id: 1012,
        item_id: 10,
        item_name: 'Resin ABS Granule',
        fulfillment_type: 'goods',
        fulfillment_type_label: 'Barang',
        quantity: '50.0000',
        unit_id: 2,
        unit: { id: 2, code: 'KG', name: 'Kilogram' },
        unit_price: 100000,
        subtotal: 5000000,
      },
    ],
  })

  // PO 512: P2 regression — 201 with data.id: true after commit must stay uncertain & recover via Coba Lagi
  makePo({
    id: 512,
    po_number: 'PO-2026-000512',
    status: 'acknowledged',
    items: [
      {
        id: 1013,
        item_id: 10,
        item_name: 'Resin ABS Granule',
        fulfillment_type: 'goods',
        fulfillment_type_label: 'Barang',
        quantity: '50.0000',
        unit_id: 2,
        unit: { id: 2, code: 'KG', name: 'Kilogram' },
        unit_price: 100000,
        subtotal: 5000000,
      },
    ],
  })

  function computeSummary(poId) {
    const po = pos.get(poId)
    const shipments = shipmentsByPo.get(poId) || []
    const activeShipments = shipments.filter((s) => s.status !== 'cancelled')
    const cancelledShipments = shipments.filter((s) => s.status === 'cancelled')

    const lines = po.items.map((item) => {
      const ordered = toScaled(item.quantity)
      let shipped = 0n
      if (item.fulfillment_type === 'goods') {
        for (const s of activeShipments) {
          for (const si of s.items) {
            if (Number(si.purchase_order_item_id) === Number(item.id)) {
              shipped += toScaled(si.quantity_shipped)
            }
          }
        }
      }
      const remaining = item.fulfillment_type === 'goods' ? (ordered > shipped ? ordered - shipped : 0n) : 0n
      const lineProgress =
        item.fulfillment_type !== 'goods'
          ? 'not_applicable'
          : shipped === 0n
            ? 'not_shipped'
            : remaining === 0n
              ? 'fully_shipped'
              : 'partially_shipped'
      const lineLabel = {
        not_applicable: 'Tidak perlu kirim',
        not_shipped: 'Belum dikirim',
        partially_shipped: 'Dikirim sebagian',
        fully_shipped: 'Dikirim lengkap',
      }[lineProgress]

      return {
        purchase_order_item_id: item.id,
        item_id: item.item_id,
        item_name: item.item_name,
        fulfillment_type: item.fulfillment_type,
        fulfillment_type_label: item.fulfillment_type_label,
        unit_id: item.unit_id,
        unit_code: item.unit?.code || '',
        unit_name: item.unit?.name || '',
        ordered_quantity: fromScaled(ordered),
        shipped_quantity: fromScaled(shipped),
        remaining_quantity: fromScaled(remaining),
        line_shipping_progress: lineProgress,
        line_shipping_progress_label: lineLabel,
      }
    })

    const goodsLines = lines.filter((l) => l.fulfillment_type === 'goods')
    const serviceLines = lines.filter((l) => l.fulfillment_type === 'service')
    let shippingProgress = 'not_applicable'
    if (goodsLines.length > 0) {
      const anyShipped = goodsLines.some((l) => toScaled(l.shipped_quantity) > 0n)
      const allDone = goodsLines.every((l) => toScaled(l.remaining_quantity) === 0n)
      shippingProgress = !anyShipped ? 'not_shipped' : allDone ? 'fully_shipped' : 'partially_shipped'
    }

    const shippingProgressLabel = {
      not_applicable: 'Tidak perlu pengiriman barang',
      not_shipped: 'Belum dikirim',
      partially_shipped: 'Dikirim sebagian',
      fully_shipped: 'Dikirim lengkap',
    }[shippingProgress]

    return {
      shipping_progress: shippingProgress,
      shipping_progress_label: shippingProgressLabel,
      goods_line_count: goodsLines.length,
      service_line_count: serviceLines.length,
      unclassified_line_count: 0,
      active_shipment_count: activeShipments.length,
      cancelled_shipment_count: cancelledShipments.length,
      lines,
    }
  }

  return { pos, shipmentsByPo, requestLedger, computeSummary, nextId: () => ++nextShipmentId }
}

let browser
try {
  await server.listen()
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_EXECUTABLE_PATH ? { executablePath: process.env.CHROME_EXECUTABLE_PATH } : {}),
  })
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  const state = buildState()

  let simulateLostResponseOnceOnPo501 = true
  let po508Attempt = 0
  let releasePo509Post = null
  const po509PostStarted = new Promise((resolve) => {
    globalThis.__markPo509PostStarted = resolve
  })
  const hiddenFromHistoryDeliveryNotes = new Set()
  const deferredByDeliveryNote = new Map() // delivery_note_number -> { startedResolve, startedPromise, releaseResolve, holdMode }
  function registerDeferred(deliveryNote, holdMode) {
    let startedResolve
    let releaseResolve
    const startedPromise = new Promise((r) => { startedResolve = r })
    const releasePromise = new Promise((r) => { releaseResolve = r })
    deferredByDeliveryNote.set(deliveryNote, { startedResolve, startedPromise, releaseResolve, releasePromise, holdMode })
    return deferredByDeliveryNote.get(deliveryNote)
  }
  const observedCreatePayloads = []

  async function installApiRoutes(page) {
    await page.route('**/api/v1/supplier-portal/purchase-orders/**', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const method = req.method()

      // Match /purchase-orders/:id/acknowledge
      const ackMatch = url.pathname.match(/\/purchase-orders\/(\d+)\/acknowledge$/)
      if (ackMatch && method === 'POST') {
        const poId = Number(ackMatch[1])
        const po = state.pos.get(poId)
        const body = req.postDataJSON() || {}
        po.status = 'acknowledged'
        po.status_label = 'Dikonfirmasi Supplier'
        po.acknowledged_at = '2026-11-24T10:00:00Z'
        po.acknowledged_by_name = body.acknowledged_by_name || 'Bapak Hendra'
        po.expected_delivery_date = body.expected_delivery_date || po.expected_delivery_date
        po.vendor_notes = body.vendor_notes || ''
        return route.fulfill({ status: 200, json: { success: true, data: po } })
      }

      // Match /purchase-orders/:id/shipments/:shipmentId/cancel
      const cancelMatch = url.pathname.match(/\/purchase-orders\/(\d+)\/shipments\/(\d+)\/cancel$/)
      if (cancelMatch && method === 'POST') {
        const poId = Number(cancelMatch[1])
        const shipmentId = Number(cancelMatch[2])
        const body = req.postDataJSON() || {}
        const reason = String(body.reason || '').trim()
        if (!reason) {
          return route.fulfill({
            status: 422,
            json: { message: 'Alasan pembatalan wajib diisi.', errors: { reason: ['Alasan wajib diisi.'] } },
          })
        }
        const list = state.shipmentsByPo.get(poId) || []
        const target = list.find((s) => Number(s.id) === shipmentId)
        if (!target) return route.fulfill({ status: 404, json: { message: 'Kiriman tidak ditemukan.' } })
        target.status = 'cancelled'
        target.status_label = 'Dibatalkan'
        target.cancelled_at = '2026-11-24T11:30:00Z'
        target.cancellation_reason = reason
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: { ...target, po_shipping_summary: state.computeSummary(poId) },
          },
        })
      }

      // Match /purchase-orders/:id/shipments
      const shipmentsMatch = url.pathname.match(/\/purchase-orders\/(\d+)\/shipments$/)
      if (shipmentsMatch) {
        const poId = Number(shipmentsMatch[1])
        const po = state.pos.get(poId)
        if (!po) return route.fulfill({ status: 404, json: { message: 'PO tidak ditemukan.' } })

        if (method === 'GET') {
          const visibleShipments = (state.shipmentsByPo.get(poId) || []).filter(
            (s) => !hiddenFromHistoryDeliveryNotes.has(s.delivery_note_number)
          )
          return route.fulfill({
            status: 200,
            json: {
              success: true,
              data: {
                purchase_order_id: po.id,
                po_number: po.po_number,
                status: po.status,
                receiving_destination: po.receiving_destination_snapshot,
                summary: state.computeSummary(poId),
                shipments: visibleShipments,
              },
            },
          })
        }

        if (method === 'POST') {
          const body = req.postDataJSON()
          observedCreatePayloads.push({ poId, body })

          // PO 508 scripted responses: attempt 1 -> 502, attempt 2 -> 422, attempt 3 -> 409
          if (poId === 508) {
            po508Attempt++
            if (po508Attempt === 1) {
              return route.fulfill({ status: 502, json: { message: 'Gateway timeout sementara.' } })
            }
            if (po508Attempt === 2) {
              return route.fulfill({
                status: 422,
                json: { message: 'Validasi retry sementara gagal.', errors: { 'items.0.quantity_shipped': ['Sisa kirim sedang diperbarui.'] } },
              })
            }
            return route.fulfill({
              status: 409,
              json: { message: 'Konflik UUID: transaksi dengan ID ini sudah berbeda isinya.' },
            })
          }

          // PO 509 deferred slow POST so test can navigate to another PO before response returns
          if (poId === 509) {
            globalThis.__markPo509PostStarted()
            await new Promise((resolve) => {
              releasePo509Post = resolve
            })
          }

          const uuid = String(body.client_request_id || '').toLowerCase()
          const ledgerKey = `${poId}:${uuid}`
          const canonical = JSON.stringify(body)

          if (state.requestLedger.has(ledgerKey)) {
            const existing = state.requestLedger.get(ledgerKey)
            if (existing.canonical === canonical) {
              return route.fulfill({
                status: 200,
                json: {
                  success: true,
                  message: 'Catatan pengiriman dengan UUID tersebut sudah tercatat sebelumnya.',
                  data: { ...existing.shipment, po_shipping_summary: state.computeSummary(poId) },
                },
              })
            }
            return route.fulfill({
              status: 409,
              json: { message: 'ID permintaan sudah digunakan dengan isi pengiriman berbeda.' },
            })
          }

          // Persist new shipment
          const id = state.nextId()
          const shipment = {
            id,
            shipment_number: `SHP-2026-000${id}`,
            ...(poId >= 510 ? { client_request_id: uuid } : {}),
            status: 'active',
            status_label: 'Aktif',
            delivery_note_number: body.delivery_note_number,
            customs_document_number: body.customs_document_number || null,
            shipping_carrier: body.shipping_carrier || null,
            tracking_number: body.tracking_number || null,
            shipped_at: body.shipped_at || '2026-11-24T11:00:00Z',
            estimated_arrival_date: body.estimated_arrival_date || null,
            receiving_destination: po.receiving_destination_snapshot,
            notes: body.notes || null,
            cancelled_at: null,
            cancellation_reason: null,
            items: (body.items || []).map((it, idx) => {
              const poItem = po.items.find((x) => Number(x.id) === Number(it.purchase_order_item_id))
              return {
                id: id * 10 + idx,
                purchase_order_item_id: it.purchase_order_item_id,
                unit_id: it.unit_id,
                item_name: poItem?.item_name || 'Material',
                unit_code: poItem?.unit?.code || 'KG',
                unit_name: poItem?.unit?.name || 'Kilogram',
                quantity_shipped: it.quantity_shipped,
                notes: it.notes || null,
                lots: (it.lots || []).map((l, lIdx) => ({ id: id * 100 + lIdx, ...l })),
              }
            }),
          }
          state.shipmentsByPo.get(poId).unshift(shipment)
          state.requestLedger.set(ledgerKey, { canonical, shipment })

          // Scripted deferred post-commit response (for late 502 / late 201-without-ID / held 201 tests)
          const deferred = deferredByDeliveryNote.get(body.delivery_note_number)
          if (deferred) {
            deferredByDeliveryNote.delete(body.delivery_note_number)
            deferred.startedResolve()
            await deferred.releasePromise
            if (deferred.holdMode === '502') {
              return route.fulfill({
                status: 502,
                json: { message: 'Gateway timeout terlambat setelah server commit.' },
              })
            }
            if (deferred.holdMode === '201-no-id') {
              return route.fulfill({
                status: 201,
                json: {
                  success: true,
                  message: 'Respons 201 tanpa ID kiriman valid.',
                  data: { shipment_number: shipment.shipment_number },
                },
              })
            }
            if (deferred.holdMode === '201-bool-id') {
              return route.fulfill({
                status: 201,
                json: {
                  success: true,
                  message: 'Respons 201 dengan boolean id: true (tidak valid).',
                  data: { id: true, shipment_number: shipment.shipment_number },
                },
              })
            }
          }

          // Simulate lost response AFTER server commit on PO 501 first attempt!
          if (poId === 501 && simulateLostResponseOnceOnPo501) {
            simulateLostResponseOnceOnPo501 = false
            return route.fulfill({
              status: 502,
              json: { message: 'Gateway timeout setelah server memproses permintaan.' },
            })
          }

          return route.fulfill({
            status: 201,
            json: {
              success: true,
              message: 'Pengiriman PO berhasil dicatat.',
              data: { ...shipment, po_shipping_summary: state.computeSummary(poId) },
            },
          })
        }
      }

      // Match /purchase-orders/:id
      const detailMatch = url.pathname.match(/\/purchase-orders\/(\d+)$/)
      if (detailMatch && method === 'GET') {
        const poId = Number(detailMatch[1])
        const po = state.pos.get(poId)
        if (!po) return route.fulfill({ status: 404, json: { message: 'PO tidak ditemukan.' } })
        return route.fulfill({ status: 200, json: { success: true, data: po } })
      }

      return route.fulfill({ status: 404, json: { message: 'Unhandled mock route' } })
    })
  }

  // =========================================================================
  // 1. DESKTOP (1440px): Acknowledge -> 30 kg (2 lots + BC) -> Lost Response
  //    -> Tab Refresh -> Retry (1 doc!) -> Reject 21 kg -> Accept 20 kg
  // =========================================================================
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await installApiRoutes(page)

    await page.goto(`${origin}/__supplier_smoke/portal/supplier/purchase-orders/501`)
    await page.getByText('PO-2026-000501').first().waitFor()

    // Commercial address and physical warehouse destination are both clearly separated
    await page.getByText('Alamat Pengiriman (Komersial)').waitFor()
    await page.getByText('Tujuan Penerimaan Gudang').waitFor()
    await page.getByText(/WH-RM/).first().waitFor()

    // Before acknowledging, Catat Pengiriman is NOT shown and guidance is displayed
    await page.getByText(/Konfirmasi kesanggupan pesanan \(PO\)/i).waitFor()
    const recordBtn = page.getByRole('button', { name: /Catat Pengiriman/i })
    assert.equal(await recordBtn.count(), 0)

    // Acknowledge PO
    await page.getByRole('button', { name: /Konfirmasi & Sanggupi Pesanan/i }).click()
    await page.getByRole('button', { name: /Ya, Lanjutkan|Konfirmasi/i }).last().click()
    await page.getByText('Pesanan Berhasil Dikonfirmasi!').waitFor()
    await page.getByRole('button', { name: /Mengerti|OK/i }).click()

    // After acknowledge reloads detail & shipments, Catat Pengiriman appears and is enabled
    await recordBtn.waitFor()
    assert.equal(await recordBtn.isDisabled(), false)

    // Open 3-step shipment modal
    await recordBtn.click()
    const dialog = page.getByRole('dialog')
    await dialog.getByText('Catat Pengiriman PO').waitFor()

    // Step 1: Surat Jalan + BC Referensi + optional details
    await dialog.locator('#shp-delivery-note').fill('SJ-ABS-001')
    await dialog.locator('#shp-customs-number').fill('BC-23-000555')
    await dialog.locator('summary').filter({ hasText: /Detail tambahan/i }).click()
    await dialog.locator('#shp-carrier').fill('Ekspedisi Nusantara')
    await dialog.getByRole('button', { name: /Lanjut pilih material/i }).click()

    // Step 2: Material 20 kg (out of 50 kg so remaining quota is ample to prove zero duplication!)
    // in two lots (7,5 kg + 12,5 kg)
    const qtyInput = dialog.locator('input[id^="qty-"]').first()
    await qtyInput.fill('20')
    await dialog.getByRole('button', { name: /Tambah lot/i }).click()
    await dialog.getByRole('button', { name: /Tambah lot/i }).click()
    const lotNumberInputs = dialog.locator('input[id^="lot-no-"]')
    const lotQtyInputs = dialog.locator('input[id^="lot-qty-"]')
    await lotNumberInputs.nth(0).fill('LOT-ABS-01')
    await lotQtyInputs.nth(0).fill('7,5')
    await lotNumberInputs.nth(1).fill('LOT-ABS-02')
    await lotQtyInputs.nth(1).fill('12,5')
    await dialog.getByRole('button', { name: /Tinjau ringkasan/i }).click()

    // Step 3: Summary -> Submit -> simulated 502 AFTER server commit!
    await dialog.getByText('SJ-ABS-001').waitFor()
    await dialog.getByText('BC-23-000555').waitFor()
    await dialog.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()

    // Dialog enters locked recovery state (uncertain outcome) — NO "Buat catatan baru" bypass button!
    await dialog.getByRole('alert').waitFor()
    await dialog.getByRole('button', { name: /Coba Lagi Kirim/i }).waitFor()
    assert.equal(await dialog.getByRole('button', { name: /Buat .*baru|UUID baru/i }).count(), 0)

    // Refresh tab to verify sessionStorage persistence across reload!
    await page.reload()
    await page.getByText('PO-2026-000501').first().waitFor()
    await page.getByText(/SJ-ABS-001/).first().waitFor()
    // Catat Pengiriman is locked while previous submission is unconfirmed
    assert.equal(await page.getByRole('button', { name: /Catat Pengiriman/i }).count(), 0)
    await page.getByRole('button', { name: /Coba Lagi/i }).first().click()

    // Recovery dialog opens and sends EXACT same UUID & payload -> 200 idempotent replay!
    const retryDialog = page.getByRole('dialog')
    await retryDialog.getByText(/Lanjutkan \/ Coba Lagi Kiriman/i).waitFor()
    assert.equal(await retryDialog.getByRole('button', { name: /Buat .*baru|UUID baru/i }).count(), 0)
    await retryDialog.getByRole('button', { name: /Coba Lagi Kirim/i }).click()

    await page.getByText('Pengiriman Sudah Tercatat').waitFor()
    await page.getByRole('button', { name: /Mengerti|OK/i }).click()

    // Assert exact same client_request_id & payload were sent on retry, and ONLY 1 shipment (20 kg) exists!
    assert.equal(observedCreatePayloads.length, 2)
    assert.equal(observedCreatePayloads[0].body.client_request_id, observedCreatePayloads[1].body.client_request_id)
    assert.deepEqual(observedCreatePayloads[0].body, observedCreatePayloads[1].body)
    assert.equal(state.shipmentsByPo.get(501).length, 1)

    // Verify UI displays 20 kg shipped, 30 kg remaining, BC-23-000555, and collapsible lot details
    const bodyTextAfterFirst = await page.locator('body').innerText()
    assert.match(bodyTextAfterFirst, /20\s*KG/i)
    assert.match(bodyTextAfterFirst, /30\s*KG/i)
    assert.match(bodyTextAfterFirst, /BC-23-000555/)
    await page.locator('details summary').filter({ hasText: /Rincian material|lot/i }).first().click()
    await page.getByText('LOT-ABS-01').waitFor()
    await page.getByText('LOT-ABS-02').waitFor()
    await page.getByText(/7,5/).first().waitFor()
    await page.getByText(/12,5/).first().waitFor()

    // Ship 10 kg next (now 30 kg shipped, 20 kg remaining), then reject 21 kg and accept 20 kg!
    await page.getByRole('button', { name: /Catat Pengiriman/i }).click()
    const dialogMid = page.getByRole('dialog')
    await dialogMid.locator('#shp-delivery-note').fill('SJ-ABS-001B')
    await dialogMid.getByRole('button', { name: /Lanjut pilih material/i }).click()
    await dialogMid.locator('input[id^="qty-"]').first().fill('10')
    await dialogMid.getByRole('button', { name: /Tinjau ringkasan/i }).click()
    await dialogMid.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()
    await page.getByText('Pengiriman Berhasil Dicatat').waitFor()
    await page.getByRole('button', { name: /Mengerti|OK/i }).click()

    await page.getByRole('button', { name: /Catat Pengiriman/i }).click()
    const dialog2 = page.getByRole('dialog')
    await dialog2.locator('#shp-delivery-note').fill('SJ-ABS-002')
    await dialog2.getByRole('button', { name: /Lanjut pilih material/i }).click()
    const qtyInput2 = dialog2.locator('input[id^="qty-"]').first()
    await qtyInput2.fill('21')
    await dialog2.getByRole('button', { name: /Tinjau ringkasan/i }).click()
    await dialog2.getByText(/melebihi sisa kirim/i).waitFor()

    await qtyInput2.fill('20')
    await dialog2.getByRole('button', { name: /Tinjau ringkasan/i }).click()
    await dialog2.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()
    await page.getByText('Pengiriman Berhasil Dicatat').waitFor()
    await page.getByRole('button', { name: /Mengerti|OK/i }).click()

    assert.equal(state.shipmentsByPo.get(501).length, 3)
    assert.equal(await page.getByRole('button', { name: /Catat Pengiriman/i }).count(), 0)
    assert.match(await page.locator('body').innerText(), /Dikirim lengkap/i)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // =========================================================================
  // 2. DESKTOP (1440px): Separate Cancellation Scenario (30 kg -> 50 kg)
  // =========================================================================
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await installApiRoutes(page)

    await page.goto(`${origin}/__supplier_smoke/portal/supplier/purchase-orders/502`)
    await page.getByText('SHP-2026-000010').waitFor()
    assert.match(await page.locator('body').innerText(), /20\s*KG/i)

    await page.getByRole('button', { name: /Batalkan kiriman/i }).click()
    const promptTextarea = page.locator('textarea').last()
    await promptTextarea.waitFor()
    await promptTextarea.fill('Salah input nomor surat jalan')
    await page.getByRole('button', { name: /Batalkan Kiriman/i }).last().click()

    await page.getByText('Pengiriman Dibatalkan').waitFor()
    await page.getByRole('button', { name: /Mengerti|OK/i }).click()

    const afterCancel = await page.locator('body').innerText()
    assert.match(afterCancel, /Dibatalkan/i)
    assert.match(afterCancel, /Salah input nomor surat jalan/i)
    assert.match(afterCancel, /50\s*KG/i)
    await page.getByRole('button', { name: /Catat Pengiriman/i }).waitFor()
    assert.equal(await page.getByRole('button', { name: /Catat Pengiriman/i }).isDisabled(), false)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // =========================================================================
  // 3. DESKTOP (1440px): Pure Service, Mixed PO, Historical Missing Destination
  // =========================================================================
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await installApiRoutes(page)

    // Pure service PO 503
    await page.goto(`${origin}/__supplier_smoke/portal/supplier/purchase-orders/503`)
    await page.getByText('PO-2026-000503').first().waitFor()
    assert.match(await page.locator('body').innerText(), /PO jasa murni/i)
    assert.equal(await page.getByRole('button', { name: /Catat Pengiriman/i }).count(), 0)

    // Mixed PO 504: only goods line selectable in shipment dialog
    await page.goto(`${origin}/__supplier_smoke/portal/supplier/purchase-orders/504`)
    await page.getByText('PO-2026-000504').first().waitFor()
    await page.getByRole('button', { name: /Catat Pengiriman/i }).click()
    const mixedDialog = page.getByRole('dialog')
    await mixedDialog.locator('#shp-delivery-note').fill('SJ-MIX-01')
    await mixedDialog.getByRole('button', { name: /Lanjut pilih material/i }).click()
    const step2Text = await mixedDialog.innerText()
    assert.match(step2Text, /Resin Campuran PP/)
    assert.doesNotMatch(step2Text, /Jasa Uji Lab Material/)
    await mixedDialog.getByRole('button', { name: /Tutup dialog/i }).click()

    // Historical PO 505 missing destination
    await page.goto(`${origin}/__supplier_smoke/portal/supplier/purchase-orders/505`)
    await page.getByText('PO-2026-000505').first().waitFor()
    assert.match(await page.locator('body').innerText(), /Purchasing/i)
    assert.equal(await page.getByRole('button', { name: /Catat Pengiriman/i }).count(), 0)

    assert.deepEqual(errors, [])
    await page.close()
  }

  // =========================================================================
  // 4. MOBILE (390px): Layout & End-to-End Recording with Lots & BC Reference
  // =========================================================================
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await installApiRoutes(page)

    await page.goto(`${origin}/__supplier_smoke/portal/supplier/purchase-orders/506`)
    await page.getByText('PO-2026-000506').first().waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false)

    await page.getByRole('button', { name: /Catat Pengiriman/i }).click()
    const mDialog = page.getByRole('dialog')
    await mDialog.locator('#shp-delivery-note').fill('SJ-MOB-001')
    await mDialog.locator('#shp-customs-number').fill('BC-23-000777')
    await mDialog.getByRole('button', { name: /Lanjut pilih material/i }).click()

    await mDialog.locator('input[id^="qty-"]').first().fill('30')
    await mDialog.getByRole('button', { name: /Tambah lot/i }).click()
    await mDialog.getByRole('button', { name: /Tambah lot/i }).click()
    await mDialog.locator('input[id^="lot-no-"]').nth(0).fill('MOB-LOT-1')
    await mDialog.locator('input[id^="lot-qty-"]').nth(0).fill('12,5')
    await mDialog.locator('input[id^="lot-no-"]').nth(1).fill('MOB-LOT-2')
    await mDialog.locator('input[id^="lot-qty-"]').nth(1).fill('17,5')
    await mDialog.getByRole('button', { name: /Tinjau ringkasan/i }).click()
    await mDialog.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()

    await page.getByText('Pengiriman Berhasil Dicatat').waitFor()
    await page.getByRole('button', { name: /Mengerti|OK/i }).click()

    assert.match(await page.locator('body').innerText(), /BC-23-000777/)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // =========================================================================
  // 5. DESKTOP: sessionStorage failure -> ZERO POST, inputs kept -> retry OK
  // =========================================================================
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await installApiRoutes(page)

    await page.goto(`${origin}/__supplier_smoke/portal/supplier/purchase-orders/507`)
    await page.getByText('PO-2026-000507').first().waitFor()
    await page.getByRole('button', { name: /Catat Pengiriman/i }).click()
    const sDialog = page.getByRole('dialog')
    await sDialog.locator('#shp-delivery-note').fill('SJ-STORAGE-FAIL')
    await sDialog.getByRole('button', { name: /Lanjut pilih material/i }).click()
    await sDialog.locator('input[id^="qty-"]').first().fill('15')
    await sDialog.getByRole('button', { name: /Tinjau ringkasan/i }).click()

    // Force sessionStorage.setItem to throw QuotaExceededError
    await page.evaluate(() => {
      window.__origSetItem = Storage.prototype.setItem
      Storage.prototype.setItem = function () {
        throw new DOMException('QuotaExceededError', 'QuotaExceededError')
      }
    })

    const countBefore = observedCreatePayloads.filter((p) => p.poId === 507).length
    await sDialog.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()
    await sDialog.getByRole('alert').getByText(/sessionStorage/i).waitFor()

    // ZERO POST requests sent and summary inputs preserved!
    assert.equal(observedCreatePayloads.filter((p) => p.poId === 507).length, countBefore)
    await sDialog.getByText('SJ-STORAGE-FAIL').waitFor()

    // Restore sessionStorage and click submit again -> now succeeds!
    await page.evaluate(() => {
      Storage.prototype.setItem = window.__origSetItem
    })
    await sDialog.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()
    await page.getByText('Pengiriman Berhasil Dicatat').waitFor()
    await page.getByRole('button', { name: /Mengerti|OK/i }).click()
    assert.equal(observedCreatePayloads.filter((p) => p.poId === 507).length, countBefore + 1)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // =========================================================================
  // 6. DESKTOP: Rejected retry (422) & 409 conflict keep snapshot locked
  // =========================================================================
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await installApiRoutes(page)

    await page.goto(`${origin}/__supplier_smoke/portal/supplier/purchase-orders/508`)
    await page.getByText('PO-2026-000508').first().waitFor()
    await page.getByRole('button', { name: /Catat Pengiriman/i }).click()
    const rDialog = page.getByRole('dialog')
    await rDialog.locator('#shp-delivery-note').fill('SJ-REJECT-RETRY')
    await rDialog.getByRole('button', { name: /Lanjut pilih material/i }).click()
    await rDialog.locator('input[id^="qty-"]').first().fill('20')
    await rDialog.getByRole('button', { name: /Tinjau ringkasan/i }).click()

    // Attempt 1 -> 502 uncertain
    await rDialog.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()
    await rDialog.getByRole('button', { name: /Coba Lagi Kirim/i }).waitFor()

    // Attempt 2 -> 422 rejected retry: snapshot MUST remain locked!
    await rDialog.getByRole('button', { name: /Coba Lagi Kirim/i }).click()
    await rDialog.getByRole('alert').getByText(/Sisa kirim sedang diperbarui/i).waitFor()
    assert.equal(await rDialog.getByRole('button', { name: /Buat .*baru|UUID baru/i }).count(), 0)
    const snapAfter422 = await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po508'))
    assert.ok(snapAfter422)

    // Attempt 3 -> 409 conflict: snapshot MUST remain preserved even after refresh!
    await rDialog.getByRole('button', { name: /Coba Lagi Kirim/i }).click()
    await rDialog.getByRole('alert').getByText(/Konflik UUID/i).waitFor()
    await page.reload()
    await page.getByText('PO-2026-000508').first().waitFor()
    await page.getByText(/SJ-REJECT-RETRY/).first().waitFor()
    assert.equal(await page.getByRole('button', { name: /Catat Pengiriman/i }).count(), 0)
    const snapAfterReload = await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po508'))
    assert.ok(snapAfterReload)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // =========================================================================
  // 7. DESKTOP: Stale response after switching to another PO
  // =========================================================================
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await installApiRoutes(page)

    await page.goto(`${origin}/__supplier_smoke/portal/supplier/purchase-orders/509`)
    await page.getByText('PO-2026-000509').first().waitFor()
    await page.getByRole('button', { name: /Catat Pengiriman/i }).click()
    const staleDialog = page.getByRole('dialog')
    await staleDialog.locator('#shp-delivery-note').fill('SJ-STALE-509')
    await staleDialog.getByRole('button', { name: /Lanjut pilih material/i }).click()
    await staleDialog.locator('input[id^="qty-"]').first().fill('10')
    await staleDialog.getByRole('button', { name: /Tinjau ringkasan/i }).click()

    // Start slow POST on PO 509 (deferred)
    await staleDialog.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()
    await po509PostStarted
    assert.ok(await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po509')))

    // Switch route to PO 506 BEFORE PO 509 POST finishes!
    await page.evaluate(() => window.__router.push('/__supplier_smoke/portal/supplier/purchase-orders/506'))
    await page.getByText('PO-2026-000506').first().waitFor()

    // Now release PO 509 POST -> resolves 201 with valid ID
    releasePo509Post()
    await page.waitForFunction(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po509') === null)

    // PO 506 MUST NOT show stale success dialog or stale banner from PO 509
    assert.equal(await page.getByText('Pengiriman Berhasil Dicatat').count(), 0)
    assert.equal(await page.getByText('SJ-STALE-509').count(), 0)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // =========================================================================
  // 8a. DESKTOP (P1): Late 502 from Shipment A must NOT overwrite Shipment B
  //     snapshot on the SAME PO, and B recovers via Coba Lagi -> 1 doc B
  // =========================================================================
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await installApiRoutes(page)

    const holdA = registerDeferred('SJ-LATE-A', '502')
    const holdB = registerDeferred('SJ-NEW-B', '502')

    // 1. Submit Shipment A (10 kg) on PO 510: server commits A and holds 502
    await page.goto(`${origin}/__supplier_smoke/portal/supplier/purchase-orders/510`)
    await page.getByText('PO-2026-000510').first().waitFor()
    await page.getByRole('button', { name: /Catat Pengiriman/i }).click()
    const dlgA = page.getByRole('dialog')
    await dlgA.locator('#shp-delivery-note').fill('SJ-LATE-A')
    await dlgA.getByRole('button', { name: /Lanjut pilih material/i }).click()
    await dlgA.locator('input[id^="qty-"]').first().fill('10')
    await dlgA.getByRole('button', { name: /Tinjau ringkasan/i }).click()
    await dlgA.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()
    await holdA.startedPromise

    // 2. Navigate via SPA to another PO (506), then back to PO 510 -> history confirms A & clears snapshot A
    await page.evaluate(() => window.__router.push('/__supplier_smoke/portal/supplier/purchase-orders/506'))
    await page.getByText('PO-2026-000506').first().waitFor()
    await page.evaluate(() => window.__router.push('/__supplier_smoke/portal/supplier/purchase-orders/510'))
    await page.getByText('Pengiriman Terkonfirmasi di Riwayat').waitFor()
    await page.getByRole('button', { name: /Mengerti|OK/i }).click()
    assert.equal(await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po510')), null)
    await page.getByRole('button', { name: /Catat Pengiriman/i }).waitFor()

    // 3. Start Shipment B (15 kg) on the SAME PO 510; hold B's response and capture B's snapshot
    await page.getByRole('button', { name: /Catat Pengiriman/i }).click()
    const dlgB = page.getByRole('dialog')
    await dlgB.locator('#shp-delivery-note').fill('SJ-NEW-B')
    await dlgB.getByRole('button', { name: /Lanjut pilih material/i }).click()
    await dlgB.locator('input[id^="qty-"]').first().fill('15')
    await dlgB.getByRole('button', { name: /Tinjau ringkasan/i }).click()
    await dlgB.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()
    await holdB.startedPromise

    const snapBRawBeforeLateA = await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po510'))
    assert.ok(snapBRawBeforeLateA)
    const snapBBeforeLateA = JSON.parse(snapBRawBeforeLateA)
    assert.equal(snapBBeforeLateA.payload.delivery_note_number, 'SJ-NEW-B')

    // Release A's late 502! B's UUID & full payload MUST stay identical and B's UI MUST stay active!
    holdA.releaseResolve()
    await page.waitForTimeout(200)

    const snapBRawAfterLateA = await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po510'))
    assert.ok(snapBRawAfterLateA)
    const snapBAfterLateA = JSON.parse(snapBRawAfterLateA)
    assert.equal(snapBAfterLateA.payload.client_request_id, snapBBeforeLateA.payload.client_request_id)
    assert.deepEqual(snapBAfterLateA.payload, snapBBeforeLateA.payload)
    // Dialog B must still be open & submitting (NOT errored by A's 502)
    assert.equal(await dlgB.getByRole('alert').count(), 0)
    await dlgB.getByText('SJ-NEW-B').waitFor()

    // 4. Release B's lost 502 after commit; hide B from history during refresh so browser uses Coba Lagi path
    hiddenFromHistoryDeliveryNotes.add('SJ-NEW-B')
    holdB.releaseResolve()
    await dlgB.getByRole('alert').waitFor()
    await dlgB.getByRole('button', { name: /Coba Lagi Kirim/i }).waitFor()

    await page.reload()
    await page.getByText('PO-2026-000510').first().waitFor()
    await page.getByText(/SJ-NEW-B/).first().waitFor()
    assert.equal(await page.getByRole('button', { name: /Catat Pengiriman/i }).count(), 0)

    // Retry B -> receives 200 replay with exact same UUID & payload -> EXACTLY 1 document B!
    hiddenFromHistoryDeliveryNotes.delete('SJ-NEW-B')
    await page.getByRole('button', { name: /Coba Lagi/i }).first().click()
    const retryDlgB = page.getByRole('dialog')
    await retryDlgB.getByRole('button', { name: /Coba Lagi Kirim/i }).click()
    await page.getByText('Pengiriman Sudah Tercatat').waitFor()
    await page.getByRole('button', { name: /Mengerti|OK/i }).click()

    const bPayloads = observedCreatePayloads.filter((p) => p.poId === 510 && p.body.delivery_note_number === 'SJ-NEW-B')
    assert.equal(bPayloads.length, 2)
    assert.equal(bPayloads[0].body.client_request_id, snapBBeforeLateA.payload.client_request_id)
    assert.equal(bPayloads[1].body.client_request_id, snapBBeforeLateA.payload.client_request_id)
    assert.deepEqual(bPayloads[0].body, bPayloads[1].body)
    const docsB = (state.shipmentsByPo.get(510) || []).filter((s) => s.delivery_note_number === 'SJ-NEW-B')
    assert.equal(docsB.length, 1)
    assert.equal((state.shipmentsByPo.get(510) || []).length, 2)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // =========================================================================
  // 8b. DESKTOP (P1): Late 201 without valid ID from Shipment C must NOT
  //     overwrite Shipment D snapshot on the SAME PO
  // =========================================================================
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await installApiRoutes(page)

    const holdC = registerDeferred('SJ-NOID-C', '201-no-id')
    const holdD = registerDeferred('SJ-NEW-D', '201')

    await page.goto(`${origin}/__supplier_smoke/portal/supplier/purchase-orders/511`)
    await page.getByText('PO-2026-000511').first().waitFor()
    await page.getByRole('button', { name: /Catat Pengiriman/i }).click()
    const dlgC = page.getByRole('dialog')
    await dlgC.locator('#shp-delivery-note').fill('SJ-NOID-C')
    await dlgC.getByRole('button', { name: /Lanjut pilih material/i }).click()
    await dlgC.locator('input[id^="qty-"]').first().fill('10')
    await dlgC.getByRole('button', { name: /Tinjau ringkasan/i }).click()
    await dlgC.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()
    await holdC.startedPromise

    // Switch via SPA away and back -> history confirms C and clears snapshot C
    await page.evaluate(() => window.__router.push('/__supplier_smoke/portal/supplier/purchase-orders/506'))
    await page.getByText('PO-2026-000506').first().waitFor()
    await page.evaluate(() => window.__router.push('/__supplier_smoke/portal/supplier/purchase-orders/511'))
    await page.getByText('Pengiriman Terkonfirmasi di Riwayat').waitFor()
    await page.getByRole('button', { name: /Mengerti|OK/i }).click()
    assert.equal(await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po511')), null)

    // Start Shipment D on the SAME PO 511 and hold D's response
    await page.getByRole('button', { name: /Catat Pengiriman/i }).click()
    const dlgD = page.getByRole('dialog')
    await dlgD.locator('#shp-delivery-note').fill('SJ-NEW-D')
    await dlgD.getByRole('button', { name: /Lanjut pilih material/i }).click()
    await dlgD.locator('input[id^="qty-"]').first().fill('15')
    await dlgD.getByRole('button', { name: /Tinjau ringkasan/i }).click()
    await dlgD.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()
    await holdD.startedPromise

    const snapDRawBeforeLateC = await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po511'))
    assert.ok(snapDRawBeforeLateC)
    const snapDBeforeLateC = JSON.parse(snapDRawBeforeLateC)
    assert.equal(snapDBeforeLateC.payload.delivery_note_number, 'SJ-NEW-D')

    // Release C's late 201-without-ID response -> D's UUID & full payload MUST remain identical and UI D active!
    holdC.releaseResolve()
    await page.waitForTimeout(200)

    const snapDRawAfterLateC = await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po511'))
    assert.ok(snapDRawAfterLateC)
    const snapDAfterLateC = JSON.parse(snapDRawAfterLateC)
    assert.equal(snapDAfterLateC.payload.client_request_id, snapDBeforeLateC.payload.client_request_id)
    assert.deepEqual(snapDAfterLateC.payload, snapDBeforeLateC.payload)
    assert.equal(await dlgD.getByRole('alert').count(), 0)
    await dlgD.getByText('SJ-NEW-D').waitFor()

    // Release D's valid 201 -> succeeds cleanly
    holdD.releaseResolve()
    await page.getByText('Pengiriman Berhasil Dicatat').waitFor()
    await page.getByRole('button', { name: /Mengerti|OK/i }).click()
    assert.equal(await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po511')), null)
    assert.equal((state.shipmentsByPo.get(511) || []).length, 2)
    assert.deepEqual(errors, [])
    await page.close()
  }

  // =========================================================================
  // 8c. DESKTOP (P2): 201 with data.id: true after server commit MUST NOT
  //     succeed or clear snapshot; refresh + Coba Lagi -> 200 valid ID -> 1 doc
  // =========================================================================
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await installApiRoutes(page)

    const holdBool = registerDeferred('SJ-BOOL-ID', '201-bool-id')

    await page.goto(`${origin}/__supplier_smoke/portal/supplier/purchase-orders/512`)
    await page.getByText('PO-2026-000512').first().waitFor()
    await page.getByRole('button', { name: /Catat Pengiriman/i }).click()
    const dlgBool = page.getByRole('dialog')
    await dlgBool.locator('#shp-delivery-note').fill('SJ-BOOL-ID')
    await dlgBool.getByRole('button', { name: /Lanjut pilih material/i }).click()
    await dlgBool.locator('input[id^="qty-"]').first().fill('20')
    await dlgBool.getByRole('button', { name: /Tinjau ringkasan/i }).click()
    await dlgBool.getByRole('button', { name: /Kirim Catatan Pengiriman/i }).click()
    await holdBool.startedPromise

    const snapBeforeBoolRaw = await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po512'))
    assert.ok(snapBeforeBoolRaw)
    const snapBeforeBool = JSON.parse(snapBeforeBoolRaw)

    // Release 201 with data.id: true AFTER server committed the shipment
    hiddenFromHistoryDeliveryNotes.add('SJ-BOOL-ID')
    holdBool.releaseResolve()

    // Must NOT show success toast, must keep dialog in uncertain state with Coba Lagi, and keep snapshot!
    await dlgBool.getByRole('alert').waitFor()
    await dlgBool.getByRole('button', { name: /Coba Lagi Kirim/i }).waitFor()
    assert.equal(await page.getByText('Pengiriman Berhasil Dicatat').count(), 0)
    const snapAfterBoolRaw = await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po512'))
    assert.ok(snapAfterBoolRaw)
    assert.deepEqual(JSON.parse(snapAfterBoolRaw).payload, snapBeforeBool.payload)

    // Refresh while hidden from history to prove Coba Lagi retry path
    await page.reload()
    await page.getByText('PO-2026-000512').first().waitFor()
    await page.getByText(/SJ-BOOL-ID/).first().waitFor()
    assert.equal(await page.getByRole('button', { name: /Catat Pengiriman/i }).count(), 0)

    // Retry -> sends identical UUID & payload, gets 200 with valid integer ID, clears snapshot, 1 document total!
    hiddenFromHistoryDeliveryNotes.delete('SJ-BOOL-ID')
    await page.getByRole('button', { name: /Coba Lagi/i }).first().click()
    const retryBoolDlg = page.getByRole('dialog')
    await retryBoolDlg.getByRole('button', { name: /Coba Lagi Kirim/i }).click()

    await page.getByText('Pengiriman Sudah Tercatat').waitFor()
    await page.getByRole('button', { name: /Mengerti|OK/i }).click()

    assert.equal(await page.evaluate(() => sessionStorage.getItem('supplierPortal.poShipment.pending.v1:a701:po512')), null)
    const boolPayloads = observedCreatePayloads.filter((p) => p.poId === 512 && p.body.delivery_note_number === 'SJ-BOOL-ID')
    assert.equal(boolPayloads.length, 2)
    assert.equal(boolPayloads[0].body.client_request_id, snapBeforeBool.payload.client_request_id)
    assert.equal(boolPayloads[1].body.client_request_id, snapBeforeBool.payload.client_request_id)
    assert.deepEqual(boolPayloads[0].body, boolPayloads[1].body)
    assert.equal((state.shipmentsByPo.get(512) || []).length, 1)
    assert.deepEqual(errors, [])
    await page.close()
  }

  console.log('PASS supplierPurchaseOrderShipment.smoke.mjs (desktop 1440px + mobile 390px: acknowledge, 20kg/50kg lost-response reload retry 1 doc, 21kg reject/20kg accept, 30kg cancel -> 50kg, storage failure 0 POST, rejected retry & 409 lock, stale PO switch guard, P1 late-502 & late-201-no-id, P2 201-bool-id retry -> 1 doc, pure service, mixed PO, historical missing destination)')
} finally {
  if (browser) await browser.close()
  await server.close()
}
