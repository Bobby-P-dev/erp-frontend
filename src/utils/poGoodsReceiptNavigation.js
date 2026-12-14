import { isActiveInternalEmployee } from './purchaseOrderDestination.js'
import {
    canAssignCustomsDocument,
    canReadCustomsQueue,
    canReadPoGoodsReceipt,
    canReadQcQueue,
} from '../services/poGoodsReceiptServices.js'

export const QC_QUEUE_STAGES = [
    'pending_action',
    'receiving_held',
    'qc_pending',
    'qc_passed',
    'quarantine_held',
    'all',
]

export const EXIM_QUEUE_STATUSES = ['pending', 'assigned', 'all']

export function parsePositiveIntString(raw) {
    if (raw === null || raw === undefined || raw === '') return ''
    const str = String(raw).trim()
    if (!/^[1-9]\d*$/.test(str)) return ''
    const num = Number(str)
    if (!Number.isSafeInteger(num) || num <= 0) return ''
    return str
}

export function parsePositivePage(raw, fallback = 1) {
    const str = parsePositiveIntString(raw)
    return str ? Number(str) : fallback
}

export function parseQcQueueRouteQuery(query = {}) {
    const stageRaw = String(query?.stage || '').trim()
    const stage = QC_QUEUE_STAGES.includes(stageRaw) ? stageRaw : 'pending_action'
    const warehouseLocationId = parsePositiveIntString(query?.warehouse_location_id)
    const search = typeof query?.search === 'string' ? query.search : ''
    const page = parsePositivePage(query?.page, 1)
    const companyId = parsePositiveIntString(query?.company_id)

    return { stage, warehouseLocationId, search, page, companyId }
}

export function buildQcQueueRouteQuery(state = {}, { isSuperAdmin = false } = {}) {
    const query = {}
    const stage = QC_QUEUE_STAGES.includes(state.stage) ? state.stage : 'pending_action'
    if (stage !== 'pending_action') {
        query.stage = stage
    }
    const loc = parsePositiveIntString(state.warehouseLocationId)
    if (loc) query.warehouse_location_id = loc
    const search = typeof state.search === 'string' ? state.search.trim() : ''
    if (search) query.search = search
    const page = parsePositivePage(state.page, 1)
    if (page > 1) query.page = String(page)
    const company = parsePositiveIntString(state.companyId)
    if (isSuperAdmin && company) query.company_id = company
    return query
}

export function parseEximQueueRouteQuery(query = {}) {
    const statusRaw = String(query?.status || '').trim()
    const status = EXIM_QUEUE_STATUSES.includes(statusRaw) ? statusRaw : 'pending'
    const search = typeof query?.search === 'string' ? query.search : ''
    const page = parsePositivePage(query?.page, 1)
    const companyId = parsePositiveIntString(query?.company_id)

    return { status, search, page, companyId }
}

export function buildEximQueueRouteQuery(state = {}, { isSuperAdmin = false } = {}) {
    const query = {}
    const status = EXIM_QUEUE_STATUSES.includes(state.status) ? state.status : 'pending'
    if (status !== 'pending') {
        query.status = status
    }
    const search = typeof state.search === 'string' ? state.search.trim() : ''
    if (search) query.search = search
    const page = parsePositivePage(state.page, 1)
    if (page > 1) query.page = String(page)
    const company = parsePositiveIntString(state.companyId)
    if (isSuperAdmin && company) query.company_id = company
    return query
}

/**
 * Serializes origin queue state onto PO GR detail route query so queue context
 * survives SPA navigation AND full browser page refreshes.
 */
export function buildPoGrDetailOriginQuery(origin, state = {}) {
    const company = parsePositiveIntString(state.companyId)
    const search = typeof state.search === 'string' ? state.search.trim() : ''
    const page = parsePositivePage(state.page, 1)

    if (origin === 'qc-queue') {
        const query = { from: 'qc-queue' }
        const stage = QC_QUEUE_STAGES.includes(state.stage) ? state.stage : 'pending_action'
        query.stage = stage
        const loc = parsePositiveIntString(state.warehouseLocationId)
        if (loc) query.warehouse_location_id = loc
        if (search) query.search = search
        if (page > 1) query.page = String(page)
        if (company) query.company_id = company
        return query
    }

    if (origin === 'exim-queue') {
        const query = { from: 'exim-queue' }
        const status = EXIM_QUEUE_STATUSES.includes(state.status) ? state.status : 'pending'
        query.status = status
        if (search) query.search = search
        if (page > 1) query.page = String(page)
        if (company) query.company_id = company
        return query
    }

    if (origin === 'po') {
        const query = { from: 'po' }
        const poId = parsePositiveIntString(state.poId)
        if (poId) query.po_id = poId
        return query
    }

    return {}
}

/**
 * Checks whether the current user can open Purchase Order detail routes
 * (`user.purchasing.orders.detail`, guarded by `rfq.read` + internal employee).
 */
export function canReadPurchaseOrderDetail(authStore) {
    if (!isActiveInternalEmployee(authStore)) return false
    if (typeof authStore?.hasPermission !== 'function') return false
    return Boolean(authStore.hasPermission('rfq.read'))
}

function buildCompanyFallbackQuery(routeQuery, fallbackCompanyId, isSuperAdmin) {
    if (!isSuperAdmin) return {}
    const company = parsePositiveIntString(routeQuery?.company_id || fallbackCompanyId)
    return company ? { company_id: company } : {}
}

export function inventoryReceiptListTarget(view, companyId) {
    const company = parsePositiveIntString(companyId)
    const query = { view }
    if (company) query.company_id = company
    return { name: 'user.inventory.goods-receipts', query }
}

/**
 * Resolves permission-safe return destination for `PoGoodsReceiptDetailView`.
 * Preserves QC/Exim queue filters/search/page/company across reloads and handles
 * direct links or revoked origin permissions gracefully.
 */
export function resolvePoGrBackTarget({ routeQuery = {}, receipt = null, authStore = null, fallbackCompanyId = null } = {}) {
    if (authStore?.user?.account_type === 'supplier') {
        return { name: 'supplier.portal.dashboard' }
    }
    if (!isActiveInternalEmployee(authStore)) {
        return { name: 'login' }
    }

    const from = String(routeQuery?.from || '').trim()
    const isSuperAdmin = (authStore?.user?.roles || []).some((role) => (role?.name ?? role) === 'Super Admin')
    const canQc = canReadQcQueue(authStore)
    const canExim = canReadCustomsQueue(authStore)
    const canAssignBc = canAssignCustomsDocument(authStore)
    const canPo = canReadPurchaseOrderDetail(authStore)

    if (from === 'inventory-receipts' && canReadPoGoodsReceipt(authStore)) {
        return inventoryReceiptListTarget('po-history', isSuperAdmin ? fallbackCompanyId : null)
    }

    if ((from === 'qc-queue' || from === 'qc') && canQc) {
        const restored = parseQcQueueRouteQuery(routeQuery)
        const query = {}
        if (restored.stage !== 'pending_action') query.stage = restored.stage
        if (restored.warehouseLocationId) query.warehouse_location_id = restored.warehouseLocationId
        if (restored.search.trim()) query.search = restored.search.trim()
        if (restored.page > 1) query.page = String(restored.page)
        const company = isSuperAdmin ? (restored.companyId || parsePositiveIntString(fallbackCompanyId)) : ''
        if (company) query.company_id = company
        return { name: 'user.inventory.qc.queue', query }
    }

    if ((from === 'exim-queue' || from === 'exim') && canExim) {
        const restored = parseEximQueueRouteQuery(routeQuery)
        const query = {}
        if (restored.status !== 'pending') query.status = restored.status
        if (restored.search.trim()) query.search = restored.search.trim()
        if (restored.page > 1) query.page = String(restored.page)
        const company = isSuperAdmin ? (restored.companyId || parsePositiveIntString(fallbackCompanyId)) : ''
        if (company) query.company_id = company
        return { name: 'user.inventory.exim.customs-queue', query }
    }

    if (from === 'po' && canPo) {
        const poId = receipt?.purchase_order_id || parsePositiveIntString(routeQuery?.po_id)
        if (poId) {
            return { name: 'user.purchasing.orders.detail', params: { id: Number(poId) }, query: { tab: 'delivery' } }
        }
        return { name: 'user.purchasing.orders' }
    }

    // Direct link, refresh without allowed origin, or unauthorized `from` fallback:
    const companyQuery = buildCompanyFallbackQuery(routeQuery, fallbackCompanyId, isSuperAdmin)

    if (canPo && !canQc && !canExim) {
        if (receipt?.purchase_order_id) {
            return { name: 'user.purchasing.orders.detail', params: { id: Number(receipt.purchase_order_id) }, query: { tab: 'delivery' } }
        }
        return { name: 'user.purchasing.orders' }
    }

    if (canQc && !canAssignBc && !canPo) {
        return { name: 'user.inventory.qc.queue', query: companyQuery }
    }

    if ((canAssignBc || canExim) && !canQc && !canPo) {
        return { name: 'user.inventory.exim.customs-queue', query: companyQuery }
    }

    if (canQc && !canPo) {
        return { name: 'user.inventory.qc.queue', query: companyQuery }
    }

    if (canPo && receipt?.purchase_order_id) {
        return { name: 'user.purchasing.orders.detail', params: { id: Number(receipt.purchase_order_id) }, query: { tab: 'delivery' } }
    }

    if (canQc) {
        return { name: 'user.inventory.qc.queue', query: companyQuery }
    }

    if (canExim) {
        return { name: 'user.inventory.exim.customs-queue', query: companyQuery }
    }

    return { name: 'user.inventory' }
}
