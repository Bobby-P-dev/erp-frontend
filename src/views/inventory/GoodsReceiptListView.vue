<script setup>
import { ref, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
import BaseTable from '../../components/ui/BaseTable.vue'
import TableDocumentCell from '../../components/ui/TableDocumentCell.vue'
import SearchInput from '../../components/ui/SearchInput.vue'
import Pagination from '../../components/ui/Pagination.vue'
import StatusBadge from '../../components/ui/StatusBadge.vue'
import KpiCard from '../../components/ui/KpiCard.vue'
import RecordGoodsReceiptModal from '../../components/inventory/RecordGoodsReceiptModal.vue'
import GoodsReceiptHandoverModal from '../../components/inventory/GoodsReceiptHandoverModal.vue'
import GoodsBulkHandoverModal from '../../components/inventory/GoodsBulkHandoverModal.vue'
import GoodsReceiptPreviewModal from '../../components/inventory/GoodsReceiptPreviewModal.vue'
import PoGoodsReceiptWorkspace from '../../components/inventory/PoGoodsReceiptWorkspace.vue'

import { useAuthStore } from '../../stores/auth.js'
import { useDataTable } from '../../composables/useDataTable.js'
import { useFormatter } from '../../composables/useFormatter.js'
import { getGoodsReceipts } from '../../services/inventoryServices.js'
import { canReadPoGoodsReceipt, canReadPoReceiptSummary } from '../../services/poGoodsReceiptServices.js'
import { summarizeGoodsReceiptPhysicalByUnit } from '../../utils/goodsReceiptDisplay.js'
import {
    AlertTriangle,
    Boxes,
    Package,
    PackageCheck,
    Plus,
    Eye,
    Truck,
    CheckCircle2,
    Clock,
    Check,
    RefreshCw
} from '@lucide/vue'

const authStore = useAuthStore()
const { formatDate, formatDateTime } = useFormatter()
const route = useRoute()
const router = useRouter()
const views = computed(() => [
    ...(canReadPoReceiptSummary(authStore) ? [{ id: 'pending-po', label: 'Menunggu Penerimaan PO' }] : []),
    ...(canReadPoGoodsReceipt(authStore) ? [{ id: 'po-history', label: 'Riwayat Penerimaan PO' }] : []),
    { id: 'direct-purchase', label: 'Direct Purchase dan BAST' },
])
const activeView = computed(() => views.value.find((view) => view.id === route.query.view)?.id ?? views.value[0].id)
const isDirectPurchase = computed(() => activeView.value === 'direct-purchase')

function selectView(view) {
    router.replace({ query: { ...route.query, view } })
}

// 1. Data Table Composable
const {
    items,
    isLoading,
    loadError,
    hasLoaded,
    searchQuery,
    filters,
    pagination,
    counts,
    fetchData,
    retry,
    handlePageChange
} = useDataTable(
    (search, page, perPage, activeFilters) => {
        return getGoodsReceipts(search, page, {
            ...activeFilters,
            per_page: perPage
        })
    },
    {
        initialFilters: {
            status: '',
            receipt_date: '',
            handover_status: ''
        },
        initialPerPage: 10,
        immediate: false,
        errorMessage: 'Gagal memuat daftar penerimaan barang.'
    }
)

// 2. Modals & Preview State
const showHandoverModal = ref(false)
const handoverTarget = ref(null)
const showRecordModal = ref(false)
const showBulkHandoverModal = ref(false)
const previewReceiptId = ref(null)
const previewTriggerEl = ref(null)

const activeCompanyId = computed(() =>
    (authStore.user?.employee ?? authStore.profile)?.company_id
    ?? (authStore.user?.employee ?? authStore.profile)?.company?.id
    ?? ''
)
const contextSignature = computed(() =>
    `${authStore.user?.id ?? 'anon'}:${activeCompanyId.value}:${authStore.user?.account_type ?? ''}`
)

const openHandoverDialog = (item) => {
    handoverTarget.value = item
    showHandoverModal.value = true
}

const openPreview = (id, event = null) => {
    previewTriggerEl.value = event?.currentTarget instanceof HTMLElement
        ? event.currentTarget
        : (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    previewReceiptId.value = id
}

const closePreview = () => {
    previewReceiptId.value = null
}

watch([contextSignature, isDirectPurchase], () => {
    previewReceiptId.value = null
    previewTriggerEl.value = null
    showHandoverModal.value = false
    handoverTarget.value = null
    showRecordModal.value = false
    showBulkHandoverModal.value = false
    if (isDirectPurchase.value) fetchData(1)
}, { immediate: true })

// 3. Metrics & Tabs
const kpiMetrics = computed(() => ({
    totalReceipts: counts.value.total || pagination.value.total || items.value.length,
    pendingPickup: counts.value.pending_pickup || 0,
    handedOver: counts.value.handed_over || 0,
}))

const handoverTabs = computed(() => [
    { id: '', label: 'Semua Penerimaan', count: counts.value.total ?? pagination.value.total },
    { id: 'pending_pickup', label: 'Sampai di Gudang (Belum Diambil)', count: counts.value.pending_pickup ?? 0, icon: Clock, color: 'amber' },
    { id: 'handed_over', label: 'Sudah Diambil Pemohon', count: counts.value.handed_over ?? 0, icon: CheckCircle2, color: 'emerald' }
])

const tableColumns = [
    { key: 'grn', label: 'No. GRN', minWidth: '210px' },
    { key: 'receipt_date', label: 'Tanggal terima', minWidth: '130px' },
    { key: 'delivery_note', label: 'Surat jalan / kurir', minWidth: '180px' },
    { key: 'reference', label: 'Dokumen acuan', minWidth: '190px' },
    { key: 'physical', label: 'Pemeriksaan fisik', align: 'right', minWidth: '165px' },
    { key: 'handover', label: 'Status pengambilan', minWidth: '190px' },
    { key: 'actions', label: 'Aksi', align: 'right', minWidth: '185px' },
]

const getItemPhysicalSummary = (item) => summarizeGoodsReceiptPhysicalByUnit(item?.items || [])
</script>

<template>
    <div class="inv-list flex min-w-0 flex-col gap-6">
        <BaseBreadcrumb />

        <!-- 1. Page Header (Aligned with PR/PO) -->
        <div class="flex flex-col justify-between gap-4 py-1 sm:flex-row sm:items-center">
            <div class="flex items-center gap-3">
                <div class="p-3 bg-blue-50 text-[#014BAA] rounded-xl shrink-0">
                    <Boxes class="w-5 h-5" aria-hidden="true" />
                </div>
                <div>
                    <h1 class="text-2xl font-semibold text-slate-900 tracking-tight">
                        Penerimaan Barang (Goods Receipts)
                    </h1>
                    <p class="text-sm text-slate-500 mt-1">
                        Catat kiriman PO dari supplier dan kelola penerimaan pembelian langsung.
                    </p>
                </div>
            </div>

            <div v-if="isDirectPurchase" class="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                    type="button"
                    @click="showBulkHandoverModal = true"
                    class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-sm font-medium transition-colors cursor-pointer"
                >
                    <PackageCheck class="w-4 h-4 text-emerald-700" aria-hidden="true" />
                    <span>Serah Terima Borongan (BAST)</span>
                </button>

                <button
                    type="button"
                    @click="showRecordModal = true"
                    class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#014BAA] hover:bg-[#013C89] text-white text-sm font-medium transition-colors cursor-pointer"
                >
                    <Plus class="w-4 h-4" aria-hidden="true" />
                    <span>Catat Penerimaan Barang Baru</span>
                </button>
            </div>
        </div>

        <div v-if="views.length > 1" class="flex flex-wrap gap-2" role="group" aria-label="Jenis penerimaan">
            <BaseButton
                v-for="view in views"
                :key="view.id"
                type="button"
                :variant="activeView === view.id ? 'primary' : 'secondary'"
                :aria-pressed="activeView === view.id"
                @click="selectView(view.id)"
            >
                {{ view.label }}
            </BaseButton>
        </div>

        <PoGoodsReceiptWorkspace v-if="!isDirectPurchase" :history="activeView === 'po-history'" />

        <template v-else>
        <!-- 2. KPI Metrics Bar (3 Cards aligned neatly in grid) -->
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <KpiCard
                title="Total Penerimaan Barang"
                :value="kpiMetrics.totalReceipts"
                unit="Dokumen"
                :icon="Package"
                variant="blue"
            />
            <KpiCard
                title="Sampai di Gudang (Belum Diambil)"
                :value="kpiMetrics.pendingPickup"
                unit="Dokumen"
                :icon="Clock"
                variant="amber"
                :clickable="true"
                @click="filters.handover_status = 'pending_pickup'"
            />
            <KpiCard
                title="Sudah Diambil Pemohon"
                :value="kpiMetrics.handedOver"
                unit="Selesai"
                :icon="CheckCircle2"
                variant="emerald"
                :clickable="true"
                @click="filters.handover_status = 'handed_over'"
            />
        </div>

        <!-- 3. Unified Table Container (Aligned with PR/PO) -->
        <section class="min-w-0 bg-white rounded-2xl border border-slate-200/80 flex flex-col overflow-hidden" aria-label="Daftar penerimaan barang">
            <!-- Status Tab Bar -->
            <div class="border-b border-slate-100 px-5 pt-2">
                <div class="flex items-center gap-x-5 overflow-x-auto" role="tablist" aria-label="Filter status pengambilan">
                    <button
                        v-for="tab in handoverTabs"
                        :key="tab.id"
                        type="button"
                        role="tab"
                        :aria-selected="filters.handover_status === tab.id"
                        class="shrink-0 border-b-2 py-3 text-sm transition-colors cursor-pointer whitespace-nowrap"
                        :class="filters.handover_status === tab.id
                            ? 'border-[#014BAA] font-medium text-[#014BAA]'
                            : 'border-transparent text-slate-500 hover:text-slate-800'"
                        @click="filters.handover_status = tab.id"
                    >
                        <span>{{ tab.label }}</span>
                        <span
                            v-if="tab.count !== undefined && tab.count !== null"
                            class="ml-1.5 inline-flex items-center rounded-full px-2 py-0.5 text-xs tabular-nums"
                            :class="filters.handover_status === tab.id
                                ? 'bg-blue-50 text-[#014BAA]'
                                : 'bg-slate-100 text-slate-500'"
                        >
                            {{ tab.count }}
                        </span>
                    </button>
                </div>
            </div>

            <!-- Search & Filter Toolbar -->
            <div class="p-5 border-b border-slate-100 bg-white flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div class="flex flex-col sm:flex-row sm:items-center gap-3 flex-1 min-w-0">
                    <div class="w-full sm:max-w-sm">
                        <SearchInput
                            v-model="searchQuery"
                            label="Cari penerimaan barang"
                            placeholder="Cari No. GRN, surat jalan, kurir, pemohon, atau PR…"
                            compact
                            clearable
                        />
                    </div>

                    <select
                        v-model="filters.status"
                        aria-label="Filter kondisi fisik"
                        class="w-full sm:w-48 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 focus:outline-none focus:border-[#014BAA] focus:ring-2 focus:ring-blue-500/20"
                    >
                        <option value="">Semua Kondisi Fisik</option>
                        <option value="completed">Diterima Lengkap</option>
                        <option value="partial">Diterima Sebagian</option>
                    </select>

                    <input
                        v-model="filters.receipt_date"
                        type="date"
                        aria-label="Filter tanggal terima"
                        class="w-full sm:w-44 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 focus:outline-none focus:border-[#014BAA] focus:ring-2 focus:ring-blue-500/20"
                    />
                </div>

                <div class="flex items-center gap-3 shrink-0 justify-between sm:justify-end">
                    <span class="text-xs text-slate-500 tabular-nums" aria-live="polite">
                        {{ pagination.total ?? items.length }} dokumen sesuai filter
                    </span>
                    <button
                        type="button"
                        @click="retry"
                        class="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg border border-slate-200 transition-colors cursor-pointer"
                        title="Segarkan Data"
                        aria-label="Segarkan data penerimaan barang"
                        :disabled="isLoading"
                    >
                        <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': isLoading }" />
                    </button>
                </div>
            </div>

            <!-- Info Callout for Pending Pickup Tab -->
            <div v-if="filters.handover_status === 'pending_pickup'" class="mx-5 mt-4 p-3.5 bg-amber-50 border border-amber-200/80 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div class="flex items-center gap-2.5 text-amber-900">
                    <Clock class="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
                    <span>Ada barang yang tersimpan di gudang menunggu serah terima ke pemohon. Anda dapat melakukan penyerahan borongan lintas PR sekaligus melalui menu BAST.</span>
                </div>
                <BaseButton
                    variant="secondary"
                    size="sm"
                    class="shrink-0 self-start sm:self-auto"
                    @click="showBulkHandoverModal = true"
                >
                    <PackageCheck class="w-3.5 h-3.5 text-amber-800" aria-hidden="true" />
                    <span>Buka Serah Terima Borongan</span>
                </BaseButton>
            </div>

            <p id="gr-table-hint" class="px-5 pt-3 text-xs text-slate-500 xl:hidden">
                Geser tabel untuk melihat seluruh kolom dan aksi.
            </p>

            <!-- 4. BaseTable -->
            <div class="inv-table min-w-0">
                <BaseTable
                    :columns="tableColumns"
                    min-width="1060px"
                    label="Daftar penerimaan barang"
                    :busy="isLoading"
                    aria-describedby="gr-table-hint"
                >
                    <template v-if="isLoading || (!hasLoaded && !loadError)">
                        <tr v-for="n in 5" :key="`gr-skeleton-${n}`" class="border-b border-slate-100 last:border-b-0">
                            <td><div class="erp-skeleton h-4 w-32 rounded" /><div class="erp-skeleton mt-2 h-3 w-24 rounded" /></td>
                            <td><div class="erp-skeleton h-4 w-24 rounded" /></td>
                            <td><div class="erp-skeleton h-4 w-28 rounded" /><div class="erp-skeleton mt-2 h-3 w-20 rounded" /></td>
                            <td><div class="erp-skeleton h-4 w-28 rounded" /><div class="erp-skeleton mt-2 h-3 w-24 rounded" /></td>
                            <td><div class="erp-skeleton ml-auto h-4 w-20 rounded" /></td>
                            <td><div class="erp-skeleton h-6 w-28 rounded-full" /></td>
                            <td><div class="ml-auto flex justify-end gap-1.5"><div class="erp-skeleton h-7 w-24 rounded-lg" /><div class="erp-skeleton h-7 w-7 rounded-lg" /></div></td>
                        </tr>
                    </template>

                    <tr v-else-if="loadError">
                        <td colspan="7" class="py-12! text-center">
                            <div class="flex flex-col items-center justify-center max-w-md mx-auto space-y-3">
                                <div class="p-3 bg-rose-50 rounded-xl border border-rose-200/80">
                                    <AlertTriangle class="w-5 h-5 text-rose-600" aria-hidden="true" />
                                </div>
                                <p role="alert" class="text-sm font-medium text-rose-800">{{ loadError }}</p>
                                <BaseButton variant="secondary" size="sm" @click="retry">
                                    Coba Lagi
                                </BaseButton>
                            </div>
                        </td>
                    </tr>

                    <tr v-else-if="hasLoaded && items.length === 0">
                        <td colspan="7" class="py-14! text-center">
                            <div class="flex flex-col items-center justify-center max-w-sm mx-auto text-slate-400 space-y-2.5">
                                <div class="p-3 bg-slate-100 rounded-xl border border-slate-200/80">
                                    <Boxes class="w-6 h-6 text-slate-400" aria-hidden="true" />
                                </div>
                                <p class="text-sm font-semibold text-slate-700">
                                    {{ searchQuery || filters.status || filters.receipt_date || filters.handover_status ? 'Tidak ada penerimaan barang yang cocok dengan filter' : 'Belum ada data penerimaan barang' }}
                                </p>
                                <p class="text-xs text-slate-500">
                                    Coba sesuaikan filter atau klik "Catat Penerimaan Barang Baru" untuk memulai.
                                </p>
                            </div>
                        </td>
                    </tr>

                    <template v-else>
                        <tr v-for="item in items" :key="item.id">
                            <!-- No GRN (Preview Read-Only) -->
                            <td>
                                <TableDocumentCell
                                    :number="item.grn_number"
                                    :description="item.received_by_user?.name ? `Petugas: ${item.received_by_user.name}` : 'Petugas belum tercatat'"
                                    @open="(e) => openPreview(item.id, e)"
                                />
                            </td>

                            <!-- Tanggal Terima -->
                            <td class="text-slate-600 whitespace-nowrap">
                                {{ formatDate(item.receipt_date) }}
                            </td>

                            <!-- No Surat Jalan / Resi -->
                            <td>
                                <p class="font-medium text-slate-800">{{ item.delivery_note_number || '—' }}</p>
                                <p v-if="item.shipping_carrier" class="mt-1 flex items-center gap-1 text-xs text-slate-500">
                                    <Truck class="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                                    <span class="truncate">{{ item.shipping_carrier }}</span>
                                </p>
                            </td>

                            <!-- Dokumen Acuan -->
                            <td>
                                <p v-if="item.direct_purchase" class="font-medium text-slate-800">
                                    {{ item.direct_purchase.dp_number }}
                                </p>
                                <p v-if="item.purchase_requisition" class="mt-0.5 text-xs font-medium text-[#014BAA]">
                                    PR: {{ item.purchase_requisition.pr_number }}
                                </p>
                                <p class="mt-0.5 text-xs text-slate-500 truncate max-w-[220px]">
                                    Pemohon: {{ item.purchase_requisition?.requester?.name || item.purchase_requisition?.requester_name || item.direct_purchase?.supplier?.name || '-' }}
                                </p>
                            </td>

                            <!-- Pemeriksaan Fisik (right-aligned tabular-nums dengan satuan per grup unit) -->
                            <td class="text-right whitespace-nowrap">
                                <template v-if="getItemPhysicalSummary(item).groups.length">
                                    <div v-for="(group, gIdx) in getItemPhysicalSummary(item).groups" :key="`${item.id}-u-${gIdx}`" :class="{ 'mt-1.5': gIdx > 0 }">
                                        <p class="font-medium tabular-nums text-emerald-700">
                                            {{ group.acceptedFormatted }} Baik
                                        </p>
                                        <p
                                            v-if="group.hasRejected"
                                            class="mt-0.5 text-xs font-medium tabular-nums text-rose-700"
                                        >
                                            {{ group.rejectedFormatted }} Ditolak
                                        </p>
                                    </div>
                                </template>
                                <span v-else class="text-xs text-slate-400">—</span>
                            </td>

                            <!-- Status Penyerahan ke Pemohon (Handover) -->
                            <td>
                                <div class="flex flex-col items-start gap-1">
                                    <StatusBadge
                                        :status="item.handover_status === 'handed_over' ? 'handed_over' : 'pending_pickup'"
                                        size="sm"
                                        :dot="false"
                                    />
                                    <p v-if="item.handover_status === 'handed_over'" class="text-xs text-slate-500">
                                        Diambil: <span class="font-medium text-slate-700">{{ item.received_by_requester_user?.name || 'Pemohon' }}</span>
                                        <span v-if="item.handed_over_at" class="block text-slate-400">
                                            {{ formatDateTime(item.handed_over_at) }}
                                        </span>
                                    </p>
                                    <p v-else class="text-xs text-amber-800">
                                        Menunggu: <span class="font-medium">{{ item.purchase_requisition?.requester?.name || item.purchase_requisition?.requester_name || '-' }}</span>
                                    </p>
                                </div>
                            </td>

                            <!-- Aksi -->
                            <td>
                                <div class="flex items-center justify-end gap-1.5 whitespace-nowrap">
                                    <button
                                        v-if="item.handover_status !== 'handed_over'"
                                        type="button"
                                        @click="openHandoverDialog(item)"
                                        :aria-label="`Serahkan barang ${item.grn_number}`"
                                        class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#014BAA] hover:bg-[#013C89] text-white text-xs font-medium transition-colors cursor-pointer"
                                    >
                                        <Check class="w-3.5 h-3.5" aria-hidden="true" />
                                        <span>Serahkan Barang</span>
                                    </button>

                                    <button
                                        type="button"
                                        @click="openPreview(item.id, $event)"
                                        :aria-label="`Lihat ringkasan ${item.grn_number}`"
                                        title="Lihat Ringkasan GRN"
                                        class="p-2 text-slate-600 hover:text-[#014BAA] hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
                                    >
                                        <Eye class="w-4 h-4" aria-hidden="true" />
                                    </button>
                                </div>
                            </td>
                        </tr>
                    </template>
                </BaseTable>
            </div>

            <!-- Pagination -->
            <div v-if="!isLoading && !loadError && pagination.total > 0" class="border-t border-slate-200/80 bg-slate-50/40">
                <Pagination
                    :pagination="pagination"
                    @change-page="handlePageChange"
                />
            </div>
        </section>

        <!-- Preview Read-Only GRN -->
        <GoodsReceiptPreviewModal
            v-if="previewReceiptId"
            :receipt-id="previewReceiptId"
            :return-focus-to="previewTriggerEl"
            @close="closePreview"
        />

        <!-- 5. Modal Catat Penerimaan Baru -->
        <RecordGoodsReceiptModal
            v-model="showRecordModal"
            @saved="fetchData(1)"
        />

        <!-- 6. Modal Serah Terima Barang (Handover Modal) Component -->
        <GoodsReceiptHandoverModal
            v-model="showHandoverModal"
            :target="handoverTarget"
            @saved="fetchData(pagination.current_page)"
        />

        <!-- 7. Modal Serah Terima Borongan (Bulk Handover / BAST) -->
        <GoodsBulkHandoverModal
            v-model="showBulkHandoverModal"
            @saved="fetchData(pagination.current_page)"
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
