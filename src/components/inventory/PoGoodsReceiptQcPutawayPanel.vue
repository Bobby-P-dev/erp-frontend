<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { ArrowRightLeft, AlertTriangle, RefreshCw, Lock, CheckCircle2 } from '@lucide/vue'
import BaseButton from '../ui/BaseButton.vue'
import { useAuthStore } from '../../stores/auth.js'
import { listWarehouseLocations } from '../../services/warehouseMasterServices.js'
import { createGoodsReceiptQcPutaway } from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { generateUuidV4 } from '../../utils/uuid.js'
import { lineAllowsFraction } from '../../utils/supplierPurchaseOrderShipment.js'
import {
    filterActiveRawMaterialLocations,
    extractQcPassedSourceLocations,
    getDetailStageAllocationQuantity,
    validateAndBuildQcPutawayPayload,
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

const emit = defineEmits(['putaway-posted', 'reload-detail'])
const authStore = useAuthStore()

const rawMaterialLocations = ref([])
const locationsLoading = ref(false)
const locationsError = ref('')
const sourceLocationId = ref('')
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
    kind: 'qc_putaway',
    userId: authStore.user?.id,
    companyId: Number(props.companyId),
    resourceId: Number(props.receipt?.id || 0),
}))

const isPostedReceipt = computed(
    () => props.receipt?.status === 'completed' && props.receipt?.posting_status === 'posted' && Boolean(props.receipt?.stock_posting_id)
)

const qcSourceLocations = computed(() => extractQcPassedSourceLocations(props.receipt))

const hasAnyQcRequiredTracked = computed(() =>
    (props.receipt?.items || []).some((item) =>
        (item.details || []).some((d) => Boolean(d.is_stock_tracked) && d.qc_required === true)
    )
)

const flatQcDetails = computed(() => {
    const out = []
    const srcId = sourceLocationId.value ? Number(sourceLocationId.value) : null
    ;(props.receipt?.items || []).forEach((item) => {
        const allowsFraction = lineAllowsFraction(item)
        ;(item.details || []).forEach((detail) => {
            if (!detail.is_stock_tracked || detail.qc_required !== true) return

            const qcPassedAtSource = srcId
                ? getDetailStageAllocationQuantity(detail, 'qc_passed', srcId)
                : '0.0000'
            const qcPassedTotal = getDetailStageAllocationQuantity(detail, 'qc_passed')
            const hasQcPassedAtSource = hasPositiveScaled(qcPassedAtSource)
            const hasDefinitiveBc =
                detail.customs_status === 'assigned'
                && Boolean(String(detail.customs_document_number || '').trim())

            let blockReason = ''
            if (!srcId) {
                blockReason = hasPositiveScaled(qcPassedTotal)
                    ? 'Pilih lokasi sumber QC terlebih dahulu'
                    : 'Belum ada kuantitas lulus QC yang menunggu putaway'
            } else if (!hasQcPassedAtSource) {
                blockReason = hasPositiveScaled(qcPassedTotal)
                    ? 'Stok lulus QC lot ini berada di lokasi QC lain'
                    : 'Belum ada kuantitas lulus QC pada lokasi sumber ini'
            } else if (!hasDefinitiveBc) {
                blockReason = 'Menunggu penetapan nomor BC definitif dari Exim (BC referensi supplier tidak membuka putaway)'
            }

            out.push({
                ...detail,
                item_description: item.item_description,
                unit_code: item.unit?.code || '',
                unit_name: item.unit?.name || '',
                allows_fraction: allowsFraction,
                qc_passed_at_source: qcPassedAtSource,
                qc_passed_total: qcPassedTotal,
                putawayable: hasQcPassedAtSource && hasDefinitiveBc,
                blockReason,
            })
        })
    })
    return out
})

const putawayableDetails = computed(() => flatQcDetails.value.filter((d) => d.putawayable))
const hasAnyQcPassed = computed(() => qcSourceLocations.value.length > 0)
const hasLocationError = computed(() => Boolean(fieldErrors.value.source_location_id || fieldErrors.value.destination_location_id))

async function loadRawMaterialLocations() {
    const token = ++locationRequestToken
    rawMaterialLocations.value = []
    locationsError.value = ''

    const warehouseId = props.receipt?.receiving_warehouse_id
    if (!props.companyId || !warehouseId) return

    locationsLoading.value = true
    try {
        const list = await listWarehouseLocations(props.companyId, warehouseId)
        if (token !== locationRequestToken) return
        rawMaterialLocations.value = filterActiveRawMaterialLocations(list, warehouseId)
        if (rawMaterialLocations.value.length === 1 && !destinationLocationId.value) {
            destinationLocationId.value = String(rawMaterialLocations.value[0].id)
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
    sourceLocationId.value = String(snap.payload.source_location_id || '')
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

function fillFullQcPassed(detail) {
    if (pendingSnapshot.value || submitting.value) return
    setRowQuantity(detail.id, detail.qc_passed_at_source)
}

function handleSourceChange() {
    if (pendingSnapshot.value) return
    rowQuantities.value = {}
    fieldErrors.value = {}
    generalError.value = ''
}

watch(
    () => [props.companyId, props.receipt?.id, props.receipt?.receiving_warehouse_id, authStore.user?.id],
    () => {
        submitContextToken++
        submitting.value = false
        fieldErrors.value = {}
        generalError.value = ''
        sourceLocationId.value = ''
        destinationLocationId.value = ''
        notes.value = ''
        rowQuantities.value = {}
        pendingSnapshot.value = null
        uncertainOutcome.value = false

        hydrateRecoveryIfPresent()
        if (!pendingSnapshot.value && qcSourceLocations.value.length === 1) {
            sourceLocationId.value = String(qcSourceLocations.value[0].id)
        }
        if ((isPostedReceipt.value && hasAnyQcRequiredTracked.value) || Boolean(pendingSnapshot.value)) {
            loadRawMaterialLocations()
        }
    },
    { immediate: true }
)

watch(qcSourceLocations, (locs) => {
    if (pendingSnapshot.value) return
    if (locs.length === 1 && !sourceLocationId.value) {
        sourceLocationId.value = String(locs[0].id)
    } else if (sourceLocationId.value && !locs.some((l) => String(l.id) === String(sourceLocationId.value))) {
        sourceLocationId.value = locs.length === 1 ? String(locs[0].id) : ''
    }
    if (locs.length > 0 && rawMaterialLocations.value.length === 0 && !locationsLoading.value && !locationsError.value) {
        loadRawMaterialLocations()
    }
})

async function executePutaway(payloadToSend, isRetry = false) {
    const reqUuid = String(payloadToSend?.client_request_id ?? '').trim().toLowerCase()
    if (submitting.value || !reqUuid || inFlightRequestIds.has(reqUuid)) return

    const ctx = { ...recoveryContext.value }
    const token = ++submitContextToken
    const wasUncertainBeforeAttempt = Boolean(isRetry || uncertainOutcome.value)

    if (!isRetry) {
        const saved = savePendingActionSnapshot(ctx, payloadToSend)
        if (!saved.ok) {
            generalError.value = saved.error || 'Gagal menyimpan snapshot pemulihan sebelum mengirim putaway QC.'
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
        const result = await createGoodsReceiptQcPutaway(ctx.companyId, ctx.resourceId, payloadToSend)
        const isValidDoc =
            (result.status === 200 || result.status === 201)
            && isValidStockReleaseDocument(result.data, {
                companyId: ctx.companyId,
                receiptId: ctx.resourceId,
                clientRequestId: reqUuid,
                expectedReleaseType: 'qc_putaway',
            })

        if (!isValidDoc) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            generalError.value =
                'Respons server tidak memuat data dokumen putaway QC yang valid sehingga hasil belum pasti. Gunakan "Coba Ulang Putaway QC" dengan UUID yang sama.'
            return
        }

        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (!isOriginContextActive()) return

        pendingSnapshot.value = null
        uncertainOutcome.value = false
        rowQuantities.value = {}
        notes.value = ''
        showToast.success(
            result.status === 200 ? 'Putaway QC Sudah Tercatat (Replay)' : 'Putaway QC Diposting ke Bahan Baku',
            result.message
        )
        emit('putaway-posted', result.data)
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal memposting putaway stok lulus QC ke Bahan Baku.')
        if (isUncertainOutcome(parsed)) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            generalError.value = isRetry
                ? `Percobaan ulang putaway QC masih belum mendapat kepastian (${parsed.message}). Gunakan "Coba Ulang Putaway QC" dengan UUID & payload yang sama.`
                : `Hasil putaway QC belum pasti (${parsed.message}). Klik "Coba Ulang Putaway QC" untuk mengirim ulang UUID & payload identik.`
            return
        }

        if (wasUncertainBeforeAttempt || parsed.status === 409) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            fieldErrors.value = parsed.status === 422 ? (parsed.errors || {}) : {}
            generalError.value = `${parsed.message} Snapshot tetap dikunci agar tidak membuat dokumen putaway ganda.`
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
        await executePutaway(pendingSnapshot.value.payload, true)
        return
    }

    const rows = putawayableDetails.value.map((detail) => ({
        goods_receipt_item_detail_id: detail.id,
        quantity: rowQuantities.value[detail.id] ?? '',
        qc_required: detail.qc_required,
        customs_status: detail.customs_status,
        customs_document_number: detail.customs_document_number,
        qc_passed_at_source: detail.qc_passed_at_source,
        allows_fraction: detail.allows_fraction,
        unit_code: detail.unit_code,
        unit_name: detail.unit_name,
    }))

    const validation = validateAndBuildQcPutawayPayload({
        sourceLocationId: sourceLocationId.value,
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
        generalError.value = Object.values(validation.errors)[0] || 'Periksa kembali data putaway QC.'
        return
    }

    await executePutaway(validation.payload, false)
}

function handleReloadLocationsAndDetail() {
    loadRawMaterialLocations()
    emit('reload-detail')
}
</script>

<template>
    <section
        v-if="Boolean(pendingSnapshot) || (isPostedReceipt && hasAnyQcRequiredTracked && hasAnyQcPassed)"
        class="rounded-2xl border border-emerald-200/90 bg-white p-5 sm:p-6 shadow-2xs space-y-4"
        aria-label="Putaway Stok Lulus QC ke Bahan Baku"
    >
        <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="flex items-start gap-3">
                <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200">
                    <ArrowRightLeft class="size-5" aria-hidden="true" />
                </span>
                <div>
                    <h2 class="text-base font-bold text-slate-900">Putaway Stok Lulus QC ke Bahan Baku (QC → Bahan Baku)</h2>
                    <p class="mt-0.5 text-xs text-slate-500">
                        Stok material wajib QC baru tersedia untuk produksi setelah kuantitasnya lulus QC, Exim menetapkan BC definitif per rincian, dan putaway diposting ke lokasi Bahan Baku aktif pada gudang yang sama.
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
                <span>Permintaan Putaway QC Belum Pasti — Siap Ulangi dengan UUID Sama</span>
            </div>
            <p>
                UUID: <code class="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px]">{{ pendingSnapshot.payload.client_request_id }}</code>.
                Isian dikunci pada lokasi sumber, tujuan, dan kuantitas awal agar putaway tidak tercatat ganda.
            </p>
            <div class="flex flex-wrap gap-2">
                <BaseButton type="button" variant="primary" size="sm" :disabled="submitting" @click="handleSubmit">
                    {{ submitting ? 'Mengulang…' : 'Coba Ulang Putaway QC' }}
                </BaseButton>
            </div>
        </div>

        <!-- Error Banner (including 422 source_location_id reload action) -->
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

        <!-- Source QC Location & Destination Raw Material Location Pickers -->
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div class="space-y-1.5">
                <label for="qc-putaway-source" class="block text-xs font-semibold text-slate-700">
                    Lokasi Sumber QC (Stok Lulus QC) <span class="text-rose-600">*</span>
                </label>
                <select
                    id="qc-putaway-source"
                    v-model="sourceLocationId"
                    :disabled="submitting || Boolean(pendingSnapshot)"
                    class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                    @change="handleSourceChange"
                >
                    <option value="">Pilih lokasi QC sumber…</option>
                    <option
                        v-if="pendingSnapshot && sourceLocationId && !qcSourceLocations.some((loc) => String(loc.id) === String(sourceLocationId))"
                        :value="String(sourceLocationId)"
                    >
                        Lokasi QC #{{ sourceLocationId }} (Snapshot tersimpan)
                    </option>
                    <option v-for="loc in qcSourceLocations" :key="loc.id" :value="String(loc.id)">
                        {{ loc.code }} — {{ loc.name }}
                    </option>
                </select>
                <p v-if="fieldErrors.source_location_id" class="text-xs font-medium text-rose-600">
                    {{ fieldErrors.source_location_id[0] }}
                </p>
            </div>

            <div class="space-y-1.5">
                <label for="qc-putaway-destination" class="block text-xs font-semibold text-slate-700">
                    Lokasi Tujuan Bahan Baku (Gudang Sama) <span class="text-rose-600">*</span>
                </label>
                <select
                    id="qc-putaway-destination"
                    v-model="destinationLocationId"
                    :disabled="submitting || locationsLoading || Boolean(pendingSnapshot)"
                    class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                >
                    <option value="">{{ locationsLoading ? 'Memuat lokasi Bahan Baku…' : 'Pilih lokasi Bahan Baku aktif…' }}</option>
                    <option
                        v-if="pendingSnapshot && destinationLocationId && !rawMaterialLocations.some((loc) => String(loc.id) === String(destinationLocationId))"
                        :value="String(destinationLocationId)"
                    >
                        Lokasi Bahan Baku #{{ destinationLocationId }} (Snapshot tersimpan)
                    </option>
                    <option v-for="loc in rawMaterialLocations" :key="loc.id" :value="String(loc.id)">
                        {{ loc.code }} — {{ loc.name }}
                    </option>
                </select>
                <p v-if="locationsError" class="text-xs font-medium text-amber-800">{{ locationsError }}</p>
                <p v-else-if="!locationsLoading && rawMaterialLocations.length === 0" class="text-xs text-amber-800">
                    Tidak ditemukan lokasi aktif bertipe Bahan Baku pada gudang penerimaan ini.
                </p>
                <p v-if="fieldErrors.destination_location_id" class="text-xs font-medium text-rose-600">
                    {{ fieldErrors.destination_location_id[0] }}
                </p>
            </div>

            <div class="space-y-1.5">
                <label for="qc-putaway-notes" class="block text-xs font-semibold text-slate-700">
                    Catatan Putaway (Opsional)
                </label>
                <input
                    id="qc-putaway-notes"
                    v-model="notes"
                    type="text"
                    maxlength="1000"
                    placeholder="Contoh: Putaway rak Bahan Baku A1…"
                    :disabled="submitting || Boolean(pendingSnapshot)"
                    class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                />
            </div>
        </div>

        <!-- Per-Lot Putaway Rows -->
        <div class="space-y-2.5">
            <div
                v-for="detail in flatQcDetails"
                :key="detail.id"
                class="rounded-xl border p-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                :class="detail.putawayable ? 'border-slate-200 bg-white' : 'border-slate-200/80 bg-slate-50/70'"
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
                            BC Exim: {{ detail.customs_document_number }}
                        </span>
                        <span
                            v-else
                            class="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800"
                        >
                            <Lock class="size-3" />
                            Menunggu BC Exim
                        </span>
                    </div>
                    <p class="text-xs text-slate-500 tabular-nums">
                        Lulus QC di lokasi sumber:
                        <strong class="text-[#014BAA]">{{ formatDetailQuantity(detail.qc_passed_at_source, detail.unit_code, detail.unit_name) }}</strong>
                        · Total lulus QC: <strong class="text-slate-700">{{ formatDetailQuantity(detail.qc_passed_total, detail.unit_code, detail.unit_name) }}</strong>
                        · Sudah dilepas: <strong class="text-emerald-700">{{ formatDetailQuantity(detail.quantity_released, detail.unit_code, detail.unit_name) }}</strong>
                    </p>
                </div>

                <div
                    v-if="detail.putawayable || (Boolean(pendingSnapshot) && rowQuantities[detail.id] !== undefined)"
                    class="flex items-center gap-2 shrink-0"
                >
                    <div class="w-40">
                        <label :for="`qc-putaway-qty-${detail.id}`" class="sr-only">Kuantitas putaway untuk detail {{ detail.id }}</label>
                        <input
                            :id="`qc-putaway-qty-${detail.id}`"
                            :value="rowQuantities[detail.id] ?? ''"
                            type="text"
                            inputmode="decimal"
                            :placeholder="`Maks ${formatDetailQuantity(detail.qc_passed_at_source)}`"
                            :disabled="submitting || Boolean(pendingSnapshot)"
                            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right font-mono text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                            @input="setRowQuantity(detail.id, $event.target.value)"
                        />
                    </div>
                    <button
                        type="button"
                        class="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-40 cursor-pointer"
                        :disabled="submitting || Boolean(pendingSnapshot)"
                        @click="fillFullQcPassed(detail)"
                    >
                        Penuh
                    </button>
                </div>
                <div v-else class="text-xs font-medium text-amber-800 max-w-xs sm:text-right">
                    {{ detail.blockReason }}
                </div>
            </div>
        </div>

        <div v-if="!pendingSnapshot" class="flex justify-end pt-2">
            <BaseButton
                type="button"
                variant="primary"
                size="sm"
                :disabled="submitting || putawayableDetails.length === 0 || rawMaterialLocations.length === 0 || !sourceLocationId"
                @click="handleSubmit"
            >
                <ArrowRightLeft class="size-4" aria-hidden="true" />
                <span>{{ submitting ? 'Memposting Putaway QC…' : 'Posting Putaway QC ke Bahan Baku' }}</span>
            </BaseButton>
        </div>
    </section>
</template>
