// Targeted Playwright smoke suite for Inventory Sprint 8 Fase 4 — UI BOM & Work Order.
// NOTE: Uses an in-process Vite stateful simulated API matching Laravel Sprint 8 Fase 2–3 contracts.
// Real Vue -> Laravel -> MySQL 8.0.46 UAT is scheduled for Sprint 8 Fase 5.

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

const invChildren = inventoryRoutes[0].children.map((child) => ({
    ...child,
    path: child.path ? '/inventory/' + child.path : '/inventory',
}))

const router = createRouter({
    history: createWebHistory(),
    routes: [
        { path: '/', name: 'user.dashboard', component: placeholder('Dashboard Fallback'), meta: { requiresAuth: true } },
        { path: '/login', name: 'login', component: placeholder('Login'), meta: { guest: true } },
        ...invChildren,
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
})

app.use(router)
router.isReady().then(() => app.mount('#app'))
`

function makeUsers() {
    return {
        planner: {
            id: 101,
            account_type: 'employee',
            roles: [],
            all_permissions: [
                'warehouse-master.read',
                'manufacturing-boms.view',
                'manufacturing-boms.manage-draft',
                'manufacturing-boms.manage-status',
                'manufacturing-work-orders.view',
                'manufacturing-work-orders.manage-draft',
                'manufacturing-work-orders.manage-status',
            ],
            employee: { id: 11, company_id: 1, name: 'Planner Pilot', company: { id: 1, code: 'PSI', name: 'PT Padma Soode' } },
        },
        woOnly: {
            id: 102,
            account_type: 'employee',
            roles: [],
            all_permissions: ['manufacturing-work-orders.view'],
            employee: { id: 12, company_id: 1, name: 'Pembaca WO', company: { id: 1, code: 'PSI', name: 'PT Padma Soode' } },
        },
        superAdmin: {
            id: 103,
            account_type: 'employee',
            roles: [{ name: 'Super Admin' }],
            all_permissions: [],
            employee: { id: 13, company_id: 1, name: 'Super Admin', company: { id: 1, code: 'PSI', name: 'PT Padma Soode' } },
        },
    }
}

function createMockState() {
    const stockItemsByCompany = {
        1: [
            { id: 10, company_id: 1, item_id: 100, stock_unit_id: 1, allows_fraction: false, item: { id: 100, code: 'FG-001', name: 'Panel Produk', item_type: 'Finished Goods', deleted_at: null }, stock_unit: { id: 1, code: 'PCS', name: 'Pieces' } },
            { id: 11, company_id: 1, item_id: 101, stock_unit_id: 2, allows_fraction: true, item: { id: 101, code: 'RM-A', name: 'Bahan A Resin', item_type: 'Raw Material', deleted_at: null }, stock_unit: { id: 2, code: 'KG', name: 'Kilogram' } },
            { id: 12, company_id: 1, item_id: 102, stock_unit_id: 1, allows_fraction: false, item: { id: 102, code: 'RM-B', name: 'Bahan B Sekrup', item_type: 'Raw Material', deleted_at: null }, stock_unit: { id: 1, code: 'PCS', name: 'Pieces' } },
        ],
        2: [
            { id: 20, company_id: 2, item_id: 200, stock_unit_id: 1, allows_fraction: false, item: { id: 200, code: 'FG-C2', name: 'Produk Cabang 2', item_type: 'Finished Goods', deleted_at: null }, stock_unit: { id: 1, code: 'PCS', name: 'Pieces' } },
        ],
    }

    const warehousesByCompany = {
        1: [{ id: 1, company_id: 1, code: 'WH-A1', name: 'Gudang Produksi A1', is_active: true }],
        2: [{ id: 2, company_id: 2, code: 'WH-B1', name: 'Gudang Produksi B1', is_active: true }],
    }

    const stockAvailableByWhItem = {
        '1:11': '8.0000',
        '1:12': '60.0000',
    }

    const boms = []
    const workOrders = []
    let nextBomId = 1
    let nextBomLineId = 1
    let nextWoId = 1
    let nextWoLineId = 1
    let failNextBomCreateWith503 = false
    let failNextWoCreateWith503 = false
    let failNextBomCreateWithStatus = null
    let failNextWoCreateWithStatus = null
    let denyStockItemsLookup = false
    let holdNextBomPostGate = null
    let holdNextWoPostGate = null
    let holdNextBomPage2Gate = null
    let bomCreateRequests = []
    let woCreateRequests = []
    let lastBomCreateResponse = null
    let lastWoCreateResponse = null

    function scale4(val) {
        const [w, f = ''] = String(val).trim().split('.')
        return BigInt(w) * 10000n + BigInt(f.padEnd(4, '0').slice(0, 4))
    }

    function fmt4(big) {
        const w = big / 10000n
        const f = (big % 10000n).toString().padStart(4, '0')
        return `${w}.${f}`
    }

    function enrichWo(wo, isViewerOnly = false) {
        const wh = (warehousesByCompany[wo.company_id] || []).find((w) => w.id === wo.warehouse_id) || { id: wo.warehouse_id, code: 'WH', name: 'Gudang', is_active: true }
        const lines = wo.lines.map((line) => {
            if (line.force_not_comparable) {
                return { ...line, availability_status: 'not_comparable', quantity_available: null, quantity_shortage: null }
            }
            const avail = stockAvailableByWhItem[`${wo.warehouse_id}:${line.component_stock_item_id}`] ?? '0.0000'
            const req = scale4(line.quantity_required)
            const av = scale4(avail)
            const shortage = req > av ? fmt4(req - av) : '0.0000'
            return { ...line, availability_status: 'comparable', quantity_available: avail, quantity_shortage: shortage }
        })
        const isDraft = wo.status === 'draft'
        return {
            ...wo,
            warehouse: wh,
            lines,
            can_update: !isViewerOnly && isDraft,
            can_release: !isViewerOnly && isDraft,
            can_cancel: !isViewerOnly && isDraft,
        }
    }

    return {
        stockItemsByCompany,
        warehousesByCompany,
        boms,
        workOrders,
        bomCreateRequests,
        woCreateRequests,
        getLastBomCreateResponse: () => lastBomCreateResponse,
        getLastWoCreateResponse: () => lastWoCreateResponse,
        setFailNextBomCreateWith503: (v) => { failNextBomCreateWith503 = v },
        setFailNextWoCreateWith503: (v) => { failNextWoCreateWith503 = v },
        setFailNextBomCreateWithStatus: (s) => { failNextBomCreateWithStatus = s },
        setFailNextWoCreateWithStatus: (s) => { failNextWoCreateWithStatus = s },
        setDenyStockItemsLookup: (v) => { denyStockItemsLookup = v },
        setHoldNextBomPostGate: (gate) => { holdNextBomPostGate = gate },
        setHoldNextWoPostGate: (gate) => { holdNextWoPostGate = gate },
        setHoldNextBomPage2Gate: (gate) => { holdNextBomPage2Gate = gate },
        seedLegacyScale4Bom(companyId = 1) {
            const items = stockItemsByCompany[companyId] || []
            const prod = items[0]
            const fracItem = items.find((i) => i.allows_fraction) || items[1] || prod
            const bomId = nextBomId++
            const bom = {
                id: bomId,
                company_id: companyId,
                product_stock_item_id: prod.id,
                product_stock_item: prod,
                product_unit_id: prod.stock_unit_id,
                product_unit: prod.stock_unit,
                revision: 99,
                base_output_quantity: '10.0000',
                status: 'retired',
                version: 3,
                note: 'BOM lama skala empat',
                client_request_id: '00000000-0000-4000-8000-000000009999',
                created_by_user: { id: 103, name: 'Super Admin' },
                activated_by_user: { id: 103, name: 'Super Admin' },
                retired_by_user: { id: 103, name: 'Super Admin' },
                lines: [
                    {
                        id: nextBomLineId++,
                        bom_id: bomId,
                        component_stock_item_id: fracItem.id,
                        component_stock_item: fracItem,
                        unit_id: fracItem.stock_unit_id,
                        unit: fracItem.stock_unit,
                        quantity: '10.0000',
                    },
                    {
                        id: nextBomLineId++,
                        bom_id: bomId,
                        component_stock_item_id: fracItem.id,
                        component_stock_item: fracItem,
                        unit_id: fracItem.stock_unit_id,
                        unit: fracItem.stock_unit,
                        quantity: '10.0500',
                    },
                    {
                        id: nextBomLineId++,
                        bom_id: bomId,
                        component_stock_item_id: fracItem.id,
                        component_stock_item: fracItem,
                        unit_id: fracItem.stock_unit_id,
                        unit: fracItem.stock_unit,
                        quantity: '0.0001',
                    },
                ],
            }
            boms.push(bom)
            return bom
        },
        seedActiveBomsForCompany(companyId, count) {
            const prod = (stockItemsByCompany[companyId] || [])[0]
            for (let i = 1; i <= count; i++) {
                boms.push({
                    id: nextBomId++,
                    company_id: companyId,
                    product_stock_item_id: prod.id + i,
                    product_stock_item: { ...prod, id: prod.id + i, item: { id: 200 + i, code: `FG-C${companyId}-${String(i).padStart(3, '0')}`, name: `Produk Aktif ${i}`, deleted_at: null } },
                    product_unit_id: prod.stock_unit_id,
                    product_unit: prod.stock_unit,
                    revision: 1,
                    base_output_quantity: '10.0000',
                    status: 'active',
                    version: 2,
                    note: null,
                    client_request_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
                    created_by_user: { id: 103, name: 'Super Admin' },
                    activated_by_user: { id: 103, name: 'Super Admin' },
                    retired_by_user: null,
                    lines: [{
                        id: nextBomLineId++,
                        bom_id: nextBomId - 1,
                        component_stock_item_id: prod.id,
                        component_stock_item: prod,
                        unit_id: prod.stock_unit_id,
                        unit: prod.stock_unit,
                        quantity: '2.0000',
                    }],
                })
            }
        },
        async handleApi(method, urlStr, body, currentPersona) {
            const url = new URL(urlStr, 'http://localhost')
            const p = url.pathname

            if (p === '/api/v1/companies' || p === '/api/v1/companies/search') {
                return { status: 200, data: { data: [{ id: 1, code: 'PSI', name: 'PT Padma Soode' }, { id: 2, code: 'PSB', name: 'PT Padma Cabang' }] } }
            }
            if (p === '/api/v1/inventory/goods-receipts') {
                return { status: 200, data: { data: [], meta: { total: 0 } } }
            }

            const compMatch = /^\/api\/v1\/inventory\/companies\/(\d+)(\/.*)$/.exec(p)
            if (!compMatch) return null
            const companyId = Number(compMatch[1])
            const sub = compMatch[2]

            if (sub === '/stock-items' && method === 'GET') {
                if (denyStockItemsLookup) return { status: 403, data: { message: 'Akses item stok ditolak.' } }
                const itemType = url.searchParams.get('item_type') || ''
                const search = (url.searchParams.get('search') || '').trim().toLowerCase()
                let rows = (stockItemsByCompany[companyId] || []).map(({ id, item, stock_unit, allows_fraction }) => ({
                    id, item, unit: stock_unit, allows_fraction,
                }))
                if (itemType) {
                    rows = rows.filter((r) => r.item?.item_type === itemType)
                }
                if (search) {
                    rows = rows.filter((r) =>
                        String(r.item?.code || '').toLowerCase().includes(search)
                        || String(r.item?.name || '').toLowerCase().includes(search)
                    )
                }
                return { status: 200, data: { data: rows, meta: { current_page: 1, last_page: 1, per_page: 50, total: rows.length, from: rows.length ? 1 : 0, to: rows.length }, links: {} } }
            }

            if (sub === '/warehouses' && method === 'GET') {
                return { status: 200, data: { data: warehousesByCompany[companyId] || [] } }
            }

            if (sub === '/stock-balances' && method === 'GET') {
                return { status: 200, data: { data: [], meta: { total: 0 } } }
            }

            // --- BOM endpoints ---
            if (sub === '/boms' && method === 'GET') {
                let list = boms.filter((b) => b.company_id === companyId)
                const st = url.searchParams.get('status')
                const prod = url.searchParams.get('product_stock_item_id')
                const perPage = Math.max(1, Number(url.searchParams.get('per_page') || 25))
                const page = Math.max(1, Number(url.searchParams.get('page') || 1))
                if (page === 2 && holdNextBomPage2Gate) {
                    const gate = holdNextBomPage2Gate
                    holdNextBomPage2Gate = null
                    gate.entered()
                    await gate.releasePromise
                }
                if (st) list = list.filter((b) => b.status === st)
                if (prod) list = list.filter((b) => b.product_stock_item_id === Number(prod))
                list = [...list].sort((a, b) => a.id - b.id)
                const total = list.length
                const lastPage = Math.max(1, Math.ceil(total / perPage))
                const offset = (page - 1) * perPage
                const sliced = list.slice(offset, offset + perPage)
                return {
                    status: 200,
                    data: {
                        data: sliced,
                        meta: {
                            current_page: page,
                            last_page: lastPage,
                            per_page: perPage,
                            total,
                            from: sliced.length ? offset + 1 : 0,
                            to: offset + sliced.length,
                        },
                        links: {},
                    },
                }
            }

            if (sub === '/boms' && method === 'POST') {
                bomCreateRequests.push({ companyId, client_request_id: body.client_request_id, payload: structuredClone(body) })
                if (holdNextBomPostGate) {
                    const gate = holdNextBomPostGate
                    holdNextBomPostGate = null
                    gate.entered()
                    await gate.releasePromise
                }
                if (failNextBomCreateWithStatus) {
                    const status = failNextBomCreateWithStatus
                    failNextBomCreateWithStatus = null
                    return {
                        status,
                        data: { message: status === 404 ? 'Dokumen BOM tidak ditemukan.' : 'Akses manajemen draft BOM ditolak.' },
                    }
                }
                if (failNextBomCreateWith503) {
                    failNextBomCreateWith503 = false
                    const items = stockItemsByCompany[companyId] || []
                    const prod = items.find((i) => i.id === Number(body.product_stock_item_id))
                    const rev = boms.filter((b) => b.company_id === companyId && b.product_stock_item_id === prod.id).reduce((m, b) => Math.max(m, b.revision), 0) + 1
                    const bom = {
                        id: nextBomId++,
                        company_id: companyId,
                        product_stock_item_id: prod.id,
                        product_stock_item: prod,
                        product_unit_id: prod.stock_unit_id,
                        product_unit: prod.stock_unit,
                        revision: rev,
                        base_output_quantity: body.base_output_quantity,
                        status: 'draft',
                        version: 1,
                        note: body.note ?? null,
                        client_request_id: body.client_request_id,
                        created_by: 101,
                        created_by_user: { id: 101, name: 'Planner Pilot' },
                        activated_by: null,
                        activated_by_user: null,
                        activated_at: null,
                        retired_by: null,
                        retired_by_user: null,
                        retired_at: null,
                        lines: (body.lines || []).map((l) => {
                            const comp = items.find((i) => i.id === Number(l.component_stock_item_id))
                            return {
                                id: nextBomLineId++,
                                bom_id: nextBomId - 1,
                                component_stock_item_id: comp.id,
                                component_stock_item: comp,
                                unit_id: comp.stock_unit_id,
                                unit: comp.stock_unit,
                                quantity: l.quantity,
                            }
                        }),
                    }
                    boms.push(bom)
                    return { status: 503, data: { message: 'Gateway timeout simulasi BOM.' } }
                }
                const existing = boms.find((b) => b.company_id === companyId && b.client_request_id === body.client_request_id)
                if (existing) {
                    lastBomCreateResponse = { status: 200, id: existing.id, revision: existing.revision }
                    return { status: 200, data: { data: existing } }
                }
                const items = stockItemsByCompany[companyId] || []
                const prod = items.find((i) => i.id === Number(body.product_stock_item_id))
                const rev = boms.filter((b) => b.company_id === companyId && b.product_stock_item_id === prod.id).reduce((m, b) => Math.max(m, b.revision), 0) + 1
                const bom = {
                    id: nextBomId++,
                    company_id: companyId,
                    product_stock_item_id: prod.id,
                    product_stock_item: prod,
                    product_unit_id: prod.stock_unit_id,
                    product_unit: prod.stock_unit,
                    revision: rev,
                    base_output_quantity: body.base_output_quantity,
                    status: 'draft',
                    version: 1,
                    note: body.note ?? null,
                    client_request_id: body.client_request_id,
                    created_by: 101,
                    created_by_user: { id: 101, name: 'Planner Pilot' },
                    activated_by: null,
                    activated_by_user: null,
                    activated_at: null,
                    retired_by: null,
                    retired_by_user: null,
                    retired_at: null,
                    lines: (body.lines || []).map((l) => {
                        const comp = items.find((i) => i.id === Number(l.component_stock_item_id))
                        return {
                            id: nextBomLineId++,
                            bom_id: nextBomId - 1,
                            component_stock_item_id: comp.id,
                            component_stock_item: comp,
                            unit_id: comp.stock_unit_id,
                            unit: comp.stock_unit,
                            quantity: l.quantity,
                        }
                    }),
                }
                boms.push(bom)
                return { status: 201, data: { data: bom } }
            }

            const bomDetailMatch = /^\/boms\/(\d+)(\/activate|\/retire)?$/.exec(sub)
            if (bomDetailMatch) {
                const bomId = Number(bomDetailMatch[1])
                const action = bomDetailMatch[2] || ''
                const bom = boms.find((b) => b.company_id === companyId && b.id === bomId)
                if (!bom) return { status: 404, data: { message: 'Dokumen BOM tidak ditemukan.' } }
                if (method === 'GET' && !action) return { status: 200, data: { data: bom } }
                if (method === 'PATCH' && !action) {
                    if (Number(body.expected_version) !== bom.version) {
                        return { status: 409, data: { message: 'Versi BOM berubah.' } }
                    }
                    const items = stockItemsByCompany[companyId] || []
                    bom.base_output_quantity = body.base_output_quantity
                    bom.note = body.note ?? null
                    bom.lines = (body.lines || []).map((l) => {
                        const comp = items.find((i) => i.id === Number(l.component_stock_item_id))
                        return {
                            id: nextBomLineId++,
                            bom_id: bom.id,
                            component_stock_item_id: comp.id,
                            component_stock_item: comp,
                            unit_id: comp.stock_unit_id,
                            unit: comp.stock_unit,
                            quantity: l.quantity,
                        }
                    })
                    bom.version += 1
                    return { status: 200, data: { data: bom } }
                }
                if (method === 'POST' && action === '/activate') {
                    const currentActive = boms.find((b) => b.company_id === companyId && b.product_stock_item_id === bom.product_stock_item_id && b.status === 'active') || null
                    if ((currentActive?.id ?? null) !== (body.expected_active_bom_id ?? null)) {
                        return { status: 409, data: { message: 'Revisi aktif BOM sudah berubah.' } }
                    }
                    if (currentActive) {
                        currentActive.status = 'retired'
                        currentActive.version += 1
                        currentActive.retired_by_user = { id: 101, name: 'Planner Pilot' }
                    }
                    bom.status = 'active'
                    bom.version += 1
                    bom.activated_by_user = { id: 101, name: 'Planner Pilot' }
                    return { status: 200, data: { data: bom } }
                }
                if (method === 'POST' && action === '/retire') {
                    bom.status = 'retired'
                    bom.version += 1
                    bom.retired_by_user = { id: 101, name: 'Planner Pilot' }
                    return { status: 200, data: { data: bom } }
                }
            }

            // --- Work Order endpoints ---
            if (sub === '/work-orders' && method === 'GET') {
                let list = workOrders.filter((w) => w.company_id === companyId)
                const st = url.searchParams.get('status')
                if (st) list = list.filter((w) => w.status === st)
                list = [...list].sort((a, b) => b.id - a.id).map((w) => enrichWo(w, currentPersona === 'woOnly'))
                return { status: 200, data: { data: list, meta: { current_page: 1, last_page: 1, per_page: 25, total: list.length, from: list.length ? 1 : 0, to: list.length }, links: {} } }
            }

            if (sub === '/work-orders' && method === 'POST') {
                woCreateRequests.push({ companyId, client_request_id: body.client_request_id, bom_id: body.bom_id, target_quantity: body.target_quantity, payload: structuredClone(body) })
                if (holdNextWoPostGate) {
                    const gate = holdNextWoPostGate
                    holdNextWoPostGate = null
                    gate.entered()
                    await gate.releasePromise
                }
                if (failNextWoCreateWithStatus) {
                    const status = failNextWoCreateWithStatus
                    failNextWoCreateWithStatus = null
                    return {
                        status,
                        data: { message: status === 404 ? 'Dokumen Work Order tidak ditemukan.' : 'Anda tidak memiliki izin atau penugasan gudang untuk Work Order ini.' },
                    }
                }
                if (failNextWoCreateWith503) {
                    failNextWoCreateWith503 = false
                    // Simulate backend committed but response lost (503) so replay returns 200 with same ID & number!
                    const bom = boms.find((b) => b.id === Number(body.bom_id))
                    const targetS = scale4(body.target_quantity)
                    const baseS = scale4(bom.base_output_quantity)
                    const wo = {
                        id: nextWoId++,
                        company_id: companyId,
                        wo_number: `WO-2026-${String(nextWoId - 1).padStart(6, '0')}`,
                        bom_id: bom.id,
                        bom_revision: bom.revision,
                        warehouse_id: Number(body.warehouse_id),
                        product_stock_item_id: bom.product_stock_item_id,
                        product_unit_id: bom.product_unit_id,
                        product_item_code: bom.product_stock_item.item.code,
                        product_item_name: bom.product_stock_item.item.name,
                        product_unit_code: bom.product_unit.code,
                        bom_base_output_quantity: bom.base_output_quantity,
                        target_quantity: body.target_quantity,
                        status: 'draft',
                        version: 1,
                        note: body.note ?? null,
                        client_request_id: body.client_request_id,
                        created_by_user: { id: 101, name: 'Planner Pilot' },
                        released_by_user: null,
                        cancelled_by_user: null,
                        lines: bom.lines.map((l) => ({
                            id: nextWoLineId++,
                            bom_line_id: l.id,
                            component_stock_item_id: l.component_stock_item_id,
                            unit_id: l.unit_id,
                            component_item_code: l.component_stock_item.item.code,
                            component_item_name: l.component_stock_item.item.name,
                            unit_code: l.unit.code,
                            bom_quantity: l.quantity,
                            quantity_required: fmt4((scale4(l.quantity) * targetS) / baseS),
                        })),
                    }
                    workOrders.push(wo)
                    return { status: 503, data: { message: 'Gateway timeout simulasi.' } }
                }
                const existing = workOrders.find((w) => w.company_id === companyId && w.client_request_id === body.client_request_id)
                if (existing) {
                    lastWoCreateResponse = { status: 200, id: existing.id, wo_number: existing.wo_number }
                    return { status: 200, data: { data: enrichWo(existing, currentPersona === 'woOnly') } }
                }
                const bom = boms.find((b) => b.company_id === companyId && b.id === Number(body.bom_id))
                if (!bom || bom.status !== 'active') return { status: 422, data: { message: 'BOM harus aktif.' } }
                const targetS = scale4(body.target_quantity)
                const baseS = scale4(bom.base_output_quantity)
                const wo = {
                    id: nextWoId++,
                    company_id: companyId,
                    wo_number: `WO-2026-${String(nextWoId - 1).padStart(6, '0')}`,
                    bom_id: bom.id,
                    bom_revision: bom.revision,
                    warehouse_id: Number(body.warehouse_id),
                    product_stock_item_id: bom.product_stock_item_id,
                    product_unit_id: bom.product_unit_id,
                    product_item_code: bom.product_stock_item.item.code,
                    product_item_name: bom.product_stock_item.item.name,
                    product_unit_code: bom.product_unit.code,
                    bom_base_output_quantity: bom.base_output_quantity,
                    target_quantity: body.target_quantity,
                    status: 'draft',
                    version: 1,
                    note: body.note ?? null,
                    client_request_id: body.client_request_id,
                    created_by_user: { id: 101, name: 'Planner Pilot' },
                    released_by_user: null,
                    cancelled_by_user: null,
                    lines: bom.lines.map((l) => ({
                        id: nextWoLineId++,
                        bom_line_id: l.id,
                        component_stock_item_id: l.component_stock_item_id,
                        unit_id: l.unit_id,
                        component_item_code: l.component_stock_item.item.code,
                        component_item_name: l.component_stock_item.item.name,
                        unit_code: l.unit.code,
                        bom_quantity: l.quantity,
                        quantity_required: fmt4((scale4(l.quantity) * targetS) / baseS),
                    })),
                }
                workOrders.push(wo)
                return { status: 201, data: { data: enrichWo(wo, currentPersona === 'woOnly') } }
            }

            const woMatch = /^\/work-orders\/(\d+)(\/release|\/cancel)?$/.exec(sub)
            if (woMatch) {
                const woId = Number(woMatch[1])
                const action = woMatch[2] || ''
                const wo = workOrders.find((w) => w.company_id === companyId && w.id === woId)
                if (!wo) return { status: 404, data: { message: 'Dokumen Work Order tidak ditemukan.' } }
                if (method === 'GET' && !action) return { status: 200, data: { data: enrichWo(wo, currentPersona === 'woOnly') } }
                if (method === 'PATCH' && !action) {
                    const bom = boms.find((b) => b.id === Number(body.bom_id))
                    const targetS = scale4(body.target_quantity)
                    const baseS = scale4(bom.base_output_quantity)
                    wo.bom_id = bom.id
                    wo.bom_revision = bom.revision
                    wo.bom_base_output_quantity = bom.base_output_quantity
                    wo.target_quantity = body.target_quantity
                    wo.version += 1
                    wo.lines = bom.lines.map((l) => ({
                        id: nextWoLineId++,
                        bom_line_id: l.id,
                        component_stock_item_id: l.component_stock_item_id,
                        unit_id: l.unit_id,
                        component_item_code: l.component_stock_item.item.code,
                        component_item_name: l.component_stock_item.item.name,
                        unit_code: l.unit.code,
                        bom_quantity: l.quantity,
                        quantity_required: fmt4((scale4(l.quantity) * targetS) / baseS),
                    }))
                    return { status: 200, data: { data: enrichWo(wo, currentPersona === 'woOnly') } }
                }
                if (method === 'POST' && action === '/release') {
                    const bom = boms.find((b) => b.id === wo.bom_id)
                    if (!bom || bom.status !== 'active') {
                        return { status: 409, data: { message: 'Revisi BOM pada draft Work Order ini sudah tidak aktif. Pilih revisi BOM aktif terbaru sebelum merilis.' } }
                    }
                    wo.status = 'released'
                    wo.version += 1
                    wo.released_by_user = { id: 101, name: 'Planner Pilot' }
                    return { status: 200, data: { data: enrichWo(wo, currentPersona === 'woOnly') } }
                }
                if (method === 'POST' && action === '/cancel') {
                    wo.status = 'cancelled'
                    wo.version += 1
                    wo.cancelled_by_user = { id: 101, name: 'Planner Pilot' }
                    return { status: 200, data: { data: enrichWo(wo, currentPersona === 'woOnly') } }
                }
            }

            return { status: 404, data: { message: 'Not found' } }
        },
    }
}

async function run() {
    const mockState = createMockState()
    const users = makeUsers()
    let currentPersona = 'planner'

    const vite = await createServer({
        root: process.cwd(),
        logLevel: 'silent',
        server: { port: 0, strictPort: false },
        plugins: [
            {
                name: 'smoke-sprint8-phase4',
                resolveId(id) {
                    if (id === '/__smoke.js') return '\0s8p4_smoke_entry.js'
                },
                load(id) {
                    if (id === '\0s8p4_smoke_entry.js') return harness
                },
                configureServer(server) {
                    server.middlewares.use((req, res, next) => {
                        if (req.url === '/__smoke.html' || req.url?.startsWith('/inventory')) {
                            res.setHeader('Content-Type', 'text/html')
                            res.end('<!doctype html><html><body><div id="app"></div><script type="module" src="/__smoke.js"></script></body></html>')
                            return
                        }
                        if (req.url?.startsWith('/api/')) {
                            const chunks = []
                            req.on('data', (c) => chunks.push(c))
                            req.on('end', async () => {
                                const raw = Buffer.concat(chunks).toString('utf8')
                                const body = raw ? JSON.parse(raw) : {}
                                const result = await mockState.handleApi(req.method, req.url, body, currentPersona)
                                res.statusCode = result?.status ?? 404
                                res.setHeader('Content-Type', 'application/json')
                                res.end(JSON.stringify(result?.data ?? {}))
                            })
                            return
                        }
                        next()
                    })
                },
            },
        ],
    })

    await vite.listen()
    const baseUrl = `http://127.0.0.1:${vite.config.server.port}`
    const browser = await chromium.launch({
        executablePath: process.env.CHROME_EXECUTABLE_PATH || undefined,
        headless: true,
    })
    const errors = []

    try {
        // --- 1. DESKTOP (1440x960) ---
        const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
        const page = await context.newPage()
        page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))

        await page.goto(`${baseUrl}/__smoke.html`)
        await page.waitForFunction(() => typeof window.setSmokeUser === 'function')
        await page.evaluate((u) => window.setSmokeUser(u), users.planner)

        // Hub integration
        await page.evaluate(() => window.navigateTo('/inventory'))
        await page.waitForSelector('[data-menu="boms"]')
        await page.waitForSelector('[data-menu="workOrders"]')

        // Navigate to BOM, create Rev 1 (10 pcs = 4.0000 kg A + 20.0000 pcs B), activate Rev 1
        await page.click('[data-menu="boms"]')
        await page.waitForSelector('[data-testid="bom-create-btn"]')
        assert.equal((await page.textContent('[data-testid="bom-create-btn"]')).trim(), 'Buat BOM')
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-product-select"]')
        assert.equal((await page.textContent('[data-testid="bom-form-title"]')).trim(), 'Buat BOM')
        await page.selectOption('[data-testid="bom-product-select"]', '10')
        await page.fill('[data-testid="bom-base-output-input"]', '10')
        await page.selectOption('[data-testid="bom-line-item-0"]', '11')
        await page.fill('[data-testid="bom-line-qty-0"]', '4.0000')
        await page.click('[data-testid="bom-add-line-btn"]')
        await page.selectOption('[data-testid="bom-line-item-1"]', '12')
        await page.fill('[data-testid="bom-line-qty-1"]', '20')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-detail-status"]')).trim(), 'Draft')
        assert.equal((await page.textContent('[data-testid="bom-detail-revision"]')).trim(), 'BOM Awal')
        assert.equal((await page.textContent('[data-testid="bom-open-activate-btn"]')).trim(), 'Aktifkan BOM')
        const bomTableHeaders = (await page.locator('[data-testid="bom-table"] thead th').allTextContents()).map((t) => t.trim())
        assert.equal(bomTableHeaders.includes('Versi'), false, 'BOM table must not display technical Versi column')
        assert.equal((await page.textContent('[data-testid="bom-row-revision-1"]')).trim(), 'BOM Awal')
        // Verify canonical API payload stays scale-4 while list & detail render readable quantities
        const rev1Payload = mockState.bomCreateRequests.at(-1).payload
        assert.equal(rev1Payload.base_output_quantity, '10.0000')
        assert.equal(rev1Payload.lines[0].quantity, '4.0000')
        assert.equal(rev1Payload.lines[1].quantity, '20.0000')
        assert.equal((await page.textContent('[data-testid="bom-detail-base-qty"]')).trim(), '10 PCS')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-qty-0"]')).trim(), '4')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-unit-0"]')).trim(), 'KG')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-qty-1"]')).trim(), '20')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-unit-1"]')).trim(), 'PCS')
        assert.equal((await page.textContent('[data-testid="bom-row-base-qty-1"]')).trim(), '10 PCS')

        // Activate Rev 1 (expected_active_bom_id = null)
        await page.click('[data-testid="bom-open-activate-btn"]')
        await page.waitForSelector('[data-testid="bom-activate-no-active-info"]')
        await page.click('[data-testid="bom-confirm-activate-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-detail-status"]')?.textContent?.trim() === 'Aktif')

        // Navigate to Work Order, create pilot WO (target 25 -> 10 kg A / 50 pcs B; avail 8 kg / 60 pcs -> shortage 2 kg / 0 pcs)
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-create-btn"]')
        await page.click('[data-testid="wo-create-btn"]')
        await page.waitForSelector('[data-testid="wo-bom-select"]')
        // Focused regression: WO create form BOM dropdown, summary, and target placeholder use unified BOM Awal / Revisi N + readable Indonesian format
        const bomOption1Text = (await page.textContent('[data-testid="wo-bom-select"] option[value="1"]')).trim()
        assert.match(bomOption1Text, /BOM Awal \(Dasar 10 PCS\)/)
        assert.equal(bomOption1Text.includes('Rev #'), false)
        assert.equal(bomOption1Text.includes('10.0000'), false)
        await page.selectOption('[data-testid="wo-bom-select"]', '1')
        assert.match((await page.textContent('[data-testid="wo-selected-bom-revision"]')).trim(), /BOM Awal/)
        const bomSummaryText = (await page.textContent('[data-testid="wo-selected-bom-base-qty"]')).trim()
        assert.match(bomSummaryText, /Kuantitas dasar BOM: 10 PCS/)
        assert.equal(bomSummaryText.includes('10.0000'), false)
        const targetPlaceholder = await page.getAttribute('[data-testid="wo-target-input"]', 'placeholder')
        assert.equal(targetPlaceholder, 'Contoh: 25')

        await page.selectOption('[data-testid="wo-warehouse-select"]', '1')
        await page.fill('[data-testid="wo-target-input"]', '25')
        await page.click('[data-testid="wo-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-detail-modal"]')

        assert.equal(mockState.woCreateRequests.at(-1).payload.target_quantity, '25.0000')
        assert.equal((await page.textContent('[data-testid="wo-detail-target"]')).trim(), '25 PCS')
        assert.equal((await page.textContent('[data-testid="wo-detail-bom-rev"]')).trim(), 'BOM Awal (Dasar 10 PCS)')
        assert.equal((await page.textContent('[data-testid="wo-row-target-1"]')).trim(), '25 PCS')
        assert.match((await page.textContent('[data-testid="wo-row-bom-rev-1"]')).trim(), /^BOM Awal/)
        await page.waitForSelector('[data-testid="wo-shortage-notice"]')
        // Switch to Bahan tab to inspect per-line requirements, availability, shortage, and stock info notice
        await page.click('[data-testid="wo-tab-materials"]')
        await page.waitForSelector('[data-testid="wo-panel-materials"]')
        await page.waitForSelector('[data-testid="wo-stock-info-notice"]')
        assert.equal((await page.textContent('[data-testid="wo-line-required-0"]')).trim(), '10 KG')
        assert.equal((await page.textContent('[data-testid="wo-line-available-0"]')).trim(), '8 KG')
        assert.equal((await page.textContent('[data-testid="wo-line-shortage-0"]')).trim(), '2 KG')
        assert.equal((await page.textContent('[data-testid="wo-line-required-1"]')).trim(), '50 PCS')
        assert.equal((await page.textContent('[data-testid="wo-line-available-1"]')).trim(), '60 PCS')
        assert.equal((await page.textContent('[data-testid="wo-line-shortage-1"]')).trim(), '0 PCS')

        // Release WO despite 2.0000 kg shortage
        await page.click('[data-testid="wo-open-release-btn"]')
        await page.click('[data-testid="wo-confirm-release-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-detail-status"]')?.textContent?.trim() === 'Dirilis')

        // Create second draft WO2 on Rev 1, then activate BOM Rev 2 -> WO2 release fails 409 -> switch to Rev 2 & release!
        await page.click('[aria-label="Tutup detail Work Order"]')
        await page.click('[data-testid="wo-create-btn"]')
        await page.selectOption('[data-testid="wo-bom-select"]', '1')
        await page.selectOption('[data-testid="wo-warehouse-select"]', '1')
        await page.fill('[data-testid="wo-target-input"]', '10')
        await page.click('[data-testid="wo-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-detail-modal"]')

        // Create & activate BOM Rev 2 (replaces Rev 1)
        await page.evaluate(() => window.navigateTo('/inventory/boms'))
        await page.click('[data-testid="bom-create-btn"]')
        await page.selectOption('[data-testid="bom-product-select"]', '10')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-form-title"]')?.textContent?.trim() === 'Buat Revisi')
        await page.fill('[data-testid="bom-base-output-input"]', '10')
        await page.selectOption('[data-testid="bom-line-item-0"]', '11')
        await page.fill('[data-testid="bom-line-qty-0"]', '5.0000')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-detail-revision"]')).trim(), 'Revisi 2')
        assert.equal((await page.textContent('[data-testid="bom-open-activate-btn"]')).trim(), 'Aktifkan Revisi')
        await page.click('[data-testid="bom-open-activate-btn"]')
        await page.waitForSelector('[data-testid="bom-activate-replace-info"]')
        assert.equal((await page.textContent('[data-testid="bom-confirm-activate-btn"]')).trim(), 'Ya, Aktifkan Revisi')
        await page.click('[data-testid="bom-confirm-activate-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-detail-status"]')?.textContent?.trim() === 'Aktif')
        assert.equal((await page.textContent('[data-testid="bom-row-revision-2"]')).trim(), 'Revisi 2')

        // Go back to WO2 -> release -> 409 -> switch active BOM -> release succeeds!
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.click('[data-testid="wo-detail-btn-2"]')
        await page.waitForSelector('[data-testid="wo-detail-modal"]')
        const detailReloadPath = '**/work-orders/2'
        let allowDetailReload
        const detailReloadGate = new Promise((resolve) => { allowDetailReload = resolve })
        const reloadHandler = async (route) => {
            if (route.request().method() === 'GET') await detailReloadGate
            await route.continue()
        }
        await page.route(detailReloadPath, reloadHandler)
        await page.click('[data-testid="wo-open-release-btn"]')
        await page.click('[data-testid="wo-confirm-release-btn"]')
        await page.waitForSelector('[data-testid="wo-detail-conflict"]')
        await page.click('[data-testid="wo-switch-active-bom-btn"]')
        await page.waitForSelector('[data-testid="wo-retired-bom-guidance"]')
        assert.match(await page.textContent('[data-testid="wo-retired-bom-guidance"]'), /BOM Awal/)
        const reopenedDetailResponse = page.waitForResponse((response) =>
            response.url().endsWith('/work-orders/2') && response.request().method() === 'GET')
        allowDetailReload()
        await (await reopenedDetailResponse).finished()
        await page.unroute(detailReloadPath, reloadHandler)
        assert.match((await page.textContent('[data-testid="wo-bom-select"] option[value="2"]')).trim(), /Revisi 2 \(Dasar 10 PCS\)/)
        await page.selectOption('[data-testid="wo-bom-select"]', '2')
        assert.equal(await page.locator('[data-testid="wo-detail-modal"]').count(), 0)
        await page.click('[data-testid="wo-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-detail-modal"]')
        assert.equal((await page.textContent('[data-testid="wo-detail-bom-rev"]')).trim(), 'Revisi 2 (Dasar 10 PCS)')
        assert.match((await page.textContent('[data-testid="wo-row-bom-rev-2"]')).trim(), /^Revisi 2/)
        // Verify WO2 BOM detail link opens Revisi 2 directly
        const wo2BomHref = await page.getAttribute('[data-testid="wo-bom-link"]', 'href')
        assert.match(wo2BomHref || '', /company_id=1/)
        assert.match(wo2BomHref || '', /bom_id=2/)
        await page.click('[data-testid="wo-bom-link"]')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-detail-revision"]')).trim(), 'Revisi 2')
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-detail-btn-1"]')

        // Released WO1 still shows BOM Awal snapshot, BOM detail link points to BOM #1, & not_comparable test
        mockState.workOrders[0].lines[0].force_not_comparable = true
        await page.click('[data-testid="wo-detail-btn-1"]')
        await page.waitForSelector('[data-testid="wo-not-comparable-notice"]')
        assert.equal((await page.textContent('[data-testid="wo-detail-bom-rev"]')).trim(), 'BOM Awal (Dasar 10 PCS)')
        assert.match((await page.textContent('[data-testid="wo-row-bom-rev-1"]')).trim(), /^BOM Awal/)
        const wo1BomHref = await page.getAttribute('[data-testid="wo-bom-link"]', 'href')
        assert.match(wo1BomHref || '', /company_id=1/)
        assert.match(wo1BomHref || '', /bom_id=1/)
        await page.click('[data-testid="wo-tab-materials"]')
        await page.waitForSelector('[data-testid="wo-line-status-0"]')
        assert.match(await page.textContent('[data-testid="wo-line-status-0"]'), /Tidak dapat dibandingkan/)
        await page.click('[data-testid="wo-tab-summary"]')
        await page.click('[data-testid="wo-bom-link"]')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-detail-revision"]')).trim(), 'BOM Awal')
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-create-btn"]')

        // Test Create WO uncertain outcome (503) -> refresh + second tab recovery with EXACT same UUID!
        mockState.setFailNextWoCreateWith503(true)
        await page.click('[data-testid="wo-create-btn"]')
        await page.selectOption('[data-testid="wo-bom-select"]', '2')
        await page.selectOption('[data-testid="wo-warehouse-select"]', '1')
        await page.fill('[data-testid="wo-target-input"]', '10')
        await page.click('[data-testid="wo-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-form-error"]')
        await page.reload()
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-pending-recovery-banner"]')

        // Open second tab in same browser context -> sees same pending recovery banner & retries with original UUID
        const tab2 = await context.newPage()
        await tab2.goto(`${baseUrl}/__smoke.html`)
        await tab2.waitForFunction(() => typeof window.setSmokeUser === 'function')
        await tab2.evaluate((u) => window.setSmokeUser(u), users.planner)
        await tab2.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await tab2.waitForSelector('[data-testid="wo-pending-recovery-banner"]')
        await tab2.click('[data-testid="wo-retry-pending-btn"]')
        await tab2.waitForSelector('[data-testid="wo-detail-modal"]')
        const lastTwo = mockState.woCreateRequests.slice(-2)
        assert.equal(lastTwo[0].client_request_id, lastTwo[1].client_request_id)
        await tab2.close()

        // Test WO-only reader: /inventory/boms blocked -> dashboard; /inventory/work-orders works without BOM link or action buttons
        currentPersona = 'woOnly'
        await page.evaluate((u) => window.setSmokeUser(u), users.woOnly)
        await page.evaluate(() => window.navigateTo('/inventory/boms'))
        await page.waitForSelector('[data-testid="placeholder"]')
        const routeSnap = await page.evaluate(() => window.getRouteSnapshot())
        assert.equal(routeSnap.name, 'user.dashboard')

        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-detail-btn-1"]')
        assert.equal(await page.locator('[data-testid="wo-create-btn"]').count(), 0)
        await page.click('[data-testid="wo-detail-btn-1"]')
        await page.waitForSelector('[data-testid="wo-detail-modal"]')
        assert.equal(await page.locator('[data-testid="wo-bom-link"]').count(), 0)
        assert.equal(await page.locator('[data-testid="wo-open-release-btn"]').count(), 0)

        // Test lookup denied (403) message + Super Admin company switch
        currentPersona = 'superAdmin'
        mockState.setDenyStockItemsLookup(true)
        await page.evaluate((u) => window.setSmokeUser(u), users.superAdmin)
        await page.evaluate(() => window.navigateTo('/inventory/boms'))
        await page.waitForSelector('[data-testid="bom-company-select"]')
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-lookup-error"]')
        await page.click('[aria-label="Tutup modal"]')
        mockState.setDenyStockItemsLookup(false)

        // --- P2.1 (BOM): 503 uncertain create -> close & reopen form -> locked to original UUID -> replay keeps doc count +1 ---
        const bomCountBeforeP21 = mockState.boms.length
        mockState.setFailNextBomCreateWith503(true)
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-product-select"]')
        await page.selectOption('[data-testid="bom-product-select"]', '10')
        await page.fill('[data-testid="bom-base-output-input"]', '10')
        await page.selectOption('[data-testid="bom-line-item-0"]', '11')
        await page.fill('[data-testid="bom-line-qty-0"]', '4.0000')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-pending-lock"]')
        const p21BomUuid1 = mockState.bomCreateRequests.at(-1).client_request_id

        // Close form & reopen -> MUST still show pending lock with original UUID (cannot generate new UUID)
        await page.click('[aria-label="Tutup modal"]')
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-form-pending-lock"]')
        await page.click('[data-testid="bom-form-retry-pending-btn"]')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        const p21BomUuid2 = mockState.bomCreateRequests.at(-1).client_request_id
        assert.equal(p21BomUuid2, p21BomUuid1)
        assert.equal(mockState.boms.length, bomCountBeforeP21 + 1)
        await page.click('[aria-label="Tutup detail BOM"]')

        // --- P2.2 Scenario A (WO two-tab concurrent replay): hold Tab 1 replay while Tab 2 completes 200 & clears pending ---
        const makeGate = () => {
            let release
            let enteredResolve
            const enteredPromise = new Promise((r) => { enteredResolve = r })
            const releasePromise = new Promise((r) => { release = r })
            return { entered: () => enteredResolve(), enteredPromise, release, releasePromise }
        }

        const woCountBeforeP22 = mockState.workOrders.length
        mockState.setFailNextWoCreateWith503(true)
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-create-btn"]')
        await page.click('[data-testid="wo-create-btn"]')
        await page.selectOption('[data-testid="wo-bom-select"]', '2')
        await page.selectOption('[data-testid="wo-warehouse-select"]', '1')
        await page.fill('[data-testid="wo-target-input"]', '10')
        await page.click('[data-testid="wo-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-form-pending-lock"]')
        await page.click('[aria-label="Tutup modal"]')
        await page.waitForSelector('[data-testid="wo-pending-recovery-banner"]')

        const tab1Gate = makeGate()
        mockState.setHoldNextWoPostGate(tab1Gate)
        await page.click('[data-testid="wo-retry-pending-btn"]')
        await tab1Gate.enteredPromise

        // Tab 2 sends replay with same UUID and finishes 200 (clearing shared pending) while Tab 1 is still held
        const tab2P22 = await context.newPage()
        await tab2P22.goto(`${baseUrl}/__smoke.html`)
        await tab2P22.waitForFunction(() => typeof window.setSmokeUser === 'function')
        await tab2P22.evaluate((u) => window.setSmokeUser(u), users.superAdmin)
        await tab2P22.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await tab2P22.waitForSelector('[data-testid="wo-pending-recovery-banner"]')
        await tab2P22.click('[data-testid="wo-retry-pending-btn"]')
        await tab2P22.waitForSelector('[data-testid="wo-detail-modal"]')

        // Release Tab 1's held 200 response -> Tab 1 reconciles cleanly without crashing and opens detail
        tab1Gate.release()
        await page.waitForSelector('[data-testid="wo-detail-modal"]')
        assert.equal(mockState.workOrders.length, woCountBeforeP22 + 1)
        await tab2P22.close()
        await page.click('[aria-label="Tutup detail Work Order"]')

        // --- P2.2 Scenario B (Company A -> Company B while Company A replay is held, keeping Company B pending intact) ---
        mockState.setFailNextBomCreateWith503(true)
        await page.evaluate(() => window.navigateTo('/inventory/boms'))
        await page.waitForSelector('[data-testid="bom-create-btn"]')
        await page.click('[data-testid="bom-create-btn"]')
        await page.selectOption('[data-testid="bom-product-select"]', '10')
        await page.fill('[data-testid="bom-base-output-input"]', '10')
        await page.selectOption('[data-testid="bom-line-item-0"]', '11')
        await page.fill('[data-testid="bom-line-qty-0"]', '4.0000')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-pending-lock"]')
        await page.click('[aria-label="Tutup modal"]')

        // Seed a distinct pending BOM in Company 2 localStorage to prove Company A's late response doesn't touch Company 2
        const company2PendingUuid = '22222222-2222-4222-8222-222222222222'
        await page.evaluate((uuid) => {
            localStorage.setItem('inventory.manufacturing.pendingCreate.v1:u103:c2:bom', JSON.stringify({
                kind: 'bom',
                userId: 103,
                companyId: 2,
                clientRequestId: uuid,
                state: 'uncertain',
                payload: { client_request_id: uuid, product_stock_item_id: 20, product_unit_id: 1, base_output_quantity: '10.0000', note: null, lines: [] },
                updatedAt: new Date().toISOString(),
            }))
        }, company2PendingUuid)

        const compSwitchGate = makeGate()
        mockState.setHoldNextBomPostGate(compSwitchGate)
        await page.click('[data-testid="bom-retry-pending-btn"]')
        await compSwitchGate.enteredPromise

        // Switch from Company 1 -> Company 2 while Company 1 replay is still held
        await page.selectOption('[data-testid="bom-company-select"]', '2')
        await page.waitForSelector('[data-testid="bom-pending-recovery-banner"]')

        // Release Company 1's 200 response -> Company 1 detail modal MUST NOT open on Company 2 screen, Company 2 pending intact!
        compSwitchGate.release()
        await page.waitForTimeout(250)
        assert.equal(await page.locator('[data-testid="bom-detail-modal"]').count(), 0)
        const c2PendingText = await page.textContent('[data-testid="bom-pending-recovery-banner"]')
        assert.match(c2PendingText, new RegExp(company2PendingUuid))

        // --- P3 + Round-2 P2.3: 101 active BOMs pagination in WO form -> held page-2 preserves user switch BOM A -> BOM B -> plus pick BOM #101 ---
        mockState.seedActiveBomsForCompany(2, 101)
        const c2ActiveBoms = mockState.boms.filter((b) => b.company_id === 2 && b.status === 'active')
        const firstBomC2 = c2ActiveBoms[0]
        const secondBomC2 = c2ActiveBoms[1]
        const bom101 = c2ActiveBoms.at(-1)

        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-company-select"]')
        await page.selectOption('[data-testid="wo-company-select"]', '2')
        await page.waitForSelector('[data-testid="wo-create-btn"]')
        await page.click('[data-testid="wo-create-btn"]')
        await page.waitForSelector('[data-testid="wo-bom-load-more-btn"]')
        assert.match(await page.textContent('[data-testid="wo-bom-pagination-info"]'), /100 dari 101/)

        // Round-2 P2.3: Hold page-2 response -> select BOM A -> click load more -> switch to BOM B before release -> release -> BOM B stays selected & POST sends BOM B
        await page.selectOption('[data-testid="wo-bom-select"]', String(firstBomC2.id))
        const page2Gate = makeGate()
        mockState.setHoldNextBomPage2Gate(page2Gate)
        await page.click('[data-testid="wo-bom-load-more-btn"]')
        await page2Gate.enteredPromise
        await page.selectOption('[data-testid="wo-bom-select"]', String(secondBomC2.id))
        page2Gate.release()
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-bom-pagination-info"]')?.textContent?.includes('101 dari 101'))
        const p23SelectedAfterPage2 = await page.inputValue('[data-testid="wo-bom-select"]')
        assert.equal(p23SelectedAfterPage2, String(secondBomC2.id))

        await page.selectOption('[data-testid="wo-warehouse-select"]', '2')
        await page.fill('[data-testid="wo-target-input"]', '10')
        await page.click('[data-testid="wo-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-detail-modal"]')
        const p23SentBomId = mockState.woCreateRequests.at(-1).bom_id
        assert.equal(p23SentBomId, secondBomC2.id)
        await page.click('[aria-label="Tutup detail Work Order"]')

        // Existing P3 regression: load page 2 -> preserve page-1 selection -> pick 101st active BOM -> submit sends BOM #101
        await page.click('[data-testid="wo-create-btn"]')
        await page.waitForSelector('[data-testid="wo-bom-load-more-btn"]')
        await page.selectOption('[data-testid="wo-bom-select"]', String(firstBomC2.id))
        await page.click('[data-testid="wo-bom-load-more-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-bom-pagination-info"]')?.textContent?.includes('101 dari 101'))
        assert.equal(await page.inputValue('[data-testid="wo-bom-select"]'), String(firstBomC2.id))

        await page.selectOption('[data-testid="wo-bom-select"]', String(bom101.id))
        await page.selectOption('[data-testid="wo-warehouse-select"]', '2')
        await page.fill('[data-testid="wo-target-input"]', '10')
        await page.click('[data-testid="wo-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-detail-modal"]')
        assert.equal(mockState.woCreateRequests.at(-1).bom_id, bom101.id)
        await page.click('[aria-label="Tutup detail Work Order"]')

        // --- Round-2 P2.1: QuotaExceededError on manufacturing pending key blocks POST (0 POST), then succeeds (1 POST, 1 draft) after storage recovers ---
        await page.evaluate(() => localStorage.removeItem('inventory.manufacturing.pendingCreate.v1:u103:c2:bom'))
        await page.evaluate(() => {
            window.__origSetItem = Storage.prototype.setItem
            Storage.prototype.setItem = function (k, v) {
                if (String(k).startsWith('inventory.manufacturing.pendingCreate.v1')) {
                    throw new DOMException('QuotaExceededError', 'QuotaExceededError')
                }
                return window.__origSetItem.call(this, k, v)
            }
        })

        // P2.1 (WO): QuotaExceededError -> 0 POST -> heal -> 1 POST & 1 draft
        const woPostsBeforeQuota = mockState.woCreateRequests.length
        const woCountBeforeQuota = mockState.workOrders.length
        await page.click('[data-testid="wo-create-btn"]')
        await page.waitForSelector('[data-testid="wo-bom-select"]')
        await page.selectOption('[data-testid="wo-bom-select"]', String(firstBomC2.id))
        await page.selectOption('[data-testid="wo-warehouse-select"]', '2')
        await page.fill('[data-testid="wo-target-input"]', '10')
        await page.click('[data-testid="wo-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-form-error"]')
        assert.match(await page.textContent('[data-testid="wo-form-error"]'), /belum dikirim/i)
        const p21WoPostsDuringQuota = mockState.woCreateRequests.length - woPostsBeforeQuota
        assert.equal(p21WoPostsDuringQuota, 0)
        assert.equal(mockState.workOrders.length, woCountBeforeQuota)

        await page.evaluate(() => { Storage.prototype.setItem = window.__origSetItem })
        await page.click('[data-testid="wo-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-detail-modal"]')
        const p21WoPostsAfterHeal = mockState.woCreateRequests.length - woPostsBeforeQuota
        const p21WoDraftsAfterHeal = mockState.workOrders.length - woCountBeforeQuota
        assert.equal(p21WoPostsAfterHeal, 1)
        assert.equal(p21WoDraftsAfterHeal, 1)
        await page.click('[aria-label="Tutup detail Work Order"]')

        // P2.1 (BOM): QuotaExceededError -> 0 POST -> heal -> 1 POST & 1 draft
        await page.evaluate(() => window.navigateTo('/inventory/boms'))
        await page.waitForSelector('[data-testid="bom-company-select"]')
        await page.selectOption('[data-testid="bom-company-select"]', '1')
        await page.waitForSelector('[data-testid="bom-create-btn"]')
        await page.evaluate(() => {
            Storage.prototype.setItem = function (k, v) {
                if (String(k).startsWith('inventory.manufacturing.pendingCreate.v1')) {
                    throw new DOMException('QuotaExceededError', 'QuotaExceededError')
                }
                return window.__origSetItem.call(this, k, v)
            }
        })
        const bomPostsBeforeQuota = mockState.bomCreateRequests.length
        const bomCountBeforeQuota = mockState.boms.length
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-product-select"]')
        await page.selectOption('[data-testid="bom-product-select"]', '10')
        await page.fill('[data-testid="bom-base-output-input"]', '10')
        await page.selectOption('[data-testid="bom-line-item-0"]', '11')
        await page.fill('[data-testid="bom-line-qty-0"]', '4.0000')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-error"]')
        assert.match(await page.textContent('[data-testid="bom-form-error"]'), /belum dikirim/i)
        const p21BomPostsDuringQuota = mockState.bomCreateRequests.length - bomPostsBeforeQuota
        assert.equal(p21BomPostsDuringQuota, 0)
        assert.equal(mockState.boms.length, bomCountBeforeQuota)

        await page.evaluate(() => { Storage.prototype.setItem = window.__origSetItem })
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        const p21BomPostsAfterHeal = mockState.bomCreateRequests.length - bomPostsBeforeQuota
        const p21BomDraftsAfterHeal = mockState.boms.length - bomCountBeforeQuota
        assert.equal(p21BomPostsAfterHeal, 1)
        assert.equal(p21BomDraftsAfterHeal, 1)
        await page.click('[aria-label="Tutup detail BOM"]')

        // --- Round-2 & Round-3 P2.2: 503 commit -> replay 404 & 403 (no Abaikan button) -> reopen + refresh keeps recovery -> restore access -> replay 200 returns original id/wo_number/payload ---
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-company-select"]')
        await page.selectOption('[data-testid="wo-company-select"]', '1')
        await page.waitForSelector('[data-testid="wo-create-btn"]')

        const woCountBeforeP22Replay = mockState.workOrders.length
        const woReqStartIdx = mockState.woCreateRequests.length
        mockState.setFailNextWoCreateWith503(true)
        await page.click('[data-testid="wo-create-btn"]')
        await page.waitForSelector('[data-testid="wo-bom-select"]')
        await page.selectOption('[data-testid="wo-bom-select"]', '2')
        await page.selectOption('[data-testid="wo-warehouse-select"]', '1')
        await page.fill('[data-testid="wo-target-input"]', '15')
        await page.click('[data-testid="wo-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-form-pending-lock"]')

        const p22CommittedWo = mockState.workOrders.at(-1)
        const p22OriginalUuid = p22CommittedWo.client_request_id
        const p22OriginalWoPayload = structuredClone(mockState.woCreateRequests.at(-1).payload)
        assert.equal(mockState.workOrders.length, woCountBeforeP22Replay + 1)

        // (a) Modal path: replay gets 404 -> pending stays stored & modal lock remains
        mockState.setFailNextWoCreateWithStatus(404)
        await page.click('[data-testid="wo-form-retry-pending-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-form-error"]')?.textContent?.includes('404'))
        assert.equal(await page.locator('[data-testid="wo-form-pending-lock"]').count(), 1)
        const pendingAfterModal404 = await page.evaluate(() => JSON.parse(localStorage.getItem('inventory.manufacturing.pendingCreate.v1:u103:c1:work_order') || 'null'))
        assert.equal(pendingAfterModal404?.clientRequestId, p22OriginalUuid)

        // (b) Modal path: replay gets 403 -> pending stays stored & modal lock remains
        mockState.setFailNextWoCreateWithStatus(403)
        await page.click('[data-testid="wo-form-retry-pending-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-form-error"]')?.textContent?.includes('403'))
        assert.equal(await page.locator('[data-testid="wo-form-pending-lock"]').count(), 1)
        const pendingAfterModal403 = await page.evaluate(() => JSON.parse(localStorage.getItem('inventory.manufacturing.pendingCreate.v1:u103:c1:work_order') || 'null'))
        assert.equal(pendingAfterModal403?.clientRequestId, p22OriginalUuid)

        // Close modal -> verify page banner shows same pending UUID and has NO Abaikan button
        await page.click('[aria-label="Tutup modal"]')
        await page.waitForSelector('[data-testid="wo-pending-recovery-banner"]')
        assert.equal(await page.locator('[data-testid="wo-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)

        // (c) Page banner path: replay gets 404 -> pending stays stored, banner & error remain, Abaikan absent, new create blocked
        mockState.setFailNextWoCreateWithStatus(404)
        await page.click('[data-testid="wo-retry-pending-btn"]')
        await page.waitForSelector('[data-testid="wo-pending-replay-error"]')
        if (await page.locator('.swal2-confirm').count() > 0) await page.click('.swal2-confirm')
        assert.match(await page.textContent('[data-testid="wo-pending-replay-error"]'), /404/)
        assert.equal(await page.locator('[data-testid="wo-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)
        const pendingAfterBanner404 = await page.evaluate(() => JSON.parse(localStorage.getItem('inventory.manufacturing.pendingCreate.v1:u103:c1:work_order') || 'null'))
        assert.equal(pendingAfterBanner404?.clientRequestId, p22OriginalUuid)
        assert.deepEqual(pendingAfterBanner404?.payload, p22OriginalWoPayload)

        // (d) Page banner path: replay gets 403 -> pending stays stored
        mockState.setFailNextWoCreateWithStatus(403)
        await page.click('[data-testid="wo-retry-pending-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-pending-replay-error"]')?.textContent?.includes('403'))
        if (await page.locator('.swal2-confirm').count() > 0) await page.click('.swal2-confirm')
        const pendingAfterBanner403 = await page.evaluate(() => JSON.parse(localStorage.getItem('inventory.manufacturing.pendingCreate.v1:u103:c1:work_order') || 'null'))
        assert.equal(pendingAfterBanner403?.clientRequestId, p22OriginalUuid)

        // (e) Reopen modal & reload/refresh page -> form and banner still lock to recovery with NO new UUID POST and draft count still +1
        await page.click('[data-testid="wo-create-btn"]')
        await page.waitForSelector('[data-testid="wo-form-pending-lock"]')
        assert.match(await page.textContent('[data-testid="wo-form-pending-lock"]'), new RegExp(p22OriginalUuid))
        await page.click('[aria-label="Tutup modal"]')

        await page.reload()
        await page.waitForFunction(() => typeof window.navigateTo === 'function')
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-pending-recovery-banner"]')
        assert.equal(await page.locator('[data-testid="wo-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)
        await page.click('[data-testid="wo-create-btn"]')
        await page.waitForSelector('[data-testid="wo-form-pending-lock"]')
        assert.match(await page.textContent('[data-testid="wo-form-pending-lock"]'), new RegExp(p22OriginalUuid))
        await page.click('[aria-label="Tutup modal"]')

        const woDistinctUuidsBeforeConfirm = new Set(mockState.woCreateRequests.slice(woReqStartIdx).map((r) => r.client_request_id))
        assert.equal(woDistinctUuidsBeforeConfirm.size, 1)
        assert.equal(mockState.workOrders.length, woCountBeforeP22Replay + 1)

        // (f) Restore access -> replay from page banner -> 200 returns EXACT original id & wo_number, exact UUID & payload, pending cleared ONLY after 200
        await page.click('[data-testid="wo-retry-pending-btn"]')
        await page.waitForSelector('[data-testid="wo-detail-modal"]')
        if (await page.locator('.swal2-confirm').count() > 0) await page.click('.swal2-confirm')
        const p22FinalReplayReq = mockState.woCreateRequests.at(-1)
        const p22FinalWoResp = mockState.getLastWoCreateResponse()
        const p22DetailHeading = await page.textContent('[data-testid="wo-detail-modal"]')
        assert.equal(p22FinalReplayReq.client_request_id, p22OriginalUuid)
        assert.deepEqual(p22FinalReplayReq.payload, p22OriginalWoPayload)
        assert.equal(p22FinalWoResp?.status, 200)
        assert.equal(p22FinalWoResp?.id, p22CommittedWo.id)
        assert.equal(p22FinalWoResp?.wo_number, p22CommittedWo.wo_number)
        assert.match(p22DetailHeading, new RegExp(p22CommittedWo.wo_number))
        assert.equal(new Set(mockState.woCreateRequests.slice(woReqStartIdx).map((r) => r.client_request_id)).size, 1)
        assert.equal(mockState.workOrders.length, woCountBeforeP22Replay + 1)
        assert.equal(await page.evaluate(() => localStorage.getItem('inventory.manufacturing.pendingCreate.v1:u103:c1:work_order')), null)
        await page.click('[aria-label="Tutup detail Work Order"]')

        // --- Round-3 BOM mandatory regression: 503 commit -> close -> banner 404 (no Abaikan) -> reopen + reload -> restore access -> 200 returns original BOM id/UUID/payload ---
        await page.evaluate(() => window.navigateTo('/inventory/boms'))
        await page.waitForSelector('[data-testid="bom-create-btn"]')
        const bomCountBeforeP22Replay = mockState.boms.length
        const bomReqStartIdx = mockState.bomCreateRequests.length
        mockState.setFailNextBomCreateWith503(true)
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-product-select"]')
        await page.selectOption('[data-testid="bom-product-select"]', '10')
        await page.fill('[data-testid="bom-base-output-input"]', '10')
        await page.selectOption('[data-testid="bom-line-item-0"]', '11')
        await page.fill('[data-testid="bom-line-qty-0"]', '4.0000')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-form-pending-lock"]')
        const p22CommittedBom = mockState.boms.at(-1)
        const p22OriginalBomUuid = p22CommittedBom.client_request_id
        const p22OriginalBomPayload = structuredClone(mockState.bomCreateRequests.at(-1).payload)
        assert.equal(mockState.boms.length, bomCountBeforeP22Replay + 1)

        // Modal 404 preserves pending
        mockState.setFailNextBomCreateWithStatus(404)
        await page.click('[data-testid="bom-form-retry-pending-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-form-error"]')?.textContent?.includes('404'))
        assert.equal(await page.locator('[data-testid="bom-form-pending-lock"]').count(), 1)
        await page.click('[aria-label="Tutup modal"]')

        // Banner 404 & 403 preserve pending and Abaikan button is NOT present
        await page.waitForSelector('[data-testid="bom-pending-recovery-banner"]')
        assert.equal(await page.locator('[data-testid="bom-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)
        mockState.setFailNextBomCreateWithStatus(404)
        await page.click('[data-testid="bom-retry-pending-btn"]')
        await page.waitForSelector('[data-testid="bom-pending-replay-error"]')
        if (await page.locator('.swal2-confirm').count() > 0) await page.click('.swal2-confirm')
        assert.match(await page.textContent('[data-testid="bom-pending-replay-error"]'), /404/)
        assert.equal(await page.locator('[data-testid="bom-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)
        const bomPendingAfterBanner404 = await page.evaluate(() => JSON.parse(localStorage.getItem('inventory.manufacturing.pendingCreate.v1:u103:c1:bom') || 'null'))
        assert.equal(bomPendingAfterBanner404?.clientRequestId, p22OriginalBomUuid)
        assert.deepEqual(bomPendingAfterBanner404?.payload, p22OriginalBomPayload)

        mockState.setFailNextBomCreateWithStatus(403)
        await page.click('[data-testid="bom-retry-pending-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="bom-pending-replay-error"]')?.textContent?.includes('403'))
        if (await page.locator('.swal2-confirm').count() > 0) await page.click('.swal2-confirm')
        assert.equal(await page.locator('[data-testid="bom-pending-recovery-banner"]').count(), 1)

        // Reopen modal + reload page -> still locked to recovery, no Abaikan, no new UUID POST, draft count stays +1
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-form-pending-lock"]')
        assert.match(await page.textContent('[data-testid="bom-form-pending-lock"]'), new RegExp(p22OriginalBomUuid))
        await page.click('[aria-label="Tutup modal"]')

        await page.reload()
        await page.waitForFunction(() => typeof window.navigateTo === 'function')
        await page.evaluate(() => window.navigateTo('/inventory/boms'))
        await page.waitForSelector('[data-testid="bom-pending-recovery-banner"]')
        assert.equal(await page.locator('[data-testid="bom-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-form-pending-lock"]')
        assert.match(await page.textContent('[data-testid="bom-form-pending-lock"]'), new RegExp(p22OriginalBomUuid))
        await page.click('[aria-label="Tutup modal"]')

        assert.equal(new Set(mockState.bomCreateRequests.slice(bomReqStartIdx).map((r) => r.client_request_id)).size, 1)
        assert.equal(mockState.boms.length, bomCountBeforeP22Replay + 1)

        // Restore access -> replay from banner -> 200 returns exact original BOM id, exact UUID & payload, pending cleared ONLY after 200
        await page.click('[data-testid="bom-retry-pending-btn"]')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        if (await page.locator('.swal2-confirm').count() > 0) await page.click('.swal2-confirm')
        const p22FinalBomReq = mockState.bomCreateRequests.at(-1)
        const p22FinalBomResp = mockState.getLastBomCreateResponse()
        assert.equal(p22FinalBomReq.client_request_id, p22OriginalBomUuid)
        assert.deepEqual(p22FinalBomReq.payload, p22OriginalBomPayload)
        assert.equal(p22FinalBomResp?.status, 200)
        assert.equal(p22FinalBomResp?.id, p22CommittedBom.id)
        assert.equal(new Set(mockState.bomCreateRequests.slice(bomReqStartIdx).map((r) => r.client_request_id)).size, 1)
        assert.equal(mockState.boms.length, bomCountBeforeP22Replay + 1)
        assert.equal(await page.evaluate(() => localStorage.getItem('inventory.manufacturing.pendingCreate.v1:u103:c1:bom')), null)
        await page.click('[aria-label="Tutup detail BOM"]')

        // --- BOM readable quantity display regression: fractional ingredient (allows_fraction=true) with comma input + edit + legacy scale-4 BOM ---
        await page.click('[data-testid="bom-create-btn"]')
        await page.waitForSelector('[data-testid="bom-product-select"]')
        await page.selectOption('[data-testid="bom-product-select"]', '10')
        assert.equal(await page.getAttribute('[data-testid="bom-base-output-input"]', 'placeholder'), 'Contoh: 10')
        await page.fill('[data-testid="bom-base-output-input"]', '10')
        await page.selectOption('[data-testid="bom-line-item-0"]', '11') // RM-A (KG, allows_fraction: true)
        await page.fill('[data-testid="bom-line-qty-0"]', '10,5')
        await page.click('[data-testid="bom-add-line-btn"]')
        await page.selectOption('[data-testid="bom-line-item-1"]', '12') // RM-B (PCS, allows_fraction: false)
        await page.fill('[data-testid="bom-line-qty-1"]', '10')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        if (await page.locator('.swal2-confirm').count() > 0) await page.click('.swal2-confirm')

        const fracBom = mockState.boms.at(-1)
        const fracBomPayload = mockState.bomCreateRequests.at(-1).payload
        assert.equal(fracBomPayload.base_output_quantity, '10.0000')
        assert.equal(fracBomPayload.lines[0].quantity, '10.5000')
        assert.equal(fracBomPayload.lines[1].quantity, '10.0000')
        assert.equal((await page.textContent('[data-testid="bom-detail-base-qty"]')).trim(), '10 PCS')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-qty-0"]')).trim(), '10,5')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-unit-0"]')).trim(), 'KG')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-qty-1"]')).trim(), '10')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-unit-1"]')).trim(), 'PCS')
        assert.equal((await page.textContent(`[data-testid="bom-row-base-qty-${fracBom.id}"]`)).trim(), '10 PCS')

        // Reopen BOM edit modal -> editable values display without trailing .0000, edit to 10,005 -> canonical 10.0050 -> detail shows 10,005
        await page.click('[data-testid="bom-edit-btn"]')
        await page.waitForSelector('[data-testid="bom-base-output-input"]')
        assert.equal(await page.inputValue('[data-testid="bom-base-output-input"]'), '10')
        assert.equal(await page.inputValue('[data-testid="bom-line-qty-0"]'), '10,5')
        assert.equal(await page.inputValue('[data-testid="bom-line-qty-1"]'), '10')
        await page.fill('[data-testid="bom-line-qty-0"]', '10,005')
        await page.click('[data-testid="bom-submit-btn"]')
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        if (await page.locator('.swal2-confirm').count() > 0) await page.click('.swal2-confirm')
        assert.equal(mockState.boms.find((b) => b.id === fracBom.id)?.lines[0]?.quantity, '10.0050')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-qty-0"]')).trim(), '10,005')
        await page.click('[aria-label="Tutup detail BOM"]')

        // Legacy BOM stored with 4-decimal strings (10.0000, 10.0500, 0.0001)
        const legacyBom = mockState.seedLegacyScale4Bom(1)
        await page.reload()
        await page.waitForFunction(() => typeof window.navigateTo === 'function')
        await page.evaluate(() => window.navigateTo('/inventory/boms'))
        await page.waitForSelector(`[data-testid="bom-row-base-qty-${legacyBom.id}"]`)
        assert.equal((await page.textContent(`[data-testid="bom-row-base-qty-${legacyBom.id}"]`)).trim(), '10 PCS')
        await page.click(`[data-testid="bom-detail-btn-${legacyBom.id}"]`)
        await page.waitForSelector('[data-testid="bom-detail-modal"]')
        assert.equal((await page.textContent('[data-testid="bom-detail-base-qty"]')).trim(), '10 PCS')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-qty-0"]')).trim(), '10')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-unit-0"]')).trim(), 'KG')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-qty-1"]')).trim(), '10,05')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-unit-1"]')).trim(), 'KG')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-qty-2"]')).trim(), '0,0001')
        assert.equal((await page.textContent('[data-testid="bom-detail-line-unit-2"]')).trim(), 'KG')
        await page.click('[aria-label="Tutup detail BOM"]')

        await context.close()

        // --- 2. MOBILE (390x844) ---
        currentPersona = 'superAdmin'
        const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } })
        const mobilePage = await mobileCtx.newPage()
        mobilePage.on('pageerror', (e) => errors.push(`mobile pageerror: ${e.message}`))
        await mobilePage.goto(`${baseUrl}/__smoke.html`)
        await mobilePage.waitForFunction(() => typeof window.setSmokeUser === 'function')
        await mobilePage.evaluate((u) => window.setSmokeUser(u), users.superAdmin)
        await mobilePage.evaluate(() => window.navigateTo('/inventory'))
        await mobilePage.waitForSelector('[data-menu="boms"]')
        await mobilePage.waitForSelector('[data-menu="workOrders"]')
        await mobilePage.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await mobilePage.waitForSelector('[data-testid="wo-detail-btn-1"]')
        await mobilePage.click('[data-testid="wo-detail-btn-1"]')
        await mobilePage.waitForSelector('[data-testid="wo-detail-modal"]')
        await mobilePage.click('[aria-label="Tutup detail Work Order"]')

        // Mobile P2.1 + P2.2 + P2.3 + Round-3 no-Abaikan verification (WO & BOM)
        await mobilePage.selectOption('[data-testid="wo-company-select"]', '2')
        await mobilePage.waitForSelector('[data-testid="wo-create-btn"]')
        await mobilePage.click('[data-testid="wo-create-btn"]')
        await mobilePage.waitForSelector('[data-testid="wo-bom-load-more-btn"]')

        // Mobile P2.3: held page-2 preserves switch BOM A -> BOM B
        await mobilePage.selectOption('[data-testid="wo-bom-select"]', String(firstBomC2.id))
        const mobilePage2Gate = makeGate()
        mockState.setHoldNextBomPage2Gate(mobilePage2Gate)
        await mobilePage.click('[data-testid="wo-bom-load-more-btn"]')
        await mobilePage2Gate.enteredPromise
        await mobilePage.selectOption('[data-testid="wo-bom-select"]', String(secondBomC2.id))
        mobilePage2Gate.release()
        await mobilePage.waitForFunction(() => document.querySelector('[data-testid="wo-bom-pagination-info"]')?.textContent?.includes('101 dari 101'))
        assert.equal(await mobilePage.inputValue('[data-testid="wo-bom-select"]'), String(secondBomC2.id))

        // Mobile P2.1: QuotaExceededError -> 0 POST
        await mobilePage.evaluate(() => {
            window.__origSetItem = Storage.prototype.setItem
            Storage.prototype.setItem = function (k, v) {
                if (String(k).startsWith('inventory.manufacturing.pendingCreate.v1')) {
                    throw new DOMException('QuotaExceededError', 'QuotaExceededError')
                }
                return window.__origSetItem.call(this, k, v)
            }
        })
        const mobileWoPostsBeforeQuota = mockState.woCreateRequests.length
        await mobilePage.selectOption('[data-testid="wo-warehouse-select"]', '2')
        await mobilePage.fill('[data-testid="wo-target-input"]', '10')
        await mobilePage.click('[data-testid="wo-submit-btn"]')
        await mobilePage.waitForSelector('[data-testid="wo-form-error"]')
        assert.equal(mockState.woCreateRequests.length, mobileWoPostsBeforeQuota)
        await mobilePage.evaluate(() => { Storage.prototype.setItem = window.__origSetItem })

        // Mobile WO: 503 commit -> close -> banner 404 (no Abaikan) -> reload -> restore -> 200 returns original WO id/wo_number/UUID/payload
        const mobileWoCountBefore503 = mockState.workOrders.length
        const mobileWoReqStart = mockState.woCreateRequests.length
        mockState.setFailNextWoCreateWith503(true)
        await mobilePage.click('[data-testid="wo-submit-btn"]')
        await mobilePage.waitForSelector('[data-testid="wo-form-pending-lock"]')
        const mobileCommittedWo = mockState.workOrders.at(-1)
        const mobileOrigWoPayload = structuredClone(mockState.woCreateRequests.at(-1).payload)
        await mobilePage.click('[aria-label="Tutup modal"]')
        await mobilePage.waitForSelector('[data-testid="wo-pending-recovery-banner"]')
        assert.equal(await mobilePage.locator('[data-testid="wo-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)

        mockState.setFailNextWoCreateWithStatus(404)
        await mobilePage.click('[data-testid="wo-retry-pending-btn"]')
        await mobilePage.waitForSelector('[data-testid="wo-pending-replay-error"]')
        if (await mobilePage.locator('.swal2-confirm').count() > 0) await mobilePage.click('.swal2-confirm')
        assert.equal(await mobilePage.locator('[data-testid="wo-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)

        await mobilePage.reload()
        await mobilePage.waitForFunction(() => typeof window.navigateTo === 'function')
        await mobilePage.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await mobilePage.waitForSelector('[data-testid="wo-company-select"]')
        await mobilePage.selectOption('[data-testid="wo-company-select"]', '2')
        await mobilePage.waitForSelector('[data-testid="wo-pending-recovery-banner"]')
        assert.equal(await mobilePage.locator('[data-testid="wo-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)

        await mobilePage.click('[data-testid="wo-retry-pending-btn"]')
        await mobilePage.waitForSelector('[data-testid="wo-detail-modal"]')
        if (await mobilePage.locator('.swal2-confirm').count() > 0) await mobilePage.click('.swal2-confirm')
        const mobileFinalWoResp = mockState.getLastWoCreateResponse()
        assert.equal(mockState.woCreateRequests.at(-1).client_request_id, mobileCommittedWo.client_request_id)
        assert.deepEqual(mockState.woCreateRequests.at(-1).payload, mobileOrigWoPayload)
        assert.equal(mobileFinalWoResp?.status, 200)
        assert.equal(mobileFinalWoResp?.id, mobileCommittedWo.id)
        assert.equal(mobileFinalWoResp?.wo_number, mobileCommittedWo.wo_number)
        assert.equal(new Set(mockState.woCreateRequests.slice(mobileWoReqStart).map((r) => r.client_request_id)).size, 1)
        assert.equal(mockState.workOrders.length, mobileWoCountBefore503 + 1)
        assert.equal(await mobilePage.evaluate(() => localStorage.getItem('inventory.manufacturing.pendingCreate.v1:u103:c2:work_order')), null)
        await mobilePage.click('[aria-label="Tutup detail Work Order"]')

        // Mobile BOM: 503 commit -> close -> banner 404 (no Abaikan) -> reload -> restore -> 200 returns original BOM id/UUID/payload
        await mobilePage.evaluate(() => window.navigateTo('/inventory/boms'))
        await mobilePage.waitForSelector('[data-testid="bom-create-btn"]')
        const mobileBomCountBefore503 = mockState.boms.length
        const mobileBomReqStart = mockState.bomCreateRequests.length
        mockState.setFailNextBomCreateWith503(true)
        await mobilePage.click('[data-testid="bom-create-btn"]')
        await mobilePage.waitForSelector('[data-testid="bom-product-select"]')
        await mobilePage.selectOption('[data-testid="bom-product-select"]', '10')
        await mobilePage.fill('[data-testid="bom-base-output-input"]', '10')
        await mobilePage.selectOption('[data-testid="bom-line-item-0"]', '11')
        await mobilePage.fill('[data-testid="bom-line-qty-0"]', '4.0000')
        await mobilePage.click('[data-testid="bom-submit-btn"]')
        await mobilePage.waitForSelector('[data-testid="bom-form-pending-lock"]')
        const mobileCommittedBom = mockState.boms.at(-1)
        const mobileOrigBomPayload = structuredClone(mockState.bomCreateRequests.at(-1).payload)
        await mobilePage.click('[aria-label="Tutup modal"]')
        await mobilePage.waitForSelector('[data-testid="bom-pending-recovery-banner"]')
        assert.equal(await mobilePage.locator('[data-testid="bom-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)

        mockState.setFailNextBomCreateWithStatus(404)
        await mobilePage.click('[data-testid="bom-retry-pending-btn"]')
        await mobilePage.waitForSelector('[data-testid="bom-pending-replay-error"]')
        if (await mobilePage.locator('.swal2-confirm').count() > 0) await mobilePage.click('.swal2-confirm')
        assert.equal(await mobilePage.locator('[data-testid="bom-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)

        await mobilePage.reload()
        await mobilePage.waitForFunction(() => typeof window.navigateTo === 'function')
        await mobilePage.evaluate(() => window.navigateTo('/inventory/boms'))
        await mobilePage.waitForSelector('[data-testid="bom-pending-recovery-banner"]')
        assert.equal(await mobilePage.locator('[data-testid="bom-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)

        await mobilePage.click('[data-testid="bom-retry-pending-btn"]')
        await mobilePage.waitForSelector('[data-testid="bom-detail-modal"]')
        if (await mobilePage.locator('.swal2-confirm').count() > 0) await mobilePage.click('.swal2-confirm')
        const mobileFinalBomResp = mockState.getLastBomCreateResponse()
        assert.equal(mockState.bomCreateRequests.at(-1).client_request_id, mobileCommittedBom.client_request_id)
        assert.deepEqual(mockState.bomCreateRequests.at(-1).payload, mobileOrigBomPayload)
        assert.equal(mobileFinalBomResp?.status, 200)
        assert.equal(mobileFinalBomResp?.id, mobileCommittedBom.id)
        assert.equal(new Set(mockState.bomCreateRequests.slice(mobileBomReqStart).map((r) => r.client_request_id)).size, 1)
        assert.equal(mockState.boms.length, mobileBomCountBefore503 + 1)
        assert.equal(await mobilePage.evaluate(() => localStorage.getItem('inventory.manufacturing.pendingCreate.v1:u103:c1:bom')), null)
        // Mobile BOM quantity display verification (replayed BOM + legacy scale-4 BOM)
        assert.equal((await mobilePage.textContent('[data-testid="bom-detail-base-qty"]')).trim(), '10 PCS')
        assert.equal((await mobilePage.textContent('[data-testid="bom-detail-line-qty-0"]')).trim(), '4')
        assert.equal((await mobilePage.textContent('[data-testid="bom-detail-line-unit-0"]')).trim(), 'KG')
        assert.equal((await mobilePage.textContent(`[data-testid="bom-row-base-qty-${mobileCommittedBom.id}"]`)).trim(), '10 PCS')
        await mobilePage.click('[aria-label="Tutup detail BOM"]')
        await mobilePage.waitForSelector(`[data-testid="bom-detail-btn-${legacyBom.id}"]`)
        assert.equal((await mobilePage.textContent(`[data-testid="bom-row-base-qty-${legacyBom.id}"]`)).trim(), '10 PCS')
        await mobilePage.click(`[data-testid="bom-detail-btn-${legacyBom.id}"]`)
        await mobilePage.waitForSelector('[data-testid="bom-detail-modal"]')
        assert.equal((await mobilePage.textContent('[data-testid="bom-detail-base-qty"]')).trim(), '10 PCS')
        assert.equal((await mobilePage.textContent('[data-testid="bom-detail-line-qty-0"]')).trim(), '10')
        assert.equal((await mobilePage.textContent('[data-testid="bom-detail-line-qty-1"]')).trim(), '10,05')
        assert.equal((await mobilePage.textContent('[data-testid="bom-detail-line-qty-2"]')).trim(), '0,0001')
        assert.equal((await mobilePage.textContent('[data-testid="bom-detail-line-unit-0"]')).trim(), 'KG')
        await mobileCtx.close()

        assert.deepEqual(errors, [])
        console.log(JSON.stringify({
            suite: 'inventorySprint8Phase4.smoke.mjs',
            mode: 'simulated_api',
            viewports: ['1440x960', '390x844'],
            passed: true,
            replayed_uuid_matched: lastTwo[0].client_request_id === lastTwo[1].client_request_id,
            p2_1_quota_error: {
                bom_posts_during_quota: p21BomPostsDuringQuota,
                bom_posts_after_heal: p21BomPostsAfterHeal,
                bom_drafts_after_heal: p21BomDraftsAfterHeal,
                wo_posts_during_quota: p21WoPostsDuringQuota,
                wo_posts_after_heal: p21WoPostsAfterHeal,
                wo_drafts_after_heal: p21WoDraftsAfterHeal,
            },
            p2_2_and_round3_no_discard: {
                desktop_wo: {
                    original_id: p22CommittedWo.id,
                    replayed_id: p22FinalWoResp.id,
                    original_wo_number: p22CommittedWo.wo_number,
                    replayed_wo_number: p22FinalWoResp.wo_number,
                    original_uuid: p22OriginalUuid,
                    replayed_uuid: p22FinalReplayReq.client_request_id,
                    payload_matched: true,
                    discard_btn_count: 0,
                    draft_delta: 1,
                },
                desktop_bom: {
                    original_id: p22CommittedBom.id,
                    replayed_id: p22FinalBomResp.id,
                    original_uuid: p22OriginalBomUuid,
                    replayed_uuid: p22FinalBomReq.client_request_id,
                    payload_matched: true,
                    discard_btn_count: 0,
                    draft_delta: 1,
                },
                mobile_wo: {
                    original_id: mobileCommittedWo.id,
                    replayed_id: mobileFinalWoResp.id,
                    original_wo_number: mobileCommittedWo.wo_number,
                    replayed_wo_number: mobileFinalWoResp.wo_number,
                    uuid: mobileCommittedWo.client_request_id,
                    payload_matched: true,
                    discard_btn_count: 0,
                    draft_delta: 1,
                },
                mobile_bom: {
                    original_id: mobileCommittedBom.id,
                    replayed_id: mobileFinalBomResp.id,
                    uuid: mobileCommittedBom.client_request_id,
                    payload_matched: true,
                    discard_btn_count: 0,
                    draft_delta: 1,
                },
            },
            p2_3_bom_pagination_race: {
                bom_a_id: firstBomC2.id,
                bom_b_selected_id: secondBomC2.id,
                selected_after_page2_release: Number(p23SelectedAfterPage2),
                sent_bom_id: p23SentBomId,
                bom_101_sent_id: bom101.id,
            },
            bom_quantity_display: {
                fractional_payload_base: fracBomPayload.base_output_quantity,
                fractional_payload_line0: fracBomPayload.lines[0].quantity,
                fractional_payload_line1: fracBomPayload.lines[1].quantity,
                legacy_bom_id: legacyBom.id,
                desktop_and_mobile_verified: true,
            },
            total_boms: mockState.boms.length,
            total_wos: mockState.workOrders.length,
        }))
    } finally {
        await browser.close()
        await vite.close()
    }
}

run().catch((err) => {
    console.error(err)
    process.exit(1)
})
