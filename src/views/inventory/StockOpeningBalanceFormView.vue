<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Plus, Trash2, AlertCircle, RefreshCw, ClipboardCheck, ArrowLeft } from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
import SearchableSelect from '../../components/ui/SearchableSelect.vue'
import { useAuthStore } from '../../stores/auth.js'
import { listWarehouses, listWarehouseLocations } from '../../services/warehouseMasterServices.js'
import {
    listStockItems,
    getStockOpeningBalance,
    createStockOpeningBalance,
    updateStockOpeningBalance,
    extractApiError,
} from '../../services/stockInventoryServices.js'
import {
    normalizeQuantityInput,
    formatStockQuantity,
    formatEntityLabel,
    formatLocationType,
    todayWibDateString,
} from '../../utils/stockQuantity.js'
import { showSuccess } from '../../utils/swal.js'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const isEditMode = computed(() => Boolean(route.params.id))
const openingBalanceId = computed(() => Number(route.params.id || 0))
const ownCompanyId = computed(() =>
    (authStore.user?.employee ?? authStore.profile)?.company?.id
    ?? (authStore.user?.employee ?? authStore.profile)?.company_id
    ?? ''
)
const companyId = computed(() => Number(route.query.company_id || ownCompanyId.value || 0))

const warehouses = ref([])
const locations = ref([])
const trackedItems = ref([])
const trackedItemsById = ref(new Map())
const loadingInit = ref(false)
const locationsLoading = ref(false)
const itemsLoading = ref(false)
const saving = ref(false)

const form = ref({
    warehouse_id: '',
    reference: '',
    cutover_date: todayWibDateString(),
    version: 1,
    lines: [],
})

const fieldErrors = ref({})
const generalError = ref('')
const conflictError = ref('')
const isReadOnlyPosted = ref(false)

let locationRequest = 0
let itemSearchRequest = 0

const activeWarehouses = computed(() => warehouses.value.filter((wh) => wh.is_active))
const eligibleLocations = computed(() =>
    locations.value.filter((loc) => loc.is_active && ['raw_material', 'finished_goods'].includes(loc.type))
)
const itemOptions = computed(() =>
    trackedItems.value.map((entry) => ({
        value: entry.item.id,
        label: formatEntityLabel(entry.item, 'Barang'),
        subtitle: `Satuan: ${entry.unit?.code || '-'} • ${entry.allows_fraction ? 'Desimal (4 digit)' : 'Bilangan bulat'}`,
    }))
)

function createEmptyLine() {
    return {
        key: `${Date.now()}-${Math.random()}`,
        item_id: '',
        warehouse_location_id: '',
        unit_id: '',
        unit_label: '',
        allows_fraction: true,
        quantity: '',
    }
}

function addLine() {
    form.value.lines.push(createEmptyLine())
}

function removeLine(index) {
    if (form.value.lines.length <= 1) return
    form.value.lines.splice(index, 1)
}

function handleItemSelect(line, itemId) {
    const entry = trackedItemsById.value.get(Number(itemId))
    line.item_id = itemId ? Number(itemId) : ''
    if (entry) {
        line.unit_id = Number(entry.unit.id)
        line.unit_label = entry.unit?.code || entry.unit?.name || `Unit #${entry.unit.id}`
        line.allows_fraction = Boolean(entry.allows_fraction)
    } else {
        line.unit_id = ''
        line.unit_label = ''
        line.allows_fraction = true
    }
}

async function searchItems(query = '') {
    const req = ++itemSearchRequest
    if (!companyId.value) return
    itemsLoading.value = true
    try {
        const res = await listStockItems(companyId.value, { search: query || undefined })
        if (req !== itemSearchRequest) return
        const entries = res.data || []
        for (const entry of entries) {
            trackedItemsById.value.set(Number(entry.item.id), entry)
        }
        trackedItems.value = Array.from(trackedItemsById.value.values())
    } catch {
        // Keep existing cached options
    } finally {
        if (req === itemSearchRequest) itemsLoading.value = false
    }
}

async function loadLocations(warehouseId, preserveSelection = false) {
    const req = ++locationRequest
    locations.value = []
    if (!preserveSelection) {
        for (const line of form.value.lines) {
            line.warehouse_location_id = ''
        }
    }
    if (!warehouseId || !companyId.value) {
        locationsLoading.value = false
        return
    }
    locationsLoading.value = true
    try {
        const list = await listWarehouseLocations(companyId.value, warehouseId)
        if (req === locationRequest) {
            locations.value = list || []
        }
    } catch {
        if (req === locationRequest) locations.value = []
    } finally {
        if (req === locationRequest) locationsLoading.value = false
    }
}

async function loadExistingDraft() {
    const detail = await getStockOpeningBalance(companyId.value, openingBalanceId.value)
    if (detail.status !== 'draft') {
        isReadOnlyPosted.value = true
    }
    form.value.warehouse_id = Number(detail.warehouse_id)
    form.value.reference = detail.reference
    form.value.cutover_date = detail.cutover_date
    form.value.version = Number(detail.version)

    await loadLocations(form.value.warehouse_id, true)

    form.value.lines = (detail.lines || []).map((line) => {
        const tracked = trackedItemsById.value.get(Number(line.item_id))
        if (!tracked && line.item) {
            const synthetic = {
                item: line.item,
                unit: line.unit || { id: line.unit_id, code: null, name: null },
                allows_fraction: true,
            }
            trackedItemsById.value.set(Number(line.item_id), synthetic)
        }
        return {
            key: `line-${line.id}`,
            item_id: Number(line.item_id),
            warehouse_location_id: Number(line.warehouse_location_id),
            unit_id: Number(line.unit_id),
            unit_label: line.unit?.code || tracked?.unit?.code || `Unit #${line.unit_id}`,
            allows_fraction: tracked ? Boolean(tracked.allows_fraction) : true,
            quantity: String(line.quantity).replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1'),
        }
    })
    trackedItems.value = Array.from(trackedItemsById.value.values())
}

async function reloadAfterConflict() {
    conflictError.value = ''
    generalError.value = ''
    fieldErrors.value = {}
    loadingInit.value = true
    try {
        await loadExistingDraft()
    } catch (error) {
        generalError.value = extractApiError(error, 'Gagal memuat ulang draft terbaru.').message
    } finally {
        loadingInit.value = false
    }
}

function getError(field) {
    const val = fieldErrors.value[field]
    return Array.isArray(val) ? val[0] : (val || '')
}

async function handleSubmit() {
    if (saving.value || isReadOnlyPosted.value) return

    fieldErrors.value = {}
    generalError.value = ''
    conflictError.value = ''

    const clientErrors = {}
    if (!form.value.warehouse_id) clientErrors.warehouse_id = ['Pilih gudang aktif terlebih dahulu.']
    if (!form.value.reference.trim()) clientErrors.reference = ['Referensi dokumen hitung fisik wajib diisi.']
    if (!form.value.cutover_date) clientErrors.cutover_date = ['Tanggal cutover wajib diisi.']

    const seenPairs = new Set()
    const payloadLines = []

    form.value.lines.forEach((line, idx) => {
        if (!line.item_id) clientErrors[`lines.${idx}.item_id`] = ['Pilih barang stok.']
        if (!line.warehouse_location_id) clientErrors[`lines.${idx}.warehouse_location_id`] = ['Pilih lokasi Bahan Baku atau Barang Jadi.']
        if (!line.unit_id) clientErrors[`lines.${idx}.unit_id`] = ['Satuan stok barang tidak ditemukan.']

        const pairKey = `${line.item_id}:${line.warehouse_location_id}`
        if (line.item_id && line.warehouse_location_id) {
            if (seenPairs.has(pairKey)) {
                clientErrors[`lines.${idx}.warehouse_location_id`] = ['Pasangan barang dan lokasi tidak boleh berulang.']
            }
            seenPairs.add(pairKey)
        }

        const norm = normalizeQuantityInput(String(line.quantity ?? ''), { allowsFraction: line.allows_fraction })
        if (!norm.valid) {
            clientErrors[`lines.${idx}.quantity`] = [norm.error]
        } else {
            payloadLines.push({
                item_id: Number(line.item_id),
                warehouse_location_id: Number(line.warehouse_location_id),
                unit_id: Number(line.unit_id),
                quantity: norm.value,
            })
        }
    })

    if (Object.keys(clientErrors).length > 0) {
        fieldErrors.value = clientErrors
        generalError.value = 'Periksa kembali isian yang ditandai sebelum menyimpan.'
        return
    }

    const payload = {
        warehouse_id: Number(form.value.warehouse_id),
        reference: form.value.reference.trim(),
        cutover_date: form.value.cutover_date,
        lines: payloadLines,
    }
    if (isEditMode.value) {
        payload.version = Number(form.value.version)
    }

    saving.value = true
    try {
        const saved = isEditMode.value
            ? await updateStockOpeningBalance(companyId.value, openingBalanceId.value, payload)
            : await createStockOpeningBalance(companyId.value, payload)

        showSuccess(
            isEditMode.value ? 'Draft Diperbarui' : 'Draft Saldo Awal Disimpan',
            `Dokumen ${saved.reference} (v${saved.version}) siap ditinjau dan diposting.`
        )
        router.push({
            name: 'user.inventory.stock',
            query: { tab: 'opening-balances', company_id: companyId.value },
        })
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal menyimpan draft saldo awal.')
        if (parsed.status === 409) {
            conflictError.value = parsed.message
        } else if (parsed.status === 422) {
            fieldErrors.value = parsed.errors
            generalError.value = parsed.message
        } else {
            generalError.value = parsed.message
        }
    } finally {
        saving.value = false
    }
}

watch(() => form.value.warehouse_id, (newWh, oldWh) => {
    if (oldWh && newWh !== oldWh) {
        loadLocations(newWh, false)
    }
})

onMounted(async () => {
    if (!companyId.value) return
    loadingInit.value = true
    try {
        const [whList] = await Promise.all([
            listWarehouses(companyId.value),
            searchItems(''),
        ])
        warehouses.value = whList || []

        if (isEditMode.value) {
            await loadExistingDraft()
        } else {
            form.value.lines = [createEmptyLine()]
            const firstActive = activeWarehouses.value[0]
            if (firstActive) {
                form.value.warehouse_id = Number(firstActive.id)
                await loadLocations(firstActive.id, true)
            }
        }
    } catch (error) {
        generalError.value = extractApiError(error, 'Gagal memuat data awal formulir.').message
    } finally {
        loadingInit.value = false
    }
})
</script>

<template>
    <div class="space-y-6">
        <BaseBreadcrumb />

        <div class="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200/80 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
                <h1 class="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
                    {{ isEditMode ? `Ubah Draft Saldo Awal (v${form.version})` : 'Buat Draft Saldo Awal Stok' }}
                </h1>
                <p class="text-xs sm:text-sm text-slate-500 mt-0.5">
                    Catat hasil hitung fisik sebagai draft. Saldo stok belum berubah hingga ditinjau dan diposting petugas berwenang.
                </p>
            </div>
            <BaseButton
                variant="secondary"
                size="sm"
                @click="router.push({ name: 'user.inventory.stock', query: { tab: 'opening-balances', company_id: companyId } })"
            >
                <ArrowLeft class="w-4 h-4" />
                <span>Kembali ke Workspace</span>
            </BaseButton>
        </div>

        <div v-if="loadingInit" class="bg-white rounded-2xl border border-slate-200 p-12 text-center text-sm text-slate-500">
            <RefreshCw class="w-5 h-5 animate-spin text-blue-600 mx-auto mb-2" />
            <span>Memuat master gudang, lokasi, dan barang stok...</span>
        </div>

        <form v-else @submit.prevent="handleSubmit" class="space-y-6">
            <div v-if="isReadOnlyPosted" class="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 font-semibold">
                Dokumen saldo awal ini sudah berstatus Posted dan tidak dapat diubah lagi.
            </div>

            <div v-if="conflictError" class="rounded-2xl border border-amber-300 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-amber-900">
                <div class="flex items-start gap-2.5">
                    <AlertCircle class="w-5 h-5 shrink-0 text-amber-700 mt-0.5" />
                    <span>{{ conflictError }}</span>
                </div>
                <BaseButton v-if="isEditMode" type="button" variant="secondary" size="sm" @click="reloadAfterConflict">
                    Muat Ulang Versi Terbaru
                </BaseButton>
            </div>

            <div v-if="generalError" class="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 flex items-start gap-2.5">
                <AlertCircle class="w-5 h-5 shrink-0 text-rose-600 mt-0.5" />
                <span>{{ generalError }}</span>
            </div>

            <!-- Section 1: Informasi Dokumen -->
            <section class="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-2xs space-y-4">
                <h2 class="text-base font-extrabold text-slate-900 border-b border-slate-100 pb-3">
                    1. Informasi Dokumen Hitung Fisik
                </h2>
                <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                        <label for="ob-warehouse" class="block text-xs font-bold text-slate-700 mb-1.5">
                            Gudang Aktif <span class="text-rose-600">*</span>
                        </label>
                        <select
                            id="ob-warehouse"
                            v-model="form.warehouse_id"
                            :disabled="isReadOnlyPosted"
                            class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:bg-slate-100"
                        >
                            <option value="">Pilih Gudang</option>
                            <option v-for="wh in activeWarehouses" :key="wh.id" :value="Number(wh.id)">
                                {{ wh.code }} — {{ wh.name }}
                            </option>
                        </select>
                        <p v-if="getError('warehouse_id')" class="text-xs text-rose-600 mt-1">{{ getError('warehouse_id') }}</p>
                    </div>

                    <div>
                        <label for="ob-reference" class="block text-xs font-bold text-slate-700 mb-1.5">
                            Nomor Referensi Hitung Fisik <span class="text-rose-600">*</span>
                        </label>
                        <input
                            id="ob-reference"
                            v-model="form.reference"
                            type="text"
                            maxlength="100"
                            :disabled="isReadOnlyPosted"
                            placeholder="Contoh: COUNT-2026-11-20-01"
                            class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:bg-slate-100"
                        />
                        <p v-if="getError('reference')" class="text-xs text-rose-600 mt-1">{{ getError('reference') }}</p>
                    </div>

                    <div>
                        <label for="ob-cutover" class="block text-xs font-bold text-slate-700 mb-1.5">
                            Tanggal Cutover (WIB) <span class="text-rose-600">*</span>
                        </label>
                        <input
                            id="ob-cutover"
                            v-model="form.cutover_date"
                            type="date"
                            :max="todayWibDateString()"
                            :disabled="isReadOnlyPosted"
                            class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:bg-slate-100"
                        />
                        <p v-if="getError('cutover_date')" class="text-xs text-rose-600 mt-1">{{ getError('cutover_date') }}</p>
                    </div>
                </div>
            </section>

            <!-- Section 2: Hasil Hitung Fisik -->
            <section class="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-2xs space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                    <div>
                        <h2 class="text-base font-extrabold text-slate-900">2. Rincian Barang & Lokasi Hitung Fisik</h2>
                        <p class="text-xs text-slate-500 mt-0.5">
                            Hanya lokasi aktif bertipe <strong>Bahan Baku</strong> atau <strong>Barang Jadi</strong> yang dapat dipilih.
                        </p>
                    </div>
                    <BaseButton v-if="!isReadOnlyPosted" type="button" variant="secondary" size="sm" @click="addLine">
                        <Plus class="w-4 h-4" />
                        <span>Tambah Baris</span>
                    </BaseButton>
                </div>

                <div
                    v-if="!itemsLoading && trackedItems.length === 0"
                    class="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 flex items-start gap-2.5"
                >
                    <AlertCircle class="w-4 h-4 shrink-0 text-amber-700 mt-0.5" />
                    <span>
                        Belum ada <strong>Barang Stok</strong> yang diaktifkan untuk perusahaan ini. Aktifkan konfigurasi tracking barang (<code>stock_items</code>) melalui layanan administrator terlebih dahulu.
                    </span>
                </div>

                <div
                    v-if="form.warehouse_id && !locationsLoading && eligibleLocations.length === 0"
                    class="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 flex items-start gap-2.5"
                >
                    <AlertCircle class="w-4 h-4 shrink-0 text-amber-700 mt-0.5" />
                    <span>
                        Gudang ini belum memiliki lokasi aktif bertipe <strong>Bahan Baku</strong> atau <strong>Barang Jadi</strong> (lokasi Penerimaan/QC tidak dapat dipakai untuk saldo awal). Tambahkan lokasi di menu <strong>Master Data → Warehouses &amp; Locations</strong>.
                    </span>
                </div>

                <div class="space-y-4">
                    <div
                        v-for="(line, idx) in form.lines"
                        :key="line.key"
                        class="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3"
                    >
                        <div class="flex items-center justify-between">
                            <span class="text-xs font-bold text-slate-600">Baris #{{ idx + 1 }}</span>
                            <button
                                v-if="!isReadOnlyPosted && form.lines.length > 1"
                                type="button"
                                @click="removeLine(idx)"
                                class="inline-flex items-center gap-1 text-xs font-bold text-rose-600 hover:text-rose-800 cursor-pointer"
                            >
                                <Trash2 class="w-3.5 h-3.5" />
                                <span>Hapus</span>
                            </button>
                        </div>

                        <div class="grid grid-cols-1 md:grid-cols-12 gap-3">
                            <div class="md:col-span-5">
                                <SearchableSelect
                                    :model-value="line.item_id"
                                    label="Barang Stok"
                                    placeholder="Pilih barang terkonfigurasi..."
                                    search-placeholder="Cari nama atau kode barang..."
                                    :options="itemOptions"
                                    :loading="itemsLoading"
                                    :disabled="isReadOnlyPosted"
                                    :error="getError(`lines.${idx}.item_id`)"
                                    required
                                    @update:model-value="(val) => handleItemSelect(line, val)"
                                    @search="searchItems"
                                />
                            </div>

                            <div class="md:col-span-3">
                                <label :for="`ob-loc-${idx}`" class="block text-xs font-bold text-slate-700 mb-1.5">
                                    Lokasi <span class="text-rose-600">*</span>
                                </label>
                                <select
                                    :id="`ob-loc-${idx}`"
                                    v-model="line.warehouse_location_id"
                                    :disabled="isReadOnlyPosted || !form.warehouse_id || locationsLoading"
                                    class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 disabled:bg-slate-100 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                                >
                                    <option value="">{{ locationsLoading ? 'Memuat...' : 'Pilih Lokasi' }}</option>
                                    <option v-for="loc in eligibleLocations" :key="loc.id" :value="Number(loc.id)">
                                        {{ loc.code }} — {{ loc.name }} ({{ formatLocationType(loc.type) }})
                                    </option>
                                </select>
                                <p v-if="getError(`lines.${idx}.warehouse_location_id`)" class="text-xs text-rose-600 mt-1">
                                    {{ getError(`lines.${idx}.warehouse_location_id`) }}
                                </p>
                            </div>

                            <div class="md:col-span-2">
                                <label :for="`ob-qty-${idx}`" class="block text-xs font-bold text-slate-700 mb-1.5">
                                    Kuantitas <span class="text-rose-600">*</span>
                                </label>
                                <input
                                    :id="`ob-qty-${idx}`"
                                    v-model="line.quantity"
                                    type="text"
                                    :inputmode="line.allows_fraction ? 'decimal' : 'numeric'"
                                    autocomplete="off"
                                    :disabled="isReadOnlyPosted"
                                    :placeholder="line.allows_fraction ? 'Contoh: 100 atau 12,5' : 'Bilangan bulat'"
                                    class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-mono text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:bg-slate-100"
                                />
                                <p v-if="getError(`lines.${idx}.quantity`)" class="text-xs text-rose-600 mt-1">
                                    {{ getError(`lines.${idx}.quantity`) }}
                                </p>
                            </div>

                            <div class="md:col-span-2">
                                <label class="block text-xs font-bold text-slate-700 mb-1.5">Satuan Stok</label>
                                <div class="rounded-xl border border-slate-200 bg-slate-100 px-3 py-2.5 text-sm font-bold text-slate-800">
                                    {{ line.unit_label || '-' }}
                                </div>
                                <p v-if="getError(`lines.${idx}.unit_id`)" class="text-xs text-rose-600 mt-1">
                                    {{ getError(`lines.${idx}.unit_id`) }}
                                </p>
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            <!-- Section 3: Ringkasan & Submit -->
            <section class="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div class="text-xs sm:text-sm text-slate-700 space-y-1">
                    <div class="font-bold text-slate-900 flex items-center gap-2">
                        <ClipboardCheck class="w-4 h-4 text-blue-600" />
                        <span>Ringkasan Draft: {{ form.lines.length }} baris barang</span>
                    </div>
                    <p class="text-xs text-slate-500">
                        Draft disimpan tanpa mengubah saldo gudang. Posting dilakukan terpisah setelah tinjauan versi.
                    </p>
                </div>

                <div class="flex items-center gap-2.5">
                    <BaseButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        :disabled="saving"
                        @click="router.push({ name: 'user.inventory.stock', query: { tab: 'opening-balances', company_id: companyId } })"
                    >
                        Batal
                    </BaseButton>
                    <BaseButton
                        v-if="!isReadOnlyPosted"
                        type="submit"
                        variant="primary"
                        size="sm"
                        :disabled="saving"
                    >
                        <span>{{ saving ? 'Menyimpan...' : (isEditMode ? 'Simpan Perubahan Draft' : 'Simpan Draft Saldo Awal') }}</span>
                    </BaseButton>
                </div>
            </section>
        </form>
    </div>
</template>
