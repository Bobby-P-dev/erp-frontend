import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import api from '../src/services/api.js'
import {
    createPurchaseRequisition,
    updatePurchaseRequisition,
    getPurchaseRequisitionQuotationUploadCapabilities,
    initiatePurchaseRequisitionQuotationUpload,
    completePurchaseRequisitionQuotationUpload,
    getPurchaseRequisitionReferenceQuotationDownloadUrl,
} from '../src/services/purchaseRequisitionServices.js'
import {
    REFERENCE_SOURCE_TYPES,
    validateQuotationPdfFile,
    resolveReferenceSourcePayload,
    isReferenceSourceErrorKey,
} from '../src/utils/purchaseRequisitionReference.js'
import {
    buildPresignedContextKey,
    buildPresignedPostFormData,
    computeFileSha256,
    downloadBlobFromPresignedUrl,
    generateClientRequestId,
    parseRetryAfterSeconds,
    sanitizeSensitiveErrorMessage,
    uploadFileToPresignedPost,
    validatePresignedStorageUrl,
} from '../src/utils/presignedQuotationUpload.js'

describe('Core Files Fase 1 — Presigned Quotation Upload & Download Contract', () => {
    it('validates allowed storage origins, HTTPS in production, and rejects unsafe URLs', () => {
        assert.equal(
            validatePresignedStorageUrl('https://minio.erp.local/bucket', {
                allowedOrigins: ['https://minio.erp.local'],
                isDev: false,
            }).valid,
            true
        )

        assert.equal(
            validatePresignedStorageUrl('http://minio.erp.local/bucket', {
                allowedOrigins: ['http://minio.erp.local'],
                isDev: false,
            }).valid,
            false
        )

        assert.equal(
            validatePresignedStorageUrl('http://127.0.0.1:9000/erp-pr-quotations-private', {
                allowedOrigins: [],
                isDev: true,
                currentOrigin: 'http://localhost:5173',
            }).valid,
            true
        )

        assert.equal(
            validatePresignedStorageUrl('https://evil.example.com/bucket', {
                allowedOrigins: ['https://minio.erp.local'],
                isDev: false,
            }).valid,
            false
        )

        assert.equal(
            validatePresignedStorageUrl('https://user:pass@minio.erp.local/bucket', {
                allowedOrigins: ['https://minio.erp.local'],
                isDev: true,
            }).valid,
            false
        )

        assert.equal(
            validatePresignedStorageUrl('javascript:alert(1)', {
                allowedOrigins: ['https://minio.erp.local'],
                isDev: true,
            }).valid,
            false
        )
    })

    it('computes lowercase 64-char SHA-256 via Web Crypto and reports unavailable Web Crypto clearly', async () => {
        const pdfBlob = new Blob(['%PDF-1.4\nhello'], { type: 'application/pdf' })
        const hash = await computeFileSha256(pdfBlob)
        assert.match(hash, /^[a-f0-9]{64}$/)

        await assert.rejects(
            () => computeFileSha256(pdfBlob, { cryptoObj: {} }),
            (err) => err?.code === 'web_crypto_unavailable' && /Web Crypto/i.test(err.message)
        )

        const controller = new AbortController()
        controller.abort()
        await assert.rejects(
            () => computeFileSha256(pdfBlob, { signal: controller.signal }),
            (err) => err?.name === 'AbortError'
        )
    })

    it('generates valid UUID v4 client_request_id', () => {
        const id = generateClientRequestId()
        assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    })

    it('appends server fields first and file field LAST in presigned POST FormData', () => {
        const file = new File(['%PDF-1.4'], 'penawaran.pdf', { type: 'application/pdf' })
        const fd = buildPresignedPostFormData(
            {
                key: 'staging/123.pdf',
                policy: 'base64-policy',
                'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
                file: 'ignored-override',
            },
            file
        )
        const keys = Array.from(fd.keys())
        assert.deepEqual(keys, ['key', 'policy', 'X-Amz-Algorithm', 'file'])
        assert.equal(fd.get('file'), file)
    })

    it('uploads to storage without ERP credentials, referrer, or redirects', async () => {
        const calls = []
        const mockFetch = async (url, init) => {
            calls.push({ url, init })
            return { ok: true, status: 204 }
        }
        const file = new File(['%PDF-1.4'], 'penawaran.pdf', { type: 'application/pdf' })
        const result = await uploadFileToPresignedPost({
            url: 'http://127.0.0.1:9000/erp-pr-quotations-private',
            fields: { key: 'staging/a.pdf', policy: 'abc' },
            file,
            isDev: true,
            fetchImpl: mockFetch,
        })
        assert.equal(result.ok, true)
        assert.equal(calls.length, 1)
        assert.equal(calls[0].init.method, 'POST')
        assert.equal(calls[0].init.credentials, 'omit')
        assert.equal(calls[0].init.referrerPolicy, 'no-referrer')
        assert.equal(calls[0].init.redirect, 'error')
        assert.equal(calls[0].init.headers, undefined)
        const keys = Array.from(calls[0].init.body.keys())
        assert.equal(keys[keys.length - 1], 'file')
    })

    it('downloads blob from presigned GET without credentials and flags 403 for single refresh', async () => {
        const calls = []
        const mockFetchOk = async (url, init) => {
            calls.push({ url, init })
            return {
                ok: true,
                status: 200,
                headers: new Headers({ 'content-type': 'application/pdf' }),
                blob: async () => new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
            }
        }
        const res = await downloadBlobFromPresignedUrl({
            url: 'http://127.0.0.1:9000/erp-pr-quotations-private/final.pdf?X-Amz-Signature=secret',
            isDev: true,
            fetchImpl: mockFetchOk,
        })
        assert.equal(res.contentType, 'application/pdf')
        assert.equal(calls[0].init.credentials, 'omit')
        assert.equal(calls[0].init.referrerPolicy, 'no-referrer')
        assert.equal(calls[0].init.redirect, 'error')

        await assert.rejects(
            () => downloadBlobFromPresignedUrl({
                url: 'http://127.0.0.1:9000/erp-pr-quotations-private/final.pdf?X-Amz-Signature=expired',
                isDev: true,
                fetchImpl: async () => ({ ok: false, status: 403 }),
            }),
            (err) => err?.isPresignedStorageError === true && err?.canRefreshUrl === true && err?.status === 403
        )
    })

    it('sanitizes signed URLs and sensitive query params from error messages', () => {
        const cleaned = sanitizeSensitiveErrorMessage(
            'Failed GET https://minio.local/bucket/file.pdf?X-Amz-Signature=abc123&AWSAccessKeyId=key1'
        )
        assert.equal(cleaned.includes('abc123'), false)
        assert.equal(cleaned.includes('key1'), false)
        assert.equal(cleaned.includes('[tautan-storage]'), true)
    })

    it('parses Retry-After header and respects capability max_bytes validation', () => {
        assert.equal(parseRetryAfterSeconds({ 'retry-after': '15' }), 15)
        assert.equal(parseRetryAfterSeconds(new Headers({ 'Retry-After': '7' })), 7)

        const file = { name: 'penawaran.pdf', type: 'application/pdf', size: 6_000_000 }
        assert.equal(validateQuotationPdfFile(file, 10_485_760).valid, true)
        assert.equal(validateQuotationPdfFile(file, 5_000_000).valid, false)
    })

    it('builds context key that changes on any context mutation', () => {
        const fileA = { name: 'a.pdf', size: 100, lastModified: 1 }
        const fileB = { name: 'b.pdf', size: 100, lastModified: 2 }
        const base = buildPresignedContextKey({
            accountId: 1,
            companyId: 7,
            supplierId: 42,
            procurementRoute: 'direct_supplier',
            referenceMode: 'supplier_quotation',
            prId: 77,
            file: fileA,
        })
        assert.notEqual(
            base,
            buildPresignedContextKey({
                accountId: 1, companyId: 7, supplierId: 43,
                procurementRoute: 'direct_supplier', referenceMode: 'supplier_quotation', prId: 77, file: fileA,
            })
        )
        assert.notEqual(
            base,
            buildPresignedContextKey({
                accountId: 1, companyId: 7, supplierId: 42,
                procurementRoute: 'direct_supplier', referenceMode: 'supplier_quotation', prId: 77, file: fileB,
            })
        )
    })

    it('resolves presigned quotation_upload_id JSON payload without remove_quotation_file or po_id and rejects mixed multipart', async () => {
        const res = resolveReferenceSourcePayload({
            isEditMode: true,
            mode: REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION,
            note: 'QUO-2026-99',
            removeQuotationFile: true,
            quotationUploadId: '550e8400-e29b-41d4-a716-446655440000',
        })
        assert.equal(res.includeKey, true)
        assert.deepEqual(res.value, {
            type: 'supplier_quotation',
            quotation_upload_id: '550e8400-e29b-41d4-a716-446655440000',
            note: 'QUO-2026-99',
        })
        assert.equal('remove_quotation_file' in res.value, false)
        assert.equal('po_id' in res.value, false)

        assert.equal(isReferenceSourceErrorKey('reference_source.quotation_upload_id'), true)
        assert.equal(isReferenceSourceErrorKey('sha256'), true)

        await assert.rejects(
            () => createPurchaseRequisition(
                { reference_source: res.value },
                { quotationPdf: new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' }) }
            ),
            /Kombinasi quotation_upload_id dan quotation_pdf tidak diizinkan/
        )
        await assert.rejects(
            () => updatePurchaseRequisition(
                77,
                { reference_source: res.value },
                { quotationPdf: new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' }) }
            ),
            /Kombinasi quotation_upload_id dan quotation_pdf tidak diizinkan/
        )
    })

    it('calls exact ERP capability, initiate, complete, and download-url endpoints', async () => {
        const calls = []
        const origGet = api.get
        const origPost = api.post
        api.get = async (url, config) => {
            calls.push({ method: 'GET', url, config })
            return { data: { data: { transport: 'presigned', max_bytes: 10485760 } } }
        }
        api.post = async (url, body, config) => {
            calls.push({ method: 'POST', url, body, config })
            return { data: { data: { upload_id: 'uuid-1', status: 'ready' } } }
        }

        try {
            await getPurchaseRequisitionQuotationUploadCapabilities()
            await initiatePurchaseRequisitionQuotationUpload({ client_request_id: 'req-1' })
            await completePurchaseRequisitionQuotationUpload('uuid-1')
            await getPurchaseRequisitionReferenceQuotationDownloadUrl(77)
        } finally {
            api.get = origGet
            api.post = origPost
        }

        assert.equal(calls[0].method, 'GET')
        assert.equal(calls[0].url, '/api/v1/purchase-requisition-quotation-uploads/capabilities')
        assert.equal(calls[1].method, 'POST')
        assert.equal(calls[1].url, '/api/v1/purchase-requisition-quotation-uploads')
        assert.equal(calls[2].method, 'POST')
        assert.equal(calls[2].url, '/api/v1/purchase-requisition-quotation-uploads/uuid-1/complete')
        assert.equal(calls[3].method, 'GET')
        assert.equal(calls[3].url, '/api/v1/purchase-requisitions/77/reference-quotation/download-url')
    })
})
