<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { ArrowRightLeft, AlertTriangle, RefreshCw, ShieldAlert, Lock, CheckCircle2 } from '@lucide/vue'
import BaseButton from '../ui/BaseButton.vue'
import { useAuthStore } from '../../stores/auth.js'
import { listWarehouseLocations } from '../../services/warehouseMasterServices.js'
import { createGoodsReceiptStockRelease } from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { generateUuidV4 } from '../../utils/uuid.js'
import { lineAllowsFraction } from '../../utils/supplierPurchaseOrderShipment.js'
import {
    filterActiveRawMaterialLocations,
    getDetailStageAllocationQuantity,
    getQcRequirementStatus,
    validateAndBuildStockReleasePayload,
    isUncertainOutcome,
    isValidStockReleaseDocument,
    savePendingActionSnapshot,
    loadPendingActionSnapshot,
    clearPendingActionSnapshot,
    hasPositiveScaled,
    formatDetailQuantity,
} from '../../utils/poGoodsReceipt.js'
import { showToast } from '../../utils/swal.js'

const props = defineProps({
    companyId: { type: [Number, String], required: true },
    receipt: { type: Object, required: true },
})

const emit = defineEmits(['released', 'reload-detail'])
const authStore = useAuthStore()

const locations = ref([])
const locationsLoading = ref(false)
const locationsError = ref('')
const destinationLocationId = ref('')
const notes = ref('')
const rowQuantities = ref({})
const submitting = ref(false)
const fieldErrors = ref({})
const generalError = ref('')
const pendingSnapshot = ref(null)
const uncertainOutcome = ref(false)

let isComponentMounted = true
let locationRequestToken = 0
let submitContextToken = 0
const inFlightRequestIds = new Set()

onBeforeUnmount(() => {
    isComponentMounted = false
    locationRequestToken++
    submitContextToken++
})

const recoveryContext = computed(() => ({
    kind: 'stock_release',
    userId: authStore.user?.id,
    companyId: Number(props.companyId),
    resourceId: Number(props.receipt?.id || 0),
}))

const flatDetails = computed(() => {
    const out = []
    ;(props.receipt?.items || []).forEach((item) => {
        const allowsFraction = lineAllowsFraction(item)
        ;(item.details || []).forEach((detail) => {
            const receivingHeld = getDetailStageAllocationQuantity(detail, 'receiving_held')
            const held = hasPositiveScaled(receivingHeld)
            const hasBc = detail.customs_status === 'assigned' && Boolean(String(detail.customs_document_number || '').trim())
            const isTracked = Boolean(detail.is_stock_tracked)
            const qcStatus = getQcRequirementStatus(detail)
            let blockReason = ''
            if (!isTracked) {
                blockReason = 'Item non-stok (tidak dilacak di ledger)'
            } else if (qcStatus === 'required') {
                blockReason = 'Material wajib QC — gunakan alur Pengajuan QC → Inspeksi → Putaway QC'
            } else if (qcStatus === 'unverified') {
                blockReason = 'Kewajiban QC belum diverifikasi — pelepasan ditahan sampai QC menetapkan wajib/tidak wajib QC'
            } else if (!held) {
                blockReason = 'Seluruh kuantitas Penerimaan sudah dilepas atau tidak tertahan'
            } else if (!hasBc) {
                blockReason = 'Menunggu penetapan nomor BC oleh Exim'
            }

            out.push({
                ...detail,
                quantity_held: receivingHeld,
                item_description: item.item_description,
                unit_code: item.unit?.code || '',
                unit_name: item.unit?.name || '',
                allows_fraction: allowsFraction,
                qc_status: qcStatus,
                releasable: isTracked && qcStatus === 'not_required' && held && hasBc,
                blockReason,
            })
        })
    })
    return out
})

const releasableDetails = computed(() => flatDetails.value.filter((d) => d.releasable))
const hasAnyNonQcHeld = computed(() =>
    flatDetails.value.some((d) => d.qc_status !== 'required' && hasPositiveScaled(d.quantity_held))
)
const hasAnyHeld = computed(() => hasAnyNonQcHeld.value)
const hasLocationError = computed(() => Boolean(fieldErrors.value.source_location_id || fieldErrors.value.destination_location_id))
const isPostedReceipt = computed(
    () => props.receipt?.status === 'completed' && props.receipt?.posting_status === 'posted' && Boolean(props.receipt?.stock_posting_id)
)

async function loadRawMaterialLocations() {
    const token = ++locationRequestToken
    locations.value = []
    locationsError.value = ''

    const warehouseId = props.receipt?.receiving_warehouse_id
    if (!props.companyId || !warehouseId) return

    locationsLoading.value = true
    try {
        const list = await listWarehouseLocations(props.companyId, warehouseId)
        if (token !== locationRequestToken) return
        locations.value = filterActiveRawMaterialLocations(list, warehouseId)
        if (locations.value.length === 1 && !destinationLocationId.value) {
            destinationLocationId.value = String(locations.value[0].id)
        }
    } catch (err) {
        if (token !== locationRequestToken) return
        const parsed = extractApiError(err, 'Gagal memuat lokasi Bahan Baku aktif pada gudang penerimaan.')
        locationsError.value = parsed.status === 403
            ? 'Akses baca master gudang (warehouse-master.read) diperlukan untuk memuat pilihan lokasi Bahan Baku di gudang ini.'
            : parsed.message
    } finally {
        if (token === locationRequestToken) {
            locationsLoading.value = false
        }
    }
}

function hydrateRecoveryIfPresent() {
    const snap = loadPendingActionSnapshot(recoveryContext.value)
    pendingSnapshot.value = snap
    if (!snap?.payload) {
        uncertainOutcome.value = false
        return
    }
    uncertainOutcome.value = true
    destinationLocationId.value = String(snap.payload.destination_location_id || '')
    notes.value = snap.payload.notes || ''
    const nextMap = {}
    ;(snap.payload.details || []).forEach((line) => {
        nextMap[line.goods_receipt_item_detail_id] = line.quantity
    })
    rowQuantities.value = nextMap
}

function setRowQuantity(detailId, value) {
    if (pendingSnapshot.value || submitting.value) return
    rowQuantities.value = {
        ...rowQuantities.value,
        [detailId]: value,
    }
}

function fillFullHeld(detail) {
    if (pendingSnapshot.value || submitting.value) return
    setRowQuantity(detail.id, detail.quantity_held)
}

watch(
    () => [props.companyId, props.receipt?.id, props.receipt?.receiving_warehouse_id, authStore.user?.id],
    () => {
        submitContextToken++
        submitting.value = false
        fieldErrors.value = {}
        generalError.value = ''
        destinationLocationId.value = ''
        notes.value = ''
        rowQuantities.value = {}
        pendingSnapshot.value = null
        uncertainOutcome.value = false

        hydrateRecoveryIfPresent()
        if ((isPostedReceipt.value && hasAnyHeld.value) || Boolean(pendingSnapshot.value)) {
            loadRawMaterialLocations()
        }
    },
    { immediate: true }
)

function isUncertainReleaseError(parsedError) {
    return isUncertainOutcome(parsedError)
}

async function executeRelease(payloadToSend, isRetry = false) {
    const reqUuid = String(payloadToSend?.client_request_id ?? '').trim().toLowerCase()
    if (submitting.value || !reqUuid || inFlightRequestIds.has(reqUuid)) return

    const ctx = { ...recoveryContext.value }
    const token = ++submitContextToken
    const wasUncertainBeforeAttempt = Boolean(isRetry || uncertainOutcome.value)

    if (!isRetry) {
        const saved = savePendingActionSnapshot(ctx, payloadToSend)
        if (!saved.ok) {
            generalError.value = saved.error || 'Gagal menyimpan snapshot pemulihan sebelum submit.'
            return
        }
        pendingSnapshot.value = saved.snapshot
    }

    const isOriginContextActive = () =>
        isComponentMounted
        && token === submitContextToken
        && Number(recoveryContext.value.userId) === Number(ctx.userId)
        && Number(recoveryContext.value.companyId) === Number(ctx.companyId)
        && Number(recoveryContext.value.resourceId) === Number(ctx.resourceId)
        && (
            !pendingSnapshot.value
            || String(pendingSnapshot.value.payload?.client_request_id ?? '').trim().toLowerCase() === reqUuid
        )

    inFlightRequestIds.add(reqUuid)
    submitting.value = true
    fieldErrors.value = {}
    generalError.value = ''

    try {
        const result = await createGoodsReceiptStockRelease(ctx.companyId, ctx.resourceId, payloadToSend)
        const isValidDoc =
            (result.status === 200 || result.status === 201)
            && isValidStockReleaseDocument(result.data, {
                companyId: ctx.companyId,
                receiptId: ctx.resourceId,
                clientRequestId: reqUuid,
            })

        if (!isValidDoc) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            generalError.value =
                'Respons server tidak memuat data dokumen pelepasan yang valid sehingga hasil belum pasti. Gunakan "Coba Ulang Pelepasan" dengan UUID yang sama.'
            return
        }

        // Late responses may still resolve the origin snapshot if UUID matches, without mutating inactive context.
        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (!isOriginContextActive()) return

        pendingSnapshot.value = null
        uncertainOutcome.value = false
        rowQuantities.value = {}
        notes.value = ''
        showToast.success(
            result.status === 200 ? 'Pelepasan Sudah Tercatat (Replay)' : 'Stok Dilepas ke Bahan Baku',
            result.message
        )
        emit('released', result.data)
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal memposting pelepasan stok ke Bahan Baku.')
        if (isUncertainReleaseError(parsed)) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            generalError.value = isRetry
                ? `Percobaan ulang masih belum mendapat kepastian (${parsed.message}). Gunakan "Coba Ulang Pelepasan" untuk mengirim ulang UUID & payload yang sama.`
                : `Hasil pelepasan belum pasti (${parsed.message}). Klik "Coba Ulang Pelepasan" untuk mengirim ulang dengan UUID & payload identik.`
            return
        }

        if (wasUncertainBeforeAttempt || parsed.status === 409) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            fieldErrors.value = parsed.status === 422 ? (parsed.errors || {}) : {}
            if (parsed.status === 401 || parsed.status === 403) {
                generalError.value = `${parsed.message} Percobaan ulang ditolak karena otorisasi/akses, namun hasil percobaan awal masih belum pasti. Snapshot tetap dikunci agar tidak membuat dokumen ganda.`
            } else if (parsed.status === 409) {
                generalError.value = `${parsed.message || 'Konflik UUID pelepasan (409).'} Snapshot tetap dikunci; periksa riwayat pelepasan GR dengan referensi UUID di atas.`
            } else {
                generalError.value = `${parsed.message} Percobaan ulang ditolak sementara hasil percobaan awal belum terkonfirmasi. Snapshot tetap dikunci agar tidak mengirim UUID baru.`
            }
            return
        }

        // Definitive rejection on the first attempt -> safe to clear snapshot and unlock form.
        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (!isOriginContextActive()) return
        pendingSnapshot.value = null
        uncertainOutcome.value = false
        fieldErrors.value = parsed.status === 422 ? (parsed.errors || {}) : {}
        generalError.value = parsed.message
    } finally {
        inFlightRequestIds.delete(reqUuid)
        if (isOriginContextActive()) {
            submitting.value = false
        }
    }
}

async function handleSubmit() {
    if (pendingSnapshot.value?.payload) {
        await executeRelease(pendingSnapshot.value.payload, true)
        return
    }

    const rows = releasableDetails.value.map((detail) => ({
        goods_receipt_item_detail_id: detail.id,
        quantity: rowQuantities.value[detail.id] ?? '',
        quantity_held: detail.quantity_held,
        allows_fraction: detail.allows_fraction,
        unit_code: detail.unit_code,
        unit_name: detail.unit_name,
    }))

    const validation = validateAndBuildStockReleasePayload({
        destinationLocationId: destinationLocationId.value,
        notes: notes.value,
        rows,
        clientRequestId: generateUuidV4(),
    })

    if (!validation.valid) {
        const formatted = {}
        for (const [k, v] of Object.entries(validation.errors)) {
            formatted[k] = [v]
        }
        fieldErrors.value = formatted
        generalError.value = Object.values(validation.errors)[0] || 'Periksa kembali data pelepasan.'
        return
    }

    await executeRelease(validation.payload, false)
}
</script>

<template>
    <section
        v-if="Boolean(pendingSnapshot) || (isPostedReceipt && hasAnyHeld)"
        class="rounded-2xl border border-blue-200/90 bg-white p-5 sm:p-6 shadow-2xs space-y-4"
        aria-label="Pelepasan Stok ke Bahan Baku"
    >
        <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="flex items-start gap-3">
                <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#014BAA] border border-blue-100">
                    <ArrowRightLeft class="size-5" aria-hidden="true" />
                </span>
                <div>
                    <h2 class="text-base font-bold text-slate-900">Lepas Stok dari Penerimaan ke Bahan Baku</h2>
                    <p class="mt-0.5 text-xs text-slate-500">
                        Hanya rincian material terlacak yang sudah memiliki nomor BC Exim yang dapat dilepas (mendukung pelepasan parsial per lot).
                    </p>
                </div>
            </div>
        </div>

        <!-- Pilot QC Policy Notice -->
        <div class="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
            <ShieldAlert class="size-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
                <strong>Kebijakan Pilot QC:</strong> Nomor BC yang sudah ditetapkan tidak menandakan material lolos QC. Jika material ditandai wajib QC tanpa bukti kelulusan yang didukung sistem, server akan menahan pelepasan.
            </span>
        </div>

        <!-- Recovery Banner -->
        <div
            v-if="pendingSnapshot"
            role="alert"
            class="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 space-y-2.5"
        >
            <div class="flex items-center gap-2 font-bold">
                <RefreshCw class="size-4 text-amber-700 shrink-0" />
                <span>Permintaan Pelepasan Belum Pasti — Siap Ulangi dengan UUID Sama</span>
            </div>
            <p>
                UUID: <code class="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px]">{{ pendingSnapshot.payload.client_request_id }}</code>.
                Isian dikunci pada rincian awal agar pelepasan tidak tercatat ganda. Pulihkan dengan mengirim ulang UUID yang sama.
            </p>
            <div class="flex flex-wrap gap-2">
                <BaseButton type="button" variant="primary" size="sm" :disabled="submitting" @click="handleSubmit">
                    {{ submitting ? 'Mengulang…' : 'Coba Ulang Pelepasan' }}
                </BaseButton>
            </div>
        </div>

        <div
            v-if="generalError"
            role="alert"
            class="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 space-y-1"
        >
            <div class="flex items-start gap-2">
                <AlertTriangle class="size-4 text-rose-600 shrink-0 mt-0.5" />
                <span class="font-medium">{{ generalError }}</span>
            </div>
            <ul v-if="Object.keys(fieldErrors).length" class="list-disc pl-6 space-y-0.5 text-rose-700">
                <li v-for="(messages, field) in fieldErrors" :key="field">
                    {{ Array.isArray(messages) ? messages[0] : messages }}
                </li>
            </ul>
            <div v-if="hasLocationError" class="pt-1">
                <BaseButton type="button" variant="secondary" size="sm" @click="loadRawMaterialLocations(); emit('reload-detail')">
                    <RefreshCw class="size-3.5" />
                    <span>Muat Ulang Data & Lokasi</span>
                </BaseButton>
            </div>
        </div>

        <!-- Destination Raw Material Location Picker -->
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div class="space-y-1.5">
                <label for="release-destination-location" class="block text-xs font-semibold text-slate-700">
                    Lokasi Tujuan Bahan Baku (Gudang Sama) <span class="text-rose-600">*</span>
                </label>
                <select
                    id="release-destination-location"
                    v-model="destinationLocationId"
                    :disabled="submitting || locationsLoading || Boolean(pendingSnapshot)"
                    class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/20 disabled:bg-slate-100"
                >
                    <option value="">{{ locationsLoading ? 'Memuat lokasi Bahan Baku…' : 'Pilih lokasi Bahan Baku aktif…' }}</option>
                    <option
                        v-if="pendingSnapshot && destinationLocationId && !locations.some((loc) => String(loc.id) === String(destinationLocationId))"
                        :value="String(destinationLocationId)"
                    >
                        Lokasi #{{ destinationLocationId }} (Snapshot tersimpan)
                    </option>
                    <option v-for="loc in locations" :key="loc.id" :value="String(loc.id)">
                        {{ loc.code }} — {{ loc.name }}
                    </option>
                </select>
                <p v-if="locationsError" class="text-xs font-medium text-amber-800">{{ locationsError }}</p>
                <p v-else-if="!locationsLoading && locations.length === 0" class="text-xs text-amber-800">
                    Tidak ditemukan lokasi aktif bertipe Bahan Baku pada gudang penerimaan ini.
                </p>
                <p v-if="fieldErrors.destination_location_id" class="text-xs font-medium text-rose-600">
                    {{ fieldErrors.destination_location_id[0] }}
                </p>
            </div>

            <div class="space-y-1.5">
                <label for="release-notes" class="block text-xs font-semibold text-slate-700">
                    Catatan Pelepasan (Opsional)
                </label>
                <input
                    id="release-notes"
                    v-model="notes"
                    type="text"
                    maxlength="1000"
                    placeholder="Catatan serah masuk ke rak Bahan Baku…"
                    :disabled="submitting || Boolean(pendingSnapshot)"
                    class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/20 disabled:bg-slate-100"
                />
            </div>
        </div>

        <!-- Per-Detail Release Rows -->
        <div class="space-y-2.5">
            <div
                v-for="detail in flatDetails"
                :key="detail.id"
                class="rounded-xl border p-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                :class="detail.releasable ? 'border-slate-200 bg-white' : 'border-slate-200/80 bg-slate-50/70'"
            >
                <div class="min-w-0 space-y-1">
                    <div class="flex flex-wrap items-center gap-2">
                        <span class="text-sm font-semibold text-slate-900">{{ detail.item_description }}</span>
                        <span v-if="detail.lot_number" class="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-700">
                            Lot {{ detail.lot_number }}
                        </span>
                        <span
                            v-if="detail.customs_status === 'assigned' && detail.customs_document_number"
                            class="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700"
                        >
                            <CheckCircle2 class="size-3" />
                            BC: {{ detail.customs_document_number }}
                        </span>
                        <span
                            v-else
                            class="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800"
                        >
                            <Lock class="size-3" />
                            {{ detail.blockReason }}
                        </span>
                    </div>
                    <p class="text-xs text-slate-500 tabular-nums">
                        Diterima baik: <strong class="text-slate-700">{{ formatDetailQuantity(detail.quantity_accepted, detail.unit_code, detail.unit_name) }}</strong>
                        · Tertahan: <strong class="text-[#014BAA]">{{ formatDetailQuantity(detail.quantity_held, detail.unit_code, detail.unit_name) }}</strong>
                        · Sudah dilepas: <strong class="text-emerald-700">{{ formatDetailQuantity(detail.quantity_released, detail.unit_code, detail.unit_name) }}</strong>
                    </p>
                </div>

                <div
                    v-if="detail.releasable || (Boolean(pendingSnapshot) && rowQuantities[detail.id] !== undefined)"
                    class="flex items-center gap-2 shrink-0"
                >
                    <div class="w-40">
                        <label :for="`release-qty-${detail.id}`" class="sr-only">Kuantitas lepas untuk detail {{ detail.id }}</label>
                        <input
                            :id="`release-qty-${detail.id}`"
                            :value="rowQuantities[detail.id] ?? ''"
                            type="text"
                            inputmode="decimal"
                            :placeholder="`Maks ${formatDetailQuantity(detail.quantity_held)}`"
                            :disabled="submitting || Boolean(pendingSnapshot)"
                            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right font-mono text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/20 disabled:bg-slate-100"
                            @input="setRowQuantity(detail.id, $event.target.value)"
                        />
                    </div>
                    <button
                        type="button"
                        class="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-2 text-xs font-semibold text-[#014BAA] hover:bg-blue-100 disabled:opacity-40 cursor-pointer"
                        :disabled="submitting || Boolean(pendingSnapshot)"
                        @click="fillFullHeld(detail)"
                    >
                        Penuh
                    </button>
                </div>
                <div v-else class="text-xs font-medium text-slate-500 shrink-0">
                    {{ detail.blockReason }}
                </div>
            </div>
        </div>

        <div v-if="!pendingSnapshot" class="flex justify-end pt-2">
            <BaseButton
                type="button"
                variant="primary"
                size="sm"
                :disabled="submitting || releasableDetails.length === 0 || locations.length === 0"
                @click="handleSubmit"
            >
                <ArrowRightLeft class="size-4" aria-hidden="true" />
                <span>{{ submitting ? 'Memposting Pelepasan…' : 'Posting Pelepasan ke Bahan Baku' }}</span>
            </BaseButton>
        </div>
    </section>
</template>
