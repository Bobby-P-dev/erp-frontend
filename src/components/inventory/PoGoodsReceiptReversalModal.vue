<script setup>
import { ref, computed, watch } from 'vue'
import { RotateCcw, AlertTriangle, RefreshCw, X } from '@lucide/vue'
import BaseButton from '../ui/BaseButton.vue'
import { useAuthStore } from '../../stores/auth.js'
import {
    reversePoGoodsReceipt,
    reverseGoodsReceiptStockRelease,
} from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { generateUuidV4 } from '../../utils/uuid.js'
import {
    isUnknownSubmitOutcome,
    savePendingActionSnapshot,
    loadPendingActionSnapshot,
    clearPendingActionSnapshot,
} from '../../utils/poGoodsReceipt.js'
import { showToast } from '../../utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    mode: { type: String, default: 'release' }, // 'release' | 'receipt'
    companyId: { type: [Number, String], required: true },
    targetId: { type: [Number, String], default: null },
    targetLabel: { type: String, default: '' },
})

const emit = defineEmits(['update:open', 'reversed'])
const authStore = useAuthStore()

const reason = ref('')
const submitting = ref(false)
const fieldErrors = ref({})
const generalError = ref('')
const pendingSnapshot = ref(null)

let submitContextToken = 0

const recoveryContext = computed(() => ({
    kind: props.mode === 'receipt' ? 'reverse_gr' : 'reverse_release',
    userId: authStore.user?.id,
    companyId: Number(props.companyId),
    resourceId: Number(props.targetId || 0),
}))

const title = computed(() =>
    props.mode === 'receipt' ? 'Balikkan Goods Receipt PO (Reversal GR)' : 'Balikkan Pelepasan Stok ke Penerimaan'
)

const description = computed(() =>
    props.mode === 'receipt'
        ? 'Pembalikan GR PO akan membatalkan status GR (histori tetap terjaga), membalikkan saldo Penerimaan, mengembalikan kuota kiriman/lot, dan menyinkronkan progres PO.'
        : 'Pembalikan pelepasan akan mengurangi saldo Bahan Baku, mengembalikan stok ke lokasi Penerimaan asal sebagai stok tertahan, dan menjaga snapshot BC serta progres PO.'
)

watch(
    () => [props.open, props.mode, props.companyId, props.targetId, authStore.user?.id],
    ([isOpen]) => {
        submitContextToken++
        fieldErrors.value = {}
        generalError.value = ''
        pendingSnapshot.value = null
        reason.value = ''
        if (!isOpen || !props.targetId) return

        const snap = loadPendingActionSnapshot(recoveryContext.value)
        if (snap?.payload) {
            pendingSnapshot.value = snap
            reason.value = snap.payload.reason || ''
        }
    },
    { immediate: true }
)

function closeModal() {
    if (submitting.value) return
    emit('update:open', false)
}

function discardPendingSnapshot() {
    if (!pendingSnapshot.value) return
    clearPendingActionSnapshot(recoveryContext.value, {
        expectedClientRequestId: pendingSnapshot.value.payload.client_request_id,
    })
    pendingSnapshot.value = null
}

async function executeReverse(payloadToSend, isRetry = false) {
    if (submitting.value || !props.targetId) return
    const ctx = { ...recoveryContext.value }
    const token = ++submitContextToken
    submitting.value = true
    fieldErrors.value = {}
    generalError.value = ''

    const saved = savePendingActionSnapshot(ctx, payloadToSend)
    if (!saved.ok) {
        submitting.value = false
        generalError.value = saved.error || 'Gagal menyimpan snapshot pemulihan sebelum reversal.'
        return
    }
    pendingSnapshot.value = saved.snapshot

    try {
        const result = props.mode === 'receipt'
            ? await reversePoGoodsReceipt(ctx.companyId, ctx.resourceId, payloadToSend)
            : await reverseGoodsReceiptStockRelease(ctx.companyId, ctx.resourceId, payloadToSend)

        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (token !== submitContextToken) return
        pendingSnapshot.value = null
        showToast.success('Reversal Berhasil', result.message)
        emit('reversed', result.data)
        emit('update:open', false)
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal memproses reversal.')
        if (isUnknownSubmitOutcome(parsed)) {
            if (token !== submitContextToken) return
            generalError.value = isRetry
                ? `Percobaan ulang reversal masih belum mendapat kepastian (${parsed.message}). Ulangi lagi dengan UUID & alasan sama.`
                : `Hasil reversal belum pasti (${parsed.message}). Klik "Coba Ulang Reversal" untuk mengirim ulang dengan UUID & alasan identik.`
            return
        }

        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (token !== submitContextToken) return
        pendingSnapshot.value = null

        if (parsed.status === 422) {
            fieldErrors.value = parsed.errors || {}
            generalError.value = parsed.message
        } else if (parsed.status === 409) {
            generalError.value = parsed.message || 'Konflik reversal (409). Dokumen mungkin sudah dibalikkan dengan alasan berbeda.'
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
                        <span>Hasil Reversal Belum Pasti — Siap Ulangi dengan UUID Sama</span>
                    </div>
                    <p class="font-mono text-[11px]">UUID: {{ pendingSnapshot.payload.client_request_id }}</p>
                    <div class="flex flex-wrap gap-2">
                        <BaseButton type="submit" variant="primary" size="sm" :disabled="submitting">
                            {{ submitting ? 'Mengulang…' : 'Coba Ulang Reversal' }}
                        </BaseButton>
                        <BaseButton type="button" variant="secondary" size="sm" :disabled="submitting" @click="discardPendingSnapshot">
                            Batalkan Snapshot
                        </BaseButton>
                    </div>
                </div>

                <div
                    v-if="generalError"
                    role="alert"
                    class="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 space-y-1.5"
                >
                    <div class="flex items-start gap-2">
                        <AlertTriangle class="size-4 text-rose-600 shrink-0 mt-0.5" />
                        <span class="font-semibold">{{ generalError }}</span>
                    </div>
                    <p v-if="fieldErrors.source_location_id" class="pl-6 text-rose-700 font-medium">
                        {{ fieldErrors.source_location_id[0] }}
                    </p>
                    <p v-if="fieldErrors.lines" class="pl-6 text-rose-700 font-medium">
                        {{ fieldErrors.lines[0] }}
                    </p>
                    <p v-if="fieldErrors.goods_receipt" class="pl-6 text-rose-700 font-medium">
                        {{ fieldErrors.goods_receipt[0] }}
                    </p>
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
