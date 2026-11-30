<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import {
    FileCheck2,
    RefreshCw,
    AlertTriangle,
    Lock,
    Eye,
    Pencil,
    Building2,
} from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
import BaseTable from '../../components/ui/BaseTable.vue'
import TableDocumentCell from '../../components/ui/TableDocumentCell.vue'
import SearchInput from '../../components/ui/SearchInput.vue'
import StatusBadge from '../../components/ui/StatusBadge.vue'
import Pagination from '../../components/ui/Pagination.vue'
import AssignCustomsDocumentModal from '../../components/inventory/AssignCustomsDocumentModal.vue'
import { useAuthStore } from '../../stores/auth.js'
import { searchCompanies } from '../../services/companyServices.js'
import {
    canReadCustomsQueue,
    canAssignCustomsDocument,
    listGoodsReceiptCustomsQueue,
} from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { formatDetailQuantity, getCustomsStatusMeta, getQcRequirementMeta } from '../../utils/poGoodsReceipt.js'
import {
    parseEximQueueRouteQuery,
    buildEximQueueRouteQuery,
    buildPoGrDetailOriginQuery,
} from '../../utils/poGoodsReceiptNavigation.js'
import { formatDate } from '../../composables/useFormatter.js'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const tableColumns = [
    { key: 'doc', label: 'Dokumen (GR / PO)', minWidth: '220px' },
    { key: 'material', label: 'Material & lot', minWidth: '220px' },
    { key: 'accepted', label: 'Diterima baik', align: 'right', minWidth: '150px' },
    { key: 'supplier_bc', label: 'BC referensi supplier', minWidth: '165px' },
    { key: 'exim_bc', label: 'Status BC Exim', minWidth: '175px' },
    { key: 'actions', label: 'Aksi', align: 'right', minWidth: '180px' },
]

function buildDetailLocation(receiptId) {
    return {
        name: 'user.inventory.po-goods-receipts.detail',
        params: { companyId: companyId.value, receiptId },
        query: buildPoGrDetailOriginQuery('exim-queue', {
            companyId: companyId.value,
            status: statusFilter.value,
            search: searchQuery.value,
            page: currentPage.value,
        }),
    }
}

function openReceiptDetail(receiptId) {
    router.push(buildDetailLocation(receiptId))
}

function qcRequirementBadgeVariant(row) {
    if (row.qc_required === true) return 'blue'
    if (row.qc_required === null) return 'amber'
    return 'slate'
}

const canAccess = computed(() => canReadCustomsQueue(authStore))
const canAssign = computed(() => canAssignCustomsDocument(authStore))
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

const initialRouteState = parseEximQueueRouteQuery(route.query)
const companies = ref([])
const companyId = ref('')
const statusFilter = ref(initialRouteState.status) // pending | assigned | all
const searchQuery = ref(initialRouteState.search)
const currentPage = ref(initialRouteState.page)
const perPage = ref(15)

const rows = ref([])
const meta = ref({ current_page: initialRouteState.page, last_page: 1, total: 0, per_page: 15 })
const loading = ref(false)
const loadError = ref('')

const bcModalOpen = ref(false)
const selectedDetail = ref(null)

let queueRequestToken = 0
let searchDebounceTimer = null
let suppressSearchWatch = false

onBeforeUnmount(() => {
    clearTimeout(searchDebounceTimer)
    queueRequestToken++
})

const statusTabs = [
    { id: 'pending', label: 'Menunggu BC (Pending)' },
    { id: 'assigned', label: 'Sudah Ditetapkan (Assigned)' },
    { id: 'all', label: 'Semua' },
]

function normalizedQueryKey(query = {}) {
    return Object.entries(query)
        .filter(([, val]) => val !== undefined && val !== null && String(val) !== '')
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${String(v)}`)
        .join('&')
}

function syncRouteQuery() {
    if (route.name !== 'user.inventory.exim.customs-queue') return
    const nextQuery = buildEximQueueRouteQuery(
        {
            companyId: companyId.value,
            status: statusFilter.value,
            search: searchQuery.value,
            page: currentPage.value,
        },
        { isSuperAdmin: isSuperAdmin.value }
    )
    if (normalizedQueryKey(nextQuery) !== normalizedQueryKey(route.query)) {
        router.replace({ name: 'user.inventory.exim.customs-queue', query: nextQuery }).catch(() => {})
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

async function fetchQueue(page = currentPage.value) {
    const token = ++queueRequestToken
    loadError.value = ''
    if (!canAccess.value || !companyId.value) {
        rows.value = []
        return
    }

    loading.value = true
    try {
        const res = await listGoodsReceiptCustomsQueue(companyId.value, {
            customs_status: statusFilter.value,
            search: searchQuery.value.trim(),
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
        loadError.value = extractApiError(error, 'Gagal memuat antrean penetapan BC Exim.').message
        rows.value = []
    } finally {
        if (token === queueRequestToken) {
            loading.value = false
        }
    }
}

function selectStatus(nextStatus) {
    if (statusFilter.value === nextStatus) return
    statusFilter.value = nextStatus
    currentPage.value = 1
    syncRouteQuery()
    fetchQueue(1)
}

function handleCompanyChange() {
    bcModalOpen.value = false
    selectedDetail.value = null
    currentPage.value = 1
    syncRouteQuery()
    fetchQueue(1)
}

function handlePageChange(nextPage) {
    currentPage.value = nextPage
    syncRouteQuery()
    fetchQueue(nextPage)
}

function openAssignModal(row) {
    selectedDetail.value = row
    bcModalOpen.value = true
}

function handleConflictReload() {
    fetchQueue(currentPage.value)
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
        clearTimeout(searchDebounceTimer)
        bcModalOpen.value = false
        selectedDetail.value = null
        rows.value = []
        currentPage.value = 1
        suppressSearchWatch = true
        searchQuery.value = ''
        statusFilter.value = 'pending'
        suppressSearchWatch = false
        if (canAccess.value) {
            await initCompanies()
            if (companyId.value) fetchQueue(1)
        }
    }
)

onMounted(async () => {
    if (!canAccess.value) return
    await initCompanies(initialRouteState.companyId)
    if (companyId.value) {
        syncRouteQuery()
        fetchQueue(currentPage.value)
    }
})
</script>

<template>
    <div class="inv-list flex min-w-0 flex-col gap-6">
        <BaseBreadcrumb />

        <div v-if="!canAccess" class="rounded-2xl border border-rose-200 bg-rose-50 p-8 text-center space-y-2">
            <Lock class="mx-auto size-8 text-rose-600" aria-hidden="true" />
            <h1 class="text-base font-semibold text-rose-900">Akses Antrean BC Exim Ditolak</h1>
            <p class="text-sm text-rose-700">Halaman ini hanya tersedia untuk pegawai internal dengan izin Exim atau Gudang yang sesuai.</p>
        </div>

        <template v-else>
            <!-- Page Header (Aligned with PR/PO) -->
            <div class="flex flex-col justify-between gap-4 py-1 lg:flex-row lg:items-center">
                <div class="flex items-start gap-3">
                    <div class="p-3 bg-blue-50 text-[#014BAA] rounded-xl shrink-0">
                        <FileCheck2 class="w-5 h-5" aria-hidden="true" />
                    </div>
                    <div>
                        <h1 class="text-2xl font-semibold text-slate-900 tracking-tight">Antrean &amp; Penetapan Nomor BC Exim</h1>
                        <p class="mt-1 text-sm text-slate-500">
                            Tetapkan nomor BC per rincian material atau lot pada GR PO aktif (sebelum atau sesudah inspeksi QC). Penetapan BC tidak mengubah ketersediaan stok produksi.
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
            <section class="min-w-0 bg-white rounded-2xl border border-slate-200/80 flex flex-col overflow-hidden" aria-label="Daftar antrean BC Exim">
                <!-- Status Tabs -->
                <div class="border-b border-slate-100 px-5 pt-2">
                    <div class="flex items-center gap-x-5 overflow-x-auto" role="tablist" aria-label="Filter status BC">
                        <button
                            v-for="tab in statusTabs"
                            :key="tab.id"
                            type="button"
                            role="tab"
                            :aria-selected="statusFilter === tab.id"
                            class="shrink-0 border-b-2 py-3 text-sm transition-colors cursor-pointer whitespace-nowrap"
                            :class="statusFilter === tab.id
                                ? 'border-[#014BAA] font-medium text-[#014BAA]'
                                : 'border-transparent text-slate-500 hover:text-slate-800'"
                            @click="selectStatus(tab.id)"
                        >
                            {{ tab.label }}
                        </button>
                    </div>
                </div>

                <!-- Search & Toolbar -->
                <div class="p-5 border-b border-slate-100 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div class="w-full sm:max-w-md">
                        <SearchInput
                            v-model="searchQuery"
                            label="Cari antrean BC Exim"
                            placeholder="Cari PO, kiriman, GRN, material, lot, atau BC…"
                            compact
                            clearable
                        />
                    </div>

                    <span class="text-xs text-slate-500 tabular-nums shrink-0" aria-live="polite">
                        {{ meta.total ?? rows.length }} rincian sesuai filter
                    </span>
                </div>

                <!-- Desktop BaseTable (lg+) -->
                <div class="hidden lg:block inv-table min-w-0">
                    <BaseTable :columns="tableColumns" min-width="1020px" label="Antrean penetapan nomor BC Exim" :busy="loading">
                        <template v-if="loading">
                            <tr v-for="n in 4" :key="`bc-skel-${n}`" class="border-b border-slate-100 last:border-b-0">
                                <td><div class="erp-skeleton h-4 w-32 rounded" /><div class="erp-skeleton mt-2 h-3 w-28 rounded" /></td>
                                <td><div class="erp-skeleton h-4 w-36 rounded" /><div class="erp-skeleton mt-2 h-3 w-24 rounded" /></td>
                                <td><div class="erp-skeleton ml-auto h-4 w-20 rounded" /></td>
                                <td><div class="erp-skeleton h-4 w-24 rounded" /></td>
                                <td><div class="erp-skeleton h-6 w-28 rounded-full" /></td>
                                <td><div class="ml-auto flex justify-end gap-1.5"><div class="erp-skeleton h-8 w-24 rounded-lg" /><div class="erp-skeleton h-8 w-8 rounded-lg" /></div></td>
                            </tr>
                        </template>

                        <tr v-else-if="loadError">
                            <td colspan="6" class="py-12! text-center">
                                <p role="alert" class="text-sm text-rose-700">{{ loadError }}</p>
                                <BaseButton variant="secondary" size="sm" class="mt-3" @click="fetchQueue(currentPage)">Coba lagi</BaseButton>
                            </td>
                        </tr>

                        <tr v-else-if="rows.length === 0">
                            <td colspan="6" class="py-14! text-center">
                                <div class="flex flex-col items-center justify-center max-w-sm mx-auto text-slate-400 space-y-2">
                                    <div class="p-3 bg-slate-100 rounded-xl border border-slate-200/80">
                                        <FileCheck2 class="w-6 h-6 text-slate-400" aria-hidden="true" />
                                    </div>
                                    <p class="text-sm font-semibold text-slate-700">Tidak ada rincian penerimaan PO</p>
                                    <p class="text-xs text-slate-500">Ubah filter status BC atau kata kunci pencarian.</p>
                                </div>
                            </td>
                        </tr>

                        <template v-else>
                            <tr v-for="row in rows" :key="row.id">
                                <td>
                                    <TableDocumentCell
                                        :number="row.grn_number"
                                        :description="`PO ${row.po_number} · ${row.shipment_number}`"
                                        :kind="formatDate(row.receipt_date)"
                                        @open="openReceiptDetail(row.goods_receipt_id)"
                                    />
                                </td>
                                <td>
                                    <p class="font-medium text-slate-900">{{ row.item_description }}</p>
                                    <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
                                        <span v-if="row.lot_number" class="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs font-medium text-slate-700">
                                            Lot {{ row.lot_number }}
                                        </span>
                                        <StatusBadge v-if="!row.is_stock_tracked" variant="slate" label="Non-Stok" size="sm" :dot="false" />
                                        <StatusBadge
                                            v-else-if="row.qc_required !== undefined || row.qc_requirement_status"
                                            :variant="qcRequirementBadgeVariant(row)"
                                            :label="`QC: ${getQcRequirementMeta(row).label}`"
                                            size="sm"
                                            :dot="false"
                                        />
                                    </div>
                                </td>
                                <td class="text-right whitespace-nowrap">
                                    <p class="font-medium tabular-nums text-slate-900">
                                        {{ formatDetailQuantity(row.quantity_accepted, row.unit_code, row.unit_name) }}
                                    </p>
                                    <p v-if="row.is_stock_tracked" class="mt-1 text-xs tabular-nums text-slate-500">
                                        Tertahan: {{ formatDetailQuantity(row.quantity_held, row.unit_code, row.unit_name) }}
                                    </p>
                                </td>
                                <td class="whitespace-nowrap">
                                    <span
                                        v-if="row.supplier_customs_document_number"
                                        class="font-mono text-xs font-medium text-slate-700"
                                    >
                                        {{ row.supplier_customs_document_number }}
                                    </span>
                                    <span v-else class="text-slate-400">—</span>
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
                                    <div class="flex items-center justify-end gap-1.5 whitespace-nowrap">
                                        <template v-if="canAssign">
                                            <BaseButton
                                                v-if="row.can_edit_customs"
                                                :variant="row.customs_status === 'assigned' ? 'secondary' : 'primary'"
                                                size="sm"
                                                @click="openAssignModal(row)"
                                            >
                                                <Pencil class="size-3.5" aria-hidden="true" />
                                                <span>{{ row.customs_status === 'assigned' ? 'Koreksi BC' : 'Tetapkan BC' }}</span>
                                            </BaseButton>
                                            <span
                                                v-else
                                                class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-500"
                                            >
                                                <Lock class="size-3.5" aria-hidden="true" />
                                                Terkunci
                                            </span>
                                        </template>
                                        <RouterLink
                                            :to="buildDetailLocation(row.goods_receipt_id)"
                                            :aria-label="`Lihat detail ${row.grn_number}`"
                                            title="Buka Detail GR"
                                            class="p-2 text-slate-600 hover:text-[#014BAA] hover:bg-blue-50 rounded-lg transition-colors"
                                        >
                                            <Eye class="size-4" aria-hidden="true" />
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
                        Memuat antrean BC Exim…
                    </div>

                    <div v-else-if="loadError" role="alert" class="p-6 text-center space-y-3">
                        <p class="text-sm text-rose-700 flex items-center justify-center gap-2">
                            <AlertTriangle class="size-4 shrink-0" aria-hidden="true" />
                            <span>{{ loadError }}</span>
                        </p>
                        <BaseButton variant="secondary" size="sm" @click="fetchQueue(currentPage)">Coba lagi</BaseButton>
                    </div>

                    <div v-else-if="rows.length === 0" class="p-10 text-center text-sm text-slate-500">
                        Tidak ada rincian penerimaan PO yang sesuai dengan filter saat ini.
                    </div>

                    <div v-else class="divide-y divide-slate-100">
                        <article v-for="row in rows" :key="row.id" class="p-4 space-y-3">
                            <div class="flex items-start justify-between gap-2">
                                <TableDocumentCell
                                    :number="row.grn_number"
                                    :description="`PO ${row.po_number} · ${row.shipment_number}`"
                                    :kind="formatDate(row.receipt_date)"
                                    @open="openReceiptDetail(row.goods_receipt_id)"
                                />
                                <StatusBadge
                                    :variant="row.customs_status === 'assigned' ? 'emerald' : 'amber'"
                                    :label="row.customs_document_number || getCustomsStatusMeta(row.customs_status).label"
                                    size="sm"
                                    :dot="false"
                                    class="shrink-0"
                                />
                            </div>

                            <div class="space-y-1">
                                <p class="text-sm font-medium text-slate-900">{{ row.item_description }}</p>
                                <div class="flex flex-wrap items-center gap-1.5">
                                    <p v-if="row.lot_number" class="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
                                        Lot {{ row.lot_number }}
                                    </p>
                                    <StatusBadge
                                        v-if="row.is_stock_tracked && (row.qc_required !== undefined || row.qc_requirement_status)"
                                        :variant="qcRequirementBadgeVariant(row)"
                                        :label="`QC: ${getQcRequirementMeta(row).label}`"
                                        size="sm"
                                        :dot="false"
                                    />
                                </div>
                            </div>

                            <dl class="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-xs">
                                <div>
                                    <dt class="text-slate-500">Diterima baik</dt>
                                    <dd class="mt-0.5 font-medium text-slate-900 tabular-nums">
                                        {{ formatDetailQuantity(row.quantity_accepted, row.unit_code, row.unit_name) }}
                                    </dd>
                                </div>
                                <div>
                                    <dt class="text-slate-500">BC Ref. Supplier</dt>
                                    <dd class="mt-0.5 font-mono font-medium text-slate-700 break-all">
                                        {{ row.supplier_customs_document_number || '—' }}
                                    </dd>
                                </div>
                            </dl>

                            <div class="flex flex-wrap items-center justify-end gap-2">
                                <RouterLink
                                    :to="buildDetailLocation(row.goods_receipt_id)"
                                    class="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                >
                                    <Eye class="size-3.5" aria-hidden="true" />
                                    <span>Detail GR</span>
                                </RouterLink>
                                <template v-if="canAssign">
                                    <BaseButton
                                        v-if="row.can_edit_customs"
                                        :variant="row.customs_status === 'assigned' ? 'secondary' : 'primary'"
                                        size="sm"
                                        @click="openAssignModal(row)"
                                    >
                                        {{ row.customs_status === 'assigned' ? 'Koreksi BC' : 'Tetapkan BC' }}
                                    </BaseButton>
                                    <span v-else class="inline-flex items-center gap-1 text-xs text-slate-500">
                                        <Lock class="size-3.5" aria-hidden="true" /> Terkunci (sudah dilepas)
                                    </span>
                                </template>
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

            <AssignCustomsDocumentModal
                v-model:open="bcModalOpen"
                :company-id="companyId"
                :detail="selectedDetail"
                @saved="fetchQueue(currentPage)"
                @conflict-reload="handleConflictReload"
            />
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
