<script setup>
import { ref, computed, watch } from 'vue'
import { useRoute, useRouter, RouterLink } from 'vue-router'
import {
    ArrowLeft,
    PackageCheck,
    MapPin,
    FileCheck2,
    AlertTriangle,
    RefreshCw,
    Plus,
    Trash2,
    Loader2,
    Lock,
    CheckCircle2,
} from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
import { useAuthStore } from '../../stores/auth.js'
import {
    canCreatePoGoodsReceipt,
    getPoShipmentReceiptSummary,
    createPoGoodsReceipt,
} from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { generateUuidV4 } from '../../utils/uuid.js'
import { todayWibDateString } from '../../utils/stockQuantity.js'
import { formatDestinationLabel } from '../../utils/purchaseOrderDestination.js'
import { formatScaledQuantity } from '../../utils/supplierPurchaseOrderShipment.js'
import {
    buildInitialReceiptItems,
    parseNonNegativeDecimalInput,
    validateAndBuildPoReceiptPayload,
    isUnknownSubmitOutcome,
    savePendingActionSnapshot,
    loadPendingActionSnapshot,
    clearPendingActionSnapshot,
    shipmentHasRemainingPhysical,
    formatDetailQuantity,
} from '../../utils/poGoodsReceipt.js'
import { showToast } from '../../utils/swal.js'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const companyId = computed(() => Number(route.params.companyId || 0))
const shipmentId = computed(() => Number(route.params.shipmentId || 0))
const canCreate = computed(() => canCreatePoGoodsReceipt(authStore))

const loading = ref(false)
const loadError = ref('')
const summary = ref(null)

const receiptDate = ref(todayWibDateString())
const deliveryNoteNumber = ref('')
const shippingCarrier = ref('')
const notes = ref('')
const formItems = ref([])

const submitting = ref(false)
const fieldErrors = ref({})
const generalError = ref('')
const pendingSnapshot = ref(null)
const createdReceipt = ref(null)

let loadRequestToken = 0
let submitContextToken = 0

const recoveryContext = computed(() => ({
    kind: 'create_po_gr',
    userId: authStore.user?.id,
    companyId: companyId.value,
    resourceId: shipmentId.value,
}))

const shipment = computed(() => summary.value?.shipment || null)
const purchaseOrder = computed(() => summary.value?.purchase_order || null)
const shipmentSummary = computed(() => summary.value?.shipment_summary || [])
const poSummary = computed(() => summary.value?.purchase_order_summary || [])

const canRecordThisShipment = computed(() => {
    if (!canCreate.value || !shipment.value || !purchaseOrder.value) return false
    if (shipment.value.status !== 'active') return false
    if (!['acknowledged', 'partially_received'].includes(purchaseOrder.value.status)) return false
    return shipmentHasRemainingPhysical(shipmentSummary.value)
})

function detailPhysicalPreview(item, detail) {
    const acc = parseNonNegativeDecimalInput(detail.quantity_accepted, { allowsFraction: item.allows_fraction })
    const rej = parseNonNegativeDecimalInput(detail.quantity_rejected, { allowsFraction: item.allows_fraction })
    if (!acc.valid || !rej.valid) return '—'
    return formatScaledQuantity(acc.scaled + rej.scaled, item.unit_code || item.unit_name)
}

function addManualLotRow(item) {
    if (pendingSnapshot.value || item.has_supplier_lots) return
    item.details.push({
        key: `manual-${item.purchase_order_shipment_item_id}-${Date.now()}-${Math.random()}`,
        purchase_order_shipment_item_lot_id: null,
        lot_number: '',
        manufacture_date: '',
        expiry_date: '',
        remaining_quantity: item.remaining_quantity,
        quantity_accepted: '',
        quantity_rejected: '0',
        rejection_reason: '',
        notes: '',
    })
}

function removeManualLotRow(item, idx) {
    if (pendingSnapshot.value || item.details.length <= 1) return
    item.details.splice(idx, 1)
}

function hydrateRecoverySnapshot() {
    const snap = loadPendingActionSnapshot(recoveryContext.value)
    pendingSnapshot.value = snap
    if (!snap?.payload) return

    receiptDate.value = snap.payload.receipt_date || todayWibDateString()
    deliveryNoteNumber.value = snap.payload.delivery_note_number || ''
    shippingCarrier.value = snap.payload.shipping_carrier || ''
    notes.value = snap.payload.notes || ''

    const payloadByShipItemId = new Map(
        (snap.payload.items || []).map((i) => [Number(i.purchase_order_shipment_item_id), i])
    )
    formItems.value.forEach((item) => {
        const savedItem = payloadByShipItemId.get(Number(item.purchase_order_shipment_item_id))
        if (!savedItem) return
        if (item.has_supplier_lots) {
            const byLotId = new Map(
                (savedItem.details || []).map((d) => [Number(d.purchase_order_shipment_item_lot_id), d])
            )
            item.details.forEach((row) => {
                const savedDetail = byLotId.get(Number(row.purchase_order_shipment_item_lot_id))
                if (savedDetail) {
                    row.quantity_accepted = savedDetail.quantity_accepted || '0.0000'
                    row.quantity_rejected = savedDetail.quantity_rejected || '0.0000'
                    row.rejection_reason = savedDetail.rejection_reason || ''
                    row.notes = savedDetail.notes || ''
                }
            })
        } else {
            item.details = (savedItem.details || []).map((d, idx) => ({
                key: `restored-${item.purchase_order_shipment_item_id}-${idx}`,
                purchase_order_shipment_item_lot_id: null,
                lot_number: d.lot_number || '',
                manufacture_date: d.manufacture_date || '',
                expiry_date: d.expiry_date || '',
                remaining_quantity: item.remaining_quantity,
                quantity_accepted: d.quantity_accepted || '0.0000',
                quantity_rejected: d.quantity_rejected || '0.0000',
                rejection_reason: d.rejection_reason || '',
                notes: d.notes || '',
            }))
        }
    })
}

function discardPendingSnapshot() {
    if (!pendingSnapshot.value) return
    clearPendingActionSnapshot(recoveryContext.value, {
        expectedClientRequestId: pendingSnapshot.value.payload.client_request_id,
    })
    pendingSnapshot.value = null
}

async function fetchSummary() {
    const token = ++loadRequestToken
    loadError.value = ''
    if (!canCreate.value || !companyId.value || !shipmentId.value) return

    loading.value = true
    try {
        const data = await getPoShipmentReceiptSummary(companyId.value, shipmentId.value)
        if (token !== loadRequestToken) return
        summary.value = data
        receiptDate.value = todayWibDateString()
        deliveryNoteNumber.value = data?.shipment?.delivery_note_number || ''
        shippingCarrier.value = data?.shipment?.shipping_carrier || ''
        notes.value = ''
        formItems.value = buildInitialReceiptItems(data?.shipment_summary || [])
        hydrateRecoverySnapshot()
    } catch (error) {
        if (token !== loadRequestToken) return
        loadError.value = extractApiError(error, 'Gagal memuat ringkasan penerimaan kiriman.').message
    } finally {
        if (token === loadRequestToken) {
            loading.value = false
        }
    }
}

watch(
    () => [companyId.value, shipmentId.value, authStore.user?.id],
    () => {
        submitContextToken++
        fieldErrors.value = {}
        generalError.value = ''
        pendingSnapshot.value = null
        createdReceipt.value = null
        summary.value = null
        fetchSummary()
    },
    { immediate: true }
)

async function executeSubmit(payloadToSend, isRetry = false) {
    if (submitting.value) return
    const ctx = { ...recoveryContext.value }
    const token = ++submitContextToken
    submitting.value = true
    fieldErrors.value = {}
    generalError.value = ''

    const saved = savePendingActionSnapshot(ctx, payloadToSend)
    if (!saved.ok) {
        submitting.value = false
        generalError.value = saved.error || 'Gagal menyimpan snapshot pemulihan sebelum submit.'
        return
    }
    pendingSnapshot.value = saved.snapshot

    try {
        const result = await createPoGoodsReceipt(ctx.companyId, ctx.resourceId, payloadToSend)
        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (token !== submitContextToken) return
        pendingSnapshot.value = null
        createdReceipt.value = result.data
        showToast.success(
            result.status === 200 ? 'Penerimaan Sudah Tercatat (Replay)' : 'Penerimaan PO Berhasil Dicatat',
            result.message
        )
        await fetchSummary()
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal mencatat Goods Receipt PO.')
        if (isUnknownSubmitOutcome(parsed)) {
            if (token !== submitContextToken) return
            generalError.value = isRetry
                ? `Percobaan ulang belum mendapat kepastian (${parsed.message}). Klik "Coba Ulang Pencatatan" untuk mengirim ulang UUID & payload sama.`
                : `Hasil pencatatan belum pasti (${parsed.message}). Klik "Coba Ulang Pencatatan" untuk mengirim ulang dengan UUID & payload identik.`
            return
        }

        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (token !== submitContextToken) return
        pendingSnapshot.value = null

        if (parsed.status === 422) {
            fieldErrors.value = parsed.errors || {}
            generalError.value = parsed.message
        } else if (parsed.status === 409) {
            generalError.value = parsed.message || 'Konflik UUID permintaan (409). Periksa riwayat GR lalu muat ulang.'
        } else {
            generalError.value = parsed.message
        }
    } finally {
        if (token === submitContextToken) {
            submitting.value = false
        }
    }
}

async function handleSubmit() {
    if (pendingSnapshot.value?.payload) {
        await executeSubmit(pendingSnapshot.value.payload, true)
        return
    }

    const validation = validateAndBuildPoReceiptPayload(
        {
            receipt_date: receiptDate.value,
            delivery_note_number: deliveryNoteNumber.value,
            shipping_carrier: shippingCarrier.value,
            notes: notes.value,
            items: formItems.value,
        },
        shipmentSummary.value,
        poSummary.value,
        generateUuidV4()
    )

    if (!validation.valid) {
        const formatted = {}
        for (const [k, v] of Object.entries(validation.errors)) {
            formatted[k] = [v]
        }
        fieldErrors.value = formatted
        generalError.value = Object.values(validation.errors)[0] || 'Periksa kembali rincian penerimaan.'
        return
    }

    await executeSubmit(validation.payload, false)
}
</script>

<template>
    <div class="space-y-6">
        <BaseBreadcrumb />

        <div v-if="!canCreate" class="rounded-2xl border border-rose-200 bg-rose-50 p-8 text-center space-y-2">
            <Lock class="mx-auto size-8 text-rose-600" />
            <h1 class="text-base font-extrabold text-rose-900">Akses Pencatatan Penerimaan PO Ditolak</h1>
            <p class="text-sm text-rose-700">
                Halaman ini memerlukan izin <code class="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-xs">goods-receipts.create</code> untuk karyawan internal aktif.
            </p>
        </div>

        <template v-else>
            <div class="flex flex-wrap items-center justify-between gap-3">
                <button
                    type="button"
                    class="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-[#014BAA] cursor-pointer"
                    @click="purchaseOrder ? router.push({ name: 'user.purchasing.orders.detail', params: { id: purchaseOrder.id }, query: { tab: 'delivery' } }) : router.back()"
                >
                    <ArrowLeft class="size-4" />
                    <span>Kembali ke Detail PO</span>
                </button>
            </div>

            <div v-if="loading && !summary" role="status" class="flex items-center justify-center gap-2.5 rounded-2xl border border-slate-200 bg-white p-12 text-sm text-slate-500">
                <Loader2 class="size-5 animate-spin text-[#014BAA]" />
                <span>Memuat ringkasan kiriman & sisa penerimaan…</span>
            </div>

            <div v-else-if="loadError" role="alert" class="rounded-2xl border border-rose-200 bg-rose-50 p-6 space-y-3 text-sm text-rose-800">
                <p class="font-bold">Gagal memuat ringkasan kiriman</p>
                <p>{{ loadError }}</p>
                <BaseButton variant="secondary" size="sm" @click="fetchSummary">
                    <RefreshCw class="size-4" />
                    Muat Ulang
                </BaseButton>
            </div>

            <template v-else-if="summary">
                <!-- Header Card -->
                <section class="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs space-y-4">
                    <div class="flex flex-wrap items-start justify-between gap-4">
                        <div class="flex items-start gap-3">
                            <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#014BAA] border border-blue-100">
                                <PackageCheck class="size-5" />
                            </span>
                            <div>
                                <h1 class="text-xl font-extrabold text-slate-900">Catat Penerimaan Barang PO</h1>
                                <p class="mt-0.5 text-xs text-slate-500">
                                    Kiriman <span class="font-mono font-bold text-slate-800">{{ shipment.shipment_number }}</span>
                                    · PO <span class="font-mono font-bold text-slate-800">{{ purchaseOrder.po_number }}</span>
                                    <template v-if="purchaseOrder.supplier_name"> · {{ purchaseOrder.supplier_name }}</template>
                                </p>
                            </div>
                        </div>

                        <RouterLink
                            v-if="createdReceipt"
                            :to="{ name: 'user.inventory.po-goods-receipts.detail', params: { companyId, receiptId: createdReceipt.id } }"
                            class="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                        >
                            <CheckCircle2 class="size-4" />
                            <span>Buka Detail {{ createdReceipt.grn_number }}</span>
                        </RouterLink>
                    </div>

                    <dl class="grid grid-cols-1 gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 text-xs sm:grid-cols-3">
                        <div>
                            <dt class="flex items-center gap-1 text-slate-500">
                                <MapPin class="size-3.5 text-[#014BAA]" />
                                <span>Tujuan Penerimaan</span>
                            </dt>
                            <dd class="mt-1 font-semibold text-slate-900">
                                {{ formatDestinationLabel(shipment.receiving_destination) }}
                            </dd>
                        </div>
                        <div>
                            <dt class="text-slate-500">Surat Jalan Kiriman</dt>
                            <dd class="mt-1 font-mono font-semibold text-slate-900">{{ shipment.delivery_note_number || '—' }}</dd>
                        </div>
                        <div>
                            <dt class="flex items-center gap-1 text-slate-500">
                                <FileCheck2 class="size-3.5 text-[#014BAA]" />
                                <span>BC Referensi Supplier (Hanya Referensi)</span>
                            </dt>
                            <dd class="mt-1 font-mono font-semibold text-slate-800">
                                {{ shipment.supplier_customs_document_number || 'Tidak dicantumkan' }}
                            </dd>
                        </div>
                    </dl>
                </section>

                <!-- PO Fulfillment Remaining Reference -->
                <section class="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs space-y-3">
                    <h2 class="text-sm font-bold text-slate-900">Ringkasan Sisa Pemenuhan PO & Sisa Fisik Kiriman</h2>
                    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div
                            v-for="poLine in poSummary"
                            :key="poLine.purchase_order_item_id"
                            class="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3.5 text-xs space-y-1.5"
                        >
                            <p class="font-bold text-slate-900">{{ poLine.item_name }}</p>
                            <p class="text-slate-600 tabular-nums">
                                Dipesan: <strong>{{ formatDetailQuantity(poLine.ordered_quantity, poLine.unit_code, poLine.unit_name) }}</strong>
                                · Diterima baik: <strong class="text-emerald-700">{{ formatDetailQuantity(poLine.accepted_quantity, poLine.unit_code, poLine.unit_name) }}</strong>
                                · Ditolak: <strong class="text-rose-700">{{ formatDetailQuantity(poLine.rejected_quantity, poLine.unit_code, poLine.unit_name) }}</strong>
                            </p>
                            <p class="text-[#014BAA] font-semibold tabular-nums">
                                Sisa pemenuhan PO: {{ formatDetailQuantity(poLine.remaining_quantity, poLine.unit_code, poLine.unit_name) }}
                            </p>
                        </div>
                    </div>
                </section>

                <!-- Recovery Banner -->
                <div
                    v-if="pendingSnapshot"
                    role="alert"
                    class="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 space-y-2.5"
                >
                    <div class="flex items-center gap-2 font-bold">
                        <RefreshCw class="size-4 text-amber-700" />
                        <span>Hasil Pencatatan GR Belum Pasti — Siap Ulangi dengan UUID Sama</span>
                    </div>
                    <p>
                        UUID: <code class="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px]">{{ pendingSnapshot.payload.client_request_id }}</code>.
                    </p>
                    <div class="flex flex-wrap gap-2">
                        <BaseButton type="button" variant="primary" size="sm" :disabled="submitting" @click="handleSubmit">
                            {{ submitting ? 'Mengulang…' : 'Coba Ulang Pencatatan' }}
                        </BaseButton>
                        <BaseButton type="button" variant="secondary" size="sm" :disabled="submitting" @click="discardPendingSnapshot">
                            Batalkan Snapshot & Edit Ulang
                        </BaseButton>
                    </div>
                </div>

                <!-- Not Eligible Banner -->
                <div
                    v-if="!canRecordThisShipment && !pendingSnapshot"
                    class="rounded-2xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-600 space-y-2"
                >
                    <p class="font-semibold text-slate-800">Tidak ada sisa fisik yang dapat diterima pada kiriman ini.</p>
                    <p class="text-xs">
                        Status kiriman: <span class="font-mono font-semibold">{{ shipment.status }}</span> · Status PO: <span class="font-mono font-semibold">{{ purchaseOrder.status }}</span>.
                    </p>
                </div>

                <!-- Receipt Form -->
                <form v-else class="space-y-5" @submit.prevent="handleSubmit">
                    <div
                        v-if="generalError"
                        role="alert"
                        class="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 space-y-1"
                    >
                        <div class="flex items-start gap-2 font-semibold">
                            <AlertTriangle class="size-4 text-rose-600 shrink-0 mt-0.5" />
                            <span>{{ generalError }}</span>
                        </div>
                        <ul v-if="Object.keys(fieldErrors).length" class="list-disc pl-6 space-y-0.5 text-rose-700">
                            <li v-for="(msgs, field) in fieldErrors" :key="field">
                                {{ Array.isArray(msgs) ? msgs[0] : msgs }}
                            </li>
                        </ul>
                    </div>

                    <!-- Header Inputs -->
                    <section class="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs grid grid-cols-1 gap-4 sm:grid-cols-3">
                        <div class="space-y-1.5">
                            <label for="gr-receipt-date" class="block text-xs font-semibold text-slate-700">Tanggal Penerimaan *</label>
                            <input
                                id="gr-receipt-date"
                                v-model="receiptDate"
                                type="date"
                                :disabled="submitting || Boolean(pendingSnapshot)"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                            />
                        </div>
                        <div class="space-y-1.5">
                            <label for="gr-delivery-note" class="block text-xs font-semibold text-slate-700">No. Surat Jalan</label>
                            <input
                                id="gr-delivery-note"
                                v-model="deliveryNoteNumber"
                                type="text"
                                maxlength="100"
                                :disabled="submitting || Boolean(pendingSnapshot)"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                            />
                        </div>
                        <div class="space-y-1.5">
                            <label for="gr-carrier" class="block text-xs font-semibold text-slate-700">Ekspedisi / Kurir</label>
                            <input
                                id="gr-carrier"
                                v-model="shippingCarrier"
                                type="text"
                                maxlength="100"
                                :disabled="submitting || Boolean(pendingSnapshot)"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                            />
                        </div>
                        <div class="sm:col-span-3 space-y-1.5">
                            <label for="gr-notes" class="block text-xs font-semibold text-slate-700">Catatan Penerimaan</label>
                            <textarea
                                id="gr-notes"
                                v-model="notes"
                                rows="2"
                                maxlength="1000"
                                :disabled="submitting || Boolean(pendingSnapshot)"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                            />
                        </div>
                    </section>

                    <!-- Per-Item / Lot Lines -->
                    <section
                        v-for="(item, itemIdx) in formItems"
                        :key="item.purchase_order_shipment_item_id"
                        class="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs space-y-4"
                    >
                        <div class="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
                            <div>
                                <h3 class="text-sm font-bold text-slate-900">{{ item.item_name }}</h3>
                                <p class="mt-0.5 text-xs text-slate-500 tabular-nums">
                                    Dikirim: <strong>{{ formatDetailQuantity(item.shipped_quantity, item.unit_code, item.unit_name) }}</strong>
                                    · Sudah diperiksa: <strong>{{ formatDetailQuantity(item.received_quantity, item.unit_code, item.unit_name) }}</strong>
                                    · Sisa fisik kiriman: <strong class="text-[#014BAA]">{{ formatDetailQuantity(item.remaining_quantity, item.unit_code, item.unit_name) }}</strong>
                                </p>
                            </div>
                            <button
                                v-if="!item.has_supplier_lots"
                                type="button"
                                class="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-[#014BAA] hover:bg-blue-100 disabled:opacity-40 cursor-pointer"
                                :disabled="submitting || Boolean(pendingSnapshot)"
                                @click="addManualLotRow(item)"
                            >
                                <Plus class="size-3.5" />
                                Tambah Lot Fisik
                            </button>
                        </div>

                        <div class="space-y-3">
                            <div
                                v-for="(detail, detailIdx) in item.details"
                                :key="detail.key"
                                class="rounded-xl border border-slate-200/90 bg-slate-50/50 p-4 space-y-3"
                            >
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                    <div v-if="item.has_supplier_lots" class="flex flex-wrap items-center gap-2 text-xs">
                                        <span class="rounded-md bg-blue-50 border border-blue-200 px-2 py-0.5 font-mono font-bold text-[#014BAA]">
                                            Lot {{ detail.lot_number }}
                                        </span>
                                        <span class="text-slate-600 tabular-nums">
                                            Sisa lot: <strong>{{ formatDetailQuantity(detail.remaining_quantity, item.unit_code, item.unit_name) }}</strong>
                                        </span>
                                    </div>
                                    <div v-else class="flex-1 max-w-xs space-y-1">
                                        <label :for="`lot-num-${itemIdx}-${detailIdx}`" class="block text-[11px] font-semibold text-slate-600">
                                            Nomor Lot Fisik {{ item.details.length > 1 ? '*' : '(Opsional)' }}
                                        </label>
                                        <input
                                            :id="`lot-num-${itemIdx}-${detailIdx}`"
                                            v-model="detail.lot_number"
                                            type="text"
                                            maxlength="100"
                                            placeholder="Contoh: LOT-FISIK-01"
                                            :disabled="submitting || Boolean(pendingSnapshot)"
                                            class="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 disabled:bg-slate-100"
                                        />
                                    </div>

                                    <div class="flex items-center gap-2 text-xs">
                                        <span class="text-slate-500">Fisik diperiksa:</span>
                                        <span class="font-mono font-bold text-slate-900 tabular-nums">
                                            {{ detailPhysicalPreview(item, detail) }}
                                        </span>
                                        <button
                                            v-if="!item.has_supplier_lots && item.details.length > 1"
                                            type="button"
                                            class="rounded-lg p-1 text-rose-600 hover:bg-rose-50 cursor-pointer"
                                            :disabled="submitting || Boolean(pendingSnapshot)"
                                            aria-label="Hapus baris lot"
                                            @click="removeManualLotRow(item, detailIdx)"
                                        >
                                            <Trash2 class="size-4" />
                                        </button>
                                    </div>
                                </div>

                                <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                    <div class="space-y-1">
                                        <label :for="`acc-${itemIdx}-${detailIdx}`" class="block text-xs font-semibold text-slate-700">
                                            Diterima Baik ({{ item.unit_code || item.unit_name || 'satuan' }})
                                        </label>
                                        <input
                                            :id="`acc-${itemIdx}-${detailIdx}`"
                                            v-model="detail.quantity_accepted"
                                            type="text"
                                            inputmode="decimal"
                                            placeholder="0.0000"
                                            :disabled="submitting || Boolean(pendingSnapshot)"
                                            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right font-mono text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                                        />
                                    </div>
                                    <div class="space-y-1">
                                        <label :for="`rej-${itemIdx}-${detailIdx}`" class="block text-xs font-semibold text-slate-700">
                                            Ditolak ({{ item.unit_code || item.unit_name || 'satuan' }})
                                        </label>
                                        <input
                                            :id="`rej-${itemIdx}-${detailIdx}`"
                                            v-model="detail.quantity_rejected"
                                            type="text"
                                            inputmode="decimal"
                                            placeholder="0.0000"
                                            :disabled="submitting || Boolean(pendingSnapshot)"
                                            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right font-mono text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                                        />
                                    </div>
                                    <div class="space-y-1">
                                        <label :for="`reason-${itemIdx}-${detailIdx}`" class="block text-xs font-semibold text-slate-700">
                                            Alasan Penolakan (wajib jika ditolak &gt; 0)
                                        </label>
                                        <input
                                            :id="`reason-${itemIdx}-${detailIdx}`"
                                            v-model="detail.rejection_reason"
                                            type="text"
                                            maxlength="500"
                                            placeholder="Contoh: Kemasan robek / basah"
                                            :disabled="submitting || Boolean(pendingSnapshot)"
                                            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>
                    </section>

                    <div v-if="!pendingSnapshot" class="flex justify-end gap-3">
                        <BaseButton
                            type="submit"
                            variant="primary"
                            size="sm"
                            :disabled="submitting"
                        >
                            <PackageCheck class="size-4" />
                            <span>{{ submitting ? 'Menyimpan Penerimaan PO…' : 'Simpan Goods Receipt PO' }}</span>
                        </BaseButton>
                    </div>
                </form>
            </template>
        </template>
    </div>
</template>
