<script setup>
import { ref, computed, watch } from 'vue'
import { ClipboardCheck, AlertTriangle, RefreshCw, Loader2, X, ShieldCheck } from '@lucide/vue'
import BaseButton from '../ui/BaseButton.vue'
import { useAuthStore } from '../../stores/auth.js'
import {
    setGoodsReceiptDetailQcRequirement,
    fetchPoGoodsReceiptDetailItem,
} from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { getQcRequirementMeta, formatDetailQuantity } from '../../utils/poGoodsReceipt.js'
import { showToast } from '../../utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: [Number, String], required: true },
    detail: { type: Object, default: null },
})

const emit = defineEmits(['update:open', 'saved', 'conflict-reload'])
const authStore = useAuthStore()

const localDetail = ref(null)
const selectedQcRequired = ref(true)
const reason = ref('')
const submitting = ref(false)
const reloadingDetail = ref(false)
const reloadError = ref('')
const fieldErrors = ref({})
const generalError = ref('')
const conflictNotice = ref('')
const conflictConfirmed = ref(true)

let submitRequestToken = 0
let reloadRequestToken = 0

const contextIdentity = computed(() =>
    `${props.open ? '1' : '0'}:${Number(authStore.user?.id || 0)}:${Number(props.companyId || 0)}:${Number(props.detail?.id || 0)}`
)

const activeDetail = computed(() => localDetail.value || props.detail)
const currentVersion = computed(() => Number(activeDetail.value?.version || 1))
const currentMeta = computed(() => getQcRequirementMeta(activeDetail.value))

const isSaveBlocked = computed(
    () =>
        submitting.value
        || reloadingDetail.value
        || Boolean(reloadError.value)
        || (Boolean(conflictNotice.value) && !conflictConfirmed.value)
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
        conflictConfirmed.value = true
        fieldErrors.value = {}
        generalError.value = ''

        if (!props.open || !props.detail) {
            localDetail.value = null
            return
        }

        localDetail.value = { ...props.detail }
        selectedQcRequired.value = props.detail.qc_required === false ? false : true
        reason.value = ''
    },
    { immediate: true }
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
        const { detail: freshDetail } = await fetchPoGoodsReceiptDetailItem(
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

    const trimmedReason = reason.value.trim()
    if (trimmedReason.length < 3) {
        fieldErrors.value = { reason: ['Alasan verifikasi/koreksi wajib diisi minimal 3 karakter.'] }
        return
    }
    if (trimmedReason.length > 255) {
        fieldErrors.value = { reason: ['Alasan maksimal 255 karakter.'] }
        return
    }

    const expectedCtx = contextIdentity.value
    const token = ++submitRequestToken
    submitting.value = true

    try {
        const result = await setGoodsReceiptDetailQcRequirement(props.companyId, activeDetail.value.id, {
            qc_required: Boolean(selectedQcRequired.value),
            version: currentVersion.value,
            reason: trimmedReason,
        })
        if (token !== submitRequestToken || expectedCtx !== contextIdentity.value || !props.open) return

        conflictNotice.value = ''
        conflictConfirmed.value = true
        showToast.success('Kewajiban QC Disimpan', result.message)
        emit('saved', result.data)
        emit('update:open', false)
    } catch (error) {
        if (token !== submitRequestToken || expectedCtx !== contextIdentity.value || !props.open) return
        const parsed = extractApiError(error, 'Gagal menyimpan kewajiban QC.')
        if (parsed.status === 409) {
            conflictNotice.value =
                parsed.message
                || 'Versi rincian sudah berubah oleh pengguna lain. Tinjau status terbaru lalu konfirmasi sebelum menyimpan ulang.'
            conflictConfirmed.value = false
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
        aria-label="Verifikasi atau Ubah Kewajiban QC"
    >
        <div class="flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden">
            <div class="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-6 py-5">
                <div class="flex items-start gap-3">
                    <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#014BAA] border border-blue-100">
                        <ClipboardCheck class="size-5" aria-hidden="true" />
                    </span>
                    <div>
                        <h2 class="text-base font-bold text-slate-900">Verifikasi / Ubah Kewajiban QC</h2>
                        <p class="mt-0.5 text-xs text-slate-500">
                            {{ activeDetail.grn_number }} · {{ activeDetail.item_description }}
                            <template v-if="activeDetail.lot_number"> · Lot {{ activeDetail.lot_number }}</template>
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

            <form class="flex-1 overflow-y-auto space-y-4 p-6" @submit.prevent="handleSubmit">
                <!-- Current Server Snapshot -->
                <dl class="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
                    <div>
                        <dt class="text-slate-500">Status Kewajiban QC Terkini</dt>
                        <dd class="mt-0.5 font-bold text-slate-900">
                            {{ currentMeta.label }} <span class="font-mono text-[11px] font-normal text-slate-500">(v{{ currentVersion }})</span>
                        </dd>
                    </div>
                    <div>
                        <dt class="text-slate-500">Diterima Baik / Tertahan</dt>
                        <dd class="mt-0.5 font-semibold text-slate-900 tabular-nums">
                            {{ formatDetailQuantity(activeDetail.quantity_accepted, activeDetail.unit_code, activeDetail.unit_name) }}
                            / {{ formatDetailQuantity(activeDetail.quantity_held, activeDetail.unit_code, activeDetail.unit_name) }}
                        </dd>
                    </div>
                </dl>

                <!-- 409 Conflict Banner -->
                <div
                    v-if="conflictNotice"
                    role="alert"
                    class="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 space-y-2.5"
                >
                    <div class="flex items-start gap-2 font-bold">
                        <AlertTriangle class="size-4 shrink-0 text-amber-700 mt-0.5" />
                        <span>{{ conflictNotice }}</span>
                    </div>

                    <div v-if="reloadingDetail" class="flex items-center gap-2 text-amber-800">
                        <Loader2 class="size-4 animate-spin" />
                        <span>Memuat ulang rincian terbaru langsung dari detail GR…</span>
                    </div>

                    <div v-else-if="reloadError" class="space-y-2 text-rose-800">
                        <p>{{ reloadError }}</p>
                        <BaseButton type="button" variant="secondary" size="sm" @click="reloadLatestDetail">
                            <RefreshCw class="size-3.5" />
                            <span>Coba Muat Ulang Rincian</span>
                        </BaseButton>
                    </div>

                    <label v-else class="flex items-start gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2 cursor-pointer">
                        <input
                            v-model="conflictConfirmed"
                            type="checkbox"
                            class="mt-0.5 rounded border-amber-400 text-[#014BAA]"
                        />
                        <span class="font-semibold text-slate-800">
                            Saya telah meninjau status terbaru (<strong>{{ currentMeta.label }} · v{{ currentVersion }}</strong>) dan mengonfirmasi simpan ulang dengan pilihan saya di bawah.
                        </span>
                    </label>
                </div>

                <div
                    v-if="generalError"
                    role="alert"
                    class="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 flex items-start gap-2"
                >
                    <AlertTriangle class="size-4 shrink-0 text-rose-600 mt-0.5" />
                    <span class="font-medium">{{ generalError }}</span>
                </div>

                <!-- Choice -->
                <fieldset class="space-y-2" :disabled="submitting || reloadingDetail">
                    <legend class="text-xs font-semibold text-slate-700">
                        Penetapan Kewajiban QC <span class="text-rose-600">*</span>
                    </legend>
                    <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <label
                            class="flex items-start gap-2.5 rounded-xl border p-3 text-xs cursor-pointer transition-colors"
                            :class="selectedQcRequired === true ? 'border-[#014BAA] bg-blue-50/60' : 'border-slate-200 bg-white hover:bg-slate-50'"
                        >
                            <input
                                v-model="selectedQcRequired"
                                type="radio"
                                :value="true"
                                class="mt-0.5 text-[#014BAA]"
                            />
                            <div>
                                <p class="font-bold text-slate-900">Wajib QC</p>
                                <p class="mt-0.5 text-[11px] text-slate-600">Material harus melalui pengajuan QC, inspeksi lulus, BC Exim, dan putaway.</p>
                            </div>
                        </label>
                        <label
                            class="flex items-start gap-2.5 rounded-xl border p-3 text-xs cursor-pointer transition-colors"
                            :class="selectedQcRequired === false ? 'border-[#014BAA] bg-blue-50/60' : 'border-slate-200 bg-white hover:bg-slate-50'"
                        >
                            <input
                                v-model="selectedQcRequired"
                                type="radio"
                                :value="false"
                                class="mt-0.5 text-[#014BAA]"
                            />
                            <div>
                                <p class="font-bold text-slate-900">Tanpa QC (Non-QC)</p>
                                <p class="mt-0.5 text-[11px] text-slate-600">Material dapat langsung dilepas dari Penerimaan ke Bahan Baku setelah BC Exim.</p>
                            </div>
                        </label>
                    </div>
                </fieldset>

                <!-- Reason -->
                <div class="space-y-1.5">
                    <label for="qc-req-reason" class="block text-xs font-semibold text-slate-700">
                        Alasan Verifikasi / Koreksi <span class="text-rose-600">*</span>
                    </label>
                    <textarea
                        id="qc-req-reason"
                        v-model="reason"
                        rows="3"
                        maxlength="255"
                        placeholder="Contoh: Verifikasi GR historis wajib inspeksi laboratorium sesuai COA…"
                        :disabled="submitting || reloadingDetail"
                        class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/20 disabled:bg-slate-100"
                    />
                    <p v-if="fieldErrors.reason" class="text-xs font-medium text-rose-600">
                        {{ fieldErrors.reason[0] }}
                    </p>
                </div>

                <div class="flex justify-end gap-2.5 border-t border-slate-100 pt-4">
                    <BaseButton type="button" variant="secondary" size="sm" :disabled="submitting" @click="closeModal">
                        Batal
                    </BaseButton>
                    <BaseButton type="submit" variant="primary" size="sm" :disabled="isSaveBlocked">
                        <ShieldCheck class="size-4" />
                        <span>{{ submitting ? 'Menyimpan…' : 'Simpan Kewajiban QC' }}</span>
                    </BaseButton>
                </div>
            </form>
        </div>
    </div>
</template>
