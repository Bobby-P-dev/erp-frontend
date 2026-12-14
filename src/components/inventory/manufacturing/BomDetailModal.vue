<script setup>
import { ref, computed, watch } from 'vue'
import { X, CheckCircle2, Archive, Pencil, AlertCircle, RefreshCw } from '@lucide/vue'
import {
    listManufacturingBoms,
    activateManufacturingBom,
    retireManufacturingBom,
} from '../../../services/manufacturingServices.js'
import { extractApiError } from '../../../services/stockInventoryServices.js'
import { formatStockQuantity } from '../../../utils/stockQuantity.js'
import {
    getBomStatusMeta,
    formatBomRevisionLabel,
    getBomActivateActionLabel,
    getBomConfirmActivateLabel,
    getBomRetireActionLabel,
    getBomConfirmRetireLabel,
    isUnknownManufacturingOutcome,
} from '../../../utils/manufacturing.js'
import { showSuccess, showError } from '../../../utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: [Number, String], required: true },
    bom: { type: Object, default: null },
    canManageDraft: { type: Boolean, default: false },
    canManageStatus: { type: Boolean, default: false },
})

const emit = defineEmits(['close', 'edit', 'updated', 'reload', 'scope-lost'])

const revisions = ref([])
const revisionsLoading = ref(false)

const activatePanelOpen = ref(false)
const activeLookupState = ref('idle') // idle | loading | ready | error
const activeBomToReplace = ref(null)
const activeLookupError = ref('')

const retirePanelOpen = ref(false)
const actionSubmitting = ref(false)
const actionError = ref('')
const conflictNotice = ref('')
let historySeq = 0
let activeLookupSeq = 0

const statusMeta = computed(() => getBomStatusMeta(props.bom?.status))
const bomRevisionLabel = computed(() => formatBomRevisionLabel(props.bom?.revision))
const activateActionLabel = computed(() => getBomActivateActionLabel(props.bom?.revision))
const confirmActivateLabel = computed(() => getBomConfirmActivateLabel(props.bom?.revision))
const retireActionLabel = computed(() => getBomRetireActionLabel(props.bom?.revision))
const confirmRetireLabel = computed(() => getBomConfirmRetireLabel(props.bom?.revision))
const canEditThis = computed(() => props.canManageDraft && props.bom?.status === 'draft')
const canActivateThis = computed(() => props.canManageStatus && props.bom?.status === 'draft')
const canRetireThis = computed(() => props.canManageStatus && props.bom?.status === 'active')

function resetPanels() {
    activatePanelOpen.value = false
    activeLookupState.value = 'idle'
    activeBomToReplace.value = null
    activeLookupError.value = ''
    retirePanelOpen.value = false
    actionError.value = ''
    conflictNotice.value = ''
}

async function fetchRevisionHistory() {
    if (!props.bom?.product_stock_item_id || !props.companyId) {
        revisions.value = []
        return
    }
    const seq = ++historySeq
    revisionsLoading.value = true
    try {
        const res = await listManufacturingBoms(props.companyId, {
            product_stock_item_id: props.bom.product_stock_item_id,
            per_page: 50,
        })
        if (seq !== historySeq) return
        revisions.value = res.data
    } catch {
        if (seq === historySeq) revisions.value = []
    } finally {
        if (seq === historySeq) revisionsLoading.value = false
    }
}

watch(
    () => [props.open, props.bom?.id, props.bom?.version],
    ([isOpen, nextId, nextVer], [wasOpen, prevId, prevVer] = []) => {
        if (!isOpen) return
        if (!wasOpen || nextId !== prevId) {
            resetPanels()
        }
        if (!wasOpen || nextId !== prevId || nextVer !== prevVer) {
            fetchRevisionHistory()
        }
    },
    { immediate: true }
)

async function openActivateConfirmation() {
    retirePanelOpen.value = false
    actionError.value = ''
    conflictNotice.value = ''
    activatePanelOpen.value = true
    activeLookupState.value = 'loading'
    activeBomToReplace.value = null
    activeLookupError.value = ''

    const seq = ++activeLookupSeq
    try {
        const res = await listManufacturingBoms(props.companyId, {
            status: 'active',
            product_stock_item_id: props.bom.product_stock_item_id,
            per_page: 5,
        })
        if (seq !== activeLookupSeq) return
        activeBomToReplace.value = res.data[0] ?? null
        activeLookupState.value = 'ready'
    } catch (err) {
        if (seq !== activeLookupSeq) return
        const parsed = extractApiError(err, 'Gagal memeriksa revisi aktif produk saat ini.')
        activeLookupError.value = parsed.message
        activeLookupState.value = 'error'
    }
}

async function confirmActivate() {
    if (actionSubmitting.value || activeLookupState.value !== 'ready' || !props.bom) return
    const reqCompanyId = Number(props.companyId)
    const reqBomId = Number(props.bom.id)
    const reqVersion = Number(props.bom.version)
    const reqExpectedActiveId = activeBomToReplace.value ? Number(activeBomToReplace.value.id) : null
    const isSameContext = () => props.open && Number(props.companyId) === reqCompanyId && Number(props.bom?.id) === reqBomId

    actionSubmitting.value = true
    actionError.value = ''
    conflictNotice.value = ''
    try {
        const updated = await activateManufacturingBom(reqCompanyId, reqBomId, {
            expected_version: reqVersion,
            expected_active_bom_id: reqExpectedActiveId,
        })
        if (!isSameContext()) return
        const revLabel = formatBomRevisionLabel(updated.revision)
        showSuccess(`${revLabel} diaktifkan`, `${revLabel} sekarang berstatus Aktif.`)
        resetPanels()
        emit('updated', { bom: updated, companyId: reqCompanyId })
    } catch (err) {
        if (!isSameContext()) return
        const parsed = extractApiError(err, 'Gagal mengaktifkan BOM.')
        if (parsed.status === 409) {
            conflictNotice.value = parsed.message || 'Versi BOM atau revisi aktif telah berubah. Muat ulang dan konfirmasi ulang.'
            activatePanelOpen.value = false
            emit('reload', { bomId: reqBomId, companyId: reqCompanyId })
        } else if (parsed.status === 403 || parsed.status === 404) {
            showError('Akses ditolak / tidak ditemukan', parsed.message)
            emit('scope-lost', { status: parsed.status, message: parsed.message, companyId: reqCompanyId })
            emit('close')
        } else if (isUnknownManufacturingOutcome(parsed)) {
            conflictNotice.value = 'Respons aktivasi belum pasti. Detail sedang dimuat ulang untuk memastikan status terbaru.'
            activatePanelOpen.value = false
            emit('reload', { bomId: reqBomId, companyId: reqCompanyId })
        } else {
            actionError.value = parsed.message
        }
    } finally {
        actionSubmitting.value = false
    }
}

async function confirmRetire() {
    if (actionSubmitting.value || !props.bom) return
    const reqCompanyId = Number(props.companyId)
    const reqBomId = Number(props.bom.id)
    const reqVersion = Number(props.bom.version)
    const isSameContext = () => props.open && Number(props.companyId) === reqCompanyId && Number(props.bom?.id) === reqBomId

    actionSubmitting.value = true
    actionError.value = ''
    conflictNotice.value = ''
    try {
        const updated = await retireManufacturingBom(reqCompanyId, reqBomId, {
            expected_version: reqVersion,
        })
        if (!isSameContext()) return
        const revLabel = formatBomRevisionLabel(updated.revision)
        showSuccess(`${revLabel} dihentikan`, `${revLabel} sekarang berstatus Pensiun.`)
        resetPanels()
        emit('updated', { bom: updated, companyId: reqCompanyId })
    } catch (err) {
        if (!isSameContext()) return
        const parsed = extractApiError(err, 'Gagal menghentikan BOM.')
        if (parsed.status === 409) {
            conflictNotice.value = parsed.message || 'Versi atau status BOM telah berubah. Muat ulang detail terlebih dahulu.'
            retirePanelOpen.value = false
            emit('reload', { bomId: reqBomId, companyId: reqCompanyId })
        } else if (parsed.status === 403 || parsed.status === 404) {
            showError('Akses ditolak / tidak ditemukan', parsed.message)
            emit('scope-lost', { status: parsed.status, message: parsed.message, companyId: reqCompanyId })
            emit('close')
        } else if (isUnknownManufacturingOutcome(parsed)) {
            conflictNotice.value = 'Respons penghentian belum pasti. Detail sedang dimuat ulang untuk memeriksa status terbaru.'
            retirePanelOpen.value = false
            emit('reload', { bomId: reqBomId, companyId: reqCompanyId })
        } else {
            actionError.value = parsed.message
        }
    } finally {
        actionSubmitting.value = false
    }
}
</script>

<template>
    <div
        v-if="open && bom"
        class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        role="dialog"
        aria-modal="true"
        data-testid="bom-detail-modal"
    >
        <div class="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl sm:p-7">
            <div class="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                    <div class="flex flex-wrap items-center gap-2">
                        <h2 class="text-lg font-semibold text-slate-900" data-testid="bom-detail-title">
                            {{ bom.product_stock_item?.item?.code || `#${bom.product_stock_item_id}` }} — <span data-testid="bom-detail-revision">{{ bomRevisionLabel }}</span>
                        </h2>
                        <span :class="['inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', statusMeta.badgeClass]" data-testid="bom-detail-status">
                            {{ statusMeta.label }}
                        </span>
                    </div>
                    <p class="mt-1 text-sm text-slate-600">
                        {{ bom.product_stock_item?.item?.name || 'Produk' }}
                        <span v-if="bom.product_stock_item?.item?.deleted_at" class="ml-1 rounded bg-rose-50 px-1.5 py-0.5 text-[11px] text-rose-700">Item katalog dihapus</span>
                    </p>
                </div>
                <button
                    type="button"
                    class="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                    aria-label="Tutup detail BOM"
                    @click="emit('close')"
                >
                    <X class="size-5" />
                </button>
            </div>

            <div class="mt-4 space-y-5">
                <div v-if="conflictNotice" class="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900" data-testid="bom-detail-conflict">
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                    <span>{{ conflictNotice }}</span>
                </div>

                <div v-if="actionError" class="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800" data-testid="bom-detail-error">
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-rose-600" />
                    <span>{{ actionError }}</span>
                </div>

                <!-- Summary grid -->
                <div class="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-sm sm:grid-cols-3">
                    <div>
                        <p class="text-xs text-slate-500">Kuantitas Dasar Keluaran</p>
                        <p class="mt-0.5 font-semibold tabular-nums text-slate-900" data-testid="bom-detail-base-qty">
                            {{ formatStockQuantity(bom.base_output_quantity, bom.product_unit?.code || '') }}
                        </p>
                    </div>
                    <div>
                        <p class="text-xs text-slate-500">Dibuat Oleh</p>
                        <p class="mt-0.5 font-medium text-slate-800">{{ bom.created_by_user?.name || '-' }}</p>
                    </div>
                    <div>
                        <p class="text-xs text-slate-500">Diaktifkan / Dihentikan</p>
                        <p class="mt-0.5 text-xs text-slate-700">
                            <span v-if="bom.activated_by_user">Aktif: {{ bom.activated_by_user.name }}</span>
                            <span v-if="bom.retired_by_user" class="block">Pensiun: {{ bom.retired_by_user.name }}</span>
                            <span v-if="!bom.activated_by_user && !bom.retired_by_user">-</span>
                        </p>
                    </div>
                    <div v-if="bom.note" class="sm:col-span-3">
                        <p class="text-xs text-slate-500">Catatan</p>
                        <p class="mt-0.5 text-slate-700">{{ bom.note }}</p>
                    </div>
                </div>

                <!-- Activate confirmation panel -->
                <div v-if="activatePanelOpen" class="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-sm" data-testid="bom-activate-panel">
                    <h3 class="font-semibold text-emerald-900" data-testid="bom-activate-panel-title">Konfirmasi Aktivasi {{ bomRevisionLabel }}</h3>
                    <p v-if="activeLookupState === 'loading'" class="mt-1 text-xs text-emerald-800">
                        Memeriksa BOM aktif produk saat ini...
                    </p>
                    <div v-else-if="activeLookupState === 'error'" class="mt-2 space-y-2 text-xs text-rose-700">
                        <p>{{ activeLookupError }}</p>
                        <button type="button" class="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300" @click="openActivateConfirmation">
                            <RefreshCw class="size-3.5" /> Cek Ulang
                        </button>
                    </div>
                    <div v-else class="mt-1 space-y-3 text-xs text-emerald-900">
                        <p v-if="activeBomToReplace" data-testid="bom-activate-replace-info">
                            BOM aktif saat ini adalah <strong>{{ formatBomRevisionLabel(activeBomToReplace.revision) }} (ID #{{ activeBomToReplace.id }})</strong> dan akan otomatis dipensiunkan dalam transaksi yang sama.
                        </p>
                        <p v-else data-testid="bom-activate-no-active-info">
                            Saat ini tidak ada BOM aktif untuk produk ini. {{ bomRevisionLabel }} akan menjadi BOM aktif.
                        </p>
                        <div class="flex flex-wrap gap-2">
                            <button
                                type="button"
                                class="rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                                :disabled="actionSubmitting"
                                data-testid="bom-confirm-activate-btn"
                                @click="confirmActivate"
                            >
                                {{ actionSubmitting ? 'Memproses...' : confirmActivateLabel }}
                            </button>
                            <button
                                type="button"
                                class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                :disabled="actionSubmitting"
                                @click="activatePanelOpen = false"
                            >
                                Batal
                            </button>
                        </div>
                    </div>
                </div>

                <!-- Retire confirmation panel -->
                <div v-if="retirePanelOpen" class="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-sm" data-testid="bom-retire-panel">
                    <h3 class="font-semibold text-amber-900" data-testid="bom-retire-panel-title">Konfirmasi Penghentian {{ bomRevisionLabel }}</h3>
                    <p class="mt-1 text-xs text-amber-800">
                        {{ bomRevisionLabel }} yang sedang aktif akan diubah menjadi Pensiun (tidak dapat diaktifkan kembali). Produk sementara tidak memiliki BOM aktif sampai resep baru diaktifkan.
                    </p>
                    <div class="mt-3 flex flex-wrap gap-2">
                        <button
                            type="button"
                            class="rounded-lg bg-amber-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50"
                            :disabled="actionSubmitting"
                            data-testid="bom-confirm-retire-btn"
                            @click="confirmRetire"
                        >
                            {{ actionSubmitting ? 'Memproses...' : confirmRetireLabel }}
                        </button>
                        <button
                            type="button"
                            class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            :disabled="actionSubmitting"
                            @click="retirePanelOpen = false"
                        >
                            Batal
                        </button>
                    </div>
                </div>

                <!-- Component lines table -->
                <div>
                    <h3 class="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-600">Daftar Bahan</h3>
                    <div class="overflow-x-auto rounded-xl border border-slate-200">
                        <table class="min-w-full divide-y divide-slate-200 text-sm">
                            <thead class="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-600">
                                <tr>
                                    <th class="px-4 py-2.5">Kode & Nama Bahan</th>
                                    <th class="px-4 py-2.5 text-right">Kuantitas</th>
                                    <th class="px-4 py-2.5">Satuan Historis</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-100 bg-white">
                                <tr v-for="(line, idx) in bom.lines || []" :key="line.id">
                                    <td class="px-4 py-2.5">
                                        <div class="font-medium text-slate-900">{{ line.component_stock_item?.item?.code || `#${line.component_stock_item_id}` }}</div>
                                        <div class="text-xs text-slate-500">
                                            {{ line.component_stock_item?.item?.name || '-' }}
                                            <span v-if="line.component_stock_item?.item?.deleted_at" class="ml-1 rounded bg-rose-50 px-1.5 py-0.5 text-[11px] text-rose-700">Dihapus</span>
                                        </div>
                                    </td>
                                    <td class="px-4 py-2.5 text-right font-medium tabular-nums text-slate-900" :data-testid="`bom-detail-line-qty-${idx}`">{{ formatStockQuantity(line.quantity) }}</td>
                                    <td class="px-4 py-2.5 text-slate-700" :data-testid="`bom-detail-line-unit-${idx}`">{{ line.unit?.code || '-' }}</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>

                <!-- Revision history -->
                <div>
                    <h3 class="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-600">Histori BOM Produk Ini</h3>
                    <p v-if="revisionsLoading" class="text-xs text-slate-500">Memuat histori BOM...</p>
                    <div v-else class="flex flex-wrap gap-2">
                        <button
                            v-for="rev in revisions"
                            :key="rev.id"
                            type="button"
                            class="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition"
                            :class="Number(rev.id) === Number(bom.id) ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'"
                            :data-testid="`bom-history-chip-${rev.id}`"
                            @click="emit('reload', rev.id)"
                        >
                            <span>{{ formatBomRevisionLabel(rev.revision) }}</span>
                            <span :class="['rounded-full border px-1.5 py-0.5 text-[10px]', getBomStatusMeta(rev.status).badgeClass]">
                                {{ getBomStatusMeta(rev.status).label }}
                            </span>
                        </button>
                    </div>
                </div>
            </div>

            <!-- Footer actions -->
            <div class="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
                <div class="flex flex-wrap gap-2">
                    <button
                        v-if="canEditThis"
                        type="button"
                        class="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        data-testid="bom-edit-btn"
                        @click="emit('edit', bom)"
                    >
                        <Pencil class="size-3.5" /> Ubah Draft
                    </button>
                    <button
                        v-if="canActivateThis"
                        type="button"
                        class="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-800"
                        data-testid="bom-open-activate-btn"
                        @click="openActivateConfirmation"
                    >
                        <CheckCircle2 class="size-3.5" /> {{ activateActionLabel }}
                    </button>
                    <button
                        v-if="canRetireThis"
                        type="button"
                        class="inline-flex items-center gap-1.5 rounded-xl bg-amber-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-amber-800"
                        data-testid="bom-open-retire-btn"
                        @click="retirePanelOpen = true; activatePanelOpen = false"
                    >
                        <Archive class="size-3.5" /> {{ retireActionLabel }}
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
