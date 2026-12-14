const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const POSITIVE_DECIMAL_REGEX = /^\d{1,14}(?:\.\d{1,4})?$/
const EDITABLE_DECIMAL_REGEX = /^\d{1,14}(?:[.,]\d{1,4})?$/
const SCALE = 10000n
const MAX_SCALED = 999999999999999999n // 99999999999999.9999

export const MANUFACTURING_PENDING_PREFIX = 'inventory.manufacturing.pendingCreate.v1'
export const MANUFACTURING_LOCK_PREFIX = 'inventory.manufacturing.pendingCreate.lock.v1'
export const MANUFACTURING_CROSSTAB_CHANNEL = 'inventory.manufacturing.crosstab.v1'

export const BOM_STATUS_META = {
    draft: { label: 'Draft', badgeClass: 'bg-slate-100 text-slate-700 border-slate-200' },
    active: { label: 'Aktif', badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    retired: { label: 'Pensiun', badgeClass: 'bg-amber-50 text-amber-800 border-amber-200' },
}

export const WO_STATUS_META = {
    draft: { label: 'Draft', badgeClass: 'bg-slate-100 text-slate-700 border-slate-200' },
    released: { label: 'Dirilis', badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    closed: { label: 'Ditutup', badgeClass: 'bg-blue-50 text-blue-700 border-blue-200' },
    cancelled: { label: 'Dibatalkan', badgeClass: 'bg-rose-50 text-rose-700 border-rose-200' },
}

export function getBomStatusMeta(status) {
    return BOM_STATUS_META[status] || { label: status || '-', badgeClass: 'bg-slate-100 text-slate-700 border-slate-200' }
}

export function isInitialBomRevision(revision) {
    const num = Number(revision)
    return Number.isSafeInteger(num) && num === 1
}

export function formatBomRevisionLabel(revision) {
    const num = Number(revision)
    if (!Number.isSafeInteger(num) || num < 1) return '-'
    return num === 1 ? 'BOM Awal' : `Revisi ${num}`
}

export function getBomActivateActionLabel(revision) {
    return isInitialBomRevision(revision) ? 'Aktifkan BOM' : 'Aktifkan Revisi'
}

export function getBomConfirmActivateLabel(revision) {
    return isInitialBomRevision(revision) ? 'Ya, Aktifkan BOM' : 'Ya, Aktifkan Revisi'
}

export function getBomRetireActionLabel(revision) {
    return isInitialBomRevision(revision) ? 'Hentikan BOM' : 'Hentikan Revisi'
}

export function getBomConfirmRetireLabel(revision) {
    return isInitialBomRevision(revision) ? 'Ya, Hentikan BOM' : 'Ya, Hentikan Revisi'
}

export function getWoStatusMeta(status) {
    return WO_STATUS_META[status] || { label: status || '-', badgeClass: 'bg-slate-100 text-slate-700 border-slate-200' }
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

export function generateUuidV4() {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return globalThis.crypto.randomUUID().toLowerCase()
    }
    // RFC 4122 v4 fallback for environments without crypto.randomUUID
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = Math.floor(Math.random() * 16)
        const v = c === 'x' ? r : (r & 0x3) | 0x8
        return v.toString(16)
    })
}

export function normalizeUuidV4(value) {
    const clean = typeof value === 'string' ? value.trim().toLowerCase() : ''
    return UUID_V4_REGEX.test(clean) ? clean : null
}

export function normalizeEditableDecimalText(value) {
    const raw = String(value ?? '').trim()
    if (!EDITABLE_DECIMAL_REGEX.test(raw)) return null
    return raw.includes(',') ? raw.replace(',', '.') : raw
}

export function formatEditableDecimal(value) {
    if (value === null || value === undefined) return ''
    const raw = String(value).trim()
    if (raw === '') return ''
    const normalized = normalizeEditableDecimalText(raw)
    if (normalized === null) return raw
    const [rawWhole, rawFrac = ''] = normalized.split('.')
    const whole = rawWhole.replace(/^0+(?=\d)/, '') || '0'
    const frac = rawFrac.replace(/0+$/, '')
    return frac ? `${whole},${frac}` : whole
}

export function parseScaledDecimal4(value) {
    const normalized = normalizeEditableDecimalText(value)
    if (normalized === null || !POSITIVE_DECIMAL_REGEX.test(normalized)) return null
    const [whole, frac = ''] = normalized.split('.')
    const scaled = BigInt(whole) * SCALE + BigInt(frac.padEnd(4, '0'))
    if (scaled <= 0n || scaled > MAX_SCALED) return null
    return scaled
}

export function formatScaledDecimal4(scaled) {
    if (typeof scaled !== 'bigint' || scaled < 0n) return '0.0000'
    const whole = scaled / SCALE
    const frac = (scaled % SCALE).toString().padStart(4, '0')
    return `${whole}.${frac}`
}

export function normalizeDecimal4String(value) {
    const scaled = parseScaledDecimal4(value)
    return scaled === null ? null : formatScaledDecimal4(scaled)
}

export function validateDecimal4Input(value, { allowsFraction = true, label = 'Kuantitas' } = {}) {
    const raw = String(value ?? '').trim()
    if (raw === '') {
        return `${label} wajib diisi.`
    }
    const normalized = normalizeEditableDecimalText(raw)
    if (normalized === null || !POSITIVE_DECIMAL_REGEX.test(normalized)) {
        return `${label} harus berupa angka positif dengan maksimal empat desimal.`
    }
    const scaled = parseScaledDecimal4(normalized)
    if (scaled === null) {
        return `${label} harus lebih besar dari 0 dan tidak melebihi 99999999999999.9999.`
    }
    if (!allowsFraction && scaled % SCALE !== 0n) {
        return `${label} tidak mengizinkan pecahan untuk item satuan utuh.`
    }
    return null
}

export function validateBomForm(form, { stockItemsById = new Map(), isEdit = false } = {}) {
    const errors = {}
    const lineErrors = {}

    const productStockItemId = parsePositiveSafeId(form?.product_stock_item_id)
    const productUnitId = parsePositiveSafeId(form?.product_unit_id)
    const productMeta = productStockItemId ? stockItemsById.get(productStockItemId) : null

    if (!isEdit && !productStockItemId) {
        errors.product_stock_item_id = 'Produk keluaran wajib dipilih.'
    }
    if (!productUnitId) {
        errors.product_unit_id = 'Satuan produk keluaran wajib tersedia.'
    } else if (productMeta && Number(productMeta.stock_unit_id) !== productUnitId) {
        errors.product_unit_id = 'Satuan produk harus sama dengan satuan stok item saat ini.'
    }

    const baseErr = validateDecimal4Input(form?.base_output_quantity, {
        allowsFraction: productMeta ? Boolean(productMeta.allows_fraction) : true,
        label: 'Kuantitas dasar keluaran',
    })
    if (baseErr) {
        errors.base_output_quantity = baseErr
    }

    const rawLines = Array.isArray(form?.lines) ? form.lines : []
    if (rawLines.length === 0) {
        errors.lines = 'Minimal satu baris bahan wajib diisi.'
    }

    const seenComponents = new Set()
    rawLines.forEach((line, index) => {
        const compId = parsePositiveSafeId(line?.component_stock_item_id)
        const unitId = parsePositiveSafeId(line?.unit_id)
        const compMeta = compId ? stockItemsById.get(compId) : null
        const rowErr = {}

        if (!compId) {
            rowErr.component_stock_item_id = 'Item bahan wajib dipilih.'
        } else if (productStockItemId && compId === productStockItemId) {
            rowErr.component_stock_item_id = 'Produk keluaran tidak boleh menjadi bahan bagi dirinya sendiri.'
        } else if (seenComponents.has(compId)) {
            rowErr.component_stock_item_id = 'Item bahan tidak boleh duplikat dalam satu BOM.'
        } else {
            seenComponents.add(compId)
        }

        if (!unitId) {
            rowErr.unit_id = 'Satuan bahan wajib tersedia.'
        } else if (compMeta && Number(compMeta.stock_unit_id) !== unitId) {
            rowErr.unit_id = 'Satuan bahan harus sama dengan satuan stok item saat ini.'
        }

        const qtyErr = validateDecimal4Input(line?.quantity, {
            allowsFraction: compMeta ? Boolean(compMeta.allows_fraction) : true,
            label: 'Kuantitas bahan',
        })
        if (qtyErr) {
            rowErr.quantity = qtyErr
        }

        if (Object.keys(rowErr).length > 0) {
            lineErrors[index] = rowErr
        }
    })

    const isValid = Object.keys(errors).length === 0 && Object.keys(lineErrors).length === 0
    return { isValid, errors, lineErrors }
}

export function buildBomCreatePayload(form, clientRequestId) {
    return {
        client_request_id: normalizeUuidV4(clientRequestId) || generateUuidV4(),
        product_stock_item_id: parsePositiveSafeId(form.product_stock_item_id),
        product_unit_id: parsePositiveSafeId(form.product_unit_id),
        base_output_quantity: normalizeDecimal4String(form.base_output_quantity),
        note: String(form.note ?? '').trim() || null,
        lines: (Array.isArray(form.lines) ? form.lines : []).map((line) => ({
            component_stock_item_id: parsePositiveSafeId(line.component_stock_item_id),
            unit_id: parsePositiveSafeId(line.unit_id),
            quantity: normalizeDecimal4String(line.quantity),
        })),
    }
}

export function buildBomUpdatePayload(form, expectedVersion) {
    return {
        expected_version: Number(expectedVersion),
        product_unit_id: parsePositiveSafeId(form.product_unit_id),
        base_output_quantity: normalizeDecimal4String(form.base_output_quantity),
        note: String(form.note ?? '').trim() || null,
        lines: (Array.isArray(form.lines) ? form.lines : []).map((line) => ({
            component_stock_item_id: parsePositiveSafeId(line.component_stock_item_id),
            unit_id: parsePositiveSafeId(line.unit_id),
            quantity: normalizeDecimal4String(line.quantity),
        })),
    }
}

export function validateWorkOrderForm(form, { selectedBom = null } = {}) {
    const errors = {}
    const bomId = parsePositiveSafeId(form?.bom_id)
    const warehouseId = parsePositiveSafeId(form?.warehouse_id)

    if (!bomId) {
        errors.bom_id = 'Revisi BOM aktif wajib dipilih.'
    } else if (selectedBom && selectedBom.status && selectedBom.status !== 'active') {
        errors.bom_id = 'Revisi BOM yang dipilih harus berstatus aktif.'
    }

    if (!warehouseId) {
        errors.warehouse_id = 'Gudang produksi wajib dipilih.'
    }

    const productAllowsFraction = selectedBom?.product_stock_item?.allows_fraction !== undefined
        ? Boolean(selectedBom.product_stock_item.allows_fraction)
        : true

    const targetErr = validateDecimal4Input(form?.target_quantity, {
        allowsFraction: productAllowsFraction,
        label: 'Target produksi',
    })
    if (targetErr) {
        errors.target_quantity = targetErr
    }

    return {
        isValid: Object.keys(errors).length === 0,
        errors,
    }
}

export function buildWorkOrderCreatePayload(form, clientRequestId) {
    return {
        client_request_id: normalizeUuidV4(clientRequestId) || generateUuidV4(),
        bom_id: parsePositiveSafeId(form.bom_id),
        warehouse_id: parsePositiveSafeId(form.warehouse_id),
        target_quantity: normalizeDecimal4String(form.target_quantity),
        note: String(form.note ?? '').trim() || null,
    }
}

export function buildWorkOrderUpdatePayload(form, expectedVersion) {
    return {
        expected_version: Number(expectedVersion),
        bom_id: parsePositiveSafeId(form.bom_id),
        warehouse_id: parsePositiveSafeId(form.warehouse_id),
        target_quantity: normalizeDecimal4String(form.target_quantity),
        note: String(form.note ?? '').trim() || null,
    }
}

export function isUnknownManufacturingOutcome(parsedError) {
    return Boolean(
        parsedError?.isNetworkError
        || (typeof parsedError?.status === 'number' && parsedError.status >= 500)
        || parsedError?.status === 408
    )
}

export function isReplayAccessBlockedOutcome(parsedError) {
    return parsedError?.status === 403 || parsedError?.status === 404
}

export function shouldClearPendingCreateOnError(parsedError, { hasPriorUncertainAttempt = false } = {}) {
    if (hasPriorUncertainAttempt) return false
    if (isUnknownManufacturingOutcome(parsedError)) return false
    const status = parsedError?.status
    return typeof status === 'number' && status >= 400 && status < 500 && status !== 408
}

// --- Pending Create Recovery (localStorage + BroadcastChannel / storage sync) ---

export function getPendingCreateStorageKey(userId, companyId, kind) {
    const uid = parsePositiveSafeId(userId)
    const cid = parsePositiveSafeId(companyId)
    if (!uid || !cid || (kind !== 'bom' && kind !== 'work_order')) return null
    return `${MANUFACTURING_PENDING_PREFIX}:u${uid}:c${cid}:${kind}`
}

function resolveLocalStorage(storage) {
    if (storage) return storage
    try {
        return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null
    } catch {
        return null
    }
}

function broadcastPendingEvent(detail) {
    try {
        if (typeof globalThis.BroadcastChannel === 'function') {
            const ch = new globalThis.BroadcastChannel(MANUFACTURING_CROSSTAB_CHANNEL)
            ch.postMessage(detail)
            ch.close()
        }
    } catch {
        // Ignore if BroadcastChannel unavailable
    }
}

export function savePendingCreate(userId, companyId, kind, payload, { storage = null, summary = null, state = 'in_flight' } = {}) {
    const key = getPendingCreateStorageKey(userId, companyId, kind)
    const store = resolveLocalStorage(storage)
    if (!key || !store || typeof store.setItem !== 'function') return null

    const uuid = normalizeUuidV4(payload?.client_request_id)
    if (!uuid) return null

    const record = {
        kind,
        userId: parsePositiveSafeId(userId),
        companyId: parsePositiveSafeId(companyId),
        clientRequestId: uuid,
        state: state === 'uncertain' ? 'uncertain' : 'in_flight',
        payload: { ...payload, client_request_id: uuid },
        summary,
        updatedAt: new Date().toISOString(),
    }

    try {
        store.setItem(key, JSON.stringify(record))
        if (typeof store.getItem === 'function') {
            const verified = loadPendingCreate(userId, companyId, kind, { storage: store })
            if (!verified || verified.clientRequestId !== uuid) {
                return null
            }
        }
        broadcastPendingEvent({ type: 'saved', key, record })
        return record
    } catch {
        return null
    }
}

export async function withPendingCreateMutex(userId, companyId, kind, callback) {
    const key = getPendingCreateStorageKey(userId, companyId, kind)
    const lockName = key ? `${MANUFACTURING_LOCK_PREFIX}:${key}` : null
    if (lockName && typeof globalThis.navigator?.locks?.request === 'function') {
        return globalThis.navigator.locks.request(lockName, async () => callback())
    }
    return callback()
}

export function acquirePendingCreate(userId, companyId, kind, payload, { storage = null, summary = null } = {}) {
    const key = getPendingCreateStorageKey(userId, companyId, kind)
    const store = resolveLocalStorage(storage)
    if (!key || !store || typeof store.setItem !== 'function' || typeof store.getItem !== 'function') {
        return { acquired: false, existing: null, record: null, reused: false, reason: 'storage_unavailable' }
    }

    try {
        store.getItem(key)
    } catch {
        return { acquired: false, existing: null, record: null, reused: false, reason: 'storage_unavailable' }
    }

    const existing = loadPendingCreate(userId, companyId, kind, { storage: store })
    const incomingUuid = normalizeUuidV4(payload?.client_request_id)
    if (existing) {
        // Never overwrite an active or uncertain pending create with a different UUID
        if (!incomingUuid || existing.clientRequestId !== incomingUuid) {
            return { acquired: false, existing, record: null, reused: false, reason: 'existing_pending' }
        }
        return { acquired: true, existing: null, record: existing, reused: true, reason: null }
    }

    const record = savePendingCreate(userId, companyId, kind, payload, {
        storage: store,
        summary,
        state: 'in_flight',
    })
    if (!record) {
        return { acquired: false, existing: null, record: null, reused: false, reason: 'storage_failed' }
    }
    return { acquired: true, existing: null, record, reused: false, reason: null }
}

export function markPendingCreateUncertain(userId, companyId, kind, expectedClientRequestId, { storage = null } = {}) {
    const existing = loadPendingCreate(userId, companyId, kind, { storage })
    const expectedUuid = normalizeUuidV4(expectedClientRequestId)
    if (!existing || !expectedUuid || existing.clientRequestId !== expectedUuid) {
        return null
    }
    return savePendingCreate(userId, companyId, kind, existing.payload, {
        storage,
        summary: existing.summary ?? null,
        state: 'uncertain',
    })
}

export function mergeUniqueById(existingList = [], incomingList = []) {
    const seen = new Set()
    const merged = []
    for (const row of existingList) {
        const id = parsePositiveSafeId(row?.id)
        if (id && !seen.has(id)) {
            seen.add(id)
            merged.push(row)
        }
    }
    for (const row of incomingList) {
        const id = parsePositiveSafeId(row?.id)
        if (id && !seen.has(id)) {
            seen.add(id)
            merged.push(row)
        }
    }
    return merged
}

export function loadPendingCreate(userId, companyId, kind, { storage = null } = {}) {
    const key = getPendingCreateStorageKey(userId, companyId, kind)
    const store = resolveLocalStorage(storage)
    if (!key || !store || typeof store.getItem !== 'function') return null

    try {
        const raw = store.getItem(key)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object') return null
        if (parsed.kind !== kind) return null
        if (Number(parsed.userId) !== parsePositiveSafeId(userId)) return null
        if (Number(parsed.companyId) !== parsePositiveSafeId(companyId)) return null
        const uuid = normalizeUuidV4(parsed.payload?.client_request_id ?? parsed.clientRequestId)
        if (!uuid) return null
        return {
            ...parsed,
            clientRequestId: uuid,
            payload: { ...parsed.payload, client_request_id: uuid },
        }
    } catch {
        return null
    }
}

export function clearPendingCreate(userId, companyId, kind, { expectedClientRequestId = null, storage = null } = {}) {
    const key = getPendingCreateStorageKey(userId, companyId, kind)
    const store = resolveLocalStorage(storage)
    if (!key || !store || typeof store.removeItem !== 'function') return false

    if (expectedClientRequestId !== null && expectedClientRequestId !== undefined) {
        const expectedUuid = normalizeUuidV4(expectedClientRequestId)
        const existing = loadPendingCreate(userId, companyId, kind, { storage: store })
        if (!expectedUuid || !existing || existing.clientRequestId !== expectedUuid) {
            return false
        }
    }

    try {
        store.removeItem(key)
        broadcastPendingEvent({ type: 'cleared', key, expectedClientRequestId })
        return true
    } catch {
        return false
    }
}

export function subscribePendingCreateSync(userId, companyId, kind, callback) {
    const targetKey = getPendingCreateStorageKey(userId, companyId, kind)
    if (!targetKey || typeof callback !== 'function') return () => {}

    const onStorage = (event) => {
        if (event?.key === targetKey || event?.key === null) {
            callback(loadPendingCreate(userId, companyId, kind))
        }
    }

    let channel = null
    try {
        if (typeof globalThis.window?.addEventListener === 'function') {
            globalThis.window.addEventListener('storage', onStorage)
        }
        if (typeof globalThis.BroadcastChannel === 'function') {
            channel = new globalThis.BroadcastChannel(MANUFACTURING_CROSSTAB_CHANNEL)
            channel.onmessage = (event) => {
                if (event?.data?.key === targetKey) {
                    callback(loadPendingCreate(userId, companyId, kind))
                }
            }
        }
    } catch {
        // Ignore in non-browser environments
    }

    return () => {
        try {
            if (typeof globalThis.window?.removeEventListener === 'function') {
                globalThis.window.removeEventListener('storage', onStorage)
            }
            if (channel) {
                channel.close()
            }
        } catch {
            // Ignore cleanup errors
        }
    }
}
