import test from 'node:test'
import assert from 'node:assert/strict'
import api from '../src/services/api.js'
import { getPurchaseOrders, getPurchaseOrderReferences } from '../src/services/purchaseOrderServices.js'
import {
    DIRECT_REFERENCE_MAX_CODE_POINTS,
    normalizeDirectPurchaseReference,
    countUnicodeCodePoints,
    isDirectPurchaseReferenceWithinLimit,
} from '../src/utils/purchaseRequisitionReference.js'

test('getPurchaseOrderReferences serializes required lookup params, preserves "0", trims search, and sets skipGlobalLoader + signal', async () => {
    const calls = []
    const originalGet = api.get
    api.get = async (url, config) => {
        calls.push({ url, config })
        return { data: { data: [], meta: { current_page: 1, last_page: 1 } } }
    }

    try {
        const controller = new AbortController()
        await getPurchaseOrderReferences({
            companyId: '7',
            supplierId: '42',
            search: '  PO-2026  ',
            page: 2,
            perPage: 10,
            signal: controller.signal,
        })

        assert.equal(calls.length, 1)
        const url1 = new URL(calls[0].url, 'http://erp-backend.test')
        assert.equal(url1.pathname, '/api/v1/purchase-orders')
        assert.equal(url1.searchParams.get('reference_only'), 'true')
        assert.equal(url1.searchParams.get('company_id'), '7')
        assert.equal(url1.searchParams.get('supplier_id'), '42')
        assert.equal(url1.searchParams.get('search'), 'PO-2026')
        assert.equal(url1.searchParams.get('page'), '2')
        assert.equal(url1.searchParams.get('per_page'), '10')
        assert.equal(calls[0].config.skipGlobalLoader, true)
        assert.equal(calls[0].config.signal, controller.signal)

        await getPurchaseOrderReferences({
            companyId: 7,
            supplierId: 42,
            search: '0',
            page: 1,
        })
        const url2 = new URL(calls[1].url, 'http://erp-backend.test')
        assert.equal(url2.searchParams.get('search'), '0')
        assert.equal(url2.searchParams.get('reference_only'), 'true')

        await getPurchaseOrderReferences({
            companyId: 7,
            supplierId: 42,
            search: '   ',
            page: 1,
        })
        const url3 = new URL(calls[2].url, 'http://erp-backend.test')
        assert.equal(url3.searchParams.has('search'), false)
        assert.equal(url3.searchParams.get('reference_only'), 'true')
    } finally {
        api.get = originalGet
    }
})

test('getPurchaseOrders keeps backwards-compatible signature without config', async () => {
    const calls = []
    const originalGet = api.get
    api.get = async (url, config) => {
        calls.push({ url, config })
        return { data: { data: [] } }
    }

    try {
        await getPurchaseOrders('PO-1', 3, { status: 'issued' })
        assert.equal(calls.length, 1)
        const url = new URL(calls[0].url, 'http://erp-backend.test')
        assert.equal(url.searchParams.get('search'), 'PO-1')
        assert.equal(url.searchParams.get('page'), '3')
        assert.equal(url.searchParams.get('status'), 'issued')
        assert.deepEqual(calls[0].config, {})
    } finally {
        api.get = originalGet
    }
})

test('countUnicodeCodePoints and isDirectPurchaseReferenceWithinLimit match Laravel 255 code point limit for BMP and non-BMP characters', () => {
    assert.equal(DIRECT_REFERENCE_MAX_CODE_POINTS, 255)
    assert.equal(countUnicodeCodePoints(''), 0)
    assert.equal(countUnicodeCodePoints(null), 0)
    assert.equal(countUnicodeCodePoints(undefined), 0)

    const bmp255 = 'A'.repeat(255)
    const bmp256 = 'A'.repeat(256)
    assert.equal(countUnicodeCodePoints(bmp255), 255)
    assert.equal(isDirectPurchaseReferenceWithinLimit(bmp255), true)
    assert.equal(countUnicodeCodePoints(bmp256), 256)
    assert.equal(isDirectPurchaseReferenceWithinLimit(bmp256), false)

    const emoji130 = '😀'.repeat(130) // 260 UTF-16 code units, 130 Unicode code points
    const emoji255 = '😀'.repeat(255) // 510 UTF-16 code units, 255 Unicode code points
    const emoji256 = '😀'.repeat(256) // 512 UTF-16 code units, 256 Unicode code points
    assert.equal(emoji130.length, 260)
    assert.equal(countUnicodeCodePoints(emoji130), 130)
    assert.equal(isDirectPurchaseReferenceWithinLimit(emoji130), true)

    assert.equal(emoji255.length, 510)
    assert.equal(countUnicodeCodePoints(emoji255), 255)
    assert.equal(isDirectPurchaseReferenceWithinLimit(emoji255), true)

    assert.equal(emoji256.length, 512)
    assert.equal(countUnicodeCodePoints(emoji256), 256)
    assert.equal(isDirectPurchaseReferenceWithinLimit(emoji256), false)

    // Matches Laravel TrimStrings middleware (Str::trim) before max:255
    assert.equal(normalizeDirectPurchaseReference(`  ${bmp255}  `), bmp255)
    assert.equal(isDirectPurchaseReferenceWithinLimit(` ${bmp255} `), true)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${emoji255} `), true)
    assert.equal(isDirectPurchaseReferenceWithinLimit(` ${emoji255}`), true)
    assert.equal(isDirectPurchaseReferenceWithinLimit(` ${bmp256} `), false)
    assert.equal(isDirectPurchaseReferenceWithinLimit(` ${emoji256} `), false)

    // Invisible edge characters such as U+200B (zero-width space) are trimmed at edges, preserved in middle
    const zwsp = '\u200B'
    assert.equal(normalizeDirectPurchaseReference(`${zwsp}${emoji255}${zwsp}`), emoji255)
    assert.equal(normalizeDirectPurchaseReference(`${zwsp}PO-2026${zwsp}001${zwsp}`), `PO-2026${zwsp}001`)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${zwsp}${bmp255}${zwsp}`), true)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${zwsp}${emoji255}${zwsp}`), true)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${emoji255}${zwsp}`), true)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${zwsp}${bmp256}${zwsp}`), false)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${zwsp}${emoji256}${zwsp}`), false)
    // Middle U+200B stays counted: 255 emoji + 1 middle U+200B = 256 code points -> rejected
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${'😀'.repeat(127)}${zwsp}${'😀'.repeat(128)}`), false)

    // U+0085 (NEXT LINE) is matched by PCRE \s in Laravel Str::trim(), trimmed at edges and counted in middle
    const nel = '\u0085'
    assert.equal(normalizeDirectPurchaseReference(`${nel}${emoji255}${nel}`), emoji255)
    assert.equal(normalizeDirectPurchaseReference(`${nel}PO-2026${nel}001${nel}`), `PO-2026${nel}001`)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${nel}${bmp255}`), true)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${bmp255}${nel}`), true)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${nel}${emoji255}`), true)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${emoji255}${nel}`), true)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${nel}${bmp256}${nel}`), false)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${nel}${emoji256}${nel}`), false)
    assert.equal(isDirectPurchaseReferenceWithinLimit(`${'😀'.repeat(127)}${nel}${'😀'.repeat(128)}`), false)
})
