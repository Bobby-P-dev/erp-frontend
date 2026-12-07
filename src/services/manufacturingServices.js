import api from './api.js'
import {
    canAccessStockWorkspace,
    hasStockPermission,
    isInternalEmployee,
    listStockItems,
} from './stockInventoryServices.js'
import { listWarehouses } from './warehouseMasterServices.js'

export const MANUFACTURING_BOM_PERMISSIONS = {
    view: 'manufacturing-boms.view',
    manageDraft: 'manufacturing-boms.manage-draft',
    manageStatus: 'manufacturing-boms.manage-status',
}

export const MANUFACTURING_WO_PERMISSIONS = {
    view: 'manufacturing-work-orders.view',
    manageDraft: 'manufacturing-work-orders.manage-draft',
    manageStatus: 'manufacturing-work-orders.manage-status',
}

export const BOM_STATUSES = {
    draft: 'draft',
    active: 'active',
    retired: 'retired',
}

export const WO_STATUSES = {
    draft: 'draft',
    released: 'released',
    cancelled: 'cancelled',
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

export async function listManufacturingBoms(companyId, params = {}) {
    const query = pickAllowedParams(params, [
        'status',
        'product_stock_item_id',
        'per_page',
        'page',
    ])
    const res = await api.get(bomsPath(companyId), { params: query })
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

// --- Catalog Lookup Helpers ---

export async function listCatalogStockItems(companyId, params = {}) {
    const query = pickAllowedParams(params, ['search', 'page', 'per_page'])
    const body = await listStockItems(companyId, query)
    const catalog = normalizePaginatedResponse(
        body,
        Number(query.page ?? 1),
        Number(query.per_page ?? 25),
    )
    catalog.data = catalog.data.map((row) => ({
        ...row,
        stock_unit: row.unit,
        stock_unit_id: row.unit?.id,
    }))
    return catalog
}

export async function listCatalogWarehouses(companyId) {
    const rows = await listWarehouses(companyId)
    return Array.isArray(rows) ? rows : []
}
