import {
    parsePositiveSafeId,
    generateUuidV4,
    normalizeUuidV4,
    normalizeEditableDecimalText,
    parseScaledDecimal4,
    formatScaledDecimal4,
    normalizeDecimal4String,
    validateDecimal4Input,
} from './manufacturing.js'
import { formatStockQuantity } from './stockQuantity.js'

const NON_NEGATIVE_DECIMAL_REGEX = /^\d{1,14}(?:\.\d{1,4})?$/
const SCALE = 10000n
const MAX_SCALED = 999999999999999999n // 99999999999999.9999

export const PRODUCTION_OP_PENDING_PREFIX = 'inventory.manufacturing.pendingOperation.v1'
export const PRODUCTION_OP_LOCK_PREFIX = 'inventory.manufacturing.pendingOperation.lock.v1'
export const PRODUCTION_OP_CROSSTAB_CHANNEL = 'inventory.manufacturing.pendingOperation.crosstab.v1'

export const PRODUCTION_ACTION_TYPES = [
    'material_issue',
    'production_batch',
    'material_return',
    'qc_result',
    'putaway',
    'production_reversal',
    'close',
    'reopen',
]

export const PRODUCTION_ACTION_LABELS = {
    material_issue: 'Pengeluaran Bahan ke WIP',
    production_batch: 'Posting Batch Produksi',
    material_return: 'Pengembalian Bahan WIP',
    qc_result: 'Inspeksi QC Produksi',
    putaway: 'Putaway Hasil Lulus QC',
    production_reversal: 'Pembalikan Mutasi Produksi',
    close: 'Penutupan Work Order',
    reopen: 'Pembukaan Kembali Work Order',
}

export const REVERSAL_SOURCE_TYPE_LABELS = {
    material_issue: 'Pengeluaran Bahan',
    production_batch: 'Batch Produksi',
    material_return: 'Pengembalian Bahan',
    qc_result: 'Hasil Inspeksi QC',
    putaway: 'Putaway Hasil QC',
}

export const REVERSAL_DEPENDENCY_HINTS = {
    putaway: 'Putaway dapat dibalik selama saldo di lokasi Barang Jadi tujuan tidak mengalami debit lanjutan yang belum dipulihkan dan lokasi historis masih bertipe Barang Jadi / QC.',
    qc_result: 'Urutan dependensi: seluruh Putaway aktif atas hasil QC ini harus dibalik lebih dahulu sebelum hasil QC dapat dibalik.',
    production_batch: 'Urutan dependensi: untuk batch jalur QC, balik seluruh Putaway aktif → balik Hasil Inspeksi QC aktif → baru balik Batch Produksi. Untuk batch jalur langsung, pastikan tidak ada debit lanjutan di Barang Jadi.',
    material_return: 'Pengembalian bahan dapat dibalik jika saldo di Bahan Baku tidak mengalami debit lanjutan yang belum dipulihkan dan pembalikan tidak menyebabkan terbit bersih melebihi kebutuhan.',
    material_issue: 'Urutan dependensi: seluruh Batch Produksi dan Pengembalian Bahan aktif yang memakai alokasi dari pengeluaran ini harus dibalik lebih dahulu hingga sisa alokasi sama dengan kuantitas awal.',
}

export const PRODUCTION_LEDGER_SOURCE_TYPES = {
    material_issue: 'manufacturing_work_order_material_issue',
    production_batch: 'manufacturing_work_order_production_batch',
    material_return: 'manufacturing_work_order_material_return',
    qc_result: 'manufacturing_work_order_production_qc_result',
    putaway: 'manufacturing_work_order_production_putaway',
    production_reversal: 'manufacturing_work_order_production_reversal',
}

// --- Exact Non-Negative Decimal Helpers (Scale 4, DECIMAL(18,4)) ---

export function parseNonNegativeScaledDecimal4(value) {
    const normalized = normalizeEditableDecimalText(value)
    if (normalized === null || !NON_NEGATIVE_DECIMAL_REGEX.test(normalized)) return null
    const [whole, frac = ''] = normalized.split('.')
    const scaled = BigInt(whole) * SCALE + BigInt(frac.padEnd(4, '0'))
    if (scaled < 0n || scaled > MAX_SCALED) return null
    return scaled
}

export function normalizeNonNegativeDecimal4String(value) {
    const scaled = parseNonNegativeScaledDecimal4(value)
    return scaled === null ? null : formatScaledDecimal4(scaled)
}

export function validateNonNegativeDecimal4Input(value, { allowsFraction = true, label = 'Kuantitas' } = {}) {
    const raw = String(value ?? '').trim()
    if (raw === '') {
        return `${label} wajib diisi.`
    }
    const normalized = normalizeEditableDecimalText(raw)
    if (normalized === null || !NON_NEGATIVE_DECIMAL_REGEX.test(normalized)) {
        return `${label} harus berupa angka nonnegatif dengan maksimal empat desimal.`
    }
    const scaled = parseNonNegativeScaledDecimal4(normalized)
    if (scaled === null) {
        return `${label} tidak boleh negatif dan tidak melebihi 99999999999999.9999.`
    }
    if (!allowsFraction && scaled % SCALE !== 0n) {
        return `${label} tidak mengizinkan pecahan untuk item satuan utuh.`
    }
    return null
}

export function compareDecimal4(a, b) {
    const sa = parseNonNegativeScaledDecimal4(a) ?? 0n
    const sb = parseNonNegativeScaledDecimal4(b) ?? 0n
    if (sa < sb) return -1
    if (sa > sb) return 1
    return 0
}

export function isPositiveDecimal4(value) {
    const scaled = parseNonNegativeScaledDecimal4(value)
    return scaled !== null && scaled > 0n
}

// --- Work Order Capability & Blocker Helpers ---

export function resolveWorkOrderCapabilities(workOrder) {
    const wo = workOrder && typeof workOrder === 'object' ? workOrder : {}
    return {
        canUpdate: wo.can_update === true,
        canRelease: wo.can_release === true,
        canCancel: wo.can_cancel === true,
        canIssueMaterials: wo.can_issue_materials === true,
        canPostProductionBatches: wo.can_post_production_batches === true,
        canReturnMaterials: wo.can_return_materials === true,
        canInspectProduction: wo.can_inspect_production === true,
        canPutawayProduction: wo.can_putaway_production === true,
        canReverseProduction: wo.can_reverse_production === true,
        canClose: wo.can_close === true,
        canReopen: wo.can_reopen === true,
    }
}

export function getWorkOrderCloseBlockers(workOrder) {
    if (!workOrder || typeof workOrder !== 'object') return []
    const blockers = []

    if (!isPositiveDecimal4(workOrder.quantity_produced)) {
        blockers.push('Belum ada output produksi aktif yang tercatat pada Work Order ini.')
    }

    const linesWithWip = (Array.isArray(workOrder.lines) ? workOrder.lines : []).filter((line) =>
        isPositiveDecimal4(line?.quantity_in_wip)
    )
    if (linesWithWip.length > 0) {
        const codes = linesWithWip.map((l) => `${l.component_item_code} (${formatStockQuantity(l.quantity_in_wip, l.unit_code || '')})`).join(', ')
        blockers.push(`Masih ada alokasi bahan tersisa di WIP yang belum dikonsumsi atau dikembalikan: ${codes}.`)
    }

    if (isPositiveDecimal4(workOrder.quantity_pending_qc)) {
        blockers.push(`Masih ada ${formatStockQuantity(workOrder.quantity_pending_qc, workOrder.product_unit_code || '')} hasil produksi menunggu inspeksi QC.`)
    }

    if (isPositiveDecimal4(workOrder.quantity_passed_pending_putaway)) {
        blockers.push(`Masih ada ${formatStockQuantity(workOrder.quantity_passed_pending_putaway, workOrder.product_unit_code || '')} hasil lulus QC menunggu putaway ke Barang Jadi.`)
    }

    return blockers
}

export function isWorkOrderOutputBelowTarget(workOrder) {
    if (!workOrder || typeof workOrder !== 'object') return false
    return compareDecimal4(workOrder.quantity_produced ?? '0.0000', workOrder.target_quantity ?? '0.0000') < 0
}

export function summarizeWorkOrderAvailability(workOrder) {
    const lines = Array.isArray(workOrder?.lines) ? workOrder.lines : []
    let shortageCount = 0
    let notComparableCount = 0
    let wipLineCount = 0
    let remainingToIssueCount = 0

    for (const line of lines) {
        if (line?.availability_status === 'not_comparable') {
            notComparableCount += 1
        } else if (line?.availability_status === 'comparable' && isPositiveDecimal4(line?.quantity_shortage)) {
            shortageCount += 1
        }
        if (isPositiveDecimal4(line?.quantity_in_wip)) {
            wipLineCount += 1
        }
        if (isPositiveDecimal4(line?.quantity_remaining_to_issue ?? line?.quantity_required)) {
            remainingToIssueCount += 1
        }
    }

    let status = 'sufficient'
    if (lines.length === 0) {
        status = 'empty'
    } else if (notComparableCount > 0 && shortageCount > 0) {
        status = 'mixed'
    } else if (notComparableCount > 0) {
        status = 'not_comparable'
    } else if (shortageCount > 0) {
        status = 'shortage'
    }

    return {
        status,
        totalLines: lines.length,
        shortageCount,
        notComparableCount,
        wipLineCount,
        remainingToIssueCount,
    }
}

export function resolveWorkOrderActionPlan(workOrder, capabilitiesInput = null) {
    if (!workOrder || typeof workOrder !== 'object') {
        return { primary: null, secondary: [] }
    }
    const caps = capabilitiesInput || resolveWorkOrderCapabilities(workOrder)
    const status = workOrder.status

    if (status === 'draft') {
        const actions = []
        if (caps.canRelease) {
            actions.push({ key: 'release', label: 'Rilis Work Order', testId: 'wo-open-release-btn', kind: 'draft', action: 'release', variant: 'emerald' })
        }
        if (caps.canUpdate) {
            actions.push({ key: 'edit', label: 'Ubah Draft', testId: 'wo-edit-btn', kind: 'draft', action: 'edit', variant: 'neutral' })
        }
        if (caps.canCancel) {
            actions.push({ key: 'cancel', label: 'Batalkan Draft', testId: 'wo-open-cancel-btn', kind: 'draft', action: 'cancel', variant: 'danger' })
        }
        return { primary: actions[0] || null, secondary: actions.slice(1) }
    }

    if (status === 'closed') {
        const actions = []
        if (caps.canReopen) {
            actions.push({ key: 'reopen', label: 'Buka Kembali WO', testId: 'wo-op-open-reopen-btn', kind: 'operation', action: 'reopen', variant: 'amber' })
        }
        return { primary: actions[0] || null, secondary: actions.slice(1) }
    }

    if (status !== 'released') {
        return { primary: null, secondary: [] }
    }

    const availableByKey = {}
    const orderedKeys = []
    const register = (item) => {
        availableByKey[item.key] = item
        orderedKeys.push(item.key)
    }

    if (caps.canIssueMaterials) {
        register({ key: 'material_issue', label: 'Keluarkan Bahan', testId: 'wo-op-open-issue-btn', kind: 'operation', action: 'material_issue', variant: 'primary' })
    }
    if (caps.canPostProductionBatches) {
        register({ key: 'production_batch', label: 'Catat Batch Produksi', testId: 'wo-op-open-batch-btn', kind: 'operation', action: 'production_batch', variant: 'emerald' })
    }
    if (caps.canInspectProduction) {
        register({ key: 'qc_inspect', label: 'Inspeksi QC', testId: 'wo-op-go-qc-btn', kind: 'navigate_production', action: 'qc_result', variant: 'indigo' })
    }
    if (caps.canPutawayProduction) {
        register({ key: 'qc_putaway', label: 'Putaway Lulus QC', testId: 'wo-op-go-putaway-btn', kind: 'navigate_production', action: 'putaway', variant: 'emerald' })
    }
    if (caps.canReturnMaterials) {
        register({ key: 'material_return', label: 'Kembalikan Bahan WIP', testId: 'wo-op-open-return-btn', kind: 'operation', action: 'material_return', variant: 'neutral' })
    }
    if (caps.canClose) {
        register({ key: 'close', label: 'Tutup WO', testId: 'wo-op-open-close-btn', kind: 'operation', action: 'close', variant: 'blue' })
    }

    if (orderedKeys.length === 0) {
        return { primary: null, secondary: [] }
    }

    const hasPendingQc = isPositiveDecimal4(workOrder.quantity_pending_qc)
    const hasPendingPutaway = isPositiveDecimal4(workOrder.quantity_passed_pending_putaway)
    const avail = summarizeWorkOrderAvailability(workOrder)
    const readyToClose = getWorkOrderCloseBlockers(workOrder).length === 0

    let primaryKey = null
    if (readyToClose && availableByKey.close) {
        primaryKey = 'close'
    } else if (hasPendingQc && availableByKey.qc_inspect) {
        primaryKey = 'qc_inspect'
    } else if (hasPendingPutaway && availableByKey.qc_putaway) {
        primaryKey = 'qc_putaway'
    } else if (avail.wipLineCount > 0 && availableByKey.production_batch) {
        primaryKey = 'production_batch'
    } else if (avail.remainingToIssueCount > 0 && availableByKey.material_issue) {
        primaryKey = 'material_issue'
    } else {
        primaryKey = orderedKeys[0]
    }

    const primary = availableByKey[primaryKey]
    const secondary = orderedKeys.filter((k) => k !== primaryKey).map((k) => availableByKey[k])
    return { primary, secondary }
}

// --- Location & Allocation Helpers ---

export function filterActiveLocationsByType(locations = [], type) {
    if (!Array.isArray(locations)) return []
    return locations.filter((loc) => loc && loc.is_active !== false && loc.type === type)
}

export function extractPositiveWipAllocations(materialIssues = []) {
    const seen = new Set()
    const allocations = []
    for (const issue of Array.isArray(materialIssues) ? materialIssues : []) {
        if (!issue || issue.is_reversed || issue.reversed_at) continue
        const lines = Array.isArray(issue.lines) ? issue.lines : []
        for (const line of lines) {
            const allocId = parsePositiveSafeId(line?.id)
            if (!allocId || seen.has(allocId)) continue
            if (!isPositiveDecimal4(line?.wip_quantity_remaining)) continue
            seen.add(allocId)
            allocations.push({
                id: allocId,
                material_issue_line_id: allocId,
                material_issue_id: parsePositiveSafeId(issue.id),
                work_order_line_id: parsePositiveSafeId(line.work_order_line_id),
                stock_item_id: parsePositiveSafeId(line.stock_item_id),
                unit_id: parsePositiveSafeId(line.unit_id),
                item_code: line.item_code || `#${line.stock_item_id}`,
                item_name: line.item_name || 'Bahan',
                unit_code: line.unit_code || '',
                quantity: String(line.quantity ?? '0.0000'),
                wip_quantity_remaining: String(line.wip_quantity_remaining ?? '0.0000'),
                wip_location_id: parsePositiveSafeId(issue.wip_location_id),
                wip_location: issue.wip_location || null,
                posted_at: issue.posted_at || null,
            })
        }
    }
    return allocations
}

export function mergeUniqueAllocations(existingList = [], incomingList = []) {
    const map = new Map()
    for (const item of existingList) {
        const id = parsePositiveSafeId(item?.material_issue_line_id ?? item?.id)
        if (id) map.set(id, item)
    }
    for (const item of incomingList) {
        const id = parsePositiveSafeId(item?.material_issue_line_id ?? item?.id)
        if (id) map.set(id, item)
    }
    return Array.from(map.values())
}

// --- Validation Error Mapping (Preserving Row Index) ---

export function mapProductionServerValidationErrors(errors = {}) {
    const fieldErrors = {}
    const lineErrors = {}
    for (const [key, messages] of Object.entries(errors || {})) {
        const msg = Array.isArray(messages) ? messages[0] : String(messages)
        const match = /^lines\.(\d+)\.(.+)$/.exec(key)
        if (match) {
            const idx = Number(match[1])
            lineErrors[idx] = { ...(lineErrors[idx] || {}), [match[2]]: msg }
        } else {
            fieldErrors[key] = msg
        }
    }
    return { fieldErrors, lineErrors }
}

// --- Operational Form Validators & Payload Builders ---

function lookupAllowsFraction(stockItemId, stockItemsById) {
    const id = parsePositiveSafeId(stockItemId)
    if (!id || !(stockItemsById instanceof Map)) return true
    const meta = stockItemsById.get(id)
    if (!meta || meta.allows_fraction === undefined) return true
    return Boolean(meta.allows_fraction)
}

export function validateMaterialIssueForm(form, { woLinesById = new Map(), stockItemsById = new Map() } = {}) {
    const fieldErrors = {}
    const lineErrors = {}

    if (!parsePositiveSafeId(form?.source_location_id)) {
        fieldErrors.source_location_id = 'Lokasi Bahan Baku asal wajib dipilih.'
    }
    if (!parsePositiveSafeId(form?.wip_location_id)) {
        fieldErrors.wip_location_id = 'Lokasi WIP tujuan wajib dipilih.'
    }

    const rawLines = Array.isArray(form?.lines) ? form.lines : []
    if (rawLines.length === 0) {
        fieldErrors.lines = 'Minimal satu baris pengeluaran bahan wajib diisi.'
    }

    const seenLineIds = new Set()
    rawLines.forEach((line, index) => {
        const rowErr = {}
        const woLineId = parsePositiveSafeId(line?.work_order_line_id)
        const woLine = woLineId ? woLinesById.get(woLineId) : null

        if (!woLineId) {
            rowErr.work_order_line_id = 'Baris bahan Work Order wajib dipilih.'
        } else if (seenLineIds.has(woLineId)) {
            rowErr.work_order_line_id = 'Baris bahan Work Order tidak boleh duplikat.'
        } else {
            seenLineIds.add(woLineId)
        }

        const allowsFraction = woLine
            ? lookupAllowsFraction(woLine.component_stock_item_id, stockItemsById)
            : true
        const qtyErr = validateDecimal4Input(line?.quantity, {
            allowsFraction,
            label: 'Kuantitas pengeluaran',
        })
        if (qtyErr) {
            rowErr.quantity = qtyErr
        }

        if (Object.keys(rowErr).length > 0) {
            lineErrors[index] = rowErr
        }
    })

    return {
        isValid: Object.keys(fieldErrors).length === 0 && Object.keys(lineErrors).length === 0,
        fieldErrors,
        lineErrors,
    }
}

export function buildMaterialIssuePayload(form, expectedVersion, clientRequestId) {
    return {
        client_request_id: normalizeUuidV4(clientRequestId) || generateUuidV4(),
        expected_version: Number(expectedVersion),
        source_location_id: parsePositiveSafeId(form.source_location_id),
        wip_location_id: parsePositiveSafeId(form.wip_location_id),
        note: String(form.note ?? '').trim() || null,
        lines: (Array.isArray(form.lines) ? form.lines : []).map((line) => ({
            work_order_line_id: parsePositiveSafeId(line.work_order_line_id),
            quantity: normalizeDecimal4String(line.quantity),
        })),
    }
}

export function validateProductionBatchForm(form, { allocationsById = new Map(), productStockItemId = null, stockItemsById = new Map() } = {}) {
    const fieldErrors = {}
    const lineErrors = {}

    const mode = form?.destination_mode === 'qc' ? 'qc' : 'finished_goods'
    if (mode === 'qc') {
        if (!parsePositiveSafeId(form?.qc_location_id)) {
            fieldErrors.qc_location_id = 'Lokasi QC tujuan wajib dipilih untuk jalur QC.'
        }
    } else if (!parsePositiveSafeId(form?.finished_goods_location_id)) {
        fieldErrors.finished_goods_location_id = 'Lokasi Barang Jadi tujuan wajib dipilih untuk jalur langsung.'
    }

    const productAllowsFraction = lookupAllowsFraction(productStockItemId, stockItemsById)
    const outputErr = validateDecimal4Input(form?.output_quantity, {
        allowsFraction: productAllowsFraction,
        label: 'Kuantitas hasil produksi',
    })
    if (outputErr) {
        fieldErrors.output_quantity = outputErr
    }

    const rawLines = Array.isArray(form?.lines) ? form.lines : []
    if (rawLines.length === 0) {
        fieldErrors.lines = 'Minimal satu baris alokasi konsumsi WIP wajib diisi.'
    }

    const seenAllocIds = new Set()
    rawLines.forEach((line, index) => {
        const rowErr = {}
        const allocId = parsePositiveSafeId(line?.material_issue_line_id)
        const alloc = allocId ? allocationsById.get(allocId) : null

        if (!allocId) {
            rowErr.material_issue_line_id = 'Alokasi pengeluaran WIP wajib dipilih.'
        } else if (seenAllocIds.has(allocId)) {
            rowErr.material_issue_line_id = 'Alokasi pengeluaran WIP tidak boleh duplikat.'
        } else {
            seenAllocIds.add(allocId)
        }

        const allowsFraction = alloc
            ? lookupAllowsFraction(alloc.stock_item_id, stockItemsById)
            : true
        const qtyErr = validateDecimal4Input(line?.quantity, {
            allowsFraction,
            label: 'Kuantitas konsumsi',
        })
        if (qtyErr) {
            rowErr.quantity = qtyErr
        } else if (alloc && compareDecimal4(line.quantity, alloc.wip_quantity_remaining) > 0) {
            rowErr.quantity = `Kuantitas konsumsi melebihi sisa alokasi WIP (${formatStockQuantity(alloc.wip_quantity_remaining, alloc.unit_code || '')}).`
        }

        if (Object.keys(rowErr).length > 0) {
            lineErrors[index] = rowErr
        }
    })

    return {
        isValid: Object.keys(fieldErrors).length === 0 && Object.keys(lineErrors).length === 0,
        fieldErrors,
        lineErrors,
    }
}

export function buildProductionBatchPayload(form, expectedVersion, clientRequestId) {
    const mode = form?.destination_mode === 'qc' ? 'qc' : 'finished_goods'
    const payload = {
        client_request_id: normalizeUuidV4(clientRequestId) || generateUuidV4(),
        expected_version: Number(expectedVersion),
        output_quantity: normalizeDecimal4String(form.output_quantity),
        note: String(form.note ?? '').trim() || null,
        lines: (Array.isArray(form.lines) ? form.lines : []).map((line) => ({
            material_issue_line_id: parsePositiveSafeId(line.material_issue_line_id),
            quantity: normalizeDecimal4String(line.quantity),
        })),
    }

    if (mode === 'qc') {
        payload.qc_location_id = parsePositiveSafeId(form.qc_location_id)
    } else {
        payload.finished_goods_location_id = parsePositiveSafeId(form.finished_goods_location_id)
    }

    return payload
}

export function validateMaterialReturnForm(form, { allocationsById = new Map(), stockItemsById = new Map() } = {}) {
    const fieldErrors = {}
    const lineErrors = {}

    if (!parsePositiveSafeId(form?.destination_location_id)) {
        fieldErrors.destination_location_id = 'Lokasi Bahan Baku tujuan wajib dipilih.'
    }

    const rawLines = Array.isArray(form?.lines) ? form.lines : []
    if (rawLines.length === 0) {
        fieldErrors.lines = 'Minimal satu baris alokasi pengembalian wajib diisi.'
    }

    const seenAllocIds = new Set()
    rawLines.forEach((line, index) => {
        const rowErr = {}
        const allocId = parsePositiveSafeId(line?.material_issue_line_id)
        const alloc = allocId ? allocationsById.get(allocId) : null

        if (!allocId) {
            rowErr.material_issue_line_id = 'Alokasi WIP yang dikembalikan wajib dipilih.'
        } else if (seenAllocIds.has(allocId)) {
            rowErr.material_issue_line_id = 'Alokasi WIP tidak boleh duplikat.'
        } else {
            seenAllocIds.add(allocId)
        }

        const allowsFraction = alloc
            ? lookupAllowsFraction(alloc.stock_item_id, stockItemsById)
            : true
        const qtyErr = validateDecimal4Input(line?.quantity, {
            allowsFraction,
            label: 'Kuantitas pengembalian',
        })
        if (qtyErr) {
            rowErr.quantity = qtyErr
        } else if (alloc && compareDecimal4(line.quantity, alloc.wip_quantity_remaining) > 0) {
            rowErr.quantity = `Kuantitas pengembalian melebihi sisa alokasi WIP (${formatStockQuantity(alloc.wip_quantity_remaining, alloc.unit_code || '')}).`
        }

        if (Object.keys(rowErr).length > 0) {
            lineErrors[index] = rowErr
        }
    })

    return {
        isValid: Object.keys(fieldErrors).length === 0 && Object.keys(lineErrors).length === 0,
        fieldErrors,
        lineErrors,
    }
}

export function buildMaterialReturnPayload(form, expectedVersion, clientRequestId) {
    return {
        client_request_id: normalizeUuidV4(clientRequestId) || generateUuidV4(),
        expected_version: Number(expectedVersion),
        destination_location_id: parsePositiveSafeId(form.destination_location_id),
        note: String(form.note ?? '').trim() || null,
        lines: (Array.isArray(form.lines) ? form.lines : []).map((line) => ({
            material_issue_line_id: parsePositiveSafeId(line.material_issue_line_id),
            quantity: normalizeDecimal4String(line.quantity),
        })),
    }
}

export function validateProductionQcResultForm(form, { batchOutputQuantity, productStockItemId = null, stockItemsById = new Map() } = {}) {
    const fieldErrors = {}
    const allowsFraction = lookupAllowsFraction(productStockItemId, stockItemsById)

    const passErr = validateNonNegativeDecimal4Input(form?.passed_quantity, {
        allowsFraction,
        label: 'Kuantitas lulus QC',
    })
    if (passErr) fieldErrors.passed_quantity = passErr

    const failErr = validateNonNegativeDecimal4Input(form?.failed_quantity, {
        allowsFraction,
        label: 'Kuantitas gagal QC',
    })
    if (failErr) fieldErrors.failed_quantity = failErr

    const passScaled = parseNonNegativeScaledDecimal4(form?.passed_quantity)
    const failScaled = parseNonNegativeScaledDecimal4(form?.failed_quantity)
    const expectedScaled = parseScaledDecimal4(batchOutputQuantity)

    if (passScaled !== null && failScaled !== null && expectedScaled !== null) {
        if (passScaled + failScaled !== expectedScaled) {
            const totalText = formatStockQuantity(formatScaledDecimal4(passScaled + failScaled))
            const expectedText = formatStockQuantity(formatScaledDecimal4(expectedScaled))
            fieldErrors.passed_quantity = `Jumlah lulus + gagal (${totalText}) harus sama persis dengan output batch (${expectedText}).`
        }
    }

    if (failScaled !== null && failScaled > 0n && !parsePositiveSafeId(form?.quarantine_location_id)) {
        fieldErrors.quarantine_location_id = 'Lokasi Karantina wajib dipilih ketika kuantitas gagal lebih dari nol.'
    }

    return {
        isValid: Object.keys(fieldErrors).length === 0,
        fieldErrors,
        lineErrors: {},
    }
}

export function buildProductionQcResultPayload(form, expectedVersion, clientRequestId) {
    const failedScaled = parseNonNegativeScaledDecimal4(form.failed_quantity)
    return {
        client_request_id: normalizeUuidV4(clientRequestId) || generateUuidV4(),
        expected_version: Number(expectedVersion),
        passed_quantity: normalizeNonNegativeDecimal4String(form.passed_quantity),
        failed_quantity: normalizeNonNegativeDecimal4String(form.failed_quantity),
        quarantine_location_id: failedScaled !== null && failedScaled > 0n
            ? parsePositiveSafeId(form.quarantine_location_id)
            : null,
        note: String(form.note ?? '').trim() || null,
    }
}

export function validateProductionPutawayForm(form, { maxPendingPutaway = null, productStockItemId = null, stockItemsById = new Map() } = {}) {
    const fieldErrors = {}
    const allowsFraction = lookupAllowsFraction(productStockItemId, stockItemsById)

    if (!parsePositiveSafeId(form?.qc_result_id)) {
        fieldErrors.qc_result_id = 'Hasil inspeksi QC aktif wajib dipilih.'
    }
    if (!parsePositiveSafeId(form?.finished_goods_location_id)) {
        fieldErrors.finished_goods_location_id = 'Lokasi Barang Jadi tujuan wajib dipilih.'
    }

    const qtyErr = validateDecimal4Input(form?.quantity, {
        allowsFraction,
        label: 'Kuantitas putaway',
    })
    if (qtyErr) {
        fieldErrors.quantity = qtyErr
    } else if (maxPendingPutaway !== null && maxPendingPutaway !== undefined && compareDecimal4(form.quantity, maxPendingPutaway) > 0) {
        fieldErrors.quantity = `Kuantitas putaway melebihi sisa hasil lulus QC (${formatStockQuantity(maxPendingPutaway)}).`
    }

    return {
        isValid: Object.keys(fieldErrors).length === 0,
        fieldErrors,
        lineErrors: {},
    }
}

export function buildProductionPutawayPayload(form, expectedVersion, clientRequestId) {
    return {
        client_request_id: normalizeUuidV4(clientRequestId) || generateUuidV4(),
        expected_version: Number(expectedVersion),
        qc_result_id: parsePositiveSafeId(form.qc_result_id),
        finished_goods_location_id: parsePositiveSafeId(form.finished_goods_location_id),
        quantity: normalizeDecimal4String(form.quantity),
        note: String(form.note ?? '').trim() || null,
    }
}

export function validateProductionReversalForm(form) {
    const fieldErrors = {}
    const sourceType = String(form?.source_type ?? '').trim()
    if (!Object.prototype.hasOwnProperty.call(REVERSAL_SOURCE_TYPE_LABELS, sourceType)) {
        fieldErrors.source_type = 'Tipe dokumen sumber pembalikan tidak valid.'
    }
    if (!parsePositiveSafeId(form?.source_id)) {
        fieldErrors.source_id = 'ID dokumen sumber pembalikan wajib tersedia.'
    }
    const reason = String(form?.reason ?? '').trim()
    if (!reason) {
        fieldErrors.reason = 'Alasan pembalikan wajib diisi.'
    } else if (reason.length > 1000) {
        fieldErrors.reason = 'Alasan pembalikan maksimal 1000 karakter.'
    }
    return {
        isValid: Object.keys(fieldErrors).length === 0,
        fieldErrors,
        lineErrors: {},
    }
}

export function buildProductionReversalPayload(form, expectedVersion, clientRequestId) {
    return {
        client_request_id: normalizeUuidV4(clientRequestId) || generateUuidV4(),
        expected_version: Number(expectedVersion),
        source_type: String(form.source_type).trim(),
        source_id: parsePositiveSafeId(form.source_id),
        reason: String(form.reason ?? '').trim(),
    }
}

export function validateWorkOrderCloseForm(form, { isUnderTarget = false } = {}) {
    const fieldErrors = {}
    const reason = String(form?.reason ?? '').trim()
    if (isUnderTarget && !reason) {
        fieldErrors.reason = 'Alasan penutupan wajib diisi karena output produksi di bawah target Work Order.'
    } else if (reason.length > 1000) {
        fieldErrors.reason = 'Alasan penutupan maksimal 1000 karakter.'
    }
    return {
        isValid: Object.keys(fieldErrors).length === 0,
        fieldErrors,
        lineErrors: {},
    }
}

export function buildWorkOrderClosePayload(form, expectedVersion, clientRequestId) {
    return {
        client_request_id: normalizeUuidV4(clientRequestId) || generateUuidV4(),
        expected_version: Number(expectedVersion),
        reason: String(form.reason ?? '').trim() || null,
    }
}

export function validateWorkOrderReopenForm(form) {
    const fieldErrors = {}
    const reason = String(form?.reason ?? '').trim()
    if (!reason) {
        fieldErrors.reason = 'Alasan pembukaan kembali Work Order wajib diisi.'
    } else if (reason.length > 1000) {
        fieldErrors.reason = 'Alasan pembukaan kembali maksimal 1000 karakter.'
    }
    return {
        isValid: Object.keys(fieldErrors).length === 0,
        fieldErrors,
        lineErrors: {},
    }
}

export function buildWorkOrderReopenPayload(form, expectedVersion, clientRequestId) {
    return {
        client_request_id: normalizeUuidV4(clientRequestId) || generateUuidV4(),
        expected_version: Number(expectedVersion),
        reason: String(form.reason ?? '').trim(),
    }
}

// --- Separate Operational Pending Recovery (localStorage + Web Locks + Cross-Tab Sync) ---

function resolveLocalStorage(storage) {
    if (storage) return storage
    try {
        return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null
    } catch {
        return null
    }
}

function broadcastOpPendingEvent(detail) {
    try {
        if (typeof globalThis.BroadcastChannel === 'function') {
            const ch = new globalThis.BroadcastChannel(PRODUCTION_OP_CROSSTAB_CHANNEL)
            ch.postMessage(detail)
            ch.close()
        }
    } catch {
        // Ignore if BroadcastChannel unavailable
    }
}

function normalizeTargetKey(targetKey) {
    if (targetKey === null || targetKey === undefined) return ''
    return String(targetKey).trim().replace(/[^a-zA-Z0-9_-]/g, '')
}

export function getPendingProductionOperationPrefix(userId, companyId, workOrderId) {
    const uid = parsePositiveSafeId(userId)
    const cid = parsePositiveSafeId(companyId)
    const wid = parsePositiveSafeId(workOrderId)
    if (!uid || !cid || !wid) return null
    return `${PRODUCTION_OP_PENDING_PREFIX}:u${uid}:c${cid}:wo${wid}:`
}

export function getPendingProductionOperationKey(userId, companyId, workOrderId, actionType, targetKey = '') {
    const prefix = getPendingProductionOperationPrefix(userId, companyId, workOrderId)
    if (!prefix || !PRODUCTION_ACTION_TYPES.includes(actionType)) return null
    const cleanTarget = normalizeTargetKey(targetKey)
    return cleanTarget ? `${prefix}${actionType}:${cleanTarget}` : `${prefix}${actionType}`
}

export function loadPendingProductionOperation(userId, companyId, workOrderId, actionType, { targetKey = '', storage = null } = {}) {
    const key = getPendingProductionOperationKey(userId, companyId, workOrderId, actionType, targetKey)
    const store = resolveLocalStorage(storage)
    if (!key || !store || typeof store.getItem !== 'function') return null

    try {
        const raw = store.getItem(key)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object') return null
        if (Number(parsed.userId) !== parsePositiveSafeId(userId)) return null
        if (Number(parsed.companyId) !== parsePositiveSafeId(companyId)) return null
        if (Number(parsed.workOrderId) !== parsePositiveSafeId(workOrderId)) return null
        if (parsed.actionType !== actionType) return null
        if (normalizeTargetKey(parsed.targetKey) !== normalizeTargetKey(targetKey)) return null
        const uuid = normalizeUuidV4(parsed.payload?.client_request_id ?? parsed.clientRequestId)
        if (!uuid) return null
        return {
            ...parsed,
            key,
            targetKey: normalizeTargetKey(parsed.targetKey),
            clientRequestId: uuid,
            payload: { ...parsed.payload, client_request_id: uuid },
        }
    } catch {
        return null
    }
}

export function listPendingProductionOperationsForWorkOrder(userId, companyId, workOrderId, { storage = null } = {}) {
    const prefix = getPendingProductionOperationPrefix(userId, companyId, workOrderId)
    const store = resolveLocalStorage(storage)
    if (!prefix || !store || typeof store.getItem !== 'function') return []

    const keys = []
    try {
        if (typeof store.length === 'number' && typeof store.key === 'function') {
            for (let i = 0; i < store.length; i++) {
                const k = store.key(i)
                if (typeof k === 'string' && k.startsWith(prefix)) keys.push(k)
            }
        } else if (store && typeof store === 'object') {
            for (const k of Object.keys(store)) {
                if (k.startsWith(prefix)) keys.push(k)
            }
        }
    } catch {
        return []
    }

    const records = []
    for (const k of keys) {
        const rest = k.slice(prefix.length)
        const colonIdx = rest.indexOf(':')
        const actionType = colonIdx >= 0 ? rest.slice(0, colonIdx) : rest
        const targetKey = colonIdx >= 0 ? rest.slice(colonIdx + 1) : ''
        const rec = loadPendingProductionOperation(userId, companyId, workOrderId, actionType, { targetKey, storage: store })
        if (rec) records.push(rec)
    }

    records.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    return records
}

export function savePendingProductionOperation(
    userId,
    companyId,
    workOrderId,
    actionType,
    payload,
    { targetKey = '', batchId = null, sourceType = null, sourceId = null, summary = null, state = 'in_flight', storage = null } = {},
) {
    const key = getPendingProductionOperationKey(userId, companyId, workOrderId, actionType, targetKey)
    const store = resolveLocalStorage(storage)
    if (!key || !store || typeof store.setItem !== 'function') return null

    const uuid = normalizeUuidV4(payload?.client_request_id)
    if (!uuid) return null

    const frozenPayload = JSON.parse(JSON.stringify({ ...payload, client_request_id: uuid }))
    const record = {
        key,
        userId: parsePositiveSafeId(userId),
        companyId: parsePositiveSafeId(companyId),
        workOrderId: parsePositiveSafeId(workOrderId),
        actionType,
        targetKey: normalizeTargetKey(targetKey),
        batchId: parsePositiveSafeId(batchId),
        sourceType: sourceType ? String(sourceType) : null,
        sourceId: parsePositiveSafeId(sourceId),
        clientRequestId: uuid,
        state: state === 'uncertain' ? 'uncertain' : 'in_flight',
        payload: frozenPayload,
        summary,
        updatedAt: new Date().toISOString(),
    }

    try {
        store.setItem(key, JSON.stringify(record))
        if (typeof store.getItem === 'function') {
            const verified = loadPendingProductionOperation(userId, companyId, workOrderId, actionType, {
                targetKey,
                storage: store,
            })
            if (!verified || verified.clientRequestId !== uuid) {
                return null
            }
        }
        broadcastOpPendingEvent({ type: 'saved', key, prefix: getPendingProductionOperationPrefix(userId, companyId, workOrderId), record })
        return record
    } catch {
        return null
    }
}

export async function withPendingProductionOperationMutex(userId, companyId, workOrderId, actionType, targetKey, callback) {
    const key = getPendingProductionOperationKey(userId, companyId, workOrderId, actionType, targetKey)
    const lockName = key ? `${PRODUCTION_OP_LOCK_PREFIX}:${key}` : null
    if (lockName && typeof globalThis.navigator?.locks?.request === 'function') {
        return globalThis.navigator.locks.request(lockName, async () => callback())
    }
    return callback()
}

export function acquirePendingProductionOperation(
    userId,
    companyId,
    workOrderId,
    actionType,
    payload,
    { targetKey = '', batchId = null, sourceType = null, sourceId = null, summary = null, storage = null } = {},
) {
    const key = getPendingProductionOperationKey(userId, companyId, workOrderId, actionType, targetKey)
    const store = resolveLocalStorage(storage)
    if (!key || !store || typeof store.setItem !== 'function' || typeof store.getItem !== 'function') {
        return { acquired: false, existing: null, record: null, reused: false, reason: 'storage_unavailable' }
    }

    try {
        store.getItem(key)
    } catch {
        return { acquired: false, existing: null, record: null, reused: false, reason: 'storage_unavailable' }
    }

    const existing = loadPendingProductionOperation(userId, companyId, workOrderId, actionType, {
        targetKey,
        storage: store,
    })
    const incomingUuid = normalizeUuidV4(payload?.client_request_id)
    if (existing) {
        if (!incomingUuid || existing.clientRequestId !== incomingUuid) {
            return { acquired: false, existing, record: null, reused: false, reason: 'existing_pending' }
        }
        return { acquired: true, existing: null, record: existing, reused: true, reason: null }
    }

    const record = savePendingProductionOperation(userId, companyId, workOrderId, actionType, payload, {
        targetKey,
        batchId,
        sourceType,
        sourceId,
        summary,
        state: 'in_flight',
        storage: store,
    })
    if (!record) {
        return { acquired: false, existing: null, record: null, reused: false, reason: 'storage_failed' }
    }
    return { acquired: true, existing: null, record, reused: false, reason: null }
}

export function markPendingProductionOperationUncertain(
    userId,
    companyId,
    workOrderId,
    actionType,
    expectedClientRequestId,
    { targetKey = '', storage = null } = {},
) {
    const existing = loadPendingProductionOperation(userId, companyId, workOrderId, actionType, {
        targetKey,
        storage,
    })
    const expectedUuid = normalizeUuidV4(expectedClientRequestId)
    if (!existing || !expectedUuid || existing.clientRequestId !== expectedUuid) {
        return null
    }
    return savePendingProductionOperation(userId, companyId, workOrderId, actionType, existing.payload, {
        targetKey: existing.targetKey,
        batchId: existing.batchId,
        sourceType: existing.sourceType,
        sourceId: existing.sourceId,
        summary: existing.summary ?? null,
        state: 'uncertain',
        storage,
    })
}

export function clearPendingProductionOperation(
    userId,
    companyId,
    workOrderId,
    actionType,
    { targetKey = '', expectedClientRequestId = null, storage = null } = {},
) {
    const key = getPendingProductionOperationKey(userId, companyId, workOrderId, actionType, targetKey)
    const store = resolveLocalStorage(storage)
    if (!key || !store || typeof store.removeItem !== 'function') return false

    if (expectedClientRequestId !== null && expectedClientRequestId !== undefined) {
        const expectedUuid = normalizeUuidV4(expectedClientRequestId)
        const existing = loadPendingProductionOperation(userId, companyId, workOrderId, actionType, {
            targetKey,
            storage: store,
        })
        if (!expectedUuid || !existing || existing.clientRequestId !== expectedUuid) {
            return false
        }
    }

    try {
        store.removeItem(key)
        broadcastOpPendingEvent({
            type: 'cleared',
            key,
            prefix: getPendingProductionOperationPrefix(userId, companyId, workOrderId),
            expectedClientRequestId,
        })
        return true
    } catch {
        return false
    }
}

export function subscribePendingProductionOperationsForWorkOrder(userId, companyId, workOrderId, callback) {
    const prefix = getPendingProductionOperationPrefix(userId, companyId, workOrderId)
    if (!prefix || typeof callback !== 'function') return () => {}

    const notify = () => callback(listPendingProductionOperationsForWorkOrder(userId, companyId, workOrderId))

    const onStorage = (event) => {
        if (event?.key === null || (typeof event?.key === 'string' && event.key.startsWith(prefix))) {
            notify()
        }
    }

    let channel = null
    try {
        if (typeof globalThis.window?.addEventListener === 'function') {
            globalThis.window.addEventListener('storage', onStorage)
        }
        if (typeof globalThis.BroadcastChannel === 'function') {
            channel = new globalThis.BroadcastChannel(PRODUCTION_OP_CROSSTAB_CHANNEL)
            channel.onmessage = (event) => {
                const msgKey = event?.data?.key
                const msgPrefix = event?.data?.prefix
                if ((typeof msgKey === 'string' && msgKey.startsWith(prefix)) || msgPrefix === prefix) {
                    notify()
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
            if (channel) channel.close()
        } catch {
            // Ignore cleanup errors
        }
    }
}
