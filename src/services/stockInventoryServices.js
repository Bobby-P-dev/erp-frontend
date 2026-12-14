import api from './api.js'
import { warehouseMasterPermissions } from './warehouseMasterServices.js'

export const STOCK_PERMISSIONS = {
    openingBalanceRead: 'stock-opening-balances.read',
    openingBalanceManage: 'stock-opening-balances.manage',
    openingBalancePost: 'stock-opening-balances.post',
    transferRead: 'stock-transfers.read',
    transferPost: 'stock-transfers.post',
    reversalRead: 'stock-reversals.read',
    reversalPost: 'stock-reversals.post',
    interWarehouseRead: 'inter-warehouse-transfers.read',
    interWarehouseDispatch: 'inter-warehouse-transfers.dispatch',
    interWarehouseReceive: 'inter-warehouse-transfers.receive',
    interWarehouseReverse: 'inter-warehouse-transfers.reverse',
}

export function isInternalEmployee(authStore) {
    return authStore?.user?.account_type === 'employee'
}

export function hasStockPermission(authStore, permission) {
    if (!isInternalEmployee(authStore)) return false
    if (typeof authStore?.hasStrictPermission === 'function') {
        return authStore.hasStrictPermission(permission)
    }
    return false
}

export function canAccessStockWorkspace(authStore) {
    if (!isInternalEmployee(authStore)) return false
    return warehouseMasterPermissions.some((permission) => hasStockPermission(authStore, permission))
}

export function canEnterStockWorkspaceRoute(authStore) {
    if (canAccessStockWorkspace(authStore)) return true
    if (!isInternalEmployee(authStore)) return false
    return [
        STOCK_PERMISSIONS.interWarehouseRead,
        STOCK_PERMISSIONS.interWarehouseDispatch,
        STOCK_PERMISSIONS.interWarehouseReceive,
        STOCK_PERMISSIONS.interWarehouseReverse,
    ].some((permission) => hasStockPermission(authStore, permission))
}

export function extractApiError(error, fallback = 'Terjadi kesalahan saat memproses permintaan.') {
    const status = error?.response?.status ?? null
    const data = error?.response?.data && typeof error.response.data === 'object' ? error.response.data : {}
    const errors = data?.errors && typeof data.errors === 'object' ? data.errors : {}
    const firstFieldError = Object.values(errors)[0]?.[0]
    const message = firstFieldError || data?.message || (status ? fallback : 'Koneksi terputus atau timeout. Periksa jaringan Anda.')

    return {
        status,
        message,
        errors,
        isNetworkError: !error?.response,
        isServerError: typeof status === 'number' && status >= 500,
    }
}

export const STOCK_TRANSFER_SNAPSHOT_PREFIX = 'inventory.stockTransfer.pending.v1'

export function isUnknownTransferOutcome(parsedError) {
    return Boolean(
        parsedError?.isNetworkError
        || (typeof parsedError?.status === 'number' && parsedError.status >= 500)
    )
}

export function getPendingTransferStorageKey(userId, companyId) {
    const normalizedUserId = Number(userId)
    const normalizedCompanyId = Number(companyId)
    if (!Number.isInteger(normalizedUserId) || normalizedUserId <= 0) return null
    if (!Number.isInteger(normalizedCompanyId) || normalizedCompanyId <= 0) return null
    return `${STOCK_TRANSFER_SNAPSHOT_PREFIX}:u${normalizedUserId}:c${normalizedCompanyId}`
}

export function buildTransferSnapshot(companyId, payload) {
    return {
        companyId: Number(companyId),
        payload: {
            client_request_id: String(payload?.client_request_id ?? '').trim(),
            warehouse_id: Number(payload?.warehouse_id),
            source_location_id: Number(payload?.source_location_id),
            destination_location_id: Number(payload?.destination_location_id),
            lines: Array.isArray(payload?.lines)
                ? payload.lines.map((line) => ({
                    item_id: Number(line?.item_id),
                    unit_id: Number(line?.unit_id),
                    quantity: String(line?.quantity ?? ''),
                }))
                : [],
        },
    }
}

export function isValidTransferSnapshot(snapshot, expectedCompanyId) {
    if (!snapshot || typeof snapshot !== 'object') return false
    if (Number(snapshot.companyId) !== Number(expectedCompanyId)) return false

    const payload = snapshot.payload
    if (!payload || typeof payload !== 'object') return false
    if (typeof payload.client_request_id !== 'string' || payload.client_request_id.trim() === '') return false
    if (!Number.isInteger(Number(payload.warehouse_id)) || Number(payload.warehouse_id) <= 0) return false
    if (!Number.isInteger(Number(payload.source_location_id)) || Number(payload.source_location_id) <= 0) return false
    if (!Number.isInteger(Number(payload.destination_location_id)) || Number(payload.destination_location_id) <= 0) return false
    if (!Array.isArray(payload.lines) || payload.lines.length === 0) return false

    return payload.lines.every((line) =>
        line
        && Number.isInteger(Number(line.item_id)) && Number(line.item_id) > 0
        && Number.isInteger(Number(line.unit_id)) && Number(line.unit_id) > 0
        && typeof line.quantity === 'string' && line.quantity.trim() !== ''
    )
}

function resolveSessionStorage(storage) {
    if (storage !== undefined) return storage
    try {
        return globalThis?.sessionStorage ?? null
    } catch {
        return null
    }
}

export function savePendingTransferSnapshot(userId, companyId, payload, storage) {
    const key = getPendingTransferStorageKey(userId, companyId)
    if (!key) {
        return { ok: false, snapshot: null, error: 'Identitas pengguna atau perusahaan tidak valid.' }
    }

    const store = resolveSessionStorage(storage)
    if (!store || typeof store.setItem !== 'function') {
        return { ok: false, snapshot: null, error: 'sessionStorage tidak tersedia di browser ini.' }
    }

    const snapshot = buildTransferSnapshot(companyId, payload)
    if (!isValidTransferSnapshot(snapshot, companyId)) {
        return { ok: false, snapshot: null, error: 'Payload snapshot transfer tidak valid.' }
    }

    try {
        const serialized = JSON.stringify(snapshot)
        store.setItem(key, serialized)
        if (typeof store.getItem === 'function' && store.getItem(key) !== serialized) {
            return { ok: false, snapshot: null, error: 'Snapshot tidak terbaca kembali dari sessionStorage.' }
        }
        return { ok: true, snapshot, error: '' }
    } catch (error) {
        return {
            ok: false,
            snapshot: null,
            error: error?.message || 'Gagal menulis snapshot ke sessionStorage.',
        }
    }
}

export function loadPendingTransferSnapshot(userId, companyId, storage) {
    const key = getPendingTransferStorageKey(userId, companyId)
    if (!key) return null

    const store = resolveSessionStorage(storage)
    if (!store || typeof store.getItem !== 'function') return null

    try {
        const raw = store.getItem(key)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        if (!isValidTransferSnapshot(parsed, companyId)) return null
        return buildTransferSnapshot(parsed.companyId, parsed.payload)
    } catch {
        return null
    }
}

export function clearPendingTransferSnapshot(userId, companyId, optionsOrStorage, maybeStorage) {
    const key = getPendingTransferStorageKey(userId, companyId)
    if (!key) return false

    let expectedClientRequestId = null
    let storageArg = optionsOrStorage

    if (
        optionsOrStorage
        && typeof optionsOrStorage === 'object'
        && typeof optionsOrStorage.removeItem !== 'function'
        && typeof optionsOrStorage.getItem !== 'function'
    ) {
        expectedClientRequestId = optionsOrStorage.expectedClientRequestId ?? null
        storageArg = optionsOrStorage.storage ?? maybeStorage
    }

    const store = resolveSessionStorage(storageArg)
    if (!store || typeof store.removeItem !== 'function') return false

    if (expectedClientRequestId !== null && expectedClientRequestId !== undefined) {
        const expectedUuid = String(expectedClientRequestId).trim()
        if (!expectedUuid) return false

        const existing = loadPendingTransferSnapshot(userId, companyId, store)
        if (!existing || existing.payload.client_request_id !== expectedUuid) {
            return false
        }
    }

    try {
        store.removeItem(key)
        return true
    } catch {
        return false
    }
}

export function getSourceBalancePairKey(locationId, itemId) {
    const normalizedLocationId = Number(locationId)
    const normalizedItemId = Number(itemId)
    if (!Number.isInteger(normalizedLocationId) || normalizedLocationId <= 0) return null
    if (!Number.isInteger(normalizedItemId) || normalizedItemId <= 0) return null
    return `${normalizedLocationId}:${normalizedItemId}`
}

export function parseSingleSourceBalanceResponse(response, { locationId, itemId }) {
    if (!response || !Array.isArray(response.data)) {
        return null
    }

    const targetLocationId = Number(locationId)
    const targetItemId = Number(itemId)
    const matched = response.data.find((row) => {
        const rowItemId = Number(row?.item?.id)
        const rowLocationId = row?.location?.id !== undefined ? Number(row.location.id) : targetLocationId
        return rowItemId === targetItemId && rowLocationId === targetLocationId
    })

    if (!matched) {
        if (response.data.length === 0) {
            return {
                hasRow: false,
                quantity: '0',
                unit: '',
            }
        }
        return null
    }

    if (matched.quantity === null || matched.quantity === undefined || String(matched.quantity).trim() === '') {
        return null
    }

    return {
        hasRow: true,
        quantity: String(matched.quantity),
        unit: matched.unit?.code || matched.unit?.name || '',
    }
}

const companyPath = (companyId) => `/api/v1/inventory/companies/${companyId}`

const cleanParams = (params = {}) => {
    const cleaned = {}
    for (const [key, value] of Object.entries(params)) {
        if (value !== null && value !== undefined && value !== '') {
            cleaned[key] = value
        }
    }
    return cleaned
}

// --- Read APIs (Phase 6) ---

export async function listStockBalances(companyId, params = {}) {
    const { data } = await api.get(`${companyPath(companyId)}/stock-balances`, {
        params: cleanParams(params),
    })
    return data
}

export async function listStockPostings(companyId, params = {}) {
    const { data } = await api.get(`${companyPath(companyId)}/stock-postings`, {
        params: cleanParams(params),
    })
    return data
}

export async function getStockPosting(companyId, postingId) {
    const { data } = await api.get(`${companyPath(companyId)}/stock-postings/${postingId}`)
    return data.data
}

export async function listStockItems(companyId, params = {}, config = {}) {
    const { data } = await api.get(`${companyPath(companyId)}/stock-items`, {
        ...config,
        params: cleanParams(params),
    })
    return data
}

export async function registerStockItem(companyId, itemId, payload) {
    const response = await api.put(`${companyPath(companyId)}/stock-items/${itemId}`, {
        stock_unit_id: payload.stock_unit_id,
        allows_fraction: Boolean(payload.allows_fraction),
    })
    return {
        status: response.status,
        data: response.data?.data ?? response.data,
    }
}

// --- Opening Balances (Phase 3) ---

export async function listStockOpeningBalances(companyId, params = {}) {
    const { data } = await api.get(`${companyPath(companyId)}/stock-opening-balances`, {
        params: cleanParams(params),
    })
    return data
}

export async function getStockOpeningBalance(companyId, openingBalanceId) {
    const { data } = await api.get(`${companyPath(companyId)}/stock-opening-balances/${openingBalanceId}`)
    return data.data
}

export async function createStockOpeningBalance(companyId, payload) {
    const { data } = await api.post(`${companyPath(companyId)}/stock-opening-balances`, payload)
    return data.data
}

export async function updateStockOpeningBalance(companyId, openingBalanceId, payload) {
    const { data } = await api.patch(`${companyPath(companyId)}/stock-opening-balances/${openingBalanceId}`, payload)
    return data.data
}

export async function postStockOpeningBalance(companyId, openingBalanceId, version) {
    const { data } = await api.post(`${companyPath(companyId)}/stock-opening-balances/${openingBalanceId}/post`, {
        version,
    })
    return data.data
}

// --- Transfers (Phase 4) ---

export async function listStockTransfers(companyId, params = {}) {
    const { data } = await api.get(`${companyPath(companyId)}/stock-transfers`, {
        params: cleanParams(params),
    })
    return data
}

export async function getStockTransfer(companyId, transferId) {
    const { data } = await api.get(`${companyPath(companyId)}/stock-transfers/${transferId}`)
    return data.data
}

export async function createStockTransfer(companyId, payload) {
    const response = await api.post(`${companyPath(companyId)}/stock-transfers`, payload)
    return {
        status: response.status,
        data: response.data.data,
    }
}

// --- Reversals (Phase 5) ---

export async function getStockReversal(companyId, stockPostingId) {
    const { data } = await api.get(`${companyPath(companyId)}/stock-postings/${stockPostingId}/reversal`)
    return data.data
}

export async function createStockReversal(companyId, stockPostingId, reason) {
    const response = await api.post(`${companyPath(companyId)}/stock-postings/${stockPostingId}/reversal`, {
        reason,
    })
    return {
        status: response.status,
        data: response.data.data,
    }
}
