<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { AlertCircle, Loader2, Plus, RefreshCw, RotateCcw, Save, Trash2 } from '@lucide/vue'
import DocumentDetailModal from '../../ui/DocumentDetailModal.vue'
import BaseButton from '../../ui/BaseButton.vue'
import SearchableSelect from '../../ui/SearchableSelect.vue'
import { useAuthStore } from '../../../stores/auth.js'
import { listWarehouses, listWarehouseLocations } from '../../../services/warehouseMasterServices.js'
import {
    canAccessStockWorkspace,
    listStockItems,
    extractApiError,
} from '../../../services/stockInventoryServices.js'
import {
    createInterWarehouseTransfer,
    updateInterWarehouseTransfer,
    listInterWarehouseTransfers,
    getInterWarehouseTransfer,
} from '../../../services/interWarehouseTransferServices.js'
import {
    IWT_ACTION_KINDS,
    IWT_CROSS_TAB_CHANNEL,
    isEligibleTransferLocation,
    isUnknownIwtOutcome,
    validateDraftForm,
    evaluateLostPatchReconciliation,
    inspectIwtPendingSnapshot,
    inspectIwtConfirmedMarker,
    findUnfinalizedIwtConfirmedEntry,
    isMatchingIwtCrossTabMessage,
    isMatchingIwtStorageEventKey,
    getIwtProvenConfirmation,
    finalizeConfirmedIwtSnapshot,
    coordinateIwtActionSubmit,
    reconcileIwtPendingSnapshot,
    parseScaledDecimal,
    formatScaledDecimal,
} from '../../../utils/interWarehouseTransfer.js'
import { formatLocationType } from '../../../utils/stockQuantity.js'
import { generateUuidV4 } from '../../../utils/uuid.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: [Number, String], required: true },
    warehouses: { type: Array, default: () => [] },
    editTransfer: { type: Object, default: null },
    returnFocusTo: { type: Object, default: null },
})

const emit = defineEmits(['close', 'saved', 'reload-requested', 'open-transfer'])

const authStore = useAuthStore()
const currentUserId = computed(() =>
    Number(authStore.user?.id ?? authStore.profile?.user_id ?? authStore.profile?.id ?? 0)
)
const canLoadMasters = computed(() => canAccessStockWorkspace(authStore))
const isEditMode = computed(() => Boolean(props.editTransfer?.id))

const createActionContext = computed(() => ({
    kind: IWT_ACTION_KINDS.createDraft,
    userId: currentUserId.value,
    companyId: Number(props.companyId),
    targetId: 0,
}))

const localWarehouses = ref([])
const sourceLocations = ref([])
const destinationLocations = ref([])
const trackedItems = ref([])
const trackedItemsById = ref(new Map())

const loadingSourceLocs = ref(false)
const loadingDestLocs = ref(false)
const loadingItems = ref(false)
const masterError = ref('')

const form = ref({
    source_warehouse_id: '',
    source_location_id: '',
    destination_warehouse_id: '',
    destination_location_id: '',
    note: '',
    lines: [{ key: 1, item_id: '', quantity: '' }],
})

const clientRequestId = ref(generateUuidV4())
const loadedConfirmedMarker = ref(null)
const pendingSnapshot = ref(null)
const staleConfirmedElsewhere = ref(false)
const staleConfirmedDoc = ref(null)

const submitting = ref(false)
const reconciling = ref(false)
const fieldErrors = ref({})
const lineErrors = ref({})
const conflictError = ref('')
const generalError = ref('')
const recoveryNotice = ref('')
const cleanupPendingEvidence = ref(null)
const cleanupPendingData = ref(null)
const patchLostOutcome = ref(false)
const lostPatchAttempt = ref(null)
const patchStatusNotice = ref('')

let nextLineKey = 2
let srcLocToken = 0
let destLocToken = 0
let itemSearchToken = 0
let channel = null

const hasPendingSnapshot = computed(() => !isEditMode.value && Boolean(pendingSnapshot.value))
const hasPendingRecovery = computed(() => !isEditMode.value && Boolean(pendingSnapshot.value || cleanupPendingEvidence.value))
const isFormLocked = computed(() =>
    submitting.value
    || reconciling.value
    || hasPendingRecovery.value
    || patchLostOutcome.value
    || staleConfirmedElsewhere.value
)

const activeWarehouses = computed(() => {
    const list = props.warehouses?.length ? props.warehouses : localWarehouses.value
    return (list || []).filter((w) => w?.is_active !== false)
})

const eligibleDestinationWarehouses = computed(() =>
    activeWarehouses.value.filter((w) => Number(w.id) !== Number(form.value.source_warehouse_id))
)

const eligibleSourceLocations = computed(() =>
    sourceLocations.value.filter((loc) => isEligibleTransferLocation(loc))
)

const eligibleDestinationLocations = computed(() =>
    destinationLocations.value.filter((loc) => isEligibleTransferLocation(loc))
)

const itemOptions = computed(() =>
    trackedItems.value.map((entry) => ({
        value: Number(entry.item.id),
        label: `${entry.item.code} — ${entry.item.name}`,
        sublabel: `${entry.unit?.code || entry.unit?.name || '-'}${entry.allows_fraction === false ? ' · Bilangan bulat' : ''}`,
    }))
)

async function ensureWarehouses() {
    if (props.warehouses?.length > 0) return
    if (!canLoadMasters.value || !props.companyId) {
        masterError.value = 'Pemilihan gudang dan lokasi memerlukan izin baca master gudang (warehouse-master.read).'
        return
    }
    try {
        localWarehouses.value = await listWarehouses(props.companyId)
    } catch (error) {
        masterError.value = extractApiError(error, 'Gagal memuat daftar gudang.').message
    }
}

async function loadSourceLocations(warehouseId, preserveLocationId = null) {
    const token = ++srcLocToken
    sourceLocations.value = []
    if (!preserveLocationId) form.value.source_location_id = ''
    if (!warehouseId || !props.companyId) return
    loadingSourceLocs.value = true
    try {
        const list = await listWarehouseLocations(props.companyId, warehouseId)
        if (token !== srcLocToken) return
        sourceLocations.value = list || []
        if (preserveLocationId) {
            form.value.source_location_id = Number(preserveLocationId)
        }
    } catch (error) {
        if (token === srcLocToken) {
            masterError.value = extractApiError(error, 'Gagal memuat lokasi gudang asal.').message
        }
    } finally {
        if (token === srcLocToken) loadingSourceLocs.value = false
    }
}

async function loadDestinationLocations(warehouseId, preserveLocationId = null) {
    const token = ++destLocToken
    destinationLocations.value = []
    if (!preserveLocationId) form.value.destination_location_id = ''
    if (!warehouseId || !props.companyId) return
    loadingDestLocs.value = true
    try {
        const list = await listWarehouseLocations(props.companyId, warehouseId)
        if (token !== destLocToken) return
        destinationLocations.value = list || []
        if (preserveLocationId) {
            form.value.destination_location_id = Number(preserveLocationId)
        }
    } catch (error) {
        if (token === destLocToken) {
            masterError.value = extractApiError(error, 'Gagal memuat lokasi gudang tujuan.').message
        }
    } finally {
        if (token === destLocToken) loadingDestLocs.value = false
    }
}

async function searchTrackedItems(query = '') {
    const token = ++itemSearchToken
    if (!props.companyId || !canLoadMasters.value) return
    loadingItems.value = true
    try {
        const res = await listStockItems(props.companyId, { search: query || undefined, per_page: 50 })
        if (token !== itemSearchToken) return
        const rows = res?.data || []
        trackedItems.value = rows
        const map = new Map(trackedItemsById.value)
        for (const entry of rows) {
            if (entry?.item?.id) {
                map.set(Number(entry.item.id), entry)
            }
        }
        trackedItemsById.value = map
    } catch {
        // Keep existing options
    } finally {
        if (token === itemSearchToken) loadingItems.value = false
    }
}

function addLine() {
    if (isFormLocked.value) return
    form.value.lines.push({ key: nextLineKey++, item_id: '', quantity: '' })
}

function removeLine(index) {
    if (isFormLocked.value || form.value.lines.length <= 1) return
    form.value.lines.splice(index, 1)
}

function unitForItem(itemId) {
    const tracked = trackedItemsById.value.get(Number(itemId))
    if (tracked?.unit) return tracked.unit.code || tracked.unit.name || ''
    if (isEditMode.value) {
        const existing = (props.editTransfer?.lines || []).find((l) => Number(l.item_id) === Number(itemId))
        if (existing?.unit) return existing.unit.code || existing.unit.name || ''
    }
    return ''
}

function resetCreateForm() {
    form.value = {
        source_warehouse_id: '',
        source_location_id: '',
        destination_warehouse_id: '',
        destination_location_id: '',
        note: '',
        lines: [{ key: nextLineKey++, item_id: '', quantity: '' }],
    }
    sourceLocations.value = []
    destinationLocations.value = []
    fieldErrors.value = {}
    lineErrors.value = {}
    conflictError.value = ''
    generalError.value = ''
    pendingSnapshot.value = null
    recoveryNotice.value = ''
    cleanupPendingEvidence.value = null
    cleanupPendingData.value = null
    patchLostOutcome.value = false
    lostPatchAttempt.value = null
    patchStatusNotice.value = ''
    staleConfirmedElsewhere.value = false
    staleConfirmedDoc.value = null
}

async function populateEditForm(transfer) {
    fieldErrors.value = {}
    lineErrors.value = {}
    conflictError.value = ''
    generalError.value = ''
    pendingSnapshot.value = null
    recoveryNotice.value = ''
    cleanupPendingEvidence.value = null
    cleanupPendingData.value = null
    patchLostOutcome.value = false
    lostPatchAttempt.value = null
    patchStatusNotice.value = ''
    staleConfirmedElsewhere.value = false
    staleConfirmedDoc.value = null

    const mappedLines = (transfer?.lines || []).map((line) => {
        const scaled = parseScaledDecimal(line.planned_quantity ?? line.quantity)
        return {
            key: nextLineKey++,
            item_id: Number(line.item_id),
            quantity: scaled !== null ? formatScaledDecimal(scaled) : String(line.quantity ?? ''),
        }
    })

    form.value = {
        source_warehouse_id: Number(transfer.source_warehouse_id || 0) || '',
        source_location_id: Number(transfer.source_location_id || 0) || '',
        destination_warehouse_id: Number(transfer.destination_warehouse_id || 0) || '',
        destination_location_id: Number(transfer.destination_location_id || 0) || '',
        note: transfer.note || '',
        lines: mappedLines.length > 0 ? mappedLines : [{ key: nextLineKey++, item_id: '', quantity: '' }],
    }

    // Ensure edit items exist in options map
    const map = new Map(trackedItemsById.value)
    for (const line of transfer?.lines || []) {
        if (line?.item?.id && !map.has(Number(line.item.id))) {
            map.set(Number(line.item.id), { item: line.item, unit: line.unit })
        }
    }
    trackedItemsById.value = map

    await Promise.all([
        form.value.source_warehouse_id ? loadSourceLocations(form.value.source_warehouse_id, transfer.source_location_id) : Promise.resolve(),
        form.value.destination_warehouse_id ? loadDestinationLocations(form.value.destination_warehouse_id, transfer.destination_location_id) : Promise.resolve(),
    ])
}

async function hydrateCreateSnapshot(snapshot) {
    const meta = snapshot?.meta || {}
    const payload = snapshot?.payload || {}
    form.value = {
        source_warehouse_id: Number(meta.source_warehouse_id || 0) || '',
        source_location_id: Number(payload.source_location_id || 0) || '',
        destination_warehouse_id: Number(meta.destination_warehouse_id || 0) || '',
        destination_location_id: Number(payload.destination_location_id || 0) || '',
        note: payload.note || '',
        lines: (payload.lines || []).map((l) => ({
            key: nextLineKey++,
            item_id: Number(l.item_id),
            quantity: String(l.quantity ?? ''),
        })),
    }
    clientRequestId.value = payload.client_request_id || clientRequestId.value

    await Promise.all([
        form.value.source_warehouse_id ? loadSourceLocations(form.value.source_warehouse_id, payload.source_location_id) : Promise.resolve(),
        form.value.destination_warehouse_id ? loadDestinationLocations(form.value.destination_warehouse_id, payload.destination_location_id) : Promise.resolve(),
    ])
}

async function syncCreateStorage({ captureBaselineMarker = false } = {}) {
    if (!props.open || isEditMode.value || !props.companyId) return
    const markerInfo = inspectIwtConfirmedMarker(createActionContext.value)
    const currentMarker = markerInfo.status === 'valid' ? markerInfo.marker : null

    if (captureBaselineMarker) {
        loadedConfirmedMarker.value = currentMarker
        staleConfirmedElsewhere.value = false
        staleConfirmedDoc.value = null
    } else if (markerInfo.status === 'valid' && currentMarker !== loadedConfirmedMarker.value) {
        // NEVER overwrite baseline marker on cross-tab update: mark stale draft explicitly!
        const latestUuid = markerInfo.data?.latestClientRequestId
        const latestEntry = latestUuid ? markerInfo.data?.confirmedByUuid?.[latestUuid] : null
        staleConfirmedElsewhere.value = true
        staleConfirmedDoc.value = latestEntry
            ? { documentId: latestEntry.documentId ?? null, documentNumber: latestEntry.documentNumber ?? null }
            : staleConfirmedDoc.value
    }

    const snapInfo = inspectIwtPendingSnapshot(createActionContext.value)
    if (snapInfo.status === 'valid') {
        pendingSnapshot.value = snapInfo.snapshot
        await hydrateCreateSnapshot(snapInfo.snapshot)
        const snapUuid = snapInfo.snapshot.payload.client_request_id
        const markerEntry = markerInfo.status === 'valid' ? markerInfo.data?.confirmedByUuid?.[snapUuid] : null
        const sessionProven = getIwtProvenConfirmation(createActionContext.value, snapUuid)
        if (sessionProven?.evidence) {
            cleanupPendingEvidence.value = sessionProven.evidence
            cleanupPendingData.value = sessionProven.data ?? cleanupPendingData.value
        } else if (markerEntry) {
            cleanupPendingEvidence.value = {
                clientRequestId: snapUuid,
                documentId: markerEntry.documentId ?? null,
                documentNumber: markerEntry.documentNumber ?? null,
                status: markerEntry.status ?? null,
                transferId: markerEntry.documentId ?? null,
            }
        }
        if (cleanupPendingEvidence.value?.clientRequestId === snapUuid) {
            if (!recoveryNotice.value) {
                recoveryNotice.value = `Draft sudah terkonfirmasi di server (UUID ${snapUuid}), namun pembersihan snapshot lokal belum selesai. Klik "Selesaikan Pembersihan (Tanpa POST)" setelah storage pulih.`
            }
        } else {
            cleanupPendingEvidence.value = null
            cleanupPendingData.value = null
            recoveryNotice.value = 'Terdapat pembuatan draft transfer yang hasilnya belum pasti. Periksa status terbaru (GET) atau coba lagi dengan UUID asli.'
        }
    } else if (snapInfo.status === 'empty') {
        pendingSnapshot.value = null
        const unfinalized = findUnfinalizedIwtConfirmedEntry(createActionContext.value)
        if (unfinalized) {
            const unfinalizedUuid = unfinalized.evidence.clientRequestId
            const sessionProven = getIwtProvenConfirmation(createActionContext.value, unfinalizedUuid)
            cleanupPendingEvidence.value = sessionProven?.evidence || unfinalized.evidence
            cleanupPendingData.value = sessionProven?.data ?? cleanupPendingData.value
            recoveryNotice.value = `Draft sudah terkonfirmasi di server (UUID ${unfinalizedUuid}), namun pembersihan lokal belum selesai diverifikasi. Klik "Selesaikan Pembersihan (Tanpa POST)" setelah storage pulih.`
        } else {
            cleanupPendingEvidence.value = null
            cleanupPendingData.value = null
            recoveryNotice.value = ''
        }
    } else {
        pendingSnapshot.value = null
        generalError.value = snapInfo.error
    }
}

async function startFreshDraft() {
    clientRequestId.value = generateUuidV4()
    resetCreateForm()
    await syncCreateStorage({ captureBaselineMarker: true })
}

async function reconcilePendingCreate() {
    if ((!pendingSnapshot.value && !cleanupPendingEvidence.value) || reconciling.value) return
    reconciling.value = true
    generalError.value = ''

    // If server success was already proven (e.g., marker write, snapshot removal, or verify read-back failed),
    // finish cleanup directly from proven evidence with ZERO POST.
    if (cleanupPendingEvidence.value) {
        const fin = await finalizeConfirmedIwtSnapshot(createActionContext.value, cleanupPendingEvidence.value)
        reconciling.value = false
        if (fin.ok) {
            const provenTransfer = cleanupPendingData.value || (fin.evidence?.documentId
                ? { id: fin.evidence.documentId, transfer_number: fin.evidence.documentNumber ?? null }
                : null)
            pendingSnapshot.value = null
            cleanupPendingEvidence.value = null
            cleanupPendingData.value = null
            recoveryNotice.value = ''
            emit('saved', { transfer: provenTransfer, mode: 'create', reconciled: true })
            return
        }
        recoveryNotice.value = `Draft sudah terkonfirmasi di server, namun pembersihan snapshot lokal masih gagal (${fin.error}). Setelah storage pulih, klik "Selesaikan Pembersihan (Tanpa POST)" tanpa POST tambahan.`
        return
    }

    const res = await reconcileIwtPendingSnapshot({
        context: createActionContext.value,
        snapshot: pendingSnapshot.value,
        fetchReadOnlyFn: async (snap) => {
            const list = await listInterWarehouseTransfers(props.companyId, {
                client_request_id: snap.payload.client_request_id,
                per_page: 5,
            })
            return list.data || []
        },
    })

    reconciling.value = false

    if (res.status === 'confirmed') {
        pendingSnapshot.value = null
        cleanupPendingEvidence.value = null
        cleanupPendingData.value = null
        recoveryNotice.value = ''
        emit('saved', { transfer: res.data || (res.evidence?.documentId ? { id: res.evidence.documentId } : null), mode: 'create', reconciled: true })
        return
    }

    if (res.status === 'cleanup_failed' || res.status === 'marker_error') {
        cleanupPendingEvidence.value = res.evidence || null
        cleanupPendingData.value = res.data || null
        recoveryNotice.value = `Draft sudah terkonfirmasi di server, namun pembersihan snapshot lokal gagal (${res.error}). Setelah storage pulih, klik "Selesaikan Pembersihan (Tanpa POST)" tanpa POST tambahan.`
        return
    }

    if (res.status === 'not_found') {
        recoveryNotice.value = res.error
        return
    }

    generalError.value = res.error || 'Gagal memeriksa draft transfer.'
}

async function reconcileLostPatch() {
    if (!isEditMode.value || reconciling.value) return
    reconciling.value = true
    generalError.value = ''
    conflictError.value = ''
    patchStatusNotice.value = ''
    try {
        const fresh = await getInterWarehouseTransfer(props.companyId, props.editTransfer.id)
        const evaluation = evaluateLostPatchReconciliation(fresh, lostPatchAttempt.value || {
            expectedVersion: props.editTransfer?.version,
            intendedPayload: null,
        })

        if (evaluation.outcome === 'applied') {
            patchLostOutcome.value = false
            lostPatchAttempt.value = null
            emit('saved', { transfer: fresh, mode: 'edit', reconciled: true })
            return
        }

        if (evaluation.outcome === 'conflict') {
            patchLostOutcome.value = false
            lostPatchAttempt.value = null
            conflictError.value = evaluation.message
            return
        }

        // 'not_applied': keep user's local inputs intact, do NOT auto-PATCH!
        patchLostOutcome.value = false
        lostPatchAttempt.value = null
        patchStatusNotice.value = evaluation.message
    } catch (error) {
        generalError.value = extractApiError(error, 'Gagal memuat ulang status draft terbaru.').message
    } finally {
        reconciling.value = false
    }
}

async function handleSubmit(isRetry = false) {
    if (submitting.value || reconciling.value) return
    fieldErrors.value = {}
    lineErrors.value = {}
    conflictError.value = ''
    generalError.value = ''

    // Edit Mode: PATCH with expected_version (backend has no UUID replay for PATCH)
    if (isEditMode.value) {
        if (patchLostOutcome.value) return
        const validation = validateDraftForm(form.value, {
            sourceLocations: sourceLocations.value,
            destinationLocations: destinationLocations.value,
            trackedItemsById: trackedItemsById.value,
        })
        if (!validation.valid) {
            fieldErrors.value = validation.errors
            lineErrors.value = validation.lineErrors
            return
        }

        const expectedVersion = Number(props.editTransfer?.version || 0)
        if (!expectedVersion) {
            generalError.value = 'Versi dokumen tidak tersedia. Muat ulang detail terlebih dahulu.'
            return
        }

        submitting.value = true
        patchStatusNotice.value = ''
        try {
            const updated = await updateInterWarehouseTransfer(props.companyId, props.editTransfer.id, {
                expected_version: expectedVersion,
                ...validation.normalizedPayload,
            })
            patchLostOutcome.value = false
            lostPatchAttempt.value = null
            emit('saved', { transfer: updated, mode: 'edit', reconciled: false })
        } catch (error) {
            const parsed = extractApiError(error, 'Gagal menyimpan perubahan draft transfer.')
            if (parsed.status === 409) {
                conflictError.value = parsed.message
            } else if (isUnknownIwtOutcome(parsed)) {
                patchLostOutcome.value = true
                lostPatchAttempt.value = {
                    expectedVersion,
                    intendedPayload: JSON.parse(JSON.stringify(validation.normalizedPayload)),
                }
                generalError.value = `Respons penyimpanan perubahan hilang (${parsed.message}). Karena PATCH tidak mendukung replay UUID, klik "Periksa Status Terbaru (GET)" untuk memastikan apakah perubahan sudah tersimpan sebelum mengedit ulang.`
            } else {
                generalError.value = parsed.message
            }
        } finally {
            submitting.value = false
        }
        return
    }

    // Create Mode: POST with Web Locks + UUID v4 snapshot
    if (cleanupPendingEvidence.value) {
        return
    }
    let payload
    let meta = null
    if (isRetry && pendingSnapshot.value) {
        payload = pendingSnapshot.value.payload
        meta = pendingSnapshot.value.meta || null
    } else {
        const validation = validateDraftForm(form.value, {
            sourceLocations: sourceLocations.value,
            destinationLocations: destinationLocations.value,
            trackedItemsById: trackedItemsById.value,
        })
        if (!validation.valid) {
            fieldErrors.value = validation.errors
            lineErrors.value = validation.lineErrors
            return
        }
        payload = {
            client_request_id: clientRequestId.value,
            ...validation.normalizedPayload,
        }
        meta = {
            source_warehouse_id: Number(form.value.source_warehouse_id),
            destination_warehouse_id: Number(form.value.destination_warehouse_id),
        }
    }

    submitting.value = true
    const result = await coordinateIwtActionSubmit({
        context: createActionContext.value,
        payload,
        meta,
        isRetry,
        loadedConfirmedMarker: loadedConfirmedMarker.value,
        submitFn: async (body) => await createInterWarehouseTransfer(props.companyId, body),
    })
    submitting.value = false

    if (result.outcome === 'confirmed') {
        pendingSnapshot.value = null
        recoveryNotice.value = ''
        emit('saved', { transfer: result.data, mode: 'create', reconciled: false })
        return
    }

    if (result.outcome === 'already_confirmed_elsewhere') {
        pendingSnapshot.value = null
        recoveryNotice.value = ''
        emit('saved', { transfer: null, mode: 'create', reconciled: true })
        return
    }

    if (result.outcome === 'stale_confirmed_elsewhere') {
        staleConfirmedElsewhere.value = true
        staleConfirmedDoc.value = result.latestEvidence
            ? {
                documentId: result.latestEvidence.documentId ?? null,
                documentNumber: result.latestEvidence.documentNumber ?? null,
            }
            : null
        return
    }

    if (result.outcome === 'cleanup_pending') {
        pendingSnapshot.value = result.snapshot
        cleanupPendingEvidence.value = result.evidence || null
        cleanupPendingData.value = result.data || null
        recoveryNotice.value = result.error
        return
    }

    if (result.outcome === 'uncertain') {
        pendingSnapshot.value = result.snapshot
        recoveryNotice.value = `Hasil pembuatan draft belum pasti (${result.error}). Snapshot UUID ${payload.client_request_id} dipertahankan. Periksa status terbaru atau klik Coba Lagi.`
        return
    }

    if (result.outcome === 'retry_rejected') {
        pendingSnapshot.value = result.snapshot
        generalError.value = result.error
        return
    }

    if (result.outcome === 'pending_snapshot_exists') {
        pendingSnapshot.value = result.snapshot
        await hydrateCreateSnapshot(result.snapshot)
        recoveryNotice.value = result.error
        return
    }

    if (result.outcome === 'rejected') {
        generalError.value = result.error
        clientRequestId.value = generateUuidV4()
        return
    }

    generalError.value = result.error
}

function handleSourceWarehouseChange() {
    if (isFormLocked.value) return
    if (Number(form.value.destination_warehouse_id) === Number(form.value.source_warehouse_id)) {
        form.value.destination_warehouse_id = ''
        form.value.destination_location_id = ''
        destinationLocations.value = []
    }
    loadSourceLocations(form.value.source_warehouse_id)
}

function handleDestinationWarehouseChange() {
    if (isFormLocked.value) return
    loadDestinationLocations(form.value.destination_warehouse_id)
}

function handleCrossTabUpdate(msg) {
    if (!props.open || isEditMode.value || submitting.value || !msg) return
    if (!isMatchingIwtCrossTabMessage(createActionContext.value, msg)) return
    if (msg.type === 'confirmed') {
        staleConfirmedElsewhere.value = true
        staleConfirmedDoc.value = {
            documentId: msg.documentId ?? null,
            documentNumber: msg.documentNumber ?? null,
        }
    }
    syncCreateStorage({ captureBaselineMarker: false })
}

function handleStorageEvent(event) {
    if (!props.open || isEditMode.value || !event?.key) return
    if (!isMatchingIwtStorageEventKey(createActionContext.value, event.key)) return
    syncCreateStorage({ captureBaselineMarker: false })
}

watch(
    () => [props.open, props.companyId, props.editTransfer?.id, props.editTransfer?.version],
    async ([isOpen]) => {
        if (!isOpen) return
        masterError.value = ''

        if (isEditMode.value && props.editTransfer) {
            pendingSnapshot.value = null
            recoveryNotice.value = ''
            await ensureWarehouses()
            await searchTrackedItems('')
            await populateEditForm(props.editTransfer)
        } else {
            clientRequestId.value = generateUuidV4()
            resetCreateForm()
            const hasPending = inspectIwtPendingSnapshot(createActionContext.value).status === 'valid'
                || Boolean(findUnfinalizedIwtConfirmedEntry(createActionContext.value))
            const markerInfo = inspectIwtConfirmedMarker(createActionContext.value)
            loadedConfirmedMarker.value = markerInfo.status === 'valid' ? markerInfo.marker : null
            await ensureWarehouses()
            await searchTrackedItems('')
            if (hasPending) {
                await syncCreateStorage({ captureBaselineMarker: false })
                if (pendingSnapshot.value || cleanupPendingEvidence.value) {
                    reconcilePendingCreate()
                }
            }
        }
    },
    { immediate: true }
)

onMounted(() => {
    if (typeof window !== 'undefined') {
        window.addEventListener('storage', handleStorageEvent)
        if (typeof window.BroadcastChannel === 'function') {
            channel = new window.BroadcastChannel(IWT_CROSS_TAB_CHANNEL)
            channel.onmessage = (event) => handleCrossTabUpdate(event?.data)
        }
    }
})

onBeforeUnmount(() => {
    if (typeof window !== 'undefined') {
        window.removeEventListener('storage', handleStorageEvent)
    }
    if (channel) {
        channel.close()
        channel = null
    }
})
</script>

<template>
    <DocumentDetailModal
        v-if="open"
        :title="isEditMode ? `Edit Draft ${editTransfer?.transfer_number || ''}` : 'Buat Draft Transfer Antargudang'"
        :return-focus-to="returnFocusTo"
        @close="emit('close')"
    >
        <div class="space-y-5">
            <!-- Master Info -->
            <div class="rounded-xl border border-blue-200/80 bg-blue-50/70 p-3.5 text-xs text-slate-700">
                <p>
                    Pilih gudang dan lokasi asal serta tujuan yang <strong>berbeda gudang</strong>, aktif, dan bertipe <strong>Bahan Baku</strong> atau <strong>Barang Jadi</strong>.
                    Lokasi <strong>Transit</strong> ditetapkan otomatis oleh backend saat pengiriman dikonfirmasi.
                </p>
            </div>

            <div v-if="masterError" role="alert" class="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
                {{ masterError }}
            </div>

            <!-- Stale Create Form Confirmed Elsewhere Banner (P2.1) -->
            <div
                v-if="staleConfirmedElsewhere && !isEditMode"
                role="alert"
                class="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950 space-y-2.5"
            >
                <div class="flex items-start gap-2">
                    <AlertCircle class="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                    <div class="space-y-1">
                        <p class="font-semibold text-amber-900">Draft Baru Sudah Dikonfirmasi dari Tab Lain</p>
                        <p>
                            Tab lain baru saja membuat draft transfer
                            <span v-if="staleConfirmedDoc?.documentNumber" class="font-mono font-semibold">{{ staleConfirmedDoc.documentNumber }}</span>.
                            Form lama ini dikunci untuk mencegah pembuatan draft ganda.
                        </p>
                    </div>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                    <BaseButton
                        v-if="staleConfirmedDoc?.documentId"
                        variant="primary"
                        size="sm"
                        @click="emit('open-transfer', staleConfirmedDoc.documentId)"
                    >
                        <span>Lihat Draft Tersebut</span>
                    </BaseButton>
                    <BaseButton
                        variant="secondary"
                        size="sm"
                        @click="startFreshDraft"
                    >
                        <span>Mulai Draft Baru</span>
                    </BaseButton>
                </div>
            </div>

            <!-- PATCH Not-Applied Status Notice (P2.2) -->
            <div
                v-if="patchStatusNotice"
                role="status"
                class="rounded-xl border border-blue-200 bg-blue-50/80 p-3.5 text-xs text-slate-800"
            >
                {{ patchStatusNotice }}
            </div>

            <!-- 409 Conflict Banner -->
            <div
                v-if="conflictError"
                role="alert"
                class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 space-y-2.5"
            >
                <div class="flex items-start gap-2">
                    <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <div class="space-y-1">
                        <p class="font-semibold">Konflik Versi / Status (409)</p>
                        <p>{{ conflictError }}</p>
                        <p class="text-rose-700">Muat ulang detail terbaru sebelum menyimpan ulang. Aplikasi tidak otomatis mengirim ulang dengan versi baru.</p>
                    </div>
                </div>
                <BaseButton variant="secondary" size="sm" @click="emit('reload-requested')">
                    <RefreshCw class="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Muat Ulang Detail</span>
                </BaseButton>
            </div>

            <!-- Lost PATCH reconciliation -->
            <div
                v-if="patchLostOutcome"
                role="status"
                class="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950 space-y-2.5"
            >
                <p class="font-semibold">Status Penyimpanan Edit Belum Pasti</p>
                <p>Periksa versi dan isi dokumen terbaru dari server sebelum mencoba menyimpan ulang.</p>
                <BaseButton variant="secondary" size="sm" :disabled="reconciling" @click="reconcileLostPatch">
                    <Loader2 v-if="reconciling" class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    <RefreshCw v-else class="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Periksa Status Terbaru (GET)</span>
                </BaseButton>
            </div>

            <!-- Pending Create Snapshot Recovery -->
            <div
                v-if="recoveryNotice"
                role="status"
                class="rounded-xl border border-blue-200 bg-blue-50/80 p-4 text-xs text-slate-800 space-y-2.5"
            >
                <p class="font-semibold text-[#014BAA]">Pemulihan Pembuatan Draft Tertunda</p>
                <p>{{ recoveryNotice }}</p>
                <p v-if="pendingSnapshot || cleanupPendingEvidence" class="font-mono text-[11px] text-slate-600">
                    UUID Asli: {{ pendingSnapshot?.payload?.client_request_id || cleanupPendingEvidence?.clientRequestId }}
                </p>
                <div class="flex flex-wrap items-center gap-2 pt-1">
                    <BaseButton
                        variant="secondary"
                        size="sm"
                        :disabled="reconciling || submitting"
                        @click="reconcilePendingCreate"
                    >
                        <Loader2 v-if="reconciling" class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        <RefreshCw v-else class="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{{ cleanupPendingEvidence ? 'Selesaikan Pembersihan (Tanpa POST)' : 'Periksa Status Terbaru' }}</span>
                    </BaseButton>
                    <BaseButton
                        v-if="!cleanupPendingEvidence"
                        variant="primary"
                        size="sm"
                        :disabled="submitting || reconciling"
                        @click="handleSubmit(true)"
                    >
                        <Loader2 v-if="submitting" class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        <RotateCcw v-else class="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Coba Lagi dengan UUID Asli</span>
                    </BaseButton>
                </div>
            </div>

            <!-- General Error -->
            <div
                v-if="generalError"
                role="alert"
                class="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 flex items-start gap-2"
            >
                <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{{ generalError }}</span>
            </div>

            <!-- Source & Destination Warehouse/Location -->
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div class="rounded-xl border border-slate-200/80 p-4 space-y-3">
                    <p class="text-xs font-semibold uppercase tracking-wider text-slate-500">Asal Pengiriman</p>
                    <div>
                        <label for="iwt-src-warehouse" class="block text-xs font-medium text-slate-700 mb-1">
                            Gudang Asal <span class="text-rose-600">*</span>
                        </label>
                        <select
                            id="iwt-src-warehouse"
                            v-model="form.source_warehouse_id"
                            :disabled="isFormLocked"
                            class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-50"
                            @change="handleSourceWarehouseChange"
                        >
                            <option value="">Pilih Gudang Asal</option>
                            <option v-for="wh in activeWarehouses" :key="wh.id" :value="Number(wh.id)">
                                {{ wh.code }} — {{ wh.name }}
                            </option>
                        </select>
                        <p v-if="fieldErrors.source_warehouse_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.source_warehouse_id }}</p>
                    </div>

                    <div>
                        <label for="iwt-src-location" class="block text-xs font-medium text-slate-700 mb-1">
                            Lokasi Asal <span class="text-rose-600">*</span>
                        </label>
                        <select
                            id="iwt-src-location"
                            v-model="form.source_location_id"
                            :disabled="!form.source_warehouse_id || loadingSourceLocs || isFormLocked"
                            class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-50 disabled:text-slate-400"
                        >
                            <option value="">{{ loadingSourceLocs ? 'Memuat lokasi...' : 'Pilih Lokasi Asal (Bahan Baku / Barang Jadi)' }}</option>
                            <option v-for="loc in eligibleSourceLocations" :key="loc.id" :value="Number(loc.id)">
                                {{ loc.code }} — {{ loc.name }} ({{ formatLocationType(loc.type) }})
                            </option>
                        </select>
                        <p v-if="fieldErrors.source_location_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.source_location_id }}</p>
                    </div>
                </div>

                <div class="rounded-xl border border-slate-200/80 p-4 space-y-3">
                    <p class="text-xs font-semibold uppercase tracking-wider text-slate-500">Tujuan Penerimaan</p>
                    <div>
                        <label for="iwt-dest-warehouse" class="block text-xs font-medium text-slate-700 mb-1">
                            Gudang Tujuan <span class="text-rose-600">*</span>
                        </label>
                        <select
                            id="iwt-dest-warehouse"
                            v-model="form.destination_warehouse_id"
                            :disabled="isFormLocked"
                            class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-50"
                            @change="handleDestinationWarehouseChange"
                        >
                            <option value="">Pilih Gudang Tujuan (Beda Gudang)</option>
                            <option v-for="wh in eligibleDestinationWarehouses" :key="wh.id" :value="Number(wh.id)">
                                {{ wh.code }} — {{ wh.name }}
                            </option>
                        </select>
                        <p v-if="fieldErrors.destination_warehouse_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.destination_warehouse_id }}</p>
                    </div>

                    <div>
                        <label for="iwt-dest-location" class="block text-xs font-medium text-slate-700 mb-1">
                            Lokasi Tujuan <span class="text-rose-600">*</span>
                        </label>
                        <select
                            id="iwt-dest-location"
                            v-model="form.destination_location_id"
                            :disabled="!form.destination_warehouse_id || loadingDestLocs || isFormLocked"
                            class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-50 disabled:text-slate-400"
                        >
                            <option value="">{{ loadingDestLocs ? 'Memuat lokasi...' : 'Pilih Lokasi Tujuan (Bahan Baku / Barang Jadi)' }}</option>
                            <option v-for="loc in eligibleDestinationLocations" :key="loc.id" :value="Number(loc.id)">
                                {{ loc.code }} — {{ loc.name }} ({{ formatLocationType(loc.type) }})
                            </option>
                        </select>
                        <p v-if="fieldErrors.destination_location_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.destination_location_id }}</p>
                    </div>
                </div>
            </div>

            <!-- Lines Repeater -->
            <div class="space-y-3">
                <div class="flex items-center justify-between gap-2">
                    <p class="text-xs font-semibold uppercase tracking-wider text-slate-500">Daftar Barang Direncanakan</p>
                    <BaseButton
                        v-if="!hasPendingRecovery"
                        variant="secondary"
                        size="sm"
                        :disabled="isFormLocked"
                        @click="addLine"
                    >
                        <Plus class="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Tambah Baris</span>
                    </BaseButton>
                </div>

                <p v-if="fieldErrors.lines" class="text-xs text-rose-600">{{ fieldErrors.lines }}</p>

                <div class="space-y-2.5">
                    <div
                        v-for="(line, idx) in form.lines"
                        :key="line.key"
                        class="rounded-xl border border-slate-200/80 p-3.5 grid grid-cols-1 sm:grid-cols-12 gap-3 items-start"
                    >
                        <div class="sm:col-span-7">
                            <span class="block text-xs font-medium text-slate-600 mb-1">Barang #{{ idx + 1 }}</span>
                            <SearchableSelect
                                v-model="line.item_id"
                                placeholder="Pilih barang stok..."
                                search-placeholder="Cari kode atau nama barang..."
                                :options="itemOptions"
                                :loading="loadingItems"
                                :disabled="isFormLocked"
                                @search="searchTrackedItems"
                            />
                            <p v-if="lineErrors[idx]?.item_id" class="mt-1 text-xs text-rose-600">{{ lineErrors[idx].item_id }}</p>
                        </div>

                        <div class="sm:col-span-4">
                            <label :for="`iwt-draft-qty-${line.key}`" class="block text-xs font-medium text-slate-600 mb-1">
                                Kuantitas <span v-if="unitForItem(line.item_id)" class="text-slate-400">({{ unitForItem(line.item_id) }})</span>
                            </label>
                            <input
                                :id="`iwt-draft-qty-${line.key}`"
                                v-model="line.quantity"
                                type="text"
                                inputmode="decimal"
                                :aria-label="`Kuantitas baris ${idx + 1}`"
                                :disabled="isFormLocked"
                                placeholder="Contoh: 10"
                                class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-right text-sm tabular-nums text-slate-800 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-50"
                            />
                            <p v-if="lineErrors[idx]?.quantity" class="mt-1 text-xs text-rose-600">{{ lineErrors[idx].quantity }}</p>
                        </div>

                        <div class="sm:col-span-1 flex sm:justify-end sm:pt-6">
                            <button
                                type="button"
                                :disabled="form.lines.length <= 1 || isFormLocked"
                                :aria-label="`Hapus baris ${idx + 1}`"
                                class="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-40 cursor-pointer transition-colors"
                                @click="removeLine(idx)"
                            >
                                <Trash2 class="w-4 h-4" aria-hidden="true" />
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Note -->
            <div>
                <label for="iwt-draft-note" class="block text-xs font-medium text-slate-700 mb-1.5">
                    Catatan Draft (Opsional)
                </label>
                <textarea
                    id="iwt-draft-note"
                    v-model="form.note"
                    rows="2"
                    maxlength="2000"
                    :disabled="isFormLocked"
                    placeholder="Tambahkan keterangan pengiriman antargudang..."
                    class="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-50"
                />
                <p v-if="fieldErrors.note" class="mt-1 text-xs text-rose-600">{{ fieldErrors.note }}</p>
            </div>
        </div>

        <template #footer-actions>
            <BaseButton
                v-if="!hasPendingRecovery && !patchLostOutcome && !staleConfirmedElsewhere"
                variant="primary"
                size="sm"
                :disabled="submitting || reconciling"
                @click="handleSubmit(false)"
            >
                <Loader2 v-if="submitting" class="w-4 h-4 animate-spin" aria-hidden="true" />
                <Save v-else class="w-4 h-4" aria-hidden="true" />
                <span>{{ isEditMode ? 'Simpan Perubahan Draft' : 'Simpan Draft Transfer' }}</span>
            </BaseButton>
        </template>
    </DocumentDetailModal>
</template>
