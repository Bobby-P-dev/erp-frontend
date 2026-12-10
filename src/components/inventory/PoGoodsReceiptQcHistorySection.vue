<script setup>
import { computed } from 'vue'
import { ArrowRightLeft, ClipboardCheck, Send, RotateCcw, Info, RefreshCw, AlertTriangle } from '@lucide/vue'
import { formatDateTime } from '../../composables/useFormatter.js'
import { formatDetailQuantity } from '../../utils/poGoodsReceipt.js'

const props = defineProps({
    receipt: { type: Object, required: true },
    canReverseRelease: { type: Boolean, default: false },
    canReverseQcResult: { type: Boolean, default: false },
    canReverseQcTransfer: { type: Boolean, default: false },
    releaseRecoveries: { type: Object, default: () => ({}) },
    qcResultRecoveries: { type: Object, default: () => ({}) },
    qcTransferRecoveries: { type: Object, default: () => ({}) },
    supplierReturnsSummary: {
        type: Object,
        default: () => ({ byQcResultId: {}, activeCount: 0, activeReturnNumbers: [] }),
    },
    supplierReturnsGuardStatus: {
        type: String,
        default: 'ready', // 'idle' | 'loading' | 'ready' | 'error'
    },
    supplierReturnsGuardError: {
        type: String,
        default: '',
    },
})

function activeReturnsForQcResult(qcResultId) {
    return props.supplierReturnsSummary?.byQcResultId?.[Number(qcResultId)] || null
}

function isQcResultReversalHeldByGuard(qcResultId) {
    return Boolean(activeReturnsForQcResult(qcResultId)?.activeCount) || props.supplierReturnsGuardStatus !== 'ready'
}

const emit = defineEmits(['reverse-release', 'reverse-qc-result', 'reverse-qc-transfer', 'retry-supplier-returns-guard'])

const stockReleases = computed(() => (Array.isArray(props.receipt?.stock_releases) ? props.receipt.stock_releases : []))
const qcResults = computed(() => (Array.isArray(props.receipt?.qc_results) ? props.receipt.qc_results : []))
const qcTransfers = computed(() => (Array.isArray(props.receipt?.qc_transfers) ? props.receipt.qc_transfers : []))

function toneBadgeClass(tone) {
    if (tone === 'emerald') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
    if (tone === 'blue') return 'border-blue-200 bg-blue-50 text-[#014BAA]'
    if (tone === 'amber') return 'border-amber-200 bg-amber-50 text-amber-800'
    if (tone === 'rose') return 'border-rose-200 bg-rose-50 text-rose-700'
    return 'border-slate-200 bg-slate-100 text-slate-700'
}

function isQcPutaway(rel) {
    return rel?.release_type === 'qc_putaway' || Boolean(rel?.is_qc_putaway)
}

function sourceLocLabel(rel) {
    if (rel?.source_location) {
        return `${rel.source_location.code} — ${rel.source_location.name}`
    }
    const snap = rel?.destination_snapshot
    if (snap?.source_location_code || snap?.source_location_name) {
        return `${snap.source_location_code || ''} — ${snap.source_location_name || ''}`.replace(/^ — | — $/g, '')
    }
    return `Lokasi #${rel?.source_location_id}`
}

function destLocLabel(rel) {
    if (rel?.destination_location) {
        return `${rel.destination_location.code} — ${rel.destination_location.name}`
    }
    const snap = rel?.destination_snapshot
    if (snap?.destination_location_code || snap?.destination_location_name) {
        return `${snap.destination_location_code || ''} — ${snap.destination_location_name || ''}`.replace(/^ — | — $/g, '')
    }
    return `Lokasi #${rel?.destination_location_id}`
}
</script>

<template>
    <div class="space-y-6">
        <!-- Reversal Dependency Order Strip -->
        <div class="rounded-2xl border border-blue-100 bg-blue-50/60 px-4 py-3 text-xs text-slate-700 flex items-start gap-2.5">
            <Info class="size-4 text-[#014BAA] shrink-0 mt-0.5" aria-hidden="true" />
            <div>
                <p class="font-bold text-slate-900">Urutan Koreksi / Reversal Dokumen</p>
                <p class="mt-0.5">
                    Jika perlu membalikkan proses, jalankan secara berurutan dari hilir ke hulu:
                    <strong class="text-[#014BAA]">1. Putaway QC / Pelepasan Stok</strong> →
                    <strong class="text-amber-800">2. Hasil Inspeksi QC</strong> →
                    <strong class="text-slate-900">3. Pengajuan QC</strong> →
                    <strong class="text-rose-700">4. GR PO</strong>.
                    Server akan menolak reversal induk selama dokumen anak masih aktif.
                </p>
            </div>
        </div>

        <!-- 1. Stock Releases & QC Putaways History -->
        <section class="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs space-y-4">
            <div class="flex items-center gap-2">
                <ArrowRightLeft class="size-4 text-[#014BAA]" />
                <h2 class="text-base font-bold text-slate-900">1. Riwayat Putaway QC & Pelepasan Stok ke Bahan Baku</h2>
                <span class="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
                    {{ stockReleases.length }} dokumen
                </span>
            </div>

            <div
                v-if="stockReleases.length === 0"
                class="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-6 text-center text-xs text-slate-500"
            >
                Belum ada dokumen putaway QC atau pelepasan stok ke Bahan Baku untuk GR ini.
            </div>

            <div v-else class="space-y-3">
                <article
                    v-for="rel in stockReleases"
                    :key="rel.id"
                    class="rounded-xl border p-4 space-y-3"
                    :class="rel.status === 'reversed' ? 'border-rose-200 bg-rose-50/30' : 'border-slate-200 bg-white'"
                >
                    <div class="flex flex-wrap items-start justify-between gap-3">
                        <div class="space-y-1">
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="font-mono text-sm font-bold text-slate-900">
                                    {{ isQcPutaway(rel) ? `Putaway QC #${rel.id}` : `Pelepasan #${rel.id}` }}
                                </span>
                                <span
                                    class="inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                                    :class="isQcPutaway(rel) ? toneBadgeClass('blue') : toneBadgeClass('slate')"
                                >
                                    {{ isQcPutaway(rel) ? 'Putaway QC (qc_putaway)' : 'Pelepasan Non-QC (receiving_release)' }}
                                </span>
                                <span
                                    class="inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                                    :class="rel.status === 'reversed' ? toneBadgeClass('rose') : toneBadgeClass('emerald')"
                                >
                                    {{ rel.status === 'reversed' ? 'Dibalikkan (Reversed)' : 'Posted' }}
                                </span>
                                <span v-if="rel.stock_posting_id" class="font-mono text-[11px] text-slate-500">
                                    Posting #{{ rel.stock_posting_id }}
                                </span>
                            </div>
                            <p class="text-xs text-slate-600">
                                Asal: <strong>{{ sourceLocLabel(rel) }}</strong>
                                → Tujuan: <strong>{{ destLocLabel(rel) }}</strong>
                                · {{ formatDateTime(rel.released_at) }}
                                <template v-if="rel.released_by_user?.name"> oleh {{ rel.released_by_user.name }}</template>
                            </p>
                        </div>

                        <button
                            v-if="canReverseRelease && releaseRecoveries[rel.id]"
                            type="button"
                            class="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                            @click="emit('reverse-release', rel)"
                        >
                            <RefreshCw class="size-3.5" />
                            <span>Coba Ulang Reversal</span>
                        </button>
                        <button
                            v-else-if="canReverseRelease && rel.status === 'posted'"
                            type="button"
                            class="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                            @click="emit('reverse-release', rel)"
                        >
                            <RotateCcw class="size-3.5" />
                            <span>{{ isQcPutaway(rel) ? 'Balikkan Putaway' : 'Balikkan Pelepasan' }}</span>
                        </button>
                    </div>

                    <div class="divide-y divide-slate-100 rounded-lg border border-slate-100 bg-slate-50/70">
                        <div
                            v-for="rDetail in rel.details || []"
                            :key="rDetail.id"
                            class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="font-mono font-semibold text-slate-800">
                                    {{ rDetail.lot_number ? `Lot ${rDetail.lot_number}` : `Detail #${rDetail.goods_receipt_item_detail_id}` }}
                                </span>
                                <span class="rounded bg-blue-50 border border-blue-200 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#014BAA]">
                                    Snapshot BC: {{ rDetail.customs_document_number_snapshot }}
                                </span>
                            </div>
                            <span class="font-mono font-bold text-slate-900 tabular-nums">{{ formatDetailQuantity(rDetail.quantity) }}</span>
                        </div>
                    </div>

                    <div
                        v-if="canReverseRelease && releaseRecoveries[rel.id]"
                        role="alert"
                        class="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 space-y-1"
                    >
                        <div class="flex items-start gap-2 font-semibold">
                            <AlertTriangle class="size-4 text-amber-700 shrink-0 mt-0.5" />
                            <span>{{ releaseRecoveries[rel.id].message }}</span>
                        </div>
                        <p class="font-mono text-[11px]">
                            UUID Percobaan: {{ releaseRecoveries[rel.id].snapshot.payload.client_request_id }}
                        </p>
                        <p v-if="releaseRecoveries[rel.id].serverUuid" class="font-mono text-[11px] text-rose-800">
                            UUID Server: {{ releaseRecoveries[rel.id].serverUuid }}
                        </p>
                    </div>

                    <div
                        v-if="rel.status === 'reversed'"
                        class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 space-y-0.5"
                    >
                        <p class="font-semibold">
                            Dibalikkan pada {{ formatDateTime(rel.reversed_at) }}
                            <template v-if="rel.reversed_by_user?.name"> oleh {{ rel.reversed_by_user.name }}</template>
                        </p>
                        <p v-if="rel.reversal_reason">Alasan: {{ rel.reversal_reason }}</p>
                        <p v-if="rel.reversal_stock_posting_id" class="font-mono text-[11px] text-rose-700">
                            Posting Pembalik: #{{ rel.reversal_stock_posting_id }} (Reversal #{{ rel.reversal_stock_reversal_id }})
                        </p>
                    </div>
                </article>
            </div>
        </section>

        <!-- 2. QC Inspection Results History -->
        <section
            v-if="qcResults.length > 0 || qcTransfers.length > 0"
            class="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs space-y-4"
        >
            <div class="flex items-center gap-2">
                <ClipboardCheck class="size-4 text-amber-700" />
                <h2 class="text-base font-bold text-slate-900">2. Riwayat Hasil Inspeksi QC & Karantina</h2>
                <span class="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
                    {{ qcResults.length }} dokumen
                </span>
            </div>

            <div
                v-if="supplierReturnsGuardStatus === 'error'"
                role="alert"
                class="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 flex flex-wrap items-center justify-between gap-2"
            >
                <div class="flex items-start gap-2">
                    <AlertTriangle class="size-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                        {{ supplierReturnsGuardError || 'Status retur supplier aktif gagal dimuat. Pembalikan Hasil QC ditahan hingga pemeriksaan berhasil.' }}
                    </span>
                </div>
                <button
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100 cursor-pointer"
                    @click="emit('retry-supplier-returns-guard')"
                >
                    <RefreshCw class="size-3.5" />
                    <span>Muat Ulang Status Retur</span>
                </button>
            </div>

            <div
                v-if="qcResults.length === 0"
                class="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-5 text-center text-xs text-slate-500"
            >
                Belum ada hasil inspeksi QC yang dicatat untuk pengajuan pada GR ini.
            </div>

            <div v-else class="space-y-3">
                <article
                    v-for="res in qcResults"
                    :key="res.id"
                    class="rounded-xl border p-4 space-y-3"
                    :class="res.status === 'reversed' ? 'border-rose-200 bg-rose-50/30' : 'border-slate-200 bg-white'"
                >
                    <div class="flex flex-wrap items-start justify-between gap-3">
                        <div class="space-y-1">
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="font-mono text-sm font-bold text-slate-900">Hasil QC #{{ res.id }}</span>
                                <span class="font-mono text-xs text-slate-500">(Pengajuan QC #{{ res.goods_receipt_qc_transfer_id }})</span>
                                <span
                                    class="inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                                    :class="res.status === 'reversed' ? toneBadgeClass('rose') : toneBadgeClass('emerald')"
                                >
                                    {{ res.status === 'reversed' ? 'Dibalikkan (Reversed)' : 'Posted' }}
                                </span>
                                <span v-if="res.stock_posting_id" class="font-mono text-[11px] text-slate-500">
                                    Posting Karantina #{{ res.stock_posting_id }}
                                </span>
                            </div>
                            <p class="text-xs text-slate-600">
                                Lokasi QC: <strong>{{ res.location_snapshot?.qc_location_code || `#${res.qc_location_id}` }}</strong>
                                <template v-if="res.quarantine_location_id">
                                    · Karantina: <strong class="text-rose-700">{{ res.location_snapshot?.quarantine_location_code || `#${res.quarantine_location_id}` }}</strong>
                                </template>
                                · {{ formatDateTime(res.inspected_at) }}
                                <template v-if="res.inspected_by_user?.name"> oleh {{ res.inspected_by_user.name }}</template>
                            </p>
                        </div>

                        <button
                            v-if="canReverseQcResult && qcResultRecoveries[res.id]"
                            type="button"
                            class="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                            @click="emit('reverse-qc-result', res)"
                        >
                            <RefreshCw class="size-3.5" />
                            <span>Coba Ulang Reversal</span>
                        </button>
                        <button
                            v-else-if="canReverseQcResult && res.status === 'posted'"
                            type="button"
                            :disabled="isQcResultReversalHeldByGuard(res.id)"
                            class="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                            @click="emit('reverse-qc-result', res)"
                        >
                            <RotateCcw class="size-3.5" />
                            <span>
                                {{
                                    activeReturnsForQcResult(res.id)?.activeCount
                                        ? 'Ditahan (Retur Aktif)'
                                        : supplierReturnsGuardStatus === 'error'
                                            ? 'Ditahan (Guard Retur Gagal)'
                                            : supplierReturnsGuardStatus !== 'ready'
                                                ? 'Memeriksa Retur Aktif…'
                                                : 'Balikkan Hasil QC'
                                }}
                            </span>
                        </button>
                    </div>

                    <div
                        v-if="activeReturnsForQcResult(res.id)?.activeCount"
                        class="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-900 space-y-0.5"
                    >
                        <p class="font-semibold">
                            Terkait Retur Supplier Aktif ({{ activeReturnsForQcResult(res.id).activeReturnNumbers.join(', ') }})
                            · Total diretur: {{ activeReturnsForQcResult(res.id).totalReturnedQuantity }}
                        </p>
                        <p>
                            Pembalikan Hasil QC &amp; GR PO ditahan selama dokumen retur supplier aktif masih ada. Balikkan dokumen retur supplier terkait terlebih dahulu.
                        </p>
                    </div>

                    <div class="divide-y divide-slate-100 rounded-lg border border-slate-100 bg-slate-50/70">
                        <div
                            v-for="line in res.lines || []"
                            :key="line.id"
                            class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                            <div class="space-y-0.5">
                                <p class="font-semibold text-slate-800">
                                    {{ line.item_description || `Item #${line.item_id}` }}
                                    <span v-if="line.lot_number" class="font-mono text-[11px] text-slate-600"> · Lot {{ line.lot_number }}</span>
                                </p>
                                <p v-if="line.failure_reason" class="text-[11px] text-rose-700">
                                    Alasan gagal QC: {{ line.failure_reason }}
                                </p>
                            </div>
                            <div class="flex flex-wrap items-center gap-2 tabular-nums font-semibold">
                                <span class="rounded bg-blue-50 border border-blue-200 px-2 py-0.5 text-[#014BAA]">
                                    Lulus: {{ formatDetailQuantity(line.quantity_passed, line.unit_code, line.unit_name) }}
                                </span>
                                <span class="rounded bg-rose-50 border border-rose-200 px-2 py-0.5 text-rose-700">
                                    Gagal (Karantina): {{ formatDetailQuantity(line.quantity_failed, line.unit_code, line.unit_name) }}
                                </span>
                            </div>
                        </div>
                    </div>

                    <div
                        v-if="canReverseQcResult && qcResultRecoveries[res.id]"
                        role="alert"
                        class="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 space-y-1"
                    >
                        <div class="flex items-start gap-2 font-semibold">
                            <AlertTriangle class="size-4 text-amber-700 shrink-0 mt-0.5" />
                            <span>{{ qcResultRecoveries[res.id].message }}</span>
                        </div>
                        <p class="font-mono text-[11px]">
                            UUID Percobaan: {{ qcResultRecoveries[res.id].snapshot.payload.client_request_id }}
                        </p>
                        <p v-if="qcResultRecoveries[res.id].serverUuid" class="font-mono text-[11px] text-rose-800">
                            UUID Server: {{ qcResultRecoveries[res.id].serverUuid }}
                        </p>
                    </div>

                    <div
                        v-if="res.status === 'reversed'"
                        class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 space-y-0.5"
                    >
                        <p class="font-semibold">
                            Dibalikkan pada {{ formatDateTime(res.reversed_at) }}
                            <template v-if="res.reversed_by_user?.name"> oleh {{ res.reversed_by_user.name }}</template>
                        </p>
                        <p v-if="res.reversal_reason">Alasan: {{ res.reversal_reason }}</p>
                    </div>
                </article>
            </div>
        </section>

        <!-- 3. QC Transfers History -->
        <section
            v-if="qcTransfers.length > 0"
            class="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs space-y-4"
        >
            <div class="flex items-center gap-2">
                <Send class="size-4 text-[#014BAA]" />
                <h2 class="text-base font-bold text-slate-900">3. Riwayat Pengajuan ke Lokasi QC</h2>
                <span class="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
                    {{ qcTransfers.length }} dokumen
                </span>
            </div>

            <div class="space-y-3">
                <article
                    v-for="tr in qcTransfers"
                    :key="tr.id"
                    class="rounded-xl border p-4 space-y-3"
                    :class="tr.status === 'reversed' ? 'border-rose-200 bg-rose-50/30' : 'border-slate-200 bg-white'"
                >
                    <div class="flex flex-wrap items-start justify-between gap-3">
                        <div class="space-y-1">
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="font-mono text-sm font-bold text-slate-900">Pengajuan QC #{{ tr.id }}</span>
                                <span
                                    class="inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                                    :class="tr.status === 'reversed' ? toneBadgeClass('rose') : toneBadgeClass('emerald')"
                                >
                                    {{ tr.status === 'reversed' ? 'Dibalikkan (Reversed)' : 'Posted' }}
                                </span>
                                <span v-if="tr.stock_posting_id" class="font-mono text-[11px] text-slate-500">
                                    Posting #{{ tr.stock_posting_id }}
                                </span>
                            </div>
                            <p class="text-xs text-slate-600">
                                Tujuan QC: <strong>{{ tr.destination_snapshot?.destination_location_code }} — {{ tr.destination_snapshot?.destination_location_name || `Lokasi #${tr.destination_location_id}` }}</strong>
                                · {{ formatDateTime(tr.staged_at) }}
                                <template v-if="tr.staged_by_user?.name"> oleh {{ tr.staged_by_user.name }}</template>
                            </p>
                        </div>

                        <button
                            v-if="canReverseQcTransfer && qcTransferRecoveries[tr.id]"
                            type="button"
                            class="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                            @click="emit('reverse-qc-transfer', tr)"
                        >
                            <RefreshCw class="size-3.5" />
                            <span>Coba Ulang Reversal</span>
                        </button>
                        <button
                            v-else-if="canReverseQcTransfer && tr.status === 'posted'"
                            type="button"
                            class="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                            @click="emit('reverse-qc-transfer', tr)"
                        >
                            <RotateCcw class="size-3.5" />
                            <span>Balikkan Pengajuan QC</span>
                        </button>
                    </div>

                    <div class="divide-y divide-slate-100 rounded-lg border border-slate-100 bg-slate-50/70">
                        <div
                            v-for="line in tr.lines || []"
                            :key="line.id"
                            class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs tabular-nums"
                        >
                            <div>
                                <span class="font-semibold text-slate-800">{{ line.item_description || `Item #${line.item_id}` }}</span>
                                <span v-if="line.lot_number" class="font-mono text-[11px] text-slate-600"> · Lot {{ line.lot_number }}</span>
                            </div>
                            <div class="flex flex-wrap items-center gap-2 text-[11px]">
                                <span>Diajukan: <strong>{{ formatDetailQuantity(line.quantity, line.unit_code, line.unit_name) }}</strong></span>
                                <span class="text-[#014BAA]">Lulus: <strong>{{ formatDetailQuantity(line.quantity_passed, line.unit_code, line.unit_name) }}</strong></span>
                                <span class="text-rose-700">Gagal: <strong>{{ formatDetailQuantity(line.quantity_failed, line.unit_code, line.unit_name) }}</strong></span>
                                <span class="text-amber-800">Sisa: <strong>{{ formatDetailQuantity(line.quantity_remaining, line.unit_code, line.unit_name) }}</strong></span>
                            </div>
                        </div>
                    </div>

                    <div
                        v-if="canReverseQcTransfer && qcTransferRecoveries[tr.id]"
                        role="alert"
                        class="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 space-y-1"
                    >
                        <div class="flex items-start gap-2 font-semibold">
                            <AlertTriangle class="size-4 text-amber-700 shrink-0 mt-0.5" />
                            <span>{{ qcTransferRecoveries[tr.id].message }}</span>
                        </div>
                        <p class="font-mono text-[11px]">
                            UUID Percobaan: {{ qcTransferRecoveries[tr.id].snapshot.payload.client_request_id }}
                        </p>
                        <p v-if="qcTransferRecoveries[tr.id].serverUuid" class="font-mono text-[11px] text-rose-800">
                            UUID Server: {{ qcTransferRecoveries[tr.id].serverUuid }}
                        </p>
                    </div>

                    <div
                        v-if="tr.status === 'reversed'"
                        class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 space-y-0.5"
                    >
                        <p class="font-semibold">
                            Dibalikkan pada {{ formatDateTime(tr.reversed_at) }}
                            <template v-if="tr.reversed_by_user?.name"> oleh {{ tr.reversed_by_user.name }}</template>
                        </p>
                        <p v-if="tr.reversal_reason">Alasan: {{ tr.reversal_reason }}</p>
                    </div>
                </article>
            </div>
        </section>
    </div>
</template>
