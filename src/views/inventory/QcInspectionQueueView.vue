<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { RouterLink } from 'vue-router'
import {
    ClipboardCheck,
    Search,
    RefreshCw,
    Loader2,
    AlertTriangle,
    Lock,
    Eye,
    Building2,
    MapPin,
    CheckCircle2,
    Clock,
} from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
import Pagination from '../../components/ui/Pagination.vue'
import { useAuthStore } from '../../stores/auth.js'
import { searchCompanies } from '../../services/companyServices.js'
import { listWarehouses, listWarehouseLocations } from '../../services/warehouseMasterServices.js'
import {
    canReadQcQueue,
    listGoodsReceiptQcQueue,
} from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import {
    formatDetailQuantity,
    getCustomsStatusMeta,
    getQcRequirementMeta,
    getQcStageMeta,
} from '../../utils/poGoodsReceipt.js'
import { formatDate } from '../../composables/useFormatter.js'

const authStore = useAuthStore()

const canAccess = computed(() => canReadQcQueue(authStore))
const isSuperAdmin = computed(() =>
    authStore.user?.account_type === 'employee'
    && (authStore.user?.roles || []).some((role) => (role?.name ?? role) === 'Super Admin')
)
const ownCompany = computed(() => (authStore.user?.employee ?? authStore.profile)?.company ?? null)
const ownCompanyId = computed(() =>
    ownCompany.value?.id
    ?? (authStore.user?.employee ?? authStore.profile)?.company_id
    ?? ''
)

const companies = ref([])
const companyId = ref('')
const stageFilter = ref('pending_action')
const warehouseLocationId = ref('')
const searchQuery = ref('')
const currentPage = ref(1)
const perPage = ref(15)

const locationOptions = ref([])
const locationsLoading = ref(false)
const locationsNotice = ref('')

const rows = ref([])
const meta = ref({ current_page: 1, last_page: 1, total: 0, per_page: 15 })
const loading = ref(false)
const loadError = ref('')

let queueRequestToken = 0
let locationRequestToken = 0
let searchDebounceTimer = null

onBeforeUnmount(() => {
    clearTimeout(searchDebounceTimer)
    queueRequestToken++
    locationRequestToken++
})

const stageTabs = [
    { id: 'pending_action', label: 'Perlu Tindakan' },
    { id: 'receiving_held', label: 'Di Penerimaan' },
    { id: 'qc_pending', label: 'Menunggu QC' },
    { id: 'qc_passed', label: 'Lulus (Siap Putaway)' },
    { id: 'quarantine_held', label: 'Karantina' },
    { id: 'all', label: 'Semua' },
]

function toneBadgeClass(tone) {
    if (tone === 'emerald') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
    if (tone === 'blue') return 'border-blue-200 bg-blue-50 text-[#014BAA]'
    if (tone === 'amber') return 'border-amber-200 bg-amber-50 text-amber-800'
    if (tone === 'rose') return 'border-rose-200 bg-rose-50 text-rose-700'
    return 'border-slate-200 bg-slate-100 text-slate-700'
}

async function initCompanies() {
    if (isSuperAdmin.value) {
        try {
            const res = await searchCompanies('')
            companies.value = res?.data || res || []
        } catch {
            companies.value = ownCompany.value ? [ownCompany.value] : []
        }
        companyId.value = Number(ownCompanyId.value || companies.value[0]?.id || 0) || ''
    } else {
        companyId.value = Number(ownCompanyId.value || 0) || ''
    }
}

async function loadFilterLocations() {
    const token = ++locationRequestToken
    locationOptions.value = []
    locationsNotice.value = ''
    if (!canAccess.value || !companyId.value) return

    locationsLoading.value = true
    try {
        const warehouses = await listWarehouses(companyId.value)
        if (token !== locationRequestToken) return
        const activeWarehouses = (Array.isArray(warehouses) ? warehouses : []).filter((w) => w?.is_active !== false)
        const allLocations = []
        for (const wh of activeWarehouses) {
            const locs = await listWarehouseLocations(companyId.value, wh.id)
            if (token !== locationRequestToken) return
            for (const loc of Array.isArray(locs) ? locs : []) {
                if (!['receiving', 'quality_control', 'quarantine'].includes(loc.type)) continue
                allLocations.push({
                    id: loc.id,
                    code: loc.code,
                    name: loc.name,
                    type: loc.type,
                    warehouseName: wh.name || wh.code || `Gudang #${wh.id}`,
                })
            }
        }
        locationOptions.value = allLocations
    } catch (error) {
        if (token !== locationRequestToken) return
        const parsed = extractApiError(error, 'Gagal memuat daftar lokasi gudang.')
        locationsNotice.value = parsed.status === 403
            ? 'Filter lokasi membutuhkan izin baca Master Gudang (warehouse-master.read) pada role akun ini. Anda tetap dapat memakai filter tahap dan pencarian.'
            : parsed.message
    } finally {
        if (token === locationRequestToken) {
            locationsLoading.value = false
        }
    }
}

async function fetchQueue(page = currentPage.value) {
    const token = ++queueRequestToken
    loadError.value = ''
    if (!canAccess.value || !companyId.value) {
        rows.value = []
        return
    }

    loading.value = true
    try {
        const res = await listGoodsReceiptQcQueue(companyId.value, {
            stage: stageFilter.value,
            warehouse_location_id: warehouseLocationId.value || undefined,
            search: searchQuery.value.trim() || undefined,
            page,
            per_page: perPage.value,
        })
        if (token !== queueRequestToken) return
        rows.value = Array.isArray(res?.data) ? res.data : []
        meta.value = res?.meta || {
            current_page: page,
            last_page: 1,
            total: rows.value.length,
            per_page: perPage.value,
        }
        currentPage.value = Number(meta.value.current_page || page)
    } catch (error) {
        if (token !== queueRequestToken) return
        loadError.value = extractApiError(error, 'Gagal memuat antrean inspeksi QC.').message
        rows.value = []
    } finally {
        if (token === queueRequestToken) {
            loading.value = false
        }
    }
}

function selectStage(nextStage) {
    if (stageFilter.value === nextStage) return
    stageFilter.value = nextStage
    currentPage.value = 1
    fetchQueue(1)
}

function handleLocationChange() {
    currentPage.value = 1
    fetchQueue(1)
}

function handlePageChange(nextPage) {
    currentPage.value = nextPage
    fetchQueue(nextPage)
}

watch(searchQuery, () => {
    clearTimeout(searchDebounceTimer)
    searchDebounceTimer = setTimeout(() => {
        currentPage.value = 1
        fetchQueue(1)
    }, 250)
})

watch(companyId, () => {
    warehouseLocationId.value = ''
    currentPage.value = 1
    loadFilterLocations()
    fetchQueue(1)
})

watch(
    () => authStore.user?.id,
    async () => {
        queueRequestToken++
        locationRequestToken++
        rows.value = []
        locationOptions.value = []
        warehouseLocationId.value = ''
        if (canAccess.value) {
            await initCompanies()
            if (companyId.value) {
                loadFilterLocations()
                fetchQueue(1)
            }
        }
    }
)

onMounted(async () => {
    if (!canAccess.value) return
    await initCompanies()
})
</script>

<template>
    <div class="space-y-6">
        <BaseBreadcrumb />

        <div v-if="!canAccess" class="rounded-2xl border border-rose-200 bg-rose-50 p-8 text-center space-y-2">
            <Lock class="mx-auto size-8 text-rose-600" />
            <h1 class="text-base font-extrabold text-rose-900">Akses Antrean Inspeksi QC Ditolak</h1>
            <p class="text-sm text-rose-700">
                Halaman ini memerlukan izin <code class="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-xs">goods-receipts.qc.read</code> pada akun pegawai internal aktif.
            </p>
        </div>

        <template v-else>
            <!-- Header -->
            <section class="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                <div class="flex items-start gap-3">
                    <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#014BAA] border border-blue-100">
                        <ClipboardCheck class="size-5" />
                    </span>
                    <div>
                        <h1 class="text-xl font-extrabold text-slate-900">Antrean Inspeksi QC & Putaway</h1>
                        <p class="mt-0.5 text-xs text-slate-500">
                            Pantau material wajib QC per rincian GR/lot dari Penerimaan, Menunggu QC, Lulus QC, hingga Karantina. Status QC dan penetapan BC Exim ditampilkan terpisah.
                        </p>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2.5">
                    <div v-if="isSuperAdmin && companies.length" class="flex items-center gap-2">
                        <Building2 class="size-4 text-slate-400" />
                        <select
                            v-model="companyId"
                            aria-label="Pilih perusahaan"
                            class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800"
                        >
                            <option v-for="c in companies" :key="c.id" :value="Number(c.id)">{{ c.name }}</option>
                        </select>
                    </div>

                    <BaseButton variant="secondary" size="sm" :disabled="loading" @click="fetchQueue(currentPage)">
                        <RefreshCw class="size-4" :class="{ 'animate-spin': loading }" />
                        <span>Muat Ulang</span>
                    </BaseButton>
                </div>
            </section>

            <!-- Filter Bar -->
            <section class="rounded-2xl border border-slate-200 bg-white shadow-2xs overflow-hidden">
                <div class="space-y-3 border-b border-slate-200 bg-slate-50/80 p-4">
                    <div class="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter tahap QC">
                        <button
                            v-for="tab in stageTabs"
                            :key="tab.id"
                            type="button"
                            role="tab"
                            :aria-selected="stageFilter === tab.id"
                            class="rounded-xl px-3 py-2 text-xs font-bold transition-colors cursor-pointer"
                            :class="stageFilter === tab.id
                                ? 'bg-[#014BAA] text-white shadow-2xs'
                                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'"
                            @click="selectStage(tab.id)"
                        >
                            {{ tab.label }}
                        </button>
                    </div>

                    <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <div class="relative">
                            <Search class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                            <input
                                v-model="searchQuery"
                                type="search"
                                placeholder="Cari nomor GRN, PO, kiriman, material, atau lot…"
                                aria-label="Cari antrean QC"
                                class="w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 focus:border-[#014BAA] focus:outline-none"
                            />
                        </div>

                        <div class="flex items-center gap-2">
                            <MapPin class="size-4 shrink-0 text-slate-400" />
                            <select
                                v-model="warehouseLocationId"
                                aria-label="Filter lokasi gudang"
                                :disabled="locationsLoading || locationOptions.length === 0"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                                @change="handleLocationChange"
                            >
                                <option value="">
                                    {{ locationsLoading ? 'Memuat lokasi…' : 'Semua lokasi (Penerimaan / QC / Karantina)' }}
                                </option>
                                <option v-for="loc in locationOptions" :key="loc.id" :value="String(loc.id)">
                                    {{ loc.warehouseName }} · {{ loc.code }} — {{ loc.name }} ({{ loc.type }})
                                </option>
                            </select>
                        </div>
                    </div>

                    <p v-if="locationsNotice" role="status" class="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        {{ locationsNotice }}
                    </p>
                </div>

                <!-- Loading / Error / Empty -->
                <div v-if="loading" role="status" class="flex items-center justify-center gap-2 p-12 text-sm text-slate-500">
                    <Loader2 class="size-5 animate-spin text-[#014BAA]" />
                    <span>Memuat antrean inspeksi QC…</span>
                </div>

                <div v-else-if="loadError" role="alert" class="flex items-center gap-2 bg-rose-50 p-6 text-sm text-rose-800">
                    <AlertTriangle class="size-4 shrink-0 text-rose-600" />
                    <span>{{ loadError }}</span>
                </div>

                <div v-else-if="rows.length === 0" class="p-10 text-center text-sm text-slate-500">
                    Tidak ada rincian QC yang sesuai dengan filter tahap, lokasi, atau kata kunci saat ini.
                </div>

                <template v-else>
                    <!-- Desktop Table -->
                    <div class="hidden overflow-x-auto lg:block">
                        <table class="w-full text-left text-xs">
                            <thead class="border-b border-slate-200 bg-slate-50/70 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                                <tr>
                                    <th class="px-4 py-3">Dokumen (GR / PO)</th>
                                    <th class="px-4 py-3">Material & Lot</th>
                                    <th class="px-4 py-3">Posisi Stok per Tahap</th>
                                    <th class="px-4 py-3">Status BC Exim</th>
                                    <th class="px-4 py-3 text-right">Aksi</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-100">
                                <tr v-for="row in rows" :key="row.id" class="hover:bg-slate-50/70">
                                    <td class="px-4 py-3.5 align-top space-y-0.5">
                                        <p class="font-mono font-bold text-slate-900">{{ row.grn_number }}</p>
                                        <p class="text-[11px] text-slate-600">
                                            PO <span class="font-mono font-semibold">{{ row.po_number }}</span>
                                            <template v-if="row.shipment_number"> · {{ row.shipment_number }}</template>
                                        </p>
                                        <p class="text-[11px] text-slate-400">
                                            {{ formatDate(row.receipt_date) }}
                                            <template v-if="row.supplier_name"> · {{ row.supplier_name }}</template>
                                        </p>
                                    </td>
                                    <td class="px-4 py-3.5 align-top space-y-1.5">
                                        <p class="font-semibold text-slate-900">{{ row.item_description }}</p>
                                        <div class="flex flex-wrap items-center gap-1.5">
                                            <span v-if="row.lot_number" class="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                                                Lot {{ row.lot_number }}
                                            </span>
                                            <span
                                                class="inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold"
                                                :class="toneBadgeClass(getQcRequirementMeta(row).tone)"
                                            >
                                                {{ getQcRequirementMeta(row).label }}
                                            </span>
                                            <span
                                                v-if="Array.isArray(row.active_qc_transfer_lines) && row.active_qc_transfer_lines.length > 0"
                                                class="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800"
                                            >
                                                {{ row.active_qc_transfer_lines.length }} pengajuan aktif
                                            </span>
                                        </div>
                                        <div v-if="Array.isArray(row.stock_allocations) && row.stock_allocations.length" class="flex flex-wrap gap-1 pt-0.5">
                                            <span
                                                v-for="alloc in row.stock_allocations"
                                                :key="alloc.id"
                                                class="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium tabular-nums"
                                                :class="toneBadgeClass(getQcStageMeta(alloc.stage).tone)"
                                            >
                                                <span class="font-mono font-bold">{{ alloc.location_code || `#${alloc.warehouse_location_id}` }}</span>
                                                <span>· {{ getQcStageMeta(alloc.stage).shortLabel }}: {{ formatDetailQuantity(alloc.quantity, row.unit_code, row.unit_name) }}</span>
                                            </span>
                                        </div>
                                    </td>
                                    <td class="px-4 py-3.5 align-top">
                                        <dl class="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] tabular-nums min-w-[230px]">
                                            <div class="flex justify-between gap-2">
                                                <dt class="text-slate-500">Penerimaan:</dt>
                                                <dd class="font-semibold text-slate-800">{{ formatDetailQuantity(row.quantity_receiving_held, row.unit_code, row.unit_name) }}</dd>
                                            </div>
                                            <div class="flex justify-between gap-2">
                                                <dt class="text-amber-700">Menunggu QC:</dt>
                                                <dd class="font-bold text-amber-800">{{ formatDetailQuantity(row.quantity_qc_pending, row.unit_code, row.unit_name) }}</dd>
                                            </div>
                                            <div class="flex justify-between gap-2">
                                                <dt class="text-[#014BAA]">Lulus QC:</dt>
                                                <dd class="font-bold text-[#014BAA]">{{ formatDetailQuantity(row.quantity_qc_passed, row.unit_code, row.unit_name) }}</dd>
                                            </div>
                                            <div class="flex justify-between gap-2">
                                                <dt class="text-rose-700">Karantina:</dt>
                                                <dd class="font-bold text-rose-700">{{ formatDetailQuantity(row.quantity_quarantine_held, row.unit_code, row.unit_name) }}</dd>
                                            </div>
                                            <div class="col-span-2 flex justify-between gap-2 border-t border-slate-100 pt-1">
                                                <dt class="text-emerald-700">Dilepas (Bahan Baku):</dt>
                                                <dd class="font-bold text-emerald-700">{{ formatDetailQuantity(row.quantity_released, row.unit_code, row.unit_name) }}</dd>
                                            </div>
                                        </dl>
                                    </td>
                                    <td class="px-4 py-3.5 align-top space-y-1">
                                        <span
                                            class="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold"
                                            :class="row.customs_status === 'assigned'
                                                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                                : 'border-amber-200 bg-amber-50 text-amber-800'"
                                        >
                                            <CheckCircle2 v-if="row.customs_status === 'assigned'" class="size-3" />
                                            <Clock v-else class="size-3" />
                                            {{ row.customs_document_number || getCustomsStatusMeta(row.customs_status).label }}
                                        </span>
                                        <p class="font-mono text-[10px] text-slate-400">v{{ row.version || 1 }}</p>
                                    </td>
                                    <td class="px-4 py-3.5 align-top text-right">
                                        <RouterLink
                                            :to="{ name: 'user.inventory.po-goods-receipts.detail', params: { companyId, receiptId: row.goods_receipt_id } }"
                                            class="inline-flex items-center gap-1.5 rounded-xl bg-[#014BAA] px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 transition-colors"
                                        >
                                            <Eye class="size-3.5" />
                                            <span>Buka Detail GR</span>
                                        </RouterLink>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <!-- Mobile Cards (< lg) -->
                    <div class="divide-y divide-slate-200 lg:hidden">
                        <article v-for="row in rows" :key="row.id" class="p-4 space-y-3 text-xs">
                            <div class="flex items-start justify-between gap-2">
                                <div class="min-w-0">
                                    <p class="font-mono font-bold text-slate-900">{{ row.grn_number }}</p>
                                    <p class="text-[11px] text-slate-500">PO {{ row.po_number }} · {{ formatDate(row.receipt_date) }}</p>
                                </div>
                                <span
                                    class="shrink-0 inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold"
                                    :class="toneBadgeClass(getQcRequirementMeta(row).tone)"
                                >
                                    {{ getQcRequirementMeta(row).label }}
                                </span>
                            </div>

                            <div class="space-y-1">
                                <p class="font-semibold text-slate-900">{{ row.item_description }}</p>
                                <div class="flex flex-wrap items-center gap-1.5">
                                    <span v-if="row.lot_number" class="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700">
                                        Lot {{ row.lot_number }}
                                    </span>
                                    <span
                                        class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold"
                                        :class="row.customs_status === 'assigned'
                                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                            : 'border-amber-200 bg-amber-50 text-amber-800'"
                                    >
                                        {{ row.customs_document_number ? `BC: ${row.customs_document_number}` : getCustomsStatusMeta(row.customs_status).label }}
                                    </span>
                                </div>
                            </div>

                            <dl class="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3 text-[11px] tabular-nums">
                                <div>
                                    <dt class="text-slate-500">Penerimaan</dt>
                                    <dd class="font-bold text-slate-900">{{ formatDetailQuantity(row.quantity_receiving_held, row.unit_code, row.unit_name) }}</dd>
                                </div>
                                <div>
                                    <dt class="text-amber-700">Menunggu QC</dt>
                                    <dd class="font-bold text-amber-800">{{ formatDetailQuantity(row.quantity_qc_pending, row.unit_code, row.unit_name) }}</dd>
                                </div>
                                <div>
                                    <dt class="text-[#014BAA]">Lulus QC</dt>
                                    <dd class="font-bold text-[#014BAA]">{{ formatDetailQuantity(row.quantity_qc_passed, row.unit_code, row.unit_name) }}</dd>
                                </div>
                                <div>
                                    <dt class="text-rose-700">Karantina</dt>
                                    <dd class="font-bold text-rose-700">{{ formatDetailQuantity(row.quantity_quarantine_held, row.unit_code, row.unit_name) }}</dd>
                                </div>
                                <div class="col-span-2 border-t border-slate-200/70 pt-1.5 flex justify-between">
                                    <dt class="text-emerald-700">Sudah Dilepas</dt>
                                    <dd class="font-bold text-emerald-700">{{ formatDetailQuantity(row.quantity_released, row.unit_code, row.unit_name) }}</dd>
                                </div>
                            </dl>

                            <div class="flex justify-end">
                                <RouterLink
                                    :to="{ name: 'user.inventory.po-goods-receipts.detail', params: { companyId, receiptId: row.goods_receipt_id } }"
                                    class="inline-flex items-center gap-1.5 rounded-xl bg-[#014BAA] px-3 py-2 text-xs font-bold text-white"
                                >
                                    <Eye class="size-3.5" />
                                    <span>Buka Detail GR</span>
                                </RouterLink>
                            </div>
                        </article>
                    </div>

                    <div v-if="meta.last_page > 1" class="border-t border-slate-200 px-4 py-3">
                        <Pagination
                            :current-page="meta.current_page"
                            :last-page="meta.last_page"
                            :total="meta.total"
                            :per-page="meta.per_page"
                            @page-change="handlePageChange"
                        />
                    </div>
                </template>
            </section>
        </template>
    </div>
</template>
