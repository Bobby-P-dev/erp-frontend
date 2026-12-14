import api from './api.js'
import {
    canAccessStockWorkspace,
    hasStockPermission,
    isInternalEmployee,
    listStockItems,
} from './stockInventoryServices.js'
import { listWarehouses, listWarehouseLocations } from './warehouseMasterServices.js'

export const MANUFACTURING_BOM_PERMISSIONS = {
    view: 'manufacturing-boms.view',
    manageDraft: 'manufacturing-boms.manage-draft',
    manageStatus: 'manufacturing-boms.manage-status',
}

export const MANUFACTURING_WO_PERMISSIONS = {
    view: 'manufacturing-work-orders.view',
    manageDraft: 'manufacturing-work-orders.manage-draft',
    manageStatus: 'manufacturing-work-orders.manage-status',
    issueMaterials: 'manufacturing-work-orders.issue-materials',
    postProductionBatches: 'manufacturing-work-orders.post-production-batches',
    returnMaterials: 'manufacturing-work-orders.return-materials',
    inspectProduction: 'manufacturing-work-orders.inspect-production',
    putawayProduction: 'manufacturing-work-orders.putaway-production',
    reverseProduction: 'manufacturing-work-orders.reverse-production',
    manageClosure: 'manufacturing-work-orders.manage-closure',
}

export const BOM_STATUSES = {
    draft: 'draft',
    active: 'active',
    retired: 'retired',
}

export const WO_STATUSES = {
    draft: 'draft',
    released: 'released',
    closed: 'closed',
    cancelled: 'cancelled',
}

export const PRODUCTION_REVERSAL_SOURCE_TYPES = {
    materialIssue: 'material_issue',
    productionBatch: 'production_batch',
    materialReturn: 'material_return',
    qcResult: 'qc_result',
    putaway: 'putaway',
}

export function canViewManufacturingBoms(authStore) {
    return hasStockPermission(authStore, MANUFACTURING_BOM_PERMISSIONS.view)
}

export function canManageManufacturingBomDraft(authStore) {
    return canViewManufacturingBoms(authStore)
        && hasStockPermission(authStore, MANUFACTURING_BOM_PERMISSIONS.manageDraft)
}

export function canManageManufacturingBomStatus(authStore) {
    return canViewManufacturingBoms(authStore)
        && hasStockPermission(authStore, MANUFACTURING_BOM_PERMISSIONS.manageStatus)
}

export function canViewManufacturingWorkOrders(authStore) {
    return hasStockPermission(authStore, MANUFACTURING_WO_PERMISSIONS.view)
}

export function canManageManufacturingWorkOrderDraft(authStore) {
    return canViewManufacturingWorkOrders(authStore)
        && hasStockPermission(authStore, MANUFACTURING_WO_PERMISSIONS.manageDraft)
}

export function canManageManufacturingWorkOrderStatus(authStore) {
    return canViewManufacturingWorkOrders(authStore)
        && hasStockPermission(authStore, MANUFACTURING_WO_PERMISSIONS.manageStatus)
}

export function canLookupInventoryCatalog(authStore) {
    return canAccessStockWorkspace(authStore)
}

export function isSuperAdminInternalEmployee(authStore) {
    if (!isInternalEmployee(authStore)) return false
    const roles = authStore?.user?.roles || []
    return roles.some((role) => (role?.name ?? role) === 'Super Admin')
}

const bomsPath = (companyId) => `/api/v1/inventory/companies/${companyId}/boms`
const workOrdersPath = (companyId) => `/api/v1/inventory/companies/${companyId}/work-orders`

function pickAllowedParams(params = {}, allowedKeys = []) {
    const cleaned = {}
    for (const key of allowedKeys) {
        const value = params[key]
        if (value !== null && value !== undefined && String(value).trim() !== '') {
            cleaned[key] = value
        }
    }
    return cleaned
}

export function normalizePaginatedResponse(body, fallbackPage = 1, fallbackPerPage = 25) {
    const data = Array.isArray(body?.data) ? body.data : []
    const rawMeta = body?.meta && typeof body.meta === 'object' ? body.meta : {}
    const total = Number(rawMeta.total ?? data.length)
    const perPage = Number(rawMeta.per_page ?? fallbackPerPage)
    const currentPage = Number(rawMeta.current_page ?? fallbackPage)
    const lastPage = Number(rawMeta.last_page ?? Math.max(1, Math.ceil(total / Math.max(1, perPage))))
    const from = rawMeta.from ?? (total === 0 ? 0 : (currentPage - 1) * perPage + 1)
    const to = rawMeta.to ?? (total === 0 ? 0 : Math.min(currentPage * perPage, total))

    return {
        data,
        meta: {
            current_page: currentPage,
            last_page: lastPage,
            per_page: perPage,
            total,
            from,
            to,
        },
        links: body?.links && typeof body.links === 'object' ? body.links : {},
    }
}

// --- BOM Endpoints ---

export async function listManufacturingBoms(companyId, params = {}, config = {}) {
    const query = pickAllowedParams(params, [
        'status',
        'product_stock_item_id',
        'per_page',
        'page',
    ])
    const requestConfig = { params: query }
    if (config?.signal) {
        requestConfig.signal = config.signal
    }
    const res = await api.get(bomsPath(companyId), requestConfig)
    return normalizePaginatedResponse(
        res.data,
        Number(query.page ?? 1),
        Number(query.per_page ?? 25),
    )
}

export async function getManufacturingBom(companyId, bomId) {
    const res = await api.get(`${bomsPath(companyId)}/${bomId}`)
    return res.data?.data ?? res.data
}

export async function createManufacturingBom(companyId, payload) {
    const res = await api.post(bomsPath(companyId), payload)
    return {
        status: res.status,
        data: res.data?.data ?? res.data,
    }
}

export async function updateManufacturingBom(companyId, bomId, payload) {
    const res = await api.patch(`${bomsPath(companyId)}/${bomId}`, payload)
    return res.data?.data ?? res.data
}

export async function activateManufacturingBom(companyId, bomId, payload) {
    const res = await api.post(`${bomsPath(companyId)}/${bomId}/activate`, payload)
    return res.data?.data ?? res.data
}

export async function retireManufacturingBom(companyId, bomId, payload) {
    const res = await api.post(`${bomsPath(companyId)}/${bomId}/retire`, payload)
    return res.data?.data ?? res.data
}

// --- Work Order Endpoints ---

export async function listManufacturingWorkOrders(companyId, params = {}) {
    const query = pickAllowedParams(params, [
        'status',
        'warehouse_id',
        'product_stock_item_id',
        'per_page',
        'page',
    ])
    const res = await api.get(workOrdersPath(companyId), { params: query })
    return normalizePaginatedResponse(
        res.data,
        Number(query.page ?? 1),
        Number(query.per_page ?? 25),
    )
}

export async function getManufacturingWorkOrder(companyId, workOrderId) {
    const res = await api.get(`${workOrdersPath(companyId)}/${workOrderId}`)
    return res.data?.data ?? res.data
}

export async function createManufacturingWorkOrder(companyId, payload) {
    const res = await api.post(workOrdersPath(companyId), payload)
    return {
        status: res.status,
        data: res.data?.data ?? res.data,
    }
}

export async function updateManufacturingWorkOrder(companyId, workOrderId, payload) {
    const res = await api.patch(`${workOrdersPath(companyId)}/${workOrderId}`, payload)
    return res.data?.data ?? res.data
}

export async function releaseManufacturingWorkOrder(companyId, workOrderId, payload) {
    const res = await api.post(`${workOrdersPath(companyId)}/${workOrderId}/release`, payload)
    return res.data?.data ?? res.data
}

export async function cancelManufacturingWorkOrder(companyId, workOrderId, payload) {
    const res = await api.post(`${workOrdersPath(companyId)}/${workOrderId}/cancel`, payload)
    return res.data?.data ?? res.data
}

// --- Work Order Operational Production Endpoints (Sprint 9 Fase 2-4) ---

const workOrderOpPath = (companyId, workOrderId, suffix) =>
    `${workOrdersPath(companyId)}/${workOrderId}/${suffix}`

export async function listWorkOrderMaterialIssues(companyId, workOrderId, params = {}) {
    const query = pickAllowedParams(params, ['page', 'per_page'])
    const res = await api.get(workOrderOpPath(companyId, workOrderId, 'material-issues'), { params: query })
    return normalizePaginatedResponse(res.data, Number(query.page ?? 1), Number(query.per_page ?? 25))
}

export async function createWorkOrderMaterialIssue(companyId, workOrderId, payload) {
    const res = await api.post(workOrderOpPath(companyId, workOrderId, 'material-issues'), payload)
    return { status: res.status, data: res.data?.data ?? res.data }
}

export async function listWorkOrderProductionBatches(companyId, workOrderId, params = {}) {
    const query = pickAllowedParams(params, ['page', 'per_page'])
    const res = await api.get(workOrderOpPath(companyId, workOrderId, 'production-batches'), { params: query })
    return normalizePaginatedResponse(res.data, Number(query.page ?? 1), Number(query.per_page ?? 25))
}

export async function createWorkOrderProductionBatch(companyId, workOrderId, payload) {
    const res = await api.post(workOrderOpPath(companyId, workOrderId, 'production-batches'), payload)
    return { status: res.status, data: res.data?.data ?? res.data }
}

export async function listWorkOrderMaterialReturns(companyId, workOrderId, params = {}) {
    const query = pickAllowedParams(params, ['page', 'per_page'])
    const res = await api.get(workOrderOpPath(companyId, workOrderId, 'material-returns'), { params: query })
    return normalizePaginatedResponse(res.data, Number(query.page ?? 1), Number(query.per_page ?? 25))
}

export async function createWorkOrderMaterialReturn(companyId, workOrderId, payload) {
    const res = await api.post(workOrderOpPath(companyId, workOrderId, 'material-returns'), payload)
    return { status: res.status, data: res.data?.data ?? res.data }
}

export async function listProductionBatchQcResults(companyId, workOrderId, batchId, params = {}) {
    const query = pickAllowedParams(params, ['page', 'per_page'])
    const res = await api.get(
        workOrderOpPath(companyId, workOrderId, `production-batches/${batchId}/qc-results`),
        { params: query },
    )
    return normalizePaginatedResponse(res.data, Number(query.page ?? 1), Number(query.per_page ?? 25))
}

export async function createProductionBatchQcResult(companyId, workOrderId, batchId, payload) {
    const res = await api.post(
        workOrderOpPath(companyId, workOrderId, `production-batches/${batchId}/qc-results`),
        payload,
    )
    return { status: res.status, data: res.data?.data ?? res.data }
}

export async function listProductionBatchPutaways(companyId, workOrderId, batchId, params = {}) {
    const query = pickAllowedParams(params, ['page', 'per_page'])
    const res = await api.get(
        workOrderOpPath(companyId, workOrderId, `production-batches/${batchId}/putaways`),
        { params: query },
    )
    return normalizePaginatedResponse(res.data, Number(query.page ?? 1), Number(query.per_page ?? 25))
}

export async function createProductionBatchPutaway(companyId, workOrderId, batchId, payload) {
    const res = await api.post(
        workOrderOpPath(companyId, workOrderId, `production-batches/${batchId}/putaways`),
        payload,
    )
    return { status: res.status, data: res.data?.data ?? res.data }
}

export async function listWorkOrderProductionReversals(companyId, workOrderId, params = {}) {
    const query = pickAllowedParams(params, ['page', 'per_page'])
    const res = await api.get(workOrderOpPath(companyId, workOrderId, 'production-reversals'), { params: query })
    return normalizePaginatedResponse(res.data, Number(query.page ?? 1), Number(query.per_page ?? 25))
}

export async function createWorkOrderProductionReversal(companyId, workOrderId, payload) {
    const res = await api.post(workOrderOpPath(companyId, workOrderId, 'production-reversals'), payload)
    return { status: res.status, data: res.data?.data ?? res.data }
}

export async function closeManufacturingWorkOrder(companyId, workOrderId, payload) {
    const res = await api.post(workOrderOpPath(companyId, workOrderId, 'close'), payload)
    return { status: res.status, data: res.data?.data ?? res.data }
}

export async function reopenManufacturingWorkOrder(companyId, workOrderId, payload) {
    const res = await api.post(workOrderOpPath(companyId, workOrderId, 'reopen'), payload)
    return { status: res.status, data: res.data?.data ?? res.data }
}

export async function listWorkOrderClosureEvents(companyId, workOrderId, params = {}) {
    const query = pickAllowedParams(params, ['page', 'per_page'])
    const res = await api.get(workOrderOpPath(companyId, workOrderId, 'closure-events'), { params: query })
    return normalizePaginatedResponse(res.data, Number(query.page ?? 1), Number(query.per_page ?? 25))
}

// --- Catalog Lookup Helpers ---

export const BOM_PRODUCT_ITEM_TYPE = 'Finished Goods'

export async function listCatalogStockItems(companyId, params = {}, config = {}) {
    const query = pickAllowedParams(params, ['search', 'item_type', 'page', 'per_page'])
    const body = await listStockItems(companyId, query, config)
    const catalog = normalizePaginatedResponse(
        body,
        Number(query.page ?? 1),
        Number(query.per_page ?? 25),
    )
    catalog.data = catalog.data.map((row) => ({
        ...row,
        stock_unit: row.unit ?? row.stock_unit,
        stock_unit_id: row.unit?.id ?? row.stock_unit_id,
    }))
    return catalog
}

export async function listCatalogWarehouses(companyId) {
    const rows = await listWarehouses(companyId)
    return Array.isArray(rows) ? rows : []
}

export async function listCatalogWarehouseLocations(companyId, warehouseId) {
    const rows = await listWarehouseLocations(companyId, warehouseId)
    return Array.isArray(rows) ? rows : []
}
