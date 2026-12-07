import { normalizeQuantityInput } from './stockQuantity.js'
import { extractApiError } from '../services/stockInventoryServices.js'

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const POSITIVE_DECIMAL_REGEX = /^\d{1,14}(?:\.\d{1,4})?$/
const SCALE = 10000n

export const ALLOWED_TRANSFER_LOCATION_TYPES = ['raw_material', 'finished_goods']

export const IWT_STATUS_META = {
    draft: { label: 'Draft', variant: 'slate' },
    in_transit: { label: 'Dalam Transit', variant: 'blue' },
    partially_received: { label: 'Diterima Sebagian', variant: 'amber' },
    completed: { label: 'Selesai', variant: 'emerald' },
    reversed: { label: 'Dibalikkan', variant: 'rose' },
    cancelled: { label: 'Dibatalkan', variant: 'slate' },
}

export const IWR_STATUS_META = {
    posted: { label: 'Diposting', variant: 'emerald' },
    reversed: { label: 'Dibalikkan', variant: 'rose' },
}

export const IWT_ACTION_KINDS = {
    createDraft: 'iwt_create_draft',
    dispatch: 'iwt_dispatch',
    receive: 'iwt_receive',
    reverseReceipt: 'iwt_reverse_receipt',
    reverseDispatch: 'iwt_reverse_dispatch',
}

export const IWT_SNAPSHOT_PREFIX = 'inventory.iwtAction.pending.v1'
export const IWT_CONFIRMED_MARKER_PREFIX = 'inventory.iwtAction.confirmed.v1'
export const IWT_LOCK_PREFIX = 'inventory.iwtAction.lock.mutex.v1'
export const IWT_CROSS_TAB_CHANNEL = 'inventory.iwtAction.crosstab.v1'

export const IWT_WEB_LOCKS_UNAVAILABLE_MESSAGE =
    'Koordinasi antartab (Web Locks API) tidak tersedia pada browser atau origin ini. Untuk mencegah aksi transfer antargudang ganda, buka aplikasi melalui HTTPS (atau localhost/127.0.0.1) pada browser modern lalu ulangi.'

export function getIwtStatusMeta(status) {
    return IWT_STATUS_META[status] || { label: status || '-', variant: 'slate' }
}

export function getIwrStatusMeta(status) {
    return IWR_STATUS_META[status] || { label: status || '-', variant: 'slate' }
}

export function isEligibleTransferLocation(location) {
    if (!location || typeof location !== 'object') return false
    if (location.is_active === false) return false
    return ALLOWED_TRANSFER_LOCATION_TYPES.includes(String(location.type || ''))
}

export function parsePositiveSafeId(value) {
    if (typeof value === 'number') {
        return Number.isSafeInteger(value) && value > 0 ? value : null
    }
    if (typeof value === 'string') {
        const trimmed = value.trim()
        if (!/^[1-9]\d*$/.test(trimmed)) return null
        const parsed = Number(trimmed)
        return Number.isSafeInteger(parsed) && parsed > 0 && String(parsed) === trimmed ? parsed : null
    }
    return null
}

export function normalizeUuidV4(value) {
    const clean = typeof value === 'string' ? value.trim().toLowerCase() : ''
    return UUID_V4_REGEX.test(clean) ? clean : null
}

export function parseScaledDecimal(value) {
    const raw = String(value ?? '').trim()
    if (!POSITIVE_DECIMAL_REGEX.test(raw)) return null
    const [whole, frac = ''] = raw.split('.')
    return BigInt(whole) * SCALE + BigInt(frac.padEnd(4, '0'))
}

export function formatScaledDecimal(scaled) {
    if (typeof scaled !== 'bigint' || scaled < 0n) return '0'
    const whole = scaled / SCALE
    const frac = (scaled % SCALE).toString().padStart(4, '0').replace(/0+$/, '')
    return frac ? `${whole}.${frac}` : String(whole)
}

export function isUnknownIwtOutcome(parsedError) {
    return Boolean(
        parsedError?.isNetworkError
        || (typeof parsedError?.status === 'number' && parsedError.status >= 500)
    )
}

export function validateDraftForm(form, { sourceLocations = [], destinationLocations = [], trackedItemsById = new Map() } = {}) {
    const errors = {}
    const lineErrors = {}

    const sourceWarehouseId = parsePositiveSafeId(form?.source_warehouse_id)
    const destinationWarehouseId = parsePositiveSafeId(form?.destination_warehouse_id)
    const sourceLocationId = parsePositiveSafeId(form?.source_location_id)
    const destinationLocationId = parsePositiveSafeId(form?.destination_location_id)

    if (!sourceWarehouseId) {
        errors.source_warehouse_id = 'Gudang asal wajib dipilih.'
    }
    if (!destinationWarehouseId) {
        errors.destination_warehouse_id = 'Gudang tujuan wajib dipilih.'
    }
    if (sourceWarehouseId && destinationWarehouseId && sourceWarehouseId === destinationWarehouseId) {
        errors.destination_warehouse_id = 'Gudang tujuan harus berbeda dari gudang asal. Gunakan Transfer Stok internal untuk satu gudang.'
    }

    if (!sourceLocationId) {
        errors.source_location_id = 'Lokasi asal wajib dipilih.'
    } else if (sourceLocations.length > 0) {
        const loc = sourceLocations.find((l) => Number(l.id) === sourceLocationId)
        if (loc && !isEligibleTransferLocation(loc)) {
            errors.source_location_id = 'Lokasi asal harus aktif dan bertipe Bahan Baku atau Barang Jadi.'
        }
    }

    if (!destinationLocationId) {
        errors.destination_location_id = 'Lokasi tujuan wajib dipilih.'
    } else if (sourceLocationId && destinationLocationId === sourceLocationId) {
        errors.destination_location_id = 'Lokasi tujuan harus berbeda dari lokasi asal.'
    } else if (destinationLocations.length > 0) {
        const loc = destinationLocations.find((l) => Number(l.id) === destinationLocationId)
        if (loc && !isEligibleTransferLocation(loc)) {
            errors.destination_location_id = 'Lokasi tujuan harus aktif dan bertipe Bahan Baku atau Barang Jadi.'
        }
    }

    const noteRaw = typeof form?.note === 'string' ? form.note.trim() : ''
    if (noteRaw.length > 2000) {
        errors.note = 'Catatan maksimal 2000 karakter.'
    }

    const rawLines = Array.isArray(form?.lines) ? form.lines : []
    if (rawLines.length === 0) {
        errors.lines = 'Minimal satu baris barang wajib ditambahkan.'
    }

    const normalizedLines = []
    const seenItems = new Set()

    rawLines.forEach((line, index) => {
        const itemId = parsePositiveSafeId(line?.item_id)
        const rowErr = {}

        if (!itemId) {
            rowErr.item_id = 'Barang wajib dipilih.'
        } else if (seenItems.has(itemId)) {
            rowErr.item_id = 'Barang tidak boleh berulang dalam satu dokumen transfer.'
        } else {
            seenItems.add(itemId)
        }

        const tracked = itemId ? trackedItemsById.get(itemId) : null
        const allowsFraction = tracked && typeof tracked.allows_fraction === 'boolean'
            ? tracked.allows_fraction
            : true

        const qtyResult = normalizeQuantityInput(String(line?.quantity ?? ''), { allowsFraction })
        if (!qtyResult.valid) {
            rowErr.quantity = qtyResult.error
        }

        if (Object.keys(rowErr).length > 0) {
            lineErrors[index] = rowErr
        } else {
            normalizedLines.push({
                item_id: itemId,
                quantity: qtyResult.value,
            })
        }
    })

    const valid = Object.keys(errors).length === 0 && Object.keys(lineErrors).length === 0 && normalizedLines.length > 0

    return {
        valid,
        errors,
        lineErrors,
        normalizedPayload: valid
            ? {
                source_location_id: sourceLocationId,
                destination_location_id: destinationLocationId,
                note: noteRaw || null,
                lines: normalizedLines,
            }
            : null,
    }
}

export function validateReceiptForm(transferLines = [], rawQuantitiesByLineId = {}, { note = '', allowsFractionByItemId = new Map() } = {}) {
    const errors = {}
    const lineErrors = {}
    const lines = []

    const noteTrimmed = typeof note === 'string' ? note.trim() : ''
    if (noteTrimmed.length > 2000) {
        errors.note = 'Catatan penerimaan maksimal 2000 karakter.'
    }

    for (const line of Array.isArray(transferLines) ? transferLines : []) {
        const lineId = parsePositiveSafeId(line?.id)
        if (!lineId) continue

        const raw = String(rawQuantitiesByLineId[lineId] ?? '').trim()
        if (raw === '') {
            // Baris tanpa barang tiba boleh dilewati
            continue
        }

        const remainingScaled = parseScaledDecimal(line?.remaining_quantity) ?? 0n
        if (remainingScaled <= 0n) {
            lineErrors[lineId] = 'Baris ini tidak memiliki sisa pengiriman yang dapat diterima.'
            continue
        }

        const itemId = parsePositiveSafeId(line?.item_id)
        const trackedAllows = itemId && allowsFractionByItemId instanceof Map && allowsFractionByItemId.has(itemId)
            ? Boolean(allowsFractionByItemId.get(itemId))
            : (typeof line?.allows_fraction === 'boolean' ? line.allows_fraction : true)

        const qtyResult = normalizeQuantityInput(raw, { allowsFraction: trackedAllows })
        if (!qtyResult.valid) {
            lineErrors[lineId] = qtyResult.error
            continue
        }

        const requestedScaled = parseScaledDecimal(qtyResult.scaled)
        if (requestedScaled === null || requestedScaled > remainingScaled) {
            lineErrors[lineId] = `Kuantitas diterima melebihi sisa pengiriman (${formatScaledDecimal(remainingScaled)}).`
            continue
        }

        lines.push({
            transfer_line_id: lineId,
            quantity: qtyResult.value,
        })
    }

    if (Object.keys(lineErrors).length === 0 && lines.length === 0) {
        errors.lines = 'Masukkan kuantitas diterima positif pada minimal satu baris barang.'
    }

    const valid = Object.keys(errors).length === 0 && Object.keys(lineErrors).length === 0 && lines.length > 0

    return {
        valid,
        errors,
        lineErrors,
        lines,
        note: noteTrimmed || null,
    }
}

export function validateReversalForm({ reason = '', confirmPhysicalState = false } = {}) {
    const errors = {}
    const trimmed = typeof reason === 'string' ? reason.trim() : ''
    if (!trimmed) {
        errors.reason = 'Alasan pembalikan wajib diisi.'
    } else if (trimmed.length > 255) {
        errors.reason = 'Alasan pembalikan maksimal 255 karakter.'
    }

    if (confirmPhysicalState !== true) {
        errors.confirm_physical_state = 'Konfirmasi kondisi fisik wajib dicentang sebelum membalikkan transaksi.'
    }

    return {
        valid: Object.keys(errors).length === 0,
        errors,
        reason: trimmed,
        confirm_physical_state: confirmPhysicalState === true,
    }
}

function canonicalizeDraftContent(source) {
    if (!source || typeof source !== 'object') return null
    const srcLoc = parsePositiveSafeId(source.source_location_id)
    const destLoc = parsePositiveSafeId(source.destination_location_id)
    if (!srcLoc || !destLoc) return null

    const note = typeof source.note === 'string' && source.note.trim() !== ''
        ? source.note.trim()
        : null

    const rawLines = Array.isArray(source.lines) ? source.lines : []
    const lines = []
    for (const line of rawLines) {
        const itemId = parsePositiveSafeId(line?.item_id)
        const scaled = parseScaledDecimal(line?.planned_quantity ?? line?.quantity)
        if (!itemId || scaled === null || scaled <= 0n) return null
        lines.push({ item_id: itemId, quantity_scaled: scaled.toString() })
    }
    lines.sort((a, b) => a.item_id - b.item_id)

    return {
        source_location_id: srcLoc,
        destination_location_id: destLoc,
        note,
        lines,
    }
}

export function isDraftContentEqual(a, b) {
    const ca = canonicalizeDraftContent(a)
    const cb = canonicalizeDraftContent(b)
    if (!ca || !cb) return false
    if (
        ca.source_location_id !== cb.source_location_id
        || ca.destination_location_id !== cb.destination_location_id
        || ca.note !== cb.note
        || ca.lines.length !== cb.lines.length
    ) {
        return false
    }
    for (let i = 0; i < ca.lines.length; i++) {
        if (
            ca.lines[i].item_id !== cb.lines[i].item_id
            || ca.lines[i].quantity_scaled !== cb.lines[i].quantity_scaled
        ) {
            return false
        }
    }
    return true
}

/**
 * Evaluates a read-only GET result after a PATCH edit response was lost.
 * Never auto-patches or mutates expected_version.
 *
 * @returns {{ outcome: 'applied'|'not_applied'|'conflict', message: string, serverVersion: number|null, serverStatus: string|null }}
 */
export function evaluateLostPatchReconciliation(fetchedTransfer, { expectedVersion, intendedPayload } = {}) {
    if (!fetchedTransfer || typeof fetchedTransfer !== 'object') {
        return {
            outcome: 'not_applied',
            message: 'Data dokumen terbaru dari server tidak lengkap. Isian Anda dipertahankan.',
            serverVersion: null,
            serverStatus: null,
        }
    }

    const expectedVer = parsePositiveSafeId(expectedVersion)
    const serverVer = parsePositiveSafeId(fetchedTransfer.version)
    const serverStatus = String(fetchedTransfer.status || '')

    if (serverStatus !== 'draft') {
        return {
            outcome: 'conflict',
            message: `Dokumen tidak lagi berstatus Draft (status saat ini: ${getIwtStatusMeta(serverStatus).label}, versi v${serverVer ?? '?'}). Muat ulang detail terbaru sebelum melanjutkan.`,
            serverVersion: serverVer,
            serverStatus,
        }
    }

    const contentMatches = isDraftContentEqual(fetchedTransfer, intendedPayload)

    if (expectedVer !== null && serverVer !== null && serverVer > expectedVer) {
        if (contentMatches) {
            return {
                outcome: 'applied',
                message: `Perubahan draft sudah tersimpan di server (versi v${serverVer}).`,
                serverVersion: serverVer,
                serverStatus,
            }
        }
        return {
            outcome: 'conflict',
            message: `Dokumen telah diubah pengguna lain ke versi v${serverVer} dengan isi berbeda. Muat ulang detail terbaru sebelum mengedit ulang.`,
            serverVersion: serverVer,
            serverStatus,
        }
    }

    return {
        outcome: 'not_applied',
        message: `Perubahan Anda belum tersimpan di server (dokumen masih pada versi v${serverVer ?? expectedVer ?? '?'}). Isian Anda dipertahankan; klik "Simpan Perubahan Draft" untuk mengirim ulang.`,
        serverVersion: serverVer,
        serverStatus,
    }
}

// ============================================================================
// Cross-Tab Web Locks, Snapshot & Confirmed Marker Engine (IWT)
// ============================================================================

function resolveStorage(storage) {
    if (storage !== undefined) return storage
    try {
        return globalThis?.localStorage ?? null
    } catch {
        return null
    }
}

function resolveLocks(locks) {
    if (locks !== undefined) return locks
    try {
        return globalThis?.navigator?.locks ?? null
    } catch {
        return null
    }
}

export function isIwtWebLocksSupported(locks) {
    const webLocks = resolveLocks(locks)
    return Boolean(webLocks && typeof webLocks.request === 'function')
}

export function getIwtActionStorageKey({ kind, userId, companyId, targetId = 0 }) {
    const cleanKind = String(kind ?? '').trim()
    const uid = parsePositiveSafeId(userId)
    const cid = parsePositiveSafeId(companyId)
    const tid = Number(targetId)
    const validTarget = cleanKind === IWT_ACTION_KINDS.createDraft
        ? tid === 0
        : (Number.isSafeInteger(tid) && tid > 0)
    if (!cleanKind || !uid || !cid || !validTarget) return null
    return `${IWT_SNAPSHOT_PREFIX}:${cleanKind}:u${uid}:c${cid}:t${tid}`
}

export function getIwtConfirmedMarkerKey(context) {
    const snapKey = getIwtActionStorageKey(context)
    if (!snapKey) return null
    return snapKey.replace(IWT_SNAPSHOT_PREFIX, IWT_CONFIRMED_MARKER_PREFIX)
}

export function getIwtActionLockName(context) {
    const snapKey = getIwtActionStorageKey(context)
    if (!snapKey) return null
    return snapKey.replace(IWT_SNAPSHOT_PREFIX, IWT_LOCK_PREFIX)
}

export function isMatchingIwtCrossTabMessage(context, msg) {
    if (!context || !msg || typeof msg !== 'object') return false
    const key = getIwtActionStorageKey(context)
    if (!key) return false
    const msgKey = getIwtActionStorageKey({
        kind: msg.kind,
        userId: msg.userId,
        companyId: msg.companyId,
        targetId: msg.targetId ?? 0,
    })
    return Boolean(msgKey && msgKey === key)
}

export function isMatchingIwtStorageEventKey(context, eventKey) {
    if (!context || typeof eventKey !== 'string' || !eventKey) return false
    const snapKey = getIwtActionStorageKey(context)
    const markerKey = getIwtConfirmedMarkerKey(context)
    return Boolean((snapKey && eventKey === snapKey) || (markerKey && eventKey === markerKey))
}

const sessionProvenConfirmations = new Map()

function getProvenConfirmationKey(context, clientRequestId) {
    const storageKey = getIwtActionStorageKey(context)
    const uuid = normalizeUuidV4(clientRequestId)
    if (!storageKey || !uuid) return null
    return `${storageKey}:${uuid}`
}

export function rememberIwtProvenConfirmation(context, { evidence, data = null, broadcastSent = undefined } = {}, provenStore = sessionProvenConfirmations) {
    const key = getProvenConfirmationKey(context, evidence?.clientRequestId)
    if (!key || !evidence) return false
    const existing = provenStore.get(key) || null
    provenStore.set(key, {
        evidence: { ...evidence, clientRequestId: normalizeUuidV4(evidence.clientRequestId) },
        data: data ?? existing?.data ?? null,
        broadcastSent: typeof broadcastSent === 'boolean'
            ? (broadcastSent || Boolean(existing?.broadcastSent))
            : Boolean(existing?.broadcastSent),
    })
    return true
}

export function getIwtProvenConfirmation(context, clientRequestId, provenStore = sessionProvenConfirmations) {
    const key = getProvenConfirmationKey(context, clientRequestId)
    if (!key) return null
    return provenStore.get(key) || null
}

export function forgetIwtProvenConfirmation(context, clientRequestId, provenStore = sessionProvenConfirmations) {
    const key = getProvenConfirmationKey(context, clientRequestId)
    if (!key) return false
    return provenStore.delete(key)
}

export function clearIwtProvenConfirmations(provenStore = sessionProvenConfirmations) {
    provenStore.clear()
}

export function broadcastIwtCrossTabEvent(message, channelFactory) {
    try {
        if (typeof channelFactory === 'function') {
            const ch = channelFactory(IWT_CROSS_TAB_CHANNEL)
            ch?.postMessage?.(message)
            ch?.close?.()
            return true
        }
        if (typeof globalThis?.BroadcastChannel === 'function') {
            const ch = new globalThis.BroadcastChannel(IWT_CROSS_TAB_CHANNEL)
            ch.postMessage(message)
            ch.close()
            return true
        }
    } catch {
        // Fallback: storage event fires automatically across tabs on localStorage write
    }
    return false
}

function isValidSnapshotPayload(kind, payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
    const uuid = normalizeUuidV4(payload.client_request_id)
    if (!uuid) return false

    if (kind === IWT_ACTION_KINDS.createDraft) {
        return parsePositiveSafeId(payload.source_location_id) !== null
            && parsePositiveSafeId(payload.destination_location_id) !== null
            && Array.isArray(payload.lines) && payload.lines.length > 0
            && payload.lines.every((l) =>
                parsePositiveSafeId(l?.item_id) !== null && parseScaledDecimal(l?.quantity) !== null
            )
    }

    if (kind === IWT_ACTION_KINDS.dispatch) {
        return parsePositiveSafeId(payload.expected_version) !== null
    }

    if (kind === IWT_ACTION_KINDS.receive) {
        return parsePositiveSafeId(payload.expected_version) !== null
            && Array.isArray(payload.lines) && payload.lines.length > 0
            && payload.lines.every((l) =>
                parsePositiveSafeId(l?.transfer_line_id) !== null && parseScaledDecimal(l?.quantity) !== null
            )
    }

    if (kind === IWT_ACTION_KINDS.reverseReceipt || kind === IWT_ACTION_KINDS.reverseDispatch) {
        return parsePositiveSafeId(payload.expected_version) !== null
            && typeof payload.reason === 'string' && payload.reason.trim().length > 0
            && payload.confirm_physical_state === true
    }

    return false
}

export function inspectIwtPendingSnapshot(context, storage) {
    const key = getIwtActionStorageKey(context)
    if (!key) {
        return { status: 'invalid_context', snapshot: null, error: 'Konteks pengguna, perusahaan, atau target transfer tidak valid.' }
    }

    const store = resolveStorage(storage)
    if (!store || typeof store.getItem !== 'function') {
        return { status: 'read_error', snapshot: null, error: 'Penyimpanan lokal browser (localStorage) tidak tersedia untuk membaca snapshot pemulihan.' }
    }

    let raw
    try {
        raw = store.getItem(key)
    } catch (err) {
        return { status: 'read_error', snapshot: null, error: err?.message || 'Gagal membaca snapshot pemulihan dari browser.' }
    }

    if (raw === null || raw === undefined || raw === '') {
        return { status: 'empty', snapshot: null, error: '' }
    }

    let parsed
    try {
        parsed = JSON.parse(raw)
    } catch {
        return { status: 'corrupt', snapshot: null, error: 'Snapshot pemulihan rusak (JSON tidak valid).' }
    }

    if (
        !parsed
        || typeof parsed !== 'object'
        || parsed.kind !== context.kind
        || Number(parsed.userId) !== Number(context.userId)
        || Number(parsed.companyId) !== Number(context.companyId)
        || Number(parsed.targetId) !== Number(context.targetId ?? 0)
        || !isValidSnapshotPayload(context.kind, parsed.payload)
    ) {
        return { status: 'corrupt', snapshot: null, error: 'Struktur snapshot pemulihan tidak valid.' }
    }

    return { status: 'valid', snapshot: parsed, error: '' }
}

export function saveIwtPendingSnapshot(context, payload, { transferId = null, meta = null } = {}, storage) {
    const key = getIwtActionStorageKey(context)
    if (!key) {
        return { ok: false, snapshot: null, error: 'Konteks pengguna, perusahaan, atau target transfer tidak valid.' }
    }

    const store = resolveStorage(storage)
    if (!store || typeof store.setItem !== 'function' || typeof store.getItem !== 'function') {
        return { ok: false, snapshot: null, error: 'Penyimpanan lokal browser (localStorage) tidak tersedia untuk menyimpan snapshot pemulihan.' }
    }

    const normalizedPayload = JSON.parse(JSON.stringify(payload))
    if (typeof normalizedPayload?.client_request_id === 'string') {
        normalizedPayload.client_request_id = normalizedPayload.client_request_id.trim().toLowerCase()
    }

    if (!isValidSnapshotPayload(context.kind, normalizedPayload)) {
        return { ok: false, snapshot: null, error: 'Payload snapshot transfer antargudang tidak valid.' }
    }

    const snapshot = {
        kind: context.kind,
        userId: Number(context.userId),
        companyId: Number(context.companyId),
        targetId: Number(context.targetId ?? 0),
        transferId: parsePositiveSafeId(transferId) ?? (context.kind !== IWT_ACTION_KINDS.createDraft && context.kind !== IWT_ACTION_KINDS.reverseReceipt ? Number(context.targetId) : null),
        savedAt: new Date().toISOString(),
        payload: normalizedPayload,
        ...(meta && typeof meta === 'object' ? { meta: JSON.parse(JSON.stringify(meta)) } : {}),
    }

    try {
        const serialized = JSON.stringify(snapshot)
        store.setItem(key, serialized)
        const readBack = store.getItem(key)
        if (readBack !== serialized) {
            return { ok: false, snapshot: null, error: 'Snapshot pemulihan gagal diverifikasi kembali di localStorage.' }
        }
        return { ok: true, snapshot, error: '' }
    } catch (err) {
        return { ok: false, snapshot: null, error: err?.message || 'Gagal menyimpan snapshot pemulihan ke localStorage.' }
    }
}

export function clearIwtPendingSnapshot(context, { expectedClientRequestId = null } = {}, storage) {
    const key = getIwtActionStorageKey(context)
    if (!key) {
        return { ok: false, cleared: false, reason: 'invalid_context', error: 'Konteks snapshot tidak valid.' }
    }
    const store = resolveStorage(storage)
    if (!store || typeof store.removeItem !== 'function' || typeof store.getItem !== 'function') {
        return { ok: false, cleared: false, reason: 'storage_unavailable', error: 'localStorage tidak tersedia untuk menghapus snapshot pemulihan.' }
    }

    const inspected = inspectIwtPendingSnapshot(context, store)
    if (inspected.status === 'empty') {
        return { ok: true, cleared: true, reason: 'already_empty', error: '' }
    }
    if (inspected.status === 'read_error' || inspected.status === 'corrupt' || inspected.status === 'invalid_context') {
        return {
            ok: false,
            cleared: false,
            reason: inspected.status,
            error: inspected.error || 'Snapshot tidak dapat dibaca atau korup sehingga dilindungi dari penghapusan otomatis.',
        }
    }

    if (expectedClientRequestId !== null && expectedClientRequestId !== undefined) {
        const expectedUuid = normalizeUuidV4(expectedClientRequestId)
        if (!expectedUuid) {
            return { ok: false, cleared: false, reason: 'invalid_uuid', error: 'UUID target penghapusan tidak valid.' }
        }
        if (inspected.snapshot.payload.client_request_id !== expectedUuid) {
            return {
                ok: false,
                cleared: false,
                reason: 'uuid_mismatch',
                error: 'Snapshot aktif memiliki UUID berbeda sehingga tidak dihapus.',
            }
        }
    }

    try {
        store.removeItem(key)
    } catch (err) {
        return {
            ok: false,
            cleared: false,
            reason: 'remove_error',
            error: err?.message || 'Gagal menghapus snapshot pemulihan dari localStorage.',
        }
    }

    let remainingRaw
    try {
        remainingRaw = store.getItem(key)
    } catch (err) {
        return {
            ok: false,
            cleared: false,
            reason: 'verify_read_error',
            error: err?.message || 'Gagal memverifikasi penghapusan snapshot dari localStorage.',
        }
    }

    if (remainingRaw !== null && remainingRaw !== undefined && remainingRaw !== '') {
        return {
            ok: false,
            cleared: false,
            reason: 'remove_not_effective',
            error: 'Snapshot pemulihan masih tersisa di localStorage setelah penghapusan.',
        }
    }

    return { ok: true, cleared: true, reason: 'removed', error: '' }
}

export function listPendingIwtSnapshotsForTransfer({ userId, companyId, transferId }, storage) {
    const uid = parsePositiveSafeId(userId)
    const cid = parsePositiveSafeId(companyId)
    const tid = parsePositiveSafeId(transferId)
    if (!uid || !cid || !tid) return []

    const store = resolveStorage(storage)
    if (!store || typeof store.length !== 'number' || typeof store.key !== 'function' || typeof store.getItem !== 'function') {
        // Fallback: inspect direct transfer-scoped keys if custom storage mock lacks key()/length
        const directKinds = [IWT_ACTION_KINDS.dispatch, IWT_ACTION_KINDS.receive, IWT_ACTION_KINDS.reverseDispatch]
        const found = []
        for (const kind of directKinds) {
            const res = inspectIwtPendingSnapshot({ kind, userId: uid, companyId: cid, targetId: tid }, store)
            if (res.status === 'valid') found.push(res.snapshot)
        }
        return found
    }

    const found = []
    const scopeSegment = `:u${uid}:c${cid}:`
    for (let i = 0; i < store.length; i++) {
        const key = store.key(i)
        if (!key || !key.startsWith(`${IWT_SNAPSHOT_PREFIX}:`) || !key.includes(scopeSegment)) continue
        try {
            const parsed = JSON.parse(store.getItem(key) || '')
            if (!parsed || typeof parsed !== 'object') continue
            const matchesTransfer = Number(parsed.transferId) === tid
                || (parsed.kind !== IWT_ACTION_KINDS.createDraft && parsed.kind !== IWT_ACTION_KINDS.reverseReceipt && Number(parsed.targetId) === tid)
            if (matchesTransfer && isValidSnapshotPayload(parsed.kind, parsed.payload)) {
                found.push(parsed)
            }
        } catch {
            // ignore unrelated/corrupt entries here
        }
    }
    return found
}

export function inspectIwtConfirmedMarker(context, storage) {
    const key = getIwtConfirmedMarkerKey(context)
    if (!key) {
        return { status: 'invalid_context', marker: null, data: null, error: 'Konteks penanda konfirmasi tidak valid.' }
    }
    const store = resolveStorage(storage)
    if (!store || typeof store.getItem !== 'function') {
        return { status: 'read_error', marker: null, data: null, error: 'localStorage tidak tersedia untuk membaca penanda konfirmasi.' }
    }

    try {
        const raw = store.getItem(key)
        if (raw === null || raw === undefined || raw === '') {
            return { status: 'empty', marker: null, data: null, error: '' }
        }
        const parsed = JSON.parse(raw)
        const latest = normalizeUuidV4(parsed?.latestClientRequestId)
        if (
            !parsed
            || parsed.version !== 1
            || !latest
            || !parsed.confirmedByUuid
            || typeof parsed.confirmedByUuid !== 'object'
            || !parsed.confirmedByUuid[latest]
        ) {
            return { status: 'corrupt', marker: null, data: null, error: 'Penanda konfirmasi antartab rusak.' }
        }
        return { status: 'valid', marker: raw, data: parsed, error: '' }
    } catch (err) {
        return { status: 'read_error', marker: null, data: null, error: err?.message || 'Gagal membaca penanda konfirmasi.' }
    }
}

export function findUnfinalizedIwtConfirmedEntry(context, storage) {
    const markerInfo = inspectIwtConfirmedMarker(context, storage)
    if (markerInfo.status !== 'valid' || !markerInfo.data?.confirmedByUuid) {
        return null
    }
    const byUuid = markerInfo.data.confirmedByUuid
    const latestUuid = normalizeUuidV4(markerInfo.data.latestClientRequestId)
    const isEntryUnfinalized = (entry) => Boolean(
        entry && (entry.cleanupVerified === false || entry.confirmedEventSent === false)
    )

    const buildResult = (uuid, entry) => ({
        marker: markerInfo.marker,
        entry,
        evidence: {
            clientRequestId: uuid,
            documentId: entry.documentId ?? null,
            documentNumber: entry.documentNumber ?? null,
            status: entry.status ?? null,
            transferId: parsePositiveSafeId(entry.transferId)
                ?? (context.kind !== IWT_ACTION_KINDS.createDraft && context.kind !== IWT_ACTION_KINDS.reverseReceipt
                    ? parsePositiveSafeId(context.targetId)
                    : (entry.documentId ?? null)),
        },
    })

    if (latestUuid && isEntryUnfinalized(byUuid[latestUuid])) {
        return buildResult(latestUuid, byUuid[latestUuid])
    }
    for (const [uuid, entry] of Object.entries(byUuid)) {
        const cleanUuid = normalizeUuidV4(uuid)
        if (cleanUuid && isEntryUnfinalized(entry)) {
            return buildResult(cleanUuid, entry)
        }
    }
    return null
}

export function listUnfinalizedIwtEntriesForTransfer({ userId, companyId, transferId }, storage) {
    const uid = parsePositiveSafeId(userId)
    const cid = parsePositiveSafeId(companyId)
    const tid = parsePositiveSafeId(transferId)
    if (!uid || !cid || !tid) return []

    const store = resolveStorage(storage)
    const found = []
    if (!store || typeof store.length !== 'number' || typeof store.key !== 'function' || typeof store.getItem !== 'function') {
        const directKinds = [IWT_ACTION_KINDS.dispatch, IWT_ACTION_KINDS.receive, IWT_ACTION_KINDS.reverseDispatch]
        for (const kind of directKinds) {
            const unfin = findUnfinalizedIwtConfirmedEntry({ kind, userId: uid, companyId: cid, targetId: tid }, store)
            if (unfin) found.push({ kind, targetId: tid, transferId: tid, ...unfin })
        }
        return found
    }

    const scopeSegment = `:u${uid}:c${cid}:`
    const prefix = `${IWT_CONFIRMED_MARKER_PREFIX}:`
    for (let i = 0; i < store.length; i++) {
        const key = store.key(i)
        if (!key || !key.startsWith(prefix) || !key.includes(scopeSegment)) continue
        const parts = key.slice(prefix.length).split(':')
        if (parts.length !== 4) continue
        const kind = parts[0]
        const targetId = parsePositiveSafeId(parts[3]?.slice(1))
        if (!kind || kind === IWT_ACTION_KINDS.createDraft || !targetId) continue
        const unfin = findUnfinalizedIwtConfirmedEntry({ kind, userId: uid, companyId: cid, targetId }, store)
        if (!unfin) continue
        const matchesTransfer = Number(unfin.evidence?.transferId) === tid
            || (kind !== IWT_ACTION_KINDS.reverseReceipt && targetId === tid)
        if (matchesTransfer) {
            found.push({ kind, targetId, transferId: tid, ...unfin })
        }
    }
    return found
}

export function writeAndVerifyIwtConfirmedMarker(
    context,
    { clientRequestId, documentId = null, documentNumber = null, transferId = null, status = null, cleanupVerified = true, confirmedEventSent = true } = {},
    storage
) {
    const key = getIwtConfirmedMarkerKey(context)
    const uuid = normalizeUuidV4(clientRequestId)
    if (!key || !uuid) {
        return { ok: false, marker: null, error: 'Parameter penanda konfirmasi tidak valid.' }
    }
    const store = resolveStorage(storage)
    if (!store || typeof store.setItem !== 'function' || typeof store.getItem !== 'function') {
        return { ok: false, marker: null, error: 'localStorage tidak tersedia untuk menulis penanda konfirmasi.' }
    }

    const existing = inspectIwtConfirmedMarker(context, store)
    if (existing.status !== 'valid' && existing.status !== 'empty') {
        return { ok: false, marker: null, error: existing.error }
    }

    const mergedByUuid = { ...(existing.data?.confirmedByUuid || {}) }
    const existingEntry = mergedByUuid[uuid] || null
    const alreadyRecorded = Boolean(existingEntry)
    mergedByUuid[uuid] = {
        documentId: parsePositiveSafeId(documentId) ?? existingEntry?.documentId ?? null,
        documentNumber: typeof documentNumber === 'string' ? documentNumber : (existingEntry?.documentNumber ?? null),
        transferId: parsePositiveSafeId(transferId) ?? existingEntry?.transferId ?? null,
        status: typeof status === 'string' ? status : (existingEntry?.status ?? null),
        confirmedAt: alreadyRecorded && existingEntry?.confirmedAt
            ? existingEntry.confirmedAt
            : new Date().toISOString(),
        cleanupVerified: Boolean(cleanupVerified),
        confirmedEventSent: Boolean(confirmedEventSent),
    }

    const next = {
        version: 1,
        latestClientRequestId: alreadyRecorded && existing.data?.latestClientRequestId
            ? existing.data.latestClientRequestId
            : uuid,
        confirmedByUuid: mergedByUuid,
    }

    try {
        const serialized = JSON.stringify(next)
        store.setItem(key, serialized)
        const readBack = store.getItem(key)
        if (readBack !== serialized) {
            return { ok: false, marker: null, error: 'Penanda konfirmasi gagal diverifikasi di localStorage.' }
        }
        return { ok: true, marker: serialized, error: '' }
    } catch (err) {
        return { ok: false, marker: null, error: err?.message || 'Gagal menyimpan penanda konfirmasi.' }
    }
}

function runFinalizeUnlocked(context, evidence, { storage, channelFactory, provenStore = sessionProvenConfirmations } = {}) {
    const store = resolveStorage(storage)
    const uuid = normalizeUuidV4(evidence?.clientRequestId)
    if (!uuid) {
        return { ok: false, status: 'marker_error', marker: null, evidence, error: 'Parameter penanda konfirmasi tidak valid.' }
    }

    const existingMarker = inspectIwtConfirmedMarker(context, store)
    if (existingMarker.status !== 'valid' && existingMarker.status !== 'empty') {
        return { ok: false, status: 'marker_error', marker: null, evidence, error: existingMarker.error }
    }

    const existingSnap = inspectIwtPendingSnapshot(context, store)
    if (existingSnap.status === 'read_error' || existingSnap.status === 'corrupt' || existingSnap.status === 'invalid_context') {
        return {
            ok: false,
            status: 'cleanup_failed',
            marker: existingMarker.marker,
            evidence,
            clearReason: existingSnap.status,
            error: existingSnap.error || 'Snapshot tidak dapat dibaca atau korup sehingga dilindungi dari penghapusan otomatis.',
        }
    }

    const storedEntry = existingMarker.status === 'valid'
        ? (existingMarker.data?.confirmedByUuid?.[uuid] || null)
        : null
    const alreadyInMarker = Boolean(storedEntry)
    // Backward compatibility: legacy markers without cleanupVerified or confirmedEventSent are treated as finalized.
    const isCleanupAlreadyVerified = alreadyInMarker && storedEntry.cleanupVerified !== false
    const isEventAlreadySent = alreadyInMarker && storedEntry.confirmedEventSent !== false
    const hasMatchingPendingSnapshot = existingSnap.status === 'valid'
        && existingSnap.snapshot.payload.client_request_id === uuid
    const hasDifferentPendingSnapshot = existingSnap.status === 'valid'
        && existingSnap.snapshot.payload.client_request_id !== uuid

    const normalizedEvidence = {
        clientRequestId: uuid,
        documentId: parsePositiveSafeId(evidence.documentId) ?? storedEntry?.documentId ?? null,
        documentNumber: (typeof evidence.documentNumber === 'string' ? evidence.documentNumber : null) ?? storedEntry?.documentNumber ?? null,
        status: (typeof evidence.status === 'string' ? evidence.status : null) ?? storedEntry?.status ?? null,
        transferId: parsePositiveSafeId(evidence.transferId)
            ?? (context.kind !== IWT_ACTION_KINDS.createDraft && context.kind !== IWT_ACTION_KINDS.reverseReceipt
                ? parsePositiveSafeId(context.targetId)
                : (parsePositiveSafeId(evidence.documentId) ?? storedEntry?.documentId ?? null)),
    }

    // Idempotent fast-path under Web Lock:
    // Only skip when cleanup AND confirmed event broadcast are BOTH already verified and no matching pending snapshot remains.
    if (alreadyInMarker && isCleanupAlreadyVerified && isEventAlreadySent && !hasMatchingPendingSnapshot) {
        forgetIwtProvenConfirmation(context, uuid, provenStore)
        return {
            ok: true,
            status: 'confirmed',
            alreadyFinalized: true,
            marker: existingMarker.marker,
            evidence: normalizedEvidence,
            error: '',
        }
    }

    // Step 1: Ensure marker records this UUID before attempting snapshot removal (cleanupVerified: false, confirmedEventSent: false).
    // If already recorded, do NOT move latestClientRequestId backward.
    let activeMarker = existingMarker.marker
    if (!alreadyInMarker) {
        const writeRes = writeAndVerifyIwtConfirmedMarker(
            context,
            { ...normalizedEvidence, cleanupVerified: false, confirmedEventSent: false },
            store
        )
        if (!writeRes.ok) {
            return { ok: false, status: 'marker_error', marker: null, evidence: normalizedEvidence, error: writeRes.error }
        }
        activeMarker = writeRes.marker
    }

    // Step 2: Verify snapshot deletion without ever touching another UUID's snapshot.
    if (hasMatchingPendingSnapshot || existingSnap.status === 'empty') {
        const clearRes = clearIwtPendingSnapshot(context, { expectedClientRequestId: uuid }, store)
        if (!clearRes.ok) {
            // NEVER broadcast 'confirmed' if snapshot deletion could not be verified!
            return {
                ok: false,
                status: 'cleanup_failed',
                marker: activeMarker,
                evidence: normalizedEvidence,
                clearReason: clearRes.reason,
                error: clearRes.error,
            }
        }
    } else if (hasDifferentPendingSnapshot && !alreadyInMarker) {
        // Unrelated snapshot occupies the slot for an unrecorded UUID: fail closed and protect it.
        return {
            ok: false,
            status: 'cleanup_failed',
            marker: activeMarker,
            evidence: normalizedEvidence,
            clearReason: 'uuid_mismatch',
            error: 'Snapshot aktif memiliki UUID berbeda sehingga tidak dihapus.',
        }
    }

    // Step 3: Write & verify cleanupVerified: true with confirmedEventSent: false BEFORE broadcasting!
    // Skip redundant write if cleanupVerified is already true in storage (recovery path after post-cleanup failure).
    if (!alreadyInMarker || !isCleanupAlreadyVerified) {
        const verifiedWrite = writeAndVerifyIwtConfirmedMarker(
            context,
            { ...normalizedEvidence, cleanupVerified: true, confirmedEventSent: false },
            store
        )
        if (!verifiedWrite.ok) {
            return {
                ok: false,
                status: 'marker_error',
                marker: activeMarker,
                evidence: normalizedEvidence,
                error: verifiedWrite.error,
            }
        }
        activeMarker = verifiedWrite.marker
    }

    // Step 4: Storage cleanup & cleanupVerified: true marker are now verified.
    // Separate delivery state in the same page session from storage recording so a failed post-broadcast
    // marker write does NOT cause a duplicate broadcast on in-session recovery.
    const existingProven = getIwtProvenConfirmation(context, uuid, provenStore)
    const alreadyBroadcastedInSession = Boolean(existingProven?.broadcastSent)
    let broadcastSent = alreadyBroadcastedInSession
    if (!broadcastSent) {
        broadcastSent = Boolean(broadcastIwtCrossTabEvent({
            type: 'confirmed',
            kind: context.kind,
            userId: Number(context.userId),
            companyId: Number(context.companyId),
            targetId: Number(context.targetId ?? 0),
            transferId: normalizedEvidence.transferId,
            clientRequestId: uuid,
            documentId: normalizedEvidence.documentId,
            documentNumber: normalizedEvidence.documentNumber,
        }, channelFactory))
    }

    // Step 5: Mark confirmedEventSent: true under the same Web Lock (preserves latestClientRequestId).
    // Preserve session evidence (including broadcastSent) until final marker verification succeeds!
    // Note: if broadcastIwtCrossTabEvent returned false (e.g., BroadcastChannel unsupported/threw),
    // the successful localStorage write below serves as the cross-tab storage event fallback.
    const finalWrite = writeAndVerifyIwtConfirmedMarker(
        context,
        { ...normalizedEvidence, cleanupVerified: true, confirmedEventSent: true },
        store
    )
    if (!finalWrite.ok) {
        rememberIwtProvenConfirmation(context, {
            evidence: normalizedEvidence,
            data: existingProven?.data ?? null,
            broadcastSent,
        }, provenStore)
        return {
            ok: false,
            status: 'marker_error',
            marker: activeMarker,
            evidence: normalizedEvidence,
            broadcastSent,
            error: finalWrite.error,
        }
    }

    forgetIwtProvenConfirmation(context, uuid, provenStore)

    return {
        ok: true,
        status: 'confirmed',
        marker: finalWrite.marker,
        evidence: normalizedEvidence,
        error: '',
    }
}

export async function finalizeConfirmedIwtSnapshot(context, evidence, { storage, locks, channelFactory, provenStore = sessionProvenConfirmations, lockHeld = false } = {}) {
    if (lockHeld) {
        return runFinalizeUnlocked(context, evidence, { storage, channelFactory, provenStore })
    }

    if (!isIwtWebLocksSupported(locks)) {
        return {
            ok: false,
            status: 'locks_unavailable',
            marker: null,
            evidence,
            error: IWT_WEB_LOCKS_UNAVAILABLE_MESSAGE,
        }
    }

    const lockName = getIwtActionLockName(context)
    if (!lockName) {
        return {
            ok: false,
            status: 'invalid_context',
            marker: null,
            evidence,
            error: 'Konteks aksi transfer antargudang tidak valid.',
        }
    }

    const webLocks = resolveLocks(locks)
    return await webLocks.request(lockName, { ifAvailable: true }, async (lock) => {
        if (!lock) {
            return {
                ok: false,
                status: 'locked_by_other_tab',
                marker: null,
                evidence,
                error: 'Finalisasi tindakan yang sama sedang diproses di tab lain. Tunggu sebentar lalu coba lagi.',
            }
        }
        return runFinalizeUnlocked(context, evidence, { storage, channelFactory, provenStore })
    })
}

/**
 * Validates that a backend resource response proves the exact UUID & context was committed.
 * Crucially, posting/reversal IDs hidden when can_view_ledger === false are NEVER required!
 */
export function matchIwtResourceConfirmation(kind, resource, { companyId, transferId = null, receiptId = null, clientRequestId }) {
    const uuid = normalizeUuidV4(clientRequestId)
    const cid = parsePositiveSafeId(companyId)
    if (!uuid || !cid || !resource || typeof resource !== 'object') return null

    if (Number(resource.company_id) !== cid) return null

    if (kind === IWT_ACTION_KINDS.createDraft) {
        const id = parsePositiveSafeId(resource.id)
        if (!id || normalizeUuidV4(resource.client_request_id) !== uuid) return null
        return {
            clientRequestId: uuid,
            documentId: id,
            documentNumber: resource.transfer_number || null,
            transferId: id,
            status: resource.status || 'draft',
        }
    }

    if (kind === IWT_ACTION_KINDS.dispatch) {
        const tid = parsePositiveSafeId(transferId)
        if (!tid || Number(resource.id) !== tid) return null
        if (normalizeUuidV4(resource.dispatch_client_request_id) !== uuid) return null
        if (resource.status === 'draft' || resource.status === 'cancelled') return null
        return {
            clientRequestId: uuid,
            documentId: tid,
            documentNumber: resource.transfer_number || null,
            transferId: tid,
            status: resource.status,
        }
    }

    if (kind === IWT_ACTION_KINDS.receive) {
        const tid = parsePositiveSafeId(transferId)
        const id = parsePositiveSafeId(resource.id)
        if (!tid || !id || Number(resource.transfer_id) !== tid) return null
        if (normalizeUuidV4(resource.client_request_id) !== uuid) return null
        return {
            clientRequestId: uuid,
            documentId: id,
            documentNumber: resource.receipt_number || null,
            transferId: tid,
            status: resource.status || 'posted',
        }
    }

    if (kind === IWT_ACTION_KINDS.reverseReceipt) {
        const tid = parsePositiveSafeId(transferId)
        const rid = parsePositiveSafeId(receiptId)
        if (!tid || !rid || Number(resource.id) !== rid || Number(resource.transfer_id) !== tid) return null
        if (resource.status !== 'reversed') return null
        if (normalizeUuidV4(resource.reversal_client_request_id) !== uuid) return null
        return {
            clientRequestId: uuid,
            documentId: rid,
            documentNumber: resource.receipt_number || null,
            transferId: tid,
            status: 'reversed',
        }
    }

    if (kind === IWT_ACTION_KINDS.reverseDispatch) {
        const tid = parsePositiveSafeId(transferId)
        if (!tid || Number(resource.id) !== tid) return null
        if (resource.status !== 'reversed') return null
        if (normalizeUuidV4(resource.reversal_client_request_id) !== uuid) return null
        return {
            clientRequestId: uuid,
            documentId: tid,
            documentNumber: resource.transfer_number || null,
            transferId: tid,
            status: 'reversed',
        }
    }

    return null
}

/**
 * Coordinates cross-tab Web Lock + pre-POST snapshot persistence + confirmed marker verification.
 */
export async function coordinateIwtActionSubmit({
    context,
    payload,
    transferId = null,
    meta = null,
    isRetry = false,
    loadedConfirmedMarker = undefined,
    submitFn,
    storage,
    locks,
    channelFactory,
    provenStore = sessionProvenConfirmations,
}) {
    if (!isIwtWebLocksSupported(locks)) {
        return { outcome: 'locks_unavailable', error: IWT_WEB_LOCKS_UNAVAILABLE_MESSAGE }
    }

    const lockName = getIwtActionLockName(context)
    if (!lockName) {
        return { outcome: 'invalid_context', error: 'Konteks aksi transfer antargudang tidak valid.' }
    }

    const webLocks = resolveLocks(locks)
    const store = resolveStorage(storage)

    return await webLocks.request(lockName, { ifAvailable: true }, async (lock) => {
        if (!lock) {
            return {
                outcome: 'locked_by_other_tab',
                error: 'Tindakan yang sama sedang diproses di tab lain. Tunggu hingga selesai lalu muat ulang data terbaru.',
            }
        }

        const markerCheck = inspectIwtConfirmedMarker(context, store)
        if (markerCheck.status !== 'valid' && markerCheck.status !== 'empty') {
            return { outcome: 'marker_error', error: markerCheck.error }
        }

        const targetUuid = normalizeUuidV4(payload?.client_request_id)
        const sessionProven = targetUuid ? getIwtProvenConfirmation(context, targetUuid, provenStore) : null
        if (targetUuid && (markerCheck.data?.confirmedByUuid?.[targetUuid] || sessionProven)) {
            const confirmedEntry = markerCheck.data?.confirmedByUuid?.[targetUuid] || null
            const evidence = sessionProven?.evidence || {
                clientRequestId: targetUuid,
                documentId: confirmedEntry?.documentId ?? null,
                documentNumber: confirmedEntry?.documentNumber ?? null,
                status: confirmedEntry?.status ?? null,
                transferId: parsePositiveSafeId(transferId) ?? confirmedEntry?.documentId ?? null,
            }
            const finalized = await finalizeConfirmedIwtSnapshot(context, evidence, {
                storage: store,
                channelFactory,
                provenStore,
                lockHeld: true,
            })
            if (!finalized.ok) {
                rememberIwtProvenConfirmation(context, { evidence, data: sessionProven?.data ?? null }, provenStore)
                return {
                    outcome: 'cleanup_pending',
                    snapshot: inspectIwtPendingSnapshot(context, store).snapshot,
                    data: sessionProven?.data ?? null,
                    evidence,
                    marker: finalized.marker,
                    error: `Tindakan dengan UUID ${targetUuid} sudah terkonfirmasi, namun pembersihan snapshot gagal diverifikasi (${finalized.error}). Coba selesaikan pembersihan setelah storage pulih (tanpa POST baru).`,
                }
            }
            return {
                outcome: 'already_confirmed_elsewhere',
                data: sessionProven?.data ?? null,
                evidence,
                marker: finalized.marker,
                error: 'Tindakan dengan UUID ini sudah terkonfirmasi sebelumnya. Memuat ulang data terbaru.',
            }
        }

        if (!isRetry) {
            const unfinalized = findUnfinalizedIwtConfirmedEntry(context, store)
            if (unfinalized) {
                const unfinalizedProven = getIwtProvenConfirmation(context, unfinalized.evidence.clientRequestId, provenStore)
                return {
                    outcome: 'cleanup_pending',
                    snapshot: inspectIwtPendingSnapshot(context, store).snapshot,
                    data: unfinalizedProven?.data ?? null,
                    evidence: unfinalized.evidence,
                    marker: unfinalized.marker,
                    error: `Tindakan sebelumnya (UUID ${unfinalized.evidence.clientRequestId}) sudah terkonfirmasi di server namun pembersihan lokal belum selesai. Selesaikan pembersihan (tanpa POST) terlebih dahulu sebelum mengirim tindakan baru.`,
                }
            }
        }

        if (!isRetry && loadedConfirmedMarker !== undefined && markerCheck.marker !== loadedConfirmedMarker) {
            const latestUuid = markerCheck.data?.latestClientRequestId || null
            const latestEvidence = latestUuid && markerCheck.data?.confirmedByUuid?.[latestUuid]
                ? { clientRequestId: latestUuid, ...markerCheck.data.confirmedByUuid[latestUuid] }
                : null
            return {
                outcome: 'stale_confirmed_elsewhere',
                latestEvidence,
                marker: markerCheck.marker,
                error: 'Tab lain baru saja mengonfirmasi perubahan pada dokumen ini. Tinjau dokumen terbaru atau mulai form baru sebelum mengirim tindakan.',
            }
        }

        const existingSnap = inspectIwtPendingSnapshot(context, store)
        if (existingSnap.status === 'corrupt' || existingSnap.status === 'read_error') {
            return { outcome: 'storage_error', error: existingSnap.error }
        }
        if (!isRetry && existingSnap.status === 'valid') {
            return {
                outcome: 'pending_snapshot_exists',
                snapshot: existingSnap.snapshot,
                error: 'Masih ada tindakan tertunda yang belum terkonfirmasi. Periksa status atau coba lagi dengan UUID asli.',
            }
        }

        const effectiveTransferId = parsePositiveSafeId(transferId)
            ?? (context.kind !== IWT_ACTION_KINDS.createDraft && context.kind !== IWT_ACTION_KINDS.reverseReceipt ? parsePositiveSafeId(context.targetId) : null)

        if (!isRetry && effectiveTransferId) {
            const conflicting = listPendingIwtSnapshotsForTransfer({
                userId: context.userId,
                companyId: context.companyId,
                transferId: effectiveTransferId,
            }, store)
            if (conflicting.length > 0) {
                return {
                    outcome: 'conflicting_pending_action',
                    snapshot: conflicting[0],
                    error: 'Ada tindakan lain pada transfer ini yang hasilnya belum pasti. Selesaikan rekonsiliasi terlebih dahulu sebelum melakukan tindakan baru.',
                }
            }
        }

        if (!isRetry) {
            const saved = saveIwtPendingSnapshot(context, payload, { transferId: effectiveTransferId, meta }, store)
            if (!saved.ok) {
                return { outcome: 'storage_error', error: saved.error }
            }
            broadcastIwtCrossTabEvent({
                type: 'pending_saved',
                kind: context.kind,
                userId: Number(context.userId),
                companyId: Number(context.companyId),
                targetId: Number(context.targetId ?? 0),
                transferId: effectiveTransferId,
            }, channelFactory)
        }

        const activeSnapshot = isRetry ? existingSnap.snapshot : inspectIwtPendingSnapshot(context, store).snapshot
        const submitPayload = isRetry && activeSnapshot ? activeSnapshot.payload : payload

        try {
            const response = await submitFn(submitPayload)
            const evidence = matchIwtResourceConfirmation(context.kind, response, {
                companyId: context.companyId,
                transferId: effectiveTransferId,
                receiptId: context.kind === IWT_ACTION_KINDS.reverseReceipt ? context.targetId : null,
                clientRequestId: submitPayload.client_request_id,
            })

            if (!evidence) {
                return {
                    outcome: 'uncertain',
                    snapshot: activeSnapshot,
                    error: 'Respons server tidak memuat bukti konfirmasi yang cocok. Periksa status atau coba lagi dengan UUID asli.',
                }
            }

            const finalized = await finalizeConfirmedIwtSnapshot(context, evidence, {
                storage: store,
                channelFactory,
                provenStore,
                lockHeld: true,
            })
            if (!finalized.ok) {
                rememberIwtProvenConfirmation(context, { evidence, data: response }, provenStore)
                return {
                    outcome: 'cleanup_pending',
                    snapshot: activeSnapshot,
                    data: response,
                    evidence,
                    marker: finalized.marker,
                    error: `Aksi berhasil diproses server (UUID ${evidence.clientRequestId}), namun pembersihan snapshot lokal gagal diverifikasi (${finalized.error}). Tidak ada POST tambahan yang diperlukan; selesaikan pembersihan setelah storage pulih.`,
                }
            }

            return {
                outcome: 'confirmed',
                data: response,
                evidence,
                marker: finalized.marker,
            }
        } catch (err) {
            const parsed = extractApiError(err, 'Gagal memproses tindakan transfer antargudang.')
            if (isUnknownIwtOutcome(parsed)) {
                return {
                    outcome: 'uncertain',
                    snapshot: activeSnapshot,
                    status: parsed.status,
                    error: parsed.message,
                }
            }

            // Definitif 4xx: pada retry pasca-uncertain, JANGAN hapus snapshot (terutama 422/409)
            if (isRetry) {
                return {
                    outcome: 'retry_rejected',
                    snapshot: activeSnapshot,
                    status: parsed.status,
                    error: parsed.message,
                    errors: parsed.errors,
                }
            }

            clearIwtPendingSnapshot(context, { expectedClientRequestId: submitPayload.client_request_id }, store)
            return {
                outcome: 'rejected',
                status: parsed.status,
                error: parsed.message,
                errors: parsed.errors,
            }
        }
    })
}

/**
 * Pure read-only GET reconciliation for a pending IWT snapshot. NEVER sends any POST.
 */
export async function reconcileIwtPendingSnapshot({
    context,
    snapshot,
    fetchReadOnlyFn,
    storage,
    locks,
    channelFactory,
    provenStore = sessionProvenConfirmations,
    lockHeld = false,
}) {
    const store = resolveStorage(storage)
    if (!snapshot || !snapshot.payload?.client_request_id) {
        const unfinalized = findUnfinalizedIwtConfirmedEntry(context, store)
        if (!unfinalized) {
            return { status: 'empty', data: null, error: '' }
        }
        const sessionProven = getIwtProvenConfirmation(context, unfinalized.evidence.clientRequestId, provenStore)
        const finalized = await finalizeConfirmedIwtSnapshot(context, unfinalized.evidence, {
            storage: store,
            locks,
            channelFactory,
            provenStore,
            lockHeld,
        })
        if (!finalized.ok) {
            return {
                status: finalized.status || 'cleanup_failed',
                snapshot: null,
                data: sessionProven?.data ?? null,
                evidence: unfinalized.evidence,
                error: finalized.error,
            }
        }
        return {
            status: 'confirmed',
            data: sessionProven?.data ?? null,
            evidence: finalized.evidence || unfinalized.evidence,
            marker: finalized.marker,
            error: '',
        }
    }

    const uuid = normalizeUuidV4(snapshot.payload.client_request_id)
    const effectiveTransferId = parsePositiveSafeId(snapshot.transferId)
        ?? (context.kind !== IWT_ACTION_KINDS.createDraft && context.kind !== IWT_ACTION_KINDS.reverseReceipt ? parsePositiveSafeId(context.targetId) : null)

    // If this UUID was already proven (in confirmedByUuid OR page-session proven cache),
    // finish cleanup cleanly under Web Lock without any POST and without being broken by GET 503!
    const existingMarker = inspectIwtConfirmedMarker(context, store)
    const markerEntry = existingMarker.status === 'valid' && uuid
        ? (existingMarker.data?.confirmedByUuid?.[uuid] || null)
        : null
    const sessionProven = uuid ? getIwtProvenConfirmation(context, uuid, provenStore) : null
    if (markerEntry || sessionProven) {
        const evidence = sessionProven?.evidence || {
            clientRequestId: uuid,
            documentId: markerEntry.documentId ?? null,
            documentNumber: markerEntry.documentNumber ?? null,
            status: markerEntry.status ?? null,
            transferId: effectiveTransferId ?? markerEntry.documentId ?? null,
        }
        const finalized = await finalizeConfirmedIwtSnapshot(context, evidence, {
            storage: store,
            locks,
            channelFactory,
            provenStore,
            lockHeld,
        })
        if (!finalized.ok) {
            rememberIwtProvenConfirmation(context, { evidence, data: sessionProven?.data ?? null }, provenStore)
            return {
                status: finalized.status || 'cleanup_failed',
                snapshot,
                data: sessionProven?.data ?? null,
                evidence,
                error: finalized.error,
            }
        }
        return {
            status: 'confirmed',
            data: sessionProven?.data ?? null,
            evidence: finalized.evidence || evidence,
            marker: finalized.marker,
            error: '',
        }
    }

    try {
        const result = await fetchReadOnlyFn(snapshot)
        const candidates = Array.isArray(result) ? result : (result ? [result] : [])

        let matchedResource = null
        let matchedEvidence = null
        for (const candidate of candidates) {
            const ev = matchIwtResourceConfirmation(context.kind, candidate, {
                companyId: context.companyId,
                transferId: effectiveTransferId,
                receiptId: context.kind === IWT_ACTION_KINDS.reverseReceipt ? context.targetId : null,
                clientRequestId: uuid,
            })
            if (ev) {
                matchedResource = candidate
                matchedEvidence = ev
                break
            }
        }

        if (!matchedEvidence) {
            // GET kosong atau belum cocok: PERTAHANKAN snapshot
            return {
                status: 'not_found',
                snapshot,
                data: null,
                error: 'Tindakan dengan UUID ini belum ditemukan pada data server. Snapshot tetap dipertahankan untuk coba lagi.',
            }
        }

        const finalized = await finalizeConfirmedIwtSnapshot(context, matchedEvidence, {
            storage: store,
            locks,
            channelFactory,
            provenStore,
            lockHeld,
        })
        if (!finalized.ok) {
            rememberIwtProvenConfirmation(context, { evidence: matchedEvidence, data: matchedResource }, provenStore)
            return {
                status: finalized.status || 'cleanup_failed',
                snapshot,
                data: matchedResource,
                evidence: matchedEvidence,
                error: finalized.error,
            }
        }

        return {
            status: 'confirmed',
            data: matchedResource,
            evidence: matchedEvidence,
            marker: finalized.marker,
            error: '',
        }
    } catch (err) {
        const parsed = extractApiError(err, 'Gagal membaca status terbaru untuk rekonsiliasi.')
        // Kegagalan baca: PERTAHANKAN snapshot
        return {
            status: 'read_error',
            snapshot,
            statusCode: parsed.status,
            error: parsed.message,
        }
    }
}
