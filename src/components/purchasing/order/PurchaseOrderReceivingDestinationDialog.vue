<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import {
    AlertCircle,
    ArrowRight,
    Check,
    ChevronDown,
    Info,
    Loader2,
    MapPin,
    RefreshCw,
    Search,
    ShieldAlert,
    Warehouse,
    X,
} from '@lucide/vue'
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui'
import BaseButton from '../../ui/BaseButton.vue'
import { listWarehouseLocations, listWarehouses } from '../../../services/warehouseMasterServices.js'
import {
    redirectPurchaseOrderDestination,
    updatePurchaseOrder,
    verifyPurchaseOrderDestination,
} from '../../../services/purchaseOrderServices.js'
import {
    buildDraftDestinationPayload,
    buildRedirectDestinationPayload,
    buildVerifyDestinationPayload,
    extractDestinationApiError,
    filterActiveCompanyWarehouses,
    filterActiveReceivingLocations,
    formatDestinationLabel,
    getEditableClassificationLines,
    hasGoodsLines,
    hasUnclassifiedLines,
    isPureServicePo,
    warehouseLookupForbiddenMessage,
} from '../../../utils/purchaseOrderDestination.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    mode: {
        type: String,
        default: 'draft', // 'draft' | 'verify' | 'redirect'
        validator: (val) => ['draft', 'verify', 'redirect'].includes(val),
    },
    po: { type: Object, default: null },
    initialFieldErrors: { type: Object, default: () => ({}) },
})

const emit = defineEmits(['update:open', 'saved', 'conflict'])

const titleId = useId()
const warehouseLabelId = useId()
const warehouseTriggerId = useId()
const warehouseListboxId = useId()
const locationLabelId = useId()
const locationTriggerId = useId()
const locationListboxId = useId()
const reasonInputId = useId()
const notesInputId = useId()

const warehouses = ref([])
const warehousesLoading = ref(false)
const warehousesError = ref('')
const warehousesForbidden = ref(false)
const warehouseOpen = ref(false)
const warehouseSearch = ref('')
const warehouseSearchRef = ref(null)
const warehouseListboxRef = ref(null)

const locations = ref([])
const locationsLoading = ref(false)
const locationsError = ref('')
const locationsForbidden = ref(false)
const locationOpen = ref(false)
const locationSearch = ref('')
const locationSearchRef = ref(null)
const locationListboxRef = ref(null)

const selectedWarehouseId = ref('')
const selectedLocationId = ref('')
const classifications = ref({})
const notes = ref('')
const reason = ref('')

const saving = ref(false)
const formError = ref('')
const fieldErrors = ref({})

let warehouseRequestVersion = 0
let locationRequestVersion = 0

const dialogMeta = computed(() => {
    if (props.mode === 'verify') {
        return {
            title: 'Verifikasi tujuan PO historis',
            subtitle: `${props.po?.po_number || ''} · Verifikasi satu kali dan tercatat dalam audit`,
            submitLabel: 'Simpan verifikasi',
            savingLabel: 'Memverifikasi…',
        }
    }
    if (props.mode === 'redirect') {
        return {
            title: 'Alihkan tujuan penerimaan',
            subtitle: `${props.po?.po_number || ''} · Berlaku sebelum ada catatan kiriman supplier`,
            submitLabel: 'Alihkan tujuan',
            savingLabel: 'Mengalihkan…',
        }
    }
    const hasExisting = Boolean(props.po?.receiving_location_id)
    return {
        title: hasExisting ? 'Ubah tujuan penerimaan' : 'Pilih tujuan penerimaan',
        subtitle: `${props.po?.po_number || ''} · Jumlah, harga, dan ketentuan komersial PR tetap dipertahankan`,
        submitLabel: 'Simpan tujuan',
        savingLabel: 'Menyimpan…',
    }
})

const editableClassificationItems = computed(() => getEditableClassificationLines(props.po, props.mode))
const effectivePureService = computed(() => isPureServicePo(props.po, classifications.value))
const effectiveHasGoods = computed(() => hasGoodsLines(props.po, classifications.value))
const effectiveHasUnclassified = computed(() => hasUnclassifiedLines(props.po, classifications.value))
const needsWarehouseSelection = computed(() => {
    if (props.mode === 'redirect') return true
    if (effectivePureService.value) return false
    return effectiveHasGoods.value || effectiveHasUnclassified.value
})

const filteredWarehouses = computed(() => {
    const q = warehouseSearch.value.trim().toLowerCase()
    if (!q) return warehouses.value
    return warehouses.value.filter((wh) =>
        [wh.code, wh.name].filter(Boolean).some((v) => String(v).toLowerCase().includes(q))
    )
})

const filteredLocations = computed(() => {
    const q = locationSearch.value.trim().toLowerCase()
    if (!q) return locations.value
    return locations.value.filter((loc) =>
        [loc.code, loc.name].filter(Boolean).some((v) => String(v).toLowerCase().includes(q))
    )
})

const selectedWarehouse = computed(() =>
    warehouses.value.find((wh) => String(wh.id) === String(selectedWarehouseId.value)) || null
)

const selectedLocation = computed(() =>
    locations.value.find((loc) => String(loc.id) === String(selectedLocationId.value)) || null
)

const currentDestinationDisplay = computed(() =>
    formatDestinationLabel(props.po?.receiving_destination_snapshot || props.po?.receiving_destination)
)

const previewNewDestination = computed(() => {
    if (!selectedWarehouse.value || !selectedLocation.value) return 'Pilih gudang dan lokasi baru'
    return formatDestinationLabel({
        warehouse_code: selectedWarehouse.value.code,
        warehouse_name: selectedWarehouse.value.name,
        location_code: selectedLocation.value.code,
        location_name: selectedLocation.value.name,
    })
})

const isSameAsCurrentDestination = computed(() => {
    if (props.mode !== 'redirect') return false
    if (!selectedWarehouseId.value || !selectedLocationId.value) return false
    return Number(selectedWarehouseId.value) === Number(props.po?.receiving_warehouse_id)
        && Number(selectedLocationId.value) === Number(props.po?.receiving_location_id)
})

const canSubmit = computed(() => {
    if (saving.value || !props.po?.id) return false
    if (props.mode === 'verify' && effectiveHasUnclassified.value) return false
    if (props.mode === 'redirect') {
        return Boolean(selectedWarehouseId.value && selectedLocationId.value && reason.value.trim() && !isSameAsCurrentDestination.value)
    }
    if (needsWarehouseSelection.value) {
        if (props.mode === 'verify') {
            return Boolean(selectedWarehouseId.value && selectedLocationId.value)
        }
        // In draft mode, either both selected or both empty (if only updating classifications or clearing)
        const hasWh = Boolean(selectedWarehouseId.value)
        const hasLoc = Boolean(selectedLocationId.value)
        return (hasWh && hasLoc) || (!hasWh && !hasLoc && editableClassificationItems.value.length > 0)
    }
    return true
})

function resetState() {
    warehouseRequestVersion++
    locationRequestVersion++
    warehouses.value = []
    warehousesLoading.value = false
    warehousesError.value = ''
    warehousesForbidden.value = false
    warehouseOpen.value = false
    warehouseSearch.value = ''
    locations.value = []
    locationsLoading.value = false
    locationsError.value = ''
    locationsForbidden.value = false
    locationOpen.value = false
    locationSearch.value = ''
    selectedWarehouseId.value = ''
    selectedLocationId.value = ''
    classifications.value = {}
    notes.value = ''
    reason.value = ''
    formError.value = ''
    fieldErrors.value = {}
}

function hydrateFromPo() {
    if (!props.po) return
    const nextClassifications = {}
    for (const item of props.po.items || []) {
        if (item.fulfillment_type) {
            nextClassifications[item.id] = item.fulfillment_type
        }
    }
    classifications.value = nextClassifications
    fieldErrors.value = { ...(props.initialFieldErrors || {}) }

    if (props.mode === 'draft' && props.po.receiving_warehouse_id) {
        selectedWarehouseId.value = String(props.po.receiving_warehouse_id)
        selectedLocationId.value = props.po.receiving_location_id ? String(props.po.receiving_location_id) : ''
    } else {
        selectedWarehouseId.value = ''
        selectedLocationId.value = ''
    }
}

async function loadWarehouses() {
    const companyId = props.po?.company_id || props.po?.company?.id
    if (!companyId) return

    const version = ++warehouseRequestVersion
    warehousesLoading.value = true
    warehousesError.value = ''
    warehousesForbidden.value = false

    try {
        const result = await listWarehouses(companyId)
        if (version !== warehouseRequestVersion) return
        warehouses.value = filterActiveCompanyWarehouses(result, companyId)

        if (selectedWarehouseId.value) {
            const exists = warehouses.value.some((wh) => String(wh.id) === String(selectedWarehouseId.value))
            if (exists) {
                await loadLocations(selectedWarehouseId.value, selectedLocationId.value)
            } else {
                selectedWarehouseId.value = ''
                selectedLocationId.value = ''
                locations.value = []
            }
        }
    } catch (err) {
        if (version !== warehouseRequestVersion) return
        if (err?.response?.status === 403) {
            warehousesForbidden.value = true
            warehousesError.value = warehouseLookupForbiddenMessage(err)
        } else {
            warehousesError.value = err?.response?.data?.message || 'Gagal memuat daftar gudang aktif.'
        }
    } finally {
        if (version === warehouseRequestVersion) {
            warehousesLoading.value = false
        }
    }
}

async function loadLocations(warehouseId, preserveLocationId = '') {
    const companyId = props.po?.company_id || props.po?.company?.id
    const version = ++locationRequestVersion
    locations.value = []
    locationsError.value = ''
    locationsForbidden.value = false
    selectedLocationId.value = ''

    if (!companyId || !warehouseId) {
        locationsLoading.value = false
        return
    }

    locationsLoading.value = true
    try {
        const result = await listWarehouseLocations(companyId, warehouseId, true)
        if (version !== locationRequestVersion) return
        locations.value = filterActiveReceivingLocations(result, warehouseId)

        if (preserveLocationId && locations.value.some((loc) => String(loc.id) === String(preserveLocationId))) {
            selectedLocationId.value = String(preserveLocationId)
        }
    } catch (err) {
        if (version !== locationRequestVersion) return
        if (err?.response?.status === 403) {
            locationsForbidden.value = true
            locationsError.value = warehouseLookupForbiddenMessage(err)
        } else {
            locationsError.value = err?.response?.data?.message || 'Gagal memuat lokasi Penerimaan aktif.'
        }
    } finally {
        if (version === locationRequestVersion) {
            locationsLoading.value = false
        }
    }
}

function handleSelectWarehouse(wh) {
    const nextId = String(wh.id)
    const changed = nextId !== String(selectedWarehouseId.value)
    selectedWarehouseId.value = nextId
    warehouseOpen.value = false
    warehouseSearch.value = ''
    delete fieldErrors.value.receiving_warehouse_id
    delete fieldErrors.value.receiving_location_id
    formError.value = ''

    if (changed) {
        // Immediately clear stale location selection before fetching new warehouse locations
        selectedLocationId.value = ''
        loadLocations(nextId)
    }
}

function handleSelectLocation(loc) {
    selectedLocationId.value = String(loc.id)
    locationOpen.value = false
    locationSearch.value = ''
    delete fieldErrors.value.receiving_location_id
    formError.value = ''
}

function handleClassificationChange(itemId, nextValue) {
    classifications.value = {
        ...classifications.value,
        [itemId]: nextValue,
    }
    delete fieldErrors.value.item_classifications
    delete fieldErrors.value.receiving_location_id
    formError.value = ''

    if (!needsWarehouseSelection.value) {
        locationRequestVersion++
        selectedWarehouseId.value = ''
        selectedLocationId.value = ''
        locations.value = []
        locationsLoading.value = false
    } else if (!warehouses.value.length && !warehousesLoading.value && !warehousesError.value) {
        loadWarehouses()
    }
}

async function focusWarehouseSearch(event) {
    event?.preventDefault?.()
    await nextTick()
    warehouseSearchRef.value?.focus()
}

async function focusLocationSearch(event) {
    event?.preventDefault?.()
    await nextTick()
    locationSearchRef.value?.focus()
}

function moveWarehouseOptionFocus(event, direction) {
    moveOptionFocus(warehouseListboxRef.value, event, direction)
}

function moveLocationOptionFocus(event, direction) {
    moveOptionFocus(locationListboxRef.value, event, direction)
}

function moveOptionFocus(listboxEl, event, direction) {
    const buttons = [...(listboxEl?.querySelectorAll('button[role="option"]:not(:disabled)') || [])]
    if (!buttons.length) return
    event.preventDefault()
    const index = buttons.indexOf(document.activeElement)
    const next = index < 0
        ? (direction > 0 ? 0 : buttons.length - 1)
        : (index + direction + buttons.length) % buttons.length
    buttons[next]?.focus()
}

function close() {
    if (saving.value) return
    warehouseOpen.value = false
    locationOpen.value = false
    emit('update:open', false)
}

function onKeydown(event) {
    if (!props.open) return
    if (event.key === 'Escape') {
        if (warehouseOpen.value) {
            event.stopPropagation()
            warehouseOpen.value = false
            return
        }
        if (locationOpen.value) {
            event.stopPropagation()
            locationOpen.value = false
            return
        }
        event.stopPropagation()
        close()
    }
}

async function submit() {
    if (!canSubmit.value) return
    saving.value = true
    formError.value = ''
    fieldErrors.value = {}

    try {
        let response
        if (props.mode === 'verify') {
            const payload = buildVerifyDestinationPayload({
                po: props.po,
                warehouseId: selectedWarehouseId.value,
                locationId: selectedLocationId.value,
                classifications: classifications.value,
                notes: notes.value,
            })
            response = await verifyPurchaseOrderDestination(props.po.id, payload)
        } else if (props.mode === 'redirect') {
            const payload = buildRedirectDestinationPayload({
                warehouseId: selectedWarehouseId.value,
                locationId: selectedLocationId.value,
                reason: reason.value,
            })
            response = await redirectPurchaseOrderDestination(props.po.id, payload)
        } else {
            const payload = buildDraftDestinationPayload({
                po: props.po,
                warehouseId: selectedWarehouseId.value,
                locationId: selectedLocationId.value,
                classifications: classifications.value,
            })
            response = await updatePurchaseOrder(props.po.id, payload)
        }

        emit('saved', { mode: props.mode, po: response?.data || response })
        emit('update:open', false)
    } catch (err) {
        const parsed = extractDestinationApiError(err, 'Gagal menyimpan tujuan penerimaan PO.')
        fieldErrors.value = parsed.fieldErrors
        formError.value = parsed.message

        if (parsed.isConflict) {
            emit('conflict', { mode: props.mode, message: parsed.message })
        }
    } finally {
        saving.value = false
    }
}

watch(
    () => [props.open, props.po?.id, props.mode],
    ([isOpen]) => {
        resetState()
        if (isOpen && props.po) {
            hydrateFromPo()
            if (needsWarehouseSelection.value) {
                loadWarehouses()
            }
        }
    },
    { immediate: true }
)

watch(warehouseOpen, (open) => { if (!open) warehouseSearch.value = '' })
watch(locationOpen, (open) => { if (!open) locationSearch.value = '' })

onMounted(() => document.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
    document.removeEventListener('keydown', onKeydown)
    warehouseRequestVersion++
    locationRequestVersion++
})
</script>

<template>
    <Teleport to="body">
        <div
            v-if="open"
            data-nested-dialog
            class="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/45 p-3 sm:p-5 overflow-y-auto"
            @click.self="close"
        >
            <section
                role="dialog"
                aria-modal="true"
                :aria-labelledby="titleId"
                class="my-auto flex w-full max-w-2xl max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
                @click.stop
            >
                <!-- Header -->
                <header class="flex items-start justify-between gap-4 border-b border-slate-200 bg-slate-50 px-5 py-4 sm:px-6">
                    <div class="flex items-start gap-3 min-w-0">
                        <span class="flex size-10 shrink-0 items-center justify-center rounded-xl border border-blue-100 bg-blue-50 text-[#014BAA]">
                            <MapPin class="size-5" aria-hidden="true" />
                        </span>
                        <div class="min-w-0">
                            <h3 :id="titleId" class="text-base font-bold text-slate-900 sm:text-lg">
                                {{ dialogMeta.title }}
                            </h3>
                            <p class="mt-0.5 text-xs text-slate-500 sm:text-sm">
                                {{ dialogMeta.subtitle }}
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        aria-label="Tutup dialog tujuan penerimaan"
                        :disabled="saving"
                        class="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 disabled:opacity-40 cursor-pointer"
                        @click="close"
                    >
                        <X class="size-5" />
                    </button>
                </header>

                <!-- Body -->
                <form class="flex min-h-0 flex-1 flex-col" @submit.prevent="submit">
                    <div class="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-5 sm:p-6">
                        <!-- Form-level Error Alert -->
                        <div
                            v-if="formError"
                            role="alert"
                            class="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
                        >
                            <AlertCircle class="mt-0.5 size-4 shrink-0 text-rose-600" aria-hidden="true" />
                            <div class="min-w-0 space-y-1">
                                <p class="font-medium">{{ formError }}</p>
                                <p v-if="fieldErrors.purchase_order && fieldErrors.purchase_order !== formError" class="text-xs text-rose-700">
                                    {{ fieldErrors.purchase_order }}
                                </p>
                            </div>
                        </div>

                        <!-- Redirect Comparison Summary (Old vs New Destination) -->
                        <div
                            v-if="mode === 'redirect'"
                            class="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-4 sm:grid-cols-[1fr_auto_1fr] sm:items-center"
                        >
                            <div class="min-w-0">
                                <p class="text-xs font-medium text-slate-500">Tujuan saat ini (lama)</p>
                                <p class="mt-1 text-sm font-semibold text-slate-900 break-words">{{ currentDestinationDisplay }}</p>
                            </div>
                            <ArrowRight class="hidden size-4 text-slate-400 sm:block" aria-hidden="true" />
                            <div class="min-w-0 border-t border-slate-200 pt-3 sm:border-t-0 sm:pt-0">
                                <p class="text-xs font-medium text-[#014BAA]">Tujuan baru</p>
                                <p
                                    class="mt-1 text-sm font-semibold break-words"
                                    :class="selectedLocation ? 'text-[#014BAA]' : 'text-slate-400 font-normal'"
                                >
                                    {{ previewNewDestination }}
                                </p>
                            </div>
                        </div>

                        <!-- Item Classifications Section (Draft custom/unclassified OR Historical Verify unclassified) -->
                        <fieldset
                            v-if="(mode === 'draft' || mode === 'verify') && editableClassificationItems.length"
                            :disabled="saving"
                            class="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4"
                        >
                            <legend class="px-1 text-sm font-semibold text-slate-900">
                                {{ mode === 'verify' ? 'Konfirmasi klasifikasi baris historis' : 'Klasifikasi baris custom / belum terklasifikasi' }}
                            </legend>
                            <p class="text-xs text-slate-600">
                                {{ mode === 'verify'
                                    ? 'Seluruh baris PO historis yang belum terklasifikasi wajib ditentukan sebagai Barang atau Jasa.'
                                    : 'Baris barang katalog mengikuti master item. Baris custom dapat ditetapkan sebagai Barang fisik atau Jasa.' }}
                            </p>

                            <div class="space-y-2.5">
                                <div
                                    v-for="item in editableClassificationItems"
                                    :key="item.id"
                                    class="flex flex-col justify-between gap-2.5 rounded-xl border border-slate-200 bg-white p-3 sm:flex-row sm:items-center"
                                >
                                    <div class="min-w-0">
                                        <p class="text-sm font-semibold text-slate-900 break-words">{{ item.item_name }}</p>
                                        <p class="mt-0.5 text-xs text-slate-500">
                                            {{ item.item_id ? 'Perlu konfirmasi tipe' : 'Baris custom (non-katalog)' }}
                                        </p>
                                    </div>
                                    <div class="inline-flex shrink-0 gap-2" role="radiogroup" :aria-label="`Klasifikasi ${item.item_name}`">
                                        <label
                                            v-for="opt in [{ value: 'goods', label: 'Barang' }, { value: 'service', label: 'Jasa' }]"
                                            :key="opt.value"
                                            class="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors"
                                            :class="classifications[item.id] === opt.value
                                                ? 'border-[#014BAA] bg-blue-50 text-[#014BAA]'
                                                : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'"
                                        >
                                            <input
                                                type="radio"
                                                :name="`po-item-class-${item.id}`"
                                                :value="opt.value"
                                                :checked="classifications[item.id] === opt.value"
                                                class="size-3.5 accent-[#014BAA]"
                                                @change="handleClassificationChange(item.id, opt.value)"
                                            />
                                            <span>{{ opt.label }}</span>
                                        </label>
                                    </div>
                                </div>
                            </div>

                            <p v-if="fieldErrors.item_classifications" role="alert" class="text-xs font-medium text-rose-700">
                                {{ fieldErrors.item_classifications }}
                            </p>
                        </fieldset>

                        <!-- Pure Service Notice -->
                        <div
                            v-if="!needsWarehouseSelection"
                            role="status"
                            class="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-sm text-emerald-900"
                        >
                            <Info class="mt-0.5 size-4 shrink-0 text-emerald-700" aria-hidden="true" />
                            <div>
                                <p class="font-semibold">PO jasa murni</p>
                                <p class="mt-1 text-xs leading-relaxed text-emerald-800">
                                    Seluruh baris pada pesanan ini bertipe Jasa sehingga tidak memerlukan gudang atau lokasi penerimaan fisik.
                                </p>
                            </div>
                        </div>

                        <!-- Warehouse & Receiving Location Searchable Pickers -->
                        <div v-else class="space-y-4">
                            <!-- 403 Permission Alert for Warehouse Lookup -->
                            <div
                                v-if="warehousesForbidden || locationsForbidden"
                                role="alert"
                                class="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
                            >
                                <ShieldAlert class="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden="true" />
                                <div class="min-w-0">
                                    <p class="font-semibold">Izin baca master gudang diperlukan</p>
                                    <p class="mt-1 text-xs leading-relaxed text-amber-800">
                                        {{ warehousesError || locationsError }}
                                    </p>
                                </div>
                            </div>

                            <!-- Transient Warehouse Lookup Error -->
                            <div
                                v-else-if="warehousesError"
                                role="alert"
                                class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
                            >
                                <span>{{ warehousesError }}</span>
                                <button
                                    type="button"
                                    class="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer"
                                    @click="loadWarehouses"
                                >
                                    <RefreshCw class="size-3.5" />
                                    Muat ulang gudang
                                </button>
                            </div>

                            <!-- Warehouse Searchable Combobox -->
                            <div class="space-y-1.5">
                                <div class="flex items-center justify-between gap-2">
                                    <label :id="warehouseLabelId" :for="warehouseTriggerId" class="text-sm font-semibold text-slate-800">
                                        Gudang tujuan <span class="text-rose-600">*</span>
                                    </label>
                                    <span v-if="!warehousesLoading && warehouses.length" class="text-xs text-slate-500">
                                        {{ warehouses.length }} gudang aktif
                                    </span>
                                </div>

                                <PopoverRoot v-model:open="warehouseOpen">
                                    <PopoverTrigger
                                        :id="warehouseTriggerId"
                                        type="button"
                                        role="combobox"
                                        aria-haspopup="listbox"
                                        :aria-labelledby="warehouseLabelId"
                                        :aria-expanded="warehouseOpen"
                                        :aria-controls="warehouseListboxId"
                                        :aria-invalid="Boolean(fieldErrors.receiving_warehouse_id) || undefined"
                                        :disabled="saving || warehousesLoading || warehousesForbidden"
                                        class="flex w-full min-w-0 items-center gap-3 rounded-xl border bg-white px-3.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#014BAA] disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-70 cursor-pointer"
                                        :class="[
                                            fieldErrors.receiving_warehouse_id
                                                ? 'border-rose-400 ring-1 ring-rose-300'
                                                : warehouseOpen
                                                    ? 'border-[#014BAA] ring-2 ring-blue-500/15'
                                                    : 'border-slate-300 hover:border-blue-400',
                                        ]"
                                    >
                                        <span class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-[#014BAA]">
                                            <Loader2 v-if="warehousesLoading" class="size-4 animate-spin" />
                                            <Warehouse v-else class="size-4" aria-hidden="true" />
                                        </span>
                                        <span class="min-w-0 flex-1">
                                            <template v-if="warehousesLoading">
                                                <span class="block text-sm text-slate-500">Memuat gudang aktif…</span>
                                            </template>
                                            <template v-else-if="selectedWarehouse">
                                                <span class="block truncate text-sm font-semibold text-slate-900">{{ selectedWarehouse.name }}</span>
                                                <span v-if="selectedWarehouse.code" class="block truncate font-mono text-xs text-slate-500">{{ selectedWarehouse.code }}</span>
                                            </template>
                                            <template v-else>
                                                <span class="block truncate text-sm text-slate-500">Pilih gudang aktif perusahaan…</span>
                                            </template>
                                        </span>
                                        <ChevronDown
                                            class="size-4 shrink-0 text-slate-400 transition-transform motion-reduce:transition-none"
                                            :class="{ 'rotate-180 text-[#014BAA]': warehouseOpen }"
                                        />
                                    </PopoverTrigger>

                                    <PopoverPortal>
                                        <PopoverContent
                                            align="start"
                                            :side-offset="6"
                                            :collision-padding="12"
                                            @open-auto-focus="focusWarehouseSearch"
                                            @keydown.escape.stop="warehouseOpen = false"
                                            @keydown.down="(e) => moveWarehouseOptionFocus(e, 1)"
                                            @keydown.up="(e) => moveWarehouseOptionFocus(e, -1)"
                                            class="z-[160] flex w-[var(--reka-popover-trigger-width)] max-w-[calc(100vw-2rem)] max-h-[min(18rem,var(--reka-popover-content-available-height))] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl outline-none"
                                        >
                                            <div class="border-b border-slate-100 bg-slate-50 p-2">
                                                <div class="relative">
                                                    <Search class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                                                    <input
                                                        ref="warehouseSearchRef"
                                                        v-model="warehouseSearch"
                                                        type="search"
                                                        aria-label="Cari gudang aktif"
                                                        placeholder="Cari nama atau kode gudang…"
                                                        autocomplete="off"
                                                        autocorrect="off"
                                                        autocapitalize="none"
                                                        spellcheck="false"
                                                        class="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#014BAA] focus:outline-none"
                                                    />
                                                </div>
                                            </div>
                                            <div
                                                ref="warehouseListboxRef"
                                                :id="warehouseListboxId"
                                                role="listbox"
                                                aria-label="Daftar gudang aktif"
                                                class="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-1.5"
                                            >
                                                <p v-if="!filteredWarehouses.length" role="status" class="px-3 py-5 text-center text-xs text-slate-500">
                                                    {{ warehouses.length ? 'Tidak ada gudang yang cocok.' : 'Belum ada gudang aktif untuk perusahaan PO ini.' }}
                                                </p>
                                                <button
                                                    v-for="wh in filteredWarehouses"
                                                    :key="wh.id"
                                                    type="button"
                                                    role="option"
                                                    :aria-selected="String(wh.id) === String(selectedWarehouseId)"
                                                    class="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors cursor-pointer"
                                                    :class="String(wh.id) === String(selectedWarehouseId)
                                                        ? 'bg-blue-50 font-semibold text-[#014BAA]'
                                                        : 'text-slate-700 hover:bg-slate-50'"
                                                    @click="handleSelectWarehouse(wh)"
                                                >
                                                    <span class="min-w-0">
                                                        <span class="block truncate">{{ wh.name }}</span>
                                                        <span v-if="wh.code" class="block truncate font-mono text-xs text-slate-500">{{ wh.code }}</span>
                                                    </span>
                                                    <Check v-if="String(wh.id) === String(selectedWarehouseId)" class="size-4 shrink-0 text-[#014BAA]" />
                                                </button>
                                            </div>
                                        </PopoverContent>
                                    </PopoverPortal>
                                </PopoverRoot>

                                <p v-if="fieldErrors.receiving_warehouse_id" role="alert" class="text-xs font-medium text-rose-700">
                                    {{ fieldErrors.receiving_warehouse_id }}
                                </p>
                            </div>

                            <!-- Receiving Location Searchable Combobox -->
                            <div class="space-y-1.5">
                                <div class="flex items-center justify-between gap-2">
                                    <label :id="locationLabelId" :for="locationTriggerId" class="text-sm font-semibold text-slate-800">
                                        Lokasi Penerimaan <span class="text-rose-600">*</span>
                                    </label>
                                    <span v-if="selectedWarehouseId && !locationsLoading && locations.length" class="text-xs text-slate-500">
                                        {{ locations.length }} lokasi Penerimaan aktif
                                    </span>
                                </div>

                                <div
                                    v-if="locationsError && !locationsForbidden"
                                    role="alert"
                                    class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
                                >
                                    <span>{{ locationsError }}</span>
                                    <button
                                        type="button"
                                        class="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 py-1 font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer"
                                        @click="loadLocations(selectedWarehouseId)"
                                    >
                                        <RefreshCw class="size-3" />
                                        Muat ulang
                                    </button>
                                </div>

                                <PopoverRoot v-model:open="locationOpen">
                                    <PopoverTrigger
                                        :id="locationTriggerId"
                                        type="button"
                                        role="combobox"
                                        aria-haspopup="listbox"
                                        :aria-labelledby="locationLabelId"
                                        :aria-expanded="locationOpen"
                                        :aria-controls="locationListboxId"
                                        :aria-invalid="Boolean(fieldErrors.receiving_location_id || isSameAsCurrentDestination) || undefined"
                                        :disabled="saving || !selectedWarehouseId || locationsLoading || locationsForbidden"
                                        class="flex w-full min-w-0 items-center gap-3 rounded-xl border bg-white px-3.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#014BAA] disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-70 cursor-pointer"
                                        :class="[
                                            fieldErrors.receiving_location_id || isSameAsCurrentDestination
                                                ? 'border-rose-400 ring-1 ring-rose-300'
                                                : locationOpen
                                                    ? 'border-[#014BAA] ring-2 ring-blue-500/15'
                                                    : 'border-slate-300 hover:border-blue-400',
                                        ]"
                                    >
                                        <span class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                                            <Loader2 v-if="locationsLoading" class="size-4 animate-spin text-[#014BAA]" />
                                            <MapPin v-else class="size-4" aria-hidden="true" />
                                        </span>
                                        <span class="min-w-0 flex-1">
                                            <template v-if="!selectedWarehouseId">
                                                <span class="block text-sm text-slate-500">Pilih gudang terlebih dahulu</span>
                                            </template>
                                            <template v-else-if="locationsLoading">
                                                <span class="block text-sm text-slate-500">Memuat lokasi Penerimaan…</span>
                                            </template>
                                            <template v-else-if="selectedLocation">
                                                <span class="block truncate text-sm font-semibold text-slate-900">{{ selectedLocation.name }}</span>
                                                <span class="block truncate font-mono text-xs text-slate-500">
                                                    {{ selectedLocation.code }} · Penerimaan
                                                </span>
                                            </template>
                                            <template v-else>
                                                <span class="block truncate text-sm text-slate-500">
                                                    {{ locations.length ? 'Pilih lokasi bertipe Penerimaan…' : 'Tidak ada lokasi Penerimaan aktif di gudang ini' }}
                                                </span>
                                            </template>
                                        </span>
                                        <ChevronDown
                                            class="size-4 shrink-0 text-slate-400 transition-transform motion-reduce:transition-none"
                                            :class="{ 'rotate-180 text-[#014BAA]': locationOpen }"
                                        />
                                    </PopoverTrigger>

                                    <PopoverPortal>
                                        <PopoverContent
                                            align="start"
                                            :side-offset="6"
                                            :collision-padding="12"
                                            @open-auto-focus="focusLocationSearch"
                                            @keydown.escape.stop="locationOpen = false"
                                            @keydown.down="(e) => moveLocationOptionFocus(e, 1)"
                                            @keydown.up="(e) => moveLocationOptionFocus(e, -1)"
                                            class="z-[160] flex w-[var(--reka-popover-trigger-width)] max-w-[calc(100vw-2rem)] max-h-[min(18rem,var(--reka-popover-content-available-height))] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl outline-none"
                                        >
                                            <div class="border-b border-slate-100 bg-slate-50 p-2">
                                                <div class="relative">
                                                    <Search class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                                                    <input
                                                        ref="locationSearchRef"
                                                        v-model="locationSearch"
                                                        type="search"
                                                        aria-label="Cari lokasi Penerimaan"
                                                        placeholder="Cari nama atau kode lokasi…"
                                                        autocomplete="off"
                                                        autocorrect="off"
                                                        autocapitalize="none"
                                                        spellcheck="false"
                                                        class="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#014BAA] focus:outline-none"
                                                    />
                                                </div>
                                            </div>
                                            <div
                                                ref="locationListboxRef"
                                                :id="locationListboxId"
                                                role="listbox"
                                                aria-label="Daftar lokasi Penerimaan aktif"
                                                class="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-1.5"
                                            >
                                                <p v-if="!filteredLocations.length" role="status" class="px-3 py-5 text-center text-xs text-slate-500">
                                                    {{ locations.length ? 'Tidak ada lokasi yang cocok.' : 'Gudang ini belum memiliki lokasi aktif bertipe Penerimaan.' }}
                                                </p>
                                                <button
                                                    v-for="loc in filteredLocations"
                                                    :key="loc.id"
                                                    type="button"
                                                    role="option"
                                                    :aria-selected="String(loc.id) === String(selectedLocationId)"
                                                    class="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors cursor-pointer"
                                                    :class="String(loc.id) === String(selectedLocationId)
                                                        ? 'bg-blue-50 font-semibold text-[#014BAA]'
                                                        : 'text-slate-700 hover:bg-slate-50'"
                                                    @click="handleSelectLocation(loc)"
                                                >
                                                    <span class="min-w-0">
                                                        <span class="block truncate">{{ loc.name }}</span>
                                                        <span class="block truncate font-mono text-xs text-slate-500">{{ loc.code }} · Penerimaan</span>
                                                    </span>
                                                    <Check v-if="String(loc.id) === String(selectedLocationId)" class="size-4 shrink-0 text-[#014BAA]" />
                                                </button>
                                            </div>
                                        </PopoverContent>
                                    </PopoverPortal>
                                </PopoverRoot>

                                <p v-if="isSameAsCurrentDestination" role="alert" class="text-xs font-medium text-rose-700">
                                    Tujuan penerimaan baru harus berbeda dari tujuan penerimaan saat ini.
                                </p>
                                <p v-else-if="fieldErrors.receiving_location_id" role="alert" class="text-xs font-medium text-rose-700">
                                    {{ fieldErrors.receiving_location_id }}
                                </p>
                            </div>
                        </div>

                        <!-- Verify Notes (Optional) -->
                        <div v-if="mode === 'verify'" class="space-y-1.5">
                            <label :for="notesInputId" class="text-sm font-semibold text-slate-800">
                                Catatan verifikasi <span class="font-normal text-slate-400">(opsional)</span>
                            </label>
                            <textarea
                                :id="notesInputId"
                                v-model="notes"
                                rows="2"
                                maxlength="1000"
                                :disabled="saving"
                                placeholder="Catatan singkat untuk jejak audit verifikasi PO historis…"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#014BAA] focus:ring-2 focus:ring-blue-500/15 focus:outline-none disabled:bg-slate-100"
                            />
                        </div>

                        <!-- Redirect Reason (Mandatory) -->
                        <div v-if="mode === 'redirect'" class="space-y-1.5">
                            <label :for="reasonInputId" class="text-sm font-semibold text-slate-800">
                                Alasan pengalihan tujuan <span class="text-rose-600">*</span>
                            </label>
                            <textarea
                                :id="reasonInputId"
                                v-model="reason"
                                rows="3"
                                maxlength="1000"
                                required
                                :disabled="saving"
                                :aria-invalid="Boolean(fieldErrors.reason) || undefined"
                                placeholder="Contoh: Lokasi penerimaan awal dinonaktifkan sementara untuk perbaikan gudang…"
                                class="w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#014BAA] focus:ring-2 focus:ring-blue-500/15 focus:outline-none disabled:bg-slate-100"
                                :class="fieldErrors.reason ? 'border-rose-400 ring-1 ring-rose-300' : 'border-slate-300'"
                            />
                            <p v-if="fieldErrors.reason" role="alert" class="text-xs font-medium text-rose-700">
                                {{ fieldErrors.reason }}
                            </p>
                        </div>
                    </div>

                    <!-- Footer -->
                    <footer class="flex flex-wrap items-center justify-end gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3.5 sm:px-6">
                        <BaseButton type="button" variant="secondary" size="sm" :disabled="saving" @click="close">
                            Batal
                        </BaseButton>
                        <BaseButton type="submit" size="sm" :disabled="!canSubmit">
                            <Loader2 v-if="saving" class="size-4 animate-spin" />
                            <span>{{ saving ? dialogMeta.savingLabel : dialogMeta.submitLabel }}</span>
                        </BaseButton>
                    </footer>
                </form>
            </section>
        </div>
    </Teleport>
</template>
