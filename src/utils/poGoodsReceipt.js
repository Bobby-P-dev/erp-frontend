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

export const QC_REQUIREMENT_STATUS_META = {
    required: { label: 'Wajib QC', tone: 'blue' },
    not_required: { label: 'Tanpa QC', tone: 'slate' },
    unverified: { label: 'Belum diverifikasi', tone: 'amber' },
    not_applicable: { label: 'Non-Stok', tone: 'slate' },
}

export const QC_STAGE_META = {
    receiving_held: { label: 'Tertahan di Penerimaan', shortLabel: 'Penerimaan', tone: 'slate' },
    qc_pending: { label: 'Menunggu Inspeksi QC', shortLabel: 'Menunggu QC', tone: 'amber' },
    qc_passed: { label: 'Lulus QC (Menunggu Putaway)', shortLabel: 'Lulus QC', tone: 'blue' },
    quarantine_held: { label: 'Karantina (Gagal QC)', shortLabel: 'Karantina', tone: 'rose' },
    released: { label: 'Sudah Dilepas ke Bahan Baku', shortLabel: 'Dilepas', tone: 'emerald' },
    supplier_returned: { label: 'Dikembalikan ke Supplier', shortLabel: 'Retur Supplier', tone: 'rose' },
}

export function getPostingStatusMeta(postingStatus) {
    return POSTING_STATUS_META[postingStatus] || { label: postingStatus || '—', tone: 'slate' }
}

export function getCustomsStatusMeta(customsStatus) {
    return CUSTOMS_STATUS_META[customsStatus] || { label: customsStatus || '—', tone: 'slate' }
}

export function getQcRequirementStatus(detail) {
    if (!detail) return 'not_applicable'
    if (detail.qc_requirement_status && QC_REQUIREMENT_STATUS_META[detail.qc_requirement_status]) {
        return detail.qc_requirement_status
    }
    if (!detail.is_stock_tracked) return 'not_applicable'
    if (Object.prototype.hasOwnProperty.call(detail, 'qc_required')) {
        if (detail.qc_required === null || detail.qc_required === undefined) return 'unverified'
        return detail.qc_required ? 'required' : 'not_required'
    }
    return 'not_required'
}

export function getQcRequirementMeta(detailOrStatus) {
    const status = typeof detailOrStatus === 'string'
        ? detailOrStatus
        : getQcRequirementStatus(detailOrStatus)
    return QC_REQUIREMENT_STATUS_META[status] || { label: 'Belum diverifikasi', tone: 'amber' }
}

export function getQcStageMeta(stage) {
    return QC_STAGE_META[stage] || { label: stage || '—', shortLabel: stage || '—', tone: 'slate' }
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

export function filterActiveLocationsByType(locations, warehouseId, type) {
    return (Array.isArray(locations) ? locations : []).filter((loc) => {
        if (!loc?.is_active) return false
        if (type && loc.type !== type) return false
        if (warehouseId != null && loc.warehouse_id != null && Number(loc.warehouse_id) !== Number(warehouseId)) {
            return false
        }
        return true
    })
}

export function filterActiveRawMaterialLocations(locations, warehouseId) {
    return filterActiveLocationsByType(locations, warehouseId, 'raw_material')
}

export function filterActiveQualityControlLocations(locations, warehouseId) {
    return filterActiveLocationsByType(locations, warehouseId, 'quality_control')
}

export function filterActiveQuarantineLocations(locations, warehouseId) {
    return filterActiveLocationsByType(locations, warehouseId, 'quarantine')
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
 * When `includePayload` is supplied (from a pending recovery snapshot), items and supplier lots
 * referenced by that payload are retained even if server `remaining_quantity` is now `0.0000`.
 */
export function buildInitialReceiptItems(shipmentSummary, { includePayload = null } = {}) {
    const items = Array.isArray(shipmentSummary) ? shipmentSummary : []
    const savedItemIds = new Set()
    const savedLotIdsByItemId = new Map()
    if (includePayload && Array.isArray(includePayload.items)) {
        for (const savedItem of includePayload.items) {
            const shipItemId = Number(savedItem?.purchase_order_shipment_item_id)
            if (!Number.isInteger(shipItemId) || shipItemId <= 0) continue
            savedItemIds.add(shipItemId)
            const lotSet = new Set()
            for (const d of Array.isArray(savedItem.details) ? savedItem.details : []) {
                const lotId = Number(d?.purchase_order_shipment_item_lot_id)
                if (Number.isInteger(lotId) && lotId > 0) lotSet.add(lotId)
            }
            savedLotIdsByItemId.set(shipItemId, lotSet)
        }
    }

    return items
        .filter((item) =>
            hasPositiveScaled(item.remaining_quantity)
            || savedItemIds.has(Number(item.purchase_order_shipment_item_id))
        )
        .map((item) => {
            const shipItemId = Number(item.purchase_order_shipment_item_id)
            const savedLotIds = savedLotIdsByItemId.get(shipItemId) || new Set()
            const lots = Array.isArray(item.lots) ? item.lots : []
            const hasSupplierLots = Boolean(item.has_supplier_lots && lots.length > 0)
            const details = hasSupplierLots
                ? lots
                    .filter((lot) =>
                        hasPositiveScaled(lot.remaining_quantity)
                        || savedLotIds.has(Number(lot.purchase_order_shipment_item_lot_id))
                    )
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
 * Returns the exact scale-4 canonical allocation quantity for a detail in a given stage
 * (optionally narrowed to a specific warehouse_location_id).
 */
export function getDetailStageAllocationQuantity(detail, stage, warehouseLocationId = null) {
    const allocs = Array.isArray(detail?.stock_allocations) ? detail.stock_allocations : null
    if (allocs && allocs.length > 0) {
        let total = 0n
        for (const alloc of allocs) {
            if (alloc?.stage !== stage) continue
            if (warehouseLocationId != null && Number(alloc.warehouse_location_id) !== Number(warehouseLocationId)) {
                continue
            }
            const parsed = parseScaledQuantity(alloc.quantity)
            if (parsed !== null && parsed > 0n) {
                total += parsed
            }
        }
        return scaledToCanonicalString(total)
    }

    if (warehouseLocationId != null) {
        return '0.0000'
    }

    const fieldByStage = {
        receiving_held: detail?.quantity_receiving_held ?? detail?.qc_stage_summary?.receiving_held ?? detail?.quantity_held,
        qc_pending: detail?.quantity_qc_pending ?? detail?.qc_stage_summary?.qc_pending,
        qc_passed: detail?.quantity_qc_passed ?? detail?.qc_stage_summary?.qc_passed,
        quarantine_held: detail?.quantity_quarantine_held ?? detail?.qc_stage_summary?.quarantine_held,
    }
    const fallback = parseScaledQuantity(fieldByStage[stage])
    return fallback !== null && fallback > 0n ? scaledToCanonicalString(fallback) : '0.0000'
}

/**
 * Extracts distinct QC locations that currently hold positive `qc_passed` allocations on a PO Goods Receipt.
 */
export function extractQcPassedSourceLocations(receipt) {
    const byId = new Map()
    ;(receipt?.items || []).forEach((item) => {
        ;(item.details || []).forEach((detail) => {
            ;(detail.stock_allocations || []).forEach((alloc) => {
                if (alloc?.stage !== 'qc_passed' || !hasPositiveScaled(alloc.quantity)) return
                const locId = Number(alloc.warehouse_location_id)
                if (!Number.isInteger(locId) || locId <= 0) return
                if (!byId.has(locId)) {
                    byId.set(locId, {
                        id: locId,
                        code: alloc.location_code || `LOC-${locId}`,
                        name: alloc.location_name || `Lokasi QC #${locId}`,
                        type: alloc.location_type || 'quality_control',
                        detailCount: 0,
                    })
                }
                byId.get(locId).detailCount += 1
            })
        })
    })
    return Array.from(byId.values()).sort((a, b) => a.id - b.id)
}

/**
 * Validates QC transfer (staging from Receiving -> Quality Control) input using exact scale-4 BigInt math.
 */
export function validateAndBuildQcTransferPayload({ destinationLocationId, notes, rows, clientRequestId }) {
    const errors = {}
    const destId = Number(destinationLocationId)
    if (!Number.isInteger(destId) || destId <= 0) {
        errors.destination_location_id = 'Pilih lokasi Quality Control aktif pada gudang penerimaan yang sama.'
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
            errors[`details.${idx}.quantity`] = 'Kuantitas pengajuan QC harus lebih besar dari nol.'
            return
        }

        const receivingHeld = parseScaledQuantity(row.quantity_receiving_held) ?? 0n
        if (parsed.scaled > receivingHeld) {
            const unitLabel = row.unit_code || row.unit_name || ''
            errors[`details.${idx}.quantity`] =
                `Kuantitas pengajuan QC (${formatScaledQuantity(parsed.scaled, unitLabel)}) melebihi sisa tertahan di Penerimaan (${formatScaledQuantity(receivingHeld, unitLabel)}).`
            return
        }

        details.push({
            goods_receipt_item_detail_id: detailId,
            quantity: parsed.canonical,
        })
    })

    if (details.length === 0 && Object.keys(errors).length === 0) {
        errors.details = 'Masukkan kuantitas pengajuan QC untuk minimal satu rincian wajib QC yang masih berada di Penerimaan.'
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
 * Validates QC inspection result per transfer line (sending exact `goods_receipt_qc_transfer_line_id` key).
 */
export function validateAndBuildQcResultPayload({ quarantineLocationId, notes, rows, clientRequestId }) {
    const errors = {}
    const lines = []
    const seenLineIds = new Set()
    let hasAnyFailed = false

    ;(Array.isArray(rows) ? rows : []).forEach((row, idx) => {
        const rawPassed = String(row.quantity_passed ?? '').trim()
        const rawFailed = String(row.quantity_failed ?? '').trim()
        const hasInput = (rawPassed !== '' && rawPassed !== '0' && rawPassed !== '0.0000')
            || (rawFailed !== '' && rawFailed !== '0' && rawFailed !== '0.0000')
            || (rawPassed !== '' && !parseNonNegativeDecimalInput(rawPassed, { allowsFraction: row.allows_fraction !== false }).valid)
            || (rawFailed !== '' && !parseNonNegativeDecimalInput(rawFailed, { allowsFraction: row.allows_fraction !== false }).valid)

        if (!hasInput) return

        const lineId = Number(row.goods_receipt_qc_transfer_line_id)
        if (!Number.isInteger(lineId) || lineId <= 0) {
            errors[`lines.${idx}.goods_receipt_qc_transfer_line_id`] = 'ID baris pengajuan QC tidak valid.'
            return
        }
        if (seenLineIds.has(lineId)) {
            errors[`lines.${idx}.goods_receipt_qc_transfer_line_id`] = 'Baris pengajuan QC tidak boleh duplikat.'
            return
        }
        seenLineIds.add(lineId)

        const allowsFraction = row.allows_fraction !== false
        const passed = parseNonNegativeDecimalInput(rawPassed, { allowsFraction })
        const failed = parseNonNegativeDecimalInput(rawFailed, { allowsFraction })

        if (!passed.valid) {
            errors[`lines.${idx}.quantity_passed`] = passed.error
        }
        if (!failed.valid) {
            errors[`lines.${idx}.quantity_failed`] = failed.error
        }
        if (!passed.valid || !failed.valid) return

        const decidedTotal = passed.scaled + failed.scaled
        if (decidedTotal <= 0n) {
            errors[`lines.${idx}.quantity_passed`] = 'Kuantitas lulus + gagal QC harus lebih besar dari nol.'
            return
        }

        const remainingScaled = parseScaledQuantity(row.quantity_remaining) ?? 0n
        if (decidedTotal > remainingScaled) {
            const unitLabel = row.unit_code || row.unit_name || ''
            errors[`lines.${idx}.quantity_passed`] =
                `Total lulus + gagal (${formatScaledQuantity(decidedTotal, unitLabel)}) melebihi sisa pengajuan QC (${formatScaledQuantity(remainingScaled, unitLabel)}).`
            return
        }

        const failureReason = String(row.failure_reason ?? '').trim()
        if (failed.scaled > 0n) {
            hasAnyFailed = true
            if (!failureReason) {
                errors[`lines.${idx}.failure_reason`] = 'Alasan kegagalan QC wajib diisi ketika kuantitas gagal lebih dari nol.'
                return
            }
            if (failureReason.length > 255) {
                errors[`lines.${idx}.failure_reason`] = 'Alasan kegagalan QC maksimal 255 karakter.'
                return
            }
        }

        const linePayload = {
            goods_receipt_qc_transfer_line_id: lineId,
            quantity_passed: passed.canonical,
            quantity_failed: failed.canonical,
        }
        if (failed.scaled > 0n && failureReason) {
            linePayload.failure_reason = failureReason
        }
        const lineNotes = String(row.notes ?? '').trim()
        if (lineNotes) {
            linePayload.notes = lineNotes
        }
        lines.push(linePayload)
    })

    const qrtId = Number(quarantineLocationId)
    if (hasAnyFailed && (!Number.isInteger(qrtId) || qrtId <= 0)) {
        errors.quarantine_location_id = 'Pilih lokasi Karantina aktif pada gudang penerimaan yang sama untuk kuantitas gagal QC.'
    }

    if (lines.length === 0 && Object.keys(errors).length === 0) {
        errors.lines = 'Masukkan kuantitas lulus atau gagal QC untuk minimal satu baris pengajuan.'
    }

    const payload = {
        client_request_id: String(clientRequestId || '').trim().toLowerCase(),
        lines,
    }
    if (hasAnyFailed && Number.isInteger(qrtId) && qrtId > 0) {
        payload.quarantine_location_id = qrtId
    }
    const trimmedNotes = String(notes ?? '').trim()
    if (trimmedNotes) {
        payload.notes = trimmedNotes
    }

    return {
        valid: Object.keys(errors).length === 0,
        errors,
        payload,
        hasAnyFailed,
    }
}

/**
 * Validates QC putaway form input (QC location -> Raw Material location) using per-lot/per-location `qc_passed` bounds & definitive Exim BC.
 */
export function validateAndBuildQcPutawayPayload({
    sourceLocationId,
    destinationLocationId,
    notes,
    rows,
    clientRequestId,
}) {
    const errors = {}
    const srcId = Number(sourceLocationId)
    const destId = Number(destinationLocationId)
    if (!Number.isInteger(srcId) || srcId <= 0) {
        errors.source_location_id = 'Pilih lokasi sumber Quality Control yang menyimpan stok lulus QC.'
    }
    if (!Number.isInteger(destId) || destId <= 0) {
        errors.destination_location_id = 'Pilih lokasi tujuan Bahan Baku yang aktif di gudang penerimaan yang sama.'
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

        if (row.qc_required !== true) {
            errors[`details.${idx}.goods_receipt_item_detail_id`] = 'Rincian ini bukan material wajib QC terverifikasi.'
            return
        }

        const hasDefinitiveBc = row.customs_status === 'assigned'
            && Boolean(String(row.customs_document_number ?? '').trim())
        if (!hasDefinitiveBc) {
            errors[`details.${idx}.goods_receipt_item_detail_id`] = 'Rincian belum memiliki penetapan nomor BC definitif dari Exim.'
            return
        }

        const allowsFraction = row.allows_fraction !== false
        const parsed = parseNonNegativeDecimalInput(rawQty, { allowsFraction })
        if (!parsed.valid) {
            errors[`details.${idx}.quantity`] = parsed.error
            return
        }
        if (parsed.scaled <= 0n) {
            errors[`details.${idx}.quantity`] = 'Kuantitas putaway harus lebih besar dari nol.'
            return
        }

        const qcPassedAtSource = parseScaledQuantity(row.qc_passed_at_source) ?? 0n
        if (parsed.scaled > qcPassedAtSource) {
            const unitLabel = row.unit_code || row.unit_name || ''
            errors[`details.${idx}.quantity`] =
                `Kuantitas putaway (${formatScaledQuantity(parsed.scaled, unitLabel)}) melebihi saldo lulus QC di lokasi sumber (${formatScaledQuantity(qcPassedAtSource, unitLabel)}).`
            return
        }

        details.push({
            goods_receipt_item_detail_id: detailId,
            quantity: parsed.canonical,
        })
    })

    if (details.length === 0 && Object.keys(errors).length === 0) {
        errors.details = 'Masukkan kuantitas putaway untuk minimal satu rincian lulus QC yang sudah memiliki BC Exim.'
    }

    const payload = {
        client_request_id: String(clientRequestId || '').trim().toLowerCase(),
        source_location_id: srcId,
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
 * Summarizes QC stage counts and active QC/putaway documents for a PO Goods Receipt.
 */
export function summarizePoGoodsReceiptQc(receipt) {
    const items = Array.isArray(receipt?.items) ? receipt.items : []
    let qcRequiredDetailsCount = 0
    let unverifiedQcCount = 0
    let qcPendingDetailsCount = 0
    let qcPassedDetailsCount = 0
    let quarantineDetailsCount = 0

    items.forEach((item) => {
        ;(item.details || []).forEach((detail) => {
            if (detail.is_stock_tracked) {
                const status = getQcRequirementStatus(detail)
                if (status === 'unverified') unverifiedQcCount += 1
                else if (status === 'required') qcRequiredDetailsCount += 1
            }
            if (hasPositiveScaled(getDetailStageAllocationQuantity(detail, 'qc_pending'))) qcPendingDetailsCount += 1
            if (hasPositiveScaled(getDetailStageAllocationQuantity(detail, 'qc_passed'))) qcPassedDetailsCount += 1
            if (hasPositiveScaled(getDetailStageAllocationQuantity(detail, 'quarantine_held'))) quarantineDetailsCount += 1
        })
    })

    let supplierReturnedDetailsCount = 0
    items.forEach((item) => {
        ;(item.details || []).forEach((detail) => {
            const returnedQty = detail.quantity_supplier_returned ?? detail.qc_stage_summary?.supplier_returned
            if (hasPositiveScaled(returnedQty)) supplierReturnedDetailsCount += 1
        })
    })

    const activeReleases = (Array.isArray(receipt?.stock_releases) ? receipt.stock_releases : [])
        .filter((rel) => rel.status === 'posted')
    const activePutaways = activeReleases.filter((rel) => rel.release_type === 'qc_putaway' || rel.is_qc_putaway)
    const activeReceivingReleases = activeReleases.filter((rel) => rel.release_type !== 'qc_putaway' && !rel.is_qc_putaway)
    const activeQcTransfers = (Array.isArray(receipt?.qc_transfers) ? receipt.qc_transfers : [])
        .filter((t) => t.status === 'posted')
    const activeQcResults = (Array.isArray(receipt?.qc_results) ? receipt.qc_results : [])
        .filter((r) => r.status === 'posted')

    return {
        activePutawayCount: activePutaways.length,
        activeReceivingReleaseCount: activeReceivingReleases.length,
        qcRequiredDetailsCount,
        unverifiedQcCount,
        qcPendingDetailsCount,
        qcPassedDetailsCount,
        quarantineDetailsCount,
        supplierReturnedDetailsCount,
        activeQcTransferCount: activeQcTransfers.length,
        activeQcResultCount: activeQcResults.length,
        hasActiveQcDocuments: activeQcTransfers.length > 0 || activeQcResults.length > 0,
    }
}

/**
 * Aggregates separated QC failed, Quarantine held, QC pending/passed, and released quantities
 * per `purchase_order_item_id` across active completed GRs in `receiptSummaries`, without altering backend PO progress.
 */
export function summarizePurchaseOrderQcFromReceiptSummaries(receiptSummaries) {
    const byPoItemId = new Map()
    const seenReceiptIds = new Set()

    const ensureBucket = (poItemId) => {
        const key = Number(poItemId)
        if (!byPoItemId.has(key)) {
            byPoItemId.set(key, {
                unloadingRejected: 0n,
                qcFailed: 0n,
                quarantineHeld: 0n,
                qcPending: 0n,
                qcPassed: 0n,
                receivingHeld: 0n,
                released: 0n,
                supplierReturned: 0n,
                hasQcActivity: false,
            })
        }
        return byPoItemId.get(key)
    }

    for (const entry of Object.values(receiptSummaries || {})) {
        for (const gr of entry?.goods_receipts || []) {
            if (!gr || gr.status !== 'completed' || seenReceiptIds.has(Number(gr.id))) continue
            seenReceiptIds.add(Number(gr.id))

            const grItemToPoItemId = new Map()
            for (const grItem of gr.items || []) {
                const poItemId = Number(grItem.purchase_order_item_id || 0)
                if (poItemId <= 0) continue
                grItemToPoItemId.set(Number(grItem.id), poItemId)

                const bucket = ensureBucket(poItemId)
                bucket.unloadingRejected += parseScaledQuantity(grItem.quantity_rejected) ?? 0n

                for (const detail of grItem.details || []) {
                    const recHeld = parseScaledQuantity(getDetailStageAllocationQuantity(detail, 'receiving_held')) ?? 0n
                    const qcPend = parseScaledQuantity(getDetailStageAllocationQuantity(detail, 'qc_pending')) ?? 0n
                    const qcPass = parseScaledQuantity(getDetailStageAllocationQuantity(detail, 'qc_passed')) ?? 0n
                    const qrtHeld = parseScaledQuantity(getDetailStageAllocationQuantity(detail, 'quarantine_held')) ?? 0n
                    const rel = parseScaledQuantity(detail.quantity_released) ?? 0n
                    const ret = parseScaledQuantity(detail.quantity_supplier_returned ?? detail.qc_stage_summary?.supplier_returned) ?? 0n

                    bucket.receivingHeld += recHeld
                    bucket.qcPending += qcPend
                    bucket.qcPassed += qcPass
                    bucket.quarantineHeld += qrtHeld
                    bucket.released += rel
                    bucket.supplierReturned += ret
                    if (detail.qc_required === true || qcPend > 0n || qcPass > 0n || qrtHeld > 0n || ret > 0n) {
                        bucket.hasQcActivity = true
                    }
                }
            }

            for (const qcResult of gr.qc_results || []) {
                if (qcResult?.status !== 'posted') continue
                for (const line of qcResult.lines || []) {
                    const poItemId = grItemToPoItemId.get(Number(line.goods_receipt_item_id || 0))
                    if (!poItemId) continue
                    const failed = parseScaledQuantity(line.quantity_failed) ?? 0n
                    if (failed > 0n) {
                        const bucket = ensureBucket(poItemId)
                        bucket.qcFailed += failed
                        bucket.hasQcActivity = true
                    }
                }
            }
        }
    }

    const result = new Map()
    for (const [poItemId, b] of byPoItemId.entries()) {
        result.set(poItemId, {
            unloading_rejected_quantity: scaledToCanonicalString(b.unloadingRejected),
            qc_failed_quantity: scaledToCanonicalString(b.qcFailed),
            quarantine_held_quantity: scaledToCanonicalString(b.quarantineHeld),
            qc_pending_quantity: scaledToCanonicalString(b.qcPending),
            qc_passed_quantity: scaledToCanonicalString(b.qcPassed),
            receiving_held_quantity: scaledToCanonicalString(b.receivingHeld),
            released_quantity: scaledToCanonicalString(b.released),
            supplier_returned_quantity: scaledToCanonicalString(b.supplierReturned),
            has_qc_activity: b.hasQcActivity,
        })
    }
    return result
}

/**
 * Extracts a single detail from a PO Goods Receipt detail payload with parent item/receipt context.
 */
export function extractDetailFromReceipt(receipt, detailId) {
    const targetId = Number(detailId)
    if (!receipt || !Number.isInteger(targetId) || targetId <= 0) return null

    for (const item of receipt.items || []) {
        const match = (item.details || []).find((d) => Number(d.id) === targetId)
        if (match) {
            return {
                ...match,
                goods_receipt_id: receipt.id,
                grn_number: receipt.grn_number,
                receipt_status: receipt.status || 'completed',
                po_number: receipt.po_number,
                shipment_number: receipt.shipment_number,
                item_description: item.item_description,
                unit_code: item.unit?.code || match.unit_code || '',
                unit_name: item.unit?.name || match.unit_name || '',
            }
        }
    }
    return null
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

export function isUncertainOutcome(parsedError) {
    return isUnknownSubmitOutcome(parsedError) || parsedError?.status === 408
}

const PURE_DECIMAL_DIGITS_PATTERN = /^\d+$/
const MAX_SAFE_ID_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)

export function parsePositiveSafeId(raw) {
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
 * Validates that a PO Goods Receipt create/replay response body represents a real committed/replayed
 * document matching the expected company, shipment, client_request_id, and non-empty items array.
 */
export function isValidPoGoodsReceiptDocument(
    doc,
    { companyId, shipmentId, clientRequestId } = {}
) {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false
    if (parsePositiveSafeId(doc.id) === null) return false
    if (companyId != null) {
        const expectedCompanyId = parsePositiveSafeId(companyId)
        const actualCompanyId = parsePositiveSafeId(doc.company_id)
        if (expectedCompanyId === null || actualCompanyId !== expectedCompanyId) return false
    }
    if (shipmentId != null) {
        const expectedShipmentId = parsePositiveSafeId(shipmentId)
        const actualShipmentId = parsePositiveSafeId(doc.purchase_order_shipment_id)
        if (expectedShipmentId === null || actualShipmentId !== expectedShipmentId) return false
    }
    if (clientRequestId) {
        const docUuid = typeof doc.client_request_id === 'string'
            ? doc.client_request_id.trim().toLowerCase()
            : ''
        if (!docUuid || docUuid !== String(clientRequestId).trim().toLowerCase()) return false
    }
    if (!Array.isArray(doc.items) || doc.items.length === 0) return false
    return true
}

/**
 * Validates supplier return input lines (single Quarantine location, scale-4 fraction rules,
 * per-line `quantity_returnable`, and combined `quarantine_allocation_key` limit `quantity_quarantine_held`)
 * and builds the canonical API payload for POST .../supplier-returns.
 */
export function validateAndBuildSupplierReturnPayload({
    reason,
    dispatchReference = '',
    followUpNote = '',
    rows = [],
    clientRequestId,
}) {
    const errors = {}
    const trimmedReason = String(reason ?? '').trim()
    if (!trimmedReason) {
        errors.reason = 'Alasan retur ke supplier wajib diisi.'
    } else if (trimmedReason.length > 255) {
        errors.reason = 'Alasan retur maksimal 255 karakter.'
    }

    const trimmedDispatchRef = String(dispatchReference ?? '').trim()
    if (trimmedDispatchRef.length > 255) {
        errors.dispatch_reference = 'Referensi pengiriman balik maksimal 255 karakter.'
    }

    const trimmedFollowUp = String(followUpNote ?? '').trim()
    if (trimmedFollowUp.length > 2000) {
        errors.follow_up_note = 'Catatan tindak lanjut maksimal 2000 karakter.'
    }

    const lines = []
    const seenLineIds = new Set()
    const distinctLocationIds = new Set()
    const allocationGroups = new Map()
    const parsedEntries = []

    ;(Array.isArray(rows) ? rows : []).forEach((row, idx) => {
        const rawQty = String(row?.quantity ?? '').trim()
        if (!rawQty) return

        const lineId = parsePositiveSafeId(row?.goods_receipt_qc_result_line_id ?? row?.id)
        if (lineId === null) {
            errors[`lines.${idx}.goods_receipt_qc_result_line_id`] = 'ID baris hasil QC tidak valid.'
            return
        }
        if (seenLineIds.has(lineId)) {
            errors[`lines.${lineId}.goods_receipt_qc_result_line_id`] = 'Baris hasil QC tidak boleh duplikat dalam satu retur.'
            errors[`lines.${idx}.goods_receipt_qc_result_line_id`] = 'Baris hasil QC tidak boleh duplikat dalam satu retur.'
            return
        }
        seenLineIds.add(lineId)

        const allowsFraction = row?.allows_fraction !== false
        const parsed = parseNonNegativeDecimalInput(rawQty, { allowsFraction })
        if (!parsed.valid) {
            errors[`lines.${lineId}.quantity`] = parsed.error
            errors[`lines.${idx}.quantity`] = parsed.error
            return
        }
        if (parsed.scaled <= 0n) {
            const msg = 'Kuantitas retur harus lebih besar dari nol.'
            errors[`lines.${lineId}.quantity`] = msg
            errors[`lines.${idx}.quantity`] = msg
            return
        }

        const locId = parsePositiveSafeId(row?.quarantine_location_id)
        if (locId === null) {
            const msg = 'Lokasi Karantina pada baris kandidat tidak valid.'
            errors[`lines.${lineId}.quantity`] = msg
            errors[`lines.${idx}.quantity`] = msg
            return
        }
        distinctLocationIds.add(locId)

        const unitLabel = row?.unit_code || row?.unit_name || ''
        const returnableScaled = parseScaledQuantity(row?.quantity_returnable) ?? 0n
        if (parsed.scaled > returnableScaled) {
            const msg =
                `Kuantitas retur (${formatScaledQuantity(parsed.scaled, unitLabel)}) melebihi sisa dapat diretur (${formatScaledQuantity(returnableScaled, unitLabel)}).`
            errors[`lines.${lineId}.quantity`] = msg
            errors[`lines.${idx}.quantity`] = msg
            return
        }

        const allocKey = String(
            row?.quarantine_allocation_key
                || `${Number(row?.goods_receipt_item_detail_id || 0)}:${locId}`
        )
        const heldScaled = parseScaledQuantity(row?.quantity_quarantine_held) ?? 0n
        if (!allocationGroups.has(allocKey)) {
            allocationGroups.set(allocKey, {
                totalScaled: 0n,
                heldScaled,
                unitLabel,
                entries: [],
            })
        }
        const group = allocationGroups.get(allocKey)
        group.totalScaled += parsed.scaled
        group.entries.push({ lineId, idx })

        parsedEntries.push({
            goods_receipt_qc_result_line_id: lineId,
            quantity: parsed.canonical,
            scaled: parsed.scaled,
            quarantine_location_id: locId,
        })
    })

    if (distinctLocationIds.size > 1) {
        errors.quarantine_location_id = 'Satu dokumen retur supplier hanya boleh mencakup satu lokasi Karantina.'
        errors.lines = 'Semua baris dalam satu dokumen retur harus berasal dari lokasi Karantina yang sama.'
    }

    for (const [allocKey, group] of allocationGroups.entries()) {
        if (group.totalScaled > group.heldScaled) {
            const msg =
                `Total retur gabungan pada alokasi Karantina ${allocKey} (${formatScaledQuantity(group.totalScaled, group.unitLabel)}) melebihi saldo Karantina tersedia (${formatScaledQuantity(group.heldScaled, group.unitLabel)}).`
            errors[`allocation.${allocKey}`] = msg
            for (const entry of group.entries) {
                if (!errors[`lines.${entry.lineId}.quantity`]) {
                    errors[`lines.${entry.lineId}.quantity`] = msg
                    errors[`lines.${entry.idx}.quantity`] = msg
                }
            }
        }
    }

    if (parsedEntries.length === 0 && Object.keys(errors).length === 0) {
        errors.lines = 'Masukkan kuantitas retur minimal pada satu baris gagal QC di Karantina.'
    }

    for (const entry of parsedEntries) {
        lines.push({
            goods_receipt_qc_result_line_id: entry.goods_receipt_qc_result_line_id,
            quantity: entry.quantity,
        })
    }

    const totalScaled = parsedEntries.reduce((acc, item) => acc + item.scaled, 0n)
    const normalizedUuid = String(clientRequestId ?? '').trim().toLowerCase()
    const payload = {
        client_request_id: normalizedUuid,
        reason: trimmedReason,
        ...(trimmedDispatchRef ? { dispatch_reference: trimmedDispatchRef } : {}),
        ...(trimmedFollowUp ? { follow_up_note: trimmedFollowUp } : {}),
        lines,
    }

    return {
        valid: Object.keys(errors).length === 0,
        errors,
        payload,
        totalQuantity: scaledToCanonicalString(totalScaled),
        quarantineLocationId: distinctLocationIds.size === 1 ? Array.from(distinctLocationIds)[0] : null,
    }
}

export function isValidSupplierReturnDocument(
    doc,
    { companyId, receiptId, clientRequestId, expectedStatuses = ['posted', 'reversed'] } = {}
) {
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
    if (Array.isArray(expectedStatuses) && expectedStatuses.length > 0 && !expectedStatuses.includes(doc.status)) {
        return false
    }
    if (clientRequestId) {
        const docUuid = typeof doc.client_request_id === 'string'
            ? doc.client_request_id.trim().toLowerCase()
            : ''
        if (!docUuid || docUuid !== String(clientRequestId).trim().toLowerCase()) return false
    }
    if (!Array.isArray(doc.lines) || doc.lines.length === 0) return false
    return true
}

export function isValidSupplierReturnReversalDocument(
    doc,
    { companyId, supplierReturnId, receiptId, clientRequestId } = {}
) {
    if (!isValidReversalDocument(doc, {
        companyId,
        resourceId: supplierReturnId,
        clientRequestId,
        expectedStatuses: ['reversed'],
    })) {
        return false
    }
    if (receiptId != null) {
        const expectedReceiptId = parsePositiveSafeId(receiptId)
        const actualReceiptId = parsePositiveSafeId(doc.goods_receipt_id)
        if (expectedReceiptId === null || actualReceiptId !== expectedReceiptId) return false
    }
    return true
}

export function summarizeSupplierReturnsByQcResult(supplierReturns = []) {
    const byQcResultId = new Map()
    const activeReturns = []

    for (const ret of Array.isArray(supplierReturns) ? supplierReturns : []) {
        if (!ret || ret.status !== 'posted') continue
        activeReturns.push(ret)

        const seenResultIds = new Set()
        for (const line of ret.lines || []) {
            const resId = parsePositiveSafeId(line?.goods_receipt_qc_result_id)
            if (resId === null) continue
            if (!byQcResultId.has(resId)) {
                byQcResultId.set(resId, {
                    activeReturns: [],
                    activeReturnNumbers: [],
                    totalReturned: 0n,
                })
            }
            const bucket = byQcResultId.get(resId)
            bucket.totalReturned += parseScaledQuantity(line?.quantity) ?? 0n
            if (!seenResultIds.has(resId)) {
                seenResultIds.add(resId)
                bucket.activeReturns.push(ret)
                if (ret.return_number) bucket.activeReturnNumbers.push(ret.return_number)
            }
        }
    }

    const mapped = {}
    for (const [resId, bucket] of byQcResultId.entries()) {
        mapped[resId] = {
            activeCount: bucket.activeReturns.length,
            activeReturns: bucket.activeReturns,
            activeReturnNumbers: bucket.activeReturnNumbers,
            totalReturnedQuantity: scaledToCanonicalString(bucket.totalReturned),
        }
    }

    return {
        byQcResultId: mapped,
        activeCount: activeReturns.length,
        activeReturns,
        activeReturnNumbers: activeReturns.map((r) => r.return_number).filter(Boolean),
    }
}

/**
 * Validates that a stock-release or QC putaway response body represents a real committed/replayed document
 * matching the expected company, receipt, client_request_id, and optional release_type.
 */
export function isValidStockReleaseDocument(
    doc,
    { companyId, receiptId, clientRequestId, expectedReleaseType = null } = {}
) {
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
    if (expectedReleaseType) {
        const actualType = doc.release_type ?? 'receiving_release'
        if (actualType !== expectedReleaseType) return false
    }
    if (!Array.isArray(doc.details) || doc.details.length === 0) return false
    return true
}

export function isValidQcTransferDocument(doc, { companyId, receiptId, clientRequestId } = {}) {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false
    if (parsePositiveSafeId(doc.id) === null) return false
    if (companyId != null) {
        const expected = parsePositiveSafeId(companyId)
        const actual = parsePositiveSafeId(doc.company_id)
        if (expected === null || actual !== expected) return false
    }
    if (receiptId != null) {
        const expected = parsePositiveSafeId(receiptId)
        const actual = parsePositiveSafeId(doc.goods_receipt_id)
        if (expected === null || actual !== expected) return false
    }
    if (clientRequestId) {
        const docUuid = String(doc.client_request_id ?? '').trim().toLowerCase()
        if (!docUuid || docUuid !== String(clientRequestId).trim().toLowerCase()) return false
    }
    if (!Array.isArray(doc.lines) || doc.lines.length === 0) return false
    return true
}

export function isValidQcResultDocument(doc, { companyId, transferId, receiptId, clientRequestId } = {}) {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false
    if (parsePositiveSafeId(doc.id) === null) return false
    if (companyId != null) {
        const expected = parsePositiveSafeId(companyId)
        const actual = parsePositiveSafeId(doc.company_id)
        if (expected === null || actual !== expected) return false
    }
    if (transferId != null) {
        const expected = parsePositiveSafeId(transferId)
        const actual = parsePositiveSafeId(doc.goods_receipt_qc_transfer_id)
        if (expected === null || actual !== expected) return false
    }
    if (receiptId != null) {
        const expected = parsePositiveSafeId(receiptId)
        const actual = parsePositiveSafeId(doc.goods_receipt_id)
        if (expected === null || actual !== expected) return false
    }
    if (clientRequestId) {
        const docUuid = String(doc.client_request_id ?? '').trim().toLowerCase()
        if (!docUuid || docUuid !== String(clientRequestId).trim().toLowerCase()) return false
    }
    if (!Array.isArray(doc.lines) || doc.lines.length === 0) return false
    return true
}

export function isValidReversalDocument(
    doc,
    { companyId, resourceId, clientRequestId, expectedStatuses = ['reversed', 'cancelled'] } = {}
) {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false
    const actualId = parsePositiveSafeId(doc.id)
    if (actualId === null) return false
    if (resourceId != null) {
        const expectedId = parsePositiveSafeId(resourceId)
        if (expectedId === null || actualId !== expectedId) return false
    }
    if (companyId != null) {
        const expectedCompanyId = parsePositiveSafeId(companyId)
        const actualCompanyId = parsePositiveSafeId(doc.company_id)
        if (expectedCompanyId === null || actualCompanyId !== expectedCompanyId) return false
    }
    if (Array.isArray(expectedStatuses) && expectedStatuses.length > 0) {
        if (!expectedStatuses.includes(doc.status)) return false
    }
    if (clientRequestId) {
        const revUuid = typeof doc.reversal_client_request_id === 'string'
            ? doc.reversal_client_request_id.trim().toLowerCase()
            : ''
        if (!revUuid || revUuid !== String(clientRequestId).trim().toLowerCase()) return false
    }
    return true
}

/**
 * Reconciles a pending reversal snapshot stored in sessionStorage against a fresh server resource
 * returned by GET detail. Clears ONLY when the resource is in the expected terminal status,
 * matches company/resource identity, and carries an exact matching reversal_client_request_id.
 */
export function reconcilePendingReversalSnapshot(
    { kind, userId, companyId, doc, expectedStatuses = ['reversed'] },
    storage
) {
    const resourceId = parsePositiveSafeId(doc?.id)
    if (resourceId === null) {
        return { state: 'none', snapshot: null, cleared: false, serverUuid: null, message: '' }
    }

    const ctx = { kind, userId, companyId, resourceId }
    const snapshot = loadPendingActionSnapshot(ctx, storage)
    if (!snapshot?.payload?.client_request_id) {
        return { state: 'none', snapshot: null, cleared: false, serverUuid: null, message: '' }
    }

    const snapUuid = String(snapshot.payload.client_request_id).trim().toLowerCase()
    const expectedCompanyId = parsePositiveSafeId(companyId)
    const actualCompanyId = parsePositiveSafeId(doc?.company_id)
    const hasValidCompany = expectedCompanyId !== null && actualCompanyId === expectedCompanyId
    const isTerminal = Array.isArray(expectedStatuses) && expectedStatuses.includes(doc?.status)
    const rawServerUuid = typeof doc?.reversal_client_request_id === 'string'
        ? doc.reversal_client_request_id.trim()
        : ''
    const normalizedServerUuid = rawServerUuid ? rawServerUuid.toLowerCase() : null

    if (
        hasValidCompany
        && isValidReversalDocument(doc, {
            companyId,
            resourceId,
            clientRequestId: snapUuid,
            expectedStatuses,
        })
    ) {
        const cleared = clearPendingActionSnapshot(
            ctx,
            { expectedClientRequestId: snapshot.payload.client_request_id },
            storage
        )
        return {
            state: 'confirmed',
            snapshot,
            cleared,
            serverUuid: rawServerUuid,
            message: '',
        }
    }

    if (isTerminal) {
        if (hasValidCompany && normalizedServerUuid && normalizedServerUuid !== snapUuid) {
            return {
                state: 'uuid_mismatch',
                snapshot,
                cleared: false,
                serverUuid: rawServerUuid,
                message:
                    'Status dokumen sudah dibalikkan, namun UUID reversal server berbeda dengan percobaan Anda. Reversal Anda belum terkonfirmasi berhasil; snapshot UUID asli tetap disimpan.',
            }
        }
        return {
            state: 'unconfirmed_terminal',
            snapshot,
            cleared: false,
            serverUuid: null,
            message:
                'Status dokumen sudah dibalikkan, namun UUID reversal server belum terkonfirmasi. Snapshot UUID asli tetap disimpan — gunakan "Coba Ulang Reversal" untuk memverifikasi dengan UUID yang sama.',
        }
    }

    return {
        state: 'pending',
        snapshot,
        cleared: false,
        serverUuid: null,
        message:
            'Hasil reversal sebelumnya belum pasti. Klik "Coba Ulang Reversal" untuk mengirim ulang dengan UUID dan alasan yang sama.',
    }
}

/**
 * Reconciles all pending reversal snapshots for a loaded PO Goods Receipt detail payload
 * strictly within the active user, company, and explicit per-action permissions.
 */
export function reconcileReceiptPendingReversals(
    receipt,
    { userId, companyId, permissions = {} } = {},
    storage
) {
    const empty = {
        receiptRecovery: null,
        releaseRecoveries: {},
        qcResultRecoveries: {},
        qcTransferRecoveries: {},
        confirmedCount: 0,
        confirmedKeys: [],
    }
    if (!receipt || typeof receipt !== 'object') return empty

    const releaseRecoveries = {}
    const qcResultRecoveries = {}
    const qcTransferRecoveries = {}
    const confirmedKeys = []
    let receiptRecovery = null
    let confirmedCount = 0

    const track = (kind, doc, expectedStatuses, targetMap) => {
        const res = reconcilePendingReversalSnapshot(
            { kind, userId, companyId, doc, expectedStatuses },
            storage
        )
        if (res.state === 'confirmed') {
            confirmedCount++
            confirmedKeys.push(`${kind}:${Number(doc.id)}`)
            return null
        }
        if (res.state !== 'none') {
            if (targetMap) {
                targetMap[Number(doc.id)] = res
            }
            return res
        }
        return null
    }

    if (permissions.canReverseReceipt && receipt.id != null) {
        receiptRecovery = track('reverse_gr', receipt, ['cancelled'], null)
    }

    if (permissions.canReverseRelease && Array.isArray(receipt.stock_releases)) {
        for (const rel of receipt.stock_releases) {
            track('reverse_release', rel, ['reversed'], releaseRecoveries)
        }
    }

    if (permissions.canReverseQcResult && Array.isArray(receipt.qc_results)) {
        for (const res of receipt.qc_results) {
            track('reverse_qc_result', res, ['reversed'], qcResultRecoveries)
        }
    }

    if (permissions.canReverseQcTransfer && Array.isArray(receipt.qc_transfers)) {
        for (const tr of receipt.qc_transfers) {
            track('reverse_qc_transfer', tr, ['reversed'], qcTransferRecoveries)
        }
    }

    return {
        receiptRecovery,
        releaseRecoveries,
        qcResultRecoveries,
        qcTransferRecoveries,
        confirmedCount,
        confirmedKeys,
    }
}

export const PO_GR_CROSS_TAB_CHANNEL = 'inventory.poGrAction.crosstab.v1'
export const PO_GR_CONFIRMED_MARKER_PREFIX = 'inventory.poGrAction.confirmed.v1'
const PO_GR_LOCK_PREFIX = 'inventory.poGrAction.lock'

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

export function getPendingActionConfirmedMarkerKey(context) {
    const snapKey = getPendingActionStorageKey(context)
    if (!snapKey) return null
    return snapKey.replace(PO_GR_ACTION_SNAPSHOT_PREFIX, PO_GR_CONFIRMED_MARKER_PREFIX)
}

export function getPendingActionLockName(context, suffix = 'mutex') {
    const cleanKind = String(context?.kind ?? '').trim()
    const uid = Number(context?.userId)
    const cid = Number(context?.companyId)
    const rid = Number(context?.resourceId)
    const cleanSuffix = String(suffix ?? 'mutex').trim()
    if (!cleanKind || !cleanSuffix || !Number.isInteger(uid) || uid <= 0 || !Number.isInteger(cid) || cid <= 0 || !Number.isInteger(rid) || rid <= 0) {
        return null
    }
    return `${PO_GR_LOCK_PREFIX}.${cleanSuffix}.v1:${cleanKind}:u${uid}:c${cid}:r${rid}`
}

function resolveStorage(storage) {
    if (storage !== undefined) return storage
    try {
        return globalThis?.sessionStorage ?? null
    } catch {
        return null
    }
}

function resolveLocalStorage(storage) {
    if (storage !== undefined) return storage
    try {
        return globalThis?.localStorage ?? null
    } catch {
        return null
    }
}

function resolveWebLocks(locks) {
    if (locks !== undefined) return locks
    try {
        return globalThis?.navigator?.locks ?? null
    } catch {
        return null
    }
}

function probeWritableStorage(store) {
    if (!store || typeof store.setItem !== 'function' || typeof store.getItem !== 'function' || typeof store.removeItem !== 'function') {
        return { ok: false, error: 'Penyimpanan lokal browser (localStorage) tidak tersedia untuk koordinasi antartab.' }
    }
    const probeKey = `${PO_GR_ACTION_SNAPSHOT_PREFIX}:probe:${Date.now()}:${Math.random().toString(36).slice(2)}`
    try {
        store.setItem(probeKey, '1')
        const readBack = store.getItem(probeKey)
        store.removeItem(probeKey)
        if (readBack !== '1') {
            return { ok: false, error: 'Penyimpanan lokal browser gagal diverifikasi untuk koordinasi antartab.' }
        }
        return { ok: true, error: '' }
    } catch (err) {
        return { ok: false, error: err?.message || 'Penyimpanan lokal browser tidak dapat diakses untuk koordinasi antartab.' }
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

const WEB_LOCKS_UNAVAILABLE_MESSAGE =
    'Koordinasi antartab (Web Locks API) tidak tersedia pada browser atau origin ini. Untuk mencegah pencatatan GR PO ganda, buka aplikasi melalui HTTPS (atau localhost/127.0.0.1) pada browser modern yang mendukung Web Locks lalu ulangi.'

export function isWebLocksSupported(locks) {
    const webLocks = resolveWebLocks(locks)
    return Boolean(webLocks && typeof webLocks.request === 'function')
}

export function inspectPendingActionSnapshot(context, storage) {
    const key = getPendingActionStorageKey(context)
    if (!key) {
        return {
            status: 'invalid_context',
            snapshot: null,
            error: 'Konteks akun, perusahaan, atau dokumen tidak valid.',
        }
    }

    const store = resolveStorage(storage)
    if (!store || typeof store.getItem !== 'function') {
        return {
            status: 'read_error',
            snapshot: null,
            error: 'Penyimpanan browser tidak tersedia untuk membaca snapshot pemulihan.',
        }
    }

    let raw
    try {
        raw = store.getItem(key)
    } catch (err) {
        return {
            status: 'read_error',
            snapshot: null,
            error: err?.message || 'Gagal membaca snapshot pemulihan dari penyimpanan browser.',
        }
    }

    if (raw === null || raw === undefined || raw === '') {
        return { status: 'empty', snapshot: null, error: '' }
    }

    let parsed
    try {
        parsed = JSON.parse(raw)
    } catch {
        return {
            status: 'corrupt',
            snapshot: null,
            error: 'Data snapshot pemulihan rusak (JSON tidak valid) sehingga status pencatatan sebelumnya tidak dapat dipastikan.',
        }
    }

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
        return {
            status: 'corrupt',
            snapshot: null,
            error: 'Metadata snapshot pemulihan tidak cocok atau tidak valid sehingga status pencatatan sebelumnya tidak dapat dipastikan.',
        }
    }

    const kind = String(context.kind)
    if (kind === 'create_po_gr') {
        if (
            typeof parsed.payload.receipt_date !== 'string'
            || !parsed.payload.receipt_date.trim()
            || !Array.isArray(parsed.payload.items)
            || parsed.payload.items.length === 0
            || parsed.payload.items.some(
                (it) =>
                    parsePositiveSafeId(it?.purchase_order_shipment_item_id) === null
                    || !Array.isArray(it?.details)
                    || it.details.length === 0
            )
        ) {
            return {
                status: 'corrupt',
                snapshot: null,
                error: 'Payload snapshot create_po_gr tidak valid sehingga status pencatatan sebelumnya tidak dapat dipastikan.',
            }
        }
    } else if (kind === 'stock_release' || kind === 'qc_transfer') {
        const destId = Number(parsed.payload.destination_location_id)
        if (
            !Number.isInteger(destId)
            || destId <= 0
            || !Array.isArray(parsed.payload.details)
            || parsed.payload.details.length === 0
        ) {
            return {
                status: 'corrupt',
                snapshot: null,
                error: 'Payload snapshot tidak valid.',
            }
        }
    } else if (kind === 'qc_putaway') {
        const srcId = Number(parsed.payload.source_location_id)
        const destId = Number(parsed.payload.destination_location_id)
        if (
            !Number.isInteger(srcId)
            || srcId <= 0
            || !Number.isInteger(destId)
            || destId <= 0
            || !Array.isArray(parsed.payload.details)
            || parsed.payload.details.length === 0
        ) {
            return {
                status: 'corrupt',
                snapshot: null,
                error: 'Payload snapshot putaway tidak valid.',
            }
        }
    } else if (kind === 'qc_result') {
        if (
            !Array.isArray(parsed.payload.lines)
            || parsed.payload.lines.length === 0
            || parsed.payload.lines.some((line) => parsePositiveSafeId(line?.goods_receipt_qc_transfer_line_id) === null)
        ) {
            return {
                status: 'corrupt',
                snapshot: null,
                error: 'Payload snapshot hasil QC tidak valid.',
            }
        }
    } else if (kind === 'supplier_return') {
        if (
            typeof parsed.payload.reason !== 'string'
            || !parsed.payload.reason.trim()
            || (parsed.payload.dispatch_reference != null && typeof parsed.payload.dispatch_reference !== 'string')
            || (parsed.payload.follow_up_note != null && typeof parsed.payload.follow_up_note !== 'string')
            || !Array.isArray(parsed.payload.lines)
            || parsed.payload.lines.length === 0
            || parsed.payload.lines.some((line) => {
                const lineId = parsePositiveSafeId(line?.goods_receipt_qc_result_line_id)
                const scaledQty = typeof line?.quantity === 'string' ? parseScaledQuantity(line.quantity) : null
                return lineId === null || scaledQty === null || scaledQty <= 0n
            })
        ) {
            return {
                status: 'corrupt',
                snapshot: null,
                error: 'Payload snapshot retur supplier tidak valid.',
            }
        }
    } else if (
        kind === 'reverse_gr'
        || kind === 'reverse_release'
        || kind === 'reverse_qc_transfer'
        || kind === 'reverse_qc_result'
        || kind === 'reverse_supplier_return'
    ) {
        if (typeof parsed.payload.reason !== 'string' || !parsed.payload.reason.trim()) {
            return {
                status: 'corrupt',
                snapshot: null,
                error: 'Payload snapshot reversal tidak valid.',
            }
        }
    }

    return { status: 'valid', snapshot: parsed, error: '' }
}

export function loadPendingActionSnapshot(context, storage) {
    const inspected = inspectPendingActionSnapshot(context, storage)
    return inspected.status === 'valid' ? inspected.snapshot : null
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

function normalizeConfirmedRequestId(value) {
    const uuid = typeof value === 'string' ? value.trim().toLowerCase() : ''
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid) ? uuid : null
}

function isConfirmedReceiptEvidence(value, context = null) {
    const hasReceiptAnchor = parsePositiveSafeId(value?.receiptId) !== null
    const allowsReturnAnchor = context?.kind !== 'create_po_gr'
    const hasReturnAnchor = allowsReturnAnchor && parsePositiveSafeId(value?.supplierReturnId) !== null
    return (hasReceiptAnchor || hasReturnAnchor)
        && (value.grnNumber == null || typeof value.grnNumber === 'string')
        && (value.returnNumber == null || typeof value.returnNumber === 'string')
        && (value.confirmedAt == null || (typeof value.confirmedAt === 'string' && Number.isFinite(Date.parse(value.confirmedAt))))
}

export function parseConfirmedMarkerData(rawMarker, context = null) {
    const invalid = { ok: false, latestClientRequestId: null, confirmedByUuid: {}, error: 'Penanda konfirmasi tidak valid. Status pencatatan sebelumnya belum dapat dipastikan.' }
    let parsed
    try {
        parsed = JSON.parse(rawMarker)
    } catch {
        return invalid
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalid

    const latest = normalizeConfirmedRequestId(parsed.latestClientRequestId ?? parsed.clientRequestId)
    if (!latest) return invalid
    const confirmedByUuid = {}
    if (parsed.version === 2) {
        if (
            !parsed.confirmedByUuid
            || typeof parsed.confirmedByUuid !== 'object'
            || Array.isArray(parsed.confirmedByUuid)
            || (parsed.clientRequestId != null && normalizeConfirmedRequestId(parsed.clientRequestId) !== latest)
        ) return invalid
        for (const [rawUuid, meta] of Object.entries(parsed.confirmedByUuid)) {
            const uuid = normalizeConfirmedRequestId(rawUuid)
            if (!uuid || confirmedByUuid[uuid] || !isConfirmedReceiptEvidence(meta, context)) return invalid
            confirmedByUuid[uuid] = meta
        }
        if (!confirmedByUuid[latest]) return invalid
    } else if ((parsed.version === undefined || parsed.version === 1) && !Object.hasOwn(parsed, 'confirmedByUuid') && isConfirmedReceiptEvidence(parsed, context)) {
        confirmedByUuid[latest] = {
            receiptId: parsed.receiptId ?? null,
            grnNumber: parsed.grnNumber ?? null,
            ...(parsePositiveSafeId(parsed.supplierReturnId) !== null ? { supplierReturnId: Number(parsed.supplierReturnId) } : {}),
            ...(parsed.returnNumber != null ? { returnNumber: parsed.returnNumber } : {}),
            confirmedAt: parsed.confirmedAt ?? null,
        }
    } else {
        return invalid
    }

    return { ok: true, latestClientRequestId: latest, confirmedByUuid, error: '' }
}

export function isUuidConfirmedInMarker(rawMarker, clientRequestId) {
    const targetUuid = normalizeConfirmedRequestId(clientRequestId)
    if (!targetUuid) return { ok: false, confirmed: false, error: 'UUID tidak valid.' }
    const data = parseConfirmedMarkerData(rawMarker)
    if (!data.ok) return { ok: false, confirmed: false, error: data.error }
    return { ok: true, confirmed: Boolean(data.confirmedByUuid[targetUuid]), error: '' }
}

export function parseConfirmedMarkerClientRequestId(rawMarker) {
    const data = parseConfirmedMarkerData(rawMarker)
    return data.ok ? data.latestClientRequestId : null
}

export function inspectCrossTabConfirmedMarker(context, { primaryStorage } = {}) {
    const key = getPendingActionConfirmedMarkerKey(context)
    if (!key) {
        return { status: 'invalid_context', marker: null, error: 'Konteks akun, perusahaan, atau kiriman tidak valid.' }
    }
    const store = resolveLocalStorage(primaryStorage)
    if (!store || typeof store.getItem !== 'function') {
        return { status: 'read_error', marker: null, error: 'localStorage tidak tersedia untuk membaca penanda konfirmasi.' }
    }
    try {
        const raw = store.getItem(key)
        if (raw === null || raw === undefined) {
            return { status: 'empty', marker: null, error: '' }
        }
        const data = parseConfirmedMarkerData(raw, context)
        return data.ok
            ? { status: 'valid', marker: raw, data, error: '' }
            : { status: 'corrupt', marker: null, error: data.error }
    } catch (err) {
        return {
            status: 'read_error',
            marker: null,
            error: err?.message || 'Gagal membaca penanda konfirmasi antartab dari penyimpanan browser.',
        }
    }
}

export function readCrossTabConfirmedMarker(context, deps = {}) {
    const inspected = inspectCrossTabConfirmedMarker(context, deps)
    return inspected.status === 'valid' ? inspected.marker : null
}

export function writeCrossTabConfirmedMarker(context, info = {}, { primaryStorage } = {}) {
    const key = getPendingActionConfirmedMarkerKey(context)
    if (!key) return null
    const store = resolveLocalStorage(primaryStorage)
    if (!store || typeof store.setItem !== 'function' || typeof store.getItem !== 'function') return null

    const normalizedUuid = normalizeConfirmedRequestId(info.clientRequestId)
    if (!normalizedUuid || !isConfirmedReceiptEvidence(info, context)) return null

    const existingInspect = inspectCrossTabConfirmedMarker(context, { primaryStorage: store })
    if (existingInspect.status !== 'valid' && existingInspect.status !== 'empty') {
        return null
    }

    const mergedByUuid = { ...existingInspect.data?.confirmedByUuid }

    const confirmedAt = new Date().toISOString()
    const hasReturnId = parsePositiveSafeId(info.supplierReturnId) !== null
    mergedByUuid[normalizedUuid] = {
        receiptId: info.receiptId ?? null,
        grnNumber: info.grnNumber ?? null,
        ...(hasReturnId ? { supplierReturnId: Number(info.supplierReturnId) } : {}),
        ...(info.returnNumber != null ? { returnNumber: info.returnNumber } : {}),
        confirmedAt,
    }

    const marker = JSON.stringify({
        version: 2,
        latestClientRequestId: normalizedUuid,
        clientRequestId: normalizedUuid,
        receiptId: info.receiptId ?? null,
        grnNumber: info.grnNumber ?? null,
        ...(hasReturnId ? { supplierReturnId: Number(info.supplierReturnId) } : {}),
        ...(info.returnNumber != null ? { returnNumber: info.returnNumber } : {}),
        confirmedAt,
        nonce: Math.random().toString(36).slice(2, 10),
        confirmedByUuid: mergedByUuid,
    })

    try {
        store.setItem(key, marker)
        const readBack = store.getItem(key)
        if (readBack !== marker) return null
        const verifyParsed = parseConfirmedMarkerData(readBack, context)
        if (!verifyParsed.ok || !verifyParsed.confirmedByUuid[normalizedUuid]) return null
        for (const prevUuid of Object.keys(mergedByUuid)) {
            if (!verifyParsed.confirmedByUuid[prevUuid]) return null
        }
        return marker
    } catch {
        return null
    }
}

/**
 * Strictly READ-ONLY inspection of a cross-tab pending snapshot across localStorage and
 * legacy sessionStorage. NEVER writes to localStorage or sessionStorage.
 * Distinguishes empty, valid, legacy_already_confirmed, corrupt, and read_error.
 */
export function inspectCrossTabPendingActionSnapshot(
    context,
    { primaryStorage, legacyStorage } = {}
) {
    const localStore = resolveLocalStorage(primaryStorage)
    const localResult = inspectPendingActionSnapshot(context, localStore)
    if (localResult.status === 'valid') {
        return { status: 'valid', source: 'local', snapshot: localResult.snapshot, error: '' }
    }
    if (localResult.status !== 'empty') {
        return {
            status: localResult.status,
            source: 'local',
            snapshot: null,
            error: localResult.error,
        }
    }

    const sessionStore = resolveStorage(legacyStorage)
    if (!sessionStore) {
        return { status: 'empty', source: null, snapshot: null, error: '' }
    }
    const sessionResult = inspectPendingActionSnapshot(context, sessionStore)
    if (sessionResult.status === 'empty') {
        return { status: 'empty', source: null, snapshot: null, error: '' }
    }
    if (sessionResult.status !== 'valid') {
        return {
            status: sessionResult.status,
            source: 'session',
            snapshot: null,
            error: sessionResult.error,
        }
    }

    const legacyUuid = normalizeConfirmedRequestId(sessionResult.snapshot.payload.client_request_id)
    const markerInspect = inspectCrossTabConfirmedMarker(context, { primaryStorage })
    if (markerInspect.status !== 'valid' && markerInspect.status !== 'empty') {
        return {
            status: markerInspect.status,
            source: 'marker',
            snapshot: sessionResult.snapshot,
            error: markerInspect.error,
        }
    }
    if (markerInspect.data?.confirmedByUuid[legacyUuid]) {
        return {
            status: 'legacy_already_confirmed',
            source: 'session',
            snapshot: sessionResult.snapshot,
            confirmedUuid: legacyUuid,
            error: '',
        }
    }

    return {
        status: 'valid',
        source: 'session',
        snapshot: sessionResult.snapshot,
        error: '',
    }
}

/**
 * Reconciles a legacy sessionStorage snapshot while the caller ALREADY holds the exclusive
 * `mutex` Web Lock. NEVER acquires `mutex` itself (prevents re-entrant lock deadlock).
 * - If localStorage already holds an active snapshot, keeps it intact (never overwrites).
 * - If legacy UUID matches a verified confirmed marker in localStorage, cleans ONLY that matching
 *   legacy copy from sessionStorage and NEVER copies it back to localStorage.
 * - Otherwise migrates legacy snapshot to localStorage and verifies read-back persistence.
 */
function reconcileLegacySnapshotInMutex(context, deps = {}) {
    const localStore = resolveLocalStorage(deps.primaryStorage)
    const sessionStore = resolveStorage(deps.legacyStorage)

    const localResult = inspectPendingActionSnapshot(context, localStore)
    if (localResult.status === 'valid') {
        return {
            ok: true,
            action: 'kept_active_local',
            snapshot: localResult.snapshot,
            error: '',
        }
    }
    if (localResult.status !== 'empty') {
        return {
            ok: false,
            reason: localResult.status === 'corrupt' ? 'storage_corrupt' : 'storage_read_failed',
            action: null,
            snapshot: null,
            error: localResult.error,
        }
    }

    if (!sessionStore) {
        return { ok: true, action: 'empty', snapshot: null, error: '' }
    }
    const sessionResult = inspectPendingActionSnapshot(context, sessionStore)
    if (sessionResult.status === 'empty') {
        return { ok: true, action: 'empty', snapshot: null, error: '' }
    }
    if (sessionResult.status !== 'valid') {
        return {
            ok: false,
            reason: sessionResult.status === 'corrupt' ? 'storage_corrupt' : 'storage_read_failed',
            action: null,
            snapshot: null,
            error: sessionResult.error,
        }
    }

    const legacyUuid = String(sessionResult.snapshot.payload.client_request_id).trim().toLowerCase()
    const markerInspect = inspectCrossTabConfirmedMarker(context, deps)
    if (markerInspect.status !== 'valid' && markerInspect.status !== 'empty') {
        return {
            ok: false,
            reason: markerInspect.status === 'corrupt' ? 'marker_corrupt' : 'marker_read_failed',
            action: null,
            snapshot: sessionResult.snapshot,
            error: markerInspect.error,
        }
    }
    if (normalizeConfirmedRequestId(legacyUuid) && markerInspect.data?.confirmedByUuid[legacyUuid]) {
        clearPendingActionSnapshot(
            context,
            { expectedClientRequestId: sessionResult.snapshot.payload.client_request_id },
            sessionStore
        )
        const sessionVerify = verifySnapshotClearedInStore(context, sessionStore, legacyUuid)
        if (!sessionVerify.ok) {
            return {
                ok: false,
                reason: 'snapshot_clear_failed',
                action: null,
                snapshot: sessionResult.snapshot,
                error: sessionVerify.error,
            }
        }
        return {
            ok: true,
            action: 'cleaned_confirmed_legacy',
            snapshot: null,
            cleanedUuid: legacyUuid,
            error: '',
        }
    }

    // Verified: localStorage is empty and legacy UUID is unconfirmed -> migrate and verify read-back!
    const saved = savePendingActionSnapshot(context, sessionResult.snapshot.payload, localStore)
    const verified = saved.ok ? inspectPendingActionSnapshot(context, localStore) : null
    const verifiedUuid = verified?.status === 'valid'
        ? String(verified.snapshot?.payload?.client_request_id ?? '').trim().toLowerCase()
        : ''
    if (!saved.ok || verified?.status !== 'valid' || verifiedUuid !== legacyUuid) {
        return {
            ok: false,
            reason: 'migration_write_failed',
            action: null,
            snapshot: sessionResult.snapshot,
            error: saved.error || 'Gagal memigrasikan dan memverifikasi snapshot lama ke localStorage. Data pemulihan tetap dipertahankan.',
        }
    }

    return {
        ok: true,
        action: 'migrated',
        snapshot: saved.snapshot,
        error: '',
    }
}

/**
 * Acquires the exclusive `mutex` Web Lock and reconciles any legacy sessionStorage snapshot
 * (either keeping an existing active localStorage snapshot, cleaning an already-confirmed legacy
 * copy, or migrating & verifying an unconfirmed legacy snapshot into localStorage).
 */
export async function migrateLegacyCrossTabSnapshot(context, deps = {}) {
    const lockRes = await withCrossTabActionLock(
        context,
        () => reconcileLegacySnapshotInMutex(context, deps),
        { ...deps, suffix: 'mutex', ifAvailable: false }
    )
    if (!lockRes.ok) {
        return {
            ok: false,
            reason: lockRes.reason,
            action: null,
            snapshot: null,
            error: lockRes.error,
        }
    }
    const result = lockRes.value
    if (result?.ok && result.action === 'migrated' && result.snapshot?.payload?.client_request_id) {
        broadcastCrossTabActionEvent(context, {
            type: 'snapshot_saved',
            clientRequestId: String(result.snapshot.payload.client_request_id).trim().toLowerCase(),
        }, deps)
    }
    return result
}

/**
 * Read-only convenience wrapper returning a valid unconfirmed cross-tab pending snapshot (or null).
 */
export function loadCrossTabPendingActionSnapshot(context, deps = {}) {
    const inspected = inspectCrossTabPendingActionSnapshot(context, deps)
    return inspected.status === 'valid' ? inspected.snapshot : null
}

/**
 * Clears a pending snapshot from both localStorage and legacy sessionStorage,
 * strictly verifying expectedClientRequestId so late responses never clear a newer UUID.
 */
export function clearCrossTabPendingActionSnapshot(context, options = {}, { primaryStorage, legacyStorage } = {}) {
    const localStore = resolveLocalStorage(primaryStorage)
    const sessionStore = resolveStorage(legacyStorage)
    const clearedLocal = clearPendingActionSnapshot(context, options, localStore)
    const clearedSession = clearPendingActionSnapshot(context, options, sessionStore)
    return Boolean(clearedLocal || clearedSession)
}

function verifySnapshotClearedInStore(context, store, expectedClientRequestId, { allowDifferentUuid = false } = {}) {
    if (!store) return { ok: true, error: '' }
    const inspected = inspectPendingActionSnapshot(context, store)
    if (inspected.status === 'empty') return { ok: true, error: '' }
    if (inspected.status === 'valid') {
        const curUuid = String(inspected.snapshot?.payload?.client_request_id ?? '').trim().toLowerCase()
        const expUuid = String(expectedClientRequestId ?? '').trim().toLowerCase()
        if (expUuid && curUuid !== expUuid) {
            if (allowDifferentUuid) return { ok: true, error: '' }
            return { ok: false, error: 'UUID snapshot berubah di tab lain sehingga tidak dihapus.' }
        }
        return { ok: false, error: 'Snapshot pemulihan masih ada di penyimpanan browser setelah penghapusan.' }
    }
    return { ok: false, error: inspected.error || 'Gagal memverifikasi penghapusan snapshot pemulihan.' }
}

/**
 * Executes `callback` strictly under an exclusive Web Lock scoped to (kind, userId, companyId, resourceId).
 * No localStorage lease fallback is used for `create_po_gr`: fails closed when Web Locks is unavailable or fails.
 */
export async function withCrossTabActionLock(
    context,
    callback,
    { locks, suffix = 'mutex', ifAvailable = false } = {}
) {
    const lockName = getPendingActionLockName(context, suffix)
    if (!lockName) {
        return { ok: false, reason: 'invalid_context', value: null, error: 'Konteks akun, perusahaan, atau kiriman tidak valid.' }
    }

    const webLocks = resolveWebLocks(locks)
    if (!webLocks || typeof webLocks.request !== 'function') {
        return {
            ok: false,
            reason: 'web_locks_unavailable',
            value: null,
            error: WEB_LOCKS_UNAVAILABLE_MESSAGE,
        }
    }

    try {
        let acquired = false
        let resultValue = null
        await webLocks.request(lockName, { mode: 'exclusive', ifAvailable }, async (lock) => {
            if (!lock) return
            acquired = true
            resultValue = await callback()
        })
        if (!acquired) {
            return {
                ok: false,
                reason: 'lock_busy',
                value: null,
                error: 'Pencatatan untuk kiriman ini sedang diproses di tab lain. Tunggu hingga selesai atau muat ulang.',
            }
        }
        return { ok: true, reason: 'acquired', value: resultValue, error: '' }
    } catch (err) {
        return {
            ok: false,
            reason: 'coordination_failed',
            value: null,
            error: err?.message || 'Gagal mengoordinasikan kunci antartab (Web Locks) sebelum mengirim GR PO. Muat ulang halaman sebelum mencoba lagi.',
        }
    }
}

/**
 * Atomically finalizes a confirmed create_po_gr response under the exclusive mutex Web Lock:
 * 1. Verifies stored snapshot UUID matches expectedClientRequestId (and is readable).
 * 2. Writes confirmed marker FIRST and reads it back to verify persistence.
 * 3. Only AFTER confirmed marker is verified, clears snapshot from localStorage & sessionStorage
 *    and verifies deletion.
 * If any step fails, the snapshot is preserved (never deleted before marker verification) so retry
 * continues using ONLY the original UUID and payload.
 */
export async function finalizeConfirmedCrossTabSnapshot(
    context,
    {
        expectedClientRequestId,
        receiptId = null,
        grnNumber = null,
        supplierReturnId = null,
        returnNumber = null,
        actionLabel = 'GR',
        retryLabel = 'Coba Ulang Pencatatan',
    },
    deps = {}
) {
    const expectedUuid = String(expectedClientRequestId ?? '').trim().toLowerCase()
    if (!expectedUuid) {
        return {
            ok: false,
            reason: 'invalid_uuid',
            marker: null,
            snapshotPreserved: true,
            error: 'UUID konfirmasi tidak valid.',
        }
    }

    const localStore = resolveLocalStorage(deps.primaryStorage)
    const sessionStore = resolveStorage(deps.legacyStorage)

    const lockRes = await withCrossTabActionLock(
        context,
        () => {
            const snapInspect = inspectCrossTabPendingActionSnapshot(context, {
                ...deps,
                migrateLegacy: false,
            })
            if (snapInspect.status === 'read_error' || snapInspect.status === 'corrupt' || snapInspect.status === 'invalid_context') {
                return {
                    ok: false,
                    reason: 'snapshot_read_failed',
                    marker: null,
                    snapshotPreserved: true,
                    error: `${snapInspect.error} Snapshot tetap dipertahankan; gunakan "${retryLabel}" dengan UUID asli setelah penyimpanan pulih.`,
                }
            }
            if (snapInspect.status === 'valid') {
                const storedUuid = String(snapInspect.snapshot?.payload?.client_request_id ?? '').trim().toLowerCase()
                if (storedUuid !== expectedUuid) {
                    return {
                        ok: false,
                        reason: 'uuid_mismatch',
                        marker: null,
                        snapshotPreserved: true,
                        error: 'UUID snapshot aktif tidak cocok dengan respons konfirmasi sehingga snapshot tidak dihapus.',
                    }
                }
            }

            // Step 1: Write AND read-back verify confirmed marker BEFORE touching snapshot!
            const marker = writeCrossTabConfirmedMarker(
                context,
                { clientRequestId: expectedUuid, receiptId, grnNumber, supplierReturnId, returnNumber },
                deps
            )
            const verifiedMarker = marker ? inspectCrossTabConfirmedMarker(context, deps) : null
            if (!marker || verifiedMarker?.status !== 'valid' || verifiedMarker.marker !== marker) {
                return {
                    ok: false,
                    reason: 'marker_write_failed',
                    marker: null,
                    snapshotPreserved: true,
                    error: `${actionLabel} berhasil dikonfirmasi di server, namun penanda konfirmasi gagal disimpan/diverifikasi di penyimpanan browser. Snapshot UUID asli tetap dipertahankan agar tab lain tidak membuat dokumen ganda. Pulihkan penyimpanan lalu klik "${retryLabel}" (UUID asli).`,
                }
            }

            // Step 2: Only AFTER confirmed marker is verified persisted, delete matching snapshot and verify deletion!
            const targetRawUuid = snapInspect.status === 'valid'
                ? snapInspect.snapshot.payload.client_request_id
                : expectedClientRequestId
            clearPendingActionSnapshot(context, { expectedClientRequestId: targetRawUuid }, localStore)
            if (sessionStore) {
                clearPendingActionSnapshot(context, { expectedClientRequestId: targetRawUuid }, sessionStore)
            }

            const localVerify = verifySnapshotClearedInStore(context, localStore, expectedUuid)
            const sessionVerify = sessionStore
                ? verifySnapshotClearedInStore(context, sessionStore, expectedUuid, { allowDifferentUuid: true })
                : { ok: true, error: '' }

            if (!localVerify.ok || !sessionVerify.ok) {
                return {
                    ok: false,
                    reason: 'snapshot_clear_failed',
                    marker,
                    snapshotPreserved: true,
                    error: `${localVerify.error || sessionVerify.error} Penanda konfirmasi tersimpan, namun penghapusan snapshot gagal diverifikasi. Gunakan "${retryLabel}" dengan UUID asli setelah penyimpanan pulih.`,
                }
            }

            return {
                ok: true,
                reason: 'finalized',
                marker,
                snapshotPreserved: false,
                error: '',
            }
        },
        { ...deps, suffix: 'mutex', ifAvailable: false }
    )

    if (!lockRes.ok) {
        return {
            ok: false,
            reason: lockRes.reason,
            marker: null,
            snapshotPreserved: true,
            error: `${lockRes.error} Snapshot UUID asli tetap dipertahankan; gunakan "${retryLabel}" setelah koordinasi pulih.`,
        }
    }

    return lockRes.value
}

export async function finalizeConfirmedCreatePoGrSnapshot(
    context,
    { expectedClientRequestId, receiptId = null, grnNumber = null },
    deps = {}
) {
    return finalizeConfirmedCrossTabSnapshot(
        context,
        {
            expectedClientRequestId,
            receiptId,
            grnNumber,
            actionLabel: 'GR',
            retryLabel: 'Coba Ulang Pencatatan',
        },
        deps
    )
}

export async function finalizeConfirmedSupplierReturnSnapshot(
    context,
    { expectedClientRequestId, receiptId = null, grnNumber = null, supplierReturnId = null, returnNumber = null },
    deps = {}
) {
    return finalizeConfirmedCrossTabSnapshot(
        context,
        {
            expectedClientRequestId,
            receiptId,
            grnNumber,
            supplierReturnId,
            returnNumber,
            actionLabel: 'Retur supplier',
            retryLabel: 'Coba Ulang Retur Supplier',
        },
        deps
    )
}

export async function finalizeConfirmedSupplierReturnReversalSnapshot(
    context,
    { expectedClientRequestId, receiptId = null, grnNumber = null, supplierReturnId = null, returnNumber = null },
    deps = {}
) {
    return finalizeConfirmedCrossTabSnapshot(
        context,
        {
            expectedClientRequestId,
            receiptId,
            grnNumber,
            supplierReturnId,
            returnNumber,
            actionLabel: 'Pembalikan retur supplier',
            retryLabel: 'Coba Ulang Reversal',
        },
        deps
    )
}

/**
 * Clears a pending snapshot under the exclusive mutex Web Lock (e.g. after first-attempt definitive 422)
 * and verifies deletion before allowing the form to unlock.
 */
export async function clearVerifiedCrossTabPendingActionSnapshot(
    context,
    { expectedClientRequestId },
    deps = {}
) {
    const expectedUuid = String(expectedClientRequestId ?? '').trim().toLowerCase()
    if (!expectedUuid) {
        return { ok: false, reason: 'invalid_uuid', error: 'UUID snapshot tidak valid.' }
    }
    const localStore = resolveLocalStorage(deps.primaryStorage)
    const sessionStore = resolveStorage(deps.legacyStorage)

    const lockRes = await withCrossTabActionLock(
        context,
        () => {
            const snapInspect = inspectCrossTabPendingActionSnapshot(context, {
                ...deps,
                migrateLegacy: false,
            })
            if (snapInspect.status === 'read_error' || snapInspect.status === 'corrupt' || snapInspect.status === 'invalid_context') {
                return { ok: false, reason: 'snapshot_read_failed', error: snapInspect.error }
            }
            if (snapInspect.status === 'valid') {
                const storedUuid = String(snapInspect.snapshot?.payload?.client_request_id ?? '').trim().toLowerCase()
                if (storedUuid !== expectedUuid) {
                    return { ok: false, reason: 'uuid_mismatch', error: 'UUID snapshot berubah di tab lain sehingga tidak dihapus.' }
                }
            }
            const targetRawUuid = snapInspect.status === 'valid'
                ? snapInspect.snapshot.payload.client_request_id
                : expectedClientRequestId
            clearPendingActionSnapshot(context, { expectedClientRequestId: targetRawUuid }, localStore)
            if (sessionStore) {
                clearPendingActionSnapshot(context, { expectedClientRequestId: targetRawUuid }, sessionStore)
            }
            const localVerify = verifySnapshotClearedInStore(context, localStore, expectedUuid)
            const sessionVerify = sessionStore
                ? verifySnapshotClearedInStore(context, sessionStore, expectedUuid, { allowDifferentUuid: true })
                : { ok: true, error: '' }
            if (!localVerify.ok || !sessionVerify.ok) {
                return {
                    ok: false,
                    reason: 'snapshot_clear_failed',
                    error: localVerify.error || sessionVerify.error,
                }
            }
            return { ok: true, reason: 'cleared', error: '' }
        },
        { ...deps, suffix: 'mutex', ifAvailable: false }
    )

    if (!lockRes.ok) {
        return { ok: false, reason: lockRes.reason, error: lockRes.error }
    }
    return lockRes.value
}

export function broadcastCrossTabActionEvent(context, eventPayload = {}, { channelFactory } = {}) {
    const key = getPendingActionStorageKey(context)
    if (!key) return false
    const message = {
        key,
        kind: String(context.kind),
        userId: Number(context.userId),
        companyId: Number(context.companyId),
        resourceId: Number(context.resourceId),
        ...eventPayload,
        sentAt: new Date().toISOString(),
    }
    try {
        const ChannelCtor = channelFactory ?? globalThis?.BroadcastChannel
        if (typeof ChannelCtor === 'function') {
            const ch = new ChannelCtor(PO_GR_CROSS_TAB_CHANNEL)
            ch.postMessage(message)
            if (typeof ch.close === 'function') ch.close()
            return true
        }
    } catch {
        // Fallback relies on localStorage storage events
    }
    return false
}

export function subscribeCrossTabActionEvents(context, handler, { channelFactory } = {}) {
    const key = getPendingActionStorageKey(context)
    if (!key || typeof handler !== 'function') {
        return () => {}
    }
    try {
        const ChannelCtor = channelFactory ?? globalThis?.BroadcastChannel
        if (typeof ChannelCtor !== 'function') {
            return () => {}
        }
        const ch = new ChannelCtor(PO_GR_CROSS_TAB_CHANNEL)
        ch.onmessage = (event) => {
            const data = event?.data
            if (!data || data.key !== key) return
            handler(data)
        }
        return () => {
            try {
                ch.onmessage = null
                if (typeof ch.close === 'function') ch.close()
            } catch {
                // ignore close failures
            }
        }
    } catch {
        return () => {}
    }
}

/**
 * Atomically coordinates snapshot check/creation and single-flight POST execution across tabs
 * for `create_po_gr` on the exact (userId, companyId, shipmentId) scope using Web Locks exclusively.
 * Distinguishes empty storage from read errors or corrupt data; fails closed with ZERO POST when
 * Web Locks is unavailable/fails, storage probe/read/write fails, another tab already holds a
 * pending snapshot, another tab is currently submitting, or another tab has already confirmed a GR
 * since this tab loaded its summary.
 */
export async function coordinateCrossTabActionSubmit(
    context,
    { payload, isRetry = false, expectedConfirmedMarker = null, messages = {}, onExecute },
    deps = {}
) {
    const msg = {
        storageUnavailableSuffix: 'Aktifkan penyimpanan browser lalu muat ulang sebelum mencatat Goods Receipt PO.',
        reconcileFailedSuffix: 'Pengiriman ditahan (0 POST) agar tidak menggandakan GR PO. Perbaiki akses penyimpanan lalu muat ulang.',
        markerFailedSuffix: 'Pengiriman ditahan (0 POST) karena penanda konfirmasi tidak dapat dibaca. Muat ulang setelah penyimpanan pulih.',
        adoptedExisting: 'Sudah ada pencatatan GR yang belum terkonfirmasi untuk kiriman ini pada tab lain. Gunakan "Coba Ulang Pencatatan" dengan UUID asli.',
        staleConfirmed: 'Penerimaan GR pada tab lain baru saja terkonfirmasi. Sisa kiriman dimuat ulang; isi form baru hanya jika ingin mencatat penerimaan tambahan.',
        uuidMismatchRetry: 'Snapshot aktif di tab lain memakai UUID berbeda. Form disinkronkan ke UUID asli yang tersimpan.',
        inFlightWithSnapshot: 'Pencatatan GR untuk kiriman ini sedang diproses di tab lain dengan UUID yang sama. Tunggu hingga selesai atau gunakan "Coba Ulang Pencatatan" jika hasil belum pasti.',
        inFlightResolved: 'Pencatatan GR untuk kiriman ini baru saja diproses di tab lain. Ringkasan kiriman sedang dimuat ulang.',
        ...messages,
    }

    if (!isWebLocksSupported(deps.locks)) {
        return {
            ok: false,
            reason: 'web_locks_unavailable',
            snapshot: null,
            error: WEB_LOCKS_UNAVAILABLE_MESSAGE,
        }
    }

    const localStore = resolveLocalStorage(deps.primaryStorage)
    const probe = probeWritableStorage(localStore)
    if (!probe.ok) {
        return {
            ok: false,
            reason: 'storage_unavailable',
            snapshot: null,
            error: `${probe.error} ${msg.storageUnavailableSuffix}`,
        }
    }

    const reqUuid = String(payload?.client_request_id ?? '').trim().toLowerCase()
    if (!reqUuid) {
        return { ok: false, reason: 'invalid_payload', snapshot: null, error: 'client_request_id wajib tersedia.' }
    }

    const inflightResult = await withCrossTabActionLock(
        context,
        async () => {
            const prepare = await withCrossTabActionLock(
                context,
                () => {
                    const reconciled = reconcileLegacySnapshotInMutex(context, deps)
                    if (!reconciled.ok) {
                        return {
                            proceed: false,
                            reason: reconciled.reason,
                            snapshot: reconciled.snapshot || null,
                            error: `${reconciled.error} ${msg.reconcileFailedSuffix}`,
                        }
                    }

                    const markerInspect = inspectCrossTabConfirmedMarker(context, deps)
                    if (markerInspect.status !== 'valid' && markerInspect.status !== 'empty') {
                        return {
                            proceed: false,
                            reason: markerInspect.status === 'corrupt' ? 'marker_corrupt' : 'marker_read_failed',
                            snapshot: null,
                            error: `${markerInspect.error} ${msg.markerFailedSuffix}`,
                        }
                    }

                    const existing = reconciled.snapshot || null
                    const currentMarker = markerInspect.status === 'valid' ? markerInspect.marker : null

                    if (!isRetry) {
                        if (existing) {
                            return {
                                proceed: false,
                                reason: 'adopted_existing',
                                snapshot: existing,
                                error: msg.adoptedExisting,
                            }
                        }
                        if (currentMarker !== expectedConfirmedMarker) {
                            return {
                                proceed: false,
                                reason: 'stale_summary_confirmed_elsewhere',
                                snapshot: null,
                                error: msg.staleConfirmed,
                            }
                        }
                        const saved = savePendingActionSnapshot(context, payload, localStore)
                        if (!saved.ok) {
                            return {
                                proceed: false,
                                reason: 'storage_unavailable',
                                snapshot: null,
                                error: saved.error || 'Gagal menyimpan snapshot pemulihan sebelum submit.',
                            }
                        }
                        broadcastCrossTabActionEvent(context, {
                            type: 'snapshot_saved',
                            clientRequestId: reqUuid,
                        }, deps)
                        return { proceed: true, reason: 'created', snapshot: saved.snapshot, error: '' }
                    }

                    // Retry path
                    if (!existing) {
                        return {
                            proceed: false,
                            reason: 'already_resolved',
                            snapshot: null,
                            error: '',
                        }
                    }
                    const existingUuid = String(existing.payload?.client_request_id ?? '').trim().toLowerCase()
                    if (existingUuid !== reqUuid) {
                        return {
                            proceed: false,
                            reason: 'adopted_existing',
                            snapshot: existing,
                            error: msg.uuidMismatchRetry,
                        }
                    }
                    return { proceed: true, reason: 'retrying', snapshot: existing, error: '' }
                },
                { ...deps, suffix: 'mutex', ifAvailable: false }
            )

            if (!prepare.ok) {
                return { ok: false, reason: prepare.reason, snapshot: null, error: prepare.error }
            }
            if (!prepare.value?.proceed) {
                return {
                    ok: false,
                    reason: prepare.value.reason,
                    snapshot: prepare.value.snapshot,
                    error: prepare.value.error,
                }
            }

            const activeSnapshot = prepare.value.snapshot
            const outcome = await onExecute(activeSnapshot)
            return { ok: true, reason: 'executed', snapshot: activeSnapshot, outcome, error: '' }
        },
        { ...deps, suffix: 'inflight', ifAvailable: true }
    )

    if (!inflightResult.ok) {
        if (inflightResult.reason === 'lock_busy') {
            const inspect = await withCrossTabActionLock(
                context,
                () => inspectCrossTabPendingActionSnapshot(context, deps),
                { ...deps, suffix: 'mutex', ifAvailable: false }
            )
            const snapInspect = inspect.ok ? inspect.value : null
            if (snapInspect && (snapInspect.status === 'read_error' || snapInspect.status === 'corrupt')) {
                return {
                    ok: false,
                    reason: snapInspect.status === 'corrupt' ? 'storage_corrupt' : 'storage_read_failed',
                    snapshot: null,
                    error: snapInspect.error,
                }
            }
            const snap = snapInspect?.status === 'valid' ? snapInspect.snapshot : null
            return {
                ok: false,
                reason: 'in_flight_other_tab',
                snapshot: snap,
                error: snap ? msg.inFlightWithSnapshot : msg.inFlightResolved,
            }
        }
        return {
            ok: false,
            reason: inflightResult.reason,
            snapshot: null,
            error: inflightResult.error,
        }
    }

    return inflightResult.value
}

export async function coordinateCreatePoGrSubmit(
    context,
    options,
    deps = {}
) {
    return coordinateCrossTabActionSubmit(context, options, deps)
}

export async function coordinateSupplierReturnSubmit(
    context,
    options,
    deps = {}
) {
    return coordinateCrossTabActionSubmit(
        context,
        {
            ...options,
            messages: {
                storageUnavailableSuffix: 'Aktifkan penyimpanan browser lalu muat ulang sebelum mencatat Retur Supplier.',
                reconcileFailedSuffix: 'Pengiriman ditahan (0 POST) agar tidak menggandakan retur supplier. Perbaiki akses penyimpanan lalu muat ulang.',
                markerFailedSuffix: 'Pengiriman ditahan (0 POST) karena penanda konfirmasi retur tidak dapat dibaca. Muat ulang setelah penyimpanan pulih.',
                adoptedExisting: 'Sudah ada pengajuan retur supplier yang belum terkonfirmasi untuk GR ini pada tab lain. Gunakan "Coba Ulang Retur Supplier" dengan UUID asli.',
                staleConfirmed: 'Retur supplier pada tab lain baru saja terkonfirmasi. Daftar kandidat dan saldo Karantina sedang dimuat ulang.',
                uuidMismatchRetry: 'Snapshot retur aktif di tab lain memakai UUID berbeda. Form disinkronkan ke UUID asli yang tersimpan.',
                inFlightWithSnapshot: 'Posting retur supplier untuk GR ini sedang diproses di tab lain dengan UUID yang sama. Tunggu hingga selesai atau gunakan "Coba Ulang Retur Supplier".',
                inFlightResolved: 'Posting retur supplier baru saja diproses di tab lain. Daftar kandidat dan histori sedang dimuat ulang.',
                ...(options?.messages || {}),
            },
        },
        deps
    )
}

export async function coordinateSupplierReturnReversalSubmit(
    context,
    options,
    deps = {}
) {
    return coordinateCrossTabActionSubmit(
        context,
        {
            ...options,
            messages: {
                storageUnavailableSuffix: 'Aktifkan penyimpanan browser lalu muat ulang sebelum membalikkan Retur Supplier.',
                reconcileFailedSuffix: 'Pembalikan ditahan (0 POST) agar tidak mengirim UUID ganda. Perbaiki akses penyimpanan lalu muat ulang.',
                markerFailedSuffix: 'Pembalikan ditahan (0 POST) karena penanda konfirmasi reversal tidak dapat dibaca. Muat ulang setelah penyimpanan pulih.',
                adoptedExisting: 'Sudah ada pembalikan retur supplier yang belum terkonfirmasi untuk dokumen ini pada tab lain. Gunakan "Coba Ulang Reversal" dengan UUID asli.',
                staleConfirmed: 'Pembalikan retur supplier pada tab lain baru saja terkonfirmasi. Data retur sedang dimuat ulang.',
                uuidMismatchRetry: 'Snapshot reversal di tab lain memakai UUID berbeda. Modal disinkronkan ke UUID asli yang tersimpan.',
                inFlightWithSnapshot: 'Pembalikan retur supplier sedang diproses di tab lain dengan UUID yang sama. Tunggu hingga selesai atau gunakan "Coba Ulang Reversal".',
                inFlightResolved: 'Pembalikan retur supplier baru saja diproses di tab lain. Histori dan kandidat sedang dimuat ulang.',
                ...(options?.messages || {}),
            },
        },
        deps
    )
}

export function formatDetailQuantity(value, unitCode = '', unitName = '') {
    return formatStockQuantity(value, unitCode || unitName || '')
}

export async function fetchCompleteSupplierReturnHistory({
    companyId,
    receiptId,
    listFn,
    isCurrent = () => true,
    perPage = 100,
}) {
    if (!companyId || !receiptId || typeof listFn !== 'function') {
        return { status: 'error', rows: [], error: 'Konteks perusahaan atau dokumen GR PO tidak valid.' }
    }
    if (!isCurrent()) {
        return { status: 'stale', rows: [], error: '' }
    }

    const byId = new Map()
    const collected = []
    let page = 1
    let lastPage = 1

    try {
        do {
            if (!isCurrent()) {
                return { status: 'stale', rows: [], error: '' }
            }
            const response = await listFn(companyId, receiptId, {
                view: 'history',
                per_page: perPage,
                page,
            })
            if (!isCurrent()) {
                return { status: 'stale', rows: [], error: '' }
            }
            if (!response || !Array.isArray(response.data)) {
                return {
                    status: 'error',
                    rows: [],
                    error: 'Respons server histori retur supplier tidak lengkap.',
                }
            }

            for (const row of response.data) {
                const rid = Number(row?.id || 0)
                if (rid > 0) {
                    if (!byId.has(rid)) {
                        byId.set(rid, row)
                        collected.push(row)
                    } else {
                        const idx = collected.findIndex((item) => Number(item?.id || 0) === rid)
                        if (idx >= 0) collected[idx] = row
                        byId.set(rid, row)
                    }
                } else {
                    collected.push(row)
                }
            }

            const parsedLast = Number(response?.meta?.last_page ?? 1)
            lastPage = Number.isInteger(parsedLast) && parsedLast >= 1 ? parsedLast : 1
            if (response.data.length === 0 && page >= lastPage) break
            page += 1
        } while (page <= lastPage)

        if (!isCurrent()) {
            return { status: 'stale', rows: [], error: '' }
        }
        return { status: 'ready', rows: collected, error: '' }
    } catch (err) {
        if (!isCurrent()) {
            return { status: 'stale', rows: [], error: '' }
        }
        return {
            status: 'error',
            rows: [],
            errorObj: err,
            error: err?.message || 'Gagal memuat daftar retur supplier aktif pada GR ini.',
        }
    }
}

export { parseScaledQuantity, scaledToCanonicalString, formatScaledQuantity }
