<script setup>
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import {
    AlertCircle,
    Ban,
    CheckCircle2,
    ChevronDown,
    Eye,
    FileCheck2,
    Layers,
    Loader2,
    MapPin,
    Package,
    PackageCheck,
    RefreshCw,
    Truck,
} from '@lucide/vue'
import BaseButton from '../../ui/BaseButton.vue'
import BaseTable from '../../ui/BaseTable.vue'
import StatusBadge from '../../ui/StatusBadge.vue'
import { useAuthStore } from '../../../stores/auth.js'
import { formatDate, formatDateTime } from '../../../composables/useFormatter.js'
import { formatStockQuantity } from '../../../utils/stockQuantity.js'
import {
    canCreatePoGoodsReceipt,
    canReadPoGoodsReceipt,
} from '../../../services/poGoodsReceiptServices.js'
import {
    shipmentHasRemainingPhysical,
    summarizePoGoodsReceipt,
    summarizePoGoodsReceiptQc,
    summarizePurchaseOrderQcFromReceiptSummaries,
    hasPositiveScaled,
} from '../../../utils/poGoodsReceipt.js'
import {
    computeReceiptStatus,
    formatDestinationLabel,
    FULFILLMENT_TYPE_LABELS,
    isPureServicePo,
    SHIPPING_PROGRESS_LABELS,
} from '../../../utils/purchaseOrderDestination.js'

const props = defineProps({
    po: { type: Object, required: true },
    historyData: { type: Object, default: null },
    receiptSummaries: { type: Object, default: () => ({}) },
    receiptSummariesLoading: { type: Boolean, default: false },
    loading: { type: Boolean, default: false },
    error: { type: String, default: '' },
    loaded: { type: Boolean, default: false },
})

defineEmits(['reload'])

const authStore = useAuthStore()
const canCreateGr = computed(() => canCreatePoGoodsReceipt(authStore))
const canReadGr = computed(() => canReadPoGoodsReceipt(authStore))

const summary = computed(() => props.historyData?.summary || props.po?.shipping_summary || null)
const shipments = computed(() => (Array.isArray(props.historyData?.shipments) ? props.historyData.shipments : []))
const pureService = computed(() => isPureServicePo(props.po))
const isDraftLike = computed(() => ['draft', 'revision_requested', 'pending_approval', 'approved'].includes(props.po?.status))

const shippingProgressKey = computed(() =>
    summary.value?.shipping_progress
    || props.po?.shipping_progress
    || (pureService.value ? 'not_applicable' : 'not_shipped')
)

const shippingProgressLabel = computed(() =>
    summary.value?.shipping_progress_label
    || props.po?.shipping_progress_label
    || SHIPPING_PROGRESS_LABELS[shippingProgressKey.value]
    || 'Belum dikirim'
)

const shippingProgressTone = computed(() => {
    switch (shippingProgressKey.value) {
        case 'fully_shipped': return 'border-emerald-200 bg-emerald-50 text-emerald-700'
        case 'partially_shipped': return 'border-amber-200 bg-amber-50 text-amber-800'
        case 'not_applicable': return 'border-slate-200 bg-slate-100 text-slate-600'
        default: return 'border-blue-200 bg-blue-50 text-[#014BAA]'
    }
})

const receiptStatus = computed(() => computeReceiptStatus(props.po))

const receiptToneClass = computed(() => {
    if (receiptStatus.value.tone === 'emerald') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
    if (receiptStatus.value.tone === 'amber') return 'border-amber-200 bg-amber-50 text-amber-800'
    return 'border-slate-200 bg-slate-100 text-slate-600'
})

const poReceiptSummaryByPoItemId = computed(() => {
    const map = new Map()
    const summaries = Object.values(props.receiptSummaries || {})
    for (const entry of summaries) {
        for (const row of entry?.purchase_order_summary || []) {
            map.set(Number(row.purchase_order_item_id), row)
        }
        if (map.size > 0) break
    }
    return map
})

const hasAnyReceiptSummary = computed(() => poReceiptSummaryByPoItemId.value.size > 0)

const poQcSummaryByPoItemId = computed(() =>
    summarizePurchaseOrderQcFromReceiptSummaries(props.receiptSummaries)
)

const hasAnyQcOrReleaseBreakdown = computed(() => {
    for (const row of poQcSummaryByPoItemId.value.values()) {
        if (
            row.has_qc_activity
            || hasPositiveScaled(row.qc_failed_quantity)
            || hasPositiveScaled(row.quarantine_held_quantity)
            || hasPositiveScaled(row.released_quantity)
            || hasPositiveScaled(row.supplier_returned_quantity)
        ) {
            return true
        }
    }
    for (const rec of poReceiptSummaryByPoItemId.value.values()) {
        if (hasPositiveScaled(rec.quantity_supplier_returned)) {
            return true
        }
    }
    return false
})

const progressLines = computed(() => {
    const base = Array.isArray(summary.value?.lines) && summary.value.lines.length
        ? summary.value.lines
        : (props.po?.items || []).map((item) => ({
            purchase_order_item_id: item.id,
            item_name: item.item_name,
            fulfillment_type: item.fulfillment_type,
            fulfillment_type_label: item.fulfillment_type_label || FULFILLMENT_TYPE_LABELS[item.fulfillment_type] || null,
            unit_code: item.unit?.code || null,
            unit_name: item.unit?.name || 'Unit',
            ordered_quantity: item.ordered_quantity_decimal || String(item.quantity ?? '0'),
            shipped_quantity: '0.0000',
            remaining_quantity: item.fulfillment_type === 'goods' ? (item.ordered_quantity_decimal || String(item.quantity ?? '0')) : '0.0000',
            line_shipping_progress: item.fulfillment_type === 'goods' ? 'not_shipped' : 'not_applicable',
            line_shipping_progress_label: item.fulfillment_type === 'goods' ? 'Belum dikirim' : 'Tidak perlu pengiriman',
        }))

    return base.map((line) => {
        const rec = poReceiptSummaryByPoItemId.value.get(Number(line.purchase_order_item_id)) || null
        const qc = poQcSummaryByPoItemId.value.get(Number(line.purchase_order_item_id)) || null
        const poItemMatch = (props.po?.items || []).find((it) => Number(it.id) === Number(line.purchase_order_item_id))
        return {
            ...line,
            physical_received_quantity: rec?.received_quantity ?? null,
            accepted_quantity: rec?.accepted_quantity ?? (poItemMatch?.received_quantity != null ? String(poItemMatch.received_quantity) : null),
            rejected_quantity: rec?.rejected_quantity ?? null,
            po_fulfillment_remaining_quantity: rec?.remaining_quantity ?? null,
            qc_failed_quantity: qc?.qc_failed_quantity ?? '0.0000',
            quarantine_held_quantity: qc?.quarantine_held_quantity ?? '0.0000',
            released_quantity: qc?.released_quantity ?? '0.0000',
            supplier_returned_quantity: rec?.quantity_supplier_returned ?? qc?.supplier_returned_quantity ?? '0.0000',
        }
    })
})

const progressColumns = computed(() => {
    const cols = [
        { key: 'material', label: 'Material / jasa', minWidth: '200px' },
        { key: 'ordered', label: 'Dipesan', align: 'right', minWidth: '95px' },
        { key: 'shipped', label: 'Terkirim', align: 'right', minWidth: '95px' },
    ]
    if (hasAnyReceiptSummary.value) {
        cols.push(
            { key: 'physical', label: 'Fisik diperiksa', align: 'right', minWidth: '110px' },
            { key: 'accepted', label: 'Diterima baik (Progres PO)', align: 'right', minWidth: '125px' },
            { key: 'rejected', label: 'Ditolak bongkar', align: 'right', minWidth: '110px' },
        )
        if (hasAnyQcOrReleaseBreakdown.value) {
            cols.push(
                { key: 'qc_failed', label: 'Gagal QC', align: 'right', minWidth: '95px' },
                { key: 'quarantine', label: 'Karantina', align: 'right', minWidth: '95px' },
                { key: 'released', label: 'Sudah dilepas', align: 'right', minWidth: '105px' },
                { key: 'supplier_returned', label: 'Retur supplier', align: 'right', minWidth: '110px' },
            )
        }
        cols.push(
            { key: 'po_remaining', label: 'Sisa PO', align: 'right', minWidth: '100px' },
        )
    } else {
        cols.push({ key: 'remaining', label: 'Sisa kirim', align: 'right', minWidth: '105px' })
    }
    cols.push({ key: 'progress', label: 'Progres kirim', align: 'center', minWidth: '130px' })
    return cols
})

function getShipmentReceiptData(shipmentId) {
    return props.receiptSummaries?.[shipmentId] || null
}

function canRecordReceiptForShipment(shipment) {
    if (!canCreateGr.value) return false
    if (!props.po?.company_id) return false
    if (shipment?.status !== 'active') return false
    if (!['acknowledged', 'partially_received'].includes(props.po?.status)) return false
    const receiptData = getShipmentReceiptData(shipment.id)
    if (!receiptData) return false
    return shipmentHasRemainingPhysical(receiptData.shipment_summary)
}

function getShipmentReceiptsList(shipmentId) {
    const list = getShipmentReceiptData(shipmentId)?.goods_receipts
    return Array.isArray(list) ? list : []
}

function lineUnit(line) {
    return line?.unit_code || line?.unit_name || ''
}

function lineProgressClass(progress) {
    if (progress === 'fully_shipped') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
    if (progress === 'partially_shipped') return 'border-amber-200 bg-amber-50 text-amber-800'
    if (progress === 'not_applicable') return 'border-slate-200 bg-slate-100 text-slate-600'
    return 'border-slate-200 bg-white text-slate-600'
}

function countShipmentLots(shipment) {
    return (shipment.items || []).reduce((sum, item) => sum + (item.lots?.length || 0), 0)
}
</script>

<template>
    <div class="space-y-6">
        <!-- 3-Dimension Status Strip: PO Status vs Shipping Progress vs Warehouse Receipt -->
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="Ringkasan status PO, pengiriman, dan penerimaan">
            <div class="rounded-xl border border-slate-200 bg-white p-4">
                <p class="text-xs font-medium text-slate-500">Status PO</p>
                <div class="mt-2">
                    <StatusBadge :status="po.status" :label="po.status_label" />
                </div>
            </div>

            <div class="rounded-xl border border-slate-200 bg-white p-4">
                <p class="text-xs font-medium text-slate-500">Progres pengiriman supplier</p>
                <div class="mt-2 flex flex-wrap items-center gap-2">
                    <span class="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold" :class="shippingProgressTone">
                        {{ shippingProgressLabel }}
                    </span>
                    <span v-if="summary && (summary.active_shipment_count || summary.cancelled_shipment_count)" class="text-xs text-slate-500">
                        {{ summary.active_shipment_count || 0 }} aktif<template v-if="summary.cancelled_shipment_count"> · {{ summary.cancelled_shipment_count }} batal</template>
                    </span>
                </div>
            </div>

            <div class="rounded-xl border border-slate-200 bg-white p-4">
                <p class="text-xs font-medium text-slate-500">Penerimaan gudang (GR)</p>
                <div class="mt-2 flex flex-wrap items-center gap-2">
                    <span class="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold" :class="receiptToneClass">
                        {{ receiptStatus.label }}
                    </span>
                </div>
            </div>
        </div>

        <!-- Per-Material Shipping Progress -->
        <section class="space-y-3" aria-label="Progres pengiriman per material">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                    <Package class="size-4 text-[#014BAA]" aria-hidden="true" />
                    <h5 class="text-sm font-semibold text-slate-900">Progres pengiriman per material</h5>
                </div>
                <span v-if="summary" class="text-xs text-slate-500">
                    {{ summary.goods_line_count ?? 0 }} barang<template v-if="summary.service_line_count"> · {{ summary.service_line_count }} jasa</template><template v-if="summary.unclassified_line_count"> · {{ summary.unclassified_line_count }} belum diklasifikasi</template>
                </span>
            </div>

            <p v-if="hasAnyReceiptSummary" class="text-xs text-slate-500">
                Progres pemenuhan PO dihitung backend dari kuantitas <strong>Diterima baik</strong> saat bongkar (GR aktif). Penolakan saat bongkar tidak menambah progres PO, sedangkan hasil <strong>Gagal QC</strong>, stok di <strong>Karantina</strong>, dan kuantitas <strong>Sudah dilepas</strong> ditampilkan terpisah sebagai informasi pasca-penerimaan.
            </p>

            <div class="hidden overflow-hidden rounded-xl border border-slate-200 sm:block">
                <BaseTable :columns="progressColumns" :min-width="hasAnyQcOrReleaseBreakdown ? '1080px' : (hasAnyReceiptSummary ? '820px' : '640px')" label="Progres pengiriman per material">
                    <tr v-for="line in progressLines" :key="line.purchase_order_item_id">
                        <td>
                            <p class="font-medium text-slate-900">{{ line.item_name }}</p>
                            <div class="mt-1 flex flex-wrap items-center gap-1.5">
                                <span
                                    v-if="line.fulfillment_type === 'goods'"
                                    class="inline-flex rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-[#014BAA]"
                                >
                                    {{ line.fulfillment_type_label || 'Barang' }}
                                </span>
                                <span
                                    v-else-if="line.fulfillment_type === 'service'"
                                    class="inline-flex rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600"
                                >
                                    {{ line.fulfillment_type_label || 'Jasa' }}
                                </span>
                                <span
                                    v-else
                                    class="inline-flex rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800"
                                >
                                    Belum diklasifikasi
                                </span>
                            </div>
                        </td>
                        <td class="text-right tabular-nums whitespace-nowrap font-medium text-slate-900">
                            {{ formatStockQuantity(line.ordered_quantity, lineUnit(line)) }}
                        </td>
                        <td class="text-right tabular-nums whitespace-nowrap text-slate-700">
                            {{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.shipped_quantity, lineUnit(line)) : '—' }}
                        </td>
                        <template v-if="hasAnyReceiptSummary">
                            <td class="text-right tabular-nums whitespace-nowrap text-slate-700">
                                {{ line.fulfillment_type === 'goods' && line.physical_received_quantity != null ? formatStockQuantity(line.physical_received_quantity, lineUnit(line)) : '—' }}
                            </td>
                            <td class="text-right tabular-nums whitespace-nowrap font-semibold text-emerald-700">
                                {{ line.fulfillment_type === 'goods' && line.accepted_quantity != null ? formatStockQuantity(line.accepted_quantity, lineUnit(line)) : '—' }}
                            </td>
                            <td class="text-right tabular-nums whitespace-nowrap text-rose-700">
                                {{ line.fulfillment_type === 'goods' && line.rejected_quantity != null ? formatStockQuantity(line.rejected_quantity, lineUnit(line)) : '—' }}
                            </td>
                            <template v-if="hasAnyQcOrReleaseBreakdown">
                                <td class="text-right tabular-nums whitespace-nowrap text-rose-700">
                                    {{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.qc_failed_quantity, lineUnit(line)) : '—' }}
                                </td>
                                <td class="text-right tabular-nums whitespace-nowrap text-amber-800">
                                    {{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.quarantine_held_quantity, lineUnit(line)) : '—' }}
                                </td>
                                <td class="text-right tabular-nums whitespace-nowrap font-semibold text-emerald-700">
                                    {{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.released_quantity, lineUnit(line)) : '—' }}
                                </td>
                                <td class="text-right tabular-nums whitespace-nowrap font-semibold text-rose-800">
                                    {{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.supplier_returned_quantity, lineUnit(line)) : '—' }}
                                </td>
                            </template>
                            <td class="text-right tabular-nums whitespace-nowrap font-bold text-[#014BAA]">
                                {{ line.fulfillment_type === 'goods' && line.po_fulfillment_remaining_quantity != null ? formatStockQuantity(line.po_fulfillment_remaining_quantity, lineUnit(line)) : '—' }}
                            </td>
                        </template>
                        <td v-else class="text-right tabular-nums whitespace-nowrap font-semibold text-slate-900">
                            {{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.remaining_quantity, lineUnit(line)) : '—' }}
                        </td>
                        <td class="text-center whitespace-nowrap">
                            <span class="inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium" :class="lineProgressClass(line.line_shipping_progress)">
                                {{ line.line_shipping_progress_label || SHIPPING_PROGRESS_LABELS[line.line_shipping_progress] || '—' }}
                            </span>
                        </td>
                    </tr>
                    <tr v-if="!progressLines.length">
                        <td :colspan="progressColumns.length" class="py-8 text-center text-sm text-slate-500">Belum ada baris material pada PO ini.</td>
                    </tr>
                </BaseTable>
            </div>

            <!-- Mobile Cards for Per-Material Progress -->
            <div class="space-y-3 sm:hidden">
                <article
                    v-for="line in progressLines"
                    :key="line.purchase_order_item_id"
                    class="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
                >
                    <div class="flex items-start justify-between gap-2">
                        <div class="min-w-0">
                            <h6 class="text-sm font-semibold text-slate-900 break-words">{{ line.item_name }}</h6>
                            <span
                                class="mt-1 inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium"
                                :class="line.fulfillment_type === 'goods' ? 'bg-blue-50 text-[#014BAA]' : line.fulfillment_type === 'service' ? 'bg-slate-100 text-slate-600' : 'bg-amber-50 text-amber-800'"
                            >
                                {{ line.fulfillment_type_label || FULFILLMENT_TYPE_LABELS[line.fulfillment_type] || 'Belum diklasifikasi' }}
                            </span>
                        </div>
                        <span class="shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium" :class="lineProgressClass(line.line_shipping_progress)">
                            {{ line.line_shipping_progress_label || SHIPPING_PROGRESS_LABELS[line.line_shipping_progress] || '—' }}
                        </span>
                    </div>
                    <dl class="grid grid-cols-3 gap-2 border-t border-slate-100 pt-2.5 text-xs">
                        <div>
                            <dt class="text-slate-500">Dipesan</dt>
                            <dd class="mt-0.5 font-semibold text-slate-900 tabular-nums">{{ formatStockQuantity(line.ordered_quantity, lineUnit(line)) }}</dd>
                        </div>
                        <div>
                            <dt class="text-slate-500">Terkirim</dt>
                            <dd class="mt-0.5 font-semibold text-slate-700 tabular-nums">{{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.shipped_quantity, lineUnit(line)) : '—' }}</dd>
                        </div>
                        <div v-if="!hasAnyReceiptSummary">
                            <dt class="text-slate-500">Sisa kirim</dt>
                            <dd class="mt-0.5 font-semibold text-[#014BAA] tabular-nums">{{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.remaining_quantity, lineUnit(line)) : '—' }}</dd>
                        </div>
                        <template v-else>
                            <div>
                                <dt class="text-slate-500">Fisik diperiksa</dt>
                                <dd class="mt-0.5 font-semibold text-slate-800 tabular-nums">{{ line.fulfillment_type === 'goods' && line.physical_received_quantity != null ? formatStockQuantity(line.physical_received_quantity, lineUnit(line)) : '—' }}</dd>
                            </div>
                            <div>
                                <dt class="text-slate-500">Diterima baik</dt>
                                <dd class="mt-0.5 font-semibold text-emerald-700 tabular-nums">{{ line.fulfillment_type === 'goods' && line.accepted_quantity != null ? formatStockQuantity(line.accepted_quantity, lineUnit(line)) : '—' }}</dd>
                            </div>
                            <div>
                                <dt class="text-slate-500">Ditolak bongkar</dt>
                                <dd class="mt-0.5 font-semibold text-rose-700 tabular-nums">{{ line.fulfillment_type === 'goods' && line.rejected_quantity != null ? formatStockQuantity(line.rejected_quantity, lineUnit(line)) : '—' }}</dd>
                            </div>
                            <template v-if="hasAnyQcOrReleaseBreakdown">
                                <div>
                                    <dt class="text-slate-500">Gagal QC</dt>
                                    <dd class="mt-0.5 font-semibold text-rose-700 tabular-nums">{{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.qc_failed_quantity, lineUnit(line)) : '—' }}</dd>
                                </div>
                                <div>
                                    <dt class="text-slate-500">Karantina</dt>
                                    <dd class="mt-0.5 font-semibold text-amber-800 tabular-nums">{{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.quarantine_held_quantity, lineUnit(line)) : '—' }}</dd>
                                </div>
                                <div>
                                    <dt class="text-slate-500">Sudah dilepas</dt>
                                    <dd class="mt-0.5 font-semibold text-emerald-700 tabular-nums">{{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.released_quantity, lineUnit(line)) : '—' }}</dd>
                                </div>
                                <div>
                                    <dt class="text-slate-500">Retur supplier</dt>
                                    <dd class="mt-0.5 font-semibold text-rose-800 tabular-nums">{{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.supplier_returned_quantity, lineUnit(line)) : '—' }}</dd>
                                </div>
                            </template>
                            <div>
                                <dt class="text-slate-500">Sisa PO</dt>
                                <dd class="mt-0.5 font-bold text-[#014BAA] tabular-nums">{{ line.fulfillment_type === 'goods' && line.po_fulfillment_remaining_quantity != null ? formatStockQuantity(line.po_fulfillment_remaining_quantity, lineUnit(line)) : '—' }}</dd>
                            </div>
                        </template>
                    </dl>
                </article>
            </div>
        </section>

        <!-- Shipment History Section -->
        <section class="space-y-3" aria-label="Riwayat pengiriman supplier">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                    <Truck class="size-4 text-[#014BAA]" aria-hidden="true" />
                    <h5 class="text-sm font-semibold text-slate-900">Riwayat pengiriman supplier</h5>
                    <span v-if="loaded && !error" class="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                        {{ shipments.length }} kiriman
                    </span>
                </div>
                <button
                    v-if="loaded || error"
                    type="button"
                    :disabled="loading"
                    class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                    @click="$emit('reload')"
                >
                    <RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" />
                    Muat ulang
                </button>
            </div>

            <!-- State 1: Loading -->
            <div
                v-if="loading && !loaded"
                role="status"
                class="flex items-center justify-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-8 text-sm text-slate-500"
            >
                <Loader2 class="size-4 animate-spin text-[#014BAA]" />
                <span>Memuat riwayat pengiriman…</span>
            </div>

            <!-- State 2: Load Error -->
            <div
                v-else-if="error"
                role="alert"
                class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 space-y-3"
            >
                <div class="flex items-start gap-2.5">
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-rose-600" aria-hidden="true" />
                    <div>
                        <p class="font-semibold">Riwayat pengiriman belum berhasil dimuat</p>
                        <p class="mt-1 text-xs text-rose-700">{{ error }}</p>
                    </div>
                </div>
                <BaseButton variant="secondary" size="sm" :disabled="loading" @click="$emit('reload')">
                    <RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" />
                    Muat ulang
                </BaseButton>
            </div>

            <!-- State 3: Empty (Idle / Draft / Pure Service / No Shipments Yet) -->
            <div
                v-else-if="!shipments.length"
                role="status"
                class="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-5 py-6 text-center text-sm text-slate-500"
            >
                <template v-if="pureService">
                    PO jasa murni tidak memiliki pencatatan pengiriman barang fisik.
                </template>
                <template v-else-if="isDraftLike">
                    Riwayat pengiriman akan tersedia setelah PO diterbitkan dan dikonfirmasi oleh pemasok.
                </template>
                <template v-else>
                    Belum ada catatan pengiriman dari pemasok untuk PO ini.
                </template>
            </div>

            <!-- State 4: Populated Shipment Cards -->
            <div v-else class="space-y-3">
                <article
                    v-for="shipment in shipments"
                    :key="shipment.id"
                    class="rounded-xl border p-4 space-y-3 transition-colors"
                    :class="shipment.status === 'cancelled'
                        ? 'border-rose-200/80 bg-rose-50/30'
                        : 'border-slate-200 bg-white'"
                >
                    <!-- Shipment Header -->
                    <div class="flex flex-wrap items-start justify-between gap-3">
                        <div class="min-w-0 space-y-1">
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="font-mono text-sm font-bold text-slate-900">{{ shipment.shipment_number }}</span>
                                <span
                                    class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                                    :class="shipment.status === 'cancelled'
                                        ? 'border-rose-200 bg-rose-50 text-rose-700'
                                        : 'border-emerald-200 bg-emerald-50 text-emerald-700'"
                                >
                                    <Ban v-if="shipment.status === 'cancelled'" class="size-3" aria-hidden="true" />
                                    <CheckCircle2 v-else class="size-3" aria-hidden="true" />
                                    {{ shipment.status_label || (shipment.status === 'cancelled' ? 'Dibatalkan' : 'Aktif') }}
                                </span>
                                <span
                                    v-if="shipment.customs_document_number"
                                    class="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-[#014BAA]"
                                >
                                    <FileCheck2 class="size-3" aria-hidden="true" />
                                    No. BC referensi: {{ shipment.customs_document_number }}
                                </span>
                            </div>
                            <p class="text-xs text-slate-500">
                                Tanggal kirim: <strong class="font-medium text-slate-700">{{ formatDateTime(shipment.shipped_at || shipment.created_at) }}</strong>
                                <template v-if="shipment.estimated_arrival_date"> · Estimasi tiba: {{ formatDate(shipment.estimated_arrival_date) }}</template>
                            </p>
                        </div>

                        <div class="flex flex-wrap items-center gap-2 sm:justify-end">
                            <div class="text-left sm:text-right">
                                <p class="text-[11px] font-medium text-slate-500">Surat jalan</p>
                                <p class="font-mono text-xs font-semibold text-slate-900">{{ shipment.delivery_note_number || '—' }}</p>
                            </div>
                            <RouterLink
                                v-if="canRecordReceiptForShipment(shipment)"
                                :to="{ name: 'user.inventory.po-goods-receipts.record', params: { companyId: po.company_id, shipmentId: shipment.id } }"
                                class="inline-flex items-center gap-1.5 rounded-xl bg-[#014BAA] px-3 py-2 text-xs font-bold text-white hover:bg-blue-700 transition-colors"
                            >
                                <PackageCheck class="size-3.5" aria-hidden="true" />
                                <span>Catat Penerimaan PO</span>
                            </RouterLink>
                        </div>
                    </div>

                    <!-- Per-Shipment Destination Snapshot & Logistics -->
                    <dl class="grid grid-cols-1 gap-2.5 rounded-lg border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-xs sm:grid-cols-2">
                        <div class="min-w-0">
                            <dt class="flex items-center gap-1 text-slate-500">
                                <MapPin class="size-3.5 text-[#014BAA] shrink-0" aria-hidden="true" />
                                <span>Tujuan kiriman (snapshot)</span>
                            </dt>
                            <dd class="mt-0.5 font-medium text-slate-800 break-words">
                                {{ formatDestinationLabel(shipment.receiving_destination) }}
                            </dd>
                        </div>
                        <div v-if="shipment.shipping_carrier || shipment.tracking_number" class="min-w-0">
                            <dt class="text-slate-500">Kurir / nomor resi</dt>
                            <dd class="mt-0.5 font-medium text-slate-800 break-words">
                                {{ [shipment.shipping_carrier, shipment.tracking_number].filter(Boolean).join(' · ') }}
                            </dd>
                        </div>
                        <div v-if="shipment.notes" class="sm:col-span-2 min-w-0">
                            <dt class="text-slate-500">Catatan pengiriman</dt>
                            <dd class="mt-0.5 whitespace-pre-line text-slate-700">{{ shipment.notes }}</dd>
                        </div>
                    </dl>

                    <!-- Cancellation Reason Callout -->
                    <div
                        v-if="shipment.status === 'cancelled'"
                        class="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
                    >
                        <p class="font-semibold">
                            Kiriman dibatalkan<template v-if="shipment.cancelled_at"> pada {{ formatDateTime(shipment.cancelled_at) }}</template>
                        </p>
                        <p v-if="shipment.cancellation_reason" class="mt-0.5 text-rose-700">
                            Alasan: {{ shipment.cancellation_reason }}
                        </p>
                    </div>

                    <!-- Collapsible Material & Lot Details -->
                    <details class="shipment-lots-disclosure rounded-lg border border-slate-200/90 bg-slate-50/40">
                        <summary class="flex cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 rounded-lg">
                            <span class="inline-flex items-center gap-1.5">
                                <Layers class="size-3.5 text-[#014BAA]" aria-hidden="true" />
                                <span>Rincian material & lot ({{ shipment.items?.length || 0 }} baris<template v-if="countShipmentLots(shipment)"> · {{ countShipmentLots(shipment) }} lot</template>)</span>
                            </span>
                            <ChevronDown class="shipment-chevron size-4 shrink-0 text-slate-400 transition-transform" aria-hidden="true" />
                        </summary>
                        <div class="space-y-3 border-t border-slate-200/80 p-3.5">
                            <div
                                v-for="sItem in shipment.items"
                                :key="sItem.id"
                                class="rounded-lg border border-slate-200/80 bg-white p-3 space-y-2"
                            >
                                <div class="flex flex-wrap items-baseline justify-between gap-2">
                                    <p class="text-sm font-semibold text-slate-900">{{ sItem.item_name }}</p>
                                    <p class="text-sm font-bold text-[#014BAA] tabular-nums">
                                        {{ formatStockQuantity(sItem.quantity_shipped, sItem.unit_code || sItem.unit_name || '') }}
                                    </p>
                                </div>
                                <p v-if="sItem.notes" class="text-xs text-slate-500">Catatan: {{ sItem.notes }}</p>

                                <div v-if="sItem.lots?.length" class="space-y-1.5 pt-1">
                                    <p class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Rincian lot</p>
                                    <div class="divide-y divide-slate-100 rounded-lg border border-slate-100 bg-slate-50/60">
                                        <div
                                            v-for="lot in sItem.lots"
                                            :key="lot.id"
                                            class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                                        >
                                            <div class="min-w-0 space-y-0.5">
                                                <p class="font-mono font-semibold text-slate-800">{{ lot.lot_number }}</p>
                                                <p v-if="lot.manufacture_date || lot.expiry_date || lot.notes" class="text-[11px] text-slate-500">
                                                    <template v-if="lot.manufacture_date">Prod: {{ formatDate(lot.manufacture_date) }}</template>
                                                    <template v-if="lot.manufacture_date && lot.expiry_date"> · </template>
                                                    <template v-if="lot.expiry_date">Exp: {{ formatDate(lot.expiry_date) }}</template>
                                                    <template v-if="lot.notes"> · {{ lot.notes }}</template>
                                                </p>
                                            </div>
                                            <span class="font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                                                {{ formatStockQuantity(lot.quantity, sItem.unit_code || sItem.unit_name || '') }}
                                            </span>
                                        </div>
                                    </div>
                                </div>
                                <p v-else class="text-xs italic text-slate-400">Tidak ada rincian lot dicatat untuk baris ini.</p>
                            </div>
                        </div>
                    </details>

                    <!-- Per-Shipment Warehouse Receipt Summary & GR History -->
                    <div
                        v-if="getShipmentReceiptData(shipment.id)"
                        class="rounded-lg border border-blue-100 bg-blue-50/40 p-3.5 space-y-2.5 text-xs"
                    >
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <span class="font-bold text-slate-800">Status Penerimaan Gudang (Kiriman Ini)</span>
                            <div class="flex flex-wrap gap-2">
                                <span
                                    v-for="sSum in getShipmentReceiptData(shipment.id).shipment_summary || []"
                                    :key="sSum.purchase_order_shipment_item_id"
                                    class="rounded-md border border-blue-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 tabular-nums"
                                >
                                    {{ sSum.item_name }}: sisa fisik {{ formatStockQuantity(sSum.remaining_quantity, sSum.unit_code || sSum.unit_name || '') }}
                                </span>
                            </div>
                        </div>

                        <div v-if="getShipmentReceiptsList(shipment.id).length" class="space-y-1.5">
                            <div
                                v-for="gr in getShipmentReceiptsList(shipment.id)"
                                :key="gr.id"
                                class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-3 py-2"
                            >
                                <div class="space-y-0.5">
                                    <div class="flex flex-wrap items-center gap-1.5">
                                        <span class="font-mono font-bold text-slate-900">{{ gr.grn_number }}</span>
                                        <span
                                            class="rounded-full border px-2 py-0.5 text-[10px] font-semibold"
                                            :class="gr.status === 'cancelled'
                                                ? 'border-rose-200 bg-rose-50 text-rose-700'
                                                : 'border-emerald-200 bg-emerald-50 text-emerald-700'"
                                        >
                                            {{ gr.status === 'cancelled' ? 'Dibalikkan' : 'Selesai' }}
                                        </span>
                                        <span class="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                            BC: {{ summarizePoGoodsReceipt(gr).assignedBcCount }}/{{ summarizePoGoodsReceipt(gr).totalDetails }}
                                        </span>
                                        <span
                                            v-if="summarizePoGoodsReceiptQc(gr).qcRequiredDetailsCount > 0 || summarizePoGoodsReceiptQc(gr).hasActiveQcDocuments"
                                            class="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-medium text-amber-800"
                                        >
                                            QC: {{ summarizePoGoodsReceiptQc(gr).qcPassedDetailsCount }} lulus · {{ summarizePoGoodsReceiptQc(gr).quarantineDetailsCount }} karantina
                                        </span>
                                        <span class="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-[#014BAA]">
                                            Putaway / Pelepasan aktif: {{ summarizePoGoodsReceipt(gr).activeReleaseCount }}
                                        </span>
                                    </div>
                                    <p class="text-[11px] text-slate-500">Tanggal terima: {{ formatDate(gr.receipt_date) }}</p>
                                </div>

                                <RouterLink
                                    v-if="canReadGr"
                                    :to="{
                                        name: 'user.inventory.po-goods-receipts.detail',
                                        params: { companyId: po.company_id, receiptId: gr.id },
                                        query: { from: 'po', po_id: String(po.id) },
                                    }"
                                    class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-[#014BAA] hover:bg-blue-50"
                                >
                                    <Eye class="size-3.5" />
                                    <span>Lihat Detail GR</span>
                                </RouterLink>
                            </div>
                        </div>
                        <p v-else class="text-[11px] text-slate-500">Belum ada dokumen Goods Receipt PO untuk kiriman ini.</p>
                    </div>
                </article>
            </div>
        </section>
    </div>
</template>

<style scoped>
.shipment-lots-disclosure summary {
    list-style: none;
}
.shipment-lots-disclosure summary::-webkit-details-marker {
    display: none;
}
.shipment-lots-disclosure summary:focus-visible {
    outline: 2px solid #014baa;
    outline-offset: -2px;
}
.shipment-lots-disclosure[open] > summary .shipment-chevron {
    transform: rotate(180deg);
}
@media (prefers-reduced-motion: reduce) {
    .shipment-chevron {
        transition: none;
    }
}
</style>
