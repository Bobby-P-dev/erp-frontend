import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    COMPANY_ADDRESS_MAX_LENGTH,
    canManageCompanyMaster,
    countUnicodeCodePoints,
    extractCompanyApiError,
    extractDeliveryAddressSubmitError,
    formatDeliveryAddressDisplay,
    hasCompanyAddressField,
    isActiveInternalEmployee,
    normalizeCompanyAddress,
    normalizeCompanyId,
    resolveCompanyRecordById,
    validateCompanyForm,
} from '../src/utils/companyAddress.js'
import { extractFirstReferenceSubmitError } from '../src/utils/purchaseRequisitionReference.js'
import { buildRfqDraftPayload } from '../src/utils/rfqSource.js'
import { useCompanyDeliveryAddress } from '../src/composables/useCompanyDeliveryAddress.js'
import api from '../src/services/api.js'
import { processApprovalDecision, resubmitDocument } from '../src/services/approval/approvalActionServices.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

describe('Core Company Address — Normalization, Unicode & Form Validation', () => {
    it('counts Unicode code points accurately including non-BMP characters (matching PHP mb_strlen)', () => {
        assert.equal(countUnicodeCodePoints(''), 0)
        assert.equal(countUnicodeCodePoints(null), 0)
        assert.equal(countUnicodeCodePoints('Jl. Industri No. 1'), 18)
        // Non-BMP emoji counts as 1 code point (not 2 UTF-16 code units)
        assert.equal('🏢'.length, 2)
        assert.equal(countUnicodeCodePoints('🏢'), 1)
        const exactly2000 = '🏢'.repeat(2000)
        const over2001 = '🏢'.repeat(2001)
        assert.equal(countUnicodeCodePoints(exactly2000), 2000)
        assert.equal(countUnicodeCodePoints(over2001), 2001)
    })

    it('normalizes multiline addresses and converts whitespace-only to null', () => {
        assert.equal(normalizeCompanyAddress(null), null)
        assert.equal(normalizeCompanyAddress(''), null)
        assert.equal(normalizeCompanyAddress('   \n\t  '), null)
        assert.equal(
            normalizeCompanyAddress('  Jl. Raya Bekasi Km 25\nBlok C-12, Gedung B  '),
            'Jl. Raya Bekasi Km 25\nBlok C-12, Gedung B'
        )
    })

    it('distinguishes explicit null address from absent legacy address field', () => {
        assert.equal(hasCompanyAddressField({ id: 1, code: 'PT-A', address: null }), true)
        assert.equal(hasCompanyAddressField({ id: 1, code: 'PT-A', address: 'Jl. A' }), true)
        assert.equal(hasCompanyAddressField({ id: 1, code: 'PT-A' }), false)
        assert.equal(hasCompanyAddressField(null), false)
    })

    it('validates company form fields including 2,000 vs 2,001 Unicode code points and legacy contract preservation', () => {
        const valid2000 = validateCompanyForm({
            code: 'PT-ALPHA',
            name: 'PT Alpha Fixture',
            address: '🏢'.repeat(COMPANY_ADDRESS_MAX_LENGTH),
            is_active: true,
        })
        assert.equal(valid2000.valid, true)
        assert.equal(countUnicodeCodePoints(valid2000.payload.address), 2000)

        const invalid2001 = validateCompanyForm({
            code: 'PT-ALPHA',
            name: 'PT Alpha Fixture',
            address: '🏢'.repeat(COMPANY_ADDRESS_MAX_LENGTH + 1),
            is_active: true,
        })
        assert.equal(invalid2001.valid, false)
        assert.ok(invalid2001.errors.address)

        const cleared = validateCompanyForm({
            code: 'PT-ALPHA',
            name: 'PT Alpha Fixture',
            address: '   \n  ',
            is_active: true,
        }, { isEditing: true, originalHadAddressField: true, addressTouched: true })
        assert.equal(cleared.valid, true)
        assert.equal(cleared.payload.address, null)

        // Legacy backend without address field: untouched edit must NOT send address: null
        const legacyUntouched = validateCompanyForm({
            code: 'PT-OLD',
            name: 'PT Legacy',
            address: '',
            is_active: true,
        }, { isEditing: true, originalHadAddressField: false, addressTouched: false })
        assert.equal(legacyUntouched.valid, true)
        assert.equal('address' in legacyUntouched.payload, false)

        // Invalid code / name
        const missingRequired = validateCompanyForm({ code: '', name: '', is_active: true })
        assert.equal(missingRequired.valid, false)
        assert.ok(missingRequired.errors.code)
        assert.ok(missingRequired.errors.name)
    })

    it('extracts 422 field errors and contextual HTTP errors cleanly', () => {
        const parsed422 = extractCompanyApiError({
            response: {
                status: 422,
                data: {
                    message: 'The given data was invalid.',
                    errors: {
                        code: ['Kode sudah digunakan.'],
                        address: ['Alamat terlalu panjang.'],
                    },
                },
            },
        })
        assert.equal(parsed422.status, 422)
        assert.equal(parsed422.fieldErrors.code, 'Kode sudah digunakan.')
        assert.equal(parsed422.fieldErrors.address, 'Alamat terlalu panjang.')

        const parsed403 = extractCompanyApiError({ response: { status: 403, data: {} } })
        assert.equal(parsed403.status, 403)
        assert.match(parsed403.message, /izin/i)
    })
})

describe('Core Company Address — Strict RBAC Policy Parity', () => {
    const activeEmployee = { id: 10, is_active: true, deleted_at: null, company_id: 1 }

    it('allows active internal Super Admin', () => {
        assert.equal(
            canManageCompanyMaster({
                loading: false,
                user: {
                    account_type: 'employee',
                    employee_id: 10,
                    supplier_id: null,
                    employee: activeEmployee,
                    roles: [{ name: 'Super Admin' }],
                    all_permissions: [],
                },
                hasStrictPermission: () => true,
            }),
            true
        )
    })

    it('allows active internal Admin ONLY when strict admin.read permission is granted', () => {
        assert.equal(
            canManageCompanyMaster({
                loading: false,
                user: {
                    account_type: 'employee',
                    employee_id: 10,
                    supplier_id: null,
                    employee: activeEmployee,
                    roles: [{ name: 'Admin' }],
                    all_permissions: ['admin.read'],
                },
                hasStrictPermission: (p) => p === 'admin.read',
            }),
            true
        )

        // Admin without strict admin.read must be denied (no Admin bypass)
        assert.equal(
            canManageCompanyMaster({
                loading: false,
                user: {
                    account_type: 'employee',
                    employee_id: 10,
                    supplier_id: null,
                    employee: activeEmployee,
                    roles: [{ name: 'Admin' }],
                    all_permissions: ['purchasing.read'],
                },
                hasStrictPermission: () => false,
            }),
            false
        )
    })

    it('denies staff, inactive employees, suppliers, and loading auth state', () => {
        // Staff with admin.read but without Super Admin / Admin role
        assert.equal(
            canManageCompanyMaster({
                loading: false,
                user: {
                    account_type: 'employee',
                    employee_id: 10,
                    supplier_id: null,
                    employee: activeEmployee,
                    roles: [{ name: 'Purchasing Staff' }],
                    all_permissions: ['admin.read'],
                },
                hasStrictPermission: () => true,
            }),
            false
        )

        // Inactive employee with Super Admin
        assert.equal(
            isActiveInternalEmployee({
                account_type: 'employee',
                employee_id: 10,
                supplier_id: null,
                employee: { id: 10, is_active: false, deleted_at: null },
            }),
            false
        )

        // Supplier account
        assert.equal(
            isActiveInternalEmployee({
                account_type: 'supplier',
                employee_id: null,
                supplier_id: 55,
                employee: null,
            }),
            false
        )

        // Loading auth state
        assert.equal(
            canManageCompanyMaster({
                loading: true,
                user: {
                    account_type: 'employee',
                    employee_id: 10,
                    supplier_id: null,
                    employee: activeEmployee,
                    roles: ['Super Admin'],
                },
                hasStrictPermission: () => true,
            }),
            false
        )
    })
})

describe('Core Company Address — Exact-ID Lookup & Pagination', () => {
    it('finds exact company across paginated results without picking first item', async () => {
        const page1 = [
            { id: 1, code: 'PT-1', name: 'PT Satu', address: 'Alamat 1' },
            { id: 2, code: 'PT-2', name: 'PT Dua', address: 'Alamat 2' },
        ]
        const page2 = [
            { id: 15, code: 'PT-B', name: 'PT Beta', address: 'Jl. Beta No. 15\nKawasan B' },
        ]

        const calls = []
        const found = await resolveCompanyRecordById('15', {
            searchTerm: 'PT-B',
            searchCompaniesFn: async (term) => {
                calls.push(['search', term])
                // Simulate 5-result cap missing ID 15
                return { data: page1 }
            },
            getCompaniesFn: async (term, page) => {
                calls.push(['list', term, page])
                if (term === 'PT-B') {
                    return { data: [], meta: { current_page: 1, last_page: 1 } }
                }
                return page === 1
                    ? { data: page1, meta: { current_page: 1, last_page: 2 } }
                    : { data: page2, meta: { current_page: 2, last_page: 2 } }
            },
        })

        assert.equal(normalizeCompanyId(found?.id), 15)
        assert.equal(found?.address, 'Jl. Beta No. 15\nKawasan B')
        assert.ok(calls.some(([kind, term, page]) => kind === 'list' && term === '' && page === 2))
    })

    it('returns null when target company ID is absent instead of falling back to first company', async () => {
        const found = await resolveCompanyRecordById(999, {
            searchCompaniesFn: async () => ({ data: [{ id: 1, code: 'PT-1', address: 'Wrong' }] }),
            getCompaniesFn: async () => ({
                data: [{ id: 1, code: 'PT-1', address: 'Wrong' }],
                meta: { current_page: 1, last_page: 1 },
            }),
        })
        assert.equal(found, null)
    })
})

describe('Core Company Address — Purchasing Payload & Submit Error Contracts', () => {
    it('classifies direct_purchase_terms.delivery_address 422 without confusing it with reference errors', () => {
        const err = {
            response: {
                status: 422,
                data: {
                    message: 'Validation error',
                    errors: {
                        'direct_purchase_terms.delivery_address': [
                            'Alamat pengiriman perusahaan belum diisi. Hubungi admin Master Company.',
                        ],
                    },
                },
            },
        }
        const parsed = extractFirstReferenceSubmitError(err)
        assert.equal(parsed.isDeliveryAddressError, true)
        assert.equal(parsed.isReferenceError, false)
        assert.equal(parsed.key, 'direct_purchase_terms.delivery_address')
        assert.match(parsed.message, /Master Company/)

        assert.equal(
            extractDeliveryAddressSubmitError(err),
            'Alamat pengiriman perusahaan belum diisi. Hubungi admin Master Company.'
        )
    })

    it('omits delivery_address, company_id, and created_by from buildRfqDraftPayload', () => {
        const planPayload = buildRfqDraftPayload(
            {
                source_type: 'procurement_plan',
                procurement_plan_id: 12,
                title: 'Tender Material',
                issue_date: '2026-12-17',
                deadline_date: '2026-12-25',
                delivery_address: 'Should Not Be Sent',
                payment_terms_requested: 'Net 30',
                notes: 'Catatan',
            },
            [{ procurement_plan_item_id: 101, item_id: 5, item_name: 'Baut', unit_id: 1, target_quantity: '10', target_price: '5000' }],
            [{ id: 7, contact_person: 'Budi' }],
            [13]
        )
        assert.equal('delivery_address' in planPayload, false)
        assert.equal('company_id' in planPayload, false)
        assert.equal('created_by' in planPayload, false)

        const initialPayload = buildRfqDraftPayload(
            {
                source_type: 'initial_need',
                title: 'Kebutuhan Awal',
                issue_date: '2026-12-17',
                deadline_date: '2026-12-25',
                delivery_address: 'Should Not Be Sent',
                payment_terms_requested: '',
                notes: '',
            },
            [{ item_mode: 'custom', item_name: 'Jasa Kalibrasi', unit_id: 1, target_quantity: '1', target_price: '100000' }],
            [{ id: 7 }]
        )
        assert.equal('delivery_address' in initialPayload, false)
        assert.equal('company_id' in initialPayload, false)
        assert.equal('created_by' in initialPayload, false)
    })

    it('formats historical null address without hardcoded PT fallback', () => {
        assert.equal(formatDeliveryAddressDisplay(null), 'Belum dicantumkan')
        assert.equal(formatDeliveryAddressDisplay('   '), 'Belum dicantumkan')
        assert.equal(formatDeliveryAddressDisplay('Line 1\nLine 2'), 'Line 1\nLine 2')
    })

    it('removes hardcoded company/address fallbacks and v-html from target source files', () => {
        const filesToCheck = [
            'src/composables/purchasing/usePurchaseRequisitionForm.js',
            'src/composables/purchasing/useRfqCreateForm.js',
            'src/views/portal/supplier/SupplierRfqListView.vue',
            'src/components/purchasing/rfq/portal/SupplierRfqHeaderBanner.vue',
        ]
        const forbiddenStrings = [
            'PADMA SOODE INDONESIA',
            'Plant PT Padma Soode Indonesia',
            'Pabrik Bekasi (FOB Destination)',
            'Kawasan Industri Bekasi',
        ]

        for (const rel of filesToCheck) {
            const content = fs.readFileSync(path.join(rootDir, rel), 'utf8')
            for (const forbidden of forbiddenStrings) {
                assert.equal(
                    content.includes(forbidden),
                    false,
                    `${rel} must not contain hardcoded fallback "${forbidden}"`
                )
            }
        }

        const poDetailSrc = fs.readFileSync(
            path.join(rootDir, 'src/components/purchasing/order/PurchaseOrderDetail.vue'),
            'utf8'
        )
        assert.equal(poDetailSrc.includes('v-model="editForm.delivery_address"'), false)

        for (const comp of [
            'src/components/purchasing/CompanyDeliveryAddressPreview.vue',
            'src/components/purchasing/SubmissionHistoryPanel.vue',
        ]) {
            const src = fs.readFileSync(path.join(rootDir, comp), 'utf8')
            assert.equal(src.includes('v-html'), false, `${comp} must not use v-html`)
        }
    })
})

describe('Core Company Address — Composable Cache, Refresh & Inactive PT Regressions', () => {
    it('preserves fresher refreshed address in sessionCache when returning with stale relation snapshot', async () => {
        let apiCalls = 0
        const preview = useCompanyDeliveryAddress({
            searchCompaniesFn: async () => ({ data: [] }),
            getCompaniesFn: async () => {
                apiCalls += 1
                return {
                    data: [{ id: 1, code: 'PT-A', name: 'PT Alpha', address: 'Alamat Baru\nGedung B', is_active: true }],
                    meta: { current_page: 1, last_page: 1 },
                }
            },
        })

        const staleRelation = { id: 1, code: 'PT-A', name: 'PT Alpha', address: null, is_active: true }

        // Initial load from stale relation -> missing
        await preview.loadForCompany(1, { company: staleRelation })
        assert.equal(preview.status.value, 'missing')
        assert.equal(preview.address.value, null)

        // Explicit refresh fetches updated address from API -> resolved
        await preview.refresh()
        assert.equal(apiCalls, 1)
        assert.equal(preview.status.value, 'resolved')
        assert.equal(preview.address.value, 'Alamat Baru\nGedung B')

        // Switch source / reset and return with stale relation -> MUST stay resolved from sessionCache!
        preview.reset()
        assert.equal(preview.status.value, 'unselected')
        await preview.loadForCompany(1, { company: staleRelation })
        assert.equal(preview.status.value, 'resolved')
        assert.equal(preview.address.value, 'Alamat Baru\nGedung B')
        assert.equal(apiCalls, 1)
    })

    it('handles failed refresh and recovers cleanly on retry without reverting to stale relation', async () => {
        let attempt = 0
        const preview = useCompanyDeliveryAddress({
            searchCompaniesFn: async () => ({ data: [] }),
            getCompaniesFn: async () => {
                attempt += 1
                if (attempt === 1) {
                    throw new Error('Network timeout')
                }
                return {
                    data: [{ id: 2, code: 'PT-B', name: 'PT Beta', address: 'Alamat Retry Sukses', is_active: true }],
                    meta: { current_page: 1, last_page: 1 },
                }
            },
        })

        await preview.loadForCompany(2, {
            company: { id: 2, code: 'PT-B', name: 'PT Beta', address: null, is_active: true },
        })
        assert.equal(preview.status.value, 'missing')

        // First refresh fails -> error state
        await preview.refresh()
        assert.equal(preview.status.value, 'error')
        assert.equal(preview.address.value, null)

        // Second refresh succeeds -> resolved
        await preview.refresh()
        assert.equal(preview.status.value, 'resolved')
        assert.equal(preview.address.value, 'Alamat Retry Sukses')
    })

    it('treats inactive company (is_active: false) as inactive rather than resolved, and resolves once reactivated', async () => {
        let companyActive = false
        const preview = useCompanyDeliveryAddress({
            searchCompaniesFn: async () => ({ data: [] }),
            getCompaniesFn: async () => ({
                data: [
                    { id: 3, code: 'PT-INACTIVE', name: 'PT Nonaktif', address: 'Alamat Nonaktif', is_active: companyActive },
                ],
                meta: { current_page: 1, last_page: 1 },
            }),
        })

        await preview.loadForCompany(3)
        assert.equal(preview.status.value, 'inactive')
        assert.equal(preview.isInactiveCompany.value, true)
        assert.equal(preview.address.value, null)

        // Reactivate company and refresh -> resolved
        companyActive = true
        await preview.refresh()
        assert.equal(preview.status.value, 'resolved')
        assert.equal(preview.isInactiveCompany.value, false)
        assert.equal(preview.address.value, 'Alamat Nonaktif')
    })
})

describe('Core Company Address — Approval Decision HTTP 401/403/404 Propagation', () => {
    it('propagates 401, 403, and 404 from processApprovalDecision and resubmitDocument without mock success', async () => {
        const originalAdapter = api.defaults.adapter
        try {
            for (const status of [401, 403, 404]) {
                api.defaults.adapter = async (config) => {
                    const err = new Error(`HTTP ${status}`)
                    err.response = { status, data: { message: `Denied ${status}` }, config }
                    throw err
                }

                await assert.rejects(
                    () => processApprovalDecision(101, { decision: 'revision', notes: 'Periksa kembali' }),
                    (err) => err?.response?.status === status
                )

                await assert.rejects(
                    () => resubmitDocument(101, { notes: 'Resubmit' }),
                    (err) => err?.response?.status === status
                )
            }
        } finally {
            api.defaults.adapter = originalAdapter
        }
    })
})
