<script setup>
import { ref, watch, onMounted } from 'vue'
import { RefreshCw, AlertCircle, Lock, PackageOpen } from '@lucide/vue'
import BaseTable from '../../ui/BaseTable.vue'
import Pagination from '../../ui/Pagination.vue'
import BaseButton from '../../ui/BaseButton.vue'
import SearchInput from '../../ui/SearchInput.vue'
import StatusBadge from '../../ui/StatusBadge.vue'
import { listWarehouseLocations } from '../../../services/warehouseMasterServices.js'
import { listStockBalances, extractApiError } from '../../../services/stockInventoryServices.js'
import {
    formatStockQuantity,
    formatLocationType,
    formatEntityLabel,
} from '../../../utils/stockQuantity.js'

const props = defineProps({
    companyId: { type: [Number, String], required: true },
    warehouses: { type: Array, default: () => [] },
    refreshKey: { type: Number, default: 0 },
})

const columns = [
    { key: 'item', label: 'Barang', minWidth: '220px' },
    { key: 'warehouse', label: 'Gudang', minWidth: '170px' },
    { key: 'location', label: 'Lokasi & Tipe', minWidth: '200px' },
    { key: 'quantity', label: 'Saldo Fisik', minWidth: '150px', align: 'right', class: 'text-right' },
]

const selectedWarehouseId = ref('')
const selectedLocationId = ref('')
const searchInput = ref('')
const availableOnly = ref(false)
const locations = ref([])
const locationsLoading = ref(false)

const rows = ref([])
const pagination = ref({ current_page: 1, last_page: 1, per_page: 25, total: 0, from: 0, to: 0 })
const loading = ref(false)
const errorState = ref({ status: null, message: '' })

let balanceRequest = 0
let locationRequest = 0
let searchTimer = null

async function loadLocations(warehouseId) {
    const req = ++locationRequest
    locations.value = []
    selectedLocationId.value = ''
    if (!warehouseId || !props.companyId) {
        locationsLoading.value = false
        return
    }

    locationsLoading.value = true
    try {
        const list = await listWarehouseLocations(props.companyId, warehouseId)
        if (req === locationRequest) {
            locations.value = list
        }
    } catch {
        if (req === locationRequest) {
            locations.value = []
        }
    } finally {
        if (req === locationRequest) {
            locationsLoading.value = false
        }
    }
}

async function fetchBalances(page = 1) {
    const req = ++balanceRequest
    if (!props.companyId) {
        rows.value = []
        return
    }

    loading.value = true
    errorState.value = { status: null, message: '' }

    try {
        const response = await listStockBalances(props.companyId, {
            warehouse_id: selectedWarehouseId.value || undefined,
            warehouse_location_id: selectedLocationId.value || undefined,
            search: searchInput.value.trim() || undefined,
            available_only: availableOnly.value ? 1 : 0,
            page,
        })
        if (req !== balanceRequest) return

        rows.value = response.data || []
        const meta = response.meta || {}
        pagination.value = {
            current_page: meta.current_page ?? page,
            last_page: meta.last_page ?? 1,
            per_page: meta.per_page ?? 25,
            total: meta.total ?? rows.value.length,
            from: meta.from ?? 0,
            to: meta.to ?? 0,
        }
    } catch (error) {
        if (req !== balanceRequest) return
        const parsed = extractApiError(error, 'Gagal memuat saldo stok.')
        errorState.value = { status: parsed.status, message: parsed.message }
        rows.value = []
    } finally {
        if (req === balanceRequest) {
            loading.value = false
        }
    }
}

watch(() => props.companyId, () => {
    selectedWarehouseId.value = ''
    selectedLocationId.value = ''
    locations.value = []
    fetchBalances(1)
})

watch(() => props.refreshKey, () => {
    fetchBalances(pagination.value.current_page)
})

watch(selectedWarehouseId, async (newWarehouseId) => {
    await loadLocations(newWarehouseId)
    fetchBalances(1)
})

watch([selectedLocationId, availableOnly], () => {
    fetchBalances(1)
})

watch(searchInput, () => {
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => fetchBalances(1), 300)
})

onMounted(() => {
    if (props.companyId) {
        fetchBalances(1)
    }
})
</script>

<template>
    <div class="flex min-w-0 flex-col">
        <!-- Toolbar -->
        <div class="p-5 border-b border-slate-100 bg-white space-y-3">
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
                <div class="lg:col-span-4">
                    <label for="bal-search" class="block text-xs font-medium text-slate-600 mb-1.5">Cari Barang</label>
                    <SearchInput
                        id="bal-search"
                        v-model="searchInput"
                        label="Cari barang"
                        placeholder="Nama atau kode barang..."
                        compact
                        clearable
                    />
                </div>

                <div class="lg:col-span-3">
                    <label for="bal-warehouse" class="block text-xs font-medium text-slate-600 mb-1.5">Gudang</label>
                    <select
                        id="bal-warehouse"
                        v-model="selectedWarehouseId"
                        class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/10"
                    >
                        <option value="">Semua Gudang</option>
                        <option v-for="wh in warehouses" :key="wh.id" :value="wh.id">
                            {{ wh.code }} — {{ wh.name }}{{ wh.is_active ? '' : ' (Nonaktif)' }}
                        </option>
                    </select>
                </div>

                <div class="lg:col-span-3">
                    <label for="bal-location" class="block text-xs font-medium text-slate-600 mb-1.5">Lokasi</label>
                    <select
                        id="bal-location"
                        v-model="selectedLocationId"
                        :disabled="!selectedWarehouseId || locationsLoading"
                        class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 disabled:bg-slate-50 disabled:text-slate-400 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/10"
                    >
                        <option value="">{{ locationsLoading ? 'Memuat lokasi...' : 'Semua Lokasi' }}</option>
                        <option v-for="loc in locations" :key="loc.id" :value="loc.id">
                            {{ loc.code }} — {{ loc.name }} ({{ formatLocationType(loc.type) }})
                        </option>
                    </select>
                </div>

                <div class="lg:col-span-2 flex items-center justify-between lg:justify-end gap-2 pb-1">
                    <span class="text-xs text-slate-500 tabular-nums whitespace-nowrap" aria-live="polite">
                        {{ pagination.total }} baris
                    </span>
                    <button
                        type="button"
                        @click="fetchBalances(pagination.current_page)"
                        :disabled="loading"
                        class="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
                        title="Muat ulang saldo stok"
                        aria-label="Muat ulang saldo stok"
                    >
                        <RefreshCw class="w-4 h-4" :class="{ 'animate-spin': loading }" />
                    </button>
                </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <label class="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer select-none">
                    <input
                        v-model="availableOnly"
                        type="checkbox"
                        class="w-4 h-4 rounded border-slate-300 accent-[#014BAA] focus:ring-[#014BAA]"
                    />
                    <span>Stok tersedia saja</span>
                </label>

                <p v-if="availableOnly" class="text-xs text-slate-500">
                    Menampilkan hanya saldo positif pada lokasi <strong class="font-medium text-slate-700">Bahan Baku</strong> dan <strong class="font-medium text-slate-700">Barang Jadi</strong> yang aktif.
                </p>
            </div>
        </div>

        <!-- Forbidden State -->
        <div v-if="errorState.status === 403" class="p-8 text-center space-y-2">
            <div class="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200/80 flex items-center justify-center mx-auto">
                <Lock class="w-5 h-5 text-rose-600" />
            </div>
            <p class="text-sm font-medium text-rose-900">Akses Saldo Stok Ditolak</p>
            <p class="text-xs text-rose-700 max-w-md mx-auto">{{ errorState.message }}</p>
        </div>

        <!-- Generic Error State -->
        <div v-else-if="errorState.message" class="m-5 bg-rose-50 border border-rose-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
            <div class="flex items-center gap-3 text-rose-800 text-sm">
                <AlertCircle class="w-4 h-4 shrink-0 text-rose-600" />
                <span>{{ errorState.message }}</span>
            </div>
            <BaseButton variant="secondary" size="sm" @click="fetchBalances(pagination.current_page)">Coba Lagi</BaseButton>
        </div>

        <!-- Table -->
        <template v-else>
            <BaseTable :columns="columns" min-width="820px" label="Daftar saldo stok gudang" :busy="loading">
                <!-- Loading Skeleton -->
                <template v-if="loading">
                    <tr v-for="n in 5" :key="n" class="animate-pulse">
                        <td>
                            <div class="h-4 w-44 rounded bg-slate-200" />
                            <div class="mt-2 h-3 w-28 rounded bg-slate-100" />
                        </td>
                        <td>
                            <div class="h-4 w-36 rounded bg-slate-200" />
                        </td>
                        <td>
                            <div class="h-4 w-36 rounded bg-slate-200" />
                            <div class="mt-2 h-5 w-24 rounded-full bg-slate-100" />
                        </td>
                        <td class="text-right">
                            <div class="ml-auto h-4 w-24 rounded bg-slate-200" />
                        </td>
                    </tr>
                </template>

                <!-- Empty State -->
                <tr v-else-if="rows.length === 0">
                    <td colspan="4" class="py-14 text-center">
                        <div class="flex flex-col items-center justify-center max-w-sm mx-auto">
                            <div class="w-12 h-12 rounded-2xl bg-slate-50 border border-slate-200/80 flex items-center justify-center mb-3">
                                <PackageOpen class="w-6 h-6 text-slate-400" />
                            </div>
                            <h3 class="text-sm font-medium text-slate-900">Belum ada saldo stok yang cocok</h3>
                            <p class="text-xs text-slate-500 mt-1">
                                Ubah filter pencarian atau catat saldo awal hitung fisik untuk mulai mencatat persediaan.
                            </p>
                        </div>
                    </td>
                </tr>

                <!-- Rows -->
                <tr v-else v-for="row in rows" :key="row.id">
                    <td>
                        <div class="text-sm font-medium text-slate-900">
                            {{ formatEntityLabel(row.item, 'Barang') }}
                        </div>
                        <div class="text-xs text-slate-500 mt-1">
                            Satuan Stok: <span class="text-slate-700">{{ row.unit?.code || row.unit?.name || `Unit #${row.unit?.id}` }}</span>
                        </div>
                    </td>

                    <td>
                        <div class="text-sm text-slate-800">
                            {{ formatEntityLabel(row.warehouse, 'Gudang') }}
                        </div>
                        <div v-if="row.warehouse && !row.warehouse.is_active" class="mt-1">
                            <StatusBadge variant="amber" label="Gudang Nonaktif" size="sm" :dot="false" />
                        </div>
                    </td>

                    <td>
                        <div class="text-sm text-slate-800">
                            {{ formatEntityLabel(row.location, 'Lokasi') }}
                        </div>
                        <div class="flex flex-wrap items-center gap-1.5 mt-1">
                            <StatusBadge
                                :variant="['raw_material', 'finished_goods'].includes(row.location?.type) ? 'emerald' : 'slate'"
                                :label="formatLocationType(row.location?.type)"
                                size="sm"
                                :dot="false"
                            />
                            <StatusBadge
                                v-if="row.location && !row.location.is_active"
                                variant="amber"
                                label="Lokasi Nonaktif"
                                size="sm"
                                :dot="false"
                            />
                        </div>
                    </td>

                    <td class="text-right whitespace-nowrap">
                        <span class="text-sm font-medium tabular-nums text-slate-900">
                            {{ formatStockQuantity(row.quantity, row.unit?.code || '') }}
                        </span>
                    </td>
                </tr>
            </BaseTable>

            <div class="flex items-center justify-end border-t border-slate-100 bg-slate-50/40 px-5 py-2 text-[11px] text-slate-500 lg:hidden">
                Geser tabel ke samping untuk melihat seluruh kolom
            </div>

            <Pagination :pagination="pagination" @change-page="fetchBalances" />
        </template>
    </div>
</template>
