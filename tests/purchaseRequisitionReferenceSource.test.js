import test from 'node:test'
import assert from 'node:assert/strict'
import api from '../src/services/api.js'
import {
    createPurchaseRequisition,
    updatePurchaseRequisition,
    downloadPurchaseRequisitionReferenceQuotation,
} from '../src/services/purchaseRequisitionServices.js'
import {
    QUOTATION_PDF_MAX_BYTES,
    REFERENCE_SOURCE_TYPES,
    validateQuotationPdfFile,
    isSafeInternalReferenceQuotationPath,
    resolveReferenceSourcePayload,
    extractFirstReferenceSubmitError,
} from '../src/utils/purchaseRequisitionReference.js'

test('validateQuotationPdfFile enforces PDF type and 10 MiB exact boundary', () => {
    assert.equal(QUOTATION_PDF_MAX_BYTES, 10485760)
    assert.equal(validateQuotationPdfFile(null).valid, true)

    assert.equal(validateQuotationPdfFile({ name: 'quote.pdf', type: 'application/pdf', size: 1024 }).valid, true)
    assert.equal(validateQuotationPdfFile({ name: 'quote.PDF', type: '', size: QUOTATION_PDF_MAX_BYTES }).valid, true)

    assert.equal(validateQuotationPdfFile({ name: 'quote.pdf', type: 'application/pdf', size: QUOTATION_PDF_MAX_BYTES + 1 }).valid, false)
    assert.equal(validateQuotationPdfFile({ name: 'quote.pdf', type: 'application/pdf', size: 0 }).valid, false)
    assert.equal(validateQuotationPdfFile({ name: 'image.png', type: 'image/png', size: 512 }).valid, false)
    assert.equal(validateQuotationPdfFile({ name: 'fake.txt', type: 'application/pdf', size: 512 }).valid, false)
})

test('isSafeInternalReferenceQuotationPath allows only matching internal PR quotation path', () => {
    assert.equal(isSafeInternalReferenceQuotationPath('/api/v1/purchase-requisitions/77/reference-quotation', 77), true)
    assert.equal(isSafeInternalReferenceQuotationPath('/api/v1/purchase-requisitions/77/reference-quotation', '77'), true)
    assert.equal(isSafeInternalReferenceQuotationPath('/api/v1/purchase-requisitions/77/reference-quotation', 88), false)
    assert.equal(isSafeInternalReferenceQuotationPath('https://evil.example/api/v1/purchase-requisitions/77/reference-quotation', 77), false)
    assert.equal(isSafeInternalReferenceQuotationPath('/api/v1/purchase-requisitions/77/reference-quotation?next=http://evil', 77), false)
    assert.equal(isSafeInternalReferenceQuotationPath('/api/v1/purchase-requisitions/../77/reference-quotation', 77), false)
})

test('resolveReferenceSourcePayload handles create, edit unchanged omission, replace PDF, delete PDF, and clear', () => {
    // Create PO mode
    assert.deepEqual(
        resolveReferenceSourcePayload({
            isEditMode: false,
            mode: REFERENCE_SOURCE_TYPES.PURCHASE_ORDER,
            poId: 112,
            note: '  Kontrak Q4  ',
        }),
        {
            includeKey: true,
            value: { type: 'purchase_order', po_id: 112, note: 'Kontrak Q4' },
        }
    )

    // Edit unchanged omits reference_source key
    assert.deepEqual(
        resolveReferenceSourcePayload({
            isEditMode: true,
            mode: REFERENCE_SOURCE_TYPES.PURCHASE_ORDER,
            poId: 112,
            note: 'Kontrak Q4',
            initialSnapshot: { companyId: 7, supplierId: 42, mode: 'purchase_order', poId: 112, note: 'Kontrak Q4' },
            companyId: 7,
            supplierId: 42,
        }),
        { includeKey: false, value: undefined }
    )

    // Delete saved PDF without upload sends remove_quotation_file: true
    assert.deepEqual(
        resolveReferenceSourcePayload({
            isEditMode: true,
            mode: REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION,
            note: 'QUO-1',
            removeQuotationFile: true,
            hasLocalFile: false,
            initialSnapshot: { companyId: 7, supplierId: 42, mode: 'supplier_quotation', poId: null, note: 'QUO-1' },
            companyId: 7,
            supplierId: 42,
        }),
        {
            includeKey: true,
            value: { type: 'supplier_quotation', note: 'QUO-1', remove_quotation_file: true },
        }
    )

    // Replace PDF sends new file WITHOUT remove_quotation_file flag
    assert.deepEqual(
        resolveReferenceSourcePayload({
            isEditMode: true,
            mode: REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION,
            note: 'QUO-1',
            removeQuotationFile: true,
            hasLocalFile: true,
            initialSnapshot: { companyId: 7, supplierId: 42, mode: 'supplier_quotation', poId: null, note: 'QUO-1' },
            companyId: 7,
            supplierId: 42,
        }),
        {
            includeKey: true,
            value: { type: 'supplier_quotation', note: 'QUO-1' },
        }
    )

    // Switching structured source -> NONE sends reference_source: null
    assert.deepEqual(
        resolveReferenceSourcePayload({
            isEditMode: true,
            mode: REFERENCE_SOURCE_TYPES.NONE,
            initialSnapshot: { companyId: 7, supplierId: 42, mode: 'purchase_order', poId: 112, note: '' },
            companyId: 7,
            supplierId: 42,
        }),
        { includeKey: true, value: null }
    )
})

test('createPurchaseRequisition and updatePurchaseRequisition switch cleanly between JSON and multipart with _method=PUT', async () => {
    const postCalls = []
    const putCalls = []
    const origPost = api.post
    const origPut = api.put
    api.post = async (url, data, config) => {
        postCalls.push({ url, data, config })
        return { data: { data: { id: 77 } } }
    }
    api.put = async (url, data, config) => {
        putCalls.push({ url, data, config })
        return { data: { data: { id: 77 } } }
    }

    try {
        // JSON create & update preserve existing signature
        await createPurchaseRequisition({ purpose: 'JSON create' })
        await updatePurchaseRequisition(77, { purpose: 'JSON update' })
        assert.equal(postCalls.length, 1)
        assert.equal(putCalls.length, 1)
        assert.deepEqual(postCalls[0].data, { purpose: 'JSON create' })
        assert.deepEqual(putCalls[0].data, { purpose: 'JSON update' })

        // Multipart create
        const pdfBlob = new Blob(['%PDF-1.4\n'], { type: 'application/pdf' })
        await createPurchaseRequisition({ purpose: 'Multipart create' }, { quotationPdf: pdfBlob })
        assert.equal(postCalls.length, 2)
        assert.equal(postCalls[1].url, '/api/v1/purchase-requisitions')
        assert.equal(postCalls[1].data instanceof FormData, true)
        assert.equal(postCalls[1].data.get('payload'), JSON.stringify({ purpose: 'Multipart create' }))
        assert.equal(postCalls[1].data.get('_method'), null)
        assert.equal(postCalls[1].config?.headers?.['Content-Type'], undefined)

        // Multipart update uses POST + _method=PUT
        await updatePurchaseRequisition(77, { purpose: 'Multipart update' }, { quotationPdf: pdfBlob })
        assert.equal(postCalls.length, 3)
        assert.equal(postCalls[2].url, '/api/v1/purchase-requisitions/77')
        assert.equal(postCalls[2].data instanceof FormData, true)
        assert.equal(postCalls[2].data.get('_method'), 'PUT')
        assert.equal(postCalls[2].data.get('payload'), JSON.stringify({ purpose: 'Multipart update' }))
        assert.equal(postCalls[2].config?.headers?.['Content-Type'], undefined)
    } finally {
        api.post = origPost
        api.put = origPut
    }
})

test('downloadPurchaseRequisitionReferenceQuotation uses blob responseType, skipGlobalLoader, and rejects unsafe paths', async () => {
    const getCalls = []
    const origGet = api.get
    api.get = async (url, config) => {
        getCalls.push({ url, config })
        return { data: new Blob(['%PDF-1.4'], { type: 'application/pdf' }), headers: { 'content-type': 'application/pdf' } }
    }

    try {
        const controller = new AbortController()
        const res = await downloadPurchaseRequisitionReferenceQuotation(
            '/api/v1/purchase-requisitions/77/reference-quotation',
            { prId: 77, signal: controller.signal }
        )
        assert.equal(getCalls.length, 1)
        assert.equal(getCalls[0].url, '/api/v1/purchase-requisitions/77/reference-quotation')
        assert.equal(getCalls[0].config.responseType, 'blob')
        assert.equal(getCalls[0].config.skipGlobalLoader, true)
        assert.equal(getCalls[0].config.signal, controller.signal)
        assert.equal(res.blob instanceof Blob, true)

        await assert.rejects(
            () => downloadPurchaseRequisitionReferenceQuotation('https://evil.example/file.pdf', { prId: 77 }),
            /tidak valid/
        )
    } finally {
        api.get = origGet
    }
})

test('extractFirstReferenceSubmitError identifies reference_source and quotation_pdf 422 errors', () => {
    const res1 = extractFirstReferenceSubmitError({
        response: {
            status: 422,
            data: {
                message: 'Validasi gagal.',
                errors: { quotation_pdf: ['Unggah PDF penawaran sebelum mengajukan PR.'] },
            },
        },
    })
    assert.equal(res1.isReferenceError, true)
    assert.equal(res1.key, 'quotation_pdf')
    assert.equal(res1.message, 'Unggah PDF penawaran sebelum mengajukan PR.')

    const res2 = extractFirstReferenceSubmitError({
        response: {
            status: 422,
            data: {
                message: 'Workflow tidak aktif.',
                errors: { approval_configuration_id: ['Workflow tidak valid.'] },
            },
        },
    })
    assert.equal(res2.isReferenceError, false)
    assert.equal(res2.message, 'Workflow tidak valid.')
})
