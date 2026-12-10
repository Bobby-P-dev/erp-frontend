<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { ClipboardCheck, AlertTriangle, RefreshCw } from '@lucide/vue'
import BaseButton from '../ui/BaseButton.vue'
import { useAuthStore } from '../../stores/auth.js'
import { listWarehouseLocations } from '../../services/warehouseMasterServices.js'
import { createGoodsReceiptQcResult } from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { generateUuidV4 } from '../../utils/uuid.js'
import { lineAllowsFraction } from '../../utils/supplierPurchaseOrderShipment.js'
import {
    filterActiveQuarantineLocations,
    validateAndBuildQcResultPayload,
    isUncertainOutcome,
    isValidQcResultDocument,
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

const emit = defineEmits(['inspected', 'reload-detail'])
const authStore = useAuthStore()

const quarantineLocations = ref([])
const locationsLoading = ref(false)
const locationsError = ref('')
const selectedTransferId = ref('')
const quarantineLocationId = ref('')
const notes = ref('')
const lineInputs = ref({})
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

const isPostedReceipt = computed(
    () => props.receipt?.status === 'completed' && props.receipt?.posting_status === 'posted' && Boolean(props.receipt?.stock_posting_id)
)

const itemAllowsFractionById = computed(() => {
    const map = new Map()
    ;(props.receipt?.items || []).forEach((item) => {
        map.set(Number(item.id), lineAllowsFraction(item))
    })
    return map
})

const postedTransfers = computed(() =>
    (Array.isArray(props.receipt?.qc_transfers) ? props.receipt.qc_transfers : [])
        .filter((t) => t?.status === 'posted')
)

const transfersWithPendingSnapshot = computed(() => {
    const out = []
    for (const t of postedTransfers.value) {
        const snap = loadPendingActionSnapshot({
            kind: 'qc_result',
            userId: authStore.user?.id,
            companyId: Number(props.companyId),
            resourceId: Number(t.id),
        })
        if (snap?.payload) {
            out.push({ transfer: t, snapshot: snap })
        }
    }
    return out
})

const inspectableTransfers = computed(() => {
    const snapIds = new Set(transfersWithPendingSnapshot.value.map((x) => Number(x.transfer.id)))
    return postedTransfers.value.filter((t) => {
        if (snapIds.has(Number(t.id))) return true
        return (Array.isArray(t.lines) ? t.lines : []).some((l) => hasPositiveScaled(l.quantity_remaining))
    })
})

const activeTransfer = computed(() =>
    inspectableTransfers.value.find((t) => String(t.id) === String(selectedTransferId.value)) || null
)

const recoveryContext = computed(() => ({
    kind: 'qc_result',
    userId: authStore.user?.id,
    companyId: Number(props.companyId),
    resourceId: Number(activeTransfer.value?.id || 0),
}))

const activeLines = computed(() => {
    if (!activeTransfer.value) return []
    const snapLines = new Map()
    ;(pendingSnapshot.value?.payload?.lines || []).forEach((l) => {
        snapLines.set(Number(l.goods_receipt_qc_transfer_line_id), l)
    })
    return (activeTransfer.value.lines || []).filter((line) =>
        hasPositiveScaled(line.quantity_remaining) || snapLines.has(Number(line.id))
    )
})

const hasAnyFailedInput = computed(() =>
    activeLines.value.some((line) => {
        const raw = String(lineInputs.value[line.id]?.quantity_failed ?? '').trim()
        return raw !== '' && raw !== '0' && raw !== '0.0000'
    })
)

const hasLocationError = computed(() => Boolean(fieldErrors.value.quarantine_location_id || fieldErrors.value.qc_location_id))

async function loadQuarantineLocations() {
    const token = ++locationRequestToken
    quarantineLocations.value = []
    locationsError.value = ''

    const warehouseId = props.receipt?.receiving_warehouse_id
    if (!props.companyId || !warehouseId) return

    locationsLoading.value = true
    try {
        const list = await listWarehouseLocations(props.companyId, warehouseId)
        if (token !== locationRequestToken) return
        quarantineLocations.value = filterActiveQuarantineLocations(list, warehouseId)
        if (quarantineLocations.value.length === 1 && !quarantineLocationId.value) {
            quarantineLocationId.value = String(quarantineLocations.value[0].id)
        }
    } catch (err) {
        if (token !== locationRequestToken) return
        const parsed = extractApiError(err, 'Gagal memuat lokasi Karantina aktif pada gudang penerimaan.')
        locationsError.value = parsed.status === 403
            ? 'Akses baca master gudang (warehouse-master.read) diperlukan untuk memuat pilihan lokasi Karantina di gudang ini.'
            : parsed.message
    } finally {
        if (token === locationRequestToken) {
            locationsLoading.value = false
        }
    }
}

function hydrateSelectedTransferState() {
    submitContextToken++
    submitting.value = false
    fieldErrors.value = {}
    generalError.value = ''
    notes.value = ''
    lineInputs.value = {}
    pendingSnapshot.value = null
    uncertainOutcome.value = false

    if (!activeTransfer.value) return

    const snap = loadPendingActionSnapshot(recoveryContext.value)
    if (snap?.payload) {
        pendingSnapshot.value = snap
        uncertainOutcome.value = true
        quarantineLocationId.value = snap.payload.quarantine_location_id ? String(snap.payload.quarantine_location_id) : ''
        notes.value = snap.payload.notes || ''
        const nextMap = {}
        ;(snap.payload.lines || []).forEach((line) => {
            nextMap[line.goods_receipt_qc_transfer_line_id] = {
                quantity_passed: line.quantity_passed ?? '0',
                quantity_failed: line.quantity_failed ?? '0',
                failure_reason: line.failure_reason ?? '',
            }
        })
        lineInputs.value = nextMap
    } else if (quarantineLocations.value.length === 1) {
        quarantineLocationId.value = String(quarantineLocations.value[0].id)
    } else {
        quarantineLocationId.value = ''
    }
}

function updateLineField(lineId, field, value) {
    if (pendingSnapshot.value || submitting.value) return
    const prev = lineInputs.value[lineId] || { quantity_passed: '', quantity_failed: '0', failure_reason: '' }
    lineInputs.value = {
        ...lineInputs.value,
        [lineId]: {
            ...prev,
            [field]: value,
        },
    }
}

function fillAllPassed(line) {
    if (pendingSnapshot.value || submitting.value) return
    lineInputs.value = {
        ...lineInputs.value,
        [line.id]: {
            quantity_passed: line.quantity_remaining,
            quantity_failed: '0',
            failure_reason: '',
        },
    }
}

watch(
    () => [props.companyId, props.receipt?.id, props.receipt?.receiving_warehouse_id, authStore.user?.id, inspectableTransfers.value.map((t) => t.id).join(',')],
    () => {
        const list = inspectableTransfers.value
        if (list.length === 0) {
            selectedTransferId.value = ''
            pendingSnapshot.value = null
            uncertainOutcome.value = false
            return
        }
        const snapEntry = transfersWithPendingSnapshot.value[0]
        if (snapEntry) {
            selectedTransferId.value = String(snapEntry.transfer.id)
        } else if (!list.some((t) => String(t.id) === String(selectedTransferId.value))) {
            selectedTransferId.value = String(list[0].id)
        }

        if (isPostedReceipt.value || Boolean(snapEntry)) {
            loadQuarantineLocations()
        }
        hydrateSelectedTransferState()
    },
    { immediate: true }
)

watch(selectedTransferId, () => {
    hydrateSelectedTransferState()
})

async function executeRecordResult(payloadToSend, isRetry = false) {
    const reqUuid = String(payloadToSend?.client_request_id ?? '').trim().toLowerCase()
    if (submitting.value || !reqUuid || !activeTransfer.value || inFlightRequestIds.has(reqUuid)) return

    const ctx = { ...recoveryContext.value }
    const originReceiptId = Number(props.receipt?.id || 0)
    const token = ++submitContextToken
    const wasUncertainBeforeAttempt = Boolean(isRetry || uncertainOutcome.value)

    if (!isRetry) {
        const saved = savePendingActionSnapshot(ctx, payloadToSend)
        if (!saved.ok) {
            generalError.value = saved.error || 'Gagal menyimpan snapshot pemulihan sebelum mencatat hasil QC.'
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
        const result = await createGoodsReceiptQcResult(ctx.companyId, ctx.resourceId, payloadToSend)
        const isValidDoc =
            (result.status === 200 || result.status === 201)
            && isValidQcResultDocument(result.data, {
                companyId: ctx.companyId,
                transferId: ctx.resourceId,
                receiptId: originReceiptId,
                clientRequestId: reqUuid,
            })

        if (!isValidDoc) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            generalError.value =
                'Respons server tidak memuat data dokumen hasil QC yang valid sehingga hasil belum pasti. Gunakan "Coba Ulang Hasil QC" dengan UUID yang sama.'
            return
        }

        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (!isOriginContextActive()) return

        pendingSnapshot.value = null
        uncertainOutcome.value = false
        lineInputs.value = {}
        notes.value = ''
        showToast.success(
            result.status === 200 ? 'Hasil QC Sudah Tercatat (Replay)' : 'Hasil Inspeksi QC Disimpan',
            result.message
        )
        emit('inspected', result.data)
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal menyimpan hasil inspeksi QC.')
        if (isUncertainOutcome(parsed)) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            generalError.value = isRetry
                ? `Percobaan ulang hasil QC masih belum mendapat kepastian (${parsed.message}). Ulangi lagi dengan UUID & payload yang sama.`
                : `Hasil pencatatan QC belum pasti (${parsed.message}). Klik "Coba Ulang Hasil QC" untuk mengirim ulang UUID & payload identik.`
            return
        }

        if (wasUncertainBeforeAttempt || parsed.status === 409) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            fieldErrors.value = parsed.status === 422 ? (parsed.errors || {}) : {}
            generalError.value = `${parsed.message} Snapshot tetap dikunci agar tidak mengirim UUID baru dan menimbulkan hasil QC ganda.`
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
        await executeRecordResult(pendingSnapshot.value.payload, true)
        return
    }

    const rows = activeLines.value.map((line) => {
        const entry = lineInputs.value[line.id] || {}
        return {
            goods_receipt_qc_transfer_line_id: line.id,
            quantity_passed: entry.quantity_passed ?? '',
            quantity_failed: entry.quantity_failed ?? '',
            failure_reason: entry.failure_reason ?? '',
            quantity_remaining: line.quantity_remaining,
            allows_fraction: itemAllowsFractionById.value.get(Number(line.goods_receipt_item_id)) ?? true,
            unit_code: line.unit_code || '',
            unit_name: line.unit_name || '',
        }
    })

    const validation = validateAndBuildQcResultPayload({
        quarantineLocationId: quarantineLocationId.value,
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
        generalError.value = Object.values(validation.errors)[0] || 'Periksa kembali kuantitas lulus/gagal QC dan alasan kegagalan.'
        return
    }

    await executeRecordResult(validation.payload, false)
}

function handleReloadLocationsAndDetail() {
    loadQuarantineLocations()
    emit('reload-detail')
}
</script>

<template>
    <section
        v-if="inspectableTransfers.length > 0 && (isPostedReceipt || Boolean(pendingSnapshot))"
        class="rounded-2xl border border-amber-200/90 bg-white p-5 sm:p-6 shadow-2xs space-y-4"
        aria-label="Catat Hasil Inspeksi QC"
    >
        <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="flex items-start gap-3">
                <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-800 border border-amber-200">
                    <ClipboardCheck class="size-5" aria-hidden="true" />
                </span>
                <div>
                    <h2 class="text-base font-bold text-slate-900">Catat Hasil Inspeksi QC</h2>
                    <p class="mt-0.5 text-xs text-slate-500">
                        Catat kuantitas lulus dan gagal per baris pengajuan QC (mendukung parsial). Kuantitas lulus tetap tertahan di lokasi QC hingga BC Exim & putaway; kuantitas gagal langsung dipindahkan ke Karantina.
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
                <span>Pencatatan Hasil QC Belum Pasti — Siap Ulangi dengan UUID Sama</span>
            </div>
            <p>
                Pengajuan #{{ pendingSnapshot.resourceId }} · UUID:
                <code class="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px]">{{ pendingSnapshot.payload.client_request_id }}</code>.
                Isian dikunci pada payload awal agar hasil QC tidak tercatat ganda.
            </p>
            <div class="flex flex-wrap gap-2">
                <BaseButton type="button" variant="primary" size="sm" :disabled="submitting" @click="handleSubmit">
                    {{ submitting ? 'Mengulang…' : 'Coba Ulang Hasil QC' }}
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

        <!-- Transfer Selector & Quarantine Location -->
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div class="space-y-1.5">
                <label for="qc-result-transfer" class="block text-xs font-semibold text-slate-700">
                    Dokumen Pengajuan QC <span class="text-rose-600">*</span>
                </label>
                <select
                    id="qc-result-transfer"
                    v-model="selectedTransferId"
                    :disabled="submitting || Boolean(pendingSnapshot)"
                    class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                >
                    <option v-for="t in inspectableTransfers" :key="t.id" :value="String(t.id)">
                        Pengajuan QC #{{ t.id }} · Lokasi {{ t.destination_snapshot?.destination_location_code || `#${t.destination_location_id}` }}
                    </option>
                </select>
            </div>

            <div class="space-y-1.5">
                <label for="qc-result-quarantine-location" class="block text-xs font-semibold text-slate-700">
                    Lokasi Karantina (Gudang Sama)
                    <span v-if="hasAnyFailedInput" class="text-rose-600">* wajib karena ada gagal QC</span>
                    <span v-else class="text-slate-400">(wajib jika ada gagal QC)</span>
                </label>
                <select
                    id="qc-result-quarantine-location"
                    v-model="quarantineLocationId"
                    :disabled="submitting || locationsLoading || Boolean(pendingSnapshot)"
                    class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                >
                    <option value="">{{ locationsLoading ? 'Memuat lokasi Karantina…' : 'Pilih lokasi Karantina aktif…' }}</option>
                    <option
                        v-if="pendingSnapshot && quarantineLocationId && !quarantineLocations.some((loc) => String(loc.id) === String(quarantineLocationId))"
                        :value="String(quarantineLocationId)"
                    >
                        Karantina #{{ quarantineLocationId }} (Snapshot tersimpan)
                    </option>
                    <option v-for="loc in quarantineLocations" :key="loc.id" :value="String(loc.id)">
                        {{ loc.code }} — {{ loc.name }}
                    </option>
                </select>
                <p v-if="locationsError" class="text-xs font-medium text-amber-800">{{ locationsError }}</p>
                <p v-else-if="hasAnyFailedInput && !locationsLoading && quarantineLocations.length === 0" class="text-xs text-rose-700">
                    Tidak ditemukan lokasi aktif bertipe Karantina pada gudang penerimaan ini.
                </p>
            </div>
        </div>

        <!-- Per-Line Inspection Inputs -->
        <div v-if="activeTransfer" class="space-y-3">
            <div
                v-for="line in activeLines"
                :key="line.id"
                class="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-3"
            >
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="space-y-0.5">
                        <div class="flex flex-wrap items-center gap-2">
                            <span class="text-sm font-bold text-slate-900">{{ line.item_description || `Item #${line.item_id}` }}</span>
                            <span v-if="line.lot_number" class="rounded bg-white border border-slate-200 px-2 py-0.5 font-mono text-xs font-semibold text-slate-700">
                                Lot {{ line.lot_number }}
                            </span>
                            <span class="font-mono text-[11px] text-slate-500">Baris #{{ line.id }}</span>
                        </div>
                        <p class="text-xs text-slate-500 tabular-nums">
                            Diajukan: <strong class="text-slate-800">{{ formatDetailQuantity(line.quantity, line.unit_code, line.unit_name) }}</strong>
                            · Sudah diputuskan: Lulus {{ formatDetailQuantity(line.quantity_passed, line.unit_code, line.unit_name) }}, Gagal {{ formatDetailQuantity(line.quantity_failed, line.unit_code, line.unit_name) }}
                            · Sisa belum diputuskan: <strong class="text-amber-800">{{ formatDetailQuantity(line.quantity_remaining, line.unit_code, line.unit_name) }}</strong>
                        </p>
                    </div>

                    <button
                        v-if="!pendingSnapshot && hasPositiveScaled(line.quantity_remaining)"
                        type="button"
                        class="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-[#014BAA] hover:bg-blue-100 disabled:opacity-40 cursor-pointer"
                        :disabled="submitting"
                        @click="fillAllPassed(line)"
                    >
                        Semua Lulus
                    </button>
                </div>

                <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div class="space-y-1">
                        <label :for="`qc-pass-${line.id}`" class="block text-xs font-semibold text-slate-700">
                            Kuantitas Lulus QC
                        </label>
                        <input
                            :id="`qc-pass-${line.id}`"
                            :value="lineInputs[line.id]?.quantity_passed ?? ''"
                            type="text"
                            inputmode="decimal"
                            :placeholder="`0 (maks ${formatDetailQuantity(line.quantity_remaining)})`"
                            :disabled="submitting || Boolean(pendingSnapshot)"
                            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right font-mono text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                            @input="updateLineField(line.id, 'quantity_passed', $event.target.value)"
                        />
                    </div>

                    <div class="space-y-1">
                        <label :for="`qc-fail-${line.id}`" class="block text-xs font-semibold text-slate-700">
                            Kuantitas Gagal (→ Karantina)
                        </label>
                        <input
                            :id="`qc-fail-${line.id}`"
                            :value="lineInputs[line.id]?.quantity_failed ?? ''"
                            type="text"
                            inputmode="decimal"
                            placeholder="0"
                            :disabled="submitting || Boolean(pendingSnapshot)"
                            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right font-mono text-sm text-slate-900 focus:border-rose-500 focus:outline-none disabled:bg-slate-100"
                            @input="updateLineField(line.id, 'quantity_failed', $event.target.value)"
                        />
                    </div>

                    <div class="space-y-1">
                        <label :for="`qc-fail-reason-${line.id}`" class="block text-xs font-semibold text-slate-700">
                            Alasan Gagal QC
                            <span
                                v-if="String(lineInputs[line.id]?.quantity_failed ?? '').trim() && !['0', '0.0000'].includes(String(lineInputs[line.id]?.quantity_failed ?? '').trim())"
                                class="text-rose-600"
                            >*</span>
                        </label>
                        <input
                            :id="`qc-fail-reason-${line.id}`"
                            :value="lineInputs[line.id]?.failure_reason ?? ''"
                            type="text"
                            maxlength="255"
                            placeholder="Wajib diisi jika gagal > 0…"
                            :disabled="submitting || Boolean(pendingSnapshot)"
                            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-rose-500 focus:outline-none disabled:bg-slate-100"
                            @input="updateLineField(line.id, 'failure_reason', $event.target.value)"
                        />
                    </div>
                </div>
            </div>
        </div>

        <div class="space-y-1.5">
            <label for="qc-result-notes" class="block text-xs font-semibold text-slate-700">
                Catatan Inspeksi QC (Opsional)
            </label>
            <input
                id="qc-result-notes"
                v-model="notes"
                type="text"
                maxlength="1000"
                placeholder="Nomor laporan uji lab atau catatan inspektor…"
                :disabled="submitting || Boolean(pendingSnapshot)"
                class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
            />
        </div>

        <div v-if="!pendingSnapshot" class="flex justify-end pt-2">
            <BaseButton
                type="button"
                variant="primary"
                size="sm"
                :disabled="submitting || activeLines.length === 0"
                @click="handleSubmit"
            >
                <ClipboardCheck class="size-4" aria-hidden="true" />
                <span>{{ submitting ? 'Menyimpan Hasil QC…' : 'Simpan Hasil Inspeksi QC' }}</span>
            </BaseButton>
        </div>
    </section>
</template>
