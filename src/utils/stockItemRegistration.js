/**
 * Helpers for registering Master Item (Finished Goods) SKU into company stock catalog.
 */

export const FINISHED_GOODS_ITEM_TYPE = 'Finished Goods'
const MAX_STOCK_ITEM_LOOKUP_PAGES = 50

export function parsePositiveId(value) {
    const num = Number(value)
    return Number.isSafeInteger(num) && num > 0 ? num : null
}

export function isFinishedGoodsItem(item) {
    if (!item || typeof item !== 'object') return false
    return parsePositiveId(item.id) !== null
        && String(item.item_type ?? '').trim() === FINISHED_GOODS_ITEM_TYPE
}

export function resolveInternalEmployee(authStore) {
    const user = authStore?.user
    if (!user || user.account_type === 'supplier' || user.supplier_id) {
        return null
    }
    return user.employee ?? authStore?.profile ?? null
}

export function isInternalSuperAdmin(authStore) {
    const user = authStore?.user
    if (!user || user.account_type === 'supplier' || user.supplier_id) {
        return false
    }
    const employee = resolveInternalEmployee(authStore)
    if (!employee && !parsePositiveId(user.employee_id)) {
        return false
    }
    const roles = user.roles || []
    return roles.some((role) => (role?.name ?? role) === 'Super Admin')
}

export function canManageStockRegistration(authStore) {
    const user = authStore?.user
    if (!user || user.account_type === 'supplier' || user.supplier_id) {
        return false
    }
    const employee = resolveInternalEmployee(authStore)
    if (!employee && !parsePositiveId(user.employee_id)) {
        return false
    }
    if (typeof authStore?.hasStrictPermission === 'function') {
        return authStore.hasStrictPermission('warehouse-master.manage')
    }
    return isInternalSuperAdmin(authStore)
        || (user.all_permissions?.includes('warehouse-master.manage') ?? false)
}

export function resolveOwnCompany(authStore) {
    const employee = resolveInternalEmployee(authStore)
    const company = employee?.company ?? null
    const id = parsePositiveId(employee?.company_id ?? company?.id)
    if (!id) return null
    return {
        id,
        code: company?.code ?? '',
        name: company?.name ?? `Perusahaan #${id}`,
    }
}

export function isPcsUnitCode(code) {
    return String(code ?? '').trim().toLowerCase() === 'pcs'
}

export function normalizeCompanyRecord(company) {
    const id = parsePositiveId(company?.id ?? company?.value)
    if (!id) return null
    const code = String(company?.code ?? '').trim()
    const name = String(company?.name ?? '').trim() || `Perusahaan #${id}`
    return { id, code, name }
}

export function formatCompanyOption(company) {
    const normalized = normalizeCompanyRecord(company)
    if (!normalized) return null
    return {
        value: normalized.id,
        id: normalized.id,
        code: normalized.code,
        name: normalized.name,
        label: normalized.code ? `${normalized.name} (${normalized.code})` : normalized.name,
    }
}

export function mergeCompanyOptions(companiesList = [], selectedCompany = null) {
    const map = new Map()
    const addCompany = (company) => {
        const opt = formatCompanyOption(company)
        if (!opt || map.has(opt.value)) return
        map.set(opt.value, opt)
    }

    for (const company of companiesList || []) {
        addCompany(company)
    }
    if (selectedCompany) {
        addCompany(selectedCompany)
    }

    return Array.from(map.values())
}

export function resolveConfirmedTargetCompany({
    isSuperAdmin = false,
    ownCompany = null,
    selectedCompanyId = null,
    selectedCompanyRecord = null,
    companies = [],
    companiesLoading = false,
    companiesError = '',
} = {}) {
    const targetId = parsePositiveId(selectedCompanyId)
    if (!targetId) return null

    if (!isSuperAdmin) {
        const own = normalizeCompanyRecord(ownCompany)
        return own && own.id === targetId ? own : null
    }

    if (companiesLoading || Boolean(companiesError)) {
        return null
    }

    const fromSelected = normalizeCompanyRecord(selectedCompanyRecord)
    if (fromSelected && fromSelected.id === targetId) {
        return fromSelected
    }

    for (const company of companies || []) {
        const normalized = normalizeCompanyRecord(company)
        if (normalized && normalized.id === targetId) {
            return normalized
        }
    }

    return null
}

export function mergeUnitOptions(unitsList = [], masterItem = null, registeredStockItem = null) {
    const map = new Map()

    const addUnit = (unit) => {
        const id = parsePositiveId(unit?.id)
        if (!id) return
        if (!map.has(id)) {
            map.set(id, {
                id,
                code: String(unit?.code ?? '').trim(),
                name: String(unit?.name ?? '').trim(),
            })
        }
    }

    for (const unit of unitsList || []) {
        addUnit(unit)
    }

    if (masterItem?.unit) {
        addUnit(masterItem.unit)
    }

    if (registeredStockItem?.unit) {
        addUnit(registeredStockItem.unit)
    }

    return Array.from(map.values()).map((u) => ({
        value: u.id,
        code: u.code,
        name: u.name,
        label: u.code && u.name ? `${u.code} - ${u.name}` : (u.code || u.name || `Satuan #${u.id}`),
    }))
}

export function resolveInitialStockUnitId(masterItem, unitOptions = []) {
    const preferredId = parsePositiveId(masterItem?.unit_id ?? masterItem?.unit?.id)
    if (preferredId && unitOptions.some((opt) => Number(opt.value) === preferredId)) {
        return preferredId
    }
    return ''
}

export function isAbortLikeError(error) {
    return error?.code === 'ERR_CANCELED'
        || error?.name === 'CanceledError'
        || error?.name === 'AbortError'
}

/**
 * Paginate GET /stock-items?search=<SKU code>&page=<n> until data[].item.id matches masterItem.id
 * or all pages of the successful search are exhausted.
 */
export async function findRegisteredStockItem(companyId, masterItem, fetchPageFn, { signal } = {}) {
    const targetCompanyId = parsePositiveId(companyId)
    const targetItemId = parsePositiveId(masterItem?.id)
    const searchCode = String(masterItem?.code ?? '').trim()

    if (!targetCompanyId || !targetItemId) {
        throw new Error('Perusahaan atau item master tidak valid.')
    }

    let page = 1
    let lastPage = 1
    let truncated = false

    while (page <= lastPage && page <= MAX_STOCK_ITEM_LOOKUP_PAGES) {
        if (signal?.aborted) {
            const abortErr = new Error('Lookup dibatalkan.')
            abortErr.name = 'AbortError'
            throw abortErr
        }

        const response = await fetchPageFn(
            targetCompanyId,
            { search: searchCode || undefined, page },
            signal ? { signal } : undefined,
        )

        const rows = Array.isArray(response?.data) ? response.data : []
        const match = rows.find((entry) => parsePositiveId(entry?.item?.id) === targetItemId)
        if (match) {
            return {
                found: true,
                stockItem: match,
                pagesScanned: page,
            }
        }

        const meta = response?.meta ?? response ?? {}
        const parsedLastPage = parsePositiveId(meta.last_page) ?? page
        if (parsedLastPage > MAX_STOCK_ITEM_LOOKUP_PAGES) {
            truncated = true
            lastPage = MAX_STOCK_ITEM_LOOKUP_PAGES
        } else {
            lastPage = parsedLastPage
        }
        page += 1
    }

    if (truncated) {
        throw new Error('Hasil pencarian terlalu banyak untuk memastikan status pendaftaran stok.')
    }

    return {
        found: false,
        stockItem: null,
        pagesScanned: lastPage,
    }
}

export function extractStockRegistrationError(error, fallback = 'Terjadi kesalahan saat memproses pendaftaran stok.') {
    const status = error?.response?.status ?? null
    const data = error?.response?.data ?? {}
    const rawErrors = data?.errors && typeof data.errors === 'object' ? data.errors : {}
    const fieldErrors = {}

    for (const [key, value] of Object.entries(rawErrors)) {
        if (Array.isArray(value) && value.length > 0) {
            fieldErrors[key] = String(value[0])
        } else if (typeof value === 'string' && value.trim() !== '') {
            fieldErrors[key] = value
        }
    }

    const firstFieldMessage = Object.values(fieldErrors)[0] || ''
    const backendMessage = typeof data?.message === 'string' ? data.message.trim() : ''

    if (status === 403) {
        return {
            status: 403,
            message: backendMessage || 'Akses ditolak. Anda tidak memiliki izin kelola master stok untuk perusahaan ini.',
            fieldErrors: {},
            isConfigConflict: false,
        }
    }

    if (status === 404) {
        return {
            status: 404,
            message: backendMessage || 'Item atau perusahaan tidak ditemukan atau sudah tidak tersedia.',
            fieldErrors: {},
            isConfigConflict: false,
        }
    }

    if (status === 422) {
        const conflictPattern = /sudah terdaftar.*pengaturan stok yang berbeda|konflik konfigurasi/i
        const isConfigConflict = conflictPattern.test(backendMessage)
            || Object.values(fieldErrors).some((msg) => conflictPattern.test(msg))

        return {
            status: 422,
            message: firstFieldMessage || backendMessage || 'Validasi gagal. Periksa satuan stok dan aturan pecahan.',
            fieldErrors,
            isConfigConflict,
        }
    }

    return {
        status,
        message: backendMessage || error?.message || fallback,
        fieldErrors,
        isConfigConflict: false,
    }
}
