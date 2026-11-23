<script setup>
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Plus, Trash2, AlertCircle, RefreshCw, ArrowLeftRight, ArrowLeft, RotateCw } from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
import SearchableSelect from '../../components/ui/SearchableSelect.vue'
import { useAuthStore } from '../../stores/auth.js'
import { listWarehouses, listWarehouseLocations } from '../../services/warehouseMasterServices.js'
import {
    listStockItems,
    listStockBalances,
    createStockTransfer,
    extractApiError,
    isUnknownTransferOutcome,
    savePendingTransferSnapshot,
    loadPendingTransferSnapshot,
    clearPendingTransferSnapshot,
    getSourceBalancePairKey,
    parseSingleSourceBalanceResponse,
} from '../../services/stockInventoryServices.js'
import {
    normalizeQuantityInput,
    formatStockQuantity,
    formatEntityLabel,
    formatLocationType,
} from '../../utils/stockQuantity.js'
import { generateUuidV4 } from '../../utils/uuid.js'
import { showSuccess } from '../../utils/swal.js'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const currentUserId = computed(() =>
    Number(authStore.user?.id ?? authStore.profile?.user_id ?? authStore.profile?.id ?? 0)
)
const ownCompanyId = computed(() =>
    (authStore.user?.employee ?? authStore.profile)?.company?.id
    ?? (authStore.user?.employee ?? authStore.profile)?.company_id
    ?? ''
)
const companyId = computed(() => Number(route.query.company_id || ownCompanyId.value || 0))

const warehouses = ref([])
const locations = ref([])
const trackedItems = ref([])
const trackedItemsById = ref(new Map())
const sourceBalanceStates = ref(new Map())

const loadingInit = ref(false)
const locationsLoading = ref(false)
const itemsLoading = ref(false)
const submitting = ref(false)

const clientRequestId = ref(generateUuidV4())
const pendingSnapshot = ref(null)
const outcomeState = ref('idle') // 'idle' | 'unknown' | 'retry_rejected' | 'rejected' | 'storage_error'

const form = ref({
    warehouse_id: '',
    source_location_id: '',
    destination_location_id: '',
    lines: [],
})

const fieldErrors = ref({})
const generalError = ref('')
const outcomeNotice = ref('')
const retryRejectedStatus = ref(null)
const retryRejectionDetail = ref('')

let workspaceInitRequest = 0
let activeFormGeneration = 0
let hydratingGeneration = null
let isComponentActive = true
let locationRequest = 0
let itemSearchRequest = 0
let balanceScopeEpoch = 0
const pairRequestSeq = new Map()

const activeWarehouses = computed(() => warehouses.value.filter((wh) => wh.is_active))
const activeLocations = computed(() => locations.value.filter((loc) => loc.is_active))
const destinationLocations = computed(() =>
    activeLocations.value.filter((loc) => Number(loc.id) !== Number(form.value.source_location_id))
)
const hasPendingSnapshot = computed(() => Boolean(pendingSnapshot.value))
const isLocked = computed(() => submitting.value || hasPendingSnapshot.value)

const displayWarehouses = computed(() => {
    const list = [...activeWarehouses.value]
    const snapshotWarehouseId = pendingSnapshot.value?.payload?.warehouse_id
    if (snapshotWarehouseId && !list.some((wh) => Number(wh.id) === Number(snapshotWarehouseId))) {
        const existing = warehouses.value.find((wh) => Number(wh.id) === Number(snapshotWarehouseId))
        list.push(existing || {
            id: Number(snapshotWarehouseId),
            code: `#${snapshotWarehouseId}`,
            name: `Gudang #${snapshotWarehouseId} (Snapshot)`,
            is_active: false,
        })
    }
    return list
})

const displaySourceLocations = computed(() => {
    const list = [...activeLocations.value]
    const snapshotSourceId = pendingSnapshot.value?.payload?.source_location_id
    if (snapshotSourceId && !list.some((loc) => Number(loc.id) === Number(snapshotSourceId))) {
        const existing = locations.value.find((loc) => Number(loc.id) === Number(snapshotSourceId))
        list.push(existing || {
            id: Number(snapshotSourceId),
            code: `#${snapshotSourceId}`,
            name: `Lokasi #${snapshotSourceId} (Snapshot)`,
            type: null,
            is_active: false,
        })
    }
    return list
})

const displayDestinationLocations = computed(() => {
    const list = [...destinationLocations.value]
    const snapshotDestId = pendingSnapshot.value?.payload?.destination_location_id
    if (snapshotDestId && !list.some((loc) => Number(loc.id) === Number(snapshotDestId))) {
        const existing = locations.value.find((loc) => Number(loc.id) === Number(snapshotDestId))
        list.push(existing || {
            id: Number(snapshotDestId),
            code: `#${snapshotDestId}`,
            name: `Lokasi #${snapshotDestId} (Snapshot)`,
            type: null,
            is_active: false,
        })
    }
    return list
})

const selectedSourceLocation = computed(() =>
    displaySourceLocations.value.find((loc) => Number(loc.id) === Number(form.value.source_location_id))
)
const selectedDestinationLocation = computed(() =>
    displayDestinationLocations.value.find((loc) => Number(loc.id) === Number(form.value.destination_location_id))
)

const itemOptions = computed(() => {
    const options = trackedItems.value.map((entry) => ({
        value: entry.item.id,
        label: formatEntityLabel(entry.item, 'Barang'),
        subtitle: `Satuan: ${entry.unit?.code || '-'} • ${entry.allows_fraction ? 'Desimal (4 digit)' : 'Bilangan bulat'}`,
    }))

    const snapshotLines = pendingSnapshot.value?.payload?.lines || []
    for (const line of snapshotLines) {
        const itemId = Number(line.item_id)
        if (!options.some((opt) => Number(opt.value) === itemId)) {
            options.push({
                value: itemId,
                label: `Barang #${itemId}`,
                subtitle: `Satuan #${line.unit_id} • Data snapshot tersimpan`,
            })
        }
    }

    return options
})

const snapshotSummary = computed(() => {
    if (!pendingSnapshot.value) return null
    const payload = pendingSnapshot.value.payload
    const wh = warehouses.value.find((w) => Number(w.id) === Number(payload.warehouse_id))
    const src = locations.value.find((l) => Number(l.id) === Number(payload.source_location_id))
    const dst = locations.value.find((l) => Number(l.id) === Number(payload.destination_location_id))

    const warehouseLabel = wh
        ? `${wh.code} — ${wh.name}${wh.is_active ? '' : ' (Nonaktif)'}`
        : `Gudang #${payload.warehouse_id}`
    const sourceLabel = src
        ? `${src.code} — ${src.name}${src.is_active ? '' : ' (Nonaktif)'}`
        : `Lokasi #${payload.source_location_id}`
    const destinationLabel = dst
        ? `${dst.code} — ${dst.name}${dst.is_active ? '' : ' (Nonaktif)'}`
        : `Lokasi #${payload.destination_location_id}`

    const lines = payload.lines.map((line) => {
        const entry = trackedItemsById.value.get(Number(line.item_id))
        const unitCode = entry?.unit?.code || ''
        const unitFallback = entry?.unit?.name || `Satuan #${line.unit_id}`
        return {
            item_id: line.item_id,
            unit_id: line.unit_id,
            itemLabel: entry ? formatEntityLabel(entry.item, 'Barang') : `Barang #${line.item_id}`,
            quantityLabel: unitCode
                ? formatStockQuantity(line.quantity, unitCode)
                : `${formatStockQuantity(line.quantity)} (${unitFallback})`,
        }
    })

    return {
        clientRequestId: payload.client_request_id,
        warehouseLabel,
        sourceLabel,
        destinationLabel,
        lines,
    }
})

function createEmptyLine() {
    return {
        key: `${Date.now()}-${Math.random()}`,
        item_id: '',
        unit_id: '',
        unit_label: '',
        allows_fraction: true,
        quantity: '',
    }
}

function addLine() {
    if (isLocked.value) return
    form.value.lines.push(createEmptyLine())
}

function removeLine(index) {
    if (isLocked.value || form.value.lines.length <= 1) return
    const [removed] = form.value.lines.splice(index, 1)
    if (removed?.item_id) {
        pruneUnusedPairState(removed.item_id)
    }
}

function handleItemSelect(line, itemId) {
    if (isLocked.value) return
    const prevItemId = Number(line.item_id || 0)
    const entry = trackedItemsById.value.get(Number(itemId))
    line.item_id = itemId ? Number(itemId) : ''
    if (entry) {
        line.unit_id = Number(entry.unit.id)
        line.unit_label = entry.unit?.code || entry.unit?.name || `Unit #${entry.unit.id}`
        line.allows_fraction = Boolean(entry.allows_fraction)
    } else {
        line.unit_id = ''
        line.unit_label = ''
        line.allows_fraction = true
    }

    if (prevItemId && prevItemId !== Number(line.item_id || 0)) {
        pruneUnusedPairState(prevItemId)
    }
    if (line.item_id && form.value.source_location_id) {
        void fetchSourceBalanceForPair(form.value.source_location_id, line.item_id)
    }
}

function buildFormLinesFromSnapshot(lines) {
    return lines.map((line, index) => {
        const entry = trackedItemsById.value.get(Number(line.item_id))
        return {
            key: `snapshot-${index}-${line.item_id}`,
            item_id: Number(line.item_id),
            unit_id: Number(line.unit_id),
            unit_label: entry?.unit?.code || entry?.unit?.name || `Satuan #${line.unit_id}`,
            allows_fraction: entry ? Boolean(entry.allows_fraction) : true,
            quantity: String(line.quantity),
        }
    })
}

async function searchItems(query = '', { companyId: explicitCompanyId, generation = activeFormGeneration } = {}) {
    const req = ++itemSearchRequest
    const targetCompanyId = Number(explicitCompanyId ?? companyId.value)
    const requestGeneration = generation
    const isCurrent = () => (
        isComponentActive
        && req === itemSearchRequest
        && requestGeneration === activeFormGeneration
        && Number(companyId.value) === targetCompanyId
    )
    if (!targetCompanyId) return
    itemsLoading.value = true
    try {
        const res = await listStockItems(targetCompanyId, { search: query || undefined })
        if (!isCurrent()) return
        const entries = res.data || []
        for (const entry of entries) {
            trackedItemsById.value.set(Number(entry.item.id), entry)
        }
        trackedItems.value = Array.from(trackedItemsById.value.values())
    } catch {
        // Keep cached options
    } finally {
        if (isCurrent()) itemsLoading.value = false
    }
}

async function loadLocations(warehouseId, { preserveSelection = false, companyId: explicitCompanyId, generation = activeFormGeneration } = {}) {
    const req = ++locationRequest
    const targetCompanyId = Number(explicitCompanyId ?? companyId.value)
    const requestGeneration = generation
    const isCurrent = () => (
        isComponentActive
        && req === locationRequest
        && requestGeneration === activeFormGeneration
        && Number(companyId.value) === targetCompanyId
    )
    locations.value = []
    if (!preserveSelection) {
        form.value.source_location_id = ''
        form.value.destination_location_id = ''
        resetSourceBalanceScope()
    }
    if (!warehouseId || !targetCompanyId) {
        locationsLoading.value = false
        return
    }
    locationsLoading.value = true
    try {
        const list = await listWarehouseLocations(targetCompanyId, warehouseId)
        if (isCurrent()) locations.value = list || []
    } catch {
        if (isCurrent()) locations.value = []
    } finally {
        if (isCurrent()) locationsLoading.value = false
    }
}

function setSourceBalanceState(key, state) {
    const next = new Map(sourceBalanceStates.value)
    next.set(key, state)
    sourceBalanceStates.value = next
}

function resetSourceBalanceScope() {
    balanceScopeEpoch += 1
    pairRequestSeq.clear()
    sourceBalanceStates.value = new Map()
}

function pruneUnusedPairState(itemId, locationId = form.value.source_location_id) {
    const targetItemId = Number(itemId)
    if (!targetItemId) return
    const stillUsed = form.value.lines.some((l) => Number(l.item_id) === targetItemId)
    if (stillUsed) return

    const key = getSourceBalancePairKey(locationId, targetItemId)
    if (!key) return
    pairRequestSeq.set(key, (pairRequestSeq.get(key) || 0) + 1)
    if (sourceBalanceStates.value.has(key)) {
        const next = new Map(sourceBalanceStates.value)
        next.delete(key)
        sourceBalanceStates.value = next
    }
}

async function fetchSourceBalanceForPair(
    locationId,
    itemId,
    {
        force = false,
        companyId: explicitCompanyId,
        warehouseId: explicitWarehouseId,
        generation = activeFormGeneration,
    } = {},
) {
    const key = getSourceBalancePairKey(locationId, itemId)
    const targetUserId = Number(currentUserId.value)
    const targetCompanyId = Number(explicitCompanyId ?? companyId.value)
    const targetWarehouseId = Number(explicitWarehouseId ?? form.value.warehouse_id)
    const targetLocationId = Number(locationId)
    const targetItemId = Number(itemId)
    if (!key || !targetCompanyId || !targetWarehouseId) return

    const existing = sourceBalanceStates.value.get(key)
    if (!force && existing && (existing.status === 'loading' || existing.status === 'loaded')) {
        return
    }

    const requestGeneration = generation
    const requestScopeEpoch = balanceScopeEpoch
    const pairReqId = (pairRequestSeq.get(key) || 0) + 1
    pairRequestSeq.set(key, pairReqId)

    const isCurrent = () => (
        isComponentActive
        && requestGeneration === activeFormGeneration
        && requestScopeEpoch === balanceScopeEpoch
        && pairRequestSeq.get(key) === pairReqId
        && Number(currentUserId.value) === targetUserId
        && Number(companyId.value) === targetCompanyId
        && Number(form.value.warehouse_id) === targetWarehouseId
        && Number(form.value.source_location_id) === targetLocationId
        && form.value.lines.some((l) => Number(l.item_id) === targetItemId)
    )

    setSourceBalanceState(key, {
        status: 'loading',
        hasRow: false,
        quantity: null,
        unit: '',
    })

    try {
        const res = await listStockBalances(targetCompanyId, {
            warehouse_location_id: targetLocationId,
            item_id: targetItemId,
            available_only: 0,
        })
        if (!isCurrent()) return

        const parsed = parseSingleSourceBalanceResponse(res, {
            locationId: targetLocationId,
            itemId: targetItemId,
        })
        if (!parsed) {
            setSourceBalanceState(key, {
                status: 'error',
                hasRow: false,
                quantity: null,
                unit: '',
            })
            return
        }

        setSourceBalanceState(key, {
            status: 'loaded',
            hasRow: parsed.hasRow,
            quantity: parsed.quantity,
            unit: parsed.unit,
        })
    } catch {
        if (!isCurrent()) return
        setSourceBalanceState(key, {
            status: 'error',
            hasRow: false,
            quantity: null,
            unit: '',
        })
    }
}

function syncActiveLineBalances(locationId, options = {}) {
    if (!locationId) return
    const uniqueItemIds = new Set(
        form.value.lines
            .map((line) => Number(line.item_id))
            .filter((id) => Number.isInteger(id) && id > 0)
    )
    for (const itemId of uniqueItemIds) {
        void fetchSourceBalanceForPair(locationId, itemId, options)
    }
}

function getLineBalanceState(line) {
    const key = getSourceBalancePairKey(form.value.source_location_id, line.item_id)
    if (!key) return null
    return sourceBalanceStates.value.get(key) || {
        status: 'loading',
        hasRow: false,
        quantity: null,
        unit: '',
    }
}

function formatLineBalanceDisplay(line, state) {
    if (!state || state.status !== 'loaded') return ''
    const unit = state.hasRow
        ? (state.unit || line.unit_label || '')
        : (line.unit_label || '')
    return formatStockQuantity(state.hasRow ? state.quantity : '0', unit)
}

function reloadLineBalance(line) {
    if (!form.value.source_location_id || !line.item_id) return
    void fetchSourceBalanceForPair(form.value.source_location_id, line.item_id, { force: true })
}

function getError(field) {
    const val = fieldErrors.value[field]
    return Array.isArray(val) ? val[0] : (val || '')
}

function openTransferHistory() {
    router.push({
        name: 'user.inventory.stock',
        query: { tab: 'history', company_id: companyId.value },
    })
}

async function hydrateFormFromSnapshot(snapshot, initReq, generation) {
    hydratingGeneration = generation
    try {
        clientRequestId.value = snapshot.payload.client_request_id
        form.value = {
            warehouse_id: Number(snapshot.payload.warehouse_id),
            source_location_id: Number(snapshot.payload.source_location_id),
            destination_location_id: Number(snapshot.payload.destination_location_id),
            lines: buildFormLinesFromSnapshot(snapshot.payload.lines),
        }
        await loadLocations(snapshot.payload.warehouse_id, {
            preserveSelection: true,
            companyId: snapshot.companyId,
            generation,
        })
        if (!isComponentActive || initReq !== workspaceInitRequest || generation !== activeFormGeneration) return
        await nextTick()
        if (!isComponentActive || initReq !== workspaceInitRequest || generation !== activeFormGeneration) return
        syncActiveLineBalances(snapshot.payload.source_location_id, {
            companyId: snapshot.companyId,
            warehouseId: snapshot.payload.warehouse_id,
            generation,
        })
    } finally {
        if (hydratingGeneration === generation) {
            hydratingGeneration = null
        }
    }
}

async function initializeWorkspace() {
    const req = ++workspaceInitRequest
    const formGeneration = ++activeFormGeneration
    hydratingGeneration = null
    locationRequest += 1
    itemSearchRequest += 1
    resetSourceBalanceScope()
    locationsLoading.value = false
    itemsLoading.value = false
    submitting.value = false
    fieldErrors.value = {}
    generalError.value = ''
    outcomeNotice.value = ''
    retryRejectedStatus.value = null
    retryRejectionDetail.value = ''

    const targetUserId = Number(currentUserId.value)
    const targetCompanyId = Number(companyId.value)

    if (!targetCompanyId) {
        pendingSnapshot.value = null
        outcomeState.value = 'idle'
        return
    }

    loadingInit.value = true
    warehouses.value = []
    locations.value = []
    trackedItems.value = []
    trackedItemsById.value = new Map()

    let initError = null
    try {
        const [whResult] = await Promise.allSettled([
            listWarehouses(targetCompanyId),
            searchItems('', { companyId: targetCompanyId, generation: formGeneration }),
        ])
        if (!isComponentActive || req !== workspaceInitRequest || formGeneration !== activeFormGeneration) return

        if (whResult.status === 'fulfilled') {
            warehouses.value = whResult.value || []
        } else {
            initError = whResult.reason
        }

        const restored = loadPendingTransferSnapshot(targetUserId, targetCompanyId)
        if (restored) {
            pendingSnapshot.value = restored
            outcomeState.value = 'unknown'
            outcomeNotice.value = 'Hasil pengiriman transfer sebelumnya di tab ini belum diketahui (halaman dimuat ulang atau dibuka kembali sebelum konfirmasi diterima). Klik Coba Lagi untuk mengirim ulang dengan UUID dan rincian yang sama agar tidak terjadi transfer ganda.'
            await hydrateFormFromSnapshot(restored, req, formGeneration)
            return
        }

        pendingSnapshot.value = null
        outcomeState.value = 'idle'
        clientRequestId.value = generateUuidV4()

        const firstActive = activeWarehouses.value[0]
        hydratingGeneration = formGeneration
        try {
            form.value = {
                warehouse_id: firstActive ? Number(firstActive.id) : '',
                source_location_id: '',
                destination_location_id: '',
                lines: [createEmptyLine()],
            }
            await nextTick()
        } finally {
            if (hydratingGeneration === formGeneration) {
                hydratingGeneration = null
            }
        }

        if (!isComponentActive || req !== workspaceInitRequest || formGeneration !== activeFormGeneration) return

        if (firstActive) {
            void loadLocations(Number(firstActive.id), {
                preserveSelection: false,
                companyId: targetCompanyId,
                generation: formGeneration,
            })
        }

        if (initError) {
            generalError.value = extractApiError(initError, 'Gagal memuat data awal transfer.').message
        }
    } finally {
        if (isComponentActive && req === workspaceInitRequest) loadingInit.value = false
    }
}

async function sendTransferPayload(payload, context = {}) {
    const requestUserId = Number(context.userId ?? currentUserId.value)
    const requestCompanyId = Number(context.companyId ?? companyId.value)
    const requestClientRequestId = String(context.clientRequestId ?? payload?.client_request_id ?? '').trim()
    const isRetryAfterUnknown = Boolean(context.isRetryAfterUnknown)
    const requestGeneration = activeFormGeneration

    const isOriginContextStillActive = () => (
        isComponentActive
        && requestGeneration === activeFormGeneration
        && Number(currentUserId.value) === requestUserId
        && Number(companyId.value) === requestCompanyId
        && (!pendingSnapshot.value || pendingSnapshot.value.payload.client_request_id === requestClientRequestId)
    )

    submitting.value = true
    fieldErrors.value = {}
    generalError.value = ''

    try {
        const res = await createStockTransfer(requestCompanyId, payload)
        if ((res.status === 200 || res.status === 201) && res.data?.id) {
            clearPendingTransferSnapshot(requestUserId, requestCompanyId, {
                expectedClientRequestId: requestClientRequestId,
            })

            if (!isOriginContextStillActive()) {
                return
            }

            pendingSnapshot.value = null
            outcomeState.value = 'idle'
            outcomeNotice.value = ''
            retryRejectedStatus.value = null
            retryRejectionDetail.value = ''
            showSuccess(
                res.status === 200 ? 'Transfer Sudah Tercatat (Replay)' : 'Transfer Stok Diposting',
                `Dokumen Transfer #${res.data.id} (Ledger #${res.data.stock_posting_id}) berhasil dicatat.`
            )
            router.push({
                name: 'user.inventory.stock',
                query: { tab: 'balances', company_id: requestCompanyId },
            })
            return
        }

        if (!isOriginContextStillActive()) {
            return
        }

        outcomeState.value = 'unknown'
        retryRejectedStatus.value = null
        retryRejectionDetail.value = ''
        outcomeNotice.value = 'Hasil pengiriman belum diketahui karena respons server tidak memuat nomor dokumen transfer. Klik Coba Lagi dengan UUID yang sama.'
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal memposting transfer stok.')
        if (isUnknownTransferOutcome(parsed)) {
            if (!isOriginContextStillActive()) {
                return
            }

            outcomeState.value = 'unknown'
            retryRejectedStatus.value = null
            retryRejectionDetail.value = ''
            outcomeNotice.value = parsed.isNetworkError
                ? 'Hasil pengiriman belum diketahui (timeout atau koneksi terputus). Transfer mungkin sudah tercatat di server. Klik Coba Lagi untuk mengirim ulang snapshot dengan UUID dan rincian yang sama agar tidak terjadi transfer ganda.'
                : `Hasil pengiriman belum diketahui (server mengembalikan status ${parsed.status}). Transfer mungkin sudah tercatat di server. Klik Coba Lagi untuk mengirim ulang snapshot dengan UUID dan rincian yang sama agar tidak terjadi transfer ganda.`
        } else if (isRetryAfterUnknown || parsed.status === 409) {
            if (!isOriginContextStillActive()) {
                return
            }

            outcomeState.value = 'retry_rejected'
            outcomeNotice.value = ''
            retryRejectedStatus.value = parsed.status
            fieldErrors.value = parsed.status === 422 ? parsed.errors : {}
            if (parsed.status === 401 || parsed.status === 403) {
                retryRejectionDetail.value = `${parsed.message} Pengiriman ulang ditolak karena otorisasi/akses. Snapshot tetap dikunci agar tidak membuat UUID baru; perbaiki sesi/izin atau berikan referensi UUID kepada admin berizin untuk memeriksa daftar dokumen transfer.`
            } else if (parsed.status === 409) {
                retryRejectionDetail.value = `${parsed.message} Snapshot tetap dikunci; berikan referensi UUID di bawah kepada admin berizin untuk memeriksa status dokumen pada daftar transfer / riwayat mutasi.`
            } else {
                retryRejectionDetail.value = `${parsed.message} Pengiriman ulang ditolak oleh server, namun hasil pengiriman awal belum terkonfirmasi. Snapshot tetap dikunci; berikan referensi UUID di bawah kepada admin berizin untuk memeriksa daftar dokumen transfer.`
            }
        } else {
            clearPendingTransferSnapshot(requestUserId, requestCompanyId, {
                expectedClientRequestId: requestClientRequestId,
            })

            if (!isOriginContextStillActive()) {
                return
            }

            pendingSnapshot.value = null
            clientRequestId.value = generateUuidV4()
            outcomeState.value = 'rejected'
            outcomeNotice.value = ''
            retryRejectedStatus.value = null
            retryRejectionDetail.value = ''
            fieldErrors.value = parsed.status === 422 ? parsed.errors : {}
            generalError.value = parsed.message
        }
    } finally {
        if (isOriginContextStillActive()) {
            submitting.value = false
        }
    }
}

async function handleSubmit() {
    if (submitting.value) return

    const requestUserId = Number(currentUserId.value)
    const requestCompanyId = Number(companyId.value)

    if (pendingSnapshot.value) {
        const snapshot = pendingSnapshot.value
        await sendTransferPayload(snapshot.payload, {
            isRetryAfterUnknown: true,
            userId: requestUserId,
            companyId: Number(snapshot.companyId),
            clientRequestId: snapshot.payload.client_request_id,
        })
        return
    }

    fieldErrors.value = {}
    generalError.value = ''

    const clientErrors = {}
    if (!form.value.warehouse_id) clientErrors.warehouse_id = ['Pilih gudang aktif.']
    if (!form.value.source_location_id) clientErrors.source_location_id = ['Pilih lokasi asal aktif.']
    if (!form.value.destination_location_id) clientErrors.destination_location_id = ['Pilih lokasi tujuan aktif.']
    if (form.value.source_location_id && Number(form.value.source_location_id) === Number(form.value.destination_location_id)) {
        clientErrors.destination_location_id = ['Lokasi tujuan harus berbeda dari lokasi asal.']
    }

    const seenItems = new Set()
    const payloadLines = []

    form.value.lines.forEach((line, idx) => {
        if (!line.item_id) {
            clientErrors[`lines.${idx}.item_id`] = ['Pilih barang stok.']
        } else if (seenItems.has(Number(line.item_id))) {
            clientErrors[`lines.${idx}.item_id`] = ['Barang tidak boleh berulang dalam satu dokumen transfer.']
        } else {
            seenItems.add(Number(line.item_id))
        }

        if (!line.unit_id) clientErrors[`lines.${idx}.unit_id`] = ['Satuan stok tidak ditemukan.']

        const norm = normalizeQuantityInput(String(line.quantity ?? ''), { allowsFraction: line.allows_fraction })
        if (!norm.valid) {
            clientErrors[`lines.${idx}.quantity`] = [norm.error]
        } else {
            payloadLines.push({
                item_id: Number(line.item_id),
                unit_id: Number(line.unit_id),
                quantity: norm.value,
            })
        }
    })

    if (Object.keys(clientErrors).length > 0) {
        outcomeState.value = 'rejected'
        fieldErrors.value = clientErrors
        generalError.value = 'Periksa kembali data transfer yang ditandai sebelum mengirim.'
        return
    }

    const payload = {
        client_request_id: clientRequestId.value,
        warehouse_id: Number(form.value.warehouse_id),
        source_location_id: Number(form.value.source_location_id),
        destination_location_id: Number(form.value.destination_location_id),
        lines: payloadLines,
    }

    const saved = savePendingTransferSnapshot(requestUserId, requestCompanyId, payload)
    if (!saved.ok) {
        outcomeState.value = 'storage_error'
        generalError.value = `Transfer belum dikirim karena snapshot pemulihan gagal disimpan di tab browser (${saved.error}). Pastikan sessionStorage aktif lalu coba lagi.`
        return
    }

    pendingSnapshot.value = saved.snapshot
    await sendTransferPayload(saved.snapshot.payload, {
        isRetryAfterUnknown: false,
        userId: requestUserId,
        companyId: saved.snapshot.companyId,
        clientRequestId: saved.snapshot.payload.client_request_id,
    })
}

watch(() => form.value.warehouse_id, (newWh) => {
    if (hydratingGeneration === activeFormGeneration || pendingSnapshot.value) return
    loadLocations(newWh)
})

watch(() => form.value.source_location_id, (newSrc) => {
    if (hydratingGeneration === activeFormGeneration || pendingSnapshot.value) return
    if (newSrc && Number(form.value.destination_location_id) === Number(newSrc)) {
        form.value.destination_location_id = ''
    }
    resetSourceBalanceScope()
    syncActiveLineBalances(newSrc)
})

watch([currentUserId, companyId], async ([newUser, newCompany], [oldUser, oldCompany]) => {
    if (newUser === oldUser && newCompany === oldCompany) return
    await initializeWorkspace()
})

onMounted(async () => {
    isComponentActive = true
    await initializeWorkspace()
})

onUnmounted(() => {
    isComponentActive = false
    hydratingGeneration = null
    activeFormGeneration += 1
    resetSourceBalanceScope()
})
</script>

<template>
    <div class="space-y-6">
        <BaseBreadcrumb />

        <div class="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200/80 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
                <h1 class="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
                    Transfer Stok Dalam Satu Gudang
                </h1>
                <p class="text-xs sm:text-sm text-slate-500 mt-0.5">
                    Pindahkan stok fisik antar lokasi aktif dalam satu gudang secara atomik melalui ledger.
                </p>
            </div>
            <BaseButton
                variant="secondary"
                size="sm"
                @click="router.push({ name: 'user.inventory.stock', query: { tab: 'balances', company_id: companyId } })"
            >
                <ArrowLeft class="w-4 h-4" />
                <span>Kembali ke Workspace</span>
            </BaseButton>
        </div>

        <div v-if="loadingInit" class="bg-white rounded-2xl border border-slate-200 p-12 text-center text-sm text-slate-500">
            <RefreshCw class="w-5 h-5 animate-spin text-blue-600 mx-auto mb-2" />
            <span>Memuat master gudang, lokasi, dan barang stok...</span>
        </div>

        <form v-else @submit.prevent="handleSubmit" class="space-y-6">
            <!-- Unknown Outcome Recovery Banner (Timeout / Missing Response / 5xx / Tab Reload) -->
            <div
                v-if="outcomeState === 'unknown' && snapshotSummary"
                data-testid="transfer-unknown-banner"
                class="rounded-2xl border border-amber-300 bg-amber-50 p-4 sm:p-5 space-y-3 text-sm text-amber-950"
            >
                <div class="flex items-start gap-2.5">
                    <AlertCircle class="w-5 h-5 shrink-0 text-amber-700 mt-0.5" />
                    <div class="space-y-1.5 min-w-0 flex-1">
                        <div class="font-extrabold">Hasil Pengiriman Belum Diketahui</div>
                        <p class="text-xs leading-relaxed">{{ outcomeNotice }}</p>
                        <p class="text-[11px] font-mono text-amber-900 break-all">
                            Referensi UUID: <strong>{{ snapshotSummary.clientRequestId }}</strong>
                        </p>
                        <div class="rounded-xl border border-amber-200 bg-white/80 p-3 text-xs space-y-1">
                            <div class="font-bold text-slate-800">Ringkasan Snapshot Terkunci</div>
                            <div class="text-slate-700">
                                Gudang: <strong>{{ snapshotSummary.warehouseLabel }}</strong>
                            </div>
                            <div class="text-slate-700">
                                Rute: <strong>{{ snapshotSummary.sourceLabel }}</strong> → <strong>{{ snapshotSummary.destinationLabel }}</strong>
                            </div>
                            <ul class="list-disc list-inside text-slate-700 space-y-0.5 pt-0.5">
                                <li v-for="item in snapshotSummary.lines" :key="`snap-${item.item_id}`">
                                    {{ item.itemLabel }} — <strong class="font-mono">{{ item.quantityLabel }}</strong>
                                </li>
                            </ul>
                        </div>
                        <p class="text-[11px] text-amber-900/90">
                            Pemulihan otomatis berlaku pada tab browser ini. Jika tab ditutup, periksa daftar dokumen transfer atau riwayat mutasi sebelum mengirim ulang.
                        </p>
                    </div>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                    <BaseButton type="submit" variant="primary" size="sm" :disabled="submitting">
                        <RotateCw class="w-4 h-4" />
                        <span>{{ submitting ? 'Mengirim Ulang...' : 'Coba Lagi' }}</span>
                    </BaseButton>
                    <BaseButton type="button" variant="secondary" size="sm" :disabled="submitting" @click="openTransferHistory">
                        Periksa Riwayat Mutasi
                    </BaseButton>
                </div>
            </div>

            <!-- Retry Rejected Banner (409 / 422 / 401 / 403 after Unknown Outcome) -->
            <div
                v-if="outcomeState === 'retry_rejected' && snapshotSummary"
                data-testid="transfer-retry-rejected-banner"
                class="rounded-2xl border border-rose-300 bg-rose-50 p-4 sm:p-5 space-y-3 text-sm text-rose-950"
            >
                <div class="flex items-start gap-2.5">
                    <AlertCircle class="w-5 h-5 shrink-0 text-rose-600 mt-0.5" />
                    <div class="space-y-1.5 min-w-0 flex-1">
                        <div class="font-extrabold">
                            Transfer Ditolak Saat Pengiriman Ulang{{ retryRejectedStatus ? ` (${retryRejectedStatus})` : '' }} — Snapshot Tetap Terkunci
                        </div>
                        <p class="text-xs leading-relaxed">{{ retryRejectionDetail }}</p>
                        <p class="text-[11px] font-mono text-rose-900 break-all">
                            Referensi UUID: <strong>{{ snapshotSummary.clientRequestId }}</strong>
                        </p>
                        <div class="rounded-xl border border-rose-200 bg-white/80 p-3 text-xs space-y-1">
                            <div class="font-bold text-slate-800">Ringkasan Snapshot Terkunci</div>
                            <div class="text-slate-700">
                                Gudang: <strong>{{ snapshotSummary.warehouseLabel }}</strong>
                            </div>
                            <div class="text-slate-700">
                                Rute: <strong>{{ snapshotSummary.sourceLabel }}</strong> → <strong>{{ snapshotSummary.destinationLabel }}</strong>
                            </div>
                            <ul class="list-disc list-inside text-slate-700 space-y-0.5 pt-0.5">
                                <li v-for="item in snapshotSummary.lines" :key="`rej-snap-${item.item_id}`">
                                    {{ item.itemLabel }} — <strong class="font-mono">{{ item.quantityLabel }}</strong>
                                </li>
                            </ul>
                        </div>
                        <p class="text-[11px] text-rose-900/90">
                            Pemulihan otomatis berlaku pada tab browser ini. Jika tab ditutup, periksa daftar dokumen transfer sebelum membuat transfer baru.
                        </p>
                    </div>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                    <BaseButton type="submit" variant="primary" size="sm" :disabled="submitting">
                        <RotateCw class="w-4 h-4" />
                        <span>{{ submitting ? 'Mengirim Ulang...' : 'Coba Lagi' }}</span>
                    </BaseButton>
                    <BaseButton type="button" variant="secondary" size="sm" :disabled="submitting" @click="openTransferHistory">
                        Periksa Daftar / Riwayat Transfer
                    </BaseButton>
                </div>
            </div>

            <!-- Storage Failure Before POST Banner -->
            <div
                v-if="outcomeState === 'storage_error' && generalError"
                data-testid="transfer-storage-error-banner"
                class="rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-900 flex items-start gap-2.5"
            >
                <AlertCircle class="w-5 h-5 shrink-0 text-rose-600 mt-0.5" />
                <div>
                    <div class="font-extrabold">Transfer Belum Dikirim</div>
                    <p class="text-xs mt-1">{{ generalError }}</p>
                </div>
            </div>

            <!-- First-Attempt Rejected Banner (Client Validation / 422 / 401 / 403) -->
            <div
                v-if="outcomeState !== 'storage_error' && generalError"
                data-testid="transfer-rejected-banner"
                class="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 flex items-start gap-2.5"
            >
                <AlertCircle class="w-5 h-5 shrink-0 text-rose-600 mt-0.5" />
                <div>
                    <div class="font-extrabold">Transfer Ditolak</div>
                    <p class="text-xs mt-1">{{ generalError }}</p>
                </div>
            </div>

            <!-- Section 1: Gudang & Lokasi -->
            <section class="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-2xs space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                    <h2 class="text-base font-extrabold text-slate-900">1. Gudang, Lokasi Asal, dan Lokasi Tujuan</h2>
                    <span class="text-[11px] font-mono text-slate-500">Intent UUID: {{ clientRequestId }}</span>
                </div>

                <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                        <label for="tr-warehouse" class="block text-xs font-bold text-slate-700 mb-1.5">
                            Gudang Aktif <span class="text-rose-600">*</span>
                        </label>
                        <select
                            id="tr-warehouse"
                            v-model="form.warehouse_id"
                            :disabled="isLocked"
                            class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 disabled:bg-slate-100 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                        >
                            <option value="">Pilih Gudang</option>
                            <option v-for="wh in displayWarehouses" :key="wh.id" :value="Number(wh.id)">
                                {{ wh.code }} — {{ wh.name }}{{ wh.is_active === false ? ' (Nonaktif)' : '' }}
                            </option>
                        </select>
                        <p v-if="getError('warehouse_id')" class="text-xs text-rose-600 mt-1">{{ getError('warehouse_id') }}</p>
                    </div>

                    <div>
                        <label for="tr-source" class="block text-xs font-bold text-slate-700 mb-1.5">
                            Lokasi Asal <span class="text-rose-600">*</span>
                        </label>
                        <select
                            id="tr-source"
                            v-model="form.source_location_id"
                            :disabled="isLocked || !form.warehouse_id || locationsLoading"
                            class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 disabled:bg-slate-100 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                        >
                            <option value="">{{ locationsLoading ? 'Memuat...' : 'Pilih Lokasi Asal' }}</option>
                            <option v-for="loc in displaySourceLocations" :key="loc.id" :value="Number(loc.id)">
                                {{ loc.code }} — {{ loc.name }}{{ loc.type ? ` (${formatLocationType(loc.type)})` : '' }}
                            </option>
                        </select>
                        <p v-if="getError('source_location_id')" class="text-xs text-rose-600 mt-1">{{ getError('source_location_id') }}</p>
                    </div>

                    <div>
                        <label for="tr-destination" class="block text-xs font-bold text-slate-700 mb-1.5">
                            Lokasi Tujuan <span class="text-rose-600">*</span>
                        </label>
                        <select
                            id="tr-destination"
                            v-model="form.destination_location_id"
                            :disabled="isLocked || !form.warehouse_id || locationsLoading"
                            class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 disabled:bg-slate-100 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                        >
                            <option value="">{{ locationsLoading ? 'Memuat...' : 'Pilih Lokasi Tujuan' }}</option>
                            <option v-for="loc in displayDestinationLocations" :key="loc.id" :value="Number(loc.id)">
                                {{ loc.code }} — {{ loc.name }}{{ loc.type ? ` (${formatLocationType(loc.type)})` : '' }}
                            </option>
                        </select>
                        <p v-if="getError('destination_location_id')" class="text-xs text-rose-600 mt-1">{{ getError('destination_location_id') }}</p>
                    </div>
                </div>

                <div
                    v-if="form.warehouse_id && !locationsLoading && activeLocations.length < 2"
                    class="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 flex items-start gap-2.5"
                >
                    <AlertCircle class="w-4 h-4 shrink-0 text-amber-700 mt-0.5" />
                    <span>
                        Transfer dalam satu gudang membutuhkan minimal <strong>2 lokasi aktif</strong>. Tambahkan lokasi di menu <strong>Master Data → Warehouses &amp; Locations</strong>.
                    </span>
                </div>
            </section>

            <!-- Section 2: Barang Dipindahkan -->
            <section class="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-2xs space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                    <div>
                        <h2 class="text-base font-extrabold text-slate-900">2. Daftar Barang Dipindahkan</h2>
                        <p class="text-xs text-slate-500 mt-0.5">
                            Saldo lokasi asal yang ditampilkan bersifat informatif; kecukupan saldo akhir divalidasi langsung oleh ledger saat posting.
                        </p>
                    </div>
                    <BaseButton v-if="!isLocked" type="button" variant="secondary" size="sm" @click="addLine">
                        <Plus class="w-4 h-4" />
                        <span>Tambah Barang</span>
                    </BaseButton>
                </div>

                <div
                    v-if="!itemsLoading && trackedItems.length === 0"
                    class="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 flex items-start gap-2.5"
                >
                    <AlertCircle class="w-4 h-4 shrink-0 text-amber-700 mt-0.5" />
                    <span>
                        Belum ada <strong>Barang Stok</strong> yang diaktifkan untuk perusahaan ini. Aktifkan konfigurasi tracking barang (<code>stock_items</code>) terlebih dahulu.
                    </span>
                </div>

                <div class="space-y-4">
                    <div
                        v-for="(line, idx) in form.lines"
                        :key="line.key"
                        class="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3"
                    >
                        <div class="flex items-center justify-between">
                            <span class="text-xs font-bold text-slate-600">Barang #{{ idx + 1 }}</span>
                            <button
                                v-if="!isLocked && form.lines.length > 1"
                                type="button"
                                @click="removeLine(idx)"
                                class="inline-flex items-center gap-1 text-xs font-bold text-rose-600 hover:text-rose-800 cursor-pointer"
                            >
                                <Trash2 class="w-3.5 h-3.5" />
                                <span>Hapus</span>
                            </button>
                        </div>

                        <div class="grid grid-cols-1 md:grid-cols-12 gap-3">
                            <div class="md:col-span-6">
                                <SearchableSelect
                                    :model-value="line.item_id"
                                    label="Barang Stok"
                                    placeholder="Pilih barang yang dipindahkan..."
                                    search-placeholder="Cari nama atau kode barang..."
                                    :options="itemOptions"
                                    :loading="itemsLoading"
                                    :disabled="isLocked"
                                    :error="getError(`lines.${idx}.item_id`)"
                                    required
                                    @update:model-value="(val) => handleItemSelect(line, val)"
                                    @search="searchItems"
                                />
                                <div
                                    v-if="line.item_id && form.source_location_id"
                                    :data-testid="`line-balance-${idx}`"
                                    class="text-[11px] text-slate-600 mt-1 flex flex-wrap items-center gap-1.5"
                                >
                                    <span>Info saldo di lokasi asal:</span>
                                    <template v-if="getLineBalanceState(line)?.status === 'loading'">
                                        <span data-testid="source-balance-loading" class="inline-flex items-center gap-1 font-medium text-slate-500">
                                            <RefreshCw class="w-3 h-3 animate-spin" />
                                            <span>Memuat saldo</span>
                                        </span>
                                    </template>
                                    <template v-else-if="getLineBalanceState(line)?.status === 'loaded'">
                                        <strong data-testid="source-balance-value" class="font-mono text-slate-900">
                                            {{ formatLineBalanceDisplay(line, getLineBalanceState(line)) }}
                                        </strong>
                                    </template>
                                    <template v-else>
                                        <span data-testid="source-balance-error" class="inline-flex items-center gap-1.5 text-amber-800">
                                            <span class="font-semibold">Saldo belum tersedia</span>
                                            <button
                                                type="button"
                                                data-testid="source-balance-retry"
                                                :disabled="submitting"
                                                @click="reloadLineBalance(line)"
                                                class="inline-flex items-center gap-0.5 font-bold text-[#014BAA] hover:underline cursor-pointer disabled:opacity-50"
                                            >
                                                <RotateCw class="w-3 h-3" />
                                                <span>Muat ulang</span>
                                            </button>
                                        </span>
                                    </template>
                                </div>
                            </div>

                            <div class="md:col-span-3">
                                <label :for="`tr-qty-${idx}`" class="block text-xs font-bold text-slate-700 mb-1.5">
                                    Kuantitas <span class="text-rose-600">*</span>
                                </label>
                                <input
                                    :id="`tr-qty-${idx}`"
                                    v-model="line.quantity"
                                    type="text"
                                    :inputmode="line.allows_fraction ? 'decimal' : 'numeric'"
                                    autocomplete="off"
                                    :disabled="isLocked"
                                    :placeholder="line.allows_fraction ? 'Contoh: 20 atau 5,5' : 'Bilangan bulat'"
                                    class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-mono text-slate-900 disabled:bg-slate-100 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                                />
                                <p v-if="getError(`lines.${idx}.quantity`)" class="text-xs text-rose-600 mt-1">
                                    {{ getError(`lines.${idx}.quantity`) }}
                                </p>
                            </div>

                            <div class="md:col-span-3">
                                <label class="block text-xs font-bold text-slate-700 mb-1.5">Satuan Stok</label>
                                <div class="rounded-xl border border-slate-200 bg-slate-100 px-3 py-2.5 text-sm font-bold text-slate-800">
                                    {{ line.unit_label || '-' }}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            <!-- Section 3: Ringkasan & Konfirmasi -->
            <section class="bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-2xs space-y-4">
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div class="space-y-1 text-xs sm:text-sm text-slate-700">
                        <div class="font-bold text-slate-900 flex items-center gap-2">
                            <ArrowLeftRight class="w-4 h-4 text-blue-600" />
                            <span>
                                Ringkasan:
                                {{ selectedSourceLocation ? `${selectedSourceLocation.code}` : '(Asal)' }}
                                →
                                {{ selectedDestinationLocation ? `${selectedDestinationLocation.code}` : '(Tujuan)' }}
                                ({{ form.lines.length }} barang)
                            </span>
                        </div>
                        <p class="text-xs text-slate-500">
                            Transfer langsung memposting pengurangan di lokasi asal dan penambahan di lokasi tujuan secara bersamaan.
                        </p>
                    </div>

                    <div class="flex items-center gap-2.5">
                        <BaseButton
                            type="button"
                            variant="secondary"
                            size="sm"
                            :disabled="submitting"
                            @click="router.push({ name: 'user.inventory.stock', query: { tab: 'balances', company_id: companyId } })"
                        >
                            {{ hasPendingSnapshot ? 'Kembali ke Workspace' : 'Batal' }}
                        </BaseButton>
                        <BaseButton
                            type="submit"
                            variant="primary"
                            size="sm"
                            :disabled="submitting"
                        >
                            <RotateCw v-if="hasPendingSnapshot" class="w-4 h-4" />
                            <ArrowLeftRight v-else class="w-4 h-4" />
                            <span>
                                {{ submitting
                                    ? (hasPendingSnapshot ? 'Mengirim Ulang...' : 'Memposting Transfer...')
                                    : (hasPendingSnapshot ? 'Coba Lagi' : 'Posting Transfer Stok') }}
                            </span>
                        </BaseButton>
                    </div>
                </div>
            </section>
        </form>
    </div>
</template>
