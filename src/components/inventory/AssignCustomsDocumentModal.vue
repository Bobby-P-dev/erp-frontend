<script setup>
import { ref, computed, watch } from 'vue'
import { FileCheck2, AlertTriangle, RefreshCw, Loader2, Lock, X, ShieldCheck } from '@lucide/vue'
import BaseButton from '../ui/BaseButton.vue'
import { useAuthStore } from '../../stores/auth.js'
import {
    assignGoodsReceiptCustomsDocument,
    fetchPoGoodsReceiptCustomsDetail,
} from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { formatDetailQuantity } from '../../utils/poGoodsReceipt.js'
import { showToast } from '../../utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: [Number, String], required: true },
    detail: { type: Object, default: null },
})

const emit = defineEmits(['update:open', 'saved', 'conflict-reload'])
const authStore = useAuthStore()

const localDetail = ref(null)
const customsNumber = ref('')
const reason = ref('')
const submitting = ref(false)
const reloadingDetail = ref(false)
const reloadError = ref('')
const fieldErrors = ref({})
const generalError = ref('')
const conflictNotice = ref('')

let submitRequestToken = 0
let reloadRequestToken = 0

const contextIdentity = computed(() =>
    `${props.open ? '1' : '0'}:${Number(authStore.user?.id || 0)}:${Number(props.companyId || 0)}:${Number(props.detail?.id || 0)}`
)

const activeDetail = computed(() => localDetail.value || props.detail)
const currentVersion = computed(() => Number(activeDetail.value?.version || 1))
const isCorrection = computed(() => activeDetail.value?.customs_status === 'assigned')
const lockReason = computed(() => {
    if (!activeDetail.value) return ''
    if (activeDetail.value.can_edit_customs === false) {
        return (
            activeDetail.value.lock_reason
            || 'Rincian ini sudah memiliki pelepasan stok aktif sehingga nomor BC terkunci. Balikkan pelepasan terkait terlebih dahulu sebelum melakukan koreksi BC.'
        )
    }
    return ''
})
const canEdit = computed(() => Boolean(activeDetail.value) && activeDetail.value.can_edit_customs !== false)
const isSaveBlocked = computed(
    () => submitting.value || reloadingDetail.value || Boolean(reloadError.value) || !canEdit.value
)

watch(
    contextIdentity,
    () => {
        submitRequestToken++
        reloadRequestToken++
        submitting.value = false
        reloadingDetail.value = false
        reloadError.value = ''
        conflictNotice.value = ''
        fieldErrors.value = {}
        generalError.value = ''

        if (!props.open || !props.detail) {
            localDetail.value = null
            return
        }

        localDetail.value = { ...props.detail }
        customsNumber.value = props.detail.customs_document_number || ''
        reason.value = ''
    },
    { immediate: true }
)

watch(
    () => [
        props.detail?.version,
        props.detail?.customs_status,
        props.detail?.customs_document_number,
        props.detail?.can_edit_customs,
        props.detail?.lock_reason,
    ],
    () => {
        if (!props.open || !props.detail || !localDetail.value) return
        if (Number(props.detail.id) !== Number(localDetail.value.id)) return
        if (Number(props.detail.version || 1) >= Number(localDetail.value.version || 1)) {
            localDetail.value = { ...localDetail.value, ...props.detail }
            if (!conflictNotice.value) {
                customsNumber.value = props.detail.customs_document_number || ''
            }
        }
    }
)

function closeModal() {
    if (submitting.value) return
    emit('update:open', false)
}

async function reloadLatestDetail() {
    if (!props.open || !activeDetail.value) return
    const expectedCtx = contextIdentity.value
    const token = ++reloadRequestToken

    reloadingDetail.value = true
    reloadError.value = ''
    fieldErrors.value = {}
    generalError.value = ''

    const goodsReceiptId = Number(activeDetail.value.goods_receipt_id || 0)
    if (goodsReceiptId <= 0) {
        reloadingDetail.value = false
        reloadError.value = 'ID dokumen Goods Receipt PO tidak tersedia untuk memuat ulang rincian.'
        return
    }

    try {
        const { detail: freshDetail } = await fetchPoGoodsReceiptCustomsDetail(
            props.companyId,
            goodsReceiptId,
            activeDetail.value.id
        )
        if (token !== reloadRequestToken || expectedCtx !== contextIdentity.value || !props.open) return
        localDetail.value = { ...activeDetail.value, ...freshDetail }
        reloadError.value = ''
    } catch (err) {
        if (token !== reloadRequestToken || expectedCtx !== contextIdentity.value || !props.open) return
        reloadError.value = extractApiError(err, 'Gagal memuat ulang rincian terbaru dari server.').message
    } finally {
        if (token === reloadRequestToken && expectedCtx === contextIdentity.value) {
            reloadingDetail.value = false
        }
    }
}

async function handleSubmit() {
    if (isSaveBlocked.value || !activeDetail.value) return
    fieldErrors.value = {}
    generalError.value = ''

    const trimmedBc = customsNumber.value.trim()
    const trimmedReason = reason.value.trim()

    if (!trimmedBc) {
        fieldErrors.value = { customs_document_number: ['Nomor BC wajib diisi.'] }
        return
    }
    if (isCorrection.value && !trimmedReason) {
        fieldErrors.value = { reason: ['Alasan koreksi wajib diisi saat mengubah nomor BC yang sudah ditetapkan.'] }
        return
    }

    const expectedCtx = contextIdentity.value
    const token = ++submitRequestToken
    submitting.value = true

    try {
        const payload = {
            customs_document_number: trimmedBc,
            version: currentVersion.value,
        }
        if (trimmedReason) {
            payload.reason = trimmedReason
        }

        const result = await assignGoodsReceiptCustomsDocument(props.companyId, activeDetail.value.id, payload)
        if (token !== submitRequestToken || expectedCtx !== contextIdentity.value || !props.open) return

        conflictNotice.value = ''
        reloadError.value = ''
        showToast.success('Nomor BC Disimpan', result.message)
        emit('saved', result.data)
        emit('update:open', false)
    } catch (error) {
        if (token !== submitRequestToken || expectedCtx !== contextIdentity.value || !props.open) return
        const parsed = extractApiError(error, 'Gagal menyimpan nomor BC.')
        if (parsed.status === 409) {
            conflictNotice.value =
                parsed.message
                || 'Versi rincian sudah berubah oleh pengguna lain. Tinjau nomor BC terbaru sebelum menyimpan ulang.'
            submitting.value = false
            emit('conflict-reload', activeDetail.value.id)
            await reloadLatestDetail()
            return
        }
        if (parsed.status === 422) {
            fieldErrors.value = parsed.errors || {}
            generalError.value = parsed.message
        } else {
            generalError.value = parsed.message
        }
    } finally {
        if (token === submitRequestToken && expectedCtx === contextIdentity.value) {
            submitting.value = false
        }
    }
}
</script>

<template>
    <div
        v-if="open && activeDetail"
        class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        role="dialog"
        aria-modal="true"
        :aria-label="isCorrection ? 'Koreksi Nomor BC Exim' : 'Tetapkan Nomor BC Exim'"
    >
        <div class="flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden">
            <div class="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-6 py-5">
                <div class="flex items-start gap-3">
                    <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#014BAA] border border-blue-100">
                        <FileCheck2 class="size-5" aria-hidden="true" />
                    </span>
                    <div>
                        <h2 class="text-base font-bold text-slate-900">
                            {{ isCorrection ? 'Koreksi Nomor BC Exim' : 'Tetapkan Nomor BC Exim' }}
                        </h2>
                        <p class="mt-0.5 text-xs text-slate-500">
                            {{ activeDetail.grn_number || `GR #${activeDetail.goods_receipt_id}` }} · {{ activeDetail.item_description || 'Material' }}
                            <template v-if="activeDetail.lot_number"> · Lot <span class="font-mono font-semibold">{{ activeDetail.lot_number }}</span></template>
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

            <form class="space-y-4 overflow-y-auto p-6" @submit.prevent="handleSubmit">
                <!-- Context strip separating Supplier reference BC vs Exim BC -->
                <dl class="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 text-xs sm:grid-cols-2">
                    <div>
                        <dt class="text-slate-500">Kuantitas diterima baik</dt>
                        <dd class="mt-0.5 font-semibold text-slate-900 tabular-nums">
                            {{ formatDetailQuantity(activeDetail.quantity_accepted, activeDetail.unit_code, activeDetail.unit_name) }}
                        </dd>
                    </div>
                    <div>
                        <dt class="text-slate-500">Versi rincian saat ini</dt>
                        <dd class="mt-0.5 font-mono font-semibold text-slate-800">v{{ currentVersion }}</dd>
                    </div>
                    <div class="sm:col-span-2 border-t border-slate-200/70 pt-2.5">
                        <dt class="text-slate-500">BC Referensi Header Kiriman Supplier (Hanya Referensi)</dt>
                        <dd class="mt-0.5 font-mono font-semibold text-slate-700">
                            {{ activeDetail.supplier_customs_document_number || 'Tidak dicantumkan supplier' }}
                        </dd>
                    </div>
                </dl>

                <div class="rounded-xl border border-blue-200/80 bg-blue-50/60 px-3.5 py-2.5 text-xs text-slate-700 flex items-start gap-2">
                    <ShieldCheck class="size-4 text-[#014BAA] shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                        Penetapan BC oleh Exim tidak memposting mutasi stok dan <strong>tidak menambah ketersediaan produksi</strong>. Stok baru tersedia untuk produksi setelah Gudang melepasnya ke Bahan Baku.
                    </span>
                </div>

                <!-- 409 Stale Version Conflict Banner -->
                <div
                    v-if="conflictNotice"
                    role="alert"
                    class="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 space-y-2"
                >
                    <div class="flex items-center gap-2 font-bold">
                        <Loader2 v-if="reloadingDetail" class="size-4 animate-spin text-amber-700 shrink-0" />
                        <RefreshCw v-else class="size-4 text-amber-700 shrink-0" />
                        <span>
                            {{ reloadingDetail ? 'Konflik Versi (409) — Memuat Rincian Terbaru…' : 'Konflik Versi (409) — Rincian Telah Diperbarui' }}
                        </span>
                    </div>
                    <p>{{ conflictNotice }}</p>

                    <div v-if="reloadError" class="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-800 space-y-2">
                        <div class="flex items-start gap-1.5">
                            <AlertTriangle class="size-4 text-rose-600 shrink-0 mt-0.5" />
                            <span>{{ reloadError }}</span>
                        </div>
                        <BaseButton type="button" variant="secondary" size="sm" :disabled="reloadingDetail" @click="reloadLatestDetail">
                            <RefreshCw class="size-3.5" />
                            <span>Muat ulang rincian</span>
                        </BaseButton>
                    </div>

                    <dl
                        v-else-if="!reloadingDetail"
                        class="grid grid-cols-1 gap-2 rounded-lg border border-amber-200 bg-white/80 p-2.5 text-[11px] sm:grid-cols-2"
                    >
                        <div>
                            <dt class="text-amber-800">Nomor BC kini tersimpan (v{{ currentVersion }})</dt>
                            <dd class="mt-0.5 font-mono font-bold text-slate-900 break-all">
                                {{ activeDetail.customs_document_number || 'Belum ada' }}
                            </dd>
                        </div>
                        <div>
                            <dt class="text-amber-800">Input Anda (belum tersimpan)</dt>
                            <dd class="mt-0.5 font-mono font-semibold text-[#014BAA] break-all">
                                {{ customsNumber.trim() || '—' }}
                            </dd>
                        </div>
                    </dl>
                </div>

                <div
                    v-if="generalError"
                    role="alert"
                    class="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 flex items-start gap-2"
                >
                    <AlertTriangle class="size-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>{{ generalError }}</span>
                </div>

                <div
                    v-if="!reloadingDetail && !reloadError && !canEdit"
                    role="alert"
                    class="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 flex items-start gap-2"
                >
                    <Lock class="size-4 text-amber-700 shrink-0 mt-0.5" />
                    <span>{{ lockReason }}</span>
                </div>

                <div class="space-y-1.5">
                    <label for="exim-bc-number" class="block text-xs font-semibold text-slate-700">
                        Nomor BC Exim <span class="text-rose-600">*</span>
                    </label>
                    <input
                        id="exim-bc-number"
                        v-model="customsNumber"
                        type="text"
                        maxlength="100"
                        placeholder="Contoh: BC-4.0-2026-0001"
                        :disabled="submitting || reloadingDetail || !canEdit"
                        class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-mono text-slate-900 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/20 disabled:bg-slate-100"
                    />
                    <p v-if="fieldErrors.customs_document_number" class="text-xs font-medium text-rose-600">
                        {{ fieldErrors.customs_document_number[0] }}
                    </p>
                </div>

                <div v-if="isCorrection && !reloadingDetail && !reloadError" class="space-y-1.5">
                    <label for="exim-bc-reason" class="block text-xs font-semibold text-slate-700">
                        Alasan Koreksi BC <span class="text-rose-600">*</span>
                    </label>
                    <textarea
                        id="exim-bc-reason"
                        v-model="reason"
                        rows="3"
                        maxlength="255"
                        placeholder="Jelaskan alasan perubahan nomor BC untuk jejak audit..."
                        :disabled="submitting || reloadingDetail || !canEdit"
                        class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/20 disabled:bg-slate-100"
                    />
                    <p v-if="fieldErrors.reason" class="text-xs font-medium text-rose-600">
                        {{ fieldErrors.reason[0] }}
                    </p>
                </div>

                <div class="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-100 pt-4">
                    <BaseButton type="button" variant="secondary" size="sm" :disabled="submitting" @click="closeModal">
                        Batal
                    </BaseButton>
                    <BaseButton type="submit" variant="primary" size="sm" :disabled="isSaveBlocked">
                        {{ reloadingDetail ? 'Memuat Rincian…' : submitting ? 'Menyimpan…' : isCorrection ? 'Simpan Koreksi BC' : 'Simpan Nomor BC' }}
                    </BaseButton>
                </div>
            </form>
        </div>
    </div>
</template>
