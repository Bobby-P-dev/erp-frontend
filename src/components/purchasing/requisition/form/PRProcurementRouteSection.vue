<script setup>
import { computed, ref, unref, watch, onBeforeUnmount } from 'vue'
import { Building2, FileSearch, FileText, Info, Loader2, RefreshCw, Route, Trash2, Upload, X } from '@lucide/vue'
import AsyncSearchPicker from '@/components/ui/AsyncSearchPicker.vue'
import ReferenceSourceDisplay from '@/components/purchasing/ReferenceSourceDisplay.vue'
import CompanyDeliveryAddressPreview from '@/components/purchasing/CompanyDeliveryAddressPreview.vue'
import { getSuppliers } from '@/services/supplierServices.js'
import { getPurchaseOrderReferences } from '@/services/purchaseOrderServices.js'
import {
    REFERENCE_SOURCE_TYPES,
    formatFileSize,
    validateQuotationPdfFile,
} from '@/utils/purchaseRequisitionReference.js'
import { showConfirm } from '@/utils/swal.js'

const props = defineProps({
    form: { type: Object, required: true },
    errors: { type: Object, default: () => ({}) },
    readonly: Boolean,
    prId: { type: [Number, String], default: null },
    pdfUploadStage: { type: String, default: '' },
    pdfUploadStageMessage: { type: String, default: '' },
    pdfUploadError: { type: String, default: '' },
    pdfRetryState: { type: Object, default: null },
    isSubmitting: { type: Boolean, default: false },
    isSaveRecoveryLocked: { type: Boolean, default: false },
    deliveryAddressPreview: { type: Object, default: null },
})

const emit = defineEmits(['retry-pdf', 'refresh-delivery-address'])

// Ensure Phase 3 reference_source fields exist even when mounted in isolated harnesses
if (props.form.reference_source_mode === undefined) props.form.reference_source_mode = REFERENCE_SOURCE_TYPES.NONE
if (props.form.reference_po_id === undefined) props.form.reference_po_id = null
if (props.form.reference_po_number === undefined) props.form.reference_po_number = ''
if (props.form.reference_po_can_open === undefined) props.form.reference_po_can_open = false
if (props.form.reference_note === undefined) props.form.reference_note = ''
if (props.form.reference_quotation_file === undefined) props.form.reference_quotation_file = null
if (props.form.reference_local_file === undefined) props.form.reference_local_file = null
if (props.form.reference_remove_quotation_file === undefined) props.form.reference_remove_quotation_file = false
if (props.form.reference_source_unavailable === undefined) props.form.reference_source_unavailable = ''

const sectionRef = ref(null)
const query = ref(''), open = ref(false), rows = ref([]), loading = ref(false), error = ref(''), page = ref(1), lastPage = ref(1)
let timer, request = 0

const poQuery = ref('')
const poOpen = ref(false)
const poRows = ref([])
const poLoading = ref(false)
const poDebouncing = ref(false)
const poError = ref('')
const poCanRetry = ref(true)
const poPage = ref(1)
const poLastPage = ref(1)
const poLastAttempt = ref({ query: '', page: 1 })
let poTimer = null
let poRequest = 0
let poAbortController = null

const fileInputRef = ref(null)
const localFileError = ref('')

const sourceModeOptions = [
    {
        value: REFERENCE_SOURCE_TYPES.PURCHASE_ORDER,
        title: 'Pakai PO sebelumnya',
        text: 'Pilih nomor PO lama dari supplier ini sebagai acuan pembelian.',
    },
    {
        value: REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION,
        title: 'Unggah penawaran PDF',
        text: 'Lampirkan dokumen penawaran harga PDF dari supplier.',
    },
    {
        value: REFERENCE_SOURCE_TYPES.NONE,
        title: 'Lanjut tanpa referensi',
        text: 'Buat atau ajukan PR tanpa menautkan PO maupun lampiran PDF.',
    },
]

const hasPoLookupContext = computed(() => (
    !props.readonly
    && props.form.procurement_route === 'direct_supplier'
    && Number(props.form.company_id) > 0
    && Number(props.form.direct_supplier_id) > 0
))

const sourceTypeError = computed(() => props.errors['reference_source.type'] || props.errors.reference_source || '')
const poIdError = computed(() => props.errors['reference_source.po_id'] || '')
const noteError = computed(() => props.errors['reference_source.note'] || '')
const quotationFileError = computed(() => localFileError.value || props.errors.quotation_pdf || '')
const legacyReferenceError = computed(() => props.errors['direct_purchase_terms.reference'] || '')

const hasLegacyReferenceText = computed(() => (
    props.form.reference_source_mode === REFERENCE_SOURCE_TYPES.NONE
    && Boolean((props.form.direct_purchase_terms?.reference || '').trim())
))

const showLegacyReferenceInput = ref(hasLegacyReferenceText.value)
watch(hasLegacyReferenceText, (val) => {
    if (val) showLegacyReferenceInput.value = true
})

const selectedPoIds = computed(() => (
    props.form.reference_po_id ? [Number(props.form.reference_po_id)] : []
))

const activeSavedQuotation = computed(() => (
    props.form.reference_remove_quotation_file ? null : props.form.reference_quotation_file
))

const readonlyReferenceSource = computed(() => {
    const mode = props.form.reference_source_mode || REFERENCE_SOURCE_TYPES.NONE
    if (!mode) return null
    return {
        type: mode,
        note: props.form.reference_note || null,
        purchase_order: props.form.reference_po_id
            ? {
                id: props.form.reference_po_id,
                number: props.form.reference_po_number || props.form.direct_purchase_terms?.reference || '',
                can_open: Boolean(props.form.reference_po_can_open),
            }
            : null,
        quotation_file: activeSavedQuotation.value,
    }
})

function syncRadioGroup(groupName, activeValue) {
    const inputs = sectionRef.value?.querySelectorAll(`input[type="radio"][name="${groupName}"]`) || []
    for (const input of inputs) {
        input.checked = input.value === String(activeValue ?? '')
    }
}

function hasFilledReferenceData() {
    const mode = props.form.reference_source_mode || REFERENCE_SOURCE_TYPES.NONE
    if (mode === REFERENCE_SOURCE_TYPES.PURCHASE_ORDER) {
        return Boolean(props.form.reference_po_id || (props.form.reference_note || '').trim())
    }
    if (mode === REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION) {
        return Boolean(
            props.form.reference_local_file
            || (props.form.reference_quotation_file && !props.form.reference_remove_quotation_file)
            || (props.form.reference_note || '').trim()
        )
    }
    return Boolean((props.form.direct_purchase_terms?.reference || '').trim())
}

function clearReferenceErrors() {
    localFileError.value = ''
    for (const key of [
        'reference_source',
        'reference_source.type',
        'reference_source.po_id',
        'reference_source.note',
        'quotation_pdf',
        'direct_purchase_terms.reference',
    ]) {
        if (props.errors && key in props.errors) {
            delete props.errors[key]
        }
    }
}

function getActiveFileInput() {
    const el = fileInputRef.value
    if (Array.isArray(el)) return el.find(Boolean) || null
    return el || null
}

function resetFileInputElement() {
    const input = getActiveFileInput()
    if (input) input.value = ''
}

function resetReferenceFields({ clearLegacy = true, markSavedPdfRemoved = false } = {}) {
    cancelPoLookup({ reset: true })
    props.form.reference_po_id = null
    props.form.reference_po_number = ''
    props.form.reference_po_can_open = false
    props.form.reference_note = ''
    props.form.reference_local_file = null
    if (markSavedPdfRemoved && props.form.reference_quotation_file) {
        props.form.reference_remove_quotation_file = true
    }
    props.form.reference_source_unavailable = ''
    resetFileInputElement()
    if (clearLegacy && props.form.direct_purchase_terms) {
        props.form.direct_purchase_terms.reference = ''
        showLegacyReferenceInput.value = false
    }
    clearReferenceErrors()
}

function cancelPoLookup({ reset = false } = {}) {
    clearTimeout(poTimer)
    poTimer = null
    poDebouncing.value = false
    poRequest++
    if (poAbortController) {
        poAbortController.abort()
        poAbortController = null
    }
    poLoading.value = false
    if (reset) {
        poOpen.value = false
        poQuery.value = ''
        poRows.value = []
        poError.value = ''
        poCanRetry.value = true
        poPage.value = 1
        poLastPage.value = 1
        poLastAttempt.value = { query: '', page: 1 }
    }
}

async function search(nextPage = 1) {
    const token = ++request
    if (!props.form.company_id) { rows.value = []; return }
    loading.value = true; error.value = ''
    try {
        const response = await getSuppliers(query.value, nextPage, { company_id: props.form.company_id, is_active: true })
        if (token !== request) return
        rows.value = (response.data || []).filter(row => Number(row.company_id || row.company?.id) === Number(props.form.company_id) && row.is_active)
        page.value = response.meta?.current_page || nextPage
        lastPage.value = response.meta?.last_page || 1
    } catch { if (token === request) error.value = 'Supplier belum dapat dimuat. Silakan coba lagi.' }
    finally { if (token === request) loading.value = false }
}

async function searchPoReferences(nextPage = 1, explicitQuery = null) {
    clearTimeout(poTimer)
    poTimer = null
    poDebouncing.value = false

    if (!hasPoLookupContext.value || !poOpen.value) {
        poRows.value = []
        poLoading.value = false
        return
    }

    const companyId = Number(props.form.company_id)
    const supplierId = Number(props.form.direct_supplier_id)
    const rawQuery = explicitQuery !== null ? explicitQuery : poQuery.value
    const trimmedQuery = typeof rawQuery === 'string' ? rawQuery.trim() : ''

    const token = ++poRequest
    if (poAbortController) {
        poAbortController.abort()
    }
    const controller = new AbortController()
    poAbortController = controller

    const isCurrent = () => (
        token === poRequest
        && !controller.signal.aborted
        && poOpen.value
        && !props.readonly
        && props.form.procurement_route === 'direct_supplier'
        && props.form.reference_source_mode === REFERENCE_SOURCE_TYPES.PURCHASE_ORDER
        && Number(props.form.company_id) === companyId
        && Number(props.form.direct_supplier_id) === supplierId
    )

    poLastAttempt.value = { query: trimmedQuery, page: nextPage }
    poLoading.value = true
    poError.value = ''
    poCanRetry.value = true

    try {
        const response = await getPurchaseOrderReferences({
            companyId,
            supplierId,
            search: trimmedQuery,
            page: nextPage,
            perPage: 10,
            signal: controller.signal,
        })
        if (!isCurrent()) return

        const items = Array.isArray(response?.data) ? response.data : []
        poRows.value = items
            .filter(row => row?.po_number)
            .map(row => ({
                ...row,
                name: row.po_number,
            }))
        poPage.value = Number(response?.meta?.current_page) || nextPage
        poLastPage.value = Number(response?.meta?.last_page) || 1
    } catch (err) {
        if (!isCurrent() || err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError' || err?.name === 'AbortError') {
            return
        }
        const status = err?.response?.status
        if (status === 401) {
            poError.value = 'Sesi Anda bermasalah atau telah berakhir. Muat ulang halaman untuk masuk kembali.'
            poCanRetry.value = false
        } else if (status === 403) {
            poError.value = 'Akses pencarian PO sebelumnya ditolak untuk akun ini.'
            poCanRetry.value = false
        } else if (status === 422) {
            poError.value = err?.response?.data?.message || 'Filter pencarian PO referensi tidak valid.'
            poCanRetry.value = false
        } else {
            poError.value = 'Daftar PO sebelumnya belum dapat dimuat. Silakan coba lagi.'
            poCanRetry.value = true
        }
        poRows.value = []
    } finally {
        if (token === poRequest) {
            poLoading.value = false
            if (poAbortController === controller) {
                poAbortController = null
            }
        }
    }
}

function retryPoReferences() {
    searchPoReferences(poLastAttempt.value.page, poLastAttempt.value.query)
}

function selectPoReference(row) {
    props.form.reference_po_id = Number(row.id)
    props.form.reference_po_number = row.po_number || row.name || ''
    props.form.reference_source_unavailable = ''
    if (props.errors && 'reference_source.po_id' in props.errors) {
        delete props.errors['reference_source.po_id']
    }
}

function clearSelectedPo() {
    props.form.reference_po_id = null
    props.form.reference_po_number = ''
    props.form.reference_po_can_open = false
}

function triggerPdfPicker() {
    const input = getActiveFileInput()
    if (input) {
        input.value = ''
        input.click()
    }
}

function handlePdfFileChange(event) {
    const file = event?.target?.files?.[0] || null
    if (!file) return
    const check = validateQuotationPdfFile(file)
    if (!check.valid) {
        localFileError.value = check.error
        resetFileInputElement()
        return
    }
    localFileError.value = ''
    if (props.errors && 'quotation_pdf' in props.errors) {
        delete props.errors.quotation_pdf
    }
    // Keep reference_remove_quotation_file untouched: if saved PDF was previously deleted,
    // removing this local replacement later will still keep saved PDF deleted;
    // if user directly replaced saved PDF without deleting first, removing local file restores saved PDF.
    props.form.reference_local_file = file
    props.form.reference_source_unavailable = ''
}

function removeQuotationPdf() {
    localFileError.value = ''
    resetFileInputElement()
    if (props.form.reference_local_file) {
        props.form.reference_local_file = null
        return
    }
    if (props.form.reference_quotation_file) {
        props.form.reference_remove_quotation_file = true
    }
}

async function handleSourceModeChange(nextMode) {
    const currentMode = props.form.reference_source_mode || REFERENCE_SOURCE_TYPES.NONE
    if (nextMode === currentMode) return
    if (hasFilledReferenceData()) {
        syncRadioGroup('reference-source-mode', currentMode)
        const confirmed = await showConfirm(
            'Ubah Referensi Pembelian?',
            'Pilihan PO, file PDF, atau catatan referensi saat ini akan dikosongkan. Lanjutkan?',
            'Ya, Ganti',
            'Batal'
        )
        if (!confirmed) {
            syncRadioGroup('reference-source-mode', currentMode)
            return
        }
    }
    const hadActiveSavedPdf = Boolean(
        currentMode === REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION
        && props.form.reference_quotation_file
        && !props.form.reference_remove_quotation_file
    )
    resetReferenceFields({ clearLegacy: true, markSavedPdfRemoved: hadActiveSavedPdf })
    props.form.reference_source_mode = nextMode
    syncRadioGroup('reference-source-mode', nextMode)
}

async function handleRouteChange(nextRoute) {
    const currentRoute = props.form.procurement_route
    if (nextRoute === currentRoute) return
    if (nextRoute === 'standard' && hasFilledReferenceData()) {
        syncRadioGroup('procurement-route', currentRoute)
        const confirmed = await showConfirm(
            'Pindah ke Jalur Standar?',
            'Supplier tujuan dan data referensi pembelian yang sudah diisi akan dikosongkan. Lanjutkan?',
            'Ya, Pindah',
            'Batal'
        )
        if (!confirmed) {
            syncRadioGroup('procurement-route', currentRoute)
            return
        }
    }
    props.form.procurement_route = nextRoute
    syncRadioGroup('procurement-route', nextRoute)
}

async function select(row) {
    const previousSupplierId = Number(props.form.direct_supplier_id || 0)
    const nextSupplierId = Number(row.id || 0)
    if (previousSupplierId > 0 && previousSupplierId !== nextSupplierId && hasFilledReferenceData()) {
        const confirmed = await showConfirm(
            'Ganti Supplier Tujuan?',
            'Referensi pembelian (PO, PDF penawaran, atau catatan) milik supplier sebelumnya akan dikosongkan. Ketentuan pembayaran dan alamat tetap dipertahankan. Lanjutkan?',
            'Ya, Ganti Supplier',
            'Batal'
        )
        if (!confirmed) return
    }
    props.form.direct_supplier_id = row.id
    props.form.direct_supplier_name = row.name
    if (previousSupplierId > 0 && previousSupplierId !== nextSupplierId) {
        resetReferenceFields({ clearLegacy: true, markSavedPdfRemoved: true })
        props.form.reference_quotation_file = null
    }
}

watch(open, value => { if (value) search() })
watch(query, () => { clearTimeout(timer); timer = setTimeout(() => search(), 250) })

watch(poOpen, value => {
    if (value) {
        if (!hasPoLookupContext.value) {
            poOpen.value = false
            return
        }
        searchPoReferences(1)
    } else {
        cancelPoLookup({ reset: false })
    }
})

watch(poQuery, () => {
    if (!poOpen.value) return
    clearTimeout(poTimer)
    poTimer = null
    if (poAbortController) {
        poAbortController.abort()
        poAbortController = null
    }
    poRequest++
    poDebouncing.value = true
    poError.value = ''
    poTimer = setTimeout(() => {
        searchPoReferences(1)
    }, 250)
})

watch(() => props.form.company_id, (value, old) => {
    request++; rows.value = []; open.value = false
    cancelPoLookup({ reset: true })
    if (old && value !== old) {
        const hadSavedPdf = Boolean(props.form.reference_quotation_file || props.form.reference_remove_quotation_file)
        props.form.direct_supplier_id = null
        props.form.direct_supplier_name = ''
        props.form.direct_purchase_terms = { payment_terms: '', delivery_address: '', reference: '' }
        props.form.reference_source_mode = REFERENCE_SOURCE_TYPES.NONE
        props.form.reference_quotation_file = null
        props.form.reference_remove_quotation_file = hadSavedPdf
        resetReferenceFields({ clearLegacy: true })
    }
})

watch(() => props.form.direct_supplier_id, (value, old) => {
    if (value !== old) {
        cancelPoLookup({ reset: true })
    }
})

watch(() => props.form.procurement_route, value => {
    if (value === 'standard') {
        const hadSavedPdf = Boolean(props.form.reference_quotation_file || props.form.reference_remove_quotation_file)
        props.form.direct_supplier_id = null
        props.form.direct_supplier_name = ''
        props.form.direct_purchase_terms = { payment_terms: '', delivery_address: '', reference: '' }
        props.form.reference_source_mode = REFERENCE_SOURCE_TYPES.NONE
        props.form.reference_quotation_file = null
        props.form.reference_remove_quotation_file = hadSavedPdf
        resetReferenceFields({ clearLegacy: true })
    }
})

onBeforeUnmount(() => {
    clearTimeout(timer)
    request++
    cancelPoLookup({ reset: false })
})
</script>

<template>
    <section ref="sectionRef" class="space-y-6 rounded-2xl border border-slate-200/90 bg-white p-5 sm:p-7 shadow-2xs" aria-label="Jalur pengadaan">
        <div class="flex items-start gap-3.5">
            <span class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#014BAA] ring-1 ring-blue-100">
                <Route class="size-5" aria-hidden="true" />
            </span>
            <div class="min-w-0">
                <h2 class="text-lg font-bold tracking-tight text-slate-900">Bagaimana pembeliannya?</h2>
                <p class="mt-0.5 text-sm text-slate-500">Tentukan jalur sesuai kesiapan supplier dan harga barang.</p>
            </div>
        </div>

        <fieldset v-if="!readonly" class="grid gap-3.5 sm:grid-cols-2">
            <legend class="sr-only">Pilih jalur pengadaan</legend>
            <label
                v-for="option in [
                    { value: 'standard', title: 'Cari supplier melalui pengadaan', text: 'PR disetujui → rencana pengadaan → proses pembelian.' },
                    { value: 'direct_supplier', title: 'Supplier sudah ditentukan / repeat order', text: 'PR disetujui → langsung buat PO untuk supplier pilihan.' }
                ]"
                :key="option.value"
                class="flex min-h-12 cursor-pointer items-start gap-3.5 rounded-xl border p-4 transition-all"
                :class="form.procurement_route === option.value
                    ? 'border-[#014BAA] bg-blue-50/50 ring-2 ring-[#014BAA]/15 shadow-2xs'
                    : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'"
            >
                <input
                    :checked="form.procurement_route === option.value"
                    type="radio"
                    name="procurement-route"
                    :value="option.value"
                    class="mt-1 size-4 shrink-0 accent-[#014BAA]"
                    @change="handleRouteChange(option.value)"
                />
                <span class="min-w-0">
                    <span class="block text-sm sm:text-base font-semibold text-slate-900">{{ option.title }}</span>
                    <span class="mt-1 block text-xs sm:text-sm leading-relaxed text-slate-600">{{ option.text }}</span>
                </span>
            </label>
        </fieldset>

        <div
            v-if="form.procurement_route === 'direct_supplier'"
            class="w-full min-w-0 rounded-2xl border border-slate-200/90 bg-slate-50/70 p-4 sm:p-6"
        >
            <template v-if="!readonly">
                <div class="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
                    <!-- KOLOM KIRI (UTAMA): SUPPLIER & REFERENSI PEMBELIAN -->
                    <div class="min-w-0 space-y-5 lg:col-span-7">
                        <!-- 1. SUPPLIER TUJUAN -->
                        <div class="rounded-xl border border-slate-200/80 bg-white p-4 sm:p-5 shadow-2xs space-y-2.5">
                            <div class="flex items-center justify-between gap-2">
                                <p class="text-sm sm:text-base font-semibold text-slate-900">
                                    Supplier tujuan <span class="text-rose-600">*</span>
                                </p>
                                <span class="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                                    Wajib
                                </span>
                            </div>
                            <AsyncSearchPicker
                                id="pr-direct-supplier"
                                v-model:open="open"
                                v-model:query="query"
                                trigger-label="Pilih supplier tujuan"
                                search-label="Cari supplier tujuan"
                                :value-label="form.direct_supplier_name"
                                :rows="rows"
                                :selected-ids="form.direct_supplier_id ? [form.direct_supplier_id] : []"
                                :loading="loading"
                                :error="error"
                                :invalid="Boolean(errors.direct_supplier_id)"
                                :page="page"
                                :last-page="lastPage"
                                trigger-class="text-base"
                                @select="select"
                                @page="search"
                                @retry="search()"
                            >
                                <template #icon><Building2 class="size-4" /></template>
                            </AsyncSearchPicker>
                            <p v-if="errors.direct_supplier_id" role="alert" class="text-sm font-medium text-rose-700">
                                {{ errors.direct_supplier_id }}
                            </p>
                        </div>

                        <!-- 2. REFERENSI PEMBELIAN (OPSIONAL) -->
                        <div class="min-w-0 rounded-xl border border-slate-200/80 bg-white p-4 sm:p-5 shadow-2xs space-y-4">
                            <input
                                id="pr-quotation-pdf-input"
                                ref="fileInputRef"
                                type="file"
                                accept="application/pdf,.pdf"
                                tabindex="-1"
                                aria-hidden="true"
                                class="sr-only"
                                @change="handlePdfFileChange"
                            />
                            <div class="flex flex-wrap items-start justify-between gap-2">
                                <div>
                                    <h3 class="text-sm sm:text-base font-semibold text-slate-900">Referensi pembelian (opsional)</h3>
                                    <p class="mt-0.5 text-xs sm:text-sm text-slate-500">Punya PO lama atau penawaran harga dari supplier?</p>
                                </div>
                                <span class="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                                    Opsional
                                </span>
                            </div>

                            <fieldset class="min-w-0 max-w-full" aria-label="Pilihan referensi pembelian">
                                <legend class="sr-only">Referensi pembelian (opsional)</legend>
                                <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                                    <label
                                        v-for="opt in sourceModeOptions"
                                        :key="opt.value || 'none'"
                                        class="flex min-h-12 cursor-pointer items-start gap-2.5 rounded-xl border p-3.5 transition-all"
                                        :class="form.reference_source_mode === opt.value
                                            ? 'border-[#014BAA] bg-blue-50/60 ring-1 ring-[#014BAA]/25'
                                            : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/70'"
                                    >
                                        <input
                                            :checked="form.reference_source_mode === opt.value"
                                            type="radio"
                                            name="reference-source-mode"
                                            :value="opt.value"
                                            :aria-invalid="Boolean(sourceTypeError) || undefined"
                                            class="mt-0.5 size-4 shrink-0 accent-[#014BAA]"
                                            @change="handleSourceModeChange(opt.value)"
                                        />
                                        <span class="min-w-0 flex-1">
                                            <span class="block text-sm font-semibold leading-snug text-slate-900">{{ opt.title }}</span>
                                            <span class="mt-1 block text-xs leading-relaxed text-slate-500">{{ opt.text }}</span>
                                        </span>
                                    </label>
                                </div>
                            </fieldset>

                            <!-- Panel kontrol aktif untuk opsi referensi terpilih -->
                            <div class="min-w-0 max-w-full space-y-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4">
                                <div
                                    v-if="form.reference_source_unavailable"
                                    role="status"
                                    class="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900"
                                >
                                    {{ form.reference_source_unavailable }}
                                </div>

                                <!-- Opsi A: Pakai PO sebelumnya -->
                                <template v-if="form.reference_source_mode === REFERENCE_SOURCE_TYPES.PURCHASE_ORDER">
                                    <div class="space-y-2.5">
                                        <p v-if="!hasPoLookupContext" id="pr-direct-reference-hint" class="text-sm text-slate-600">
                                            Pilih supplier tujuan dulu untuk mencari PO.
                                        </p>

                                        <div
                                            v-if="form.reference_po_id && form.reference_po_number"
                                            class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3"
                                        >
                                            <div class="min-w-0">
                                                <span class="block text-xs font-medium text-slate-600">PO terpilih</span>
                                                <span class="block text-sm sm:text-base font-semibold text-slate-900 break-words">{{ form.reference_po_number }}</span>
                                            </div>
                                            <button
                                                type="button"
                                                class="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                                                @click="clearSelectedPo"
                                            >
                                                <X class="size-4" aria-hidden="true" />
                                                <span>Hapus pilihan</span>
                                            </button>
                                        </div>

                                        <AsyncSearchPicker
                                            id="pr-direct-po-reference"
                                            v-model:open="poOpen"
                                            v-model:query="poQuery"
                                            :trigger-label="form.reference_po_id ? 'Ganti PO' : 'Cari PO sebelumnya'"
                                            search-label="Cari PO sebelumnya"
                                            placeholder="Ketik sebagian nomor PO"
                                            :value-label="form.reference_po_id ? 'Ganti PO' : ''"
                                            :disabled="!hasPoLookupContext"
                                            :invalid="Boolean(poIdError)"
                                            :rows="poRows"
                                            :selected-ids="selectedPoIds"
                                            :loading="poLoading || poDebouncing"
                                            :error="poError"
                                            :show-retry="poCanRetry"
                                            empty-text="Belum ada PO historis yang sesuai untuk perusahaan dan supplier ini."
                                            :page="poPage"
                                            :last-page="poLastPage"
                                            page-label="Halaman hasil pencarian PO sebelumnya"
                                            trigger-class="text-base"
                                            @select="selectPoReference"
                                            @page="searchPoReferences"
                                            @retry="retryPoReferences"
                                        >
                                            <template #icon><FileSearch class="size-4" /></template>
                                            <template #option="{ row }">
                                                <span class="block truncate text-base font-semibold text-slate-900">{{ row.po_number }}</span>
                                                <span v-if="row.po_date || row.status_label" class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-slate-600">
                                                    <span v-if="row.po_date">{{ row.po_date }}</span>
                                                    <span v-if="row.po_date && row.status_label" aria-hidden="true">·</span>
                                                    <span v-if="row.status_label">{{ row.status_label }}</span>
                                                </span>
                                            </template>
                                        </AsyncSearchPicker>
                                        <p v-if="poIdError" role="alert" class="text-sm font-medium text-rose-700">
                                            {{ poIdError }}
                                        </p>
                                    </div>

                                    <div>
                                        <label for="pr-reference-note" class="block text-sm font-semibold text-slate-800">
                                            Catatan referensi (opsional)
                                        </label>
                                        <input
                                            id="pr-reference-note"
                                            v-model="form.reference_note"
                                            placeholder="Contoh: Mengikuti harga kontrak triwulan IV"
                                            :aria-invalid="Boolean(noteError) || undefined"
                                            class="mt-1.5 min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-base text-slate-900 placeholder:text-slate-400 outline-none transition-colors focus:border-[#014BAA] focus:ring-2 focus:ring-blue-100"
                                            :class="noteError ? 'border-rose-500 focus:border-rose-600 focus:ring-rose-100' : 'border-slate-300'"
                                        />
                                        <p v-if="noteError" role="alert" class="mt-1.5 text-sm font-medium text-rose-700">
                                            {{ noteError }}
                                        </p>
                                    </div>
                                </template>

                                <!-- Opsi B: Unggah penawaran PDF -->
                                <template v-else-if="form.reference_source_mode === REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION">
                                    <div class="space-y-3">
                                        <!-- File lokal baru terpilih -->
                                        <div
                                            v-if="form.reference_local_file"
                                            class="min-w-0 max-w-full space-y-3 rounded-xl border border-blue-200 bg-blue-50/60 p-4"
                                        >
                                            <ReferenceSourceDisplay
                                                :reference-source="{ type: REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION }"
                                                :local-file="form.reference_local_file"
                                                compact
                                            />
                                            <div class="flex flex-wrap items-center gap-2.5">
                                                <button
                                                    id="pr-quotation-pdf-trigger"
                                                    type="button"
                                                    :disabled="isSubmitting || isSaveRecoveryLocked"
                                                    :aria-invalid="Boolean(quotationFileError) || undefined"
                                                    :aria-describedby="quotationFileError ? 'pr-quotation-pdf-error' : 'pr-quotation-pdf-hint'"
                                                    class="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60"
                                                    @click="triggerPdfPicker"
                                                >
                                                    <Upload class="size-4" aria-hidden="true" />
                                                    <span>Ganti PDF</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    :disabled="isSubmitting || isSaveRecoveryLocked"
                                                    class="inline-flex min-h-11 items-center gap-2 rounded-xl border border-rose-300 bg-white px-4 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600 disabled:opacity-60"
                                                    @click="removeQuotationPdf"
                                                >
                                                    <Trash2 class="size-4" aria-hidden="true" />
                                                    <span>Hapus PDF</span>
                                                </button>
                                            </div>
                                        </div>

                                        <!-- File PDF sudah tersimpan di server -->
                                        <div
                                            v-else-if="activeSavedQuotation"
                                            class="min-w-0 max-w-full space-y-3 rounded-xl border border-slate-200 bg-white p-4"
                                        >
                                            <div class="min-w-0 space-y-1">
                                                <span class="inline-flex rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-200/70">
                                                    Sudah tersimpan
                                                </span>
                                                <ReferenceSourceDisplay
                                                    :reference-source="{ type: REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION, quotation_file: activeSavedQuotation }"
                                                    :pr-id="prId"
                                                    compact
                                                />
                                            </div>
                                            <div class="flex flex-wrap items-center gap-2.5">
                                                <button
                                                    id="pr-quotation-pdf-trigger"
                                                    type="button"
                                                    :disabled="isSubmitting || isSaveRecoveryLocked"
                                                    :aria-invalid="Boolean(quotationFileError) || undefined"
                                                    :aria-describedby="quotationFileError ? 'pr-quotation-pdf-error' : 'pr-quotation-pdf-hint'"
                                                    class="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60"
                                                    @click="triggerPdfPicker"
                                                >
                                                    <Upload class="size-4" aria-hidden="true" />
                                                    <span>Ganti PDF</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    :disabled="isSubmitting || isSaveRecoveryLocked"
                                                    class="inline-flex min-h-11 items-center gap-2 rounded-xl border border-rose-300 bg-white px-4 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600 disabled:opacity-60"
                                                    @click="removeQuotationPdf"
                                                >
                                                    <Trash2 class="size-4" aria-hidden="true" />
                                                    <span>Hapus PDF</span>
                                                </button>
                                            </div>
                                        </div>

                                        <!-- Belum ada file PDF -->
                                        <div v-else>
                                            <button
                                                id="pr-quotation-pdf-trigger"
                                                type="button"
                                                :disabled="isSubmitting || isSaveRecoveryLocked"
                                                :aria-invalid="Boolean(quotationFileError) || undefined"
                                                :aria-describedby="quotationFileError ? 'pr-quotation-pdf-error' : 'pr-quotation-pdf-hint'"
                                                class="group flex min-h-14 w-full items-center gap-3.5 rounded-xl border border-dashed bg-white px-4 py-3.5 text-left transition-all hover:border-[#014BAA] hover:bg-blue-50/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60"
                                                :class="quotationFileError ? 'border-rose-500 bg-rose-50/40 text-rose-700' : 'border-slate-300 text-slate-800'"
                                                @click="triggerPdfPicker"
                                            >
                                                <span
                                                    class="flex size-10 shrink-0 items-center justify-center rounded-lg transition-colors"
                                                    :class="quotationFileError ? 'bg-rose-100 text-rose-700' : 'bg-blue-50 text-[#014BAA] group-hover:bg-blue-100'"
                                                >
                                                    <Upload class="size-4" aria-hidden="true" />
                                                </span>
                                                <span class="min-w-0 flex-1">
                                                    <span class="block text-sm sm:text-base font-semibold" :class="quotationFileError ? 'text-rose-700' : 'text-[#014BAA]'">
                                                        Pilih file PDF
                                                    </span>
                                                    <span id="pr-quotation-pdf-hint" class="mt-0.5 block text-xs sm:text-sm text-slate-500">
                                                        PDF maksimal 10 MB. File wajib saat PR diajukan.
                                                    </span>
                                                </span>
                                            </button>
                                        </div>

                                        <!-- Pengumuman status proses unggah PDF tanpa memindahkan fokus -->
                                        <div
                                            role="status"
                                            aria-live="polite"
                                            aria-atomic="true"
                                            class="min-h-0"
                                        >
                                            <div
                                                v-if="pdfUploadStageMessage"
                                                class="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50/80 px-3.5 py-2.5 text-sm font-medium text-[#014BAA]"
                                            >
                                                <Loader2 class="size-4 shrink-0 animate-spin" aria-hidden="true" />
                                                <span>{{ pdfUploadStageMessage }}</span>
                                            </div>
                                        </div>

                                        <div
                                            v-if="!isSaveRecoveryLocked && (pdfUploadError || pdfRetryState)"
                                            role="alert"
                                            class="space-y-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-3 text-sm text-amber-950"
                                        >
                                            <p class="leading-relaxed">{{ pdfRetryState?.message || pdfUploadError }}</p>
                                            <div v-if="pdfRetryState?.label || pdfRetryState?.showPrListLink" class="flex flex-wrap items-center gap-2">
                                                <button
                                                    v-if="pdfRetryState?.label"
                                                    type="button"
                                                    :disabled="isSubmitting"
                                                    class="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-amber-400 bg-white px-3.5 py-2 text-sm font-semibold text-amber-950 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60"
                                                    @click="emit('retry-pdf')"
                                                >
                                                    <RefreshCw class="size-4" aria-hidden="true" />
                                                    <span>{{ pdfRetryState.label }}</span>
                                                </button>
                                                <router-link
                                                    v-if="pdfRetryState?.showPrListLink"
                                                    :to="{ name: 'user.purchasing.requisitions' }"
                                                    class="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                                                >
                                                    <span>Periksa Daftar PR</span>
                                                </router-link>
                                            </div>
                                        </div>

                                        <p
                                            v-if="form.reference_local_file || activeSavedQuotation"
                                            id="pr-quotation-pdf-hint"
                                            class="text-xs sm:text-sm text-slate-500"
                                        >
                                            PDF maksimal 10 MB. File wajib saat PR diajukan.
                                        </p>
                                        <p v-if="quotationFileError" id="pr-quotation-pdf-error" role="alert" class="text-sm font-medium text-rose-700">
                                            {{ quotationFileError }}
                                        </p>
                                    </div>

                                    <div>
                                        <label for="pr-reference-note" class="block text-sm font-semibold text-slate-800">
                                            Nomor penawaran atau catatan (opsional)
                                        </label>
                                        <input
                                            id="pr-reference-note"
                                            v-model="form.reference_note"
                                            placeholder="Contoh: QUO-2026-118 / berlaku sampai 30 Desember"
                                            :aria-invalid="Boolean(noteError) || undefined"
                                            class="mt-1.5 min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-base text-slate-900 placeholder:text-slate-400 outline-none transition-colors focus:border-[#014BAA] focus:ring-2 focus:ring-blue-100"
                                            :class="noteError ? 'border-rose-500 focus:border-rose-600 focus:ring-rose-100' : 'border-slate-300'"
                                        />
                                        <p v-if="noteError" role="alert" class="mt-1.5 text-sm font-medium text-rose-700">
                                            {{ noteError }}
                                        </p>
                                    </div>
                                </template>

                                <!-- Opsi C: Lanjut tanpa referensi -->
                                <template v-else>
                                    <p class="text-sm text-slate-600">
                                        Anda bisa menyimpan draf atau mengajukan PR tanpa lampiran.
                                    </p>
                                    <div v-if="showLegacyReferenceInput" class="space-y-1.5">
                                        <label for="pr-direct-reference" class="block text-sm font-semibold text-slate-800">
                                            Referensi lama
                                        </label>
                                        <input
                                            id="pr-direct-reference"
                                            v-model="form.direct_purchase_terms.reference"
                                            placeholder="Teks referensi lama"
                                            :aria-invalid="Boolean(legacyReferenceError) || undefined"
                                            class="min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-base text-slate-900 placeholder:text-slate-400 outline-none transition-colors focus:border-[#014BAA] focus:ring-2 focus:ring-blue-100"
                                            :class="legacyReferenceError ? 'border-rose-500 focus:border-rose-600 focus:ring-rose-100' : 'border-slate-300'"
                                        />
                                        <p v-if="legacyReferenceError" role="alert" class="text-sm font-medium text-rose-700">
                                            {{ legacyReferenceError }}
                                        </p>
                                    </div>
                                </template>
                            </div>

                            <p v-if="sourceTypeError" role="alert" class="text-sm font-medium text-rose-700">
                                {{ sourceTypeError }}
                            </p>
                        </div>
                    </div>

                    <!-- KOLOM KANAN: PEMBAYARAN, PENGIRIMAN & RINGKASAN ATURAN -->
                    <div class="min-w-0 space-y-5 lg:col-span-5">
                        <!-- 3. PEMBAYARAN DAN PENGIRIMAN -->
                        <div class="rounded-xl border border-slate-200/80 bg-white p-4 sm:p-5 shadow-2xs space-y-4">
                            <div>
                                <h3 class="text-sm sm:text-base font-semibold text-slate-900">Pembayaran dan pengiriman</h3>
                                <p class="mt-0.5 text-xs sm:text-sm text-slate-500">Syarat pembayaran dan tujuan penerimaan barang untuk PO.</p>
                            </div>
                            <div class="space-y-4">
                                <div>
                                    <label for="pr-payment-terms" class="block text-sm font-semibold text-slate-800">
                                        Ketentuan pembayaran
                                    </label>
                                    <input
                                        id="pr-payment-terms"
                                        v-model="form.direct_purchase_terms.payment_terms"
                                        maxlength="255"
                                        placeholder="Contoh: 30 hari setelah invoice"
                                        class="mt-1.5 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900 placeholder:text-slate-400 outline-none transition-colors focus:border-[#014BAA] focus:ring-2 focus:ring-blue-100"
                                    />
                                </div>
                                <div>
                                    <CompanyDeliveryAddressPreview
                                        container-id="pr-delivery-address-preview"
                                        :status="unref(deliveryAddressPreview?.status) || 'unselected'"
                                        :company-label="unref(deliveryAddressPreview?.companyDisplayLabel) || ''"
                                        :address="unref(deliveryAddressPreview?.address) ?? null"
                                        :error-message="unref(deliveryAddressPreview?.errorMessage) || ''"
                                        :server-error="errors['direct_purchase_terms.delivery_address'] || ''"
                                        unselected-text="Perusahaan pemohon belum ditentukan sehingga alamat pengiriman belum dapat dimuat."
                                        @refresh="emit('refresh-delivery-address')"
                                    />
                                </div>
                            </div>
                        </div>

                        <!-- CATATAN ATURAN JALUR DIRECT SUPPLIER -->
                        <div class="flex items-start gap-3 rounded-xl border border-blue-200/80 bg-blue-50/70 px-4 py-3.5 text-xs sm:text-sm leading-relaxed text-blue-950">
                            <Info class="mt-0.5 size-4 shrink-0 text-[#014BAA]" aria-hidden="true" />
                            <p>
                                Isi harga satuan yang sudah disepakati pada daftar barang. Supplier, jumlah, harga dan ketentuan ini menjadi dasar approval PR dan PO. Satu PR untuk satu supplier.
                            </p>
                        </div>
                    </div>
                </div>
            </template>

            <template v-else>
                <div class="space-y-4">
                    <p class="text-base font-semibold text-slate-900">{{ form.direct_supplier_name }} · Langsung ke PO</p>
                    <dl class="grid gap-3 text-sm sm:grid-cols-2">
                        <div>
                            <dt class="text-slate-600">Referensi pembelian</dt>
                            <dd class="mt-0.5">
                                <ReferenceSourceDisplay
                                    :reference-source="readonlyReferenceSource"
                                    :legacy-reference="form.direct_purchase_terms?.reference || ''"
                                    :pr-id="prId"
                                    :local-file="form.reference_local_file"
                                    :remove-quotation-file="form.reference_remove_quotation_file"
                                />
                            </dd>
                        </div>
                        <div>
                            <dt class="text-slate-600">Pembayaran</dt>
                            <dd class="text-slate-900">{{ form.direct_purchase_terms.payment_terms || 'Belum diisi' }}</dd>
                        </div>
                        <div class="sm:col-span-2">
                            <dt class="text-slate-600">Alamat pengiriman</dt>
                            <dd class="whitespace-pre-line break-words text-slate-900">{{ form.direct_purchase_terms.delivery_address || 'Belum dicantumkan' }}</dd>
                        </div>
                    </dl>
                    <p class="text-sm leading-relaxed text-blue-900">
                        Isi harga satuan yang sudah disepakati pada daftar barang. Supplier, jumlah, harga dan ketentuan ini menjadi dasar approval PR dan PO. Satu PR untuk satu supplier.
                    </p>
                </div>
            </template>
        </div>

        <p v-else-if="readonly" class="text-sm text-slate-600">
            Jalur pengadaan standar melalui rencana pengadaan setelah PR disetujui.
        </p>
    </section>
</template>
