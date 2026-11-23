<script setup>
import { ref, watch, onMounted } from 'vue'
import { Search, RefreshCw, AlertCircle, Lock, PackageOpen } from '@lucide/vue'
import BaseTable from '../../ui/BaseTable.vue'
import Pagination from '../../ui/Pagination.vue'
import BaseButton from '../../ui/BaseButton.vue'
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
    <div class="space-y-4">
        <!-- Filters -->
        <div class="bg-white rounded-2xl border border-slate-200/80 p-4 space-y-3 shadow-2xs">
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                    <label for="bal-warehouse" class="block text-xs font-bold text-slate-700 mb-1">Gudang</label>
                    <select
                        id="bal-warehouse"
                        v-model="selectedWarehouseId"
                        class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    >
                        <option value="">Semua Gudang</option>
                        <option v-for="wh in warehouses" :key="wh.id" :value="wh.id">
                            {{ wh.code }} — {{ wh.name }}{{ wh.is_active ? '' : ' (Nonaktif)' }}
                        </option>
                    </select>
                </div>

                <div>
                    <label for="bal-location" class="block text-xs font-bold text-slate-700 mb-1">Lokasi</label>
                    <select
                        id="bal-location"
                        v-model="selectedLocationId"
                        :disabled="!selectedWarehouseId || locationsLoading"
                        class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    >
                        <option value="">{{ locationsLoading ? 'Memuat lokasi...' : 'Semua Lokasi' }}</option>
                        <option v-for="loc in locations" :key="loc.id" :value="loc.id">
                            {{ loc.code }} — {{ loc.name }} ({{ formatLocationType(loc.type) }})
                        </option>
                    </select>
                </div>

                <div>
                    <label for="bal-search" class="block text-xs font-bold text-slate-700 mb-1">Cari Barang</label>
                    <div class="relative">
                        <Search class="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                            id="bal-search"
                            v-model="searchInput"
                            type="text"
                            placeholder="Nama atau kode barang..."
                            class="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                        />
                    </div>
                </div>

                <div class="flex items-end justify-between gap-2 pb-0.5">
                    <label class="inline-flex items-center gap-2 text-sm font-semibold text-slate-800 cursor-pointer select-none">
                        <input
                            v-model="availableOnly"
                            type="checkbox"
                            class="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                        />
                        <span>Stok tersedia saja</span>
                    </label>

                    <BaseButton variant="secondary" size="sm" @click="fetchBalances(pagination.current_page)" :disabled="loading">
                        <RefreshCw class="w-4 h-4" :class="{ 'animate-spin': loading }" />
                        <span class="sr-only sm:not-sr-only">Muat Ulang</span>
                    </BaseButton>
                </div>
            </div>
            <p v-if="availableOnly" class="text-xs text-slate-500">
                Menampilkan hanya saldo positif pada lokasi <strong>Bahan Baku</strong> dan <strong>Barang Jadi</strong> yang aktif dalam gudang aktif.
            </p>
        </div>

        <!-- Forbidden State -->
        <div v-if="errorState.status === 403" class="bg-rose-50 border border-rose-200 rounded-2xl p-6 text-center space-y-2">
            <Lock class="w-7 h-7 text-rose-600 mx-auto" />
            <p class="text-sm font-bold text-rose-900">Akses Saldo Stok Ditolak</p>
            <p class="text-xs text-rose-700">{{ errorState.message }}</p>
        </div>

        <!-- Generic Error State -->
        <div v-else-if="errorState.message" class="bg-rose-50 border border-rose-200 rounded-2xl p-5 flex items-center justify-between gap-4">
            <div class="flex items-center gap-3 text-rose-800 text-sm">
                <AlertCircle class="w-5 h-5 shrink-0 text-rose-600" />
                <span>{{ errorState.message }}</span>
            </div>
            <BaseButton variant="secondary" size="sm" @click="fetchBalances(pagination.current_page)">Coba Lagi</BaseButton>
        </div>

        <!-- Table -->
        <div v-else class="bg-white rounded-2xl border border-slate-200/80 shadow-2xs overflow-hidden">
            <BaseTable :columns="columns">
                <tr v-if="loading">
                    <td colspan="4" class="px-6 py-12 text-center text-sm text-slate-500">
                        <div class="inline-flex items-center gap-2 font-medium">
                            <RefreshCw class="w-4 h-4 animate-spin text-blue-600" />
                            <span>Memuat saldo stok gudang...</span>
                        </div>
                    </td>
                </tr>

                <tr v-else-if="rows.length === 0">
                    <td colspan="4" class="px-6 py-12 text-center">
                        <div class="flex flex-col items-center justify-center max-w-md mx-auto text-slate-500 space-y-2">
                            <PackageOpen class="w-7 h-7 text-slate-400" />
                            <p class="text-sm font-bold text-slate-800">Belum Ada Saldo Stok yang Cocok</p>
                            <p class="text-xs text-slate-500">
                                Ubah filter pencarian atau catat saldo awal hitung fisik untuk mulai mencatat persediaan.
                            </p>
                        </div>
                    </td>
                </tr>

                <tr
                    v-else
                    v-for="row in rows"
                    :key="row.id"
                    class="hover:bg-slate-50/80 transition-colors"
                >
                    <td class="px-6 py-4">
                        <div class="text-sm font-bold text-slate-900">
                            {{ formatEntityLabel(row.item, 'Barang') }}
                        </div>
                        <div class="text-xs text-slate-500 mt-0.5">
                            Satuan Stok: <span class="font-semibold text-slate-700">{{ row.unit?.code || row.unit?.name || `Unit #${row.unit?.id}` }}</span>
                        </div>
                    </td>

                    <td class="px-6 py-4">
                        <div class="text-sm font-semibold text-slate-800">
                            {{ formatEntityLabel(row.warehouse, 'Gudang') }}
                        </div>
                        <span
                            v-if="row.warehouse && !row.warehouse.is_active"
                            class="inline-flex items-center px-2 py-0.5 mt-1 rounded-md text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200"
                        >
                            Gudang Nonaktif
                        </span>
                    </td>

                    <td class="px-6 py-4">
                        <div class="text-sm font-semibold text-slate-800">
                            {{ formatEntityLabel(row.location, 'Lokasi') }}
                        </div>
                        <div class="flex flex-wrap items-center gap-1.5 mt-1">
                            <span
                                class="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold border"
                                :class="['raw_material', 'finished_goods'].includes(row.location?.type)
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-slate-100 text-slate-700 border-slate-200'"
                            >
                                {{ formatLocationType(row.location?.type) }}
                            </span>
                            <span
                                v-if="row.location && !row.location.is_active"
                                class="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200"
                            >
                                Lokasi Nonaktif
                            </span>
                        </div>
                    </td>

                    <td class="px-6 py-4 text-right whitespace-nowrap">
                        <span class="text-base font-extrabold font-mono text-slate-900">
                            {{ formatStockQuantity(row.quantity, row.unit?.code || '') }}
                        </span>
                    </td>
                </tr>
            </BaseTable>

            <Pagination :pagination="pagination" @change-page="fetchBalances" />
        </div>
    </div>
</template>
