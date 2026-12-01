<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
    AlertCircle,
    AlertTriangle,
    CheckCircle2,
    FileText,
    Loader2,
    Lock,
    MapPin,
    PackageX,
    RefreshCw,
    RotateCcw,
    Send,
    ShieldAlert,
} from '@lucide/vue'
import { useAuthStore } from '../../stores/auth.js'
import { useFormatter } from '../../composables/useFormatter.js'
import {
    canPostSupplierReturn,
    createGoodsReceiptSupplierReturn,
    listGoodsReceiptSupplierReturns,
} from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { generateUuidV4 } from '../../utils/uuid.js'
import {
    clearVerifiedCrossTabPendingActionSnapshot,
    coordinateSupplierReturnSubmit,
    getCustomsStatusMeta,
    getPendingActionConfirmedMarkerKey,
    getPendingActionStorageKey,
    finalizeConfirmedSupplierReturnSnapshot,
    formatScaledQuantity,
    hasPositiveScaled,
    inspectCrossTabConfirmedMarker,
    inspectCrossTabPendingActionSnapshot,
    isUncertainOutcome,
    isValidSupplierReturnDocument,
    isWebLocksSupported,
    migrateLegacyCrossTabSnapshot,
    parseNonNegativeDecimalInput,
    parseScaledQuantity,
    readCrossTabConfirmedMarker,
    scaledToCanonicalString,
    subscribeCrossTabActionEvents,
    validateAndBuildSupplierReturnPayload,
    broadcastCrossTabActionEvent,
} from '../../utils/poGoodsReceipt.js'
import { formatStockQuantity } from '../../utils/stockQuantity.js'
import { showToast } from '../../utils/swal.js'
import BaseButton from '../ui/BaseButton.vue'
import BaseTable from '../ui/BaseTable.vue'
import Pagination from '../ui/Pagination.vue'
import StatusBadge from '../ui/StatusBadge.vue'

const props = defineProps({
    companyId: { type: Number, required: true },
    receiptId: { type: Number, required: true },
    receipt: { type: Object, default: null },
    refreshTrigger: { type: Number, default: 0 },
})

const emit = defineEmits(['submitted', 'candidates-loaded', 'reconciled'])

const authStore = useAuthStore()
const { formatDateTime } = useFormatter()

const canPost = computed(() => canPostSupplierReturn(authStore))
const isPostedReceipt = computed(
    () => props.receipt?.status === 'completed' && Boolean(props.receipt?.stock_posting_id)
)

const candidateColumns = [
    { key: 'material', label: 'Barang & Lot', minWidth: '185px' },
    { key: 'qc', label: 'Hasil QC & Karantina', minWidth: '215px' },
    { key: 'qty', label: 'Saldo Karantina / Sisa Retur', align: 'right', minWidth: '190px' },
    { key: 'input', label: 'Kuantitas Retur', align: 'right', minWidth: '170px' },
]

// Candidates pagination & cache across pages
const candidates = ref([])
const candidatesPagination = ref({
    current_page: 1,
    last_page: 1,
    per_page: 10,
    total: 0,
    from: 0,
    to: 0,
})
const candidatesPerPage = ref(10)
const candidatesLoading = ref(false)
const candidatesError = ref({ status: null, message: '' })
const candidateCacheByLineId = ref({})

// Form state
const rowQuantities = ref({})
const touchedLines = ref({})
const reason = ref('')
const touchedReason = ref(false)
const dispatchReference = ref('')
const followUpNote = ref('')

const fieldErrors = ref({})
const generalError = ref('')
const serverConflictOrLimitNotice = ref('')

// Cross-tab & idempotent recovery state
const webLocksAvailable = ref(isWebLocksSupported())
const storageIntegrityError = ref('')
const reconcilingSnapshot = ref(false)
const submitting = ref(false)
const pendingSnapshot = ref(null)
const uncertainOutcome = ref(false)
const crossTabNotice = ref('')
const awaitingFreshCandidates = ref(false)
const loadedConfirmedMarker = ref(null)
const lastSubmitWasAttempted = ref(false)

let isComponentMounted = true
let candidateReqToken = 0
let reconcileToken = 0
let submitContextToken = 0
let reloadingForMarker = null
let hasLoadedCandidatesForContext = false
const inFlightRequestIds = new Set()
let stopCrossTabChannel = null

const recoveryContext = computed(() => ({
    kind: 'supplier_return',
    userId: authStore.user?.id,
    companyId: props.companyId,
    resourceId: props.receiptId,
}))

const isLockedRecovery = computed(() => Boolean(pendingSnapshot.value?.payload))
const isSubmitBlockedByInfra = computed(
    () => !webLocksAvailable.value || Boolean(storageIntegrityError.value)
)
const isSubmitBlockedByFreshness = computed(
    () =>
        !isLockedRecovery.value
        && (awaitingFreshCandidates.value || candidatesLoading.value || Boolean(candidatesError.value.message))
)

const knownRowsList = computed(() => {
    const merged = new Map()
    for (const [idStr, item] of Object.entries(candidateCacheByLineId.value)) {
        merged.set(Number(idStr), item)
    }
    for (const c of candidates.value) {
        merged.set(Number(c.goods_receipt_qc_result_line_id ?? c.id), c)
    }
    return Array.from(merged.values()).map((c) => {
        const lineId = Number(c.goods_receipt_qc_result_line_id ?? c.id)
        const restoredLine = (pendingSnapshot.value?.payload?.lines || []).find(
            (ln) => Number(ln.goods_receipt_qc_result_line_id) === lineId
        )
        return {
            ...c,
            goods_receipt_qc_result_line_id: lineId,
            quantity: isLockedRecovery.value
                ? (restoredLine?.quantity ?? '')
                : (rowQuantities.value[lineId] ?? ''),
        }
    })
})

const validationState = computed(() =>
    validateAndBuildSupplierReturnPayload({
        reason: reason.value,
        dispatchReference: dispatchReference.value,
        followUpNote: followUpNote.value,
        rows: knownRowsList.value,
        clientRequestId: pendingSnapshot.value?.payload?.client_request_id || generateUuidV4(),
    })
)

// Selected quarantine location lock when entering multiple lines
const activeSelectedLocationId = computed(() => {
    for (const row of knownRowsList.value) {
        const raw = String(row.quantity ?? '').trim()
        if (!raw) continue
        const parsed = parseNonNegativeDecimalInput(raw, { allowsFraction: row.allows_fraction !== false })
        if (parsed.valid && parsed.scaled > 0n && row.quarantine_location_id) {
            return Number(row.quarantine_location_id)
        }
    }
    return null
})

// Preview summary for user verification before posting
const previewRows = computed(() => {
    const out = []
    for (const row of knownRowsList.value) {
        const raw = String(row.quantity ?? '').trim()
        if (!raw) continue
        const parsed = parseNonNegativeDecimalInput(raw, { allowsFraction: row.allows_fraction !== false })
        if (!parsed.valid || parsed.scaled <= 0n) continue
        out.push({
            ...row,
            enteredCanonical: parsed.canonical,
            enteredScaled: parsed.scaled,
        })
    }
    return out
})

const previewLocationInfo = computed(() => {
    if (previewRows.value.length === 0) return null
    const first = previewRows.value[0]
    const distinctIds = new Set(previewRows.value.map((r) => Number(r.quarantine_location_id)))
    return {
        isSingleLocation: distinctIds.size === 1,
        locationId: first.quarantine_location_id,
        code: first.quarantine_location_code || first.quarantine_location?.code || `LOC-${first.quarantine_location_id}`,
        name: first.quarantine_location_name || first.quarantine_location?.name || 'Lokasi Karantina',
        type: first.quarantine_location?.type || 'quarantine',
        isActive: first.quarantine_location?.is_active !== false,
    }
})

const previewHeaderContext = computed(() => {
    const sample = previewRows.value[0] || candidates.value[0] || null
    return {
        poNumber: sample?.po_number || props.receipt?.po_number || '—',
        grnNumber: sample?.grn_number || props.receipt?.grn_number || `#${props.receiptId}`,
        supplierLabel: sample?.supplier_name
            ? (sample.supplier_code ? `${sample.supplier_code} — ${sample.supplier_name}` : sample.supplier_name)
            : (props.receipt?.supplier_name || 'Mengikuti supplier PO/GR'),
    }
})

// Count how many candidates share each allocation key to show helpful hint
const sharedAllocationCounts = computed(() => {
    const counts = new Map()
    for (const row of knownRowsList.value) {
        if (!row.quarantine_allocation_key) continue
        counts.set(row.quarantine_allocation_key, (counts.get(row.quarantine_allocation_key) || 0) + 1)
    }
    return counts
})

function isRowConflictingLocation(candidate) {
    const activeLoc = activeSelectedLocationId.value
    if (!activeLoc || !candidate?.quarantine_location_id) return false
    const lineId = Number(candidate.goods_receipt_qc_result_line_id ?? candidate.id)
    const raw = String(rowQuantities.value[lineId] ?? '').trim()
    if (raw) {
        const parsed = parseNonNegativeDecimalInput(raw, { allowsFraction: candidate.allows_fraction !== false })
        if (parsed.valid && parsed.scaled > 0n) return false
    }
    return Number(candidate.quarantine_location_id) !== Number(activeLoc)
}

function getLineClientError(lineId) {
    const show = lastSubmitWasAttempted.value || touchedLines.value[lineId]
    if (show && validationState.value.errors[`lines.${lineId}.quantity`]) {
        return validationState.value.errors[`lines.${lineId}.quantity`]
    }
    if (fieldErrors.value[`lines.${lineId}.quantity`]?.[0]) {
        return fieldErrors.value[`lines.${lineId}.quantity`][0]
    }
    const idx = validationState.value.payload.lines.findIndex(
        (ln) => Number(ln.goods_receipt_qc_result_line_id) === Number(lineId)
    )
    if (idx >= 0 && fieldErrors.value[`lines.${idx}.quantity`]?.[0]) {
        return fieldErrors.value[`lines.${idx}.quantity`][0]
    }
    return ''
}

function getReasonError() {
    if ((lastSubmitWasAttempted.value || touchedReason.value) && validationState.value.errors.reason) {
        return validationState.value.errors.reason
    }
    return fieldErrors.value.reason?.[0] || ''
}

function clearDraftAndStaleCandidates() {
    candidates.value = []
    candidateCacheByLineId.value = {}
    candidatesPagination.value = {
        ...candidatesPagination.value,
        current_page: 1,
    }
    pendingSnapshot.value = null
    uncertainOutcome.value = false
    resetFormValues()
}

function beginPostConfirmationReload(noticeText, targetMarker = undefined, { syncParent = false } = {}) {
    // Invalidate any pre-confirmation in-flight GET immediately, wipe stale draft + cross-page cache,
    // and lock posting until fresh post-confirmation candidates complete and bind loadedConfirmedMarker.
    const latestMarker = targetMarker !== undefined
        ? targetMarker
        : readCrossTabConfirmedMarker(recoveryContext.value)
    if (
        awaitingFreshCandidates.value
        && candidatesLoading.value
        && (latestMarker || null) === reloadingForMarker
    ) {
        return
    }
    reloadingForMarker = latestMarker || null
    candidateReqToken += 1
    clearDraftAndStaleCandidates()
    awaitingFreshCandidates.value = true
    if (noticeText) {
        crossTabNotice.value = noticeText
    }
    if (syncParent) {
        emit('submitted', null)
    }
    return fetchCandidates(1)
}

function hydrateFromSnapshot(snapshot) {
    pendingSnapshot.value = snapshot || null
    if (!snapshot?.payload) {
        uncertainOutcome.value = false
        return
    }

    uncertainOutcome.value = true
    reason.value = snapshot.payload.reason || ''
    dispatchReference.value = snapshot.payload.dispatch_reference || ''
    followUpNote.value = snapshot.payload.follow_up_note || ''

    const nextQuantities = {}
    const nextCache = { ...candidateCacheByLineId.value }
    for (const line of snapshot.payload.lines || []) {
        const lineId = Number(line.goods_receipt_qc_result_line_id)
        if (!lineId) continue
        nextQuantities[lineId] = String(line.quantity ?? '')
        if (!nextCache[lineId]) {
            nextCache[lineId] = {
                id: lineId,
                goods_receipt_qc_result_line_id: lineId,
                item_name: `Baris Hasil QC #${lineId}`,
                lot_number: null,
                unit_code: '',
                quarantine_location_id: null,
                quarantine_location_code: 'Karantina',
                quarantine_location_name: 'Menunggu sinkron kandidat',
                quantity_returnable: line.quantity,
                quantity_quarantine_held: line.quantity,
            }
        }
    }
    rowQuantities.value = nextQuantities
    candidateCacheByLineId.value = nextCache
}

function resetFormValues() {
    rowQuantities.value = {}
    touchedLines.value = {}
    reason.value = ''
    touchedReason.value = false
    dispatchReference.value = ''
    followUpNote.value = ''
    fieldErrors.value = {}
    generalError.value = ''
    serverConflictOrLimitNotice.value = ''
    lastSubmitWasAttempted.value = false
}

async function fetchCandidates(page = 1) {
    const reqCompanyId = props.companyId
    const reqReceiptId = props.receiptId
    const reqUserId = authStore.user?.id
    const ctx = { kind: 'supplier_return', userId: reqUserId, companyId: reqCompanyId, resourceId: reqReceiptId }

    candidatesError.value = { status: null, message: '' }

    if (!reqCompanyId || !reqReceiptId || !isPostedReceipt.value) {
        candidateReqToken += 1
        hasLoadedCandidatesForContext = false
        reloadingForMarker = null
        candidates.value = []
        awaitingFreshCandidates.value = false
        emit('candidates-loaded', [])
        return
    }

    const markerBeforeGet = inspectCrossTabConfirmedMarker(ctx)
    if (markerBeforeGet.status === 'read_error' || markerBeforeGet.status === 'corrupt') {
        storageIntegrityError.value = markerBeforeGet.error
        candidates.value = []
        return
    }

    const markerBeforeValue = markerBeforeGet.status === 'valid' ? markerBeforeGet.marker : null

    // Guard all fetchCandidates callers ("Muat Ulang", pagination, per_page, refresh) against
    // confirmations committed on another tab before this GET even started (e.g. while storage/BC
    // events were delayed or suppressed). Compare against loadedConfirmedMarker bound to current UI state.
    if (awaitingFreshCandidates.value) {
        if (markerBeforeValue !== reloadingForMarker) {
            const meta = markerBeforeGet.data?.confirmedByUuid?.[markerBeforeGet.data.latestClientRequestId]
            return beginPostConfirmationReload(
                meta?.returnNumber
                    ? `Retur supplier ${meta.returnNumber} baru saja terkonfirmasi di tab lain. Memuat kandidat & saldo Karantina terbaru…`
                    : 'Retur supplier baru saja terkonfirmasi di tab lain. Memuat kandidat & saldo Karantina terbaru…',
                markerBeforeValue,
                { syncParent: true }
            )
        }
    } else if (hasLoadedCandidatesForContext && markerBeforeValue !== loadedConfirmedMarker.value) {
        const meta = markerBeforeGet.data?.confirmedByUuid?.[markerBeforeGet.data.latestClientRequestId]
        return beginPostConfirmationReload(
            meta?.returnNumber
                ? `Konfirmasi retur supplier ${meta.returnNumber} dari tab lain terdeteksi. Memuat kandidat & saldo Karantina terbaru…`
                : 'Konfirmasi retur supplier dari tab lain terdeteksi. Memuat kandidat & saldo Karantina terbaru…',
            markerBeforeValue,
            { syncParent: true }
        )
    }

    const token = ++candidateReqToken
    const isCurrentLoad = () =>
        isComponentMounted
        && token === candidateReqToken
        && reqCompanyId === props.companyId
        && reqReceiptId === props.receiptId
        && reqUserId === authStore.user?.id

    candidatesLoading.value = true
    try {
        const targetPage = awaitingFreshCandidates.value ? 1 : page
        const response = await listGoodsReceiptSupplierReturns(reqCompanyId, reqReceiptId, {
            view: 'candidates',
            per_page: candidatesPerPage.value,
            page: targetPage,
        })
        if (!isCurrentLoad()) return

        const markerAfterGet = inspectCrossTabConfirmedMarker(ctx)
        const snapAfterGet = inspectCrossTabPendingActionSnapshot(ctx, { migrateLegacy: false })
        if (snapAfterGet.status === 'read_error' || snapAfterGet.status === 'corrupt') {
            storageIntegrityError.value = snapAfterGet.error
            candidates.value = []
            return
        }
        if (markerAfterGet.status === 'read_error' || markerAfterGet.status === 'corrupt') {
            storageIntegrityError.value = markerAfterGet.error
            candidates.value = []
            return
        }

        const markerAfterValue = markerAfterGet.status === 'valid' ? markerAfterGet.marker : null

        // Critical cross-tab race check: if another tab confirmed while GET was in flight,
        // this GET response is pre-confirmation / stale -> invalidate and reload from scratch!
        if (markerBeforeValue !== markerAfterValue) {
            const meta = markerAfterGet.data?.confirmedByUuid?.[markerAfterGet.data.latestClientRequestId]
            beginPostConfirmationReload(
                meta?.returnNumber
                    ? `Konfirmasi retur supplier ${meta.returnNumber} dari tab lain terdeteksi saat memuat kandidat. Memuat ulang kandidat terbaru…`
                    : 'Konfirmasi retur supplier pada tab lain terdeteksi saat memuat kandidat. Memuat ulang kandidat terbaru…',
                markerAfterValue,
                { syncParent: true }
            )
            return
        }

        const list = Array.isArray(response?.data) ? response.data : []
        candidates.value = list
        const nextCache = { ...candidateCacheByLineId.value }
        for (const row of list) {
            const lid = Number(row.goods_receipt_qc_result_line_id ?? row.id)
            if (lid > 0) nextCache[lid] = row
        }
        candidateCacheByLineId.value = nextCache

        const meta = response?.meta || {}
        candidatesPagination.value = {
            current_page: meta.current_page ?? targetPage,
            last_page: meta.last_page ?? 1,
            per_page: meta.per_page ?? candidatesPerPage.value,
            total: meta.total ?? list.length,
            from: meta.from ?? 0,
            to: meta.to ?? 0,
        }

        // Bind loadedConfirmedMarker strictly to the marker validated alongside these loaded candidates.
        hasLoadedCandidatesForContext = true
        loadedConfirmedMarker.value = markerAfterValue
        awaitingFreshCandidates.value = false
        reloadingForMarker = null
        if (snapAfterGet.status === 'valid') {
            hydrateFromSnapshot(snapAfterGet.snapshot)
        } else if (crossTabNotice.value) {
            crossTabNotice.value =
                'Kandidat & saldo Karantina terbaru telah dimuat; isi form baru hanya jika ingin mengajukan retur lanjutan.'
        }
        emit('candidates-loaded', list)
    } catch (error) {
        if (!isCurrentLoad()) return
        const parsed = extractApiError(error, 'Gagal memuat kandidat retur supplier.')
        candidatesError.value = { status: parsed.status, message: parsed.message }
        candidates.value = []
    } finally {
        if (isCurrentLoad()) {
            candidatesLoading.value = false
        }
    }
}

async function reconcilePendingReturn({ notifyIfUnresolved = false } = {}) {
    const token = ++reconcileToken
    const ctx = { ...recoveryContext.value }
    if (!ctx.userId || !ctx.companyId || !ctx.resourceId) {
        pendingSnapshot.value = null
        uncertainOutcome.value = false
        return
    }

    webLocksAvailable.value = isWebLocksSupported()
    if (!webLocksAvailable.value) {
        const localCheck = inspectCrossTabPendingActionSnapshot(ctx)
        if (localCheck.status === 'valid') hydrateFromSnapshot(localCheck.snapshot)
        return
    }

    reconcilingSnapshot.value = true
    storageIntegrityError.value = ''

    try {
        const migrated = await migrateLegacyCrossTabSnapshot(ctx)
        if (token !== reconcileToken || !isComponentMounted) return
        if (!migrated.ok) {
            storageIntegrityError.value = migrated.error
            if (migrated.snapshot) hydrateFromSnapshot(migrated.snapshot)
            return
        }

        const inspected = inspectCrossTabPendingActionSnapshot(ctx, { migrateLegacy: false })
        if (inspected.status === 'read_error' || inspected.status === 'corrupt') {
            storageIntegrityError.value = inspected.error
            pendingSnapshot.value = null
            uncertainOutcome.value = false
            return
        }

        if (inspected.status !== 'valid' || !inspected.snapshot?.payload?.client_request_id) {
            pendingSnapshot.value = null
            uncertainOutcome.value = false
            const markerCheck = inspectCrossTabConfirmedMarker(ctx)
            if (
                markerCheck.status === 'valid'
                && markerCheck.marker !== loadedConfirmedMarker.value
                && !candidatesLoading.value
                && !awaitingFreshCandidates.value
            ) {
                const meta = markerCheck.data?.confirmedByUuid?.[markerCheck.data.latestClientRequestId]
                beginPostConfirmationReload(
                    meta?.returnNumber
                        ? `Retur supplier ${meta.returnNumber} telah terkonfirmasi di tab lain. Memuat kandidat Karantina terbaru…`
                        : 'Retur supplier telah terkonfirmasi di tab lain. Memuat kandidat Karantina terbaru…',
                    markerCheck.marker
                )
            }
            return
        }

        const snap = inspected.snapshot
        hydrateFromSnapshot(snap)
        const snapUuid = String(snap.payload.client_request_id).trim().toLowerCase()

        // Read-only reconciliation (0 auto-POST)
        try {
            const res = await listGoodsReceiptSupplierReturns(ctx.companyId, ctx.resourceId, {
                view: 'history',
                client_request_id: snapUuid,
                per_page: 25,
            })
            if (token !== reconcileToken || !isComponentMounted) return

            const rows = Array.isArray(res?.data) ? res.data : []
            const matched = rows.find((doc) =>
                isValidSupplierReturnDocument(doc, {
                    companyId: ctx.companyId,
                    receiptId: ctx.resourceId,
                    clientRequestId: snapUuid,
                    expectedStatuses: ['posted', 'reversed'],
                })
            )

            if (matched) {
                const finalized = await finalizeConfirmedSupplierReturnSnapshot(ctx, {
                    expectedClientRequestId: snapUuid,
                    receiptId: matched.goods_receipt_id,
                    grnNumber: matched.grn_number || props.receipt?.grn_number || null,
                    supplierReturnId: matched.id,
                    returnNumber: matched.return_number || null,
                })
                if (token !== reconcileToken || !isComponentMounted) return

                if (!finalized.ok) {
                    uncertainOutcome.value = true
                    generalError.value = finalized.error
                    return
                }

                broadcastCrossTabActionEvent(ctx, {
                    type: 'confirmed',
                    clientRequestId: snapUuid,
                    receiptId: matched.goods_receipt_id,
                    supplierReturnId: matched.id,
                    returnNumber: matched.return_number || null,
                })

                showToast.success(
                    'Retur Supplier Terkonfirmasi',
                    `Dokumen ${matched.return_number} sudah tercatat di server dengan UUID asli.`
                )
                emit('reconciled', matched)
                emit('submitted', matched)
                beginPostConfirmationReload(
                    `Dokumen ${matched.return_number} sudah terkonfirmasi di server. Memuat kandidat Karantina terbaru…`
                )
                return
            }

            // GET empty or invalid doc -> KEEP snapshot locked so user retries with original UUID
            uncertainOutcome.value = true
            if (notifyIfUnresolved) {
                generalError.value =
                    'Dokumen retur dengan UUID asli belum ditemukan di server. Snapshot tetap dipertahankan — klik "Coba Ulang Retur Supplier" untuk mengirim ulang UUID & payload identik.'
            }
        } catch (err) {
            if (token !== reconcileToken || !isComponentMounted) return
            const parsed = extractApiError(err, 'Gagal memverifikasi status retur di server.')
            uncertainOutcome.value = true
            if (notifyIfUnresolved) {
                generalError.value = `${parsed.message} Snapshot UUID asli tetap dipertahankan.`
            }
        }
    } finally {
        if (token === reconcileToken) {
            reconcilingSnapshot.value = false
        }
    }
}

async function executeSubmit(payloadToSend, isRetry = false) {
    const reqUuid = String(payloadToSend?.client_request_id ?? '').trim().toLowerCase()
    if (
        submitting.value
        || reconcilingSnapshot.value
        || !reqUuid
        || inFlightRequestIds.has(reqUuid)
    ) {
        return
    }

    const ctx = { ...recoveryContext.value }
    const token = ++submitContextToken
    const wasUncertainBeforeAttempt = Boolean(isRetry || uncertainOutcome.value)

    const isOriginContextActive = () =>
        isComponentMounted
        && token === submitContextToken
        && Number(recoveryContext.value.userId) === Number(ctx.userId)
        && Number(recoveryContext.value.companyId) === Number(ctx.companyId)
        && Number(recoveryContext.value.resourceId) === Number(ctx.resourceId)
        && (
            !pendingSnapshot.value
            || String(pendingSnapshot.value.payload?.client_request_id ?? '').trim().toLowerCase() === reqUuid
        )

    inFlightRequestIds.add(reqUuid)
    submitting.value = true
    fieldErrors.value = {}
    generalError.value = ''
    serverConflictOrLimitNotice.value = ''
    crossTabNotice.value = ''

    try {
        const coord = await coordinateSupplierReturnSubmit(ctx, {
            payload: payloadToSend,
            isRetry,
            expectedConfirmedMarker: loadedConfirmedMarker.value,
            onExecute: async (activeSnapshot) => {
                if (isOriginContextActive()) {
                    pendingSnapshot.value = activeSnapshot
                }

                try {
                    const result = await createGoodsReceiptSupplierReturn(
                        ctx.companyId,
                        ctx.resourceId,
                        activeSnapshot.payload
                    )

                    const isValidDoc =
                        (result.status === 200 || result.status === 201)
                        && isValidSupplierReturnDocument(result.data, {
                            companyId: ctx.companyId,
                            receiptId: ctx.resourceId,
                            clientRequestId: reqUuid,
                            expectedStatuses: ['posted', 'reversed'],
                        })

                    if (!isValidDoc) {
                        broadcastCrossTabActionEvent(ctx, { type: 'uncertain', clientRequestId: reqUuid })
                        if (!isOriginContextActive()) return
                        uncertainOutcome.value = true
                        generalError.value =
                            'Respons server tidak memuat data dokumen retur supplier yang valid sehingga hasil belum pasti. Gunakan "Coba Ulang Retur Supplier" dengan UUID & payload yang sama.'
                        return
                    }

                    const finalized = await finalizeConfirmedSupplierReturnSnapshot(ctx, {
                        expectedClientRequestId: activeSnapshot.payload.client_request_id,
                        receiptId: result.data.goods_receipt_id,
                        grnNumber: result.data.grn_number || props.receipt?.grn_number || null,
                        supplierReturnId: result.data.id,
                        returnNumber: result.data.return_number || null,
                    })

                    if (!finalized.ok) {
                        broadcastCrossTabActionEvent(ctx, { type: 'uncertain', clientRequestId: reqUuid })
                        if (!isOriginContextActive()) return
                        pendingSnapshot.value = activeSnapshot
                        uncertainOutcome.value = true
                        generalError.value = finalized.error
                        return
                    }

                    broadcastCrossTabActionEvent(ctx, {
                        type: 'confirmed',
                        clientRequestId: reqUuid,
                        receiptId: result.data.goods_receipt_id,
                        supplierReturnId: result.data.id,
                        returnNumber: result.data.return_number || null,
                    })

                    if (!isOriginContextActive()) return

                    reloadingForMarker = finalized.marker || readCrossTabConfirmedMarker(ctx) || null
                    clearDraftAndStaleCandidates()
                    awaitingFreshCandidates.value = true
                    showToast.success(
                        result.status === 200 ? 'Retur Sudah Tercatat (Replay)' : 'Retur Supplier Diposting',
                        result.message
                    )
                    emit('submitted', result.data)
                    await fetchCandidates(1)
                } catch (error) {
                    const parsed = extractApiError(error, 'Gagal memposting retur supplier.')
                    if (isUncertainOutcome(parsed)) {
                        broadcastCrossTabActionEvent(ctx, { type: 'uncertain', clientRequestId: reqUuid })
                        if (!isOriginContextActive()) return
                        uncertainOutcome.value = true
                        generalError.value = isRetry
                            ? `Percobaan ulang belum mendapat kepastian (${parsed.message}). Klik "Coba Ulang Retur Supplier" dengan UUID & payload identik.`
                            : `Hasil posting retur belum pasti (${parsed.message}). Klik "Coba Ulang Retur Supplier" untuk mengirim ulang dengan UUID & payload yang sama.`
                        return
                    }

                    if (wasUncertainBeforeAttempt || parsed.status === 409) {
                        broadcastCrossTabActionEvent(ctx, { type: 'uncertain', clientRequestId: reqUuid })
                        if (!isOriginContextActive()) return
                        uncertainOutcome.value = true
                        fieldErrors.value = parsed.status === 422 ? (parsed.errors || {}) : {}
                        if (parsed.status === 409) {
                            generalError.value = `${parsed.message || 'Konflik UUID/data permintaan.'} (HTTP 409) — Snapshot tetap dikunci dengan UUID asli; muat ulang histori retur atau cek status di server.`
                        } else {
                            generalError.value = `${parsed.message} Snapshot tetap dikunci agar tidak mengirim UUID baru sebelum percobaan awal terkonfirmasi.`
                        }
                        return
                    }

                    // Definitive error on first attempt (e.g. 422 stock changed / 403 / 404)
                    const cleared = await clearVerifiedCrossTabPendingActionSnapshot(ctx, {
                        expectedClientRequestId: activeSnapshot.payload.client_request_id,
                    })
                    if (!cleared.ok) {
                        if (!isOriginContextActive()) return
                        pendingSnapshot.value = activeSnapshot
                        uncertainOutcome.value = true
                        generalError.value = `${parsed.message} Pembersihan snapshot gagal diverifikasi (${cleared.error}); form tetap dikunci untuk keamanan.`
                        return
                    }
                    broadcastCrossTabActionEvent(ctx, {
                        type: 'cleared_first_attempt',
                        clientRequestId: reqUuid,
                    })
                    if (!isOriginContextActive()) return
                    pendingSnapshot.value = null
                    uncertainOutcome.value = false
                    if (parsed.status === 422) {
                        fieldErrors.value = parsed.errors || {}
                        generalError.value = parsed.message
                        serverConflictOrLimitNotice.value =
                            'Server menolak kuantitas/status saat ini. Daftar kandidat dimuat ulang agar batas Karantina terbaru terlihat.'
                        // Reload latest candidates silently without wiping entered values
                        fetchCandidates(candidatesPagination.value.current_page || 1)
                    } else {
                        generalError.value = parsed.message
                    }
                }
            },
        })

        if (!coord.ok && isOriginContextActive()) {
            if (coord.reason === 'adopted_existing' || coord.reason === 'in_flight_other_tab') {
                if (coord.snapshot) {
                    hydrateFromSnapshot(coord.snapshot)
                    generalError.value = coord.error
                } else {
                    crossTabNotice.value = coord.error
                    await fetchCandidates(1)
                }
            } else if (coord.reason === 'stale_summary_confirmed_elsewhere' || coord.reason === 'already_resolved') {
                beginPostConfirmationReload(
                    coord.error || 'Retur supplier telah terkonfirmasi pada tab lain. Memuat kandidat Karantina terbaru…'
                )
                emit('submitted', null)
            } else {
                if (coord.reason === 'web_locks_unavailable') {
                    webLocksAvailable.value = false
                }
                if (['storage_read_failed', 'storage_corrupt', 'marker_read_failed', 'marker_corrupt'].includes(coord.reason)) {
                    storageIntegrityError.value = coord.error
                }
                generalError.value = coord.error || 'Koordinasi penyimpanan antartab gagal sehingga pengiriman ditahan.'
            }
        }
    } finally {
        inFlightRequestIds.delete(reqUuid)
        if (isOriginContextActive()) {
            submitting.value = false
        }
    }
}

async function handleSubmit() {
    if (
        !canPost.value
        || submitting.value
        || reconcilingSnapshot.value
        || isSubmitBlockedByInfra.value
        || isSubmitBlockedByFreshness.value
    ) {
        return
    }
    if (pendingSnapshot.value?.payload) {
        await executeSubmit(pendingSnapshot.value.payload, true)
        return
    }

    lastSubmitWasAttempted.value = true
    touchedReason.value = true
    const val = validationState.value
    if (!val.valid) {
        const formatted = {}
        for (const [k, v] of Object.entries(val.errors)) {
            formatted[k] = [v]
        }
        fieldErrors.value = formatted
        generalError.value =
            val.errors.quarantine_location_id
            || val.errors.lines
            || val.errors.reason
            || Object.values(val.errors)[0]
            || 'Periksa kembali input retur supplier.'
        return
    }

    await executeSubmit(val.payload, false)
}

function getRowQtyValue(candidate) {
    const lineId = Number(candidate.goods_receipt_qc_result_line_id ?? candidate.id)
    if (pendingSnapshot.value?.payload?.lines) {
        const found = pendingSnapshot.value.payload.lines.find(
            (ln) => Number(ln.goods_receipt_qc_result_line_id) === lineId
        )
        return found ? String(found.quantity ?? '') : ''
    }
    return rowQuantities.value[lineId] ?? ''
}

function setRowQty(lineId, value) {
    if (isLockedRecovery.value) return
    rowQuantities.value = {
        ...rowQuantities.value,
        [lineId]: value,
    }
    if (fieldErrors.value[`lines.${lineId}.quantity`]) {
        const nextErr = { ...fieldErrors.value }
        delete nextErr[`lines.${lineId}.quantity`]
        fieldErrors.value = nextErr
    }
}

function fillMaxReturnable(candidate) {
    if (isLockedRecovery.value || !canPost.value) return
    const lineId = Number(candidate.goods_receipt_qc_result_line_id ?? candidate.id)
    if (isRowConflictingLocation(candidate)) return

    let maxScaled = parseScaledQuantity(candidate.quantity_returnable) ?? 0n
    const heldScaled = parseScaledQuantity(candidate.quantity_quarantine_held) ?? 0n
    const allocKey = candidate.quarantine_allocation_key
    if (allocKey) {
        let usedSibling = 0n
        for (const row of knownRowsList.value) {
            const otherId = Number(row.goods_receipt_qc_result_line_id ?? row.id)
            if (otherId === lineId || row.quarantine_allocation_key !== allocKey) continue
            const raw = String(rowQuantities.value[otherId] ?? '').trim()
            if (!raw) continue
            const p = parseNonNegativeDecimalInput(raw, { allowsFraction: row.allows_fraction !== false })
            if (p.valid && p.scaled > 0n) usedSibling += p.scaled
        }
        const remainingAlloc = heldScaled > usedSibling ? heldScaled - usedSibling : 0n
        if (remainingAlloc < maxScaled) {
            maxScaled = remainingAlloc
        }
    }

    if (candidate.allows_fraction === false) {
        maxScaled = (maxScaled / 10000n) * 10000n
    }

    setRowQty(lineId, scaledToCanonicalString(maxScaled))
    touchedLines.value = { ...touchedLines.value, [lineId]: true }
}

function clearLineQty(lineId) {
    if (isLockedRecovery.value) return
    const next = { ...rowQuantities.value }
    delete next[lineId]
    rowQuantities.value = next
}

function handleCrossTabNotification(evPayload) {
    if (!isComponentMounted || !evPayload || submitting.value) return
    const ctx = recoveryContext.value
    const snapInspect = inspectCrossTabPendingActionSnapshot(ctx, { migrateLegacy: false })
    const markerInspect = inspectCrossTabConfirmedMarker(ctx)
    if (snapInspect.status === 'read_error' || snapInspect.status === 'corrupt') {
        storageIntegrityError.value = snapInspect.error
        return
    }
    if (markerInspect.status === 'read_error' || markerInspect.status === 'corrupt') {
        storageIntegrityError.value = markerInspect.error
        return
    }

    const localSnap = snapInspect.status === 'valid' ? snapInspect.snapshot : null
    if (evPayload.type === 'confirmed') {
        beginPostConfirmationReload(
            evPayload.returnNumber
                ? `Retur supplier ${evPayload.returnNumber} baru saja terkonfirmasi di tab lain. Memuat kandidat & saldo Karantina terbaru…`
                : 'Retur supplier baru saja terkonfirmasi di tab lain. Memuat kandidat & saldo Karantina terbaru…'
        )
        emit('submitted', null)
        return
    }

    if (evPayload.type === 'snapshot_saved' || evPayload.type === 'uncertain') {
        if (localSnap) {
            storageIntegrityError.value = ''
            hydrateFromSnapshot(localSnap)
            crossTabNotice.value =
                'Pengajuan retur supplier belum terkonfirmasi terdeteksi dari tab lain dan disinkronkan dengan UUID asli.'
        } else if (markerInspect.status === 'valid' && markerInspect.marker !== loadedConfirmedMarker.value) {
            const meta = markerInspect.data?.confirmedByUuid?.[markerInspect.data.latestClientRequestId]
            beginPostConfirmationReload(
                meta?.returnNumber
                    ? `Retur supplier ${meta.returnNumber} baru saja terkonfirmasi di tab lain. Memuat kandidat & saldo Karantina terbaru…`
                    : 'Retur supplier baru saja terkonfirmasi di tab lain. Memuat kandidat & saldo Karantina terbaru…'
            )
            emit('submitted', null)
        }
        return
    }

    if (evPayload.type === 'cleared_first_attempt') {
        if (!localSnap && pendingSnapshot.value) {
            pendingSnapshot.value = null
            uncertainOutcome.value = false
            crossTabNotice.value = ''
            fetchCandidates(1)
        }
    }
}

function handleStorageEvent(event) {
    if (!isComponentMounted || submitting.value || !event?.key) return
    const ctx = recoveryContext.value
    const ctxKey = getPendingActionStorageKey(ctx)
    const markerKey = getPendingActionConfirmedMarkerKey(ctx)
    if (!ctxKey || !markerKey) return
    if (event.key !== ctxKey && event.key !== markerKey) return

    const markerInspect = inspectCrossTabConfirmedMarker(ctx)
    if (markerInspect.status === 'read_error' || markerInspect.status === 'corrupt') {
        storageIntegrityError.value = markerInspect.error
        return
    }

    if (event.key === markerKey) {
        if (markerInspect.status === 'valid' && markerInspect.marker !== loadedConfirmedMarker.value) {
            const meta = markerInspect.data?.confirmedByUuid?.[markerInspect.data.latestClientRequestId]
            beginPostConfirmationReload(
                meta?.returnNumber
                    ? `Konfirmasi retur supplier ${meta.returnNumber} dari tab lain terdeteksi. Memuat kandidat & saldo Karantina terbaru…`
                    : 'Konfirmasi retur supplier dari tab lain terdeteksi. Memuat kandidat & saldo Karantina terbaru…'
            )
            emit('submitted', null)
        }
        return
    }

    // event.key === ctxKey
    if (event.newValue) {
        const inspected = inspectCrossTabPendingActionSnapshot(ctx, { migrateLegacy: false })
        if (inspected.status === 'read_error' || inspected.status === 'corrupt') {
            storageIntegrityError.value = inspected.error
            return
        }
        if (inspected.status === 'valid') {
            storageIntegrityError.value = ''
            hydrateFromSnapshot(inspected.snapshot)
            crossTabNotice.value = 'Snapshot retur aktif dari tab lain disinkronkan.'
        }
        return
    }

    // Delayed storage deletion event arriving after Tab A already wrote marker & cleared snapshot
    if (markerInspect.status === 'valid' && markerInspect.marker !== loadedConfirmedMarker.value) {
        const meta = markerInspect.data?.confirmedByUuid?.[markerInspect.data.latestClientRequestId]
        beginPostConfirmationReload(
            meta?.returnNumber
                ? `Konfirmasi retur supplier ${meta.returnNumber} dari tab lain terdeteksi. Memuat kandidat & saldo Karantina terbaru…`
                : 'Konfirmasi retur supplier dari tab lain terdeteksi. Memuat kandidat & saldo Karantina terbaru…'
        )
        emit('submitted', null)
    } else if (pendingSnapshot.value) {
        pendingSnapshot.value = null
        uncertainOutcome.value = false
        fetchCandidates(1)
    }
}

function handleVisibilityChange() {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return
    if (!isComponentMounted || submitting.value) return
    const ctx = recoveryContext.value
    const markerInspect = inspectCrossTabConfirmedMarker(ctx)
    if (markerInspect.status === 'read_error' || markerInspect.status === 'corrupt') {
        storageIntegrityError.value = markerInspect.error
        return
    }
    if (markerInspect.status === 'valid' && markerInspect.marker !== loadedConfirmedMarker.value) {
        const meta = markerInspect.data?.confirmedByUuid?.[markerInspect.data.latestClientRequestId]
        beginPostConfirmationReload(
            meta?.returnNumber
                ? `Retur supplier ${meta.returnNumber} telah terkonfirmasi di tab lain. Memuat kandidat Karantina terbaru…`
                : 'Retur supplier telah terkonfirmasi di tab lain. Memuat kandidat Karantina terbaru…'
        )
        emit('submitted', null)
        return
    }
    reconcilePendingReturn({ notifyIfUnresolved: false })
}

function syncCrossTabSubscription() {
    if (typeof stopCrossTabChannel === 'function') {
        stopCrossTabChannel()
        stopCrossTabChannel = null
    }
    stopCrossTabChannel = subscribeCrossTabActionEvents(
        recoveryContext.value,
        handleCrossTabNotification
    )
}

watch(candidatesPerPage, () => {
    fetchCandidates(1)
})

watch(
    () => [props.companyId, props.receiptId, authStore.user?.id],
    () => {
        candidateReqToken += 1
        reconcileToken += 1
        submitContextToken += 1
        clearDraftAndStaleCandidates()
        hasLoadedCandidatesForContext = false
        reloadingForMarker = null
        awaitingFreshCandidates.value = false
        loadedConfirmedMarker.value = null
        crossTabNotice.value = ''
        syncCrossTabSubscription()
        fetchCandidates(1)
        reconcilePendingReturn({ notifyIfUnresolved: false })
    }
)

watch(
    () => [props.receipt?.status, props.receipt?.stock_posting_id, props.refreshTrigger],
    () => {
        if (!awaitingFreshCandidates.value) {
            fetchCandidates(candidatesPagination.value.current_page || 1)
        }
        reconcilePendingReturn({ notifyIfUnresolved: false })
    }
)

onMounted(() => {
    isComponentMounted = true
    webLocksAvailable.value = isWebLocksSupported()
    syncCrossTabSubscription()
    if (typeof window !== 'undefined') {
        window.addEventListener('storage', handleStorageEvent)
    }
    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', handleVisibilityChange)
    }
    fetchCandidates(1)
    reconcilePendingReturn({ notifyIfUnresolved: false })
})

onBeforeUnmount(() => {
    isComponentMounted = false
    if (typeof stopCrossTabChannel === 'function') stopCrossTabChannel()
    if (typeof window !== 'undefined') {
        window.removeEventListener('storage', handleStorageEvent)
    }
    if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
})
</script>

<template>
    <div class="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <!-- Header -->
        <div class="px-5 py-4 border-b border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-start gap-2.5">
                <div class="p-2 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 shrink-0 mt-0.5">
                    <PackageX class="w-4 h-4" aria-hidden="true" />
                </div>
                <div>
                    <h2 class="text-base font-semibold text-slate-900">
                        Kandidat Karantina &amp; Retur Supplier
                    </h2>
                    <p class="text-xs text-slate-600 mt-0.5">
                        Ambil barang gagal QC di lokasi Karantina untuk dikembalikan ke supplier. Satu dokumen retur dibatasi untuk satu lokasi Karantina.
                    </p>
                </div>
            </div>

            <div class="flex flex-wrap items-center gap-2">
                <label for="sr-candidates-per-page" class="text-xs font-medium text-slate-600">
                    Tampilkan
                </label>
                <select
                    id="sr-candidates-per-page"
                    v-model.number="candidatesPerPage"
                    :disabled="candidatesLoading"
                    class="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/10"
                >
                    <option :value="2">2 baris</option>
                    <option :value="5">5 baris</option>
                    <option :value="10">10 baris</option>
                    <option :value="25">25 baris</option>
                </select>
                <BaseButton
                    variant="secondary"
                    size="xs"
                    :disabled="candidatesLoading"
                    @click="fetchCandidates(candidatesPagination.current_page)"
                >
                    <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': candidatesLoading }" />
                    <span>Muat Ulang</span>
                </BaseButton>
            </div>
        </div>

        <div class="p-5 space-y-4">
            <!-- Read-only info banner when user lacks supplier-return.post permission -->
            <div
                v-if="!canPost"
                role="status"
                class="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700 flex items-start gap-2.5"
            >
                <Lock class="w-4 h-4 text-slate-500 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                    Anda dapat memantau kandidat gagal QC di Karantina, namun pengajuan dokumen retur supplier memerlukan izin
                    <code class="font-mono text-slate-900">goods-receipts.supplier-return.post</code>.
                </span>
            </div>

            <!-- Cross-tab notice & post-confirmation freshness hold -->
            <div
                v-if="crossTabNotice || awaitingFreshCandidates"
                role="status"
                aria-live="polite"
                class="rounded-xl border px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2"
                :class="awaitingFreshCandidates
                    ? 'border-amber-200 bg-amber-50 text-amber-950'
                    : 'border-blue-200 bg-blue-50 text-[#014BAA]'"
            >
                <div class="flex items-center gap-2">
                    <Loader2 v-if="awaitingFreshCandidates && candidatesLoading" class="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                    <CheckCircle2 v-else class="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                        {{
                            crossTabNotice
                            || 'Sedang memuat ulang kandidat & saldo Karantina terbaru pascakonfirmasi…'
                        }}
                    </span>
                </div>
                <BaseButton
                    v-if="awaitingFreshCandidates && !candidatesLoading"
                    variant="secondary"
                    size="xs"
                    @click="fetchCandidates(1)"
                >
                    <RefreshCw class="w-3.5 h-3.5" />
                    <span>Muat Ulang Kandidat Terbaru</span>
                </BaseButton>
            </div>

            <!-- Infra lock / storage corruption / Web Locks unavailable (fail-closed) -->
            <div
                v-if="!webLocksAvailable || storageIntegrityError"
                role="alert"
                class="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3.5 text-xs text-rose-900 space-y-1.5"
            >
                <div class="flex items-start gap-2 font-semibold">
                    <ShieldAlert class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>Koordinasi Pengiriman Terkunci (0 POST)</span>
                </div>
                <p>
                    {{
                        storageIntegrityError
                            || 'Browser tidak mendukung Web Locks atau akses penyimpanan gagal. Pengiriman retur ditahan agar tidak terjadi pencatatan ganda lintas tab.'
                    }}
                </p>
            </div>

            <!-- Active Idempotent Recovery Banner -->
            <div
                v-if="isLockedRecovery"
                role="alert"
                class="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 space-y-2"
            >
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2 font-semibold text-amber-900">
                        <AlertTriangle class="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
                        <span>Mode Pemulihan Idempoten Retur Supplier Aktif</span>
                    </div>
                    <span class="font-mono text-[11px] bg-white border border-amber-200 px-2 py-0.5 rounded-md">
                        UUID: {{ pendingSnapshot.payload.client_request_id }}
                    </span>
                </div>
                <p>
                    Hasil pengajuan retur sebelumnya belum pasti. Input form dikunci agar percobaan ulang menggunakan UUID dan payload yang persis sama.
                </p>
                <div class="flex flex-wrap items-center gap-2 pt-1">
                    <BaseButton
                        variant="secondary"
                        size="xs"
                        :disabled="reconcilingSnapshot || submitting"
                        @click="reconcilePendingReturn({ notifyIfUnresolved: true })"
                    >
                        <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': reconcilingSnapshot }" />
                        <span>Cek Status di Server</span>
                    </BaseButton>
                </div>
            </div>

            <!-- API Load States -->
            <div
                v-if="!isPostedReceipt"
                class="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-6 text-center text-xs text-slate-500"
            >
                Kandidat retur supplier hanya tersedia untuk dokumen Goods Receipt PO berstatus selesai dan sudah diposting ke stok.
            </div>

            <div
                v-else-if="candidatesLoading && candidates.length === 0"
                role="status"
                class="py-10 text-center text-xs text-slate-500 space-y-2"
            >
                <Loader2 class="w-5 h-5 animate-spin text-[#014BAA] mx-auto" />
                <div>Memuat daftar kandidat gagal QC di Karantina…</div>
            </div>

            <div
                v-else-if="candidatesError.message"
                role="alert"
                class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 space-y-2.5"
            >
                <div class="flex items-start gap-2">
                    <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                        <p class="font-semibold">
                            Gagal memuat kandidat retur supplier
                            <span v-if="candidatesError.status">(HTTP {{ candidatesError.status }})</span>
                        </p>
                        <p class="mt-0.5">{{ candidatesError.message }}</p>
                    </div>
                </div>
                <BaseButton
                    variant="secondary"
                    size="xs"
                    @click="fetchCandidates(candidatesPagination.current_page || 1)"
                >
                    <RefreshCw class="w-3.5 h-3.5" />
                    <span>Coba Muat Ulang</span>
                </BaseButton>
            </div>

            <div
                v-else-if="candidates.length === 0 && !isLockedRecovery"
                role="status"
                class="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-8 text-center text-xs text-slate-500 space-y-1"
            >
                <p class="font-medium text-slate-700">Tidak ada saldo gagal QC di lokasi Karantina yang siap diretur.</p>
                <p>Kandidat muncul setelah barang ditransfer ke Karantina dan hasil inspeksi QC mencatat kuantitas gagal yang belum seluruhnya diretur.</p>
            </div>

            <!-- Candidates Table & Mobile Cards -->
            <template v-else-if="candidates.length > 0">
                <!-- Server limit reload notice -->
                <div
                    v-if="serverConflictOrLimitNotice"
                    role="status"
                    class="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900"
                >
                    {{ serverConflictOrLimitNotice }}
                </div>

                <!-- Desktop Table -->
                <div
                    tabindex="0"
                    role="region"
                    aria-label="Tabel kandidat retur supplier Karantina"
                    class="hidden md:block overflow-x-auto rounded-xl border border-slate-200"
                >
                    <BaseTable :columns="candidateColumns">
                        <tr v-for="c in candidates" :key="c.goods_receipt_qc_result_line_id || c.id">
                            <td class="align-top">
                                <div class="font-medium text-slate-900 text-xs">
                                    {{ c.item_name || c.item_description || `Item #${c.item_id}` }}
                                </div>
                                <div class="text-[11px] text-slate-500 font-mono mt-0.5">
                                    {{ c.item_code || `ITEM-${c.item_id}` }} · {{ c.unit_code || c.unit_name || 'Unit' }}
                                </div>
                                <div class="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                                    <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">
                                        Lot: {{ c.lot_number || 'Non-lot' }}
                                    </span>
                                    <span
                                        v-if="c.allows_fraction === false"
                                        class="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800"
                                    >
                                        Bilangan bulat
                                    </span>
                                    <StatusBadge
                                        v-if="c.customs_status"
                                        :variant="getCustomsStatusMeta(c.customs_status).tone"
                                        :label="`BC: ${c.customs_document_number || getCustomsStatusMeta(c.customs_status).shortLabel}`"
                                        size="sm"
                                        :dot="false"
                                    />
                                </div>
                            </td>

                            <td class="align-top space-y-1.5">
                                <div class="text-xs text-slate-800">
                                    <span class="font-semibold">Hasil QC #{{ c.goods_receipt_qc_result_id }}</span>
                                    <span class="text-slate-500"> · {{ formatDateTime(c.inspected_at) }}</span>
                                </div>
                                <p v-if="c.failure_reason" class="text-[11px] text-rose-700 bg-rose-50/70 border border-rose-200/70 rounded-lg px-2 py-1">
                                    Gagal QC: {{ c.failure_reason }}
                                </p>
                                <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
                                    <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 text-rose-800 border border-rose-200 font-medium">
                                        <MapPin class="w-3 h-3" aria-hidden="true" />
                                        {{ c.quarantine_location_code }} — {{ c.quarantine_location_name }}
                                    </span>
                                    <StatusBadge
                                        v-if="c.quarantine_location?.is_active === false"
                                        variant="rose"
                                        label="Lokasi Nonaktif"
                                        size="sm"
                                    />
                                    <StatusBadge
                                        v-else-if="c.quarantine_location?.type && c.quarantine_location.type !== 'quarantine'"
                                        variant="amber"
                                        :label="`Tipe: ${c.quarantine_location.type}`"
                                        size="sm"
                                    />
                                </div>
                                <div
                                    v-if="(sharedAllocationCounts.get(c.quarantine_allocation_key) || 0) > 1"
                                    class="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-0.5 inline-block"
                                >
                                    Berbagi kunci alokasi {{ c.quarantine_allocation_key }}
                                </div>
                            </td>

                            <td class="align-top text-right tabular-nums text-xs space-y-1">
                                <div>
                                    <span class="text-slate-500">Dapat Diretur: </span>
                                    <span class="font-semibold text-rose-700">
                                        {{ formatStockQuantity(c.quantity_returnable, c.unit_code || c.unit_name || '') }}
                                    </span>
                                </div>
                                <div class="text-[11px] text-slate-600">
                                    Karantina tersedia:
                                    <span class="font-medium text-slate-800">
                                        {{ formatStockQuantity(c.quantity_quarantine_held, c.unit_code || c.unit_name || '') }}
                                    </span>
                                </div>
                                <div class="text-[11px] text-slate-500">
                                    Gagal: {{ formatStockQuantity(c.quantity_failed, c.unit_code || '') }} ·
                                    Sudah retur: {{ formatStockQuantity(c.quantity_supplier_returned, c.unit_code || '') }}
                                </div>
                            </td>

                            <td class="align-top text-right">
                                <template v-if="canPost">
                                    <label
                                        :for="`sr-qty-${c.goods_receipt_qc_result_line_id}`"
                                        class="sr-only"
                                    >
                                        Kuantitas retur {{ c.item_name || c.item_code }} lot {{ c.lot_number || c.goods_receipt_qc_result_line_id }}
                                    </label>
                                    <div class="flex items-center justify-end gap-1.5">
                                        <input
                                            :id="`sr-qty-${c.goods_receipt_qc_result_line_id}`"
                                            type="text"
                                            inputmode="decimal"
                                            :value="getRowQtyValue(c)"
                                            :disabled="isLockedRecovery || submitting || isRowConflictingLocation(c)"
                                            :aria-invalid="Boolean(getLineClientError(c.goods_receipt_qc_result_line_id))"
                                            :aria-describedby="getLineClientError(c.goods_receipt_qc_result_line_id) ? `sr-qty-err-${c.goods_receipt_qc_result_line_id}` : undefined"
                                            placeholder="0.0000"
                                            class="w-28 rounded-lg border px-2.5 py-1.5 text-right text-xs tabular-nums focus:outline-none focus:ring-2"
                                            :class="getLineClientError(c.goods_receipt_qc_result_line_id)
                                                ? 'border-rose-400 bg-rose-50/40 focus:border-rose-500 focus:ring-rose-200'
                                                : 'border-slate-300 bg-white focus:border-[#014BAA] focus:ring-[#014BAA]/15 disabled:bg-slate-100 disabled:text-slate-500'"
                                            @input="setRowQty(c.goods_receipt_qc_result_line_id, $event.target.value)"
                                            @blur="touchedLines = { ...touchedLines, [c.goods_receipt_qc_result_line_id]: true }"
                                        />
                                        <button
                                            type="button"
                                            :disabled="isLockedRecovery || submitting || isRowConflictingLocation(c)"
                                            class="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-blue-50 hover:text-[#014BAA] disabled:opacity-40 cursor-pointer"
                                            @click="fillMaxReturnable(c)"
                                        >
                                            Maks
                                        </button>
                                        <button
                                            v-if="rowQuantities[c.goods_receipt_qc_result_line_id]"
                                            type="button"
                                            :disabled="isLockedRecovery || submitting"
                                            class="rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] text-slate-500 hover:text-rose-700 disabled:opacity-40 cursor-pointer"
                                            aria-label="Kosongkan kuantitas"
                                            @click="clearLineQty(c.goods_receipt_qc_result_line_id)"
                                        >
                                            ×
                                        </button>
                                    </div>
                                    <p
                                        v-if="isRowConflictingLocation(c)"
                                        class="text-[11px] text-amber-700 mt-1"
                                    >
                                        Lokasi Karantina berbeda dengan baris terpilih.
                                    </p>
                                    <p
                                        v-if="getLineClientError(c.goods_receipt_qc_result_line_id)"
                                        :id="`sr-qty-err-${c.goods_receipt_qc_result_line_id}`"
                                        role="alert"
                                        class="text-[11px] text-rose-700 mt-1 font-medium"
                                    >
                                        {{ getLineClientError(c.goods_receipt_qc_result_line_id) }}
                                    </p>
                                </template>
                                <span v-else class="text-xs text-slate-400">Hanya baca</span>
                            </td>
                        </tr>
                    </BaseTable>
                </div>

                <!-- Mobile Cards (< 768px) -->
                <div class="md:hidden space-y-3">
                    <article
                        v-for="c in candidates"
                        :key="`m-${c.goods_receipt_qc_result_line_id || c.id}`"
                        class="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5"
                    >
                        <div class="flex items-start justify-between gap-2">
                            <div class="min-w-0">
                                <div class="text-xs font-semibold text-slate-900">
                                    {{ c.item_name || c.item_description || `Item #${c.item_id}` }}
                                </div>
                                <div class="text-[11px] font-mono text-slate-500 mt-0.5">
                                    {{ c.item_code || `ITEM-${c.item_id}` }} · Lot: {{ c.lot_number || 'Non-lot' }}
                                </div>
                            </div>
                            <span class="text-xs font-semibold text-rose-700 tabular-nums shrink-0">
                                {{ formatStockQuantity(c.quantity_returnable, c.unit_code || c.unit_name || '') }}
                            </span>
                        </div>

                        <div class="text-[11px] text-slate-600 space-y-1">
                            <div>Hasil QC #{{ c.goods_receipt_qc_result_id }} · {{ formatDateTime(c.inspected_at) }}</div>
                            <div class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200">
                                <MapPin class="w-3 h-3" aria-hidden="true" />
                                {{ c.quarantine_location_code }} — {{ c.quarantine_location_name }}
                            </div>
                            <div>
                                Saldo Karantina: <strong class="tabular-nums">{{ formatStockQuantity(c.quantity_quarantine_held, c.unit_code || '') }}</strong>
                                <span v-if="c.allows_fraction === false"> · Wajib bilangan bulat</span>
                            </div>
                            <p v-if="c.failure_reason" class="text-rose-700">Alasan QC: {{ c.failure_reason }}</p>
                        </div>

                        <div v-if="canPost" class="pt-1 border-t border-slate-100 space-y-1.5">
                            <label
                                :for="`sr-mqty-${c.goods_receipt_qc_result_line_id}`"
                                class="block text-[11px] font-medium text-slate-700"
                            >
                                Kuantitas Retur ({{ c.unit_code || c.unit_name || 'Unit' }})
                            </label>
                            <div class="flex items-center gap-2">
                                <input
                                    :id="`sr-mqty-${c.goods_receipt_qc_result_line_id}`"
                                    type="text"
                                    inputmode="decimal"
                                    :value="getRowQtyValue(c)"
                                    :disabled="isLockedRecovery || submitting || isRowConflictingLocation(c)"
                                    :aria-invalid="Boolean(getLineClientError(c.goods_receipt_qc_result_line_id))"
                                    placeholder="0.0000"
                                    class="min-h-[44px] flex-1 rounded-xl border px-3 py-2 text-sm tabular-nums focus:outline-none focus:ring-2"
                                    :class="getLineClientError(c.goods_receipt_qc_result_line_id)
                                        ? 'border-rose-400 bg-rose-50/40 focus:border-rose-500 focus:ring-rose-200'
                                        : 'border-slate-300 bg-white focus:border-[#014BAA] focus:ring-[#014BAA]/15 disabled:bg-slate-100'"
                                    @input="setRowQty(c.goods_receipt_qc_result_line_id, $event.target.value)"
                                    @blur="touchedLines = { ...touchedLines, [c.goods_receipt_qc_result_line_id]: true }"
                                />
                                <button
                                    type="button"
                                    :disabled="isLockedRecovery || submitting || isRowConflictingLocation(c)"
                                    class="min-h-[44px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-medium text-slate-700 hover:bg-blue-50 hover:text-[#014BAA] disabled:opacity-40 cursor-pointer"
                                    @click="fillMaxReturnable(c)"
                                >
                                    Maks
                                </button>
                            </div>
                            <p v-if="getLineClientError(c.goods_receipt_qc_result_line_id)" role="alert" class="text-[11px] text-rose-700 font-medium">
                                {{ getLineClientError(c.goods_receipt_qc_result_line_id) }}
                            </p>
                        </div>
                    </article>
                </div>

                <!-- Candidates Pagination -->
                <Pagination
                    v-if="candidatesPagination.last_page > 1 || candidatesPagination.total > candidatesPagination.per_page"
                    :pagination="candidatesPagination"
                    @change-page="fetchCandidates"
                />
            </template>

            <!-- Posting Form & Live Preview (Only when user has post permission AND candidates exist or recovery snapshot active) -->
            <form
                v-if="canPost && isPostedReceipt && (candidates.length > 0 || isLockedRecovery)"
                novalidate
                class="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-4"
                @submit.prevent="handleSubmit"
            >
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <h3 class="text-sm font-semibold text-slate-900">
                        Formulir &amp; Preview Dokumen Retur Supplier
                    </h3>
                    <span class="text-[11px] text-slate-500">
                        PO {{ previewHeaderContext.poNumber }} · GR {{ previewHeaderContext.grnNumber }} · {{ previewHeaderContext.supplierLabel }}
                    </span>
                </div>

                <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                        <label for="sr-reason" class="block text-xs font-medium text-slate-700 mb-1">
                            Alasan Retur ke Supplier <span class="text-rose-600">*</span>
                        </label>
                        <textarea
                            id="sr-reason"
                            v-model="reason"
                            rows="2"
                            maxlength="255"
                            :disabled="isLockedRecovery || submitting"
                            :aria-invalid="Boolean(getReasonError())"
                            :aria-describedby="getReasonError() ? 'sr-reason-error' : undefined"
                            placeholder="Contoh: Cacat mutu bahan baku hasil inspeksi QC Karantina, dikembalikan ke supplier."
                            class="w-full rounded-xl border px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2"
                            :class="getReasonError()
                                ? 'border-rose-400 bg-rose-50/40 focus:border-rose-500 focus:ring-rose-200'
                                : 'border-slate-300 bg-white focus:border-[#014BAA] focus:ring-[#014BAA]/15 disabled:bg-slate-100'"
                            @blur="touchedReason = true"
                        ></textarea>
                        <p v-if="getReasonError()" id="sr-reason-error" role="alert" class="text-[11px] text-rose-700 mt-1">
                            {{ getReasonError() }}
                        </p>
                    </div>

                    <div class="space-y-3">
                        <div>
                            <label for="sr-dispatch-ref" class="block text-xs font-medium text-slate-700 mb-1">
                                Referensi Pengiriman Balik (Opsional)
                            </label>
                            <input
                                id="sr-dispatch-ref"
                                v-model="dispatchReference"
                                type="text"
                                maxlength="255"
                                :disabled="isLockedRecovery || submitting"
                                placeholder="Contoh: SJ-RET-001 / Ekspedisi"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-100"
                            />
                            <p v-if="fieldErrors.dispatch_reference?.[0]" role="alert" class="text-[11px] text-rose-700 mt-1">
                                {{ fieldErrors.dispatch_reference[0] }}
                            </p>
                        </div>
                        <div>
                            <label for="sr-follow-up-note" class="block text-xs font-medium text-slate-700 mb-1">
                                Catatan Tindak Lanjut (Opsional)
                            </label>
                            <input
                                id="sr-follow-up-note"
                                v-model="followUpNote"
                                type="text"
                                maxlength="2000"
                                :disabled="isLockedRecovery || submitting"
                                placeholder="Catatan penggantian barang / koordinasi Exim & Purchasing"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/15 disabled:bg-slate-100"
                            />
                        </div>
                    </div>
                </div>

                <!-- Live Preview Box -->
                <div
                    role="status"
                    aria-live="polite"
                    class="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5 text-xs"
                >
                    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                        <div class="flex items-center gap-1.5 font-semibold text-slate-800">
                            <FileText class="w-3.5 h-3.5 text-[#014BAA]" aria-hidden="true" />
                            <span>Preview Dokumen Retur</span>
                        </div>
                        <div class="text-slate-600 tabular-nums">
                            {{ previewRows.length }} baris · Total Retur:
                            <strong class="text-slate-900">{{ validationState.totalQuantity }}</strong>
                        </div>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">
                        <div>
                            <span class="text-slate-500">PO: </span>
                            <span class="font-medium text-slate-800">{{ previewHeaderContext.poNumber }}</span>
                        </div>
                        <div>
                            <span class="text-slate-500">Supplier: </span>
                            <span class="font-medium text-slate-800">{{ previewHeaderContext.supplierLabel }}</span>
                        </div>
                        <div>
                            <span class="text-slate-500">GR PO: </span>
                            <span class="font-medium text-slate-800">{{ previewHeaderContext.grnNumber }}</span>
                        </div>
                        <div>
                            <span class="text-slate-500">Lokasi Karantina: </span>
                            <span v-if="previewLocationInfo" class="font-medium" :class="previewLocationInfo.isSingleLocation ? 'text-rose-700' : 'text-rose-900'">
                                {{ previewLocationInfo.isSingleLocation ? `${previewLocationInfo.code} — ${previewLocationInfo.name}` : 'Konflik: lebih dari 1 lokasi' }}
                            </span>
                            <span v-else class="text-slate-400">Belum dipilih</span>
                        </div>
                    </div>

                    <ul v-if="previewRows.length > 0" class="divide-y divide-slate-100 pt-1">
                        <li
                            v-for="item in previewRows"
                            :key="`prev-${item.goods_receipt_qc_result_line_id}`"
                            class="py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                        >
                            <div>
                                <span class="font-medium text-slate-800">{{ item.item_name || `Baris QC #${item.goods_receipt_qc_result_line_id}` }}</span>
                                <span class="text-slate-500 font-mono"> · Lot {{ item.lot_number || 'Non-lot' }} · QC #{{ item.goods_receipt_qc_result_id }}</span>
                            </div>
                            <span class="font-semibold text-rose-700 tabular-nums">
                                -{{ formatScaledQuantity(item.enteredScaled, item.unit_code || item.unit_name || '') }}
                            </span>
                        </li>
                    </ul>
                    <p v-else class="text-[11px] text-slate-500">
                        Masukkan kuantitas retur pada salah satu baris gagal QC di atas untuk melihat rincian dokumen retur.
                    </p>
                </div>

                <!-- General / Location / Allocation Error Banner -->
                <div
                    v-if="generalError || ((lastSubmitWasAttempted) && (validationState.errors.quarantine_location_id || validationState.errors.lines))"
                    role="alert"
                    class="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 flex items-start gap-2"
                >
                    <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                        {{
                            generalError
                            || validationState.errors.quarantine_location_id
                            || validationState.errors.lines
                        }}
                    </span>
                </div>

                <!-- Actions -->
                <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <p class="text-[11px] text-slate-500">
                        Retur supplier mengeluarkan stok fisik dari Karantina dan dicatat terpisah dari progres penerimaan PO.
                    </p>
                    <BaseButton
                        type="submit"
                        :variant="isLockedRecovery ? 'warning' : 'danger'"
                        size="sm"
                        :disabled="submitting || reconcilingSnapshot || isSubmitBlockedByInfra || isSubmitBlockedByFreshness"
                    >
                        <Loader2 v-if="submitting" class="w-4 h-4 animate-spin" />
                        <RotateCcw v-else-if="isLockedRecovery" class="w-4 h-4" />
                        <Send v-else class="w-4 h-4" />
                        <span>
                            {{
                                submitting
                                    ? 'Memproses Retur…'
                                    : (isLockedRecovery ? 'Coba Ulang Retur Supplier' : 'Posting Retur Supplier')
                            }}
                        </span>
                    </BaseButton>
                </div>
            </form>
        </div>
    </div>
</template>
