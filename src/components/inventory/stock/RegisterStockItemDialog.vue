<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { AlertCircle, CheckCircle2, Loader2, PackageCheck, RefreshCw } from '@lucide/vue'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import BaseButton from '@/components/ui/BaseButton.vue'
import SearchableSelect from '@/components/ui/SearchableSelect.vue'
import { useAuthStore } from '@/stores/auth.js'
import { searchCompanies } from '@/services/companyServices.js'
import { searchUnits } from '@/services/unitServices.js'
import { listStockItems, registerStockItem } from '@/services/stockInventoryServices.js'
import {
    extractStockRegistrationError,
    findRegisteredStockItem,
    isAbortLikeError,
    isInternalSuperAdmin,
    isPcsUnitCode,
    mergeCompanyOptions,
    mergeUnitOptions,
    normalizeCompanyRecord,
    parsePositiveId,
    resolveConfirmedTargetCompany,
    resolveInitialStockUnitId,
    resolveOwnCompany,
} from '@/utils/stockItemRegistration.js'
import { showSuccess } from '@/utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    item: { type: Object, default: null },
    initialUnits: { type: Array, default: () => [] },
})

const emit = defineEmits(['close', 'registered'])

const auth = useAuthStore()
const isSuperAdmin = computed(() => isInternalSuperAdmin(auth))
const ownCompany = computed(() => resolveOwnCompany(auth))

const companies = ref([])
const companiesLoading = ref(false)
const companySearching = ref(false)
const companiesError = ref('')
const companySearchError = ref('')
const selectedCompanyId = ref('')
const selectedCompanyRecord = ref(null)

const units = ref([])
const unitsLoading = ref(false)

// status: 'idle' | 'loading' | 'registered' | 'unregistered' | 'lookup_error'
const lookupStatus = ref('idle')
const lookupError = ref('')
const registeredStockItem = ref(null)

const form = ref({
    stock_unit_id: '',
    allows_fraction: false,
})
const submitting = ref(false)
const submitError = ref('')
const fieldErrors = ref({})
const successMessage = ref('')

let dialogEpoch = 0
let lookupEpoch = 0
let companySearchEpoch = 0
let unitSearchEpoch = 0
let activeLookupController = null
let activeCompanySearchController = null

const companyOptions = computed(() =>
    mergeCompanyOptions(companies.value, selectedCompanyRecord.value)
)

const confirmedTargetCompany = computed(() =>
    resolveConfirmedTargetCompany({
        isSuperAdmin: isSuperAdmin.value,
        ownCompany: ownCompany.value,
        selectedCompanyId: selectedCompanyId.value,
        selectedCompanyRecord: selectedCompanyRecord.value,
        companies: companies.value,
        companiesLoading: companiesLoading.value,
        companiesError: companiesError.value,
    })
)

const unitOptions = computed(() =>
    mergeUnitOptions(units.value, props.item, registeredStockItem.value)
)

const selectedUnitOption = computed(() =>
    unitOptions.value.find((opt) => Number(opt.value) === Number(form.value.stock_unit_id)) ?? null
)

const isSelectedUnitPcs = computed(() => isPcsUnitCode(selectedUnitOption.value?.code))

const selectedCompanyLabel = computed(() => {
    const target = confirmedTargetCompany.value
    if (target) {
        return target.code ? `${target.name} (${target.code})` : target.name
    }
    if (!isSuperAdmin.value && ownCompany.value) {
        return ownCompany.value.code
            ? `${ownCompany.value.name} (${ownCompany.value.code})`
            : ownCompany.value.name
    }
    return '-'
})

const canSubmit = computed(() =>
    props.open
    && lookupStatus.value === 'unregistered'
    && !submitting.value
    && confirmedTargetCompany.value !== null
    && parsePositiveId(form.value.stock_unit_id) !== null
)

function cancelActiveLookup() {
    if (activeLookupController) {
        activeLookupController.abort()
        activeLookupController = null
    }
}

function cancelActiveCompanySearch() {
    if (activeCompanySearchController) {
        activeCompanySearchController.abort()
        activeCompanySearchController = null
    }
}

function resetFormForUnregistered() {
    const defaultUnitId = resolveInitialStockUnitId(props.item, unitOptions.value)
    const defaultUnit = unitOptions.value.find((opt) => Number(opt.value) === Number(defaultUnitId)) ?? null
    form.value = {
        stock_unit_id: defaultUnitId,
        allows_fraction: isPcsUnitCode(defaultUnit?.code) ? false : false,
    }
}

watch(
    () => form.value.stock_unit_id,
    () => {
        if (isSelectedUnitPcs.value && form.value.allows_fraction) {
            form.value.allows_fraction = false
        }
        if (fieldErrors.value.stock_unit_id) {
            const next = { ...fieldErrors.value }
            delete next.stock_unit_id
            fieldErrors.value = next
        }
        if (isSelectedUnitPcs.value && fieldErrors.value.allows_fraction) {
            const next = { ...fieldErrors.value }
            delete next.allows_fraction
            fieldErrors.value = next
        }
    }
)

watch(
    () => form.value.allows_fraction,
    () => {
        if (fieldErrors.value.allows_fraction) {
            const next = { ...fieldErrors.value }
            delete next.allows_fraction
            fieldErrors.value = next
        }
    }
)

async function loadUnitOptions(query = '') {
    const seq = ++unitSearchEpoch
    unitsLoading.value = true
    try {
        const res = await searchUnits(query, 50)
        if (seq !== unitSearchEpoch) return
        const fetched = Array.isArray(res?.data) ? res.data : []
        const selectedId = parsePositiveId(form.value.stock_unit_id)
        const preserved = selectedId
            ? units.value.find((u) => parsePositiveId(u?.id) === selectedId)
            : null
        units.value = preserved && !fetched.some((u) => parsePositiveId(u?.id) === selectedId)
            ? [preserved, ...fetched]
            : fetched
    } catch {
        // Keep existing unit options on transient search failure
    } finally {
        if (seq === unitSearchEpoch) {
            unitsLoading.value = false
        }
    }
}

async function initializeCompanies(currentDialogEpoch) {
    cancelActiveCompanySearch()
    companiesError.value = ''
    companySearchError.value = ''

    if (!isSuperAdmin.value) {
        const own = normalizeCompanyRecord(ownCompany.value)
        if (!own) {
            companies.value = []
            selectedCompanyId.value = ''
            selectedCompanyRecord.value = null
            companiesError.value = 'Perusahaan tujuan belum tersedia untuk akun ini.'
            lookupStatus.value = 'idle'
            return false
        }
        companies.value = [own]
        selectedCompanyId.value = own.id
        selectedCompanyRecord.value = own
        return true
    }

    const reqSearchEpoch = ++companySearchEpoch
    const controller = new AbortController()
    activeCompanySearchController = controller
    companiesLoading.value = true
    companies.value = []
    selectedCompanyId.value = ''
    selectedCompanyRecord.value = null
    lookupStatus.value = 'idle'
    registeredStockItem.value = null

    try {
        const response = await searchCompanies('', { signal: controller.signal })
        if (currentDialogEpoch !== dialogEpoch || reqSearchEpoch !== companySearchEpoch || !props.open) {
            return false
        }
        const list = (Array.isArray(response?.data) ? response.data : [])
            .map(normalizeCompanyRecord)
            .filter(Boolean)
        companies.value = list

        if (list.length === 0) {
            selectedCompanyId.value = ''
            selectedCompanyRecord.value = null
            companiesError.value = 'Tidak ada perusahaan aktif yang tersedia untuk dipilih.'
            lookupStatus.value = 'idle'
            return false
        }

        const ownId = parsePositiveId(ownCompany.value?.id)
        const preferred = list.find((c) => c.id === ownId) ?? list[0]
        selectedCompanyId.value = preferred.id
        selectedCompanyRecord.value = preferred
        return true
    } catch (error) {
        if (isAbortLikeError(error)) return false
        if (currentDialogEpoch !== dialogEpoch || reqSearchEpoch !== companySearchEpoch || !props.open) {
            return false
        }
        const parsed = extractStockRegistrationError(error, 'Daftar perusahaan gagal dimuat.')
        companies.value = []
        selectedCompanyId.value = ''
        selectedCompanyRecord.value = null
        companiesError.value = parsed.message
        lookupStatus.value = 'idle'
        return false
    } finally {
        if (activeCompanySearchController === controller) {
            activeCompanySearchController = null
        }
        if (currentDialogEpoch === dialogEpoch && reqSearchEpoch === companySearchEpoch) {
            companiesLoading.value = false
        }
    }
}

async function handleCompanySearch(query = '') {
    if (!isSuperAdmin.value || submitting.value || companiesLoading.value || Boolean(companiesError.value)) {
        return
    }
    cancelActiveCompanySearch()
    const currentDialogEpoch = dialogEpoch
    const reqSearchEpoch = ++companySearchEpoch
    const controller = new AbortController()
    activeCompanySearchController = controller
    companySearching.value = true
    companySearchError.value = ''

    try {
        const response = await searchCompanies(String(query ?? '').trim(), { signal: controller.signal })
        if (currentDialogEpoch !== dialogEpoch || reqSearchEpoch !== companySearchEpoch || !props.open) {
            return
        }
        const list = (Array.isArray(response?.data) ? response.data : [])
            .map(normalizeCompanyRecord)
            .filter(Boolean)
        companies.value = list
    } catch (error) {
        if (isAbortLikeError(error)) return
        if (currentDialogEpoch !== dialogEpoch || reqSearchEpoch !== companySearchEpoch || !props.open) {
            return
        }
        const parsed = extractStockRegistrationError(error, 'Pencarian perusahaan gagal dimuat.')
        companySearchError.value = parsed.message
    } finally {
        if (activeCompanySearchController === controller) {
            activeCompanySearchController = null
        }
        if (currentDialogEpoch === dialogEpoch && reqSearchEpoch === companySearchEpoch) {
            companySearching.value = false
        }
    }
}

async function retryLoadCompanies() {
    if (submitting.value || companiesLoading.value) return
    const currentEpoch = dialogEpoch
    const hasCompany = await initializeCompanies(currentEpoch)
    if (!hasCompany || currentEpoch !== dialogEpoch || !props.open) return
    await checkRegistrationStatus()
}

async function checkRegistrationStatus({ preserveConflictErrors = false } = {}) {
    const targetCompany = confirmedTargetCompany.value
    const targetCompanyId = targetCompany?.id ?? null
    const targetItem = props.item
    const targetItemId = parsePositiveId(targetItem?.id)

    cancelActiveLookup()
    const currentDialogEpoch = dialogEpoch
    const currentLookupEpoch = ++lookupEpoch

    if (!preserveConflictErrors) {
        submitError.value = ''
        fieldErrors.value = {}
        successMessage.value = ''
    }
    lookupError.value = ''
    registeredStockItem.value = null

    if (!targetCompanyId || !targetItemId) {
        lookupStatus.value = 'idle'
        return
    }

    lookupStatus.value = 'loading'
    const controller = new AbortController()
    activeLookupController = controller

    try {
        const result = await findRegisteredStockItem(
            targetCompanyId,
            targetItem,
            (cid, params, cfg) => listStockItems(cid, params, cfg),
            { signal: controller.signal }
        )

        if (
            currentDialogEpoch !== dialogEpoch
            || currentLookupEpoch !== lookupEpoch
            || !props.open
            || confirmedTargetCompany.value?.id !== targetCompanyId
            || parsePositiveId(props.item?.id) !== targetItemId
        ) {
            return
        }

        if (result.found) {
            registeredStockItem.value = result.stockItem
            lookupStatus.value = 'registered'
        } else {
            registeredStockItem.value = null
            lookupStatus.value = 'unregistered'
            resetFormForUnregistered()
        }
    } catch (error) {
        if (isAbortLikeError(error)) return
        if (
            currentDialogEpoch !== dialogEpoch
            || currentLookupEpoch !== lookupEpoch
            || !props.open
            || confirmedTargetCompany.value?.id !== targetCompanyId
            || parsePositiveId(props.item?.id) !== targetItemId
        ) {
            return
        }

        const parsed = extractStockRegistrationError(error, 'Gagal memeriksa status pendaftaran stok.')
        lookupStatus.value = 'lookup_error'
        lookupError.value = parsed.message
    } finally {
        if (activeLookupController === controller) {
            activeLookupController = null
        }
    }
}

async function handleCompanySelect(nextValue) {
    if (submitting.value || companiesLoading.value || Boolean(companiesError.value)) return
    const nextId = parsePositiveId(nextValue)
    if (!nextId) return

    const matched = companyOptions.value.find((opt) => opt.id === nextId)
    if (!matched) return

    const prevId = parsePositiveId(selectedCompanyId.value)
    selectedCompanyId.value = matched.id
    selectedCompanyRecord.value = {
        id: matched.id,
        code: matched.code,
        name: matched.name,
    }
    companySearchError.value = ''

    if (prevId !== matched.id || lookupStatus.value === 'idle') {
        await checkRegistrationStatus()
    }
}

async function handleSubmit() {
    if (!canSubmit.value) return

    const targetCompany = confirmedTargetCompany.value
    const reqDialogEpoch = dialogEpoch
    const reqCompanyId = targetCompany?.id ?? null
    const reqItemId = parsePositiveId(props.item?.id)
    const reqUnitId = parsePositiveId(form.value.stock_unit_id)
    const reqAllowsFraction = isSelectedUnitPcs.value ? false : Boolean(form.value.allows_fraction)

    if (!targetCompany || !reqCompanyId || !reqItemId || !reqUnitId) {
        fieldErrors.value = !reqUnitId ? { stock_unit_id: 'Satuan stok wajib dipilih.' } : {}
        return
    }

    const isSameContext = () =>
        reqDialogEpoch === dialogEpoch
        && props.open
        && confirmedTargetCompany.value?.id === reqCompanyId
        && parsePositiveId(props.item?.id) === reqItemId

    submitting.value = true
    submitError.value = ''
    fieldErrors.value = {}
    successMessage.value = ''

    try {
        const result = await registerStockItem(reqCompanyId, reqItemId, {
            stock_unit_id: reqUnitId,
            allows_fraction: reqAllowsFraction,
        })

        if (!isSameContext()) return

        if (result.status === 201 || result.status === 200) {
            registeredStockItem.value = result.data
            lookupStatus.value = 'registered'
            successMessage.value = result.status === 201
                ? 'Barang Jadi berhasil didaftarkan ke katalog stok perusahaan.'
                : 'Barang Jadi sudah terdaftar dengan konfigurasi yang sama.'
            showSuccess('Terdaftar ke Stok', `${props.item?.code ?? ''} siap digunakan pada katalog stok perusahaan.`)
            emit('registered', {
                companyId: reqCompanyId,
                itemId: reqItemId,
                stockItem: result.data,
                status: result.status,
            })
        }
    } catch (error) {
        if (!isSameContext()) return

        const parsed = extractStockRegistrationError(error, 'Gagal mendaftarkan item ke stok.')
        fieldErrors.value = parsed.fieldErrors
        submitError.value = parsed.message

        if (parsed.status === 422 && parsed.isConfigConflict) {
            await checkRegistrationStatus({ preserveConflictErrors: true })
        }
    } finally {
        if (reqDialogEpoch === dialogEpoch) {
            submitting.value = false
        }
    }
}

function handleOpenChange(nextOpen) {
    if (!nextOpen && !submitting.value) {
        emit('close')
    }
}

watch(
    () => [props.open, parsePositiveId(props.item?.id)],
    async ([isOpen, nextItemId]) => {
        cancelActiveLookup()
        cancelActiveCompanySearch()
        dialogEpoch++
        lookupEpoch++
        companySearchEpoch++
        submitting.value = false
        companiesLoading.value = false
        companySearching.value = false
        companiesError.value = ''
        companySearchError.value = ''
        submitError.value = ''
        fieldErrors.value = {}
        successMessage.value = ''
        lookupError.value = ''
        registeredStockItem.value = null
        selectedCompanyId.value = ''
        selectedCompanyRecord.value = null
        companies.value = []

        if (!isOpen || !nextItemId) {
            lookupStatus.value = 'idle'
            return
        }

        const currentEpoch = dialogEpoch
        units.value = Array.isArray(props.initialUnits) && props.initialUnits.length > 0
            ? [...props.initialUnits]
            : []

        if (units.value.length === 0) {
            void loadUnitOptions('')
        }

        const hasCompany = await initializeCompanies(currentEpoch)
        if (!hasCompany || currentEpoch !== dialogEpoch || !props.open) return

        await checkRegistrationStatus()
    },
    { immediate: true }
)

onBeforeUnmount(() => {
    cancelActiveLookup()
    cancelActiveCompanySearch()
    dialogEpoch++
})
</script>

<template>
    <Dialog :open="open" @update:open="handleOpenChange">
        <DialogContent
            class="max-h-[90dvh] overflow-y-auto p-6 sm:max-w-lg"
            data-testid="register-stock-item-dialog"
        >
            <div class="flex items-start gap-3">
                <div class="rounded-xl bg-emerald-50 p-2.5 text-emerald-700">
                    <PackageCheck class="h-5 w-5" />
                </div>
                <div class="min-w-0 flex-1">
                    <DialogTitle class="text-lg font-bold text-slate-900">
                        Daftarkan ke Stok
                    </DialogTitle>
                    <DialogDescription class="mt-0.5 text-xs text-slate-500">
                        Daftarkan SKU Barang Jadi ke katalog stok perusahaan tanpa membuat saldo atau mutasi awal.
                    </DialogDescription>
                </div>
            </div>

            <div v-if="item" class="mt-4 space-y-4">
                <!-- SKU Summary -->
                <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <span
                            class="inline-flex items-center rounded-lg border border-indigo-100 bg-indigo-50 px-2.5 py-0.5 font-mono text-xs font-bold text-indigo-700"
                            data-testid="stock-reg-item-code"
                        >
                            {{ item.code }}
                        </span>
                        <span class="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
                            {{ item.item_type }}
                        </span>
                    </div>
                    <p class="mt-1.5 text-sm font-semibold text-slate-900" data-testid="stock-reg-item-name">
                        {{ item.name }}
                    </p>
                    <p v-if="item.unit" class="mt-1 text-xs text-slate-500">
                        Satuan Master Item: <span class="font-semibold text-slate-700">{{ item.unit.code }}</span>
                        <span v-if="item.unit.name"> — {{ item.unit.name }}</span>
                    </p>
                </div>

                <!-- Target Company Context -->
                <div>
                    <label
                        for="stock-reg-company"
                        class="mb-1.5 block text-xs font-semibold text-slate-700"
                    >
                        Perusahaan Tujuan
                    </label>
                    <template v-if="isSuperAdmin">
                        <div
                            v-if="companiesLoading && !confirmedTargetCompany"
                            role="status"
                            data-testid="stock-reg-companies-loading"
                            class="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-600"
                        >
                            <Loader2 class="h-4 w-4 animate-spin text-indigo-600" />
                            <span>Memuat daftar perusahaan...</span>
                        </div>
                        <div
                            v-else-if="companiesError"
                            role="alert"
                            data-testid="stock-reg-companies-error"
                            class="space-y-3 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-800"
                        >
                            <div class="flex items-start gap-2">
                                <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                                <div class="min-w-0 flex-1">
                                    <p class="font-semibold">Perusahaan tujuan belum tersedia</p>
                                    <p class="mt-0.5 text-xs text-rose-700">{{ companiesError }}</p>
                                </div>
                            </div>
                            <div class="flex justify-end">
                                <BaseButton
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    data-testid="stock-reg-retry-companies-btn"
                                    :disabled="companiesLoading || submitting"
                                    @click="retryLoadCompanies()"
                                >
                                    <RefreshCw class="h-3.5 w-3.5" />
                                    Coba Lagi
                                </BaseButton>
                            </div>
                        </div>
                        <div v-else data-testid="stock-reg-company-picker">
                            <SearchableSelect
                                id="stock-reg-company"
                                aria-label="Perusahaan Tujuan"
                                :model-value="selectedCompanyId"
                                :options="companyOptions"
                                :loading="companySearching || companiesLoading"
                                :disabled="submitting || companiesLoading"
                                placeholder="Pilih perusahaan tujuan..."
                                search-placeholder="Cari nama atau kode perusahaan..."
                                @search="handleCompanySearch"
                                @change="handleCompanySelect"
                            />
                            <p
                                v-if="companySearchError"
                                role="alert"
                                data-testid="stock-reg-company-search-error"
                                class="mt-1 text-xs text-rose-600"
                            >
                                {{ companySearchError }}
                            </p>
                        </div>
                    </template>
                    <div
                        v-else
                        data-testid="stock-reg-company-readonly"
                        class="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-medium text-slate-800"
                    >
                        {{ selectedCompanyLabel }}
                    </div>
                    <p
                        v-if="!isSuperAdmin && companiesError"
                        role="alert"
                        data-testid="stock-reg-companies-error"
                        class="mt-1 text-xs text-rose-600"
                    >
                        {{ companiesError }}
                    </p>
                </div>

                <!-- Status Banner & Body -->
                <div
                    v-if="lookupStatus === 'loading'"
                    role="status"
                    data-testid="stock-reg-status-loading"
                    class="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600"
                >
                    <Loader2 class="h-4 w-4 animate-spin text-indigo-600" />
                    <span>Memeriksa status pendaftaran stok untuk perusahaan terpilih...</span>
                </div>

                <div
                    v-else-if="lookupStatus === 'lookup_error'"
                    role="alert"
                    data-testid="stock-reg-status-error"
                    class="space-y-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
                >
                    <div class="flex items-start gap-2.5">
                        <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                        <div class="min-w-0 flex-1">
                            <p class="font-semibold">Status pendaftaran gagal diperiksa</p>
                            <p class="mt-0.5 text-xs text-rose-700">{{ lookupError }}</p>
                        </div>
                    </div>
                    <div class="flex justify-end">
                        <BaseButton
                            type="button"
                            size="sm"
                            variant="secondary"
                            data-testid="stock-reg-retry-lookup-btn"
                            @click="checkRegistrationStatus()"
                        >
                            <RefreshCw class="h-3.5 w-3.5" />
                            Coba Lagi
                        </BaseButton>
                    </div>
                </div>

                <div
                    v-else-if="lookupStatus === 'registered' && registeredStockItem"
                    data-testid="stock-reg-status-registered"
                    class="space-y-3"
                >
                    <div
                        v-if="submitError"
                        role="alert"
                        data-testid="stock-reg-conflict-alert"
                        class="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
                    >
                        <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                        <div>
                            <p class="font-semibold">Konflik Konfigurasi (422)</p>
                            <p class="mt-0.5">{{ submitError }}</p>
                            <p v-if="fieldErrors.stock_unit_id" class="mt-1 font-medium text-rose-700" data-testid="stock-reg-unit-error">
                                Satuan stok: {{ fieldErrors.stock_unit_id }}
                            </p>
                            <p v-if="fieldErrors.allows_fraction" class="mt-1 font-medium text-rose-700" data-testid="stock-reg-fraction-error">
                                Pecahan: {{ fieldErrors.allows_fraction }}
                            </p>
                        </div>
                    </div>

                    <div
                        v-if="successMessage"
                        role="status"
                        data-testid="stock-reg-success-alert"
                        class="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900"
                    >
                        <CheckCircle2 class="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                        <span>{{ successMessage }}</span>
                    </div>

                    <div class="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
                        <div class="flex items-center justify-between gap-2">
                            <span class="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                                <CheckCircle2 class="h-3.5 w-3.5" />
                                Terdaftar
                            </span>
                            <span class="font-mono text-xs text-slate-500" data-testid="stock-reg-saved-id">
                                Stock Item #{{ registeredStockItem.id }}
                            </span>
                        </div>
                        <dl class="mt-3 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                            <div class="rounded-lg border border-emerald-100 bg-white px-3 py-2">
                                <dt class="text-[11px] font-medium uppercase tracking-wide text-slate-500">Satuan Stok</dt>
                                <dd class="mt-0.5 font-semibold text-slate-900" data-testid="stock-reg-saved-unit">
                                    {{ registeredStockItem.unit?.code || '-' }}
                                    <span v-if="registeredStockItem.unit?.name" class="font-normal text-slate-600">
                                        ({{ registeredStockItem.unit.name }})
                                    </span>
                                </dd>
                            </div>
                            <div class="rounded-lg border border-emerald-100 bg-white px-3 py-2">
                                <dt class="text-[11px] font-medium uppercase tracking-wide text-slate-500">Aturan Pecahan</dt>
                                <dd class="mt-0.5 font-semibold text-slate-900" data-testid="stock-reg-saved-fraction">
                                    {{ registeredStockItem.allows_fraction ? 'Diizinkan (Desimal)' : 'Hanya Bilangan Bulat' }}
                                </dd>
                            </div>
                        </dl>
                    </div>
                </div>

                <form
                    v-else-if="lookupStatus === 'unregistered'"
                    data-testid="stock-reg-status-unregistered"
                    class="space-y-4"
                    @submit.prevent="handleSubmit"
                >
                    <div class="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5">
                        <span class="text-xs font-semibold text-amber-900">Status di Perusahaan Terpilih</span>
                        <span class="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                            Belum terdaftar
                        </span>
                    </div>

                    <div
                        v-if="submitError && !fieldErrors.stock_unit_id && !fieldErrors.allows_fraction"
                        role="alert"
                        data-testid="stock-reg-submit-error"
                        class="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
                    >
                        <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                        <span>{{ submitError }}</span>
                    </div>

                    <!-- Unit SearchableSelect -->
                    <div>
                        <SearchableSelect
                            v-model="form.stock_unit_id"
                            label="Satuan Stok"
                            :options="unitOptions"
                            :loading="unitsLoading"
                            :disabled="submitting"
                            :error="fieldErrors.stock_unit_id || ''"
                            placeholder="Pilih Satuan Stok (e.g. PCS, KG, SET)"
                            search-placeholder="Cari kode atau nama satuan..."
                            required
                            @search="loadUnitOptions"
                        />
                        <p
                            v-if="fieldErrors.stock_unit_id"
                            role="alert"
                            data-testid="stock-reg-unit-error"
                            class="mt-1 text-xs text-rose-600"
                        >
                            {{ fieldErrors.stock_unit_id }}
                        </p>
                    </div>

                    <!-- Allows Fraction Toggle -->
                    <div class="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                        <label class="flex items-start gap-2.5" :class="isSelectedUnitPcs ? 'cursor-not-allowed opacity-75' : 'cursor-pointer'">
                            <input
                                v-model="form.allows_fraction"
                                type="checkbox"
                                :disabled="submitting || isSelectedUnitPcs"
                                data-testid="stock-reg-allows-fraction"
                                class="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:cursor-not-allowed"
                            />
                            <span class="min-w-0 flex-1 text-sm">
                                <span class="block font-semibold text-slate-900">Izinkan kuantitas pecahan (desimal)</span>
                                <span v-if="isSelectedUnitPcs" class="mt-0.5 block text-xs text-slate-600" data-testid="stock-reg-pcs-hint">
                                    Satuan PCS hanya menerima bilangan bulat sehingga opsi pecahan dinonaktifkan.
                                </span>
                                <span v-else class="mt-0.5 block text-xs text-slate-500">
                                    Aktifkan jika stok dapat dicatat dalam desimal (maksimal 4 angka di belakang koma).
                                </span>
                            </span>
                        </label>
                        <p
                            v-if="fieldErrors.allows_fraction"
                            role="alert"
                            data-testid="stock-reg-fraction-error"
                            class="mt-1.5 text-xs text-rose-600"
                        >
                            {{ fieldErrors.allows_fraction }}
                        </p>
                    </div>

                    <div class="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3">
                        <BaseButton
                            type="button"
                            variant="secondary"
                            size="sm"
                            :disabled="submitting"
                            @click="emit('close')"
                        >
                            Batal
                        </BaseButton>
                        <BaseButton
                            type="submit"
                            variant="primary"
                            size="sm"
                            :disabled="!canSubmit"
                            data-testid="stock-reg-submit-btn"
                        >
                            <Loader2 v-if="submitting" class="h-4 w-4 animate-spin" />
                            <span>{{ submitting ? 'Mendaftarkan...' : 'Daftarkan ke Stok' }}</span>
                        </BaseButton>
                    </div>
                </form>

                <!-- Footer for non-form states -->
                <div
                    v-if="lookupStatus !== 'unregistered'"
                    class="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3"
                >
                    <BaseButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        :disabled="submitting"
                        data-testid="stock-reg-close-btn"
                        @click="emit('close')"
                    >
                        Tutup
                    </BaseButton>
                </div>
            </div>
        </DialogContent>
    </Dialog>
</template>
