<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { ClipboardList, Plus, RefreshCw, AlertCircle, Building2, Eye } from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import WorkOrderFormModal from '../../components/inventory/manufacturing/WorkOrderFormModal.vue'
import WorkOrderDetailModal from '../../components/inventory/manufacturing/WorkOrderDetailModal.vue'
import { useAuthStore } from '../../stores/auth.js'
import { searchCompanies } from '../../services/companyServices.js'
import {
    canViewManufacturingWorkOrders,
    canManageManufacturingWorkOrderDraft,
    canViewManufacturingBoms,
    canLookupInventoryCatalog,
    isSuperAdminInternalEmployee,
    listManufacturingWorkOrders,
    getManufacturingWorkOrder,
    createManufacturingWorkOrder,
    listCatalogWarehouses,
    listCatalogStockItems,
} from '../../services/manufacturingServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { formatStockQuantity } from '../../utils/stockQuantity.js'
import {
    getWoStatusMeta,
    formatBomRevisionLabel,
    loadPendingCreate,
    clearPendingCreate,
    markPendingCreateUncertain,
    subscribePendingCreateSync,
    isUnknownManufacturingOutcome,
    isReplayAccessBlockedOutcome,
    shouldClearPendingCreateOnError,
    parsePositiveSafeId,
} from '../../utils/manufacturing.js'
import { showSuccess, showError } from '../../utils/swal.js'

const authStore = useAuthStore()

const userId = computed(() => authStore.user?.id ?? null)
const canView = computed(() => canViewManufacturingWorkOrders(authStore))
const canManageDraft = computed(() => canManageManufacturingWorkOrderDraft(authStore))
const canViewBoms = computed(() => canViewManufacturingBoms(authStore))
const canLookup = computed(() => canLookupInventoryCatalog(authStore))
const isSuperAdmin = computed(() => isSuperAdminInternalEmployee(authStore))

const ownCompanyId = computed(() => {
    const raw = authStore.user?.employee?.company_id ?? authStore.user?.company_id ?? null
    return parsePositiveSafeId(raw)
})

const companies = ref([])
const companyId = ref('')
const warehouses = ref([])
const stockItems = ref([])

const filters = ref({
    status: '',
    warehouse_id: '',
    product_stock_item_id: '',
    per_page: 25,
    page: 1,
})

const rows = ref([])
const meta = ref({ current_page: 1, last_page: 1, per_page: 25, total: 0, from: 0, to: 0 })
const loading = ref(false)
const listError = ref('')
const accessDenied = ref(false)

const formOpen = ref(false)
const editingWorkOrder = ref(null)
const requireBomSwitchNotice = ref(false)

const detailOpen = ref(false)
const detailWorkOrder = ref(null)

const pendingCreate = ref(null)
const retryingPending = ref(false)
const pendingReplayError = ref('')

let listSeq = 0
let detailSeq = 0
let lookupSeq = 0
let contextEpoch = 0
let unsubscribeSync = () => {}

function isSameContext(reqUserId, reqCompanyId, reqEpoch) {
    return reqEpoch === contextEpoch
        && parsePositiveSafeId(companyId.value) === reqCompanyId
        && parsePositiveSafeId(userId.value) === reqUserId
}

function syncPending() {
    pendingCreate.value = loadPendingCreate(userId.value, companyId.value, 'work_order')
    if (!pendingCreate.value) pendingReplayError.value = ''
}

function bindPendingSync() {
    unsubscribeSync()
    unsubscribeSync = subscribePendingCreateSync(userId.value, companyId.value, 'work_order', (record) => {
        pendingCreate.value = record
        if (!record) pendingReplayError.value = ''
    })
    syncPending()
}

async function fetchFilterOptions() {
    const cid = parsePositiveSafeId(companyId.value)
    warehouses.value = []
    stockItems.value = []
    if (!cid || !canLookup.value) return
    const seq = ++lookupSeq
    await Promise.allSettled([
        listCatalogWarehouses(cid).then((list) => {
            if (seq === lookupSeq) warehouses.value = list
        }),
        listCatalogStockItems(cid, { per_page: 100, page: 1 }).then((res) => {
            if (seq === lookupSeq) stockItems.value = res.data
        }),
    ])
}

async function fetchWorkOrders(page = filters.value.page) {
    const cid = parsePositiveSafeId(companyId.value)
    if (!cid || !canView.value) {
        rows.value = []
        return
    }
    const seq = ++listSeq
    loading.value = true
    listError.value = ''
    accessDenied.value = false
    filters.value.page = page

    try {
        const res = await listManufacturingWorkOrders(cid, {
            status: filters.value.status,
            warehouse_id: filters.value.warehouse_id,
            product_stock_item_id: filters.value.product_stock_item_id,
            per_page: filters.value.per_page,
            page,
        })
        if (seq !== listSeq) return
        rows.value = res.data
        meta.value = res.meta
    } catch (err) {
        if (seq !== listSeq) return
        const parsed = extractApiError(err, 'Gagal memuat daftar Work Order.')
        if (parsed.status === 403) {
            accessDenied.value = true
            rows.value = []
        }
        listError.value = parsed.message
    } finally {
        if (seq === listSeq) loading.value = false
    }
}

async function openDetail(workOrderIdOrEvent) {
    const workOrderId = typeof workOrderIdOrEvent === 'object' && workOrderIdOrEvent !== null ? workOrderIdOrEvent.workOrderId : workOrderIdOrEvent
    const expectedCompanyId = typeof workOrderIdOrEvent === 'object' && workOrderIdOrEvent !== null ? workOrderIdOrEvent.companyId : null
    const cid = parsePositiveSafeId(companyId.value)
    if (!cid || (expectedCompanyId && Number(expectedCompanyId) !== cid)) return
    const reqEpoch = contextEpoch
    const seq = ++detailSeq
    try {
        const record = await getManufacturingWorkOrder(cid, workOrderId)
        if (seq !== detailSeq || reqEpoch !== contextEpoch || parsePositiveSafeId(companyId.value) !== cid) return
        detailWorkOrder.value = record
        detailOpen.value = true
    } catch (err) {
        if (seq !== detailSeq || reqEpoch !== contextEpoch || parsePositiveSafeId(companyId.value) !== cid) return
        const parsed = extractApiError(err, 'Gagal memuat detail Work Order.')
        if (parsed.status === 403 || parsed.status === 404) {
            detailOpen.value = false
            detailWorkOrder.value = null
            fetchWorkOrders(filters.value.page)
        }
        showError('Gagal membuka detail Work Order', parsed.message)
    }
}

function closeDetailModal() {
    detailSeq++
    detailOpen.value = false
}

function openCreateModal() {
    detailSeq++
    editingWorkOrder.value = null
    requireBomSwitchNotice.value = false
    formOpen.value = true
}

function openEditModal({ workOrder, requireBomSwitch = false }) {
    detailSeq++
    detailOpen.value = false
    editingWorkOrder.value = workOrder
    requireBomSwitchNotice.value = requireBomSwitch
    formOpen.value = true
}

async function handleSaved({ workOrder, companyId: reqCompanyId }) {
    const reqEpoch = contextEpoch
    const reqUserId = parsePositiveSafeId(userId.value)
    const cid = parsePositiveSafeId(reqCompanyId ?? companyId.value)
    if (!isSameContext(reqUserId, cid, reqEpoch)) return
    await fetchWorkOrders(1)
    if (!isSameContext(reqUserId, cid, reqEpoch)) return
    if (workOrder?.id) {
        detailWorkOrder.value = workOrder
        detailOpen.value = true
    }
}

async function handleDetailUpdated(payload) {
    const updated = payload?.workOrder ?? payload
    const cid = parsePositiveSafeId(payload?.companyId ?? companyId.value)
    const reqEpoch = contextEpoch
    const reqUserId = parsePositiveSafeId(userId.value)
    if (!isSameContext(reqUserId, cid, reqEpoch)) return
    detailWorkOrder.value = updated
    await fetchWorkOrders(filters.value.page)
}

async function handleConflictReload(workOrderId) {
    const reqEpoch = contextEpoch
    const reqUserId = parsePositiveSafeId(userId.value)
    const cid = parsePositiveSafeId(companyId.value)
    formOpen.value = false
    await openDetail(workOrderId)
    if (!isSameContext(reqUserId, cid, reqEpoch)) return
    await fetchWorkOrders(filters.value.page)
}

async function handleOperationalReload(event = {}) {
    const reqEpoch = contextEpoch
    const reqUserId = parsePositiveSafeId(userId.value)
    const cid = parsePositiveSafeId(event?.companyId ?? companyId.value)
    const wid = parsePositiveSafeId(event?.workOrderId ?? detailWorkOrder.value?.id)
    if (!isSameContext(reqUserId, cid, reqEpoch) || !wid) return
    await openDetail({ workOrderId: wid, companyId: cid })
    if (!isSameContext(reqUserId, cid, reqEpoch)) return
    await fetchWorkOrders(filters.value.page)
}

function handleScopeLost(event = {}) {
    if (event?.companyId && Number(event.companyId) !== parsePositiveSafeId(companyId.value)) return
    detailOpen.value = false
    detailWorkOrder.value = null
    formOpen.value = false
    editingWorkOrder.value = null
    fetchWorkOrders(filters.value.page)
}

async function retryPendingCreate() {
    if (!pendingCreate.value || retryingPending.value) return
    const snapshot = pendingCreate.value
    const reqUserId = parsePositiveSafeId(snapshot.userId ?? userId.value)
    const reqCompanyId = parsePositiveSafeId(snapshot.companyId ?? companyId.value)
    const reqUuid = snapshot.clientRequestId
    const reqPayload = { ...snapshot.payload, client_request_id: reqUuid }
    const reqEpoch = contextEpoch
    if (!reqCompanyId || !reqUuid) return

    retryingPending.value = true
    pendingReplayError.value = ''
    try {
        const result = await createManufacturingWorkOrder(reqCompanyId, reqPayload)
        clearPendingCreate(reqUserId, reqCompanyId, 'work_order', {
            expectedClientRequestId: reqUuid,
        })
        syncPending()
        if (!isSameContext(reqUserId, reqCompanyId, reqEpoch)) return

        pendingReplayError.value = ''
        showSuccess(
            result.status === 200 ? 'Draft WO dipulihkan (Replay)' : 'Draft WO berhasil dibuat',
            `${result.data.wo_number} terkonfirmasi dengan UUID asli.`
        )
        await fetchWorkOrders(1)
        if (!isSameContext(reqUserId, reqCompanyId, reqEpoch)) return
        detailWorkOrder.value = result.data
        detailOpen.value = true
    } catch (err) {
        const parsed = extractApiError(err, 'Gagal mengulang pengiriman draft Work Order.')
        if (!shouldClearPendingCreateOnError(parsed, { hasPriorUncertainAttempt: true })) {
            markPendingCreateUncertain(reqUserId, reqCompanyId, 'work_order', reqUuid)
        } else {
            clearPendingCreate(reqUserId, reqCompanyId, 'work_order', {
                expectedClientRequestId: reqUuid,
            })
        }
        syncPending()
        if (!isSameContext(reqUserId, reqCompanyId, reqEpoch)) return
        if (isUnknownManufacturingOutcome(parsed)) {
            pendingReplayError.value = 'Respons server masih belum pasti. UUID dan payload asli tetap dipertahankan untuk percobaan ulang.'
            showError('Pengiriman ulang belum terkonfirmasi', pendingReplayError.value)
        } else if (isReplayAccessBlockedOutcome(parsed)) {
            pendingReplayError.value = `Pengiriman ulang tertahan oleh akses/cakupan (${parsed.status}): ${parsed.message} Draft Work Order awal mungkin sudah tersimpan di server, sehingga pemulihan pending (UUID & payload asli) tetap dipertahankan dan pembuatan draft baru tetap diblokir sampai akses dipulihkan.`
            showError('Pengiriman ulang tertahan akses', pendingReplayError.value)
        } else {
            pendingReplayError.value = `${parsed.message} Pending (UUID & payload asli) tetap dipertahankan karena percobaan sebelumnya belum terkonfirmasi.`
            showError('Pengiriman ulang gagal', pendingReplayError.value)
        }
    } finally {
        retryingPending.value = false
    }
}

watch(companyId, (nextCid, prevCid) => {
    if (String(nextCid) === String(prevCid)) return
    contextEpoch++
    listSeq++
    detailSeq++
    lookupSeq++
    pendingReplayError.value = ''
    detailOpen.value = false
    detailWorkOrder.value = null
    formOpen.value = false
    editingWorkOrder.value = null
    filters.value = { status: '', warehouse_id: '', product_stock_item_id: '', per_page: 25, page: 1 }
    bindPendingSync()
    fetchFilterOptions()
    fetchWorkOrders(1)
})

watch(userId, (nextUid, prevUid) => {
    if (String(nextUid ?? '') === String(prevUid ?? '')) return
    contextEpoch++
    listSeq++
    detailSeq++
    lookupSeq++
    pendingReplayError.value = ''
    detailOpen.value = false
    detailWorkOrder.value = null
    formOpen.value = false
    editingWorkOrder.value = null
    filters.value = { status: '', warehouse_id: '', product_stock_item_id: '', per_page: 25, page: 1 }
    const targetCid = ownCompanyId.value || (isSuperAdmin.value ? companies.value[0]?.id : '') || ''
    const nextCidStr = targetCid ? String(targetCid) : ''
    if (nextCidStr !== String(companyId.value)) {
        companyId.value = nextCidStr
        return
    }
    bindPendingSync()
    fetchFilterOptions()
    fetchWorkOrders(1)
})

onMounted(async () => {
    if (isSuperAdmin.value) {
        try {
            const res = await searchCompanies()
            const list = Array.isArray(res?.data) ? res.data : res
            companies.value = Array.isArray(list) ? list : []
        } catch {
            companies.value = []
        }
    }
    const defaultCid = ownCompanyId.value || companies.value[0]?.id || ''
    companyId.value = defaultCid ? String(defaultCid) : ''
    if (companyId.value) {
        bindPendingSync()
        fetchFilterOptions()
        fetchWorkOrders(1)
    }
})

onBeforeUnmount(() => {
    unsubscribeSync()
})
</script>

<template>
    <section class="space-y-6 pb-8">
        <BaseBreadcrumb :items="[{ label: 'Inventory', to: { name: 'user.inventory' } }, { label: 'Work Order' }]" />

        <div class="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 sm:flex-row sm:items-center sm:p-6">
            <div>
                <p class="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-blue-700">
                    <ClipboardList class="size-4" /> Manufaktur · Work Order
                </p>
                <h1 class="mt-1 text-2xl font-semibold tracking-tight text-slate-900">Work Order Manufaktur</h1>
                <p class="mt-1 text-sm text-slate-500">Susun rencana produksi dari revisi BOM aktif, tinjau kebutuhan serta kecukupan stok terkini, lalu rilis atau batalkan draft.</p>
            </div>

            <div class="flex flex-wrap items-center gap-2.5">
                <div v-if="isSuperAdmin && companies.length > 0" class="flex items-center gap-1.5">
                    <Building2 class="size-4 text-slate-400" />
                    <select
                        v-model="companyId"
                        class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
                        aria-label="Pilih perusahaan"
                        data-testid="wo-company-select"
                    >
                        <option v-for="c in companies" :key="c.id" :value="String(c.id)">{{ c.code }} — {{ c.name }}</option>
                    </select>
                </div>

                <button
                    v-if="canManageDraft"
                    type="button"
                    class="inline-flex items-center gap-2 rounded-xl bg-[#014BAA] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#013C89]"
                    data-testid="wo-create-btn"
                    @click="openCreateModal"
                >
                    <Plus class="size-4" /> Buat Draft WO
                </button>
            </div>
        </div>

        <!-- Pending Create Recovery Banner -->
        <div
            v-if="pendingCreate"
            class="flex flex-col justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 sm:flex-row sm:items-center"
            data-testid="wo-pending-recovery-banner"
        >
            <div class="flex items-start gap-2.5 text-xs text-amber-900">
                <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                <div>
                    <p class="font-semibold">Pengiriman Draft Work Order Sebelumnya Belum Terkonfirmasi</p>
                    <p class="mt-0.5">
                        UUID: <code>{{ pendingCreate.clientRequestId }}</code>
                        <span v-if="pendingCreate.summary?.targetQuantity"> · Target {{ pendingCreate.summary.targetQuantity }}</span>
                    </p>
                    <p v-if="pendingReplayError" class="mt-1 text-rose-700" data-testid="wo-pending-replay-error">
                        {{ pendingReplayError }}
                    </p>
                </div>
            </div>
            <div class="flex flex-wrap gap-2">
                <button
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50"
                    :disabled="retryingPending"
                    data-testid="wo-retry-pending-btn"
                    @click="retryPendingCreate"
                >
                    <RefreshCw class="size-3.5" /> {{ retryingPending ? 'Mengulang...' : 'Ulangi Kirim (UUID Asli)' }}
                </button>
            </div>
        </div>

        <!-- Filters -->
        <div class="grid grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-5">
            <div>
                <label class="block text-xs font-medium text-slate-600">Status</label>
                <select
                    v-model="filters.status"
                    class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    data-testid="wo-filter-status"
                    @change="fetchWorkOrders(1)"
                >
                    <option value="">Semua Status</option>
                    <option value="draft">Draft</option>
                    <option value="released">Dirilis</option>
                    <option value="closed">Ditutup</option>
                    <option value="cancelled">Dibatalkan</option>
                </select>
            </div>
            <div>
                <label class="block text-xs font-medium text-slate-600">Gudang</label>
                <select
                    v-model="filters.warehouse_id"
                    class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    data-testid="wo-filter-warehouse"
                    @change="fetchWorkOrders(1)"
                >
                    <option value="">Semua Gudang</option>
                    <option v-for="w in warehouses" :key="w.id" :value="String(w.id)">{{ w.code }} — {{ w.name }}</option>
                </select>
            </div>
            <div>
                <label class="block text-xs font-medium text-slate-600">Produk</label>
                <select
                    v-model="filters.product_stock_item_id"
                    class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    data-testid="wo-filter-product"
                    @change="fetchWorkOrders(1)"
                >
                    <option value="">Semua Produk</option>
                    <option v-for="item in stockItems" :key="item.id" :value="String(item.id)">
                        {{ item.item?.code }} — {{ item.item?.name }}
                    </option>
                </select>
            </div>
            <div>
                <label class="block text-xs font-medium text-slate-600">Per Halaman</label>
                <select
                    v-model.number="filters.per_page"
                    class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    @change="fetchWorkOrders(1)"
                >
                    <option :value="10">10</option>
                    <option :value="25">25</option>
                    <option :value="50">50</option>
                </select>
            </div>
            <div class="flex items-end">
                <button
                    type="button"
                    class="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                    @click="fetchWorkOrders(filters.page)"
                >
                    <RefreshCw class="size-4" /> Muat Ulang
                </button>
            </div>
        </div>

        <!-- Table -->
        <div class="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            <div v-if="loading" class="p-8 text-center text-sm text-slate-500">Memuat daftar Work Order...</div>
            <div v-else-if="accessDenied" class="p-8 text-center text-sm text-rose-700" data-testid="wo-access-denied">
                Akses ke daftar Work Order perusahaan ini ditolak (403).
            </div>
            <div v-else-if="listError" class="p-8 text-center text-sm text-rose-700">{{ listError }}</div>
            <div v-else-if="rows.length === 0" class="p-8 text-center text-sm text-slate-500" data-testid="wo-empty-state">
                Belum ada Work Order dalam cakupan penugasan Anda.
            </div>
            <div v-else class="overflow-x-auto">
                <table class="min-w-full divide-y divide-slate-200 text-sm" data-testid="wo-table">
                    <thead class="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-600">
                        <tr>
                            <th class="px-4 py-3">Nomor WO</th>
                            <th class="px-4 py-3">Produk (Snapshot)</th>
                            <th class="px-4 py-3">Gudang</th>
                            <th class="px-4 py-3 text-right">Target</th>
                            <th class="px-4 py-3">Status</th>
                            <th class="px-4 py-3 text-right">Aksi</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100 bg-white">
                        <tr v-for="row in rows" :key="row.id" class="hover:bg-slate-50/70" :data-testid="`wo-row-${row.id}`">
                            <td class="px-4 py-3">
                                <div class="font-semibold text-slate-900">{{ row.wo_number }}</div>
                                <div class="text-xs text-slate-500" :data-testid="`wo-row-bom-rev-${row.id}`">{{ formatBomRevisionLabel(row.bom_revision) }} · v{{ row.version }}</div>
                            </td>
                            <td class="px-4 py-3">
                                <div class="font-medium text-slate-900">{{ row.product_item_code }}</div>
                                <div class="text-xs text-slate-500">{{ row.product_item_name }}</div>
                            </td>
                            <td class="px-4 py-3 text-slate-700">
                                {{ row.warehouse?.code || `#${row.warehouse_id}` }} — {{ row.warehouse?.name || '-' }}
                            </td>
                            <td class="px-4 py-3 text-right font-medium tabular-nums text-slate-900" :data-testid="`wo-row-target-${row.id}`">
                                {{ formatStockQuantity(row.target_quantity, row.product_unit_code || '') }}
                            </td>
                            <td class="px-4 py-3">
                                <span :class="['inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', getWoStatusMeta(row.status).badgeClass]">
                                    {{ getWoStatusMeta(row.status).label }}
                                </span>
                            </td>
                            <td class="px-4 py-3 text-right">
                                <button
                                    type="button"
                                    class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50"
                                    :data-testid="`wo-detail-btn-${row.id}`"
                                    @click="openDetail(row.id)"
                                >
                                    <Eye class="size-3.5" /> Detail
                                </button>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>

            <!-- Pagination -->
            <div v-if="meta.last_page > 1" class="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-xs text-slate-600">
                <span>Menampilkan {{ meta.from }}–{{ meta.to }} dari {{ meta.total }}</span>
                <div class="flex gap-2">
                    <button
                        type="button"
                        class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium disabled:opacity-40"
                        :disabled="meta.current_page <= 1"
                        data-testid="wo-prev-page"
                        @click="fetchWorkOrders(meta.current_page - 1)"
                    >
                        Sebelumnya
                    </button>
                    <button
                        type="button"
                        class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium disabled:opacity-40"
                        :disabled="meta.current_page >= meta.last_page"
                        data-testid="wo-next-page"
                        @click="fetchWorkOrders(meta.current_page + 1)"
                    >
                        Berikutnya
                    </button>
                </div>
            </div>
        </div>

        <WorkOrderFormModal
            :open="formOpen"
            :company-id="companyId"
            :user-id="userId"
            :auth-store="authStore"
            :editing-work-order="editingWorkOrder"
            :require-bom-switch-notice="requireBomSwitchNotice"
            @close="formOpen = false"
            @saved="handleSaved"
            @pending-changed="syncPending"
            @conflict-reload="handleConflictReload"
            @scope-lost="handleScopeLost"
        />

        <WorkOrderDetailModal
            :open="detailOpen"
            :company-id="companyId"
            :user-id="userId"
            :auth-store="authStore"
            :work-order="detailWorkOrder"
            :can-view-boms="canViewBoms"
            @close="closeDetailModal"
            @edit="openEditModal"
            @updated="handleDetailUpdated"
            @reload="openDetail"
            @operational-reload="handleOperationalReload"
            @scope-lost="handleScopeLost"
        />
    </section>
</template>
