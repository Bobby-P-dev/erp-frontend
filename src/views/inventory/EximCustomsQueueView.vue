<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import { RouterLink } from 'vue-router'
import {
    FileCheck2,
    Search,
    RefreshCw,
    Loader2,
    AlertTriangle,
    Lock,
    Eye,
    Pencil,
    Building2,
    CheckCircle2,
    Clock,
} from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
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
import { formatDate } from '../../composables/useFormatter.js'

const authStore = useAuthStore()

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

const companies = ref([])
const companyId = ref('')
const statusFilter = ref('pending') // pending | assigned | all
const searchQuery = ref('')
const currentPage = ref(1)
const perPage = ref(15)

const rows = ref([])
const meta = ref({ current_page: 1, last_page: 1, total: 0, per_page: 15 })
const loading = ref(false)
const loadError = ref('')

const bcModalOpen = ref(false)
const selectedDetail = ref(null)

let queueRequestToken = 0
let searchDebounceTimer = null

const statusTabs = [
    { id: 'pending', label: 'Menunggu BC (Pending)' },
    { id: 'assigned', label: 'Sudah Ditetapkan (Assigned)' },
    { id: 'all', label: 'Semua' },
]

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
    fetchQueue(1)
}

function handlePageChange(nextPage) {
    currentPage.value = nextPage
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
    clearTimeout(searchDebounceTimer)
    searchDebounceTimer = setTimeout(() => {
        currentPage.value = 1
        fetchQueue(1)
    }, 250)
})

watch(companyId, () => {
    bcModalOpen.value = false
    selectedDetail.value = null
    currentPage.value = 1
    fetchQueue(1)
})

watch(
    () => authStore.user?.id,
    async () => {
        queueRequestToken++
        bcModalOpen.value = false
        selectedDetail.value = null
        rows.value = []
        if (canAccess.value) {
            await initCompanies()
            if (companyId.value) fetchQueue(1)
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
            <h1 class="text-base font-extrabold text-rose-900">Akses Antrean BC Exim Ditolak</h1>
            <p class="text-sm text-rose-700">Halaman ini hanya tersedia untuk pegawai internal dengan izin Exim atau Gudang yang sesuai.</p>
        </div>

        <template v-else>
            <!-- Header -->
            <section class="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                <div class="flex items-start gap-3">
                    <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#014BAA] border border-blue-100">
                        <FileCheck2 class="size-5" />
                    </span>
                    <div>
                        <h1 class="text-xl font-extrabold text-slate-900">Antrean & Penetapan Nomor BC Exim</h1>
                        <p class="mt-0.5 text-xs text-slate-500">
                            Tetapkan nomor BC per rincian material atau lot pada GR PO aktif (boleh sebelum atau sesudah inspeksi QC). Penetapan BC tidak menambah ketersediaan stok produksi; buka Detail GR untuk melihat posisi tahap QC lengkap.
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

            <!-- Filter Tabs & Search -->
            <section class="rounded-2xl border border-slate-200 bg-white shadow-2xs overflow-hidden">
                <div class="flex flex-col gap-3 border-b border-slate-200 bg-slate-50/80 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div class="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter status BC">
                        <button
                            v-for="tab in statusTabs"
                            :key="tab.id"
                            type="button"
                            role="tab"
                            :aria-selected="statusFilter === tab.id"
                            class="rounded-xl px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer"
                            :class="statusFilter === tab.id
                                ? 'bg-[#014BAA] text-white shadow-2xs'
                                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'"
                            @click="selectStatus(tab.id)"
                        >
                            {{ tab.label }}
                        </button>
                    </div>

                    <div class="relative w-full sm:w-72">
                        <Search class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                        <input
                            v-model="searchQuery"
                            type="search"
                            placeholder="Cari PO, kiriman, GRN, material, lot, BC…"
                            class="w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 focus:border-[#014BAA] focus:outline-none"
                        />
                    </div>
                </div>

                <div v-if="loading" role="status" class="flex items-center justify-center gap-2 p-12 text-sm text-slate-500">
                    <Loader2 class="size-5 animate-spin text-[#014BAA]" />
                    <span>Memuat antrean BC Exim…</span>
                </div>

                <div v-else-if="loadError" role="alert" class="p-6 text-sm text-rose-800 bg-rose-50 flex items-center gap-2">
                    <AlertTriangle class="size-4 text-rose-600 shrink-0" />
                    <span>{{ loadError }}</span>
                </div>

                <div v-else-if="rows.length === 0" class="p-10 text-center text-sm text-slate-500">
                    Tidak ada rincian penerimaan PO yang sesuai dengan filter saat ini.
                </div>

                <template v-else>
                    <!-- Desktop Table -->
                    <div class="hidden overflow-x-auto lg:block">
                        <table class="w-full text-left text-xs">
                            <thead class="border-b border-slate-200 bg-slate-50/70 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                                <tr>
                                    <th class="px-4 py-3">Dokumen (PO / Kiriman / GR)</th>
                                    <th class="px-4 py-3">Material & Lot</th>
                                    <th class="px-4 py-3 text-right">Diterima Baik</th>
                                    <th class="px-4 py-3">BC Referensi Supplier</th>
                                    <th class="px-4 py-3">BC Exim</th>
                                    <th class="px-4 py-3 text-right">Aksi</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-100">
                                <tr v-for="row in rows" :key="row.id" class="hover:bg-slate-50/70">
                                    <td class="px-4 py-3.5 align-top space-y-0.5">
                                        <p class="font-mono font-bold text-slate-900">{{ row.grn_number }}</p>
                                        <p class="text-[11px] text-slate-600">
                                            PO <span class="font-mono font-semibold">{{ row.po_number }}</span>
                                            · Kiriman <span class="font-mono">{{ row.shipment_number }}</span>
                                        </p>
                                        <p class="text-[11px] text-slate-400">{{ formatDate(row.receipt_date) }}</p>
                                    </td>
                                    <td class="px-4 py-3.5 align-top space-y-1">
                                        <p class="font-semibold text-slate-900">{{ row.item_description }}</p>
                                        <div class="flex flex-wrap items-center gap-1.5">
                                            <span v-if="row.lot_number" class="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                                                Lot {{ row.lot_number }}
                                            </span>
                                            <span v-if="!row.is_stock_tracked" class="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                                Non-Stok
                                            </span>
                                            <span
                                                v-else-if="row.qc_required !== undefined || row.qc_requirement_status"
                                                class="rounded border px-1.5 py-0.5 text-[10px] font-semibold"
                                                :class="row.qc_required === true
                                                    ? 'border-blue-200 bg-blue-50 text-[#014BAA]'
                                                    : row.qc_required === null
                                                        ? 'border-amber-200 bg-amber-50 text-amber-800'
                                                        : 'border-slate-200 bg-slate-100 text-slate-600'"
                                            >
                                                QC: {{ getQcRequirementMeta(row).label }}
                                            </span>
                                        </div>
                                    </td>
                                    <td class="px-4 py-3.5 align-top text-right tabular-nums">
                                        <p class="font-bold text-slate-900">{{ formatDetailQuantity(row.quantity_accepted, row.unit_code, row.unit_name) }}</p>
                                        <p v-if="row.is_stock_tracked" class="text-[11px] text-slate-500">
                                            Tertahan: {{ formatDetailQuantity(row.quantity_held, row.unit_code, row.unit_name) }}
                                        </p>
                                    </td>
                                    <td class="px-4 py-3.5 align-top">
                                        <span
                                            v-if="row.supplier_customs_document_number"
                                            class="inline-flex rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700"
                                        >
                                            {{ row.supplier_customs_document_number }}
                                        </span>
                                        <span v-else class="text-slate-400">—</span>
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
                                        <div class="flex items-center justify-end gap-2">
                                            <RouterLink
                                                :to="{ name: 'user.inventory.po-goods-receipts.detail', params: { companyId, receiptId: row.goods_receipt_id } }"
                                                class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                                            >
                                                <Eye class="size-3.5" />
                                                GR
                                            </RouterLink>
                                            <template v-if="canAssign">
                                                <BaseButton
                                                    v-if="row.can_edit_customs"
                                                    :variant="row.customs_status === 'assigned' ? 'secondary' : 'primary'"
                                                    size="sm"
                                                    @click="openAssignModal(row)"
                                                >
                                                    <Pencil class="size-3.5" />
                                                    <span>{{ row.customs_status === 'assigned' ? 'Koreksi BC' : 'Tetapkan BC' }}</span>
                                                </BaseButton>
                                                <span
                                                    v-else
                                                    class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-500"
                                                >
                                                    <Lock class="size-3" />
                                                    Terkunci
                                                </span>
                                            </template>
                                        </div>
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
                                    <p class="text-[11px] text-slate-500">
                                        PO {{ row.po_number }} · {{ row.shipment_number }}
                                    </p>
                                </div>
                                <span
                                    class="shrink-0 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                                    :class="row.customs_status === 'assigned'
                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                        : 'border-amber-200 bg-amber-50 text-amber-800'"
                                >
                                    {{ row.customs_document_number || getCustomsStatusMeta(row.customs_status).label }}
                                </span>
                            </div>

                            <div>
                                <p class="font-semibold text-slate-900">{{ row.item_description }}</p>
                                <p v-if="row.lot_number" class="font-mono text-[11px] text-slate-600">Lot {{ row.lot_number }}</p>
                            </div>

                            <dl class="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2.5">
                                <div>
                                    <dt class="text-slate-500">Diterima baik</dt>
                                    <dd class="font-bold text-slate-900 tabular-nums">{{ formatDetailQuantity(row.quantity_accepted, row.unit_code, row.unit_name) }}</dd>
                                </div>
                                <div>
                                    <dt class="text-slate-500">BC Ref. Supplier</dt>
                                    <dd class="font-mono font-semibold text-slate-700 break-all">{{ row.supplier_customs_document_number || '—' }}</dd>
                                </div>
                            </dl>

                            <div class="flex flex-wrap items-center justify-end gap-2">
                                <RouterLink
                                    :to="{ name: 'user.inventory.po-goods-receipts.detail', params: { companyId, receiptId: row.goods_receipt_id } }"
                                    class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
                                >
                                    <Eye class="size-3.5" />
                                    Detail GR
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
                                    <span v-else class="inline-flex items-center gap-1 text-[11px] text-slate-500">
                                        <Lock class="size-3" /> Terkunci (sudah dilepas)
                                    </span>
                                </template>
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
