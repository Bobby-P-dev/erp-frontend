import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
    PO_GR_PERMISSIONS,
    canReadPoGoodsReceipt,
    canPostSupplierReturn,
    canReverseSupplierReturn,
    listGoodsReceiptSupplierReturns,
    getGoodsReceiptSupplierReturn,
    createGoodsReceiptSupplierReturn,
    reverseGoodsReceiptSupplierReturn,
} from '../src/services/poGoodsReceiptServices.js'

import { SOURCE_TYPE_LABELS, formatSourceType } from '../src/utils/stockQuantity.js'

import {
    QC_STAGE_META,
    validateAndBuildSupplierReturnPayload,
    isValidSupplierReturnDocument,
    isValidSupplierReturnReversalDocument,
    summarizeSupplierReturnsByQcResult,
    summarizePoGoodsReceiptQc,
    summarizePurchaseOrderQcFromReceiptSummaries,
    fetchCompleteSupplierReturnHistory,
    savePendingActionSnapshot,
    inspectPendingActionSnapshot,
    inspectCrossTabConfirmedMarker,
    parseConfirmedMarkerData,
    coordinateSupplierReturnSubmit,
    finalizeConfirmedSupplierReturnSnapshot,
    coordinateSupplierReturnReversalSubmit,
    finalizeConfirmedSupplierReturnReversalSnapshot,
    getPendingActionStorageKey,
} from '../src/utils/poGoodsReceipt.js'

function makeAuth({ accountType = 'employee', isActive = true, permissions = [], isSuperAdmin = false } = {}) {
    const permSet = new Set(permissions)
    return {
        user: {
            id: 42,
            account_type: accountType,
            supplier_id: accountType === 'supplier' ? 99 : null,
            employee_id: accountType === 'employee' ? 42 : null,
            employee: accountType === 'employee' ? { id: 42, is_active: isActive, company_id: 10 } : null,
            roles: isSuperAdmin ? [{ name: 'Super Admin' }] : [],
        },
        profile: accountType === 'employee' ? { id: 42, is_active: isActive, company_id: 10 } : null,
        hasStrictPermission(permission) {
            return isSuperAdmin || permSet.has(permission)
        },
    }
}

function makeMemoryStorage({ throwOnSet = false, dropWrites = false, failRemove = false } = {}) {
    const map = new Map()
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => {
            if (throwOnSet) throw new Error('QuotaExceededError')
            if (!dropWrites) map.set(k, String(v))
        },
        removeItem: (k) => {
            if (failRemove) throw new Error('RemoveDenied')
            return map.delete(k)
        },
        snapshot: () => Object.fromEntries(map.entries()),
    }
}

function makeMockWebLocks() {
    const held = new Set()
    const queues = new Map()
    return {
        async request(name, optsOrCb, maybeCb) {
            const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb
            const opts = typeof optsOrCb === 'function' ? {} : (optsOrCb || {})
            if (opts.ifAvailable && held.has(name)) {
                return cb(null)
            }
            while (held.has(name)) {
                await new Promise((resolve) => {
                    const list = queues.get(name) || []
                    list.push(resolve)
                    queues.set(name, list)
                })
            }
            held.add(name)
            try {
                return await cb({ name, mode: opts.mode || 'exclusive' })
            } finally {
                held.delete(name)
                const waiters = queues.get(name) || []
                const next = waiters.shift()
                if (next) next()
            }
        },
    }
}

describe('Sprint 6 Fase 5 — Supplier Return Service Exports & Strict Permissions', () => {
    it('exports service endpoints, labels, and enforces separate post/reverse permissions', () => {
        for (const fn of [
            listGoodsReceiptSupplierReturns,
            getGoodsReceiptSupplierReturn,
            createGoodsReceiptSupplierReturn,
            reverseGoodsReceiptSupplierReturn,
        ]) {
            assert.equal(typeof fn, 'function')
        }
        assert.equal(PO_GR_PERMISSIONS.supplierReturnPost, 'goods-receipts.supplier-return.post')
        assert.equal(PO_GR_PERMISSIONS.supplierReturnReverse, 'goods-receipts.supplier-return.reverse')
        assert.equal(SOURCE_TYPE_LABELS.goods_receipt_supplier_return, 'Retur Supplier')
        assert.equal(formatSourceType('goods_receipt_supplier_return'), 'Retur Supplier')
        assert.equal(QC_STAGE_META.supplier_returned.shortLabel, 'Retur Supplier')

        const readerOnly = makeAuth({ permissions: ['goods-receipts.read'] })
        const poster = makeAuth({ permissions: ['goods-receipts.supplier-return.post'] })
        const reverser = makeAuth({ permissions: ['goods-receipts.supplier-return.reverse'] })
        const inactiveSa = makeAuth({ isActive: false, isSuperAdmin: true })
        const supplierSa = makeAuth({ accountType: 'supplier', isSuperAdmin: true })
        const activeSa = makeAuth({ isActive: true, isSuperAdmin: true })

        assert.equal(canReadPoGoodsReceipt(readerOnly), true)
        assert.equal(canPostSupplierReturn(readerOnly), false)
        assert.equal(canReverseSupplierReturn(readerOnly), false)

        assert.equal(canPostSupplierReturn(poster), true)
        assert.equal(canReverseSupplierReturn(poster), false)
        assert.equal(canPostSupplierReturn(reverser), false)
        assert.equal(canReverseSupplierReturn(reverser), true)

        assert.equal(canPostSupplierReturn(inactiveSa), false)
        assert.equal(canReverseSupplierReturn(inactiveSa), false)
        assert.equal(canPostSupplierReturn(supplierSa), false)
        assert.equal(canReverseSupplierReturn(supplierSa), false)
        assert.equal(canPostSupplierReturn(activeSa), true)
        assert.equal(canReverseSupplierReturn(activeSa), true)
    })
})

describe('Sprint 6 Fase 5 — Scale-4 Validation, Single Quarantine Location & Shared Allocation Limits', () => {
    const line1 = {
        goods_receipt_qc_result_line_id: 501,
        goods_receipt_item_detail_id: 1001,
        quarantine_location_id: 55,
        quarantine_allocation_key: '1001:55',
        allows_fraction: true,
        unit_code: 'kg',
        quantity_returnable: '4.0000',
        quantity_quarantine_held: '5.0000',
        quantity: '3',
    }
    const line2SameAlloc = {
        goods_receipt_qc_result_line_id: 502,
        goods_receipt_item_detail_id: 1001,
        quarantine_location_id: 55,
        quarantine_allocation_key: '1001:55',
        allows_fraction: true,
        unit_code: 'kg',
        quantity_returnable: '4.0000',
        quantity_quarantine_held: '5.0000',
        quantity: '2.0000',
    }

    it('accepts combined lines within shared quarantine_allocation_key balance and canonicalizes payload', () => {
        const res = validateAndBuildSupplierReturnPayload({
            reason: '  Mutu tidak memenuhi standar QC  ',
            dispatchReference: '  SJ-RET-2026-01 ',
            followUpNote: '   ',
            rows: [line1, line2SameAlloc],
            clientRequestId: '6E8A1D7B-5F2B-4D1C-9C88-111122223333',
        })
        assert.equal(res.valid, true)
        assert.equal(res.totalQuantity, '5.0000')
        assert.equal(res.quarantineLocationId, 55)
        assert.deepEqual(res.payload, {
            client_request_id: '6e8a1d7b-5f2b-4d1c-9c88-111122223333',
            reason: 'Mutu tidak memenuhi standar QC',
            dispatch_reference: 'SJ-RET-2026-01',
            lines: [
                { goods_receipt_qc_result_line_id: 501, quantity: '3.0000' },
                { goods_receipt_qc_result_line_id: 502, quantity: '2.0000' },
            ],
        })
    })

    it('rejects when combined quantities exceed quantity_quarantine_held on shared quarantine_allocation_key', () => {
        const res = validateAndBuildSupplierReturnPayload({
            reason: 'Rusak',
            rows: [
                { ...line1, quantity: '3.0000' },
                { ...line2SameAlloc, quantity: '2.0001' },
            ],
            clientRequestId: '6e8a1d7b-5f2b-4d1c-9c88-111122223333',
        })
        assert.equal(res.valid, false)
        assert.match(res.errors['allocation.1001:55'], /5(\.0+)?\s*kg/)
        assert.ok(res.errors['lines.501.quantity'])
        assert.ok(res.errors['lines.502.quantity'])
    })

    it('rejects multiple Quarantine locations in one supplier return document', () => {
        const res = validateAndBuildSupplierReturnPayload({
            reason: 'Rusak',
            rows: [
                { ...line1, quantity: '1.0000' },
                {
                    ...line2SameAlloc,
                    goods_receipt_qc_result_line_id: 503,
                    quarantine_location_id: 56,
                    quarantine_allocation_key: '1001:56',
                    quantity: '1.0000',
                },
            ],
            clientRequestId: '6e8a1d7b-5f2b-4d1c-9c88-111122223333',
        })
        assert.equal(res.valid, false)
        assert.match(res.errors.quarantine_location_id, /satu lokasi Karantina/i)
    })

    it('enforces allows_fraction === false and per-line quantity_returnable cap', () => {
        const resFraction = validateAndBuildSupplierReturnPayload({
            reason: 'Cacat unit',
            rows: [{
                ...line1,
                allows_fraction: false,
                unit_code: 'pcs',
                quantity_returnable: '5.0000',
                quantity_quarantine_held: '5.0000',
                quantity: '1.5',
            }],
            clientRequestId: '6e8a1d7b-5f2b-4d1c-9c88-111122223333',
        })
        assert.equal(resFraction.valid, false)
        assert.ok(resFraction.errors['lines.501.quantity'])

        const resOverLine = validateAndBuildSupplierReturnPayload({
            reason: 'Cacat',
            rows: [{ ...line1, quantity: '4.0001' }],
            clientRequestId: '6e8a1d7b-5f2b-4d1c-9c88-111122223333',
        })
        assert.equal(resOverLine.valid, false)
        assert.match(resOverLine.errors['lines.501.quantity'], /sisa dapat diretur/i)
    })
})

describe('Sprint 6 Fase 5 — Document Validators & PO Item Summary Separation', () => {
    const retDocPosted = {
        id: 700,
        company_id: 10,
        goods_receipt_id: 101,
        return_number: 'RET-2026-0001',
        status: 'posted',
        client_request_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        lines: [{ id: 1, goods_receipt_qc_result_id: 88, quantity: '2.0000' }],
    }
    const retDocReversed = {
        ...retDocPosted,
        id: 701,
        return_number: 'RET-2026-0002',
        status: 'reversed',
        reversal_client_request_id: '11111111-2222-4333-8444-555555555555',
    }

    it('validates posting and reversal response shapes strictly', () => {
        assert.equal(isValidSupplierReturnDocument(retDocPosted, {
            companyId: 10,
            receiptId: 101,
            clientRequestId: 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE',
        }), true)
        assert.equal(isValidSupplierReturnDocument(retDocPosted, { companyId: 99, receiptId: 101 }), false)
        assert.equal(isValidSupplierReturnDocument({ ...retDocPosted, lines: [] }, { companyId: 10, receiptId: 101 }), false)

        assert.equal(isValidSupplierReturnReversalDocument(retDocReversed, {
            companyId: 10,
            supplierReturnId: 701,
            receiptId: 101,
            clientRequestId: '11111111-2222-4333-8444-555555555555',
        }), true)
        assert.equal(isValidSupplierReturnReversalDocument(retDocPosted, {
            companyId: 10,
            supplierReturnId: 700,
            clientRequestId: '11111111-2222-4333-8444-555555555555',
        }), false)
        assert.equal(isValidSupplierReturnReversalDocument(retDocReversed, {
            companyId: 10,
            supplierReturnId: 701,
            clientRequestId: '99999999-2222-4333-8444-555555555555',
        }), false)
    })

    it('links active supplier returns to QC results and summarizes per purchase_order_item_id', () => {
        const linked = summarizeSupplierReturnsByQcResult([retDocPosted, retDocReversed])
        assert.equal(linked.activeCount, 1)
        assert.deepEqual(linked.byQcResultId[88].activeReturnNumbers, ['RET-2026-0001'])
        assert.equal(linked.byQcResultId[88].totalReturnedQuantity, '2.0000')

        const qcSum = summarizePoGoodsReceiptQc({
            items: [{
                details: [
                    { id: 1, quantity_supplier_returned: '2.0000' },
                    { id: 2, quantity_supplier_returned: '0.0000' },
                ],
            }],
        })
        assert.equal(qcSum.supplierReturnedDetailsCount, 1)

        // Two separate PO items sharing identical SKU remain independent
        const poQcMap = summarizePurchaseOrderQcFromReceiptSummaries({
            10: {
                purchase_order_summary: [
                    { purchase_order_item_id: 71, quantity_supplier_returned: '2.0000' },
                    { purchase_order_item_id: 72, quantity_supplier_returned: '0.0000' },
                ],
                goods_receipts: [{
                    id: 101,
                    status: 'completed',
                    items: [
                        { id: 1, purchase_order_item_id: 71, quantity_rejected: '0.0000', details: [{ quantity_supplier_returned: '2.0000', quantity_released: '25.0000', qc_required: true }] },
                        { id: 2, purchase_order_item_id: 72, quantity_rejected: '0.0000', details: [{ quantity_supplier_returned: '0.0000', quantity_released: '0.0000', qc_required: false }] },
                    ],
                    qc_results: [],
                }],
            },
        })
        assert.equal(poQcMap.get(71).supplier_returned_quantity, '2.0000')
        assert.equal(poQcMap.get(72).supplier_returned_quantity, '0.0000')
    })
})

describe('Sprint 6 Fase 5 — Cross-Tab Recovery, Web Locks & Marker Ordering for Posting & Reversal', () => {
    it('isolates snapshot keys across kind, user, company, and resource and rejects malformed payloads', () => {
        const srCtx = { kind: 'supplier_return', userId: 42, companyId: 10, resourceId: 101 }
        const revCtx = { kind: 'reverse_supplier_return', userId: 42, companyId: 10, resourceId: 700 }
        assert.notEqual(getPendingActionStorageKey(srCtx), getPendingActionStorageKey(revCtx))
        assert.notEqual(
            getPendingActionStorageKey(srCtx),
            getPendingActionStorageKey({ kind: 'supplier_return', userId: 43, companyId: 10, resourceId: 101 })
        )

        const store = makeMemoryStorage()
        store.setItem(getPendingActionStorageKey(srCtx), JSON.stringify({
            kind: 'supplier_return',
            userId: 42,
            companyId: 10,
            resourceId: 101,
            payload: { client_request_id: 'uuid', reason: ' ', lines: [{ goods_receipt_qc_result_line_id: 1, quantity: '2.0000' }] },
        }))
        assert.equal(inspectPendingActionSnapshot(srCtx, store).status, 'corrupt')

        savePendingActionSnapshot(revCtx, { client_request_id: 'rev-uuid', reason: 'Salah retur' }, store)
        assert.equal(inspectPendingActionSnapshot(revCtx, store).status, 'valid')
    })

    it('aborts with ZERO POST if Web Locks or storage write verification fails', async () => {
        const ctx = { kind: 'supplier_return', userId: 42, companyId: 10, resourceId: 101 }
        const payload = {
            client_request_id: 'aaaa1111-2222-4333-8444-555566667777',
            reason: 'Rusak',
            lines: [{ goods_receipt_qc_result_line_id: 501, quantity: '2.0000' }],
        }
        let postCalled = 0

        const noLockRes = await coordinateSupplierReturnSubmit(
            ctx,
            { payload, onExecute: async () => { postCalled++ } },
            { locks: null, primaryStorage: makeMemoryStorage() }
        )
        assert.equal(noLockRes.ok, false)
        assert.equal(noLockRes.reason, 'web_locks_unavailable')
        assert.equal(postCalled, 0)

        const dropWriteRes = await coordinateSupplierReturnSubmit(
            ctx,
            { payload, onExecute: async () => { postCalled++ } },
            { locks: makeMockWebLocks(), primaryStorage: makeMemoryStorage({ dropWrites: true }) }
        )
        assert.equal(dropWriteRes.ok, false)
        assert.equal(dropWriteRes.reason, 'storage_unavailable')
        assert.equal(postCalled, 0)
    })

    it('writes & verifies confirmedByUuid marker before clearing supplier_return and reversal snapshots, preserving snapshot if marker fails', async () => {
        const ctx = { kind: 'supplier_return', userId: 42, companyId: 10, resourceId: 101 }
        const locks = makeMockWebLocks()
        const badMarkerStorage = makeMemoryStorage({ throwOnSet: true })
        savePendingActionSnapshot(ctx, {
            client_request_id: 'bbbb1111-2222-4333-8444-555566667777',
            reason: 'Rusak',
            lines: [{ goods_receipt_qc_result_line_id: 501, quantity: '2.0000' }],
        }, makeMemoryStorage())

        // Use real writable storage first, then swap to throwOnSet when finalizing marker
        const localStore = makeMemoryStorage()
        savePendingActionSnapshot(ctx, {
            client_request_id: 'bbbb1111-2222-4333-8444-555566667777',
            reason: 'Rusak',
            lines: [{ goods_receipt_qc_result_line_id: 501, quantity: '2.0000' }],
        }, localStore)

        const failFinalize = await finalizeConfirmedSupplierReturnSnapshot(ctx, {
            expectedClientRequestId: 'bbbb1111-2222-4333-8444-555566667777',
            receiptId: 101,
            supplierReturnId: 700,
            returnNumber: 'RET-1',
        }, { locks, primaryStorage: badMarkerStorage })
        assert.equal(failFinalize.ok, false)
        assert.equal(failFinalize.snapshotPreserved, true)
        assert.equal(inspectPendingActionSnapshot(ctx, localStore).status, 'valid')

        // Now finalize cleanly with working storage
        const okFinalize = await finalizeConfirmedSupplierReturnSnapshot(ctx, {
            expectedClientRequestId: 'bbbb1111-2222-4333-8444-555566667777',
            receiptId: 101,
            supplierReturnId: 700,
            returnNumber: 'RET-1',
        }, { locks, primaryStorage: localStore })
        assert.equal(okFinalize.ok, true)
        assert.equal(okFinalize.snapshotPreserved, false)
        assert.equal(inspectPendingActionSnapshot(ctx, localStore).status, 'empty')
        const markerInspect = inspectCrossTabConfirmedMarker(ctx, { primaryStorage: localStore })
        assert.equal(markerInspect.status, 'valid')
        assert.equal(markerInspect.data.confirmedByUuid['bbbb1111-2222-4333-8444-555566667777'].returnNumber, 'RET-1')

        // Same atomic marker+clear verification for reverse_supplier_return even when anchor is supplierReturnId only
        const revCtx = { kind: 'reverse_supplier_return', userId: 42, companyId: 10, resourceId: 700 }
        savePendingActionSnapshot(revCtx, {
            client_request_id: 'cccc1111-2222-4333-8444-555566667777',
            reason: 'Salah lot',
        }, localStore)
        const revFinalize = await finalizeConfirmedSupplierReturnReversalSnapshot(revCtx, {
            expectedClientRequestId: 'cccc1111-2222-4333-8444-555566667777',
            supplierReturnId: 700,
            returnNumber: 'RET-1',
        }, { locks, primaryStorage: localStore })
        assert.equal(revFinalize.ok, true)
        assert.equal(inspectPendingActionSnapshot(revCtx, localStore).status, 'empty')
        const revParsed = parseConfirmedMarkerData(revFinalize.marker, revCtx)
        assert.equal(revParsed.ok, true)
        assert.equal(revParsed.confirmedByUuid['cccc1111-2222-4333-8444-555566667777'].supplierReturnId, 700)
    })

    it('prevents duplicate POST when two tabs submit supplier return or reversal near-simultaneously', async () => {
        const ctx = { kind: 'supplier_return', userId: 42, companyId: 10, resourceId: 101 }
        const locks = makeMockWebLocks()
        const localStore = makeMemoryStorage()

        let releaseTabA
        const tabAGate = new Promise((resolve) => { releaseTabA = resolve })
        const executedUuids = []

        const tabAPromise = coordinateSupplierReturnSubmit(
            ctx,
            {
                payload: {
                    client_request_id: 'dddd1111-2222-4333-8444-555566667777',
                    reason: 'Retur Tab A',
                    lines: [{ goods_receipt_qc_result_line_id: 501, quantity: '2.0000' }],
                },
                expectedConfirmedMarker: null,
                onExecute: async (snap) => {
                    executedUuids.push(snap.payload.client_request_id)
                    await tabAGate
                    await finalizeConfirmedSupplierReturnSnapshot(ctx, {
                        expectedClientRequestId: snap.payload.client_request_id,
                        receiptId: 101,
                        supplierReturnId: 700,
                        returnNumber: 'RET-2026-0001',
                    }, { locks, primaryStorage: localStore })
                },
            },
            { locks, primaryStorage: localStore }
        )

        // Yield once so Tab A acquires inflight lock & enters onExecute
        await new Promise((r) => setTimeout(r, 10))

        const tabBWhileInFlight = await coordinateSupplierReturnSubmit(
            ctx,
            {
                payload: {
                    client_request_id: 'eeee1111-2222-4333-8444-555566667777',
                    reason: 'Retur Tab B',
                    lines: [{ goods_receipt_qc_result_line_id: 501, quantity: '2.0000' }],
                },
                expectedConfirmedMarker: null,
                onExecute: async (snap) => {
                    executedUuids.push(snap.payload.client_request_id)
                },
            },
            { locks, primaryStorage: localStore }
        )
        assert.equal(tabBWhileInFlight.ok, false)
        assert.equal(tabBWhileInFlight.reason, 'in_flight_other_tab')
        assert.equal(tabBWhileInFlight.snapshot.payload.client_request_id, 'dddd1111-2222-4333-8444-555566667777')

        releaseTabA()
        await tabAPromise

        // Now Tab B submits with stale expectedConfirmedMarker (null) after Tab A already confirmed!
        const tabBAfterConfirm = await coordinateSupplierReturnSubmit(
            ctx,
            {
                payload: {
                    client_request_id: 'ffff1111-2222-4333-8444-555566667777',
                    reason: 'Retur Tab B kedua',
                    lines: [{ goods_receipt_qc_result_line_id: 501, quantity: '1.0000' }],
                },
                expectedConfirmedMarker: null,
                onExecute: async (snap) => {
                    executedUuids.push(snap.payload.client_request_id)
                },
            },
            { locks, primaryStorage: localStore }
        )
        assert.equal(tabBAfterConfirm.ok, false)
        assert.equal(tabBAfterConfirm.reason, 'stale_summary_confirmed_elsewhere')
        assert.deepEqual(executedUuids, ['dddd1111-2222-4333-8444-555566667777'])

        // Check concurrent reversal conflict guard too
        const revCtx = { kind: 'reverse_supplier_return', userId: 42, companyId: 10, resourceId: 700 }
        let releaseRevA
        const revGate = new Promise((r) => { releaseRevA = r })
        const revExecuted = []
        const revAPromise = coordinateSupplierReturnReversalSubmit(
            revCtx,
            {
                payload: { client_request_id: '12121212-1111-4111-8111-111111111111', reason: 'Reversal A' },
                onExecute: async (s) => {
                    revExecuted.push(s.payload.client_request_id)
                    await revGate
                },
            },
            { locks, primaryStorage: localStore }
        )
        await new Promise((r) => setTimeout(r, 10))
        const revB = await coordinateSupplierReturnReversalSubmit(
            revCtx,
            {
                payload: { client_request_id: '34343434-1111-4111-8111-111111111111', reason: 'Reversal B' },
                onExecute: async (s) => {
                    revExecuted.push(s.payload.client_request_id)
                },
            },
            { locks, primaryStorage: localStore }
        )
        assert.equal(revB.ok, false)
        assert.equal(revB.reason, 'in_flight_other_tab')
        assert.equal(revB.snapshot.payload.client_request_id, '12121212-1111-4111-8111-111111111111')
        releaseRevA()
        await revAPromise
        assert.deepEqual(revExecuted, ['12121212-1111-4111-8111-111111111111'])
    })
})

describe('Sprint 6 Fase 5 — Complete Guard Pagination & Context Isolation (P2)', () => {
    it('fetches all history pages to retain oldest active returns, rejects partial failures, and aborts on context switch', async () => {
        const calls = []
        const allOk = await fetchCompleteSupplierReturnHistory({
            companyId: 10,
            receiptId: 103,
            perPage: 2,
            listFn: async (cid, rid, params) => {
                calls.push({ cid, rid, ...params })
                if (params.page === 1) {
                    return {
                        data: [
                            { id: 303, status: 'reversed', lines: [{ goods_receipt_qc_result_id: 52, quantity: '1.0000' }] },
                            { id: 302, status: 'reversed', lines: [{ goods_receipt_qc_result_id: 52, quantity: '1.0000' }] },
                        ],
                        meta: { current_page: 1, last_page: 2, per_page: 2, total: 3 },
                    }
                }
                return {
                    data: [
                        { id: 301, status: 'posted', return_number: 'RET-2026-0301', lines: [{ goods_receipt_qc_result_id: 52, quantity: '1.0000' }] },
                    ],
                    meta: { current_page: 2, last_page: 2, per_page: 2, total: 3 },
                }
            },
        })
        assert.equal(allOk.status, 'ready')
        assert.equal(allOk.rows.length, 3)
        assert.deepEqual(calls.map((c) => c.page), [1, 2])
        const linked = summarizeSupplierReturnsByQcResult(allOk.rows)
        assert.equal(linked.byQcResultId[52].activeCount, 1)
        assert.deepEqual(linked.byQcResultId[52].activeReturnNumbers, ['RET-2026-0301'])

        // Partial page 2 failure -> must return error instead of partial rows
        const partialFail = await fetchCompleteSupplierReturnHistory({
            companyId: 10,
            receiptId: 103,
            listFn: async (_cid, _rid, params) => {
                if (params.page === 1) {
                    return {
                        data: [{ id: 303, status: 'reversed', lines: [] }],
                        meta: { current_page: 1, last_page: 2 },
                    }
                }
                throw new Error('500 Server Error')
            },
        })
        assert.equal(partialFail.status, 'error')
        assert.deepEqual(partialFail.rows, [])

        // Context change mid-pagination -> aborts cleanly as stale
        let activeReceiptId = 103
        const staleAbort = await fetchCompleteSupplierReturnHistory({
            companyId: 10,
            receiptId: 103,
            isCurrent: () => activeReceiptId === 103,
            listFn: async (_cid, _rid, params) => {
                if (params.page === 1) {
                    activeReceiptId = 999
                    return {
                        data: [{ id: 303, status: 'posted', lines: [] }],
                        meta: { current_page: 1, last_page: 2 },
                    }
                }
                throw new Error('Should not be reached')
            },
        })
        assert.equal(staleAbort.status, 'stale')
        assert.deepEqual(staleAbort.rows, [])
    })
})
