<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import {
    ClipboardCheck,
    RefreshCw,
    AlertTriangle,
    Lock,
    Eye,
    Building2,
    MapPin,
} from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
import BaseTable from '../../components/ui/BaseTable.vue'
import TableDocumentCell from '../../components/ui/TableDocumentCell.vue'
import SearchInput from '../../components/ui/SearchInput.vue'
import StatusBadge from '../../components/ui/StatusBadge.vue'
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
import {
    parseQcQueueRouteQuery,
    buildQcQueueRouteQuery,
    buildPoGrDetailOriginQuery,
} from '../../utils/poGoodsReceiptNavigation.js'
import { formatDate } from '../../composables/useFormatter.js'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const tableColumns = [
    { key: 'doc', label: 'Dokumen (GR / PO)', minWidth: '220px' },
    { key: 'material', label: 'Material, lot & lokasi', minWidth: '250px' },
    { key: 'stages', label: 'Posisi stok per tahap', align: 'right', minWidth: '250px' },
    { key: 'exim_bc', label: 'Status BC Exim', minWidth: '175px' },
    { key: 'actions', label: 'Aksi', align: 'right', minWidth: '150px' },
]

function buildDetailLocation(receiptId) {
    return {
        name: 'user.inventory.po-goods-receipts.detail',
        params: { companyId: companyId.value, receiptId },
        query: buildPoGrDetailOriginQuery('qc-queue', {
            companyId: companyId.value,
            stage: stageFilter.value,
            warehouseLocationId: warehouseLocationId.value,
            search: searchQuery.value,
            page: currentPage.value,
        }),
    }
}

function openReceiptDetail(receiptId) {
    router.push(buildDetailLocation(receiptId))
}

function qcToneToBadgeVariant(tone) {
    if (tone === 'emerald') return 'emerald'
    if (tone === 'amber') return 'amber'
    if (tone === 'rose') return 'rose'
    if (tone === 'blue') return 'blue'
    return 'slate'
}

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

const initialRouteState = parseQcQueueRouteQuery(route.query)
const companies = ref([])
const companyId = ref('')
const stageFilter = ref(initialRouteState.stage)
const warehouseLocationId = ref(initialRouteState.warehouseLocationId)
const searchQuery = ref(initialRouteState.search)
const currentPage = ref(initialRouteState.page)
const perPage = ref(15)

const locationOptions = ref([])
const locationsLoading = ref(false)
const locationsNotice = ref('')

const rows = ref([])
const meta = ref({ current_page: initialRouteState.page, last_page: 1, total: 0, per_page: 15 })
const loading = ref(false)
const loadError = ref('')

let queueRequestToken = 0
let locationRequestToken = 0
let searchDebounceTimer = null
let suppressSearchWatch = false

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

function normalizedQueryKey(query = {}) {
    const entries = Object.entries(query)
        .filter(([, val]) => val !== undefined && val !== null && String(val) !== '')
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${String(v)}`)
    return entries.join('&')
}

function syncRouteQuery() {
    if (route.name !== 'user.inventory.qc.queue') return
    const nextQuery = buildQcQueueRouteQuery(
        {
            companyId: companyId.value,
            stage: stageFilter.value,
            warehouseLocationId: warehouseLocationId.value,
            search: searchQuery.value,
            page: currentPage.value,
        },
        { isSuperAdmin: isSuperAdmin.value }
    )
    if (normalizedQueryKey(nextQuery) !== normalizedQueryKey(route.query)) {
        router.replace({ name: 'user.inventory.qc.queue', query: nextQuery }).catch(() => {})
    }
}

async function initCompanies(preferredCompanyId = '') {
    if (isSuperAdmin.value) {
        try {
            const res = await searchCompanies('')
            companies.value = res?.data || res || []
        } catch {
            companies.value = ownCompany.value ? [ownCompany.value] : []
        }
        const preferred = Number(preferredCompanyId || 0)
        if (preferred && companies.value.some((c) => Number(c.id) === preferred)) {
            companyId.value = preferred
        } else {
            companyId.value = Number(ownCompanyId.value || companies.value[0]?.id || 0) || ''
        }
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
    syncRouteQuery()
    fetchQueue(1)
}

function handleLocationChange() {
    currentPage.value = 1
    syncRouteQuery()
    fetchQueue(1)
}

function handleCompanyChange() {
    warehouseLocationId.value = ''
    currentPage.value = 1
    syncRouteQuery()
    loadFilterLocations()
    fetchQueue(1)
}

function handlePageChange(nextPage) {
    currentPage.value = nextPage
    syncRouteQuery()
    fetchQueue(nextPage)
}

watch(searchQuery, () => {
    if (suppressSearchWatch) return
    clearTimeout(searchDebounceTimer)
    searchDebounceTimer = setTimeout(() => {
        currentPage.value = 1
        syncRouteQuery()
        fetchQueue(1)
    }, 250)
})

watch(
    () => [authStore.user?.id, authStore.user?.account_type, ownCompanyId.value],
    async () => {
        queueRequestToken++
        locationRequestToken++
        clearTimeout(searchDebounceTimer)
        rows.value = []
        locationOptions.value = []
        warehouseLocationId.value = ''
        currentPage.value = 1
        suppressSearchWatch = true
        searchQuery.value = ''
        stageFilter.value = 'pending_action'
        suppressSearchWatch = false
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
    await initCompanies(initialRouteState.companyId)
    if (companyId.value) {
        syncRouteQuery()
        loadFilterLocations()
        fetchQueue(currentPage.value)
    }
})
</script>

<template>
    <div class="inv-list flex min-w-0 flex-col gap-6">
        <BaseBreadcrumb />

        <div v-if="!canAccess" class="rounded-2xl border border-rose-200 bg-rose-50 p-8 text-center space-y-2">
            <Lock class="mx-auto size-8 text-rose-600" aria-hidden="true" />
            <h1 class="text-base font-semibold text-rose-900">Akses Antrean Inspeksi QC Ditolak</h1>
            <p class="text-sm text-rose-700">
                Halaman ini memerlukan izin <code class="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-xs">goods-receipts.qc.read</code> pada akun pegawai internal aktif.
            </p>
        </div>

        <template v-else>
            <!-- Page Header (Aligned with PR/PO) -->
            <div class="flex flex-col justify-between gap-4 py-1 lg:flex-row lg:items-center">
                <div class="flex items-start gap-3">
                    <div class="p-3 bg-blue-50 text-[#014BAA] rounded-xl shrink-0">
                        <ClipboardCheck class="w-5 h-5" aria-hidden="true" />
                    </div>
                    <div>
                        <h1 class="text-2xl font-semibold text-slate-900 tracking-tight">Antrean Inspeksi QC &amp; Putaway</h1>
                        <p class="mt-1 text-sm text-slate-500">
                            Pantau material wajib QC per rincian GR/lot dari Penerimaan, Menunggu QC, Lulus QC, hingga Karantina. Status QC dan BC Exim ditampilkan terpisah.
                        </p>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2.5 shrink-0">
                    <div v-if="isSuperAdmin && companies.length" class="flex items-center gap-2">
                        <Building2 class="size-4 text-slate-400 shrink-0" aria-hidden="true" />
                        <select
                            v-model="companyId"
                            aria-label="Pilih perusahaan"
                            @change="handleCompanyChange"
                            class="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 focus:outline-none focus:border-[#014BAA] focus:ring-2 focus:ring-blue-500/20"
                        >
                            <option v-for="c in companies" :key="c.id" :value="Number(c.id)">{{ c.name }}</option>
                        </select>
                    </div>

                    <BaseButton variant="secondary" size="sm" :disabled="loading" @click="fetchQueue(currentPage)">
                        <RefreshCw class="size-4" :class="{ 'animate-spin': loading }" aria-hidden="true" />
                        <span>Muat ulang</span>
                    </BaseButton>
                </div>
            </div>

            <!-- Unified Table Container (Aligned with PR/PO) -->
            <section class="min-w-0 bg-white rounded-2xl border border-slate-200/80 flex flex-col overflow-hidden" aria-label="Daftar antrean inspeksi QC">
                <!-- Stage Tabs -->
                <div class="border-b border-slate-100 px-5 pt-2">
                    <div class="flex items-center gap-x-5 overflow-x-auto" role="tablist" aria-label="Filter tahap QC">
                        <button
                            v-for="tab in stageTabs"
                            :key="tab.id"
                            type="button"
                            role="tab"
                            :aria-selected="stageFilter === tab.id"
                            class="shrink-0 border-b-2 py-3 text-sm transition-colors cursor-pointer whitespace-nowrap"
                            :class="stageFilter === tab.id
                                ? 'border-[#014BAA] font-medium text-[#014BAA]'
                                : 'border-transparent text-slate-500 hover:text-slate-800'"
                            @click="selectStage(tab.id)"
                        >
                            {{ tab.label }}
                        </button>
                    </div>
                </div>

                <!-- Search & Location Toolbar -->
                <div class="p-5 border-b border-slate-100 bg-white space-y-3">
                    <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div class="grid grid-cols-1 gap-3 md:grid-cols-2 flex-1 min-w-0">
                            <SearchInput
                                v-model="searchQuery"
                                label="Cari antrean QC"
                                placeholder="Cari nomor GRN, PO, kiriman, material, atau lot…"
                                compact
                                clearable
                            />

                            <div class="flex items-center gap-2 min-w-0">
                                <MapPin class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
                                <select
                                    v-model="warehouseLocationId"
                                    aria-label="Filter lokasi gudang"
                                    :disabled="locationsLoading || locationOptions.length === 0"
                                    class="min-w-0 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 focus:outline-none focus:border-[#014BAA] focus:ring-2 focus:ring-blue-500/20 disabled:bg-slate-50 disabled:text-slate-400"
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

                        <span class="text-xs text-slate-500 tabular-nums shrink-0" aria-live="polite">
                            {{ meta.total ?? rows.length }} rincian sesuai filter
                        </span>
                    </div>

                    <p v-if="locationsNotice" role="status" class="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                        {{ locationsNotice }}
                    </p>
                </div>

                <!-- Desktop BaseTable (lg+) -->
                <div class="hidden lg:block inv-table min-w-0">
                    <BaseTable :columns="tableColumns" min-width="1080px" label="Antrean inspeksi QC" :busy="loading">
                        <template v-if="loading">
                            <tr v-for="n in 4" :key="`qc-skel-${n}`" class="border-b border-slate-100 last:border-b-0">
                                <td><div class="erp-skeleton h-4 w-32 rounded" /><div class="erp-skeleton mt-2 h-3 w-28 rounded" /></td>
                                <td><div class="erp-skeleton h-4 w-40 rounded" /><div class="erp-skeleton mt-2 h-3 w-28 rounded" /></td>
                                <td><div class="erp-skeleton ml-auto h-4 w-44 rounded" /><div class="erp-skeleton ml-auto mt-2 h-3 w-36 rounded" /></td>
                                <td><div class="erp-skeleton h-6 w-28 rounded-full" /></td>
                                <td><div class="erp-skeleton ml-auto h-8 w-28 rounded-lg" /></td>
                            </tr>
                        </template>

                        <tr v-else-if="loadError">
                            <td colspan="5" class="py-12! text-center">
                                <p role="alert" class="text-sm text-rose-700">{{ loadError }}</p>
                                <BaseButton variant="secondary" size="sm" class="mt-3" @click="fetchQueue(currentPage)">Coba lagi</BaseButton>
                            </td>
                        </tr>

                        <tr v-else-if="rows.length === 0">
                            <td colspan="5" class="py-14! text-center">
                                <div class="flex flex-col items-center justify-center max-w-sm mx-auto text-slate-400 space-y-2">
                                    <div class="p-3 bg-slate-100 rounded-xl border border-slate-200/80">
                                        <ClipboardCheck class="w-6 h-6 text-slate-400" aria-hidden="true" />
                                    </div>
                                    <p class="text-sm font-semibold text-slate-700">Tidak ada rincian QC yang cocok</p>
                                    <p class="text-xs text-slate-500">Ubah filter tahap, lokasi gudang, atau kata kunci pencarian.</p>
                                </div>
                            </td>
                        </tr>

                        <template v-else>
                            <tr v-for="row in rows" :key="row.id">
                                <td>
                                    <TableDocumentCell
                                        :number="row.grn_number"
                                        :description="row.shipment_number ? `PO ${row.po_number} · ${row.shipment_number}` : `PO ${row.po_number}`"
                                        :kind="row.supplier_name ? `${formatDate(row.receipt_date)} · ${row.supplier_name}` : formatDate(row.receipt_date)"
                                        @open="openReceiptDetail(row.goods_receipt_id)"
                                    />
                                </td>
                                <td>
                                    <p class="font-medium text-slate-900">{{ row.item_description }}</p>
                                    <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
                                        <span v-if="row.lot_number" class="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs font-medium text-slate-700">
                                            Lot {{ row.lot_number }}
                                        </span>
                                        <StatusBadge
                                            :variant="qcToneToBadgeVariant(getQcRequirementMeta(row).tone)"
                                            :label="getQcRequirementMeta(row).label"
                                            size="sm"
                                            :dot="false"
                                        />
                                        <span
                                            v-if="Array.isArray(row.active_qc_transfer_lines) && row.active_qc_transfer_lines.length > 0"
                                            class="rounded-md bg-amber-50 border border-amber-200 px-2 py-0.5 text-xs font-medium text-amber-800"
                                        >
                                            {{ row.active_qc_transfer_lines.length }} pengajuan aktif
                                        </span>
                                    </div>
                                    <div v-if="Array.isArray(row.stock_allocations) && row.stock_allocations.length" class="mt-1.5 flex flex-wrap gap-1">
                                        <span
                                            v-for="alloc in row.stock_allocations"
                                            :key="alloc.id"
                                            class="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium tabular-nums"
                                            :class="toneBadgeClass(getQcStageMeta(alloc.stage).tone)"
                                        >
                                            <span class="font-mono font-semibold">{{ alloc.location_code || `#${alloc.warehouse_location_id}` }}</span>
                                            <span>· {{ getQcStageMeta(alloc.stage).shortLabel }}: {{ formatDetailQuantity(alloc.quantity, row.unit_code, row.unit_name) }}</span>
                                        </span>
                                    </div>
                                </td>
                                <td class="text-right">
                                    <dl class="ml-auto grid grid-cols-2 gap-x-4 gap-y-1 text-xs tabular-nums min-w-[240px] text-left">
                                        <div class="flex justify-between gap-2">
                                            <dt class="text-slate-500">Penerimaan</dt>
                                            <dd class="font-medium text-slate-800 text-right">{{ formatDetailQuantity(row.quantity_receiving_held, row.unit_code, row.unit_name) }}</dd>
                                        </div>
                                        <div class="flex justify-between gap-2">
                                            <dt class="text-amber-800">Menunggu QC</dt>
                                            <dd class="font-semibold text-amber-900 text-right">{{ formatDetailQuantity(row.quantity_qc_pending, row.unit_code, row.unit_name) }}</dd>
                                        </div>
                                        <div class="flex justify-between gap-2">
                                            <dt class="text-[#014BAA]">Lulus QC</dt>
                                            <dd class="font-semibold text-[#014BAA] text-right">{{ formatDetailQuantity(row.quantity_qc_passed, row.unit_code, row.unit_name) }}</dd>
                                        </div>
                                        <div class="flex justify-between gap-2">
                                            <dt class="text-rose-700">Karantina</dt>
                                            <dd class="font-semibold text-rose-800 text-right">{{ formatDetailQuantity(row.quantity_quarantine_held, row.unit_code, row.unit_name) }}</dd>
                                        </div>
                                        <div class="col-span-2 flex justify-between gap-2 border-t border-slate-100 pt-1">
                                            <dt class="text-emerald-700">Dilepas (Bahan Baku)</dt>
                                            <dd class="font-semibold text-emerald-800 text-right">{{ formatDetailQuantity(row.quantity_released, row.unit_code, row.unit_name) }}</dd>
                                        </div>
                                    </dl>
                                </td>
                                <td>
                                    <div class="flex flex-col items-start gap-1">
                                        <StatusBadge
                                            :variant="row.customs_status === 'assigned' ? 'emerald' : 'amber'"
                                            :label="row.customs_document_number || getCustomsStatusMeta(row.customs_status).label"
                                            size="sm"
                                            :dot="false"
                                        />
                                        <span class="font-mono text-xs text-slate-400">v{{ row.version || 1 }}</span>
                                    </div>
                                </td>
                                <td>
                                    <div class="flex items-center justify-end whitespace-nowrap">
                                        <RouterLink
                                            :to="buildDetailLocation(row.goods_receipt_id)"
                                            class="inline-flex items-center gap-1.5 rounded-lg bg-[#014BAA] px-3 py-2 text-xs font-medium text-white hover:bg-[#013C89] transition-colors"
                                        >
                                            <Eye class="size-3.5" aria-hidden="true" />
                                            <span>Buka Detail GR</span>
                                        </RouterLink>
                                    </div>
                                </td>
                            </tr>
                        </template>
                    </BaseTable>
                </div>

                <!-- Mobile State & Cards (< lg) -->
                <div class="lg:hidden">
                    <div v-if="loading" role="status" class="p-10 text-center text-sm text-slate-500">
                        Memuat antrean inspeksi QC…
                    </div>

                    <div v-else-if="loadError" role="alert" class="p-6 text-center space-y-3">
                        <p class="text-sm text-rose-700 flex items-center justify-center gap-2">
                            <AlertTriangle class="size-4 shrink-0" aria-hidden="true" />
                            <span>{{ loadError }}</span>
                        </p>
                        <BaseButton variant="secondary" size="sm" @click="fetchQueue(currentPage)">Coba lagi</BaseButton>
                    </div>

                    <div v-else-if="rows.length === 0" class="p-10 text-center text-sm text-slate-500">
                        Tidak ada rincian QC yang sesuai dengan filter tahap, lokasi, atau kata kunci saat ini.
                    </div>

                    <div v-else class="divide-y divide-slate-100">
                        <article v-for="row in rows" :key="row.id" class="p-4 space-y-3">
                            <div class="flex items-start justify-between gap-2">
                                <TableDocumentCell
                                    :number="row.grn_number"
                                    :description="`PO ${row.po_number} · ${formatDate(row.receipt_date)}`"
                                    @open="openReceiptDetail(row.goods_receipt_id)"
                                />
                                <StatusBadge
                                    :variant="qcToneToBadgeVariant(getQcRequirementMeta(row).tone)"
                                    :label="getQcRequirementMeta(row).label"
                                    size="sm"
                                    :dot="false"
                                    class="shrink-0"
                                />
                            </div>

                            <div class="space-y-1.5">
                                <p class="text-sm font-medium text-slate-900">{{ row.item_description }}</p>
                                <div class="flex flex-wrap items-center gap-1.5">
                                    <span v-if="row.lot_number" class="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
                                        Lot {{ row.lot_number }}
                                    </span>
                                    <StatusBadge
                                        :variant="row.customs_status === 'assigned' ? 'emerald' : 'amber'"
                                        :label="row.customs_document_number ? `BC: ${row.customs_document_number}` : getCustomsStatusMeta(row.customs_status).label"
                                        size="sm"
                                        :dot="false"
                                    />
                                </div>
                            </div>

                            <dl class="grid grid-cols-2 gap-2.5 rounded-xl bg-slate-50 p-3 text-xs tabular-nums">
                                <div>
                                    <dt class="text-slate-500">Penerimaan</dt>
                                    <dd class="mt-0.5 font-medium text-slate-900">{{ formatDetailQuantity(row.quantity_receiving_held, row.unit_code, row.unit_name) }}</dd>
                                </div>
                                <div>
                                    <dt class="text-amber-800">Menunggu QC</dt>
                                    <dd class="mt-0.5 font-semibold text-amber-900">{{ formatDetailQuantity(row.quantity_qc_pending, row.unit_code, row.unit_name) }}</dd>
                                </div>
                                <div>
                                    <dt class="text-[#014BAA]">Lulus QC</dt>
                                    <dd class="mt-0.5 font-semibold text-[#014BAA]">{{ formatDetailQuantity(row.quantity_qc_passed, row.unit_code, row.unit_name) }}</dd>
                                </div>
                                <div>
                                    <dt class="text-rose-700">Karantina</dt>
                                    <dd class="mt-0.5 font-semibold text-rose-800">{{ formatDetailQuantity(row.quantity_quarantine_held, row.unit_code, row.unit_name) }}</dd>
                                </div>
                                <div class="col-span-2 border-t border-slate-200/70 pt-2 flex justify-between">
                                    <dt class="text-emerald-700">Sudah Dilepas</dt>
                                    <dd class="font-semibold text-emerald-800">{{ formatDetailQuantity(row.quantity_released, row.unit_code, row.unit_name) }}</dd>
                                </div>
                            </dl>

                            <div class="flex justify-end">
                                <RouterLink
                                    :to="buildDetailLocation(row.goods_receipt_id)"
                                    class="inline-flex items-center gap-1.5 rounded-lg bg-[#014BAA] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#013C89]"
                                >
                                    <Eye class="size-3.5" aria-hidden="true" />
                                    <span>Buka Detail GR</span>
                                </RouterLink>
                            </div>
                        </article>
                    </div>
                </div>

                <!-- Pagination (Fixed: pass :pagination="meta") -->
                <div v-if="!loading && !loadError && meta.total > 0" class="border-t border-slate-200/80 bg-slate-50/40">
                    <Pagination
                        :pagination="meta"
                        @change-page="handlePageChange"
                    />
                </div>
            </section>
        </template>
    </div>
</template>

<style scoped>
.inv-list button:focus-visible, .inv-list a:focus-visible, .inv-list select:focus-visible, .inv-list input:focus-visible {
    outline: 2px solid #014baa;
    outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
    .inv-list :deep(*) { transition: none !important; }
}
</style>
