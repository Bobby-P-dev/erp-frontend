import { formatStockQuantity } from './stockQuantity.js'
import {
    parseScaledQuantity,
    scaledToCanonicalString,
    formatScaledQuantity,
    lineAllowsFraction,
} from './supplierPurchaseOrderShipment.js'

const DECIMAL_INPUT_PATTERN = /^\d{1,14}(?:\.\d{1,4})?$/
const SCALE_FACTOR = 10000n

export const PO_GR_ACTION_SNAPSHOT_PREFIX = 'inventory.poGrAction.pending.v1'

export const POSTING_STATUS_META = {
    posted: { label: 'Diposting ke Penerimaan', tone: 'emerald' },
    not_required: { label: 'Non-Stok (Tanpa Ledger)', tone: 'slate' },
    unposted_legacy: { label: 'Legacy Belum Diposting', tone: 'amber' },
}

export const CUSTOMS_STATUS_META = {
    pending: { label: 'Menunggu BC Exim', tone: 'amber' },
    assigned: { label: 'BC Ditetapkan', tone: 'emerald' },
    not_applicable: { label: 'Tidak Perlu BC', tone: 'slate' },
}

export function getPostingStatusMeta(postingStatus) {
    return POSTING_STATUS_META[postingStatus] || { label: postingStatus || '—', tone: 'slate' }
}

export function getCustomsStatusMeta(customsStatus) {
    return CUSTOMS_STATUS_META[customsStatus] || { label: customsStatus || '—', tone: 'slate' }
}

/**
 * Parses a zero-or-positive decimal input string (accepts dot or comma separator) into exact scale-4 BigInt.
 */
export function parseNonNegativeDecimalInput(raw, { allowsFraction = true } = {}) {
    const text = String(raw ?? '').trim()
    if (!text) {
        return { valid: true, scaled: 0n, canonical: '0.0000', error: '' }
    }
    if (/[eE+-]/.test(text)) {
        return { valid: false, scaled: null, canonical: '', error: 'Masukkan angka non-negatif tanpa tanda atau notasi eksponen.' }
    }
    const dotCount = (text.match(/\./g) || []).length
    const commaCount = (text.match(/,/g) || []).length
    if ((dotCount > 0 && commaCount > 0) || dotCount > 1 || commaCount > 1) {
        return { valid: false, scaled: null, canonical: '', error: 'Gunakan maksimal satu pemisah desimal tanpa pemisah ribuan.' }
    }
    const dotted = commaCount === 1 ? text.replace(',', '.') : text
    if (!DECIMAL_INPUT_PATTERN.test(dotted)) {
        return { valid: false, scaled: null, canonical: '', error: 'Gunakan angka desimal maksimal 4 angka di belakang koma.' }
    }

    const [rawWhole, rawFraction = ''] = dotted.split('.')
    const whole = rawWhole.replace(/^0+(?=\d)/, '')
    const paddedFraction = rawFraction.padEnd(4, '0')
    if (!allowsFraction && paddedFraction !== '0000') {
        return { valid: false, scaled: null, canonical: '', error: 'Kuantitas untuk satuan ini harus bilangan bulat.' }
    }

    const scaled = BigInt(whole) * SCALE_FACTOR + BigInt(paddedFraction)
    return {
        valid: true,
        scaled,
        canonical: scaledToCanonicalString(scaled),
        error: '',
    }
}

export function addScaled(a, b) {
    return (typeof a === 'bigint' ? a : 0n) + (typeof b === 'bigint' ? b : 0n)
}

export function subScaled(a, b) {
    const res = (typeof a === 'bigint' ? a : 0n) - (typeof b === 'bigint' ? b : 0n)
    return res < 0n ? 0n : res
}

export function hasPositiveScaled(value) {
    const parsed = typeof value === 'bigint' ? value : parseScaledQuantity(value)
    return parsed !== null && parsed > 0n
}

export function filterActiveRawMaterialLocations(locations, warehouseId) {
    return (Array.isArray(locations) ? locations : []).filter((loc) => {
        if (!loc?.is_active) return false
        if (loc.type !== 'raw_material') return false
        if (warehouseId != null && loc.warehouse_id != null && Number(loc.warehouse_id) !== Number(warehouseId)) {
            return false
        }
        return true
    })
}

/**
 * Checks whether a shipment still has remaining physical quantity > 0 on at least one item.
 */
export function shipmentHasRemainingPhysical(shipmentSummary) {
    const items = Array.isArray(shipmentSummary) ? shipmentSummary : []
    return items.some((item) => hasPositiveScaled(item.remaining_quantity))
}

/**
 * Builds initial editable form items from GET receipt-summary `shipment_summary`.
 */
export function buildInitialReceiptItems(shipmentSummary) {
    const items = Array.isArray(shipmentSummary) ? shipmentSummary : []
    return items
        .filter((item) => hasPositiveScaled(item.remaining_quantity))
        .map((item) => {
            const lots = Array.isArray(item.lots) ? item.lots : []
            const hasSupplierLots = Boolean(item.has_supplier_lots && lots.length > 0)
            const details = hasSupplierLots
                ? lots
                    .filter((lot) => hasPositiveScaled(lot.remaining_quantity))
                    .map((lot) => ({
                        key: `lot-${lot.purchase_order_shipment_item_lot_id}`,
                        purchase_order_shipment_item_lot_id: Number(lot.purchase_order_shipment_item_lot_id),
                        lot_number: lot.lot_number || '',
                        manufacture_date: lot.manufacture_date || '',
                        expiry_date: lot.expiry_date || '',
                        remaining_quantity: lot.remaining_quantity || '0.0000',
                        quantity_accepted: '',
                        quantity_rejected: '0',
                        rejection_reason: '',
                        notes: '',
                    }))
                : [{
                    key: `manual-${item.purchase_order_shipment_item_id}-1`,
                    purchase_order_shipment_item_lot_id: null,
                    lot_number: '',
                    manufacture_date: '',
                    expiry_date: '',
                    remaining_quantity: item.remaining_quantity || '0.0000',
                    quantity_accepted: '',
                    quantity_rejected: '0',
                    rejection_reason: '',
                    notes: '',
                }]

            return {
                purchase_order_shipment_item_id: Number(item.purchase_order_shipment_item_id),
                purchase_order_item_id: Number(item.purchase_order_item_id),
                item_id: item.item_id ?? null,
                item_name: item.item_name || 'Material',
                unit_id: item.unit_id ?? null,
                unit_code: item.unit_code || '',
                unit_name: item.unit_name || '',
                shipped_quantity: item.shipped_quantity || '0.0000',
                received_quantity: item.received_quantity || '0.0000',
                remaining_quantity: item.remaining_quantity || '0.0000',
                has_supplier_lots: hasSupplierLots,
                allows_fraction: lineAllowsFraction(item),
                notes: '',
                details,
            }
        })
}

/**
 * Validates PO Goods Receipt form state using exact scale-4 BigInt math and builds the canonical API payload.
 */
export function validateAndBuildPoReceiptPayload(draft, shipmentSummary, poSummary, clientRequestId) {
    const errors = {}
    const receiptDate = String(draft?.receipt_date ?? '').trim()
    if (!receiptDate) {
        errors.receipt_date = 'Tanggal penerimaan wajib diisi.'
    }

    const shipmentById = new Map(
        (Array.isArray(shipmentSummary) ? shipmentSummary : []).map((s) => [Number(s.purchase_order_shipment_item_id), s])
    )
    const poById = new Map(
        (Array.isArray(poSummary) ? poSummary : []).map((p) => [Number(p.purchase_order_item_id), p])
    )

    const payloadItems = []
    const formItems = Array.isArray(draft?.items) ? draft.items : []

    formItems.forEach((item, itemIdx) => {
        const shipItem = shipmentById.get(Number(item.purchase_order_shipment_item_id))
        const poItem = poById.get(Number(item.purchase_order_item_id))
        const unitLabel = item.unit_code || item.unit_name || ''
        const allowsFraction = item.allows_fraction !== false

        let itemAcceptedTotal = 0n
        let itemRejectedTotal = 0n
        const builtDetails = []
        const seenManualLots = new Set()

        const activeDetails = (Array.isArray(item.details) ? item.details : []).map((detail, detailIdx) => {
            const acc = parseNonNegativeDecimalInput(detail.quantity_accepted, { allowsFraction })
            const rej = parseNonNegativeDecimalInput(detail.quantity_rejected, { allowsFraction })
            return { detail, detailIdx, acc, rej }
        })

        // Include rows that have any non-zero input or invalid input
        activeDetails.forEach(({ detail, detailIdx, acc, rej }) => {
            const hasRawInput = String(detail.quantity_accepted ?? '').trim() !== ''
                || (String(detail.quantity_rejected ?? '').trim() !== '' && String(detail.quantity_rejected ?? '').trim() !== '0' && String(detail.quantity_rejected ?? '').trim() !== '0.0000')
            if (!hasRawInput && acc.valid && rej.valid && acc.scaled === 0n && rej.scaled === 0n) {
                return
            }

            if (!acc.valid) {
                errors[`items.${itemIdx}.details.${detailIdx}.quantity_accepted`] = acc.error
            }
            if (!rej.valid) {
                errors[`items.${itemIdx}.details.${detailIdx}.quantity_rejected`] = rej.error
            }
            if (!acc.valid || !rej.valid) return

            const receivedScaled = acc.scaled + rej.scaled
            if (receivedScaled <= 0n) {
                return
            }

            const rejReason = String(detail.rejection_reason ?? '').trim()
            if (rej.scaled > 0n && !rejReason) {
                errors[`items.${itemIdx}.details.${detailIdx}.rejection_reason`] = 'Alasan penolakan wajib diisi ketika kuantitas ditolak lebih dari nol.'
            }

            if (item.has_supplier_lots) {
                const lotRem = parseScaledQuantity(detail.remaining_quantity) ?? 0n
                if (receivedScaled > lotRem) {
                    errors[`items.${itemIdx}.details.${detailIdx}.quantity_accepted`] =
                        `Jumlah fisik (${formatScaledQuantity(receivedScaled, unitLabel)}) melebihi sisa lot ${detail.lot_number} (${formatScaledQuantity(lotRem, unitLabel)}).`
                }
            } else {
                const trimmedLot = String(detail.lot_number ?? '').trim()
                if (trimmedLot) {
                    const key = trimmedLot.toLowerCase()
                    if (seenManualLots.has(key)) {
                        errors[`items.${itemIdx}.details.${detailIdx}.lot_number`] = `Nomor lot '${trimmedLot}' tidak boleh duplikat pada baris yang sama.`
                    }
                    seenManualLots.add(key)
                }
            }

            const mfg = String(detail.manufacture_date ?? '').trim()
            const exp = String(detail.expiry_date ?? '').trim()
            if (mfg && exp && exp < mfg) {
                errors[`items.${itemIdx}.details.${detailIdx}.expiry_date`] = 'Tanggal kedaluwarsa tidak boleh lebih awal dari tanggal produksi.'
            }

            itemAcceptedTotal += acc.scaled
            itemRejectedTotal += rej.scaled

            const detailPayload = {
                quantity_accepted: acc.canonical,
                quantity_rejected: rej.canonical,
            }
            if (item.has_supplier_lots) {
                detailPayload.purchase_order_shipment_item_lot_id = Number(detail.purchase_order_shipment_item_lot_id)
            } else if (String(detail.lot_number ?? '').trim()) {
                detailPayload.lot_number = String(detail.lot_number).trim()
            }
            if (mfg) detailPayload.manufacture_date = mfg
            if (exp) detailPayload.expiry_date = exp
            if (rej.scaled > 0n && rejReason) detailPayload.rejection_reason = rejReason
            if (String(detail.notes ?? '').trim()) detailPayload.notes = String(detail.notes).trim()

            builtDetails.push({ detailIdx, detailPayload, hasLotNumber: Boolean(detailPayload.lot_number) })
        })

        if (!item.has_supplier_lots && builtDetails.length > 1) {
            builtDetails.forEach(({ detailIdx, hasLotNumber }) => {
                if (!hasLotNumber) {
                    errors[`items.${itemIdx}.details.${detailIdx}.lot_number`] =
                        'Nomor lot fisik wajib diisi jika membagi baris kiriman tanpa lot supplier menjadi beberapa rincian.'
                }
            })
        }

        if (builtDetails.length > 0) {
            const itemReceivedTotal = itemAcceptedTotal + itemRejectedTotal
            const shipRem = parseScaledQuantity(shipItem?.remaining_quantity ?? item.remaining_quantity) ?? 0n
            if (itemReceivedTotal > shipRem) {
                errors[`items.${itemIdx}.details`] =
                    `Total fisik diterima (${formatScaledQuantity(itemReceivedTotal, unitLabel)}) melebihi sisa fisik kiriman (${formatScaledQuantity(shipRem, unitLabel)}).`
            }

            if (poItem) {
                const poRem = parseScaledQuantity(poItem.remaining_quantity) ?? 0n
                if (itemAcceptedTotal > poRem) {
                    errors[`items.${itemIdx}.details`] =
                        `Total diterima baik (${formatScaledQuantity(itemAcceptedTotal, unitLabel)}) melebihi sisa pemenuhan PO (${formatScaledQuantity(poRem, unitLabel)}).`
                }
            }

            const itemPayload = {
                purchase_order_shipment_item_id: Number(item.purchase_order_shipment_item_id),
                details: builtDetails.map((entry) => entry.detailPayload),
            }
            if (String(item.notes ?? '').trim()) {
                itemPayload.notes = String(item.notes).trim()
            }
            payloadItems.push(itemPayload)
        }
    })

    if (payloadItems.length === 0 && Object.keys(errors).length === 0) {
        errors.items = 'Masukkan minimal satu rincian kuantitas diterima baik atau ditolak lebih dari nol.'
    }

    const payload = {
        client_request_id: String(clientRequestId || '').trim().toLowerCase(),
        receipt_date: receiptDate,
        items: payloadItems,
    }
    if (String(draft?.delivery_note_number ?? '').trim()) {
        payload.delivery_note_number = String(draft.delivery_note_number).trim()
    }
    if (String(draft?.shipping_carrier ?? '').trim()) {
        payload.shipping_carrier = String(draft.shipping_carrier).trim()
    }
    if (String(draft?.notes ?? '').trim()) {
        payload.notes = String(draft.notes).trim()
    }

    return {
        valid: Object.keys(errors).length === 0,
        errors,
        payload,
    }
}

/**
 * Validates stock release form input (supports partial lot release) and builds canonical API payload.
 */
export function validateAndBuildStockReleasePayload({ destinationLocationId, notes, rows, clientRequestId }) {
    const errors = {}
    const destId = Number(destinationLocationId)
    if (!Number.isInteger(destId) || destId <= 0) {
        errors.destination_location_id = 'Pilih lokasi tujuan Bahan Baku yang aktif di gudang yang sama.'
    }

    const details = []
    const seenIds = new Set()

    ;(Array.isArray(rows) ? rows : []).forEach((row, idx) => {
        const rawQty = String(row.quantity ?? '').trim()
        if (!rawQty) return

        const detailId = Number(row.goods_receipt_item_detail_id)
        if (seenIds.has(detailId)) {
            errors[`details.${idx}.goods_receipt_item_detail_id`] = 'Rincian tidak boleh duplikat.'
            return
        }
        seenIds.add(detailId)

        const allowsFraction = row.allows_fraction !== false
        const parsed = parseNonNegativeDecimalInput(rawQty, { allowsFraction })
        if (!parsed.valid) {
            errors[`details.${idx}.quantity`] = parsed.error
            return
        }
        if (parsed.scaled <= 0n) {
            errors[`details.${idx}.quantity`] = 'Kuantitas pelepasan harus lebih besar dari nol.'
            return
        }

        const heldScaled = parseScaledQuantity(row.quantity_held) ?? 0n
        if (parsed.scaled > heldScaled) {
            const unitLabel = row.unit_code || row.unit_name || ''
            errors[`details.${idx}.quantity`] =
                `Kuantitas pelepasan (${formatScaledQuantity(parsed.scaled, unitLabel)}) melebihi sisa tertahan (${formatScaledQuantity(heldScaled, unitLabel)}).`
            return
        }

        details.push({
            goods_receipt_item_detail_id: detailId,
            quantity: parsed.canonical,
        })
    })

    if (details.length === 0 && Object.keys(errors).length === 0) {
        errors.details = 'Masukkan kuantitas pelepasan untuk minimal satu rincian yang sudah memiliki nomor BC.'
    }

    const payload = {
        client_request_id: String(clientRequestId || '').trim().toLowerCase(),
        destination_location_id: destId,
        details,
    }
    const trimmedNotes = String(notes ?? '').trim()
    if (trimmedNotes) {
        payload.notes = trimmedNotes
    }

    return {
        valid: Object.keys(errors).length === 0,
        errors,
        payload,
    }
}

/**
 * Summarizes BC & release state for a PO Goods Receipt (without summing across different units).
 */
export function summarizePoGoodsReceipt(receipt) {
    const items = Array.isArray(receipt?.items) ? receipt.items : []
    let totalDetails = 0
    let pendingBcCount = 0
    let assignedBcCount = 0
    let heldDetailsCount = 0
    let releasedDetailsCount = 0

    items.forEach((item) => {
        ;(item.details || []).forEach((detail) => {
            totalDetails += 1
            if (detail.customs_status === 'pending') pendingBcCount += 1
            if (detail.customs_status === 'assigned') assignedBcCount += 1
            if (hasPositiveScaled(detail.quantity_held)) heldDetailsCount += 1
            if (hasPositiveScaled(detail.quantity_released)) releasedDetailsCount += 1
        })
    })

    const activeReleases = (Array.isArray(receipt?.stock_releases) ? receipt.stock_releases : [])
        .filter((rel) => rel.status === 'posted')

    return {
        totalDetails,
        pendingBcCount,
        assignedBcCount,
        heldDetailsCount,
        releasedDetailsCount,
        activeReleaseCount: activeReleases.length,
        hasActiveRelease: activeReleases.length > 0 || releasedDetailsCount > 0,
    }
}

/**
 * Extracts and normalizes a single customs modal detail from a PO Goods Receipt detail payload,
 * preserving strict separation between supplier header BC reference and per-detail Exim BC,
 * and computing exact editability/lock reason against backend rules.
 */
export function extractCustomsModalDetailFromReceipt(receipt, detailId) {
    const targetId = Number(detailId)
    if (!receipt || !Number.isInteger(targetId) || targetId <= 0) return null

    let foundItem = null
    let foundDetail = null
    for (const item of receipt.items || []) {
        const match = (item.details || []).find((d) => Number(d.id) === targetId)
        if (match) {
            foundItem = item
            foundDetail = match
            break
        }
    }
    if (!foundDetail || !foundItem) return null

    const receiptStatus = receipt.status || 'completed'
    const hasPostedReleaseRecord = (Array.isArray(receipt.stock_releases) ? receipt.stock_releases : []).some(
        (rel) =>
            rel?.status === 'posted'
            && (Array.isArray(rel.details) ? rel.details : []).some(
                (rd) => Number(rd?.goods_receipt_item_detail_id) === targetId
            )
    )
    const hasActiveRelease = hasPositiveScaled(foundDetail.quantity_released) || hasPostedReleaseRecord
    const hasAccepted = hasPositiveScaled(foundDetail.quantity_accepted)

    let canEditCustoms = true
    let lockReason = ''
    if (receiptStatus !== 'completed') {
        canEditCustoms = false
        lockReason = 'Dokumen Goods Receipt PO sudah dibatalkan/dibalikkan sehingga nomor BC tidak dapat ditetapkan atau dikoreksi.'
    } else if (hasActiveRelease) {
        canEditCustoms = false
        lockReason = 'Rincian ini sudah memiliki pelepasan stok aktif sehingga nomor BC terkunci. Balikkan pelepasan terkait terlebih dahulu sebelum melakukan koreksi BC.'
    } else if (!hasAccepted || foundDetail.customs_status === 'not_applicable') {
        canEditCustoms = false
        lockReason = 'Rincian ini tidak memiliki kuantitas diterima baik yang memerlukan nomor BC.'
    }

    return {
        ...foundDetail,
        goods_receipt_id: receipt.id,
        grn_number: receipt.grn_number,
        receipt_status: receiptStatus,
        po_number: receipt.po_number,
        shipment_number: receipt.shipment_number,
        supplier_customs_document_number: receipt.supplier_customs_document_number ?? null,
        item_description: foundItem.item_description,
        unit_code: foundItem.unit?.code || foundDetail.unit_code || '',
        unit_name: foundItem.unit?.name || foundDetail.unit_name || '',
        can_edit_customs: canEditCustoms,
        lock_reason: lockReason,
    }
}

export function isUnknownSubmitOutcome(parsedError) {
    return Boolean(
        parsedError?.isNetworkError
        || (typeof parsedError?.status === 'number' && parsedError.status >= 500)
    )
}

const PURE_DECIMAL_DIGITS_PATTERN = /^\d+$/
const MAX_SAFE_ID_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)

function parsePositiveSafeId(raw) {
    if (typeof raw === 'number') {
        return Number.isSafeInteger(raw) && raw > 0 ? raw : null
    }
    if (typeof raw === 'string') {
        if (!PURE_DECIMAL_DIGITS_PATTERN.test(raw)) return null
        const asBigInt = BigInt(raw)
        if (asBigInt <= 0n || asBigInt > MAX_SAFE_ID_BIGINT) return null
        return Number(asBigInt)
    }
    return null
}

/**
 * Validates that a stock-release response body represents a real committed/replayed release document
 * matching the expected company, receipt, and client_request_id.
 */
export function isValidStockReleaseDocument(doc, { companyId, receiptId, clientRequestId } = {}) {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false
    if (parsePositiveSafeId(doc.id) === null) return false
    if (companyId != null) {
        const expectedCompanyId = parsePositiveSafeId(companyId)
        const actualCompanyId = parsePositiveSafeId(doc.company_id)
        if (expectedCompanyId === null || actualCompanyId !== expectedCompanyId) return false
    }
    if (receiptId != null) {
        const expectedReceiptId = parsePositiveSafeId(receiptId)
        const actualReceiptId = parsePositiveSafeId(doc.goods_receipt_id)
        if (expectedReceiptId === null || actualReceiptId !== expectedReceiptId) return false
    }
    if (clientRequestId) {
        const docUuid = String(doc.client_request_id ?? '').trim().toLowerCase()
        if (!docUuid || docUuid !== String(clientRequestId).trim().toLowerCase()) return false
    }
    if (!Array.isArray(doc.details) || doc.details.length === 0) return false
    return true
}

export function getPendingActionStorageKey({ kind, userId, companyId, resourceId }) {
    const cleanKind = String(kind ?? '').trim()
    const uid = Number(userId)
    const cid = Number(companyId)
    const rid = Number(resourceId)
    if (!cleanKind || !Number.isInteger(uid) || uid <= 0 || !Number.isInteger(cid) || cid <= 0 || !Number.isInteger(rid) || rid <= 0) {
        return null
    }
    return `${PO_GR_ACTION_SNAPSHOT_PREFIX}:${cleanKind}:u${uid}:c${cid}:r${rid}`
}

function resolveStorage(storage) {
    if (storage !== undefined) return storage
    try {
        return globalThis?.sessionStorage ?? null
    } catch {
        return null
    }
}

export function savePendingActionSnapshot(context, payload, storage) {
    const key = getPendingActionStorageKey(context)
    if (!key) return { ok: false, snapshot: null, error: 'Konteks akun, perusahaan, atau dokumen tidak valid.' }

    const store = resolveStorage(storage)
    if (!store || typeof store.setItem !== 'function') {
        return { ok: false, snapshot: null, error: 'sessionStorage tidak tersedia.' }
    }

    const clientRequestId = String(payload?.client_request_id ?? '').trim()
    if (!clientRequestId) {
        return { ok: false, snapshot: null, error: 'client_request_id wajib tersedia untuk pemulihan.' }
    }

    const snapshot = {
        kind: String(context.kind),
        userId: Number(context.userId),
        companyId: Number(context.companyId),
        resourceId: Number(context.resourceId),
        savedAt: new Date().toISOString(),
        payload: JSON.parse(JSON.stringify(payload)),
    }

    try {
        const serialized = JSON.stringify(snapshot)
        store.setItem(key, serialized)
        if (typeof store.getItem === 'function' && store.getItem(key) !== serialized) {
            return { ok: false, snapshot: null, error: 'Snapshot gagal diverifikasi di sessionStorage.' }
        }
        return { ok: true, snapshot, error: '' }
    } catch (err) {
        return { ok: false, snapshot: null, error: err?.message || 'Gagal menyimpan snapshot pemulihan.' }
    }
}

export function loadPendingActionSnapshot(context, storage) {
    const key = getPendingActionStorageKey(context)
    if (!key) return null

    const store = resolveStorage(storage)
    if (!store || typeof store.getItem !== 'function') return null

    try {
        const raw = store.getItem(key)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        if (
            !parsed
            || parsed.kind !== String(context.kind)
            || Number(parsed.userId) !== Number(context.userId)
            || Number(parsed.companyId) !== Number(context.companyId)
            || Number(parsed.resourceId) !== Number(context.resourceId)
            || !parsed.payload
            || typeof parsed.payload.client_request_id !== 'string'
            || !parsed.payload.client_request_id.trim()
        ) {
            return null
        }
        if (String(context.kind) === 'stock_release') {
            const destId = Number(parsed.payload.destination_location_id)
            if (
                !Number.isInteger(destId)
                || destId <= 0
                || !Array.isArray(parsed.payload.details)
                || parsed.payload.details.length === 0
            ) {
                return null
            }
        }
        return parsed
    } catch {
        return null
    }
}

export function clearPendingActionSnapshot(context, options = {}, storage) {
    const key = getPendingActionStorageKey(context)
    if (!key) return false

    const store = resolveStorage(storage)
    if (!store || typeof store.removeItem !== 'function') return false

    const expectedClientRequestId = options?.expectedClientRequestId ?? null
    if (expectedClientRequestId && typeof store.getItem === 'function') {
        try {
            const raw = store.getItem(key)
            if (!raw) return false
            const parsed = JSON.parse(raw)
            if (parsed?.payload?.client_request_id !== expectedClientRequestId) {
                return false
            }
        } catch {
            // Fall through to remove corrupted entry
        }
    }

    try {
        store.removeItem(key)
        return true
    } catch {
        return false
    }
}

export function formatDetailQuantity(value, unitCode = '', unitName = '') {
    return formatStockQuantity(value, unitCode || unitName || '')
}
