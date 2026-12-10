<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { Send, AlertTriangle, RefreshCw, Lock } from '@lucide/vue'
import BaseButton from '../ui/BaseButton.vue'
import { useAuthStore } from '../../stores/auth.js'
import { listWarehouseLocations } from '../../services/warehouseMasterServices.js'
import { createGoodsReceiptQcTransfer } from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { generateUuidV4 } from '../../utils/uuid.js'
import { lineAllowsFraction } from '../../utils/supplierPurchaseOrderShipment.js'
import {
    filterActiveQualityControlLocations,
    getDetailStageAllocationQuantity,
    validateAndBuildQcTransferPayload,
    isUncertainOutcome,
    isValidQcTransferDocument,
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

const emit = defineEmits(['staged', 'reload-detail'])
const authStore = useAuthStore()

const qcLocations = ref([])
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
    kind: 'qc_transfer',
    userId: authStore.user?.id,
    companyId: Number(props.companyId),
    resourceId: Number(props.receipt?.id || 0),
}))

const isPostedReceipt = computed(
    () => props.receipt?.status === 'completed' && props.receipt?.posting_status === 'posted' && Boolean(props.receipt?.stock_posting_id)
)

const qcDetails = computed(() => {
    const out = []
    ;(props.receipt?.items || []).forEach((item) => {
        const allowsFraction = lineAllowsFraction(item)
        ;(item.details || []).forEach((detail) => {
            if (!detail.is_stock_tracked || detail.qc_required !== true) return
            const receivingHeld = getDetailStageAllocationQuantity(detail, 'receiving_held')
            const stageable = hasPositiveScaled(receivingHeld)
            out.push({
                ...detail,
                item_description: item.item_description,
                unit_code: item.unit?.code || '',
                unit_name: item.unit?.name || '',
                allows_fraction: allowsFraction,
                quantity_receiving_held: receivingHeld,
                stageable,
            })
        })
    })
    return out
})

const stageableDetails = computed(() => qcDetails.value.filter((d) => d.stageable))
const hasAnyStageable = computed(() => stageableDetails.value.length > 0)
const hasLocationError = computed(() => Boolean(fieldErrors.value.destination_location_id || fieldErrors.value.source_location_id))

async function loadQcLocations() {
    const token = ++locationRequestToken
    qcLocations.value = []
    locationsError.value = ''

    const warehouseId = props.receipt?.receiving_warehouse_id
    if (!props.companyId || !warehouseId) return

    locationsLoading.value = true
    try {
        const list = await listWarehouseLocations(props.companyId, warehouseId)
        if (token !== locationRequestToken) return
        qcLocations.value = filterActiveQualityControlLocations(list, warehouseId)
        if (qcLocations.value.length === 1 && !destinationLocationId.value) {
            destinationLocationId.value = String(qcLocations.value[0].id)
        }
    } catch (err) {
        if (token !== locationRequestToken) return
        const parsed = extractApiError(err, 'Gagal memuat lokasi Quality Control aktif pada gudang penerimaan.')
        locationsError.value = parsed.status === 403
            ? 'Akses baca master gudang (warehouse-master.read) diperlukan untuk memuat pilihan lokasi Quality Control di gudang ini.'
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

function fillFullReceiving(detail) {
    if (pendingSnapshot.value || submitting.value) return
    setRowQuantity(detail.id, detail.quantity_receiving_held)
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
        if ((isPostedReceipt.value && hasAnyStageable.value) || Boolean(pendingSnapshot.value)) {
            loadQcLocations()
        }
    },
    { immediate: true }
)

watch(hasAnyStageable, (ready) => {
    if (ready && qcLocations.value.length === 0 && !locationsLoading.value && !locationsError.value) {
        loadQcLocations()
    }
})

async function executeStage(payloadToSend, isRetry = false) {
    const reqUuid = String(payloadToSend?.client_request_id ?? '').trim().toLowerCase()
    if (submitting.value || !reqUuid || inFlightRequestIds.has(reqUuid)) return

    const ctx = { ...recoveryContext.value }
    const token = ++submitContextToken
    const wasUncertainBeforeAttempt = Boolean(isRetry || uncertainOutcome.value)

    if (!isRetry) {
        const saved = savePendingActionSnapshot(ctx, payloadToSend)
        if (!saved.ok) {
            generalError.value = saved.error || 'Gagal menyimpan snapshot pemulihan sebelum mengirim pengajuan QC.'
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
        const result = await createGoodsReceiptQcTransfer(ctx.companyId, ctx.resourceId, payloadToSend)
        const isValidDoc =
            (result.status === 200 || result.status === 201)
            && isValidQcTransferDocument(result.data, {
                companyId: ctx.companyId,
                receiptId: ctx.resourceId,
                clientRequestId: reqUuid,
            })

        if (!isValidDoc) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            generalError.value =
                'Respons server tidak memuat data dokumen pengajuan QC yang valid sehingga hasil belum pasti. Gunakan "Coba Ulang Pengajuan QC" dengan UUID yang sama.'
            return
        }

        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (!isOriginContextActive()) return

        pendingSnapshot.value = null
        uncertainOutcome.value = false
        rowQuantities.value = {}
        notes.value = ''
        showToast.success(
            result.status === 200 ? 'Pengajuan QC Sudah Tercatat (Replay)' : 'Pengajuan QC Diposting',
            result.message
        )
        emit('staged', result.data)
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal mengirim pengajuan QC ke lokasi Quality Control.')
        if (isUncertainOutcome(parsed)) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            generalError.value = isRetry
                ? `Percobaan ulang pengajuan QC masih belum mendapat kepastian (${parsed.message}). Ulangi lagi dengan UUID & payload yang sama.`
                : `Hasil pengajuan QC belum pasti (${parsed.message}). Klik "Coba Ulang Pengajuan QC" untuk mengirim ulang UUID & payload identik.`
            return
        }

        if (wasUncertainBeforeAttempt || parsed.status === 409) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            fieldErrors.value = parsed.status === 422 ? (parsed.errors || {}) : {}
            generalError.value = `${parsed.message} Snapshot tetap dikunci agar tidak mengirim UUID baru dan menimbulkan pengajuan ganda.`
            return
        }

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
        await executeStage(pendingSnapshot.value.payload, true)
        return
    }

    const rows = stageableDetails.value.map((detail) => ({
        goods_receipt_item_detail_id: detail.id,
        quantity: rowQuantities.value[detail.id] ?? '',
        quantity_receiving_held: detail.quantity_receiving_held,
        allows_fraction: detail.allows_fraction,
        unit_code: detail.unit_code,
        unit_name: detail.unit_name,
    }))

    const validation = validateAndBuildQcTransferPayload({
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
        generalError.value = Object.values(validation.errors)[0] || 'Periksa kembali kuantitas pengajuan QC.'
        return
    }

    await executeStage(validation.payload, false)
}

function handleReloadLocationsAndDetail() {
    loadQcLocations()
    emit('reload-detail')
}
</script>

<template>
    <section
        v-if="Boolean(pendingSnapshot) || (isPostedReceipt && hasAnyStageable)"
        class="rounded-2xl border border-blue-200/90 bg-white p-5 sm:p-6 shadow-2xs space-y-4"
        aria-label="Pengajuan Inspeksi QC (Penerimaan ke Lokasi QC)"
    >
        <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="flex items-start gap-3">
                <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#014BAA] border border-blue-100">
                    <Send class="size-5" aria-hidden="true" />
                </span>
                <div>
                    <h2 class="text-base font-bold text-slate-900">Ajukan Stok ke Lokasi QC (Penerimaan → QC)</h2>
                    <p class="mt-0.5 text-xs text-slate-500">
                        Kirim sebagian atau seluruh kuantitas tertahan di Penerimaan untuk material wajib QC ke lokasi Quality Control aktif pada gudang yang sama.
                    </p>
                </div>
            </div>
        </div>

        <!-- Recovery Banner -->
        <div
            v-if="pendingSnapshot"
            role="alert"
            class="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 space-y-2.5"
        >
            <div class="flex items-center gap-2 font-bold">
                <RefreshCw class="size-4 text-amber-700 shrink-0" />
                <span>Pengajuan QC Belum Pasti — Siap Ulangi dengan UUID Sama</span>
            </div>
            <p>
                UUID: <code class="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px]">{{ pendingSnapshot.payload.client_request_id }}</code>.
                Isian dikunci pada payload awal agar tidak tercatat ganda.
            </p>
            <div class="flex flex-wrap gap-2">
                <BaseButton type="button" variant="primary" size="sm" :disabled="submitting" @click="handleSubmit">
                    {{ submitting ? 'Mengulang…' : 'Coba Ulang Pengajuan QC' }}
                </BaseButton>
            </div>
        </div>

        <div
            v-if="generalError"
            role="alert"
            class="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 space-y-2"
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
            <div v-if="hasLocationError">
                <BaseButton type="button" variant="secondary" size="sm" @click="handleReloadLocationsAndDetail">
                    <RefreshCw class="size-3.5" />
                    <span>Muat Ulang Data & Lokasi</span>
                </BaseButton>
            </div>
        </div>

        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div class="space-y-1.5">
                <label for="qc-transfer-destination" class="block text-xs font-semibold text-slate-700">
                    Lokasi Tujuan Quality Control (Gudang Sama) <span class="text-rose-600">*</span>
                </label>
                <select
                    id="qc-transfer-destination"
                    v-model="destinationLocationId"
                    :disabled="submitting || locationsLoading || Boolean(pendingSnapshot)"
                    class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/20 disabled:bg-slate-100"
                >
                    <option value="">{{ locationsLoading ? 'Memuat lokasi QC…' : 'Pilih lokasi Quality Control aktif…' }}</option>
                    <option
                        v-if="pendingSnapshot && destinationLocationId && !qcLocations.some((loc) => String(loc.id) === String(destinationLocationId))"
                        :value="String(destinationLocationId)"
                    >
                        Lokasi QC #{{ destinationLocationId }} (Snapshot tersimpan)
                    </option>
                    <option v-for="loc in qcLocations" :key="loc.id" :value="String(loc.id)">
                        {{ loc.code }} — {{ loc.name }}
                    </option>
                </select>
                <p v-if="locationsError" class="text-xs font-medium text-amber-800">{{ locationsError }}</p>
                <p v-else-if="!locationsLoading && qcLocations.length === 0" class="text-xs text-amber-800">
                    Tidak ditemukan lokasi aktif bertipe Quality Control pada gudang penerimaan ini.
                </p>
            </div>

            <div class="space-y-1.5">
                <label for="qc-transfer-notes" class="block text-xs font-semibold text-slate-700">
                    Catatan Pengajuan QC (Opsional)
                </label>
                <input
                    id="qc-transfer-notes"
                    v-model="notes"
                    type="text"
                    maxlength="1000"
                    placeholder="Contoh: Pengajuan sampel batch pertama ke ruang QC…"
                    :disabled="submitting || Boolean(pendingSnapshot)"
                    class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/20 disabled:bg-slate-100"
                />
            </div>
        </div>

        <div class="space-y-2.5">
            <div
                v-for="detail in qcDetails"
                :key="detail.id"
                class="rounded-xl border p-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                :class="detail.stageable ? 'border-slate-200 bg-white' : 'border-slate-200/80 bg-slate-50/70'"
            >
                <div class="min-w-0 space-y-1">
                    <div class="flex flex-wrap items-center gap-2">
                        <span class="text-sm font-semibold text-slate-900">{{ detail.item_description }}</span>
                        <span v-if="detail.lot_number" class="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-700">
                            Lot {{ detail.lot_number }}
                        </span>
                    </div>
                    <p class="text-xs text-slate-500 tabular-nums">
                        Tertahan di Penerimaan:
                        <strong class="text-[#014BAA]">{{ formatDetailQuantity(detail.quantity_receiving_held, detail.unit_code, detail.unit_name) }}</strong>
                    </p>
                </div>

                <div
                    v-if="detail.stageable || (Boolean(pendingSnapshot) && rowQuantities[detail.id] !== undefined)"
                    class="flex items-center gap-2 shrink-0"
                >
                    <div class="w-40">
                        <label :for="`qc-stage-qty-${detail.id}`" class="sr-only">Kuantitas ajukan QC untuk detail {{ detail.id }}</label>
                        <input
                            :id="`qc-stage-qty-${detail.id}`"
                            :value="rowQuantities[detail.id] ?? ''"
                            type="text"
                            inputmode="decimal"
                            :placeholder="`Maks ${formatDetailQuantity(detail.quantity_receiving_held)}`"
                            :disabled="submitting || Boolean(pendingSnapshot)"
                            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right font-mono text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/20 disabled:bg-slate-100"
                            @input="setRowQuantity(detail.id, $event.target.value)"
                        />
                    </div>
                    <button
                        type="button"
                        class="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-2 text-xs font-semibold text-[#014BAA] hover:bg-blue-100 disabled:opacity-40 cursor-pointer"
                        :disabled="submitting || Boolean(pendingSnapshot)"
                        @click="fillFullReceiving(detail)"
                    >
                        Penuh
                    </button>
                </div>
                <div v-else class="inline-flex items-center gap-1 text-xs font-medium text-slate-500 shrink-0">
                    <Lock class="size-3.5" />
                    <span>Seluruh kuantitas sudah diajukan ke QC</span>
                </div>
            </div>
        </div>

        <div v-if="!pendingSnapshot" class="flex justify-end pt-2">
            <BaseButton
                type="button"
                variant="primary"
                size="sm"
                :disabled="submitting || stageableDetails.length === 0 || qcLocations.length === 0"
                @click="handleSubmit"
            >
                <Send class="size-4" aria-hidden="true" />
                <span>{{ submitting ? 'Mengirim ke QC…' : 'Ajukan ke Lokasi QC' }}</span>
            </BaseButton>
        </div>
    </section>
</template>
