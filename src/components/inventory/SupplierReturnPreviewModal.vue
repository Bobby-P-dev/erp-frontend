<script setup>
import { computed, ref, watch } from 'vue'
import { AlertCircle, CheckCircle2, Info, Loader2, RefreshCw, RotateCcw } from '@lucide/vue'
import { useAuthStore } from '../../stores/auth.js'
import { useFormatter } from '../../composables/useFormatter.js'
import {
    canReverseSupplierReturn,
    getGoodsReceiptSupplierReturn,
} from '../../services/poGoodsReceiptServices.js'
import {
    canAccessStockWorkspace,
    extractApiError,
} from '../../services/stockInventoryServices.js'
import { getCustomsStatusMeta } from '../../utils/poGoodsReceipt.js'
import { formatStockQuantity } from '../../utils/stockQuantity.js'
import BaseButton from '../ui/BaseButton.vue'
import DocumentDetailModal from '../ui/DocumentDetailModal.vue'
import StatusBadge from '../ui/StatusBadge.vue'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: Number, required: true },
    supplierReturnId: { type: Number, default: null },
    reversalRecovery: { type: Object, default: null },
    returnFocusTo: { type: Object, default: null },
})

const emit = defineEmits(['close', 'reverse'])

const authStore = useAuthStore()
const { formatDateTime } = useFormatter()

const canReverse = computed(() => canReverseSupplierReturn(authStore))
const canAccessStock = computed(() => canAccessStockWorkspace(authStore))

const loading = ref(false)
const loadError = ref({ status: null, message: '' })
const doc = ref(null)
let reqToken = 0

const supplierLabel = computed(() => {
    const snap = doc.value?.supplier_snapshot
    if (snap?.name) {
        return snap.code ? `${snap.code} — ${snap.name}` : snap.name
    }
    if (doc.value?.supplier_name) {
        return doc.value.supplier_code
            ? `${doc.value.supplier_code} — ${doc.value.supplier_name}`
            : doc.value.supplier_name
    }
    return doc.value?.supplier_id ? `Supplier #${doc.value.supplier_id}` : '—'
})

const locationLabel = computed(() => {
    const loc = doc.value?.quarantine_location || doc.value?.location_snapshot
    if (loc?.code || loc?.name) {
        return `${loc.code || 'LOC'} — ${loc.name || 'Karantina'}`
    }
    return doc.value?.quarantine_location_id ? `Lokasi #${doc.value.quarantine_location_id}` : '—'
})

async function fetchDetail() {
    if (!props.open || !props.companyId || !props.supplierReturnId) return
    const token = ++reqToken
    loading.value = true
    loadError.value = { status: null, message: '' }
    try {
        const res = await getGoodsReceiptSupplierReturn(props.companyId, props.supplierReturnId)
        if (token !== reqToken) return
        doc.value = res
    } catch (error) {
        if (token !== reqToken) return
        const parsed = extractApiError(error, 'Gagal memuat detail dokumen retur supplier.')
        loadError.value = { status: parsed.status, message: parsed.message }
        doc.value = null
    } finally {
        if (token === reqToken) loading.value = false
    }
}

watch(
    () => [props.open, props.companyId, props.supplierReturnId],
    ([isOpen]) => {
        if (isOpen) {
            fetchDetail()
        } else {
            doc.value = null
            loadError.value = { status: null, message: '' }
        }
    },
    { immediate: true }
)
</script>

<template>
    <DocumentDetailModal
        v-if="open"
        :title="doc ? `Preview Retur Supplier ${doc.return_number}` : 'Preview Dokumen Retur Supplier'"
        :return-focus-to="returnFocusTo"
        @close="emit('close')"
    >
        <div class="space-y-4">
            <div v-if="loading" role="status" class="py-12 text-center text-xs text-slate-500 space-y-2">
                <Loader2 class="w-5 h-5 animate-spin text-[#014BAA] mx-auto" />
                <div>Memuat dokumen retur supplier…</div>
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
                            Dokumen gagal dimuat
                            <span v-if="loadError.status">(HTTP {{ loadError.status }})</span>
                        </p>
                        <p class="mt-0.5">{{ loadError.message }}</p>
                    </div>
                </div>
                <BaseButton variant="secondary" size="xs" @click="fetchDetail">
                    <RefreshCw class="w-3.5 h-3.5" />
                    <span>Muat Ulang</span>
                </BaseButton>
            </div>

            <template v-else-if="doc">
                <!-- Status & Reference Grid -->
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                    <div>
                        <div class="text-slate-500">Nomor &amp; Status Retur</div>
                        <div class="mt-1 flex flex-wrap items-center gap-2">
                            <span class="font-mono font-bold text-slate-900">{{ doc.return_number }}</span>
                            <StatusBadge
                                :variant="doc.status === 'reversed' ? 'amber' : 'emerald'"
                                :label="doc.status === 'reversed' ? 'Dibalikkan' : 'Diposting'"
                                size="sm"
                            />
                        </div>
                    </div>
                    <div>
                        <div class="text-slate-500">PO / Goods Receipt PO</div>
                        <div class="mt-1 font-semibold text-slate-900">
                            {{ doc.po_number || `PO #${doc.purchase_order_id}` }} · {{ doc.grn_number || `GR #${doc.goods_receipt_id}` }}
                        </div>
                    </div>
                    <div>
                        <div class="text-slate-500">Supplier</div>
                        <div class="mt-1 font-semibold text-slate-900">{{ supplierLabel }}</div>
                    </div>
                    <div>
                        <div class="text-slate-500">Lokasi Karantina</div>
                        <div class="mt-1 font-medium text-rose-800">{{ locationLabel }}</div>
                    </div>
                    <div>
                        <div class="text-slate-500">Petugas &amp; Waktu Posting</div>
                        <div class="mt-1 text-slate-800 tabular-nums">
                            {{ doc.posted_by_user?.name || `User #${doc.posted_by || '-'}` }} · {{ formatDateTime(doc.posted_at) }}
                        </div>
                    </div>
                    <div>
                        <div class="text-slate-500">Posting Ledger Stok</div>
                        <div class="mt-1">
                            <RouterLink
                                v-if="doc.stock_posting_id && canAccessStock"
                                :to="{
                                    name: 'user.inventory.stock',
                                    query: {
                                        tab: 'history',
                                        company_id: companyId,
                                        source_type: 'goods_receipt_supplier_return',
                                        posting_id: doc.stock_posting_id,
                                    },
                                }"
                                class="text-xs font-semibold text-[#014BAA] hover:underline"
                            >
                                Lihat Posting #{{ doc.stock_posting_id }}
                            </RouterLink>
                            <span v-else-if="doc.stock_posting_id" class="text-slate-700 font-medium">
                                Posting #{{ doc.stock_posting_id }}
                            </span>
                            <span v-else class="text-slate-400">—</span>
                        </div>
                    </div>
                </div>

                <!-- Reason & Notes -->
                <div class="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
                    <div>
                        <span class="text-slate-500 font-medium">Alasan Retur:</span>
                        <span class="ml-1 text-slate-900 font-medium">{{ doc.reason }}</span>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-slate-700">
                        <div>
                            <span class="text-slate-500">Referensi Kirim Balik: </span>
                            <span>{{ doc.dispatch_reference || '—' }}</span>
                        </div>
                        <div>
                            <span class="text-slate-500">UUID Idempotensi: </span>
                            <span class="font-mono text-[11px]">{{ doc.client_request_id }}</span>
                        </div>
                    </div>
                    <div v-if="doc.follow_up_note">
                        <span class="text-slate-500">Catatan Tindak Lanjut: </span>
                        <span class="text-slate-800">{{ doc.follow_up_note }}</span>
                    </div>
                </div>

                <!-- Exim Customs Policy Notice -->
                <div class="rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-[#014BAA] flex items-start gap-2">
                    <Info class="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                        Catatan Kepabeanan: Kebijakan dokumen BC atas pengembalian retur supplier tetap menunggu keputusan tim Exim/Purchasing.
                    </span>
                </div>

                <!-- Reversal Block if Reversed -->
                <div
                    v-if="doc.status === 'reversed'"
                    class="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-1.5 text-xs text-amber-950"
                >
                    <div class="font-semibold flex items-center gap-1.5">
                        <CheckCircle2 class="w-4 h-4 text-amber-700" aria-hidden="true" />
                        <span>Dokumen Retur Sudah Dibalikkan ke Karantina</span>
                    </div>
                    <div>Alasan Reversal: <strong>{{ doc.reversal_reason || '—' }}</strong></div>
                    <div class="text-[11px] tabular-nums">
                        Dibalikkan oleh {{ doc.reversed_by_user?.name || `User #${doc.reversed_by || '-'}` }} · {{ formatDateTime(doc.reversed_at) }}
                    </div>
                    <div class="flex flex-wrap items-center gap-3 text-[11px]">
                        <span>UUID Reversal: <code class="font-mono">{{ doc.reversal_client_request_id || '—' }}</code></span>
                        <RouterLink
                            v-if="doc.reversal_stock_posting_id && canAccessStock"
                            :to="{
                                name: 'user.inventory.stock',
                                query: {
                                    tab: 'history',
                                    company_id: companyId,
                                    posting_id: doc.reversal_stock_posting_id,
                                },
                            }"
                            class="font-semibold text-[#014BAA] hover:underline"
                        >
                            Posting Reversal #{{ doc.reversal_stock_posting_id }}
                        </RouterLink>
                        <span v-else-if="doc.reversal_stock_posting_id">
                            Posting Reversal #{{ doc.reversal_stock_posting_id }}
                        </span>
                    </div>
                </div>

                <!-- Lines Table (Desktop) -->
                <div class="hidden sm:block overflow-x-auto rounded-xl border border-slate-200">
                    <table class="w-full text-left text-xs border-collapse">
                        <thead>
                            <tr class="bg-slate-50 border-b border-slate-200 text-slate-600">
                                <th scope="col" class="px-3.5 py-2.5 font-medium">Barang &amp; Lot</th>
                                <th scope="col" class="px-3.5 py-2.5 font-medium">Hasil QC &amp; BC Snapshot</th>
                                <th scope="col" class="px-3.5 py-2.5 font-medium text-right">Kuantitas Retur</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100">
                            <tr v-for="line in doc.lines || []" :key="line.id">
                                <td class="px-3.5 py-2.5">
                                    <div class="font-medium text-slate-900">
                                        {{ line.item_name || line.item_description || `Item #${line.item_id}` }}
                                    </div>
                                    <div class="text-[11px] font-mono text-slate-500">
                                        {{ line.item_code || `ITEM-${line.item_id}` }} · Lot: {{ line.lot_number || 'Non-lot' }}
                                    </div>
                                </td>
                                <td class="px-3.5 py-2.5 space-y-1">
                                    <div class="text-slate-700">Hasil QC #{{ line.goods_receipt_qc_result_id }}</div>
                                    <div v-if="line.qc_failure_reason_snapshot" class="text-[11px] text-rose-700">
                                        {{ line.qc_failure_reason_snapshot }}
                                    </div>
                                    <StatusBadge
                                        v-if="line.customs_status_snapshot"
                                        :variant="getCustomsStatusMeta(line.customs_status_snapshot).tone"
                                        :label="`BC: ${line.customs_document_number_snapshot || getCustomsStatusMeta(line.customs_status_snapshot).shortLabel}`"
                                        size="sm"
                                        :dot="false"
                                    />
                                </td>
                                <td class="px-3.5 py-2.5 text-right font-semibold text-rose-700 tabular-nums whitespace-nowrap">
                                    {{ formatStockQuantity(line.quantity, line.unit_code || line.unit_name || '') }}
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>

                <!-- Lines Cards (Mobile) -->
                <div class="sm:hidden space-y-2">
                    <div
                        v-for="line in doc.lines || []"
                        :key="`m-line-${line.id}`"
                        class="rounded-xl border border-slate-200 p-3 space-y-1 text-xs"
                    >
                        <div class="flex items-start justify-between gap-2">
                            <div class="font-medium text-slate-900">{{ line.item_name || line.item_description }}</div>
                            <span class="font-semibold text-rose-700 tabular-nums">
                                {{ formatStockQuantity(line.quantity, line.unit_code || '') }}
                            </span>
                        </div>
                        <div class="text-[11px] text-slate-500 font-mono">
                            Lot: {{ line.lot_number || 'Non-lot' }} · QC #{{ line.goods_receipt_qc_result_id }}
                        </div>
                    </div>
                </div>
            </template>
        </div>

        <template #footer-actions>
            <BaseButton
                v-if="doc && canReverse && (doc.status === 'posted' || reversalRecovery)"
                :variant="reversalRecovery ? 'warning' : 'danger'"
                size="sm"
                @click="emit('reverse', doc)"
            >
                <RotateCcw class="w-4 h-4" />
                <span>{{ reversalRecovery ? 'Coba Ulang Reversal' : 'Balikkan Retur Supplier' }}</span>
            </BaseButton>
        </template>
    </DocumentDetailModal>
</template>
