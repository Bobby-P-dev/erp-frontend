import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { reactive } from 'vue'
import api from '../src/services/api.js'
import { copyDivisions, getDivisions } from '../src/services/divisionServices.js'
import {
    DIVISION_COPY_MAX_SELECTION,
    buildCopyDivisionsPayload,
    extractDivisionCopyApiError,
    fetchAllCompaniesPaginated,
    formatCompanyOptionLabel,
    formatSkippedReasonLabel,
    useDivisionCopy,
    validateDivisionCopySelection,
} from '../src/composables/useDivisionCopy.js'

const makeSuperAdminAuth = (userId = 1) => reactive({
    isAuthenticated: true,
    loading: false,
    user: {
        id: userId,
        is_active: true,
        account_type: 'employee',
        employee_id: 10,
        supplier_id: null,
        employee: { id: 10, is_active: true, deleted_at: null, company_id: 1 },
        roles: [{ name: 'Super Admin' }],
        all_permissions: ['admin.read'],
    },
    profile: { id: 10, is_active: true, company_id: 1 },
    hasStrictPermission(perm) {
        const roles = this.user?.roles || []
        if (roles.some((r) => (typeof r === 'string' ? r : r?.name) === 'Super Admin')) return true
        return this.user?.all_permissions?.includes(perm) ?? false
    },
})

describe('Core Division Copy — API Service & Pagination Helpers', () => {
    it('encodes filter[company_id], filter[is_active], search, and page via Axios params in getDivisions', async () => {
        const originalAdapter = api.defaults.adapter
        let capturedConfig = null
        try {
            api.defaults.adapter = async (config) => {
                capturedConfig = config
                return { status: 200, statusText: 'OK', headers: {}, config, data: { data: [], meta: { current_page: 2, last_page: 2, total: 0 } } }
            }

            await getDivisions('PUR & LOG', 2, {
                params: { 'filter[company_id]': 1, 'filter[is_active]': 1 },
            })

            assert.equal(capturedConfig.url, '/api/v1/division/get-all')
            assert.equal(capturedConfig.params.search, 'PUR & LOG')
            assert.equal(capturedConfig.params.page, 2)
            assert.equal(capturedConfig.params['filter[company_id]'], 1)
            assert.equal(capturedConfig.params['filter[is_active]'], 1)

            // Backward-compatible 2-arg call still works
            await getDivisions('FIN', 1)
            assert.equal(capturedConfig.params.search, 'FIN')
            assert.equal(capturedConfig.params.page, 1)
            assert.equal('filter[company_id]' in capturedConfig.params, false)
        } finally {
            api.defaults.adapter = originalAdapter
        }
    })

    it('sends exact 3-field JSON payload via POST /api/v1/division/copy', async () => {
        const originalAdapter = api.defaults.adapter
        let capturedConfig = null
        try {
            api.defaults.adapter = async (config) => {
                capturedConfig = config
                return { status: 200, statusText: 'OK', headers: {}, config, data: { message: 'Salin divisi selesai.', data: { created_count: 1, skipped_count: 0, created: [], skipped: [] } } }
            }

            await copyDivisions({ source_company_id: 1, target_company_id: 2, division_ids: [11, 12] })
            assert.equal(capturedConfig.method, 'post')
            assert.equal(capturedConfig.url, '/api/v1/division/copy')
            assert.deepEqual(JSON.parse(capturedConfig.data), {
                source_company_id: 1,
                target_company_id: 2,
                division_ids: [11, 12],
            })
        } finally {
            api.defaults.adapter = originalAdapter
        }
    })

    it('loads all pages of companies via fetchAllCompaniesPaginated without dropping inactive or page 2 records', async () => {
        const pages = []
        const list = await fetchAllCompaniesPaginated(async (_search, page) => {
            pages.push(page)
            if (page === 1) {
                return {
                    data: [
                        { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
                        { id: 2, code: 'PT-B', name: 'PT Beta', is_active: false },
                    ],
                    meta: { current_page: 1, last_page: 2 },
                }
            }
            return {
                data: [{ id: 3, code: 'PT-C', name: 'PT Charlie', is_active: true }],
                meta: { current_page: 2, last_page: 2 },
            }
        })

        assert.deepEqual(pages, [1, 2])
        assert.equal(list.length, 3)
        assert.equal(formatCompanyOptionLabel(list[0]), 'PT-A — PT Alpha')
    })
})

describe('Core Division Copy — Validation, Payload & Error Mapping', () => {
    const activeCompanies = [
        { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
        { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
        { id: 3, code: 'PT-OLD', name: 'PT Inactive', is_active: false },
    ]

    it('blocks same company, inactive company, 0 selection, and >100 selection; allows exactly 100 unique IDs', () => {
        const same = validateDivisionCopySelection({
            sourceCompanyId: 1,
            targetCompanyId: 1,
            divisionIds: [11],
            activeCompanies,
        })
        assert.equal(same.valid, false)
        assert.ok(same.errors.target_company_id)

        const inactiveTarget = validateDivisionCopySelection({
            sourceCompanyId: 1,
            targetCompanyId: 3,
            divisionIds: [11],
            activeCompanies,
        })
        assert.equal(inactiveTarget.valid, false)
        assert.ok(inactiveTarget.errors.target_company_id)

        const empty = validateDivisionCopySelection({
            sourceCompanyId: 1,
            targetCompanyId: 2,
            divisionIds: [],
            activeCompanies,
        })
        assert.equal(empty.valid, false)
        assert.ok(empty.errors.division_ids)

        const exactly100 = Array.from({ length: DIVISION_COPY_MAX_SELECTION }, (_, i) => i + 1)
        const ok100 = validateDivisionCopySelection({
            sourceCompanyId: 1,
            targetCompanyId: 2,
            divisionIds: [...exactly100, 1, 2], // duplicates deduplicated
            activeCompanies,
        })
        assert.equal(ok100.valid, true)
        assert.equal(ok100.payload.division_ids.length, 100)

        const over101 = Array.from({ length: DIVISION_COPY_MAX_SELECTION + 1 }, (_, i) => i + 1)
        const fail101 = validateDivisionCopySelection({
            sourceCompanyId: 1,
            targetCompanyId: 2,
            divisionIds: over101,
            activeCompanies,
        })
        assert.equal(fail101.valid, false)
        assert.ok(fail101.errors.division_ids)

        const payload = buildCopyDivisionsPayload({ sourceCompanyId: '1', targetCompanyId: '2', divisionIds: ['11', 11, 12, 0, -1] })
        assert.deepEqual(payload, { source_company_id: 1, target_company_id: 2, division_ids: [11, 12] })
    })

    it('maps 422 division_ids.<index> to exact snapshot item and distinguishes unknown network outcomes', () => {
        const snapshot = {
            payload: { source_company_id: 1, target_company_id: 2, division_ids: [11, 25] },
            selectedItems: [
                { id: 11, code: 'PUR', name: 'Purchasing' },
                { id: 25, code: 'HRD', name: 'Human Resources' },
            ],
        }
        const parsed422 = extractDivisionCopyApiError(
            {
                response: {
                    status: 422,
                    data: {
                        message: 'Validasi gagal.',
                        errors: {
                            target_company_id: ['Perusahaan tujuan tidak aktif.'],
                            'division_ids.1': ['Divisi sudah tidak aktif pada perusahaan sumber.'],
                        },
                    },
                },
            },
            snapshot
        )
        assert.equal(parsed422.status, 422)
        assert.equal(parsed422.fieldErrors.target_company_id, 'Perusahaan tujuan tidak aktif.')
        assert.equal(parsed422.indexErrors.length, 1)
        assert.equal(parsed422.indexErrors[0].divisionId, 25)
        assert.equal(parsed422.indexErrors[0].code, 'HRD')
        assert.equal(parsed422.isUnknownOutcome, false)

        const parsedTimeout = extractDivisionCopyApiError({ code: 'ECONNABORTED' }, snapshot)
        assert.equal(parsedTimeout.isUnknownOutcome, true)
        assert.match(parsedTimeout.message, /belum dapat dipastikan/i)

        assert.equal(formatSkippedReasonLabel('already_exists'), 'Kode sudah tersedia')
        assert.equal(formatSkippedReasonLabel('soft_deleted_conflict'), 'Kode masih digunakan divisi terhapus')
        assert.match(formatSkippedReasonLabel('some_future_reason'), /Dilewati/i)
    })
})

describe('Core Division Copy — Composable State, Cross-Page Selection, RBAC & Races', () => {
    it('blocks unauthorized users from opening or submitting copy', async () => {
        let postCount = 0
        const deniedAuth = {
            loading: false,
            user: {
                id: 2,
                account_type: 'employee',
                employee_id: 11,
                supplier_id: null,
                employee: { id: 11, is_active: true, deleted_at: null },
                roles: [{ name: 'Admin' }],
                all_permissions: ['purchasing.read'],
            },
            hasStrictPermission: () => false,
        }

        const state = useDivisionCopy({
            authStore: deniedAuth,
            getCompaniesFn: async () => ({ data: [], meta: { current_page: 1, last_page: 1 } }),
            getDivisionsFn: async () => ({ data: [], meta: { current_page: 1, last_page: 1 } }),
            copyDivisionsFn: async () => {
                postCount += 1
                return { data: {} }
            },
        })

        assert.equal(state.canCopy.value, false)
        assert.equal(await state.open(), false)
        assert.equal(state.isOpen.value, false)
        assert.equal(await state.submitCopy(), null)
        assert.equal(postCount, 0)
    })

    it('preserves cross-page selection across pagination & target change, resets on source change, and ignores stale GETs', async () => {
        let resolveSlowPage1 = null
        let postPayloads = []

        const state = useDivisionCopy({
            authStore: makeSuperAdminAuth(),
            getCompaniesFn: async () => ({
                data: [
                    { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
                    { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
                    { id: 3, code: 'PT-C', name: 'PT Charlie', is_active: true },
                ],
                meta: { current_page: 1, last_page: 1 },
            }),
            getDivisionsFn: async (_search, page, config) => {
                const companyId = config?.params?.['filter[company_id]']
                if (companyId === 1 && page === 1 && !resolveSlowPage1) {
                    return {
                        data: [{ id: 11, code: 'PUR', name: 'Purchasing', is_active: true }],
                        meta: { current_page: 1, last_page: 2, total: 2 },
                    }
                }
                if (companyId === 1 && page === 2) {
                    return {
                        data: [{ id: 12, code: 'FIN', name: 'Finance', is_active: true }],
                        meta: { current_page: 2, last_page: 2, total: 2 },
                    }
                }
                if (companyId === 2) {
                    return new Promise((resolve) => {
                        resolveSlowPage1 = () => resolve({
                            data: [{ id: 21, code: 'STALE', name: 'Stale Row', is_active: true }],
                            meta: { current_page: 1, last_page: 1, total: 1 },
                        })
                    })
                }
                return {
                    data: [{ id: 31, code: 'OPS', name: 'Operations', is_active: true }],
                    meta: { current_page: 1, last_page: 1, total: 1 },
                }
            },
            copyDivisionsFn: async (payload) => {
                postPayloads.push(payload)
                return {
                    message: 'Salin divisi selesai.',
                    data: {
                        source_company_id: payload.source_company_id,
                        target_company_id: payload.target_company_id,
                        created_count: 1,
                        skipped_count: 1,
                        created: [{ source_division_id: 11, id: 50, company_id: 2, code: 'PUR', name: 'Purchasing', is_active: true, position_ids: [4, 5] }],
                        skipped: [{ source_division_id: 12, code: 'FIN', reason: 'already_exists' }],
                    },
                }
            },
        })

        await state.open({ initialSourceCompanyId: 1 })
        assert.equal(state.sourceCompanyId.value, 1)
        state.toggleDivision({ id: 11, code: 'PUR', name: 'Purchasing' })
        await state.loadSourceDivisions(2)
        state.toggleDivision({ id: 12, code: 'FIN', name: 'Finance' })
        assert.deepEqual(state.selectedIds.value, [11, 12])

        // Changing target company keeps selection
        state.setTargetCompany(2)
        assert.deepEqual(state.selectedIds.value, [11, 12])
        state.setTargetCompany(3)
        assert.deepEqual(state.selectedIds.value, [11, 12])
        state.setTargetCompany(2)

        // Submit copy
        const res = await state.submitCopy()
        assert.equal(res?.ok, true)
        assert.equal(postPayloads.length, 1)
        assert.deepEqual(postPayloads[0], { source_company_id: 1, target_company_id: 2, division_ids: [11, 12] })
        assert.equal(state.copyResult.value.created_count, 1)
        assert.equal(state.copyResult.value.skipped_count, 1)

        // Start new copy & verify stale GET from PT 2 does NOT overwrite PT 3
        await state.startNewCopy()
        const slowPromise = state.setSourceCompany(2)
        await state.setSourceCompany(3)
        if (resolveSlowPage1) resolveSlowPage1()
        await slowPromise
        assert.equal(state.sourceCompanyId.value, 3)
        assert.equal(state.sourceDivisions.value[0]?.code, 'OPS')
    })

    it('enforces max 100 selection limit and revokes mutation on 403 without fake success', async () => {
        const state = useDivisionCopy({
            authStore: makeSuperAdminAuth(),
            getCompaniesFn: async () => ({
                data: [
                    { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
                    { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
                ],
                meta: { current_page: 1, last_page: 1 },
            }),
            getDivisionsFn: async () => ({
                data: [{ id: 1, code: 'D1', name: 'Div 1', is_active: true }],
                meta: { current_page: 1, last_page: 1, total: 1 },
            }),
            copyDivisionsFn: async () => {
                const err = new Error('Forbidden')
                err.response = { status: 403, data: { message: 'Anda tidak memiliki izin untuk menyalin divisi antarperusahaan.' } }
                throw err
            },
        })

        await state.open({ initialSourceCompanyId: 1 })
        for (let i = 1; i <= 100; i++) {
            state.toggleDivision({ id: i, code: `D${i}`, name: `Div ${i}` })
        }
        assert.equal(state.selectedCount.value, 100)
        // 101st must be blocked
        state.toggleDivision({ id: 101, code: 'D101', name: 'Div 101' })
        assert.equal(state.selectedCount.value, 100)
        assert.match(state.selectionLimitError.value, /Maksimal 100/i)

        state.setTargetCompany(2)
        const outcome = await state.submitCopy()
        assert.equal(outcome?.ok, false)
        assert.equal(state.copyResult.value, null)
        assert.equal(state.mutationRevoked.value, true)
        assert.equal(state.canCopy.value, false)
    })

    it('blocks submit when all companies become inactive on reload or lookup fails', async () => {
        let companiesPayload = [
            { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
            { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
        ]
        let failLookup = false
        let postCalls = 0

        const state = useDivisionCopy({
            authStore: makeSuperAdminAuth(),
            getCompaniesFn: async () => {
                if (failLookup) {
                    const err = new Error('Server error')
                    err.response = { status: 500, data: { message: 'Gagal memuat perusahaan.' } }
                    throw err
                }
                return { data: companiesPayload, meta: { current_page: 1, last_page: 1 } }
            },
            getDivisionsFn: async () => ({
                data: [{ id: 11, code: 'FIN', name: 'Finance', is_active: true }],
                meta: { current_page: 1, last_page: 1, total: 1 },
            }),
            copyDivisionsFn: async () => {
                postCalls += 1
                return { data: { created_count: 1, skipped_count: 0, created: [], skipped: [] } }
            },
        })

        await state.open({ initialSourceCompanyId: 1 })
        state.toggleDivision({ id: 11, code: 'FIN', name: 'Finance' })
        state.setTargetCompany(2)
        assert.equal(state.canSubmit.value, true)

        // Reload returns only inactive companies -> selections cleared, canSubmit false, direct submitCopy blocked
        companiesPayload = [
            { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: false },
            { id: 2, code: 'PT-B', name: 'PT Beta', is_active: false },
        ]
        await state.loadCompanies()
        assert.equal(state.sourceCompanyId.value, null)
        assert.equal(state.targetCompanyId.value, null)
        assert.equal(state.canSubmit.value, false)
        assert.equal(await state.submitCopy(), null)
        assert.equal(postCalls, 0)

        // Direct validation check when activeCompanies is empty array
        const directCheck = validateDivisionCopySelection({
            sourceCompanyId: 1,
            targetCompanyId: 2,
            divisionIds: [11],
            activeCompanies: [],
        })
        assert.equal(directCheck.valid, false)
        assert.ok(directCheck.errors.source_company_id)
        assert.ok(directCheck.errors.target_company_id)

        // Lookup error blocks canSubmit and submitCopy
        companiesPayload = [
            { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
            { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
        ]
        await state.loadCompanies()
        await state.setSourceCompany(1)
        state.toggleDivision({ id: 11, code: 'FIN', name: 'Finance' })
        state.setTargetCompany(2)
        failLookup = true
        await state.loadCompanies()
        assert.equal(state.canSubmit.value, false)
        assert.equal(await state.submitCopy(), null)
        assert.equal(postCalls, 0)
    })

    it('invalidates stale in-flight search GET immediately during debounce and preserves selectedMap', async () => {
        let resolveOld = null
        const requestedSearches = []

        const state = useDivisionCopy({
            authStore: makeSuperAdminAuth(),
            getCompaniesFn: async () => ({
                data: [
                    { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
                    { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
                ],
                meta: { current_page: 1, last_page: 1 },
            }),
            getDivisionsFn: async (search, page) => {
                requestedSearches.push({ search, page })
                if (search === 'old') {
                    return new Promise((resolve) => {
                        resolveOld = () => resolve({
                            data: [{ id: 99, code: 'OLD', name: 'Old Stale', is_active: true }],
                            meta: { current_page: 1, last_page: 1, total: 1 },
                        })
                    })
                }
                return {
                    data: [{ id: 100 + page, code: `NEW-${page}`, name: `New ${page}`, is_active: true }],
                    meta: { current_page: page, last_page: 2, total: 12 },
                }
            },
        })

        await state.open({ initialSourceCompanyId: 1 })
        state.toggleDivision({ id: 101, code: 'NEW-1', name: 'New 1' })
        assert.equal(state.selectedCount.value, 1)

        // Start in-flight GET for 'old'
        const oldPromise = state.loadSourceDivisions(1, 'old')
        // User types 'new' while 'old' is still pending
        state.setSourceSearch('new')
        assert.equal(state.sourceLoading.value, true)
        assert.deepEqual(state.sourceDivisions.value, [])
        assert.equal(state.selectedCount.value, 1, 'selectedMap must persist across search')

        // Old GET resolves during debounce window -> must be ignored!
        resolveOld()
        await oldPromise
        assert.deepEqual(state.sourceDivisions.value, [])
        assert.equal(state.sourceLoading.value, true)

        // Clicking pagination during pending debounce cancels debounce and fetches with latest search 'new'
        await state.loadSourceDivisions(2)
        assert.equal(state.sourceLoading.value, false)
        assert.equal(state.sourceDivisions.value[0]?.code, 'NEW-2')
        assert.equal(requestedSearches[requestedSearches.length - 1].search, 'new')
        assert.equal(requestedSearches[requestedSearches.length - 1].page, 2)
    })

    it('clears auth and triggers onUnauthorized on 401, and ignores pending POST when role demotes with same user ID', async () => {
        let unauthorizedCalled = 0
        let clearAuthCalled = 0
        let resolvePost = null

        const authStore = makeSuperAdminAuth()
        authStore.clearAuth = () => {
            clearAuthCalled += 1
            authStore.user = null
            authStore.isAuthenticated = false
        }

        const state401 = useDivisionCopy({
            authStore,
            onUnauthorized: () => { unauthorizedCalled += 1 },
            getCompaniesFn: async () => ({
                data: [
                    { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
                    { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
                ],
                meta: { current_page: 1, last_page: 1 },
            }),
            getDivisionsFn: async () => ({
                data: [{ id: 11, code: 'FIN', name: 'Finance', is_active: true }],
                meta: { current_page: 1, last_page: 1, total: 1 },
            }),
            copyDivisionsFn: async () => {
                const err = new Error('Unauthorized')
                err.response = { status: 401, data: { message: 'Unauthenticated.' } }
                throw err
            },
        })

        await state401.open({ initialSourceCompanyId: 1 })
        state401.toggleDivision({ id: 11, code: 'FIN', name: 'Finance' })
        state401.setTargetCompany(2)
        const res401 = await state401.submitCopy()
        assert.equal(res401?.ok, false)
        assert.equal(clearAuthCalled, 1)
        assert.equal(unauthorizedCalled, 1)
        assert.equal(state401.canCopy.value, false)
        assert.equal(state401.canSubmit.value, false)

        // Role demotion with SAME user ID while POST is in flight
        const demoteAuth = makeSuperAdminAuth()
        const stateDemote = useDivisionCopy({
            authStore: demoteAuth,
            getCompaniesFn: async () => ({
                data: [
                    { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
                    { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
                ],
                meta: { current_page: 1, last_page: 1 },
            }),
            getDivisionsFn: async () => ({
                data: [{ id: 11, code: 'FIN', name: 'Finance', is_active: true }],
                meta: { current_page: 1, last_page: 1, total: 1 },
            }),
            copyDivisionsFn: async () => new Promise((resolve) => {
                resolvePost = () => resolve({
                    message: 'Salin divisi selesai.',
                    data: { created_count: 1, skipped_count: 0, created: [{ id: 500, code: 'FIN', name: 'Finance', position_ids: [] }], skipped: [] },
                })
            }),
        })

        await stateDemote.open({ initialSourceCompanyId: 1 })
        stateDemote.toggleDivision({ id: 11, code: 'FIN', name: 'Finance' })
        stateDemote.setTargetCompany(2)
        const pendingPost = stateDemote.submitCopy()

        // Demote same user ID 1 from Super Admin -> Staff
        demoteAuth.user = {
            ...demoteAuth.user,
            roles: [{ name: 'Staff' }],
            all_permissions: ['purchasing.read'],
        }
        resolvePost()
        const demotedOutcome = await pendingPost
        assert.equal(demotedOutcome, null)
        assert.equal(stateDemote.copyResult.value, null)
        assert.equal(stateDemote.canCopy.value, false)
    })

    it('unlocks and resets modal when employee relation changes with same user ID while still authorized (success and error)', async () => {
        for (const mode of ['resolve', 'reject']) {
            let settlePost = null
            const auth = makeSuperAdminAuth(1)

            const state = useDivisionCopy({
                authStore: auth,
                getCompaniesFn: async () => ({
                    data: [
                        { id: 1, code: 'PT-A', name: 'PT Alpha', is_active: true },
                        { id: 2, code: 'PT-B', name: 'PT Beta', is_active: true },
                    ],
                    meta: { current_page: 1, last_page: 1 },
                }),
                getDivisionsFn: async () => ({
                    data: [{ id: 11, code: 'FIN', name: 'Finance', is_active: true }],
                    meta: { current_page: 1, last_page: 1, total: 1 },
                }),
                copyDivisionsFn: async () => new Promise((resolve, reject) => {
                    settlePost = () => {
                        if (mode === 'resolve') {
                            resolve({
                                message: 'Salin divisi selesai.',
                                data: { created_count: 1, skipped_count: 0, created: [{ id: 901, code: 'FIN', name: 'Finance', position_ids: [] }], skipped: [] },
                            })
                        } else {
                            const err = new Error('Server error')
                            err.response = { status: 500, data: { message: 'Gagal server lama.' } }
                            reject(err)
                        }
                    }
                }),
            })

            await state.open({ initialSourceCompanyId: 1 })
            state.toggleDivision({ id: 11, code: 'FIN', name: 'Finance' })
            state.setTargetCompany(2)

            const pending = state.submitCopy()
            assert.equal(state.submitting.value, true)

            // Same user ID 1, still Super Admin & active, but employee_id changes 10 -> 20
            auth.user = {
                ...auth.user,
                employee_id: 20,
                employee: { id: 20, is_active: true, deleted_at: null, company_id: 2 },
            }
            // Wait a microtask for Vue watcher to flush
            await Promise.resolve()

            assert.equal(state.canCopy.value, true)
            assert.equal(state.isOpen.value, false, `Modal must close on employee change (${mode})`)
            assert.equal(state.submitting.value, false, `submitting must unlock on employee change (${mode})`)
            assert.equal(state.close(), true, `close() must succeed after unlock (${mode})`)

            // Reopen modal in new employee context BEFORE old POST settles
            await state.open({ initialSourceCompanyId: 1 })
            assert.equal(state.isOpen.value, true)

            // Old POST settles now -> MUST NOT overwrite new modal session state
            settlePost()
            const oldOutcome = await pending
            assert.equal(oldOutcome, null)
            assert.equal(state.copyResult.value, null)
            assert.equal(state.submitError.value, '')
            assert.equal(state.submitting.value, false)
            assert.equal(state.isOpen.value, true)
        }
    })
})
