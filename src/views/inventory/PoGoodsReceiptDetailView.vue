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
    ArrowRightLeft,
} from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
import AssignCustomsDocumentModal from '../../components/inventory/AssignCustomsDocumentModal.vue'
import PoGoodsReceiptStockReleasePanel from '../../components/inventory/PoGoodsReceiptStockReleasePanel.vue'
import PoGoodsReceiptReversalModal from '../../components/inventory/PoGoodsReceiptReversalModal.vue'
import { useAuthStore } from '../../stores/auth.js'
import { formatDate, formatDateTime } from '../../composables/useFormatter.js'
import {
    canReadPoGoodsReceipt,
    canAssignCustomsDocument,
    canReleasePoGoodsReceiptStock,
    canReversePoGoodsReceipt,
    getPoGoodsReceiptDetail,
} from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { formatDestinationLabel } from '../../utils/purchaseOrderDestination.js'
import {
    getPostingStatusMeta,
    getCustomsStatusMeta,
    summarizePoGoodsReceipt,
    extractCustomsModalDetailFromReceipt,
    hasPositiveScaled,
    formatDetailQuantity,
} from '../../utils/poGoodsReceipt.js'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const companyId = computed(() => Number(route.params.companyId || 0))
const receiptId = computed(() => Number(route.params.receiptId || 0))

const canRead = computed(() => canReadPoGoodsReceipt(authStore))
const canAssignBc = computed(() => canAssignCustomsDocument(authStore))
const canRelease = computed(() => canReleasePoGoodsReceiptStock(authStore))
const canReverse = computed(() => canReversePoGoodsReceipt(authStore))

const loading = ref(false)
const loadError = ref('')
const receipt = ref(null)

// Modals
const bcModalOpen = ref(false)
const bcTargetDetail = ref(null)

const reversalModalOpen = ref(false)
const reversalMode = ref('release') // 'release' | 'receipt'
const reversalTargetId = ref(null)
const reversalTargetLabel = ref('')

let detailRequestToken = 0

const postingMeta = computed(() => getPostingStatusMeta(receipt.value?.posting_status))
const receiptStats = computed(() => summarizePoGoodsReceipt(receipt.value))
const stockReleases = computed(() => (Array.isArray(receipt.value?.stock_releases) ? receipt.value.stock_releases : []))

function toneBadgeClass(tone) {
    if (tone === 'emerald') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
    if (tone === 'amber') return 'border-amber-200 bg-amber-50 text-amber-800'
    if (tone === 'rose') return 'border-rose-200 bg-rose-50 text-rose-700'
    return 'border-slate-200 bg-slate-100 text-slate-700'
}

async function fetchDetail() {
    const token = ++detailRequestToken
    loadError.value = ''
    if (!canRead.value || !companyId.value || !receiptId.value) return

    loading.value = true
    try {
        const data = await getPoGoodsReceiptDetail(companyId.value, receiptId.value)
        if (token !== detailRequestToken) return
        receipt.value = data
        if (bcModalOpen.value && bcTargetDetail.value) {
            refreshBcModalTargetFromReceipt()
        }
    } catch (error) {
        if (token !== detailRequestToken) return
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

function openReleaseReversal(release) {
    reversalMode.value = 'release'
    reversalTargetId.value = release.id
    reversalTargetLabel.value = `Pelepasan #${release.id} (${receipt.value?.grn_number || ''})`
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
        bcModalOpen.value = false
        bcTargetDetail.value = null
        reversalModalOpen.value = false
        fetchDetail()
    },
    { immediate: true }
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
                <button
                    type="button"
                    class="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-[#014BAA] cursor-pointer"
                    @click="receipt?.purchase_order_id ? router.push({ name: 'user.purchasing.orders.detail', params: { id: receipt.purchase_order_id }, query: { tab: 'delivery' } }) : router.back()"
                >
                    <ArrowLeft class="size-4" />
                    <span>Kembali</span>
                </button>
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
                                        v-if="receipt.purchase_order_id"
                                        :to="{ name: 'user.purchasing.orders.detail', params: { id: receipt.purchase_order_id }, query: { tab: 'delivery' } }"
                                        class="font-mono font-bold text-[#014BAA] hover:underline"
                                    >
                                        {{ receipt.po_number || `#${receipt.purchase_order_id}` }}
                                    </RouterLink>
                                    · Kiriman <span class="font-mono font-semibold text-slate-800">{{ receipt.shipment_number || `#${receipt.purchase_order_shipment_id}` }}</span>
                                    · Tanggal terima {{ formatDate(receipt.receipt_date) }}
                                </p>
                            </div>
                        </div>

                        <div class="flex flex-wrap items-center gap-2">
                            <button
                                v-if="canReverse && receipt.status === 'completed'"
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
                        Dokumen ini adalah GR PO historis (<strong>unposted_legacy</strong>) yang belum diposting ke ledger Penerimaan. Pelepasan stok ke Bahan Baku tidak tersedia hingga rekonsiliasi eksplisit dijalankan.
                    </div>

                    <!-- Active release warning for GR reversal -->
                    <div
                        v-if="canReverse && receipt.status === 'completed' && receiptStats.hasActiveRelease"
                        class="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-xs text-amber-900"
                    >
                        GR ini memiliki pelepasan stok aktif. Balikkan seluruh pelepasan stok terkait di bawah terlebih dahulu sebelum membalikkan GR PO.
                    </div>
                </section>

                <!-- Material & Lot Details Section -->
                <section class="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs space-y-4">
                    <h2 class="text-base font-bold text-slate-900">Rincian Material, Lot, BC Exim, & Status Tertahan</h2>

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
                                    · Ditolak: <strong class="text-rose-700">{{ formatDetailQuantity(item.quantity_rejected, item.unit?.code, item.unit?.name) }}</strong>
                                </p>
                            </div>
                        </div>

                        <div class="divide-y divide-slate-100">
                            <div
                                v-for="detail in item.details || []"
                                :key="detail.id"
                                class="p-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between"
                            >
                                <div class="space-y-1.5 min-w-0">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <span class="font-mono text-xs font-bold text-slate-800">
                                            {{ detail.lot_number ? `Lot ${detail.lot_number}` : `Rincian #${detail.id}` }}
                                        </span>
                                        <span
                                            class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                                            :class="toneBadgeClass(getCustomsStatusMeta(detail.customs_status).tone)"
                                        >
                                            <CheckCircle2 v-if="detail.customs_status === 'assigned'" class="size-3" />
                                            <Clock v-else class="size-3" />
                                            {{ detail.customs_document_number ? `BC Exim: ${detail.customs_document_number}` : getCustomsStatusMeta(detail.customs_status).label }}
                                        </span>
                                        <span class="font-mono text-[11px] text-slate-400">v{{ detail.version || 1 }}</span>
                                        <span
                                            v-if="!detail.is_stock_tracked"
                                            class="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600"
                                        >
                                            Non-Stok
                                        </span>
                                    </div>

                                    <dl class="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-5">
                                        <div>
                                            <dt class="text-slate-500">Fisik</dt>
                                            <dd class="font-semibold text-slate-900 tabular-nums">{{ formatDetailQuantity(detail.quantity_received, item.unit?.code, item.unit?.name) }}</dd>
                                        </div>
                                        <div>
                                            <dt class="text-slate-500">Diterima baik</dt>
                                            <dd class="font-semibold text-emerald-700 tabular-nums">{{ formatDetailQuantity(detail.quantity_accepted, item.unit?.code, item.unit?.name) }}</dd>
                                        </div>
                                        <div>
                                            <dt class="text-slate-500">Ditolak</dt>
                                            <dd class="font-semibold text-rose-700 tabular-nums">{{ formatDetailQuantity(detail.quantity_rejected, item.unit?.code, item.unit?.name) }}</dd>
                                        </div>
                                        <div>
                                            <dt class="text-slate-500">Tertahan</dt>
                                            <dd class="font-bold text-[#014BAA] tabular-nums">{{ formatDetailQuantity(detail.quantity_held, item.unit?.code, item.unit?.name) }}</dd>
                                        </div>
                                        <div>
                                            <dt class="text-slate-500">Sudah dilepas</dt>
                                            <dd class="font-bold text-emerald-700 tabular-nums">{{ formatDetailQuantity(detail.quantity_released, item.unit?.code, item.unit?.name) }}</dd>
                                        </div>
                                    </dl>

                                    <p v-if="detail.rejection_reason" class="text-xs text-rose-700">
                                        Alasan penolakan: {{ detail.rejection_reason }}
                                    </p>
                                </div>

                                <div v-if="canAssignBc && receipt.status === 'completed' && hasPositiveScaled(detail.quantity_accepted)" class="shrink-0">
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
                                </div>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- Warehouse Stock Release Form Panel -->
                <PoGoodsReceiptStockReleasePanel
                    v-if="canRelease"
                    :company-id="companyId"
                    :receipt="receipt"
                    @released="fetchDetail"
                />

                <!-- Release History Section -->
                <section class="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs space-y-4">
                    <div class="flex items-center gap-2">
                        <ArrowRightLeft class="size-4 text-[#014BAA]" />
                        <h2 class="text-base font-bold text-slate-900">Riwayat Pelepasan Stok & Reversal</h2>
                        <span class="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
                            {{ stockReleases.length }} dokumen
                        </span>
                    </div>

                    <div
                        v-if="stockReleases.length === 0"
                        class="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-6 text-center text-xs text-slate-500"
                    >
                        Belum ada dokumen pelepasan stok dari Penerimaan ke Bahan Baku untuk GR ini.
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
                                        <span class="font-mono text-sm font-bold text-slate-900">Pelepasan #{{ rel.id }}</span>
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
                                        Tujuan: <strong>{{ rel.destination_snapshot?.destination_location_code }} — {{ rel.destination_snapshot?.destination_location_name || `Lokasi #${rel.destination_location_id}` }}</strong>
                                        · Dilepas {{ formatDateTime(rel.released_at) }}
                                        <template v-if="rel.released_by_user?.name"> oleh {{ rel.released_by_user.name }}</template>
                                    </p>
                                </div>

                                <button
                                    v-if="canReverse && rel.status === 'posted'"
                                    type="button"
                                    class="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                                    @click="openReleaseReversal(rel)"
                                >
                                    <RotateCcw class="size-3.5" />
                                    <span>Balikkan Pelepasan</span>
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
                                    <span class="font-mono font-bold text-slate-900 tabular-nums">{{ rDetail.quantity }}</span>
                                </div>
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
            </template>

            <AssignCustomsDocumentModal
                v-model:open="bcModalOpen"
                :company-id="companyId"
                :detail="bcTargetDetail"
                @saved="fetchDetail"
                @conflict-reload="fetchDetail"
            />

            <PoGoodsReceiptReversalModal
                v-model:open="reversalModalOpen"
                :mode="reversalMode"
                :company-id="companyId"
                :target-id="reversalTargetId"
                :target-label="reversalTargetLabel"
                @reversed="fetchDetail"
            />
        </template>
    </div>
</template>
