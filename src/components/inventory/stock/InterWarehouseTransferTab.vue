<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRoute } from 'vue-router'
import {
    AlertCircle,
    ArrowRight,
    Eye,
    Lock,
    Plus,
    RefreshCw,
    Truck,
} from '@lucide/vue'
import BaseTable from '../../ui/BaseTable.vue'
import TableDocumentCell from '../../ui/TableDocumentCell.vue'
import StatusBadge from '../../ui/StatusBadge.vue'
import Pagination from '../../ui/Pagination.vue'
import BaseButton from '../../ui/BaseButton.vue'
import InterWarehouseTransferDraftModal from './InterWarehouseTransferDraftModal.vue'
import InterWarehouseTransferDetailModal from './InterWarehouseTransferDetailModal.vue'
import InterWarehouseReceiptFormModal from './InterWarehouseReceiptFormModal.vue'
import InterWarehouseReceiptPreviewModal from './InterWarehouseReceiptPreviewModal.vue'
import InterWarehouseReversalModal from './InterWarehouseReversalModal.vue'
import { useAuthStore } from '../../../stores/auth.js'
import { useFormatter } from '../../../composables/useFormatter.js'
import {
    canDispatchInterWarehouseTransfers,
    listInterWarehouseTransfers,
} from '../../../services/interWarehouseTransferServices.js'
import { extractApiError } from '../../../services/stockInventoryServices.js'
import {
    IWT_ACTION_KINDS,
    IWT_CROSS_TAB_CHANNEL,
    getIwtStatusMeta,
    inspectIwtPendingSnapshot,
    findUnfinalizedIwtConfirmedEntry,
    getIwtProvenConfirmation,
    finalizeConfirmedIwtSnapshot,
    reconcileIwtPendingSnapshot,
} from '../../../utils/interWarehouseTransfer.js'
import { formatStockQuantity, formatEntityLabel } from '../../../utils/stockQuantity.js'

const props = defineProps({
    companyId: { type: [Number, String], required: true },
    warehouses: { type: Array, default: () => [] },
    canViewLedger: { type: Boolean, default: false },
    refreshKey: { type: Number, default: 0 },
})

const emit = defineEmits(['mutated', 'open-ledger-posting'])

const route = useRoute()
const authStore = useAuthStore()
const { formatDateTime } = useFormatter()

const currentUserId = computed(() =>
    Number(authStore.user?.id ?? authStore.profile?.user_id ?? authStore.profile?.id ?? 0)
)
const canCreateDraft = computed(() => canDispatchInterWarehouseTransfers(authStore))

const columns = [
    { key: 'transfer_number', label: 'No. Transfer', minWidth: '175px' },
    { key: 'route', label: 'Asal → Transit → Tujuan', minWidth: '280px' },
    { key: 'lines', label: 'Ringkasan Barang', minWidth: '210px' },
    { key: 'status', label: 'Status', minWidth: '150px' },
    { key: 'actions', label: 'Aksi', minWidth: '110px', align: 'right', class: 'text-right' },
]

const statusOptions = [
    { value: '', label: 'Semua Status' },
    { value: 'draft', label: 'Draft' },
    { value: 'in_transit', label: 'Dalam Transit' },
    { value: 'partially_received', label: 'Diterima Sebagian' },
    { value: 'completed', label: 'Selesai' },
    { value: 'reversed', label: 'Dibalikkan' },
    { value: 'cancelled', label: 'Dibatalkan' },
]

const selectedStatus = ref('')
const selectedSourceWarehouseId = ref('')
const selectedDestinationWarehouseId = ref('')

const rows = ref([])
const pagination = ref({ current_page: 1, last_page: 1, per_page: 25, total: 0, from: 0, to: 0 })
const loading = ref(false)
const hasLoaded = ref(false)
const errorState = ref({ status: null, message: '' })

// Active modal orchestration (single modal open at a time to preserve focus trap & #app.inert)
const activeModal = ref('none') // 'none' | 'detail' | 'draft' | 'receive' | 'reverse' | 'receipt_preview'
const selectedTransferId = ref(null)
const activeTransferData = ref(null)
const editTransferData = ref(null)
const reversalMode = ref('reverse_dispatch') // 'reverse_dispatch' | 'reverse_receipt'
const reversalReceipt = ref(null)
const previewReceiptId = ref(null)
const detailRefreshKey = ref(0)
const returnFocusEl = ref(null)

// Pending create-draft recovery banner
const pendingCreateSnapshot = ref(null)
const pendingCreateCleanupEvidence = ref(null)
const reconcilingCreate = ref(false)
const createRecoveryMessage = ref('')
const hasPendingCreateRecovery = computed(() => Boolean(pendingCreateSnapshot.value || pendingCreateCleanupEvidence.value))

let listReqToken = 0
let channel = null

const createActionContext = computed(() => ({
    kind: IWT_ACTION_KINDS.createDraft,
    userId: currentUserId.value,
    companyId: Number(props.companyId),
    targetId: 0,
}))

const warehouseFilterOptions = computed(() => {
    if (props.warehouses?.length > 0) {
        return props.warehouses
    }
    // Derive filter options from loaded rows for users without warehouse-master.read
    const byId = new Map()
    for (const row of rows.value) {
        if (row?.source_warehouse?.id) byId.set(Number(row.source_warehouse.id), row.source_warehouse)
        if (row?.destination_warehouse?.id) byId.set(Number(row.destination_warehouse.id), row.destination_warehouse)
    }
    return Array.from(byId.values())
})

function summarizeLines(lines = []) {
    if (!Array.isArray(lines) || lines.length === 0) return '—'
    const first = lines[0]
    const qty = formatStockQuantity(first.planned_quantity ?? first.quantity, first.unit?.code || first.unit?.name || '')
    const name = first.item?.name || first.item?.code || `Item #${first.item_id}`
    if (lines.length === 1) return `${name} (${qty})`
    return `${name} (${qty}) +${lines.length - 1} lainnya`
}

async function fetchTransfers(page = 1) {
    const token = ++listReqToken
    if (!props.companyId) {
        rows.value = []
        hasLoaded.value = false
        return
    }

    loading.value = true
    errorState.value = { status: null, message: '' }

    try {
        const res = await listInterWarehouseTransfers(props.companyId, {
            status: selectedStatus.value || undefined,
            source_warehouse_id: selectedSourceWarehouseId.value || undefined,
            destination_warehouse_id: selectedDestinationWarehouseId.value || undefined,
            page,
            per_page: 25,
        })
        if (token !== listReqToken) return
        rows.value = res.data || []
        pagination.value = res.meta
        hasLoaded.value = true
    } catch (error) {
        if (token !== listReqToken) return
        const parsed = extractApiError(error, 'Gagal memuat daftar transfer antargudang.')
        errorState.value = { status: parsed.status, message: parsed.message }
        rows.value = []
    } finally {
        if (token === listReqToken) loading.value = false
    }
}

async function checkPendingCreateSnapshot({ autoReconcile = true } = {}) {
    if (!props.companyId || !currentUserId.value || !canCreateDraft.value) {
        pendingCreateSnapshot.value = null
        pendingCreateCleanupEvidence.value = null
        createRecoveryMessage.value = ''
        return
    }

    const snapInfo = inspectIwtPendingSnapshot(createActionContext.value)
    const unfinalized = findUnfinalizedIwtConfirmedEntry(createActionContext.value)

    if (snapInfo.status === 'valid') {
        pendingCreateSnapshot.value = snapInfo.snapshot
        const snapUuid = snapInfo.snapshot.payload.client_request_id
        const sessionProven = getIwtProvenConfirmation(createActionContext.value, snapUuid)
        if (sessionProven?.evidence) {
            pendingCreateCleanupEvidence.value = sessionProven.evidence
            createRecoveryMessage.value = `Draft sudah terkonfirmasi di server (UUID ${snapUuid}), namun pembersihan lokal belum selesai. Klik "Selesaikan Pembersihan (Tanpa POST)" setelah storage pulih.`
        } else if (unfinalized && unfinalized.evidence.clientRequestId === snapUuid) {
            pendingCreateCleanupEvidence.value = unfinalized.evidence
            createRecoveryMessage.value = `Draft sudah terkonfirmasi di server (UUID ${snapUuid}), namun pembersihan lokal belum selesai. Klik "Selesaikan Pembersihan (Tanpa POST)" setelah storage pulih.`
        } else {
            pendingCreateCleanupEvidence.value = null
            createRecoveryMessage.value = 'Terdapat pembuatan draft transfer yang hasilnya belum pasti. Periksa status terbaru atau lanjutkan pemulihan dengan UUID asli.'
        }
    } else if (unfinalized) {
        pendingCreateSnapshot.value = null
        const unfinalizedUuid = unfinalized.evidence.clientRequestId
        const sessionProven = getIwtProvenConfirmation(createActionContext.value, unfinalizedUuid)
        pendingCreateCleanupEvidence.value = sessionProven?.evidence || unfinalized.evidence
        createRecoveryMessage.value = `Draft sudah terkonfirmasi di server (UUID ${unfinalizedUuid}), namun pembersihan lokal belum selesai diverifikasi. Klik "Selesaikan Pembersihan (Tanpa POST)" setelah storage pulih.`
    } else {
        pendingCreateSnapshot.value = null
        pendingCreateCleanupEvidence.value = null
        createRecoveryMessage.value = ''
        return
    }

    if (autoReconcile) {
        await reconcilePendingCreate()
    }
}

async function reconcilePendingCreate() {
    if (!hasPendingCreateRecovery.value || reconcilingCreate.value) return
    reconcilingCreate.value = true

    if (pendingCreateCleanupEvidence.value) {
        const evidence = pendingCreateCleanupEvidence.value
        const sessionProven = getIwtProvenConfirmation(createActionContext.value, evidence.clientRequestId)
        const fin = await finalizeConfirmedIwtSnapshot(createActionContext.value, evidence)
        reconcilingCreate.value = false

        if (fin.ok) {
            pendingCreateSnapshot.value = null
            pendingCreateCleanupEvidence.value = null
            createRecoveryMessage.value = ''
            await fetchTransfers(1)
            const confirmedId = sessionProven?.data?.id ?? fin.evidence?.documentId ?? evidence.documentId
            if (confirmedId) {
                selectedTransferId.value = Number(confirmedId)
                activeModal.value = 'detail'
                detailRefreshKey.value++
            }
        } else {
            createRecoveryMessage.value = `Draft sudah terkonfirmasi di server, namun pembersihan lokal masih gagal (${fin.error}). Klik "Selesaikan Pembersihan (Tanpa POST)" setelah storage pulih.`
        }
        return
    }

    const res = await reconcileIwtPendingSnapshot({
        context: createActionContext.value,
        snapshot: pendingCreateSnapshot.value,
        fetchReadOnlyFn: async (snap) => {
            const list = await listInterWarehouseTransfers(props.companyId, {
                client_request_id: snap.payload.client_request_id,
                per_page: 5,
            })
            return list.data || []
        },
    })
    reconcilingCreate.value = false

    if (res.status === 'confirmed') {
        pendingCreateSnapshot.value = null
        pendingCreateCleanupEvidence.value = null
        createRecoveryMessage.value = ''
        await fetchTransfers(1)
        const confirmedId = res.data?.id ?? res.evidence?.documentId
        if (confirmedId) {
            selectedTransferId.value = Number(confirmedId)
            activeModal.value = 'detail'
            detailRefreshKey.value++
        }
    } else if (res.status === 'cleanup_failed' || res.status === 'marker_error') {
        pendingCreateCleanupEvidence.value = res.evidence || pendingCreateCleanupEvidence.value
        createRecoveryMessage.value = res.error
    } else if (res.status === 'not_found' || res.status === 'read_error') {
        createRecoveryMessage.value = res.error
    }
}

function captureFocusTarget(event) {
    returnFocusEl.value = event?.currentTarget || event?.target || null
}

function openCreateDraft(event) {
    captureFocusTarget(event)
    editTransferData.value = null
    activeModal.value = 'draft'
}

function openDetail(transferId, event = null) {
    if (event) captureFocusTarget(event)
    selectedTransferId.value = Number(transferId)
    activeModal.value = 'detail'
    detailRefreshKey.value++
}

function handleEditDraft(transfer) {
    editTransferData.value = transfer
    activeModal.value = 'draft'
}

function handleOpenReceive(transfer) {
    activeTransferData.value = transfer
    activeModal.value = 'receive'
}

function handleOpenReverseDispatch(transfer) {
    activeTransferData.value = transfer
    reversalMode.value = 'reverse_dispatch'
    reversalReceipt.value = null
    activeModal.value = 'reverse'
}

function handleOpenReverseReceipt({ receipt, transfer }) {
    activeTransferData.value = transfer
    reversalMode.value = 'reverse_receipt'
    reversalReceipt.value = receipt
    activeModal.value = 'reverse'
}

function handleOpenPreviewReceipt({ receiptId, transfer }) {
    activeTransferData.value = transfer
    previewReceiptId.value = Number(receiptId)
    activeModal.value = 'receipt_preview'
}

function handlePreviewTriggerReverse(receipt) {
    reversalMode.value = 'reverse_receipt'
    reversalReceipt.value = receipt
    activeModal.value = 'reverse'
}

function returnToDetail({ refresh = false } = {}) {
    if (selectedTransferId.value) {
        activeModal.value = 'detail'
        if (refresh) detailRefreshKey.value++
    } else {
        activeModal.value = 'none'
    }
}

async function handleDraftSaved({ transfer }) {
    pendingCreateSnapshot.value = null
    pendingCreateCleanupEvidence.value = null
    createRecoveryMessage.value = ''
    await fetchTransfers(1)
    if (transfer?.id) {
        selectedTransferId.value = Number(transfer.id)
        activeModal.value = 'detail'
        detailRefreshKey.value++
    } else {
        activeModal.value = 'none'
    }
}

function handleDraftModalClose() {
    if (editTransferData.value) {
        returnToDetail({ refresh: false })
    } else {
        activeModal.value = 'none'
    }
    checkPendingCreateSnapshot({ autoReconcile: false })
}

async function handleActionConfirmed() {
    emit('mutated')
    await fetchTransfers(pagination.value.current_page || 1)
    returnToDetail({ refresh: true })
}

async function handleDetailMutated() {
    emit('mutated')
    await fetchTransfers(pagination.value.current_page || 1)
}

function handleOpenLedgerPosting(payload) {
    activeModal.value = 'none'
    emit('open-ledger-posting', payload)
}

function handleCrossTabUpdate(msg) {
    if (!msg || Number(msg.companyId) !== Number(props.companyId)) return
    if (msg.type === 'confirmed') {
        checkPendingCreateSnapshot({ autoReconcile: false })
        fetchTransfers(pagination.value.current_page || 1)
    }
}

watch(
    () => [props.companyId, currentUserId.value],
    () => {
        listReqToken++
        activeModal.value = 'none'
        selectedTransferId.value = null
        activeTransferData.value = null
        editTransferData.value = null
        selectedStatus.value = ''
        selectedSourceWarehouseId.value = ''
        selectedDestinationWarehouseId.value = ''
        hasLoaded.value = false
        fetchTransfers(1)
        checkPendingCreateSnapshot({ autoReconcile: true })
    }
)

watch([selectedStatus, selectedSourceWarehouseId, selectedDestinationWarehouseId], () => {
    fetchTransfers(1)
})

watch(() => props.refreshKey, () => {
    fetchTransfers(pagination.value.current_page || 1)
})

onMounted(() => {
    if (typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function') {
        channel = new window.BroadcastChannel(IWT_CROSS_TAB_CHANNEL)
        channel.onmessage = (event) => handleCrossTabUpdate(event?.data)
    }
    if (props.companyId) {
        fetchTransfers(1)
        checkPendingCreateSnapshot({ autoReconcile: true })
        const queryTransferId = Number(route.query.transfer_id || 0)
        if (Number.isInteger(queryTransferId) && queryTransferId > 0) {
            openDetail(queryTransferId)
        }
    }
})

onBeforeUnmount(() => {
    listReqToken++
    if (channel) {
        channel.close()
        channel = null
    }
})
</script>

<template>
    <div class="flex min-w-0 flex-col">
        <!-- Toolbar Filters -->
        <div class="p-5 border-b border-slate-100 bg-white space-y-3">
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
                <div class="lg:col-span-3">
                    <label for="iwt-filter-status" class="block text-xs font-medium text-slate-600 mb-1.5">Status Transfer</label>
                    <select
                        id="iwt-filter-status"
                        v-model="selectedStatus"
                        class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/10"
                    >
                        <option v-for="opt in statusOptions" :key="opt.value" :value="opt.value">
                            {{ opt.label }}
                        </option>
                    </select>
                </div>

                <div class="lg:col-span-3">
                    <label for="iwt-filter-src" class="block text-xs font-medium text-slate-600 mb-1.5">Gudang Asal</label>
                    <select
                        id="iwt-filter-src"
                        v-model="selectedSourceWarehouseId"
                        class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/10"
                    >
                        <option value="">Semua Gudang Asal</option>
                        <option v-for="wh in warehouseFilterOptions" :key="`src-${wh.id}`" :value="wh.id">
                            {{ wh.code }} — {{ wh.name }}
                        </option>
                    </select>
                </div>

                <div class="lg:col-span-3">
                    <label for="iwt-filter-dest" class="block text-xs font-medium text-slate-600 mb-1.5">Gudang Tujuan</label>
                    <select
                        id="iwt-filter-dest"
                        v-model="selectedDestinationWarehouseId"
                        class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/10"
                    >
                        <option value="">Semua Gudang Tujuan</option>
                        <option v-for="wh in warehouseFilterOptions" :key="`dest-${wh.id}`" :value="wh.id">
                            {{ wh.code }} — {{ wh.name }}
                        </option>
                    </select>
                </div>

                <div class="lg:col-span-3 flex flex-wrap items-center justify-between lg:justify-end gap-2">
                    <button
                        type="button"
                        :disabled="loading"
                        title="Muat ulang daftar transfer antargudang"
                        aria-label="Muat ulang daftar transfer antargudang"
                        class="p-2.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-xl border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
                        @click="fetchTransfers(pagination.current_page || 1)"
                    >
                        <RefreshCw class="w-4 h-4" :class="{ 'animate-spin': loading }" aria-hidden="true" />
                    </button>

                    <BaseButton
                        v-if="canCreateDraft"
                        variant="primary"
                        size="sm"
                        @click="openCreateDraft($event)"
                    >
                        <Plus class="w-4 h-4" aria-hidden="true" />
                        <span>Buat Draft Transfer</span>
                    </BaseButton>
                </div>
            </div>

            <!-- Pending Create Draft Recovery Banner -->
            <div
                v-if="hasPendingCreateRecovery"
                role="status"
                class="rounded-xl border border-blue-200 bg-blue-50/80 p-3.5 text-xs text-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
            >
                <div class="space-y-0.5">
                    <p class="font-semibold text-[#014BAA]">Pembuatan Draft Transfer Tertunda</p>
                    <p>{{ createRecoveryMessage }}</p>
                </div>
                <div class="flex flex-wrap items-center gap-2 shrink-0">
                    <BaseButton variant="secondary" size="sm" :disabled="reconcilingCreate" @click="reconcilePendingCreate">
                        <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': reconcilingCreate }" aria-hidden="true" />
                        <span>{{ pendingCreateCleanupEvidence ? 'Selesaikan Pembersihan (Tanpa POST)' : 'Periksa Status' }}</span>
                    </BaseButton>
                    <BaseButton variant="primary" size="sm" @click="openCreateDraft($event)">
                        <span>Pulihkan Draft</span>
                    </BaseButton>
                </div>
            </div>
        </div>

        <!-- Forbidden State -->
        <div v-if="errorState.status === 403" class="p-8 text-center space-y-2">
            <div class="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200/80 flex items-center justify-center mx-auto">
                <Lock class="w-5 h-5 text-rose-600" aria-hidden="true" />
            </div>
            <p class="text-sm font-medium text-rose-900">Akses Transfer Antargudang Ditolak</p>
            <p class="text-xs text-rose-700 max-w-md mx-auto">{{ errorState.message }}</p>
        </div>

        <!-- General Load Error -->
        <div v-else-if="errorState.message" role="alert" class="m-5 bg-rose-50 border border-rose-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
            <div class="flex items-start gap-2.5 text-xs text-rose-800">
                <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                    <p class="font-semibold">Gagal memuat daftar transfer antargudang</p>
                    <p class="mt-0.5">{{ errorState.message }}</p>
                </div>
            </div>
            <BaseButton variant="secondary" size="sm" @click="fetchTransfers(pagination.current_page || 1)">
                Coba Lagi
            </BaseButton>
        </div>

        <!-- Table Content -->
        <template v-else>
            <div class="min-w-0">
                <BaseTable
                    :columns="columns"
                    min-width="920px"
                    label="Daftar transfer antargudang"
                    :busy="loading"
                >
                    <template v-if="loading && !hasLoaded">
                        <tr v-for="n in 4" :key="`iwt-sk-${n}`" class="border-b border-slate-100 last:border-b-0">
                            <td><div class="erp-skeleton h-4 w-32 rounded" /><div class="erp-skeleton mt-2 h-3 w-24 rounded" /></td>
                            <td><div class="erp-skeleton h-4 w-48 rounded" /><div class="erp-skeleton mt-2 h-3 w-36 rounded" /></td>
                            <td><div class="erp-skeleton h-4 w-40 rounded" /></td>
                            <td><div class="erp-skeleton h-6 w-24 rounded-full" /></td>
                            <td><div class="ml-auto erp-skeleton h-7 w-20 rounded-lg" /></td>
                        </tr>
                    </template>

                    <tr v-else-if="hasLoaded && rows.length === 0">
                        <td colspan="5" class="py-12! text-center">
                            <div class="flex flex-col items-center justify-center max-w-sm mx-auto text-slate-400 space-y-2">
                                <div class="p-3 bg-slate-100 rounded-xl border border-slate-200/80">
                                    <Truck class="w-6 h-6 text-slate-400" aria-hidden="true" />
                                </div>
                                <p class="text-sm font-semibold text-slate-700">
                                    {{ selectedStatus || selectedSourceWarehouseId || selectedDestinationWarehouseId
                                        ? 'Tidak ada transfer antargudang yang cocok dengan filter'
                                        : 'Belum ada dokumen transfer antargudang' }}
                                </p>
                                <p class="text-xs text-slate-500">
                                    Dokumen transfer yang sesuai penugasan gudang Anda akan tampil di sini.
                                </p>
                            </div>
                        </td>
                    </tr>

                    <template v-else>
                        <tr v-for="row in rows" :key="row.id">
                            <td>
                                <TableDocumentCell
                                    :number="row.transfer_number"
                                    :description="row.created_at ? formatDateTime(row.created_at) : '-'"
                                    :kind="row.dispatch_reference ? `Ref: ${row.dispatch_reference}` : ''"
                                    @open="(e) => openDetail(row.id, e)"
                                />
                            </td>

                            <td>
                                <div class="flex flex-wrap items-center gap-1.5 text-xs">
                                    <span class="font-medium text-slate-900">{{ formatEntityLabel(row.source_warehouse, 'Asal') }}</span>
                                    <ArrowRight class="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                                    <span class="font-medium text-slate-900">{{ formatEntityLabel(row.destination_warehouse, 'Tujuan') }}</span>
                                </div>
                                <p class="mt-1 text-xs text-slate-500">
                                    {{ row.source_location?.code || '-' }}
                                    →
                                    <span class="font-medium text-[#014BAA]">{{ row.transit_location?.code || 'Transit (saat kirim)' }}</span>
                                    →
                                    {{ row.destination_location?.code || '-' }}
                                </p>
                            </td>

                            <td class="text-xs text-slate-700">
                                <p class="font-medium text-slate-800">{{ summarizeLines(row.lines) }}</p>
                                <p class="mt-0.5 text-slate-500 tabular-nums">{{ row.lines?.length || 0 }} baris barang</p>
                            </td>

                            <td>
                                <div class="flex items-center gap-1.5">
                                    <StatusBadge
                                        :variant="getIwtStatusMeta(row.status).variant"
                                        :label="getIwtStatusMeta(row.status).label"
                                        size="sm"
                                        :dot="false"
                                    />
                                    <span class="font-mono text-[11px] text-slate-400">v{{ row.version }}</span>
                                </div>
                            </td>

                            <td class="text-right whitespace-nowrap">
                                <BaseButton
                                    variant="secondary"
                                    size="sm"
                                    @click="openDetail(row.id, $event)"
                                >
                                    <Eye class="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>Detail</span>
                                </BaseButton>
                            </td>
                        </tr>
                    </template>
                </BaseTable>
            </div>

            <Pagination
                v-if="hasLoaded && rows.length > 0"
                :pagination="pagination"
                @change-page="fetchTransfers"
            />
        </template>

        <!-- Modals (single active modal at a time) -->
        <InterWarehouseTransferDetailModal
            :open="activeModal === 'detail'"
            :company-id="companyId"
            :transfer-id="selectedTransferId"
            :refresh-key="detailRefreshKey"
            :return-focus-to="returnFocusEl"
            @close="activeModal = 'none'"
            @mutated="handleDetailMutated"
            @edit-draft="handleEditDraft"
            @open-receive="handleOpenReceive"
            @open-reverse-dispatch="handleOpenReverseDispatch"
            @open-reverse-receipt="handleOpenReverseReceipt"
            @open-preview-receipt="handleOpenPreviewReceipt"
            @open-ledger-posting="handleOpenLedgerPosting"
        />

        <InterWarehouseTransferDraftModal
            :open="activeModal === 'draft'"
            :company-id="companyId"
            :warehouses="warehouses"
            :edit-transfer="editTransferData"
            :return-focus-to="returnFocusEl"
            @close="handleDraftModalClose"
            @saved="handleDraftSaved"
            @open-transfer="openDetail($event)"
            @reload-requested="returnToDetail({ refresh: true })"
        />

        <InterWarehouseReceiptFormModal
            v-if="activeTransferData"
            :open="activeModal === 'receive'"
            :company-id="companyId"
            :transfer="activeTransferData"
            :return-focus-to="returnFocusEl"
            @close="returnToDetail({ refresh: false })"
            @confirmed="handleActionConfirmed"
            @reload-requested="returnToDetail({ refresh: true })"
        />

        <InterWarehouseReceiptPreviewModal
            v-if="activeTransferData"
            :open="activeModal === 'receipt_preview'"
            :company-id="companyId"
            :transfer-id="activeTransferData.id"
            :receipt-id="previewReceiptId"
            :return-focus-to="returnFocusEl"
            @close="returnToDetail({ refresh: false })"
            @reverse="handlePreviewTriggerReverse"
            @open-ledger-posting="handleOpenLedgerPosting"
        />

        <InterWarehouseReversalModal
            v-if="activeTransferData"
            :open="activeModal === 'reverse'"
            :mode="reversalMode"
            :company-id="companyId"
            :transfer="activeTransferData"
            :receipt="reversalReceipt"
            :return-focus-to="returnFocusEl"
            @close="returnToDetail({ refresh: false })"
            @confirmed="handleActionConfirmed"
            @reload-requested="returnToDetail({ refresh: true })"
        />
    </div>
</template>
