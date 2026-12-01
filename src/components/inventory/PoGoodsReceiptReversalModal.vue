<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { RotateCcw, AlertTriangle, RefreshCw, X, Info, ShieldAlert } from '@lucide/vue'
import BaseButton from '../ui/BaseButton.vue'
import { useAuthStore } from '../../stores/auth.js'
import {
    reversePoGoodsReceipt,
    reverseGoodsReceiptStockRelease,
    reverseGoodsReceiptQcTransfer,
    reverseGoodsReceiptQcResult,
    reverseGoodsReceiptSupplierReturn,
    getGoodsReceiptSupplierReturn,
} from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { generateUuidV4 } from '../../utils/uuid.js'
import {
    isUncertainOutcome,
    isValidReversalDocument,
    isValidSupplierReturnReversalDocument,
    savePendingActionSnapshot,
    loadPendingActionSnapshot,
    clearPendingActionSnapshot,
    coordinateSupplierReturnReversalSubmit,
    finalizeConfirmedSupplierReturnReversalSnapshot,
    clearVerifiedCrossTabPendingActionSnapshot,
    isWebLocksSupported,
    migrateLegacyCrossTabSnapshot,
    inspectCrossTabPendingActionSnapshot,
    readCrossTabConfirmedMarker,
    broadcastCrossTabActionEvent,
    subscribeCrossTabActionEvents,
    PO_GR_ACTION_SNAPSHOT_PREFIX,
    PO_GR_CONFIRMED_MARKER_PREFIX,
} from '../../utils/poGoodsReceipt.js'
import { showToast } from '../../utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    mode: { type: String, default: 'release' }, // 'putaway' | 'release' | 'qc_result' | 'qc_transfer' | 'receipt' | 'supplier_return'
    companyId: { type: [Number, String], required: true },
    targetId: { type: [Number, String], default: null },
    receiptId: { type: [Number, String], default: null },
    targetLabel: { type: String, default: '' },
    recoveryInfo: { type: Object, default: null },
})

const emit = defineEmits(['update:open', 'reversed', 'reload-detail'])
const authStore = useAuthStore()

const reason = ref('')
const quarantinePhysicalConfirmed = ref(false)
const submitting = ref(false)
const fieldErrors = ref({})
const generalError = ref('')
const pendingSnapshot = ref(null)
const uncertainOutcome = ref(false)
const webLocksAvailable = ref(isWebLocksSupported())
const storageIntegrityError = ref('')
const loadedConfirmedMarker = ref(null)
const crossTabNotice = ref('')
const reconciling = ref(false)

let isComponentMounted = true
let submitContextToken = 0
let reconcileToken = 0
const inFlightRequestIds = new Set()
let stopCrossTabChannel = null

onBeforeUnmount(() => {
    isComponentMounted = false
    submitContextToken++
    reconcileToken++
    if (typeof stopCrossTabChannel === 'function') stopCrossTabChannel()
    if (typeof window !== 'undefined') {
        window.removeEventListener('storage', handleStorageEvent)
    }
})

const modeConfig = computed(() => {
    switch (props.mode) {
        case 'putaway':
            return {
                kind: 'reverse_release',
                title: 'Balikkan Putaway QC ke Lokasi QC',
                description:
                    'Pembalikan putaway QC akan mengurangi saldo Bahan Baku, mengembalikan stok dan alokasi lulus QC (qc_passed) ke lokasi Quality Control asal, menurunkan kuantitas dilepas, dan tetap menjaga progres PO.',
                expectedStatuses: ['reversed'],
                execute: (companyId, resourceId, payload) =>
                    reverseGoodsReceiptStockRelease(companyId, resourceId, payload),
            }
        case 'qc_result':
            return {
                kind: 'reverse_qc_result',
                title: 'Balikkan Hasil Inspeksi QC',
                description:
                    'Pembalikan hasil QC akan mengembalikan alokasi ke Menunggu QC (qc_pending) dan membalik perpindahan Karantina jika ada. Wajib dilakukan setelah seluruh putaway QC terkait dibalikkan.',
                expectedStatuses: ['reversed'],
                execute: (companyId, resourceId, payload) =>
                    reverseGoodsReceiptQcResult(companyId, resourceId, payload),
            }
        case 'qc_transfer':
            return {
                kind: 'reverse_qc_transfer',
                title: 'Balikkan Pengajuan QC ke Penerimaan',
                description:
                    'Pembalikan pengajuan QC akan mengembalikan stok dan alokasi dari lokasi Quality Control ke lokasi Penerimaan asal. Wajib dilakukan setelah seluruh hasil QC terkait dibalikkan.',
                expectedStatuses: ['reversed'],
                isCrossTabManaged: false,
                execute: (companyId, resourceId, payload) =>
                    reverseGoodsReceiptQcTransfer(companyId, resourceId, payload),
            }
        case 'supplier_return':
            return {
                kind: 'reverse_supplier_return',
                title: 'Balikkan Retur Supplier ke Karantina',
                description:
                    'Pembalikan retur supplier akan mengembalikan stok dan alokasi gagal QC ke lokasi Karantina asal serta mencatat pembalikan di ledger stok.',
                expectedStatuses: ['reversed'],
                isCrossTabManaged: true,
                execute: (companyId, resourceId, payload) =>
                    reverseGoodsReceiptSupplierReturn(companyId, resourceId, payload),
            }
        case 'receipt':
            return {
                kind: 'reverse_gr',
                title: 'Balikkan Goods Receipt PO (Reversal GR)',
                description:
                    'Pembalikan GR PO akan membatalkan status GR (histori tetap terjaga), membalikkan saldo Penerimaan, mengembalikan kuota kiriman/lot, dan menyinkronkan progres PO. Seluruh putaway/pelepasan dan dokumen QC aktif wajib dibalikkan terlebih dahulu.',
                expectedStatuses: ['cancelled'],
                isCrossTabManaged: false,
                execute: (companyId, resourceId, payload) =>
                    reversePoGoodsReceipt(companyId, resourceId, payload),
            }
        default:
            return {
                kind: 'reverse_release',
                title: 'Balikkan Pelepasan Stok ke Penerimaan',
                description:
                    'Pembalikan pelepasan akan mengurangi saldo Bahan Baku, mengembalikan stok ke lokasi Penerimaan asal sebagai stok tertahan, dan menjaga snapshot BC serta progres PO.',
                expectedStatuses: ['reversed'],
                isCrossTabManaged: false,
                execute: (companyId, resourceId, payload) =>
                    reverseGoodsReceiptStockRelease(companyId, resourceId, payload),
            }
    }
})

const isSupplierReturnMode = computed(() => props.mode === 'supplier_return')

const recoveryContext = computed(() => ({
    kind: modeConfig.value.kind,
    userId: authStore.user?.id,
    companyId: Number(props.companyId),
    resourceId: Number(props.targetId || 0),
}))

const title = computed(() => modeConfig.value.title)
const description = computed(() => modeConfig.value.description)

const hasReloadableValidationError = computed(() => Boolean(
    fieldErrors.value.source_location_id
    || fieldErrors.value.destination_location_id
    || fieldErrors.value.quarantine_location_id
    || fieldErrors.value.supplier_return
    || fieldErrors.value.qc_result
    || fieldErrors.value.qc_transfer
    || fieldErrors.value.goods_receipt
    || fieldErrors.value.lines
))

function syncCrossTabSubscription() {
    if (typeof stopCrossTabChannel === 'function') {
        stopCrossTabChannel()
        stopCrossTabChannel = null
    }
    if (!props.open || !isSupplierReturnMode.value || !recoveryContext.value.resourceId) return
    stopCrossTabChannel = subscribeCrossTabActionEvents(recoveryContext.value, (evPayload) => {
        if (!isComponentMounted || !props.open || !isSupplierReturnMode.value || !evPayload) return
        const inspected = inspectCrossTabPendingActionSnapshot(recoveryContext.value, { migrateLegacy: false })
        if (inspected.status === 'read_error' || inspected.status === 'corrupt') {
            storageIntegrityError.value = inspected.error
            return
        }
        if (evPayload.type === 'confirmed') {
            pendingSnapshot.value = null
            uncertainOutcome.value = false
            loadedConfirmedMarker.value = readCrossTabConfirmedMarker(recoveryContext.value)
            emit('reversed', { id: recoveryContext.value.resourceId, return_number: evPayload.returnNumber || null })
            emit('update:open', false)
            return
        }
        if ((evPayload.type === 'snapshot_saved' || evPayload.type === 'uncertain') && inspected.status === 'valid' && !submitting.value) {
            pendingSnapshot.value = inspected.snapshot
            uncertainOutcome.value = true
            reason.value = inspected.snapshot.payload.reason || ''
            quarantinePhysicalConfirmed.value = true
            crossTabNotice.value = 'Permintaan reversal dengan UUID yang sama aktif di tab lain dan disinkronkan.'
        }
    })
}

function handleStorageEvent(event) {
    if (!props.open || !isSupplierReturnMode.value || !event?.key) return
    if (
        !event.key.startsWith(`${PO_GR_ACTION_SNAPSHOT_PREFIX}:reverse_supplier_return:`)
        && !event.key.startsWith(`${PO_GR_CONFIRMED_MARKER_PREFIX}:reverse_supplier_return:`)
    ) {
        return
    }
    const ctxKey = `${PO_GR_ACTION_SNAPSHOT_PREFIX}:reverse_supplier_return:u${Number(recoveryContext.value.userId)}:c${Number(recoveryContext.value.companyId)}:r${Number(recoveryContext.value.resourceId)}`
    const markerKey = `${PO_GR_CONFIRMED_MARKER_PREFIX}:reverse_supplier_return:u${Number(recoveryContext.value.userId)}:c${Number(recoveryContext.value.companyId)}:r${Number(recoveryContext.value.resourceId)}`
    if (event.key !== ctxKey && event.key !== markerKey) return

    const inspected = inspectCrossTabPendingActionSnapshot(recoveryContext.value, { migrateLegacy: false })
    if (inspected.status === 'read_error' || inspected.status === 'corrupt') {
        storageIntegrityError.value = inspected.error
        return
    }
    if (inspected.status === 'valid' && !submitting.value) {
        pendingSnapshot.value = inspected.snapshot
        uncertainOutcome.value = true
        reason.value = inspected.snapshot.payload.reason || ''
        quarantinePhysicalConfirmed.value = true
        crossTabNotice.value = 'Snapshot reversal dari tab lain disinkronkan.'
    } else if (event.key === markerKey && !submitting.value) {
        loadedConfirmedMarker.value = readCrossTabConfirmedMarker(recoveryContext.value)
        emit('reversed', { id: recoveryContext.value.resourceId })
        emit('update:open', false)
    }
}

async function reconcileSupplierReturnOnOpen() {
    if (!props.open || !isSupplierReturnMode.value || !props.targetId || !props.companyId) return
    const ctx = { ...recoveryContext.value }
    const token = ++reconcileToken
    webLocksAvailable.value = isWebLocksSupported()
    if (!webLocksAvailable.value) {
        const localCheck = inspectCrossTabPendingActionSnapshot(ctx)
        if (localCheck.status === 'valid') {
            pendingSnapshot.value = localCheck.snapshot
            uncertainOutcome.value = true
            reason.value = localCheck.snapshot.payload.reason || ''
            quarantinePhysicalConfirmed.value = true
        }
        return
    }

    reconciling.value = true
    try {
        const migrated = await migrateLegacyCrossTabSnapshot(ctx)
        if (token !== reconcileToken || !isComponentMounted || !props.open) return
        if (!migrated.ok) {
            storageIntegrityError.value = migrated.error
            if (migrated.snapshot) {
                pendingSnapshot.value = migrated.snapshot
                uncertainOutcome.value = true
                reason.value = migrated.snapshot.payload.reason || ''
                quarantinePhysicalConfirmed.value = true
            }
            return
        }

        const inspected = inspectCrossTabPendingActionSnapshot(ctx, { migrateLegacy: false })
        if (inspected.status === 'read_error' || inspected.status === 'corrupt') {
            storageIntegrityError.value = inspected.error
            return
        }
        loadedConfirmedMarker.value = readCrossTabConfirmedMarker(ctx)
        if (inspected.status !== 'valid' || !inspected.snapshot?.payload?.client_request_id) return

        const snap = inspected.snapshot
        pendingSnapshot.value = snap
        uncertainOutcome.value = true
        reason.value = snap.payload.reason || ''
        quarantinePhysicalConfirmed.value = true

        const snapUuid = String(snap.payload.client_request_id).trim().toLowerCase()
        try {
            const doc = await getGoodsReceiptSupplierReturn(ctx.companyId, ctx.resourceId)
            if (token !== reconcileToken || !isComponentMounted || !props.open) return
            const validConfirmed = isValidSupplierReturnReversalDocument(doc, {
                companyId: ctx.companyId,
                supplierReturnId: ctx.resourceId,
                receiptId: props.receiptId || undefined,
                clientRequestId: snapUuid,
            })
            if (validConfirmed) {
                const finalized = await finalizeConfirmedSupplierReturnReversalSnapshot(ctx, {
                    expectedClientRequestId: snapUuid,
                    receiptId: doc.goods_receipt_id ?? props.receiptId ?? null,
                    supplierReturnId: doc.id,
                    returnNumber: doc.return_number ?? null,
                })
                if (token !== reconcileToken || !isComponentMounted) return
                if (!finalized.ok) {
                    generalError.value = finalized.error
                    return
                }
                broadcastCrossTabActionEvent(ctx, {
                    type: 'confirmed',
                    clientRequestId: snapUuid,
                    supplierReturnId: doc.id,
                    returnNumber: doc.return_number || null,
                })
                pendingSnapshot.value = null
                uncertainOutcome.value = false
                loadedConfirmedMarker.value = finalized.marker
                showToast.success('Reversal Terkonfirmasi', `Pembalikan ${doc.return_number} sudah tercatat dengan UUID asli.`)
                emit('reversed', doc)
                emit('update:open', false)
            }
        } catch {
            // Keep snapshot intact on GET error
        }
    } finally {
        if (token === reconcileToken) reconciling.value = false
    }
}

onMounted(() => {
    if (typeof window !== 'undefined') {
        window.addEventListener('storage', handleStorageEvent)
    }
})

watch(
    () => [props.open, props.mode, props.companyId, props.targetId, authStore.user?.id],
    ([isOpen]) => {
        submitContextToken++
        reconcileToken++
        submitting.value = false
        fieldErrors.value = {}
        generalError.value = ''
        pendingSnapshot.value = null
        uncertainOutcome.value = false
        reason.value = ''
        quarantinePhysicalConfirmed.value = false
        storageIntegrityError.value = ''
        crossTabNotice.value = ''
        loadedConfirmedMarker.value = null
        if (!isOpen || !props.targetId) {
            if (typeof stopCrossTabChannel === 'function') {
                stopCrossTabChannel()
                stopCrossTabChannel = null
            }
            return
        }

        if (isSupplierReturnMode.value) {
            webLocksAvailable.value = isWebLocksSupported()
            syncCrossTabSubscription()
            const snap = loadPendingActionSnapshot(recoveryContext.value)
            if (snap?.payload) {
                pendingSnapshot.value = snap
                uncertainOutcome.value = true
                reason.value = snap.payload.reason || ''
                quarantinePhysicalConfirmed.value = true
            }
            reconcileSupplierReturnOnOpen()
            return
        }

        const snap = loadPendingActionSnapshot(recoveryContext.value)
        if (snap?.payload) {
            pendingSnapshot.value = snap
            uncertainOutcome.value = true
            reason.value = snap.payload.reason || ''
        }
    },
    { immediate: true }
)

function closeModal() {
    if (submitting.value) return
    emit('update:open', false)
}

async function executeReverse(payloadToSend, isRetry = false) {
    if (isSupplierReturnMode.value) {
        await executeSupplierReturnReverse(payloadToSend, isRetry)
        return
    }
    const reqUuid = String(payloadToSend?.client_request_id ?? '').trim().toLowerCase()
    if (submitting.value || !props.targetId || !reqUuid || inFlightRequestIds.has(reqUuid)) return

    const ctx = { ...recoveryContext.value }
    const cfg = modeConfig.value
    const token = ++submitContextToken
    const wasUncertainBeforeAttempt = Boolean(isRetry || uncertainOutcome.value)

    if (!isRetry) {
        const saved = savePendingActionSnapshot(ctx, payloadToSend)
        if (!saved.ok) {
            generalError.value = saved.error || 'Gagal menyimpan snapshot pemulihan sebelum reversal.'
            return
        }
        pendingSnapshot.value = saved.snapshot
    }

    const isOriginContextActive = () =>
        isComponentMounted
        && props.open
        && token === submitContextToken
        && Number(recoveryContext.value.userId) === Number(ctx.userId)
        && Number(recoveryContext.value.companyId) === Number(ctx.companyId)
        && Number(recoveryContext.value.resourceId) === Number(ctx.resourceId)
        && recoveryContext.value.kind === ctx.kind
        && (
            !pendingSnapshot.value
            || String(pendingSnapshot.value.payload?.client_request_id ?? '').trim().toLowerCase() === reqUuid
        )

    inFlightRequestIds.add(reqUuid)
    submitting.value = true
    fieldErrors.value = {}
    generalError.value = ''

    try {
        const result = await cfg.execute(ctx.companyId, ctx.resourceId, payloadToSend)
        const isValidDoc =
            (result.status === 200 || result.status === 201)
            && isValidReversalDocument(result.data, {
                companyId: ctx.companyId,
                resourceId: ctx.resourceId,
                clientRequestId: reqUuid,
                expectedStatuses: cfg.expectedStatuses,
            })

        if (!isValidDoc) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            generalError.value =
                'Respons server tidak memuat data dokumen reversal yang valid sehingga hasil belum pasti. Gunakan "Coba Ulang Reversal" dengan UUID yang sama.'
            return
        }

        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (!isOriginContextActive()) return

        pendingSnapshot.value = null
        uncertainOutcome.value = false
        showToast.success('Reversal Berhasil', result.message)
        emit('reversed', result.data)
        emit('update:open', false)
    } catch (error) {
        const parsed = extractApiError(error, 'Gagal memproses reversal.')
        if (isUncertainOutcome(parsed)) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            generalError.value = isRetry
                ? `Percobaan ulang reversal masih belum mendapat kepastian (${parsed.message}). Ulangi lagi dengan UUID & alasan sama.`
                : `Hasil reversal belum pasti (${parsed.message}). Klik "Coba Ulang Reversal" untuk mengirim ulang dengan UUID & alasan identik.`
            return
        }

        if (wasUncertainBeforeAttempt || parsed.status === 409) {
            if (!isOriginContextActive()) return
            uncertainOutcome.value = true
            fieldErrors.value = parsed.status === 422 ? (parsed.errors || {}) : {}
            generalError.value = parsed.status === 409
                ? `${parsed.message || 'Konflik reversal.'} (HTTP 409) — Snapshot tetap dikunci; muat ulang detail GR untuk memverifikasi status terkini.`
                : `${parsed.message} Snapshot tetap dikunci agar tidak mengirim UUID reversal baru saat hasil awal belum pasti.`
            return
        }

        clearPendingActionSnapshot(ctx, { expectedClientRequestId: payloadToSend.client_request_id })
        if (!isOriginContextActive()) return
        pendingSnapshot.value = null
        uncertainOutcome.value = false

        if (parsed.status === 422) {
            fieldErrors.value = parsed.errors || {}
            generalError.value = parsed.message
        } else {
            generalError.value = parsed.message
        }
    } finally {
        inFlightRequestIds.delete(reqUuid)
        if (isOriginContextActive()) {
            submitting.value = false
        }
    }
}

async function executeSupplierReturnReverse(payloadToSend, isRetry = false) {
    const reqUuid = String(payloadToSend?.client_request_id ?? '').trim().toLowerCase()
    if (submitting.value || reconciling.value || !props.targetId || !reqUuid || inFlightRequestIds.has(reqUuid)) return

    const ctx = { ...recoveryContext.value }
    const token = ++submitContextToken
    const wasUncertainBeforeAttempt = Boolean(isRetry || uncertainOutcome.value)

    const isOriginContextActive = () =>
        isComponentMounted
        && props.open
        && token === submitContextToken
        && Number(recoveryContext.value.userId) === Number(ctx.userId)
        && Number(recoveryContext.value.companyId) === Number(ctx.companyId)
        && Number(recoveryContext.value.resourceId) === Number(ctx.resourceId)
        && recoveryContext.value.kind === ctx.kind
        && (
            !pendingSnapshot.value
            || String(pendingSnapshot.value.payload?.client_request_id ?? '').trim().toLowerCase() === reqUuid
        )

    inFlightRequestIds.add(reqUuid)
    submitting.value = true
    fieldErrors.value = {}
    generalError.value = ''
    crossTabNotice.value = ''

    try {
        const coord = await coordinateSupplierReturnReversalSubmit(ctx, {
            payload: payloadToSend,
            isRetry,
            expectedConfirmedMarker: loadedConfirmedMarker.value,
            onExecute: async (activeSnapshot) => {
                if (isOriginContextActive()) {
                    pendingSnapshot.value = activeSnapshot
                    quarantinePhysicalConfirmed.value = true
                }

                try {
                    const result = await reverseGoodsReceiptSupplierReturn(
                        ctx.companyId,
                        ctx.resourceId,
                        activeSnapshot.payload
                    )
                    const isValidDoc =
                        (result.status === 200 || result.status === 201)
                        && isValidSupplierReturnReversalDocument(result.data, {
                            companyId: ctx.companyId,
                            supplierReturnId: ctx.resourceId,
                            receiptId: props.receiptId || undefined,
                            clientRequestId: reqUuid,
                        })

                    if (!isValidDoc) {
                        broadcastCrossTabActionEvent(ctx, { type: 'uncertain', clientRequestId: reqUuid })
                        if (!isOriginContextActive()) return
                        uncertainOutcome.value = true
                        generalError.value =
                            'Respons server tidak memuat data pembalikan retur supplier yang valid sehingga hasil belum pasti. Gunakan "Coba Ulang Reversal" dengan UUID yang sama.'
                        return
                    }

                    const finalized = await finalizeConfirmedSupplierReturnReversalSnapshot(ctx, {
                        expectedClientRequestId: activeSnapshot.payload.client_request_id,
                        receiptId: result.data.goods_receipt_id ?? props.receiptId ?? null,
                        supplierReturnId: result.data.id,
                        returnNumber: result.data.return_number ?? null,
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
                        supplierReturnId: result.data.id,
                        returnNumber: result.data.return_number || null,
                    })

                    if (!isOriginContextActive()) return
                    pendingSnapshot.value = null
                    uncertainOutcome.value = false
                    loadedConfirmedMarker.value = finalized.marker
                    showToast.success('Reversal Retur Supplier Berhasil', result.message)
                    emit('reversed', result.data)
                    emit('update:open', false)
                } catch (error) {
                    const parsed = extractApiError(error, 'Gagal memproses pembalikan retur supplier.')
                    if (isUncertainOutcome(parsed)) {
                        broadcastCrossTabActionEvent(ctx, { type: 'uncertain', clientRequestId: reqUuid })
                        if (!isOriginContextActive()) return
                        uncertainOutcome.value = true
                        generalError.value = isRetry
                            ? `Percobaan ulang reversal masih belum mendapat kepastian (${parsed.message}). Ulangi lagi dengan UUID & alasan sama.`
                            : `Hasil reversal belum pasti (${parsed.message}). Klik "Coba Ulang Reversal" untuk mengirim ulang dengan UUID & alasan identik.`
                        return
                    }

                    if (wasUncertainBeforeAttempt || parsed.status === 409) {
                        broadcastCrossTabActionEvent(ctx, { type: 'uncertain', clientRequestId: reqUuid })
                        if (!isOriginContextActive()) return
                        uncertainOutcome.value = true
                        fieldErrors.value = parsed.status === 422 ? (parsed.errors || {}) : {}
                        generalError.value = parsed.status === 409
                            ? `${parsed.message || 'Konflik UUID/data reversal.'} (HTTP 409) — Snapshot tetap dikunci dengan UUID asli.`
                            : `${parsed.message} Snapshot tetap dikunci agar tidak mengirim UUID reversal baru saat hasil awal belum pasti.`
                        return
                    }

                    const cleared = await clearVerifiedCrossTabPendingActionSnapshot(ctx, {
                        expectedClientRequestId: activeSnapshot.payload.client_request_id,
                    })
                    if (!cleared.ok) {
                        if (!isOriginContextActive()) return
                        pendingSnapshot.value = activeSnapshot
                        uncertainOutcome.value = true
                        generalError.value = `${parsed.message} Pembersihan snapshot gagal diverifikasi (${cleared.error}); form tetap dikunci.`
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
                    } else {
                        generalError.value = parsed.message
                    }
                }
            },
        })

        if (!coord.ok && isOriginContextActive()) {
            if (coord.reason === 'adopted_existing' || coord.reason === 'in_flight_other_tab') {
                if (coord.snapshot) {
                    pendingSnapshot.value = coord.snapshot
                    uncertainOutcome.value = true
                    reason.value = coord.snapshot.payload.reason || ''
                    quarantinePhysicalConfirmed.value = true
                    generalError.value = coord.error
                } else {
                    crossTabNotice.value = coord.error
                    emit('reload-detail')
                }
            } else if (coord.reason === 'stale_summary_confirmed_elsewhere' || coord.reason === 'already_resolved') {
                pendingSnapshot.value = null
                uncertainOutcome.value = false
                crossTabNotice.value = coord.error
                emit('reload-detail')
                emit('update:open', false)
            } else {
                if (coord.reason === 'web_locks_unavailable') webLocksAvailable.value = false
                if (['storage_read_failed', 'storage_corrupt', 'marker_read_failed', 'marker_corrupt'].includes(coord.reason)) {
                    storageIntegrityError.value = coord.error
                }
                generalError.value = coord.error || 'Koordinasi penyimpanan antartab gagal sehingga reversal ditahan.'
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
    if (isSupplierReturnMode.value && (!webLocksAvailable.value || Boolean(storageIntegrityError.value) || reconciling.value)) {
        return
    }
    if (pendingSnapshot.value?.payload) {
        await executeReverse(pendingSnapshot.value.payload, true)
        return
    }

    const errors = {}
    const trimmed = reason.value.trim()
    if (!trimmed) {
        errors.reason = ['Alasan pembalikan wajib diisi.']
    } else if (trimmed.length > 255) {
        errors.reason = ['Alasan pembalikan maksimal 255 karakter.']
    }

    if (isSupplierReturnMode.value && !quarantinePhysicalConfirmed.value) {
        errors.quarantine_confirmed = ['Konfirmasi kondisi fisik lokasi Karantina wajib dicentang sebelum membalikkan retur.']
    }

    if (Object.keys(errors).length > 0) {
        fieldErrors.value = errors
        return
    }

    await executeReverse({
        client_request_id: generateUuidV4(),
        reason: trimmed,
    }, false)
}

function handleReloadDetail() {
    if (isSupplierReturnMode.value) {
        reconcileSupplierReturnOnOpen()
    }
    emit('reload-detail')
}
</script>

<template>
    <div
        v-if="open && targetId"
        class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
    >
        <div class="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden">
            <div class="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-5">
                <div class="flex items-start gap-3">
                    <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-700 border border-rose-200">
                        <RotateCcw class="size-5" aria-hidden="true" />
                    </span>
                    <div>
                        <h2 class="text-base font-bold text-slate-900">{{ title }}</h2>
                        <p v-if="targetLabel" class="mt-0.5 font-mono text-xs font-semibold text-slate-600">
                            {{ targetLabel }}
                        </p>
                    </div>
                </div>
                <button
                    type="button"
                    class="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
                    :disabled="submitting"
                    aria-label="Tutup dialog"
                    @click="closeModal"
                >
                    <X class="size-5" />
                </button>
            </div>

            <form class="space-y-4 p-6" @submit.prevent="handleSubmit">
                <p class="text-xs leading-relaxed text-slate-600">{{ description }}</p>

                <div
                    v-if="isSupplierReturnMode"
                    class="rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs text-[#014BAA] flex items-start gap-2"
                >
                    <Info class="size-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                        Catatan Kepabeanan: Kebijakan BC pengembalian retur supplier masih menunggu keputusan tim Exim/Purchasing.
                    </span>
                </div>

                <div
                    v-if="crossTabNotice"
                    role="status"
                    class="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-[#014BAA]"
                >
                    {{ crossTabNotice }}
                </div>

                <div
                    v-if="isSupplierReturnMode && (!webLocksAvailable || storageIntegrityError)"
                    role="alert"
                    class="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900 flex items-start gap-2"
                >
                    <ShieldAlert class="size-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                        {{ storageIntegrityError || 'Browser tidak mendukung Web Locks/penyimpanan sehingga pembalikan ditahan (0 POST).' }}
                    </span>
                </div>

                <div
                    v-if="pendingSnapshot"
                    role="alert"
                    class="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-2"
                >
                    <div class="flex items-center gap-2 font-bold">
                        <RefreshCw class="size-4 text-amber-700 shrink-0" />
                        <span>
                            {{
                                recoveryInfo?.state === 'uuid_mismatch'
                                    ? 'UUID Reversal Server Berbeda — Percobaan Anda Belum Terkonfirmasi'
                                    : recoveryInfo?.state === 'unconfirmed_terminal'
                                        ? 'Status Sudah Dibalikkan — UUID Reversal Belum Terkonfirmasi'
                                        : 'Hasil Reversal Belum Pasti — Siap Ulangi dengan UUID Sama'
                            }}
                        </span>
                    </div>
                    <p v-if="recoveryInfo?.message">{{ recoveryInfo.message }}</p>
                    <p class="font-mono text-[11px]">UUID: {{ pendingSnapshot.payload.client_request_id }}</p>
                    <p v-if="recoveryInfo?.serverUuid" class="font-mono text-[11px] text-rose-800">
                        UUID Server: {{ recoveryInfo.serverUuid }}
                    </p>
                    <p>Isian dikunci pada alasan awal agar reversal tidak dikirim dengan UUID baru.</p>
                    <div class="flex flex-wrap gap-2">
                        <BaseButton type="submit" variant="primary" size="sm" :disabled="submitting">
                            {{ submitting ? 'Mengulang…' : 'Coba Ulang Reversal' }}
                        </BaseButton>
                        <BaseButton type="button" variant="secondary" size="sm" :disabled="submitting" @click="handleReloadDetail">
                            <RefreshCw class="size-3.5" />
                            <span>Muat Ulang Detail GR</span>
                        </BaseButton>
                    </div>
                </div>

                <div
                    v-if="generalError"
                    role="alert"
                    class="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 space-y-2"
                >
                    <div class="flex items-start gap-2">
                        <AlertTriangle class="size-4 text-rose-600 shrink-0 mt-0.5" />
                        <span class="font-semibold">{{ generalError }}</span>
                    </div>
                    <ul v-if="Object.keys(fieldErrors).length" class="list-disc pl-6 space-y-0.5 text-rose-700 font-medium">
                        <li v-for="(messages, field) in fieldErrors" :key="field">
                            {{ Array.isArray(messages) ? messages[0] : messages }}
                        </li>
                    </ul>
                    <div v-if="hasReloadableValidationError">
                        <BaseButton type="button" variant="secondary" size="sm" @click="handleReloadDetail">
                            <RefreshCw class="size-3.5" />
                            <span>Muat Ulang Detail GR</span>
                        </BaseButton>
                    </div>
                </div>

                <div class="space-y-1.5">
                    <label for="po-gr-reversal-reason" class="block text-xs font-semibold text-slate-700">
                        Alasan Pembalikan <span class="text-rose-600">*</span>
                    </label>
                    <textarea
                        id="po-gr-reversal-reason"
                        v-model="reason"
                        rows="3"
                        maxlength="255"
                        placeholder="Tuliskan alasan koreksi/pembalikan secara jelas…"
                        :disabled="submitting || Boolean(pendingSnapshot)"
                        class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/20 disabled:bg-slate-100"
                    />
                    <p v-if="fieldErrors.reason" class="text-xs font-medium text-rose-600">
                        {{ fieldErrors.reason[0] }}
                    </p>
                </div>

                <div v-if="isSupplierReturnMode" class="space-y-1.5">
                    <label
                        for="sr-reversal-quarantine-confirm"
                        class="flex items-start gap-2.5 rounded-xl border p-3 text-xs cursor-pointer"
                        :class="fieldErrors.quarantine_confirmed
                            ? 'border-rose-300 bg-rose-50/50 text-rose-900'
                            : 'border-slate-200 bg-slate-50 text-slate-800'"
                    >
                        <input
                            id="sr-reversal-quarantine-confirm"
                            v-model="quarantinePhysicalConfirmed"
                            type="checkbox"
                            :disabled="submitting || Boolean(pendingSnapshot)"
                            class="mt-0.5 size-4 rounded border-slate-300 text-[#014BAA] focus:ring-[#014BAA]"
                        />
                        <span>
                            Saya mengonfirmasi kondisi fisik barang dan lokasi Karantina tujuan sudah siap menerima pemulihan saldo dari retur supplier ini. <span class="text-rose-600">*</span>
                        </span>
                    </label>
                    <p v-if="fieldErrors.quarantine_confirmed" role="alert" class="text-xs font-medium text-rose-600">
                        {{ fieldErrors.quarantine_confirmed[0] }}
                    </p>
                </div>

                <div v-if="!pendingSnapshot" class="flex justify-end gap-2.5 border-t border-slate-100 pt-4">
                    <BaseButton type="button" variant="secondary" size="sm" :disabled="submitting" @click="closeModal">
                        Batal
                    </BaseButton>
                    <button
                        type="submit"
                        :disabled="submitting || reconciling || (isSupplierReturnMode && (!webLocksAvailable || Boolean(storageIntegrityError)))"
                        class="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                    >
                        <RotateCcw class="size-4" />
                        <span>{{ submitting ? 'Memproses Reversal…' : 'Konfirmasi Reversal' }}</span>
                    </button>
                </div>
            </form>
        </div>
    </div>
</template>
