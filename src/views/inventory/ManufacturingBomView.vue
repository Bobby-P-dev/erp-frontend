<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useRoute } from 'vue-router'
import { Layers, Plus, RefreshCw, AlertCircle, Building2, Eye } from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import BomFormModal from '../../components/inventory/manufacturing/BomFormModal.vue'
import BomDetailModal from '../../components/inventory/manufacturing/BomDetailModal.vue'
import { useAuthStore } from '../../stores/auth.js'
import { searchCompanies } from '../../services/companyServices.js'
import {
    canViewManufacturingBoms,
    canManageManufacturingBomDraft,
    canManageManufacturingBomStatus,
    canLookupInventoryCatalog,
    isSuperAdminInternalEmployee,
    listManufacturingBoms,
    getManufacturingBom,
    createManufacturingBom,
    listCatalogStockItems,
} from '../../services/manufacturingServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { formatStockQuantity } from '../../utils/stockQuantity.js'
import {
    getBomStatusMeta,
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

const route = useRoute()
const authStore = useAuthStore()

const userId = computed(() => authStore.user?.id ?? null)
const canView = computed(() => canViewManufacturingBoms(authStore))
const canManageDraft = computed(() => canManageManufacturingBomDraft(authStore))
const canManageStatus = computed(() => canManageManufacturingBomStatus(authStore))
const canLookup = computed(() => canLookupInventoryCatalog(authStore))
const isSuperAdmin = computed(() => isSuperAdminInternalEmployee(authStore))

const ownCompanyId = computed(() => {
    const raw = authStore.user?.employee?.company_id ?? authStore.user?.company_id ?? null
    return parsePositiveSafeId(raw)
})

const companies = ref([])
const companyId = ref('')
const stockItems = ref([])
const catalogDeniedMessage = ref('')

const filters = ref({
    status: '',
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
const editingBom = ref(null)
const detailOpen = ref(false)
const detailBom = ref(null)

const pendingCreate = ref(null)
const retryingPending = ref(false)
const pendingReplayError = ref('')

let listSeq = 0
let detailSeq = 0
let catalogSeq = 0
let contextEpoch = 0
let unsubscribeSync = () => {}

function isSameContext(reqUserId, reqCompanyId, reqEpoch) {
    return reqEpoch === contextEpoch
        && parsePositiveSafeId(companyId.value) === reqCompanyId
        && parsePositiveSafeId(userId.value) === reqUserId
}

function syncPending() {
    pendingCreate.value = loadPendingCreate(userId.value, companyId.value, 'bom')
    if (!pendingCreate.value) pendingReplayError.value = ''
}

function bindPendingSync() {
    unsubscribeSync()
    unsubscribeSync = subscribePendingCreateSync(userId.value, companyId.value, 'bom', (record) => {
        pendingCreate.value = record
        if (!record) pendingReplayError.value = ''
    })
    syncPending()
}

async function fetchCatalogOptions() {
    const cid = parsePositiveSafeId(companyId.value)
    stockItems.value = []
    catalogDeniedMessage.value = ''
    if (!cid) return
    if (!canLookup.value) {
        catalogDeniedMessage.value = 'Izin baca master gudang (warehouse-master.read) diperlukan untuk memuat pilihan item stok.'
        return
    }
    const seq = ++catalogSeq
    try {
        const res = await listCatalogStockItems(cid, { per_page: 100, page: 1 })
        if (seq !== catalogSeq) return
        stockItems.value = res.data
    } catch (err) {
        if (seq !== catalogSeq) return
        const parsed = extractApiError(err, 'Gagal memuat daftar item stok.')
        catalogDeniedMessage.value = parsed.status === 403
            ? 'Akses katalog item stok ditolak (403). Diperlukan izin warehouse-master.read.'
            : parsed.message
    }
}

async function fetchBoms(page = filters.value.page) {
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
        const res = await listManufacturingBoms(cid, {
            status: filters.value.status,
            product_stock_item_id: filters.value.product_stock_item_id,
            per_page: filters.value.per_page,
            page,
        })
        if (seq !== listSeq) return
        rows.value = res.data
        meta.value = res.meta
    } catch (err) {
        if (seq !== listSeq) return
        const parsed = extractApiError(err, 'Gagal memuat daftar BOM.')
        if (parsed.status === 403) {
            accessDenied.value = true
            rows.value = []
        }
        listError.value = parsed.message
    } finally {
        if (seq === listSeq) loading.value = false
    }
}

async function openDetail(bomIdOrEvent) {
    const bomId = typeof bomIdOrEvent === 'object' && bomIdOrEvent !== null ? bomIdOrEvent.bomId : bomIdOrEvent
    const expectedCompanyId = typeof bomIdOrEvent === 'object' && bomIdOrEvent !== null ? bomIdOrEvent.companyId : null
    const cid = parsePositiveSafeId(companyId.value)
    if (!cid || (expectedCompanyId && Number(expectedCompanyId) !== cid)) return
    const reqEpoch = contextEpoch
    const seq = ++detailSeq
    try {
        const record = await getManufacturingBom(cid, bomId)
        if (seq !== detailSeq || reqEpoch !== contextEpoch || parsePositiveSafeId(companyId.value) !== cid) return
        detailBom.value = record
        detailOpen.value = true
    } catch (err) {
        if (seq !== detailSeq || reqEpoch !== contextEpoch || parsePositiveSafeId(companyId.value) !== cid) return
        const parsed = extractApiError(err, 'Gagal memuat detail BOM.')
        if (parsed.status === 403 || parsed.status === 404) {
            detailOpen.value = false
            detailBom.value = null
            fetchBoms(filters.value.page)
        }
        showError('Gagal membuka detail BOM', parsed.message)
    }
}

function openCreateModal() {
    detailSeq++
    editingBom.value = null
    formOpen.value = true
}

function openEditModal(bom) {
    detailSeq++
    detailOpen.value = false
    editingBom.value = bom
    formOpen.value = true
}

async function handleSaved({ bom, companyId: reqCompanyId }) {
    const reqEpoch = contextEpoch
    const reqUserId = parsePositiveSafeId(userId.value)
    const cid = parsePositiveSafeId(reqCompanyId ?? companyId.value)
    if (!isSameContext(reqUserId, cid, reqEpoch)) return
    await fetchBoms(1)
    if (!isSameContext(reqUserId, cid, reqEpoch)) return
    if (bom?.id) {
        detailBom.value = bom
        detailOpen.value = true
    }
}

async function handleDetailUpdated(payload) {
    const updated = payload?.bom ?? payload
    const cid = parsePositiveSafeId(payload?.companyId ?? companyId.value)
    const reqEpoch = contextEpoch
    const reqUserId = parsePositiveSafeId(userId.value)
    if (!isSameContext(reqUserId, cid, reqEpoch)) return
    detailBom.value = updated
    await fetchBoms(filters.value.page)
}

async function handleConflictReload(bomId) {
    const reqEpoch = contextEpoch
    const reqUserId = parsePositiveSafeId(userId.value)
    const cid = parsePositiveSafeId(companyId.value)
    formOpen.value = false
    await openDetail(bomId)
    if (!isSameContext(reqUserId, cid, reqEpoch)) return
    await fetchBoms(filters.value.page)
}

function handleScopeLost(event = {}) {
    if (event?.companyId && Number(event.companyId) !== parsePositiveSafeId(companyId.value)) return
    detailOpen.value = false
    detailBom.value = null
    formOpen.value = false
    editingBom.value = null
    fetchBoms(filters.value.page)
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
        const result = await createManufacturingBom(reqCompanyId, reqPayload)
        clearPendingCreate(reqUserId, reqCompanyId, 'bom', {
            expectedClientRequestId: reqUuid,
        })
        syncPending()
        if (!isSameContext(reqUserId, reqCompanyId, reqEpoch)) return

        pendingReplayError.value = ''
        const revLabel = formatBomRevisionLabel(result.data.revision)
        showSuccess(
            result.status === 200 ? `${revLabel} dipulihkan (Replay)` : `${revLabel} berhasil dibuat`,
            `${revLabel} terkonfirmasi dengan UUID asli.`
        )
        await fetchBoms(1)
        if (!isSameContext(reqUserId, reqCompanyId, reqEpoch)) return
        detailBom.value = result.data
        detailOpen.value = true
    } catch (err) {
        const parsed = extractApiError(err, 'Gagal mengulang pengiriman draft BOM.')
        if (!shouldClearPendingCreateOnError(parsed, { hasPriorUncertainAttempt: true })) {
            markPendingCreateUncertain(reqUserId, reqCompanyId, 'bom', reqUuid)
        } else {
            clearPendingCreate(reqUserId, reqCompanyId, 'bom', {
                expectedClientRequestId: reqUuid,
            })
        }
        syncPending()
        if (!isSameContext(reqUserId, reqCompanyId, reqEpoch)) return
        if (isUnknownManufacturingOutcome(parsed)) {
            pendingReplayError.value = 'Respons server masih belum pasti. UUID dan payload asli tetap dipertahankan untuk percobaan ulang.'
            showError('Pengiriman ulang belum terkonfirmasi', pendingReplayError.value)
        } else if (isReplayAccessBlockedOutcome(parsed)) {
            pendingReplayError.value = `Pengiriman ulang tertahan oleh akses/cakupan (${parsed.status}): ${parsed.message} Draft BOM awal mungkin sudah tersimpan di server, sehingga pemulihan pending (UUID & payload asli) tetap dipertahankan dan pembuatan draft baru tetap diblokir sampai akses dipulihkan.`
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
    catalogSeq++
    pendingReplayError.value = ''
    detailOpen.value = false
    detailBom.value = null
    formOpen.value = false
    editingBom.value = null
    filters.value = { status: '', product_stock_item_id: '', per_page: 25, page: 1 }
    bindPendingSync()
    fetchCatalogOptions()
    fetchBoms(1)
})

function resolveTargetCompanyId() {
    const queryCid = parsePositiveSafeId(route.query?.company_id)
    if (isSuperAdmin.value && queryCid && companies.value.some((c) => Number(c.id) === queryCid)) {
        return queryCid
    }
    return ownCompanyId.value || companies.value[0]?.id || null
}

async function openDeepLinkedBomFromQuery() {
    const queryBomId = parsePositiveSafeId(route.query?.bom_id)
    if (!queryBomId) return
    const activeCid = parsePositiveSafeId(companyId.value)
    if (!activeCid) return
    const queryCid = parsePositiveSafeId(route.query?.company_id)
    if (queryCid && queryCid !== activeCid) return
    await openDetail({ bomId: queryBomId, companyId: activeCid })
}

watch(
    () => [route.query?.company_id, route.query?.bom_id],
    async ([nextQueryCid, nextQueryBomId]) => {
        if (!companyId.value) return
        const targetBomId = parsePositiveSafeId(nextQueryBomId)
        if (!targetBomId) return
        const requestedCid = parsePositiveSafeId(nextQueryCid)
        if (isSuperAdmin.value && requestedCid && companies.value.some((c) => Number(c.id) === requestedCid) && String(requestedCid) !== String(companyId.value)) {
            companyId.value = String(requestedCid)
            await nextTick()
        }
        await openDeepLinkedBomFromQuery()
    }
)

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
    const defaultCid = resolveTargetCompanyId()
    companyId.value = defaultCid ? String(defaultCid) : ''
    if (companyId.value) {
        await nextTick()
        await openDeepLinkedBomFromQuery()
    }
})

onBeforeUnmount(() => {
    unsubscribeSync()
})
</script>

<template>
    <section class="space-y-6 pb-8">
        <BaseBreadcrumb :items="[{ label: 'Inventory', to: { name: 'user.inventory' } }, { label: 'Bill of Materials (BOM)' }]" />

        <div class="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 sm:flex-row sm:items-center sm:p-6">
            <div>
                <p class="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-blue-700">
                    <Layers class="size-4" /> Manufaktur · BOM
                </p>
                <h1 class="mt-1 text-2xl font-semibold tracking-tight text-slate-900">Bill of Materials (BOM)</h1>
                <p class="mt-1 text-sm text-slate-500">Kelola resep produksi satu tingkat, revisi aktif, dan histori komposisi bahan.</p>
            </div>

            <div class="flex flex-wrap items-center gap-2.5">
                <div v-if="isSuperAdmin && companies.length > 0" class="flex items-center gap-1.5">
                    <Building2 class="size-4 text-slate-400" />
                    <select
                        v-model="companyId"
                        class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
                        aria-label="Pilih perusahaan"
                        data-testid="bom-company-select"
                    >
                        <option v-for="c in companies" :key="c.id" :value="String(c.id)">{{ c.code }} — {{ c.name }}</option>
                    </select>
                </div>

                <button
                    v-if="canManageDraft"
                    type="button"
                    class="inline-flex items-center gap-2 rounded-xl bg-[#014BAA] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#013C89]"
                    data-testid="bom-create-btn"
                    @click="openCreateModal"
                >
                    <Plus class="size-4" /> Buat BOM
                </button>
            </div>
        </div>

        <!-- Pending Create Recovery Banner -->
        <div
            v-if="pendingCreate"
            class="flex flex-col justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 sm:flex-row sm:items-center"
            data-testid="bom-pending-recovery-banner"
        >
            <div class="flex items-start gap-2.5 text-xs text-amber-900">
                <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                <div>
                    <p class="font-semibold">Pengiriman Draft BOM Sebelumnya Belum Terkonfirmasi</p>
                    <p class="mt-0.5">
                        UUID: <code>{{ pendingCreate.clientRequestId }}</code>
                        <span v-if="pendingCreate.summary?.productLabel"> · {{ pendingCreate.summary.productLabel }}</span>
                    </p>
                    <p v-if="pendingReplayError" class="mt-1 text-rose-700" data-testid="bom-pending-replay-error">
                        {{ pendingReplayError }}
                    </p>
                </div>
            </div>
            <div class="flex flex-wrap gap-2">
                <button
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50"
                    :disabled="retryingPending"
                    data-testid="bom-retry-pending-btn"
                    @click="retryPendingCreate"
                >
                    <RefreshCw class="size-3.5" /> {{ retryingPending ? 'Mengulang...' : 'Ulangi Kirim (UUID Asli)' }}
                </button>
            </div>
        </div>

        <!-- Filters -->
        <div class="grid grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-4">
            <div>
                <label class="block text-xs font-medium text-slate-600">Status</label>
                <select
                    v-model="filters.status"
                    class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    data-testid="bom-filter-status"
                    @change="fetchBoms(1)"
                >
                    <option value="">Semua Status</option>
                    <option value="draft">Draft</option>
                    <option value="active">Aktif</option>
                    <option value="retired">Pensiun</option>
                </select>
            </div>
            <div>
                <label class="block text-xs font-medium text-slate-600">Produk</label>
                <select
                    v-model="filters.product_stock_item_id"
                    class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    data-testid="bom-filter-product"
                    @change="fetchBoms(1)"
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
                    @change="fetchBoms(1)"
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
                    @click="fetchBoms(filters.page)"
                >
                    <RefreshCw class="size-4" /> Muat Ulang
                </button>
            </div>
        </div>

        <!-- Table -->
        <div class="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            <div v-if="loading" class="p-8 text-center text-sm text-slate-500">Memuat daftar BOM...</div>
            <div v-else-if="accessDenied" class="p-8 text-center text-sm text-rose-700" data-testid="bom-access-denied">
                Akses ke daftar BOM perusahaan ini ditolak (403).
            </div>
            <div v-else-if="listError" class="p-8 text-center text-sm text-rose-700">{{ listError }}</div>
            <div v-else-if="rows.length === 0" class="p-8 text-center text-sm text-slate-500" data-testid="bom-empty-state">
                Belum ada BOM sesuai filter yang dipilih.
            </div>
            <div v-else class="overflow-x-auto">
                <table class="min-w-full divide-y divide-slate-200 text-sm" data-testid="bom-table">
                    <thead class="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-600">
                        <tr>
                            <th class="px-4 py-3">Produk</th>
                            <th class="px-4 py-3">Revisi</th>
                            <th class="px-4 py-3 text-right">Kuantitas Dasar</th>
                            <th class="px-4 py-3">Status</th>
                            <th class="px-4 py-3 text-right">Aksi</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100 bg-white">
                        <tr v-for="row in rows" :key="row.id" class="hover:bg-slate-50/70" :data-testid="`bom-row-${row.id}`">
                            <td class="px-4 py-3">
                                <div class="font-medium text-slate-900">{{ row.product_stock_item?.item?.code || `#${row.product_stock_item_id}` }}</div>
                                <div class="text-xs text-slate-500">{{ row.product_stock_item?.item?.name || '-' }}</div>
                            </td>
                            <td class="px-4 py-3 font-medium text-slate-800" :data-testid="`bom-row-revision-${row.id}`">{{ formatBomRevisionLabel(row.revision) }}</td>
                            <td class="px-4 py-3 text-right tabular-nums text-slate-800" :data-testid="`bom-row-base-qty-${row.id}`">
                                {{ formatStockQuantity(row.base_output_quantity, row.product_unit?.code || '') }}
                            </td>
                            <td class="px-4 py-3">
                                <span :class="['inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', getBomStatusMeta(row.status).badgeClass]">
                                    {{ getBomStatusMeta(row.status).label }}
                                </span>
                            </td>
                            <td class="px-4 py-3 text-right">
                                <button
                                    type="button"
                                    class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50"
                                    :data-testid="`bom-detail-btn-${row.id}`"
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
                        data-testid="bom-prev-page"
                        @click="fetchBoms(meta.current_page - 1)"
                    >
                        Sebelumnya
                    </button>
                    <button
                        type="button"
                        class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium disabled:opacity-40"
                        :disabled="meta.current_page >= meta.last_page"
                        data-testid="bom-next-page"
                        @click="fetchBoms(meta.current_page + 1)"
                    >
                        Berikutnya
                    </button>
                </div>
            </div>
        </div>

        <BomFormModal
            :open="formOpen"
            :company-id="companyId"
            :user-id="userId"
            :auth-store="authStore"
            :editing-bom="editingBom"
            :initial-stock-items="stockItems"
            :catalog-denied-message="catalogDeniedMessage"
            @close="formOpen = false"
            @saved="handleSaved"
            @pending-changed="syncPending"
            @conflict-reload="handleConflictReload"
            @scope-lost="handleScopeLost"
        />

        <BomDetailModal
            :open="detailOpen"
            :company-id="companyId"
            :bom="detailBom"
            :can-manage-draft="canManageDraft"
            :can-manage-status="canManageStatus"
            @close="detailOpen = false"
            @edit="openEditModal"
            @updated="handleDetailUpdated"
            @reload="openDetail"
            @scope-lost="handleScopeLost"
        />
    </section>
</template>
