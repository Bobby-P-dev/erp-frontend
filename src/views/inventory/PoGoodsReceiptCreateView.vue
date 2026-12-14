<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter, RouterLink } from 'vue-router'
import {
    ArrowLeft,
    PackageCheck,
    MapPin,
    FileCheck2,
    AlertTriangle,
    RefreshCw,
    Plus,
    Trash2,
    Loader2,
    Lock,
    CheckCircle2,
} from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
import { useAuthStore } from '../../stores/auth.js'
import {
    canCreatePoGoodsReceipt,
    getPoShipmentReceiptSummary,
    createPoGoodsReceipt,
} from '../../services/poGoodsReceiptServices.js'
import { extractApiError } from '../../services/stockInventoryServices.js'
import { generateUuidV4 } from '../../utils/uuid.js'
import { todayWibDateString } from '../../utils/stockQuantity.js'
import { formatDestinationLabel } from '../../utils/purchaseOrderDestination.js'
import { canReadPurchaseOrderDetail, inventoryReceiptListTarget } from '../../utils/poGoodsReceiptNavigation.js'
import { formatScaledQuantity } from '../../utils/supplierPurchaseOrderShipment.js'
import {
    PO_GR_CROSS_TAB_CHANNEL,
    buildInitialReceiptItems,
    parseNonNegativeDecimalInput,
    validateAndBuildPoReceiptPayload,
    isUncertainOutcome,
    isValidPoGoodsReceiptDocument,
    isWebLocksSupported,
    getPendingActionStorageKey,
    getPendingActionConfirmedMarkerKey,
    inspectCrossTabConfirmedMarker,
    inspectCrossTabPendingActionSnapshot,
    migrateLegacyCrossTabSnapshot,
    finalizeConfirmedCreatePoGrSnapshot,
    clearVerifiedCrossTabPendingActionSnapshot,
    broadcastCrossTabActionEvent,
    coordinateCreatePoGrSubmit,
    shipmentHasRemainingPhysical,
    formatDetailQuantity,
} from '../../utils/poGoodsReceipt.js'
import { showToast } from '../../utils/swal.js'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const companyId = computed(() => Number(route.params.companyId || 0))
const shipmentId = computed(() => Number(route.params.shipmentId || 0))
const canCreate = computed(() => canCreatePoGoodsReceipt(authStore))
const fromInventory = computed(() => route.query.from === 'inventory-receipts')
const backToPo = computed(() => !fromInventory.value && canReadPurchaseOrderDetail(authStore))

const loading = ref(false)
const loadError = ref('')
const summary = ref(null)

function goBack() {
    if (backToPo.value && purchaseOrder.value) {
        return router.push({ name: 'user.purchasing.orders.detail', params: { id: purchaseOrder.value.id }, query: { tab: 'delivery' } })
    }
    return router.push(inventoryReceiptListTarget('pending-po', companyId.value))
}

const receiptDate = ref(todayWibDateString())
const deliveryNoteNumber = ref('')
const shippingCarrier = ref('')
const notes = ref('')
const formItems = ref([])

const submitting = ref(false)
const fieldErrors = ref({})
const generalError = ref('')
const crossTabNotice = ref('')
const storageIntegrityError = ref('')
const awaitingFreshSummary = ref(false)
const reconcilingLegacy = ref(false)
const webLocksAvailable = ref(isWebLocksSupported())
const pendingSnapshot = ref(null)
const uncertainOutcome = ref(false)
const createdReceipt = ref(null)

let isComponentMounted = true
let loadRequestToken = 0
let submitContextToken = 0
let loadedConfirmedMarker = null
const inFlightRequestIds = new Set()
let broadcastChannel = null

function matchesCurrentContext(msg) {
    if (!msg) return false
    const ctx = recoveryContext.value
    return (
        msg.kind === ctx.kind
        && Number(msg.userId) === Number(ctx.userId)
        && Number(msg.companyId) === Number(ctx.companyId)
        && Number(msg.resourceId) === Number(ctx.resourceId)
    )
}

function adoptSnapshotIntoForm(snap) {
    if (!snap?.payload) return
    awaitingFreshSummary.value = false
    if (summary.value?.shipment_summary) {
        formItems.value = buildInitialReceiptItems(summary.value.shipment_summary, {
            includePayload: snap.payload,
        })
    }
    hydrateRecoverySnapshot(snap)
}

function beginPostConfirmationReload(noticeText) {
    // Invalidate any pre-confirmation GET summary immediately, wipe stale draft,
    // and lock Simpan until the fresh post-confirmation summary finishes loading.
    loadRequestToken++
    pendingSnapshot.value = null
    uncertainOutcome.value = false
    fieldErrors.value = {}
    generalError.value = ''
    formItems.value = []
    notes.value = ''
    awaitingFreshSummary.value = true
    if (noticeText) {
        crossTabNotice.value = noticeText
    }
    fetchSummary()
}

function handleExternalConfirmed(grnNumber = null) {
    if (!isComponentMounted || submitting.value) return
    beginPostConfirmationReload(
        grnNumber
            ? `Penerimaan ${grnNumber} telah terkonfirmasi pada tab lain. Memuat sisa fisik terbaru sebelum membuka form baru…`
            : 'Penerimaan Goods Receipt PO telah terkonfirmasi pada tab lain. Memuat sisa fisik terbaru sebelum membuka form baru…'
    )
}

function scheduleConfirmedLegacyCleanup(ctx) {
    if (!isWebLocksSupported()) return
    migrateLegacyCrossTabSnapshot(ctx).catch(() => {})
}

function handleStorageEvent(event) {
    if (!isComponentMounted || submitting.value) return
    const ctx = recoveryContext.value
    const snapKey = getPendingActionStorageKey(ctx)
    const markerKey = getPendingActionConfirmedMarkerKey(ctx)
    if (!snapKey) return

    if (event.key === markerKey && event.newValue && event.newValue !== loadedConfirmedMarker) {
        const marker = inspectCrossTabConfirmedMarker(ctx)
        if (marker.status === 'corrupt' || marker.status === 'read_error') {
            storageIntegrityError.value = marker.error
        } else if (marker.status === 'valid' && marker.marker !== loadedConfirmedMarker) {
            handleExternalConfirmed(marker.data.confirmedByUuid[marker.data.latestClientRequestId].grnNumber)
        }
        return
    }

    if (event.key === snapKey) {
        if (event.newValue) {
            const inspected = inspectCrossTabPendingActionSnapshot(ctx)
            if (inspected.status === 'valid') {
                storageIntegrityError.value = ''
                crossTabNotice.value = ''
                adoptSnapshotIntoForm(inspected.snapshot)
            } else if (inspected.status === 'legacy_already_confirmed') {
                scheduleConfirmedLegacyCleanup(ctx)
            } else if (inspected.status === 'read_error' || inspected.status === 'corrupt') {
                storageIntegrityError.value = inspected.error
            }
        } else {
            const markerInspect = inspectCrossTabConfirmedMarker(ctx)
            if (markerInspect.status === 'read_error' || markerInspect.status === 'corrupt') {
                storageIntegrityError.value = markerInspect.error
                return
            }
            if (markerInspect.status === 'valid' && markerInspect.marker !== loadedConfirmedMarker) {
                handleExternalConfirmed(markerInspect.data.confirmedByUuid[markerInspect.data.latestClientRequestId].grnNumber)
            } else if (pendingSnapshot.value) {
                pendingSnapshot.value = null
                uncertainOutcome.value = false
                fetchSummary()
            }
        }
    }
}

function handleBroadcastMessage(event) {
    if (!isComponentMounted || submitting.value) return
    const msg = event?.data
    if (!matchesCurrentContext(msg)) return

    if (msg.type === 'confirmed') {
        handleExternalConfirmed(msg.grnNumber || null)
    } else if (msg.type === 'snapshot_saved' || msg.type === 'uncertain') {
        const inspected = inspectCrossTabPendingActionSnapshot(recoveryContext.value)
        if (inspected.status === 'valid') {
            storageIntegrityError.value = ''
            crossTabNotice.value = ''
            adoptSnapshotIntoForm(inspected.snapshot)
        } else if (inspected.status === 'legacy_already_confirmed') {
            scheduleConfirmedLegacyCleanup(recoveryContext.value)
        } else if (inspected.status === 'read_error' || inspected.status === 'corrupt') {
            storageIntegrityError.value = inspected.error
        }
    } else if (msg.type === 'cleared_first_attempt') {
        if (pendingSnapshot.value) {
            pendingSnapshot.value = null
            uncertainOutcome.value = false
            fetchSummary()
        }
    }
}

function handleVisibilityChange() {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return
    if (!isComponentMounted || !canCreate.value || submitting.value || loading.value) return
    const ctx = recoveryContext.value
    const snapInspect = inspectCrossTabPendingActionSnapshot(ctx)
    const markerInspect = inspectCrossTabConfirmedMarker(ctx)
    if (snapInspect.status === 'read_error' || snapInspect.status === 'corrupt') {
        storageIntegrityError.value = snapInspect.error
        return
    }
    if (markerInspect.status === 'read_error' || markerInspect.status === 'corrupt') {
        storageIntegrityError.value = markerInspect.error
        return
    }
    if (snapInspect.status === 'legacy_already_confirmed') {
        scheduleConfirmedLegacyCleanup({ ...ctx })
        if (pendingSnapshot.value) {
            beginPostConfirmationReload('Penerimaan GR sebelumnya telah terkonfirmasi pada tab lain. Memuat sisa fisik terbaru sebelum membuka form baru…')
        }
        return
    }
    if (markerInspect.status === 'valid' && markerInspect.marker !== loadedConfirmedMarker) {
        handleExternalConfirmed(markerInspect.data.confirmedByUuid[markerInspect.data.latestClientRequestId].grnNumber)
        return
    }
    if (snapInspect.status === 'valid') {
        if (snapInspect.source === 'local') {
            storageIntegrityError.value = ''
            adoptSnapshotIntoForm(snapInspect.snapshot)
        } else if (snapInspect.source === 'session') {
            fetchSummary()
        }
    }
}

onMounted(() => {
    if (typeof window !== 'undefined') {
        window.addEventListener('storage', handleStorageEvent)
    }
    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', handleVisibilityChange)
    }
    try {
        if (typeof BroadcastChannel === 'function') {
            broadcastChannel = new BroadcastChannel(PO_GR_CROSS_TAB_CHANNEL)
            broadcastChannel.addEventListener('message', handleBroadcastMessage)
        }
    } catch {
        broadcastChannel = null
    }
})

onBeforeUnmount(() => {
    isComponentMounted = false
    loadRequestToken++
    submitContextToken++
    if (typeof window !== 'undefined') {
        window.removeEventListener('storage', handleStorageEvent)
    }
    if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
    if (broadcastChannel) {
        broadcastChannel.removeEventListener('message', handleBroadcastMessage)
        broadcastChannel.close()
        broadcastChannel = null
    }
})

const recoveryContext = computed(() => ({
    kind: 'create_po_gr',
    userId: authStore.user?.id,
    companyId: companyId.value,
    resourceId: shipmentId.value,
}))

const shipment = computed(() => summary.value?.shipment || null)
const purchaseOrder = computed(() => summary.value?.purchase_order || null)
const shipmentSummary = computed(() => summary.value?.shipment_summary || [])
const poSummary = computed(() => summary.value?.purchase_order_summary || [])

const canRecordThisShipment = computed(() => {
    if (!canCreate.value || !shipment.value || !purchaseOrder.value) return false
    if (shipment.value.status !== 'active') return false
    if (!['acknowledged', 'partially_received'].includes(purchaseOrder.value.status)) return false
    return shipmentHasRemainingPhysical(shipmentSummary.value)
})

function detailPhysicalPreview(item, detail) {
    const acc = parseNonNegativeDecimalInput(detail.quantity_accepted, { allowsFraction: item.allows_fraction })
    const rej = parseNonNegativeDecimalInput(detail.quantity_rejected, { allowsFraction: item.allows_fraction })
    if (!acc.valid || !rej.valid) return '—'
    return formatScaledQuantity(acc.scaled + rej.scaled, item.unit_code || item.unit_name)
}

function addManualLotRow(item) {
    if (pendingSnapshot.value || item.has_supplier_lots) return
    item.details.push({
        key: `manual-${item.purchase_order_shipment_item_id}-${Date.now()}-${Math.random()}`,
        purchase_order_shipment_item_lot_id: null,
        lot_number: '',
        manufacture_date: '',
        expiry_date: '',
        remaining_quantity: item.remaining_quantity,
        quantity_accepted: '',
        quantity_rejected: '0',
        rejection_reason: '',
        notes: '',
    })
}

function removeManualLotRow(item, idx) {
    if (pendingSnapshot.value || item.details.length <= 1) return
    item.details.splice(idx, 1)
}

function hydrateRecoverySnapshot(preloadedSnap = undefined) {
    let snap = preloadedSnap
    if (snap === undefined) {
        const inspected = inspectCrossTabPendingActionSnapshot(recoveryContext.value)
        if (inspected.status === 'read_error' || inspected.status === 'corrupt') {
            storageIntegrityError.value = inspected.error
            snap = null
        } else {
            snap = inspected.status === 'valid' ? inspected.snapshot : null
        }
    }
    pendingSnapshot.value = snap
    if (!snap?.payload) {
        uncertainOutcome.value = false
        return
    }

    uncertainOutcome.value = true
    receiptDate.value = snap.payload.receipt_date || todayWibDateString()
    deliveryNoteNumber.value = snap.payload.delivery_note_number || ''
    shippingCarrier.value = snap.payload.shipping_carrier || ''
    notes.value = snap.payload.notes || ''

    const payloadByShipItemId = new Map(
        (snap.payload.items || []).map((i) => [Number(i.purchase_order_shipment_item_id), i])
    )
    formItems.value.forEach((item) => {
        const savedItem = payloadByShipItemId.get(Number(item.purchase_order_shipment_item_id))
        if (!savedItem) return
        if (item.has_supplier_lots) {
            const byLotId = new Map(
                (savedItem.details || []).map((d) => [Number(d.purchase_order_shipment_item_lot_id), d])
            )
            item.details.forEach((row) => {
                const savedDetail = byLotId.get(Number(row.purchase_order_shipment_item_lot_id))
                if (savedDetail) {
                    row.quantity_accepted = savedDetail.quantity_accepted || '0.0000'
                    row.quantity_rejected = savedDetail.quantity_rejected || '0.0000'
                    row.rejection_reason = savedDetail.rejection_reason || ''
                    row.notes = savedDetail.notes || ''
                }
            })
        } else {
            item.details = (savedItem.details || []).map((d, idx) => ({
                key: `restored-${item.purchase_order_shipment_item_id}-${idx}`,
                purchase_order_shipment_item_lot_id: null,
                lot_number: d.lot_number || '',
                manufacture_date: d.manufacture_date || '',
                expiry_date: d.expiry_date || '',
                remaining_quantity: item.remaining_quantity,
                quantity_accepted: d.quantity_accepted || '0.0000',
                quantity_rejected: d.quantity_rejected || '0.0000',
                rejection_reason: d.rejection_reason || '',
                notes: d.notes || '',
            }))
        }
    })
}

async function fetchSummary() {
    const token = ++loadRequestToken
    const reqCompanyId = companyId.value
    const reqShipmentId = shipmentId.value
    const reqUserId = authStore.user?.id
    loadError.value = ''
    if (!canCreate.value || !reqCompanyId || !reqShipmentId) return
    const ctx = { ...recoveryContext.value }
    const isCurrentLoad = () => isComponentMounted
        && token === loadRequestToken
        && reqCompanyId === companyId.value
        && reqShipmentId === shipmentId.value
        && reqUserId === authStore.user?.id

    loading.value = true
    reconcilingLegacy.value = false
    try {
        const before = inspectCrossTabPendingActionSnapshot(ctx)
        let migrationError = ''
        webLocksAvailable.value = isWebLocksSupported()
        if ((before.status === 'valid' && before.source === 'session') || before.status === 'legacy_already_confirmed') {
            // Publish the legacy snapshot before a slow or failed summary request can leave it private to this tab.
            reconcilingLegacy.value = true
            const migration = await migrateLegacyCrossTabSnapshot(ctx)
            if (!isCurrentLoad()) return
            reconcilingLegacy.value = false
            if (migration.reason === 'web_locks_unavailable') {
                webLocksAvailable.value = false
            } else if (!migration.ok) {
                migrationError = migration.error || 'Gagal memigrasikan snapshot legacy ke penyimpanan bersama.'
            }
        }

        const markerBeforeGet = inspectCrossTabConfirmedMarker(ctx)
        const data = await getPoShipmentReceiptSummary(reqCompanyId, reqShipmentId)
        if (!isCurrentLoad()) return
        summary.value = data
        receiptDate.value = todayWibDateString()
        deliveryNoteNumber.value = data?.shipment?.delivery_note_number || ''
        shippingCarrier.value = data?.shipment?.shipping_carrier || ''
        notes.value = ''

        const snapInspect = inspectCrossTabPendingActionSnapshot(ctx)
        const markerInspect = inspectCrossTabConfirmedMarker(ctx)
        if (snapInspect.status === 'read_error' || snapInspect.status === 'corrupt') {
            storageIntegrityError.value = snapInspect.error
            formItems.value = []
            pendingSnapshot.value = null
            uncertainOutcome.value = false
            return
        }
        if (markerInspect.status !== 'valid' && markerInspect.status !== 'empty') {
            storageIntegrityError.value = markerInspect.error
            formItems.value = []
            pendingSnapshot.value = null
            uncertainOutcome.value = false
            return
        }

        if (markerBeforeGet.status !== markerInspect.status || markerBeforeGet.marker !== markerInspect.marker) {
            beginPostConfirmationReload()
            return
        }

        loadedConfirmedMarker = markerInspect.marker
        storageIntegrityError.value = migrationError
        const pendingSnap = snapInspect.status === 'valid' ? snapInspect.snapshot : null
        formItems.value = buildInitialReceiptItems(data?.shipment_summary || [], {
            includePayload: pendingSnap?.payload || null,
        })
        hydrateRecoverySnapshot(pendingSnap)
        awaitingFreshSummary.value = false
        if (crossTabNotice.value && !pendingSnap) {
            crossTabNotice.value = crossTabNotice.value.replace(
                /Memuat sisa fisik terbaru sebelum membuka form baru…$/,
                'Sisa fisik terbaru telah dimuat; isi form baru hanya jika ingin mencatat penerimaan tambahan.'
            )
        }
    } catch (error) {
        if (!isCurrentLoad()) return
        loadError.value = extractApiError(error, 'Gagal memuat ringkasan penerimaan kiriman.').message
    } finally {
        if (isCurrentLoad()) {
            loading.value = false
            reconcilingLegacy.value = false
        }
    }
}

watch(
    () => [companyId.value, shipmentId.value, authStore.user?.id],
    () => {
        submitContextToken++
        submitting.value = false
        fieldErrors.value = {}
        generalError.value = ''
        crossTabNotice.value = ''
        storageIntegrityError.value = ''
        awaitingFreshSummary.value = false
        reconcilingLegacy.value = false
        webLocksAvailable.value = isWebLocksSupported()
        pendingSnapshot.value = null
        uncertainOutcome.value = false
        createdReceipt.value = null
        summary.value = null
        loadedConfirmedMarker = null
        fetchSummary()
    },
    { immediate: true }
)

async function executeSubmit(payloadToSend, isRetry = false) {
    const reqUuid = String(payloadToSend?.client_request_id ?? '').trim().toLowerCase()
    if (submitting.value || awaitingFreshSummary.value || reconcilingLegacy.value || !reqUuid || inFlightRequestIds.has(reqUuid)) return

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
    crossTabNotice.value = ''
    let shouldReloadFreshSummary = false
    let confirmedGrnForReload = null

    try {
        const coord = await coordinateCreatePoGrSubmit(ctx, {
            payload: payloadToSend,
            isRetry,
            expectedConfirmedMarker: loadedConfirmedMarker,
            onExecute: async (activeSnapshot) => {
                if (isOriginContextActive()) {
                    pendingSnapshot.value = activeSnapshot
                }

                try {
                    const result = await createPoGoodsReceipt(ctx.companyId, ctx.resourceId, activeSnapshot.payload)
                    const isValidDoc =
                        (result.status === 200 || result.status === 201)
                        && isValidPoGoodsReceiptDocument(result.data, {
                            companyId: ctx.companyId,
                            shipmentId: ctx.resourceId,
                            clientRequestId: reqUuid,
                        })

                    if (!isValidDoc) {
                        broadcastCrossTabActionEvent(ctx, { type: 'uncertain', clientRequestId: reqUuid })
                        if (!isOriginContextActive()) return
                        uncertainOutcome.value = true
                        generalError.value =
                            'Respons server tidak memuat data dokumen Goods Receipt PO yang valid sehingga hasil belum pasti. Gunakan "Coba Ulang Pencatatan" dengan UUID yang sama.'
                        return
                    }

                    // Atomically write & verify confirmed marker FIRST, then clear & verify snapshot deletion under Web Lock!
                    const finalized = await finalizeConfirmedCreatePoGrSnapshot(ctx, {
                        expectedClientRequestId: activeSnapshot.payload.client_request_id,
                        receiptId: result.data.id,
                        grnNumber: result.data.grn_number,
                    })

                    if (!finalized.ok) {
                        broadcastCrossTabActionEvent(ctx, { type: 'uncertain', clientRequestId: reqUuid })
                        if (!isOriginContextActive()) return
                        pendingSnapshot.value = activeSnapshot
                        uncertainOutcome.value = true
                        generalError.value = finalized.error
                        return
                    }

                    // Publish cross-tab confirmation ONLY AFTER storage transition succeeded and was verified!
                    broadcastCrossTabActionEvent(ctx, {
                        type: 'confirmed',
                        clientRequestId: reqUuid,
                        receiptId: result.data.id,
                        grnNumber: result.data.grn_number,
                    })

                    if (!isOriginContextActive()) return

                    createdReceipt.value = result.data
                    showToast.success(
                        result.status === 200 ? 'Penerimaan Sudah Tercatat (Replay)' : 'Penerimaan PO Berhasil Dicatat',
                        result.message
                    )
                    shouldReloadFreshSummary = true
                    confirmedGrnForReload = result.data.grn_number || null
                } catch (error) {
                    const parsed = extractApiError(error, 'Gagal mencatat Goods Receipt PO.')
                    if (isUncertainOutcome(parsed)) {
                        broadcastCrossTabActionEvent(ctx, { type: 'uncertain', clientRequestId: reqUuid })
                        if (!isOriginContextActive()) return
                        uncertainOutcome.value = true
                        generalError.value = isRetry
                            ? `Percobaan ulang belum mendapat kepastian (${parsed.message}). Klik "Coba Ulang Pencatatan" untuk mengirim ulang UUID & payload sama.`
                            : `Hasil pencatatan belum pasti (${parsed.message}). Klik "Coba Ulang Pencatatan" untuk mengirim ulang dengan UUID & payload identik.`
                        return
                    }

                    if (wasUncertainBeforeAttempt || parsed.status === 409) {
                        broadcastCrossTabActionEvent(ctx, { type: 'uncertain', clientRequestId: reqUuid })
                        if (!isOriginContextActive()) return
                        uncertainOutcome.value = true
                        fieldErrors.value = parsed.status === 422 ? (parsed.errors || {}) : {}
                        if (parsed.status === 401 || parsed.status === 403) {
                            generalError.value = `${parsed.message} Percobaan ulang ditolak karena otorisasi/akses, namun hasil percobaan awal masih belum pasti. Snapshot tetap dikunci agar tidak membuat GR ganda.`
                        } else if (parsed.status === 409) {
                            generalError.value = `${parsed.message || 'Konflik UUID permintaan (409).'} Snapshot tetap dikunci; periksa riwayat GR dengan referensi UUID di atas.`
                        } else {
                            generalError.value = `${parsed.message} Percobaan ulang ditolak sementara hasil percobaan awal belum terkonfirmasi. Snapshot tetap dikunci agar tidak mengirim UUID baru.`
                        }
                        return
                    }

                    // Definitive rejection on the first attempt -> verify snapshot cleared under Web Lock before unlocking form!
                    const cleared = await clearVerifiedCrossTabPendingActionSnapshot(ctx, {
                        expectedClientRequestId: activeSnapshot.payload.client_request_id,
                    })
                    if (!cleared.ok) {
                        if (!isOriginContextActive()) return
                        pendingSnapshot.value = activeSnapshot
                        uncertainOutcome.value = true
                        generalError.value = `${parsed.message} Namun pembersihan snapshot gagal diverifikasi (${cleared.error}); form tetap dikunci untuk keamanan.`
                        return
                    }
                    broadcastCrossTabActionEvent(ctx, {
                        type: 'cleared_first_attempt',
                        clientRequestId: reqUuid,
                    })
                    if (!isOriginContextActive()) return
                    pendingSnapshot.value = null
                    uncertainOutcome.value = false
                    fieldErrors.value = parsed.status === 422 ? (parsed.errors || {}) : {}
                    generalError.value = parsed.message
                }
            },
        })

        if (!coord.ok && isOriginContextActive()) {
            if (coord.reason === 'adopted_existing' || coord.reason === 'in_flight_other_tab') {
                if (coord.snapshot) {
                    adoptSnapshotIntoForm(coord.snapshot)
                    generalError.value = coord.error
                } else {
                    beginPostConfirmationReload(
                        coord.error || 'Pencatatan GR telah diproses pada tab lain. Memuat sisa fisik terbaru sebelum membuka form baru…'
                    )
                }
            } else if (coord.reason === 'stale_summary_confirmed_elsewhere' || coord.reason === 'already_resolved') {
                beginPostConfirmationReload(
                    coord.error || 'Penerimaan GR telah terkonfirmasi pada tab lain. Memuat sisa fisik terbaru sebelum membuka form baru…'
                )
            } else {
                // Web Locks unavailable, storage probe/read/write failure, or corrupt snapshot -> fail closed with ZERO POST.
                if (coord.reason === 'web_locks_unavailable') {
                    webLocksAvailable.value = false
                }
                if (['storage_read_failed', 'storage_corrupt', 'marker_read_failed', 'marker_corrupt'].includes(coord.reason)) {
                    storageIntegrityError.value = coord.error
                }
                generalError.value = coord.error || 'Koordinasi penyimpanan antartab gagal sehingga pengiriman ditahan.'
            }
        } else if (shouldReloadFreshSummary && isOriginContextActive()) {
            beginPostConfirmationReload(
                confirmedGrnForReload
                    ? `Penerimaan ${confirmedGrnForReload} berhasil dikonfirmasi. Memuat sisa fisik terbaru sebelum membuka form baru…`
                    : ''
            )
        }
    } finally {
        inFlightRequestIds.delete(reqUuid)
        if (isComponentMounted && token === submitContextToken) {
            submitting.value = false
        }
    }
}

async function handleSubmit() {
    if (loading.value || awaitingFreshSummary.value || reconcilingLegacy.value || storageIntegrityError.value) return
    if (pendingSnapshot.value?.payload) {
        await executeSubmit(pendingSnapshot.value.payload, true)
        return
    }

    const validation = validateAndBuildPoReceiptPayload(
        {
            receipt_date: receiptDate.value,
            delivery_note_number: deliveryNoteNumber.value,
            shipping_carrier: shippingCarrier.value,
            notes: notes.value,
            items: formItems.value,
        },
        shipmentSummary.value,
        poSummary.value,
        generateUuidV4()
    )

    if (!validation.valid) {
        const formatted = {}
        for (const [k, v] of Object.entries(validation.errors)) {
            formatted[k] = [v]
        }
        fieldErrors.value = formatted
        generalError.value = Object.values(validation.errors)[0] || 'Periksa kembali rincian penerimaan.'
        return
    }

    await executeSubmit(validation.payload, false)
}
</script>

<template>
    <div class="space-y-6">
        <BaseBreadcrumb />

        <div v-if="!canCreate" class="rounded-2xl border border-rose-200 bg-rose-50 p-8 text-center space-y-2">
            <Lock class="mx-auto size-8 text-rose-600" />
            <h1 class="text-base font-extrabold text-rose-900">Akses Pencatatan Penerimaan PO Ditolak</h1>
            <p class="text-sm text-rose-700">
                Halaman ini memerlukan izin <code class="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-xs">goods-receipts.create</code> untuk karyawan internal aktif.
            </p>
        </div>

        <template v-else>
            <div class="flex flex-wrap items-center justify-between gap-3">
                <button
                    type="button"
                    class="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-[#014BAA] cursor-pointer"
                    @click="goBack"
                >
                    <ArrowLeft class="size-4" />
                    <span>{{ backToPo && purchaseOrder ? 'Kembali ke Detail PO' : 'Kembali ke Penerimaan Barang' }}</span>
                </button>
            </div>

            <div v-if="loading && !summary" role="status" class="flex items-center justify-center gap-2.5 rounded-2xl border border-slate-200 bg-white p-12 text-sm text-slate-500">
                <Loader2 class="size-5 animate-spin text-[#014BAA]" />
                <span>Memuat ringkasan kiriman & sisa penerimaan…</span>
            </div>

            <div v-else-if="loadError" role="alert" class="rounded-2xl border border-rose-200 bg-rose-50 p-6 space-y-3 text-sm text-rose-800">
                <p class="font-bold">Gagal memuat ringkasan kiriman</p>
                <p>{{ loadError }}</p>
                <BaseButton variant="secondary" size="sm" @click="fetchSummary">
                    <RefreshCw class="size-4" />
                    Muat Ulang
                </BaseButton>
            </div>

            <template v-else-if="summary">
                <!-- Header Card -->
                <section class="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs space-y-4">
                    <div class="flex flex-wrap items-start justify-between gap-4">
                        <div class="flex items-start gap-3">
                            <span class="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#014BAA] border border-blue-100">
                                <PackageCheck class="size-5" />
                            </span>
                            <div>
                                <h1 class="text-xl font-extrabold text-slate-900">Catat Penerimaan Barang PO</h1>
                                <p class="mt-0.5 text-xs text-slate-500">
                                    Kiriman <span class="font-mono font-bold text-slate-800">{{ shipment.shipment_number }}</span>
                                    · PO <span class="font-mono font-bold text-slate-800">{{ purchaseOrder.po_number }}</span>
                                    <template v-if="purchaseOrder.supplier_name"> · {{ purchaseOrder.supplier_name }}</template>
                                </p>
                            </div>
                        </div>

                        <RouterLink
                            v-if="createdReceipt"
                            :to="{
                                name: 'user.inventory.po-goods-receipts.detail',
                                params: { companyId, receiptId: createdReceipt.id },
                                query: backToPo ? { from: 'po' } : { from: 'inventory-receipts' },
                            }"
                            class="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                        >
                            <CheckCircle2 class="size-4" />
                            <span>Buka Detail {{ createdReceipt.grn_number }}</span>
                        </RouterLink>
                    </div>

                    <dl class="grid grid-cols-1 gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 text-xs sm:grid-cols-3">
                        <div>
                            <dt class="flex items-center gap-1 text-slate-500">
                                <MapPin class="size-3.5 text-[#014BAA]" />
                                <span>Tujuan Penerimaan</span>
                            </dt>
                            <dd class="mt-1 font-semibold text-slate-900">
                                {{ formatDestinationLabel(shipment.receiving_destination) }}
                            </dd>
                        </div>
                        <div>
                            <dt class="text-slate-500">Surat Jalan Kiriman</dt>
                            <dd class="mt-1 font-mono font-semibold text-slate-900">{{ shipment.delivery_note_number || '—' }}</dd>
                        </div>
                        <div>
                            <dt class="flex items-center gap-1 text-slate-500">
                                <FileCheck2 class="size-3.5 text-[#014BAA]" />
                                <span>BC Referensi Supplier (Hanya Referensi)</span>
                            </dt>
                            <dd class="mt-1 font-mono font-semibold text-slate-800">
                                {{ shipment.supplier_customs_document_number || 'Tidak dicantumkan' }}
                            </dd>
                        </div>
                    </dl>
                </section>

                <!-- PO Fulfillment Remaining Reference -->
                <section class="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs space-y-3">
                    <h2 class="text-sm font-bold text-slate-900">Ringkasan Sisa Pemenuhan PO & Sisa Fisik Kiriman</h2>
                    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div
                            v-for="poLine in poSummary"
                            :key="poLine.purchase_order_item_id"
                            class="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3.5 text-xs space-y-1.5"
                        >
                            <p class="font-bold text-slate-900">{{ poLine.item_name }}</p>
                            <p class="text-slate-600 tabular-nums">
                                Dipesan: <strong>{{ formatDetailQuantity(poLine.ordered_quantity, poLine.unit_code, poLine.unit_name) }}</strong>
                                · Diterima baik: <strong class="text-emerald-700">{{ formatDetailQuantity(poLine.accepted_quantity, poLine.unit_code, poLine.unit_name) }}</strong>
                                · Ditolak: <strong class="text-rose-700">{{ formatDetailQuantity(poLine.rejected_quantity, poLine.unit_code, poLine.unit_name) }}</strong>
                            </p>
                            <p class="text-[#014BAA] font-semibold tabular-nums">
                                Sisa pemenuhan PO: {{ formatDetailQuantity(poLine.remaining_quantity, poLine.unit_code, poLine.unit_name) }}
                            </p>
                        </div>
                    </div>
                </section>

                <!-- Web Locks Unavailable Banner -->
                <div
                    v-if="!webLocksAvailable"
                    role="alert"
                    class="rounded-2xl border border-rose-300 bg-rose-50 p-4 text-xs text-rose-900 flex items-start gap-2.5"
                >
                    <AlertTriangle class="size-4 text-rose-600 shrink-0 mt-0.5" />
                    <div class="space-y-1">
                        <p class="font-bold">Koordinasi Antartab (Web Locks API) Tidak Tersedia</p>
                        <p>
                            Pencatatan dan percobaan ulang GR PO ditahan untuk mencegah duplikasi lintas tab.
                            Buka aplikasi melalui <strong>HTTPS</strong> (atau <code>localhost</code>/<code>127.0.0.1</code>) pada browser modern yang mendukung Web Locks lalu muat ulang halaman ini.
                        </p>
                    </div>
                </div>

                <!-- Storage Integrity Error Banner -->
                <div
                    v-if="storageIntegrityError"
                    role="alert"
                    class="rounded-2xl border border-rose-300 bg-rose-50 p-4 text-xs text-rose-900 space-y-2"
                >
                    <div class="flex items-start gap-2 font-bold">
                        <AlertTriangle class="size-4 text-rose-600 shrink-0 mt-0.5" />
                        <span>{{ storageIntegrityError }}</span>
                    </div>
                    <BaseButton type="button" variant="secondary" size="sm" :disabled="loading" @click="fetchSummary">
                        <RefreshCw class="size-3.5" />
                        <span>Periksa Ulang Penyimpanan & Muat Ringkasan</span>
                    </BaseButton>
                </div>

                <!-- Cross-Tab Confirmation Notice -->
                <div
                    v-if="crossTabNotice && !pendingSnapshot"
                    role="status"
                    class="rounded-2xl border border-blue-200 bg-blue-50 p-4 text-xs text-blue-950 flex items-start gap-2.5"
                >
                    <CheckCircle2 class="size-4 text-[#014BAA] shrink-0 mt-0.5" />
                    <span>{{ crossTabNotice }}</span>
                </div>

                <!-- Recovery Banner -->
                <div
                    v-if="pendingSnapshot && uncertainOutcome"
                    role="alert"
                    class="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 space-y-2.5"
                >
                    <div class="flex items-center gap-2 font-bold">
                        <RefreshCw class="size-4 text-amber-700" />
                        <span>Hasil Pencatatan GR Belum Pasti — Siap Ulangi dengan UUID Sama</span>
                    </div>
                    <p>
                        UUID: <code class="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px]">{{ pendingSnapshot.payload.client_request_id }}</code>.
                        Isian dikunci pada payload awal agar tidak menghasilkan Goods Receipt PO dan posting stok ganda.
                    </p>
                    <div class="flex flex-wrap gap-2">
                        <BaseButton type="button" variant="primary" size="sm" :disabled="submitting || reconcilingLegacy || !webLocksAvailable || Boolean(storageIntegrityError)" @click="handleSubmit">
                            {{ submitting ? 'Mengulang…' : reconcilingLegacy ? 'Menyinkronkan…' : 'Coba Ulang Pencatatan' }}
                        </BaseButton>
                    </div>
                </div>

                <!-- Awaiting Fresh Summary Banner -->
                <div
                    v-if="awaitingFreshSummary && !pendingSnapshot"
                    role="status"
                    class="rounded-2xl border border-blue-200 bg-white p-6 text-center text-sm text-slate-600 space-y-2"
                >
                    <Loader2 class="mx-auto size-5 animate-spin text-[#014BAA]" />
                    <p class="font-semibold text-slate-800">Memuat ringkasan kiriman terbaru setelah konfirmasi…</p>
                    <p class="text-xs">Tombol simpan ditahan sampai sisa fisik terbaru selesai dimuat dari server.</p>
                </div>

                <!-- Not Eligible Banner -->
                <div
                    v-else-if="!canRecordThisShipment && !pendingSnapshot"
                    class="rounded-2xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-600 space-y-2"
                >
                    <p class="font-semibold text-slate-800">Tidak ada sisa fisik yang dapat diterima pada kiriman ini.</p>
                    <p class="text-xs">
                        Status kiriman: <span class="font-mono font-semibold">{{ shipment.status }}</span> · Status PO: <span class="font-mono font-semibold">{{ purchaseOrder.status }}</span>.
                    </p>
                </div>

                <!-- Receipt Form -->
                <form v-else class="space-y-5" @submit.prevent="handleSubmit">
                    <div
                        v-if="generalError"
                        role="alert"
                        class="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 space-y-1"
                    >
                        <div class="flex items-start gap-2 font-semibold">
                            <AlertTriangle class="size-4 text-rose-600 shrink-0 mt-0.5" />
                            <span>{{ generalError }}</span>
                        </div>
                        <ul v-if="Object.keys(fieldErrors).length" class="list-disc pl-6 space-y-0.5 text-rose-700">
                            <li v-for="(msgs, field) in fieldErrors" :key="field">
                                {{ Array.isArray(msgs) ? msgs[0] : msgs }}
                            </li>
                        </ul>
                    </div>

                    <!-- Header Inputs -->
                    <section class="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs grid grid-cols-1 gap-4 sm:grid-cols-3">
                        <div class="space-y-1.5">
                            <label for="gr-receipt-date" class="block text-xs font-semibold text-slate-700">Tanggal Penerimaan *</label>
                            <input
                                id="gr-receipt-date"
                                v-model="receiptDate"
                                type="date"
                                :disabled="submitting || Boolean(pendingSnapshot)"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                            />
                        </div>
                        <div class="space-y-1.5">
                            <label for="gr-delivery-note" class="block text-xs font-semibold text-slate-700">No. Surat Jalan</label>
                            <input
                                id="gr-delivery-note"
                                v-model="deliveryNoteNumber"
                                type="text"
                                maxlength="100"
                                :disabled="submitting || Boolean(pendingSnapshot)"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                            />
                        </div>
                        <div class="space-y-1.5">
                            <label for="gr-carrier" class="block text-xs font-semibold text-slate-700">Ekspedisi / Kurir</label>
                            <input
                                id="gr-carrier"
                                v-model="shippingCarrier"
                                type="text"
                                maxlength="100"
                                :disabled="submitting || Boolean(pendingSnapshot)"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                            />
                        </div>
                        <div class="sm:col-span-3 space-y-1.5">
                            <label for="gr-notes" class="block text-xs font-semibold text-slate-700">Catatan Penerimaan</label>
                            <textarea
                                id="gr-notes"
                                v-model="notes"
                                rows="2"
                                maxlength="1000"
                                :disabled="submitting || Boolean(pendingSnapshot)"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                            />
                        </div>
                    </section>

                    <!-- Per-Item / Lot Lines -->
                    <section
                        v-for="(item, itemIdx) in formItems"
                        :key="item.purchase_order_shipment_item_id"
                        class="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs space-y-4"
                    >
                        <div class="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
                            <div>
                                <h3 class="text-sm font-bold text-slate-900">{{ item.item_name }}</h3>
                                <p class="mt-0.5 text-xs text-slate-500 tabular-nums">
                                    Dikirim: <strong>{{ formatDetailQuantity(item.shipped_quantity, item.unit_code, item.unit_name) }}</strong>
                                    · Sudah diperiksa: <strong>{{ formatDetailQuantity(item.received_quantity, item.unit_code, item.unit_name) }}</strong>
                                    · Sisa fisik kiriman: <strong class="text-[#014BAA]">{{ formatDetailQuantity(item.remaining_quantity, item.unit_code, item.unit_name) }}</strong>
                                </p>
                            </div>
                            <button
                                v-if="!item.has_supplier_lots"
                                type="button"
                                class="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-[#014BAA] hover:bg-blue-100 disabled:opacity-40 cursor-pointer"
                                :disabled="submitting || Boolean(pendingSnapshot)"
                                @click="addManualLotRow(item)"
                            >
                                <Plus class="size-3.5" />
                                Tambah Lot Fisik
                            </button>
                        </div>

                        <div class="space-y-3">
                            <div
                                v-for="(detail, detailIdx) in item.details"
                                :key="detail.key"
                                class="rounded-xl border border-slate-200/90 bg-slate-50/50 p-4 space-y-3"
                            >
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                    <div v-if="item.has_supplier_lots" class="flex flex-wrap items-center gap-2 text-xs">
                                        <span class="rounded-md bg-blue-50 border border-blue-200 px-2 py-0.5 font-mono font-bold text-[#014BAA]">
                                            Lot {{ detail.lot_number }}
                                        </span>
                                        <span class="text-slate-600 tabular-nums">
                                            Sisa lot: <strong>{{ formatDetailQuantity(detail.remaining_quantity, item.unit_code, item.unit_name) }}</strong>
                                        </span>
                                    </div>
                                    <div v-else class="flex-1 max-w-xs space-y-1">
                                        <label :for="`lot-num-${itemIdx}-${detailIdx}`" class="block text-[11px] font-semibold text-slate-600">
                                            Nomor Lot Fisik {{ item.details.length > 1 ? '*' : '(Opsional)' }}
                                        </label>
                                        <input
                                            :id="`lot-num-${itemIdx}-${detailIdx}`"
                                            v-model="detail.lot_number"
                                            type="text"
                                            maxlength="100"
                                            placeholder="Contoh: LOT-FISIK-01"
                                            :disabled="submitting || Boolean(pendingSnapshot)"
                                            class="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 disabled:bg-slate-100"
                                        />
                                    </div>

                                    <div class="flex items-center gap-2 text-xs">
                                        <span class="text-slate-500">Fisik diperiksa:</span>
                                        <span class="font-mono font-bold text-slate-900 tabular-nums">
                                            {{ detailPhysicalPreview(item, detail) }}
                                        </span>
                                        <button
                                            v-if="!item.has_supplier_lots && item.details.length > 1"
                                            type="button"
                                            class="rounded-lg p-1 text-rose-600 hover:bg-rose-50 cursor-pointer"
                                            :disabled="submitting || Boolean(pendingSnapshot)"
                                            aria-label="Hapus baris lot"
                                            @click="removeManualLotRow(item, detailIdx)"
                                        >
                                            <Trash2 class="size-4" />
                                        </button>
                                    </div>
                                </div>

                                <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                    <div class="space-y-1">
                                        <label :for="`acc-${itemIdx}-${detailIdx}`" class="block text-xs font-semibold text-slate-700">
                                            Diterima Baik ({{ item.unit_code || item.unit_name || 'satuan' }})
                                        </label>
                                        <input
                                            :id="`acc-${itemIdx}-${detailIdx}`"
                                            v-model="detail.quantity_accepted"
                                            type="text"
                                            inputmode="decimal"
                                            placeholder="0"
                                            :disabled="submitting || Boolean(pendingSnapshot)"
                                            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right font-mono text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                                        />
                                    </div>
                                    <div class="space-y-1">
                                        <label :for="`rej-${itemIdx}-${detailIdx}`" class="block text-xs font-semibold text-slate-700">
                                            Ditolak ({{ item.unit_code || item.unit_name || 'satuan' }})
                                        </label>
                                        <input
                                            :id="`rej-${itemIdx}-${detailIdx}`"
                                            v-model="detail.quantity_rejected"
                                            type="text"
                                            inputmode="decimal"
                                            placeholder="0"
                                            :disabled="submitting || Boolean(pendingSnapshot)"
                                            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-right font-mono text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                                        />
                                    </div>
                                    <div class="space-y-1">
                                        <label :for="`reason-${itemIdx}-${detailIdx}`" class="block text-xs font-semibold text-slate-700">
                                            Alasan Penolakan (wajib jika ditolak &gt; 0)
                                        </label>
                                        <input
                                            :id="`reason-${itemIdx}-${detailIdx}`"
                                            v-model="detail.rejection_reason"
                                            type="text"
                                            maxlength="500"
                                            placeholder="Contoh: Kemasan robek / basah"
                                            :disabled="submitting || Boolean(pendingSnapshot)"
                                            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none disabled:bg-slate-100"
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>
                    </section>

                    <div v-if="!(pendingSnapshot && uncertainOutcome) && !awaitingFreshSummary && !reconcilingLegacy && !storageIntegrityError" class="flex justify-end gap-3">
                        <BaseButton
                            type="submit"
                            variant="primary"
                            size="sm"
                            :disabled="submitting || reconcilingLegacy || Boolean(pendingSnapshot) || !webLocksAvailable"
                        >
                            <PackageCheck class="size-4" />
                            <span>{{ submitting ? 'Menyimpan Penerimaan PO…' : 'Simpan Goods Receipt PO' }}</span>
                        </BaseButton>
                    </div>
                </form>
            </template>
        </template>
    </div>
</template>
