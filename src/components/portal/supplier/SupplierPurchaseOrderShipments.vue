<script setup>
import { computed } from 'vue'
import {
    AlertCircle,
    AlertTriangle,
    Ban,
    CheckCircle2,
    ChevronDown,
    FileCheck2,
    Layers,
    Loader2,
    MapPin,
    Package,
    Plus,
    RefreshCw,
    RotateCcw,
    Truck,
    Warehouse,
} from '@lucide/vue'
import BaseButton from '../../ui/BaseButton.vue'
import BaseTable from '../../ui/BaseTable.vue'
import StatusBadge from '../../ui/StatusBadge.vue'
import { formatDate, formatDateTime } from '../../../composables/useFormatter.js'
import { formatStockQuantity } from '../../../utils/stockQuantity.js'
import {
    computeReceiptStatus,
    formatDestinationLabel,
    FULFILLMENT_TYPE_LABELS,
    isPureServicePo,
    SHIPPING_PROGRESS_LABELS,
} from '../../../utils/purchaseOrderDestination.js'
import { evaluateShipmentEligibility } from '../../../utils/supplierPurchaseOrderShipment.js'

const props = defineProps({
    po: { type: Object, required: true },
    historyData: { type: Object, default: null },
    loading: { type: Boolean, default: false },
    error: { type: String, default: '' },
    loaded: { type: Boolean, default: false },
    pendingSnapshot: { type: Object, default: null },
    recoveryNote: { type: String, default: '' },
    recoveryConflict: { type: Boolean, default: false },
    cancellingId: { type: [Number, String], default: null },
})

defineEmits(['reload', 'open-create', 'open-retry', 'cancel-shipment'])

const summary = computed(() => props.historyData?.summary || props.po?.shipping_summary || null)
const shipments = computed(() => (Array.isArray(props.historyData?.shipments) ? props.historyData.shipments : []))
const pureService = computed(() => isPureServicePo(props.po))
const receivingDestination = computed(() =>
    props.historyData?.receiving_destination
    || props.po?.receiving_destination_snapshot
    || props.po?.receiving_destination
    || null
)

const eligibility = computed(() =>
    evaluateShipmentEligibility(props.po, {
        loaded: props.loaded,
        loading: props.loading,
        error: props.error,
        data: props.historyData,
    })
)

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

const progressLines = computed(() => {
    if (Array.isArray(summary.value?.lines) && summary.value.lines.length) {
        return summary.value.lines
    }
    return (props.po?.items || []).map((item) => ({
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
})

const progressColumns = [
    { key: 'material', label: 'Material / jasa', minWidth: '210px' },
    { key: 'ordered', label: 'Dipesan', align: 'right', minWidth: '105px' },
    { key: 'shipped', label: 'Terkirim', align: 'right', minWidth: '105px' },
    { key: 'remaining', label: 'Sisa kirim', align: 'right', minWidth: '105px' },
    { key: 'progress', label: 'Progres kirim', align: 'center', minWidth: '140px' },
]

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
    <section class="space-y-6 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6" aria-label="Tujuan penerimaan dan pengiriman PO">
        <!-- Pending Unconfirmed Retry Banner (Persisted in sessionStorage across refresh) -->
        <div
            v-if="pendingSnapshot"
            role="alert"
            class="flex flex-col justify-between gap-3 rounded-xl border p-4 text-sm sm:flex-row sm:items-center"
            :class="recoveryConflict
                ? 'border-rose-300 bg-rose-50 text-rose-950'
                : 'border-amber-300 bg-amber-50 text-amber-950'"
        >
            <div class="flex items-start gap-2.5 min-w-0">
                <AlertTriangle class="mt-0.5 size-4 shrink-0" :class="recoveryConflict ? 'text-rose-700' : 'text-amber-700'" aria-hidden="true" />
                <div class="min-w-0">
                    <p class="font-semibold">Pengiriman sebelumnya ({{ pendingSnapshot.payload?.delivery_note_number }}) belum terkonfirmasi</p>
                    <p v-if="recoveryNote" class="mt-0.5 text-xs font-medium" :class="recoveryConflict ? 'text-rose-800' : 'text-amber-900'">
                        {{ recoveryNote }}
                    </p>
                    <p v-else class="mt-0.5 text-xs text-amber-800">
                        Klik <strong>Coba Lagi</strong> untuk mengirim ulang dengan payload dan ID transaksi yang sama tanpa risiko duplikasi, atau <strong>Muat ulang riwayat</strong> untuk memeriksa status terbaru. Pencatatan kiriman baru dikunci sampai hasil ini terkonfirmasi.
                    </p>
                </div>
            </div>
            <div class="flex shrink-0 flex-wrap gap-2">
                <BaseButton variant="secondary" size="sm" :disabled="loading" @click="$emit('reload')">
                    <RefreshCw class="size-4" :class="{ 'animate-spin': loading }" />
                    Muat ulang riwayat
                </BaseButton>
                <BaseButton size="sm" @click="$emit('open-retry')">
                    <RotateCcw class="size-4" />
                    Coba Lagi
                </BaseButton>
            </div>
        </div>

        <!-- Physical Receiving Destination Card & Primary Shipment Action -->
        <div
            class="flex flex-col justify-between gap-4 rounded-xl border p-4 sm:flex-row sm:items-center"
            :class="pureService
                ? 'border-slate-200 bg-slate-50/70'
                : !receivingDestination || po.needs_destination_verification
                    ? 'border-amber-200 bg-amber-50/60'
                    : 'border-blue-200/80 bg-blue-50/40'"
        >
            <div class="flex items-start gap-3 min-w-0">
                <span
                    class="flex size-10 shrink-0 items-center justify-center rounded-xl border bg-white"
                    :class="pureService
                        ? 'border-slate-200 text-slate-600'
                        : !receivingDestination || po.needs_destination_verification
                            ? 'border-amber-200 text-amber-700'
                            : 'border-blue-200 text-[#014BAA]'"
                >
                    <Warehouse class="size-5" aria-hidden="true" />
                </span>
                <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-2">
                        <h3 class="text-sm font-bold text-slate-900">Tujuan Penerimaan Gudang</h3>
                        <span
                            v-if="pureService"
                            class="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-600"
                        >
                            PO jasa murni
                        </span>
                    </div>
                    <p v-if="pureService" class="mt-1 text-xs text-slate-600">
                        PO ini hanya berisi layanan/jasa sehingga tidak memerlukan pengiriman ke gudang.
                    </p>
                    <p v-else-if="receivingDestination && !po.needs_destination_verification" class="mt-1 text-sm font-semibold text-slate-900 break-words">
                        {{ formatDestinationLabel(receivingDestination) }}
                    </p>
                    <p v-else class="mt-1 text-xs font-medium text-amber-900">
                        Tujuan penerimaan gudang belum ditetapkan atau belum diverifikasi. Silakan hubungi tim Purchasing sebelum mengirim barang.
                    </p>
                    <p v-if="!eligibility.canRecord && eligibility.reason" class="mt-1.5 text-xs text-slate-600">
                        {{ eligibility.reason }}
                    </p>
                </div>
            </div>

            <div class="flex shrink-0 flex-wrap gap-2">
                <BaseButton
                    v-if="eligibility.canRecord && !pendingSnapshot"
                    size="sm"
                    @click="$emit('open-create')"
                >
                    <Plus class="size-4" />
                    Catat Pengiriman
                </BaseButton>
            </div>
        </div>

        <!-- 3-Dimension Status Strip -->
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="Status PO, progres pengiriman, dan penerimaan">
            <div class="rounded-xl border border-slate-200 bg-slate-50/40 p-3.5">
                <p class="text-xs font-medium text-slate-500">Status PO</p>
                <div class="mt-2">
                    <StatusBadge :status="po.status" :label="po.status_label" />
                </div>
            </div>

            <div class="rounded-xl border border-slate-200 bg-slate-50/40 p-3.5">
                <p class="text-xs font-medium text-slate-500">Progres Pengiriman Anda</p>
                <div class="mt-2 flex flex-wrap items-center gap-2">
                    <span class="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold" :class="shippingProgressTone">
                        {{ shippingProgressLabel }}
                    </span>
                    <span v-if="summary && (summary.active_shipment_count || summary.cancelled_shipment_count)" class="text-xs text-slate-500">
                        {{ summary.active_shipment_count || 0 }} aktif<template v-if="summary.cancelled_shipment_count"> · {{ summary.cancelled_shipment_count }} batal</template>
                    </span>
                </div>
            </div>

            <div class="rounded-xl border border-slate-200 bg-slate-50/40 p-3.5">
                <p class="text-xs font-medium text-slate-500">Penerimaan Gudang</p>
                <div class="mt-2">
                    <span class="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold" :class="receiptToneClass">
                        {{ receiptStatus.label }}
                    </span>
                </div>
            </div>
        </div>

        <!-- Per-Material Progress -->
        <div class="space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                    <Package class="size-4 text-[#014BAA]" aria-hidden="true" />
                    <h4 class="text-sm font-bold text-slate-900">Progres Pengiriman per Material</h4>
                </div>
                <span v-if="summary" class="text-xs text-slate-500">
                    {{ summary.goods_line_count ?? 0 }} barang<template v-if="summary.service_line_count"> · {{ summary.service_line_count }} jasa</template>
                </span>
            </div>

            <div class="hidden overflow-hidden rounded-xl border border-slate-200 sm:block">
                <BaseTable :columns="progressColumns" min-width="620px" label="Progres pengiriman per material">
                    <tr v-for="line in progressLines" :key="line.purchase_order_item_id">
                        <td>
                            <p class="font-medium text-slate-900">{{ line.item_name }}</p>
                            <span
                                class="mt-1 inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium"
                                :class="line.fulfillment_type === 'goods' ? 'bg-blue-50 text-[#014BAA]' : line.fulfillment_type === 'service' ? 'bg-slate-100 text-slate-600' : 'bg-amber-50 text-amber-800'"
                            >
                                {{ line.fulfillment_type_label || FULFILLMENT_TYPE_LABELS[line.fulfillment_type] || 'Belum diklasifikasi' }}
                            </span>
                        </td>
                        <td class="text-right tabular-nums whitespace-nowrap font-medium text-slate-900">
                            {{ formatStockQuantity(line.ordered_quantity, lineUnit(line)) }}
                        </td>
                        <td class="text-right tabular-nums whitespace-nowrap text-slate-700">
                            {{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.shipped_quantity, lineUnit(line)) : '—' }}
                        </td>
                        <td class="text-right tabular-nums whitespace-nowrap font-semibold text-[#014BAA]">
                            {{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.remaining_quantity, lineUnit(line)) : '—' }}
                        </td>
                        <td class="text-center whitespace-nowrap">
                            <span class="inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium" :class="lineProgressClass(line.line_shipping_progress)">
                                {{ line.line_shipping_progress_label || SHIPPING_PROGRESS_LABELS[line.line_shipping_progress] || '—' }}
                            </span>
                        </td>
                    </tr>
                </BaseTable>
            </div>

            <!-- Mobile Progress Cards -->
            <div class="space-y-3 sm:hidden">
                <article
                    v-for="line in progressLines"
                    :key="line.purchase_order_item_id"
                    class="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5"
                >
                    <div class="flex items-start justify-between gap-2">
                        <div class="min-w-0">
                            <p class="text-sm font-semibold text-slate-900 break-words">{{ line.item_name }}</p>
                            <span
                                class="mt-1 inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium"
                                :class="line.fulfillment_type === 'goods' ? 'bg-blue-50 text-[#014BAA]' : 'bg-slate-100 text-slate-600'"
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
                        <div>
                            <dt class="text-slate-500">Sisa</dt>
                            <dd class="mt-0.5 font-semibold text-[#014BAA] tabular-nums">{{ line.fulfillment_type === 'goods' ? formatStockQuantity(line.remaining_quantity, lineUnit(line)) : '—' }}</dd>
                        </div>
                    </dl>
                </article>
            </div>
        </div>

        <!-- Shipment History -->
        <div class="space-y-3 border-t border-slate-100 pt-5">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                    <Truck class="size-4 text-[#014BAA]" aria-hidden="true" />
                    <h4 class="text-sm font-bold text-slate-900">Riwayat Pengiriman</h4>
                    <span v-if="loaded && !error" class="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                        {{ shipments.length }} kiriman
                    </span>
                </div>
                <button
                    type="button"
                    :disabled="loading"
                    class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                    @click="$emit('reload')"
                >
                    <RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" />
                    Muat ulang
                </button>
            </div>

            <div
                v-if="loading && !loaded"
                role="status"
                class="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-8 text-sm text-slate-500"
            >
                <Loader2 class="size-4 animate-spin text-[#014BAA]" />
                <span>Memuat riwayat pengiriman…</span>
            </div>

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

            <div
                v-else-if="!shipments.length"
                role="status"
                class="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-5 py-6 text-center text-sm text-slate-500"
            >
                Belum ada catatan pengiriman untuk PO ini.
            </div>

            <div v-else class="space-y-3">
                <article
                    v-for="shipment in shipments"
                    :key="shipment.id"
                    class="rounded-xl border p-4 space-y-3"
                    :class="shipment.status === 'cancelled'
                        ? 'border-rose-200/80 bg-rose-50/30'
                        : 'border-slate-200 bg-white'"
                >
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

                        <div class="flex flex-wrap items-center gap-3">
                            <div class="text-left sm:text-right">
                                <p class="text-[11px] font-medium text-slate-500">Surat jalan</p>
                                <p class="font-mono text-xs font-semibold text-slate-900">{{ shipment.delivery_note_number || '—' }}</p>
                            </div>
                            <button
                                v-if="shipment.status === 'active'"
                                type="button"
                                :disabled="cancellingId !== null"
                                class="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-40 cursor-pointer"
                                @click="$emit('cancel-shipment', shipment)"
                            >
                                <Loader2 v-if="String(cancellingId) === String(shipment.id)" class="size-3.5 animate-spin" />
                                <Ban v-else class="size-3.5" />
                                Batalkan kiriman
                            </button>
                        </div>
                    </div>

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
                            <dt class="text-slate-500">Ekspedisi / resi</dt>
                            <dd class="mt-0.5 font-medium text-slate-800 break-words">
                                {{ [shipment.shipping_carrier, shipment.tracking_number].filter(Boolean).join(' · ') }}
                            </dd>
                        </div>
                        <div v-if="shipment.notes" class="sm:col-span-2 min-w-0">
                            <dt class="text-slate-500">Catatan pengiriman</dt>
                            <dd class="mt-0.5 whitespace-pre-line text-slate-700">{{ shipment.notes }}</dd>
                        </div>
                    </dl>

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

                    <details class="supplier-lots-disclosure rounded-lg border border-slate-200/90 bg-slate-50/40">
                        <summary class="flex cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 rounded-lg">
                            <span class="inline-flex items-center gap-1.5">
                                <Layers class="size-3.5 text-[#014BAA]" aria-hidden="true" />
                                <span>Rincian material & lot ({{ shipment.items?.length || 0 }} baris<template v-if="countShipmentLots(shipment)"> · {{ countShipmentLots(shipment) }} lot</template>)</span>
                            </span>
                            <ChevronDown class="supplier-lot-chevron size-4 shrink-0 text-slate-400 transition-transform" aria-hidden="true" />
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
                                <div v-if="sItem.lots?.length" class="divide-y divide-slate-100 rounded-lg border border-slate-100 bg-slate-50/60">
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
                                <p v-else class="text-xs italic text-slate-400">Tidak ada rincian lot dicatat untuk baris ini.</p>
                            </div>
                        </div>
                    </details>
                </article>
            </div>
        </div>
    </section>
</template>

<style scoped>
.supplier-lots-disclosure summary {
    list-style: none;
}
.supplier-lots-disclosure summary::-webkit-details-marker {
    display: none;
}
.supplier-lots-disclosure[open] > summary .supplier-lot-chevron {
    transform: rotate(180deg);
}
@media (prefers-reduced-motion: reduce) {
    .supplier-lot-chevron {
        transition: none;
    }
}
</style>
