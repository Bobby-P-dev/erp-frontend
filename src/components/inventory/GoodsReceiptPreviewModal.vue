<script setup>
import { ref, computed, watch } from 'vue'
import { RouterLink } from 'vue-router'
import {
    AlertTriangle,
    Boxes,
    CheckCircle2,
    Clock,
    ExternalLink,
    FileText,
    Lock,
    RefreshCw,
    Truck,
} from '@lucide/vue'
import DocumentDetailModal from '../ui/DocumentDetailModal.vue'
import BaseButton from '../ui/BaseButton.vue'
import BaseTable from '../ui/BaseTable.vue'
import StatusBadge from '../ui/StatusBadge.vue'
import { useAuthStore } from '../../stores/auth.js'
import { useFormatter } from '../../composables/useFormatter.js'
import { getGoodsReceiptDetail } from '../../services/inventoryServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { isActiveInternalEmployee } from '../../utils/purchaseOrderDestination.js'
import { formatGoodsReceiptQty } from '../../utils/goodsReceiptDisplay.js'

const props = defineProps({
    receiptId: { type: [Number, String], required: true },
    returnFocusTo: { type: Object, default: null },
})

const emit = defineEmits(['close'])

const authStore = useAuthStore()
const { formatDate, formatDateTime } = useFormatter()

const loading = ref(false)
const loadError = ref('')
const errorStatus = ref(null)
const receipt = ref(null)
const shouldRestoreFocus = ref(true)

const activeCompanyId = computed(() =>
    (authStore.user?.employee ?? authStore.profile)?.company_id
    ?? (authStore.user?.employee ?? authStore.profile)?.company?.id
    ?? ''
)
const contextSignature = computed(() =>
    `${authStore.user?.id ?? 'anon'}:${activeCompanyId.value}:${authStore.user?.account_type ?? ''}`
)
const openedContextSignature = ref(contextSignature.value)

const hasDetailAccess = computed(() =>
    Boolean(authStore.isAuthenticated) && isActiveInternalEmployee(authStore)
)

const canOpenFullDetail = computed(() =>
    hasDetailAccess.value
    && !loading.value
    && !loadError.value
    && Boolean(receipt.value)
    && Boolean(props.receiptId)
)

const itemColumns = [
    { key: 'item', label: 'Barang', minWidth: '210px' },
    { key: 'ordered', label: 'Dipesan', align: 'right', minWidth: '110px' },
    { key: 'received', label: 'Diterima fisik', align: 'right', minWidth: '120px' },
    { key: 'accepted', label: 'Diterima baik', align: 'right', minWidth: '120px' },
    { key: 'rejected', label: 'Ditolak', align: 'right', minWidth: '110px' },
]

const requesterName = computed(() => {
    const r = receipt.value
    if (!r) return '—'
    return r.purchase_requisition?.requester?.name
        || r.purchase_requisition?.requester_name
        || r.direct_purchase?.merchant_name
        || r.direct_purchase?.supplier?.name
        || '—'
})

const receiptStatusMeta = computed(() => {
    const raw = receipt.value?.status?.value || receipt.value?.status
    if (raw === 'completed' || raw === 'verified') return { variant: 'emerald', label: 'Diterima Lengkap' }
    if (raw === 'partial') return { variant: 'amber', label: 'Diterima Sebagian' }
    if (raw === 'rejected') return { variant: 'rose', label: 'Ditolak' }
    return raw ? { variant: 'slate', label: String(raw) } : null
})

let requestToken = 0

async function fetchDetail() {
    const token = ++requestToken
    const reqReceiptId = props.receiptId
    const reqContext = contextSignature.value

    loadError.value = ''
    errorStatus.value = null

    if (!hasDetailAccess.value) {
        receipt.value = null
        loading.value = false
        errorStatus.value = 403
        loadError.value = 'Akses ditolak. Ringkasan penerimaan barang hanya tersedia untuk pegawai internal aktif.'
        return
    }

    if (!reqReceiptId) {
        receipt.value = null
        loading.value = false
        loadError.value = 'Dokumen penerimaan barang tidak valid.'
        return
    }

    loading.value = true
    try {
        const res = await getGoodsReceiptDetail(reqReceiptId)
        if (
            token !== requestToken
            || String(reqReceiptId) !== String(props.receiptId)
            || reqContext !== contextSignature.value
        ) {
            return
        }
        receipt.value = res?.data || res || null
    } catch (error) {
        if (
            token !== requestToken
            || String(reqReceiptId) !== String(props.receiptId)
            || reqContext !== contextSignature.value
        ) {
            return
        }
        receipt.value = null
        const parsed = extractApiError(error, 'Gagal memuat ringkasan penerimaan barang.')
        errorStatus.value = parsed.status
        loadError.value = parsed.status === 403
            ? (parsed.message || 'Anda tidak memiliki izin mengakses detail penerimaan barang ini.')
            : parsed.message
    } finally {
        if (token === requestToken) {
            loading.value = false
        }
    }
}

function handleOpenFullDetail() {
    shouldRestoreFocus.value = false
    emit('close')
}

watch(
    () => props.receiptId,
    () => {
        receipt.value = null
        shouldRestoreFocus.value = true
        fetchDetail()
    },
    { immediate: true }
)

watch(contextSignature, (nextContext) => {
    if (nextContext !== openedContextSignature.value) {
        requestToken++
        receipt.value = null
        loadError.value = ''
        errorStatus.value = null
        shouldRestoreFocus.value = false
        emit('close')
    }
})
</script>

<template>
    <DocumentDetailModal
        title="Ringkasan penerimaan barang"
        :return-focus-to="returnFocusTo"
        :restore-focus="shouldRestoreFocus"
        @close="emit('close')"
    >
        <!-- Loading State -->
        <div v-if="loading" role="status" class="space-y-5">
            <div class="flex items-center gap-3 text-sm text-slate-600">
                <RefreshCw class="size-4 animate-spin text-[#014BAA]" aria-hidden="true" />
                <span>Memuat ringkasan penerimaan barang…</span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div class="rounded-xl border border-slate-200/80 p-4 space-y-2.5">
                    <div class="erp-skeleton h-4 w-36 rounded" />
                    <div class="erp-skeleton h-3 w-48 rounded" />
                    <div class="erp-skeleton h-3 w-32 rounded" />
                </div>
                <div class="rounded-xl border border-slate-200/80 p-4 space-y-2.5">
                    <div class="erp-skeleton h-4 w-32 rounded" />
                    <div class="erp-skeleton h-3 w-44 rounded" />
                    <div class="erp-skeleton h-3 w-28 rounded" />
                </div>
            </div>
            <div class="rounded-xl border border-slate-200/80 p-4 space-y-3">
                <div class="erp-skeleton h-4 w-48 rounded" />
                <div class="erp-skeleton h-8 w-full rounded" />
                <div class="erp-skeleton h-8 w-full rounded" />
            </div>
        </div>

        <!-- Forbidden / Error State -->
        <div v-else-if="loadError" role="alert" class="rounded-2xl border border-rose-200 bg-rose-50/70 p-6 space-y-3">
            <div class="flex items-start gap-3 text-rose-900">
                <Lock v-if="errorStatus === 403" class="size-5 shrink-0 text-rose-600 mt-0.5" aria-hidden="true" />
                <AlertTriangle v-else class="size-5 shrink-0 text-rose-600 mt-0.5" aria-hidden="true" />
                <div class="space-y-1 min-w-0">
                    <h3 class="text-sm font-semibold">
                        {{ errorStatus === 403 ? 'Akses Detail Ditolak' : 'Gagal memuat ringkasan penerimaan barang' }}
                    </h3>
                    <p class="text-sm text-rose-800">{{ loadError }}</p>
                </div>
            </div>

            <div v-if="hasDetailAccess && errorStatus !== 403" class="pt-1">
                <BaseButton variant="secondary" size="sm" @click="fetchDetail">
                    <RefreshCw class="size-3.5" aria-hidden="true" />
                    <span>Coba Lagi</span>
                </BaseButton>
            </div>
        </div>

        <!-- Read-only Summary Content -->
        <div v-else-if="receipt" class="space-y-6">
            <!-- Header Identity -->
            <div class="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-100 pb-5">
                <div class="flex items-start gap-3">
                    <div class="p-2.5 rounded-xl bg-blue-50 text-[#014BAA] shrink-0">
                        <Boxes class="size-5" aria-hidden="true" />
                    </div>
                    <div class="space-y-1">
                        <div class="flex flex-wrap items-center gap-2">
                            <h3 class="text-lg font-semibold text-slate-900 tracking-tight">
                                {{ receipt.grn_number || `GR #${receipt.id}` }}
                            </h3>
                            <StatusBadge
                                v-if="receiptStatusMeta"
                                :variant="receiptStatusMeta.variant"
                                :label="receiptStatusMeta.label"
                                size="sm"
                                :dot="false"
                            />
                            <StatusBadge
                                :status="receipt.handover_status === 'handed_over' ? 'handed_over' : 'pending_pickup'"
                                size="sm"
                                :dot="false"
                            />
                        </div>
                        <p class="text-sm text-slate-500">
                            Tanggal terima <span class="font-medium text-slate-700 tabular-nums">{{ formatDate(receipt.receipt_date) }}</span>
                            · Petugas: <span class="font-medium text-slate-700">{{ receipt.received_by_user?.name || 'Petugas belum tercatat' }}</span>
                        </p>
                    </div>
                </div>
            </div>

            <!-- Surat Jalan & Dokumen Acuan -->
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                <section class="rounded-xl border border-slate-200/80 bg-slate-50/60 p-4 space-y-2.5" aria-label="Surat jalan dan pengiriman">
                    <h4 class="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                        <Truck class="size-3.5 text-[#014BAA]" aria-hidden="true" />
                        <span>Surat Jalan &amp; Pengiriman</span>
                    </h4>
                    <dl class="space-y-1.5 text-sm">
                        <div class="flex justify-between gap-3">
                            <dt class="text-slate-500">No. Surat Jalan / Resi</dt>
                            <dd class="font-medium text-slate-900 text-right">{{ receipt.delivery_note_number || '—' }}</dd>
                        </div>
                        <div class="flex justify-between gap-3">
                            <dt class="text-slate-500">Kurir / Ekspedisi</dt>
                            <dd class="font-medium text-slate-900 text-right">{{ receipt.shipping_carrier || '—' }}</dd>
                        </div>
                        <div v-if="receipt.notes" class="pt-1 border-t border-slate-200/60">
                            <dt class="text-xs text-slate-500">Catatan penerimaan</dt>
                            <dd class="text-xs text-slate-700 mt-0.5">{{ receipt.notes }}</dd>
                        </div>
                    </dl>
                </section>

                <section class="rounded-xl border border-slate-200/80 bg-slate-50/60 p-4 space-y-2.5" aria-label="Dokumen acuan">
                    <h4 class="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                        <FileText class="size-3.5 text-[#014BAA]" aria-hidden="true" />
                        <span>Dokumen Acuan</span>
                    </h4>
                    <dl class="space-y-1.5 text-sm">
                        <div class="flex justify-between gap-3">
                            <dt class="text-slate-500">Direct Purchase</dt>
                            <dd class="font-medium text-slate-900 text-right">{{ receipt.direct_purchase?.dp_number || '—' }}</dd>
                        </div>
                        <div class="flex justify-between gap-3">
                            <dt class="text-slate-500">Purchase Requisition</dt>
                            <dd class="font-medium text-[#014BAA] text-right">{{ receipt.purchase_requisition?.pr_number || '—' }}</dd>
                        </div>
                        <div class="flex justify-between gap-3">
                            <dt class="text-slate-500">Pemohon / Penyedia</dt>
                            <dd class="font-medium text-slate-900 text-right">{{ requesterName }}</dd>
                        </div>
                    </dl>
                </section>
            </div>

            <!-- Status Serah Terima -->
            <section
                class="rounded-xl border p-4 space-y-2"
                :class="receipt.handover_status === 'handed_over'
                    ? 'border-emerald-200/80 bg-emerald-50/40'
                    : 'border-amber-200/80 bg-amber-50/50'"
                aria-label="Status serah terima ke pemohon"
            >
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2 text-sm font-medium text-slate-900">
                        <CheckCircle2 v-if="receipt.handover_status === 'handed_over'" class="size-4 text-emerald-700" aria-hidden="true" />
                        <Clock v-else class="size-4 text-amber-700" aria-hidden="true" />
                        <span>Status Serah Terima</span>
                    </div>
                    <StatusBadge
                        :status="receipt.handover_status === 'handed_over' ? 'handed_over' : 'pending_pickup'"
                        size="sm"
                        :dot="false"
                    />
                </div>

                <p v-if="receipt.handover_status === 'handed_over'" class="text-xs text-slate-700 leading-relaxed">
                    Diambil oleh <strong class="font-semibold text-slate-900">{{ receipt.received_by_requester_user?.name || receipt.purchase_requisition?.requester?.name || 'Pemohon' }}</strong>
                    <span v-if="receipt.handed_over_at"> pada {{ formatDateTime(receipt.handed_over_at) }}</span>
                    <span v-if="receipt.handed_over_by_user?.name"> (diserahkan oleh {{ receipt.handed_over_by_user.name }})</span>.
                    <span v-if="receipt.handover_notes" class="block mt-1 text-slate-600">Catatan: {{ receipt.handover_notes }}</span>
                </p>
                <p v-else class="text-xs text-amber-900 leading-relaxed">
                    Barang telah dicatat di gudang dan menunggu serah terima kepada <strong class="font-semibold">{{ requesterName }}</strong>.
                </p>
            </section>

            <!-- Rincian Barang & Kuantitas (beserta satuan) -->
            <section class="space-y-3" aria-label="Rincian barang diterima">
                <div class="flex items-center justify-between gap-2">
                    <h4 class="text-sm font-semibold text-slate-900">Rincian Barang &amp; Kuantitas</h4>
                    <span class="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-600 tabular-nums">
                        {{ receipt.items?.length || 0 }} barang
                    </span>
                </div>

                <!-- Desktop Table -->
                <div class="hidden sm:block rounded-xl border border-slate-200/80 overflow-hidden">
                    <BaseTable :columns="itemColumns" min-width="580px" label="Rincian barang pada penerimaan">
                        <tr v-if="!receipt.items?.length">
                            <td colspan="5" class="py-8 text-center text-sm text-slate-500">
                                Belum ada rincian barang tercatat pada penerimaan ini.
                            </td>
                        </tr>
                        <tr v-else v-for="(row, idx) in receipt.items" :key="row.id || idx">
                            <td>
                                <p class="font-medium text-slate-900">
                                    {{ row.item_description || row.item?.name || 'Barang' }}
                                </p>
                                <p v-if="row.item?.code" class="mt-0.5 text-xs text-slate-400">
                                    {{ row.item.code }}
                                </p>
                                <p v-if="row.rejection_reason" class="mt-1 text-xs text-rose-700">
                                    Alasan ditolak: {{ row.rejection_reason }}
                                </p>
                            </td>
                            <td class="text-right whitespace-nowrap tabular-nums text-slate-600">
                                {{ formatGoodsReceiptQty(row.quantity_ordered, row) }}
                            </td>
                            <td class="text-right whitespace-nowrap tabular-nums text-slate-800">
                                {{ formatGoodsReceiptQty(row.quantity_received, row) }}
                            </td>
                            <td class="text-right whitespace-nowrap font-medium tabular-nums text-emerald-700">
                                {{ formatGoodsReceiptQty(row.quantity_accepted, row) }}
                            </td>
                            <td class="text-right whitespace-nowrap tabular-nums">
                                <span v-if="Number(row.quantity_rejected) > 0" class="font-medium text-rose-700">
                                    {{ formatGoodsReceiptQty(row.quantity_rejected, row) }}
                                </span>
                                <span v-else class="text-slate-400">—</span>
                            </td>
                        </tr>
                    </BaseTable>
                </div>

                <!-- Mobile Cards -->
                <div class="space-y-3 sm:hidden">
                    <p v-if="!receipt.items?.length" class="rounded-xl border border-slate-200/80 p-4 text-center text-xs text-slate-500">
                        Belum ada rincian barang tercatat pada penerimaan ini.
                    </p>
                    <article
                        v-else
                        v-for="(row, idx) in receipt.items"
                        :key="`m-${row.id || idx}`"
                        class="rounded-xl border border-slate-200/80 p-3.5 space-y-2.5"
                    >
                        <div>
                            <p class="text-sm font-medium text-slate-900">{{ row.item_description || row.item?.name || 'Barang' }}</p>
                            <p v-if="row.item?.code" class="text-xs text-slate-400">{{ row.item.code }}</p>
                        </div>
                        <dl class="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2.5 text-xs tabular-nums">
                            <div>
                                <dt class="text-slate-500">Dipesan</dt>
                                <dd class="font-medium text-slate-800">{{ formatGoodsReceiptQty(row.quantity_ordered, row) }}</dd>
                            </div>
                            <div>
                                <dt class="text-slate-500">Diterima fisik</dt>
                                <dd class="font-medium text-slate-900">{{ formatGoodsReceiptQty(row.quantity_received, row) }}</dd>
                            </div>
                            <div>
                                <dt class="text-emerald-700">Diterima baik</dt>
                                <dd class="font-semibold text-emerald-700">{{ formatGoodsReceiptQty(row.quantity_accepted, row) }}</dd>
                            </div>
                            <div>
                                <dt class="text-rose-700">Ditolak</dt>
                                <dd class="font-medium" :class="Number(row.quantity_rejected) > 0 ? 'text-rose-700' : 'text-slate-400'">
                                    {{ Number(row.quantity_rejected) > 0 ? formatGoodsReceiptQty(row.quantity_rejected, row) : '—' }}
                                </dd>
                            </div>
                        </dl>
                        <p v-if="row.rejection_reason" class="text-xs text-rose-700">
                            Alasan ditolak: {{ row.rejection_reason }}
                        </p>
                    </article>
                </div>
            </section>
        </div>

        <template #footer-actions>
            <RouterLink
                v-if="canOpenFullDetail"
                :to="{ name: 'user.inventory.goods-receipts.detail', params: { id: receiptId } }"
                @click="handleOpenFullDetail"
                class="inline-flex items-center gap-2 rounded-xl bg-[#014BAA] hover:bg-[#013C89] px-4 py-2 text-sm font-medium text-white transition-colors"
            >
                <ExternalLink class="size-4" aria-hidden="true" />
                <span>Buka Detail Lengkap</span>
            </RouterLink>
        </template>
    </DocumentDetailModal>
</template>
