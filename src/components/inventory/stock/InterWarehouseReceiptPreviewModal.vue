<script setup>
import { computed, ref, watch } from 'vue'
import { AlertCircle, ArrowUpRight, Loader2, RefreshCw, RotateCcw } from '@lucide/vue'
import DocumentDetailModal from '../../ui/DocumentDetailModal.vue'
import BaseTable from '../../ui/BaseTable.vue'
import StatusBadge from '../../ui/StatusBadge.vue'
import BaseButton from '../../ui/BaseButton.vue'
import { useAuthStore } from '../../../stores/auth.js'
import { useFormatter } from '../../../composables/useFormatter.js'
import { getInterWarehouseReceipt } from '../../../services/interWarehouseTransferServices.js'
import { canAccessStockWorkspace, extractApiError } from '../../../services/stockInventoryServices.js'
import { getIwrStatusMeta } from '../../../utils/interWarehouseTransfer.js'
import { formatStockQuantity, formatEntityLabel } from '../../../utils/stockQuantity.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: [Number, String], required: true },
    transferId: { type: [Number, String], required: true },
    receiptId: { type: [Number, String], default: null },
    hasPendingConflict: { type: Boolean, default: false },
    returnFocusTo: { type: Object, default: null },
})

const emit = defineEmits(['close', 'reverse', 'open-ledger-posting'])

const authStore = useAuthStore()
const { formatDateTime } = useFormatter()

const canAccessLedger = computed(() => canAccessStockWorkspace(authStore))
const loading = ref(false)
const loadError = ref({ status: null, message: '' })
const receipt = ref(null)
let reqToken = 0

const lineColumns = [
    { key: 'item', label: 'Barang', minWidth: '220px' },
    { key: 'quantity', label: 'Kuantitas Diterima', minWidth: '150px', align: 'right', class: 'text-right' },
]

const statusMeta = computed(() => getIwrStatusMeta(receipt.value?.status))
const showPostingLink = computed(() =>
    Boolean(receipt.value?.can_view_ledger && canAccessLedger.value && receipt.value?.stock_posting_id)
)
const showReversalPostingLink = computed(() =>
    Boolean(receipt.value?.can_view_ledger && canAccessLedger.value && receipt.value?.reversal_stock_posting_id)
)

async function fetchReceipt() {
    if (!props.open || !props.companyId || !props.transferId || !props.receiptId) return
    const token = ++reqToken
    loading.value = true
    loadError.value = { status: null, message: '' }
    try {
        const res = await getInterWarehouseReceipt(props.companyId, props.transferId, props.receiptId)
        if (token !== reqToken) return
        receipt.value = res
    } catch (error) {
        if (token !== reqToken) return
        const parsed = extractApiError(error, 'Gagal memuat detail dokumen penerimaan antargudang.')
        loadError.value = { status: parsed.status, message: parsed.message }
        receipt.value = null
    } finally {
        if (token === reqToken) loading.value = false
    }
}

watch(
    () => [props.open, props.companyId, props.transferId, props.receiptId],
    ([isOpen]) => {
        if (isOpen) {
            fetchReceipt()
        } else {
            reqToken++
            receipt.value = null
            loadError.value = { status: null, message: '' }
        }
    },
    { immediate: true }
)
</script>

<template>
    <DocumentDetailModal
        v-if="open"
        :title="receipt ? `Preview Penerimaan ${receipt.receipt_number}` : 'Preview Dokumen Penerimaan Antargudang'"
        :return-focus-to="returnFocusTo"
        @close="emit('close')"
    >
        <div class="space-y-5">
            <div v-if="loading" role="status" class="py-10 text-center text-xs text-slate-500 space-y-2">
                <Loader2 class="w-5 h-5 animate-spin text-[#014BAA] mx-auto" aria-hidden="true" />
                <div>Memuat detail penerimaan antargudang…</div>
            </div>

            <div
                v-else-if="loadError.message"
                role="alert"
                class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 space-y-2.5"
            >
                <div class="flex items-start gap-2">
                    <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                        <p class="font-semibold">
                            Dokumen penerimaan gagal dimuat
                            <span v-if="loadError.status">(HTTP {{ loadError.status }})</span>
                        </p>
                        <p class="mt-0.5">{{ loadError.message }}</p>
                    </div>
                </div>
                <BaseButton variant="secondary" size="sm" @click="fetchReceipt">
                    <RefreshCw class="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Coba Lagi</span>
                </BaseButton>
            </div>

            <template v-else-if="receipt">
                <!-- Header Summary -->
                <div class="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
                    <div class="space-y-1">
                        <div class="flex flex-wrap items-center gap-2">
                            <h3 class="text-base font-semibold text-slate-900 font-mono">
                                {{ receipt.receipt_number }}
                            </h3>
                            <StatusBadge :variant="statusMeta.variant" :label="statusMeta.label" size="sm" :dot="false" />
                        </div>
                        <p class="text-xs text-slate-500">
                            Diterima pada <span class="font-medium text-slate-700">{{ receipt.received_at ? formatDateTime(receipt.received_at) : '-' }}</span>
                            · Petugas: <span class="font-medium text-slate-700">{{ receipt.received_by_user?.name || '-' }}</span>
                        </p>
                    </div>

                    <div class="flex flex-wrap items-center gap-2">
                        <button
                            v-if="showPostingLink"
                            type="button"
                            class="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-[#014BAA] hover:bg-blue-100 transition-colors cursor-pointer"
                            @click="emit('open-ledger-posting', { sourceType: 'stock_inter_warehouse_receipt', postingId: receipt.stock_posting_id })"
                        >
                            <span>Posting #{{ receipt.stock_posting_id }}</span>
                            <ArrowUpRight class="w-3.5 h-3.5" aria-hidden="true" />
                        </button>

                        <button
                            v-if="showReversalPostingLink"
                            type="button"
                            class="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 transition-colors cursor-pointer"
                            @click="emit('open-ledger-posting', { sourceType: 'stock_reversal', postingId: receipt.reversal_stock_posting_id })"
                        >
                            <span>Posting Pembalik #{{ receipt.reversal_stock_posting_id }}</span>
                            <ArrowUpRight class="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                    </div>
                </div>

                <!-- Note / Reversal Info -->
                <div v-if="receipt.note" class="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 text-xs text-slate-700">
                    <p class="font-medium text-slate-600 mb-0.5">Catatan Penerimaan</p>
                    <p>{{ receipt.note }}</p>
                </div>

                <div v-if="receipt.status === 'reversed'" class="rounded-xl border border-rose-200 bg-rose-50/70 p-3.5 text-xs text-rose-800">
                    <p class="font-semibold">Penerimaan Ini Sudah Dibalikkan (Tujuan → Transit)</p>
                    <p v-if="receipt.reversal_reason" class="mt-0.5">Alasan: {{ receipt.reversal_reason }}</p>
                </div>

                <!-- Lines -->
                <div class="rounded-xl border border-slate-200/80 overflow-hidden">
                    <BaseTable :columns="lineColumns" min-width="360px" label="Rincian barang penerimaan antargudang">
                        <tr v-if="!receipt.lines?.length">
                            <td colspan="2" class="py-6 text-center text-xs text-slate-500">Tidak ada baris barang.</td>
                        </tr>
                        <tr v-else v-for="line in receipt.lines" :key="line.id">
                            <td>
                                <p class="font-medium text-slate-900">{{ formatEntityLabel(line.item, 'Item') }}</p>
                            </td>
                            <td class="text-right font-medium tabular-nums text-emerald-700 whitespace-nowrap">
                                {{ formatStockQuantity(line.quantity, line.unit?.code || line.unit?.name || '') }}
                            </td>
                        </tr>
                    </BaseTable>
                </div>
            </template>
        </div>

        <template #footer-actions>
            <BaseButton
                v-if="receipt && receipt.can_reverse"
                variant="danger"
                size="sm"
                :disabled="hasPendingConflict"
                @click="emit('reverse', receipt)"
            >
                <RotateCcw class="w-3.5 h-3.5" aria-hidden="true" />
                <span>Balikkan Penerimaan</span>
            </BaseButton>
        </template>
    </DocumentDetailModal>
</template>
