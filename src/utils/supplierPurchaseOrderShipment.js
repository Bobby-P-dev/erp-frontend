import { formatStockQuantity, normalizeQuantityInput } from './stockQuantity.js'
import { isPureServicePo, hasUnclassifiedLines } from './purchaseOrderDestination.js'

const DECIMAL_4_PATTERN = /^(\d{1,14})(?:\.(\d{1,4}))?$/
const SCALE_FACTOR = 10000n

export const PENDING_SHIPMENT_STORAGE_PREFIX = 'supplierPortal.poShipment.pending.v1'

/**
 * Parses a positive/zero canonical dot-decimal string (e.g. "50.0000", "12.5", "0")
 * into exact scale-4 BigInt units without IEEE-754 floating point arithmetic.
 */
export function parseScaledQuantity(raw) {
    const text = String(raw ?? '').trim()
    const match = DECIMAL_4_PATTERN.exec(text)
    if (!match) return null
    const whole = BigInt(match[1])
    const fraction = BigInt((match[2] || '').padEnd(4, '0'))
    return whole * SCALE_FACTOR + fraction
}

/**
 * Converts exact scale-4 BigInt units back into a canonical 4-decimal string (e.g. "30.0000").
 */
export function scaledToCanonicalString(scaled) {
    if (typeof scaled !== 'bigint' || scaled < 0n) return '0.0000'
    const whole = scaled / SCALE_FACTOR
    const fraction = (scaled % SCALE_FACTOR).toString().padStart(4, '0')
    return `${whole.toString()}.${fraction}`
}

/**
 * Formats exact scale-4 BigInt units into Indonesian display text (e.g. "12,5 kg").
 */
export function formatScaledQuantity(scaled, unitLabel = '') {
    return formatStockQuantity(scaledToCanonicalString(scaled), unitLabel)
}

/**
 * Returns whether a PO line requires whole integer quantities (pcs rule mirrors backend).
 */
export function lineAllowsFraction(line) {
    const code = String(line?.unit_code || line?.unit?.code || '').trim().toLowerCase()
    const name = String(line?.unit_name || line?.unit?.name || '').trim().toLowerCase()
    if (code === 'pcs' || name === 'pcs' || name === 'pieces') return false
    return true
}

/**
 * Extracts goods lines from server shipment summary that still have remaining shippable quantity > 0.
 */
export function getShippableLines(summary) {
    const lines = Array.isArray(summary?.lines) ? summary.lines : []
    return lines.filter((line) => {
        if (line.fulfillment_type !== 'goods') return false
        const remaining = parseScaledQuantity(line.remaining_quantity)
        return remaining !== null && remaining > 0n
    })
}

/**
 * Evaluates whether the supplier can open "Catat Pengiriman" per Fase 3 backend contract.
 */
export function evaluateShipmentEligibility(po, historyState) {
    if (!po) {
        return { canRecord: false, shippableLines: [], reason: 'Data Purchase Order belum tersedia.' }
    }

    if (isPureServicePo(po)) {
        return {
            canRecord: false,
            shippableLines: [],
            reason: 'PO jasa murni mengikuti alur jasa dan tidak memerlukan pencatatan pengiriman barang.',
        }
    }

    if (!historyState?.loaded || historyState?.loading || historyState?.error) {
        return {
            canRecord: false,
            shippableLines: [],
            reason: historyState?.error
                ? 'Muat ulang riwayat pengiriman terlebih dahulu sebelum mencatat pengiriman.'
                : 'Memuat data sisa kirim dan riwayat pengiriman…',
        }
    }

    const summary = historyState.data?.summary || po.shipping_summary || null
    const destination = historyState.data?.receiving_destination || po.receiving_destination_snapshot || po.receiving_destination || null

    if (hasUnclassifiedLines(po) || Number(summary?.unclassified_line_count || 0) > 0) {
        return {
            canRecord: false,
            shippableLines: [],
            reason: 'Sebagian baris PO belum terklasifikasi. Silakan hubungi tim Purchasing sebelum mencatat pengiriman.',
        }
    }

    if (!['acknowledged', 'partially_received'].includes(po.status)) {
        if (['issued', 'approved'].includes(po.status)) {
            return {
                canRecord: false,
                shippableLines: [],
                reason: 'Konfirmasi kesanggupan pesanan (PO) terlebih dahulu agar tombol Catat Pengiriman aktif.',
            }
        }
        if (po.status === 'completed') {
            return { canRecord: false, shippableLines: [], reason: 'Pesanan pembelian ini telah selesai.' }
        }
        if (po.status === 'cancelled') {
            return { canRecord: false, shippableLines: [], reason: 'Pesanan pembelian ini telah dibatalkan.' }
        }
        return {
            canRecord: false,
            shippableLines: [],
            reason: 'Pencatatan pengiriman hanya tersedia untuk PO yang sudah dikonfirmasi atau diterima sebagian.',
        }
    }

    if (po.needs_destination_verification || !destination || !destination.location_id) {
        return {
            canRecord: false,
            shippableLines: [],
            reason: 'Tujuan penerimaan gudang belum ditetapkan atau belum diverifikasi. Silakan hubungi tim Purchasing.',
        }
    }

    const shippableLines = getShippableLines(summary)
    if (!shippableLines.length) {
        return {
            canRecord: false,
            shippableLines: [],
            reason: 'Seluruh material pada PO ini sudah tercatat dikirim lengkap (sisa kirim 0).',
        }
    }

    return { canRecord: true, shippableLines, reason: '' }
}

/**
 * Validates the 3-step supplier shipment form using pure BigInt scale-4 arithmetic (no float math).
 *
 * @param {{
 *   header: { delivery_note_number: string, customs_document_number?: string, shipping_carrier?: string, tracking_number?: string, shipped_at?: string, estimated_arrival_date?: string, notes?: string },
 *   lineInputs: Array<{ purchase_order_item_id: number, selected: boolean, quantity_input: string, notes?: string, lots: Array<{ lot_number: string, quantity_input: string, manufacture_date?: string, expiry_date?: string, notes?: string }> }>,
 *   shippableLines: Array<object>
 * }} input
 */
export function validateShipmentForm({ header, lineInputs, shippableLines }) {
    const errors = {}
    const lineErrors = {}
    const byId = new Map((shippableLines || []).map((line) => [Number(line.purchase_order_item_id), line]))

    const deliveryNote = String(header?.delivery_note_number ?? '').trim()
    if (!deliveryNote) {
        errors.delivery_note_number = 'Nomor surat jalan wajib diisi.'
    } else if (deliveryNote.length > 100) {
        errors.delivery_note_number = 'Nomor surat jalan maksimal 100 karakter.'
    }

    const customsNumber = String(header?.customs_document_number ?? '').trim()
    if (customsNumber.length > 100) {
        errors.customs_document_number = 'Nomor BC referensi maksimal 100 karakter.'
    }

    const carrier = String(header?.shipping_carrier ?? '').trim()
    if (carrier.length > 100) {
        errors.shipping_carrier = 'Nama ekspedisi maksimal 100 karakter.'
    }

    const tracking = String(header?.tracking_number ?? '').trim()
    if (tracking.length > 100) {
        errors.tracking_number = 'Nomor resi maksimal 100 karakter.'
    }

    const headerNotes = String(header?.notes ?? '').trim()
    if (headerNotes.length > 2000) {
        errors.notes = 'Catatan pengiriman maksimal 2.000 karakter.'
    }

    const selectedInputs = (lineInputs || []).filter((entry) => entry.selected)
    if (!selectedInputs.length) {
        errors.items = 'Pilih minimal satu material barang yang akan dikirim.'
    }

    const validatedItems = []

    for (const entry of selectedInputs) {
        const lineId = Number(entry.purchase_order_item_id)
        const serverLine = byId.get(lineId)
        if (!serverLine) continue

        const unitLabel = serverLine.unit_code || serverLine.unit_name || ''
        const allowsFraction = lineAllowsFraction(serverLine)
        const remainingScaled = parseScaledQuantity(serverLine.remaining_quantity) ?? 0n
        const entryErr = { quantity: '', lotsSummary: '', lots: {} }

        const qtyNorm = normalizeQuantityInput(String(entry.quantity_input ?? ''), { allowsFraction })
        let lineScaled = null

        if (!qtyNorm.valid) {
            entryErr.quantity = qtyNorm.error
        } else {
            lineScaled = parseScaledQuantity(qtyNorm.scaled)
            if (lineScaled === null || lineScaled <= 0n) {
                entryErr.quantity = 'Jumlah kirim harus lebih besar dari nol.'
            } else if (lineScaled > remainingScaled) {
                entryErr.quantity = `Jumlah kirim melebihi sisa kirim (${formatScaledQuantity(remainingScaled, unitLabel)}).`
            }
        }

        const rawLots = Array.isArray(entry.lots) ? entry.lots : []
        const validatedLots = []

        if (rawLots.length > 0) {
            const seenLotNumbers = new Set()
            let lotTotalScaled = 0n
            let allLotsValid = true

            rawLots.forEach((lot, lotIdx) => {
                const lErr = {}
                const lotNumber = String(lot?.lot_number ?? '').trim()
                if (!lotNumber) {
                    lErr.lot_number = 'Nomor lot wajib diisi.'
                    allLotsValid = false
                } else if (lotNumber.length > 100) {
                    lErr.lot_number = 'Nomor lot maksimal 100 karakter.'
                    allLotsValid = false
                } else {
                    const key = lotNumber.toLowerCase()
                    if (seenLotNumbers.has(key)) {
                        lErr.lot_number = 'Nomor lot tidak boleh duplikat pada material yang sama.'
                        allLotsValid = false
                    } else {
                        seenLotNumbers.add(key)
                    }
                }

                const lotQtyNorm = normalizeQuantityInput(String(lot?.quantity_input ?? ''), { allowsFraction })
                let lotScaled = null
                if (!lotQtyNorm.valid) {
                    lErr.quantity = lotQtyNorm.error
                    allLotsValid = false
                } else {
                    lotScaled = parseScaledQuantity(lotQtyNorm.scaled)
                    if (lotScaled === null || lotScaled <= 0n) {
                        lErr.quantity = 'Jumlah lot harus lebih besar dari nol.'
                        allLotsValid = false
                    } else {
                        lotTotalScaled += lotScaled
                    }
                }

                if (Object.keys(lErr).length > 0) {
                    entryErr.lots[lotIdx] = lErr
                } else {
                    const lotPayload = {
                        lot_number: lotNumber,
                        quantity: lotQtyNorm.scaled,
                    }
                    if (lot?.manufacture_date) lotPayload.manufacture_date = lot.manufacture_date
                    if (lot?.expiry_date) lotPayload.expiry_date = lot.expiry_date
                    const lNotes = String(lot?.notes ?? '').trim()
                    if (lNotes) lotPayload.notes = lNotes
                    validatedLots.push(lotPayload)
                }
            })

            if (allLotsValid && lineScaled !== null && lotTotalScaled !== lineScaled) {
                entryErr.lotsSummary = `Total kuantitas lot (${formatScaledQuantity(lotTotalScaled, unitLabel)}) harus sama persis dengan jumlah kirim (${formatScaledQuantity(lineScaled, unitLabel)}).`
            }
        }

        const hasLineError = Boolean(entryErr.quantity || entryErr.lotsSummary || Object.keys(entryErr.lots).length > 0)
        if (hasLineError) {
            lineErrors[lineId] = entryErr
        } else {
            const itemPayload = {
                purchase_order_item_id: lineId,
                unit_id: Number(serverLine.unit_id),
                quantity_shipped: qtyNorm.scaled,
                _meta: {
                    item_name: serverLine.item_name,
                    unit_label: unitLabel,
                },
            }
            const itemNotes = String(entry.notes ?? '').trim()
            if (itemNotes) itemPayload.notes = itemNotes
            if (validatedLots.length > 0) itemPayload.lots = validatedLots
            validatedItems.push(itemPayload)
        }
    }

    const valid = Object.keys(errors).length === 0 && Object.keys(lineErrors).length === 0 && validatedItems.length > 0

    return {
        valid,
        errors,
        lineErrors,
        validatedItems,
    }
}

/**
 * Builds the exact Phase 3 POST /shipments payload (strips UI-only _meta fields).
 */
export function buildShipmentPayload({ clientRequestId, header, validatedItems }) {
    const payload = {
        client_request_id: String(clientRequestId).trim().toLowerCase(),
        delivery_note_number: String(header?.delivery_note_number ?? '').trim(),
        items: (validatedItems || []).map(({ _meta, ...item }) => item),
    }

    const customs = String(header?.customs_document_number ?? '').trim()
    if (customs) payload.customs_document_number = customs

    const carrier = String(header?.shipping_carrier ?? '').trim()
    if (carrier) payload.shipping_carrier = carrier

    const tracking = String(header?.tracking_number ?? '').trim()
    if (tracking) payload.tracking_number = tracking

    if (header?.shipped_at) payload.shipped_at = header.shipped_at
    if (header?.estimated_arrival_date) payload.estimated_arrival_date = header.estimated_arrival_date

    const notes = String(header?.notes ?? '').trim()
    if (notes) payload.notes = notes

    return payload
}

/**
 * Storage key for unconfirmed shipment retry snapshot, strictly isolated per account and PO ID.
 */
export function getPendingShipmentStorageKey(accountKey, poId) {
    const cleanAccount = String(accountKey ?? '').trim()
    const cleanPo = Number(poId)
    if (!cleanAccount || !Number.isInteger(cleanPo) || cleanPo <= 0) return null
    return `${PENDING_SHIPMENT_STORAGE_PREFIX}:a${cleanAccount}:po${cleanPo}`
}

export function isValidPendingShipmentSnapshot(snapshot, expectedPoId) {
    if (!snapshot || typeof snapshot !== 'object') return false
    if (Number(snapshot.poId) !== Number(expectedPoId)) return false
    const payload = snapshot.payload
    if (!payload || typeof payload !== 'object') return false
    if (typeof payload.client_request_id !== 'string' || !payload.client_request_id.trim()) return false
    if (typeof payload.delivery_note_number !== 'string' || !payload.delivery_note_number.trim()) return false
    if (!Array.isArray(payload.items) || payload.items.length === 0) return false
    return payload.items.every((item) =>
        Number.isInteger(Number(item?.purchase_order_item_id))
        && Number(item.purchase_order_item_id) > 0
        && Number.isInteger(Number(item?.unit_id))
        && Number(item.unit_id) > 0
        && parseScaledQuantity(item?.quantity_shipped) !== null
    )
}

/**
 * Safely resolves sessionStorage (catching SecurityError on getter access in restricted contexts).
 */
export function resolveSessionStorage(storageOverride = undefined) {
    if (storageOverride !== undefined) {
        if (!storageOverride || typeof storageOverride.getItem !== 'function' || typeof storageOverride.setItem !== 'function') {
            return {
                ok: false,
                storage: null,
                reason: 'Penyimpanan sesi browser (sessionStorage) tidak tersedia. Pengiriman dibatalkan sebelum dikirim ke server untuk mencegah risiko duplikasi.',
            }
        }
        return { ok: true, storage: storageOverride, reason: '' }
    }

    try {
        const candidate = typeof globalThis !== 'undefined' ? globalThis.sessionStorage : null
        if (!candidate || typeof candidate.getItem !== 'function' || typeof candidate.setItem !== 'function') {
            return {
                ok: false,
                storage: null,
                reason: 'Penyimpanan sesi browser (sessionStorage) tidak tersedia. Pengiriman dibatalkan sebelum dikirim ke server untuk mencegah risiko duplikasi.',
            }
        }
        return { ok: true, storage: candidate, reason: '' }
    } catch {
        return {
            ok: false,
            storage: null,
            reason: 'Browser memblokir akses sessionStorage sehingga ID transaksi tidak dapat disimpan sebelum dikirim. Aktifkan penyimpanan sesi lalu coba kirim lagi.',
        }
    }
}

export function savePendingShipmentSnapshot(accountKey, poId, payload, itemMetaMap = {}, storageOverride = undefined) {
    const key = getPendingShipmentStorageKey(accountKey, poId)
    if (!key) {
        return {
            ok: false,
            key: null,
            record: null,
            reason: 'Konteks akun atau ID PO tidak valid untuk menyimpan snapshot pengiriman.',
        }
    }

    const resolved = resolveSessionStorage(storageOverride)
    if (!resolved.ok || !resolved.storage) {
        return {
            ok: false,
            key,
            record: null,
            reason: resolved.reason,
        }
    }

    const record = {
        poId: Number(poId),
        savedAt: new Date().toISOString(),
        payload,
        itemMeta: itemMetaMap,
    }

    try {
        resolved.storage.setItem(key, JSON.stringify(record))
        return { ok: true, key, record, reason: '' }
    } catch {
        return {
            ok: false,
            key,
            record: null,
            reason: 'Gagal menyimpan snapshot transaksi ke sessionStorage (kuota penuh atau diblokir browser). Data form Anda tetap aman dan belum dikirim ke server—silakan coba kirim lagi.',
        }
    }
}

export function loadPendingShipmentSnapshot(accountKey, poId, storageOverride = undefined) {
    const key = getPendingShipmentStorageKey(accountKey, poId)
    if (!key) return null
    const resolved = resolveSessionStorage(storageOverride)
    if (!resolved.ok || !resolved.storage) return null
    try {
        const raw = resolved.storage.getItem(key)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        if (!isValidPendingShipmentSnapshot(parsed, poId)) {
            try {
                resolved.storage.removeItem(key)
            } catch {
                // ignore
            }
            return null
        }
        return parsed
    } catch {
        return null
    }
}

/**
 * Removes pending snapshot for (accountKey, poId).
 * When expectedClientRequestId is provided, deletes ONLY if the stored snapshot owns that exact UUID.
 */
export function clearPendingShipmentSnapshot(accountKey, poId, expectedClientRequestId = null, storageOverride = undefined) {
    let targetUuid = expectedClientRequestId
    let storageArg = storageOverride
    if (targetUuid && typeof targetUuid === 'object') {
        storageArg = targetUuid
        targetUuid = null
    }

    const key = getPendingShipmentStorageKey(accountKey, poId)
    if (!key) return false
    const resolved = resolveSessionStorage(storageArg)
    if (!resolved.ok || !resolved.storage) return false

    try {
        if (typeof targetUuid === 'string' && targetUuid.trim()) {
            const raw = resolved.storage.getItem(key)
            if (!raw) return false
            try {
                const parsed = JSON.parse(raw)
                const storedUuid = String(parsed?.payload?.client_request_id ?? '').trim().toLowerCase()
                if (storedUuid && storedUuid !== targetUuid.trim().toLowerCase()) {
                    return false
                }
            } catch {
                // corrupt snapshot; fall through and clean
            }
        }
        resolved.storage.removeItem(key)
        return true
    } catch {
        return false
    }
}

const STRICT_DECIMAL_DIGITS_PATTERN = /^[0-9]+$/
const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)

/**
 * Strictly parses a positive integer shipment ID within JavaScript safe integer range (1 .. Number.MAX_SAFE_INTEGER).
 * Accepts only safe positive integer numbers or pure decimal-digit strings within safe integer range.
 * Rejects booleans, arrays, objects, empty strings, whitespace/signs, zero, negative numbers, floats, scientific notation ("1e2"), and unsafe integers.
 */
export function parseValidShipmentId(raw) {
    if (typeof raw === 'number') {
        return Number.isSafeInteger(raw) && raw > 0 ? raw : null
    }
    if (typeof raw === 'string') {
        if (!STRICT_DECIMAL_DIGITS_PATTERN.test(raw)) return null
        const big = BigInt(raw)
        if (big < 1n || big > MAX_SAFE_INTEGER_BIGINT) return null
        return Number(big)
    }
    return null
}

/**
 * Extracts a strictly validated positive safe integer shipment ID from POST /shipments response (201 or 200 replay).
 */
export function extractValidShipmentId(response) {
    const raw = response?.data?.id !== undefined
        ? response.data.id
        : response?.data?.shipment?.id
    return parseValidShipmentId(raw)
}

function normOptionalText(val) {
    const text = String(val ?? '').trim()
    return text === '' ? null : text
}

function normDateOnly(val) {
    const text = String(val ?? '').trim()
    if (!text) return null
    return text.slice(0, 10)
}

/**
 * Reconciles a pending snapshot against loaded GET /shipments history for the active PO.
 * Returns:
 * - { status: 'not_found' } when no shipment with matching client_request_id exists
 * - { status: 'confirmed', shipment } when ID is valid and all payload fields match history
 * - { status: 'insufficient', shipment, message } when history matches UUID but lacks full fields to prove payload equality
 * - { status: 'conflict', shipment, message } when UUID matches but payload fields differ
 */
export function matchPendingSnapshotWithHistory(snapshot, historyData) {
    const targetUuid = String(snapshot?.payload?.client_request_id ?? '').trim().toLowerCase()
    const shipments = Array.isArray(historyData?.shipments) ? historyData.shipments : null
    if (!targetUuid || !shipments) {
        return { status: 'not_found' }
    }

    const shipment = shipments.find(
        (s) => String(s?.client_request_id ?? '').trim().toLowerCase() === targetUuid
    )
    if (!shipment) {
        return { status: 'not_found' }
    }

    const idNum = parseValidShipmentId(shipment.id)
    if (idNum === null) {
        return {
            status: 'insufficient',
            shipment,
            message: 'Riwayat memuat kiriman dengan ID transaksi sama, namun ID dokumen tidak valid. Gunakan Coba Lagi untuk konfirmasi.',
        }
    }

    const payload = snapshot.payload

    if (normOptionalText(shipment.delivery_note_number) !== normOptionalText(payload.delivery_note_number)) {
        return {
            status: 'conflict',
            shipment,
            message: `Konflik transaksi: ID permintaan sudah tercatat pada ${shipment.shipment_number || `kiriman #${idNum}`} dengan nomor surat jalan berbeda.`,
        }
    }

    if (normOptionalText(shipment.customs_document_number) !== normOptionalText(payload.customs_document_number)) {
        return {
            status: 'conflict',
            shipment,
            message: `Konflik transaksi: ID permintaan sudah tercatat pada ${shipment.shipment_number || `kiriman #${idNum}`} dengan nomor BC referensi berbeda.`,
        }
    }

    if (normOptionalText(shipment.shipping_carrier) !== normOptionalText(payload.shipping_carrier)
        || normOptionalText(shipment.tracking_number) !== normOptionalText(payload.tracking_number)
        || normDateOnly(shipment.estimated_arrival_date) !== normDateOnly(payload.estimated_arrival_date)
        || normOptionalText(shipment.notes) !== normOptionalText(payload.notes)) {
        return {
            status: 'conflict',
            shipment,
            message: `Konflik transaksi: ID permintaan sudah tercatat pada ${shipment.shipment_number || `kiriman #${idNum}`} dengan detail pengiriman berbeda.`,
        }
    }

    if (payload.shipped_at && normDateOnly(shipment.shipped_at) !== normDateOnly(payload.shipped_at)) {
        return {
            status: 'conflict',
            shipment,
            message: `Konflik transaksi: ID permintaan sudah tercatat pada ${shipment.shipment_number || `kiriman #${idNum}`} dengan tanggal kirim berbeda.`,
        }
    }

    if (!Array.isArray(shipment.items)) {
        return {
            status: 'insufficient',
            shipment,
            message: `Riwayat menemukan ${shipment.shipment_number || `kiriman #${idNum}`} dengan ID transaksi yang sama, tetapi rincian item belum lengkap untuk memastikan isi identik. Klik Coba Lagi untuk konfirmasi replay.`,
        }
    }

    const payloadItems = Array.isArray(payload.items) ? payload.items : []
    if (shipment.items.length !== payloadItems.length) {
        return {
            status: 'conflict',
            shipment,
            message: `Konflik transaksi: jumlah baris material pada ${shipment.shipment_number || `kiriman #${idNum}`} berbeda dengan payload Anda.`,
        }
    }

    const historyByLineId = new Map(shipment.items.map((it) => [Number(it.purchase_order_item_id), it]))
    for (const pItem of payloadItems) {
        const hItem = historyByLineId.get(Number(pItem.purchase_order_item_id))
        if (!hItem) {
            return {
                status: 'conflict',
                shipment,
                message: `Konflik transaksi: material pada ${shipment.shipment_number || `kiriman #${idNum}`} tidak cocok dengan payload Anda.`,
            }
        }

        if (hItem.unit_id !== undefined && hItem.unit_id !== null && Number(hItem.unit_id) !== Number(pItem.unit_id)) {
            return {
                status: 'conflict',
                shipment,
                message: `Konflik transaksi: satuan material pada ${shipment.shipment_number || `kiriman #${idNum}`} tidak cocok dengan payload Anda.`,
            }
        }

        const pQty = parseScaledQuantity(pItem.quantity_shipped)
        const hQty = parseScaledQuantity(hItem.quantity_shipped)
        if (pQty === null || hQty === null || pQty !== hQty) {
            return {
                status: 'conflict',
                shipment,
                message: `Konflik transaksi: jumlah kirim pada ${shipment.shipment_number || `kiriman #${idNum}`} berbeda dengan payload Anda.`,
            }
        }

        if (normOptionalText(hItem.notes) !== normOptionalText(pItem.notes)) {
            return {
                status: 'conflict',
                shipment,
                message: `Konflik transaksi: catatan material pada ${shipment.shipment_number || `kiriman #${idNum}`} berbeda dengan payload Anda.`,
            }
        }

        const pLots = Array.isArray(pItem.lots) ? pItem.lots : []
        if (!Array.isArray(hItem.lots)) {
            if (pLots.length > 0) {
                return {
                    status: 'insufficient',
                    shipment,
                    message: `Riwayat menemukan ${shipment.shipment_number || `kiriman #${idNum}`} dengan ID transaksi yang sama, tetapi rincian lot belum tersedia untuk verifikasi. Klik Coba Lagi untuk konfirmasi replay.`,
                }
            }
            continue
        }

        if (hItem.lots.length !== pLots.length) {
            return {
                status: 'conflict',
                shipment,
                message: `Konflik transaksi: jumlah lot pada ${shipment.shipment_number || `kiriman #${idNum}`} berbeda dengan payload Anda.`,
            }
        }

        const hLotsByNumber = new Map(
            hItem.lots.map((l) => [String(l?.lot_number ?? '').trim().toLowerCase(), l])
        )
        for (const pLot of pLots) {
            const hLot = hLotsByNumber.get(String(pLot?.lot_number ?? '').trim().toLowerCase())
            if (!hLot) {
                return {
                    status: 'conflict',
                    shipment,
                    message: `Konflik transaksi: nomor lot pada ${shipment.shipment_number || `kiriman #${idNum}`} berbeda dengan payload Anda.`,
                }
            }
            const pLotQty = parseScaledQuantity(pLot.quantity)
            const hLotQty = parseScaledQuantity(hLot.quantity)
            if (pLotQty === null || hLotQty === null || pLotQty !== hLotQty
                || normDateOnly(hLot.manufacture_date) !== normDateOnly(pLot.manufacture_date)
                || normDateOnly(hLot.expiry_date) !== normDateOnly(pLot.expiry_date)
                || normOptionalText(hLot.notes) !== normOptionalText(pLot.notes)) {
                return {
                    status: 'conflict',
                    shipment,
                    message: `Konflik transaksi: rincian lot pada ${shipment.shipment_number || `kiriman #${idNum}`} berbeda dengan payload Anda.`,
                }
            }
        }
    }

    return {
        status: 'confirmed',
        shipment,
        message: `Pengiriman ${shipment.shipment_number || `#${idNum}`} terkonfirmasi sudah tersimpan di riwayat PO.`,
    }
}

/**
 * Classifies POST /shipments errors for retry, 409 conflict, 422 mapping, and 403/404 handling.
 */
export function parseShipmentSubmitError(error) {
    const status = error?.response?.status ?? null
    const data = error?.response?.data && typeof error.response.data === 'object' ? error.response.data : {}
    const rawErrors = data?.errors && typeof data.errors === 'object' ? data.errors : {}
    const fieldErrors = {}

    for (const [key, val] of Object.entries(rawErrors)) {
        const first = Array.isArray(val) ? val[0] : val
        if (first) fieldErrors[key] = first
    }

    const isNetworkError = !error?.response
    const isServerError = typeof status === 'number' && status >= 500
    const isUnknownOutcome = isNetworkError || isServerError
    const isConflict = status === 409
    const isValidation = status === 422
    const isForbidden = status === 403
    const isNotFound = status === 404

    const firstFieldError = Object.values(fieldErrors)[0] || ''
    let message = firstFieldError || data?.message || ''
    if (!message) {
        if (isNetworkError) {
            message = 'Koneksi terputus atau timeout sebelum respons server diterima. Klik Coba lagi untuk mengirim ulang dengan ID transaksi yang sama tanpa duplikasi.'
        } else if (isServerError) {
            message = 'Server mengalami gangguan (5xx) dan hasil pencatatan belum terkonfirmasi. Klik Coba lagi menggunakan ID transaksi yang sama.'
        } else if (isConflict) {
            message = 'Terjadi konflik ID transaksi (409). Riwayat pengiriman telah dimuat ulang untuk memastikan status kiriman terakhir.'
        } else {
            message = 'Gagal mencatat pengiriman PO.'
        }
    }

    const shouldRefreshRemaining = isValidation && Object.keys(fieldErrors).some((k) =>
        k === 'items'
        || k.startsWith('items.')
        || k === 'purchase_order'
        || k === 'receiving_destination'
    )

    return {
        status,
        message,
        fieldErrors,
        isNetworkError,
        isServerError,
        isUnknownOutcome,
        isConflict,
        isValidation,
        isForbidden,
        isNotFound,
        shouldRefreshRemaining,
    }
}
