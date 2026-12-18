export const DIRECT_REFERENCE_MAX_CODE_POINTS = 255
export const QUOTATION_PDF_MAX_BYTES = 10 * 1024 * 1024 // 10 MiB (10,485,760 bytes)

export const REFERENCE_SOURCE_TYPES = Object.freeze({
    NONE: '',
    PURCHASE_ORDER: 'purchase_order',
    SUPPLIER_QUOTATION: 'supplier_quotation',
})

// Matches Illuminate\Support\Str::trim() (used by Laravel TrimStrings middleware):
// PCRE \s (including U+0085 NEXT LINE) + null byte + Str::INVISIBLE_CHARACTERS, trimmed only at edges.
const LARAVEL_TRIM_EDGE_REGEX = /^[\s\u0000\u0009\u000A\u000B\u000D\u0020\u0085\u00A0\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u2000-\u200F\u202F\u205F\u2060-\u2065\u206A-\u206F\u2800\u3000\u3164\uFEFF\uFFA0\u{1D159}\u{1D173}-\u{1D17A}\u{E0020}]+|[\s\u0000\u0009\u000A\u000B\u000D\u0020\u0085\u00A0\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u2000-\u200F\u202F\u205F\u2060-\u2065\u206A-\u206F\u2800\u3000\u3164\uFEFF\uFFA0\u{1D159}\u{1D173}-\u{1D17A}\u{E0020}]+$/gu

const INTERNAL_REFERENCE_QUOTATION_PATH_REGEX = /^\/api\/v1\/purchase-requisitions\/(\d+)\/reference-quotation$/

export function normalizeDirectPurchaseReference(value) {
    if (value === null || value === undefined) return ''
    return String(value).replace(LARAVEL_TRIM_EDGE_REGEX, '')
}

export function countUnicodeCodePoints(value) {
    if (value === null || value === undefined) return 0
    return Array.from(String(value)).length
}

export function isDirectPurchaseReferenceWithinLimit(value, maxCodePoints = DIRECT_REFERENCE_MAX_CODE_POINTS) {
    return countUnicodeCodePoints(normalizeDirectPurchaseReference(value)) <= maxCodePoints
}

export function validateQuotationPdfFile(file, maxBytes = QUOTATION_PDF_MAX_BYTES) {
    if (!file) return { valid: true, error: '' }
    const name = String(file.name || '')
    const type = String(file.type || '').toLowerCase()
    const size = Number(file.size)
    const effectiveMaxBytes = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0
        ? Number(maxBytes)
        : QUOTATION_PDF_MAX_BYTES

    const hasPdfExtension = /\.pdf$/i.test(name)
    const isPdfMime = type === 'application/pdf'
    const isAllowedType = isPdfMime || (!type && hasPdfExtension)

    if (!isAllowedType || (name && !hasPdfExtension)) {
        return {
            valid: false,
            error: 'Lampiran penawaran harus berupa file PDF (.pdf).',
        }
    }
    if (!Number.isFinite(size) || size <= 0) {
        return {
            valid: false,
            error: 'File PDF penawaran kosong atau tidak dapat dibaca.',
        }
    }
    if (size > effectiveMaxBytes) {
        const limitLabel = effectiveMaxBytes === QUOTATION_PDF_MAX_BYTES
            ? '10 MB (10.485.760 byte)'
            : `${formatFileSize(effectiveMaxBytes)} (${effectiveMaxBytes.toLocaleString('id-ID')} byte)`
        return {
            valid: false,
            error: `Ukuran file PDF penawaran maksimal ${limitLabel}.`,
        }
    }
    return { valid: true, error: '' }
}

export function formatFileSize(bytes) {
    const size = Number(bytes)
    if (!Number.isFinite(size) || size < 0) return ''
    if (size < 1024) return `${size} B`
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
    return `${(size / (1024 * 1024)).toFixed(2)} MB`
}

export function isSafeInternalReferenceQuotationPath(path, expectedPrId = null) {
    if (typeof path !== 'string') return false
    const match = INTERNAL_REFERENCE_QUOTATION_PATH_REGEX.exec(path)
    if (!match) return false
    if (expectedPrId !== null && expectedPrId !== undefined && Number(match[1]) !== Number(expectedPrId)) {
        return false
    }
    return true
}

export function resolveReferenceSourcePayload({
    isEditMode = false,
    mode = '',
    poId = null,
    note = '',
    removeQuotationFile = false,
    hasLocalFile = false,
    quotationUploadId = null,
    initialSnapshot = null,
    companyId = null,
    supplierId = null,
} = {}) {
    const normalizedMode = mode || ''
    const normalizedPoId = poId ? Number(poId) : null
    const normalizedNote = normalizeDirectPurchaseReference(note) || null
    const normalizedUploadId = typeof quotationUploadId === 'string' && quotationUploadId.trim()
        ? quotationUploadId.trim()
        : null
    const hasPendingUpload = Boolean(hasLocalFile || normalizedUploadId)

    if (isEditMode && initialSnapshot) {
        const sameContext = (
            Number(initialSnapshot.companyId || 0) === Number(companyId || 0)
            && Number(initialSnapshot.supplierId || 0) === Number(supplierId || 0)
        )
        const sameMode = (initialSnapshot.mode || '') === normalizedMode
        const samePo = (initialSnapshot.poId ? Number(initialSnapshot.poId) : null) === normalizedPoId
        const sameNote = (normalizeDirectPurchaseReference(initialSnapshot.note) || null) === normalizedNote
        if (sameContext && sameMode && samePo && sameNote && !hasPendingUpload && !removeQuotationFile) {
            return { includeKey: false, value: undefined }
        }
    }

    if (normalizedMode === REFERENCE_SOURCE_TYPES.PURCHASE_ORDER) {
        return {
            includeKey: true,
            value: {
                type: REFERENCE_SOURCE_TYPES.PURCHASE_ORDER,
                po_id: normalizedPoId,
                note: normalizedNote,
            },
        }
    }

    if (normalizedMode === REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION) {
        const value = {
            type: REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION,
            note: normalizedNote,
        }
        if (normalizedUploadId) {
            value.quotation_upload_id = normalizedUploadId
        } else if (removeQuotationFile && !hasLocalFile) {
            value.remove_quotation_file = true
        }
        return { includeKey: true, value }
    }

    // Mode NONE ('')
    const hadStructuredSource = Boolean(initialSnapshot?.mode)
    if (isEditMode && !hadStructuredSource) {
        return { includeKey: false, value: undefined }
    }
    if (hadStructuredSource) {
        return { includeKey: true, value: null }
    }
    return { includeKey: false, value: undefined }
}

export function isReferenceSourceErrorKey(key) {
    if (!key) return false
    return (
        key === 'reference_source'
        || key.startsWith('reference_source.')
        || key === 'quotation_pdf'
        || key === 'quotation_upload_id'
        || key === 'filename'
        || key === 'size'
        || key === 'sha256'
        || key === 'client_request_id'
        || key === 'direct_purchase_terms.reference'
    )
}

export function isDeliveryAddressErrorKey(key) {
    if (!key) return false
    return key === 'direct_purchase_terms.delivery_address' || key === 'delivery_address'
}

export function extractFirstReferenceSubmitError(err) {
    const data = err?.response?.data
    const apiErrors = data?.errors
    if (apiErrors && typeof apiErrors === 'object') {
        for (const key of Object.keys(apiErrors)) {
            if (isDeliveryAddressErrorKey(key)) {
                const msg = Array.isArray(apiErrors[key]) ? apiErrors[key][0] : apiErrors[key]
                return {
                    isReferenceError: false,
                    isDeliveryAddressError: true,
                    key,
                    message: msg || data?.message || 'Alamat pengiriman perusahaan belum diisi. Hubungi admin Master Company.',
                }
            }
        }
        for (const key of Object.keys(apiErrors)) {
            if (isReferenceSourceErrorKey(key)) {
                const msg = Array.isArray(apiErrors[key]) ? apiErrors[key][0] : apiErrors[key]
                return {
                    isReferenceError: true,
                    isDeliveryAddressError: false,
                    key,
                    message: msg || data?.message || 'Sumber referensi belum lengkap.',
                }
            }
        }
        const firstKey = Object.keys(apiErrors)[0]
        if (firstKey) {
            const msg = Array.isArray(apiErrors[firstKey]) ? apiErrors[firstKey][0] : apiErrors[firstKey]
            return {
                isReferenceError: false,
                isDeliveryAddressError: false,
                key: firstKey,
                message: msg || data?.message || '',
            }
        }
    }
    return { isReferenceError: false, isDeliveryAddressError: false, key: null, message: data?.message || '' }
}
