import test from 'node:test'
import assert from 'node:assert/strict'

import { generateUuidV4 } from '../src/utils/uuid.js'
import { newRequisitionKey } from '../src/utils/rfqRequisition.js'
import {
    normalizeQuantityInput,
    formatStockQuantity,
    formatStockDelta,
    negateDecimalString,
    formatEntityLabel,
} from '../src/utils/stockQuantity.js'
import {
    STOCK_PERMISSIONS,
    canAccessStockWorkspace,
    hasStockPermission,
    extractApiError,
    isUnknownTransferOutcome,
    getPendingTransferStorageKey,
    savePendingTransferSnapshot,
    loadPendingTransferSnapshot,
    clearPendingTransferSnapshot,
    getSourceBalancePairKey,
    parseSingleSourceBalanceResponse,
} from '../src/services/stockInventoryServices.js'

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

test('shared UUID v4 generator and rfqRequisition key produce lowercase RFC4122 v4 UUIDs', () => {
    const a = generateUuidV4()
    const b = newRequisitionKey()
    assert.match(a, UUID_V4_RE)
    assert.match(b, UUID_V4_RE)
    assert.notEqual(a, b)
})

test('stockQuantity formats Indonesian display values without Number precision loss', () => {
    assert.equal(formatStockQuantity('20.0000', 'kg'), '20 kg')
    assert.equal(formatStockQuantity('0.0100', 'kg'), '0,01 kg')
    assert.equal(formatStockQuantity('1234.5000', 'kg'), '1.234,5 kg')
    assert.equal(formatStockQuantity('99999999999999.9999', 'kg'), '99.999.999.999.999,9999 kg')
    assert.equal(formatStockDelta('20.0000', 'kg'), '+20 kg')
    assert.equal(formatStockDelta('-20.0000', 'kg'), '-20 kg')
    assert.equal(formatStockDelta('0.0000', 'kg'), '0 kg')
    assert.equal(negateDecimalString('20.0000'), '-20.0000')
    assert.equal(negateDecimalString('-20.0000'), '20.0000')
    assert.equal(formatEntityLabel({ id: 9, code: null, name: null }, 'Barang'), 'Barang #9')
})

test('normalizeQuantityInput accepts dot/comma decimals, enforces integer rule, and rejects invalid inputs', () => {
    assert.deepEqual(normalizeQuantityInput('20'), { valid: true, value: '20', scaled: '20.0000', error: '' })
    assert.deepEqual(normalizeQuantityInput('0,01'), { valid: true, value: '0.01', scaled: '0.0100', error: '' })
    assert.deepEqual(normalizeQuantityInput('20.0000', { allowsFraction: false }), {
        valid: true,
        value: '20.0000',
        scaled: '20.0000',
        error: '',
    })
    assert.equal(normalizeQuantityInput('99999999999999.9999').scaled, '99999999999999.9999')

    // Reject fraction when allowsFraction=false
    assert.equal(normalizeQuantityInput('0,5', { allowsFraction: false }).valid, false)

    // Reject zero, negative, exponent, thousand separators, >4 decimals, >14 int digits, non-string
    for (const bad of ['', '0', '0.0000', '-5', '1e2', '1.000,5', '1,000.5', '1.12345', '100000000000000', 20]) {
        assert.equal(normalizeQuantityInput(bad).valid, false, `Expected invalid for ${String(bad)}`)
    }
})

test('stock permission guards block suppliers even with Super Admin role and enforce strict employee permissions', () => {
    const makeStore = ({ accountType, roles = [], perms = [] }) => ({
        user: { account_type: accountType, roles, all_permissions: perms },
        hasStrictPermission(p) {
            if (roles.some((r) => (r?.name ?? r) === 'Super Admin')) return true
            return perms.includes(p)
        },
    })

    // Supplier with Super Admin role MUST be denied
    const supplierSa = makeStore({ accountType: 'supplier', roles: ['Super Admin'], perms: Object.values(STOCK_PERMISSIONS) })
    assert.equal(canAccessStockWorkspace(supplierSa), false)
    assert.equal(hasStockPermission(supplierSa, STOCK_PERMISSIONS.openingBalancePost), false)

    // Employee with only warehouse-master.read sees workspace but cannot manage/post
    const reader = makeStore({ accountType: 'employee', perms: ['warehouse-master.read'] })
    assert.equal(canAccessStockWorkspace(reader), true)
    assert.equal(hasStockPermission(reader, STOCK_PERMISSIONS.openingBalanceManage), false)
    assert.equal(hasStockPermission(reader, STOCK_PERMISSIONS.transferPost), false)
    assert.equal(hasStockPermission(reader, STOCK_PERMISSIONS.reversalPost), false)

    // Employee with separate operational permissions
    const transferOp = makeStore({ accountType: 'employee', perms: ['warehouse-master.read', STOCK_PERMISSIONS.transferPost] })
    assert.equal(hasStockPermission(transferOp, STOCK_PERMISSIONS.transferPost), true)
    assert.equal(hasStockPermission(transferOp, STOCK_PERMISSIONS.reversalPost), false)

    // Internal Super Admin employee gets full access
    const internalSa = makeStore({ accountType: 'employee', roles: ['Super Admin'] })
    assert.equal(canAccessStockWorkspace(internalSa), true)
    assert.equal(hasStockPermission(internalSa, STOCK_PERMISSIONS.reversalPost), true)
})

test('extractApiError distinguishes network errors (for UUID retry) from 409/422 responses', () => {
    const netErr = extractApiError(new Error('Network Error'))
    assert.equal(netErr.isNetworkError, true)
    assert.equal(netErr.status, null)

    const validationErr = extractApiError({
        response: { status: 422, data: { message: 'Invalid', errors: { 'lines.0.quantity': ['Kuantitas tidak valid'] } } },
    })
    assert.equal(validationErr.isNetworkError, false)
    assert.equal(validationErr.status, 422)
    assert.equal(validationErr.message, 'Kuantitas tidak valid')

    const conflictErr = extractApiError({
        response: { status: 409, data: { message: 'UUID sudah digunakan' } },
    })
    assert.equal(conflictErr.status, 409)
    assert.equal(conflictErr.message, 'UUID sudah digunakan')
})

test('isUnknownTransferOutcome treats network errors and 5xx (including HTML body) as unknown outcomes, not 4xx', () => {
    const netErr = extractApiError(new Error('timeout of 10000ms exceeded'))
    assert.equal(isUnknownTransferOutcome(netErr), true)

    const err500 = extractApiError({ response: { status: 500, data: { message: 'Server Error' } } })
    assert.equal(err500.isServerError, true)
    assert.equal(isUnknownTransferOutcome(err500), true)

    const err502Html = extractApiError({ response: { status: 502, data: '<html>502 Bad Gateway</html>' } })
    assert.equal(err502Html.status, 502)
    assert.equal(err502Html.isServerError, true)
    assert.equal(isUnknownTransferOutcome(err502Html), true)

    for (const status of [400, 401, 403, 409, 422]) {
        const clientErr = extractApiError({ response: { status, data: { message: 'Rejected' } } })
        assert.equal(clientErr.isServerError, false)
        assert.equal(isUnknownTransferOutcome(clientErr), false, `Expected ${status} not to be unknown outcome`)
    }
})

test('pending transfer snapshot persists exact { companyId, payload }, isolates per user and company, and clears cleanly', () => {
    const storeMap = new Map()
    const memoryStorage = {
        getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
        setItem: (k, v) => { storeMap.set(k, String(v)) },
        removeItem: (k) => { storeMap.delete(k) },
    }

    assert.equal(getPendingTransferStorageKey(0, 1), null)
    assert.equal(getPendingTransferStorageKey(7, 0), null)
    const keyU7C1 = getPendingTransferStorageKey(7, 1)
    const keyU8C1 = getPendingTransferStorageKey(8, 1)
    const keyU7C2 = getPendingTransferStorageKey(7, 2)
    assert.notEqual(keyU7C1, keyU8C1)
    assert.notEqual(keyU7C1, keyU7C2)

    const uuid = generateUuidV4()
    const payload = {
        client_request_id: uuid,
        warehouse_id: 10,
        source_location_id: 11,
        destination_location_id: 12,
        lines: [{ item_id: 21, unit_id: 3, quantity: '20' }],
    }

    const saved = savePendingTransferSnapshot(7, 1, payload, memoryStorage)
    assert.equal(saved.ok, true)
    assert.deepEqual(saved.snapshot, { companyId: 1, payload })
    assert.deepEqual(JSON.parse(memoryStorage.getItem(keyU7C1)), { companyId: 1, payload })

    // Same user & company restores exact snapshot (simulating page refresh)
    assert.deepEqual(loadPendingTransferSnapshot(7, 1, memoryStorage), { companyId: 1, payload })

    // Different user or different company cannot see this snapshot
    assert.equal(loadPendingTransferSnapshot(8, 1, memoryStorage), null)
    assert.equal(loadPendingTransferSnapshot(7, 2, memoryStorage), null)

    // Clearing removes only the targeted user+company entry when expectedClientRequestId matches
    const otherUuid = generateUuidV4()
    const company2Uuid = generateUuidV4()
    savePendingTransferSnapshot(8, 1, { ...payload, client_request_id: otherUuid }, memoryStorage)
    savePendingTransferSnapshot(7, 2, { ...payload, client_request_id: company2Uuid }, memoryStorage)

    // Mismatched UUID must NOT clear the stored snapshot
    assert.equal(
        clearPendingTransferSnapshot(7, 1, { expectedClientRequestId: generateUuidV4(), storage: memoryStorage }),
        false
    )
    assert.equal(loadPendingTransferSnapshot(7, 1, memoryStorage)?.payload.client_request_id, uuid)

    // Matching UUID clears only (user 7, company 1) while preserving user 8 and company 2 snapshots
    assert.equal(
        clearPendingTransferSnapshot(7, 1, { expectedClientRequestId: uuid, storage: memoryStorage }),
        true
    )
    assert.equal(loadPendingTransferSnapshot(7, 1, memoryStorage), null)
    assert.equal(loadPendingTransferSnapshot(8, 1, memoryStorage)?.payload.client_request_id, otherUuid)
    assert.equal(loadPendingTransferSnapshot(7, 2, memoryStorage)?.payload.client_request_id, company2Uuid)
})

test('pending transfer snapshot fails closed when sessionStorage throws or data is corrupted', () => {
    const failingStorage = {
        setItem() { throw new Error('QuotaExceededError') },
        getItem() { return null },
        removeItem() {},
    }

    const payload = {
        client_request_id: generateUuidV4(),
        warehouse_id: 1,
        source_location_id: 2,
        destination_location_id: 3,
        lines: [{ item_id: 4, unit_id: 5, quantity: '20' }],
    }

    const failed = savePendingTransferSnapshot(1, 1, payload, failingStorage)
    assert.equal(failed.ok, false)
    assert.equal(failed.snapshot, null)
    assert.match(failed.error, /QuotaExceededError/)

    const missingStorage = savePendingTransferSnapshot(1, 1, payload, null)
    assert.equal(missingStorage.ok, false)

    // Corrupted JSON or mismatched companyId in storage is safely ignored
    const corruptMap = new Map()
    const corruptStorage = {
        getItem: (k) => corruptMap.get(k) ?? null,
        setItem: (k, v) => corruptMap.set(k, v),
        removeItem: (k) => corruptMap.delete(k),
    }
    const key = getPendingTransferStorageKey(1, 1)
    corruptStorage.setItem(key, '{not-valid-json')
    assert.equal(loadPendingTransferSnapshot(1, 1, corruptStorage), null)

    corruptStorage.setItem(key, JSON.stringify({ companyId: 999, payload }))
    assert.equal(loadPendingTransferSnapshot(1, 1, corruptStorage), null)
})

test('source balance pair key & single-pair response parser preserve exact decimal string, distinguish empty 0 from malformed error', () => {
    assert.equal(getSourceBalancePairKey(11, 28), '11:28')
    assert.equal(getSourceBalancePairKey(0, 28), null)
    assert.equal(getSourceBalancePairKey(11, ''), null)

    // Matching balance row (including QC / non-available stock and high-precision decimal string)
    const parsedRow = parseSingleSourceBalanceResponse({
        data: [{
            item: { id: 28, code: 'ITEM-28' },
            location: { id: 15, code: 'QC-01', type: 'quality_control' },
            unit: { id: 2, code: 'kg' },
            quantity: '12345678901234.5678',
        }],
    }, { locationId: 15, itemId: 28 })
    assert.deepEqual(parsedRow, {
        hasRow: true,
        quantity: '12345678901234.5678',
        unit: 'kg',
    })

    // Valid empty API response -> zero balance (distinct from error)
    const parsedEmpty = parseSingleSourceBalanceResponse({ data: [] }, { locationId: 15, itemId: 29 })
    assert.deepEqual(parsedEmpty, {
        hasRow: false,
        quantity: '0',
        unit: '',
    })

    // Malformed / non-array / mismatched payload -> null (triggers error state, never silently 0)
    assert.equal(parseSingleSourceBalanceResponse(null, { locationId: 15, itemId: 28 }), null)
    assert.equal(parseSingleSourceBalanceResponse({}, { locationId: 15, itemId: 28 }), null)
    assert.equal(parseSingleSourceBalanceResponse({
        data: [{ item: { id: 99 }, location: { id: 15 }, quantity: '5.0000' }],
    }, { locationId: 15, itemId: 28 }), null)
})
