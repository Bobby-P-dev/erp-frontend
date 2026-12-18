<script setup>
import { computed } from 'vue'
import { History } from '@lucide/vue'
import { formatCurrency, formatDate } from '@/composables/useFormatter.js'
import ReferenceSourceDisplay from './ReferenceSourceDisplay.vue'

const props = defineProps({
    submissionRound: {
        type: [Number, String],
        default: null,
    },
    submissionHistory: {
        type: Array,
        default: () => [],
    },
    prId: {
        type: [Number, String],
        default: null,
    },
    currency: {
        type: String,
        default: 'IDR',
    },
})

const validHistory = computed(() => {
    if (!Array.isArray(props.submissionHistory)) return []
    return props.submissionHistory.filter((entry) => entry && typeof entry === 'object')
})

const hasVisiblePanel = computed(() => validHistory.value.length > 0)
</script>

<template>
    <section
        v-if="hasVisiblePanel"
        data-testid="pr-submission-history-panel"
        aria-label="Riwayat pengajuan sebelumnya"
        class="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 space-y-3"
    >
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-2.5">
            <div class="flex items-center gap-2">
                <History class="h-4 w-4 text-slate-600 shrink-0" aria-hidden="true" />
                <h4 class="text-xs sm:text-sm font-bold text-slate-800">
                    Riwayat Pengajuan Sebelumnya
                </h4>
            </div>
            <span
                v-if="submissionRound != null"
                data-testid="pr-current-submission-round"
                class="rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-800"
            >
                Pengajuan aktif: Round #{{ submissionRound }}
            </span>
        </div>

        <ol class="space-y-3">
            <li
                v-for="(entry, idx) in validHistory"
                :key="`${entry.approval_request_id || 'req'}-${entry.submission_round || idx}`"
                :data-testid="`pr-submission-history-round-${entry.submission_round ?? idx + 1}`"
                class="rounded-xl border border-slate-200 bg-white p-3.5 text-xs sm:text-sm space-y-2.5"
            >
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-2 min-w-0">
                        <span class="rounded-md bg-slate-100 border border-slate-200 px-2 py-0.5 font-mono text-xs font-bold text-slate-800">
                            Pengajuan #{{ entry.submission_round ?? idx + 1 }}
                        </span>
                        <span v-if="entry.document_number" class="font-mono text-xs font-semibold text-slate-700">
                            {{ entry.document_number }}
                        </span>
                    </div>
                    <div class="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span v-if="entry.submitted_at">Diajukan: {{ formatDate(entry.submitted_at) }}</span>
                        <span v-if="entry.archived_at">· Diarsipkan: {{ formatDate(entry.archived_at) }}</span>
                    </div>
                </div>

                <div v-if="entry.document_title || entry.total_amount != null" class="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                    <p v-if="entry.document_title" class="text-slate-700 font-medium break-words">
                        {{ entry.document_title }}
                    </p>
                    <span v-if="entry.total_amount != null" class="font-mono font-semibold text-slate-800 tabular-nums shrink-0">
                        {{ formatCurrency(Number(entry.total_amount), currency) }}
                    </span>
                </div>

                <dl
                    v-if="entry.procurement_route === 'direct_supplier'"
                    class="grid grid-cols-1 gap-3 border-t border-slate-100 pt-2.5 sm:grid-cols-3 text-xs"
                >
                    <div class="min-w-0">
                        <dt class="text-slate-500 font-medium">Supplier & Pembayaran</dt>
                        <dd class="mt-0.5 text-slate-800 font-medium break-words">
                            {{ entry.direct_supplier?.name || '—' }}
                        </dd>
                        <dd class="text-slate-500 break-words">
                            {{ entry.direct_purchase_terms?.payment_terms || '—' }}
                        </dd>
                    </div>
                    <div class="min-w-0">
                        <dt class="text-slate-500 font-medium">Sumber Referensi</dt>
                        <dd class="mt-0.5">
                            <ReferenceSourceDisplay
                                :reference-source="entry.reference_source || null"
                                :legacy-reference="entry.direct_purchase_terms?.reference || ''"
                                :pr-id="prId"
                                compact
                            />
                        </dd>
                    </div>
                    <div class="min-w-0">
                        <dt class="text-slate-500 font-medium">Alamat Pengiriman (Snapshot)</dt>
                        <dd
                            :data-testid="`pr-history-address-round-${entry.submission_round ?? idx + 1}`"
                            class="mt-0.5 text-slate-800 whitespace-pre-line break-words select-text"
                        >
                            {{ entry.direct_purchase_terms?.delivery_address || 'Belum dicantumkan' }}
                        </dd>
                    </div>
                </dl>
            </li>
        </ol>
    </section>
</template>
