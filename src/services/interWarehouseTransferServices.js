import api from './api.js'
import { isInternalEmployee, hasStockPermission } from './stockInventoryServices.js'

export const INTER_WAREHOUSE_TRANSFER_PERMISSIONS = {
    read: 'inter-warehouse-transfers.read',
    dispatch: 'inter-warehouse-transfers.dispatch',
    receive: 'inter-warehouse-transfers.receive',
    reverse: 'inter-warehouse-transfers.reverse',
}

export const IWT_STATUSES = {
    draft: 'draft',
    inTransit: 'in_transit',
    partiallyReceived: 'partially_received',
    completed: 'completed',
    reversed: 'reversed',
    cancelled: 'cancelled',
}

export const IWR_STATUSES = {
    posted: 'posted',
    reversed: 'reversed',
}

export function canReadInterWarehouseTransfers(authStore) {
    if (!isInternalEmployee(authStore)) return false
    return Object.values(INTER_WAREHOUSE_TRANSFER_PERMISSIONS).some((permission) =>
        hasStockPermission(authStore, permission)
    )
}

export function canDispatchInterWarehouseTransfers(authStore) {
    return hasStockPermission(authStore, INTER_WAREHOUSE_TRANSFER_PERMISSIONS.dispatch)
}

export function canReceiveInterWarehouseTransfers(authStore) {
    return hasStockPermission(authStore, INTER_WAREHOUSE_TRANSFER_PERMISSIONS.receive)
}

export function canReverseInterWarehouseTransfers(authStore) {
    return hasStockPermission(authStore, INTER_WAREHOUSE_TRANSFER_PERMISSIONS.reverse)
}

const basePath = (companyId) => `/api/v1/inventory/companies/${companyId}/inter-warehouse-transfers`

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

function normalizePaginatedResponse(body, fallbackPage = 1, fallbackPerPage = 25) {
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

export async function listInterWarehouseTransfers(companyId, params = {}) {
    const query = pickAllowedParams(params, [
        'status',
        'source_warehouse_id',
        'destination_warehouse_id',
        'client_request_id',
        'per_page',
        'page',
    ])
    const res = await api.get(basePath(companyId), { params: query })
    return normalizePaginatedResponse(res.data, Number(query.page || 1), Number(query.per_page || 25))
}

export async function getInterWarehouseTransfer(companyId, transferId) {
    const res = await api.get(`${basePath(companyId)}/${transferId}`)
    return res.data?.data ?? res.data
}

export async function createInterWarehouseTransfer(companyId, payload) {
    const res = await api.post(basePath(companyId), payload)
    return res.data?.data ?? res.data
}

export async function updateInterWarehouseTransfer(companyId, transferId, payload) {
    const res = await api.patch(`${basePath(companyId)}/${transferId}`, payload)
    return res.data?.data ?? res.data
}

export async function dispatchInterWarehouseTransfer(companyId, transferId, payload) {
    const res = await api.post(`${basePath(companyId)}/${transferId}/dispatch`, payload)
    return res.data?.data ?? res.data
}

export async function listInterWarehouseReceipts(companyId, transferId, params = {}) {
    const query = pickAllowedParams(params, ['client_request_id', 'per_page', 'page'])
    const res = await api.get(`${basePath(companyId)}/${transferId}/receipts`, { params: query })
    return normalizePaginatedResponse(res.data, Number(query.page || 1), Number(query.per_page || 25))
}

export async function getInterWarehouseReceipt(companyId, transferId, receiptId) {
    const res = await api.get(`${basePath(companyId)}/${transferId}/receipts/${receiptId}`)
    return res.data?.data ?? res.data
}

export async function createInterWarehouseReceipt(companyId, transferId, payload) {
    const res = await api.post(`${basePath(companyId)}/${transferId}/receipts`, payload)
    return res.data?.data ?? res.data
}

export async function reverseInterWarehouseReceipt(companyId, transferId, receiptId, payload) {
    const res = await api.post(`${basePath(companyId)}/${transferId}/receipts/${receiptId}/reverse`, payload)
    return res.data?.data ?? res.data
}

export async function reverseInterWarehouseDispatch(companyId, transferId, payload) {
    const res = await api.post(`${basePath(companyId)}/${transferId}/reverse-dispatch`, payload)
    return res.data?.data ?? res.data
}
