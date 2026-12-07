// Targeted Playwright smoke & regression suite for Inventory Sprint 7 Fase 5 — UI Transfer Antargudang.
// NOTE: Uses an in-process Vite fixture API simulating Laravel Sprint 7 Fase 2–4 contracts.
// Real Vue -> Laravel -> MySQL 8.0.46 UAT is scheduled for Sprint 7 Fase 6.

import assert from 'node:assert/strict'
import { createServer } from 'vite'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')

const harness = `
import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createWebHistory, RouterView } from 'vue-router'
import { registerRouterGuards } from '/src/routers/guards.js'
import { inventoryRoutes } from '/src/routers/modules/inventory.routes.js'
import { useAuthStore } from '/src/stores/auth.js'
import api from '/src/services/api.js'
import '/src/style.css'

api.defaults.baseURL = location.origin

const placeholder = (label) => ({ render: () => h('div', { class: 'p-6 text-sm text-slate-700', 'data-testid': 'placeholder' }, label) })

const stockRoutes = inventoryRoutes[0].children.map((child) => ({
    ...child,
    path: child.path ? '/inventory/' + child.path : '/inventory',
}))

const router = createRouter({
    history: createWebHistory(),
    routes: [
        { path: '/', name: 'user.dashboard', component: placeholder('Dashboard Fallback'), meta: { requiresAuth: true } },
        { path: '/login', name: 'login', component: placeholder('Login'), meta: { guest: true } },
        ...stockRoutes,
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
window.getRouteSnapshot = () => ({
    name: router.currentRoute.value.name,
    path: router.currentRoute.value.path,
    query: { ...router.currentRoute.value.query },
})

app.use(router)
await router.isReady()
app.mount('#app')
`

function makeUser(id, { companyId = 1, roles = [], permissions = [], assignedWarehouses = [], name = 'User Uji' } = {}) {
    return {
        id,
        name,
        account_type: 'employee',
        roles,
        permissions,
        all_permissions: permissions,
        assigned_warehouses: assignedWarehouses,
        employee: {
            id: id + 100,
            company_id: companyId,
            name,
            is_active: true,
            company: { id: companyId, code: companyId === 1 ? 'CMP-A' : 'CMP-B', name: companyId === 1 ? 'PT Gudang A' : 'PT Gudang B' },
        },
    }
}

function createFixture() {
    const warehouses = {
        1: [
            { id: 10, code: 'WH-A', name: 'Gudang Utama A', is_active: true },
            { id: 20, code: 'WH-B', name: 'Gudang Cabang B', is_active: true },
        ],
    }

    const locations = {
        10: [
            { id: 101, warehouse_id: 10, code: 'RM-A', name: 'Bahan Baku A', type: 'raw_material', is_active: true },
            { id: 102, warehouse_id: 10, code: 'TR-A', name: 'Transit Gudang A', type: 'transit', is_active: true },
        ],
        20: [
            { id: 201, warehouse_id: 20, code: 'RM-B', name: 'Bahan Baku B', type: 'raw_material', is_active: true },
        ],
    }

    const items = [
        { item: { id: 501, code: 'RESIN-01', name: 'Resin ABS' }, unit: { id: 1, code: 'KG', name: 'Kilogram' }, allows_fraction: true },
        { item: { id: 502, code: 'BOLT-01', name: 'Baut M8' }, unit: { id: 2, code: 'PCS', name: 'Pieces' }, allows_fraction: false },
    ]

    const state = {
        activeActor: { role: 'full_both', canViewLedger: true, assignedWarehouses: [10, 20], perms: ['warehouse-master.read', 'inter-warehouse-transfers.read', 'inter-warehouse-transfers.dispatch', 'inter-warehouse-transfers.receive', 'inter-warehouse-transfers.reverse'] },
        balances: {
            101: 10, // Origin RM-A: 10 kg
            102: 0,  // Transit TR-A: 0 kg
            201: 0,  // Dest RM-B: 0 kg
        },
        nextTransferId: 1,
        nextLineId: 1000,
        nextReceiptId: 1,
        nextPostingId: 700,
        nextReversalId: 900,
        transfers: new Map(),
        receipts: new Map(),
        postings: new Map(),
        // Fault injection & counters
        postCounts: { create: 0, patch: 0, dispatch: 0, receive: 0, reverseReceipt: 0, reverseDispatch: 0 },
        warehouseRequests: 0,
        balanceRequests: 0,
        injectNext: null, // { endpoint, mode: '503_after_commit' | '503_before_commit' | '409' | '422' | '403' | '404' | 'hold_then_commit' }
        heldPromise: null,
        heldResolve: null,
        extraPaginationRows: false,
    }

    function computeLines(transfer) {
        const hasDispatched = ['in_transit', 'partially_received', 'completed'].includes(transfer.status)
        return transfer.rawLines.map((line) => {
            const planned = Number(line.quantity).toFixed(4)
            const shipped = hasDispatched ? planned : '0.0000'
            let received = 0
            if (hasDispatched) {
                for (const rec of state.receipts.values()) {
                    if (rec.transfer_id === transfer.id && rec.status === 'posted') {
                        for (const rl of rec.lines) {
                            if (rl.transfer_line_id === line.id) received += Number(rl.quantity)
                        }
                    }
                }
            }
            const remaining = hasDispatched ? Math.max(0, Number(shipped) - received) : 0
            const itemDef = items.find((i) => i.item.id === line.item_id)
            return {
                id: line.id,
                transfer_id: transfer.id,
                item_id: line.item_id,
                item: itemDef.item,
                unit_id: itemDef.unit.id,
                unit: itemDef.unit,
                quantity: planned,
                planned_quantity: planned,
                shipped_quantity: shipped,
                received_quantity: received.toFixed(4),
                remaining_quantity: remaining.toFixed(4),
            }
        })
    }

    function hasActiveReceipts(transferId) {
        for (const rec of state.receipts.values()) {
            if (rec.transfer_id === transferId && rec.status === 'posted') return true
        }
        return false
    }

    function formatTransfer(t) {
        const actor = state.activeActor
        const canViewLedger = actor.canViewLedger
        const assignedSrc = actor.assignedWarehouses.includes(t.source_warehouse_id)
        const assignedDest = actor.assignedWarehouses.includes(t.destination_warehouse_id)
        const canDispatchPerm = actor.perms.includes('inter-warehouse-transfers.dispatch')
        const canReceivePerm = actor.perms.includes('inter-warehouse-transfers.receive')
        const canReversePerm = actor.perms.includes('inter-warehouse-transfers.reverse')

        const canEdit = t.status === 'draft' && canDispatchPerm && assignedSrc
        const canCancel = canEdit
        const canDispatch = canEdit
        const canReceive = ['in_transit', 'partially_received'].includes(t.status) && canReceivePerm && assignedDest
        const canReverse = t.status === 'in_transit' && !hasActiveReceipts(t.id) && canReversePerm && assignedSrc

        return {
            id: t.id,
            company_id: t.company_id,
            transfer_number: t.transfer_number,
            status: t.status,
            version: t.version,
            client_request_id: t.client_request_id,
            source_warehouse_id: t.source_warehouse_id,
            source_warehouse: warehouses[1].find((w) => w.id === t.source_warehouse_id),
            source_location_id: t.source_location_id,
            source_location: locations[10].find((l) => l.id === t.source_location_id),
            destination_warehouse_id: t.destination_warehouse_id,
            destination_warehouse: warehouses[1].find((w) => w.id === t.destination_warehouse_id),
            destination_location_id: t.destination_location_id,
            destination_location: locations[20].find((l) => l.id === t.destination_location_id),
            transit_location_id: t.transit_location_id,
            transit_location: t.transit_location_id ? locations[10].find((l) => l.id === t.transit_location_id) : null,
            note: t.note,
            created_by: 1,
            created_by_user: { id: 1, name: 'Petugas Gudang A' },
            dispatch_client_request_id: t.dispatch_client_request_id,
            dispatch_reference: t.dispatch_reference,
            dispatched_by: t.dispatched_by,
            dispatched_by_user: t.dispatched_by ? { id: 1, name: 'Petugas Gudang A' } : null,
            dispatched_at: t.dispatched_at,
            reversal_client_request_id: t.reversal_client_request_id,
            can_edit: canEdit,
            can_cancel: canCancel,
            can_dispatch: canDispatch,
            can_receive: canReceive,
            can_reverse: canReverse,
            can_view_ledger: canViewLedger,
            dispatch_stock_posting_id: canViewLedger ? t.dispatch_stock_posting_id : null,
            stock_reversal_id: canViewLedger ? t.stock_reversal_id : null,
            lines: computeLines(t),
            created_at: t.created_at,
            updated_at: t.updated_at,
        }
    }

    function formatReceipt(rec) {
        const t = state.transfers.get(rec.transfer_id)
        const actor = state.activeActor
        const canViewLedger = actor.canViewLedger
        const canReverse = rec.status === 'posted'
            && actor.perms.includes('inter-warehouse-transfers.reverse')
            && actor.assignedWarehouses.includes(t.destination_warehouse_id)

        return {
            id: rec.id,
            company_id: rec.company_id,
            transfer_id: rec.transfer_id,
            transfer_version: t.version,
            transfer_status: t.status,
            receipt_number: rec.receipt_number,
            status: rec.status,
            client_request_id: rec.client_request_id,
            note: rec.note,
            received_by: 2,
            received_by_user: { id: 2, name: 'Petugas Gudang B' },
            received_at: rec.received_at,
            reversal_client_request_id: rec.reversal_client_request_id,
            reversal_reason: rec.reversal_reason,
            can_reverse: canReverse,
            can_view_ledger: canViewLedger,
            stock_posting_id: canViewLedger ? rec.stock_posting_id : null,
            stock_reversal_id: canViewLedger ? rec.stock_reversal_id : null,
            reversal_stock_posting_id: canViewLedger ? rec.reversal_stock_posting_id : null,
            lines: rec.lines.map((rl) => {
                const tl = t.rawLines.find((x) => x.id === rl.transfer_line_id)
                const itemDef = items.find((i) => i.item.id === tl.item_id)
                return {
                    id: rl.id,
                    receipt_id: rec.id,
                    transfer_line_id: rl.transfer_line_id,
                    item_id: tl.item_id,
                    item: itemDef.item,
                    unit_id: itemDef.unit.id,
                    unit: itemDef.unit,
                    quantity: Number(rl.quantity).toFixed(4),
                }
            }),
            created_at: rec.created_at,
            updated_at: rec.updated_at,
        }
    }

    function recalcTransferStatus(t) {
        const lines = computeLines(t)
        let totalReceived = 0
        let totalRemaining = 0
        for (const l of lines) {
            totalReceived += Number(l.received_quantity)
            totalRemaining += Number(l.remaining_quantity)
        }
        if (totalRemaining <= 0) t.status = 'completed'
        else if (totalReceived > 0) t.status = 'partially_received'
        else t.status = 'in_transit'
    }

    async function handleApi(req, res) {
        const url = new URL(req.url, 'http://127.0.0.1')
        const pathname = url.pathname
        const method = req.method
        let body = {}
        if (method === 'POST' || method === 'PATCH' || method === 'PUT') {
            const chunks = []
            for await (const c of req) chunks.push(c)
            const raw = Buffer.concat(chunks).toString('utf8')
            if (raw) body = JSON.parse(raw)
        }

        const send = (status, data) => {
            res.statusCode = status
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify(data))
        }

        // Companies & master lookups
        if (pathname === '/api/v1/companies/search') {
            return send(200, { data: [{ id: 1, code: 'CMP-A', name: 'PT Gudang A' }] })
        }
        if (pathname === '/api/v1/inventory/companies/1/warehouses') {
            state.warehouseRequests++
            if (!state.activeActor.canViewLedger) return send(403, { message: 'Forbidden warehouses' })
            return send(200, { data: warehouses[1] })
        }
        const locMatch = pathname.match(/^\/api\/v1\/inventory\/companies\/1\/warehouses\/(\d+)\/locations$/)
        if (locMatch) {
            return send(200, { data: locations[Number(locMatch[1])] || [] })
        }
        if (pathname === '/api/v1/inventory/companies/1/stock-items') {
            return send(200, { data: items })
        }
        if (pathname === '/api/v1/inventory/companies/1/stock-balances') {
            state.balanceRequests++
            return send(200, {
                data: [
                    { item: items[0].item, unit: items[0].unit, warehouse: warehouses[1][0], location: locations[10][0], quantity: state.balances[101].toFixed(4) },
                    { item: items[0].item, unit: items[0].unit, warehouse: warehouses[1][0], location: locations[10][1], quantity: state.balances[102].toFixed(4) },
                    { item: items[0].item, unit: items[0].unit, warehouse: warehouses[1][1], location: locations[20][0], quantity: state.balances[201].toFixed(4) },
                ],
                meta: { current_page: 1, last_page: 1, per_page: 25, total: 3, from: 1, to: 3 },
            })
        }
        if (pathname === '/api/v1/inventory/companies/1/stock-postings') {
            const srcFilter = url.searchParams.get('source_type')
            const list = Array.from(state.postings.values()).filter((p) => !srcFilter || p.source_type === srcFilter)
            return send(200, { data: list, meta: { current_page: 1, last_page: 1, per_page: 25, total: list.length, from: list.length ? 1 : 0, to: list.length } })
        }
        const postingMatch = pathname.match(/^\/api\/v1\/inventory\/companies\/1\/stock-postings\/(\d+)$/)
        if (postingMatch) {
            const p = state.postings.get(Number(postingMatch[1]))
            return p ? send(200, { data: p }) : send(404, { message: 'Posting tidak ditemukan.' })
        }

        // === INTER-WAREHOUSE TRANSFERS ===
        const iwtBase = '/api/v1/inventory/companies/1/inter-warehouse-transfers'

        // GET / (list)
        if (pathname === iwtBase && method === 'GET') {
            if (state.injectNext?.endpoint === 'list' && state.injectNext.mode === '403') {
                state.injectNext = null
                return send(403, { message: 'Anda tidak memiliki izin membaca transfer antargudang.' })
            }
            const statusFilter = url.searchParams.get('status')
            const srcFilter = url.searchParams.get('source_warehouse_id')
            const destFilter = url.searchParams.get('destination_warehouse_id')
            const uuidFilter = url.searchParams.get('client_request_id')
            if (uuidFilter && state.forceReconcileGet503) {
                return send(503, { message: 'GET rekonsiliasi 503 tersimulasi.' })
            }
            const page = Number(url.searchParams.get('page') || 1)
            const perPage = Number(url.searchParams.get('per_page') || 25)

            let list = Array.from(state.transfers.values()).sort((a, b) => b.id - a.id).map(formatTransfer)
            if (state.extraPaginationRows && !uuidFilter && !statusFilter && !srcFilter && !destFilter) {
                for (let k = 1; k <= 26; k++) {
                    list.push({
                        ...formatTransfer(Array.from(state.transfers.values())[0]),
                        id: 500 + k,
                        transfer_number: `IWT-2026-0005${String(k).padStart(2, '0')}`,
                    })
                }
            }
            if (statusFilter) list = list.filter((r) => r.status === statusFilter)
            if (srcFilter) list = list.filter((r) => r.source_warehouse_id === Number(srcFilter))
            if (destFilter) list = list.filter((r) => r.destination_warehouse_id === Number(destFilter))
            if (uuidFilter) list = list.filter((r) => r.client_request_id === uuidFilter.toLowerCase())

            const total = list.length
            const slice = list.slice((page - 1) * perPage, page * perPage)
            return send(200, {
                data: slice,
                meta: {
                    current_page: page,
                    last_page: Math.max(1, Math.ceil(total / perPage)),
                    per_page: perPage,
                    total,
                    from: slice.length ? (page - 1) * perPage + 1 : 0,
                    to: slice.length ? (page - 1) * perPage + slice.length : 0,
                },
            })
        }

        // POST / (create draft)
        if (pathname === iwtBase && method === 'POST') {
            state.postCounts.create++
            const existing = Array.from(state.transfers.values()).find((t) => t.client_request_id === body.client_request_id)
            if (existing) return send(200, { data: formatTransfer(existing) })

            const id = state.nextTransferId++
            const t = {
                id,
                company_id: 1,
                transfer_number: `IWT-2026-${String(id).padStart(6, '0')}`,
                status: 'draft',
                version: 1,
                client_request_id: body.client_request_id,
                source_warehouse_id: 10,
                source_location_id: body.source_location_id,
                destination_warehouse_id: 20,
                destination_location_id: body.destination_location_id,
                transit_location_id: null,
                note: body.note ?? null,
                dispatch_client_request_id: null,
                dispatch_reference: null,
                dispatched_by: null,
                dispatched_at: null,
                dispatch_stock_posting_id: null,
                reversal_client_request_id: null,
                stock_reversal_id: null,
                rawLines: body.lines.map((l) => ({ id: state.nextLineId++, item_id: l.item_id, quantity: l.quantity })),
                created_at: '2026-12-02T09:00:00Z',
                updated_at: '2026-12-02T09:00:00Z',
            }
            state.transfers.set(id, t)
            return send(201, { data: formatTransfer(t) })
        }

        // GET /{id}
        const showMatch = pathname.match(/^\/api\/v1\/inventory\/companies\/1\/inter-warehouse-transfers\/(\d+)$/)
        if (showMatch && method === 'GET') {
            if (state.injectNext?.endpoint === 'show' && state.injectNext.mode === '404') {
                state.injectNext = null
                return send(404, { message: 'Transfer antargudang tidak ditemukan.' })
            }
            if (state.injectNext?.endpoint === 'show' && state.injectNext.mode === '503') {
                state.injectNext = null
                return send(503, { message: 'Layanan sementara tidak tersedia saat memeriksa status draft.' })
            }
            const t = state.transfers.get(Number(showMatch[1]))
            return t ? send(200, { data: formatTransfer(t) }) : send(404, { message: 'Transfer tidak ditemukan.' })
        }

        // PATCH /{id}
        if (showMatch && method === 'PATCH') {
            state.postCounts.patch++
            const t = state.transfers.get(Number(showMatch[1]))
            if (!t) return send(404, { message: 'Transfer tidak ditemukan.' })
            if (state.injectNext?.endpoint === 'patch' && state.injectNext.mode === '409') {
                state.injectNext = null
                return send(409, { message: 'Versi dokumen sudah berubah oleh pengguna lain.' })
            }
            if (state.injectNext?.endpoint === 'patch' && state.injectNext.mode === '503_before_commit') {
                state.injectNext = null
                return send(503, { message: 'Gateway Timeout sebelum PATCH commit' })
            }
            if (Number(body.expected_version) !== t.version || t.status !== 'draft') {
                return send(409, { message: 'Versi atau status draft sudah berubah.' })
            }
            if (body.status === 'cancelled') {
                t.status = 'cancelled'
                t.version++
                return send(200, { data: formatTransfer(t) })
            }
            t.note = body.note ?? null
            t.rawLines = body.lines.map((l) => ({ id: state.nextLineId++, item_id: l.item_id, quantity: l.quantity }))
            t.version++
            if (state.injectNext?.endpoint === 'patch' && state.injectNext.mode === '503_after_commit') {
                state.injectNext = null
                return send(503, { message: 'Respons hilang setelah PATCH commit' })
            }
            return send(200, { data: formatTransfer(t) })
        }

        // POST /{id}/dispatch
        const dispatchMatch = pathname.match(/^\/api\/v1\/inventory\/companies\/1\/inter-warehouse-transfers\/(\d+)\/dispatch$/)
        if (dispatchMatch && method === 'POST') {
            state.postCounts.dispatch++
            const t = state.transfers.get(Number(dispatchMatch[1]))
            if (!t) return send(404, { message: 'Transfer tidak ditemukan.' })

            if (state.injectNext?.endpoint === 'dispatch' && state.injectNext.mode === 'hold_then_commit') {
                state.injectNext = null
                await new Promise((resolve) => { state.heldResolve = resolve })
            }

            if (state.injectNext?.endpoint === 'dispatch' && state.injectNext.mode === '503_before_commit') {
                state.injectNext = null
                return send(503, { message: 'Gateway Timeout sebelum commit' })
            }
            if (state.injectNext?.endpoint === 'dispatch' && state.injectNext.mode === '422') {
                state.injectNext = null
                return send(422, { message: 'Saldo lokasi asal tidak mencukupi.' })
            }

            // Replay check
            if (t.dispatch_client_request_id === body.client_request_id) {
                return send(200, { data: formatTransfer(t) })
            }
            if (Number(body.expected_version) !== t.version || t.status !== 'draft') {
                return send(409, { message: 'Versi atau status transfer sudah berubah.' })
            }

            const qty = t.rawLines.reduce((sum, l) => sum + Number(l.quantity), 0)
            state.balances[101] -= qty
            state.balances[102] += qty
            const postingId = ++state.nextPostingId
            t.status = 'in_transit'
            t.version++
            t.transit_location_id = 102
            t.dispatch_client_request_id = body.client_request_id
            t.dispatch_reference = body.dispatch_reference ?? null
            t.dispatched_by = 1
            t.dispatched_at = '2026-12-02T09:10:00Z'
            t.dispatch_stock_posting_id = postingId
            state.postings.set(postingId, {
                id: postingId,
                source_type: 'stock_inter_warehouse_dispatch',
                source_id: t.id,
                posted_at: t.dispatched_at,
                movements: [
                    { id: 1, item: items[0].item, unit: items[0].unit, warehouse: warehouses[1][0], location: locations[10][0], quantity_delta: (-qty).toFixed(4) },
                    { id: 2, item: items[0].item, unit: items[0].unit, warehouse: warehouses[1][0], location: locations[10][1], quantity_delta: qty.toFixed(4) },
                ],
            })

            if (state.injectNext?.endpoint === 'dispatch' && state.injectNext.mode === '503_after_commit') {
                state.injectNext = null
                return send(503, { message: 'Respons hilang setelah server commit' })
            }
            return send(200, { data: formatTransfer(t) })
        }

        // GET /{id}/receipts
        const receiptsMatch = pathname.match(/^\/api\/v1\/inventory\/companies\/1\/inter-warehouse-transfers\/(\d+)\/receipts$/)
        if (receiptsMatch && method === 'GET') {
            const tid = Number(receiptsMatch[1])
            const uuidFilter = url.searchParams.get('client_request_id')
            if (uuidFilter && state.forceReconcileGet503) {
                return send(503, { message: 'GET rekonsiliasi penerimaan 503 tersimulasi.' })
            }
            let list = Array.from(state.receipts.values())
                .filter((r) => r.transfer_id === tid)
                .sort((a, b) => b.id - a.id)
                .map(formatReceipt)
            if (uuidFilter) list = list.filter((r) => r.client_request_id === uuidFilter.toLowerCase())
            return send(200, {
                data: list,
                meta: { current_page: 1, last_page: 1, per_page: 10, total: list.length, from: list.length ? 1 : 0, to: list.length },
            })
        }

        // POST /{id}/receipts
        if (receiptsMatch && method === 'POST') {
            state.postCounts.receive++
            const t = state.transfers.get(Number(receiptsMatch[1]))
            if (!t) return send(404, { message: 'Transfer tidak ditemukan.' })

            const existing = Array.from(state.receipts.values()).find((r) => r.client_request_id === body.client_request_id)
            if (existing) return send(200, { data: formatReceipt(existing) })
            if (Number(body.expected_version) !== t.version) {
                return send(409, { message: 'Versi transfer sudah berubah sebelum penerimaan.' })
            }

            const qty = body.lines.reduce((sum, l) => sum + Number(l.quantity), 0)
            state.balances[102] -= qty
            state.balances[201] += qty
            const recId = state.nextReceiptId++
            const postingId = ++state.nextPostingId
            const rec = {
                id: recId,
                company_id: 1,
                transfer_id: t.id,
                receipt_number: `IWR-2026-${String(recId).padStart(6, '0')}`,
                status: 'posted',
                client_request_id: body.client_request_id,
                note: body.note ?? null,
                received_at: '2026-12-02T10:00:00Z',
                reversal_client_request_id: null,
                reversal_reason: null,
                stock_posting_id: postingId,
                stock_reversal_id: null,
                reversal_stock_posting_id: null,
                lines: body.lines.map((l, idx) => ({ id: recId * 100 + idx, transfer_line_id: l.transfer_line_id, quantity: l.quantity })),
                created_at: '2026-12-02T10:00:00Z',
                updated_at: '2026-12-02T10:00:00Z',
            }
            state.receipts.set(recId, rec)
            t.version++
            recalcTransferStatus(t)
            state.postings.set(postingId, {
                id: postingId,
                source_type: 'stock_inter_warehouse_receipt',
                source_id: recId,
                posted_at: rec.received_at,
                movements: [
                    { id: 1, item: items[0].item, unit: items[0].unit, warehouse: warehouses[1][0], location: locations[10][1], quantity_delta: (-qty).toFixed(4) },
                    { id: 2, item: items[0].item, unit: items[0].unit, warehouse: warehouses[1][1], location: locations[20][0], quantity_delta: qty.toFixed(4) },
                ],
            })
            return send(201, { data: formatReceipt(rec) })
        }

        // GET /{id}/receipts/{rid}
        const showRecMatch = pathname.match(/^\/api\/v1\/inventory\/companies\/1\/inter-warehouse-transfers\/(\d+)\/receipts\/(\d+)$/)
        if (showRecMatch && method === 'GET') {
            const rec = state.receipts.get(Number(showRecMatch[2]))
            return rec && rec.transfer_id === Number(showRecMatch[1])
                ? send(200, { data: formatReceipt(rec) })
                : send(404, { message: 'Dokumen penerimaan tidak ditemukan.' })
        }

        // POST /{id}/receipts/{rid}/reverse
        const revRecMatch = pathname.match(/^\/api\/v1\/inventory\/companies\/1\/inter-warehouse-transfers\/(\d+)\/receipts\/(\d+)\/reverse$/)
        if (revRecMatch && method === 'POST') {
            state.postCounts.reverseReceipt++
            const t = state.transfers.get(Number(revRecMatch[1]))
            const rec = state.receipts.get(Number(revRecMatch[2]))
            if (!t || !rec) return send(404, { message: 'Dokumen penerimaan tidak ditemukan.' })
            if (rec.reversal_client_request_id === body.client_request_id) return send(200, { data: formatReceipt(rec) })
            if (Number(body.expected_version) !== t.version) return send(409, { message: 'Versi transfer sudah berubah.' })

            const qty = rec.lines.reduce((sum, l) => sum + Number(l.quantity), 0)
            state.balances[201] -= qty
            state.balances[102] += qty
            rec.status = 'reversed'
            rec.reversal_client_request_id = body.client_request_id
            rec.reversal_reason = body.reason
            rec.stock_reversal_id = ++state.nextReversalId
            rec.reversal_stock_posting_id = ++state.nextPostingId
            t.version++
            recalcTransferStatus(t)
            return send(200, { data: formatReceipt(rec) })
        }

        // POST /{id}/reverse-dispatch
        const revDispMatch = pathname.match(/^\/api\/v1\/inventory\/companies\/1\/inter-warehouse-transfers\/(\d+)\/reverse-dispatch$/)
        if (revDispMatch && method === 'POST') {
            state.postCounts.reverseDispatch++
            const t = state.transfers.get(Number(revDispMatch[1]))
            if (!t) return send(404, { message: 'Transfer tidak ditemukan.' })
            if (t.reversal_client_request_id === body.client_request_id) return send(200, { data: formatTransfer(t) })
            if (hasActiveReceipts(t.id)) return send(409, { message: 'Tidak dapat membalikkan pengiriman selama masih ada penerimaan aktif.' })
            if (Number(body.expected_version) !== t.version) return send(409, { message: 'Versi transfer sudah berubah.' })

            const qty = t.rawLines.reduce((sum, l) => sum + Number(l.quantity), 0)
            state.balances[102] -= qty
            state.balances[101] += qty
            t.status = 'reversed'
            t.version++
            t.reversal_client_request_id = body.client_request_id
            t.stock_reversal_id = ++state.nextReversalId
            return send(200, { data: formatTransfer(t) })
        }

        return send(404, { message: `Unhandled ${method} ${pathname}` })
    }

    return { state, handleApi }
}

const fixture = createFixture()
const server = await createServer({
    root: '/var/www/erp-frontend',
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
    plugins: [
        {
            name: 'iwt-s7p5-harness',
            resolveId(id) {
                if (id === '/__iwt_entry.js') return '\0iwt_entry.js'
            },
            load(id) {
                if (id === '\0iwt_entry.js') return harness
            },
            configureServer(srv) {
                srv.middlewares.use(async (req, res, next) => {
                    if (req.url === '/__iwt_harness' || req.url.startsWith('/inventory')) {
                        res.setHeader('Content-Type', 'text/html')
                        res.end('<!doctype html><html><body><div id="app"></div><script type="module" src="/__iwt_entry.js"></script></body></html>')
                        return
                    }
                    if (req.url.startsWith('/api/')) {
                        return await fixture.handleApi(req, res)
                    }
                    next()
                })
            },
        },
    ],
})

await server.listen()
const origin = `http://127.0.0.1:${server.config.server.port}`
let browser = null

try {
    browser = await chromium.launch({
        executablePath: process.env.CHROME_EXECUTABLE_PATH || undefined,
        headless: true,
    })

    for (const viewport of [
        { name: 'desktop', width: 1440, height: 960 },
        { name: 'mobile', width: 390, height: 844 },
    ]) {
        // Reset fixture per viewport
        fixture.state.balances = { 101: 10, 102: 0, 201: 0 }
        fixture.state.transfers.clear()
        fixture.state.receipts.clear()
        fixture.state.postings.clear()
        fixture.state.nextTransferId = 1
        fixture.state.nextLineId = 1000
        fixture.state.nextReceiptId = 1
        fixture.state.nextPostingId = 700
        fixture.state.nextReversalId = 900
        fixture.state.postCounts = { create: 0, patch: 0, dispatch: 0, receive: 0, reverseReceipt: 0, reverseDispatch: 0 }
        fixture.state.warehouseRequests = 0
        fixture.state.balanceRequests = 0
        fixture.state.injectNext = null
        fixture.state.extraPaginationRows = false
        fixture.state.forceReconcileGet503 = false

        const fullUser = makeUser(1, {
            roles: ['Super Admin'],
            permissions: ['warehouse-master.read', 'inter-warehouse-transfers.read', 'inter-warehouse-transfers.dispatch', 'inter-warehouse-transfers.receive', 'inter-warehouse-transfers.reverse'],
            assignedWarehouses: [10, 20],
            name: 'Admin Gudang',
        })
        fixture.state.activeActor = {
            canViewLedger: true,
            assignedWarehouses: [10, 20],
            perms: ['warehouse-master.read', 'inter-warehouse-transfers.read', 'inter-warehouse-transfers.dispatch', 'inter-warehouse-transfers.receive', 'inter-warehouse-transfers.reverse'],
        }

        const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } })
        const page = await context.newPage()
        page.setDefaultTimeout(12000)
        const pageErrors = []
        page.on('pageerror', (err) => pageErrors.push(err.message))

        const assertNoOverflow = async (label) => {
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
            assert.equal(overflow, false, `${viewport.name}: horizontal overflow at ${label}`)
        }

        await page.goto(`${origin}/__iwt_harness`)
        await page.waitForFunction(() => typeof window.setSmokeUser === 'function')
        await page.evaluate((u) => window.setSmokeUser(u), fullUser)
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.stock', query: { tab: 'inter-warehouse-transfers' } }))
        await page.getByRole('tab', { name: 'Transfer Antargudang' }).waitFor()
        await assertNoOverflow('initial-tab')

        // === 1. FULL PILOT LIFECYCLE: draft 10 -> kirim 10 -> terima 6 -> terima 4 -> balik 4 -> balik 6 -> balik kirim ===
        await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
        const dialog = page.getByRole('dialog')
        await dialog.getByLabel('Gudang Asal').selectOption('10')
        await dialog.getByLabel('Lokasi Asal').selectOption('101')
        await dialog.getByLabel('Gudang Tujuan').selectOption('20')
        await dialog.getByLabel('Lokasi Tujuan').selectOption('201')
        await dialog.getByText('Pilih barang stok...').click()
        await dialog.getByText('RESIN-01 — Resin ABS').click()
        await dialog.getByLabel('Kuantitas baris 1').fill('10')
        await dialog.getByLabel('Catatan Draft (Opsional)').fill('Pilot 10 kg')
        await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).click()

        // Detail modal opens automatically on draft v1
        await dialog.getByRole('heading', { name: 'IWT-2026-000001', exact: true }).waitFor()
        await dialog.getByText('v1').first().waitFor()
        assert.deepEqual(fixture.state.balances, { 101: 10, 102: 0, 201: 0 })

        // Test 409 conflict on Edit Draft -> must show conflict + Muat Ulang Detail without auto-retry
        await dialog.getByRole('button', { name: 'Edit Draft' }).click()
        await dialog.getByRole('heading', { name: /Edit Draft IWT-2026-000001/ }).waitFor()
        fixture.state.injectNext = { endpoint: 'patch', mode: '409' }
        await dialog.getByRole('button', { name: 'Simpan Perubahan Draft' }).click()
        await dialog.getByText(/Konflik Versi \/ Status \(409\)/).waitFor()
        await dialog.getByRole('button', { name: 'Muat Ulang Detail' }).click()
        await dialog.getByRole('heading', { name: 'IWT-2026-000001', exact: true }).waitFor()

        // Dispatch 10 kg -> in_transit v2 (Origin 0, Transit 10, Dest 0)
        await dialog.getByRole('button', { name: 'Konfirmasi Kirim' }).click()
        await dialog.getByLabel(/Referensi Pengiriman/).fill('SJ-INT-01')
        await dialog.getByRole('button', { name: 'Ya, Konfirmasi Kirim' }).click()
        await dialog.getByText('Dalam Transit').first().waitFor()
        await dialog.getByText('v2').first().waitFor()
        await dialog.getByText(/TR-A — Transit Gudang A/).waitFor()
        assert.deepEqual(fixture.state.balances, { 101: 0, 102: 10, 201: 0 })
        await assertNoOverflow('after-dispatch')

        // Receive 6 kg -> partially_received v3 (Origin 0, Transit 4, Dest 6)
        await dialog.getByRole('button', { name: 'Catat Penerimaan' }).click()
        const recQtySelector = viewport.name === 'desktop' ? 'Kuantitas diterima Resin ABS' : 'Kuantitas diterima mobile Resin ABS'
        // Try > remaining (11 > 10) -> blocked client-side (0 POST)
        const postsBeforeInvalid = fixture.state.postCounts.receive
        await dialog.getByLabel(recQtySelector).fill('11')
        await dialog.getByRole('button', { name: 'Simpan Penerimaan' }).click()
        const recScope = viewport.name === 'desktop' ? dialog.locator('table') : dialog.locator('article')
        await recScope.getByText(/melebihi sisa pengiriman/).first().waitFor()
        assert.equal(fixture.state.postCounts.receive, postsBeforeInvalid)

        await dialog.getByLabel(recQtySelector).fill('6')
        await dialog.getByRole('button', { name: 'Simpan Penerimaan' }).click()
        await dialog.getByText('Diterima Sebagian').first().waitFor()
        await dialog.getByText('v3').first().waitFor()
        assert.deepEqual(fixture.state.balances, { 101: 0, 102: 4, 201: 6 })

        // While receipt active, Balikkan Pengiriman MUST NOT be available
        assert.equal(await dialog.getByRole('button', { name: 'Balikkan Pengiriman' }).count(), 0)

        // Receive remaining 4 kg -> completed v4 (Origin 0, Transit 0, Dest 10)
        await dialog.getByRole('button', { name: 'Catat Penerimaan' }).click()
        await dialog.getByLabel(recQtySelector).fill('4')
        await dialog.getByRole('button', { name: 'Simpan Penerimaan' }).click()
        await dialog.getByText('Selesai').first().waitFor()
        await dialog.getByText('v4').first().waitFor()
        assert.deepEqual(fixture.state.balances, { 101: 0, 102: 0, 201: 10 })

        // Preview IWR #2 -> reverse receipt #2 (4 kg) -> partially_received v5 (Origin 0, Transit 4, Dest 6)
        const iwr2Btn = dialog.locator('button:has-text("IWR-2026-000002") >> visible=true').first()
        await iwr2Btn.click()
        await dialog.getByRole('heading', { name: 'IWR-2026-000002', exact: true }).waitFor()
        await dialog.getByRole('button', { name: 'Balikkan Penerimaan' }).click()
        await dialog.getByText(/Arah Pembalikan: Tujuan → Transit/).waitFor()
        await dialog.getByLabel(/Alasan Pembalikan/).fill('Koreksi hitung fisik batch 2')
        await dialog.getByRole('checkbox').check()
        await dialog.getByRole('button', { name: 'Konfirmasi Balik Penerimaan' }).click()
        await dialog.getByText('Diterima Sebagian').first().waitFor()
        await dialog.getByText('v5').first().waitFor()
        assert.deepEqual(fixture.state.balances, { 101: 0, 102: 4, 201: 6 })

        // Reverse receipt #1 (6 kg) -> in_transit v6 (Origin 0, Transit 10, Dest 0)
        const iwr1Btn = dialog.locator('button:has-text("IWR-2026-000001") >> visible=true').first()
        await iwr1Btn.click()
        await dialog.getByRole('heading', { name: 'IWR-2026-000001', exact: true }).waitFor()
        await dialog.getByRole('button', { name: 'Balikkan Penerimaan' }).click()
        await dialog.getByLabel(/Alasan Pembalikan/).fill('Koreksi hitung fisik batch 1')
        await dialog.getByRole('checkbox').check()
        await dialog.getByRole('button', { name: 'Konfirmasi Balik Penerimaan' }).click()
        await dialog.getByText('Dalam Transit').first().waitFor()
        await dialog.getByText('v6').first().waitFor()
        assert.deepEqual(fixture.state.balances, { 101: 0, 102: 10, 201: 0 })

        // Deep link from Dispatch Posting link -> opens History tab with source_type & posting_id and opens Posting #701 detail dialog!
        await dialog.getByRole('button', { name: /Posting Kirim #701/ }).click()
        await page.getByRole('dialog').getByText(/Pengiriman Antargudang/).first().waitFor()
        assert.equal((await page.evaluate(() => window.getRouteSnapshot())).query.source_type, 'stock_inter_warehouse_dispatch')
        assert.equal((await page.evaluate(() => window.getRouteSnapshot())).query.posting_id, '701')
        await page.keyboard.press('Escape')
        await page.getByRole('tab', { name: 'Riwayat Mutasi' }).waitFor()

        // Return to Transfer Antargudang tab and Reverse Dispatch (10 kg) -> reversed v7 (Origin 10, Transit 0, Dest 0)
        await page.getByRole('tab', { name: 'Transfer Antargudang' }).click()
        await page.getByRole('button', { name: 'IWT-2026-000001', exact: true }).click()
        await dialog.getByRole('button', { name: 'Balikkan Pengiriman' }).click()
        await dialog.getByText(/Arah Pembalikan: Transit → Asal/).waitFor()
        await dialog.getByLabel(/Alasan Pembalikan/).fill('Barang kembali utuh ke Gudang A')
        await dialog.getByRole('checkbox').check()
        await dialog.getByRole('button', { name: 'Konfirmasi Balik Pengiriman' }).click()
        await dialog.getByText('Dibalikkan').first().waitFor()
        await dialog.getByText('v7').first().waitFor()
        assert.deepEqual(fixture.state.balances, { 101: 10, 102: 0, 201: 0 })
        await page.keyboard.press('Escape')

        // === 2. LOST RESPONSE AFTER COMMIT + READ-ONLY GET RECONCILIATION (0 POST) + RETRY ORIGINAL UUID ===
        // Create Draft #2
        await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
        await dialog.getByLabel('Gudang Asal').selectOption('10')
        await dialog.getByLabel('Lokasi Asal').selectOption('101')
        await dialog.getByLabel('Gudang Tujuan').selectOption('20')
        await dialog.getByLabel('Lokasi Tujuan').selectOption('201')
        await dialog.getByText('Pilih barang stok...').click()
        await dialog.getByText('RESIN-01 — Resin ABS').click()
        await dialog.getByLabel('Kuantitas baris 1').fill('5')
        await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).click()
        await dialog.getByRole('heading', { name: 'IWT-2026-000002', exact: true }).waitFor()

        // First simulate 503 BEFORE commit -> GET reconciliation finds nothing -> snapshot stays -> Retry uses SAME UUID!
        fixture.state.injectNext = { endpoint: 'dispatch', mode: '503_before_commit' }
        await dialog.getByRole('button', { name: 'Konfirmasi Kirim' }).click()
        await dialog.getByRole('button', { name: 'Ya, Konfirmasi Kirim' }).click()
        await dialog.getByText('Pemulihan Pengiriman Tertunda').waitFor()
        const dispatchPostsAfter503 = fixture.state.postCounts.dispatch
        await dialog.getByRole('button', { name: 'Periksa Status Terbaru' }).click()
        await dialog.getByText(/belum ditemukan pada data server/).waitFor()
        assert.equal(fixture.state.postCounts.dispatch, dispatchPostsAfter503, 'GET reconciliation MUST send 0 POST')

        // Now simulate 503 AFTER commit on retry, then reload page -> read-only GET confirms with 0 extra POST (even with can_view_ledger=false!)
        fixture.state.injectNext = { endpoint: 'dispatch', mode: '503_after_commit' }
        const retryDispatchWait = page.waitForResponse((res) => res.url().endsWith('/dispatch') && res.request().method() === 'POST')
        await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).click()
        const retryDispatchRes = await retryDispatchWait
        assert.equal(retryDispatchRes.status(), 503)
        await dialog.getByText(/Respons hilang setelah server commit/).waitFor()
        const postsBeforeReload = fixture.state.postCounts.dispatch

        // Hide ledger IDs to prove reconciliation does not depend on dispatch_stock_posting_id
        fixture.state.activeActor.canViewLedger = false
        await page.reload()
        await page.getByRole('button', { name: 'IWT-2026-000002', exact: true }).click()
        await dialog.getByText('Dalam Transit').first().waitFor()
        assert.equal(fixture.state.postCounts.dispatch, postsBeforeReload, 'Refresh GET recovery MUST send 0 POST')
        await page.keyboard.press('Escape')
        fixture.state.activeActor.canViewLedger = true

        // === 3. TWO TABS IN ONE BROWSER CONTEXT (NO DUPLICATE SUBMIT) ===
        // Create Draft #3
        await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
        await dialog.getByLabel('Gudang Asal').selectOption('10')
        await dialog.getByLabel('Lokasi Asal').selectOption('101')
        await dialog.getByLabel('Gudang Tujuan').selectOption('20')
        await dialog.getByLabel('Lokasi Tujuan').selectOption('201')
        await dialog.getByText('Pilih barang stok...').click()
        await dialog.getByText('RESIN-01 — Resin ABS').click()
        await dialog.getByLabel('Kuantitas baris 1').fill('2')
        await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).click()
        await dialog.getByRole('heading', { name: 'IWT-2026-000003', exact: true }).waitFor()

        const page2 = await context.newPage()
        page2.setDefaultTimeout(12000)
        page2.on('pageerror', (err) => pageErrors.push(`tab2: ${err.message}`))
        await page2.goto(`${origin}/__iwt_harness`)
        await page2.waitForFunction(() => typeof window.setSmokeUser === 'function')
        await page2.evaluate((u) => window.setSmokeUser(u), fullUser)
        await page2.evaluate(() => window.navigateTo({ name: 'user.inventory.stock', query: { tab: 'inter-warehouse-transfers' } }))
        await page2.getByRole('button', { name: 'IWT-2026-000003', exact: true }).click()
        const dialog2 = page2.getByRole('dialog')
        await dialog2.getByRole('heading', { name: 'IWT-2026-000003', exact: true }).waitFor()

        // Tab A starts dispatch & holds lock; Tab B sees pending snapshot via cross-tab sync and attempting submit is blocked by Web Lock (0 duplicate POST)
        fixture.state.injectNext = { endpoint: 'dispatch', mode: 'hold_then_commit' }
        const dispatchBeforeTwoTab = fixture.state.postCounts.dispatch
        await dialog.getByRole('button', { name: 'Konfirmasi Kirim' }).click()
        await dialog.getByRole('button', { name: 'Ya, Konfirmasi Kirim' }).click()

        await dialog2.getByText('Pemulihan Pengiriman Tertunda').waitFor()
        await dialog2.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).click()
        await dialog2.getByText(/sedang diproses di tab lain/).waitFor()
        assert.equal(fixture.state.postCounts.dispatch, dispatchBeforeTwoTab + 1, 'Two tabs must produce only 1 dispatch POST')

        if (fixture.state.heldResolve) fixture.state.heldResolve()
        await dialog.getByText('Dalam Transit').first().waitFor()
        await dialog2.getByText(/Tab lain baru saja mengonfirmasi perubahan/).waitFor()
        await page2.close()
        await page.keyboard.press('Escape')

        // === 3B. P2.1 REGRESSION: TWO-TAB CREATE DRAFT (EVENT BEFORE CLICK + DELAYED/SUPPRESSED EVENT) ===
        const createPostsBeforeP21 = fixture.state.postCounts.create
        const draftCountBeforeP21 = fixture.state.transfers.size

        const fillDraftModal = async (targetDialog, qty = '10') => {
            await targetDialog.getByLabel('Gudang Asal').selectOption('10')
            await targetDialog.getByLabel('Lokasi Asal').selectOption('101')
            await targetDialog.getByLabel('Gudang Tujuan').selectOption('20')
            await targetDialog.getByLabel('Lokasi Tujuan').selectOption('201')
            await targetDialog.getByText('Pilih barang stok...').click()
            await targetDialog.getByText('RESIN-01 — Resin ABS').click()
            await targetDialog.getByLabel('Kuantitas baris 1').fill(qty)
        }

        // Open identical Create Draft forms in Tab A and Tab B
        const tabB = await context.newPage()
        tabB.setDefaultTimeout(12000)
        tabB.on('pageerror', (err) => pageErrors.push(`tabB-p21: ${err.message}`))
        // Install controllable cross-tab receiver blocker BEFORE Tab B mounts BroadcastChannel & storage listeners
        await tabB.addInitScript(() => {
            window.__blockCrossTabReceive = false
            window.addEventListener('storage', (e) => {
                if (window.__blockCrossTabReceive) {
                    e.stopImmediatePropagation()
                }
            }, true)
            if (typeof window.BroadcastChannel === 'function') {
                const NativeBC = window.BroadcastChannel
                window.BroadcastChannel = class ControlledBroadcastChannel extends NativeBC {
                    set onmessage(handler) {
                        super.onmessage = (event) => {
                            if (window.__blockCrossTabReceive) return
                            if (typeof handler === 'function') handler.call(this, event)
                        }
                    }
                    get onmessage() {
                        return super.onmessage
                    }
                    addEventListener(type, listener, options) {
                        if (type === 'message' && typeof listener === 'function') {
                            return super.addEventListener(type, (event) => {
                                if (window.__blockCrossTabReceive) return
                                listener.call(this, event)
                            }, options)
                        }
                        return super.addEventListener(type, listener, options)
                    }
                }
            }
        })
        await tabB.goto(`${origin}/__iwt_harness`)
        await tabB.waitForFunction(() => typeof window.setSmokeUser === 'function')
        await tabB.evaluate((u) => window.setSmokeUser(u), fullUser)
        await tabB.evaluate(() => window.navigateTo({ name: 'user.inventory.stock', query: { tab: 'inter-warehouse-transfers' } }))

        await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
        await fillDraftModal(dialog, '10')

        await tabB.getByRole('button', { name: 'Buat Draft Transfer' }).click()
        const dialogB = tabB.getByRole('dialog')
        await fillDraftModal(dialogB, '10')

        // Case A: Tab A saves -> event received by Tab B before click -> Tab B locks stale form (1 POST, 1 draft, 0 extra POST)
        await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).click()
        await dialog.getByRole('heading', { name: 'IWT-2026-000004', exact: true }).waitFor()
        assert.equal(fixture.state.postCounts.create, createPostsBeforeP21 + 1)
        assert.equal(fixture.state.transfers.size, draftCountBeforeP21 + 1)

        await dialogB.getByText('Draft Baru Sudah Dikonfirmasi dari Tab Lain').waitFor()
        assert.equal(await dialogB.getByRole('button', { name: 'Simpan Draft Transfer' }).count(), 0, 'P2.1: Stale Tab B submit button must be hidden after cross-tab confirmation')

        // Case B: Delayed/suppressed event -> Tab B intentionally starts fresh draft, then genuinely blocks BOTH BroadcastChannel
        // AND storage event reception in Tab B. Tab A creates Draft #5, Tab B STILL sees Simpan Draft Transfer and clicks it ->
        // Web Lock marker check blocks with 0 extra POST!
        await dialogB.getByRole('button', { name: 'Mulai Draft Baru' }).click()
        await fillDraftModal(dialogB, '10')
        await tabB.evaluate(() => { window.__blockCrossTabReceive = true })
        await page.keyboard.press('Escape')
        await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
        await fillDraftModal(dialog, '10')
        const createPostsBeforeCaseB = fixture.state.postCounts.create
        await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).click()
        await dialog.getByRole('heading', { name: 'IWT-2026-000005', exact: true }).waitFor()
        assert.equal(fixture.state.postCounts.create, createPostsBeforeCaseB + 1)

        const simpanBtnB = dialogB.getByRole('button', { name: 'Simpan Draft Transfer' })
        assert.equal(await simpanBtnB.count(), 1, 'P2.1 delayed-event: Simpan Draft Transfer MUST stay visible when cross-tab reception is blocked')
        await simpanBtnB.click()
        await dialogB.getByText('Draft Baru Sudah Dikonfirmasi dari Tab Lain').waitFor()
        assert.equal(fixture.state.postCounts.create, createPostsBeforeCaseB + 1, 'P2.1 delayed-event: stale Tab B click MUST be blocked under Web Lock with 0 extra POST')
        await dialogB.getByRole('button', { name: 'Lihat Draft Tersebut' }).click()
        await dialogB.getByRole('heading', { name: 'IWT-2026-000005', exact: true }).waitFor()
        await tabB.close()

        // === 3C. P2.2 + P2 EDIT LOCK REGRESSION: LOST PATCH EDIT RECOVERY (LOCKED INPUTS, GET FAIL, 503 BEFORE/AFTER, CONFLICT) ===
        // We are currently on Detail modal of Draft #5 (v1, 10 kg)
        await dialog.getByRole('button', { name: 'Edit Draft' }).click()
        await dialog.getByRole('heading', { name: /Edit Draft IWT-2026-000005/ }).waitFor()
        await dialog.getByLabel('Kuantitas baris 1').fill('7')

        const assertDraftEditControlsLocked = async (expectedLocked, label) => {
            assert.equal(await dialog.locator('#iwt-src-warehouse').isDisabled(), expectedLocked, `${label}: #iwt-src-warehouse`)
            assert.equal(await dialog.locator('#iwt-src-location').isDisabled(), expectedLocked, `${label}: #iwt-src-location`)
            assert.equal(await dialog.locator('#iwt-dest-warehouse').isDisabled(), expectedLocked, `${label}: #iwt-dest-warehouse`)
            assert.equal(await dialog.locator('#iwt-dest-location').isDisabled(), expectedLocked, `${label}: #iwt-dest-location`)
            assert.equal(await dialog.getByLabel('Kuantitas baris 1').isDisabled(), expectedLocked, `${label}: qty`)
            assert.equal(await dialog.locator('#iwt-draft-note').isDisabled(), expectedLocked, `${label}: note`)
            assert.equal(await dialog.getByRole('button', { name: 'Tambah Baris' }).isDisabled(), expectedLocked, `${label}: Tambah Baris`)
            assert.equal(await dialog.getByLabel('Hapus baris 1').isDisabled(), true, `${label}: Hapus baris 1`)
            if (expectedLocked) {
                // Verify SearchableSelect item picker does NOT open while locked
                await dialog.getByText('RESIN-01 — Resin ABS').first().click({ force: true })
                assert.equal(await dialog.getByPlaceholder('Cari kode atau nama barang...').count(), 0, `${label}: item picker MUST stay closed while locked`)
            }
        }

        // Case 1: PATCH 503 BEFORE commit -> inputs MUST lock immediately; GET failure keeps lock & input 7; GET v1 unlocks & preserves 7!
        const patchBeforeP22 = fixture.state.postCounts.patch
        fixture.state.injectNext = { endpoint: 'patch', mode: '503_before_commit' }
        await dialog.getByRole('button', { name: 'Simpan Perubahan Draft' }).click()
        await dialog.getByText('Status Penyimpanan Edit Belum Pasti').waitFor()
        assert.equal(fixture.state.postCounts.patch, patchBeforeP22 + 1)
        await assertDraftEditControlsLocked(true, 'P2 lost-PATCH lock (before commit)')
        assert.equal(await dialog.getByRole('button', { name: 'Periksa Status Terbaru (GET)' }).isDisabled(), false)

        // Subcase 1b: GET fails with 503 -> uncertain status & locked inputs MUST remain preserved, 0 auto-PATCH
        fixture.state.injectNext = { endpoint: 'show', mode: '503' }
        await dialog.getByRole('button', { name: 'Periksa Status Terbaru (GET)' }).click()
        await dialog.getByText(/Layanan sementara tidak tersedia/).waitFor()
        await dialog.getByText('Status Penyimpanan Edit Belum Pasti').waitFor()
        await assertDraftEditControlsLocked(true, 'P2 lost-PATCH lock after GET 503')
        assert.equal(await dialog.getByLabel('Kuantitas baris 1').inputValue(), '7')
        assert.equal(fixture.state.postCounts.patch, patchBeforeP22 + 1, 'P2: Failed GET must NOT auto-PATCH')

        // Now GET succeeds returning v1 (10 kg) -> modal STAYS OPEN, inputs unlock, input remains '7', 0 auto-PATCH!
        await dialog.getByRole('button', { name: 'Periksa Status Terbaru (GET)' }).click()
        await dialog.getByText(/Perubahan Anda belum tersimpan di server/).waitFor()
        await assertDraftEditControlsLocked(false, 'P2 unlocked after GET v1')
        assert.equal(await dialog.getByLabel('Kuantitas baris 1').inputValue(), '7', 'P2.2: Local input 7 must be preserved when PATCH did not commit')
        assert.equal(fixture.state.postCounts.patch, patchBeforeP22 + 1, 'P2.2: GET reconciliation must NOT auto-PATCH')
        // Verify add/remove row controls also work again once unlocked
        await dialog.getByRole('button', { name: 'Tambah Baris' }).click()
        assert.equal(await dialog.getByLabel('Hapus baris 2').isDisabled(), false, 'P2 unlocked: Hapus baris 2 must be enabled')
        await dialog.getByLabel('Hapus baris 2').click()

        // Case 2: PATCH 503 AFTER commit -> inputs LOCKED during recovery (cannot type 8 kg), GET returns v2 (7.0000) -> confirms & closes to Detail v2!
        fixture.state.injectNext = { endpoint: 'patch', mode: '503_after_commit' }
        await dialog.getByRole('button', { name: 'Simpan Perubahan Draft' }).click()
        await dialog.getByText('Status Penyimpanan Edit Belum Pasti').waitFor()
        assert.equal(fixture.state.postCounts.patch, patchBeforeP22 + 2)
        await assertDraftEditControlsLocked(true, 'P2 lost-PATCH lock (after commit)')

        await dialog.getByRole('button', { name: 'Periksa Status Terbaru (GET)' }).click()
        await dialog.getByRole('heading', { name: 'IWT-2026-000005', exact: true }).waitFor()
        await dialog.getByText('v2').first().waitFor()
        assert.equal(fixture.state.postCounts.patch, patchBeforeP22 + 2, 'P2.2: Confirmed PATCH reconciliation must send 0 extra PATCH')

        // Case 3: Different change by another user during lost PATCH -> conflict banner + Muat Ulang Detail + input preserved + 0 auto-PATCH
        await dialog.getByRole('button', { name: 'Edit Draft' }).click()
        await dialog.getByLabel('Kuantitas baris 1').fill('8')
        fixture.state.injectNext = { endpoint: 'patch', mode: '503_before_commit' }
        await dialog.getByRole('button', { name: 'Simpan Perubahan Draft' }).click()
        await dialog.getByText('Status Penyimpanan Edit Belum Pasti').waitFor()
        assert.equal(fixture.state.postCounts.patch, patchBeforeP22 + 3)
        await assertDraftEditControlsLocked(true, 'P2 lost-PATCH lock (before conflict GET)')

        // Simulate another user modifying Draft #5 on server to v3 with 5 kg
        const draft5 = fixture.state.transfers.get(5)
        draft5.version = 3
        draft5.rawLines = [{ id: draft5.rawLines[0].id, item_id: 501, quantity: '5' }]

        await dialog.getByRole('button', { name: 'Periksa Status Terbaru (GET)' }).click()
        await dialog.getByText(/Konflik Versi \/ Status \(409\)/).waitFor()
        await dialog.getByText(/Dokumen telah diubah pengguna lain ke versi v3/).waitFor()
        assert.equal(await dialog.getByLabel('Kuantitas baris 1').inputValue(), '8', 'P2.2 conflict: Local input 8 stays visible until explicit reload')
        assert.equal(fixture.state.postCounts.patch, patchBeforeP22 + 3, 'P2.2 conflict: must NOT auto-PATCH with new version')
        await dialog.getByRole('button', { name: 'Muat Ulang Detail' }).click()
        await dialog.getByRole('heading', { name: 'IWT-2026-000005', exact: true }).waitFor()
        await dialog.getByText('v3').first().waitFor()
        await page.keyboard.press('Escape')

        // === 3D. P3 REGRESSION: ALREADY-SUCCEEDED ACTIONS (MARKER WRITE FAILS) HIDE RETRY POST & COMPLETE WITH EXACT 1 POST ===
        await page.evaluate(() => {
            window.__origStorageSetItem = Storage.prototype.setItem
            window.__failMarkerWrite = false
            Storage.prototype.setItem = function (k, v) {
                if (window.__failMarkerWrite && String(k).startsWith('inventory.iwtAction.confirmed.v1:')) {
                    throw new Error('QuotaExceededError simulated on confirmed marker')
                }
                return window.__origStorageSetItem.call(this, k, v)
            }
        })

        try {
            // P3.1 Create Draft
            const p3CreateBefore = fixture.state.postCounts.create
            await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
            await fillDraftModal(dialog, '4')
            await page.evaluate(() => { window.__failMarkerWrite = true })
            await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).click()
            await dialog.getByText('Pemulihan Pembuatan Draft Tertunda').waitFor()
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0, 'P3 create: retry POST button MUST be hidden when already proven')
            assert.equal(fixture.state.postCounts.create, p3CreateBefore + 1)
            await page.evaluate(() => { window.__failMarkerWrite = false })
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).click()
            await dialog.getByRole('heading', { name: 'IWT-2026-000006', exact: true }).waitFor()
            assert.equal(fixture.state.postCounts.create, p3CreateBefore + 1, 'P3 create: total POST MUST stay exact 1')

            // P3.2 Dispatch
            const p3DispatchBefore = fixture.state.postCounts.dispatch
            await page.evaluate(() => { window.__failMarkerWrite = true })
            await dialog.getByRole('button', { name: 'Konfirmasi Kirim' }).click()
            await dialog.getByRole('button', { name: 'Ya, Konfirmasi Kirim' }).click()
            await dialog.getByText('Pemulihan Pengiriman Tertunda').waitFor()
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0, 'P3 dispatch: retry POST button MUST be hidden when already proven')
            assert.equal(fixture.state.postCounts.dispatch, p3DispatchBefore + 1)
            await page.evaluate(() => { window.__failMarkerWrite = false })
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).click()
            await dialog.getByText('Dalam Transit').first().waitFor()
            assert.equal(fixture.state.postCounts.dispatch, p3DispatchBefore + 1, 'P3 dispatch: total POST MUST stay exact 1')

            // P3.3 Receive
            const p3ReceiveBefore = fixture.state.postCounts.receive
            await page.evaluate(() => { window.__failMarkerWrite = true })
            await dialog.getByRole('button', { name: 'Catat Penerimaan' }).click()
            await dialog.getByLabel(recQtySelector).fill('2')
            await dialog.getByRole('button', { name: 'Simpan Penerimaan' }).click()
            await dialog.getByText('Pemulihan Penerimaan Tertunda').waitFor()
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0, 'P3 receive: retry POST button MUST be hidden when already proven')
            assert.equal(fixture.state.postCounts.receive, p3ReceiveBefore + 1)
            await page.evaluate(() => { window.__failMarkerWrite = false })
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).click()
            await dialog.getByText('Diterima Sebagian').first().waitFor()
            assert.equal(fixture.state.postCounts.receive, p3ReceiveBefore + 1, 'P3 receive: total POST MUST stay exact 1')

            // P3.4 Reverse Receipt
            const p3RevRecBefore = fixture.state.postCounts.reverseReceipt
            const iwr3Btn = dialog.locator('button:has-text("IWR-2026-000003") >> visible=true').first()
            await iwr3Btn.click()
            await dialog.getByRole('heading', { name: 'IWR-2026-000003', exact: true }).waitFor()
            await dialog.getByRole('button', { name: 'Balikkan Penerimaan' }).click()
            await dialog.getByLabel(/Alasan Pembalikan/).fill('P3 uji balik penerimaan')
            await dialog.getByRole('checkbox').check()
            await page.evaluate(() => { window.__failMarkerWrite = true })
            await dialog.getByRole('button', { name: 'Konfirmasi Balik Penerimaan' }).click()
            await dialog.getByText('Pemulihan Tindakan Pembalikan Tertunda').waitFor()
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0, 'P3 reverseReceipt: retry POST button MUST be hidden when already proven')
            assert.equal(fixture.state.postCounts.reverseReceipt, p3RevRecBefore + 1)
            await page.evaluate(() => { window.__failMarkerWrite = false })
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).click()
            await dialog.getByRole('button', { name: 'Balikkan Pengiriman' }).waitFor()
            assert.equal(fixture.state.postCounts.reverseReceipt, p3RevRecBefore + 1, 'P3 reverseReceipt: total POST MUST stay exact 1')

            // P3.5 Reverse Dispatch
            const p3RevDispBefore = fixture.state.postCounts.reverseDispatch
            await dialog.getByRole('button', { name: 'Balikkan Pengiriman' }).click()
            await dialog.getByLabel(/Alasan Pembalikan/).fill('P3 uji balik pengiriman')
            await dialog.getByRole('checkbox').check()
            await page.evaluate(() => { window.__failMarkerWrite = true })
            await dialog.getByRole('button', { name: 'Konfirmasi Balik Pengiriman' }).click()
            await dialog.getByText('Pemulihan Tindakan Pembalikan Tertunda').waitFor()
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0, 'P3 reverseDispatch: retry POST button MUST be hidden when already proven')
            assert.equal(fixture.state.postCounts.reverseDispatch, p3RevDispBefore + 1)
            await page.evaluate(() => { window.__failMarkerWrite = false })
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).click()
            await dialog.getByRole('heading', { name: 'IWT-2026-000006', exact: true }).waitFor()
            await dialog.getByText('v5').first().waitFor()
            assert.equal(fixture.state.postCounts.reverseDispatch, p3RevDispBefore + 1, 'P3 reverseDispatch: total POST MUST stay exact 1')
            await page.keyboard.press('Escape')

            // === 3E. P2 CROSS-USER ISOLATION: ACCOUNT A SAVES DRAFT -> ACCOUNT B FORM STAYS UNLOCKED & LEAKS NOTHING ===
            const userB = makeUser(2, {
                roles: ['Super Admin'],
                permissions: ['warehouse-master.read', 'inter-warehouse-transfers.read', 'inter-warehouse-transfers.dispatch', 'inter-warehouse-transfers.receive', 'inter-warehouse-transfers.reverse'],
                assignedWarehouses: [10, 20],
                name: 'Admin Gudang B',
            })
            const pageUserB = await context.newPage()
            pageUserB.setDefaultTimeout(12000)
            pageUserB.on('pageerror', (err) => pageErrors.push(`userB: ${err.message}`))
            await pageUserB.goto(`${origin}/__iwt_harness`)
            await pageUserB.waitForFunction(() => typeof window.setSmokeUser === 'function')
            await pageUserB.evaluate((u) => window.setSmokeUser(u), userB)
            await pageUserB.evaluate(() => window.navigateTo({ name: 'user.inventory.stock', query: { tab: 'inter-warehouse-transfers' } }))

            await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
            await fillDraftModal(dialog, '3')

            await pageUserB.getByRole('button', { name: 'Buat Draft Transfer' }).click()
            const dlgUserB = pageUserB.getByRole('dialog')
            await fillDraftModal(dlgUserB, '2')

            const createBeforeCrossUser = fixture.state.postCounts.create
            await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).click()
            await dialog.getByRole('heading', { name: 'IWT-2026-000007', exact: true }).waitFor()
            await pageUserB.waitForTimeout(250)

            assert.equal(await dlgUserB.getByText('Draft Baru Sudah Dikonfirmasi dari Tab Lain').count(), 0, 'Cross-user: Account A save MUST NOT lock Account B modal')
            assert.equal(await dlgUserB.getByText('IWT-2026-000007').count(), 0, 'Cross-user: Account A draft number MUST NOT leak into Account B modal')
            assert.equal(await dlgUserB.getByLabel('Kuantitas baris 1').inputValue(), '2', 'Cross-user: Account B input MUST remain intact')
            assert.equal(await dlgUserB.getByRole('button', { name: 'Simpan Draft Transfer' }).count(), 1, 'Cross-user: Account B Simpan button MUST stay available')

            await dlgUserB.getByRole('button', { name: 'Simpan Draft Transfer' }).click()
            await dlgUserB.getByRole('heading', { name: 'IWT-2026-000008', exact: true }).waitFor()
            assert.equal(fixture.state.postCounts.create, createBeforeCrossUser + 2, 'Cross-user: both Account A and Account B must save their own drafts')
            await pageUserB.close()
            await page.keyboard.press('Escape')

            // === 3F. P3 CLOSE & REOPEN + GET 503: PROVEN EVIDENCE SURVIVES MODAL CLOSE & COMPLETES WITH EXACT 1 POST ===
            const createBeforeCloseReopen = fixture.state.postCounts.create
            const transfersBeforeCloseReopen = fixture.state.transfers.size
            await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
            await fillDraftModal(dialog, '2')
            await page.evaluate(() => { window.__failMarkerWrite = true })
            await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).click()
            await dialog.getByText('Pemulihan Pembuatan Draft Tertunda').waitFor()
            assert.equal(fixture.state.postCounts.create, createBeforeCloseReopen + 1)

            // Close modal (and detail fallback if present)
            await page.keyboard.press('Escape')
            await page.waitForTimeout(150)
            if (await dialog.count() > 0) await page.keyboard.press('Escape')

            // Force GET 503 while storage STILL fails -> reopen modal -> MUST stay cleanup-only (0 retry POST button)
            fixture.state.forceReconcileGet503 = true
            await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
            await dialog.getByText('Pemulihan Pembuatan Draft Tertunda').waitFor()
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).waitFor()
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0, 'P3 close/reopen + GET 503: retry POST button MUST stay hidden')
            assert.equal(fixture.state.postCounts.create, createBeforeCloseReopen + 1)

            // Close modal again, heal storage, KEEP GET 503 -> reopen modal -> completes from proven evidence, opens IWT-2026-000009 with exact 1 POST & 1 draft!
            await page.keyboard.press('Escape')
            await page.waitForTimeout(150)
            if (await dialog.count() > 0) await page.keyboard.press('Escape')
            await page.evaluate(() => { window.__failMarkerWrite = false })
            await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
            await dialog.getByRole('heading', { name: 'IWT-2026-000009', exact: true }).waitFor()
            assert.equal(fixture.state.postCounts.create, createBeforeCloseReopen + 1, 'P3 close/reopen create: MUST stay exact 1 POST')
            assert.equal(fixture.state.transfers.size, transfersBeforeCloseReopen + 1, 'P3 close/reopen create: MUST stay exact 1 draft')

            // Also verify close/reopen proven recovery on Dispatch & Receive with exact 1 POST each
            const dispatchBeforeCloseReopen = fixture.state.postCounts.dispatch
            await page.evaluate(() => { window.__failMarkerWrite = true })
            await dialog.getByRole('button', { name: 'Konfirmasi Kirim' }).click()
            await dialog.getByRole('button', { name: 'Ya, Konfirmasi Kirim' }).click()
            await dialog.getByText('Pemulihan Pengiriman Tertunda').waitFor()
            assert.equal(fixture.state.postCounts.dispatch, dispatchBeforeCloseReopen + 1)
            await page.keyboard.press('Escape')
            await page.evaluate(() => { window.__failMarkerWrite = false })
            await page.getByRole('button', { name: 'IWT-2026-000009', exact: true }).click()
            await dialog.getByText('Dalam Transit').first().waitFor()
            assert.equal(fixture.state.postCounts.dispatch, dispatchBeforeCloseReopen + 1, 'P3 close/reopen dispatch: MUST stay exact 1 POST')

            const receiveBeforeCloseReopen = fixture.state.postCounts.receive
            await page.evaluate(() => { window.__failMarkerWrite = true })
            await dialog.getByRole('button', { name: 'Catat Penerimaan' }).click()
            await dialog.getByLabel(recQtySelector).fill('1')
            await dialog.getByRole('button', { name: 'Simpan Penerimaan' }).click()
            await dialog.getByText('Pemulihan Penerimaan Tertunda').waitFor()
            assert.equal(fixture.state.postCounts.receive, receiveBeforeCloseReopen + 1)
            await page.keyboard.press('Escape')
            await page.evaluate(() => { window.__failMarkerWrite = false })
            await dialog.getByRole('button', { name: 'Lanjutkan Pemulihan Penerimaan' }).click()
            await dialog.getByText('Diterima Sebagian').first().waitFor()
            assert.equal(fixture.state.postCounts.receive, receiveBeforeCloseReopen + 1, 'P3 close/reopen receive: MUST stay exact 1 POST')
            await page.keyboard.press('Escape')

            // === 3G. P2 REGRESSION: REMOVEITEM + VERIFY GETITEM THROW -> CLOSE/REOPEN & RELOAD WITH GET 503 ===
            // Install reload-safe storage fault hook via addInitScript controlled by sessionStorage flags
            await page.addInitScript(() => {
                const origSet = Storage.prototype.setItem
                const origGet = Storage.prototype.getItem
                const origRemove = Storage.prototype.removeItem
                let throwNextVerifyGet = false
                Storage.prototype.setItem = function (k, v) {
                    if (this === window.localStorage && origGet.call(window.sessionStorage, '__smoke_fail_marker_write') === '1' && String(k).startsWith('inventory.iwtAction.confirmed.v1:')) {
                        throw new Error('QuotaExceededError simulated across reload')
                    }
                    return origSet.call(this, k, v)
                }
                Storage.prototype.removeItem = function (k) {
                    const res = origRemove.call(this, k)
                    const armedKind = this === window.localStorage ? origGet.call(window.sessionStorage, '__smoke_throw_after_remove') : null
                    if (armedKind) {
                        const matchPrefix = armedKind === '1'
                            ? 'inventory.iwtAction.pending.v1:iwt_create_draft:'
                            : `inventory.iwtAction.pending.v1:${armedKind}:`
                        if (String(k).startsWith(matchPrefix)) {
                            origRemove.call(window.sessionStorage, '__smoke_throw_after_remove')
                            origSet.call(window.sessionStorage, '__smoke_armed_get_throw_prefix', matchPrefix)
                            throwNextVerifyGet = true
                        }
                    }
                    return res
                }
                Storage.prototype.getItem = function (k) {
                    const throwPrefix = this === window.localStorage ? origGet.call(window.sessionStorage, '__smoke_armed_get_throw_prefix') : null
                    if (throwNextVerifyGet && throwPrefix && String(k).startsWith(throwPrefix)) {
                        throwNextVerifyGet = false
                        origRemove.call(window.sessionStorage, '__smoke_armed_get_throw_prefix')
                        throw new Error('Transient read-back error after removeItem')
                    }
                    return origGet.call(this, k)
                }
            })

            // Reload once to activate the reload-safe addInitScript cleanly
            fixture.state.forceReconcileGet503 = false
            await page.reload()
            await page.waitForFunction(() => typeof window.setSmokeUser === 'function')
            await page.getByRole('button', { name: 'Buat Draft Transfer' }).waitFor()

            const createBeforeP2Reload = fixture.state.postCounts.create
            const transfersBeforeP2Reload = fixture.state.transfers.size
            const expectedOriginalId = fixture.state.nextTransferId
            const expectedOriginalNumber = `IWT-2026-${String(expectedOriginalId).padStart(6, '0')}`

            await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
            await fillDraftModal(dialog, '3')
            // Step 1-2: POST succeeds, removeItem deletes snapshot, immediate verify getItem throws ONCE -> cleanupVerified: false & empty snapshot
            await page.evaluate(() => { sessionStorage.setItem('__smoke_throw_after_remove', '1') })
            await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).click()
            await dialog.getByText('Pemulihan Pembuatan Draft Tertunda').waitFor()
            assert.equal(fixture.state.postCounts.create, createBeforeP2Reload + 1)
            assert.equal(fixture.state.transfers.size, transfersBeforeP2Reload + 1)
            assert.equal(await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).count(), 1)
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0)

            // Step 3: While storage still fails marker finalize & GET returns 503, close and reopen modal:
            // MUST keep Selesaikan Pembersihan (Tanpa POST), hide Coba Lagi & hide Simpan Draft Transfer!
            fixture.state.forceReconcileGet503 = true
            await page.evaluate(() => { sessionStorage.setItem('__smoke_fail_marker_write', '1') })
            await page.keyboard.press('Escape')
            await page.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).waitFor()
            await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).waitFor()
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0, 'P2 reopen: Coba Lagi MUST stay hidden')
            assert.equal(await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).count(), 0, 'P2 reopen: Simpan Draft Transfer MUST stay hidden')
            assert.equal(fixture.state.postCounts.create, createBeforeP2Reload + 1)

            // Step 4a: Reload page with same localStorage while storage STILL fails & GET returns 503 (page-session cache is wiped!):
            // New draft form MUST be blocked; Selesaikan Pembersihan (Tanpa POST) MUST appear!
            await page.reload()
            await page.waitForFunction(() => typeof window.setSmokeUser === 'function')
            await page.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).waitFor()
            await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).waitFor()
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0, 'P2 reload (storage failing): Coba Lagi MUST stay hidden')
            assert.equal(await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).count(), 0, 'P2 reload (storage failing): Simpan Draft Transfer MUST be blocked')
            assert.equal(fixture.state.postCounts.create, createBeforeP2Reload + 1)
            assert.equal(fixture.state.transfers.size, transfersBeforeP2Reload + 1)

            // Step 4b: Heal storage while GET STILL returns 503 -> click Selesaikan Pembersihan (Tanpa POST) -> opens ORIGINAL draft!
            await page.evaluate(() => { sessionStorage.removeItem('__smoke_fail_marker_write') })
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).click()
            await dialog.getByRole('heading', { name: expectedOriginalNumber, exact: true }).waitFor()
            assert.equal(fixture.state.postCounts.create, createBeforeP2Reload + 1, 'P2 recovery: total POST MUST stay exact 1')
            assert.equal(fixture.state.transfers.size, transfersBeforeP2Reload + 1, 'P2 recovery: total drafts MUST stay exact 1')
            await page.keyboard.press('Escape')

            // Step 5: Intentional new draft AFTER recovery completes MUST succeed cleanly!
            fixture.state.forceReconcileGet503 = false
            const expectedIntentionalNumber = `IWT-2026-${String(expectedOriginalId + 1).padStart(6, '0')}`
            await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
            await fillDraftModal(dialog, '1')
            await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).click()
            await dialog.getByRole('heading', { name: expectedIntentionalNumber, exact: true }).waitFor()
            assert.equal(fixture.state.postCounts.create, createBeforeP2Reload + 2, 'Intentional new draft after recovery must create 1 new POST')
            assert.equal(fixture.state.transfers.size, transfersBeforeP2Reload + 2, 'Intentional new draft after recovery must create 1 new draft')
            await page.keyboard.press('Escape')

            // === 3H. P2 REGRESSION ON DISPATCH, PARTIAL RECEIPT (6 KG + 4 KG), AND REVERSAL WHEN SNAPSHOT IS EMPTY ===
            // Create a fresh 10 kg transfer
            const p2FlowTransferId = fixture.state.nextTransferId
            const p2FlowTransferNumber = `IWT-2026-${String(p2FlowTransferId).padStart(6, '0')}`
            await page.getByRole('button', { name: 'Buat Draft Transfer' }).click()
            await fillDraftModal(dialog, '10')
            await dialog.getByRole('button', { name: 'Simpan Draft Transfer' }).click()
            await dialog.getByRole('heading', { name: p2FlowTransferNumber, exact: true }).waitFor()

            // 1) DISPATCH: removeItem deletes snapshot, verify getItem throws once -> cleanupVerified:false & empty snapshot
            const dispatchBeforeEmptySnap = fixture.state.postCounts.dispatch
            await page.evaluate(() => { sessionStorage.setItem('__smoke_throw_after_remove', 'iwt_dispatch') })
            await dialog.getByRole('button', { name: 'Konfirmasi Kirim' }).click()
            await dialog.getByRole('button', { name: 'Ya, Konfirmasi Kirim' }).click()
            await dialog.getByText('Pemulihan Pengiriman Tertunda').waitFor()
            assert.equal(fixture.state.postCounts.dispatch, dispatchBeforeEmptySnap + 1)

            // Close Detail & reopen while storage fails marker finalization (transfer is already in_transit on server, can_dispatch=false)
            await page.evaluate(() => { sessionStorage.setItem('__smoke_fail_marker_write', '1') })
            await page.keyboard.press('Escape')
            await page.getByRole('button', { name: p2FlowTransferNumber, exact: true }).click()
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).waitFor()
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0, 'Dispatch empty-snapshot reopen: retry POST hidden')
            assert.equal(await dialog.getByRole('button', { name: 'Ya, Konfirmasi Kirim' }).count(), 0, 'Dispatch empty-snapshot reopen: submit hidden')

            // Heal storage & complete dispatch cleanup (0 extra POST)
            await page.evaluate(() => { sessionStorage.removeItem('__smoke_fail_marker_write') })
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).click()
            await dialog.getByText('Dalam Transit').first().waitFor()
            assert.equal(fixture.state.postCounts.dispatch, dispatchBeforeEmptySnap + 1, 'Dispatch recovery must stay exact 1 POST')
            // Sync fixture balances to Transit=10, Dest=0 relative to transfer #p2FlowTransferId
            const transitBeforeRec = fixture.state.balances[102]
            const destBeforeRec = fixture.state.balances[201]

            // 2) PARTIAL RECEIPT (6 kg -> cleanupVerified:false & empty snapshot -> reopen -> cleanup -> intentional 4 kg -> completed!)
            const receiveBeforeEmptySnap = fixture.state.postCounts.receive
            const receiptsBeforeEmptySnap = fixture.state.receipts.size
            await dialog.getByRole('button', { name: 'Catat Penerimaan' }).click()
            await dialog.getByLabel(recQtySelector).fill('6')
            await page.evaluate(() => { sessionStorage.setItem('__smoke_throw_after_remove', 'iwt_receive') })
            await dialog.getByRole('button', { name: 'Simpan Penerimaan' }).click()
            await dialog.getByText('Pemulihan Penerimaan Tertunda').waitFor()
            assert.equal(fixture.state.postCounts.receive, receiveBeforeEmptySnap + 1)
            assert.equal(fixture.state.receipts.size, receiptsBeforeEmptySnap + 1)
            const firstReceiptId = fixture.state.nextReceiptId - 1
            const firstReceiptNumber = `IWR-2026-${String(firstReceiptId).padStart(6, '0')}`
            const firstReceiptUuid = fixture.state.receipts.get(firstReceiptId)?.client_request_id

            // Close Receive modal and keep storage failing marker finalization, then reopen Receive modal:
            // Recovery UI MUST appear immediately on open (BEFORE typing), Simpan Penerimaan & retry POST hidden, input locked!
            await page.evaluate(() => { sessionStorage.setItem('__smoke_fail_marker_write', '1') })
            await page.keyboard.press('Escape')
            await dialog.getByRole('button', { name: 'Lanjutkan Pemulihan Penerimaan' }).click()
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).waitFor()
            assert.equal(await dialog.getByRole('button', { name: 'Simpan Penerimaan' }).count(), 0, 'Partial receipt reopen: Simpan Penerimaan MUST be hidden immediately')
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0, 'Partial receipt reopen: retry POST MUST stay hidden')
            assert.equal(await dialog.getByLabel(recQtySelector).isDisabled(), true, 'Partial receipt reopen: qty input MUST be disabled during unfinalized cleanup')

            // Heal storage & click Selesaikan Pembersihan (Tanpa POST) -> finishes UUID 1 with pendingSnapshot=null & refreshes Detail!
            await page.evaluate(() => { sessionStorage.removeItem('__smoke_fail_marker_write') })
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).click()
            await dialog.getByText('Diterima Sebagian').first().waitFor()
            await dialog.locator(`button:has-text("${firstReceiptNumber}") >> visible=true`).first().waitFor()
            assert.equal(fixture.state.postCounts.receive, receiveBeforeEmptySnap + 1, 'After partial cleanup: total receive POST MUST remain 1')
            assert.equal(fixture.state.receipts.size, receiptsBeforeEmptySnap + 1, 'After partial cleanup: total receipts MUST remain 1')
            assert.equal(fixture.state.balances[102], transitBeforeRec - 6, 'Transit balance must be 4 kg remaining for this transfer')
            assert.equal(fixture.state.balances[201], destBeforeRec + 6, 'Destination balance must be +6 kg')

            // Now intentionally receive remaining 4 kg -> sends 1 NEW POST with a NEW UUID -> completed (Transit=0, Dest=+10)!
            await dialog.getByRole('button', { name: 'Catat Penerimaan' }).click()
            assert.equal(await dialog.getByRole('button', { name: 'Simpan Penerimaan' }).count(), 1)
            await dialog.getByLabel(recQtySelector).fill('4')
            await dialog.getByRole('button', { name: 'Simpan Penerimaan' }).click()
            await dialog.getByText('Selesai').first().waitFor()
            const secondReceiptId = fixture.state.nextReceiptId - 1
            const secondReceiptNumber = `IWR-2026-${String(secondReceiptId).padStart(6, '0')}`
            const secondReceiptUuid = fixture.state.receipts.get(secondReceiptId)?.client_request_id
            assert.notEqual(secondReceiptUuid, firstReceiptUuid, 'Second intentional receipt MUST use a new UUID')
            assert.equal(fixture.state.postCounts.receive, receiveBeforeEmptySnap + 2, 'Total receive POSTs after 6 kg + 4 kg must be exact 2')
            assert.equal(fixture.state.receipts.size, receiptsBeforeEmptySnap + 2, 'Total receipts must be exact 2')
            await dialog.locator(`button:has-text("${secondReceiptNumber}") >> visible=true`).first().waitFor()
            assert.equal(fixture.state.transfers.get(p2FlowTransferId).status, 'completed')
            assert.equal(fixture.state.balances[102], transitBeforeRec - 10, 'Transit balance after full 10 kg receipt must return by -10')
            assert.equal(fixture.state.balances[201], destBeforeRec + 10, 'Destination balance after full 10 kg receipt must reach +10')
            console.log(`S7P5 [${viewport.name}] P2 partial-receipt verified:`, JSON.stringify({
                transferId: p2FlowTransferId,
                transferNumber: p2FlowTransferNumber,
                transferStatusAfterFullReceipt: fixture.state.transfers.get(p2FlowTransferId).status,
                firstReceipt: { id: firstReceiptId, number: firstReceiptNumber, uuid: firstReceiptUuid },
                secondReceipt: { id: secondReceiptId, number: secondReceiptNumber, uuid: secondReceiptUuid },
                receivePostsDelta: fixture.state.postCounts.receive - receiveBeforeEmptySnap,
                receiptDocsDelta: fixture.state.receipts.size - receiptsBeforeEmptySnap,
                transitAfterFirst6kg: transitBeforeRec - 6,
                transitAfterSecond4kg: fixture.state.balances[102],
                destDeltaAfterFirst6kg: 6,
                destDeltaAfterSecond4kg: fixture.state.balances[201] - destBeforeRec,
            }))

            // 3) REVERSAL (reverse_receipt on secondReceipt & reverse_dispatch) also handle empty-snapshot unfinalized marker cleanly!
            const revRecBeforeEmpty = fixture.state.postCounts.reverseReceipt
            const rec2Btn = dialog.locator(`button:has-text("${secondReceiptNumber}") >> visible=true`).first()
            await rec2Btn.click()
            await dialog.getByRole('heading', { name: secondReceiptNumber, exact: true }).waitFor()
            await dialog.getByRole('button', { name: 'Balikkan Penerimaan' }).click()
            await dialog.getByLabel(/Alasan Pembalikan/).fill('P2 uji empty-snap balik penerimaan')
            await dialog.getByRole('checkbox').check()
            await page.evaluate(() => { sessionStorage.setItem('__smoke_throw_after_remove', 'iwt_reverse_receipt') })
            await dialog.getByRole('button', { name: 'Konfirmasi Balik Penerimaan' }).click()
            await dialog.getByText('Pemulihan Tindakan Pembalikan Tertunda').waitFor()
            assert.equal(fixture.state.postCounts.reverseReceipt, revRecBeforeEmpty + 1)

            // Reopen from Detail row ('Pulihkan Balik') while marker write still fails -> cleanup-only without POST!
            await page.evaluate(() => { sessionStorage.setItem('__smoke_fail_marker_write', '1') })
            await page.keyboard.press('Escape')
            await dialog.getByRole('button', { name: 'Pulihkan Balik' }).first().click()
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).waitFor()
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0)
            assert.equal(await dialog.getByRole('button', { name: 'Konfirmasi Balik Penerimaan' }).count(), 0)

            await page.evaluate(() => { sessionStorage.removeItem('__smoke_fail_marker_write') })
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).click()
            await dialog.getByText('Diterima Sebagian').first().waitFor()
            assert.equal(fixture.state.postCounts.reverseReceipt, revRecBeforeEmpty + 1, 'Reverse receipt recovery must stay exact 1 POST')

            // Reverse Receipt #1 normally so transfer returns to in_transit (can_reverse: true), then test reverse_dispatch with empty snapshot!
            const rec1Btn = dialog.locator(`button:has-text("${firstReceiptNumber}") >> visible=true`).first()
            await rec1Btn.click()
            await dialog.getByRole('heading', { name: firstReceiptNumber, exact: true }).waitFor()
            await dialog.getByRole('button', { name: 'Balikkan Penerimaan' }).click()
            await dialog.getByLabel(/Alasan Pembalikan/).fill('Kembali ke in_transit untuk uji balik kirim')
            await dialog.getByRole('checkbox').check()
            await dialog.getByRole('button', { name: 'Konfirmasi Balik Penerimaan' }).click()
            await dialog.getByRole('button', { name: 'Balikkan Pengiriman' }).waitFor()

            const revDispBeforeEmpty = fixture.state.postCounts.reverseDispatch
            await dialog.getByRole('button', { name: 'Balikkan Pengiriman' }).click()
            await dialog.getByLabel(/Alasan Pembalikan/).fill('P2 uji empty-snap balik pengiriman')
            await dialog.getByRole('checkbox').check()
            await page.evaluate(() => { sessionStorage.setItem('__smoke_throw_after_remove', 'iwt_reverse_dispatch') })
            await dialog.getByRole('button', { name: 'Konfirmasi Balik Pengiriman' }).click()
            await dialog.getByText('Pemulihan Tindakan Pembalikan Tertunda').waitFor()
            assert.equal(fixture.state.postCounts.reverseDispatch, revDispBeforeEmpty + 1)

            // Reopen via Detail banner ('Lanjutkan Pemulihan Balik Kirim') while marker write fails -> cleanup-only without POST!
            await page.evaluate(() => { sessionStorage.setItem('__smoke_fail_marker_write', '1') })
            await page.keyboard.press('Escape')
            await dialog.getByRole('button', { name: 'Lanjutkan Pemulihan Balik Kirim' }).click()
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).waitFor()
            assert.equal(await dialog.getByRole('button', { name: 'Coba Lagi dengan UUID Asli' }).count(), 0)
            assert.equal(await dialog.getByRole('button', { name: 'Konfirmasi Balik Pengiriman' }).count(), 0)

            await page.evaluate(() => { sessionStorage.removeItem('__smoke_fail_marker_write') })
            await dialog.getByRole('button', { name: 'Selesaikan Pembersihan (Tanpa POST)' }).click()
            await dialog.getByRole('heading', { name: p2FlowTransferNumber, exact: true }).waitFor()
            await dialog.getByText('Dibalikkan').first().waitFor()
            assert.equal(fixture.state.postCounts.reverseDispatch, revDispBeforeEmpty + 1, 'Reverse dispatch recovery must stay exact 1 POST')
            await dialog.getByRole('button', { name: 'Tutup detail' }).click()
            await dialog.waitFor({ state: 'detached' })
        } finally {
            fixture.state.forceReconcileGet503 = false
            await page.evaluate(() => {
                sessionStorage.removeItem('__smoke_fail_marker_write')
                sessionStorage.removeItem('__smoke_throw_after_remove')
                sessionStorage.removeItem('__smoke_armed_get_throw_prefix')
                if (window.__origStorageSetItem) {
                    Storage.prototype.setItem = window.__origStorageSetItem
                    delete window.__origStorageSetItem
                }
                window.__failMarkerWrite = false
            })
        }

        // === 4. PAGINATION & FILTERS ===
        fixture.state.extraPaginationRows = true
        await page.getByLabel('Muat ulang daftar transfer antargudang').click()
        await page.getByRole('button', { name: '2', exact: true }).waitFor()
        await page.getByRole('button', { name: '2', exact: true }).click()
        fixture.state.extraPaginationRows = false

        // === 5. TRANSFER-ONLY READER WITHOUT LEDGER PERMISSION ===
        const readerOnlyUser = makeUser(9, {
            permissions: ['inter-warehouse-transfers.read'],
            assignedWarehouses: [10],
            name: 'Pembaca Transfer Saja',
        })
        fixture.state.activeActor = {
            canViewLedger: false,
            assignedWarehouses: [10],
            perms: ['inter-warehouse-transfers.read'],
        }
        const whBefore = fixture.state.warehouseRequests
        const balBefore = fixture.state.balanceRequests

        await page.evaluate((u) => window.setSmokeUser(u), readerOnlyUser)
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.stock' }))
        await page.getByRole('tab', { name: 'Transfer Antargudang' }).waitFor()
        assert.equal(await page.getByRole('tab', { name: 'Saldo Stok' }).count(), 0)
        assert.equal(await page.getByRole('tab', { name: 'Riwayat Mutasi' }).count(), 0)
        assert.equal(await page.getByRole('tab', { name: 'Saldo Awal' }).count(), 0)
        assert.equal(await page.getByRole('button', { name: 'Buat Draft Transfer' }).count(), 0)
        assert.equal(fixture.state.warehouseRequests, whBefore, 'Transfer-only user must NOT call /warehouses')
        assert.equal(fixture.state.balanceRequests, balBefore, 'Transfer-only user must NOT call /stock-balances')

        // Open detail as reader without ledger -> no ledger link, no mutation buttons
        await page.getByRole('button', { name: 'IWT-2026-000002', exact: true }).click()
        await dialog.getByRole('heading', { name: 'IWT-2026-000002', exact: true }).waitFor()
        assert.equal(await dialog.getByRole('button', { name: /Posting Kirim/ }).count(), 0)
        assert.equal(await dialog.getByRole('button', { name: 'Catat Penerimaan' }).count(), 0)
        assert.equal(await dialog.getByRole('button', { name: 'Balikkan Pengiriman' }).count(), 0)
        await page.keyboard.press('Escape')

        // Direct URL to internal Stock Transfer route must redirect to dashboard
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.stock.transfers.create' }))
        assert.equal((await page.evaluate(() => window.getRouteSnapshot())).name, 'user.dashboard')

        // 403 list error state
        fixture.state.injectNext = { endpoint: 'list', mode: '403' }
        await page.evaluate(() => window.navigateTo({ name: 'user.inventory.stock', query: { tab: 'inter-warehouse-transfers' } }))
        await page.getByText('Akses Transfer Antargudang Ditolak').waitFor()

        assert.deepEqual(pageErrors, [], `${viewport.name}: unexpected page errors: ${pageErrors.join('; ')}`)
        await context.close()
        console.log(`PASS S7P5 [${viewport.name} ${viewport.width}x${viewport.height}] Inter-Warehouse Transfer UI`)
    }
} finally {
    await browser?.close()
    await server.close()
}
