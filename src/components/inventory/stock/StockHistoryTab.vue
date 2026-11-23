<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import { Eye, RefreshCw, AlertCircle, Lock, History, RotateCcw, ArrowRight } from '@lucide/vue'
import BaseTable from '../../ui/BaseTable.vue'
import Pagination from '../../ui/Pagination.vue'
import BaseButton from '../../ui/BaseButton.vue'
import SearchableSelect from '../../ui/SearchableSelect.vue'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../ui/dialog'
import StockReversalDialog from './StockReversalDialog.vue'
import { useAuthStore } from '../../../stores/auth.js'
import { useFormatter } from '../../../composables/useFormatter.js'
import { listWarehouseLocations } from '../../../services/warehouseMasterServices.js'
import {
    STOCK_PERMISSIONS,
    hasStockPermission,
    listStockPostings,
    getStockPosting,
    listStockItems,
    getStockReversal,
    extractApiError,
} from '../../../services/stockInventoryServices.js'
import {
    formatSourceType,
    formatStockDelta,
    formatEntityLabel,
    formatLocationType,
} from '../../../utils/stockQuantity.js'

const props = defineProps({
    companyId: { type: [Number, String], required: true },
    warehouses: { type: Array, default: () => [] },
    refreshKey: { type: Number, default: 0 },
})

const emit = defineEmits(['mutated'])

const authStore = useAuthStore()
const { formatDateTime } = useFormatter()

const canReadReversal = computed(() => hasStockPermission(authStore, STOCK_PERMISSIONS.reversalRead))
const canPostReversal = computed(() => hasStockPermission(authStore, STOCK_PERMISSIONS.reversalPost))

const columns = [
    { key: 'id', label: 'Posting', minWidth: '120px' },
    { key: 'source', label: 'Dokumen Sumber', minWidth: '210px' },
    { key: 'posted_at', label: 'Waktu Posting', minWidth: '180px' },
    { key: 'link', label: 'Status / Tautan', minWidth: '200px' },
    { key: 'actions', label: 'Aksi', minWidth: '130px', align: 'center', class: 'text-center' },
]

const selectedWarehouseId = ref('')
const selectedLocationId = ref('')
const selectedSourceType = ref('')
const selectedItemId = ref('')
const locations = ref([])
const locationsLoading = ref(false)
const itemOptions = ref([])
const itemsLoading = ref(false)

const rows = ref([])
const pagination = ref({ current_page: 1, last_page: 1, per_page: 25, total: 0, from: 0, to: 0 })
const loading = ref(false)
const errorState = ref({ status: null, message: '' })

// Detail Dialog
const detailOpen = ref(false)
const detailLoading = ref(false)
const detailError = ref('')
const detailPosting = ref(null)
const detailReversalInfo = ref(null)
const detailReversalError = ref('')

// Reversal Dialog
const reversalDialogOpen = ref(false)

let postingRequest = 0
let locationRequest = 0
let itemSearchRequest = 0
let detailRequest = 0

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
        if (req === locationRequest) locations.value = list
    } catch {
        if (req === locationRequest) locations.value = []
    } finally {
        if (req === locationRequest) locationsLoading.value = false
    }
}

async function searchTrackedItems(query = '') {
    const req = ++itemSearchRequest
    if (!props.companyId) return
    itemsLoading.value = true
    try {
        const res = await listStockItems(props.companyId, { search: query || undefined })
        if (req !== itemSearchRequest) return
        itemOptions.value = (res.data || []).map((entry) => ({
            value: entry.item.id,
            label: formatEntityLabel(entry.item, 'Barang'),
            subtitle: `Satuan: ${entry.unit?.code || entry.unit?.name || '-'}`,
        }))
    } catch {
        if (req === itemSearchRequest) itemOptions.value = []
    } finally {
        if (req === itemSearchRequest) itemsLoading.value = false
    }
}

async function fetchPostings(page = 1) {
    const req = ++postingRequest
    if (!props.companyId) {
        rows.value = []
        return
    }
    loading.value = true
    errorState.value = { status: null, message: '' }

    try {
        const response = await listStockPostings(props.companyId, {
            warehouse_id: selectedWarehouseId.value || undefined,
            warehouse_location_id: selectedLocationId.value || undefined,
            item_id: selectedItemId.value || undefined,
            source_type: selectedSourceType.value || undefined,
            page,
        })
        if (req !== postingRequest) return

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
        if (req !== postingRequest) return
        const parsed = extractApiError(error, 'Gagal memuat riwayat mutasi stok.')
        errorState.value = { status: parsed.status, message: parsed.message }
        rows.value = []
    } finally {
        if (req === postingRequest) loading.value = false
    }
}

async function openPostingDetail(postingId) {
    const req = ++detailRequest
    detailOpen.value = true
    detailLoading.value = true
    detailError.value = ''
    detailPosting.value = null
    detailReversalInfo.value = null
    detailReversalError.value = ''

    try {
        const posting = await getStockPosting(props.companyId, postingId)
        if (req !== detailRequest) return
        detailPosting.value = posting

        const originalIdForReversalLookup = posting.source_type === 'stock_reversal'
            ? posting.original_stock_posting_id
            : (posting.reversal_stock_posting_id ? posting.id : null)

        if (originalIdForReversalLookup && canReadReversal.value) {
            try {
                const rev = await getStockReversal(props.companyId, originalIdForReversalLookup)
                if (req === detailRequest) detailReversalInfo.value = rev
            } catch (revErr) {
                if (req === detailRequest) {
                    detailReversalError.value = extractApiError(revErr, 'Alasan pembalikan tidak dapat dimuat.').message
                }
            }
        }
    } catch (error) {
        if (req !== detailRequest) return
        detailError.value = extractApiError(error, 'Gagal memuat detail posting stok.').message
    } finally {
        if (req === detailRequest) detailLoading.value = false
    }
}

const canReverseSelectedPosting = computed(() => {
    const p = detailPosting.value
    if (!p || !canPostReversal.value) return false
    return ['stock_opening_balance', 'stock_transfer'].includes(p.source_type) && !p.reversal_stock_posting_id
})

async function handleReversed(reversalData) {
    await fetchPostings(1)
    emit('mutated')
    if (reversalData?.original_stock_posting_id) {
        await openPostingDetail(reversalData.original_stock_posting_id)
    }
}

watch(() => props.companyId, () => {
    selectedWarehouseId.value = ''
    selectedLocationId.value = ''
    selectedItemId.value = ''
    locations.value = []
    searchTrackedItems('')
    fetchPostings(1)
})

watch(() => props.refreshKey, () => {
    fetchPostings(pagination.value.current_page)
})

watch(selectedWarehouseId, async (newWh) => {
    await loadLocations(newWh)
    fetchPostings(1)
})

watch([selectedLocationId, selectedSourceType, selectedItemId], () => {
    fetchPostings(1)
})

onMounted(() => {
    if (props.companyId) {
        searchTrackedItems('')
        fetchPostings(1)
    }
})
</script>

<template>
    <div class="space-y-4">
        <!-- Filters -->
        <div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs">
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                <div>
                    <label for="hist-warehouse" class="block text-xs font-bold text-slate-700 mb-1">Gudang</label>
                    <select
                        id="hist-warehouse"
                        v-model="selectedWarehouseId"
                        class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    >
                        <option value="">Semua Gudang</option>
                        <option v-for="wh in warehouses" :key="wh.id" :value="wh.id">
                            {{ wh.code }} — {{ wh.name }}
                        </option>
                    </select>
                </div>

                <div>
                    <label for="hist-location" class="block text-xs font-bold text-slate-700 mb-1">Lokasi</label>
                    <select
                        id="hist-location"
                        v-model="selectedLocationId"
                        :disabled="!selectedWarehouseId || locationsLoading"
                        class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    >
                        <option value="">{{ locationsLoading ? 'Memuat lokasi...' : 'Semua Lokasi' }}</option>
                        <option v-for="loc in locations" :key="loc.id" :value="loc.id">
                            {{ loc.code }} — {{ loc.name }}
                        </option>
                    </select>
                </div>

                <div>
                    <label for="hist-source" class="block text-xs font-bold text-slate-700 mb-1">Sumber Dokumen</label>
                    <select
                        id="hist-source"
                        v-model="selectedSourceType"
                        class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    >
                        <option value="">Semua Sumber</option>
                        <option value="stock_opening_balance">Saldo Awal</option>
                        <option value="stock_transfer">Transfer Stok</option>
                        <option value="stock_reversal">Pembalikan Stok</option>
                    </select>
                </div>

                <div>
                    <SearchableSelect
                        v-model="selectedItemId"
                        label="Barang Stok"
                        placeholder="Semua Barang"
                        search-placeholder="Cari nama/kode barang..."
                        :options="itemOptions"
                        :loading="itemsLoading"
                        clearable
                        @search="searchTrackedItems"
                    />
                </div>

                <div class="flex justify-end">
                    <BaseButton variant="secondary" size="sm" @click="fetchPostings(pagination.current_page)" :disabled="loading">
                        <RefreshCw class="w-4 h-4" :class="{ 'animate-spin': loading }" />
                        <span>Muat Ulang</span>
                    </BaseButton>
                </div>
            </div>
        </div>

        <!-- Forbidden / Error States -->
        <div v-if="errorState.status === 403" class="bg-rose-50 border border-rose-200 rounded-2xl p-6 text-center space-y-2">
            <Lock class="w-7 h-7 text-rose-600 mx-auto" />
            <p class="text-sm font-bold text-rose-900">Akses Riwayat Mutasi Ditolak</p>
            <p class="text-xs text-rose-700">{{ errorState.message }}</p>
        </div>

        <div v-else-if="errorState.message" class="bg-rose-50 border border-rose-200 rounded-2xl p-5 flex items-center justify-between gap-4">
            <div class="flex items-center gap-3 text-rose-800 text-sm">
                <AlertCircle class="w-5 h-5 shrink-0 text-rose-600" />
                <span>{{ errorState.message }}</span>
            </div>
            <BaseButton variant="secondary" size="sm" @click="fetchPostings(pagination.current_page)">Coba Lagi</BaseButton>
        </div>

        <!-- Table -->
        <div v-else class="bg-white rounded-2xl border border-slate-200/80 shadow-2xs overflow-hidden">
            <BaseTable :columns="columns">
                <tr v-if="loading">
                    <td colspan="5" class="px-6 py-12 text-center text-sm text-slate-500">
                        <div class="inline-flex items-center gap-2 font-medium">
                            <RefreshCw class="w-4 h-4 animate-spin text-blue-600" />
                            <span>Memuat riwayat mutasi stok...</span>
                        </div>
                    </td>
                </tr>

                <tr v-else-if="rows.length === 0">
                    <td colspan="5" class="px-6 py-12 text-center">
                        <div class="flex flex-col items-center justify-center max-w-md mx-auto text-slate-500 space-y-2">
                            <History class="w-7 h-7 text-slate-400" />
                            <p class="text-sm font-bold text-slate-800">Belum Ada Riwayat Mutasi</p>
                            <p class="text-xs text-slate-500">Mutasi akan tercatat setelah saldo awal diposting atau transfer stok dilakukan.</p>
                        </div>
                    </td>
                </tr>

                <tr v-else v-for="row in rows" :key="row.id" class="hover:bg-slate-50/80 transition-colors">
                    <td class="px-6 py-4 font-mono text-sm font-bold text-slate-900">
                        #{{ row.id }}
                    </td>

                    <td class="px-6 py-4">
                        <span
                            class="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-bold border"
                            :class="{
                                'bg-blue-50 text-blue-700 border-blue-200': row.source_type === 'stock_opening_balance',
                                'bg-emerald-50 text-emerald-700 border-emerald-200': row.source_type === 'stock_transfer',
                                'bg-rose-50 text-rose-700 border-rose-200': row.source_type === 'stock_reversal',
                            }"
                        >
                            {{ formatSourceType(row.source_type) }} #{{ row.source_id }}
                        </span>
                    </td>

                    <td class="px-6 py-4 text-xs text-slate-700 whitespace-nowrap">
                        <div class="font-semibold text-slate-900">{{ formatDateTime(row.posted_at) }}</div>
                        <div class="text-slate-500 mt-0.5">Petugas ID: {{ row.posted_by ?? '-' }}</div>
                    </td>

                    <td class="px-6 py-4 text-xs">
                        <button
                            v-if="row.reversal_stock_posting_id"
                            type="button"
                            @click="openPostingDetail(row.reversal_stock_posting_id)"
                            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 font-bold hover:bg-amber-100 cursor-pointer"
                        >
                            <span>Dibalik oleh #{{ row.reversal_stock_posting_id }}</span>
                            <ArrowRight class="w-3.5 h-3.5" />
                        </button>
                        <button
                            v-else-if="row.original_stock_posting_id"
                            type="button"
                            @click="openPostingDetail(row.original_stock_posting_id)"
                            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 border border-slate-200 font-bold hover:bg-slate-200 cursor-pointer"
                        >
                            <span>Membalik Posting #{{ row.original_stock_posting_id }}</span>
                            <ArrowRight class="w-3.5 h-3.5" />
                        </button>
                        <span v-else class="text-slate-500 font-medium">Aktif</span>
                    </td>

                    <td class="px-6 py-4 text-center">
                        <BaseButton variant="secondary" size="xs" @click="openPostingDetail(row.id)">
                            <Eye class="w-3.5 h-3.5" />
                            <span>Lihat Detail</span>
                        </BaseButton>
                    </td>
                </tr>
            </BaseTable>

            <Pagination :pagination="pagination" @change-page="fetchPostings" />
        </div>

        <!-- Posting Detail Dialog -->
        <Dialog :open="detailOpen" @update:open="(val) => { detailOpen = val }">
            <DialogContent class="sm:max-w-3xl max-h-[85vh] overflow-y-auto p-6 bg-white">
                <div class="space-y-4">
                    <div class="pr-8">
                        <DialogTitle class="text-lg font-extrabold text-slate-900">
                            Detail Posting Mutasi {{ detailPosting ? `#${detailPosting.id}` : '' }}
                        </DialogTitle>
                        <DialogDescription class="text-xs text-slate-500 mt-0.5">
                            Rincian mutasi bertanda dari ledger stok yang tidak dapat diubah.
                        </DialogDescription>
                    </div>

                    <div v-if="detailLoading" class="py-10 text-center text-sm text-slate-500">
                        <RefreshCw class="w-5 h-5 animate-spin text-blue-600 mx-auto mb-2" />
                        <span>Memuat detail mutasi...</span>
                    </div>

                    <div v-else-if="detailError" class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
                        {{ detailError }}
                    </div>

                    <div v-else-if="detailPosting" class="space-y-4">
                        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                            <div>
                                <div class="text-slate-500 font-semibold">Sumber Dokumen</div>
                                <div class="font-bold text-slate-900 mt-0.5">
                                    {{ formatSourceType(detailPosting.source_type) }} #{{ detailPosting.source_id }}
                                </div>
                            </div>
                            <div>
                                <div class="text-slate-500 font-semibold">Waktu Posting</div>
                                <div class="font-bold text-slate-900 mt-0.5">{{ formatDateTime(detailPosting.posted_at) }}</div>
                            </div>
                            <div>
                                <div class="text-slate-500 font-semibold">Petugas</div>
                                <div class="font-bold text-slate-900 mt-0.5">User #{{ detailPosting.posted_by ?? '-' }}</div>
                            </div>
                        </div>

                        <!-- Paired posting link & reversal reason -->
                        <div
                            v-if="detailPosting.reversal_stock_posting_id || detailPosting.original_stock_posting_id"
                            class="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2 text-xs text-amber-900"
                        >
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <span v-if="detailPosting.reversal_stock_posting_id" class="font-bold">
                                    Posting ini sudah dibalik oleh Posting #{{ detailPosting.reversal_stock_posting_id }}.
                                </span>
                                <span v-else class="font-bold">
                                    Posting ini merupakan pembalikan dari Posting #{{ detailPosting.original_stock_posting_id }}.
                                </span>
                                <BaseButton
                                    variant="secondary"
                                    size="xs"
                                    @click="openPostingDetail(detailPosting.reversal_stock_posting_id || detailPosting.original_stock_posting_id)"
                                >
                                    <span>Buka Posting Pasangan</span>
                                    <ArrowRight class="w-3.5 h-3.5" />
                                </BaseButton>
                            </div>
                            <div v-if="detailReversalInfo" class="pt-1 border-t border-amber-200/70">
                                <span class="font-semibold">Alasan Pembalikan:</span> {{ detailReversalInfo.reason }}
                            </div>
                            <div v-else-if="detailReversalError" class="text-rose-700">
                                {{ detailReversalError }}
                            </div>
                        </div>

                        <!-- Movements table -->
                        <div class="overflow-x-auto rounded-xl border border-slate-200">
                            <table class="w-full text-left text-xs border-collapse">
                                <thead>
                                    <tr class="bg-slate-50 border-b border-slate-200 text-slate-700">
                                        <th class="px-4 py-3 font-bold">Barang</th>
                                        <th class="px-4 py-3 font-bold">Gudang</th>
                                        <th class="px-4 py-3 font-bold">Lokasi</th>
                                        <th class="px-4 py-3 text-right font-bold">Delta Mutasi</th>
                                    </tr>
                                </thead>
                                <tbody class="divide-y divide-slate-100">
                                    <tr v-for="m in detailPosting.movements || []" :key="m.id">
                                        <td class="px-4 py-3 font-bold text-slate-900">{{ formatEntityLabel(m.item, 'Barang') }}</td>
                                        <td class="px-4 py-3 text-slate-700">{{ formatEntityLabel(m.warehouse, 'Gudang') }}</td>
                                        <td class="px-4 py-3 text-slate-700">
                                            <div>{{ formatEntityLabel(m.location, 'Lokasi') }}</div>
                                            <div class="text-[11px] text-slate-500">{{ formatLocationType(m.location?.type) }}</div>
                                        </td>
                                        <td
                                            class="px-4 py-3 text-right font-mono font-extrabold whitespace-nowrap"
                                            :class="String(m.quantity_delta).startsWith('-') ? 'text-rose-700' : 'text-emerald-700'"
                                        >
                                            {{ formatStockDelta(m.quantity_delta, m.unit?.code || '') }}
                                        </td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>

                        <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                            <div>
                                <BaseButton
                                    v-if="canReverseSelectedPosting"
                                    variant="danger"
                                    size="sm"
                                    @click="reversalDialogOpen = true"
                                >
                                    <RotateCcw class="w-4 h-4" />
                                    <span>Balikkan Mutasi</span>
                                </BaseButton>
                            </div>
                            <BaseButton variant="secondary" size="sm" @click="detailOpen = false">
                                Tutup
                            </BaseButton>
                        </div>
                    </div>
                </div>
            </DialogContent>
        </Dialog>

        <StockReversalDialog
            v-model:open="reversalDialogOpen"
            :company-id="companyId"
            :posting="detailPosting"
            @reversed="handleReversed"
        />
    </div>
</template>
