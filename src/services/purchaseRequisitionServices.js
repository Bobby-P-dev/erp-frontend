import api from './api.js'
import { isSafeInternalReferenceQuotationPath } from '../utils/purchaseRequisitionReference.js'

/**
 * Get paginated list of purchase requisitions with optional filters.
 */
export const getPurchaseRequisitions = async (search = '', page = 1, perPage = 10, filter = {}) => {
    const params = new URLSearchParams()
    if (search) params.append('search', search)
    if (page) params.append('page', page)
    if (perPage) params.append('per_page', perPage)

    for (const key in filter) {
        if (filter[key] !== null && filter[key] !== undefined && filter[key] !== '') {
            params.append(key, filter[key])
        }
    }

    const queryString = params.toString() ? `?${params.toString()}` : ''
    const response = await api.get(`/api/v1/purchase-requisitions${queryString}`)
    return response.data
}

/**
 * Get single purchase requisition details by ID.
 */
export const showPurchaseRequisition = async (id) => {
    const response = await api.get(`/api/v1/purchase-requisitions/${id}`)
    return response.data
}

function buildPurchaseRequisitionMultipart(data, quotationPdf, method = null) {
    const formData = new FormData()
    formData.append('payload', JSON.stringify(data))
    formData.append('quotation_pdf', quotationPdf)
    if (method) {
        formData.append('_method', method)
    }
    return formData
}

/**
 * Create a new purchase requisition.
 * Supports draft or direct submission for approval (JSON or multipart when quotationPdf is attached).
 */
export const createPurchaseRequisition = async (data, options = {}) => {
    const requestConfig = {
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.skipGlobalLoader ? { skipGlobalLoader: true } : {}),
    }
    if (options?.quotationPdf) {
        if (data?.reference_source?.quotation_upload_id) {
            throw new Error('Kombinasi quotation_upload_id dan quotation_pdf tidak diizinkan.')
        }
        const formData = buildPurchaseRequisitionMultipart(data, options.quotationPdf)
        const response = await api.post('/api/v1/purchase-requisitions', formData, {
            ...requestConfig,
            headers: { 'Content-Type': undefined },
        })
        return response.data
    }
    const response = await api.post('/api/v1/purchase-requisitions', data, requestConfig)
    return response.data
}

/**
 * Update an existing draft purchase requisition.
 * Supports draft update or immediate submission for approval (JSON or multipart with _method=PUT).
 */
export const updatePurchaseRequisition = async (id, data, options = {}) => {
    const requestConfig = {
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.skipGlobalLoader ? { skipGlobalLoader: true } : {}),
    }
    if (options?.quotationPdf) {
        if (data?.reference_source?.quotation_upload_id) {
            throw new Error('Kombinasi quotation_upload_id dan quotation_pdf tidak diizinkan.')
        }
        const formData = buildPurchaseRequisitionMultipart(data, options.quotationPdf, 'PUT')
        const response = await api.post(`/api/v1/purchase-requisitions/${id}`, formData, {
            ...requestConfig,
            headers: { 'Content-Type': undefined },
        })
        return response.data
    }
    const response = await api.put(`/api/v1/purchase-requisitions/${id}`, data, requestConfig)
    return response.data
}

/**
 * Fetch upload transport capabilities (presigned vs multipart and max_bytes).
 */
export const getPurchaseRequisitionQuotationUploadCapabilities = async ({ signal } = {}) => {
    const response = await api.get('/api/v1/purchase-requisition-quotation-uploads/capabilities', {
        skipGlobalLoader: true,
        ...(signal ? { signal } : {}),
    })
    return response.data
}

/**
 * Initiate or idempotently reuse a presigned POST upload session for a PR quotation PDF.
 */
export const initiatePurchaseRequisitionQuotationUpload = async (payload, { signal } = {}) => {
    const response = await api.post('/api/v1/purchase-requisition-quotation-uploads', payload, {
        skipGlobalLoader: true,
        ...(signal ? { signal } : {}),
    })
    return response.data
}

/**
 * Verify and mark a presigned quotation upload session as ready.
 */
export const completePurchaseRequisitionQuotationUpload = async (uploadId, { signal } = {}) => {
    const response = await api.post(
        `/api/v1/purchase-requisition-quotation-uploads/${encodeURIComponent(String(uploadId))}/complete`,
        {},
        {
            skipGlobalLoader: true,
            ...(signal ? { signal } : {}),
        }
    )
    return response.data
}

/**
 * Resolve private quotation PDF download instruction (presigned GET URL or internal stream path).
 */
export const getPurchaseRequisitionReferenceQuotationDownloadUrl = async (prId, { signal } = {}) => {
    const response = await api.get(
        `/api/v1/purchase-requisitions/${Number(prId)}/reference-quotation/download-url`,
        {
            skipGlobalLoader: true,
            ...(signal ? { signal } : {}),
        }
    )
    return response.data
}

/**
 * Download private quotation PDF attached to a purchase requisition using the active session.
 */
export const downloadPurchaseRequisitionReferenceQuotation = async (downloadPathOrId, { prId = null, signal } = {}) => {
    const targetPath = typeof downloadPathOrId === 'string'
        ? downloadPathOrId
        : `/api/v1/purchase-requisitions/${Number(downloadPathOrId)}/reference-quotation`

    if (!isSafeInternalReferenceQuotationPath(targetPath, prId)) {
        throw new Error('Path lampiran penawaran tidak valid.')
    }

    const response = await api.get(targetPath, {
        responseType: 'blob',
        skipGlobalLoader: true,
        ...(signal ? { signal } : {}),
    })
    return {
        blob: response.data,
        contentType: response.headers?.['content-type'] || 'application/pdf',
    }
}

/**
 * Submit an existing draft purchase requisition for approval.
 */
export const submitPurchaseRequisition = async (id, data = {}) => {
    const response = await api.post(`/api/v1/purchase-requisitions/${id}/submit`, data)
    return response.data
}

export const cancelPurchaseRequisition = async (id, data) => {
    const response = await api.post(`/api/v1/purchase-requisitions/${id}/cancel`, data)
    return response.data
}

export const deletePurchaseRequisition = async (id) => {
    const response = await api.delete(`/api/v1/purchase-requisitions/${id}`)
    return response.data
}

/**
 * Confirm physical receipt/pickup of items for a purchase requisition by requester.
 */
export const confirmPurchaseRequisitionReceipt = async (id, data = {}) => {
    const response = await api.post(`/api/v1/purchase-requisitions/${id}/confirm-receipt`, data)
    return response.data
}

/**
 * Get end-to-end lifecycle progress chain for a purchase requisition.
 */
export const getPurchaseRequisitionLifecycle = async (id) => {
    const response = await api.get(`/api/v1/purchase-requisitions/${id}/lifecycle`)
    return response.data
}
