<script setup>
import { computed, ref, watch } from 'vue'
import { AlertCircle, AlertTriangle, Eye, History, Loader2, RefreshCw, RotateCcw } from '@lucide/vue'
import { useAuthStore } from '../../stores/auth.js'
import { useFormatter } from '../../composables/useFormatter.js'
import {
    canReverseSupplierReturn,
    listGoodsReceiptSupplierReturns,
} from '../../services/poGoodsReceiptServices.js'
import {
    canAccessStockWorkspace,
    extractApiError,
} from '../../services/stockInventoryServices.js'
import { formatStockQuantity } from '../../utils/stockQuantity.js'
import BaseButton from '../ui/BaseButton.vue'
import BaseTable from '../ui/BaseTable.vue'
import Pagination from '../ui/Pagination.vue'
import StatusBadge from '../ui/StatusBadge.vue'

const props = defineProps({
    companyId: { type: Number, required: true },
    receiptId: { type: Number, required: true },
    receipt: { type: Object, default: null },
    reversalRecoveries: { type: Object, default: () => ({}) },
    refreshTrigger: { type: Number, default: 0 },
})

const emit = defineEmits(['preview', 'reverse', 'history-loaded'])

const authStore = useAuthStore()
const { formatDateTime } = useFormatter()

const canReverse = computed(() => canReverseSupplierReturn(authStore))
const canAccessStock = computed(() => canAccessStockWorkspace(authStore))

const columns = [
    { key: 'doc', label: 'No. Retur & Status', minWidth: '170px' },
    { key: 'items', label: 'Lot & Kuantitas Retur', minWidth: '215px' },
    { key: 'reason', label: 'Alasan & Referensi', minWidth: '200px' },
    { key: 'audit', label: 'Petugas & Ledger Stok', minWidth: '190px' },
    { key: 'actions', label: 'Aksi', align: 'right', minWidth: '175px' },
]

const rows = ref([])
const pagination = ref({
    current_page: 1,
    last_page: 1,
    per_page: 10,
    total: 0,
    from: 0,
    to: 0,
})
const perPage = ref(10)
const loading = ref(false)
const errorState = ref({ status: null, message: '' })

let reqToken = 0

async function fetchHistory(page = 1) {
    const token = ++reqToken
    errorState.value = { status: null, message: '' }
    if (!props.companyId || !props.receiptId) {
        rows.value = []
        emit('history-loaded', [])
        return
    }

    loading.value = true
    try {
        const res = await listGoodsReceiptSupplierReturns(props.companyId, props.receiptId, {
            view: 'history',
            per_page: perPage.value,
            page,
        })
        if (token !== reqToken) return

        const list = Array.isArray(res?.data) ? res.data : []
        rows.value = list
        const meta = res?.meta || {}
        pagination.value = {
            current_page: meta.current_page ?? page,
            last_page: meta.last_page ?? 1,
            per_page: meta.per_page ?? perPage.value,
            total: meta.total ?? list.length,
            from: meta.from ?? 0,
            to: meta.to ?? 0,
        }
        emit('history-loaded', list)
    } catch (error) {
        if (token !== reqToken) return
        const parsed = extractApiError(error, 'Gagal memuat histori retur supplier.')
        errorState.value = { status: parsed.status, message: parsed.message }
        rows.value = []
    } finally {
        if (token === reqToken) loading.value = false
    }
}

watch(perPage, () => {
    fetchHistory(1)
})

watch(
    () => [props.companyId, props.receiptId, props.refreshTrigger],
    () => {
        fetchHistory(pagination.value.current_page || 1)
    },
    { immediate: true }
)

defineExpose({ fetchHistory })
</script>

<template>
    <div class="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <!-- Header -->
        <div class="px-5 py-4 border-b border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-start gap-2.5">
                <div class="p-2 rounded-xl bg-blue-50 text-[#014BAA] border border-blue-200 shrink-0 mt-0.5">
                    <History class="w-4 h-4" aria-hidden="true" />
                </div>
                <div>
                    <h2 class="text-base font-semibold text-slate-900">
                        Riwayat Dokumen Retur Supplier
                    </h2>
                    <p class="text-xs text-slate-600 mt-0.5">
                        Menampilkan dokumen retur yang aktif diposting maupun yang telah dibalikkan beserta jejak posting ledger stok.
                    </p>
                </div>
            </div>

            <div class="flex flex-wrap items-center gap-2">
                <label for="sr-history-per-page" class="text-xs font-medium text-slate-600">
                    Tampilkan
                </label>
                <select
                    id="sr-history-per-page"
                    v-model.number="perPage"
                    :disabled="loading"
                    class="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/10"
                >
                    <option :value="2">2 baris</option>
                    <option :value="5">5 baris</option>
                    <option :value="10">10 baris</option>
                    <option :value="25">25 baris</option>
                </select>
                <BaseButton
                    variant="secondary"
                    size="xs"
                    :disabled="loading"
                    @click="fetchHistory(pagination.current_page)"
                >
                    <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': loading }" />
                    <span>Muat Ulang</span>
                </BaseButton>
            </div>
        </div>

        <div class="p-5 space-y-4">
            <div v-if="loading && rows.length === 0" role="status" class="py-10 text-center text-xs text-slate-500 space-y-2">
                <Loader2 class="w-5 h-5 animate-spin text-[#014BAA] mx-auto" />
                <div>Memuat riwayat retur supplier…</div>
            </div>

            <div
                v-else-if="errorState.message"
                role="alert"
                class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 space-y-2"
            >
                <div class="flex items-start gap-2">
                    <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                        <p class="font-semibold">
                            Riwayat retur supplier gagal dimuat
                            <span v-if="errorState.status">(HTTP {{ errorState.status }})</span>
                        </p>
                        <p class="mt-0.5">{{ errorState.message }}</p>
                    </div>
                </div>
                <BaseButton variant="secondary" size="xs" @click="fetchHistory(pagination.current_page || 1)">
                    <RefreshCw class="w-3.5 h-3.5" />
                    <span>Coba Muat Ulang</span>
                </BaseButton>
            </div>

            <div
                v-else-if="rows.length === 0"
                role="status"
                class="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-8 text-center text-xs text-slate-500"
            >
                Belum ada dokumen retur supplier untuk penerimaan barang PO ini.
            </div>

            <template v-else>
                <!-- Desktop Table -->
                <div
                    tabindex="0"
                    role="region"
                    aria-label="Tabel riwayat dokumen retur supplier"
                    class="hidden md:block overflow-x-auto rounded-xl border border-slate-200"
                >
                    <BaseTable :columns="columns">
                        <tr v-for="row in rows" :key="row.id">
                            <td class="align-top space-y-1.5">
                                <button
                                    type="button"
                                    class="font-mono text-xs font-bold text-[#014BAA] hover:underline text-left cursor-pointer"
                                    @click="emit('preview', row.id, $event)"
                                >
                                    {{ row.return_number }}
                                </button>
                                <div class="flex flex-wrap items-center gap-1.5">
                                    <StatusBadge
                                        :variant="row.status === 'reversed' ? 'amber' : 'emerald'"
                                        :label="row.status === 'reversed' ? 'Dibalikkan' : 'Diposting'"
                                        size="sm"
                                    />
                                    <span
                                        v-if="reversalRecoveries[row.id]"
                                        class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-300 text-[11px] font-medium"
                                    >
                                        <AlertTriangle class="w-3 h-3" aria-hidden="true" />
                                        Pemulihan Reversal
                                    </span>
                                </div>
                                <div class="text-[11px] text-slate-500">
                                    {{ row.quarantine_location?.code || 'Karantina' }} — {{ row.quarantine_location?.name || '' }}
                                </div>
                            </td>

                            <td class="align-top space-y-1 text-xs">
                                <div class="font-semibold text-rose-700 tabular-nums">
                                    Total: {{ row.total_quantity }}
                                </div>
                                <ul class="space-y-0.5 text-[11px] text-slate-600">
                                    <li v-for="ln in row.lines || []" :key="ln.id">
                                        {{ ln.item_code || ln.item_name || `Item #${ln.item_id}` }}
                                        (Lot {{ ln.lot_number || 'Non-lot' }}, QC #{{ ln.goods_receipt_qc_result_id }}):
                                        <strong class="text-slate-800 tabular-nums">{{ formatStockQuantity(ln.quantity, ln.unit_code || '') }}</strong>
                                    </li>
                                </ul>
                            </td>

                            <td class="align-top space-y-1 text-xs">
                                <p class="text-slate-800 font-medium">{{ row.reason }}</p>
                                <p v-if="row.dispatch_reference" class="text-[11px] text-slate-600">
                                    Ref. Kirim: <span class="font-mono">{{ row.dispatch_reference }}</span>
                                </p>
                                <p v-if="row.reversal_reason" class="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5">
                                    Alasan Reversal: {{ row.reversal_reason }}
                                </p>
                            </td>

                            <td class="align-top space-y-1 text-[11px] text-slate-600 tabular-nums">
                                <div>
                                    Diposting: <strong class="text-slate-800">{{ row.posted_by_user?.name || `User #${row.posted_by || '-'}` }}</strong>
                                </div>
                                <div>{{ formatDateTime(row.posted_at) }}</div>
                                <div>
                                    <RouterLink
                                        v-if="row.stock_posting_id && canAccessStock"
                                        :to="{
                                            name: 'user.inventory.stock',
                                            query: {
                                                tab: 'history',
                                                company_id: companyId,
                                                source_type: 'goods_receipt_supplier_return',
                                                posting_id: row.stock_posting_id,
                                            },
                                        }"
                                        class="text-[#014BAA] font-medium hover:underline"
                                    >
                                        Posting Stok #{{ row.stock_posting_id }}
                                    </RouterLink>
                                    <span v-else-if="row.stock_posting_id" class="text-slate-500">
                                        Posting Stok #{{ row.stock_posting_id }}
                                    </span>
                                </div>
                                <div v-if="row.reversed_at" class="pt-1 border-t border-slate-100 text-amber-800">
                                    Dibalikkan: {{ row.reversed_by_user?.name || `User #${row.reversed_by || '-'}` }} · {{ formatDateTime(row.reversed_at) }}
                                    <div v-if="row.reversal_stock_posting_id">
                                        <RouterLink
                                            v-if="canAccessStock"
                                            :to="{
                                                name: 'user.inventory.stock',
                                                query: {
                                                    tab: 'history',
                                                    company_id: companyId,
                                                    posting_id: row.reversal_stock_posting_id,
                                                },
                                            }"
                                            class="text-[#014BAA] font-medium hover:underline"
                                        >
                                            Posting Reversal #{{ row.reversal_stock_posting_id }}
                                        </RouterLink>
                                        <span v-else>Posting Reversal #{{ row.reversal_stock_posting_id }}</span>
                                    </div>
                                </div>
                            </td>

                            <td class="align-top text-right whitespace-nowrap">
                                <div class="inline-flex flex-col items-end gap-1.5">
                                    <BaseButton
                                        variant="secondary"
                                        size="xs"
                                        @click="emit('preview', row.id, $event)"
                                    >
                                        <Eye class="w-3.5 h-3.5" />
                                        <span>Lihat Detail</span>
                                    </BaseButton>
                                    <BaseButton
                                        v-if="canReverse && (row.status === 'posted' || reversalRecoveries[row.id])"
                                        :variant="reversalRecoveries[row.id] ? 'warning' : 'danger'"
                                        size="xs"
                                        @click="emit('reverse', row)"
                                    >
                                        <RotateCcw class="w-3.5 h-3.5" />
                                        <span>{{ reversalRecoveries[row.id] ? 'Coba Ulang Reversal' : 'Balikkan Retur' }}</span>
                                    </BaseButton>
                                </div>
                            </td>
                        </tr>
                    </BaseTable>
                </div>

                <!-- Mobile Cards (< 768px) -->
                <div class="md:hidden space-y-3">
                    <article
                        v-for="row in rows"
                        :key="`m-ret-${row.id}`"
                        class="rounded-xl border border-slate-200 p-3.5 space-y-2.5 text-xs"
                    >
                        <div class="flex items-start justify-between gap-2">
                            <div>
                                <button
                                    type="button"
                                    class="font-mono font-bold text-[#014BAA] hover:underline cursor-pointer"
                                    @click="emit('preview', row.id, $event)"
                                >
                                    {{ row.return_number }}
                                </button>
                                <div class="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                                    {{ formatDateTime(row.posted_at) }} · {{ row.posted_by_user?.name || `User #${row.posted_by || '-'}` }}
                                </div>
                            </div>
                            <StatusBadge
                                :variant="row.status === 'reversed' ? 'amber' : 'emerald'"
                                :label="row.status === 'reversed' ? 'Dibalikkan' : 'Diposting'"
                                size="sm"
                            />
                        </div>

                        <div
                            v-if="reversalRecoveries[row.id]"
                            class="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900"
                        >
                            {{ reversalRecoveries[row.id].message }}
                        </div>

                        <p class="text-slate-800">{{ row.reason }}</p>
                        <p v-if="row.dispatch_reference" class="text-[11px] text-slate-600">
                            Ref: <span class="font-mono">{{ row.dispatch_reference }}</span>
                        </p>

                        <div class="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-100">
                            <RouterLink
                                v-if="row.stock_posting_id && canAccessStock"
                                :to="{
                                    name: 'user.inventory.stock',
                                    query: {
                                        tab: 'history',
                                        company_id: companyId,
                                        source_type: 'goods_receipt_supplier_return',
                                        posting_id: row.stock_posting_id,
                                    },
                                }"
                                class="text-[11px] font-medium text-[#014BAA] hover:underline"
                            >
                                Posting #{{ row.stock_posting_id }}
                            </RouterLink>
                            <span v-else-if="row.stock_posting_id" class="text-[11px] text-slate-500">
                                Posting #{{ row.stock_posting_id }}
                            </span>

                            <div class="flex items-center gap-2 ml-auto">
                                <BaseButton variant="secondary" size="xs" class="min-h-[38px]" @click="emit('preview', row.id, $event)">
                                    <Eye class="w-3.5 h-3.5" />
                                    <span>Detail</span>
                                </BaseButton>
                                <BaseButton
                                    v-if="canReverse && (row.status === 'posted' || reversalRecoveries[row.id])"
                                    :variant="reversalRecoveries[row.id] ? 'warning' : 'danger'"
                                    size="xs"
                                    class="min-h-[38px]"
                                    @click="emit('reverse', row)"
                                >
                                    <RotateCcw class="w-3.5 h-3.5" />
                                    <span>{{ reversalRecoveries[row.id] ? 'Coba Ulang Reversal' : 'Balikkan' }}</span>
                                </BaseButton>
                            </div>
                        </div>
                    </article>
                </div>

                <Pagination
                    v-if="pagination.last_page > 1 || pagination.total > pagination.per_page"
                    :pagination="pagination"
                    @change-page="fetchHistory"
                />
            </template>
        </div>
    </div>
</template>
