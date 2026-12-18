import { computed, onBeforeUnmount, ref } from 'vue'
import { getCompanies, searchCompanies } from '../services/companyServices.js'
import {
    INACTIVE_COMPANY_ADDRESS_MESSAGE,
    LEGACY_COMPANY_ADDRESS_CONTRACT_MESSAGE,
    MISSING_COMPANY_ADDRESS_MESSAGE,
    hasCompanyAddressField,
    normalizeCompanyAddress,
    normalizeCompanyId,
    resolveCompanyRecordById,
} from '../utils/companyAddress.js'

const isAbortError = (error) => {
    return (
        error?.name === 'AbortError' ||
        error?.name === 'CanceledError' ||
        error?.code === 'ERR_CANCELED'
    )
}

/**
 * Reusable form-scoped company delivery address preview composable.
 * Distinguishes: unselected, loading, resolved, missing (address: null),
 * legacy_contract (address key absent), not_found, and error.
 */
export function useCompanyDeliveryAddress({
    searchCompaniesFn = searchCompanies,
    getCompaniesFn = getCompanies,
} = {}) {
    const status = ref('unselected')
    const companyId = ref(null)
    const companyName = ref('')
    const companyCode = ref('')
    const address = ref(null)
    const errorMessage = ref('')

    let requestSeq = 0
    let activeController = null
    let lastContext = null
    const sessionCache = new Map()

    const abortPending = () => {
        if (activeController) {
            activeController.abort()
            activeController = null
        }
    }

    const applyResolvedCompany = (record, fallbackMeta = {}) => {
        const resolvedId = normalizeCompanyId(record?.id ?? fallbackMeta.id)
        companyId.value = resolvedId
        companyName.value = record?.name || fallbackMeta.name || ''
        companyCode.value = record?.code || fallbackMeta.code || ''
        errorMessage.value = ''

        if (
            record
            && typeof record === 'object'
            && Object.prototype.hasOwnProperty.call(record, 'is_active')
            && !record.is_active
        ) {
            address.value = null
            status.value = 'inactive'
            errorMessage.value = INACTIVE_COMPANY_ADDRESS_MESSAGE
            return
        }

        if (!hasCompanyAddressField(record)) {
            address.value = null
            status.value = 'legacy_contract'
            errorMessage.value = LEGACY_COMPANY_ADDRESS_CONTRACT_MESSAGE
            return
        }

        const normalized = normalizeCompanyAddress(record.address)
        address.value = normalized
        if (normalized === null) {
            status.value = 'missing'
            errorMessage.value = MISSING_COMPANY_ADDRESS_MESSAGE
        } else {
            status.value = 'resolved'
        }
    }

    const reset = () => {
        requestSeq += 1
        abortPending()
        lastContext = null
        status.value = 'unselected'
        companyId.value = null
        companyName.value = ''
        companyCode.value = ''
        address.value = null
        errorMessage.value = ''
    }

    const clearCache = () => {
        sessionCache.clear()
    }

    const loadForCompany = async (
        targetCompanyId,
        {
            company = null,
            companyName: fallbackName = '',
            companyCode: fallbackCode = '',
            forceRefresh = false,
        } = {}
    ) => {
        const normalizedId = normalizeCompanyId(targetCompanyId)
        if (!normalizedId) {
            reset()
            return null
        }

        const seq = ++requestSeq
        abortPending()

        const meta = {
            id: normalizedId,
            name: company?.name || fallbackName || '',
            code: company?.code || fallbackCode || '',
        }
        lastContext = { targetCompanyId: normalizedId, company, companyName: meta.name, companyCode: meta.code }

        // Never flash previous company's address while resolving a new company
        companyId.value = normalizedId
        companyName.value = meta.name
        companyCode.value = meta.code
        address.value = null
        errorMessage.value = ''

        // Prefer fresher sessionCache over potentially stale relation snapshot from auth/PR/plan
        if (!forceRefresh && sessionCache.has(normalizedId)) {
            const cached = sessionCache.get(normalizedId)
            applyResolvedCompany(cached, meta)
            return cached
        }

        // Otherwise, if caller provides a matching company object with address field (and not forcing refresh)
        if (
            !forceRefresh &&
            company &&
            normalizeCompanyId(company.id) === normalizedId &&
            hasCompanyAddressField(company)
        ) {
            sessionCache.set(normalizedId, company)
            applyResolvedCompany(company, meta)
            return company
        }

        if (forceRefresh) {
            sessionCache.delete(normalizedId)
        }

        status.value = 'loading'
        const controller = new AbortController()
        activeController = controller

        try {
            const searchTerm = meta.code || meta.name || ''
            const found = await resolveCompanyRecordById(normalizedId, {
                searchTerm,
                searchCompaniesFn,
                getCompaniesFn,
                signal: controller.signal,
            })

            if (seq !== requestSeq) return null

            if (!found) {
                address.value = null
                status.value = 'not_found'
                errorMessage.value = 'Data perusahaan tidak ditemukan pada master company.'
                return null
            }

            sessionCache.set(normalizedId, found)
            applyResolvedCompany(found, meta)
            return found
        } catch (err) {
            if (seq !== requestSeq || isAbortError(err)) return null

            address.value = null
            status.value = 'error'
            errorMessage.value =
                err?.response?.data?.message ||
                'Gagal memuat alamat pengiriman perusahaan. Silakan coba muat ulang.'
            return null
        } finally {
            if (activeController === controller) {
                activeController = null
            }
        }
    }

    const refresh = async () => {
        if (!lastContext?.targetCompanyId) return null
        sessionCache.delete(lastContext.targetCompanyId)
        return loadForCompany(lastContext.targetCompanyId, {
            ...lastContext,
            company: null,
            forceRefresh: true,
        })
    }

    onBeforeUnmount(() => {
        requestSeq += 1
        abortPending()
    })

    const companyDisplayLabel = computed(() => {
        if (companyCode.value && companyName.value) {
            return `${companyCode.value} — ${companyName.value}`
        }
        return companyName.value || companyCode.value || ''
    })

    const isMissingAddress = computed(() => status.value === 'missing')
    const isInactiveCompany = computed(() => status.value === 'inactive')
    const isLegacyContract = computed(() => status.value === 'legacy_contract')
    const isLoading = computed(() => status.value === 'loading')
    const isError = computed(() => status.value === 'error' || status.value === 'not_found')

    return {
        status,
        companyId,
        companyName,
        companyCode,
        companyDisplayLabel,
        address,
        errorMessage,
        isLoading,
        isMissingAddress,
        isInactiveCompany,
        isLegacyContract,
        isError,
        loadForCompany,
        refresh,
        reset,
        clearCache,
    }
}
