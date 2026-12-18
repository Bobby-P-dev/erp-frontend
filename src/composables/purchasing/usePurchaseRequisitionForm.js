import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useCompanyDeliveryAddress } from '@/composables/useCompanyDeliveryAddress.js'
import { normalizeCompanyId } from '@/utils/companyAddress.js'
import {
    createPurchaseRequisition,
    showPurchaseRequisition,
    updatePurchaseRequisition,
    getPurchaseRequisitionQuotationUploadCapabilities,
    initiatePurchaseRequisitionQuotationUpload,
    completePurchaseRequisitionQuotationUpload,
} from '@/services/purchaseRequisitionServices.js'
import { getCompanies } from '@/services/companyServices.js'
import { searchItems } from '@/services/itemServices.js'
import { searchUnits } from '@/services/unitServices.js'
import {
    getApprovalConfigurations,
    getApprovalOptions
} from '@/services/approvalServices.js'
import { searchAccountingCategories } from '@/services/accountingCategoryServices.js'
import { searchAccountingSubcategories } from '@/services/accountingSubcategoryServices.js'
import { searchAccountingAccounts } from '@/services/accountingAccountServices.js'
import { searchCurrencies } from '@/services/currencyServices.js'
import { showLoading, showSuccess, showError, showConfirm, showToast, closeSwal } from '@/utils/swal.js'
import {
    REFERENCE_SOURCE_TYPES,
    isDirectPurchaseReferenceWithinLimit,
    validateQuotationPdfFile,
    resolveReferenceSourcePayload,
    isReferenceSourceErrorKey,
} from '@/utils/purchaseRequisitionReference.js'
import {
    PRESIGNED_UPLOAD_STAGES,
    PRESIGNED_STAGE_MESSAGES,
    buildPresignedContextKey,
    computeFileSha256,
    generateClientRequestId,
    isIsoTimestampExpired,
    parseRetryAfterSeconds,
    sanitizeSensitiveErrorMessage,
    uploadFileToPresignedPost,
} from '@/utils/presignedQuotationUpload.js'

export function usePurchaseRequisitionForm() {
    const router = useRouter()
    const route = useRoute()
    const authStore = useAuthStore()

    // Edit mode state
    const editPrId = computed(() => route.params.id ? Number(route.params.id) : null)
    const isEditMode = computed(() => Boolean(editPrId.value))
    const existingPrNumber = ref('')
    const existingPrStatus = ref('')
    const latestRevisionAction = ref(null)
    const existingRequester = ref(null)
    const existingCompany = ref(null)
    const existingDivision = ref(null)
    const isLoadingPr = ref(false)
    const stepErrorSummary = ref('')

    // Presigned PDF upload & save-recovery state (strictly in-memory per composable instance)
    const pdfUploadStage = ref(PRESIGNED_UPLOAD_STAGES.IDLE)
    const pdfUploadStageMessage = computed(() => PRESIGNED_STAGE_MESSAGES[pdfUploadStage.value] || '')
    const pdfUploadError = ref('')
    const pdfRetryState = ref(null)
    const isConfirmingSubmit = ref(false)
    const pendingSaveSnapshot = ref(null)
    const isSaveRecoveryLocked = computed(() => Boolean(pendingSaveSnapshot.value))
    let activeUploadSession = null
    let lockedPresignedFile = null
    let lockedPresignedContextKey = ''
    let uploadAbortController = null
    let uploadRunToken = 0
    let activeSubmitToken = 0
    let retryAfterUntilMs = 0
    let isFormUnmounted = false
    let saveRequestInFlight = false
    let lastAttemptedActionType = 'draft'

    // Wizard state
    const currentStep = ref(1)
    const TOTAL_STEPS = 3
    const showWorkflowPreview = ref(false)

    // Master data state
    const isLoadingMeta = ref(false)
    const isSubmitting = ref(false)
    const companies = ref([])
    const divisions = ref([])
    const availableConfigs = ref([])
    const itemsCatalog = ref([])
    const unitsList = ref([])

    // Accounting master options (cache)
    const accountingCategories = ref([])
    const accountingSubcategories = ref([])
    const accountingAccounts = ref([])

    const errors = ref({})

    // Today & nextWeek dates (YYYY-MM-DD)
    const today = new Date().toISOString().split('T')[0]
    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]

    function createEmptyItemRow() {
        const defaultUnitId = unitsList.value.find(u => u.code?.toUpperCase() === 'PCS' || u.name?.toUpperCase() === 'PCS')?.id || unitsList.value[0]?.id || null
        return {
            _uid: `item_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
            entry_mode: 'catalog', // 'catalog' | 'custom'
            item_id: null,
            item_name: '',
            detail_name: '',
            unit_id: defaultUnitId,
            quantity: 1,
            estimated_price: '',
            reference_url: '',
            notes: '',
            accounting_category_id: null,
            accounting_subcategory_id: null,
            accounting_account_id: null,
            showAccounting: false,
            showDetails: false
        }
    }

    // Main Form Model
    const form = ref({
        procurement_route: 'standard',
        direct_supplier_id: null,
        direct_supplier_name: '',
        direct_purchase_terms: { payment_terms: '', reference: '' },
        reference_source_mode: REFERENCE_SOURCE_TYPES.NONE,
        reference_po_id: null,
        reference_po_number: '',
        reference_po_can_open: false,
        reference_note: '',
        reference_quotation_file: null,
        reference_local_file: null,
        reference_remove_quotation_file: false,
        reference_source_unavailable: '',
        company_id: null,
        division_id: null,
        requester_id: null,
        request_date: today,
        required_date: nextWeek,
        purpose: '',
        notes: '',
        approval_configuration_id: null,
        currency: 'IDR',
        exchange_rate: 1,
        items: [
            createEmptyItemRow()
        ]
    })

    const initialReferenceSnapshot = ref(null)

    const hydrateReferenceSourceFromPr = (pr) => {
        const refSrc = pr?.reference_source || null
        const mode = refSrc?.type || REFERENCE_SOURCE_TYPES.NONE
        form.value.reference_source_mode = mode
        form.value.reference_po_id = refSrc?.purchase_order?.id ? Number(refSrc.purchase_order.id) : null
        form.value.reference_po_number = refSrc?.purchase_order?.number || ''
        form.value.reference_po_can_open = Boolean(refSrc?.purchase_order?.can_open)
        form.value.reference_note = refSrc?.note || ''
        form.value.reference_quotation_file = refSrc?.quotation_file || null
        form.value.reference_local_file = null
        form.value.reference_remove_quotation_file = false

        if (mode === REFERENCE_SOURCE_TYPES.PURCHASE_ORDER && !refSrc?.purchase_order) {
            form.value.reference_source_unavailable = 'PO referensi sebelumnya tidak lagi tersedia atau di luar akses akun ini. Pilih PO lain atau ubah sumber referensi.'
        } else if (mode === REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION && !refSrc?.quotation_file && pr?.status !== 'draft') {
            form.value.reference_source_unavailable = 'PDF penawaran sebelumnya tidak tersedia atau tidak dapat diakses. Unggah PDF baru atau ubah sumber referensi.'
        } else {
            form.value.reference_source_unavailable = ''
        }

        initialReferenceSnapshot.value = {
            companyId: pr?.company_id || pr?.company?.id || form.value.company_id || null,
            supplierId: pr?.direct_supplier_id || form.value.direct_supplier_id || null,
            mode,
            poId: form.value.reference_po_id,
            note: form.value.reference_note,
        }
    }

    // Computeds for Select Options
    const companyOptions = computed(() => {
        return companies.value.map(c => ({
            value: c.id,
            label: c.code ? `${c.name} (${c.code})` : c.name
        }))
    })

    const divisionOptions = computed(() => {
        return divisions.value.map(d => ({
            value: d.id,
            label: d.code ? `${d.name} (${d.code})` : d.name
        }))
    })

    const approvalConfigOptions = computed(() => {
        const list = availableConfigs.value.map(cfg => ({
            value: cfg.id,
            label: `${cfg.name} (${cfg.code})`,
            subtitle: `${cfg.levels?.length || 0} Level Persetujuan`
        }))
        return [
            { value: null, label: 'Otomatis (Sesuai Alur Perusahaan & Divisi)', subtitle: 'Sistem memilih alur aktif' },
            ...list
        ]
    })

    const selectedWorkflow = computed(() => {
        if (form.value.approval_configuration_id) {
            return availableConfigs.value.find(c => c.id === form.value.approval_configuration_id) || null
        }
        return availableConfigs.value.find(c => c.is_default) || availableConfigs.value[0] || null
    })

    const getApproverDisplay = (lvl) => {
        if (!lvl) return ''
        switch (lvl.approver_scope) {
            case 'department_head':
                return 'Department Head (Atasan Divisi)'
            case 'role_only':
                return lvl.role?.name ? `Role: ${lvl.role.name}` : (lvl.role_id ? `Role #${lvl.role_id}` : 'Role Khusus')
            case 'role_and_division':
                return lvl.role?.name ? `Role ${lvl.role.name} (${lvl.division?.name || 'Divisi Pemohon'})` : 'Role Divisi'
            case 'job_level_and_division':
                return lvl.job_level?.name ? `Level: ${lvl.job_level.name}` : (lvl.job_level_id ? `Job Level #${lvl.job_level_id}` : 'Job Level Divisi')
            case 'position_and_division':
                return lvl.position?.name ? `Jabatan: ${lvl.position.name}` : (lvl.position_id ? `Posisi #${lvl.position_id}` : 'Posisi Divisi')
            case 'specific_user':
                return lvl.specific_user?.name || lvl.user?.name || (lvl.specific_user_id ? `User #${lvl.specific_user_id}` : 'User Spesifik')
            default:
                return lvl.approver_scope_label || String(lvl.approver_scope || '').replace(/_/g, ' ')
        }
    }

    const selectedWorkflowLevels = computed(() => {
        if (!selectedWorkflow.value?.levels || !Array.isArray(selectedWorkflow.value.levels)) {
            return []
        }
        const sorted = [...selectedWorkflow.value.levels].sort((a, b) => (a.step_order || 0) - (b.step_order || 0))
        const totalTiers = sorted.length
        return sorted.map((lvl, idx) => {
            const order = lvl.step_order || idx + 1
            let tierBadge = `Tahap ${order}`
            if (order === 1) tierBadge = `Tahap 1 (Awal)`
            else if (order === totalTiers) tierBadge = `Tahap ${order} (Final)`

            return {
                ...lvl,
                id: lvl.id || idx + 1,
                step_order: order,
                step_name: lvl.step_name || `Persetujuan Tingkat ${order}`,
                assignee_label: getApproverDisplay(lvl),
                approver_name: getApproverDisplay(lvl),
                status_label: tierBadge,
                approval_mode: lvl.approval_mode || 'any'
            }
        })
    })

    const formatDisplayDate = (dateStr) => {
        if (!dateStr) return '-'
        const date = new Date(dateStr)
        if (isNaN(date.getTime())) return dateStr
        return new Intl.DateTimeFormat('id-ID', {
            day: 'numeric',
            month: 'short',
            year: 'numeric'
        }).format(date)
    }

    const itemOptions = computed(() => {
        return itemsCatalog.value.map(i => ({
            value: i.id,
            label: `${i.code} - ${i.name}`,
            subtitle: i.item_type || ''
        }))
    })

    const unitOptions = computed(() => {
        return unitsList.value.map(u => ({
            value: u.id,
            label: `${u.code} - ${u.name}`
        }))
    })

    const accountingCategoryOptions = computed(() => {
        return accountingCategories.value.map(c => ({
            value: c.id,
            label: `${c.code} - ${c.name}`
        }))
    })

    const accountingSubcategoryOptions = computed(() => {
        return accountingSubcategories.value.map(s => ({
            value: s.id,
            label: `${s.code} - ${s.name}`,
            categoryId: s.accounting_category_id || s.category?.id || null
        }))
    })

    const accountingAccountOptions = computed(() => {
        return accountingAccounts.value.map(a => ({
            value: a.id,
            label: `${a.code} - ${a.name}`,
            subcategoryId: a.accounting_subcategory_id || a.subcategory?.id || null
        }))
    })

    // Summary metrics
    const totalQuantity = computed(() => {
        return form.value.items.reduce((sum, row) => sum + (Number(row.quantity) || 0), 0)
    })

    const totalEstimatedAmount = computed(() => {
        return form.value.items.reduce((sum, row) => {
            const qty = Number(row.quantity) || 0
            const price = Number(row.estimated_price) || 0
            return sum + (qty * price)
        }, 0)
    })

    const totalEstimatedAmountInBase = computed(() => {
        const rate = Number(form.value.exchange_rate) || 1
        return Math.round(totalEstimatedAmount.value * rate)
    })

    const currenciesList = ref([])
    const isLoadingCurrencies = ref(false)

    const fetchCurrenciesList = async () => {
        try {
            isLoadingCurrencies.value = true
            const res = await searchCurrencies('', 100)
            if (res.data && res.data.length > 0) {
                currenciesList.value = res.data
            } else {
                currenciesList.value = [
                    { code: 'IDR', name: 'Indonesian Rupiah', symbol: 'Rp', exchange_rate: 1, is_base: true },
                    { code: 'USD', name: 'US Dollar', symbol: '$', exchange_rate: 16250, is_base: false },
                    { code: 'EUR', name: 'Euro', symbol: '€', exchange_rate: 17500, is_base: false },
                    { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$', exchange_rate: 12100, is_base: false }
                ]
            }
        } catch {
            currenciesList.value = [
                { code: 'IDR', name: 'Indonesian Rupiah', symbol: 'Rp', exchange_rate: 1, is_base: true },
                { code: 'USD', name: 'US Dollar', symbol: '$', exchange_rate: 16250, is_base: false }
            ]
        } finally {
            isLoadingCurrencies.value = false
        }
    }

    watch(() => form.value.currency, (newCode) => {
        const found = currenciesList.value.find(c => c.code === newCode)
        if (found) {
            form.value.exchange_rate = found.exchange_rate || 1
        }
    })

    const daysUntilRequired = computed(() => {
        if (!form.value.request_date || !form.value.required_date) return null
        const reqDate = new Date(form.value.request_date)
        const dueDate = new Date(form.value.required_date)
        const diffTime = dueDate.getTime() - reqDate.getTime()
        return Math.ceil(diffTime / (1000 * 60 * 60 * 24))
    })

    // Computed display helpers for Employee info
    const employeeName = computed(() => {
        if (isEditMode.value && existingRequester.value?.name) {
            return existingRequester.value.name
        }
        return authStore.profile?.name || authStore.user?.name || 'Karyawan Pemohon'
    })

    const employeeNik = computed(() => {
        return authStore.profile?.nik ? `NIK: ${authStore.profile.nik}` : 'Profil Karyawan'
    })

    const employeePosition = computed(() => {
        if (isEditMode.value && existingRequester.value) {
            return existingRequester.value.position?.name || existingRequester.value.job_level?.name || 'Staff'
        }
        return authStore.profile?.position?.name || authStore.profile?.job_level?.name || 'Staff'
    })

    const employeeCompanyName = computed(() => {
        const cid = normalizeCompanyId(form.value.company_id)
        if (isEditMode.value && (existingCompany.value?.name || cid)) {
            return existingCompany.value?.name
                || companies.value.find(c => normalizeCompanyId(c.id) === cid)?.name
                || 'Belum ditentukan'
        }
        return authStore.profile?.company?.name
            || companies.value.find(c => normalizeCompanyId(c.id) === cid)?.name
            || 'Belum ditentukan'
    })

    const employeeDivisionName = computed(() => {
        const did = Number(form.value.division_id) || null
        if (isEditMode.value && (existingDivision.value?.name || did)) {
            return existingDivision.value?.name
                || divisions.value.find(d => Number(d.id) === did)?.name
                || 'Belum ditentukan'
        }
        return authStore.profile?.division?.name
            || divisions.value.find(d => Number(d.id) === did)?.name
            || 'Belum ditentukan'
    })

    // Company delivery address preview for direct_supplier route
    const deliveryAddressPreview = useCompanyDeliveryAddress()

    const findKnownCompanyObject = (companyId) => {
        const targetId = normalizeCompanyId(companyId)
        if (!targetId) return null
        const candidates = [
            existingCompany.value,
            authStore.profile?.company,
            authStore.user?.employee?.company,
            ...companies.value,
        ]
        return candidates.find(c => c && normalizeCompanyId(c.id) === targetId) || null
    }

    const syncDeliveryAddressPreview = async ({ forceRefresh = false } = {}) => {
        if (form.value.procurement_route !== 'direct_supplier') {
            deliveryAddressPreview.reset()
            return
        }
        const targetId = normalizeCompanyId(form.value.company_id)
        if (!targetId) {
            deliveryAddressPreview.reset()
            return
        }
        const known = findKnownCompanyObject(targetId)
        await deliveryAddressPreview.loadForCompany(targetId, {
            company: forceRefresh ? null : known,
            companyName: known?.name || '',
            companyCode: known?.code || '',
            forceRefresh,
        })
    }

    const refreshDeliveryAddress = async () => {
        if (errors.value['direct_purchase_terms.delivery_address']) {
            delete errors.value['direct_purchase_terms.delivery_address']
        }
        return syncDeliveryAddressPreview({ forceRefresh: true })
    }

    watch(
        () => authStore.user?.id,
        (newUserId, oldUserId) => {
            if (newUserId !== oldUserId) {
                deliveryAddressPreview.clearCache()
                if (!newUserId) {
                    deliveryAddressPreview.reset()
                }
            }
        }
    )

    watch(
        () => [form.value.procurement_route, form.value.company_id],
        ([routeVal, companyId], oldValues = []) => {
            const [, oldCompanyId] = Array.isArray(oldValues) ? oldValues : []
            if (companyId !== oldCompanyId && errors.value['direct_purchase_terms.delivery_address']) {
                delete errors.value['direct_purchase_terms.delivery_address']
            }
            if (routeVal === 'direct_supplier' && companyId) {
                syncDeliveryAddressPreview()
            } else {
                deliveryAddressPreview.reset()
            }
        },
        { immediate: true }
    )

    // Fetch existing PR data for edit mode
    const fetchExistingPr = async (id) => {
        try {
            isLoadingPr.value = true
            showLoading('Memuat data PR...', 'Mengambil detail dokumen draft')
            const response = await showPurchaseRequisition(id)
            const pr = response.data || {}

            if (pr.source?.type === 'rfq_quotation') {
                await showError('Gunakan detail PR', 'PR dari penawaran diubah melalui tombol Ubah pengajuan di detail PR agar harga dan alokasi sumber tetap terjaga.')
                router.push({ name: 'user.purchasing.requisitions' })
                return
            }

            if (!(pr.can_be_edited ?? ['draft', 'revision_requested'].includes(pr.status))) {
                await showError(
                    'Tidak Dapat Mengedit',
                    `PR ${pr.pr_number || ''} sudah mendapat persetujuan atau tidak dapat diubah oleh akun ini. Muat ulang daftar untuk memeriksa status terbaru.`
                )
                router.push({ name: 'user.purchasing.requisitions' })
                return
            }

            existingPrStatus.value = pr.status || ''
            existingPrNumber.value = pr.pr_number || ''
            existingRequester.value = pr.requester || null
            existingCompany.value = pr.company || null
            existingDivision.value = pr.division || null

            if (pr.status === 'revision_requested' && pr.approval_request?.actions) {
                const revAction = pr.approval_request.actions
                    .filter(a => a.action === 'revision' || a.action === 'request_revision')
                    .sort((a, b) => new Date(b.acted_at || 0) - new Date(a.acted_at || 0))[0]
                latestRevisionAction.value = revAction || null
            } else {
                latestRevisionAction.value = null
            }

            form.value.company_id = pr.company_id || pr.company?.id || null
            form.value.procurement_route = pr.procurement_route || 'standard'
            form.value.direct_supplier_id = pr.direct_supplier_id || null
            form.value.direct_supplier_name = pr.direct_supplier?.name || ''
            form.value.direct_purchase_terms = {
                payment_terms: pr.direct_purchase_terms?.payment_terms || '',
                reference: pr.direct_purchase_terms?.reference || '',
            }
            hydrateReferenceSourceFromPr(pr)
            form.value.requester_id = pr.requester_id || pr.requester?.id || authStore.user?.id || null
            form.value.request_date = pr.request_date ? String(pr.request_date).split('T')[0] : today
            form.value.required_date = pr.required_date ? String(pr.required_date).split('T')[0] : nextWeek
            form.value.purpose = pr.purpose || ''
            form.value.notes = pr.notes || ''
            form.value.approval_configuration_id = pr.approval_request?.configuration_id || null
            form.value.currency = pr.currency || 'IDR'
            form.value.exchange_rate = Number(pr.exchange_rate) || 1

            if (form.value.company_id) {
                await fetchDivisionsForCompany(form.value.company_id)
                form.value.division_id = pr.division_id || pr.division?.id || null
                await fetchApprovalConfigs()
            }

            if (Array.isArray(pr.items) && pr.items.length > 0) {
                form.value.items = pr.items.map((item, idx) => ({
                    _uid: `item_${Date.now()}_${idx}_${Math.random().toString(36).substr(2, 5)}`,
                    entry_mode: item.item_id ? 'catalog' : 'custom',
                    item_id: item.item_id || null,
                    item_name: item.item_name || item.item?.name || '',
                    detail_name: item.detail_name || '',
                    unit_id: item.unit_id || item.unit?.id || null,
                    quantity: Number(item.quantity) || 1,
                    estimated_price: item.estimated_price !== null && item.estimated_price !== undefined ? item.estimated_price : '',
                    reference_url: item.reference_url || '',
                    notes: item.notes || '',
                    accounting_category_id: item.accounting_category_id || null,
                    accounting_subcategory_id: item.accounting_subcategory_id || null,
                    accounting_account_id: item.accounting_account_id || null,
                    showAccounting: Boolean(item.accounting_category_id || item.accounting_subcategory_id || item.accounting_account_id),
                    showDetails: Boolean(item.detail_name || item.reference_url || item.notes)
                }))
            } else {
                form.value.items = [createEmptyItemRow()]
            }

            closeSwal()
        } catch (err) {
            console.error('Failed to load existing PR:', err)
            showError('Gagal Memuat PR', 'Data Purchase Requisition tidak ditemukan atau terjadi kesalahan server.', err)
            router.push({ name: 'user.purchasing.requisitions' })
        } finally {
            isLoadingPr.value = false
        }
    }

    // Fetch initial master data
    const fetchInitialMetadata = async () => {
        try {
            isLoadingMeta.value = true
            
            const companiesRes = await getCompanies('', 1)
            companies.value = companiesRes.data || []

            if (!isEditMode.value) {
                if (authStore.user?.id) {
                    form.value.requester_id = authStore.user.id
                }

                const userCompanyId = normalizeCompanyId(
                    authStore.profile?.company?.id
                    || authStore.profile?.company_id
                    || authStore.user?.employee?.company_id
                )
                if (userCompanyId) {
                    form.value.company_id = userCompanyId
                }

                const userDivId = authStore.profile?.division?.id
                    || authStore.profile?.division_id
                    || authStore.user?.employee?.division_id
                    || null
                if (userDivId) {
                    form.value.division_id = userDivId
                }
            }

            await Promise.all([
                fetchItemsSearch(''),
                fetchUnitsSearch(''),
                fetchAccountingCategoriesSearch(''),
                fetchAccountingSubcategoriesSearch(''),
                fetchAccountingAccountsSearch(''),
                fetchApprovalConfigs()
            ])

            if (isEditMode.value) {
                await fetchExistingPr(editPrId.value)
            } else if (form.value.company_id) {
                await fetchDivisionsForCompany(form.value.company_id)
            }
        } catch (err) {
            console.error('Failed to load initial metadata:', err)
            showError('Gagal Memuat Data!', 'Tidak dapat memuat data referensi awal pengadaan.', err)
        } finally {
            isLoadingMeta.value = false
        }
    }

    watch(() => authStore.profile, (newProfile) => {
        if (isEditMode.value) return
        if (newProfile) {
            const cId = newProfile.company?.id || newProfile.company_id
            if (cId) form.value.company_id = cId
            const dId = newProfile.division?.id || newProfile.division_id
            if (dId) form.value.division_id = dId
        }
    }, { immediate: true })

    let divisionRequestSeq = 0
    let approvalConfigRequestSeq = 0

    const fetchDivisionsForCompany = async (companyId) => {
        const seq = ++divisionRequestSeq
        if (!companyId) {
            divisions.value = []
            return
        }

        try {
            const optsRes = await getApprovalOptions({ company_id: companyId })
            if (seq !== divisionRequestSeq) return
            const opts = optsRes.data || {}
            divisions.value = opts.divisions || opts.division || []

            if (!isEditMode.value) {
                const userDivId = authStore.profile?.division?.id || authStore.profile?.division_id
                if (userDivId) {
                    form.value.division_id = userDivId
                } else if (divisions.value.length > 0 && !form.value.division_id) {
                    form.value.division_id = divisions.value[0].id
                }
            }
        } catch (err) {
            if (seq !== divisionRequestSeq) return
            console.error('Failed to load divisions:', err)
        }
    }

    watch(() => form.value.company_id, async (newCompanyId) => {
        if (newCompanyId && !isLoadingPr.value) {
            await fetchDivisionsForCompany(newCompanyId)
            await fetchApprovalConfigs()
        }
    })

    const fetchApprovalConfigs = async () => {
        const seq = ++approvalConfigRequestSeq
        const requestedCompanyId = form.value.company_id || undefined
        try {
            const res = await getApprovalConfigurations({
                document_type: 'purchase_requisition',
                is_active: true,
                company_id: requestedCompanyId
            })
            if (seq !== approvalConfigRequestSeq) return
            if (res.data && res.data.length > 0) {
                availableConfigs.value = res.data
            } else {
                const fallbackRes = await getApprovalConfigurations({
                    document_type: 'purchase_requisition',
                    is_active: true
                })
                if (seq !== approvalConfigRequestSeq) return
                availableConfigs.value = fallbackRes.data || []
            }
        } catch (err) {
            if (seq !== approvalConfigRequestSeq) return
            console.error('Failed to load approval configurations:', err)
        }
    }

    const fetchItemsSearch = async (query = '') => {
        try {
            const res = await searchItems(query, 30)
            itemsCatalog.value = res.data || []
        } catch (err) {
            console.error('Failed to search items:', err)
        }
    }

    const fetchUnitsSearch = async (query = '') => {
        try {
            const res = await searchUnits(query, 30)
            unitsList.value = res.data || []

            const defaultUnitId = unitsList.value.find(u => u.code?.toUpperCase() === 'PCS' || u.name?.toUpperCase() === 'PCS')?.id || unitsList.value[0]?.id || null
            if (defaultUnitId) {
                form.value.items.forEach(row => {
                    if (!row.unit_id) {
                        row.unit_id = defaultUnitId
                    }
                })
            }
        } catch (err) {
            console.error('Failed to search units:', err)
        }
    }

    const mergeUniqueById = (existing, incoming) => {
        const map = new Map()
        ;(existing || []).forEach(item => {
            if (item && item.id !== undefined) map.set(item.id, item)
        })
        ;(incoming || []).forEach(item => {
            if (item && item.id !== undefined) map.set(item.id, item)
        })
        return Array.from(map.values())
    }

    const fetchAccountingCategoriesSearch = async (query = '') => {
        try {
            const res = await searchAccountingCategories(query)
            accountingCategories.value = mergeUniqueById(accountingCategories.value, res.data || [])
        } catch (err) {
            console.error('Failed to search accounting categories:', err)
        }
    }

    const fetchAccountingSubcategoriesSearch = async (query = '', categoryId = '') => {
        try {
            const res = await searchAccountingSubcategories(query, categoryId || '')
            accountingSubcategories.value = mergeUniqueById(accountingSubcategories.value, res.data || [])
        } catch (err) {
            console.error('Failed to search accounting subcategories:', err)
        }
    }

    const fetchAccountingAccountsSearch = async (query = '', subcategoryId = '') => {
        try {
            const res = await searchAccountingAccounts(query, subcategoryId || '')
            accountingAccounts.value = mergeUniqueById(accountingAccounts.value, res.data || [])
        } catch (err) {
            console.error('Failed to search accounting accounts:', err)
        }
    }

    const handleItemChange = (row, itemId) => {
        if (!itemId) return
        const selected = itemsCatalog.value.find(i => i.id === itemId)
        if (!selected) return

        if (selected.unit_id) {
            row.unit_id = selected.unit_id
        } else if (selected.unit?.id) {
            row.unit_id = selected.unit.id
        }

        if (selected.accounting_category_id) {
            row.accounting_category_id = selected.accounting_category_id
            row.showAccounting = true
        }
        if (selected.accounting_subcategory_id) {
            row.accounting_subcategory_id = selected.accounting_subcategory_id
        }
        if (selected.accounting_account_id) {
            row.accounting_account_id = selected.accounting_account_id
        }
    }

    const addItemRow = () => {
        form.value.items.push(createEmptyItemRow())
    }

    const removeItemRow = (index) => {
        if (form.value.items.length <= 1) return
        form.value.items.splice(index, 1)
    }

    // Touched tracking
    const touchedFields = ref(new Set())

    const markTouched = (field) => {
        touchedFields.value.add(field)
        if (field === 'purpose' && form.value.purpose && form.value.purpose.trim()) {
            delete errors.value.purpose
        }
        if (field === 'required_date' && form.value.required_date) {
            delete errors.value.required_date
        }
    }

    const isFieldTouched = (field) => {
        return touchedFields.value.has(field)
    }

    const getFieldError = (field) => {
        return isFieldTouched(field) ? (errors.value[field] || '') : ''
    }

    const getItemError = (index, field) => {
        const key = `items.${index}.${field}`
        return isFieldTouched(key) ? (errors.value[key] || '') : ''
    }

    const markItemTouched = (index, field) => {
        const key = `items.${index}.${field}`
        touchedFields.value.add(key)
        const item = form.value.items[index]
        if (item && errors.value[key]) {
            if (field === 'item_id' && item.item_id) delete errors.value[key]
            if (field === 'item_name' && item.item_name && item.item_name.trim()) delete errors.value[key]
            if (field === 'unit_id' && item.unit_id) delete errors.value[key]
            if (field === 'quantity' && Number(item.quantity) > 0) delete errors.value[key]
            if (field === 'estimated_price' && Number(item.estimated_price) > 0) delete errors.value[key]
        }
    }

    watch(
        () => [form.value.procurement_route, form.value.direct_supplier_id],
        ([route, supplierId]) => {
            if (route === 'standard' || supplierId) {
                delete errors.value.direct_supplier_id
            }
        }
    )

    watch(
        errors,
        (currentErrors) => {
            if (Object.keys(currentErrors || {}).length === 0) {
                stepErrorSummary.value = ''
            }
        },
        { deep: true }
    )

    const markStepTouched = (step) => {
        if (step === 1) {
            touchedFields.value.add('direct_supplier_id')
            touchedFields.value.add('purpose')
            touchedFields.value.add('required_date')
        } else if (step === 2) {
            form.value.items.forEach((_, idx) => {
                touchedFields.value.add(`items.${idx}.item_id`)
                touchedFields.value.add(`items.${idx}.item_name`)
                touchedFields.value.add(`items.${idx}.unit_id`)
                touchedFields.value.add(`items.${idx}.quantity`)
                touchedFields.value.add(`items.${idx}.estimated_price`)
                touchedFields.value.add(`items.${idx}.detail_name`)
                touchedFields.value.add(`items.${idx}.reference_url`)
                touchedFields.value.add(`items.${idx}.notes`)
            })
        }
    }

    const validateForm = (actionType = 'submit') => {
        const errs = {}
        if (form.value.procurement_route === 'direct_supplier' && !form.value.direct_supplier_id) {
            errs.direct_supplier_id = 'Pilih supplier tujuan terlebih dahulu.'
        }
        if (form.value.procurement_route === 'direct_supplier') {
            const refMode = form.value.reference_source_mode || REFERENCE_SOURCE_TYPES.NONE
            if (refMode === REFERENCE_SOURCE_TYPES.NONE) {
                if (!isDirectPurchaseReferenceWithinLimit(form.value.direct_purchase_terms?.reference)) {
                    errs['direct_purchase_terms.reference'] = 'Referensi harga / PO maksimal 255 karakter.'
                }
            } else {
                if (!isDirectPurchaseReferenceWithinLimit(form.value.reference_note)) {
                    errs['reference_source.note'] = 'Catatan referensi maksimal 255 karakter.'
                }
                if (refMode === REFERENCE_SOURCE_TYPES.PURCHASE_ORDER && actionType === 'submit' && !form.value.reference_po_id) {
                    errs['reference_source.po_id'] = 'Pilih PO sebelumnya terlebih dahulu sebelum mengajukan PR.'
                }
                if (refMode === REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION) {
                    if (form.value.reference_local_file) {
                        const pdfCheck = validateQuotationPdfFile(form.value.reference_local_file)
                        if (!pdfCheck.valid) {
                            errs.quotation_pdf = pdfCheck.error
                        }
                    } else if (actionType === 'submit' && !(form.value.reference_quotation_file && !form.value.reference_remove_quotation_file)) {
                        errs.quotation_pdf = 'Unggah PDF penawaran supplier terlebih dahulu sebelum mengajukan PR.'
                    }
                }
            }
        }
        
        if (!form.value.company_id) {
            form.value.company_id = normalizeCompanyId(
                authStore.profile?.company?.id
                || authStore.profile?.company_id
                || authStore.user?.employee?.company_id
            )
        }
        if (!form.value.division_id) {
            form.value.division_id = authStore.profile?.division?.id
                || authStore.profile?.division_id
                || authStore.user?.employee?.division_id
                || null
        }
        if (!form.value.requester_id) {
            form.value.requester_id = authStore.user?.id || null
        }

        if (!form.value.company_id) {
            errs.company_id = 'Perusahaan (Company) belum ditentukan dari profil Anda.'
        }
        if (!form.value.division_id) {
            errs.division_id = 'Divisi pemohon (Division) belum ditentukan dari profil Anda.'
        }
        if (!form.value.purpose || !form.value.purpose.trim()) {
            errs.purpose = 'Tujuan pengadaan (Purpose) wajib diisi.'
        } else if (form.value.purpose.trim().length > 255) {
            errs.purpose = 'Tujuan pengadaan maksimal 255 karakter.'
        }
        if (!form.value.request_date) {
            form.value.request_date = today
        }
        if (!form.value.required_date) {
            errs.required_date = 'Tanggal kebutuhan barang wajib diisi.'
        } else if (form.value.request_date && form.value.required_date < form.value.request_date) {
            errs.required_date = 'Tanggal kebutuhan tidak boleh lebih awal dari tanggal permintaan.'
        }

        if (!form.value.items || form.value.items.length === 0) {
            errs.items = 'Minimal harus menambahkan 1 item pengadaan.'
        } else {
            form.value.items.forEach((item, idx) => {
                const rowNumber = idx + 1
                if (item.entry_mode === 'catalog' && !item.item_id) {
                    errs[`items.${idx}.item_id`] = `Barang dari katalog master wajib dipilih (Item #${rowNumber}).`
                }
                if (item.entry_mode === 'custom' && (!item.item_name || !item.item_name.trim())) {
                    errs[`items.${idx}.item_name`] = `Nama barang wajib diisi untuk pembelian non-katalog (Item #${rowNumber}).`
                }
                if (!item.unit_id) {
                    errs[`items.${idx}.unit_id`] = `Satuan (Unit) wajib dipilih (Item #${rowNumber}).`
                }
                if (!item.quantity || Number(item.quantity) <= 0) {
                    errs[`items.${idx}.quantity`] = `Jumlah kuantitas harus lebih besar dari 0 (Item #${rowNumber}).`
                }
                if (actionType === 'submit') {
                    if (item.estimated_price === '' || item.estimated_price === null || item.estimated_price === undefined || Number(item.estimated_price) <= 0) {
                        errs[`items.${idx}.estimated_price`] = `Perkiraan harga satuan wajib diisi dan lebih besar dari 0 (Item #${rowNumber}).`
                    }
                } else {
                    if (item.estimated_price !== '' && item.estimated_price !== null && item.estimated_price !== undefined && Number(item.estimated_price) < 0) {
                        errs[`items.${idx}.estimated_price`] = `Perkiraan harga satuan tidak boleh negatif (Item #${rowNumber}).`
                    }
                }
                if (item.reference_url && item.reference_url.trim()) {
                    try {
                        new URL(item.reference_url.trim())
                    } catch {
                        errs[`items.${idx}.reference_url`] = `Format tautan referensi tidak valid (harus https://...) (Item #${rowNumber}).`
                    }
                }
            })
        }

        errors.value = errs
        return Object.keys(errs).length === 0
    }

    const stepMeta = [
        { no: 1, title: 'Informasi Pengajuan', desc: 'Tanggal, tujuan, dan alur' },
        { no: 2, title: 'Daftar Item', desc: 'Barang, kuantitas, dan estimasi' },
        { no: 3, title: 'Review & Konfirmasi', desc: 'Verifikasi dan kirim berkas' }
    ]

    const validateStep = (step) => {
        if (step === 1) {
            const errs = {}
            if (form.value.procurement_route === 'direct_supplier' && !form.value.direct_supplier_id) {
                errs.direct_supplier_id = 'Pilih supplier tujuan terlebih dahulu.'
            }
            if (form.value.procurement_route === 'direct_supplier') {
                const refMode = form.value.reference_source_mode || REFERENCE_SOURCE_TYPES.NONE
                if (refMode === REFERENCE_SOURCE_TYPES.NONE) {
                    if (!isDirectPurchaseReferenceWithinLimit(form.value.direct_purchase_terms?.reference)) {
                        errs['direct_purchase_terms.reference'] = 'Referensi harga / PO maksimal 255 karakter.'
                    }
                } else {
                    if (!isDirectPurchaseReferenceWithinLimit(form.value.reference_note)) {
                        errs['reference_source.note'] = 'Catatan referensi maksimal 255 karakter.'
                    }
                    if (refMode === REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION && form.value.reference_local_file) {
                        const pdfCheck = validateQuotationPdfFile(form.value.reference_local_file)
                        if (!pdfCheck.valid) {
                            errs.quotation_pdf = pdfCheck.error
                        }
                    }
                }
            }
            if (!form.value.purpose || !form.value.purpose.trim()) {
                errs.purpose = 'Tujuan pengadaan (Purpose) wajib diisi.'
            } else if (form.value.purpose.trim().length > 255) {
                errs.purpose = 'Tujuan pengadaan maksimal 255 karakter.'
            }
            if (!form.value.required_date) {
                errs.required_date = 'Tanggal kebutuhan barang wajib diisi.'
            } else if (form.value.request_date && form.value.required_date < form.value.request_date) {
                errs.required_date = 'Tanggal kebutuhan tidak boleh lebih awal dari tanggal permintaan.'
            }
            errors.value = { ...errors.value, ...errs }
            for (const k of [
                'direct_supplier_id',
                'direct_purchase_terms.reference',
                'reference_source',
                'reference_source.type',
                'reference_source.po_id',
                'reference_source.note',
                'quotation_pdf',
                'purpose',
                'required_date',
            ]) {
                if (!errs[k]) delete errors.value[k]
            }
            return Object.keys(errs).length === 0
        }
        if (step === 2) {
            const errs = {}
            if (!form.value.items || form.value.items.length === 0) {
                errs.items = 'Minimal harus menambahkan 1 item pengadaan.'
            } else {
                form.value.items.forEach((item, idx) => {
                    const rowNumber = idx + 1
                    if (item.entry_mode === 'catalog' && !item.item_id) {
                        errs[`items.${idx}.item_id`] = `Barang dari katalog master wajib dipilih (Item #${rowNumber}).`
                    }
                    if (item.entry_mode === 'custom' && (!item.item_name || !item.item_name.trim())) {
                        errs[`items.${idx}.item_name`] = `Nama barang wajib diisi untuk pembelian non-katalog (Item #${rowNumber}).`
                    }
                    if (!item.unit_id) {
                        errs[`items.${idx}.unit_id`] = `Satuan (Unit) wajib dipilih (Item #${rowNumber}).`
                    }
                    if (!item.quantity || Number(item.quantity) <= 0) {
                        errs[`items.${idx}.quantity`] = `Jumlah kuantitas harus lebih besar dari 0 (Item #${rowNumber}).`
                    }
                    if (!item.estimated_price || Number(item.estimated_price) <= 0) {
                        errs[`items.${idx}.estimated_price`] = `Harga satuan wajib diisi dan lebih besar dari 0 (Item #${rowNumber}).`
                    }
                    if (errs[`items.${idx}.detail_name`] || errs[`items.${idx}.reference_url`] || errs[`items.${idx}.notes`]) {
                        item.showDetails = true
                    }
                    if (errs[`items.${idx}.accounting_category_id`] || errs[`items.${idx}.accounting_subcategory_id`] || errs[`items.${idx}.accounting_account_id`]) {
                        item.showAccounting = true
                    }
                })
            }
            const nextErrors = { ...errors.value }
            for (const key of Object.keys(nextErrors)) {
                if (key === 'items' || key.startsWith('items.')) {
                    delete nextErrors[key]
                }
            }
            errors.value = { ...nextErrors, ...errs }
            return Object.keys(errs).length === 0
        }
        return true
    }

    const focusFirstInvalidField = (delayMs = 100) => {
        setTimeout(() => {
            if (errors.value['direct_purchase_terms.delivery_address']) {
                const addrEl = document.getElementById('pr-delivery-address-preview')
                if (addrEl) {
                    addrEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
                    addrEl.focus?.({ preventScroll: true })
                    return
                }
            }
            const firstErrorEl = document.querySelector('[aria-invalid="true"]')
                || document.querySelector('[role="alert"], .border-rose-300, .border-rose-400, .border-rose-500, input:invalid')
            if (firstErrorEl) {
                firstErrorEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
                if (typeof firstErrorEl.focus === 'function' && firstErrorEl.tabIndex !== -1) {
                    firstErrorEl.focus({ preventScroll: true })
                }
            }
        }, delayMs)
    }

    const goToStep = (step) => {
        if (step < 1 || step > TOTAL_STEPS) return
        if (step > currentStep.value) {
            for (let s = currentStep.value; s < step; s++) {
                markStepTouched(s)
                if (!validateStep(s)) {
                    currentStep.value = s
                    stepErrorSummary.value = 'Lengkapi kolom wajib yang ditandai sebelum melanjutkan ke langkah berikutnya.'
                    focusFirstInvalidField()
                    return
                }
            }
        }
        stepErrorSummary.value = ''
        currentStep.value = step
        window.scrollTo({ top: 0, behavior: 'smooth' })
    }

    const nextStep = () => {
        markStepTouched(currentStep.value)
        if (validateStep(currentStep.value)) {
            stepErrorSummary.value = ''
            goToStep(currentStep.value + 1)
        } else {
            stepErrorSummary.value = 'Mohon lengkapi kolom wajib yang ditandai merah pada langkah ini sebelum melanjutkan.'
            focusFirstInvalidField()
        }
    }

    const prevStep = () => {
        stepErrorSummary.value = ''
        goToStep(currentStep.value - 1)
    }

    const currentPresignedContextKey = computed(() => buildPresignedContextKey({
        accountId: authStore.user?.id ?? null,
        companyId: form.value.company_id ?? null,
        supplierId: form.value.direct_supplier_id ?? null,
        procurementRoute: form.value.procurement_route || '',
        referenceMode: form.value.reference_source_mode || '',
        prId: editPrId.value ?? null,
        file: form.value.reference_local_file || null,
    }))

    const invalidatePresignedState = () => {
        uploadRunToken++
        if (uploadAbortController) {
            uploadAbortController.abort()
            uploadAbortController = null
        }
        // Release submit lock immediately if a pre-save operation (capability/hash/init/upload/complete)
        // was cancelled by context change; prevent cancelled operations from releasing a newer lock.
        if (isSubmitting.value && !saveRequestInFlight) {
            isSubmitting.value = false
            activeSubmitToken = 0
        }
        activeUploadSession = null
        lockedPresignedFile = null
        lockedPresignedContextKey = ''
        pendingSaveSnapshot.value = null
        retryAfterUntilMs = 0
        pdfUploadStage.value = PRESIGNED_UPLOAD_STAGES.IDLE
        pdfUploadError.value = ''
        pdfRetryState.value = null
    }

    watch([currentPresignedContextKey, () => form.value.reference_local_file], () => {
        invalidatePresignedState()
    })

    onBeforeUnmount(() => {
        isFormUnmounted = true
        invalidatePresignedState()
    })

    const isCanceledError = (err) => (
        err?.code === 'ERR_CANCELED'
        || err?.name === 'CanceledError'
        || err?.name === 'AbortError'
    )

    const runCompleteVerification = async (uploadId, runToken, signal) => {
        pdfUploadStage.value = PRESIGNED_UPLOAD_STAGES.VERIFYING
        const completeRes = await completePurchaseRequisitionQuotationUpload(uploadId, { signal })
        if (runToken !== uploadRunToken || signal.aborted) {
            return { aborted: true }
        }
        const data = completeRes?.data || {}
        if (data.upload_id !== uploadId || data.status !== 'ready') {
            throw Object.assign(
                new Error('Verifikasi unggahan PDF belum siap. Silakan periksa kembali atau coba lagi.'),
                { code: 'upload_verification_incomplete' }
            )
        }
        if (activeUploadSession && activeUploadSession.uploadId === uploadId) {
            activeUploadSession = {
                ...activeUploadSession,
                status: 'ready',
                expiresAt: data.expires_at || activeUploadSession.expiresAt,
                upload: null,
            }
        }
        return { aborted: false, uploadId }
    }

    const ensurePresignedQuotationReady = async (quotationPdf, contextKey, runToken, signal, options = {}) => {
        pdfUploadStage.value = PRESIGNED_UPLOAD_STAGES.PREPARING
        let autoRecovered410 = Boolean(options.hasAutoRecoveredExpiredSession)

        // 0. If an active presigned session already exists for this exact File & context,
        //    preserve presigned transport and verify/resume it BEFORE re-checking capabilities.
        const hasActiveSessionForFile = Boolean(
            activeUploadSession
            && activeUploadSession.contextKey === contextKey
            && activeUploadSession.file === quotationPdf
            && activeUploadSession.uploadId
            && activeUploadSession.sha256
        )

        if (hasActiveSessionForFile) {
            if (
                activeUploadSession.status === 'ready'
                && !isIsoTimestampExpired(activeUploadSession.expiresAt)
            ) {
                return { aborted: false, transport: 'presigned', uploadId: activeUploadSession.uploadId }
            }

            try {
                const verifyResult = await runCompleteVerification(activeUploadSession.uploadId, runToken, signal)
                if (verifyResult.aborted) return { aborted: true }
                return { aborted: false, transport: 'presigned', uploadId: verifyResult.uploadId }
            } catch (err) {
                if (runToken !== uploadRunToken || isCanceledError(err)) return { aborted: true }
                const status = err?.response?.status
                const code = err?.response?.data?.code
                if (status === 409 && code === 'upload_object_not_found' && options.allowReuploadAfterVerifyMiss) {
                    const existingUpload = activeUploadSession.upload
                    const policyStillValid = existingUpload && !isIsoTimestampExpired(existingUpload.expires_at || activeUploadSession.expiresAt)
                    if (policyStillValid) {
                        pdfUploadStage.value = PRESIGNED_UPLOAD_STAGES.UPLOADING
                        await uploadFileToPresignedPost({
                            url: existingUpload.url,
                            fields: existingUpload.fields,
                            file: quotationPdf,
                            signal,
                        })
                        if (runToken !== uploadRunToken || signal.aborted) return { aborted: true }
                        const verifyAfterReupload = await runCompleteVerification(activeUploadSession.uploadId, runToken, signal)
                        if (verifyAfterReupload.aborted) return { aborted: true }
                        return { aborted: false, transport: 'presigned', uploadId: verifyAfterReupload.uploadId }
                    }
                    activeUploadSession = null
                    throw {
                        response: {
                            status: 410,
                            data: {
                                code: 'upload_session_expired',
                                message: 'Sesi unggah PDF tidak dapat dilanjutkan karena kebijakan unggah telah kedaluwarsa.',
                            },
                        },
                    }
                }
                if (status === 410 || status === 404) {
                    activeUploadSession = null
                    throw {
                        response: {
                            status: 410,
                            data: {
                                code: code || 'upload_session_expired',
                                message: err?.response?.data?.message || 'Sesi unggah PDF sebelumnya sudah tidak dapat dilanjutkan.',
                            },
                        },
                    }
                }
                throw err
            }
        }

        // 1. Check capabilities ONLY for fresh uploads that have not yet entered presigned transport
        //    for this exact File & context (preserve presigned transport during lost-init retry,
        //    410 auto-recovery, "Mulai sesi unggah baru", and post-409-disabled retries).
        const hasPendingInitSessionForFile = Boolean(
            activeUploadSession
            && activeUploadSession.contextKey === contextKey
            && activeUploadSession.file === quotationPdf
            && activeUploadSession.clientRequestId
            && activeUploadSession.sha256
            && !activeUploadSession.uploadId
        )
        const isLockedToPresigned = Boolean(
            lockedPresignedFile === quotationPdf
            && lockedPresignedContextKey === contextKey
        )
        const preservePresignedTransport = Boolean(
            options.preservePresignedTransport
            || hasPendingInitSessionForFile
            || isLockedToPresigned
        )

        if (!preservePresignedTransport) {
            let capData = null
            try {
                const capRes = await getPurchaseRequisitionQuotationUploadCapabilities({ signal })
                if (runToken !== uploadRunToken || signal.aborted) return { aborted: true }
                capData = capRes?.data || null
            } catch (err) {
                if (runToken !== uploadRunToken || isCanceledError(err)) return { aborted: true }
                if (err?.response?.status === 404) {
                    return { aborted: false, transport: 'multipart' }
                }
                throw err
            }

            if (capData?.transport === 'multipart') {
                return { aborted: false, transport: 'multipart' }
            }
            if (capData?.transport !== 'presigned') {
                throw Object.assign(
                    new Error('Konfigurasi unggah PDF dari server tidak dikenali. Silakan coba lagi.'),
                    { code: 'invalid_capability_response' }
                )
            }

            const maxBytes = Number(capData?.max_bytes) > 0 ? Number(capData.max_bytes) : undefined
            const fileCheck = validateQuotationPdfFile(quotationPdf, maxBytes)
            if (!fileCheck.valid) {
                throw {
                    response: {
                        status: 422,
                        data: {
                            message: fileCheck.error,
                            errors: { quotation_pdf: [fileCheck.error] },
                        },
                    },
                }
            }

            lockedPresignedFile = quotationPdf
            lockedPresignedContextKey = contextKey
        }

        // 2. Compute SHA-256 once per file (reuse only for the exact same File object instance)
        let sha256 = options.cachedSha256 || (
            activeUploadSession
            && activeUploadSession.contextKey === contextKey
            && activeUploadSession.file === quotationPdf
            && activeUploadSession.sha256
                ? activeUploadSession.sha256
                : await computeFileSha256(quotationPdf, { signal })
        )

        if (runToken !== uploadRunToken || signal.aborted) return { aborted: true }

        const isMatchingActiveSession = () => Boolean(
            activeUploadSession
            && activeUploadSession.contextKey === contextKey
            && activeUploadSession.file === quotationPdf
            && activeUploadSession.sha256 === sha256
        )

        if (activeUploadSession && !isMatchingActiveSession()) {
            activeUploadSession = null
        }

        // 5. Initiate (or idempotently reuse via same client_request_id)
        const performInitiate = async (forceFreshSession = false) => {
            pdfUploadStage.value = PRESIGNED_UPLOAD_STAGES.PREPARING
            const canReuseSession = !forceFreshSession && isMatchingActiveSession()
            const clientRequestId = (canReuseSession && activeUploadSession.clientRequestId)
                ? activeUploadSession.clientRequestId
                : generateClientRequestId()

            activeUploadSession = {
                contextKey,
                file: quotationPdf,
                sha256,
                clientRequestId,
                uploadId: canReuseSession ? activeUploadSession.uploadId : null,
                status: 'pending',
                expiresAt: null,
                upload: null,
            }

            const initPayload = {
                client_request_id: clientRequestId,
                company_id: Number(form.value.company_id),
                supplier_id: Number(form.value.direct_supplier_id),
                ...(isEditMode.value && editPrId.value ? { purchase_requisition_id: Number(editPrId.value) } : {}),
                filename: quotationPdf.name,
                size: Number(quotationPdf.size),
                sha256,
            }

            const initRes = await initiatePurchaseRequisitionQuotationUpload(initPayload, { signal })
            if (runToken !== uploadRunToken || signal.aborted) return { aborted: true }
            const initData = initRes?.data || {}
            activeUploadSession = {
                ...activeUploadSession,
                uploadId: initData.upload_id,
                status: initData.status || 'pending',
                expiresAt: initData.expires_at || null,
                upload: initData.upload || null,
            }
            return { aborted: false, data: initData }
        }

        let initOutcome
        try {
            initOutcome = await performInitiate(false)
        } catch (err) {
            if (runToken !== uploadRunToken || isCanceledError(err)) return { aborted: true }
            if (err?.response?.status === 410 && !autoRecovered410) {
                autoRecovered410 = true
                activeUploadSession = null
                initOutcome = await performInitiate(true)
            } else {
                if (err?.response?.status === 410) {
                    activeUploadSession = null
                }
                throw err
            }
        }
        if (initOutcome.aborted) return { aborted: true }

        const initData = initOutcome.data
        if (initData.status === 'ready') {
            return { aborted: false, transport: 'presigned', uploadId: initData.upload_id }
        }

        // 6. Upload directly to storage if server provided presigned POST instructions
        if (initData.upload) {
            pdfUploadStage.value = PRESIGNED_UPLOAD_STAGES.UPLOADING
            try {
                await uploadFileToPresignedPost({
                    url: initData.upload.url,
                    fields: initData.upload.fields,
                    file: quotationPdf,
                    signal,
                })
            } catch (storageErr) {
                if (runToken !== uploadRunToken || isCanceledError(storageErr)) return { aborted: true }
                if (storageErr?.storageConfirmedMissing === false && activeUploadSession?.uploadId) {
                    // Network dropped during upload — check complete first in case storage received bytes
                    try {
                        const recovered = await runCompleteVerification(activeUploadSession.uploadId, runToken, signal)
                        if (recovered.aborted) return { aborted: true }
                        return { aborted: false, transport: 'presigned', uploadId: recovered.uploadId }
                    } catch (verifyErr) {
                        if (runToken !== uploadRunToken || isCanceledError(verifyErr)) return { aborted: true }
                        throw verifyErr
                    }
                }
                if (
                    storageErr?.storageConfirmedMissing === true
                    && storageErr?.code === 'storage_policy_rejected'
                    && isIsoTimestampExpired(initData.upload.expires_at || initData.expires_at)
                ) {
                    activeUploadSession = null
                }
                throw storageErr
            }
            if (runToken !== uploadRunToken || signal.aborted) return { aborted: true }
        }

        // 7. Verify uploaded bytes on ERP backend
        try {
            const verifyOutcome = await runCompleteVerification(initData.upload_id, runToken, signal)
            if (verifyOutcome.aborted) return { aborted: true }
            return { aborted: false, transport: 'presigned', uploadId: verifyOutcome.uploadId }
        } catch (err) {
            if (runToken !== uploadRunToken || isCanceledError(err)) return { aborted: true }
            if (err?.response?.status === 410) {
                activeUploadSession = null
                if (!autoRecovered410) {
                    // Expired before save became ambiguous — allow at most ONE automatic fresh presigned session
                    // without re-checking capabilities or falling back to multipart mid-recovery.
                    return ensurePresignedQuotationReady(quotationPdf, contextKey, runToken, signal, {
                        ...options,
                        verifyExistingFirst: false,
                        hasAutoRecoveredExpiredSession: true,
                        preservePresignedTransport: true,
                        cachedSha256: sha256,
                    })
                }
            }
            throw err
        }
    }

    const handleSubmit = async (actionType = 'submit', options = {}) => {
        if (isSubmitting.value || isConfirmingSubmit.value || isFormUnmounted) return

        const usePendingSnapshot = Boolean(options?.usePendingSnapshot && pendingSaveSnapshot.value)

        // Block normal submit paths while save recovery is locked (user must use Coba simpan lagi or change context)
        if (pendingSaveSnapshot.value && !usePendingSnapshot) {
            pdfUploadError.value = pdfRetryState.value?.message
                || 'Hasil penyimpanan sebelumnya belum pasti. Gunakan "Coba simpan lagi" untuk mengirim ulang data yang sama.'
            return
        }

        // Enforce Retry-After cooldown across ALL submit paths (button click, keyboard Enter, retry button)
        const activeCooldownUntil = Math.max(retryAfterUntilMs, pdfRetryState.value?.retryAfterUntil || 0)
        if (activeCooldownUntil > Date.now()) {
            const remaining = Math.ceil((activeCooldownUntil - Date.now()) / 1000)
            const waitMsg = `Terlalu banyak permintaan. Mohon tunggu ${remaining} detik sebelum mencoba lagi.`
            pdfUploadError.value = waitMsg
            if (pdfRetryState.value) {
                pdfRetryState.value = { ...pdfRetryState.value, message: waitMsg }
            }
            return
        }
        if (activeCooldownUntil > 0 && activeCooldownUntil <= Date.now()) {
            retryAfterUntilMs = 0
        }

        // If a previous 429/error left a verify-first retry state (e.g. during complete), resume from verification
        // even when triggered via normal Simpan Draft / Kirim Pengajuan PR buttons.
        const effectiveOptions = (
            !usePendingSnapshot
            && pdfRetryState.value?.kind === 'verify'
            && activeUploadSession?.uploadId
            && options?.verifyExistingFirst === undefined
        )
            ? { ...options, verifyExistingFirst: true, allowReuploadAfterVerifyMiss: true }
            : options

        lastAttemptedActionType = actionType

        if (!usePendingSnapshot && !validateForm(actionType)) {
            const errorKeys = Object.keys(errors.value)
            const hasStep1Error = errorKeys.some(k =>
                ['procurement_route', 'direct_supplier_id', 'purpose', 'required_date', 'company_id', 'division_id', 'approval_configuration_id'].includes(k)
                || k.startsWith('direct_purchase_terms')
                || isReferenceSourceErrorKey(k)
            )
            const targetStep = hasStep1Error ? 1 : 2
            markStepTouched(1)
            markStepTouched(2)
            currentStep.value = targetStep
            stepErrorSummary.value = `Terdapat ${errorKeys.length} kolom yang perlu diperiksa sebelum dokumen dapat diproses.`
            focusFirstInvalidField()
            return
        }
        stepErrorSummary.value = ''
        pdfUploadError.value = ''

        const isSubmitAction = usePendingSnapshot
            ? pendingSaveSnapshot.value.actionType === 'submit'
            : actionType === 'submit'

        if (isSubmitAction && !options?.skipConfirm && !usePendingSnapshot) {
            isConfirmingSubmit.value = true
            let confirmed = false
            try {
                const isRevision = existingPrStatus.value === 'revision_requested'
                confirmed = await showConfirm(
                    isRevision ? 'Ajukan Ulang Persetujuan PR?' : 'Ajukan Purchase Requisition?',
                    isRevision
                        ? 'Seluruh perbaikan dokumen PR ini akan disimpan dan diajukan kembali ke alur persetujuan pimpinan. Lanjutkan?'
                        : (isEditMode.value
                            ? 'Perubahan dokumen PR akan disimpan dan langsung diajukan ke alur persetujuan (approval) atasan Anda. Lanjutkan?'
                            : 'Dokumen PR akan langsung dikirimkan ke alur persetujuan (approval) atasan Anda. Pastikan rincian item dan perkiraan harga sudah benar.'),
                    isRevision ? 'Ya, Ajukan Ulang Sekarang' : 'Ya, Ajukan Sekarang',
                    'Periksa Kembali'
                )
            } finally {
                isConfirmingSubmit.value = false
            }
            if (!confirmed) return
        }

        const runToken = ++uploadRunToken
        if (uploadAbortController) {
            uploadAbortController.abort()
        }
        const controller = new AbortController()
        uploadAbortController = controller
        const startContextKey = currentPresignedContextKey.value
        const startRouteFullPath = route.fullPath
        let isPresignedSaveAttempt = usePendingSnapshot
        let saveStageEntered = usePendingSnapshot

        try {
            activeSubmitToken = runToken
            isSubmitting.value = true
            pdfRetryState.value = null
            const isRevision = existingPrStatus.value === 'revision_requested'

            let payload
            let multipartQuotationPdf = null
            let targetIsEditMode = isEditMode.value
            let targetPrId = editPrId.value

            if (usePendingSnapshot) {
                const snap = pendingSaveSnapshot.value
                payload = snap.payload
                targetIsEditMode = snap.isEditMode
                targetPrId = snap.prId
                pdfUploadStage.value = PRESIGNED_UPLOAD_STAGES.SAVING
            } else {
                const isDirect = form.value.procurement_route === 'direct_supplier'
                const refMode = form.value.reference_source_mode || REFERENCE_SOURCE_TYPES.NONE
                const quotationPdf = isDirect && refMode === REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION
                    ? form.value.reference_local_file
                    : null

                let quotationUploadId = null

                if (quotationPdf) {
                    const prepResult = await ensurePresignedQuotationReady(
                        quotationPdf,
                        startContextKey,
                        runToken,
                        controller.signal,
                        effectiveOptions
                    )
                    if (prepResult.aborted || runToken !== uploadRunToken) {
                        return
                    }
                    if (prepResult.transport === 'presigned') {
                        quotationUploadId = prepResult.uploadId
                        isPresignedSaveAttempt = true
                    } else {
                        multipartQuotationPdf = quotationPdf
                    }
                }

                let directPurchaseTermsPayload = null
                let referenceSourceDecision = { includeKey: false, value: undefined }

                if (isDirect) {
                    referenceSourceDecision = resolveReferenceSourcePayload({
                        isEditMode: isEditMode.value,
                        mode: refMode,
                        poId: form.value.reference_po_id,
                        note: form.value.reference_note,
                        removeQuotationFile: form.value.reference_remove_quotation_file,
                        hasLocalFile: Boolean(quotationPdf),
                        quotationUploadId,
                        initialSnapshot: initialReferenceSnapshot.value,
                        companyId: form.value.company_id,
                        supplierId: form.value.direct_supplier_id,
                    })

                    const clearedPreviousStructuredSource = (
                        refMode === REFERENCE_SOURCE_TYPES.NONE
                        && Boolean(initialReferenceSnapshot.value?.mode)
                    )
                    const referenceText = refMode === REFERENCE_SOURCE_TYPES.NONE
                        ? (clearedPreviousStructuredSource ? '' : (form.value.direct_purchase_terms?.reference || ''))
                        : ''

                    directPurchaseTermsPayload = {
                        payment_terms: form.value.direct_purchase_terms?.payment_terms || '',
                        reference: referenceText,
                    }
                }

                payload = {
                    procurement_route: form.value.procurement_route,
                    direct_supplier_id: isDirect ? form.value.direct_supplier_id : null,
                    direct_purchase_terms: directPurchaseTermsPayload,
                    ...(isDirect && referenceSourceDecision.includeKey ? { reference_source: referenceSourceDecision.value } : {}),
                    company_id: form.value.company_id,
                    division_id: form.value.division_id,
                    requester_id: form.value.requester_id || authStore.user?.id,
                    request_date: form.value.request_date,
                    required_date: form.value.required_date,
                    purpose: form.value.purpose.trim(),
                    notes: form.value.notes ? form.value.notes.trim() : null,
                    currency: form.value.currency || 'IDR',
                    exchange_rate: Number(form.value.exchange_rate) || 1,
                    action: isSubmitAction ? 'submit' : 'draft',
                    submit_immediately: isSubmitAction,
                    is_submitted: isSubmitAction,
                    approval_configuration_id: form.value.approval_configuration_id || null,
                    items: form.value.items.map(row => ({
                        item_id: row.entry_mode === 'catalog' ? row.item_id : null,
                        item_name: row.entry_mode === 'custom' ? (row.item_name ? row.item_name.trim() : null) : null,
                        detail_name: row.detail_name ? row.detail_name.trim() : null,
                        unit_id: row.unit_id,
                        quantity: Number(row.quantity),
                        estimated_price: Number(row.estimated_price) || 0,
                        accounting_category_id: row.accounting_category_id || null,
                        accounting_subcategory_id: row.accounting_subcategory_id || null,
                        accounting_account_id: row.accounting_account_id || null,
                        reference_url: row.reference_url ? row.reference_url.trim() : null,
                        notes: row.notes ? row.notes.trim() : null
                    }))
                }

                if (isPresignedSaveAttempt) {
                    pdfUploadStage.value = PRESIGNED_UPLOAD_STAGES.SAVING
                    pendingSaveSnapshot.value = {
                        contextKey: startContextKey,
                        isEditMode: targetIsEditMode,
                        prId: targetPrId,
                        actionType,
                        payload,
                        uploadId: quotationUploadId,
                        outcomeUncertain: false,
                    }
                }
            }

            // Release pre-save abort controller before sending the actual PR save request
            if (uploadAbortController === controller) {
                uploadAbortController = null
            }

            if (isFormUnmounted || runToken !== uploadRunToken || currentPresignedContextKey.value !== startContextKey) {
                return
            }

            if (!isPresignedSaveAttempt) {
                showLoading(
                    isSubmitAction
                        ? (isRevision ? 'Menyimpan & mengajukan ulang PR...' : (targetIsEditMode ? 'Menyimpan & mengajukan PR...' : 'Mengirimkan pengajuan PR...'))
                        : (isRevision ? 'Menyimpan perbaikan PR...' : (targetIsEditMode ? 'Menyimpan perubahan draft PR...' : 'Menyimpan draft PR...'))
                )
            }

            saveStageEntered = true
            saveRequestInFlight = true
            let response
            try {
                if (targetIsEditMode) {
                    response = await updatePurchaseRequisition(targetPrId, payload, {
                        quotationPdf: multipartQuotationPdf,
                        skipGlobalLoader: isPresignedSaveAttempt,
                    })
                } else {
                    response = await createPurchaseRequisition(payload, {
                        quotationPdf: multipartQuotationPdf,
                        skipGlobalLoader: isPresignedSaveAttempt,
                    })
                }
            } finally {
                saveRequestInFlight = false
            }

            // Guard against stale save completion after form unmount, route navigation, or context switch:
            // server may have completed the save, but do NOT overwrite UI or hijack navigation.
            if (
                isFormUnmounted
                || runToken !== uploadRunToken
                || currentPresignedContextKey.value !== startContextKey
                || route.fullPath !== startRouteFullPath
            ) {
                return
            }

            pendingSaveSnapshot.value = null
            activeUploadSession = null
            lockedPresignedFile = null
            lockedPresignedContextKey = ''
            retryAfterUntilMs = 0
            pdfUploadStage.value = PRESIGNED_UPLOAD_STAGES.IDLE
            pdfUploadError.value = ''
            pdfRetryState.value = null

            const prData = response.data || {}
            if (prData && typeof prData === 'object' && Object.keys(prData).length > 0) {
                hydrateReferenceSourceFromPr(prData)
            }
            const prNumber = prData.pr_number || existingPrNumber.value || ''
            const prId = prData.id || targetPrId

            if (isSubmitAction) {
                showSuccess(
                    'Berhasil!',
                    isRevision
                        ? `Purchase Requisition ${prNumber} berhasil diperbaiki dan diajukan kembali ke alur persetujuan.`
                        : (targetIsEditMode
                            ? `Purchase Requisition ${prNumber} berhasil diperbarui dan diajukan ke persetujuan.`
                            : `Purchase Requisition ${prNumber} berhasil dibuat dan diajukan ke persetujuan.`)
                )
            } else {
                closeSwal()
                showToast.success('Draft PR Tersimpan', {
                    description: isRevision
                        ? `Perbaikan PR ${prNumber} berhasil disimpan.`
                        : (targetIsEditMode
                            ? `Perubahan draft PR ${prNumber} berhasil disimpan.`
                            : `Draft PR ${prNumber} berhasil disimpan.`),
                    action: prId ? {
                        label: 'Edit Lagi',
                        onClick: () => router.push({ name: 'user.purchasing.requisitions.edit', params: { id: prId } })
                    } : undefined
                })
            }

            router.push({ name: 'user.purchasing.requisitions' })
        } catch (err) {
            if (isFormUnmounted || runToken !== uploadRunToken || isCanceledError(err)) {
                return
            }

            const status = err?.response?.status ?? err?.status ?? 0
            const errorCode = err?.response?.data?.code || err?.code || ''
            const rawMessage = err?.response?.data?.message || err?.message || ''
            const safeMessage = sanitizeSensitiveErrorMessage(
                rawMessage,
                'Terjadi kesalahan sistem saat menyimpan Purchase Requisition.'
            )
            console.error(`Failed to ${isEditMode.value ? 'update' : 'create'} purchase requisition:`, errorCode || status || 'network_error')

            const isUncertainSaveOutcome = (
                saveStageEntered
                && isPresignedSaveAttempt
                && Boolean(pendingSaveSnapshot.value)
                && (!err?.response || status === 500 || status === 502 || status === 503 || status === 504)
            )

            if (isUncertainSaveOutcome) {
                pendingSaveSnapshot.value = {
                    ...pendingSaveSnapshot.value,
                    outcomeUncertain: true,
                }
                const msg = status === 503
                    ? 'Layanan penyimpanan atau server sementara tidak tersedia saat menyimpan PR. Hasil penyimpanan belum pasti; klik "Coba simpan lagi" untuk mengirim ulang data yang sama, atau periksa daftar PR terlebih dahulu.'
                    : 'Koneksi atau respons server terputus saat menyimpan PR. Hasil penyimpanan belum pasti; klik "Coba simpan lagi" untuk mengirim ulang data yang sama, atau periksa daftar PR terlebih dahulu.'
                pdfUploadError.value = msg
                pdfRetryState.value = {
                    kind: 'save',
                    label: 'Coba simpan lagi',
                    message: msg,
                    retryAfterUntil: 0,
                    showPrListLink: true,
                }
                await showError('Hasil Penyimpanan Belum Pasti', msg)
                return
            }

            if (status === 410) {
                const wasUncertain = Boolean(saveStageEntered && isPresignedSaveAttempt && (usePendingSnapshot || pendingSaveSnapshot.value?.outcomeUncertain))
                pendingSaveSnapshot.value = null
                activeUploadSession = null
                if (wasUncertain) {
                    const msg = 'Sesi unggah PDF telah kedaluwarsa saat memulihkan penyimpanan PR. Periksa daftar atau detail PR sebelum membuat pengajuan baru.'
                    pdfUploadError.value = msg
                    pdfRetryState.value = {
                        kind: 'ambiguous',
                        label: '',
                        message: msg,
                        retryAfterUntil: 0,
                        showPrListLink: true,
                    }
                    await showError('Sesi Unggah Kedaluwarsa', msg)
                } else {
                    const msg = 'Sesi unggah PDF telah kedaluwarsa sebelum PR disimpan. Klik "Mulai sesi unggah baru" untuk mengunggah ulang PDF yang masih dipilih.'
                    pdfUploadError.value = msg
                    pdfRetryState.value = {
                        kind: 'upload',
                        label: 'Mulai sesi unggah baru',
                        message: msg,
                        retryAfterUntil: 0,
                        showPrListLink: false,
                    }
                    markStepTouched(1)
                    currentStep.value = 1
                    await showError('Sesi Unggah Kedaluwarsa', msg)
                    focusFirstInvalidField(260)
                }
                return
            }

            if (status === 413) {
                pendingSaveSnapshot.value = null
                errors.value = {
                    ...errors.value,
                    quotation_pdf: 'Ukuran file PDF penawaran melebihi batas yang diizinkan server (maksimal 10 MB).',
                }
                markStepTouched(1)
                currentStep.value = 1
                await showError(
                    'Ukuran File Terlalu Besar',
                    sanitizeSensitiveErrorMessage(err?.response?.data?.message, 'Ukuran file PDF penawaran melebihi batas yang diizinkan server (maksimal 10 MB).')
                )
                focusFirstInvalidField(260)
            } else if (status === 422 && err?.response?.data?.errors) {
                pendingSaveSnapshot.value = null
                const apiErrors = err.response.data.errors
                const mapped = {}
                for (const key in apiErrors) {
                    const firstMsg = Array.isArray(apiErrors[key]) ? apiErrors[key][0] : apiErrors[key]
                    mapped[key] = sanitizeSensitiveErrorMessage(firstMsg, 'Data tidak valid.')
                }
                if (mapped.supplier_id && !mapped.direct_supplier_id) {
                    mapped.direct_supplier_id = mapped.supplier_id
                }
                if (mapped['reference_source.quotation_upload_id'] || mapped.quotation_upload_id || mapped.filename || mapped.size || mapped.sha256) {
                    mapped.quotation_pdf = mapped.quotation_pdf
                        || mapped['reference_source.quotation_upload_id']
                        || mapped.quotation_upload_id
                        || mapped.filename
                        || mapped.size
                        || mapped.sha256
                }
                errors.value = mapped
                const errorKeys = Object.keys(mapped)
                const hasStep1Error = errorKeys.some(k =>
                    ['procurement_route', 'direct_supplier_id', 'supplier_id', 'purpose', 'required_date', 'company_id', 'division_id', 'approval_configuration_id'].includes(k)
                    || k.startsWith('direct_purchase_terms')
                    || isReferenceSourceErrorKey(k)
                )
                const hasStep2Error = errorKeys.some(k => k === 'items' || k.startsWith('items.'))
                if (hasStep1Error) {
                    markStepTouched(1)
                    currentStep.value = 1
                } else if (hasStep2Error) {
                    markStepTouched(2)
                    currentStep.value = 2
                }
                await showError('Validasi Gagal', sanitizeSensitiveErrorMessage(err.response?.data?.message, 'Mohon periksa data yang dimasukkan.'))
                if (hasStep1Error || hasStep2Error) {
                    focusFirstInvalidField(260)
                }
            } else if (status === 422) {
                pendingSaveSnapshot.value = null
                await showError('Validasi Gagal', sanitizeSensitiveErrorMessage(err.response?.data?.message, 'Mohon periksa data yang dimasukkan.'))
            } else if (status === 401) {
                pendingSaveSnapshot.value = null
                pdfUploadError.value = 'Sesi Anda telah berakhir. Muat ulang halaman untuk masuk kembali.'
                await showError('Sesi Berakhir', pdfUploadError.value)
            } else if (status === 403) {
                pendingSaveSnapshot.value = null
                pdfUploadError.value = sanitizeSensitiveErrorMessage(rawMessage, 'Anda tidak memiliki izin untuk mengunggah lampiran atau menyimpan PR ini.')
                await showError('Akses Ditolak', pdfUploadError.value)
            } else if (status === 409 && errorCode === 'presigned_upload_disabled') {
                // Upload service rejected presigned initiation before save — NOT a PR save conflict.
                // Keep PDF & presigned transport lock so subsequent retries do not silently send multipart.
                const msg = sanitizeSensitiveErrorMessage(
                    rawMessage,
                    'Layanan unggah PDF langsung ke storage sedang tidak aktif. File PDF Anda tetap tersimpan di form; coba unggah lagi setelah layanan aktif atau ganti/hapus PDF untuk memilih ulang.'
                )
                pdfUploadError.value = msg
                pdfRetryState.value = {
                    kind: 'upload',
                    label: 'Coba unggah lagi',
                    message: msg,
                    retryAfterUntil: 0,
                    showPrListLink: false,
                }
                markStepTouched(1)
                currentStep.value = 1
                await showError('Layanan Unggah PDF Tidak Aktif', msg)
                focusFirstInvalidField(260)
            } else if (status === 409 && errorCode === 'upload_object_not_found') {
                const msg = sanitizeSensitiveErrorMessage(rawMessage, 'Berkas PDF belum ditemukan di penyimpanan. Anda dapat mencoba verifikasi lagi.')
                pdfUploadError.value = msg
                pdfRetryState.value = {
                    kind: 'verify',
                    label: 'Coba verifikasi lagi',
                    message: msg,
                    retryAfterUntil: 0,
                    showPrListLink: false,
                }
                markStepTouched(1)
                currentStep.value = 1
                await showError('Berkas Belum Terverifikasi', msg)
                focusFirstInvalidField(260)
            } else if (status === 409 || (status === 404 && isPresignedSaveAttempt)) {
                pendingSaveSnapshot.value = null
                activeUploadSession = null
                const msg = `${safeMessage} Periksa daftar atau detail PR sebelum membuat permintaan baru.`
                pdfUploadError.value = msg
                pdfRetryState.value = {
                    kind: 'ambiguous',
                    label: '',
                    message: msg,
                    retryAfterUntil: 0,
                    showPrListLink: true,
                }
                await showError('Konflik Penyimpanan PR', msg)
            } else if (status === 429) {
                const retryAfterSec = parseRetryAfterSeconds(err?.response?.headers)
                const cooldownUntil = retryAfterSec > 0 ? Date.now() + retryAfterSec * 1000 : 0
                retryAfterUntilMs = cooldownUntil
                const waitNote = retryAfterSec > 0 ? ` Coba lagi setelah ${retryAfterSec} detik.` : ' Silakan tunggu sebentar lalu coba lagi.'
                const msg = `${sanitizeSensitiveErrorMessage(rawMessage, 'Terlalu banyak permintaan unggah PDF.')}${waitNote}`
                pdfUploadError.value = msg
                const retryKind = (saveStageEntered && pendingSaveSnapshot.value)
                    ? 'save'
                    : (activeUploadSession?.uploadId ? 'verify' : 'upload')
                const retryLabel = retryKind === 'save'
                    ? 'Coba simpan lagi'
                    : (retryKind === 'verify' ? 'Coba verifikasi lagi' : 'Coba unggah lagi')
                pdfRetryState.value = {
                    kind: retryKind,
                    label: retryLabel,
                    message: msg,
                    retryAfterUntil: cooldownUntil,
                    showPrListLink: retryKind === 'save',
                }
                await showError('Batas Permintaan Tercapai', msg)
            } else if (status === 503 && errorCode === 'storage_misconfigured') {
                pendingSaveSnapshot.value = null
                const msg = sanitizeSensitiveErrorMessage(rawMessage, 'Layanan penyimpanan berkas belum siap dikonfigurasi. Hubungi administrator.')
                pdfUploadError.value = msg
                markStepTouched(1)
                currentStep.value = 1
                await showError('Storage Belum Siap', msg)
            } else if (status === 503 && errorCode === 'storage_unavailable') {
                const msg = sanitizeSensitiveErrorMessage(rawMessage, 'Layanan penyimpanan sedang tidak tersedia. Sesi unggahan dipertahankan, silakan coba lagi.')
                pdfUploadError.value = msg
                pdfRetryState.value = {
                    kind: activeUploadSession?.uploadId ? 'verify' : 'upload',
                    label: 'Coba lagi',
                    message: msg,
                    retryAfterUntil: 0,
                    showPrListLink: false,
                }
                markStepTouched(1)
                currentStep.value = 1
                await showError('Storage Tidak Tersedia', msg)
            } else if (errorCode === 'web_crypto_unavailable' || errorCode === 'invalid_storage_origin' || err?.isStorageError) {
                pdfUploadError.value = safeMessage
                if (err?.isStorageError && activeUploadSession?.uploadId) {
                    pdfRetryState.value = {
                        kind: 'verify',
                        label: 'Coba lagi',
                        message: safeMessage,
                        retryAfterUntil: 0,
                        showPrListLink: false,
                    }
                }
                markStepTouched(1)
                currentStep.value = 1
                await showError('Gagal Mengunggah PDF', safeMessage)
                focusFirstInvalidField(260)
            } else {
                if (saveStageEntered && isPresignedSaveAttempt) {
                    pendingSaveSnapshot.value = null
                }
                pdfUploadError.value = safeMessage
                showError('Gagal Menyimpan!', safeMessage)
            }
        } finally {
            if (uploadAbortController === controller) {
                uploadAbortController = null
            }
            if (activeSubmitToken === runToken) {
                activeSubmitToken = 0
                pdfUploadStage.value = PRESIGNED_UPLOAD_STAGES.IDLE
                isSubmitting.value = false
            }
        }
    }

    const retryPdfOperation = async () => {
        const retry = pdfRetryState.value
        if (!retry || isSubmitting.value) return
        const activeCooldownUntil = Math.max(retryAfterUntilMs, retry.retryAfterUntil || 0)
        if (activeCooldownUntil > Date.now()) {
            const remaining = Math.ceil((activeCooldownUntil - Date.now()) / 1000)
            pdfUploadError.value = `Terlalu banyak permintaan. Mohon tunggu ${remaining} detik sebelum mencoba lagi.`
            return
        }
        retryAfterUntilMs = 0
        if (retry.kind === 'save' && pendingSaveSnapshot.value) {
            await handleSubmit(pendingSaveSnapshot.value.actionType, {
                usePendingSnapshot: true,
                skipConfirm: true,
            })
            return
        }
        if (retry.kind === 'verify') {
            await handleSubmit(lastAttemptedActionType, {
                verifyExistingFirst: true,
                allowReuploadAfterVerifyMiss: true,
                skipConfirm: true,
            })
            return
        }
        if (retry.kind === 'upload') {
            await handleSubmit(lastAttemptedActionType, {
                verifyExistingFirst: false,
                skipConfirm: true,
            })
        }
    }

    return {
        // State
        router,
        route,
        authStore,
        editPrId,
        isEditMode,
        existingPrNumber,
        existingPrStatus,
        latestRevisionAction,
        existingRequester,
        isLoadingPr,
        currentStep,
        TOTAL_STEPS,
        stepMeta,
        showWorkflowPreview,
        isLoadingMeta,
        isSubmitting,
        isConfirmingSubmit,
        pdfUploadStage,
        pdfUploadStageMessage,
        pdfUploadError,
        pdfRetryState,
        isSaveRecoveryLocked,
        companies,
        divisions,
        availableConfigs,
        itemsCatalog,
        unitsList,
        currenciesList,
        accountingCategories,
        accountingSubcategories,
        accountingAccounts,
        errors,
        stepErrorSummary,
        form,
        today,
        nextWeek,

        // Options
        companyOptions,
        divisionOptions,
        approvalConfigOptions,
        selectedWorkflow,
        selectedWorkflowLevels,
        itemOptions,
        unitOptions,
        accountingCategoryOptions,
        accountingSubcategoryOptions,
        accountingAccountOptions,

        // Metric computeds
        totalQuantity,
        totalEstimatedAmount,
        totalEstimatedAmountInBase,
        daysUntilRequired,
        employeeName,
        employeeNik,
        employeePosition,
        employeeCompanyName,
        employeeDivisionName,
        deliveryAddressPreview,
        refreshDeliveryAddress,

        // Actions
        createEmptyItemRow,
        addItemRow,
        removeItemRow,
        handleItemChange,
        fetchInitialMetadata,
        fetchCurrenciesList,
        fetchItemsSearch,
        fetchUnitsSearch,
        fetchAccountingCategoriesSearch,
        fetchAccountingSubcategoriesSearch,
        fetchAccountingAccountsSearch,
        fetchDivisionsForCompany,
        fetchApprovalConfigs,
        formatDisplayDate,
        markTouched,
        isFieldTouched,
        getFieldError,
        getItemError,
        markItemTouched,
        markStepTouched,
        validateStep,
        goToStep,
        nextStep,
        prevStep,
        validateForm,
        handleSubmit,
        retryPdfOperation,
    }
}
