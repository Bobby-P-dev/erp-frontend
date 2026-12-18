export const COMPANY_ADDRESS_MAX_LENGTH = 2000

export const MISSING_COMPANY_ADDRESS_MESSAGE =
    'Alamat perusahaan belum diisi. Hubungi admin Master Company.'

export const INACTIVE_COMPANY_ADDRESS_MESSAGE =
    'Perusahaan berstatus nonaktif. Aktifkan perusahaan di Master Company sebelum memfinalisasi dokumen pengiriman.'

export const LEGACY_COMPANY_ADDRESS_CONTRACT_MESSAGE =
    'Kontrak backend alamat perusahaan belum tersedia (field address absen). Hubungi administrator sistem.'

export const EMPTY_HISTORICAL_ADDRESS_LABEL = 'Belum dicantumkan'

export const countUnicodeCodePoints = (value) => {
    if (value === null || value === undefined) return 0
    return Array.from(String(value)).length
}

export const normalizeCompanyAddress = (value) => {
    if (value === null || value === undefined) return null
    const trimmed = String(value).trim()
    return trimmed === '' ? null : trimmed
}

export const hasCompanyAddressField = (company) => {
    return Boolean(
        company &&
        typeof company === 'object' &&
        Object.prototype.hasOwnProperty.call(company, 'address')
    )
}

export const normalizeCompanyId = (value) => {
    if (value === null || value === undefined || value === '') return null
    const num = Number(value)
    if (!Number.isInteger(num) || num <= 0) return null
    return num
}

export const formatDeliveryAddressDisplay = (value, fallback = EMPTY_HISTORICAL_ADDRESS_LABEL) => {
    const normalized = normalizeCompanyAddress(value)
    return normalized ?? fallback
}

export const extractUserRoleNames = (user) => {
    const roles = user?.roles
    if (!Array.isArray(roles)) return []
    return roles
        .map((role) => (typeof role === 'string' ? role : role?.name))
        .filter((name) => typeof name === 'string' && name.trim() !== '')
}

export const isActiveInternalEmployee = (user, profile = null) => {
    if (!user || typeof user !== 'object') return false

    if (user.account_type !== 'employee') return false
    if (user.supplier_id !== null && user.supplier_id !== undefined) return false
    if (user.supplier !== null && user.supplier !== undefined) return false

    const employee =
        (user.employee && typeof user.employee === 'object' ? user.employee : null) ||
        (profile?.employee && typeof profile.employee === 'object' ? profile.employee : null) ||
        (profile && typeof profile === 'object' && Object.prototype.hasOwnProperty.call(profile, 'is_active')
            ? profile
            : null)

    const employeeId = user.employee_id ?? employee?.id ?? null
    if (employeeId === null || employeeId === undefined || employeeId === '') return false
    if (!employee) return false
    if (employee.deleted_at !== null && employee.deleted_at !== undefined) return false

    return employee.is_active === true
}

export const canManageCompanyMaster = (authContext = {}) => {
    if (!authContext || authContext.loading) return false

    const user = authContext.user ?? null
    const profile = authContext.profile ?? null

    if (!isActiveInternalEmployee(user, profile)) return false

    const roleNames = extractUserRoleNames(user)
    if (roleNames.includes('Super Admin')) return true

    if (roleNames.includes('Admin')) {
        if (typeof authContext.hasStrictPermission === 'function') {
            return Boolean(authContext.hasStrictPermission('admin.read'))
        }
        return Array.isArray(user?.all_permissions) && user.all_permissions.includes('admin.read')
    }

    return false
}

export const validateCompanyForm = (
    form = {},
    { isEditing = false, originalHadAddressField = true, addressTouched = true } = {}
) => {
    const errors = {}
    const code = String(form.code ?? '').trim()
    const name = String(form.name ?? '').trim()
    const rawAddress = form.address === null || form.address === undefined ? '' : String(form.address)

    if (!code) {
        errors.code = 'Kode perusahaan wajib diisi.'
    } else if (countUnicodeCodePoints(code) > 20) {
        errors.code = 'Kode perusahaan maksimal 20 karakter.'
    }

    if (!name) {
        errors.name = 'Nama perusahaan wajib diisi.'
    } else if (countUnicodeCodePoints(name) > 255) {
        errors.name = 'Nama perusahaan maksimal 255 karakter.'
    }

    const addressLength = countUnicodeCodePoints(rawAddress)
    if (addressLength > COMPANY_ADDRESS_MAX_LENGTH) {
        errors.address = `Alamat perusahaan maksimal ${COMPANY_ADDRESS_MAX_LENGTH.toLocaleString('id-ID')} karakter.`
    }

    const payload = {
        code,
        name,
        is_active: Boolean(form.is_active),
    }

    const shouldIncludeAddress = !isEditing || originalHadAddressField || addressTouched
    if (shouldIncludeAddress) {
        payload.address = normalizeCompanyAddress(rawAddress)
    }

    return {
        valid: Object.keys(errors).length === 0,
        errors,
        payload,
    }
}

export const extractCompanyApiError = (error, fallbackMessage = 'Terjadi kesalahan pada sistem.') => {
    const status = error?.response?.status ?? null
    const data = error?.response?.data ?? {}
    const rawErrors = data?.errors && typeof data.errors === 'object' ? data.errors : {}
    const fieldErrors = {}

    for (const field of ['code', 'name', 'address', 'is_active']) {
        const value = rawErrors[field]
        if (Array.isArray(value) && value.length > 0) {
            fieldErrors[field] = String(value[0])
        } else if (typeof value === 'string' && value.trim() !== '') {
            fieldErrors[field] = value
        }
    }

    let message = data?.message || ''
    if (!message) {
        if (status === 401) {
            message = 'Sesi Anda telah berakhir. Silakan login kembali.'
        } else if (status === 403) {
            message = 'Anda tidak memiliki izin untuk mengelola master perusahaan.'
        } else if (status === 404) {
            message = 'Data perusahaan tidak ditemukan atau sudah dihapus.'
        } else if (error?.code === 'ECONNABORTED') {
            message = 'Permintaan melebihi batas waktu. Periksa koneksi lalu coba lagi.'
        } else if (!error?.response) {
            message = 'Tidak dapat terhubung ke server. Periksa koneksi jaringan Anda.'
        } else {
            message = fallbackMessage
        }
    }

    return {
        status,
        message,
        fieldErrors,
    }
}

export const extractDeliveryAddressSubmitError = (
    error,
    keys = ['direct_purchase_terms.delivery_address', 'delivery_address']
) => {
    const errors = error?.response?.data?.errors
    if (!errors || typeof errors !== 'object') return null

    for (const key of keys) {
        const val = errors[key]
        if (Array.isArray(val) && val.length > 0 && val[0]) {
            return String(val[0])
        }
        if (typeof val === 'string' && val.trim() !== '') {
            return val.trim()
        }
    }

    return null
}

const findExactCompany = (list, targetId) => {
    if (!Array.isArray(list)) return null
    return list.find((item) => normalizeCompanyId(item?.id) === targetId) ?? null
}

export const resolveCompanyRecordById = async (
    companyId,
    {
        searchTerm = '',
        searchCompaniesFn,
        getCompaniesFn,
        signal,
        maxPages = 50,
    } = {}
) => {
    const targetId = normalizeCompanyId(companyId)
    if (!targetId) return null

    const cleanSearch = String(searchTerm ?? '').trim()

    if (typeof searchCompaniesFn === 'function' && cleanSearch) {
        const searchRes = await searchCompaniesFn(cleanSearch, signal ? { signal } : {})
        const searchRows = Array.isArray(searchRes?.data)
            ? searchRes.data
            : Array.isArray(searchRes)
                ? searchRes
                : []
        const exact = findExactCompany(searchRows, targetId)
        if (exact) return exact
    }

    if (typeof getCompaniesFn === 'function') {
        const searchTermsToTry = cleanSearch ? [cleanSearch, ''] : ['']

        for (const term of searchTermsToTry) {
            let page = 1
            let lastPage = 1

            while (page <= lastPage && page <= maxPages) {
                const res = await getCompaniesFn(term, page, signal ? { signal } : {})
                const rows = Array.isArray(res?.data)
                    ? res.data
                    : Array.isArray(res)
                        ? res
                        : []

                const exact = findExactCompany(rows, targetId)
                if (exact) return exact

                const meta = res?.meta || res || {}
                const parsedLastPage = Number(meta.last_page || 1)
                lastPage = Number.isInteger(parsedLastPage) && parsedLastPage >= 1 ? parsedLastPage : 1

                if (rows.length === 0) break
                page += 1
            }
        }
    }

    if (typeof searchCompaniesFn === 'function' && !cleanSearch) {
        const searchRes = await searchCompaniesFn('', signal ? { signal } : {})
        const searchRows = Array.isArray(searchRes?.data)
            ? searchRes.data
            : Array.isArray(searchRes)
                ? searchRes
                : []
        const exact = findExactCompany(searchRows, targetId)
        if (exact) return exact
    }

    return null
}
