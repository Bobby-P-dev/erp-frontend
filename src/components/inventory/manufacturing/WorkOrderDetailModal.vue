<script setup>
import { ref, computed, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { X, CheckCircle2, Ban, Pencil, AlertCircle, Info, ExternalLink } from '@lucide/vue'
import WorkOrderOperationsPanel from './WorkOrderOperationsPanel.vue'
import {
    releaseManufacturingWorkOrder,
    cancelManufacturingWorkOrder,
} from '../../../services/manufacturingServices.js'
import { extractApiError } from '../../../services/stockInventoryServices.js'
import { getWoStatusMeta, isUnknownManufacturingOutcome } from '../../../utils/manufacturing.js'
import { showSuccess, showError } from '../../../utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: [Number, String], required: true },
    userId: { type: [Number, String], default: null },
    authStore: { type: Object, default: null },
    workOrder: { type: Object, default: null },
    canViewBoms: { type: Boolean, default: false },
})

const emit = defineEmits(['close', 'edit', 'updated', 'reload', 'operational-reload', 'scope-lost'])

const confirmMode = ref('') // '' | 'release' | 'cancel'
const submitting = ref(false)
const actionError = ref('')
const conflictNotice = ref('')
const suggestBomSwitch = ref(false)

const statusMeta = computed(() => getWoStatusMeta(props.workOrder?.status))
const canUpdate = computed(() => Boolean(props.workOrder?.can_update))
const canRelease = computed(() => Boolean(props.workOrder?.can_release))
const canCancel = computed(() => Boolean(props.workOrder?.can_cancel))

const hasShortage = computed(() =>
    (props.workOrder?.lines || []).some(
        (line) => line.availability_status === 'comparable' && line.quantity_shortage && line.quantity_shortage !== '0.0000'
    )
)

const hasNotComparable = computed(() =>
    (props.workOrder?.lines || []).some((line) => line.availability_status === 'not_comparable')
)

const isOperationalStatus = computed(() =>
    props.workOrder?.status === 'released' || props.workOrder?.status === 'closed'
)

const hasOutputProgress = computed(() =>
    isOperationalStatus.value || props.workOrder?.quantity_produced !== undefined
)

const hasMaterialProgress = computed(() =>
    isOperationalStatus.value || (props.workOrder?.lines || []).some((line) => line.quantity_issued !== undefined)
)

const hasRawMaterialAvailable = computed(() =>
    (props.workOrder?.lines || []).some((line) => line.raw_material_quantity_available !== undefined)
)

watch(
    () => [props.open, props.workOrder?.id],
    ([isOpen, nextId], [wasOpen, prevId] = []) => {
        if (!isOpen) return
        if (!wasOpen || nextId !== prevId) {
            confirmMode.value = ''
            actionError.value = ''
            conflictNotice.value = ''
            suggestBomSwitch.value = false
        }
    },
    { immediate: true }
)

async function executeTransition(mode) {
    if (submitting.value || !props.workOrder) return
    const reqCompanyId = Number(props.companyId)
    const reqWoId = Number(props.workOrder.id)
    const reqVersion = Number(props.workOrder.version)
    const isSameContext = () => props.open && Number(props.companyId) === reqCompanyId && Number(props.workOrder?.id) === reqWoId

    submitting.value = true
    actionError.value = ''
    conflictNotice.value = ''
    suggestBomSwitch.value = false
    try {
        const fn = mode === 'release' ? releaseManufacturingWorkOrder : cancelManufacturingWorkOrder
        const updated = await fn(reqCompanyId, reqWoId, {
            expected_version: reqVersion,
        })
        if (!isSameContext()) return
        showSuccess(
            mode === 'release' ? 'Work Order dirilis' : 'Work Order dibatalkan',
            `${updated.wo_number} sekarang berstatus ${getWoStatusMeta(updated.status).label}.`
        )
        confirmMode.value = ''
        emit('updated', { workOrder: updated, companyId: reqCompanyId })
    } catch (err) {
        if (!isSameContext()) return
        const parsed = extractApiError(err, mode === 'release' ? 'Gagal merilis Work Order.' : 'Gagal membatalkan Work Order.')
        if (parsed.status === 409) {
            conflictNotice.value = parsed.message || 'Konflik versi, status, atau revisi BOM aktif.'
            suggestBomSwitch.value = mode === 'release' && /revisi bom|tidak aktif/i.test(String(parsed.message || ''))
            confirmMode.value = ''
            emit('reload', { workOrderId: reqWoId, companyId: reqCompanyId })
        } else if (parsed.status === 403 || parsed.status === 404) {
            showError('Akses ditolak / tidak ditemukan', parsed.message)
            emit('scope-lost', { status: parsed.status, message: parsed.message, companyId: reqCompanyId })
            emit('close')
        } else if (isUnknownManufacturingOutcome(parsed)) {
            conflictNotice.value = 'Respons server belum pasti. Detail Work Order sedang dimuat ulang sebelum aksi ulang ditawarkan.'
            confirmMode.value = ''
            emit('reload', { workOrderId: reqWoId, companyId: reqCompanyId })
        } else {
            actionError.value = parsed.message
        }
    } finally {
        submitting.value = false
    }
}
</script>

<template>
    <div
        v-if="open && workOrder"
        class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        role="dialog"
        aria-modal="true"
        data-testid="wo-detail-modal"
    >
        <div class="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl sm:p-7">
            <div class="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                    <div class="flex flex-wrap items-center gap-2">
                        <h2 class="text-lg font-semibold text-slate-900" data-testid="wo-detail-number">
                            {{ workOrder.wo_number }}
                        </h2>
                        <span :class="['inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', statusMeta.badgeClass]" data-testid="wo-detail-status">
                            {{ statusMeta.label }}
                        </span>
                        <span class="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                            v{{ workOrder.version }}
                        </span>
                    </div>
                    <p class="mt-1 text-sm text-slate-600">
                        {{ workOrder.product_item_code }} — {{ workOrder.product_item_name }}
                    </p>
                </div>
                <button
                    type="button"
                    class="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                    aria-label="Tutup detail Work Order"
                    @click="emit('close')"
                >
                    <X class="size-5" />
                </button>
            </div>

            <div class="mt-4 space-y-5">
                <!-- Stock informational notice -->
                <div class="flex items-start gap-2.5 rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900" data-testid="wo-stock-info-notice">
                    <Info class="mt-0.5 size-4 shrink-0 text-blue-700" />
                    <span>
                        Saldo tersedia yang ditampilkan merupakan <strong>saldo terkini</strong> di gudang Work Order (lokasi Bahan Baku & Barang Jadi aktif). Rilis Work Order bersifat perencanaan dan <strong>belum mereservasi maupun memutasi stok</strong>.
                    </span>
                </div>

                <div v-if="conflictNotice" class="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900" data-testid="wo-detail-conflict">
                    <div class="flex items-start gap-2">
                        <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                        <span>{{ conflictNotice }}</span>
                    </div>
                    <div v-if="suggestBomSwitch && canUpdate">
                        <button
                            type="button"
                            class="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800"
                            data-testid="wo-switch-active-bom-btn"
                            @click="emit('edit', { workOrder, requireBomSwitch: true })"
                        >
                            <Pencil class="size-3.5" /> Pilih Revisi BOM Aktif Terbaru
                        </button>
                    </div>
                </div>

                <div v-if="actionError" class="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800" data-testid="wo-detail-error">
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-rose-600" />
                    <span>{{ actionError }}</span>
                </div>

                <!-- Header Snapshot Grid -->
                <div class="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-sm sm:grid-cols-3">
                    <div>
                        <p class="text-xs text-slate-500">Target Produksi</p>
                        <p class="mt-0.5 font-semibold tabular-nums text-slate-900" data-testid="wo-detail-target">
                            {{ workOrder.target_quantity }} {{ workOrder.product_unit_code }}
                        </p>
                    </div>
                    <div>
                        <p class="text-xs text-slate-500">Revisi BOM (Snapshot)</p>
                        <p class="mt-0.5 font-medium text-slate-900" data-testid="wo-detail-bom-rev">
                            Rev #{{ workOrder.bom_revision }} (Dasar {{ workOrder.bom_base_output_quantity }} {{ workOrder.product_unit_code }})
                        </p>
                        <RouterLink
                            v-if="canViewBoms"
                            :to="{ name: 'user.inventory.boms' }"
                            class="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                            data-testid="wo-bom-link"
                        >
                            Buka Halaman BOM <ExternalLink class="size-3" />
                        </RouterLink>
                    </div>
                    <div>
                        <p class="text-xs text-slate-500">Gudang Produksi</p>
                        <p class="mt-0.5 font-medium text-slate-900">
                            {{ workOrder.warehouse?.code || `#${workOrder.warehouse_id}` }} — {{ workOrder.warehouse?.name || '-' }}
                        </p>
                        <span v-if="workOrder.warehouse && workOrder.warehouse.is_active === false" class="inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800">Gudang nonaktif</span>
                    </div>
                    <div>
                        <p class="text-xs text-slate-500">Dibuat Oleh</p>
                        <p class="mt-0.5 text-slate-800">{{ workOrder.created_by_user?.name || '-' }}</p>
                    </div>
                    <div class="sm:col-span-2">
                        <p class="text-xs text-slate-500">Dirilis / Ditutup / Dibatalkan</p>
                        <p class="mt-0.5 text-xs text-slate-700">
                            <span v-if="workOrder.released_by_user">Dirilis: {{ workOrder.released_by_user.name }}</span>
                            <span v-if="workOrder.closed_by_user"> · Ditutup: {{ workOrder.closed_by_user.name }}</span>
                            <span v-if="workOrder.cancelled_by_user"> · Dibatalkan: {{ workOrder.cancelled_by_user.name }}</span>
                            <span v-if="!workOrder.released_by_user && !workOrder.closed_by_user && !workOrder.cancelled_by_user">-</span>
                        </p>
                        <p v-if="workOrder.closed_reason" class="mt-0.5 text-xs text-blue-800" data-testid="wo-detail-closed-reason">
                            Alasan Penutupan: {{ workOrder.closed_reason }}
                        </p>
                    </div>
                    <div v-if="workOrder.note" class="sm:col-span-3">
                        <p class="text-xs text-slate-500">Catatan</p>
                        <p class="mt-0.5 text-slate-700">{{ workOrder.note }}</p>
                    </div>
                </div>

                <!-- Production Output Progress Summary (Sprint 9) -->
                <div v-if="hasOutputProgress" class="rounded-xl border border-slate-200 bg-white p-4" data-testid="wo-output-progress">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-600">Progres Output Produksi</h3>
                        <span class="text-[11px] text-slate-500">
                            Masuk Barang Jadi menampilkan progres produksi WO; saldo stok terkini mengikuti ledger.
                        </span>
                    </div>
                    <div class="mt-3 grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3 lg:grid-cols-6">
                        <div class="rounded-lg border border-slate-100 bg-slate-50 p-2.5">
                            <p class="text-[11px] text-slate-500">Diproduksi</p>
                            <p class="mt-0.5 font-semibold tabular-nums text-slate-900" data-testid="wo-progress-produced">
                                {{ workOrder.quantity_produced ?? '0.0000' }} {{ workOrder.product_unit_code }}
                            </p>
                        </div>
                        <div class="rounded-lg border border-indigo-100 bg-indigo-50/50 p-2.5">
                            <p class="text-[11px] text-indigo-700">Menunggu Inspeksi QC</p>
                            <p class="mt-0.5 font-semibold tabular-nums text-indigo-900" data-testid="wo-progress-pending-qc">
                                {{ workOrder.quantity_pending_qc ?? '0.0000' }} {{ workOrder.product_unit_code }}
                            </p>
                        </div>
                        <div class="rounded-lg border border-amber-100 bg-amber-50/50 p-2.5">
                            <p class="text-[11px] text-amber-800">Lulus Tunggu Putaway</p>
                            <p class="mt-0.5 font-semibold tabular-nums text-amber-900" data-testid="wo-progress-pending-putaway">
                                {{ workOrder.quantity_passed_pending_putaway ?? '0.0000' }} {{ workOrder.product_unit_code }}
                            </p>
                        </div>
                        <div class="rounded-lg border border-emerald-100 bg-emerald-50/50 p-2.5">
                            <p class="text-[11px] text-emerald-700">Masuk Barang Jadi (Progres)</p>
                            <p class="mt-0.5 font-semibold tabular-nums text-emerald-900" data-testid="wo-progress-finished-goods">
                                {{ workOrder.quantity_finished_goods ?? '0.0000' }} {{ workOrder.product_unit_code }}
                            </p>
                        </div>
                        <div class="rounded-lg border border-rose-100 bg-rose-50/50 p-2.5">
                            <p class="text-[11px] text-rose-700">Gagal di Karantina</p>
                            <p class="mt-0.5 font-semibold tabular-nums text-rose-900" data-testid="wo-progress-failed">
                                {{ workOrder.quantity_failed ?? '0.0000' }} {{ workOrder.product_unit_code }}
                            </p>
                        </div>
                        <div class="rounded-lg border border-slate-100 bg-slate-50 p-2.5">
                            <p class="text-[11px] text-slate-500">Sisa Target</p>
                            <p class="mt-0.5 font-semibold tabular-nums text-slate-900" data-testid="wo-progress-remaining">
                                {{ workOrder.quantity_remaining_to_produce ?? workOrder.target_quantity }} {{ workOrder.product_unit_code }}
                            </p>
                        </div>
                    </div>
                </div>

                <!-- Informational shortage / not_comparable notices -->
                <div v-if="hasShortage" class="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" data-testid="wo-shortage-notice">
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                    <span>
                        Sebagian bahan mengalami kekurangan stok di gudang produksi. Informasi ini bersifat panduan perencanaan — Work Order tetap dapat dirilis.
                    </span>
                </div>

                <div v-if="hasNotComparable" class="flex items-start gap-2 rounded-xl border border-slate-300 bg-slate-50 p-3 text-xs text-slate-700" data-testid="wo-not-comparable-notice">
                    <Info class="mt-0.5 size-4 shrink-0 text-slate-500" />
                    <span>
                        Satu atau lebih baris berstatus <strong>Tidak dapat dibandingkan</strong> karena satuan stok bahan berubah atau gudang nonaktif. Snapshot rencana tetap ditampilkan apa adanya.
                    </span>
                </div>

                <!-- Confirm release / cancel panel -->
                <div v-if="confirmMode === 'release'" class="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs text-emerald-900" data-testid="wo-confirm-release-panel">
                    <p class="font-semibold">Konfirmasi Rilis {{ workOrder.wo_number }}</p>
                    <p class="mt-1">
                        Snapshot revisi BOM #{{ workOrder.bom_revision }} dan target {{ workOrder.target_quantity }} {{ workOrder.product_unit_code }} akan dikunci sebagai Work Order dirilis. Rilis belum mereservasi maupun memutasi stok.
                    </p>
                    <div class="mt-3 flex gap-2">
                        <button
                            type="button"
                            class="rounded-lg bg-emerald-700 px-3.5 py-1.5 font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                            :disabled="submitting"
                            data-testid="wo-confirm-release-btn"
                            @click="executeTransition('release')"
                        >
                            {{ submitting ? 'Memproses...' : 'Ya, Rilis Work Order' }}
                        </button>
                        <button
                            type="button"
                            class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700"
                            :disabled="submitting"
                            @click="confirmMode = ''"
                        >
                            Batal
                        </button>
                    </div>
                </div>

                <div v-if="confirmMode === 'cancel'" class="rounded-xl border border-rose-200 bg-rose-50/70 p-4 text-xs text-rose-900" data-testid="wo-confirm-cancel-panel">
                    <p class="font-semibold">Konfirmasi Pembatalan {{ workOrder.wo_number }}</p>
                    <p class="mt-1">Draft Work Order ini akan dibatalkan secara permanen.</p>
                    <div class="mt-3 flex gap-2">
                        <button
                            type="button"
                            class="rounded-lg bg-rose-600 px-3.5 py-1.5 font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                            :disabled="submitting"
                            data-testid="wo-confirm-cancel-btn"
                            @click="executeTransition('cancel')"
                        >
                            {{ submitting ? 'Memproses...' : 'Ya, Batalkan Draft' }}
                        </button>
                        <button
                            type="button"
                            class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700"
                            :disabled="submitting"
                            @click="confirmMode = ''"
                        >
                            Kembali
                        </button>
                    </div>
                </div>

                <!-- Requirements, Availability & Material Progress Table -->
                <div>
                    <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-600">Rincian Kebutuhan, Ketersediaan & Progres Bahan</h3>
                        <span v-if="hasRawMaterialAvailable" class="text-[11px] text-slate-500">
                            Ketersediaan Bahan Baku bersifat agregat; saldo di lokasi asal divalidasi backend saat pengeluaran.
                        </span>
                    </div>
                    <div class="overflow-x-auto rounded-xl border border-slate-200">
                        <table class="min-w-full divide-y divide-slate-200 text-sm" data-testid="wo-lines-table">
                            <thead class="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-600">
                                <tr>
                                    <th class="px-3 py-2.5">Bahan (Snapshot)</th>
                                    <th class="px-3 py-2.5 text-right">Resep BOM</th>
                                    <th class="px-3 py-2.5 text-right">Kebutuhan</th>
                                    <th class="px-3 py-2.5 text-right">Tersedia Terkini</th>
                                    <th v-if="hasRawMaterialAvailable" class="px-3 py-2.5 text-right">Bahan Baku (Agregat)</th>
                                    <th class="px-3 py-2.5 text-right">Kekurangan</th>
                                    <th class="px-3 py-2.5">Status Saldo</th>
                                    <th v-if="hasMaterialProgress" class="px-3 py-2.5 text-right">Terbit Bruto</th>
                                    <th v-if="hasMaterialProgress" class="px-3 py-2.5 text-right">Dikembalikan</th>
                                    <th v-if="hasMaterialProgress" class="px-3 py-2.5 text-right">Terbit Bersih</th>
                                    <th v-if="hasMaterialProgress" class="px-3 py-2.5 text-right">Dikonsumsi</th>
                                    <th v-if="hasMaterialProgress" class="px-3 py-2.5 text-right">Tersisa WIP</th>
                                    <th v-if="hasMaterialProgress" class="px-3 py-2.5 text-right">Sisa Jatah Keluar</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-100 bg-white">
                                <tr v-for="(line, idx) in workOrder.lines || []" :key="line.id" :data-testid="`wo-line-row-${idx}`">
                                    <td class="px-3 py-2.5">
                                        <div class="font-medium text-slate-900">{{ line.component_item_code }}</div>
                                        <div class="text-xs text-slate-500">{{ line.component_item_name }}</div>
                                    </td>
                                    <td class="px-3 py-2.5 text-right tabular-nums text-slate-600">
                                        {{ line.bom_quantity }} {{ line.unit_code }}
                                    </td>
                                    <td class="px-3 py-2.5 text-right font-semibold tabular-nums text-slate-900" :data-testid="`wo-line-required-${idx}`">
                                        {{ line.quantity_required }} {{ line.unit_code }}
                                    </td>
                                    <td class="px-3 py-2.5 text-right tabular-nums text-slate-800" :data-testid="`wo-line-available-${idx}`">
                                        <span v-if="line.availability_status === 'not_comparable'" class="text-slate-400">—</span>
                                        <span v-else>{{ line.quantity_available }} {{ line.unit_code }}</span>
                                    </td>
                                    <td v-if="hasRawMaterialAvailable" class="px-3 py-2.5 text-right tabular-nums text-slate-700" :data-testid="`wo-line-raw-available-${idx}`">
                                        <span v-if="line.availability_status === 'not_comparable' || line.raw_material_quantity_available === null || line.raw_material_quantity_available === undefined" class="text-slate-400">—</span>
                                        <span v-else>{{ line.raw_material_quantity_available }} {{ line.unit_code }}</span>
                                    </td>
                                    <td class="px-3 py-2.5 text-right tabular-nums" :data-testid="`wo-line-shortage-${idx}`">
                                        <span v-if="line.availability_status === 'not_comparable'" class="text-slate-400">—</span>
                                        <span
                                            v-else
                                            :class="line.quantity_shortage !== '0.0000' ? 'font-semibold text-amber-800' : 'text-emerald-700'"
                                        >
                                            {{ line.quantity_shortage }} {{ line.unit_code }}
                                        </span>
                                    </td>
                                    <td class="px-3 py-2.5">
                                        <span
                                            v-if="line.availability_status === 'not_comparable'"
                                            class="inline-flex rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700"
                                            :data-testid="`wo-line-status-${idx}`"
                                        >
                                            Tidak dapat dibandingkan
                                        </span>
                                        <span
                                            v-else-if="line.quantity_shortage !== '0.0000'"
                                            class="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800"
                                            :data-testid="`wo-line-status-${idx}`"
                                        >
                                            Kurang
                                        </span>
                                        <span
                                            v-else
                                            class="inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700"
                                            :data-testid="`wo-line-status-${idx}`"
                                        >
                                            Cukup
                                        </span>
                                    </td>
                                    <td v-if="hasMaterialProgress" class="px-3 py-2.5 text-right tabular-nums text-slate-700" :data-testid="`wo-line-issued-${idx}`">
                                        {{ line.quantity_issued ?? '0.0000' }} {{ line.unit_code }}
                                    </td>
                                    <td v-if="hasMaterialProgress" class="px-3 py-2.5 text-right tabular-nums text-slate-700" :data-testid="`wo-line-returned-${idx}`">
                                        {{ line.quantity_returned ?? '0.0000' }} {{ line.unit_code }}
                                    </td>
                                    <td v-if="hasMaterialProgress" class="px-3 py-2.5 text-right tabular-nums text-slate-800" :data-testid="`wo-line-net-issued-${idx}`">
                                        {{ line.quantity_net_issued ?? '0.0000' }} {{ line.unit_code }}
                                    </td>
                                    <td v-if="hasMaterialProgress" class="px-3 py-2.5 text-right tabular-nums text-slate-800" :data-testid="`wo-line-consumed-${idx}`">
                                        {{ line.quantity_consumed ?? '0.0000' }} {{ line.unit_code }}
                                    </td>
                                    <td v-if="hasMaterialProgress" class="px-3 py-2.5 text-right font-semibold tabular-nums text-blue-800" :data-testid="`wo-line-in-wip-${idx}`">
                                        {{ line.quantity_in_wip ?? '0.0000' }} {{ line.unit_code }}
                                    </td>
                                    <td v-if="hasMaterialProgress" class="px-3 py-2.5 text-right tabular-nums text-slate-700" :data-testid="`wo-line-remaining-issue-${idx}`">
                                        {{ line.quantity_remaining_to_issue ?? line.quantity_required }} {{ line.unit_code }}
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>

                <!-- Sprint 9 Operational Production Panel (released & closed WOs) -->
                <WorkOrderOperationsPanel
                    v-if="isOperationalStatus && authStore"
                    :company-id="companyId"
                    :user-id="userId"
                    :auth-store="authStore"
                    :work-order="workOrder"
                    @refresh-wo="emit('operational-reload', $event)"
                    @scope-lost="emit('scope-lost', $event)"
                />
            </div>

            <!-- Footer actions driven strictly by resource flags -->
            <div class="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
                <div class="flex flex-wrap gap-2">
                    <button
                        v-if="canUpdate"
                        type="button"
                        class="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        data-testid="wo-edit-btn"
                        @click="emit('edit', { workOrder, requireBomSwitch: false })"
                    >
                        <Pencil class="size-3.5" /> Ubah Draft
                    </button>
                    <button
                        v-if="canRelease"
                        type="button"
                        class="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-800"
                        data-testid="wo-open-release-btn"
                        @click="confirmMode = 'release'"
                    >
                        <CheckCircle2 class="size-3.5" /> Rilis Work Order
                    </button>
                    <button
                        v-if="canCancel"
                        type="button"
                        class="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100"
                        data-testid="wo-open-cancel-btn"
                        @click="confirmMode = 'cancel'"
                    >
                        <Ban class="size-3.5" /> Batalkan Draft
                    </button>
                </div>
                <button
                    type="button"
                    class="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    @click="emit('close')"
                >
                    Tutup
                </button>
            </div>
        </div>
    </div>
</template>
