<script setup>
import { ref, computed, watch, onMounted, nextTick } from 'vue'
import { RouterLink } from 'vue-router'
import { Plus, Eye, Pencil, RefreshCw, AlertCircle, Lock, ClipboardList, CheckCircle2 } from '@lucide/vue'
import BaseTable from '../../ui/BaseTable.vue'
import TableDocumentCell from '../../ui/TableDocumentCell.vue'
import StatusBadge from '../../ui/StatusBadge.vue'
import Pagination from '../../ui/Pagination.vue'
import BaseButton from '../../ui/BaseButton.vue'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../ui/dialog'
import { useAuthStore } from '../../../stores/auth.js'
import { useFormatter } from '../../../composables/useFormatter.js'
import {
    STOCK_PERMISSIONS,
    hasStockPermission,
    listStockOpeningBalances,
    getStockOpeningBalance,
    postStockOpeningBalance,
    extractApiError,
} from '../../../services/stockInventoryServices.js'
import {
    formatStockQuantity,
    formatEntityLabel,
    formatLocationType,
} from '../../../utils/stockQuantity.js'
import { showSuccess } from '../../../utils/swal.js'

const props = defineProps({
    companyId: { type: [Number, String], required: true },
    warehouses: { type: Array, default: () => [] },
    refreshKey: { type: Number, default: 0 },
})

const emit = defineEmits(['mutated'])

const authStore = useAuthStore()
const { formatDate, formatDateTime } = useFormatter()

const canRead = computed(() => hasStockPermission(authStore, STOCK_PERMISSIONS.openingBalanceRead))
const canManage = computed(() => hasStockPermission(authStore, STOCK_PERMISSIONS.openingBalanceManage))
const canPost = computed(() => hasStockPermission(authStore, STOCK_PERMISSIONS.openingBalancePost))

const columns = [
    { key: 'reference', label: 'Referensi & Gudang', minWidth: '230px' },
    { key: 'cutover_date', label: 'Tanggal Cutover', minWidth: '140px' },
    { key: 'status', label: 'Status & Versi', minWidth: '150px' },
    { key: 'posting', label: 'Posting Ledger', minWidth: '170px' },
    { key: 'actions', label: 'Aksi', minWidth: '210px', align: 'right', class: 'text-right' },
]

const selectedStatus = ref('')
const rows = ref([])
const pagination = ref({ current_page: 1, last_page: 1, per_page: 25, total: 0, from: 0, to: 0 })
const loading = ref(false)
const errorState = ref({ status: null, message: '' })

// Review & Post Dialog
const reviewOpen = ref(false)
const reviewLoading = ref(false)
const reviewError = ref('')
const reviewDoc = ref(null)
const reviewedVersion = ref(null)
const posting = ref(false)
const postError = ref('')
const postConflictNotice = ref('')
const reviewCloseBtn = ref(null)

let listRequest = 0
let reviewRequest = 0

const warehouseMap = computed(() => {
    const map = new Map()
    for (const wh of props.warehouses || []) {
        map.set(wh.id, wh)
    }
    return map
})

function warehouseLabel(warehouseId) {
    const wh = warehouseMap.value.get(warehouseId)
    return wh ? `${wh.code} — ${wh.name}` : `Gudang #${warehouseId}`
}

async function fetchList(page = 1) {
    const req = ++listRequest
    if (!props.companyId || !canRead.value) {
        rows.value = []
        return
    }

    loading.value = true
    errorState.value = { status: null, message: '' }

    try {
        const response = await listStockOpeningBalances(props.companyId, {
            status: selectedStatus.value || undefined,
            page,
        })
        if (req !== listRequest) return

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
        if (req !== listRequest) return
        const parsed = extractApiError(error, 'Gagal memuat daftar saldo awal.')
        errorState.value = { status: parsed.status, message: parsed.message }
        rows.value = []
    } finally {
        if (req === listRequest) loading.value = false
    }
}

async function openReviewDialog(openingBalanceId, preserveConflictMessage = '') {
    const req = ++reviewRequest
    reviewOpen.value = true
    reviewLoading.value = true
    reviewError.value = ''
    postError.value = ''
    postConflictNotice.value = preserveConflictMessage
    reviewDoc.value = null
    reviewedVersion.value = null

    try {
        const detail = await getStockOpeningBalance(props.companyId, openingBalanceId)
        if (req !== reviewRequest) return
        reviewDoc.value = detail
        reviewedVersion.value = detail.version
    } catch (error) {
        if (req !== reviewRequest) return
        reviewError.value = extractApiError(error, 'Gagal memuat detail saldo awal.').message
    } finally {
        if (req === reviewRequest) reviewLoading.value = false
    }
}

async function handleConfirmPost() {
    if (posting.value || !reviewDoc.value || reviewDoc.value.status !== 'draft') return

    posting.value = true
    postError.value = ''
    postConflictNotice.value = ''

    try {
        const posted = await postStockOpeningBalance(props.companyId, reviewDoc.value.id, reviewedVersion.value)
        reviewDoc.value = posted
        reviewedVersion.value = posted.version
        posting.value = false
        showSuccess('Saldo Awal Diposting', `Dokumen ${posted.reference} terposting ke Ledger #${posted.stock_posting_id}.`)
        await nextTick()
        reviewCloseBtn.value?.querySelector?.('button')?.focus()
        await fetchList(pagination.value.current_page)
        emit('mutated')
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal memposting saldo awal.')
        if (parsed.status === 409) {
            await openReviewDialog(
                reviewDoc.value.id,
                `${parsed.message} Detail terbaru telah dimuat ulang; tinjau ulang sebelum mengonfirmasi posting.`,
            )
            await fetchList(pagination.value.current_page)
        } else {
            postError.value = parsed.message
        }
    } finally {
        posting.value = false
    }
}

watch(() => props.companyId, () => {
    fetchList(1)
})

watch(() => props.refreshKey, () => {
    fetchList(pagination.value.current_page)
})

watch(selectedStatus, () => {
    fetchList(1)
})

onMounted(() => {
    if (props.companyId && canRead.value) {
        fetchList(1)
    }
})
</script>

<template>
    <div class="flex min-w-0 flex-col">
        <!-- Toolbar -->
        <div class="p-5 border-b border-slate-100 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Filter status saldo awal">
                <button
                    v-for="tab in [
                        { id: '', label: 'Semua Status' },
                        { id: 'draft', label: 'Draft' },
                        { id: 'posted', label: 'Posted' },
                    ]"
                    :key="tab.id"
                    type="button"
                    @click="selectedStatus = tab.id"
                    :disabled="!canRead"
                    class="px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-50"
                    :class="selectedStatus === tab.id
                        ? 'bg-[#014BAA] text-white border-[#014BAA]'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-800'"
                >
                    {{ tab.label }}
                </button>
            </div>

            <div class="flex items-center justify-between sm:justify-end gap-2.5">
                <span v-if="canRead" class="text-xs text-slate-500 tabular-nums whitespace-nowrap" aria-live="polite">
                    {{ pagination.total }} dokumen
                </span>
                <button
                    v-if="canRead"
                    type="button"
                    @click="fetchList(pagination.current_page)"
                    :disabled="loading"
                    class="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
                    title="Muat ulang saldo awal"
                    aria-label="Muat ulang saldo awal"
                >
                    <RefreshCw class="w-4 h-4" :class="{ 'animate-spin': loading }" />
                </button>
                <RouterLink
                    v-if="canManage"
                    :to="{ name: 'user.inventory.stock.opening-balances.create', query: { company_id: companyId } }"
                    class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#014BAA] hover:bg-[#013C89] text-white text-xs sm:text-sm font-medium transition-colors"
                >
                    <Plus class="w-4 h-4" />
                    <span>Buat Saldo Awal</span>
                </RouterLink>
            </div>
        </div>

        <!-- Forbidden State -->
        <div v-if="!canRead || errorState.status === 403" class="p-8 text-center space-y-2">
            <div class="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200/80 flex items-center justify-center mx-auto">
                <Lock class="w-5 h-5 text-amber-700" />
            </div>
            <p class="text-sm font-medium text-amber-900">Izin Baca Saldo Awal Diperlukan</p>
            <p class="text-xs text-amber-800 max-w-md mx-auto">
                {{ errorState.message || 'Akun Anda tidak memiliki izin stock-opening-balances.read untuk melihat daftar dokumen saldo awal.' }}
            </p>
        </div>

        <div v-else-if="errorState.message" class="m-5 bg-rose-50 border border-rose-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
            <div class="flex items-center gap-3 text-rose-800 text-sm">
                <AlertCircle class="w-4 h-4 shrink-0 text-rose-600" />
                <span>{{ errorState.message }}</span>
            </div>
            <BaseButton variant="secondary" size="sm" @click="fetchList(pagination.current_page)">Coba Lagi</BaseButton>
        </div>

        <!-- Table -->
        <template v-else>
            <BaseTable :columns="columns" min-width="880px" label="Daftar dokumen saldo awal" :busy="loading">
                <!-- Loading Skeleton -->
                <template v-if="loading">
                    <tr v-for="n in 5" :key="n" class="animate-pulse">
                        <td>
                            <div class="h-4 w-36 rounded bg-slate-200" />
                            <div class="mt-2 h-3 w-44 rounded bg-slate-100" />
                        </td>
                        <td><div class="h-4 w-24 rounded bg-slate-200" /></td>
                        <td><div class="h-5 w-24 rounded-full bg-slate-200" /></td>
                        <td>
                            <div class="h-4 w-28 rounded bg-slate-200" />
                            <div class="mt-2 h-3 w-24 rounded bg-slate-100" />
                        </td>
                        <td class="text-right"><div class="ml-auto h-7 w-28 rounded-lg bg-slate-200" /></td>
                    </tr>
                </template>

                <!-- Empty State -->
                <tr v-else-if="rows.length === 0">
                    <td colspan="5" class="py-14 text-center">
                        <div class="flex flex-col items-center justify-center max-w-sm mx-auto">
                            <div class="w-12 h-12 rounded-2xl bg-slate-50 border border-slate-200/80 flex items-center justify-center mb-3">
                                <ClipboardList class="w-6 h-6 text-slate-400" />
                            </div>
                            <h3 class="text-sm font-medium text-slate-900">Belum ada dokumen saldo awal</h3>
                            <p class="text-xs text-slate-500 mt-1">
                                Catat hasil hitung fisik sebagai draft lalu tinjau sebelum memposting ke ledger.
                            </p>
                        </div>
                    </td>
                </tr>

                <!-- Rows -->
                <tr v-else v-for="row in rows" :key="row.id">
                    <td>
                        <TableDocumentCell
                            :number="row.reference"
                            :description="warehouseLabel(row.warehouse_id)"
                            @open="openReviewDialog(row.id)"
                        />
                    </td>

                    <td class="text-sm text-slate-700 tabular-nums whitespace-nowrap">
                        {{ formatDate(row.cutover_date) }}
                    </td>

                    <td class="whitespace-nowrap">
                        <StatusBadge
                            :variant="row.status === 'posted' ? 'emerald' : 'amber'"
                            :label="`${row.status === 'posted' ? 'Posted' : 'Draft'} · v${row.version}`"
                            size="sm"
                            :dot="false"
                        />
                    </td>

                    <td>
                        <template v-if="row.stock_posting_id">
                            <div class="text-sm font-medium text-slate-900 tabular-nums">Posting #{{ row.stock_posting_id }}</div>
                            <div class="text-xs text-slate-500 mt-0.5 tabular-nums">{{ formatDateTime(row.posted_at) }}</div>
                        </template>
                        <span v-else class="text-xs text-slate-400">Belum diposting</span>
                    </td>

                    <td class="text-right whitespace-nowrap">
                        <div class="inline-flex items-center justify-end gap-2">
                            <RouterLink
                                v-if="row.status === 'draft' && canManage"
                                :to="{ name: 'user.inventory.stock.opening-balances.edit', params: { id: row.id }, query: { company_id: companyId } }"
                                class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 transition-colors"
                            >
                                <Pencil class="w-3.5 h-3.5" />
                                <span>Ubah</span>
                            </RouterLink>

                            <button
                                type="button"
                                @click="openReviewDialog(row.id)"
                                class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                                :class="row.status === 'draft' && canPost
                                    ? 'bg-[#014BAA] hover:bg-[#013C89] text-white'
                                    : 'bg-white text-slate-700 hover:text-[#014BAA] hover:bg-blue-50/70 border border-slate-200'"
                            >
                                <Eye class="w-3.5 h-3.5" />
                                <span>{{ row.status === 'draft' && canPost ? 'Tinjau & Posting' : 'Lihat Detail' }}</span>
                            </button>
                        </div>
                    </td>
                </tr>
            </BaseTable>

            <div class="flex items-center justify-end border-t border-slate-100 bg-slate-50/40 px-5 py-2 text-[11px] text-slate-500 lg:hidden">
                Geser tabel ke samping untuk melihat seluruh kolom
            </div>

            <Pagination :pagination="pagination" @change-page="fetchList" />
        </template>

        <!-- Review & Post Dialog -->
        <Dialog :open="reviewOpen" @update:open="(val) => { if (!posting) reviewOpen = val }">
            <DialogContent class="sm:max-w-3xl max-h-[85vh] overflow-y-auto p-6 bg-white">
                <div class="space-y-4">
                    <div class="pr-8">
                        <DialogTitle class="text-lg font-semibold text-slate-900">
                            {{ reviewDoc?.status === 'draft' ? 'Tinjau & Posting Saldo Awal' : 'Detail Saldo Awal Terposting' }}
                        </DialogTitle>
                        <DialogDescription class="text-xs text-slate-500 mt-0.5">
                            Periksa seluruh rincian hitung fisik sebelum mengonfirmasi posting ke ledger stok.
                        </DialogDescription>
                    </div>

                    <div v-if="reviewLoading" class="py-10 text-center text-sm text-slate-500">
                        <RefreshCw class="w-5 h-5 animate-spin text-[#014BAA] mx-auto mb-2" />
                        <span>Memuat detail dokumen...</span>
                    </div>

                    <div v-else-if="reviewError" class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
                        {{ reviewError }}
                    </div>

                    <div v-else-if="reviewDoc" class="space-y-4">
                        <div v-if="postConflictNotice" class="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 flex items-start gap-2">
                            <AlertCircle class="w-4 h-4 shrink-0 text-amber-700 mt-0.5" />
                            <span>{{ postConflictNotice }}</span>
                        </div>

                        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                            <div>
                                <div class="text-slate-500 font-medium">Referensi</div>
                                <div class="font-semibold text-slate-900 mt-0.5">{{ reviewDoc.reference }}</div>
                            </div>
                            <div>
                                <div class="text-slate-500 font-medium">Gudang</div>
                                <div class="font-semibold text-slate-900 mt-0.5">{{ warehouseLabel(reviewDoc.warehouse_id) }}</div>
                            </div>
                            <div>
                                <div class="text-slate-500 font-medium">Tanggal Cutover</div>
                                <div class="font-semibold text-slate-900 mt-0.5 tabular-nums">{{ formatDate(reviewDoc.cutover_date) }}</div>
                            </div>
                            <div>
                                <div class="text-slate-500 font-medium">Status & Versi</div>
                                <div class="font-semibold text-slate-900 mt-0.5">
                                    {{ reviewDoc.status === 'posted' ? 'Posted' : 'Draft' }} (v{{ reviewDoc.version }})
                                </div>
                            </div>
                        </div>

                        <div v-if="reviewDoc.status === 'posted'" class="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900 flex items-center gap-2">
                            <CheckCircle2 class="w-4 h-4 shrink-0 text-emerald-600" />
                            <span>
                                Terposting pada Ledger <strong>#{{ reviewDoc.stock_posting_id }}</strong>
                                oleh User #{{ reviewDoc.posted_by ?? '-' }} ({{ formatDateTime(reviewDoc.posted_at) }}). Dokumen bersifat baca saja.
                            </span>
                        </div>

                        <div class="overflow-x-auto rounded-xl border border-slate-200">
                            <table class="w-full text-left text-xs border-collapse">
                                <thead>
                                    <tr class="bg-slate-50 border-b border-slate-200 text-slate-600">
                                        <th class="px-4 py-3 font-medium">Barang</th>
                                        <th class="px-4 py-3 font-medium">Lokasi</th>
                                        <th class="px-4 py-3 text-right font-medium">Kuantitas Hitung Fisik</th>
                                    </tr>
                                </thead>
                                <tbody class="divide-y divide-slate-100">
                                    <tr v-for="line in reviewDoc.lines || []" :key="line.id">
                                        <td class="px-4 py-3 font-medium text-slate-900">
                                            {{ formatEntityLabel(line.item || { id: line.item_id }, 'Barang') }}
                                        </td>
                                        <td class="px-4 py-3 text-slate-700">
                                            <div>{{ formatEntityLabel(line.location || { id: line.warehouse_location_id }, 'Lokasi') }}</div>
                                            <div v-if="line.location?.type" class="text-[11px] text-slate-500">
                                                {{ formatLocationType(line.location.type) }}
                                            </div>
                                        </td>
                                        <td class="px-4 py-3 text-right font-medium tabular-nums text-slate-900 whitespace-nowrap">
                                            {{ formatStockQuantity(line.quantity, line.unit?.code || '') }}
                                        </td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>

                        <div v-if="postError" class="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 flex items-start gap-2">
                            <AlertCircle class="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
                            <span>{{ postError }}</span>
                        </div>

                        <div class="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                            <span ref="reviewCloseBtn">
                                <BaseButton variant="secondary" size="sm" @click="reviewOpen = false" :disabled="posting">
                                    Tutup
                                </BaseButton>
                            </span>
                            <BaseButton
                                v-if="reviewDoc.status === 'draft' && canPost"
                                variant="primary"
                                size="sm"
                                @click="handleConfirmPost"
                                :disabled="posting"
                            >
                                <CheckCircle2 class="w-4 h-4" />
                                <span>{{ posting ? 'Memposting...' : `Posting Saldo Awal (v${reviewedVersion})` }}</span>
                            </BaseButton>
                        </div>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    </div>
</template>
