<script setup>
import { ref, computed, watch, nextTick } from 'vue'
import { RouterLink } from 'vue-router'
import {
    RefreshCw,
    Send,
    Pencil,
    Ban,
    ArrowUpRight,
    CalendarDays,
    Truck,
    Coins,
    Package,
    FileText,
    ReceiptText,
    Info,
    Wallet,
    MapPin,
    MessageSquareText,
    BadgeCheck,
    Warehouse,
    ShieldCheck,
    ArrowLeftRight,
    AlertTriangle,
    AlertCircle,
} from '@lucide/vue'
import {
    showPurchaseOrder,
    updatePurchaseOrder,
    cancelPurchaseOrder,
    getPurchaseOrderShipments,
} from '../../../services/purchaseOrderServices.js'
import {
    canReadPoReceiptSummary,
    getPoShipmentReceiptSummary,
} from '../../../services/poGoodsReceiptServices.js'
import { usePurchaseOrderActions } from '../../../composables/purchasing/usePurchaseOrderActions.js'
import { useAuthStore } from '../../../stores/auth.js'
import { showSuccess, showError, showPrompt } from '../../../utils/swal.js'
import { formatCurrency, formatDate, formatDateTime } from '../../../composables/useFormatter.js'
import { formatStockQuantity } from '../../../utils/stockQuantity.js'
import {
    canRedirectDestination,
    canShowVerifyDestination,
    canVerifyOrRedirectDestination,
    destinationSourceLabel,
    formatDestinationLabel,
    FULFILLMENT_TYPE_LABELS,
    getEditableClassificationLines,
    hasGoodsLines,
    hasUnclassifiedLines,
    isPureServicePo,
} from '../../../utils/purchaseOrderDestination.js'
import BaseButton from '../../ui/BaseButton.vue'
import BaseTable from '../../ui/BaseTable.vue'
import StatusBadge from '../../ui/StatusBadge.vue'
import DocumentWorkflowTracker from '../../approval/DocumentWorkflowTracker.vue'
import PurchaseOrderItemDetails from './PurchaseOrderItemDetails.vue'
import PurchaseOrderReceivingDestinationDialog from './PurchaseOrderReceivingDestinationDialog.vue'
import PurchaseOrderShipmentHistory from './PurchaseOrderShipmentHistory.vue'
import DocumentActivityTimeline from '../DocumentActivityTimeline.vue'

const props = defineProps({
    orderId: { type: [Number, String], required: true },
    initialTab: { type: String, default: 'items' },
    initialIssueError: { type: Object, default: null },
})
const emit = defineEmits(['changed'])
const authStore = useAuthStore()
const { issue: issueOrder } = usePurchaseOrderActions()

const po = ref(null)
const loading = ref(false)
const error = ref('')
const busy = ref(false)
const editing = ref(false)
const editForm = ref({})
const editSection = ref(null)
const editButton = ref(null)

const normalizeTab = (tab) => (['items', 'delivery', 'documents'].includes(tab) ? tab : 'items')
const activeTab = ref(normalizeTab(props.initialTab))
const tabs = [
    { id: 'items', label: 'Barang & biaya', icon: Package },
    { id: 'delivery', label: 'Pengiriman', icon: Truck },
    { id: 'documents', label: 'Dokumen & proses', icon: FileText },
]

// Destination & Shipment History state
const destinationDialogOpen = ref(false)
const destinationDialogMode = ref('draft')
const issueDestinationError = ref(props.initialIssueError || null)
const shipmentsData = ref(null)
const shipmentsLoading = ref(false)
const shipmentsError = ref('')
const shipmentsLoaded = ref(false)
const receiptSummaries = ref({})
const receiptSummariesLoading = ref(false)

const legacy = computed(() => ['pending_approval', 'revision_requested', 'rejected'].includes(po.value?.status))
const canEdit = computed(() => ['draft', 'revision_requested'].includes(po.value?.status))
const fromApprovedPr = computed(() => Boolean(po.value?.direct_requisition_id) || po.value?.items?.some(item => item.rfq_requisition_allocation_id))
const canIssue = computed(() => ['draft', 'approved'].includes(po.value?.status))
const canCancel = computed(() => ['draft', 'revision_requested', 'pending_approval', 'approved', 'issued'].includes(po.value?.status))
const hasPostIssueStatus = computed(() => ['issued', 'acknowledged', 'partially_received', 'completed', 'cancelled'].includes(po.value?.status))

const pureService = computed(() => isPureServicePo(po.value))
const poHasGoods = computed(() => hasGoodsLines(po.value))
const poHasUnclassified = computed(() => hasUnclassifiedLines(po.value))
const editableDraftClassifications = computed(() => getEditableClassificationLines(po.value, 'draft'))
const draftNeedsDestination = computed(() =>
    canEdit.value && !pureService.value && (!po.value?.receiving_location_id || poHasUnclassified.value)
)
const activeDestination = computed(() =>
    po.value?.receiving_destination_snapshot || po.value?.receiving_destination || null
)
const destinationBadgeText = computed(() =>
    destinationSourceLabel(
        po.value?.receiving_destination_snapshot?.resolved_from || po.value?.receiving_destination?.resolved_from,
        Boolean(po.value?.receiving_destination_snapshot)
    )
)
const canVerifyHistorical = computed(() => canShowVerifyDestination(po.value, authStore))
const hasVerifyPermission = computed(() => canVerifyOrRedirectDestination(authStore))
const shipmentsState = computed(() => ({
    loaded: shipmentsLoaded.value,
    loading: shipmentsLoading.value,
    error: shipmentsError.value,
    shipments: shipmentsData.value?.shipments || [],
    summary: shipmentsData.value?.summary || null,
}))
const canRedirect = computed(() => canRedirectDestination(po.value, authStore, shipmentsState.value))
const redirectWaitingForHistory = computed(() =>
    Boolean(
        po.value
        && hasVerifyPermission.value
        && ['issued', 'acknowledged'].includes(po.value.status)
        && po.value.receiving_location_id
        && po.value.receiving_destination_snapshot
        && poHasGoods.value
        && !shipmentsLoaded.value
    )
)

const money = value => formatCurrency(value, po.value?.currency || 'IDR')
const columns = [
    { key: 'item', label: 'Barang', minWidth: '240px' },
    { key: 'quantity', label: 'Jumlah', align: 'right' },
    { key: 'price', label: 'Harga satuan', align: 'right' },
    { key: 'subtotal', label: 'Subtotal', align: 'right' },
]

const nextAction = computed(() => {
    if (po.value?.needs_destination_verification) {
        return 'PO historis ini memerlukan verifikasi tujuan penerimaan sebelum pengiriman pertama dicatat.'
    }
    if (draftNeedsDestination.value) {
        return 'Pilih tujuan penerimaan pada tab Pengiriman sebelum menerbitkan PO ke pemasok.'
    }
    switch (po.value?.status) {
        case 'draft': case 'approved': return 'Pastikan barang, tujuan penerimaan, dan ketentuan sesuai, lalu terbitkan PO ke portal pemasok.'
        case 'issued': return 'PO sudah diterbitkan. Menunggu konfirmasi dari pemasok.'
        case 'acknowledged': return 'Pemasok sudah mengonfirmasi pesanan. Pantau progres dan riwayat pengiriman pada tab Pengiriman.'
        case 'partially_received': return 'Sebagian barang sudah diterima gudang. Pantau sisa pengiriman pada tab Pengiriman.'
        case 'completed': return 'Pesanan pembelian sudah selesai.'
        case 'cancelled': return 'Pesanan pembelian ini telah dibatalkan.'
        default: return 'Dokumen ini masih menggunakan proses lama. Periksa status pada Dokumen & proses.'
    }
})

let requestVersion = 0
let shipmentRequestVersion = 0
let receiptSummaryRequestVersion = 0

async function fetchReceiptSummaries(targetPo, shipmentsList) {
    const version = ++receiptSummaryRequestVersion
    receiptSummaries.value = {}
    if (!targetPo?.company_id || !canReadPoReceiptSummary(authStore)) return
    const list = Array.isArray(shipmentsList) ? shipmentsList : []
    if (!list.length) return

    receiptSummariesLoading.value = true
    try {
        const entries = await Promise.all(
            list.map(async (shipment) => {
                try {
                    const data = await getPoShipmentReceiptSummary(targetPo.company_id, shipment.id)
                    return [shipment.id, data]
                } catch {
                    return [shipment.id, null]
                }
            })
        )
        if (version !== receiptSummaryRequestVersion || String(po.value?.id) !== String(targetPo.id)) return
        const nextMap = {}
        entries.forEach(([id, data]) => {
            if (data) nextMap[id] = data
        })
        receiptSummaries.value = nextMap
    } finally {
        if (version === receiptSummaryRequestVersion) {
            receiptSummariesLoading.value = false
        }
    }
}

async function fetchShipments() {
    if (!po.value?.id || !hasPostIssueStatus.value) return
    const targetPoId = po.value.id
    const version = ++shipmentRequestVersion
    shipmentsLoading.value = true
    shipmentsError.value = ''
    try {
        const result = await getPurchaseOrderShipments(targetPoId)
        if (version !== shipmentRequestVersion || String(po.value?.id) !== String(targetPoId)) return
        shipmentsData.value = result?.data || result || null
        shipmentsLoaded.value = true
        fetchReceiptSummaries(po.value, shipmentsData.value?.shipments || [])
    } catch (err) {
        if (version !== shipmentRequestVersion || String(po.value?.id) !== String(targetPoId)) return
        shipmentsLoaded.value = false
        shipmentsError.value = err?.response?.data?.message || 'Gagal memuat riwayat pengiriman Purchase Order.'
    } finally {
        if (version === shipmentRequestVersion) {
            shipmentsLoading.value = false
        }
    }
}

async function fetchDetail() {
    const version = ++requestVersion
    loading.value = true
    error.value = ''
    try {
        const result = await showPurchaseOrder(props.orderId)
        if (version !== requestVersion) return
        po.value = result.data || result
        if (activeTab.value === 'delivery' && hasPostIssueStatus.value) {
            fetchShipments()
        }
    } catch (err) {
        if (version === requestVersion) error.value = err.response?.data?.message || 'Gagal memuat detail Purchase Order.'
    } finally {
        if (version === requestVersion) loading.value = false
    }
}

watch(
    () => props.orderId,
    () => {
        shipmentRequestVersion++
        receiptSummaryRequestVersion++
        po.value = null
        shipmentsData.value = null
        receiptSummaries.value = {}
        receiptSummariesLoading.value = false
        shipmentsLoading.value = false
        shipmentsError.value = ''
        shipmentsLoaded.value = false
        destinationDialogOpen.value = false
        issueDestinationError.value = props.initialIssueError || null
        activeTab.value = normalizeTab(props.initialTab)
        editing.value = false
        fetchDetail()
    },
    { immediate: true }
)

watch(
    () => props.initialTab,
    (tab) => {
        if (tab) activeTab.value = normalizeTab(tab)
    }
)

watch(
    () => props.initialIssueError,
    (err) => {
        if (err) {
            issueDestinationError.value = err
            activeTab.value = 'delivery'
        }
    }
)

watch(activeTab, (tab) => {
    if (tab === 'delivery' && po.value?.id && hasPostIssueStatus.value && !shipmentsLoaded.value && !shipmentsLoading.value) {
        fetchShipments()
    }
})

function openDestinationDialog(mode) {
    if (busy.value || loading.value) return
    destinationDialogMode.value = mode
    destinationDialogOpen.value = true
}

async function handleDestinationSaved({ mode, po: updatedPo }) {
    issueDestinationError.value = null
    if (updatedPo?.id) {
        po.value = updatedPo
    }
    await fetchDetail()
    if (hasPostIssueStatus.value) {
        await fetchShipments()
    }
    emit('changed')
    if (mode === 'verify') {
        await showSuccess('Tujuan diverifikasi', 'Tujuan penerimaan PO historis berhasil diverifikasi dan dikunci.')
    } else if (mode === 'redirect') {
        await showSuccess('Tujuan dialihkan', 'Tujuan penerimaan PO berhasil dialihkan dan tercatat di audit log.')
    } else {
        await showSuccess('Tujuan disimpan', 'Tujuan penerimaan draft PO berhasil diperbarui.')
    }
}

async function handleDestinationConflict({ message }) {
    destinationDialogOpen.value = false
    await fetchDetail()
    if (hasPostIssueStatus.value) {
        await fetchShipments()
    }
    emit('changed')
    await showError('Kondisi PO berubah', message || 'Tujuan penerimaan PO telah berubah di server. Data terbaru telah dimuat ulang.')
}

async function openEdit() {
    editForm.value = Object.fromEntries(['po_date', 'expected_delivery_date', 'payment_terms', 'shipping_cost', 'notes'].map(key => [key, po.value[key] ?? (key === 'shipping_cost' ? 0 : '')]))
    editing.value = true
    await nextTick()
    editSection.value?.querySelector('input')?.focus()
}
async function closeEdit() {
    if (busy.value) return
    editing.value = false
    await nextTick()
    editButton.value?.focus()
}
async function saveEdit() {
    if (busy.value) return
    busy.value = true
    try {
        const payload = fromApprovedPr.value
            ? { po_date: editForm.value.po_date || null, notes: editForm.value.notes }
            : { ...editForm.value, po_date: editForm.value.po_date || null, expected_delivery_date: editForm.value.expected_delivery_date || null, shipping_cost: Number(editForm.value.shipping_cost || 0) }
        await updatePurchaseOrder(props.orderId, payload)
        busy.value = false
        await closeEdit()
        await fetchDetail()
        emit('changed')
        await showSuccess('Ketentuan disimpan', 'Purchase Order berhasil diperbarui.')
    } catch (err) { showError(err.response?.data?.message || 'Gagal menyimpan ketentuan PO.') }
    finally { busy.value = false }
}
async function issue() {
    if (busy.value || loading.value) return
    busy.value = true
    try {
        const ok = await issueOrder(
            po.value,
            async () => {
                issueDestinationError.value = null
                await fetchDetail()
                emit('changed')
            },
            {
                directRedirect: true,
                onDestinationError: (parsed) => {
                    issueDestinationError.value = parsed
                    activeTab.value = 'delivery'
                },
            }
        )
        if (ok) {
            issueDestinationError.value = null
        }
    } catch (err) { showError(err.response?.data?.message || 'Gagal menerbitkan PO.') }
    finally { busy.value = false }
}
async function cancel() {
    if (busy.value || loading.value) return
    busy.value = true
    try {
        const result = await showPrompt({ title: 'Batalkan Purchase Order', text: 'Tuliskan alasan pembatalan pesanan ini.', placeholder: 'Alasan pembatalan', confirmText: 'Batalkan PO', isDestructive: true })
        if (!result.isConfirmed || !result.value?.trim()) return
        await cancelPurchaseOrder(props.orderId, result.value.trim())
        await fetchDetail()
        emit('changed')
        await showSuccess('PO dibatalkan', 'Pesanan pembelian berhasil dibatalkan.')
    } catch (err) { showError(err.response?.data?.message || 'Gagal membatalkan PO.') }
    finally { busy.value = false }
}
</script>

<template>
    <div class="po-detail space-y-6" :data-detail-busy="busy ? '' : undefined">
        <div v-if="error" role="alert" class="rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-800">
            <p>{{ error }}</p><BaseButton variant="secondary" size="sm" class="mt-3" :disabled="loading" @click="fetchDetail">Coba lagi</BaseButton>
        </div>
        <p v-if="loading && !po" role="status" class="py-16 text-center text-sm text-slate-500">Memuat detail pesanan…</p>
        <template v-if="po">
            <header class="space-y-4">
                <div class="flex items-start justify-between gap-4">
                    <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-3"><h3 class="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">{{ po.po_number }}</h3><StatusBadge :status="po.status" :label="po.status_label" /></div>
                        <p class="mt-2 text-base text-slate-600">{{ po.supplier?.name || 'Pemasok belum tersedia' }}</p>
                    </div>
                    <button type="button" class="shrink-0 rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-40" aria-label="Muat ulang detail PO" :disabled="loading || busy || editing" @click="fetchDetail"><RefreshCw class="size-4" :class="{ 'animate-spin': loading }" /></button>
                </div>
                <dl class="po-highlights grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div class="rounded-xl border border-slate-200 p-4"><dt class="flex items-center gap-2"><CalendarDays class="size-4 text-blue-700" aria-hidden="true" />Tanggal PO</dt><dd>{{ formatDate(po.po_date) }}</dd></div>
                    <div class="rounded-xl border border-slate-200 p-4"><dt class="flex items-center gap-2"><Truck class="size-4 text-blue-700" aria-hidden="true" />Target pengiriman</dt><dd>{{ formatDate(po.expected_delivery_date) }}</dd></div>
                    <div class="rounded-xl border border-blue-100 bg-blue-50/70 p-4"><dt class="flex items-center gap-2"><Coins class="size-4 text-blue-700" aria-hidden="true" />Total pesanan · {{ po.currency || 'IDR' }}</dt><dd class="text-lg! text-[#014baa]!">{{ money(po.total_amount) }}</dd></div>
                </dl>
                <div class="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                    <p role="status" class="po-status-note flex max-w-xl items-start gap-2 text-sm leading-relaxed text-slate-600"><Info class="mt-0.5 size-4 shrink-0 text-blue-600" aria-hidden="true" />{{ nextAction }}</p>
                    <div v-if="!editing" class="flex shrink-0 flex-wrap gap-2">
                        <button v-if="canEdit" ref="editButton" type="button" class="secondary-action" :disabled="busy || loading" @click="openEdit"><Pencil class="size-4" />Ubah ketentuan</button>
                        <BaseButton v-if="canIssue" size="sm" :disabled="busy || loading" @click="issue"><Send class="size-4" />Terbitkan PO</BaseButton>
                    </div>
                </div>
            </header>

            <section v-if="editing" ref="editSection" class="rounded-2xl border border-blue-100 bg-blue-50/30 p-5" aria-labelledby="po-edit-title">
                <h4 id="po-edit-title" class="text-base font-semibold text-slate-900">Ubah ketentuan pesanan</h4>
                <p v-if="fromApprovedPr" class="mt-2 text-sm text-slate-600">Harga, jumlah, pembayaran dan pengiriman mengikuti PR disetujui. Di sini Anda dapat mengubah tanggal PO dan catatan.</p>
                <form class="mt-5 space-y-4" @submit.prevent="saveEdit">
                    <fieldset :disabled="busy" class="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <label>Tanggal PO<input v-model="editForm.po_date" type="date" /></label>
                        <label v-if="!fromApprovedPr">Target pengiriman<input v-model="editForm.expected_delivery_date" type="date" /></label>
                        <label v-if="!fromApprovedPr">Syarat pembayaran<input v-model="editForm.payment_terms" maxlength="255" type="text" /></label>
                        <label v-if="!fromApprovedPr">Biaya pengiriman ({{ po.currency || 'IDR' }})<input v-model="editForm.shipping_cost" type="number" min="0" step="0.01" /></label>
                        <div v-if="!fromApprovedPr" class="sm:col-span-2 space-y-1.5">
                            <span class="block text-sm font-medium text-slate-600">Alamat pengiriman (read-only)</span>
                            <div
                                data-testid="po-edit-readonly-delivery-address"
                                class="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm leading-relaxed text-slate-800 whitespace-pre-line break-words select-text"
                            >
                                {{ po.delivery_address || 'Belum dicantumkan' }}
                            </div>
                            <p class="text-xs text-slate-500">Alamat pengiriman mengikuti dokumen sumber dan tidak dapat diubah manual.</p>
                        </div>
                        <label class="sm:col-span-2">Catatan tambahan<textarea v-model="editForm.notes" rows="2" maxlength="2000" /></label>
                    </fieldset>
                    <div class="flex flex-wrap justify-end gap-2"><button data-detail-cancel type="button" class="secondary-action" :disabled="busy" @click="closeEdit">Batal</button><BaseButton type="submit" size="sm" :disabled="busy">{{ busy ? 'Menyimpan…' : 'Simpan perubahan' }}</BaseButton></div>
                </form>
            </section>

            <nav class="flex gap-5 overflow-x-auto border-b border-slate-200" aria-label="Bagian detail PO">
                <button v-for="tab in tabs" :key="tab.id" type="button" class="po-tab inline-flex shrink-0 items-center gap-2 rounded-t-lg border-b-2 px-3 pb-3 pt-2 text-sm font-medium" :class="activeTab === tab.id ? 'border-[#014baa] bg-blue-50/70 text-[#014baa]' : 'border-transparent text-slate-500 hover:bg-slate-50 hover:text-slate-800'" :aria-current="activeTab === tab.id ? 'true' : undefined" @click="activeTab = tab.id">
                    <component :is="tab.icon" class="size-4" aria-hidden="true" />
                    <span>{{ tab.label }}</span>
                    <span
                        v-if="tab.id === 'delivery' && (draftNeedsDestination || po.needs_destination_verification || issueDestinationError?.isDestinationError)"
                        class="size-2 rounded-full"
                        :class="issueDestinationError?.isDestinationError ? 'bg-rose-500' : 'bg-amber-500'"
                        aria-hidden="true"
                    />
                </button>
            </nav>

            <section v-if="activeTab === 'items'" class="space-y-5" aria-label="Barang dan biaya pesanan">
                <div class="flex items-center gap-2"><Package class="size-5 text-blue-700" aria-hidden="true" /><h4 class="text-base font-semibold text-slate-900">Barang yang dipesan</h4><span class="rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-500">{{ po.items?.length || 0 }} item</span></div>
                <div class="hidden sm:block"><BaseTable :columns="columns" min-width="680px" label="Barang dalam Purchase Order">
                    <template v-for="item in po.items" :key="item.id">
                    <tr class="po-item-row">
                        <td>
                            <p class="font-medium text-slate-900">{{ item.item_name }}</p>
                            <div class="mt-1 flex flex-wrap items-center gap-2">
                                <span v-if="item.item?.code" class="text-xs text-slate-400">{{ item.item.code }}</span>
                                <span
                                    v-if="item.fulfillment_type === 'goods'"
                                    class="inline-flex rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-[#014BAA]"
                                >
                                    {{ item.fulfillment_type_label || FULFILLMENT_TYPE_LABELS.goods }}
                                </span>
                                <span
                                    v-else-if="item.fulfillment_type === 'service'"
                                    class="inline-flex rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600"
                                >
                                    {{ item.fulfillment_type_label || FULFILLMENT_TYPE_LABELS.service }}
                                </span>
                                <span
                                    v-else-if="item.fulfillment_type === null"
                                    class="inline-flex rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800"
                                >
                                    Perlu klasifikasi
                                </span>
                            </div>
                        </td>
                        <td class="text-right whitespace-nowrap tabular-nums">{{ formatStockQuantity(item.ordered_quantity_decimal || item.quantity, item.unit?.code || item.unit?.name || 'Unit') }}</td>
                        <td class="text-right whitespace-nowrap tabular-nums">{{ money(item.unit_price) }}</td>
                        <td class="text-right whitespace-nowrap font-medium tabular-nums text-slate-900">{{ money(item.subtotal) }}</td>
                    </tr>
                    <tr class="po-item-expansion"><td colspan="4"><PurchaseOrderItemDetails :item="item" /></td></tr>
                    </template>
                    <tr v-if="!po.items?.length"><td colspan="4" class="text-center text-slate-500">Belum ada barang dalam pesanan ini.</td></tr>
                </BaseTable></div>
                <div class="space-y-4 sm:hidden">
                    <article v-for="item in po.items" :key="item.id" class="rounded-xl border border-slate-200 p-4">
                        <div class="flex items-start justify-between gap-2">
                            <h5 class="font-medium text-slate-900">{{ item.item_name }}</h5>
                            <span
                                v-if="item.fulfillment_type === 'goods'"
                                class="shrink-0 rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-[#014BAA]"
                            >
                                {{ item.fulfillment_type_label || FULFILLMENT_TYPE_LABELS.goods }}
                            </span>
                            <span
                                v-else-if="item.fulfillment_type === 'service'"
                                class="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600"
                            >
                                {{ item.fulfillment_type_label || FULFILLMENT_TYPE_LABELS.service }}
                            </span>
                            <span
                                v-else-if="item.fulfillment_type === null"
                                class="shrink-0 rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800"
                            >
                                Perlu klasifikasi
                            </span>
                        </div>
                        <p v-if="item.item?.code" class="mt-1 text-xs text-slate-400">{{ item.item.code }}</p>
                        <dl class="my-4 grid grid-cols-2 gap-4"><div><dt>Jumlah</dt><dd>{{ formatStockQuantity(item.ordered_quantity_decimal || item.quantity, item.unit?.code || item.unit?.name || 'Unit') }}</dd></div><div><dt>Harga satuan</dt><dd>{{ money(item.unit_price) }}</dd></div><div class="col-span-2"><dt>Subtotal</dt><dd>{{ money(item.subtotal) }}</dd></div></dl>
                        <PurchaseOrderItemDetails :item="item" />
                    </article>
                    <p v-if="!po.items?.length" class="py-6 text-center text-sm text-slate-500">Belum ada barang dalam pesanan ini.</p>
                </div>
                <div class="po-cost-card rounded-xl border border-slate-200/80 bg-slate-50/70 p-5"><h4 class="mb-4 flex items-center gap-2 text-sm font-semibold text-slate-800"><ReceiptText class="size-4 text-blue-700" aria-hidden="true" />Ringkasan biaya</h4><dl class="cost-summary space-y-3 text-sm">
                    <div><dt>Subtotal barang</dt><dd>{{ money(po.subtotal) }}</dd></div>
                    <div v-if="Number(po.discount_amount)"><dt>Diskon</dt><dd>− {{ money(po.discount_amount) }}</dd></div>
                    <div><dt>Pajak ({{ Number(po.tax_rate || 0) }}%)</dt><dd>{{ money(po.tax_amount) }}</dd></div>
                    <div><dt>Biaya pengiriman</dt><dd>{{ money(po.shipping_cost) }}</dd></div>
                    <div class="rounded-xl bg-blue-50 p-4"><dt class="font-semibold text-slate-900!">Total pesanan</dt><dd class="text-base! text-[#014baa]!">{{ money(po.total_amount) }}</dd></div>
                </dl></div>
            </section>

            <section v-else-if="activeTab === 'delivery'" class="space-y-6" aria-label="Pengiriman dan ketentuan">
                <!-- Issue 422 Validation Banner -->
                <div
                    v-if="issueDestinationError?.isDestinationError"
                    role="alert"
                    class="flex flex-col justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 sm:flex-row sm:items-center"
                >
                    <div class="flex items-start gap-2.5 min-w-0">
                        <AlertCircle class="mt-0.5 size-4 shrink-0 text-rose-600" aria-hidden="true" />
                        <div class="min-w-0 space-y-1">
                            <p class="font-semibold">PO belum dapat diterbitkan — tujuan penerimaan perlu diperbaiki</p>
                            <p class="text-xs leading-relaxed text-rose-800">{{ issueDestinationError.summaryMessage }}</p>
                        </div>
                    </div>
                    <BaseButton
                        v-if="canEdit"
                        size="sm"
                        class="shrink-0"
                        @click="openDestinationDialog('draft')"
                    >
                        Perbaiki tujuan
                    </BaseButton>
                </div>

                <!-- Physical Receiving Destination Card (Separated from Commercial Delivery Address) -->
                <article
                    aria-label="Tujuan penerimaan fisik gudang"
                    class="rounded-xl border p-5 space-y-4"
                    :class="po.needs_destination_verification || draftNeedsDestination
                        ? 'border-amber-200 bg-amber-50/60'
                        : pureService
                            ? 'border-slate-200 bg-slate-50/70'
                            : 'border-blue-200/80 bg-blue-50/40'"
                >
                    <div class="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                        <div class="flex items-start gap-3 min-w-0">
                            <span
                                class="flex size-10 shrink-0 items-center justify-center rounded-xl border"
                                :class="po.needs_destination_verification || draftNeedsDestination
                                    ? 'border-amber-200 bg-white text-amber-700'
                                    : pureService
                                        ? 'border-slate-200 bg-white text-slate-600'
                                        : 'border-blue-200 bg-white text-[#014BAA]'"
                            >
                                <AlertTriangle v-if="po.needs_destination_verification || draftNeedsDestination" class="size-5" aria-hidden="true" />
                                <Warehouse v-else class="size-5" aria-hidden="true" />
                            </span>
                            <div class="min-w-0">
                                <div class="flex flex-wrap items-center gap-2">
                                    <h4 class="text-sm font-bold text-slate-900">Tujuan penerimaan gudang</h4>
                                    <span
                                        v-if="pureService"
                                        class="inline-flex rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-700"
                                    >
                                        PO jasa murni
                                    </span>
                                    <span
                                        v-else-if="po.needs_destination_verification"
                                        class="inline-flex rounded-full border border-amber-300 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-amber-800"
                                    >
                                        Perlu verifikasi historis
                                    </span>
                                    <span
                                        v-else-if="activeDestination"
                                        class="inline-flex rounded-full border border-blue-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-[#014BAA]"
                                    >
                                        {{ destinationBadgeText }}
                                    </span>
                                </div>

                                <p v-if="pureService" class="mt-1.5 text-sm text-slate-600">
                                    Seluruh baris PO bertipe Jasa. PO dapat diterbitkan tanpa tujuan lokasi gudang.
                                </p>
                                <p v-else-if="po.needs_destination_verification" class="mt-1.5 text-sm text-amber-900">
                                    PO historis ini belum memiliki tujuan penerimaan fisik terverifikasi{{ poHasUnclassified ? ' dan masih memiliki baris yang perlu dikonfirmasi klasifikasinya' : '' }}.
                                </p>
                                <p v-else-if="activeDestination" class="mt-1.5 text-sm font-semibold text-slate-900 break-words">
                                    {{ formatDestinationLabel(activeDestination) }}
                                </p>
                                <p v-else class="mt-1.5 text-sm text-amber-900">
                                    Belum ada gudang dan lokasi Penerimaan terpilih. Lengkapi tujuan sebelum menerbitkan PO.
                                </p>

                                <p
                                    v-if="po.receiving_destination_verified_at"
                                    class="mt-1 text-xs text-slate-500"
                                >
                                    Diverifikasi {{ formatDateTime(po.receiving_destination_verified_at) }}<template v-if="po.receiving_destination_verified_by_user?.name"> oleh {{ po.receiving_destination_verified_by_user.name }}</template>
                                </p>
                                <p
                                    v-if="po.needs_destination_verification && !canVerifyHistorical"
                                    class="mt-1.5 text-xs text-amber-800"
                                >
                                    Memerlukan izin <code class="rounded bg-amber-100 px-1 py-0.5 font-mono text-[11px]">purchase-orders.destination.verify</code> untuk memverifikasi tujuan PO historis.
                                </p>
                                <p
                                    v-if="redirectWaitingForHistory && shipmentsError"
                                    class="mt-1.5 text-xs text-slate-600"
                                >
                                    Aksi pengalihan tujuan tersedia setelah riwayat pengiriman berhasil dimuat.
                                </p>
                            </div>
                        </div>

                        <!-- Contextual Destination Actions -->
                        <div class="flex shrink-0 flex-wrap gap-2">
                            <BaseButton
                                v-if="canEdit && (!pureService || editableDraftClassifications.length)"
                                :variant="draftNeedsDestination ? 'primary' : 'secondary'"
                                size="sm"
                                :disabled="busy || loading"
                                @click="openDestinationDialog('draft')"
                            >
                                <MapPin class="size-4" aria-hidden="true" />
                                {{ pureService
                                    ? 'Ubah klasifikasi'
                                    : activeDestination
                                        ? 'Ubah tujuan'
                                        : 'Pilih tujuan penerimaan' }}
                            </BaseButton>

                            <BaseButton
                                v-if="canVerifyHistorical"
                                size="sm"
                                :disabled="busy || loading"
                                @click="openDestinationDialog('verify')"
                            >
                                <ShieldCheck class="size-4" aria-hidden="true" />
                                Verifikasi tujuan
                            </BaseButton>

                            <BaseButton
                                v-if="canRedirect"
                                variant="secondary"
                                size="sm"
                                :disabled="busy || loading"
                                @click="openDestinationDialog('redirect')"
                            >
                                <ArrowLeftRight class="size-4" aria-hidden="true" />
                                Alihkan tujuan
                            </BaseButton>
                        </div>
                    </div>
                </article>

                <!-- Shipping Progress & Supplier Shipment History -->
                <PurchaseOrderShipmentHistory
                    :po="po"
                    :history-data="shipmentsData"
                    :receipt-summaries="receiptSummaries"
                    :receipt-summaries-loading="receiptSummariesLoading"
                    :loading="shipmentsLoading"
                    :error="shipmentsError"
                    :loaded="shipmentsLoaded"
                    @reload="fetchShipments"
                />

                <!-- Commercial Delivery Terms & Vendor Acknowledgement -->
                <div class="space-y-4 border-t border-slate-200 pt-5">
                    <h4 class="text-base font-semibold text-slate-900">Pengiriman & pembayaran (komersial)</h4>
                    <dl class="po-info-grid grid grid-cols-1 gap-5 rounded-xl border border-slate-200/80 bg-white p-5 sm:grid-cols-2">
                        <div><dt><Truck class="size-4" aria-hidden="true" />Target pengiriman</dt><dd>{{ formatDate(po.expected_delivery_date) }}</dd></div>
                        <div><dt><Wallet class="size-4" aria-hidden="true" />Syarat pembayaran</dt><dd>{{ po.payment_terms || 'Belum dicantumkan' }}</dd></div>
                        <div class="sm:col-span-2 sm:border-t sm:border-slate-100 sm:pt-4"><dt><MapPin class="size-4" aria-hidden="true" />Alamat tujuan (komersial)</dt><dd class="whitespace-pre-line break-words select-text">{{ po.delivery_address || 'Belum dicantumkan' }}</dd></div>
                        <div class="sm:col-span-2 sm:border-t sm:border-slate-100 sm:pt-4"><dt><MessageSquareText class="size-4" aria-hidden="true" />Catatan pesanan</dt><dd class="whitespace-pre-line">{{ po.notes || 'Tidak ada catatan tambahan.' }}</dd></div>
                    </dl>
                    <div class="rounded-xl border border-slate-200/80 bg-slate-50/70 p-5"><h5 class="flex items-center gap-2 font-medium text-slate-900"><BadgeCheck class="size-4 text-blue-700" aria-hidden="true" />Konfirmasi pemasok</h5><p class="mt-2 text-sm text-slate-600">{{ po.acknowledged_at ? `${po.acknowledged_by_name || 'Pemasok'} · ${formatDateTime(po.acknowledged_at)}` : 'Belum ada konfirmasi dari pemasok.' }}</p><p v-if="po.vendor_notes" class="mt-3 whitespace-pre-line text-sm text-slate-600">{{ po.vendor_notes }}</p></div>
                </div>
            </section>

            <section v-else class="space-y-6" aria-label="Dokumen dan proses pesanan">
                <div><h4 class="text-base font-semibold text-slate-900">Dokumen sumber</h4><p class="mt-1 text-sm text-slate-500">Persetujuan pengadaan dilakukan pada PR asal.</p></div>
                <dl class="po-info-grid grid grid-cols-1 gap-5 rounded-xl border border-slate-200/80 bg-white p-5 sm:grid-cols-2">
                    <div><dt>Tender RFQ</dt><dd><RouterLink v-if="po.rfq" :to="{ name: 'user.purchasing.rfq.detail', params: { id: po.rfq.id } }" class="inline-flex items-center gap-1 text-[#014baa] hover:underline">{{ po.rfq.rfq_number }}<ArrowUpRight class="size-4" /></RouterLink><span v-else>—</span></dd><p v-if="po.rfq?.title" class="mt-1 text-sm text-slate-500">{{ po.rfq.title }}</p></div>
                    <div><dt>Penawaran pemasok</dt><dd>{{ po.supplier_quotation?.quotation_number || '—' }}</dd><p v-if="po.supplier_quotation?.vendor_quotation_reference" class="mt-1 text-sm text-slate-500">Ref: {{ po.supplier_quotation.vendor_quotation_reference }}</p></div>
                    <div><dt>Rencana pengadaan</dt><dd>{{ po.procurement_plan?.pp_number || '—' }}</dd></div>
                    <div><dt>Kode pemasok</dt><dd>{{ po.supplier?.supplier_code || '—' }}</dd></div>
                </dl>
                <div class="border-t border-slate-100 pt-5"><h4 class="mb-4 font-semibold text-slate-900">Jejak proses</h4>
                    <ol class="space-y-4 border-l-2 border-slate-100 pl-5 text-sm"><li><p class="font-medium text-slate-800">PO dibuat</p><p class="mt-1 text-slate-500">{{ formatDateTime(po.created_at) }} · {{ po.created_by_user?.name || 'Pengguna' }}</p></li><li><p class="font-medium text-slate-800">Diterbitkan ke pemasok</p><p class="mt-1 text-slate-500">{{ po.issued_at ? formatDateTime(po.issued_at) : 'Belum diterbitkan' }}</p></li><li><p class="font-medium text-slate-800">Konfirmasi pemasok</p><p class="mt-1 text-slate-500">{{ po.acknowledged_at ? `${formatDateTime(po.acknowledged_at)} · ${po.acknowledged_by_name || 'Pemasok'}` : 'Belum dikonfirmasi' }}</p></li></ol>
                </div>
                <p v-if="po.rejection_reason" class="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">Catatan keputusan: {{ po.rejection_reason }}</p>
                <DocumentWorkflowTracker v-if="legacy" document-type="purchase_order" :document-id="po.id" title="Riwayat approval lama" hide-if-empty />
                <DocumentActivityTimeline
                    v-if="po?.id"
                    document-type="purchase_order"
                    :document-id="po.id"
                    :active="activeTab === 'documents'"
                    subtitle="Perubahan data Purchase Order dan item barangnya secara kronologis."
                />
                <div v-if="canCancel" class="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-5"><p class="text-sm text-slate-500">Batalkan jika pesanan tidak dilanjutkan. Alasan wajib diisi.</p><button type="button" class="inline-flex items-center gap-2 rounded-xl border border-rose-200 px-4 py-2 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-40" :disabled="busy || loading || editing" @click="cancel"><Ban class="size-4" />Batalkan PO</button></div>
            </section>

            <!-- Receiving Destination Dialog (Draft / Verify Historical / Redirect) -->
            <PurchaseOrderReceivingDestinationDialog
                v-model:open="destinationDialogOpen"
                :mode="destinationDialogMode"
                :po="po"
                :initial-field-errors="issueDestinationError?.fieldErrors || {}"
                @saved="handleDestinationSaved"
                @conflict="handleDestinationConflict"
            />
        </template>
    </div>
</template>

<style scoped>
.po-detail { overflow-wrap: anywhere; }
.po-status-note { border-left: 3px solid #93b9eb; border-radius: 0 10px 10px 0; background: #f5f8fd; padding: 10px 12px; }
.po-highlights > div { background: #ffffff; }
.po-highlights > div:last-child { background: #eff6ff; border-color: #bfdbfe; }
.po-item-row:hover { background: #f8faff; }
.po-item-expansion > td { padding-top: 0; }
.po-item-expansion :deep(.po-item-details) { margin-top: 0; }
dt { font-size: 0.875rem; color: #64748b; }
dd { margin-top: 5px; font-size: 0.875rem; font-weight: 500; color: #0f172a; }
button, summary { cursor: pointer; }
.po-item-row > td { vertical-align: top; }
.po-highlights > div, .po-tab { transition: background-color 160ms ease, border-color 160ms ease; }
.po-highlights > div:hover { border-color: #b5ccec; }
.po-tab:focus-visible { outline: 2px solid #014baa; outline-offset: -2px; }
.po-info-grid > div { min-width: 0; }
.po-info-grid dt { display: flex; align-items: center; gap: 8px; }
.po-info-grid dt svg { flex-shrink: 0; color: #014baa; }
@media (prefers-reduced-motion: reduce) { .po-highlights > div, .po-tab { transition: none; } }
button:disabled { cursor: not-allowed; }
.secondary-action { display: inline-flex; align-items: center; justify-content: center; gap: 8px; border: 1px solid #cbd5e1; border-radius: 12px; background: white; padding: 8px 16px; color: #334155; font-size: 0.875rem; font-weight: 500; }
.secondary-action:hover { background: #f8fafc; }
.secondary-action:disabled { opacity: 0.4; }
label { display: block; font-size: 0.875rem; font-weight: 500; color: #475569; }
input, textarea { display: block; width: 100%; margin-top: 8px; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 10px; background: white; color: #0f172a; font-weight: 400; }
.cost-summary > div { display: flex; align-items: baseline; justify-content: space-between; gap: 24px; }
.cost-summary dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; }
</style>
