export const PRESIGNED_UPLOAD_STAGES = Object.freeze({
    IDLE: '',
    PREPARING: 'preparing',
    UPLOADING: 'uploading',
    VERIFYING: 'verifying',
    SAVING: 'saving',
})

export const PRESIGNED_STAGE_MESSAGES = Object.freeze({
    [PRESIGNED_UPLOAD_STAGES.IDLE]: '',
    [PRESIGNED_UPLOAD_STAGES.PREPARING]: 'Menyiapkan PDF',
    [PRESIGNED_UPLOAD_STAGES.UPLOADING]: 'Mengunggah PDF',
    [PRESIGNED_UPLOAD_STAGES.VERIFYING]: 'Memeriksa PDF',
    [PRESIGNED_UPLOAD_STAGES.SAVING]: 'Menyimpan PR',
})

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

function getConfiguredOrigins(explicitOrigins = null) {
    if (Array.isArray(explicitOrigins)) {
        return explicitOrigins.map(o => String(o || '').trim()).filter(Boolean)
    }
    const envValue = typeof import.meta !== 'undefined' && import.meta.env
        ? import.meta.env.VITE_PRESIGNED_STORAGE_ORIGINS
        : ''
    if (typeof envValue === 'string' && envValue.trim()) {
        return envValue.split(',').map(o => o.trim()).filter(Boolean)
    }
    return []
}

function isDevRuntime(overrideDev = null) {
    if (typeof overrideDev === 'boolean') return overrideDev
    if (typeof import.meta !== 'undefined' && import.meta.env && typeof import.meta.env.DEV === 'boolean') {
        return import.meta.env.DEV
    }
    if (typeof window !== 'undefined' && window.location?.hostname) {
        return LOOPBACK_HOSTS.has(window.location.hostname)
    }
    return false
}

export function sanitizeSensitiveErrorMessage(rawMessage, fallback = 'Terjadi kesalahan saat memproses lampiran PDF.') {
    const text = String(rawMessage || '').trim()
    if (!text) return fallback
    // Strip any URL query string or signed S3/MinIO parameters before showing/logging
    const cleaned = text
        .replace(/https?:\/\/[^\s"'<>]+/gi, '[tautan-storage]')
        .replace(/(X-Amz-[A-Za-z0-9-]+|AWSAccessKeyId|Signature|Policy|x-amz-credential)=[^&\s]+/gi, '$1=[disembunyikan]')
        .trim()
    return cleaned || fallback
}

export function validatePresignedStorageUrl(rawUrl, options = {}) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        return { valid: false, reason: 'URL storage tidak tersedia.', origin: '' }
    }

    let parsed
    try {
        parsed = new URL(rawUrl)
    } catch {
        return { valid: false, reason: 'Format URL storage tidak valid.', origin: '' }
    }

    if (parsed.username || parsed.password) {
        return { valid: false, reason: 'URL storage tidak diizinkan memuat kredensial.', origin: '' }
    }

    const isHttp = parsed.protocol === 'http:'
    const isHttps = parsed.protocol === 'https:'
    if (!isHttp && !isHttps) {
        return { valid: false, reason: 'Skema URL storage tidak diizinkan.', origin: '' }
    }

    const devMode = isDevRuntime(options.isDev)
    const configured = getConfiguredOrigins(options.allowedOrigins)
    const normalizedConfigured = new Set()
    for (const entry of configured) {
        try {
            normalizedConfigured.add(new URL(entry).origin)
        } catch {
            // ignore malformed configured origin
        }
    }

    if (normalizedConfigured.size > 0) {
        if (!normalizedConfigured.has(parsed.origin)) {
            return {
                valid: false,
                reason: 'Origin storage tidak termasuk dalam daftar yang diizinkan.',
                origin: parsed.origin,
            }
        }
        if (!devMode && !isHttps) {
            return {
                valid: false,
                reason: 'URL storage wajib menggunakan HTTPS pada lingkungan rilis.',
                origin: parsed.origin,
            }
        }
        return { valid: true, reason: '', origin: parsed.origin }
    }

    // No explicit VITE_PRESIGNED_STORAGE_ORIGINS configured:
    // Allow same-origin HTTPS (or same-origin / loopback HTTP/HTTPS in dev mode)
    const currentOrigin = options.currentOrigin
        ?? (typeof window !== 'undefined' && window.location ? window.location.origin : '')

    if (currentOrigin && parsed.origin === currentOrigin) {
        if (!devMode && !isHttps) {
            return {
                valid: false,
                reason: 'URL storage wajib menggunakan HTTPS pada lingkungan rilis.',
                origin: parsed.origin,
            }
        }
        return { valid: true, reason: '', origin: parsed.origin }
    }

    if (devMode && LOOPBACK_HOSTS.has(parsed.hostname)) {
        return { valid: true, reason: '', origin: parsed.origin }
    }

    return {
        valid: false,
        reason: 'Origin storage belum dikonfigurasi pada VITE_PRESIGNED_STORAGE_ORIGINS.',
        origin: parsed.origin,
    }
}

export function generateClientRequestId(cryptoObj = globalThis.crypto) {
    if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
        return cryptoObj.randomUUID()
    }
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
        const bytes = new Uint8Array(16)
        cryptoObj.getRandomValues(bytes)
        bytes[6] = (bytes[6] & 0x0f) | 0x40
        bytes[8] = (bytes[8] & 0x3f) | 0x80
        const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }
    throw Object.assign(
        new Error('Browser tidak mendukung generator UUID aman pada origin ini.'),
        { code: 'web_crypto_unavailable' }
    )
}

export async function computeFileSha256(file, { signal = null, cryptoObj = globalThis.crypto } = {}) {
    if (signal?.aborted) {
        throw Object.assign(new Error('Operasi dibatalkan.'), { name: 'AbortError' })
    }
    if (!cryptoObj?.subtle || typeof cryptoObj.subtle.digest !== 'function') {
        throw Object.assign(
            new Error('Browser tidak menyediakan Web Crypto (SHA-256) pada origin ini. Buka aplikasi melalui origin HTTPS atau localhost yang mendukung secure context.'),
            { code: 'web_crypto_unavailable' }
        )
    }
    if (!file || typeof file.arrayBuffer !== 'function') {
        throw Object.assign(
            new Error('File PDF tidak dapat dibaca untuk perhitungan checksum.'),
            { code: 'file_unreadable' }
        )
    }
    const buffer = await file.arrayBuffer()
    if (signal?.aborted) {
        throw Object.assign(new Error('Operasi dibatalkan.'), { name: 'AbortError' })
    }
    const hashBuffer = await cryptoObj.subtle.digest('SHA-256', buffer)
    if (signal?.aborted) {
        throw Object.assign(new Error('Operasi dibatalkan.'), { name: 'AbortError' })
    }
    const hashArray = Array.from(new Uint8Array(hashBuffer))
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('')
}

export function buildPresignedPostFormData(fields, file) {
    const formData = new FormData()
    if (fields && typeof fields === 'object') {
        for (const [key, value] of Object.entries(fields)) {
            if (key === 'file') continue
            if (value !== undefined && value !== null) {
                formData.append(key, String(value))
            }
        }
    }
    formData.append('file', file)
    return formData
}

export async function uploadFileToPresignedPost({
    url,
    fields,
    file,
    signal = null,
    allowedOrigins = null,
    isDev = null,
    currentOrigin = undefined,
    fetchImpl = globalThis.fetch,
}) {
    const validation = validatePresignedStorageUrl(url, { allowedOrigins, isDev, currentOrigin })
    if (!validation.valid) {
        throw Object.assign(new Error(validation.reason), {
            code: 'invalid_storage_origin',
            isStorageError: true,
            storageConfirmedMissing: true,
        })
    }

    if (typeof fetchImpl !== 'function') {
        throw Object.assign(new Error('Fetch API tidak tersedia pada browser ini.'), {
            code: 'storage_client_unavailable',
            isStorageError: true,
        })
    }

    const formData = buildPresignedPostFormData(fields, file)

    let response
    try {
        response = await fetchImpl(url, {
            method: 'POST',
            body: formData,
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            redirect: 'error',
            ...(signal ? { signal } : {}),
        })
    } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
            throw err
        }
        throw Object.assign(
            new Error('Koneksi ke penyimpanan berkas terputus saat mengunggah PDF. Anda dapat memeriksa status unggahan atau mencoba lagi.'),
            {
                code: 'storage_network_error',
                isStorageError: true,
                storageConfirmedMissing: false,
            }
        )
    }

    if (response.ok) {
        return { ok: true, status: response.status }
    }

    const status = Number(response.status) || 0
    if (status === 413) {
        throw Object.assign(
            new Error('Ukuran file PDF penawaran melebihi batas yang diizinkan penyimpanan (maksimal 10 MB).'),
            { status: 413, code: 'storage_file_too_large', isStorageError: true, storageConfirmedMissing: true }
        )
    }
    if (status === 403 || status === 400) {
        throw Object.assign(
            new Error('Izin unggah ke penyimpanan ditolak atau kebijakan unggah sudah kedaluwarsa.'),
            { status, code: 'storage_policy_rejected', isStorageError: true, storageConfirmedMissing: true }
        )
    }
    if (status === 503) {
        throw Object.assign(
            new Error('Layanan penyimpanan berkas sedang tidak tersedia. Silakan coba lagi sebentar.'),
            { status: 503, code: 'storage_unavailable', isStorageError: true, storageConfirmedMissing: true }
        )
    }
    throw Object.assign(
        new Error('Gagal mengunggah berkas PDF ke penyimpanan.'),
        { status, code: 'storage_upload_failed', isStorageError: true, storageConfirmedMissing: status >= 400 && status < 500 }
    )
}

export async function downloadBlobFromPresignedUrl({
    url,
    signal = null,
    allowedOrigins = null,
    isDev = null,
    currentOrigin = undefined,
    fetchImpl = globalThis.fetch,
}) {
    const validation = validatePresignedStorageUrl(url, { allowedOrigins, isDev, currentOrigin })
    if (!validation.valid) {
        throw Object.assign(new Error(validation.reason), {
            code: 'invalid_storage_origin',
            isPresignedStorageError: true,
            canRefreshUrl: false,
        })
    }

    if (typeof fetchImpl !== 'function') {
        throw Object.assign(new Error('Fetch API tidak tersedia pada browser ini.'), {
            code: 'storage_client_unavailable',
            isPresignedStorageError: true,
            canRefreshUrl: false,
        })
    }

    let response
    try {
        response = await fetchImpl(url, {
            method: 'GET',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            redirect: 'error',
            ...(signal ? { signal } : {}),
        })
    } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
            throw err
        }
        throw Object.assign(
            new Error('PDF penawaran belum dapat dimuat dari penyimpanan. Periksa koneksi atau CORS lalu coba lagi.'),
            {
                code: 'storage_network_error',
                isPresignedStorageError: true,
                canRefreshUrl: false,
                canRetry: true,
            }
        )
    }

    if (!response.ok) {
        const status = Number(response.status) || 0
        const canRefreshUrl = status === 403 || status === 400
        throw Object.assign(
            new Error(
                canRefreshUrl
                    ? 'Tautan unduh PDF telah kedaluwarsa atau ditolak penyimpanan.'
                    : 'PDF penawaran belum dapat dimuat dari penyimpanan. Silakan coba lagi.'
            ),
            {
                status,
                code: canRefreshUrl ? 'storage_url_expired_or_denied' : 'storage_download_failed',
                isPresignedStorageError: true,
                canRefreshUrl,
                canRetry: true,
            }
        )
    }

    const blob = await response.blob()
    return {
        blob,
        contentType: response.headers?.get?.('content-type') || 'application/pdf',
    }
}

export function parseRetryAfterSeconds(headers) {
    if (!headers) return 0
    const raw = typeof headers.get === 'function'
        ? headers.get('retry-after')
        : (headers['retry-after'] ?? headers['Retry-After'])
    if (!raw) return 0
    const asNumber = Number(raw)
    if (Number.isFinite(asNumber) && asNumber > 0) {
        return Math.ceil(asNumber)
    }
    const asDate = Date.parse(String(raw))
    if (!Number.isNaN(asDate)) {
        const deltaSeconds = Math.ceil((asDate - Date.now()) / 1000)
        return deltaSeconds > 0 ? deltaSeconds : 0
    }
    return 0
}

export function isIsoTimestampExpired(isoString, skewMs = 5000) {
    if (!isoString) return false
    const ts = Date.parse(String(isoString))
    if (Number.isNaN(ts)) return false
    return Date.now() + skewMs >= ts
}

export function buildPresignedContextKey({
    accountId = null,
    companyId = null,
    supplierId = null,
    procurementRoute = '',
    referenceMode = '',
    prId = null,
    file = null,
} = {}) {
    const filePart = file
        ? `${file.name || ''}:${Number(file.size) || 0}:${Number(file.lastModified) || 0}`
        : 'no-file'
    return [
        String(accountId ?? ''),
        String(companyId ?? ''),
        String(supplierId ?? ''),
        String(procurementRoute || ''),
        String(referenceMode || ''),
        String(prId ?? ''),
        filePart,
    ].join('|')
}
