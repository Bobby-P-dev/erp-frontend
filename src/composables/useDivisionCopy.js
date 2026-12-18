import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { getCompanies } from '../services/companyServices.js'
import { copyDivisions, getDivisions } from '../services/divisionServices.js'
import { canManageCompanyMaster } from '../utils/companyAddress.js'

export const DIVISION_COPY_MAX_SELECTION = 100

export const SKIPPED_REASON_LABELS = Object.freeze({
    already_exists: 'Kode sudah tersedia',
    soft_deleted_conflict: 'Kode masih digunakan divisi terhapus',
})

export const isAbortError = (error) => {
    return (
        error?.name === 'AbortError'
        || error?.name === 'CanceledError'
        || error?.code === 'ERR_CANCELED'
    )
}

export const normalizePositiveIntId = (value) => {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
        return null
    }
    const num = Number(value)
    if (!Number.isInteger(num) || num < 1) return null
    return num
}

export const formatCompanyOptionLabel = (company) => {
    if (!company || typeof company !== 'object') return ''
    const code = company.code ? String(company.code).trim() : ''
    const name = company.name ? String(company.name).trim() : ''
    if (code && name) return `${code} — ${name}`
    return name || code || `PT #${company.id ?? ''}`
}

export const formatSkippedReasonLabel = (reason) => {
    if (typeof reason === 'string' && SKIPPED_REASON_LABELS[reason]) {
        return SKIPPED_REASON_LABELS[reason]
    }
    if (typeof reason === 'string' && reason.trim() !== '') {
        return 'Dilewati karena konflik pada perusahaan tujuan'
    }
    return 'Dilewati pada perusahaan tujuan'
}

export const buildCopyDivisionsPayload = ({ sourceCompanyId, targetCompanyId, divisionIds }) => {
    const sourceId = normalizePositiveIntId(sourceCompanyId)
    const targetId = normalizePositiveIntId(targetCompanyId)
    const uniqueIds = []
    const seen = new Set()

    for (const raw of Array.isArray(divisionIds) ? divisionIds : []) {
        const id = normalizePositiveIntId(raw)
        if (id && !seen.has(id)) {
            seen.add(id)
            uniqueIds.push(id)
        }
    }

    return {
        source_company_id: sourceId,
        target_company_id: targetId,
        division_ids: uniqueIds,
    }
}

export const validateDivisionCopySelection = ({
    sourceCompanyId,
    targetCompanyId,
    divisionIds,
    activeCompanies = null,
}) => {
    const errors = {}
    const sourceId = normalizePositiveIntId(sourceCompanyId)
    const targetId = normalizePositiveIntId(targetCompanyId)
    const checkMembership = Array.isArray(activeCompanies)
    const activeIdSet = new Set(
        (checkMembership ? activeCompanies : [])
            .filter((c) => c && c.is_active)
            .map((c) => normalizePositiveIntId(c.id))
            .filter(Boolean)
    )

    if (!sourceId) {
        errors.source_company_id = 'Pilih perusahaan sumber terlebih dahulu.'
    } else if (checkMembership && !activeIdSet.has(sourceId)) {
        errors.source_company_id = 'Perusahaan sumber harus berstatus aktif.'
    }

    if (!targetId) {
        errors.target_company_id = 'Pilih perusahaan tujuan terlebih dahulu.'
    } else if (checkMembership && !activeIdSet.has(targetId)) {
        errors.target_company_id = 'Perusahaan tujuan harus berstatus aktif.'
    } else if (sourceId && targetId === sourceId) {
        errors.target_company_id = 'Perusahaan tujuan harus berbeda dengan perusahaan sumber.'
    }

    const payload = buildCopyDivisionsPayload({ sourceCompanyId, targetCompanyId, divisionIds })
    if (payload.division_ids.length === 0) {
        errors.division_ids = 'Pilih minimal 1 divisi aktif untuk disalin.'
    } else if (payload.division_ids.length > DIVISION_COPY_MAX_SELECTION) {
        errors.division_ids = `Maksimal ${DIVISION_COPY_MAX_SELECTION} divisi dalam satu kali penyalinan.`
    }

    return {
        valid: Object.keys(errors).length === 0,
        errors,
        payload,
    }
}

export const extractDivisionCopyApiError = (error, snapshot = null) => {
    const status = error?.response?.status ?? null
    const data = error?.response?.data ?? {}
    const rawErrors = data?.errors && typeof data.errors === 'object' ? data.errors : {}
    const fieldErrors = {}
    const indexErrors = []

    for (const key of ['source_company_id', 'target_company_id', 'division_ids']) {
        const val = rawErrors[key]
        if (Array.isArray(val) && val.length > 0 && val[0]) {
            fieldErrors[key] = String(val[0])
        } else if (typeof val === 'string' && val.trim() !== '') {
            fieldErrors[key] = val.trim()
        }
    }

    const snapshotItems = Array.isArray(snapshot?.selectedItems) ? snapshot.selectedItems : []
    const snapshotIds = Array.isArray(snapshot?.payload?.division_ids) ? snapshot.payload.division_ids : []

    for (const key of Object.keys(rawErrors)) {
        const match = /^division_ids\.(\d+)$/.exec(key)
        if (!match) continue
        const idx = Number(match[1])
        const val = rawErrors[key]
        const msg = Array.isArray(val) ? String(val[0] || '') : String(val || '')
        const matchedItem = snapshotItems[idx] || null
        const matchedId = matchedItem?.id ?? snapshotIds[idx] ?? null
        indexErrors.push({
            index: idx,
            divisionId: matchedId,
            code: matchedItem?.code || null,
            name: matchedItem?.name || null,
            message: msg || 'Divisi tidak valid.',
        })
    }

    const isUnknownOutcome = !error?.response || error?.code === 'ECONNABORTED'

    let message = typeof data?.message === 'string' && data.message.trim() !== '' ? data.message.trim() : ''
    if (!message) {
        if (status === 401) {
            message = 'Sesi Anda telah berakhir. Silakan login kembali.'
        } else if (status === 403) {
            message = 'Anda tidak memiliki izin untuk menyalin divisi antarperusahaan.'
        } else if (status === 409) {
            message = 'Terjadi konflik data saat menyalin divisi. Muat ulang daftar lalu coba lagi.'
        } else if (status === 422) {
            message = 'Data penyalinan divisi belum valid. Periksa rincian kesalahan di bawah.'
        } else if (status >= 500) {
            message = 'Gagal menyalin divisi karena gangguan server. Silakan coba lagi.'
        } else if (isUnknownOutcome) {
            message = 'Koneksi terputus atau waktu habis saat menyalin divisi. Hasil di server belum dapat dipastikan; muat ulang daftar perusahaan tujuan sebelum mencoba lagi.'
        } else {
            message = 'Gagal menyalin divisi. Silakan coba lagi.'
        }
    }

    return {
        status,
        message,
        fieldErrors,
        indexErrors,
        isUnknownOutcome,
    }
}

export const fetchAllCompaniesPaginated = async (
    getCompaniesFn = getCompanies,
    { signal, maxPages = 50 } = {}
) => {
    const byId = new Map()
    let page = 1
    let lastPage = 1

    while (page <= lastPage && page <= maxPages) {
        const res = await getCompaniesFn('', page, signal ? { signal } : {})
        const rows = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : []
        for (const row of rows) {
            const id = normalizePositiveIntId(row?.id)
            if (id) byId.set(id, row)
        }
        const meta = res?.meta || res || {}
        const parsedLast = Number(meta.last_page || 1)
        lastPage = Number.isInteger(parsedLast) && parsedLast >= 1 ? parsedLast : 1
        if (rows.length === 0) break
        page += 1
    }

    return Array.from(byId.values())
}

export const getAuthGuardSignature = (authStore) => {
    if (!authStore) return 'none'
    const user = authStore.user
    const emp = user?.employee
    const userId = user?.id ?? 'null'
    const isAuth = Boolean(authStore.isAuthenticated)
    const userActive = user?.is_active ?? 'null'
    const accType = user?.account_type ?? 'null'
    const empId = emp?.id ?? user?.employee_id ?? 'null'
    const empActive = emp?.is_active ?? 'null'
    const canManage = canManageCompanyMaster(authStore)
    return `${isAuth}|${userId}|${userActive}|${accType}|${empId}|${empActive}|${canManage}`
}

export function useDivisionCopy({
    authStore,
    getCompaniesFn = getCompanies,
    getDivisionsFn = getDivisions,
    copyDivisionsFn = copyDivisions,
    onUnauthorized = null,
} = {}) {
    const isOpen = ref(false)
    const mutationRevoked = ref(false)

    // Companies state
    const companies = ref([])
    const companiesLoaded = ref(false)
    const companiesLoading = ref(false)
    const companiesError = ref('')

    // Selection state
    const sourceCompanyId = ref(null)
    const targetCompanyId = ref(null)
    const sourceSearch = ref('')
    const sourceDivisions = ref([])
    const sourcePagination = ref({
        current_page: 1,
        last_page: 1,
        from: 0,
        to: 0,
        total: 0,
    })
    const sourceLoading = ref(false)
    const sourceError = ref('')

    // Cross-page unique selection map: Map<number, { id, code, name }>
    const selectedMap = ref(new Map())
    const selectionLimitError = ref('')

    // Submit & result state
    const submitting = ref(false)
    const submitError = ref('')
    const submitStatus = ref(null)
    const submitFieldErrors = ref({})
    const submitIndexErrors = ref([])
    const submitUnknownOutcome = ref(false)
    const copyResult = ref(null)
    const lastSubmitSnapshot = ref(null)

    let modalSessionGen = 0
    let companiesReqGen = 0
    let companiesController = null
    let sourceReqGen = 0
    let sourceController = null
    let searchDebounceTimer = null
    let submitSeq = 0
    let isUnmounted = false

    const canCopy = computed(() => {
        if (mutationRevoked.value) return false
        return canManageCompanyMaster(authStore)
    })

    const activeCompanies = computed(() => {
        return companies.value.filter((c) => Boolean(c?.is_active))
    })

    const sourceCompanyOptions = computed(() => {
        return activeCompanies.value.map((c) => ({
            value: normalizePositiveIntId(c.id),
            label: formatCompanyOptionLabel(c),
        }))
    })

    const targetCompanyOptions = computed(() => {
        const srcId = normalizePositiveIntId(sourceCompanyId.value)
        return activeCompanies.value
            .filter((c) => normalizePositiveIntId(c.id) !== srcId)
            .map((c) => ({
                value: normalizePositiveIntId(c.id),
                label: formatCompanyOptionLabel(c),
            }))
    })

    const selectedItems = computed(() => Array.from(selectedMap.value.values()))
    const selectedIds = computed(() => Array.from(selectedMap.value.keys()))
    const selectedCount = computed(() => selectedMap.value.size)

    const isCurrentPageAllSelected = computed(() => {
        if (sourceDivisions.value.length === 0) return false
        return sourceDivisions.value.every((d) => {
            const id = normalizePositiveIntId(d?.id)
            return id !== null && selectedMap.value.has(id)
        })
    })

    const isCurrentPagePartiallySelected = computed(() => {
        if (sourceDivisions.value.length === 0) return false
        const selectedOnPage = sourceDivisions.value.filter((d) => {
            const id = normalizePositiveIntId(d?.id)
            return id !== null && selectedMap.value.has(id)
        }).length
        return selectedOnPage > 0 && selectedOnPage < sourceDivisions.value.length
    })

    const sourceCompanyObj = computed(() => {
        const id = normalizePositiveIntId(sourceCompanyId.value)
        return activeCompanies.value.find((c) => normalizePositiveIntId(c.id) === id) || null
    })

    const targetCompanyObj = computed(() => {
        const id = normalizePositiveIntId(targetCompanyId.value)
        return activeCompanies.value.find((c) => normalizePositiveIntId(c.id) === id) || null
    })

    const validation = computed(() => {
        return validateDivisionCopySelection({
            sourceCompanyId: sourceCompanyId.value,
            targetCompanyId: targetCompanyId.value,
            divisionIds: selectedIds.value,
            activeCompanies: activeCompanies.value,
        })
    })

    const canSubmit = computed(() => {
        return (
            canCopy.value
            && !submitting.value
            && companiesLoaded.value
            && !companiesError.value
            && !companiesLoading.value
            && !sourceLoading.value
            && validation.value.valid
            && !copyResult.value
        )
    })

    const handleUnauthorized = () => {
        mutationRevoked.value = true
        if (authStore && typeof authStore.clearAuth === 'function') {
            authStore.clearAuth()
        }
        if (typeof localStorage !== 'undefined') {
            try {
                localStorage.removeItem('is_logged_in')
            } catch {
                // ignore storage errors
            }
        }
        if (typeof onUnauthorized === 'function') {
            onUnauthorized()
        }
    }

    const cancelPendingRequests = () => {
        if (searchDebounceTimer) {
            clearTimeout(searchDebounceTimer)
            searchDebounceTimer = null
        }
        companiesReqGen += 1
        if (companiesController) {
            companiesController.abort()
            companiesController = null
        }
        sourceReqGen += 1
        if (sourceController) {
            sourceController.abort()
            sourceController = null
        }
        companiesLoading.value = false
        sourceLoading.value = false
    }

    const clearSubmitErrors = () => {
        submitError.value = ''
        submitStatus.value = null
        submitFieldErrors.value = {}
        submitIndexErrors.value = []
        submitUnknownOutcome.value = false
    }

    const resetSelectionAndSourceList = () => {
        sourceReqGen += 1
        if (sourceController) {
            sourceController.abort()
            sourceController = null
        }
        if (searchDebounceTimer) {
            clearTimeout(searchDebounceTimer)
            searchDebounceTimer = null
        }
        sourceSearch.value = ''
        sourceDivisions.value = []
        sourcePagination.value = { current_page: 1, last_page: 1, from: 0, to: 0, total: 0 }
        sourceLoading.value = false
        sourceError.value = ''
        selectedMap.value = new Map()
        selectionLimitError.value = ''
    }

    const resetAllState = () => {
        modalSessionGen += 1
        cancelPendingRequests()
        companies.value = []
        companiesLoaded.value = false
        companiesError.value = ''
        sourceCompanyId.value = null
        targetCompanyId.value = null
        resetSelectionAndSourceList()
        clearSubmitErrors()
        copyResult.value = null
        lastSubmitSnapshot.value = null
        submitting.value = false
    }

    const loadCompanies = async ({ preselectSourceId = null } = {}) => {
        const sessionAtStart = modalSessionGen
        const reqGen = ++companiesReqGen
        const authSigAtStart = getAuthGuardSignature(authStore)

        if (companiesController) {
            companiesController.abort()
        }
        const controller = new AbortController()
        companiesController = controller

        companiesLoading.value = true
        companiesError.value = ''

        try {
            const list = await fetchAllCompaniesPaginated(getCompaniesFn, {
                signal: controller.signal,
            })

            if (
                isUnmounted
                || sessionAtStart !== modalSessionGen
                || reqGen !== companiesReqGen
                || getAuthGuardSignature(authStore) !== authSigAtStart
                || !canCopy.value
            ) {
                return
            }

            companies.value = list
            companiesLoaded.value = true

            const activeIdSet = new Set(
                list
                    .filter((c) => c && c.is_active)
                    .map((c) => normalizePositiveIntId(c.id))
                    .filter(Boolean)
            )

            // Sync existing selections against freshly loaded active companies
            const currentSrc = normalizePositiveIntId(sourceCompanyId.value)
            if (currentSrc && !activeIdSet.has(currentSrc)) {
                sourceCompanyId.value = null
                resetSelectionAndSourceList()
            }
            const currentTgt = normalizePositiveIntId(targetCompanyId.value)
            if (currentTgt && !activeIdSet.has(currentTgt)) {
                targetCompanyId.value = null
            }

            const normalizedPreselect = normalizePositiveIntId(preselectSourceId)
            if (normalizedPreselect && activeIdSet.has(normalizedPreselect) && !sourceCompanyId.value) {
                sourceCompanyId.value = normalizedPreselect
                await loadSourceDivisions(1)
            }
        } catch (error) {
            if (
                isUnmounted
                || sessionAtStart !== modalSessionGen
                || reqGen !== companiesReqGen
                || isAbortError(error)
                || getAuthGuardSignature(authStore) !== authSigAtStart
            ) {
                return
            }
            companiesLoaded.value = false
            if (error?.response?.status === 401) {
                handleUnauthorized()
                return
            }
            companiesError.value =
                error?.response?.data?.message
                || 'Gagal memuat daftar perusahaan. Silakan coba muat ulang.'
        } finally {
            if (reqGen === companiesReqGen && sessionAtStart === modalSessionGen) {
                companiesLoading.value = false
            }
            if (companiesController === controller) {
                companiesController = null
            }
        }
    }

    const loadSourceDivisions = async (page = 1, searchOverride = null) => {
        if (searchDebounceTimer) {
            clearTimeout(searchDebounceTimer)
            searchDebounceTimer = null
        }

        const srcId = normalizePositiveIntId(sourceCompanyId.value)
        if (!srcId) {
            resetSelectionAndSourceList()
            return
        }

        const sessionAtStart = modalSessionGen
        const reqGen = ++sourceReqGen
        const authSigAtStart = getAuthGuardSignature(authStore)
        const effectiveSearch = searchOverride !== null ? searchOverride : sourceSearch.value

        if (sourceController) {
            sourceController.abort()
        }
        const controller = new AbortController()
        sourceController = controller

        sourceLoading.value = true
        sourceError.value = ''
        sourceDivisions.value = []

        try {
            const res = await getDivisionsFn(effectiveSearch, page, {
                signal: controller.signal,
                params: {
                    'filter[company_id]': srcId,
                    'filter[is_active]': 1,
                },
            })

            if (
                isUnmounted
                || sessionAtStart !== modalSessionGen
                || reqGen !== sourceReqGen
                || normalizePositiveIntId(sourceCompanyId.value) !== srcId
                || sourceSearch.value !== effectiveSearch
                || getAuthGuardSignature(authStore) !== authSigAtStart
                || !canCopy.value
            ) {
                return
            }

            sourceDivisions.value = Array.isArray(res?.data) ? res.data : []
            const meta = res?.meta || res || {}
            sourcePagination.value = {
                current_page: Number(meta.current_page || page || 1),
                last_page: Number(meta.last_page || 1),
                from: Number(meta.from || 0),
                to: Number(meta.to || 0),
                total: Number(meta.total || 0),
            }
        } catch (error) {
            if (
                isUnmounted
                || sessionAtStart !== modalSessionGen
                || reqGen !== sourceReqGen
                || isAbortError(error)
                || getAuthGuardSignature(authStore) !== authSigAtStart
            ) {
                return
            }
            sourceDivisions.value = []
            if (error?.response?.status === 401) {
                handleUnauthorized()
                return
            }
            sourceError.value =
                error?.response?.data?.message
                || 'Gagal memuat daftar divisi aktif perusahaan sumber.'
        } finally {
            if (reqGen === sourceReqGen && sessionAtStart === modalSessionGen) {
                sourceLoading.value = false
            }
            if (sourceController === controller) {
                sourceController = null
            }
        }
    }

    const setSourceCompany = async (nextId) => {
        if (submitting.value) return
        const normalized = normalizePositiveIntId(nextId)
        if (normalized === normalizePositiveIntId(sourceCompanyId.value)) return

        sourceCompanyId.value = normalized
        if (normalized && normalized === normalizePositiveIntId(targetCompanyId.value)) {
            targetCompanyId.value = null
        }
        resetSelectionAndSourceList()
        clearSubmitErrors()

        if (normalized) {
            await loadSourceDivisions(1)
        }
    }

    const setTargetCompany = (nextId) => {
        if (submitting.value) return
        targetCompanyId.value = normalizePositiveIntId(nextId)
        if (submitFieldErrors.value.target_company_id) {
            const next = { ...submitFieldErrors.value }
            delete next.target_company_id
            submitFieldErrors.value = next
        }
    }

    const setSourceSearch = (value) => {
        if (submitting.value) return
        sourceSearch.value = value
        if (searchDebounceTimer) {
            clearTimeout(searchDebounceTimer)
            searchDebounceTimer = null
        }
        // Immediately invalidate any in-flight GET and stale rows during debounce window
        sourceReqGen += 1
        if (sourceController) {
            sourceController.abort()
            sourceController = null
        }
        sourceDivisions.value = []
        sourceError.value = ''
        sourcePagination.value = { current_page: 1, last_page: 1, from: 0, to: 0, total: 0 }

        if (!normalizePositiveIntId(sourceCompanyId.value)) {
            sourceLoading.value = false
            return
        }
        sourceLoading.value = true
        searchDebounceTimer = setTimeout(() => {
            searchDebounceTimer = null
            loadSourceDivisions(1, value)
        }, 300)
    }

    const toggleDivision = (division) => {
        if (submitting.value) return
        const id = normalizePositiveIntId(division?.id)
        if (!id) return

        const next = new Map(selectedMap.value)
        if (next.has(id)) {
            next.delete(id)
            selectionLimitError.value = ''
        } else {
            if (next.size >= DIVISION_COPY_MAX_SELECTION) {
                selectionLimitError.value = `Maksimal ${DIVISION_COPY_MAX_SELECTION} divisi dapat dipilih dalam satu kali penyalinan.`
                return
            }
            next.set(id, {
                id,
                code: division.code || '',
                name: division.name || '',
            })
            selectionLimitError.value = ''
        }
        selectedMap.value = next
        if (submitFieldErrors.value.division_ids) {
            const nextErr = { ...submitFieldErrors.value }
            delete nextErr.division_ids
            submitFieldErrors.value = nextErr
        }
    }

    const toggleCurrentPage = (checked) => {
        if (submitting.value) return
        const next = new Map(selectedMap.value)
        let hitLimit = false

        for (const div of sourceDivisions.value) {
            const id = normalizePositiveIntId(div?.id)
            if (!id) continue
            if (checked) {
                if (!next.has(id)) {
                    if (next.size >= DIVISION_COPY_MAX_SELECTION) {
                        hitLimit = true
                        break
                    }
                    next.set(id, { id, code: div.code || '', name: div.name || '' })
                }
            } else {
                next.delete(id)
            }
        }

        selectedMap.value = next
        selectionLimitError.value = hitLimit
            ? `Maksimal ${DIVISION_COPY_MAX_SELECTION} divisi dapat dipilih dalam satu kali penyalinan.`
            : ''
    }

    const removeSelected = (divisionId) => {
        if (submitting.value) return
        const id = normalizePositiveIntId(divisionId)
        if (!id || !selectedMap.value.has(id)) return
        const next = new Map(selectedMap.value)
        next.delete(id)
        selectedMap.value = next
        selectionLimitError.value = ''
    }

    const clearSelection = () => {
        if (submitting.value) return
        selectedMap.value = new Map()
        selectionLimitError.value = ''
    }

    const open = async ({ initialSourceCompanyId = null } = {}) => {
        if (!canCopy.value) return false
        resetAllState()
        isOpen.value = true
        await loadCompanies({ preselectSourceId: initialSourceCompanyId })
        return true
    }

    const close = () => {
        if (submitting.value) return false
        isOpen.value = false
        resetAllState()
        return true
    }

    const startNewCopy = async () => {
        if (submitting.value) return
        copyResult.value = null
        lastSubmitSnapshot.value = null
        clearSubmitErrors()
        sourceCompanyId.value = null
        targetCompanyId.value = null
        resetSelectionAndSourceList()
        await loadCompanies()
    }

    const submitCopy = async () => {
        if (
            !canCopy.value
            || submitting.value
            || companiesLoading.value
            || !companiesLoaded.value
            || Boolean(companiesError.value)
        ) {
            return null
        }

        clearSubmitErrors()
        const check = validateDivisionCopySelection({
            sourceCompanyId: sourceCompanyId.value,
            targetCompanyId: targetCompanyId.value,
            divisionIds: selectedIds.value,
            activeCompanies: activeCompanies.value,
        })

        if (!check.valid) {
            submitFieldErrors.value = check.errors
            return null
        }

        const snapshot = {
            submitId: ++submitSeq,
            payload: check.payload,
            sourceCompanyId: check.payload.source_company_id,
            targetCompanyId: check.payload.target_company_id,
            sourceCompanyLabel: formatCompanyOptionLabel(sourceCompanyObj.value) || `PT #${check.payload.source_company_id}`,
            targetCompanyLabel: formatCompanyOptionLabel(targetCompanyObj.value) || `PT #${check.payload.target_company_id}`,
            selectedItems: check.payload.division_ids.map((id) => selectedMap.value.get(id) || { id, code: '', name: '' }),
        }

        const sessionAtStart = modalSessionGen
        const authSigAtStart = getAuthGuardSignature(authStore)

        submitting.value = true
        lastSubmitSnapshot.value = snapshot

        try {
            const response = await copyDivisionsFn(snapshot.payload)

            if (
                isUnmounted
                || sessionAtStart !== modalSessionGen
                || getAuthGuardSignature(authStore) !== authSigAtStart
                || !canCopy.value
            ) {
                return null
            }

            const resultData = response?.data || {}
            copyResult.value = {
                message: response?.message || 'Salin divisi selesai.',
                source_company_id: resultData.source_company_id ?? snapshot.sourceCompanyId,
                target_company_id: resultData.target_company_id ?? snapshot.targetCompanyId,
                created_count: Number(resultData.created_count ?? (resultData.created?.length || 0)),
                skipped_count: Number(resultData.skipped_count ?? (resultData.skipped?.length || 0)),
                created: Array.isArray(resultData.created) ? resultData.created : [],
                skipped: Array.isArray(resultData.skipped) ? resultData.skipped : [],
                sourceCompanyLabel: snapshot.sourceCompanyLabel,
                targetCompanyLabel: snapshot.targetCompanyLabel,
            }

            return {
                ok: true,
                result: copyResult.value,
                snapshot,
            }
        } catch (error) {
            if (
                isUnmounted
                || sessionAtStart !== modalSessionGen
                || getAuthGuardSignature(authStore) !== authSigAtStart
            ) {
                return null
            }

            const parsed = extractDivisionCopyApiError(error, snapshot)
            submitStatus.value = parsed.status
            submitError.value = parsed.message
            submitFieldErrors.value = parsed.fieldErrors
            submitIndexErrors.value = parsed.indexErrors
            submitUnknownOutcome.value = parsed.isUnknownOutcome

            if (parsed.status === 401) {
                handleUnauthorized()
            } else if (parsed.status === 403) {
                mutationRevoked.value = true
            }

            return {
                ok: false,
                error: parsed,
                snapshot,
            }
        } finally {
            if (!isUnmounted && sessionAtStart === modalSessionGen && getAuthGuardSignature(authStore) === authSigAtStart) {
                submitting.value = false
            }
        }
    }

    if (authStore) {
        watch(
            () => getAuthGuardSignature(authStore),
            (newSig, oldSig) => {
                if (newSig !== oldSig) {
                    const prevUserId = String(oldSig || '').split('|')[1]
                    const nextUserId = String(newSig || '').split('|')[1]
                    if (prevUserId !== nextUserId) {
                        mutationRevoked.value = false
                    }
                    // Always invalidate active modal session on any auth/employee context change
                    // so pending requests never leave the dialog locked in submitting=true.
                    isOpen.value = false
                    resetAllState()
                }
            }
        )
    }

    if (typeof onBeforeUnmount === 'function') {
        onBeforeUnmount(() => {
            isUnmounted = true
            modalSessionGen += 1
            cancelPendingRequests()
        })
    }

    return {
        // State
        isOpen,
        mutationRevoked,
        canCopy,
        companies,
        companiesLoaded,
        activeCompanies,
        companiesLoading,
        companiesError,
        sourceCompanyId,
        targetCompanyId,
        sourceCompanyOptions,
        targetCompanyOptions,
        sourceCompanyObj,
        targetCompanyObj,
        sourceSearch,
        sourceDivisions,
        sourcePagination,
        sourceLoading,
        sourceError,
        selectedMap,
        selectedItems,
        selectedIds,
        selectedCount,
        selectionLimitError,
        isCurrentPageAllSelected,
        isCurrentPagePartiallySelected,
        submitting,
        submitError,
        submitStatus,
        submitFieldErrors,
        submitIndexErrors,
        submitUnknownOutcome,
        copyResult,
        lastSubmitSnapshot,
        validation,
        canSubmit,

        // Actions
        open,
        close,
        startNewCopy,
        loadCompanies,
        loadSourceDivisions,
        setSourceCompany,
        setTargetCompany,
        setSourceSearch,
        toggleDivision,
        toggleCurrentPage,
        removeSelected,
        clearSelection,
        submitCopy,
    }
}
