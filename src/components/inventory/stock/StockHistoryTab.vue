<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { Eye, RefreshCw, AlertCircle, Lock, History, RotateCcw, ArrowRight } from '@lucide/vue'
import BaseTable from '../../ui/BaseTable.vue'
import TableDocumentCell from '../../ui/TableDocumentCell.vue'
import StatusBadge from '../../ui/StatusBadge.vue'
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

const route = useRoute()
const authStore = useAuthStore()
const { formatDateTime } = useFormatter()

const canReadReversal = computed(() => hasStockPermission(authStore, STOCK_PERMISSIONS.reversalRead))
const canPostReversal = computed(() => hasStockPermission(authStore, STOCK_PERMISSIONS.reversalPost))

const columns = [
    { key: 'id', label: 'Posting', minWidth: '120px' },
    { key: 'source', label: 'Dokumen Sumber', minWidth: '210px' },
    { key: 'posted_at', label: 'Waktu Posting', minWidth: '180px' },
    { key: 'link', label: 'Status / Tautan', minWidth: '200px' },
    { key: 'actions', label: 'Aksi', minWidth: '130px', align: 'right', class: 'text-right' },
]

function sourceBadgeVariant(sourceType) {
    if (sourceType === 'stock_opening_balance') return 'blue'
    if (sourceType === 'stock_transfer') return 'emerald'
    if (sourceType === 'stock_inter_warehouse_dispatch') return 'blue'
    if (sourceType === 'stock_inter_warehouse_receipt') return 'emerald'
    if (sourceType === 'stock_reversal') return 'rose'
    if (sourceType === 'goods_receipt_supplier_return') return 'amber'
    return 'slate'
}

const selectedWarehouseId = ref('')
const selectedLocationId = ref('')
const selectedSourceType = ref(typeof route.query.source_type === 'string' ? route.query.source_type : '')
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

watch(
    () => [route.query.source_type, route.query.posting_id],
    ([qSource, qPosting]) => {
        if (typeof qSource === 'string' && qSource !== selectedSourceType.value) {
            selectedSourceType.value = qSource
        }
        const pid = Number(qPosting || 0)
        if (Number.isInteger(pid) && pid > 0 && props.companyId) {
            openPostingDetail(pid)
        }
    }
)

onMounted(() => {
    if (props.companyId) {
        searchTrackedItems('')
        fetchPostings(1)
        const pid = Number(route.query.posting_id || 0)
        if (Number.isInteger(pid) && pid > 0) {
            openPostingDetail(pid)
        }
    }
})
</script>

<template>
    <div class="flex min-w-0 flex-col">
        <!-- Toolbar -->
        <div class="p-5 border-b border-slate-100 bg-white">
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
                <div class="lg:col-span-3">
                    <label for="hist-warehouse" class="block text-xs font-medium text-slate-600 mb-1.5">Gudang</label>
                    <select
                        id="hist-warehouse"
                        v-model="selectedWarehouseId"
                        class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/10"
                    >
                        <option value="">Semua Gudang</option>
                        <option v-for="wh in warehouses" :key="wh.id" :value="wh.id">
                            {{ wh.code }} — {{ wh.name }}
                        </option>
                    </select>
                </div>

                <div class="lg:col-span-2">
                    <label for="hist-location" class="block text-xs font-medium text-slate-600 mb-1.5">Lokasi</label>
                    <select
                        id="hist-location"
                        v-model="selectedLocationId"
                        :disabled="!selectedWarehouseId || locationsLoading"
                        class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 disabled:bg-slate-50 disabled:text-slate-400 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/10"
                    >
                        <option value="">{{ locationsLoading ? 'Memuat lokasi...' : 'Semua Lokasi' }}</option>
                        <option v-for="loc in locations" :key="loc.id" :value="loc.id">
                            {{ loc.code }} — {{ loc.name }}
                        </option>
                    </select>
                </div>

                <div class="lg:col-span-2">
                    <label for="hist-source" class="block text-xs font-medium text-slate-600 mb-1.5">Sumber Dokumen</label>
                    <select
                        id="hist-source"
                        v-model="selectedSourceType"
                        class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/10"
                    >
                        <option value="">Semua Sumber</option>
                        <option value="stock_opening_balance">Saldo Awal</option>
                        <option value="stock_transfer">Transfer Stok</option>
                        <option value="stock_inter_warehouse_dispatch">Pengiriman Antargudang</option>
                        <option value="stock_inter_warehouse_receipt">Penerimaan Antargudang</option>
                        <option value="stock_reversal">Pembalikan Stok</option>
                        <option value="po_goods_receipt">Penerimaan PO</option>
                        <option value="po_goods_receipt_stock_release">Pelepasan Stok PO</option>
                        <option value="goods_receipt_qc_transfer">Transfer Karantina QC</option>
                        <option value="goods_receipt_qc_result">Hasil Inspeksi QC</option>
                        <option value="goods_receipt_supplier_return">Retur Supplier</option>
                    </select>
                </div>

                <div class="lg:col-span-3">
                    <span class="block text-xs font-medium text-slate-600 mb-1.5">Barang Stok</span>
                    <SearchableSelect
                        v-model="selectedItemId"
                        placeholder="Semua Barang"
                        search-placeholder="Cari nama/kode barang..."
                        :options="itemOptions"
                        :loading="itemsLoading"
                        clearable
                        @search="searchTrackedItems"
                    />
                </div>

                <div class="lg:col-span-2 flex items-center justify-between lg:justify-end gap-2 pb-1">
                    <span class="text-xs text-slate-500 tabular-nums whitespace-nowrap" aria-live="polite">
                        {{ pagination.total }} posting
                    </span>
                    <button
                        type="button"
                        @click="fetchPostings(pagination.current_page)"
                        :disabled="loading"
                        class="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
                        title="Muat ulang riwayat mutasi"
                        aria-label="Muat ulang riwayat mutasi"
                    >
                        <RefreshCw class="w-4 h-4" :class="{ 'animate-spin': loading }" />
                    </button>
                </div>
            </div>
        </div>

        <!-- Forbidden / Error States -->
        <div v-if="errorState.status === 403" class="p-8 text-center space-y-2">
            <div class="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200/80 flex items-center justify-center mx-auto">
                <Lock class="w-5 h-5 text-rose-600" />
            </div>
            <p class="text-sm font-medium text-rose-900">Akses Riwayat Mutasi Ditolak</p>
            <p class="text-xs text-rose-700 max-w-md mx-auto">{{ errorState.message }}</p>
        </div>

        <div v-else-if="errorState.message" class="m-5 bg-rose-50 border border-rose-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
            <div class="flex items-center gap-3 text-rose-800 text-sm">
                <AlertCircle class="w-4 h-4 shrink-0 text-rose-600" />
                <span>{{ errorState.message }}</span>
            </div>
            <BaseButton variant="secondary" size="sm" @click="fetchPostings(pagination.current_page)">Coba Lagi</BaseButton>
        </div>

        <!-- Table -->
        <template v-else>
            <BaseTable :columns="columns" min-width="860px" label="Riwayat mutasi stok" :busy="loading">
                <!-- Loading Skeleton -->
                <template v-if="loading">
                    <tr v-for="n in 5" :key="n" class="animate-pulse">
                        <td><div class="h-4 w-16 rounded bg-slate-200" /></td>
                        <td><div class="h-5 w-32 rounded-full bg-slate-200" /></td>
                        <td>
                            <div class="h-4 w-32 rounded bg-slate-200" />
                            <div class="mt-2 h-3 w-24 rounded bg-slate-100" />
                        </td>
                        <td><div class="h-5 w-24 rounded-full bg-slate-100" /></td>
                        <td class="text-right"><div class="ml-auto h-7 w-24 rounded-lg bg-slate-200" /></td>
                    </tr>
                </template>

                <!-- Empty State -->
                <tr v-else-if="rows.length === 0">
                    <td colspan="5" class="py-14 text-center">
                        <div class="flex flex-col items-center justify-center max-w-sm mx-auto">
                            <div class="w-12 h-12 rounded-2xl bg-slate-50 border border-slate-200/80 flex items-center justify-center mb-3">
                                <History class="w-6 h-6 text-slate-400" />
                            </div>
                            <h3 class="text-sm font-medium text-slate-900">Belum ada riwayat mutasi</h3>
                            <p class="text-xs text-slate-500 mt-1">
                                Mutasi akan tercatat setelah saldo awal diposting atau transfer stok dilakukan.
                            </p>
                        </div>
                    </td>
                </tr>

                <!-- Rows -->
                <tr v-else v-for="row in rows" :key="row.id">
                    <td class="whitespace-nowrap">
                        <TableDocumentCell
                            :number="`#${row.id}`"
                            @open="openPostingDetail(row.id)"
                        />
                    </td>

                    <td>
                        <StatusBadge
                            :variant="sourceBadgeVariant(row.source_type)"
                            :label="`${formatSourceType(row.source_type)} #${row.source_id}`"
                            size="sm"
                            :dot="false"
                        />
                    </td>

                    <td class="whitespace-nowrap">
                        <div class="text-sm text-slate-700 tabular-nums">{{ formatDateTime(row.posted_at) }}</div>
                        <div class="text-xs text-slate-500 mt-0.5 tabular-nums">Petugas ID: {{ row.posted_by ?? '-' }}</div>
                    </td>

                    <td>
                        <button
                            v-if="row.reversal_stock_posting_id"
                            type="button"
                            @click="openPostingDetail(row.reversal_stock_posting_id)"
                            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs font-medium hover:bg-amber-100 transition-colors cursor-pointer"
                        >
                            <span>Dibalik oleh #{{ row.reversal_stock_posting_id }}</span>
                            <ArrowRight class="w-3.5 h-3.5" />
                        </button>
                        <button
                            v-else-if="row.original_stock_posting_id"
                            type="button"
                            @click="openPostingDetail(row.original_stock_posting_id)"
                            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 border border-slate-200 text-xs font-medium hover:bg-slate-200 transition-colors cursor-pointer"
                        >
                            <span>Membalik Posting #{{ row.original_stock_posting_id }}</span>
                            <ArrowRight class="w-3.5 h-3.5" />
                        </button>
                        <StatusBadge v-else variant="emerald" label="Aktif" size="sm" :dot="false" />
                    </td>

                    <td class="text-right whitespace-nowrap">
                        <button
                            type="button"
                            @click="openPostingDetail(row.id)"
                            class="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:text-[#014BAA] hover:bg-blue-50/70 rounded-lg border border-slate-200 transition-colors cursor-pointer"
                        >
                            <Eye class="w-3.5 h-3.5" />
                            <span>Lihat Detail</span>
                        </button>
                    </td>
                </tr>
            </BaseTable>

            <div class="flex items-center justify-end border-t border-slate-100 bg-slate-50/40 px-5 py-2 text-[11px] text-slate-500 lg:hidden">
                Geser tabel ke samping untuk melihat seluruh kolom
            </div>

            <Pagination :pagination="pagination" @change-page="fetchPostings" />
        </template>

        <!-- Posting Detail Dialog -->
        <Dialog :open="detailOpen" @update:open="(val) => { detailOpen = val }">
            <DialogContent class="sm:max-w-3xl max-h-[85vh] overflow-y-auto p-6 bg-white">
                <div class="space-y-4">
                    <div class="pr-8">
                        <DialogTitle class="text-lg font-semibold text-slate-900">
                            Detail Posting Mutasi {{ detailPosting ? `#${detailPosting.id}` : '' }}
                        </DialogTitle>
                        <DialogDescription class="text-xs text-slate-500 mt-0.5">
                            Rincian mutasi bertanda dari ledger stok yang tidak dapat diubah.
                        </DialogDescription>
                    </div>

                    <div v-if="detailLoading" class="py-10 text-center text-sm text-slate-500">
                        <RefreshCw class="w-5 h-5 animate-spin text-[#014BAA] mx-auto mb-2" />
                        <span>Memuat detail mutasi...</span>
                    </div>

                    <div v-else-if="detailError" class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
                        {{ detailError }}
                    </div>

                    <div v-else-if="detailPosting" class="space-y-4">
                        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                            <div>
                                <div class="text-slate-500 font-medium">Sumber Dokumen</div>
                                <div class="font-semibold text-slate-900 mt-0.5">
                                    {{ formatSourceType(detailPosting.source_type) }} #{{ detailPosting.source_id }}
                                </div>
                            </div>
                            <div>
                                <div class="text-slate-500 font-medium">Waktu Posting</div>
                                <div class="font-semibold text-slate-900 mt-0.5 tabular-nums">{{ formatDateTime(detailPosting.posted_at) }}</div>
                            </div>
                            <div>
                                <div class="text-slate-500 font-medium">Petugas</div>
                                <div class="font-semibold text-slate-900 mt-0.5 tabular-nums">User #{{ detailPosting.posted_by ?? '-' }}</div>
                            </div>
                        </div>

                        <!-- Paired posting link & reversal reason -->
                        <div
                            v-if="detailPosting.reversal_stock_posting_id || detailPosting.original_stock_posting_id"
                            class="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2 text-xs text-amber-900"
                        >
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <span v-if="detailPosting.reversal_stock_posting_id" class="font-semibold">
                                    Posting ini sudah dibalik oleh Posting #{{ detailPosting.reversal_stock_posting_id }}.
                                </span>
                                <span v-else class="font-semibold">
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
                                    <tr class="bg-slate-50 border-b border-slate-200 text-slate-600">
                                        <th class="px-4 py-3 font-medium">Barang</th>
                                        <th class="px-4 py-3 font-medium">Gudang</th>
                                        <th class="px-4 py-3 font-medium">Lokasi</th>
                                        <th class="px-4 py-3 text-right font-medium">Delta Mutasi</th>
                                    </tr>
                                </thead>
                                <tbody class="divide-y divide-slate-100">
                                    <tr v-for="m in detailPosting.movements || []" :key="m.id">
                                        <td class="px-4 py-3 font-medium text-slate-900">{{ formatEntityLabel(m.item, 'Barang') }}</td>
                                        <td class="px-4 py-3 text-slate-700">{{ formatEntityLabel(m.warehouse, 'Gudang') }}</td>
                                        <td class="px-4 py-3 text-slate-700">
                                            <div>{{ formatEntityLabel(m.location, 'Lokasi') }}</div>
                                            <div class="text-[11px] text-slate-500">{{ formatLocationType(m.location?.type) }}</div>
                                        </td>
                                        <td
                                            class="px-4 py-3 text-right font-medium tabular-nums whitespace-nowrap"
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
