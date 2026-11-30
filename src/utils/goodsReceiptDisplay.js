import {
    formatStockQuantity,
    normalizeQuantityInput,
} from './stockQuantity.js'

const SCALE = 10000n

/**
 * Resolves a human-readable unit label from a Goods Receipt item payload.
 *
 * @param {object|null|undefined} itemRow
 * @returns {string}
 */
export function resolveGoodsReceiptItemUnit(itemRow) {
    if (!itemRow || typeof itemRow !== 'object') return ''
    return String(
        itemRow.unit?.code
        || itemRow.unit?.name
        || itemRow.unit_code
        || itemRow.unit_name
        || ''
    ).trim()
}

/**
 * Converts numeric or string quantity inputs into a fixed 4-decimal dot string
 * without exposing floating-point rounding artifacts.
 *
 * @param {number|string|null|undefined} value
 * @returns {string}
 */
export function normalizeGoodsReceiptQuantityString(value) {
    if (value === null || value === undefined || value === '') return '0.0000'
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || value < 0) return '0.0000'
        return value.toFixed(4)
    }
    const raw = String(value).trim()
    if (!raw) return '0.0000'
    const normalized = normalizeQuantityInput(raw)
    if (normalized.valid) return normalized.scaled
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed.toFixed(4)
    return '0.0000'
}

function parseScaledQuantity(value) {
    const fixed = normalizeGoodsReceiptQuantityString(value)
    const [wholePart, fracPart = ''] = fixed.split('.')
    return BigInt(wholePart || '0') * SCALE + BigInt(fracPart.padEnd(4, '0').slice(0, 4))
}

function formatScaledQuantity(scaled, unit = '') {
    const whole = scaled / SCALE
    const frac = (scaled % SCALE).toString().padStart(4, '0')
    return formatStockQuantity(`${whole}.${frac}`, unit)
}

/**
 * Formats a Goods Receipt item quantity alongside its unit label.
 *
 * @param {number|string|null|undefined} qty
 * @param {object|string} unitOrRow
 * @returns {string}
 */
export function formatGoodsReceiptQty(qty, unitOrRow = '') {
    const unit = typeof unitOrRow === 'string'
        ? unitOrRow.trim()
        : resolveGoodsReceiptItemUnit(unitOrRow)
    const decimalString = normalizeGoodsReceiptQuantityString(qty)
    return formatStockQuantity(decimalString, unit)
}

/**
 * Groups Goods Receipt accepted and rejected quantities strictly by unit so
 * line items with different units are never summed together.
 *
 * @param {Array<object>} items
 * @returns {{ totalItems: number, groups: Array<{ unit: string, acceptedFormatted: string, rejectedFormatted: string, hasAccepted: boolean, hasRejected: boolean }> }}
 */
export function summarizeGoodsReceiptPhysicalByUnit(items = []) {
    const list = Array.isArray(items) ? items : []
    if (list.length === 0) {
        return { totalItems: 0, groups: [] }
    }

    const groupMap = new Map()
    for (const row of list) {
        const unit = resolveGoodsReceiptItemUnit(row)
        const key = unit.toLowerCase()
        if (!groupMap.has(key)) {
            groupMap.set(key, {
                unit,
                acceptedScaled: 0n,
                rejectedScaled: 0n,
            })
        }
        const entry = groupMap.get(key)
        if (!entry.unit && unit) entry.unit = unit
        entry.acceptedScaled += parseScaledQuantity(row?.quantity_accepted)
        entry.rejectedScaled += parseScaledQuantity(row?.quantity_rejected)
    }

    const groups = Array.from(groupMap.values()).map((entry) => ({
        unit: entry.unit,
        acceptedFormatted: formatScaledQuantity(entry.acceptedScaled, entry.unit),
        rejectedFormatted: formatScaledQuantity(entry.rejectedScaled, entry.unit),
        hasAccepted: entry.acceptedScaled > 0n,
        hasRejected: entry.rejectedScaled > 0n,
    }))

    return {
        totalItems: list.length,
        groups,
    }
}
