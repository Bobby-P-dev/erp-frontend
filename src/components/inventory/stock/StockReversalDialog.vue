<script setup>
import { ref, computed, watch, nextTick } from 'vue'
import { AlertCircle, RotateCcw, CheckCircle2 } from '@lucide/vue'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../ui/dialog'
import BaseButton from '../../ui/BaseButton.vue'
import { createStockReversal, extractApiError } from '../../../services/stockInventoryServices.js'
import {
    formatEntityLabel,
    formatSourceType,
    formatStockDelta,
    negateDecimalString,
} from '../../../utils/stockQuantity.js'
import { showSuccess } from '../../../utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: [Number, String], required: true },
    posting: { type: Object, default: null },
})

const emit = defineEmits(['update:open', 'reversed'])

const reason = ref('')
const submitting = ref(false)
const submitError = ref('')
const conflictError = ref('')
const result = ref(null)
const doneCloseBtn = ref(null)

const invertedMovements = computed(() => {
    const list = props.posting?.movements || []
    return list.map((movement) => ({
        ...movement,
        inverted_delta: negateDecimalString(movement.quantity_delta),
    }))
})

watch(() => props.open, (isOpen) => {
    if (isOpen) {
        reason.value = ''
        submitError.value = ''
        conflictError.value = ''
        result.value = null
    }
})

function closeDialog() {
    if (submitting.value) return
    emit('update:open', false)
}

async function handleSubmit() {
    if (submitting.value || !props.posting?.id) return

    const trimmed = reason.value.trim()
    if (!trimmed) {
        submitError.value = 'Alasan pembalikan wajib diisi.'
        return
    }
    if (trimmed.length > 255) {
        submitError.value = 'Alasan pembalikan maksimal 255 karakter.'
        return
    }

    submitting.value = true
    submitError.value = ''
    conflictError.value = ''

    try {
        const response = await createStockReversal(props.companyId, props.posting.id, trimmed)
        result.value = response.data
        submitting.value = false
        showSuccess('Mutasi Dibalikkan', `Posting pembalik #${response.data.stock_posting_id} berhasil dicatat.`)
        await nextTick()
        doneCloseBtn.value?.querySelector?.('button')?.focus()
        emit('reversed', response.data)
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal membalikkan mutasi stok.')
        if (parsed.status === 409) {
            conflictError.value = parsed.message
        } else {
            submitError.value = parsed.message
        }
    } finally {
        submitting.value = false
    }
}
</script>

<template>
    <Dialog :open="open" @update:open="(val) => { if (!val) closeDialog() }">
        <DialogContent class="sm:max-w-2xl max-h-[85vh] overflow-y-auto p-6 bg-white">
            <div class="space-y-4">
                <div class="space-y-1 pr-8">
                    <DialogTitle class="text-lg font-extrabold text-slate-900 flex items-center gap-2">
                        <RotateCcw class="w-5 h-5 text-rose-600" />
                        <span>Konfirmasi Balikkan Mutasi Stok</span>
                    </DialogTitle>
                    <DialogDescription class="text-xs text-slate-600">
                        Tindakan ini membuat satu posting baru yang membalik penuh seluruh delta posting asal tanpa menghapus histori asli.
                    </DialogDescription>
                </div>

                <div v-if="posting" class="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span class="font-bold text-slate-900">
                            Posting Asal #{{ posting.id }} — {{ formatSourceType(posting.source_type) }} #{{ posting.source_id }}
                        </span>
                    </div>

                    <div class="overflow-x-auto">
                        <table class="w-full text-left text-xs border-collapse">
                            <thead>
                                <tr class="border-b border-slate-200 text-slate-600">
                                    <th class="py-2 pr-3 font-bold">Barang</th>
                                    <th class="py-2 pr-3 font-bold">Lokasi</th>
                                    <th class="py-2 text-right font-bold">Perubahan Pembalik</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-200/70">
                                <tr v-for="m in invertedMovements" :key="m.id">
                                    <td class="py-2 pr-3 font-semibold text-slate-900">{{ formatEntityLabel(m.item, 'Barang') }}</td>
                                    <td class="py-2 pr-3 text-slate-700">{{ formatEntityLabel(m.location, 'Lokasi') }}</td>
                                    <td
                                        class="py-2 text-right font-mono font-bold"
                                        :class="m.inverted_delta.startsWith('-') ? 'text-rose-700' : 'text-emerald-700'"
                                    >
                                        {{ formatStockDelta(m.inverted_delta, m.unit?.code || '') }}
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>

                <!-- Result Success Banner -->
                <div v-if="result" class="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-2 text-sm text-emerald-900">
                    <div class="flex items-center gap-2 font-bold">
                        <CheckCircle2 class="w-4 h-4 text-emerald-600" />
                        <span>Pembalikan Berhasil (Posting #{{ result.stock_posting_id }})</span>
                    </div>
                    <p class="text-xs text-emerald-800">
                        Alasan tercatat: <strong>{{ result.reason }}</strong>
                    </p>
                    <div ref="doneCloseBtn" class="pt-2 flex justify-end">
                        <BaseButton variant="primary" size="sm" @click="closeDialog">Tutup</BaseButton>
                    </div>
                </div>

                <!-- Form -->
                <form v-else @submit.prevent="handleSubmit" class="space-y-4">
                    <div>
                        <label for="reversal-reason" class="block text-xs font-bold text-slate-800 mb-1.5">
                            Alasan Pembalikan <span class="text-rose-600">*</span>
                        </label>
                        <textarea
                            id="reversal-reason"
                            v-model="reason"
                            rows="3"
                            maxlength="255"
                            required
                            placeholder="Jelaskan alasan koreksi (misal: Lokasi tujuan pada transfer salah)..."
                            class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                        ></textarea>
                        <div class="flex items-center justify-between text-[11px] text-slate-500 mt-1">
                            <span>Wajib diisi (1–255 karakter).</span>
                            <span class="font-mono">{{ reason.trim().length }}/255</span>
                        </div>
                    </div>

                    <div v-if="conflictError" class="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
                        <AlertCircle class="w-4 h-4 shrink-0 text-amber-700 mt-0.5" />
                        <span>{{ conflictError }}</span>
                    </div>

                    <div v-if="submitError" class="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 flex items-start gap-2">
                        <AlertCircle class="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
                        <span>{{ submitError }}</span>
                    </div>

                    <div class="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                        <BaseButton type="button" variant="secondary" size="sm" @click="closeDialog" :disabled="submitting">
                            Batal
                        </BaseButton>
                        <BaseButton type="submit" variant="danger" size="sm" :disabled="submitting">
                            <RotateCcw class="w-4 h-4" />
                            <span>{{ submitting ? 'Memproses Pembalikan...' : 'Konfirmasi Balikkan Mutasi' }}</span>
                        </BaseButton>
                    </div>
                </form>
            </div>
        </DialogContent>
    </Dialog>
</template>
