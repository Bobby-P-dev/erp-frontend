<script setup>
import { ref, computed, watch } from 'vue'
import { useRoute, useRouter, RouterLink } from 'vue-router'
import {
    ArrowLeft,
    Boxes,
    MapPin,
    FileCheck2,
    RotateCcw,
    Loader2,
    AlertTriangle,
    RefreshCw,
    Lock,
    CheckCircle2,
    Clock,
    Pencil,
    ClipboardCheck,
    ShieldCheck,
    FileText,
} from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
import AssignCustomsDocumentModal from '../../components/inventory/AssignCustomsDocumentModal.vue'
import SetQcRequirementModal from '../../components/inventory/SetQcRequirementModal.vue'
import PoGoodsReceiptQcTransferPanel from '../../components/inventory/PoGoodsReceiptQcTransferPanel.vue'
import PoGoodsReceiptQcInspectionPanel from '../../components/inventory/PoGoodsReceiptQcInspectionPanel.vue'
import PoGoodsReceiptQcPutawayPanel from '../../components/inventory/PoGoodsReceiptQcPutawayPanel.vue'
import PoGoodsReceiptStockReleasePanel from '../../components/inventory/PoGoodsReceiptStockReleasePanel.vue'
import PoGoodsReceiptQcHistorySection from '../../components/inventory/PoGoodsReceiptQcHistorySection.vue'
import PoGoodsReceiptReversalModal from '../../components/inventory/PoGoodsReceiptReversalModal.vue'
import { useAuthStore } from '../../stores/auth.js'
import { formatDate, formatDateTime } from '../../composables/useFormatter.js'
import {
    canReadPoGoodsReceipt,
    canAssignCustomsDocument,
    canReleasePoGoodsReceiptStock,
    canReversePoGoodsReceipt,
    canReadQcQueue,
    canStageQc,
    canInspectQc,
    canVerifyQcRequirement,
    canReverseQcTransfer,
    canReverseQcResult,
    getPoGoodsReceiptDetail,
} from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { formatDestinationLabel } from '../../utils/purchaseOrderDestination.js'
import {
    getPostingStatusMeta,
    getCustomsStatusMeta,
    getQcRequirementMeta,
    getQcRequirementStatus,
    getQcStageMeta,
    getDetailStageAllocationQuantity,
    summarizePoGoodsReceipt,
    summarizePoGoodsReceiptQc,
    extractCustomsModalDetailFromReceipt,
    extractDetailFromReceipt,
    hasPositiveScaled,
    formatDetailQuantity,
    reconcileReceiptPendingReversals,
} from '../../utils/poGoodsReceipt.js'
import {
    canReadPurchaseOrderDetail,
    resolvePoGrBackTarget,
} from '../../utils/poGoodsReceiptNavigation.js'
import { showToast } from '../../utils/swal.js'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const companyId = computed(() => Number(route.params.companyId || 0))
const receiptId = computed(() => Number(route.params.receiptId || 0))

const canRead = computed(() => canReadPoGoodsReceipt(authStore))
const canAssignBc = computed(() => canAssignCustomsDocument(authStore))
const canRelease = computed(() => canReleasePoGoodsReceiptStock(authStore))
const canReverse = computed(() => canReversePoGoodsReceipt(authStore))
const canViewQcQueue = computed(() => canReadQcQueue(authStore))
const canViewPo = computed(() => canReadPurchaseOrderDetail(authStore))
const backTarget = computed(() =>
    resolvePoGrBackTarget({
        routeQuery: route.query,
        receipt: receipt.value,
        authStore,
        fallbackCompanyId: companyId.value,
    })
)
function goBack() {
    router.push(backTarget.value)
}
const canStage = computed(() => canStageQc(authStore))
const canInspect = computed(() => canInspectQc(authStore))
const canVerifyQc = computed(() => canVerifyQcRequirement(authStore))
const canRevQcTransfer = computed(() => canReverseQcTransfer(authStore))
const canRevQcResult = computed(() => canReverseQcResult(authStore))

const loading = ref(false)
const loadError = ref('')
const receipt = ref(null)

// Modals
const bcModalOpen = ref(false)
const bcTargetDetail = ref(null)

const qcReqModalOpen = ref(false)
const qcReqTargetDetail = ref(null)

const reversalModalOpen = ref(false)
const reversalMode = ref('release') // 'putaway' | 'release' | 'qc_result' | 'qc_transfer' | 'receipt'
const reversalTargetId = ref(null)
const reversalTargetLabel = ref('')

const receiptRecovery = ref(null)
const releaseRecoveries = ref({})
const qcResultRecoveries = ref({})
const qcTransferRecoveries = ref({})

let detailRequestToken = 0

const activeReversalRecovery = computed(() => {
    const id = Number(reversalTargetId.value || 0)
    if (!id) return null
    if (reversalMode.value === 'receipt') return receiptRecovery.value
    if (reversalMode.value === 'qc_result') return qcResultRecoveries.value[id] || null
    if (reversalMode.value === 'qc_transfer') return qcTransferRecoveries.value[id] || null
    return releaseRecoveries.value[id] || null
})

function resetReversalRecoveries() {
    receiptRecovery.value = null
    releaseRecoveries.value = {}
    qcResultRecoveries.value = {}
    qcTransferRecoveries.value = {}
}

function getReversalKindForMode(mode) {
    if (mode === 'receipt') return 'reverse_gr'
    if (mode === 'qc_result') return 'reverse_qc_result'
    if (mode === 'qc_transfer') return 'reverse_qc_transfer'
    return 'reverse_release'
}

function syncReversalRecoveries() {
    if (!receipt.value) {
        resetReversalRecoveries()
        return
    }
    const result = reconcileReceiptPendingReversals(receipt.value, {
        userId: authStore.user?.id,
        companyId: companyId.value,
        permissions: {
            canReverseReceipt: canReverse.value,
            canReverseRelease: canReverse.value,
            canReverseQcResult: canRevQcResult.value,
            canReverseQcTransfer: canRevQcTransfer.value,
        },
    })
    receiptRecovery.value = result.receiptRecovery
    releaseRecoveries.value = result.releaseRecoveries
    qcResultRecoveries.value = result.qcResultRecoveries
    qcTransferRecoveries.value = result.qcTransferRecoveries

    if (reversalModalOpen.value && reversalTargetId.value) {
        const openKey = `${getReversalKindForMode(reversalMode.value)}:${Number(reversalTargetId.value)}`
        if (result.confirmedKeys.includes(openKey)) {
            reversalModalOpen.value = false
            showToast.success('Reversal Terkonfirmasi', 'Server telah mengonfirmasi reversal Anda dengan UUID yang sama.')
        }
    }
}

const postingMeta = computed(() => getPostingStatusMeta(receipt.value?.posting_status))
const receiptStats = computed(() => ({
    ...summarizePoGoodsReceipt(receipt.value),
    ...summarizePoGoodsReceiptQc(receipt.value),
}))

function toneBadgeClass(tone) {
    if (tone === 'emerald') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
    if (tone === 'blue') return 'border-blue-200 bg-blue-50 text-[#014BAA]'
    if (tone === 'amber') return 'border-amber-200 bg-amber-50 text-amber-800'
    if (tone === 'rose') return 'border-rose-200 bg-rose-50 text-rose-700'
    return 'border-slate-200 bg-slate-100 text-slate-700'
}

async function fetchDetail() {
    const token = ++detailRequestToken
    const reqCompanyId = companyId.value
    const reqReceiptId = receiptId.value
    const reqUserId = authStore.user?.id
    loadError.value = ''
    if (!canRead.value || !reqCompanyId || !reqReceiptId) return

    loading.value = true
    try {
        const data = await getPoGoodsReceiptDetail(reqCompanyId, reqReceiptId)
        if (
            token !== detailRequestToken
            || reqCompanyId !== companyId.value
            || reqReceiptId !== receiptId.value
            || reqUserId !== authStore.user?.id
        ) {
            return
        }
        receipt.value = data
        syncReversalRecoveries()
        if (bcModalOpen.value && bcTargetDetail.value) {
            refreshBcModalTargetFromReceipt()
        }
        if (qcReqModalOpen.value && qcReqTargetDetail.value) {
            const refreshed = extractDetailFromReceipt(receipt.value, qcReqTargetDetail.value.id)
            if (refreshed) qcReqTargetDetail.value = refreshed
        }
    } catch (error) {
        if (
            token !== detailRequestToken
            || reqCompanyId !== companyId.value
            || reqReceiptId !== receiptId.value
            || reqUserId !== authStore.user?.id
        ) {
            return
        }
        loadError.value = extractApiError(error, 'Gagal memuat detail Goods Receipt PO.').message
    } finally {
        if (token === detailRequestToken) {
            loading.value = false
        }
    }
}

function buildBcModalDetail(item, detail) {
    const normalized = extractCustomsModalDetailFromReceipt(receipt.value, detail?.id)
    if (normalized) return normalized
    return {
        ...detail,
        goods_receipt_id: receipt.value?.id,
        grn_number: receipt.value?.grn_number,
        supplier_customs_document_number: receipt.value?.supplier_customs_document_number,
        item_description: item.item_description,
        unit_code: item.unit?.code || '',
        unit_name: item.unit?.name || '',
        can_edit_customs: receipt.value?.status === 'completed' && !hasPositiveScaled(detail.quantity_released),
    }
}

function refreshBcModalTargetFromReceipt() {
    if (!bcTargetDetail.value || !receipt.value) return
    for (const item of receipt.value.items || []) {
        const found = (item.details || []).find((d) => Number(d.id) === Number(bcTargetDetail.value.id))
        if (found) {
            bcTargetDetail.value = buildBcModalDetail(item, found)
            return
        }
    }
}

function openBcModal(item, detail) {
    bcTargetDetail.value = buildBcModalDetail(item, detail)
    bcModalOpen.value = true
}

function openQcRequirementModal(item, detail) {
    const extracted = extractDetailFromReceipt(receipt.value, detail?.id)
    qcReqTargetDetail.value = extracted || {
        ...detail,
        goods_receipt_id: receipt.value?.id,
        grn_number: receipt.value?.grn_number,
        item_description: item.item_description,
        unit_code: item.unit?.code || '',
        unit_name: item.unit?.name || '',
    }
    qcReqModalOpen.value = true
}

function openReleaseReversal(release) {
    const isPutaway = release?.release_type === 'qc_putaway' || Boolean(release?.is_qc_putaway)
    reversalMode.value = isPutaway ? 'putaway' : 'release'
    reversalTargetId.value = release.id
    reversalTargetLabel.value = isPutaway
        ? `Putaway QC #${release.id} (${receipt.value?.grn_number || ''})`
        : `Pelepasan #${release.id} (${receipt.value?.grn_number || ''})`
    reversalModalOpen.value = true
}

function openQcResultReversal(qcResult) {
    reversalMode.value = 'qc_result'
    reversalTargetId.value = qcResult.id
    reversalTargetLabel.value = `Hasil QC #${qcResult.id} (Pengajuan #${qcResult.goods_receipt_qc_transfer_id})`
    reversalModalOpen.value = true
}

function openQcTransferReversal(qcTransfer) {
    reversalMode.value = 'qc_transfer'
    reversalTargetId.value = qcTransfer.id
    reversalTargetLabel.value = `Pengajuan QC #${qcTransfer.id} (${receipt.value?.grn_number || ''})`
    reversalModalOpen.value = true
}

function openReceiptReversal() {
    if (!receipt.value) return
    reversalMode.value = 'receipt'
    reversalTargetId.value = receipt.value.id
    reversalTargetLabel.value = receipt.value.grn_number || `GR #${receipt.value.id}`
    reversalModalOpen.value = true
}

watch(
    () => [companyId.value, receiptId.value, authStore.user?.id],
    () => {
        receipt.value = null
        resetReversalRecoveries()
        bcModalOpen.value = false
        bcTargetDetail.value = null
        qcReqModalOpen.value = false
        qcReqTargetDetail.value = null
        reversalModalOpen.value = false
        fetchDetail()
    },
    { immediate: true }
)

watch(
    () => reversalModalOpen.value,
    (isOpen) => {
        if (!isOpen && receipt.value) {
            syncReversalRecoveries()
        }
    }
)

watch(
    () => [canReverse.value, canRevQcResult.value, canRevQcTransfer.value],
    () => {
        if (receipt.value) {
            syncReversalRecoveries()
        }
    }
)
</script>

<template>
    <div class="space-y-6">
        <BaseBreadcrumb />

        <div v-if="!canRead" class="rounded-2xl border border-rose-200 bg-rose-50 p-8 text-center space-y-2">
            <Lock class="mx-auto size-8 text-rose-600" />
            <h1 class="text-base font-extrabold text-rose-900">Akses Detail Goods Receipt PO Ditolak</h1>
            <p class="text-sm text-rose-700">Anda tidak memiliki izin baca Goods Receipt PO pada perusahaan ini.</p>
        </div>

        <template v-else>
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex flex-wrap items-center gap-3">
                    <button
                        type="button"
                        class="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-[#014BAA] cursor-pointer"
                        @click="goBack"
                    >
                        <ArrowLeft class="size-4" />
                        <span>Kembali</span>
                    </button>
                    <RouterLink
                        v-if="canViewPo && receipt?.purchase_order_id"
                        :to="{ name: 'user.purchasing.orders.detail', params: { id: receipt.purchase_order_id }, query: { tab: 'delivery' } }"
                        class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:text-[#014BAA] hover:border-blue-200 hover:bg-blue-50 transition-colors"
                    >
                        <FileText class="size-3.5" aria-hidden="true" />
                        <span>Lihat PO</span>
                    </RouterLink>
                    <RouterLink
                        v-if="canViewQcQueue"
                        :to="{ name: 'user.inventory.qc.queue' }"
                        class="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-bold text-[#014BAA] hover:bg-blue-100"
                    >
                        <ClipboardCheck class="size-3.5" />
                        <span>Antrean QC</span>
                    </RouterLink>
                </div>

                <BaseButton variant="secondary" size="sm" :disabled="loading" @click="fetchDetail">
                    <RefreshCw class="size-4" :class="{ 'animate-spin': loading }" />
                    <span>Muat Ulang</span>
                </BaseButton>
            </div>

            <div v-if="loading && !receipt" role="status" class="flex items-center justify-center gap-2.5 rounded-2xl border border-slate-200 bg-white p-12 text-sm text-slate-500">
                <Loader2 class="size-5 animate-spin text-[#014BAA]" />
                <span>Memuat detail Goods Receipt PO…</span>
            </div>

            <div v-else-if="loadError" role="alert" class="rounded-2xl border border-rose-200 bg-rose-50 p-6 space-y-3 text-sm text-rose-800">
                <div class="flex items-center gap-2 font-bold">
                    <AlertTriangle class="size-4 text-rose-600" />
                    <span>Gagal memuat detail Goods Receipt PO</span>
                </div>
                <p>{{ loadError }}</p>
            </div>

            <template v-else-if="receipt">
                <!-- Header Card -->
                <section class="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs space-y-4">
                    <div class="flex flex-wrap items-start justify-between gap-4">
                        <div class="flex items-start gap-3">
                            <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#014BAA] border border-blue-100">
                                <Boxes class="size-5" />
                            </span>
                            <div>
                                <div class="flex flex-wrap items-center gap-2">
                                    <h1 class="font-mono text-xl font-extrabold text-slate-900">{{ receipt.grn_number }}</h1>
                                    <span
                                        class="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold"
                                        :class="receipt.status === 'cancelled' ? toneBadgeClass('rose') : toneBadgeClass('emerald')"
                                    >
                                        {{ receipt.status === 'cancelled' ? 'Dibatalkan (Reversed)' : 'Selesai' }}
                                    </span>
                                    <span
                                        class="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold"
                                        :class="toneBadgeClass(postingMeta.tone)"
                                    >
                                        {{ postingMeta.label }}
                                    </span>
                                </div>
                                <p class="mt-1 text-xs text-slate-500">
                                    PO
                                    <RouterLink
                                        v-if="canViewPo && receipt.purchase_order_id"
                                        :to="{ name: 'user.purchasing.orders.detail', params: { id: receipt.purchase_order_id }, query: { tab: 'delivery' } }"
                                        class="font-mono font-bold text-[#014BAA] hover:underline"
                                    >
                                        {{ receipt.po_number || `#${receipt.purchase_order_id}` }}
                                    </RouterLink>
                                    <span v-else class="font-mono font-semibold text-slate-800">
                                        {{ receipt.po_number || `#${receipt.purchase_order_id}` }}
                                    </span>
                                    · Kiriman <span class="font-mono font-semibold text-slate-800">{{ receipt.shipment_number || `#${receipt.purchase_order_shipment_id}` }}</span>
                                    · Tanggal terima {{ formatDate(receipt.receipt_date) }}
                                </p>
                            </div>
                        </div>

                        <div class="flex flex-wrap items-center gap-2">
                            <button
                                v-if="canReverse && receiptRecovery"
                                type="button"
                                class="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                                @click="openReceiptReversal"
                            >
                                <RefreshCw class="size-4" />
                                <span>Coba Ulang Reversal GR</span>
                            </button>
                            <button
                                v-else-if="canReverse && receipt.status === 'completed'"
                                type="button"
                                class="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                                @click="openReceiptReversal"
                            >
                                <RotateCcw class="size-4" />
                                <span>Balikkan GR PO</span>
                            </button>
                        </div>
                    </div>

                    <dl class="grid grid-cols-1 gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 text-xs sm:grid-cols-3">
                        <div>
                            <dt class="flex items-center gap-1 text-slate-500">
                                <MapPin class="size-3.5 text-[#014BAA]" />
                                <span>Tujuan Penerimaan</span>
                            </dt>
                            <dd class="mt-1 font-semibold text-slate-900">
                                {{ formatDestinationLabel(receipt.receiving_destination) }}
                            </dd>
                        </div>
                        <div>
                            <dt class="flex items-center gap-1 text-slate-500">
                                <FileCheck2 class="size-3.5 text-[#014BAA]" />
                                <span>BC Referensi Header Kiriman Supplier</span>
                            </dt>
                            <dd class="mt-1 font-mono font-semibold text-slate-800">
                                {{ receipt.supplier_customs_document_number || 'Tidak dicantumkan' }}
                            </dd>
                        </div>
                        <div>
                            <dt class="text-slate-500">Referensi Posting Ledger</dt>
                            <dd class="mt-1 font-mono font-semibold text-slate-800">
                                {{ receipt.stock_posting_id ? `Posting #${receipt.stock_posting_id}` : 'Tanpa posting ledger' }}
                            </dd>
                        </div>
                    </dl>

                    <!-- Pending / Unconfirmed GR reversal recovery banner -->
                    <div
                        v-if="canReverse && receiptRecovery"
                        role="alert"
                        class="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 space-y-1.5"
                    >
                        <div class="flex items-start gap-2 font-bold">
                            <AlertTriangle class="size-4 text-amber-700 shrink-0 mt-0.5" />
                            <span>{{ receiptRecovery.message }}</span>
                        </div>
                        <p class="font-mono text-[11px]">
                            UUID Percobaan: {{ receiptRecovery.snapshot.payload.client_request_id }}
                        </p>
                        <p v-if="receiptRecovery.serverUuid" class="font-mono text-[11px] text-rose-800">
                            UUID Server: {{ receiptRecovery.serverUuid }}
                        </p>
                    </div>

                    <!-- Reversal info banner if GR is reversed -->
                    <div
                        v-if="receipt.status === 'cancelled' && receipt.reversed_at"
                        class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900 space-y-1"
                    >
                        <p class="font-bold">
                            GR PO Dibalikkan pada {{ formatDateTime(receipt.reversed_at) }}
                            <template v-if="receipt.reversed_by_user?.name"> oleh {{ receipt.reversed_by_user.name }}</template>
                        </p>
                        <p v-if="receipt.reversal_reason">Alasan: {{ receipt.reversal_reason }}</p>
                        <p v-if="receipt.reversal_stock_posting_id" class="font-mono text-[11px] text-rose-700">
                            Posting Pembalik: #{{ receipt.reversal_stock_posting_id }} (Reversal #{{ receipt.reversal_stock_reversal_id }})
                        </p>
                    </div>

                    <!-- Unposted legacy notice -->
                    <div
                        v-if="receipt.posting_status === 'unposted_legacy'"
                        class="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-900"
                    >
                        Dokumen ini adalah GR PO historis (<strong>unposted_legacy</strong>) yang belum diposting ke ledger Penerimaan. Pengajuan QC dan pelepasan stok tidak tersedia hingga rekonsiliasi eksplisit dijalankan.
                    </div>

                    <!-- Active children warning for GR reversal -->
                    <div
                        v-if="canReverse && receipt.status === 'completed' && (receiptStats.hasActiveRelease || receiptStats.hasActiveQcDocuments)"
                        class="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-xs text-amber-900"
                    >
                        GR ini memiliki dokumen turunan aktif (putaway/pelepasan atau pengajuan/hasil QC). Balikkan berurutan dari hilir (Putaway → Hasil QC → Pengajuan QC) terlebih dahulu sebelum membalikkan GR PO.
                    </div>
                </section>

                <!-- Material & Lot Details Section -->
                <section class="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs space-y-4">
                    <h2 class="text-base font-bold text-slate-900">Rincian Material, Lot, Wajib QC, BC Exim, & Alokasi per Lokasi</h2>

                    <div
                        v-for="item in receipt.items || []"
                        :key="item.id"
                        class="rounded-xl border border-slate-200 overflow-hidden"
                    >
                        <div class="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-4 py-3 border-b border-slate-200">
                            <div>
                                <p class="text-sm font-bold text-slate-900">{{ item.item_description }}</p>
                                <p class="text-xs text-slate-500 tabular-nums">
                                    Fisik diperiksa: <strong class="text-slate-800">{{ formatDetailQuantity(item.quantity_received, item.unit?.code, item.unit?.name) }}</strong>
                                    · Diterima baik: <strong class="text-emerald-700">{{ formatDetailQuantity(item.quantity_accepted, item.unit?.code, item.unit?.name) }}</strong>
                                    · Ditolak bongkar: <strong class="text-rose-700">{{ formatDetailQuantity(item.quantity_rejected, item.unit?.code, item.unit?.name) }}</strong>
                                </p>
                            </div>
                        </div>

                        <div class="divide-y divide-slate-100">
                            <div
                                v-for="detail in item.details || []"
                                :key="detail.id"
                                class="p-4 flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between"
                            >
                                <div class="space-y-2.5 min-w-0 flex-1">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <span class="font-mono text-xs font-bold text-slate-800">
                                            {{ detail.lot_number ? `Lot ${detail.lot_number}` : `Rincian #${detail.id}` }}
                                        </span>
                                        <!-- QC Requirement Status Badge (separated from BC) -->
                                        <span
                                            class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                                            :class="toneBadgeClass(getQcRequirementMeta(detail).tone)"
                                        >
                                            <ClipboardCheck class="size-3" />
                                            QC: {{ getQcRequirementMeta(detail).label }}
                                        </span>
                                        <!-- Exim BC Status Badge (separated from QC) -->
                                        <span
                                            class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                                            :class="toneBadgeClass(getCustomsStatusMeta(detail.customs_status).tone)"
                                        >
                                            <CheckCircle2 v-if="detail.customs_status === 'assigned'" class="size-3" />
                                            <Clock v-else class="size-3" />
                                            {{ detail.customs_document_number ? `BC Exim: ${detail.customs_document_number}` : getCustomsStatusMeta(detail.customs_status).label }}
                                        </span>
                                        <span class="font-mono text-[11px] text-slate-400">v{{ detail.version || 1 }}</span>
                                    </div>

                                    <!-- 5-Stage Quantity Breakdown -->
                                    <dl class="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl border border-slate-100 bg-slate-50/70 p-3 text-xs sm:grid-cols-5">
                                        <div>
                                            <dt class="text-slate-500">Penerimaan</dt>
                                            <dd class="mt-0.5 font-bold text-slate-900 tabular-nums">
                                                {{ formatDetailQuantity(getDetailStageAllocationQuantity(detail, 'receiving_held'), item.unit?.code, item.unit?.name) }}
                                            </dd>
                                        </div>
                                        <div>
                                            <dt class="text-amber-700">Menunggu QC</dt>
                                            <dd class="mt-0.5 font-bold text-amber-800 tabular-nums">
                                                {{ formatDetailQuantity(getDetailStageAllocationQuantity(detail, 'qc_pending'), item.unit?.code, item.unit?.name) }}
                                            </dd>
                                        </div>
                                        <div>
                                            <dt class="text-[#014BAA]">Lulus (Tunggu Putaway)</dt>
                                            <dd class="mt-0.5 font-bold text-[#014BAA] tabular-nums">
                                                {{ formatDetailQuantity(getDetailStageAllocationQuantity(detail, 'qc_passed'), item.unit?.code, item.unit?.name) }}
                                            </dd>
                                        </div>
                                        <div>
                                            <dt class="text-rose-700">Karantina</dt>
                                            <dd class="mt-0.5 font-bold text-rose-700 tabular-nums">
                                                {{ formatDetailQuantity(getDetailStageAllocationQuantity(detail, 'quarantine_held'), item.unit?.code, item.unit?.name) }}
                                            </dd>
                                        </div>
                                        <div>
                                            <dt class="text-emerald-700">Sudah Dilepas</dt>
                                            <dd class="mt-0.5 font-bold text-emerald-700 tabular-nums">
                                                {{ formatDetailQuantity(detail.quantity_released, item.unit?.code, item.unit?.name) }}
                                            </dd>
                                        </div>
                                    </dl>

                                    <!-- Per-Location Allocations Chips -->
                                    <div v-if="Array.isArray(detail.stock_allocations) && detail.stock_allocations.length" class="flex flex-wrap items-center gap-1.5">
                                        <span class="text-[11px] font-medium text-slate-500">Alokasi per lokasi:</span>
                                        <span
                                            v-for="alloc in detail.stock_allocations"
                                            :key="alloc.id"
                                            class="inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-medium tabular-nums"
                                            :class="toneBadgeClass(getQcStageMeta(alloc.stage).tone)"
                                        >
                                            <span class="font-mono font-bold">{{ alloc.location_code || `#${alloc.warehouse_location_id}` }}</span>
                                            <span>· {{ getQcStageMeta(alloc.stage).shortLabel }}: {{ formatDetailQuantity(alloc.quantity, item.unit?.code, item.unit?.name) }}</span>
                                        </span>
                                    </div>

                                    <p v-if="detail.rejection_reason" class="text-xs text-rose-700">
                                        Alasan penolakan saat bongkar: {{ detail.rejection_reason }}
                                    </p>
                                    <p v-if="detail.qc_requirement_note" class="text-[11px] text-slate-500">
                                        Catatan penetapan QC: {{ detail.qc_requirement_note }}
                                    </p>
                                </div>

                                <!-- Per-Detail Actions: Exim BC + QC Requirement Verification -->
                                <div class="flex flex-wrap items-center gap-2 shrink-0">
                                    <BaseButton
                                        v-if="canVerifyQc && receipt.status === 'completed' && detail.is_stock_tracked && hasPositiveScaled(detail.quantity_accepted)"
                                        :variant="getQcRequirementStatus(detail) === 'unverified' ? 'primary' : 'secondary'"
                                        size="sm"
                                        @click="openQcRequirementModal(item, detail)"
                                    >
                                        <ShieldCheck class="size-3.5" />
                                        <span>{{ getQcRequirementStatus(detail) === 'unverified' ? 'Verifikasi Wajib QC' : 'Ubah Wajib QC' }}</span>
                                    </BaseButton>

                                    <template v-if="canAssignBc && receipt.status === 'completed' && hasPositiveScaled(detail.quantity_accepted)">
                                        <BaseButton
                                            v-if="!hasPositiveScaled(detail.quantity_released)"
                                            :variant="detail.customs_status === 'assigned' ? 'secondary' : 'primary'"
                                            size="sm"
                                            @click="openBcModal(item, detail)"
                                        >
                                            <Pencil class="size-3.5" />
                                            <span>{{ detail.customs_status === 'assigned' ? 'Koreksi BC' : 'Tetapkan BC' }}</span>
                                        </BaseButton>
                                        <span
                                            v-else
                                            class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-500"
                                        >
                                            <Lock class="size-3.5" />
                                            BC terkunci (sudah dilepas)
                                        </span>
                                    </template>
                                </div>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- Operational Panels (Role-Gated) -->
                <PoGoodsReceiptQcTransferPanel
                    v-if="canStage"
                    :company-id="companyId"
                    :receipt="receipt"
                    @staged="fetchDetail"
                    @reload-detail="fetchDetail"
                />

                <PoGoodsReceiptQcInspectionPanel
                    v-if="canInspect"
                    :company-id="companyId"
                    :receipt="receipt"
                    @inspected="fetchDetail"
                    @reload-detail="fetchDetail"
                />

                <PoGoodsReceiptQcPutawayPanel
                    v-if="canRelease"
                    :company-id="companyId"
                    :receipt="receipt"
                    @putaway-posted="fetchDetail"
                    @reload-detail="fetchDetail"
                />

                <!-- Sprint 4 Non-QC Direct Release Panel (preserved for qc_required === false) -->
                <PoGoodsReceiptStockReleasePanel
                    v-if="canRelease"
                    :company-id="companyId"
                    :receipt="receipt"
                    @released="fetchDetail"
                    @reload-detail="fetchDetail"
                />

                <!-- Unified History & Reversal Order Section -->
                <PoGoodsReceiptQcHistorySection
                    :receipt="receipt"
                    :can-reverse-release="canReverse"
                    :can-reverse-qc-result="canRevQcResult"
                    :can-reverse-qc-transfer="canRevQcTransfer"
                    :release-recoveries="releaseRecoveries"
                    :qc-result-recoveries="qcResultRecoveries"
                    :qc-transfer-recoveries="qcTransferRecoveries"
                    @reverse-release="openReleaseReversal"
                    @reverse-qc-result="openQcResultReversal"
                    @reverse-qc-transfer="openQcTransferReversal"
                />
            </template>

            <AssignCustomsDocumentModal
                v-model:open="bcModalOpen"
                :company-id="companyId"
                :detail="bcTargetDetail"
                @saved="fetchDetail"
                @conflict-reload="fetchDetail"
            />

            <SetQcRequirementModal
                v-model:open="qcReqModalOpen"
                :company-id="companyId"
                :detail="qcReqTargetDetail"
                @saved="fetchDetail"
                @conflict-reload="fetchDetail"
            />

            <PoGoodsReceiptReversalModal
                v-model:open="reversalModalOpen"
                :mode="reversalMode"
                :company-id="companyId"
                :target-id="reversalTargetId"
                :target-label="reversalTargetLabel"
                :recovery-info="activeReversalRecovery"
                @reversed="fetchDetail"
                @reload-detail="fetchDetail"
            />
        </template>
    </div>
</template>
