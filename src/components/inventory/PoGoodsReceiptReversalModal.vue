<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { RotateCcw, AlertTriangle, RefreshCw, X } from '@lucide/vue'
import BaseButton from '../ui/BaseButton.vue'
import { useAuthStore } from '../../stores/auth.js'
import {
    reversePoGoodsReceipt,
    reverseGoodsReceiptStockRelease,
    reverseGoodsReceiptQcTransfer,
    reverseGoodsReceiptQcResult,
} from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { generateUuidV4 } from '../../utils/uuid.js'
import {
    isUncertainOutcome,
    isValidReversalDocument,
    savePendingActionSnapshot,
    loadPendingActionSnapshot,
    clearPendingActionSnapshot,
} from '../../utils/poGoodsReceipt.js'
import { showToast } from '../../utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    mode: { type: String, default: 'release' }, // 'putaway' | 'release' | 'qc_result' | 'qc_transfer' | 'receipt'
    companyId: { type: [Number, String], required: true },
    targetId: { type: [Number, String], default: null },
    targetLabel: { type: String, default: '' },
    recoveryInfo: { type: Object, default: null },
})

const emit = defineEmits(['update:open', 'reversed', 'reload-detail'])
const authStore = useAuthStore()

const reason = ref('')
const submitting = ref(false)
const fieldErrors = ref({})
const generalError = ref('')
const pendingSnapshot = ref(null)
const uncertainOutcome = ref(false)

let isComponentMounted = true
let submitContextToken = 0
const inFlightRequestIds = new Set()

onBeforeUnmount(() => {
    isComponentMounted = false
    submitContextToken++
})

const modeConfig = computed(() => {
    switch (props.mode) {
        case 'putaway':
            return {
                kind: 'reverse_release',
                title: 'Balikkan Putaway QC ke Lokasi QC',
                description:
                    'Pembalikan putaway QC akan mengurangi saldo Bahan Baku, mengembalikan stok dan alokasi lulus QC (qc_passed) ke lokasi Quality Control asal, menurunkan kuantitas dilepas, dan tetap menjaga progres PO.',
                expectedStatuses: ['reversed'],
                execute: (companyId, resourceId, payload) =>
                    reverseGoodsReceiptStockRelease(companyId, resourceId, payload),
            }
        case 'qc_result':
            return {
                kind: 'reverse_qc_result',
                title: 'Balikkan Hasil Inspeksi QC',
                description:
                    'Pembalikan hasil QC akan mengembalikan alokasi ke Menunggu QC (qc_pending) dan membalik perpindahan Karantina jika ada. Wajib dilakukan setelah seluruh putaway QC terkait dibalikkan.',
                expectedStatuses: ['reversed'],
                execute: (companyId, resourceId, payload) =>
                    reverseGoodsReceiptQcResult(companyId, resourceId, payload),
            }
        case 'qc_transfer':
            return {
                kind: 'reverse_qc_transfer',
                title: 'Balikkan Pengajuan QC ke Penerimaan',
                description:
                    'Pembalikan pengajuan QC akan mengembalikan stok dan alokasi dari lokasi Quality Control ke lokasi Penerimaan asal. Wajib dilakukan setelah seluruh hasil QC terkait dibalikkan.',
                expectedStatuses: ['reversed'],
                execute: (companyId, resourceId, payload) =>
                    reverseGoodsReceiptQcTransfer(companyId, resourceId, payload),
            }
        case 'receipt':
            return {
                kind: 'reverse_gr',
                title: 'Balikkan Goods Receipt PO (Reversal GR)',
                description:
                    'Pembalikan GR PO akan membatalkan status GR (histori tetap terjaga), membalikkan saldo Penerimaan, mengembalikan kuota kiriman/lot, dan menyinkronkan progres PO. Seluruh putaway/pelepasan dan dokumen QC aktif wajib dibalikkan terlebih dahulu.',
                expectedStatuses: ['cancelled'],
                execute: (companyId, resourceId, payload) =>
                    reversePoGoodsReceipt(companyId, resourceId, payload),
            }
        default:
            return {
                kind: 'reverse_release',
                title: 'Balikkan Pelepasan Stok ke Penerimaan',
                description:
                    'Pembalikan pelepasan akan mengurangi saldo Bahan Baku, mengembalikan stok ke lokasi Penerimaan asal sebagai stok tertahan, dan menjaga snapshot BC serta progres PO.',
                expectedStatuses: ['reversed'],
                execute: (companyId, resourceId, payload) =>
                    reverseGoodsReceiptStockRelease(companyId, resourceId, payload),
            }
    }
})

const recoveryContext = computed(() => ({
    kind: modeConfig.value.kind,
    userId: authStore.user?.id,
    companyId: Number(props.companyId),
    resourceId: Number(props.targetId || 0),
}))

const title = computed(() => modeConfig.value.title)
const description = computed(() => modeConfig.value.description)

const hasReloadableValidationError = computed(() => Boolean(
    fieldErrors.value.source_location_id
    || fieldErrors.value.destination_location_id
    || fieldErrors.value.qc_result
    || fieldErrors.value.qc_transfer
    || fieldErrors.value.goods_receipt
    || fieldErrors.value.lines
))

watch(
    () => [props.open, props.mode, props.companyId, props.targetId, authStore.user?.id],
    ([isOpen]) => {
        submitContextToken++
        submitting.value = false
        fieldErrors.value = {}
        generalError.value = ''
        pendingSnapshot.value = null
        uncertainOutcome.value = false
        reason.value = ''
        if (!isOpen || !props.targetId) return

        const snap = loadPendingActionSnapshot(recoveryContext.value)
        if (snap?.payload) {
            pendingSnapshot.value = snap
            uncertainOutcome.value = true
            reason.value = snap.payload.reason || ''
        }
    },
    { immediate: true }
)

function closeModal() {
    if (submitting.value) return
    emit('update:open', false)
}

async function executeReverse(payloadToSend, isRetry = false) {
    const reqUuid = String(payloadToSend?.client_request_id ?? '').trim().toLowerCase()
    if (submitting.value || !props.targetId || !reqUuid || inFlightRequestIds.has(reqUuid)) return

    const ctx = { ...recoveryContext.value }
    const cfg = modeConfig.value
    const token = ++submitContextToken
    const wasUncertainBeforeAttempt = Boolean(isRetry || uncertainOutcome.value)

    if (!isRetry) {
        const saved = savePendingActionSnapshot(ctx, payloadToSend)
        if (!saved.ok) {
            generalError.value = saved.error || 'Gagal menyimpan snapshot pemulihan sebelum reversal.'
            return
        }
        pendingSnapshot.value = saved.snapshot
    }

    const isOriginContextActive = () =>
        isComponentMounted
        && props.open
        && token === submitContextToken
        && Number(recoveryContext.value.userId) === Number(ctx.userId)
        && Number(recoveryContext.value.companyId) === Number(ctx.companyId)
        && Number(recoveryContext.value.resourceId) === Number(ctx.resourceId)
        && recoveryContext.value.kind === ctx.kind
        && (
            !pendingSnapshot.value
            || String(pendingSnapshot.value.payload?.client_request_id ?? '').trim().toLowerCase() === reqUuid
        )

    inFlightRequestIds.add(reqUuid)
    submitting.value = true
    fieldErrors.value = {}
    generalError.value = ''

    try {
        const result = await cfg.execute(ctx.companyId, ctx.resourceId, payloadToSend)
        const isValidDoc =
            (result.status === 200 || result.status === 201)
            && isValidReversalDocument(result.data, {
                companyId: ctx.companyId,
                resourceId: ctx.resourceId,
                clientRequestId: reqUuid,
                expectedStatuses: cfg.expectedStatuses,
            })

        if (!isValidDoc) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            generalError.value =
                'Respons server tidak memuat data dokumen reversal yang valid sehingga hasil belum pasti. Gunakan "Coba Ulang Reversal" dengan UUID yang sama.'
            return
        }

        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (!isOriginContextActive()) return

        pendingSnapshot.value = null
        uncertainOutcome.value = false
        showToast.success('Reversal Berhasil', result.message)
        emit('reversed', result.data)
        emit('update:open', false)
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal memproses reversal.')
        if (isUncertainOutcome(parsed)) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            generalError.value = isRetry
                ? `Percobaan ulang reversal masih belum mendapat kepastian (${parsed.message}). Ulangi lagi dengan UUID & alasan sama.`
                : `Hasil reversal belum pasti (${parsed.message}). Klik "Coba Ulang Reversal" untuk mengirim ulang dengan UUID & alasan identik.`
            return
        }

        if (wasUncertainBeforeAttempt || parsed.status === 409) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            fieldErrors.value = parsed.status === 422 ? (parsed.errors || {}) : {}
            generalError.value = parsed.status === 409
                ? `${parsed.message || 'Konflik reversal.'} (HTTP 409) — Snapshot tetap dikunci; muat ulang detail GR untuk memverifikasi status terkini.`
                : `${parsed.message} Snapshot tetap dikunci agar tidak mengirim UUID reversal baru saat hasil awal belum pasti.`
            return
        }

        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (!isOriginContextActive()) return
        pendingSnapshot.value = null
        uncertainOutcome.value = false

        if (parsed.status === 422) {
            fieldErrors.value = parsed.errors || {}
            generalError.value = parsed.message
        } else {
            generalError.value = parsed.message
        }
    } finally {
        inFlightRequestIds.delete(reqUuid)
        if (isOriginContextActive()) {
            submitting.value = false
        }
    }
}

async function handleSubmit() {
    if (pendingSnapshot.value?.payload) {
        await executeReverse(pendingSnapshot.value.payload, true)
        return
    }

    const trimmed = reason.value.trim()
    if (!trimmed) {
        fieldErrors.value = { reason: ['Alasan pembalikan wajib diisi.'] }
        return
    }
    if (trimmed.length > 255) {
        fieldErrors.value = { reason: ['Alasan pembalikan maksimal 255 karakter.'] }
        return
    }

    await executeReverse({
        client_request_id: generateUuidV4(),
        reason: trimmed,
    }, false)
}

function handleReloadDetail() {
    emit('reload-detail')
}
</script>

<template>
    <div
        v-if="open && targetId"
        class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
    >
        <div class="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden">
            <div class="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-5">
                <div class="flex items-start gap-3">
                    <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-700 border border-rose-200">
                        <RotateCcw class="size-5" aria-hidden="true" />
                    </span>
                    <div>
                        <h2 class="text-base font-bold text-slate-900">{{ title }}</h2>
                        <p v-if="targetLabel" class="mt-0.5 font-mono text-xs font-semibold text-slate-600">
                            {{ targetLabel }}
                        </p>
                    </div>
                </div>
                <button
                    type="button"
                    class="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
                    :disabled="submitting"
                    aria-label="Tutup dialog"
                    @click="closeModal"
                >
                    <X class="size-5" />
                </button>
            </div>

            <form class="space-y-4 p-6" @submit.prevent="handleSubmit">
                <p class="text-xs leading-relaxed text-slate-600">{{ description }}</p>

                <div
                    v-if="pendingSnapshot"
                    role="alert"
                    class="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-2"
                >
                    <div class="flex items-center gap-2 font-bold">
                        <RefreshCw class="size-4 text-amber-700 shrink-0" />
                        <span>
                            {{
                                recoveryInfo?.state === 'uuid_mismatch'
                                    ? 'UUID Reversal Server Berbeda — Percobaan Anda Belum Terkonfirmasi'
                                    : recoveryInfo?.state === 'unconfirmed_terminal'
                                        ? 'Status Sudah Dibalikkan — UUID Reversal Belum Terkonfirmasi'
                                        : 'Hasil Reversal Belum Pasti — Siap Ulangi dengan UUID Sama'
                            }}
                        </span>
                    </div>
                    <p v-if="recoveryInfo?.message">{{ recoveryInfo.message }}</p>
                    <p class="font-mono text-[11px]">UUID: {{ pendingSnapshot.payload.client_request_id }}</p>
                    <p v-if="recoveryInfo?.serverUuid" class="font-mono text-[11px] text-rose-800">
                        UUID Server: {{ recoveryInfo.serverUuid }}
                    </p>
                    <p>Isian dikunci pada alasan awal agar reversal tidak dikirim dengan UUID baru.</p>
                    <div class="flex flex-wrap gap-2">
                        <BaseButton type="submit" variant="primary" size="sm" :disabled="submitting">
                            {{ submitting ? 'Mengulang…' : 'Coba Ulang Reversal' }}
                        </BaseButton>
                        <BaseButton type="button" variant="secondary" size="sm" :disabled="submitting" @click="handleReloadDetail">
                            <RefreshCw class="size-3.5" />
                            <span>Muat Ulang Detail GR</span>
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
                        <span class="font-semibold">{{ generalError }}</span>
                    </div>
                    <ul v-if="Object.keys(fieldErrors).length" class="list-disc pl-6 space-y-0.5 text-rose-700 font-medium">
                        <li v-for="(messages, field) in fieldErrors" :key="field">
                            {{ Array.isArray(messages) ? messages[0] : messages }}
                        </li>
                    </ul>
                    <div v-if="hasReloadableValidationError">
                        <BaseButton type="button" variant="secondary" size="sm" @click="handleReloadDetail">
                            <RefreshCw class="size-3.5" />
                            <span>Muat Ulang Detail GR</span>
                        </BaseButton>
                    </div>
                </div>

                <div class="space-y-1.5">
                    <label for="po-gr-reversal-reason" class="block text-xs font-semibold text-slate-700">
                        Alasan Pembalikan <span class="text-rose-600">*</span>
                    </label>
                    <textarea
                        id="po-gr-reversal-reason"
                        v-model="reason"
                        rows="3"
                        maxlength="255"
                        placeholder="Tuliskan alasan koreksi/pembalikan secara jelas…"
                        :disabled="submitting || Boolean(pendingSnapshot)"
                        class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/20 disabled:bg-slate-100"
                    />
                    <p v-if="fieldErrors.reason" class="text-xs font-medium text-rose-600">
                        {{ fieldErrors.reason[0] }}
                    </p>
                </div>

                <div v-if="!pendingSnapshot" class="flex justify-end gap-2.5 border-t border-slate-100 pt-4">
                    <BaseButton type="button" variant="secondary" size="sm" :disabled="submitting" @click="closeModal">
                        Batal
                    </BaseButton>
                    <button
                        type="submit"
                        :disabled="submitting"
                        class="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                    >
                        <RotateCcw class="size-4" />
                        <span>{{ submitting ? 'Memproses Reversal…' : 'Konfirmasi Reversal' }}</span>
                    </button>
                </div>
            </form>
        </div>
    </div>
</template>
