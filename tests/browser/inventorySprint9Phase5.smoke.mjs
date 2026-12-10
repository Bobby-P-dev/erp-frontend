// Targeted Playwright smoke suite for Inventory Sprint 9 Fase 5 — UI Operasional Produksi.
// NOTE: Uses an in-process Vite stateful simulated API matching Laravel Sprint 9 Fase 2-4 contracts.
// Real Vue -> Laravel -> MySQL 8.0.46 UAT is scheduled for Sprint 9 Fase 6.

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
window.getRouteSnapshot = () => ({ name: router.currentRoute.value.name, path: router.currentRoute.value.path })

app.use(router)
router.isReady().then(() => app.mount('#app'))
`

function makeUsers() {
    return {
        fullOperator: {
            id: 201,
            account_type: 'employee',
            roles: [{ name: 'Super Admin' }],
            all_permissions: [
                'warehouse-master.read',
                'manufacturing-boms.view',
                'manufacturing-work-orders.view',
                'manufacturing-work-orders.issue-materials',
                'manufacturing-work-orders.post-production-batches',
                'manufacturing-work-orders.return-materials',
                'manufacturing-work-orders.inspect-production',
                'manufacturing-work-orders.putaway-production',
                'manufacturing-work-orders.reverse-production',
                'manufacturing-work-orders.manage-closure',
            ],
            employee: { id: 21, company_id: 1, name: 'Operator Penuh', company: { id: 1, code: 'PSI', name: 'PT Padma Soode' } },
        },
        viewerOnly: {
            id: 202,
            account_type: 'employee',
            roles: [],
            all_permissions: ['manufacturing-work-orders.view'],
            employee: { id: 22, company_id: 1, name: 'Pembaca WO', company: { id: 1, code: 'PSI', name: 'PT Padma Soode' } },
        },
        issueOnlyNoLookup: {
            id: 203,
            account_type: 'employee',
            roles: [],
            all_permissions: [
                'manufacturing-work-orders.view',
                'manufacturing-work-orders.issue-materials',
                'manufacturing-work-orders.manage-closure',
            ],
            employee: { id: 23, company_id: 1, name: 'Operator Gudang Tanpa Lookup', company: { id: 1, code: 'PSI', name: 'PT Padma Soode' } },
        },
        issueOnlyWithLookup: {
            id: 204,
            account_type: 'employee',
            roles: [],
            all_permissions: [
                'warehouse-master.read',
                'manufacturing-work-orders.view',
                'manufacturing-work-orders.issue-materials',
            ],
            employee: { id: 24, company_id: 1, name: 'Operator Issue Saja', company: { id: 1, code: 'PSI', name: 'PT Padma Soode' } },
        },
        batchOnly: {
            id: 205,
            account_type: 'employee',
            roles: [],
            all_permissions: [
                'warehouse-master.read',
                'manufacturing-work-orders.view',
                'manufacturing-work-orders.post-production-batches',
            ],
            employee: { id: 25, company_id: 1, name: 'Operator Produksi Batch', company: { id: 1, code: 'PSI', name: 'PT Padma Soode' } },
        },
        qcOnly: {
            id: 206,
            account_type: 'employee',
            roles: [],
            all_permissions: [
                'warehouse-master.read',
                'manufacturing-work-orders.view',
                'manufacturing-work-orders.inspect-production',
            ],
            employee: { id: 26, company_id: 1, name: 'Petugas QC Produksi', company: { id: 1, code: 'PSI', name: 'PT Padma Soode' } },
        },
    }
}

const SCALE = 10000n
function toS(val) {
    const [w, f = ''] = String(val ?? '0').trim().split('.')
    return BigInt(w || '0') * SCALE + BigInt(f.padEnd(4, '0').slice(0, 4))
}
function fmt4(big) {
    const safe = big < 0n ? 0n : big
    const w = safe / SCALE
    const f = (safe % SCALE).toString().padStart(4, '0')
    return `${w}.${f}`
}

function makeGate() {
    let release, enteredResolve
    const enteredPromise = new Promise((r) => { enteredResolve = r })
    const releasePromise = new Promise((r) => { release = r })
    return { entered: () => enteredResolve(), enteredPromise, release, releasePromise }
}

function createMockState() {
    const locationsByWh = {
        1: [
            { id: 10, warehouse_id: 1, code: 'RM-A1', name: 'Bahan Baku A1', type: 'raw_material', is_active: true },
            { id: 11, warehouse_id: 1, code: 'WIP-A1', name: 'WIP Produksi A1', type: 'work_in_progress', is_active: true },
            { id: 12, warehouse_id: 1, code: 'FG-A1', name: 'Barang Jadi A1', type: 'finished_goods', is_active: true },
            { id: 13, warehouse_id: 1, code: 'QC-A1', name: 'Inspeksi QC A1', type: 'quality_control', is_active: true },
            { id: 14, warehouse_id: 1, code: 'QR-A1', name: 'Karantina A1', type: 'quarantine', is_active: true },
            { id: 15, warehouse_id: 1, code: 'RM-INACT', name: 'RM Nonaktif', type: 'raw_material', is_active: false },
        ],
        2: [
            { id: 20, warehouse_id: 2, code: 'RM-B1', name: 'Bahan Baku B1', type: 'raw_material', is_active: true },
            { id: 21, warehouse_id: 2, code: 'WIP-B1', name: 'WIP Produksi B1', type: 'work_in_progress', is_active: true },
            { id: 22, warehouse_id: 2, code: 'FG-B1', name: 'Barang Jadi B1', type: 'finished_goods', is_active: true },
        ],
    }

    const stockItemsByCompany = {
        1: [
            { id: 1, item: { id: 101, code: 'FG-DIR', name: 'Produk Langsung' }, unit: { id: 1, code: 'PCS', name: 'Pieces' }, allows_fraction: false },
            { id: 2, item: { id: 102, code: 'FG-QC', name: 'Produk Wajib QC' }, unit: { id: 1, code: 'PCS', name: 'Pieces' }, allows_fraction: false },
            { id: 3, item: { id: 103, code: 'RM-A', name: 'Bahan A Resin' }, unit: { id: 2, code: 'KG', name: 'Kilogram' }, allows_fraction: true },
            { id: 4, item: { id: 104, code: 'RM-B', name: 'Bahan B Sekrup' }, unit: { id: 1, code: 'PCS', name: 'Pieces' }, allows_fraction: false },
        ],
        2: [
            { id: 5, item: { id: 201, code: 'FG-C2', name: 'Produk Cabang 2' }, unit: { id: 1, code: 'PCS', name: 'Pieces' }, allows_fraction: false },
        ],
    }

    const productRequiresQc = { 1: false, 2: true, 5: false }

    const warehousesByCompany = {
        1: [{ id: 1, company_id: 1, code: 'WH-A1', name: 'Gudang Produksi A1', is_active: true }],
        2: [{ id: 2, company_id: 2, code: 'WH-B1', name: 'Gudang Produksi B1', is_active: true }],
    }

    const workOrders = [
        // WO #1: Direct path (requires_qc = false), target 10 PCS
        {
            id: 1, company_id: 1, wo_number: 'WO-2026-000001', bom_id: 1, bom_revision: 1, warehouse_id: 1,
            product_stock_item_id: 1, product_unit_id: 1, product_item_code: 'FG-DIR', product_item_name: 'Produk Langsung',
            product_unit_code: 'PCS', bom_base_output_quantity: '10.0000', target_quantity: '10.0000',
            status: 'released', version: 2, note: 'Jalur langsung FG',
            created_by_user: { id: 201, name: 'Operator Penuh' }, released_by_user: { id: 201, name: 'Operator Penuh' },
            closed_by_user: null, closed_at: null, closed_reason: null,
            lines: [
                { id: 101, work_order_id: 1, bom_line_id: 1, component_stock_item_id: 3, unit_id: 2, component_item_code: 'RM-A', component_item_name: 'Bahan A Resin', unit_code: 'KG', bom_quantity: '4.0000', quantity_required: '4.0000', raw_material_quantity_available: '20.0000', quantity_available: '20.0000', quantity_shortage: '0.0000', availability_status: 'comparable' },
                { id: 102, work_order_id: 1, bom_line_id: 2, component_stock_item_id: 4, unit_id: 1, component_item_code: 'RM-B', component_item_name: 'Bahan B Sekrup', unit_code: 'PCS', bom_quantity: '20.0000', quantity_required: '20.0000', raw_material_quantity_available: '100.0000', quantity_available: '100.0000', quantity_shortage: '0.0000', availability_status: 'comparable' },
            ],
        },
        // WO #2: Pilot QC path (requires_qc = true), target 25 PCS
        {
            id: 2, company_id: 1, wo_number: 'WO-2026-000002', bom_id: 2, bom_revision: 1, warehouse_id: 1,
            product_stock_item_id: 2, product_unit_id: 1, product_item_code: 'FG-QC', product_item_name: 'Produk Wajib QC',
            product_unit_code: 'PCS', bom_base_output_quantity: '10.0000', target_quantity: '25.0000',
            status: 'released', version: 2, note: 'Pilot QC 25 PCS',
            created_by_user: { id: 201, name: 'Operator Penuh' }, released_by_user: { id: 201, name: 'Operator Penuh' },
            closed_by_user: null, closed_at: null, closed_reason: null,
            lines: [
                { id: 201, work_order_id: 2, bom_line_id: 3, component_stock_item_id: 3, unit_id: 2, component_item_code: 'RM-A', component_item_name: 'Bahan A Resin', unit_code: 'KG', bom_quantity: '4.0000', quantity_required: '10.0000', raw_material_quantity_available: '8.0000', quantity_available: '8.0000', quantity_shortage: '2.0000', availability_status: 'comparable' },
                { id: 202, work_order_id: 2, bom_line_id: 4, component_stock_item_id: 4, unit_id: 1, component_item_code: 'RM-B', component_item_name: 'Bahan B Sekrup', unit_code: 'PCS', bom_quantity: '20.0000', quantity_required: '50.0000', raw_material_quantity_available: '60.0000', quantity_available: '60.0000', quantity_shortage: '0.0000', availability_status: 'comparable' },
            ],
        },
        // WO #3: Paginated allocation (>25 material issues) & error/replay test WO
        {
            id: 3, company_id: 1, wo_number: 'WO-2026-000003', bom_id: 1, bom_revision: 1, warehouse_id: 1,
            product_stock_item_id: 1, product_unit_id: 1, product_item_code: 'FG-DIR', product_item_name: 'Produk Langsung',
            product_unit_code: 'PCS', bom_base_output_quantity: '10.0000', target_quantity: '100.0000',
            status: 'released', version: 2, note: 'WO Uji Paginasi & Replay',
            created_by_user: { id: 201, name: 'Operator Penuh' }, released_by_user: { id: 201, name: 'Operator Penuh' },
            closed_by_user: null, closed_at: null, closed_reason: null,
            lines: [
                { id: 301, work_order_id: 3, bom_line_id: 1, component_stock_item_id: 3, unit_id: 2, component_item_code: 'RM-A', component_item_name: 'Bahan A Resin', unit_code: 'KG', bom_quantity: '4.0000', quantity_required: '40.0000', raw_material_quantity_available: '50.0000', quantity_available: '50.0000', quantity_shortage: '0.0000', availability_status: 'comparable' },
                { id: 302, work_order_id: 3, bom_line_id: 2, component_stock_item_id: 4, unit_id: 1, component_item_code: 'RM-B', component_item_name: 'Bahan B Sekrup', unit_code: 'PCS', bom_quantity: '20.0000', quantity_required: '200.0000', raw_material_quantity_available: '200.0000', quantity_available: '200.0000', quantity_shortage: '0.0000', availability_status: 'comparable' },
            ],
        },
        // WO #4: Company 2 WO for context-switch test
        {
            id: 4, company_id: 2, wo_number: 'WO-2026-000004', bom_id: 9, bom_revision: 1, warehouse_id: 2,
            product_stock_item_id: 5, product_unit_id: 1, product_item_code: 'FG-C2', product_item_name: 'Produk Cabang 2',
            product_unit_code: 'PCS', bom_base_output_quantity: '10.0000', target_quantity: '10.0000',
            status: 'released', version: 2, note: 'WO Perusahaan 2',
            created_by_user: { id: 201, name: 'Operator Penuh' }, released_by_user: { id: 201, name: 'Operator Penuh' },
            closed_by_user: null, closed_at: null, closed_reason: null,
            lines: [
                { id: 401, work_order_id: 4, bom_line_id: 9, component_stock_item_id: 3, unit_id: 2, component_item_code: 'RM-A', component_item_name: 'Bahan A Resin', unit_code: 'KG', bom_quantity: '4.0000', quantity_required: '4.0000', raw_material_quantity_available: '10.0000', quantity_available: '10.0000', quantity_shortage: '0.0000', availability_status: 'comparable' },
            ],
        },
    ]

    const materialIssues = []
    const productionBatches = []
    const materialReturns = []
    const qcResults = []
    const putaways = []
    const reversals = []
    const closureEvents = []

    let nextIssueId = 1
    let nextIssueLineId = 500
    let nextBatchId = 1
    let nextBatchLineId = 700
    let nextReturnId = 1
    let nextReturnLineId = 800
    let nextQcId = 1
    let nextPutawayId = 1
    let nextReversalId = 1
    let nextClosureId = 1
    let nextPostingId = 9000

    // Seed 26 material issues on WO #3 so page 2 has allocation #26 (material_issue_line_id = 525)
    for (let i = 1; i <= 26; i++) {
        const issueId = nextIssueId++
        const lineId = nextIssueLineId++
        materialIssues.push({
            id: issueId, company_id: 1, work_order_id: 3, wo_number: 'WO-2026-000003',
            source_location_id: 10, source_location: locationsByWh[1][0],
            wip_location_id: 11, wip_location: locationsByWh[1][1],
            stock_posting_id: nextPostingId++, client_request_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
            note: `Seed issue #${i}`, posted_by: 201, posted_by_user: { id: 201, name: 'Operator Penuh' },
            posted_at: '2026-12-08T08:00:00Z', reversed_at: null, is_reversed: false,
            lines: [{
                id: lineId, material_issue_id: issueId, work_order_line_id: 301, stock_item_id: 3, unit_id: 2,
                item_code: 'RM-A', item_name: 'Bahan A Resin', unit_code: 'KG', quantity: '1.0000', wip_quantity_remaining: '1.0000',
            }],
        })
    }

    // Seed 1 material issue on Company 2 WO #4 for cross-company ledger link regression (P2)
    const c2IssueId = nextIssueId++
    const c2IssueLineId = nextIssueLineId++
    const c2PostingId = 9501
    materialIssues.push({
        id: c2IssueId, company_id: 2, work_order_id: 4, wo_number: 'WO-2026-000004',
        source_location_id: 20, source_location: locationsByWh[2][0],
        wip_location_id: 21, wip_location: locationsByWh[2][1],
        stock_posting_id: c2PostingId, client_request_id: '00000000-0000-4000-8000-000000000099',
        note: 'Seed issue Perusahaan 2', posted_by: 201, posted_by_user: { id: 201, name: 'Operator Penuh' },
        posted_at: '2026-12-08T08:15:00Z', reversed_at: null, is_reversed: false,
        lines: [{
            id: c2IssueLineId, material_issue_id: c2IssueId, work_order_line_id: 401, stock_item_id: 3, unit_id: 2,
            item_code: 'RM-A', item_name: 'Bahan A Resin', unit_code: 'KG', quantity: '2.0000', wip_quantity_remaining: '2.0000',
        }],
    })

    // Fault injection controls
    let denyLocationsLookup = false
    let nextIssueOverride = null // { type: '503_after_commit' | '422_row1' | '409_version' | '404' | '403' }
    let nextPutawayOverride = null // { type: '503_after_commit' | '403' | '404' }
    let holdNextIssuePostGate = null

    const recordedRequests = {
        materialIssues: [],
        productionBatches: [],
        materialReturns: [],
        qcResults: [],
        putaways: [],
        reversals: [],
        closes: [],
        reopens: [],
        stockPostings: [],
        stockPostingDetails: [],
    }

    function buildStockPostingsForCompany(companyId) {
        const list = []
        for (const m of materialIssues.filter((x) => x.company_id === companyId)) {
            const wh = (warehousesByCompany[companyId] || [])[0] || { id: companyId, code: `WH-${companyId}`, name: `Gudang ${companyId}` }
            const movements = []
            let moveIdx = 1
            for (const l of m.lines) {
                movements.push({
                    id: m.stock_posting_id * 10 + moveIdx++,
                    item_code: l.item_code,
                    item_name: l.item_name,
                    warehouse_code: wh.code,
                    warehouse_name: wh.name,
                    location_code: m.source_location?.code || '-',
                    location_name: m.source_location?.name || '-',
                    quantity_delta: `-${l.quantity}`,
                    unit_code: l.unit_code,
                    unit: { code: l.unit_code },
                })
                movements.push({
                    id: m.stock_posting_id * 10 + moveIdx++,
                    item_code: l.item_code,
                    item_name: l.item_name,
                    warehouse_code: wh.code,
                    warehouse_name: wh.name,
                    location_code: m.wip_location?.code || '-',
                    location_name: m.wip_location?.name || '-',
                    quantity_delta: l.quantity,
                    unit_code: l.unit_code,
                    unit: { code: l.unit_code },
                })
            }
            list.push({
                id: m.stock_posting_id,
                company_id: m.company_id,
                source_type: 'manufacturing_work_order_material_issue',
                source_id: m.id,
                posted_at: m.posted_at,
                posted_by: m.posted_by,
                reversal_stock_posting_id: null,
                original_stock_posting_id: null,
                movements,
            })
        }
        return list
    }

    function computeWoDetail(wo, persona) {
        const activeIssues = materialIssues.filter((m) => m.work_order_id === wo.id && !m.is_reversed)
        const activeBatches = productionBatches.filter((b) => b.work_order_id === wo.id && !b.is_reversed)
        const activeReturns = materialReturns.filter((r) => r.work_order_id === wo.id && !r.is_reversed)
        const activeQcs = qcResults.filter((q) => q.work_order_id === wo.id && !q.is_reversed)
        const activePws = putaways.filter((p) => p.work_order_id === wo.id && !p.is_reversed)

        const lines = wo.lines.map((line) => {
            let issuedBruto = 0n
            let activeIssued = 0n
            let inWip = 0n
            for (const m of materialIssues.filter((x) => x.work_order_id === wo.id)) {
                for (const l of m.lines) {
                    if (l.work_order_line_id === line.id) {
                        issuedBruto += toS(l.quantity)
                        if (!m.is_reversed) {
                            activeIssued += toS(l.quantity)
                            inWip += toS(l.wip_quantity_remaining)
                        }
                    }
                }
            }
            let returned = 0n
            for (const r of activeReturns) {
                for (const l of r.lines) {
                    if (l.work_order_line_id === line.id) returned += toS(l.quantity)
                }
            }
            let consumed = 0n
            for (const b of activeBatches) {
                for (const l of b.lines) {
                    if (l.work_order_line_id === line.id) consumed += toS(l.quantity)
                }
            }
            const netIssued = activeIssued - returned
            const remIssue = toS(line.quantity_required) > netIssued ? toS(line.quantity_required) - netIssued : 0n
            return {
                ...line,
                quantity_issued: fmt4(issuedBruto),
                quantity_returned: fmt4(returned),
                quantity_net_issued: fmt4(netIssued),
                quantity_consumed: fmt4(consumed),
                quantity_in_wip: fmt4(inWip),
                quantity_remaining_to_issue: fmt4(remIssue),
            }
        })

        let produced = 0n
        let pendingQc = 0n
        let passedPendingPutaway = 0n
        let finishedGoods = 0n
        let failed = 0n
        for (const b of activeBatches) {
            produced += toS(b.output_quantity)
            if (!b.qc_required) {
                finishedGoods += toS(b.output_quantity)
            } else {
                const qc = activeQcs.find((q) => q.production_batch_id === b.id)
                if (!qc) {
                    pendingQc += toS(b.output_quantity)
                } else {
                    passedPendingPutaway += toS(qc.passed_pending_putaway_quantity)
                    failed += toS(qc.failed_quantity)
                    for (const p of activePws.filter((pw) => pw.production_batch_id === b.id)) {
                        finishedGoods += toS(p.quantity)
                    }
                }
            }
        }
        const remProd = toS(wo.target_quantity) > produced ? toS(wo.target_quantity) - produced : 0n

        const isRel = wo.status === 'released'
        const isClosed = wo.status === 'closed'
        const caps = {
            can_update: false,
            can_release: false,
            can_cancel: false,
            can_issue_materials: isRel && (persona === 'fullOperator' || persona === 'issueOnlyNoLookup' || persona === 'issueOnlyWithLookup'),
            can_post_production_batches: isRel && (persona === 'fullOperator' || persona === 'batchOnly'),
            can_return_materials: isRel && persona === 'fullOperator',
            can_inspect_production: isRel && (persona === 'fullOperator' || persona === 'qcOnly'),
            can_putaway_production: isRel && persona === 'fullOperator',
            can_reverse_production: isRel && persona === 'fullOperator',
            can_close: isRel && (persona === 'fullOperator' || persona === 'issueOnlyNoLookup'),
            can_reopen: isClosed && (persona === 'fullOperator' || persona === 'issueOnlyNoLookup'),
        }

        const wh = (warehousesByCompany[wo.company_id] || []).find((w) => w.id === wo.warehouse_id)
        return {
            ...wo,
            warehouse: wh,
            ...caps,
            quantity_produced: fmt4(produced),
            quantity_pending_qc: fmt4(pendingQc),
            quantity_passed_pending_putaway: fmt4(passedPendingPutaway),
            quantity_finished_goods: fmt4(finishedGoods),
            quantity_failed: fmt4(failed),
            quantity_remaining_to_produce: fmt4(remProd),
            lines,
        }
    }

    function enrichBatch(b) {
        if (b.is_reversed) {
            return { ...b, qc_pending_quantity: '0.0000', quantity_pending_qc: '0.0000', quantity_passed_pending_putaway: '0.0000', quantity_finished_goods: '0.0000', quantity_failed: '0.0000' }
        }
        if (!b.qc_required) {
            return { ...b, qc_pending_quantity: '0.0000', quantity_pending_qc: '0.0000', quantity_passed_pending_putaway: '0.0000', quantity_finished_goods: b.output_quantity, quantity_failed: '0.0000' }
        }
        const activeQc = qcResults.find((q) => q.production_batch_id === b.id && !q.is_reversed)
        const activePws = putaways.filter((p) => p.production_batch_id === b.id && !p.is_reversed)
        let fg = 0n
        for (const p of activePws) fg += toS(p.quantity)
        return {
            ...b,
            qc_pending_quantity: activeQc ? '0.0000' : b.output_quantity,
            quantity_pending_qc: activeQc ? '0.0000' : b.output_quantity,
            quantity_passed_pending_putaway: activeQc ? activeQc.passed_pending_putaway_quantity : '0.0000',
            quantity_finished_goods: fmt4(fg),
            quantity_failed: activeQc ? activeQc.failed_quantity : '0.0000',
        }
    }

    function paginate(list, page, perPage) {
        const total = list.length
        const lastPage = Math.max(1, Math.ceil(total / perPage))
        const offset = (page - 1) * perPage
        const sliced = list.slice(offset, offset + perPage)
        return {
            data: sliced,
            meta: { current_page: page, last_page: lastPage, per_page: perPage, total, from: sliced.length ? offset + 1 : 0, to: offset + sliced.length },
            links: {},
        }
    }

    function findAllocationLine(lineId) {
        for (const m of materialIssues) {
            for (const l of m.lines) {
                if (l.id === Number(lineId)) return { issue: m, line: l }
            }
        }
        return null
    }

    return {
        workOrders,
        materialIssues,
        productionBatches,
        materialReturns,
        qcResults,
        putaways,
        reversals,
        closureEvents,
        recordedRequests,
        setDenyLocationsLookup: (v) => { denyLocationsLookup = v },
        setNextIssueOverride: (o) => { nextIssueOverride = o },
        setNextPutawayOverride: (o) => { nextPutawayOverride = o },
        setHoldNextIssuePostGate: (g) => { holdNextIssuePostGate = g },
        async handleApi(method, urlStr, body, persona) {
            const url = new URL(urlStr, 'http://localhost')
            const p = url.pathname
            const page = Math.max(1, Number(url.searchParams.get('page') || 1))
            const perPage = Math.max(1, Number(url.searchParams.get('per_page') || 25))

            if (p === '/api/v1/companies' || p === '/api/v1/companies/search') {
                return { status: 200, data: { data: [{ id: 1, code: 'PSI', name: 'PT Padma Soode' }, { id: 2, code: 'PSB', name: 'PT Padma Cabang' }] } }
            }

            const compMatch = /^\/api\/v1\/inventory\/companies\/(\d+)(\/.*)$/.exec(p)
            if (!compMatch) return { status: 404, data: { message: 'Not found' } }
            const companyId = Number(compMatch[1])
            const sub = compMatch[2]

            if (sub === '/warehouses' && method === 'GET') {
                if (denyLocationsLookup || persona === 'viewerOnly' || persona === 'issueOnlyNoLookup') {
                    return { status: 403, data: { message: 'Akses daftar gudang ditolak (403).' } }
                }
                return { status: 200, data: { data: warehousesByCompany[companyId] || [] } }
            }

            const locMatch = /^\/warehouses\/(\d+)\/locations$/.exec(sub)
            if (locMatch && method === 'GET') {
                if (denyLocationsLookup || persona === 'viewerOnly' || persona === 'issueOnlyNoLookup') {
                    return { status: 403, data: { message: 'Akses lokasi gudang ditolak (403).' } }
                }
                return { status: 200, data: { data: locationsByWh[Number(locMatch[1])] || [] } }
            }

            if (sub === '/stock-items' && method === 'GET') {
                if (denyLocationsLookup || persona === 'viewerOnly' || persona === 'issueOnlyNoLookup') {
                    return { status: 403, data: { message: 'Akses item stok ditolak (403).' } }
                }
                const rows = stockItemsByCompany[companyId] || []
                return { status: 200, data: paginate(rows, 1, 100) }
            }

            if (sub === '/stock-balances' && method === 'GET') {
                if (denyLocationsLookup || persona === 'viewerOnly' || persona === 'issueOnlyNoLookup') {
                    return { status: 403, data: { message: 'Akses saldo stok ditolak (403).' } }
                }
                return { status: 200, data: paginate([], page, perPage) }
            }

            if (sub === '/stock-postings' && method === 'GET') {
                if (denyLocationsLookup || persona === 'viewerOnly' || persona === 'issueOnlyNoLookup') {
                    recordedRequests.stockPostings.push({ companyId, path: p, sourceType: url.searchParams.get('source_type'), status: 403 })
                    return { status: 403, data: { message: 'Akses riwayat mutasi stok ditolak (403).' } }
                }
                let list = buildStockPostingsForCompany(companyId)
                const st = url.searchParams.get('source_type')
                if (st) list = list.filter((row) => row.source_type === st)
                recordedRequests.stockPostings.push({ companyId, path: p, sourceType: st, status: 200 })
                return { status: 200, data: paginate(list, page, perPage) }
            }

            const postingDetailMatch = /^\/stock-postings\/(\d+)$/.exec(sub)
            if (postingDetailMatch && method === 'GET') {
                const postingId = Number(postingDetailMatch[1])
                if (denyLocationsLookup || persona === 'viewerOnly' || persona === 'issueOnlyNoLookup') {
                    recordedRequests.stockPostingDetails.push({ companyId, postingId, path: p, status: 403 })
                    return { status: 403, data: { message: 'Akses detail posting stok ditolak (403).' } }
                }
                const found = buildStockPostingsForCompany(companyId).find((row) => row.id === postingId)
                if (!found) {
                    recordedRequests.stockPostingDetails.push({ companyId, postingId, path: p, status: 404 })
                    return { status: 404, data: { message: `Posting stok #${postingId} tidak ditemukan pada perusahaan #${companyId}.` } }
                }
                recordedRequests.stockPostingDetails.push({ companyId, postingId, path: p, status: 200 })
                return { status: 200, data: { data: found } }
            }

            if (sub === '/work-orders' && method === 'GET') {
                let list = workOrders.filter((w) => w.company_id === companyId)
                const st = url.searchParams.get('status')
                if (st) list = list.filter((w) => w.status === st)
                return { status: 200, data: paginate(list.map((w) => computeWoDetail(w, persona)), page, perPage) }
            }

            const woBase = /^\/work-orders\/(\d+)(\/.*)?$/.exec(sub)
            if (!woBase) return { status: 404, data: { message: 'Not found' } }
            const woId = Number(woBase[1])
            const tail = woBase[2] || ''
            const wo = workOrders.find((w) => w.company_id === companyId && w.id === woId)
            if (!wo) return { status: 404, data: { message: 'Dokumen Work Order tidak ditemukan.' } }

            if (tail === '' && method === 'GET') {
                return { status: 200, data: { data: computeWoDetail(wo, persona) } }
            }

            // --- MATERIAL ISSUES ---
            if (tail === '/material-issues' && method === 'GET') {
                const list = materialIssues.filter((m) => m.work_order_id === wo.id)
                return { status: 200, data: paginate(list, page, perPage) }
            }
            if (tail === '/material-issues' && method === 'POST') {
                recordedRequests.materialIssues.push({ companyId, woId, payload: structuredClone(body) })
                if (holdNextIssuePostGate) {
                    const g = holdNextIssuePostGate
                    holdNextIssuePostGate = null
                    g.entered()
                    await g.releasePromise
                }
                const override = nextIssueOverride
                nextIssueOverride = null
                if (override?.type === '404') return { status: 404, data: { message: 'Dokumen Work Order tidak ditemukan.' } }
                if (override?.type === '403') return { status: 403, data: { message: 'Izin pengeluaran bahan ditolak sementara.' } }
                if (override?.type === '422_row1') {
                    return { status: 422, data: { message: 'Validasi baris pengeluaran gagal.', errors: { 'lines.1.quantity': ['Saldo bahan B di lokasi asal tidak mencukupi.'] } } }
                }
                if (override?.type === '409_version') {
                    wo.version += 1
                    return { status: 409, data: { message: 'Versi Work Order sudah berubah. Muat ulang sebelum mengirim ulang.' } }
                }
                const existing = materialIssues.find((m) => m.company_id === companyId && m.client_request_id === body.client_request_id)
                if (existing) return { status: 200, data: { data: existing } }

                if (Number(body.expected_version) !== wo.version) {
                    return { status: 409, data: { message: 'Versi Work Order tidak sesuai.' } }
                }
                const locs = locationsByWh[wo.warehouse_id] || []
                const srcLoc = locs.find((l) => l.id === Number(body.source_location_id))
                const wipLoc = locs.find((l) => l.id === Number(body.wip_location_id))
                const issueId = nextIssueId++
                const issue = {
                    id: issueId, company_id: companyId, work_order_id: wo.id, wo_number: wo.wo_number,
                    source_location_id: srcLoc.id, source_location: srcLoc,
                    wip_location_id: wipLoc.id, wip_location: wipLoc,
                    stock_posting_id: nextPostingId++, client_request_id: body.client_request_id,
                    note: body.note ?? null, posted_by: 201, posted_by_user: { id: 201, name: 'Operator Penuh' },
                    posted_at: new Date().toISOString(), reversed_at: null, is_reversed: false,
                    lines: body.lines.map((l) => {
                        const wl = wo.lines.find((x) => x.id === Number(l.work_order_line_id))
                        return {
                            id: nextIssueLineId++, material_issue_id: issueId, work_order_line_id: wl.id,
                            stock_item_id: wl.component_stock_item_id, unit_id: wl.unit_id,
                            item_code: wl.component_item_code, item_name: wl.component_item_name,
                            unit_code: wl.unit_code, quantity: l.quantity, wip_quantity_remaining: l.quantity,
                        }
                    }),
                }
                materialIssues.push(issue)
                wo.version += 1
                if (override?.type === '503_after_commit') {
                    return { status: 503, data: { message: 'Gateway timeout simulasi pasca-commit pengeluaran.' } }
                }
                return { status: 201, data: { data: issue } }
            }

            // --- PRODUCTION BATCHES ---
            if (tail === '/production-batches' && method === 'GET') {
                const list = productionBatches.filter((b) => b.work_order_id === wo.id).map(enrichBatch)
                return { status: 200, data: paginate(list, page, perPage) }
            }
            if (tail === '/production-batches' && method === 'POST') {
                recordedRequests.productionBatches.push({ companyId, woId, payload: structuredClone(body) })
                const existing = productionBatches.find((b) => b.company_id === companyId && b.client_request_id === body.client_request_id)
                if (existing) return { status: 200, data: { data: enrichBatch(existing) } }

                const reqQc = Boolean(productRequiresQc[wo.product_stock_item_id])
                if (reqQc && (!body.qc_location_id || body.finished_goods_location_id)) {
                    return { status: 422, data: { message: 'Produk ini wajib QC; gunakan qc_location_id.', errors: { qc_location_id: ['Produk wajib QC.'] } } }
                }
                if (!reqQc && (!body.finished_goods_location_id || body.qc_location_id)) {
                    return { status: 422, data: { message: 'Produk jalur langsung harus memakai finished_goods_location_id.', errors: { finished_goods_location_id: ['Gunakan lokasi Barang Jadi.'] } } }
                }

                const locs = locationsByWh[wo.warehouse_id] || []
                const fgLoc = body.finished_goods_location_id ? locs.find((l) => l.id === Number(body.finished_goods_location_id)) : null
                const qcLoc = body.qc_location_id ? locs.find((l) => l.id === Number(body.qc_location_id)) : null

                const batchId = nextBatchId++
                const batchLines = body.lines.map((l) => {
                    const found = findAllocationLine(l.material_issue_line_id)
                    assert.ok(found, `Allocation ${l.material_issue_line_id} must exist`)
                    found.line.wip_quantity_remaining = fmt4(toS(found.line.wip_quantity_remaining) - toS(l.quantity))
                    return {
                        id: nextBatchLineId++, production_batch_id: batchId,
                        material_issue_line_id: found.line.id, material_issue_id: found.issue.id,
                        work_order_line_id: found.line.work_order_line_id,
                        stock_item_id: found.line.stock_item_id, unit_id: found.line.unit_id,
                        wip_location_id: found.issue.wip_location_id, wip_location: found.issue.wip_location,
                        item_code: found.line.item_code, item_name: found.line.item_name,
                        unit_code: found.line.unit_code, quantity: l.quantity,
                        allocation_wip_quantity_remaining: found.line.wip_quantity_remaining,
                    }
                })
                const batch = {
                    id: batchId, company_id: companyId, work_order_id: wo.id, wo_number: wo.wo_number,
                    product_stock_item_id: wo.product_stock_item_id, product_unit_id: wo.product_unit_id,
                    product_item_code: wo.product_item_code, product_item_name: wo.product_item_name,
                    product_unit_code: wo.product_unit_code, qc_required: reqQc,
                    finished_goods_location_id: fgLoc?.id ?? null, finished_goods_location: fgLoc,
                    qc_location_id: qcLoc?.id ?? null, qc_location: qcLoc,
                    output_quantity: body.output_quantity, stock_posting_id: nextPostingId++,
                    client_request_id: body.client_request_id, note: body.note ?? null,
                    posted_by: 201, posted_by_user: { id: 201, name: 'Operator Penuh' },
                    posted_at: new Date().toISOString(), reversed_at: null, is_reversed: false,
                    lines: batchLines,
                }
                productionBatches.push(batch)
                wo.version += 1
                return { status: 201, data: { data: enrichBatch(batch) } }
            }

            // --- MATERIAL RETURNS ---
            if (tail === '/material-returns' && method === 'GET') {
                return { status: 200, data: paginate(materialReturns.filter((r) => r.work_order_id === wo.id), page, perPage) }
            }
            if (tail === '/material-returns' && method === 'POST') {
                recordedRequests.materialReturns.push({ companyId, woId, payload: structuredClone(body) })
                const existing = materialReturns.find((r) => r.company_id === companyId && r.client_request_id === body.client_request_id)
                if (existing) return { status: 200, data: { data: existing } }
                const locs = locationsByWh[wo.warehouse_id] || []
                const destLoc = locs.find((l) => l.id === Number(body.destination_location_id))
                const retId = nextReturnId++
                const retLines = body.lines.map((l) => {
                    const found = findAllocationLine(l.material_issue_line_id)
                    assert.ok(found)
                    found.line.wip_quantity_remaining = fmt4(toS(found.line.wip_quantity_remaining) - toS(l.quantity))
                    return {
                        id: nextReturnLineId++, material_return_id: retId,
                        material_issue_line_id: found.line.id, material_issue_id: found.issue.id,
                        work_order_line_id: found.line.work_order_line_id,
                        stock_item_id: found.line.stock_item_id, unit_id: found.line.unit_id,
                        wip_location_id: found.issue.wip_location_id, wip_location: found.issue.wip_location,
                        item_code: found.line.item_code, item_name: found.line.item_name,
                        unit_code: found.line.unit_code, quantity: l.quantity,
                        allocation_wip_quantity_remaining: found.line.wip_quantity_remaining,
                    }
                })
                const ret = {
                    id: retId, company_id: companyId, work_order_id: wo.id, wo_number: wo.wo_number,
                    destination_location_id: destLoc.id, destination_location: destLoc,
                    stock_posting_id: nextPostingId++, client_request_id: body.client_request_id,
                    note: body.note ?? null, posted_by: 201, posted_by_user: { id: 201, name: 'Operator Penuh' },
                    posted_at: new Date().toISOString(), reversed_at: null, is_reversed: false,
                    lines: retLines,
                }
                materialReturns.push(ret)
                wo.version += 1
                return { status: 201, data: { data: ret } }
            }

            // --- BATCH QC RESULTS & PUTAWAYS ---
            const batchSub = /^\/production-batches\/(\d+)\/(qc-results|putaways)$/.exec(tail)
            if (batchSub) {
                const batchId = Number(batchSub[1])
                const kind = batchSub[2]
                const batch = productionBatches.find((b) => b.work_order_id === wo.id && b.id === batchId)
                if (!batch) return { status: 404, data: { message: 'Batch produksi tidak ditemukan.' } }

                if (kind === 'qc-results' && method === 'GET') {
                    return { status: 200, data: paginate(qcResults.filter((q) => q.production_batch_id === batch.id), page, perPage) }
                }
                if (kind === 'qc-results' && method === 'POST') {
                    recordedRequests.qcResults.push({ companyId, woId, batchId, payload: structuredClone(body) })
                    const existing = qcResults.find((q) => q.company_id === companyId && q.client_request_id === body.client_request_id)
                    if (existing) return { status: 200, data: { data: existing } }
                    const locs = locationsByWh[wo.warehouse_id] || []
                    const qLoc = body.quarantine_location_id ? locs.find((l) => l.id === Number(body.quarantine_location_id)) : null
                    const qc = {
                        id: nextQcId++, company_id: companyId, work_order_id: wo.id, wo_number: wo.wo_number,
                        production_batch_id: batch.id, qc_location_id: batch.qc_location_id, qc_location: batch.qc_location,
                        quarantine_location_id: qLoc?.id ?? null, quarantine_location: qLoc,
                        stock_item_id: wo.product_stock_item_id, unit_id: wo.product_unit_id, unit_code: wo.product_unit_code,
                        passed_quantity: body.passed_quantity, failed_quantity: body.failed_quantity,
                        passed_pending_putaway_quantity: body.passed_quantity, quarantine_held_quantity: body.failed_quantity,
                        stock_posting_id: toS(body.failed_quantity) > 0n ? nextPostingId++ : null,
                        client_request_id: body.client_request_id, note: body.note ?? null,
                        posted_by: 201, posted_by_user: { id: 201, name: 'Operator Penuh' },
                        posted_at: new Date().toISOString(), reversed_at: null, is_reversed: false,
                    }
                    qcResults.push(qc)
                    wo.version += 1
                    return { status: 201, data: { data: qc } }
                }

                if (kind === 'putaways' && method === 'GET') {
                    return { status: 200, data: paginate(putaways.filter((pw) => pw.production_batch_id === batch.id), page, perPage) }
                }
                if (kind === 'putaways' && method === 'POST') {
                    recordedRequests.putaways.push({ companyId, woId, batchId, payload: structuredClone(body) })
                    const override = nextPutawayOverride
                    nextPutawayOverride = null
                    if (override?.type === '403') return { status: 403, data: { message: 'Akses putaway ditolak sementara.' } }
                    if (override?.type === '404') return { status: 404, data: { message: 'Batch produksi tidak ditemukan.' } }
                    const existing = putaways.find((pw) => pw.company_id === companyId && pw.client_request_id === body.client_request_id)
                    if (existing) return { status: 200, data: { data: existing } }

                    const qc = qcResults.find((q) => q.id === Number(body.qc_result_id) && !q.is_reversed)
                    const locs = locationsByWh[wo.warehouse_id] || []
                    const fgLoc = locs.find((l) => l.id === Number(body.finished_goods_location_id))
                    qc.passed_pending_putaway_quantity = fmt4(toS(qc.passed_pending_putaway_quantity) - toS(body.quantity))
                    const pw = {
                        id: nextPutawayId++, company_id: companyId, work_order_id: wo.id, wo_number: wo.wo_number,
                        production_batch_id: batch.id, qc_result_id: qc.id,
                        qc_location_id: batch.qc_location_id, qc_location: batch.qc_location,
                        finished_goods_location_id: fgLoc.id, finished_goods_location: fgLoc,
                        stock_item_id: wo.product_stock_item_id, unit_id: wo.product_unit_id, unit_code: wo.product_unit_code,
                        quantity: body.quantity, stock_posting_id: nextPostingId++,
                        client_request_id: body.client_request_id, note: body.note ?? null,
                        posted_by: 201, posted_by_user: { id: 201, name: 'Operator Penuh' },
                        posted_at: new Date().toISOString(), reversed_at: null, is_reversed: false,
                    }
                    putaways.push(pw)
                    wo.version += 1
                    if (override?.type === '503_after_commit') {
                        return { status: 503, data: { message: 'Gateway timeout simulasi pasca-commit putaway.' } }
                    }
                    return { status: 201, data: { data: pw } }
                }
            }

            // --- PRODUCTION REVERSALS ---
            if (tail === '/production-reversals' && method === 'GET') {
                return { status: 200, data: paginate(reversals.filter((r) => r.work_order_id === wo.id), page, perPage) }
            }
            if (tail === '/production-reversals' && method === 'POST') {
                recordedRequests.reversals.push({ companyId, woId, payload: structuredClone(body) })
                const existing = reversals.find((r) => r.company_id === companyId && r.client_request_id === body.client_request_id)
                if (existing) return { status: 200, data: { data: existing } }

                const { source_type: st, source_id: sid } = body
                let origPostingId = null
                if (st === 'putaway') {
                    const pw = putaways.find((x) => x.id === Number(sid) && !x.is_reversed)
                    if (!pw) return { status: 409, data: { message: 'Putaway sudah dibalik.' } }
                    const qc = qcResults.find((q) => q.id === pw.qc_result_id)
                    qc.passed_pending_putaway_quantity = fmt4(toS(qc.passed_pending_putaway_quantity) + toS(pw.quantity))
                    pw.is_reversed = true
                    pw.reversed_at = new Date().toISOString()
                    origPostingId = pw.stock_posting_id
                } else if (st === 'qc_result') {
                    const qc = qcResults.find((x) => x.id === Number(sid) && !x.is_reversed)
                    const activePws = putaways.filter((x) => x.qc_result_id === qc.id && !x.is_reversed)
                    if (activePws.length > 0) {
                        return { status: 409, data: { message: 'Balik seluruh putaway aktif sebelum membalik hasil QC.' } }
                    }
                    qc.is_reversed = true
                    qc.reversed_at = new Date().toISOString()
                    origPostingId = qc.stock_posting_id
                } else if (st === 'production_batch') {
                    const b = productionBatches.find((x) => x.id === Number(sid) && !x.is_reversed)
                    const activeQc = qcResults.find((x) => x.production_batch_id === b.id && !x.is_reversed)
                    if (activeQc) {
                        return { status: 409, data: { message: 'Batch QC masih memiliki hasil inspeksi QC aktif. Balik putaway dan hasil QC terlebih dahulu.' } }
                    }
                    for (const l of b.lines) {
                        const found = findAllocationLine(l.material_issue_line_id)
                        if (found) found.line.wip_quantity_remaining = fmt4(toS(found.line.wip_quantity_remaining) + toS(l.quantity))
                    }
                    b.is_reversed = true
                    b.reversed_at = new Date().toISOString()
                    origPostingId = b.stock_posting_id
                }
                const rev = {
                    id: nextReversalId++, company_id: companyId, work_order_id: wo.id, wo_number: wo.wo_number,
                    source_type: st, source_id: Number(sid), original_stock_posting_id: origPostingId,
                    stock_posting_id: origPostingId ? nextPostingId++ : null, reason: body.reason,
                    client_request_id: body.client_request_id, posted_by: 201, posted_by_user: { id: 201, name: 'Operator Penuh' },
                    posted_at: new Date().toISOString(),
                }
                reversals.push(rev)
                wo.version += 1
                return { status: 201, data: { data: rev } }
            }

            // --- CLOSE / REOPEN / CLOSURE EVENTS ---
            if (tail === '/closure-events' && method === 'GET') {
                return { status: 200, data: paginate(closureEvents.filter((c) => c.work_order_id === wo.id), page, perPage) }
            }
            if (tail === '/close' && method === 'POST') {
                recordedRequests.closes.push({ companyId, woId, payload: structuredClone(body) })
                const existing = closureEvents.find((c) => c.company_id === companyId && c.client_request_id === body.client_request_id)
                if (existing) return { status: 200, data: { data: computeWoDetail(wo, persona) } }
                wo.status = 'closed'
                wo.version += 1
                wo.closed_by_user = { id: 201, name: 'Operator Penuh' }
                wo.closed_at = new Date().toISOString()
                wo.closed_reason = body.reason ?? null
                closureEvents.push({
                    id: nextClosureId++, company_id: companyId, work_order_id: wo.id, wo_number: wo.wo_number,
                    event_type: 'close', from_status: 'released', to_status: 'closed', work_order_version: wo.version,
                    reason: body.reason ?? null, client_request_id: body.client_request_id,
                    acted_by: 201, acted_by_user: { id: 201, name: 'Operator Penuh' }, acted_at: new Date().toISOString(),
                })
                return { status: 201, data: { data: computeWoDetail(wo, persona) } }
            }
            if (tail === '/reopen' && method === 'POST') {
                recordedRequests.reopens.push({ companyId, woId, payload: structuredClone(body) })
                const existing = closureEvents.find((c) => c.company_id === companyId && c.client_request_id === body.client_request_id)
                if (existing) return { status: 200, data: { data: computeWoDetail(wo, persona) } }
                wo.status = 'released'
                wo.version += 1
                closureEvents.push({
                    id: nextClosureId++, company_id: companyId, work_order_id: wo.id, wo_number: wo.wo_number,
                    event_type: 'reopen', from_status: 'closed', to_status: 'released', work_order_version: wo.version,
                    reason: body.reason, client_request_id: body.client_request_id,
                    acted_by: 201, acted_by_user: { id: 201, name: 'Operator Penuh' }, acted_at: new Date().toISOString(),
                })
                return { status: 201, data: { data: computeWoDetail(wo, persona) } }
            }

            return { status: 404, data: { message: 'Not found' } }
        },
    }
}

async function dismissSwal(page) {
    const btn = page.locator('.swal2-confirm')
    if (await btn.isVisible().catch(() => false)) {
        await btn.click()
        await page.waitForTimeout(100)
    }
}

async function run() {
    const mockState = createMockState()
    const users = makeUsers()
    let currentPersona = 'fullOperator'

    const vite = await createServer({
        root: process.cwd(),
        logLevel: 'silent',
        server: { port: 0, strictPort: false },
        plugins: [{
            name: 'smoke-sprint9-phase5',
            resolveId(id) { if (id === '/__smoke.js') return '\0s9p5_smoke_entry.js' },
            load(id) { if (id === '\0s9p5_smoke_entry.js') return harness },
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
        }],
    })

    await vite.listen()
    const baseUrl = `http://127.0.0.1:${vite.config.server.port}`
    const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE_PATH || undefined, headless: true })
    const errors = []
    const evidence = {}

    async function clickWoAction(p, testId) {
        const direct = p.locator(`[data-testid="${testId}"]`)
        if (await direct.count() > 0 && await direct.first().isVisible()) {
            await direct.first().click()
            return
        }
        await p.click('[data-testid="wo-more-actions-btn"]')
        await p.waitForSelector(`[data-testid="${testId}"]`)
        await p.click(`[data-testid="${testId}"]`)
    }

    async function measureAboveFoldAndOverflow(p) {
        const metrics = await p.evaluate(() => {
            const vw = window.innerWidth
            const vh = window.innerHeight
            const rectOf = (sel) => {
                const el = document.querySelector(sel)
                if (!el) return null
                const r = el.getBoundingClientRect()
                return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), inViewport: r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw }
            }
            return {
                viewport: { vw, vh },
                status: rectOf('[data-testid="wo-detail-status"]'),
                progress: rectOf('[data-testid="wo-summary-progress"]'),
                primaryAction: rectOf('[data-testid="wo-header-actions"] button'),
            }
        })
        assert.equal(metrics.status?.inViewport, true, `status not in viewport: ${JSON.stringify(metrics)}`)
        assert.equal(metrics.progress?.inViewport, true, `progress not in viewport: ${JSON.stringify(metrics)}`)
        assert.equal(metrics.primaryAction?.inViewport, true, `primaryAction not in viewport: ${JSON.stringify(metrics)}`)
        return metrics
    }

    async function assertMaterialsNoHorizontalScroll(p) {
        await p.click('[data-testid="wo-tab-materials"]')
        await p.waitForSelector('[data-testid="wo-panel-materials"]')
        const overflow = await p.evaluate(() => {
            const table = document.querySelector('[data-testid="wo-lines-table"]')
            const panel = document.querySelector('[data-testid="wo-panel-materials"]')
            return {
                tableScrollWidth: table?.scrollWidth ?? 0,
                tableClientWidth: table?.clientWidth ?? 0,
                panelScrollWidth: panel?.scrollWidth ?? 0,
                panelClientWidth: panel?.clientWidth ?? 0,
            }
        })
        assert.ok(overflow.tableScrollWidth <= overflow.tableClientWidth + 1, `Horizontal overflow in Bahan table: ${JSON.stringify(overflow)}`)
        assert.ok(overflow.panelScrollWidth <= overflow.panelClientWidth + 1, `Horizontal overflow in Bahan panel: ${JSON.stringify(overflow)}`)
        return overflow
    }

    try {
        // =========================================================================
        // 1. DESKTOP (1440x960)
        // =========================================================================
        const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
        const page = await context.newPage()
        page.on('pageerror', (e) => errors.push(`desktop pageerror: ${e.message}`))

        await page.goto(`${baseUrl}/__smoke.html`)
        await page.waitForFunction(() => typeof window.setSmokeUser === 'function')
        await page.evaluate((u) => window.setSmokeUser(u), users.fullOperator)
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-detail-btn-1"]')

        // --- SCENARIO 1: Direct Path (WO #1: Ringkasan/Bahan/Produksi/Riwayat layout + partial issue -> direct FG batch -> return remaining WIP -> close -> filter closed) ---
        await page.click('[data-testid="wo-detail-btn-1"]')
        await page.waitForSelector('[data-testid="wo-operations-panel"]')
        // Verify Ringkasan is initial tab, above-the-fold status/progress/primary action, and keyboard tab + menu + Escape focus
        assert.equal((await page.textContent('[data-testid="wo-summary-progress"]')).trim(), '0 dari 10 PCS diproduksi')
        assert.equal(await page.locator('[data-testid="wo-close-blocker-summary"]').count(), 1)
        const desktopFold = await measureAboveFoldAndOverflow(page)
        // Keyboard navigation: ArrowRight switches Ringkasan -> Bahan; Escape on Aksi Lainnya restores focus
        await page.focus('[data-testid="wo-tab-summary"]')
        await page.keyboard.press('ArrowRight')
        await page.waitForSelector('[data-testid="wo-panel-materials"]')
        const desktopMaterialsOverflow = await assertMaterialsNoHorizontalScroll(page)
        await page.click('[data-testid="wo-more-actions-btn"]')
        await page.waitForSelector('[data-testid="wo-more-actions-menu"]')
        await page.waitForSelector('[data-testid="wo-menu-close-blocker"]')
        await page.keyboard.press('Escape')
        assert.equal(await page.locator('[data-testid="wo-more-actions-menu"]').count(), 0)
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'wo-more-actions-btn')
        // Verify Riwayat tab holds creator/release metadata
        await page.click('[data-testid="wo-tab-history"]')
        await page.waitForSelector('[data-testid="wo-history-metadata"]')
        await page.click('[data-testid="wo-tab-summary"]')
        evidence.desktopDetailLayout = { fold: desktopFold, materialsOverflow: desktopMaterialsOverflow }

        await clickWoAction(page, 'wo-op-open-issue-btn')
        await page.waitForSelector('[data-testid="wo-issue-line-qty-0"]')
        const issueOpt0 = (await page.textContent('[data-testid="wo-issue-line-select-0"] option[value="101"]')).trim()
        assert.match(issueOpt0, /Sisa jatah: 4 KG/)
        assert.equal(issueOpt0.includes('4.0000'), false)
        await page.fill('[data-testid="wo-issue-line-qty-0"]', '4')
        await page.fill('[data-testid="wo-issue-line-qty-1"]', '20')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        // Check WIP inside expandable Bahan detail
        await page.click('[data-testid="wo-tab-materials"]')
        await page.click('[data-testid="wo-line-expand-btn-0"]')
        await page.waitForSelector('[data-testid="wo-line-details-0"]')
        assert.equal((await page.textContent('[data-testid="wo-line-in-wip-0"]')).trim(), '4 KG')

        // Post direct FG batch (consume 3.5 kg A & 18 pcs B -> output 10 pcs FG)
        const wo1Issue = mockState.materialIssues.find((m) => m.work_order_id === 1)
        const wo1AllocA = wo1Issue.lines[0].id
        const wo1AllocB = wo1Issue.lines[1].id
        await clickWoAction(page, 'wo-op-open-batch-btn')
        await page.waitForSelector('[data-testid="wo-batch-line-alloc-0"]')
        const allocOptA = (await page.textContent(`[data-testid="wo-batch-line-alloc-0"] option[value="${wo1AllocA}"]`)).trim()
        assert.match(allocOptA, /Sisa 4 KG/)
        assert.equal(allocOptA.includes('4.0000'), false)
        await page.fill('[data-testid="wo-batch-output-qty"]', '10')
        await page.selectOption('[data-testid="wo-batch-line-alloc-0"]', String(wo1AllocA))
        await page.fill('[data-testid="wo-batch-line-qty-0"]', '3,5')
        await page.click('[data-testid="wo-batch-add-line-btn"]')
        await page.selectOption('[data-testid="wo-batch-line-alloc-1"]', String(wo1AllocB))
        await page.fill('[data-testid="wo-batch-line-qty-1"]', '18')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)

        const directBatchPayload = mockState.recordedRequests.productionBatches.at(-1).payload
        assert.equal(directBatchPayload.finished_goods_location_id, 12)
        assert.equal('qc_location_id' in directBatchPayload, false)
        assert.equal(directBatchPayload.lines[0].material_issue_line_id, wo1AllocA)
        assert.equal(directBatchPayload.lines[0].quantity, '3.5000')
        await page.click('[data-testid="wo-tab-production"]')
        await page.waitForSelector('[data-testid="wo-progress-finished-goods"]')
        assert.equal((await page.textContent('[data-testid="wo-progress-finished-goods"]')).trim(), '10 PCS')

        // Return remaining WIP (0.5 kg A & 2 pcs B) using comma decimal input
        await clickWoAction(page, 'wo-op-open-return-btn')
        await page.waitForSelector('[data-testid="wo-return-line-alloc-0"]')
        await page.selectOption('[data-testid="wo-return-line-alloc-0"]', String(wo1AllocA))
        await page.fill('[data-testid="wo-return-line-qty-0"]', '0,5')
        await page.click('[data-testid="wo-return-add-line-btn"]')
        await page.selectOption('[data-testid="wo-return-line-alloc-1"]', String(wo1AllocB))
        await page.fill('[data-testid="wo-return-line-qty-1"]', '2')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        assert.equal(mockState.recordedRequests.materialReturns.at(-1).payload.lines[0].quantity, '0.5000')
        await page.click('[data-testid="wo-tab-materials"]')
        await page.waitForSelector('[data-testid="wo-line-details-0"]')
        await page.click('[data-testid="wo-line-expand-btn-1"]')
        await page.waitForSelector('[data-testid="wo-line-details-1"]')
        assert.equal((await page.textContent('[data-testid="wo-line-in-wip-0"]')).trim(), '0 KG')
        assert.equal((await page.textContent('[data-testid="wo-line-in-wip-1"]')).trim(), '0 PCS')

        // Close WO #1 (target met & reconciled -> Tutup WO is now primary action!)
        await clickWoAction(page, 'wo-op-open-close-btn')
        await page.waitForSelector('[data-testid="wo-close-ready"]')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-detail-status"]')?.textContent?.trim() === 'Ditutup')
        // Escape closes modal and restores focus to opener button
        await page.keyboard.press('Escape')
        await page.waitForSelector('[data-testid="wo-detail-modal"]', { state: 'detached' })
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'wo-detail-btn-1')

        // Filter status=closed shows WO #1
        await page.selectOption('[data-testid="wo-filter-status"]', 'closed')
        await page.waitForSelector('[data-testid="wo-detail-btn-1"]')
        await page.selectOption('[data-testid="wo-filter-status"]', '')
        await page.waitForSelector('[data-testid="wo-detail-btn-2"]')
        evidence.directPath = { wo1Status: 'closed', batchPayload: directBatchPayload }

        // --- SCENARIO 2: Pilot QC Path (WO #2: target 25, issue 8/40, batch 18 QC consuming 7.5/38, return 0.5/2, QC 17/1, putaway 10+7, close requires reason, reopen) ---
        await page.click('[data-testid="wo-detail-btn-2"]')
        await page.waitForSelector('[data-testid="wo-operations-panel"]')
        await clickWoAction(page, 'wo-op-open-issue-btn')
        await page.fill('[data-testid="wo-issue-line-qty-0"]', '8')
        await page.fill('[data-testid="wo-issue-line-qty-1"]', '40')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)

        const wo2Issue = mockState.materialIssues.find((m) => m.work_order_id === 2)
        const wo2AllocA = wo2Issue.lines[0].id
        const wo2AllocB = wo2Issue.lines[1].id

        await clickWoAction(page, 'wo-op-open-batch-btn')
        await page.click('[data-testid="wo-batch-dest-qc-radio"]')
        await page.fill('[data-testid="wo-batch-output-qty"]', '18')
        await page.selectOption('[data-testid="wo-batch-line-alloc-0"]', String(wo2AllocA))
        await page.fill('[data-testid="wo-batch-line-qty-0"]', '7.5000')
        await page.click('[data-testid="wo-batch-add-line-btn"]')
        await page.selectOption('[data-testid="wo-batch-line-alloc-1"]', String(wo2AllocB))
        await page.fill('[data-testid="wo-batch-line-qty-1"]', '38')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)

        const qcBatchPayload = mockState.recordedRequests.productionBatches.at(-1).payload
        assert.equal(qcBatchPayload.qc_location_id, 13)
        assert.equal('finished_goods_location_id' in qcBatchPayload, false)
        const wo2Batch = mockState.productionBatches.find((b) => b.work_order_id === 2)

        // Return remaining WIP (0.5000 kg A & 2 pcs B) — still accessible via Aksi Lainnya even while QC is pending
        await clickWoAction(page, 'wo-op-open-return-btn')
        await page.selectOption('[data-testid="wo-return-line-alloc-0"]', String(wo2AllocA))
        await page.fill('[data-testid="wo-return-line-qty-0"]', '0.5000')
        await page.click('[data-testid="wo-return-add-line-btn"]')
        await page.selectOption('[data-testid="wo-return-line-alloc-1"]', String(wo2AllocB))
        await page.fill('[data-testid="wo-return-line-qty-1"]', '2')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)

        // Open Produksi & QC tab (auto-loads batches) -> inspect QC: 17 passed, 1 failed -> Quarantine
        await page.click('[data-testid="wo-tab-production"]')
        await page.waitForSelector(`[data-testid="wo-batch-inspect-btn-${wo2Batch.id}"]`)
        await page.click(`[data-testid="wo-batch-inspect-btn-${wo2Batch.id}"]`)
        assert.equal(await page.inputValue('[data-testid="wo-qc-passed-qty"]'), '18')
        await page.fill('[data-testid="wo-qc-passed-qty"]', '17')
        await page.fill('[data-testid="wo-qc-failed-qty"]', '1')
        await page.waitForSelector('[data-testid="wo-qc-quarantine-location"]')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)

        // Partial Putaway #1 (10 PCS)
        await page.waitForSelector(`[data-testid="wo-batch-putaway-btn-${wo2Batch.id}"]`)
        await page.click(`[data-testid="wo-batch-putaway-btn-${wo2Batch.id}"]`)
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-putaway-qc-result"]')?.value)
        assert.equal(await page.inputValue('[data-testid="wo-putaway-qty"]'), '17')
        await page.fill('[data-testid="wo-putaway-qty"]', '10')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        assert.equal((await page.textContent('[data-testid="wo-progress-pending-putaway"]')).trim(), '7 PCS')

        // Putaway #2 (remaining 7 PCS) with 503-after-commit + refresh + temporary 403 + replay 200!
        const putawaysBefore503 = mockState.putaways.length
        mockState.setNextPutawayOverride({ type: '503_after_commit' })
        await page.click(`[data-testid="wo-batch-putaway-btn-${wo2Batch.id}"]`)
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-putaway-qc-result"]')?.value)
        await page.fill('[data-testid="wo-putaway-qty"]', '7')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-pending-lock"]')
        const committedPutaway = mockState.putaways.at(-1)
        const putawayInitialReq = structuredClone(mockState.recordedRequests.putaways.at(-1).payload)
        assert.equal(mockState.putaways.length, putawaysBefore503 + 1)

        // Refresh page & reopen WO #2 -> pending banner appears across ALL tabs with NO Abaikan button
        await page.reload()
        await page.waitForFunction(() => typeof window.navigateTo === 'function')
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-detail-btn-2"]')
        await page.click('[data-testid="wo-detail-btn-2"]')
        await page.waitForSelector('[data-testid="wo-op-pending-recovery-banner"]')
        assert.equal(await page.locator('[data-testid="wo-op-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)
        for (const tabId of ['wo-tab-materials', 'wo-tab-production', 'wo-tab-history', 'wo-tab-summary']) {
            await page.click(`[data-testid="${tabId}"]`)
            assert.equal(await page.locator('[data-testid="wo-op-pending-recovery-banner"]').isVisible(), true)
            assert.equal(await page.locator('[data-testid="wo-op-retry-pending-btn-putaway"]').isVisible(), true)
        }

        // Temporary 403 on replay preserves pending!
        mockState.setNextPutawayOverride({ type: '403' })
        await page.click('[data-testid="wo-op-retry-pending-btn-putaway"]')
        await page.waitForSelector('[data-testid="wo-op-pending-replay-error"]')
        await dismissSwal(page)
        assert.equal(await page.locator('[data-testid="wo-op-pending-recovery-banner"]').count(), 1)

        // Restore access -> replay 200 -> exact same putaway ID, UUID, payload (including frozen expected_version), still +1 doc!
        await page.click('[data-testid="wo-op-retry-pending-btn-putaway"]')
        await page.waitForSelector('[data-testid="wo-op-pending-recovery-banner"]', { state: 'detached' })
        await dismissSwal(page)
        const putawayReplayedReq = mockState.recordedRequests.putaways.at(-1).payload
        assert.deepEqual(putawayReplayedReq, putawayInitialReq)
        assert.equal(mockState.putaways.length, putawaysBefore503 + 1)
        evidence.putawayReplay = {
            putawayId: committedPutaway.id,
            uuid: putawayInitialReq.client_request_id,
            expectedVersion: putawayInitialReq.expected_version,
            payloadMatched: true,
            putawayDelta: 1,
        }

        // Assert Pilot QC final numbers: 17 FG, 1 Quarantine, 0 pending QC/putaway in Produksi & QC, 0 WIP in Bahan
        await page.click('[data-testid="wo-tab-production"]')
        await page.waitForSelector('[data-testid="wo-progress-finished-goods"]')
        assert.equal((await page.textContent('[data-testid="wo-progress-finished-goods"]')).trim(), '17 PCS')
        assert.equal((await page.textContent('[data-testid="wo-progress-failed"]')).trim(), '1 PCS')
        assert.equal((await page.textContent('[data-testid="wo-progress-pending-qc"]')).trim(), '0 PCS')
        assert.equal((await page.textContent('[data-testid="wo-progress-pending-putaway"]')).trim(), '0 PCS')
        await page.click('[data-testid="wo-tab-materials"]')
        await page.click('[data-testid="wo-line-expand-btn-0"]')
        await page.click('[data-testid="wo-line-expand-btn-1"]')
        await page.waitForSelector('[data-testid="wo-line-in-wip-0"]')
        assert.equal((await page.textContent('[data-testid="wo-line-in-wip-0"]')).trim(), '0 KG')
        assert.equal((await page.textContent('[data-testid="wo-line-in-wip-1"]')).trim(), '0 PCS')

        // Close requires reason because 18 < 25
        await clickWoAction(page, 'wo-op-open-close-btn')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-close-reason-error"]')
        await page.fill('[data-testid="wo-close-reason"]', 'Output 18/25 cukup untuk jadwal pengiriman.')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-detail-status"]')?.textContent?.trim() === 'Ditutup')

        // Reopen with mandatory reason
        await clickWoAction(page, 'wo-op-open-reopen-btn')
        await page.fill('[data-testid="wo-reopen-reason"]', 'Perlu uji koreksi pembalikan.')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-detail-status"]')?.textContent?.trim() === 'Dirilis')

        // Check closure events tab in Riwayat has close & reopen
        await page.click('[data-testid="wo-tab-history"]')
        await page.click('[data-testid="wo-history-tab-closure_events"]')
        await page.waitForSelector('[data-testid^="wo-closure-event-"]')
        assert.match(await page.textContent('[data-testid="wo-history-panel-closure_events"]'), /Pembukaan Kembali/)

        // --- SCENARIO 3: Reversal 409 conflict (batch before putaway/QC) -> valid dependency order (Putaway #2 -> #1 -> QC -> Batch) ---
        await page.click('[data-testid="wo-tab-production"]')
        await page.waitForSelector(`[data-testid="wo-reverse-batch-btn-${wo2Batch.id}"]`)
        await page.click(`[data-testid="wo-reverse-batch-btn-${wo2Batch.id}"]`)
        await page.fill('[data-testid="wo-reversal-reason"]', 'Coba balik batch sebelum QC')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-conflict"]')
        await page.click('[aria-label="Tutup form aksi produksi"]')

        // Expand batch QC & Putaway sub-history and reverse in dependency order
        await page.click(`[data-testid="wo-batch-toggle-qc-history-${wo2Batch.id}"]`)
        await page.waitForSelector(`[data-testid="wo-batch-subhistory-${wo2Batch.id}"]`)
        const wo2Putaways = mockState.putaways.filter((p) => p.production_batch_id === wo2Batch.id).reverse()
        for (const pw of wo2Putaways) {
            await page.click(`[data-testid="wo-reverse-putaway-btn-${pw.id}"]`)
            await page.fill('[data-testid="wo-reversal-reason"]', `Balik putaway #${pw.id}`)
            await page.click('[data-testid="wo-op-submit-btn"]')
            await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
            await dismissSwal(page)
        }
        const wo2Qc = mockState.qcResults.find((q) => q.production_batch_id === wo2Batch.id)
        await page.click(`[data-testid="wo-reverse-qc-btn-${wo2Qc.id}"]`)
        await page.fill('[data-testid="wo-reversal-reason"]', 'Balik hasil QC')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)

        await page.click(`[data-testid="wo-reverse-batch-btn-${wo2Batch.id}"]`)
        await page.fill('[data-testid="wo-reversal-reason"]', 'Balik batch sesudah QC dibalik')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        await page.waitForSelector(`[data-testid="wo-batch-reversed-badge-${wo2Batch.id}"]`)
        await page.click('[aria-label="Tutup detail Work Order"]')

        // --- SCENARIO 4: Paginated allocation picker (Page 2), 422 row error, 409 version conflict, QuotaExceededError (0 POST), & Material Issue 503 replay (Tab 2 + Company switch) ---
        await page.click('[data-testid="wo-detail-btn-3"]')
        await page.waitForSelector('[data-testid="wo-operations-panel"]')

        // 4a. Paginated allocation picker: select page-1 allocation in row 0 -> load page 2 -> row 0 preserved -> select page-2 allocation #525 in row 1 -> submit
        await clickWoAction(page, 'wo-op-open-batch-btn')
        await page.waitForSelector('[data-testid="wo-op-alloc-load-more-btn"]')
        const page1AllocId = String(mockState.materialIssues[0].lines[0].id)
        const page2AllocId = String(mockState.materialIssues[25].lines[0].id)
        await page.selectOption('[data-testid="wo-batch-line-alloc-0"]', page1AllocId)
        await page.fill('[data-testid="wo-batch-line-qty-0"]', '1')
        await page.click('[data-testid="wo-op-alloc-load-more-btn"]')
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-op-alloc-pagination-info"]')?.textContent?.includes('halaman 2 dari 2'))
        assert.equal(await page.inputValue('[data-testid="wo-batch-line-alloc-0"]'), page1AllocId)
        await page.click('[data-testid="wo-batch-add-line-btn"]')
        await page.selectOption('[data-testid="wo-batch-line-alloc-1"]', page2AllocId)
        await page.fill('[data-testid="wo-batch-line-qty-1"]', '1')
        await page.fill('[data-testid="wo-batch-output-qty"]', '5')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        const pagedBatchPayload = mockState.recordedRequests.productionBatches.at(-1).payload
        assert.deepEqual(pagedBatchPayload.lines.map((l) => l.material_issue_line_id), [Number(page1AllocId), Number(page2AllocId)])

        // 4b. 422 row error mapped to exact lines.1.quantity & 409 version conflict reloads WO
        await clickWoAction(page, 'wo-op-open-issue-btn')
        await page.fill('[data-testid="wo-issue-line-qty-0"]', '1')
        await page.fill('[data-testid="wo-issue-line-qty-1"]', '2')
        mockState.setNextIssueOverride({ type: '422_row1' })
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-issue-line-err-qty-1"]')
        assert.equal(await page.inputValue('[data-testid="wo-issue-line-qty-1"]'), '2')

        mockState.setNextIssueOverride({ type: '409_version' })
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-conflict"]')

        // 4c. QuotaExceededError -> 0 POST -> heal -> 1 POST & 1 doc
        await page.evaluate(() => {
            window.__origSetItem = Storage.prototype.setItem
            Storage.prototype.setItem = function (k, v) {
                if (String(k).startsWith('inventory.manufacturing.pendingOperation.v1')) {
                    throw new DOMException('QuotaExceededError', 'QuotaExceededError')
                }
                return window.__origSetItem.call(this, k, v)
            }
        })
        const issuePostsBeforeQuota = mockState.recordedRequests.materialIssues.length
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-error"]')
        assert.equal(mockState.recordedRequests.materialIssues.length, issuePostsBeforeQuota)
        await page.evaluate(() => { Storage.prototype.setItem = window.__origSetItem })

        // 4d. Material Issue 503 after commit -> refresh -> temporary 404 -> Tab 2 replay 200 (identical UUID, payload, frozen expected_version, +1 issue)
        const issuesBefore503 = mockState.materialIssues.length
        mockState.setNextIssueOverride({ type: '503_after_commit' })
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-pending-lock"]')
        const committedIssue = mockState.materialIssues.at(-1)
        const issueInitialReq = structuredClone(mockState.recordedRequests.materialIssues.at(-1).payload)
        assert.equal(mockState.materialIssues.length, issuesBefore503 + 1)

        await page.reload()
        await page.waitForFunction(() => typeof window.navigateTo === 'function')
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-detail-btn-3"]')
        await page.click('[data-testid="wo-detail-btn-3"]')
        await page.waitForSelector('[data-testid="wo-op-pending-recovery-banner"]')
        assert.equal(await page.locator('[data-testid="wo-op-pending-recovery-banner"] button:has-text("Abaikan")').count(), 0)
        // Pending banner remains reachable from every tab
        for (const tabId of ['wo-tab-materials', 'wo-tab-production', 'wo-tab-history', 'wo-tab-summary']) {
            await page.click(`[data-testid="${tabId}"]`)
            assert.equal(await page.locator('[data-testid="wo-op-pending-recovery-banner"]').isVisible(), true)
            assert.equal(await page.locator('[data-testid="wo-op-retry-pending-btn-material_issue"]').isVisible(), true)
        }

        // Temporary 404 keeps pending intact
        mockState.setNextIssueOverride({ type: '404' })
        await page.click('[data-testid="wo-op-retry-pending-btn-material_issue"]')
        await page.waitForSelector('[data-testid="wo-op-pending-replay-error"]')
        await dismissSwal(page)
        assert.equal(await page.locator('[data-testid="wo-op-pending-recovery-banner"]').count(), 1)

        // Tab 2 opens same WO #3 -> sees recovery banner -> replays -> 200 returns exact same ID, UUID, & payload!
        const tab2 = await context.newPage()
        await tab2.goto(`${baseUrl}/__smoke.html`)
        await tab2.waitForFunction(() => typeof window.setSmokeUser === 'function')
        await tab2.evaluate((u) => window.setSmokeUser(u), users.fullOperator)
        await tab2.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await tab2.waitForSelector('[data-testid="wo-detail-btn-3"]')
        await tab2.click('[data-testid="wo-detail-btn-3"]')
        await tab2.waitForSelector('[data-testid="wo-op-pending-recovery-banner"]')
        await tab2.click('[data-testid="wo-op-retry-pending-btn-material_issue"]')
        await tab2.waitForSelector('[data-testid="wo-op-pending-recovery-banner"]', { state: 'detached' })
        await dismissSwal(tab2)
        const issueReplayedReq = mockState.recordedRequests.materialIssues.at(-1).payload
        assert.deepEqual(issueReplayedReq, issueInitialReq)
        assert.equal(mockState.materialIssues.length, issuesBefore503 + 1)
        await tab2.close()
        evidence.materialIssueReplay = {
            issueId: committedIssue.id,
            uuid: issueInitialReq.client_request_id,
            expectedVersion: issueInitialReq.expected_version,
            payloadMatched: true,
            issueDelta: 1,
        }

        // 4e. Company switch while replay response is held -> late 200 from Company 1 does NOT open modal on Company 2
        mockState.setNextIssueOverride({ type: '503_after_commit' })
        await clickWoAction(page, 'wo-op-open-issue-btn')
        await page.fill('[data-testid="wo-issue-line-qty-0"]', '1')
        await page.fill('[data-testid="wo-issue-line-qty-1"]', '1')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-pending-lock"]')
        await page.click('[aria-label="Tutup form aksi produksi"]')

        const switchGate = makeGate()
        mockState.setHoldNextIssuePostGate(switchGate)
        await page.click('[data-testid="wo-op-retry-pending-btn-material_issue"]')
        await switchGate.enteredPromise

        await page.click('[aria-label="Tutup detail Work Order"]')
        await page.selectOption('[data-testid="wo-company-select"]', '2')
        await page.waitForSelector('[data-testid="wo-detail-btn-4"]')
        switchGate.release()
        await page.waitForTimeout(250)
        assert.equal(await page.locator('[data-testid="wo-detail-modal"]').count(), 0)

        // 4f. P2 Cross-Company Ledger Link: Super Admin (default Company 1) opens Company 2 WO #4 -> clicks posting link #9501
        const postingDetailsBeforeC2 = mockState.recordedRequests.stockPostingDetails.length
        const postingListBeforeC2 = mockState.recordedRequests.stockPostings.length
        await page.click('[data-testid="wo-detail-btn-4"]')
        await page.waitForSelector('[data-testid="wo-operations-panel"]')
        await page.click('[data-testid="wo-tab-history"]')
        await page.click('[data-testid="wo-history-tab-material_issues"]')
        await page.waitForSelector('[data-testid^="wo-issue-ledger-link-"]')
        await page.click('[data-testid^="wo-issue-ledger-link-"]')
        await page.waitForURL((u) => u.pathname === '/inventory/stock')
        await page.waitForSelector('#stock-company-select')
        await page.waitForTimeout(350)

        const c2NavUrl = new URL(page.url())
        const c2SelectedCompany = await page.inputValue('#stock-company-select')
        const c2DetailReqs = mockState.recordedRequests.stockPostingDetails.slice(postingDetailsBeforeC2)
        const c2ListReqs = mockState.recordedRequests.stockPostings.slice(postingListBeforeC2)
        const c2Diag = {
            url: c2NavUrl.pathname + c2NavUrl.search,
            query: Object.fromEntries(c2NavUrl.searchParams.entries()),
            selectedCompany: c2SelectedCompany,
            listRequests: c2ListReqs,
            detailRequests: c2DetailReqs,
        }
        if (c2NavUrl.searchParams.get('company_id') !== '2' || c2SelectedCompany !== '2' || !c2DetailReqs.some((r) => r.companyId === 2 && r.postingId === 9501 && r.status === 200)) {
            console.error('P2_CROSS_COMPANY_LEDGER_DIAG:', JSON.stringify(c2Diag))
        }
        assert.equal(c2NavUrl.searchParams.get('company_id'), '2')
        assert.equal(c2NavUrl.searchParams.get('tab'), 'history')
        assert.equal(c2NavUrl.searchParams.get('source_type'), 'manufacturing_work_order_material_issue')
        assert.equal(c2NavUrl.searchParams.get('posting_id'), '9501')
        assert.equal(c2SelectedCompany, '2')
        assert.equal(c2DetailReqs.some((r) => r.companyId === 2 && r.postingId === 9501 && r.status === 200), true)
        assert.equal(c2DetailReqs.some((r) => r.companyId === 1 && r.postingId === 9501), false)
        await page.waitForFunction(() => {
            const text = document.body.textContent || ''
            return text.includes('Detail Posting Mutasi #9501')
                && text.includes('Gudang Produksi B1')
                && text.includes('+2 KG')
                && text.includes('-2 KG')
                && !text.includes('2.0000')
        })
        evidence.crossCompanyLedgerDesktop = c2Diag

        // Return to Work Orders for Scenario 5
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))

        // --- SCENARIO 5: Viewer, Warehouse, Production Operator, QC Officer, & Lookup 403 ---
        currentPersona = 'viewerOnly'
        await page.evaluate((u) => window.setSmokeUser(u), users.viewerOnly)
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-detail-btn-1"]')
        await page.click('[data-testid="wo-detail-btn-1"]')
        await page.waitForSelector('[data-testid="wo-operations-panel"]')
        assert.equal(await page.locator('[data-testid="wo-op-open-issue-btn"]').count(), 0)
        assert.equal(await page.locator('[data-testid="wo-op-open-batch-btn"]').count(), 0)
        assert.equal(await page.locator('[data-testid="wo-op-open-reopen-btn"]').count(), 0)
        assert.equal(await page.locator('[data-testid="wo-more-actions-btn"]').count(), 0)
        await page.click('[data-testid="wo-tab-history"]')
        await page.click('[data-testid="wo-history-tab-material_issues"]')
        await page.waitForSelector('[data-testid^="wo-issue-card-"]')
        assert.equal(await page.locator('[data-testid^="wo-issue-ledger-link-"]').count(), 0)
        const viewerIssueText = await page.textContent('[data-testid^="wo-issue-card-"]')
        assert.match(viewerIssueText, /Posting Ledger:\s*#\d+/)
        await page.click('[aria-label="Tutup detail Work Order"]')

        // Warehouse officer (issueOnlyWithLookup): Primary action is Keluarkan Bahan, no other actions
        currentPersona = 'issueOnlyWithLookup'
        await page.evaluate((u) => window.setSmokeUser(u), users.issueOnlyWithLookup)
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-detail-btn-2"]')
        await page.click('[data-testid="wo-detail-btn-2"]')
        await page.waitForSelector('[data-testid="wo-op-open-issue-btn"]')
        assert.equal(await page.locator('[data-testid="wo-op-open-batch-btn"]').count(), 0)
        assert.equal(await page.locator('[data-testid="wo-op-open-close-btn"]').count(), 0)
        assert.equal(await page.locator('[data-testid="wo-more-actions-btn"]').count(), 0)
        await page.click('[aria-label="Tutup detail Work Order"]')

        // Production operator (batchOnly): Primary action is Catat Batch Produksi
        currentPersona = 'batchOnly'
        await page.evaluate((u) => window.setSmokeUser(u), users.batchOnly)
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-detail-btn-2"]')
        await page.click('[data-testid="wo-detail-btn-2"]')
        await page.waitForSelector('[data-testid="wo-op-open-batch-btn"]')
        assert.equal(await page.locator('[data-testid="wo-op-open-issue-btn"]').count(), 0)
        assert.equal(await page.locator('[data-testid="wo-op-open-close-btn"]').count(), 0)
        assert.equal(await page.locator('[data-testid="wo-more-actions-btn"]').count(), 0)
        await page.click('[aria-label="Tutup detail Work Order"]')

        // QC officer (qcOnly): Primary action is Inspeksi QC -> navigates to Produksi & QC tab
        currentPersona = 'qcOnly'
        await page.evaluate((u) => window.setSmokeUser(u), users.qcOnly)
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-detail-btn-2"]')
        await page.click('[data-testid="wo-detail-btn-2"]')
        await page.waitForSelector('[data-testid="wo-op-go-qc-btn"]')
        assert.equal(await page.locator('[data-testid="wo-op-open-issue-btn"]').count(), 0)
        assert.equal(await page.locator('[data-testid="wo-op-open-batch-btn"]').count(), 0)
        await page.click('[data-testid="wo-op-go-qc-btn"]')
        await page.waitForSelector('[data-testid="wo-panel-production"]')
        await page.click('[aria-label="Tutup detail Work Order"]')

        // Single-company authorized operator opens posting detail from WO #1 (Company 1)
        currentPersona = 'issueOnlyWithLookup'
        await page.evaluate((u) => window.setSmokeUser(u), users.issueOnlyWithLookup)
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-detail-btn-1"]')
        const postingDetailsBeforeC1 = mockState.recordedRequests.stockPostingDetails.length
        await page.click('[data-testid="wo-detail-btn-1"]')
        await page.waitForSelector('[data-testid="wo-operations-panel"]')
        await page.click('[data-testid="wo-tab-history"]')
        await page.click('[data-testid="wo-history-tab-material_issues"]')
        await page.waitForSelector('[data-testid^="wo-issue-ledger-link-"]')
        const c1LinkText = await page.textContent('[data-testid^="wo-issue-ledger-link-"]')
        const c1PostingId = Number(c1LinkText.match(/#(\d+)/)[1])
        await page.click('[data-testid^="wo-issue-ledger-link-"]')
        await page.waitForURL((u) => u.pathname === '/inventory/stock')
        await page.waitForFunction((pid) => document.body.textContent?.includes(`Detail Posting Mutasi #${pid}`), c1PostingId)
        const c1NavUrl = new URL(page.url())
        const c1DetailReqs = mockState.recordedRequests.stockPostingDetails.slice(postingDetailsBeforeC1)
        assert.equal(c1NavUrl.searchParams.get('company_id'), '1')
        assert.equal(c1NavUrl.searchParams.get('tab'), 'history')
        assert.equal(c1NavUrl.searchParams.get('source_type'), 'manufacturing_work_order_material_issue')
        assert.equal(c1NavUrl.searchParams.get('posting_id'), String(c1PostingId))
        assert.equal(c1DetailReqs.some((r) => r.companyId === 1 && r.postingId === c1PostingId && r.status === 200), true)
        evidence.singleCompanyOperatorLedger = {
            url: c1NavUrl.pathname + c1NavUrl.search,
            detailRequests: c1DetailReqs,
        }
        evidence.roleChecks = {
            viewer: { actionsVisible: 0, ledgerLinks: 0 },
            warehouse: { primary: 'wo-op-open-issue-btn', moreActions: 0 },
            productionOperator: { primary: 'wo-op-open-batch-btn', moreActions: 0 },
            qcOfficer: { primary: 'wo-op-go-qc-btn', navigatedToProductionTab: true },
        }
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))

        // Lookup 403 blocks location-dependent submit (material_issue -> 0 POST), but non-location action (reopen on WO #1) STILL works!
        currentPersona = 'issueOnlyNoLookup'
        mockState.setDenyLocationsLookup(true)
        await page.evaluate((u) => window.setSmokeUser(u), users.issueOnlyNoLookup)
        await page.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await page.waitForSelector('[data-testid="wo-detail-btn-2"]')
        await page.click('[data-testid="wo-detail-btn-2"]')
        await page.waitForSelector('[data-testid="wo-op-location-lookup-error"]')
        await clickWoAction(page, 'wo-op-open-issue-btn')
        await page.waitForSelector('[data-testid="wo-op-form-location-blocked"]')
        assert.equal(await page.isDisabled('[data-testid="wo-op-submit-btn"]'), true)
        await page.click('[aria-label="Tutup form aksi produksi"]')
        await page.click('[aria-label="Tutup detail Work Order"]')

        await page.click('[data-testid="wo-detail-btn-1"]')
        await page.waitForSelector('[data-testid="wo-op-open-reopen-btn"]')
        await clickWoAction(page, 'wo-op-open-reopen-btn')
        await page.fill('[data-testid="wo-reopen-reason"]', 'Reopen tetap berjalan meski lookup lokasi 403')
        await page.click('[data-testid="wo-op-submit-btn"]')
        await page.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(page)
        await page.waitForFunction(() => document.querySelector('[data-testid="wo-detail-status"]')?.textContent?.trim() === 'Dirilis')
        mockState.setDenyLocationsLookup(false)
        await context.close()

        // =========================================================================
        // 2. MOBILE (390x844)
        // =========================================================================
        currentPersona = 'fullOperator'
        const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } })
        const mPage = await mobileCtx.newPage()
        mPage.on('pageerror', (e) => errors.push(`mobile pageerror: ${e.message}`))

        await mPage.goto(`${baseUrl}/__smoke.html`)
        await mPage.waitForFunction(() => typeof window.setSmokeUser === 'function')
        await mPage.evaluate((u) => window.setSmokeUser(u), users.fullOperator)
        await mPage.evaluate(() => window.navigateTo('/inventory/work-orders'))
        await mPage.waitForSelector('[data-testid="wo-detail-btn-3"]')
        await mPage.click('[data-testid="wo-detail-btn-3"]')
        await mPage.waitForSelector('[data-testid="wo-operations-panel"]')

        // Verify mobile above-the-fold status, progress, primary action & ZERO horizontal overflow in Bahan tab
        const mobileFold = await measureAboveFoldAndOverflow(mPage)
        const mobileMaterialsOverflow = await assertMaterialsNoHorizontalScroll(mPage)
        await mPage.click('[data-testid="wo-tab-summary"]')
        evidence.mobileDetailLayout = { fold: mobileFold, materialsOverflow: mobileMaterialsOverflow }

        // Mobile QuotaExceededError -> 0 POST
        await mPage.evaluate(() => {
            window.__origSetItem = Storage.prototype.setItem
            Storage.prototype.setItem = function (k, v) {
                if (String(k).startsWith('inventory.manufacturing.pendingOperation.v1')) {
                    throw new DOMException('QuotaExceededError', 'QuotaExceededError')
                }
                return window.__origSetItem.call(this, k, v)
            }
        })
        const mPostsBefore = mockState.recordedRequests.materialIssues.length
        await clickWoAction(mPage, 'wo-op-open-issue-btn')
        await mPage.fill('[data-testid="wo-issue-line-qty-0"]', '1')
        await mPage.fill('[data-testid="wo-issue-line-qty-1"]', '1')
        await mPage.click('[data-testid="wo-op-submit-btn"]')
        await mPage.waitForSelector('[data-testid="wo-op-form-error"]')
        assert.equal(mockState.recordedRequests.materialIssues.length, mPostsBefore)
        await mPage.evaluate(() => { Storage.prototype.setItem = window.__origSetItem })

        // Mobile 503 after commit -> replay 200
        const mIssuesBefore = mockState.materialIssues.length
        mockState.setNextIssueOverride({ type: '503_after_commit' })
        await mPage.click('[data-testid="wo-op-submit-btn"]')
        await mPage.waitForSelector('[data-testid="wo-op-form-pending-lock"]')
        const mInitReq = structuredClone(mockState.recordedRequests.materialIssues.at(-1).payload)
        await mPage.click('[data-testid="wo-op-form-retry-pending-btn"]')
        await mPage.waitForSelector('[data-testid="wo-op-form-modal"]', { state: 'detached' })
        await dismissSwal(mPage)
        assert.deepEqual(mockState.recordedRequests.materialIssues.at(-1).payload, mInitReq)
        assert.equal(mockState.materialIssues.length, mIssuesBefore + 1)
        await mPage.click('[aria-label="Tutup detail Work Order"]')

        // Mobile P2 Cross-Company Ledger Link: Company 2 WO #4 -> posting #9501
        const mPostingDetailsBefore = mockState.recordedRequests.stockPostingDetails.length
        await mPage.selectOption('[data-testid="wo-company-select"]', '2')
        await mPage.waitForSelector('[data-testid="wo-detail-btn-4"]')
        await mPage.click('[data-testid="wo-detail-btn-4"]')
        await mPage.waitForSelector('[data-testid="wo-operations-panel"]')
        await mPage.click('[data-testid="wo-tab-history"]')
        await mPage.click('[data-testid="wo-history-tab-material_issues"]')
        await mPage.waitForSelector('[data-testid^="wo-issue-ledger-link-"]')
        await mPage.click('[data-testid^="wo-issue-ledger-link-"]')
        await mPage.waitForURL((u) => u.pathname === '/inventory/stock')
        await mPage.waitForSelector('#stock-company-select')
        await mPage.waitForFunction(() => document.body.textContent?.includes('Detail Posting Mutasi #9501') && document.body.textContent?.includes('Gudang Produksi B1'))
        const mC2Url = new URL(mPage.url())
        const mC2DetailReqs = mockState.recordedRequests.stockPostingDetails.slice(mPostingDetailsBefore)
        assert.equal(mC2Url.searchParams.get('company_id'), '2')
        assert.equal(mC2Url.searchParams.get('tab'), 'history')
        assert.equal(mC2Url.searchParams.get('source_type'), 'manufacturing_work_order_material_issue')
        assert.equal(mC2Url.searchParams.get('posting_id'), '9501')
        assert.equal(await mPage.inputValue('#stock-company-select'), '2')
        assert.equal(mC2DetailReqs.some((r) => r.companyId === 2 && r.postingId === 9501 && r.status === 200), true)
        assert.equal(mC2DetailReqs.some((r) => r.companyId === 1 && r.postingId === 9501), false)
        evidence.crossCompanyLedgerMobile = {
            url: mC2Url.pathname + mC2Url.search,
            selectedCompany: await mPage.inputValue('#stock-company-select'),
            detailRequests: mC2DetailReqs,
        }
        await mobileCtx.close()

        assert.deepEqual(errors, [])
        console.log(JSON.stringify({
            suite: 'inventorySprint9Phase5.smoke.mjs',
            mode: 'simulated_api',
            viewports: ['1440x960', '390x844'],
            passed: true,
            evidence,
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
