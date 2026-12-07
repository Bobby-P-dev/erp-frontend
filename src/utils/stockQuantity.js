const CANONICAL_POSITIVE_PATTERN = /^\d{1,14}(?:\.\d{1,4})?$/
const SIGNED_DECIMAL_PATTERN = /^([+-])?(\d+)(?:\.(\d+))?$/

export const LOCATION_TYPE_LABELS = {
    receiving: 'Penerimaan',
    quality_control: 'QC',
    quarantine: 'Karantina',
    raw_material: 'Bahan Baku',
    work_in_progress: 'Barang Dalam Proses (WIP)',
    finished_goods: 'Barang Jadi',
    transit: 'Transit',
}

export const SOURCE_TYPE_LABELS = {
    stock_opening_balance: 'Saldo Awal',
    stock_transfer: 'Transfer Stok',
    stock_inter_warehouse_dispatch: 'Pengiriman Antargudang',
    stock_inter_warehouse_receipt: 'Penerimaan Antargudang',
    stock_reversal: 'Pembalikan Stok',
    po_goods_receipt: 'Penerimaan PO',
    po_goods_receipt_stock_release: 'Pelepasan Stok PO',
    goods_receipt_qc_transfer: 'Transfer Karantina QC',
    goods_receipt_qc_result: 'Hasil Inspeksi QC',
    goods_receipt_supplier_return: 'Retur Supplier',
}

/**
 * Normalizes user decimal quantity text into canonical dot-decimal string using pure string/BigInt ops.
 * Never parses stock values through IEEE-754 Number.
 *
 * @param {string} raw
 * @param {{ allowsFraction?: boolean }} [options]
 * @returns {{ valid: boolean, value: string, scaled: string, error: string }}
 */
export function normalizeQuantityInput(raw, { allowsFraction = true } = {}) {
    if (typeof raw !== 'string') {
        return { valid: false, value: '', scaled: '', error: 'Kuantitas wajib berupa teks angka.' }
    }

    const trimmed = raw.trim()
    if (!trimmed) {
        return { valid: false, value: '', scaled: '', error: 'Kuantitas wajib diisi.' }
    }

    if (/[eE+-]/.test(trimmed)) {
        return { valid: false, value: '', scaled: '', error: 'Masukkan angka positif tanpa tanda atau notasi eksponen.' }
    }

    const dotCount = (trimmed.match(/\./g) || []).length
    const commaCount = (trimmed.match(/,/g) || []).length

    if (dotCount > 0 && commaCount > 0) {
        return {
            valid: false,
            value: '',
            scaled: '',
            error: 'Gunakan hanya titik atau koma sebagai pemisah desimal tanpa pemisah ribuan.',
        }
    }

    if (dotCount > 1 || commaCount > 1) {
        return {
            valid: false,
            value: '',
            scaled: '',
            error: 'Gunakan maksimal satu pemisah desimal tanpa pemisah ribuan.',
        }
    }

    const dotted = commaCount === 1 ? trimmed.replace(',', '.') : trimmed
    if (!CANONICAL_POSITIVE_PATTERN.test(dotted)) {
        return {
            valid: false,
            value: '',
            scaled: '',
            error: 'Gunakan angka desimal positif (maksimal 14 digit bulat dan 4 digit desimal).',
        }
    }

    const [rawWhole, rawFraction = ''] = dotted.split('.')
    const whole = rawWhole.replace(/^0+(?=\d)/, '')
    const paddedFraction = rawFraction.padEnd(4, '0')
    const scaledUnits = BigInt(whole) * 10000n + BigInt(paddedFraction)

    if (scaledUnits <= 0n) {
        return { valid: false, value: '', scaled: '', error: 'Kuantitas harus lebih besar dari nol.' }
    }

    if (!allowsFraction && paddedFraction !== '0000') {
        return { valid: false, value: '', scaled: '', error: 'Kuantitas untuk barang ini harus bilangan bulat.' }
    }

    const canonical = rawFraction ? `${whole}.${rawFraction}` : whole
    const scaled = `${whole}.${paddedFraction}`

    return { valid: true, value: canonical, scaled, error: '' }
}

/**
 * Formats an exact decimal string (e.g. "1234.5000", "0.0100", "20.0000") into Indonesian display format
 * ("1.234,5", "0,01", "20") without using Number().
 */
export function formatStockQuantity(decimalString, unitLabel = '') {
    const raw = String(decimalString ?? '').trim()
    const match = SIGNED_DECIMAL_PATTERN.exec(raw)
    if (!match) {
        return unitLabel ? `${raw || '0'} ${unitLabel}`.trim() : (raw || '0')
    }

    const sign = match[1] === '-' ? '-' : ''
    const whole = match[2].replace(/^0+(?=\d)/, '')
    const groupedWhole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
    const trimmedFraction = (match[3] || '').replace(/0+$/, '')

    const formatted = trimmedFraction ? `${sign}${groupedWhole},${trimmedFraction}` : `${sign}${groupedWhole}`
    return unitLabel ? `${formatted} ${unitLabel}` : formatted
}

/**
 * Formats a signed stock delta string with explicit "+" or "-" prefix.
 */
export function formatStockDelta(decimalString, unitLabel = '') {
    const raw = String(decimalString ?? '').trim()
    const match = SIGNED_DECIMAL_PATTERN.exec(raw)
    if (!match) {
        return formatStockQuantity(raw, unitLabel)
    }

    const isNegative = match[1] === '-'
    const unsigned = `${match[2]}${match[3] ? `.${match[3]}` : ''}`
    const isZero = /^0+(?:\.0+)?$/.test(unsigned)
    const prefix = isZero ? '' : (isNegative ? '-' : '+')
    const formatted = formatStockQuantity(unsigned)

    return unitLabel ? `${prefix}${formatted} ${unitLabel}` : `${prefix}${formatted}`
}

/**
 * Inverts the sign of an exact decimal string without Number().
 */
export function negateDecimalString(decimalString) {
    const raw = String(decimalString ?? '').trim()
    if (!raw || /^[-+]?0+(?:\.0+)?$/.test(raw)) return '0.0000'
    if (raw.startsWith('-')) return raw.slice(1)
    if (raw.startsWith('+')) return `-${raw.slice(1)}`
    return `-${raw}`
}

export function formatLocationType(type) {
    return LOCATION_TYPE_LABELS[type] || type || '-'
}

export function formatSourceType(sourceType) {
    return SOURCE_TYPE_LABELS[sourceType] || sourceType || '-'
}

export function formatEntityLabel(entity, fallbackPrefix = 'ID') {
    if (!entity) return '-'
    if (entity.code && entity.name) return `${entity.code} — ${entity.name}`
    if (entity.name) return entity.name
    if (entity.code) return entity.code
    return entity.id ? `${fallbackPrefix} #${entity.id}` : '-'
}

export function todayWibDateString() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(new Date())

    const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]))
    return `${byType.year}-${byType.month}-${byType.day}`
}
