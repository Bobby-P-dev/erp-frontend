import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
    canAccessStockWorkspace,
    canEnterStockWorkspaceRoute,
} from '../src/services/stockInventoryServices.js'
import {
    canReadInterWarehouseTransfers,
    canDispatchInterWarehouseTransfers,
    canReceiveInterWarehouseTransfers,
    canReverseInterWarehouseTransfers,
} from '../src/services/interWarehouseTransferServices.js'
import {
    formatLocationType,
    formatSourceType,
} from '../src/utils/stockQuantity.js'
import {
    IWT_ACTION_KINDS,
    validateDraftForm,
    validateReceiptForm,
    validateReversalForm,
    evaluateLostPatchReconciliation,
    inspectIwtPendingSnapshot,
    inspectIwtConfirmedMarker,
    findUnfinalizedIwtConfirmedEntry,
    isMatchingIwtCrossTabMessage,
    isMatchingIwtStorageEventKey,
    getIwtActionStorageKey,
    getIwtConfirmedMarkerKey,
    rememberIwtProvenConfirmation,
    getIwtProvenConfirmation,
    clearIwtProvenConfirmations,
    saveIwtPendingSnapshot,
    clearIwtPendingSnapshot,
    finalizeConfirmedIwtSnapshot,
    listPendingIwtSnapshotsForTransfer,
    matchIwtResourceConfirmation,
    coordinateIwtActionSubmit,
    reconcileIwtPendingSnapshot,
} from '../src/utils/interWarehouseTransfer.js'

function createMockAuthStore({ accountType = 'employee', permissions = [], roles = [] } = {}) {
    const isSuper = roles.includes('Super Admin')
    return {
        user: { id: 10, account_type: accountType, roles },
        hasStrictPermission(perm) {
            if (accountType !== 'employee') return false
            if (isSuper) return true
            return permissions.includes(perm)
        },
    }
}

function createMemoryStorage() {
    const map = new Map()
    return {
        get length() {
            return map.size
        },
        key(i) {
            return Array.from(map.keys())[i] ?? null
        },
        getItem(k) {
            return map.has(k) ? map.get(k) : null
        },
        setItem(k, v) {
            map.set(k, String(v))
        },
        removeItem(k) {
            map.delete(k)
        },
    }
}

function createMockLocks({ busy = false } = {}) {
    return {
        async request(_name, opts, cb) {
            const fn = typeof opts === 'function' ? opts : cb
            if (busy && opts?.ifAvailable) {
                return await fn(null)
            }
            return await fn({ name: _name })
        },
    }
}

const UUID_1 = '11111111-1111-4111-8111-111111111111'
const UUID_2 = '22222222-2222-4222-8222-222222222222'

describe('Inter-Warehouse Transfer Permissions & Labels', () => {
    it('isolates transfer-only users from stock ledger/master workspace while allowing route entry', () => {
        const transferReader = createMockAuthStore({ permissions: ['inter-warehouse-transfers.read'] })
        assert.equal(canAccessStockWorkspace(transferReader), false)
        assert.equal(canEnterStockWorkspaceRoute(transferReader), true)
        assert.equal(canReadInterWarehouseTransfers(transferReader), true)
        assert.equal(canDispatchInterWarehouseTransfers(transferReader), false)
        assert.equal(canReceiveInterWarehouseTransfers(transferReader), false)
        assert.equal(canReverseInterWarehouseTransfers(transferReader), false)

        const supplier = createMockAuthStore({ accountType: 'supplier', permissions: ['inter-warehouse-transfers.read'] })
        assert.equal(canEnterStockWorkspaceRoute(supplier), false)
        assert.equal(canReadInterWarehouseTransfers(supplier), false)
    })

    it('formats transit location type and inter-warehouse ledger source types', () => {
        assert.equal(formatLocationType('transit'), 'Transit')
        assert.equal(formatSourceType('stock_inter_warehouse_dispatch'), 'Pengiriman Antargudang')
        assert.equal(formatSourceType('stock_inter_warehouse_receipt'), 'Penerimaan Antargudang')
    })
})

describe('Inter-Warehouse Transfer Validation', () => {
    it('enforces different warehouses, eligible active locations, unique items, and fraction rules on draft', () => {
        const srcLocs = [
            { id: 11, type: 'raw_material', is_active: true },
            { id: 12, type: 'transit', is_active: true },
        ]
        const destLocs = [
            { id: 21, type: 'finished_goods', is_active: true },
            { id: 22, type: 'raw_material', is_active: false },
        ]
        const trackedItemsById = new Map([
            [101, { item: { id: 101 }, allows_fraction: true }],
            [102, { item: { id: 102 }, allows_fraction: false }],
        ])

        // Same warehouse rejected
        const sameWh = validateDraftForm({
            source_warehouse_id: 1,
            source_location_id: 11,
            destination_warehouse_id: 1,
            destination_location_id: 21,
            lines: [{ item_id: 101, quantity: '10' }],
        }, { sourceLocations: srcLocs, destinationLocations: destLocs, trackedItemsById })
        assert.equal(sameWh.valid, false)
        assert.ok(sameWh.errors.destination_warehouse_id)

        // Transit source location & inactive dest location & fraction on integer item rejected
        const badLocs = validateDraftForm({
            source_warehouse_id: 1,
            source_location_id: 12,
            destination_warehouse_id: 2,
            destination_location_id: 22,
            lines: [{ item_id: 102, quantity: '1.5' }],
        }, { sourceLocations: srcLocs, destinationLocations: destLocs, trackedItemsById })
        assert.equal(badLocs.valid, false)
        assert.ok(badLocs.errors.source_location_id)
        assert.ok(badLocs.errors.destination_location_id)
        assert.ok(badLocs.lineErrors[0]?.quantity)

        // Valid draft
        const ok = validateDraftForm({
            source_warehouse_id: 1,
            source_location_id: 11,
            destination_warehouse_id: 2,
            destination_location_id: 21,
            note: '  Kirim 10 kg  ',
            lines: [{ item_id: 101, quantity: '10,0000' }],
        }, { sourceLocations: srcLocs, destinationLocations: destLocs, trackedItemsById })
        assert.equal(ok.valid, true)
        assert.deepEqual(ok.normalizedPayload, {
            source_location_id: 11,
            destination_location_id: 21,
            note: 'Kirim 10 kg',
            lines: [{ item_id: 101, quantity: '10.0000' }],
        })
    })

    it('validates partial receipt lines, skips empty rows, enforces remaining_quantity & fraction rules', () => {
        const transferLines = [
            { id: 501, item_id: 101, remaining_quantity: '4.0000' },
            { id: 502, item_id: 102, remaining_quantity: '10.0000' },
        ]
        const allows = new Map([[101, true], [102, false]])

        // Exceeding remaining rejected (5 > 4)
        const tooMuch = validateReceiptForm(transferLines, { 501: '5', 502: '' }, { allowsFractionByItemId: allows })
        assert.equal(tooMuch.valid, false)
        assert.ok(tooMuch.lineErrors[501])

        // Fraction on whole-number item rejected
        const frac = validateReceiptForm(transferLines, { 501: '', 502: '2.5' }, { allowsFractionByItemId: allows })
        assert.equal(frac.valid, false)
        assert.ok(frac.lineErrors[502])

        // Partial receipt skipping second line succeeds
        const partial = validateReceiptForm(transferLines, { 501: '2,5', 502: '' }, { allowsFractionByItemId: allows })
        assert.equal(partial.valid, true)
        assert.deepEqual(partial.lines, [{ transfer_line_id: 501, quantity: '2.5' }])
    })

    it('requires reason and confirm_physical_state === true for reversal', () => {
        assert.equal(validateReversalForm({ reason: '', confirmPhysicalState: false }).valid, false)
        assert.equal(validateReversalForm({ reason: 'Salah gudang', confirmPhysicalState: false }).valid, false)
        assert.equal(validateReversalForm({ reason: 'Salah gudang', confirmPhysicalState: true }).valid, true)
    })
})

describe('Inter-Warehouse Transfer Cross-Tab Web Locks & UUID Recovery', () => {
    it('blocks POST with zero calls when Web Locks unavailable or storage fails read-back', async () => {
        let posts = 0
        const ctx = { kind: IWT_ACTION_KINDS.dispatch, userId: 7, companyId: 1, targetId: 55 }
        const payload = { client_request_id: UUID_1, expected_version: 1, dispatch_reference: null }

        const noLocks = await coordinateIwtActionSubmit({
            context: ctx,
            payload,
            submitFn: async () => { posts++; return {} },
            storage: createMemoryStorage(),
            locks: null,
        })
        assert.equal(noLocks.outcome, 'locks_unavailable')
        assert.equal(posts, 0)

        const brokenStorage = {
            getItem: () => null,
            setItem: () => {},
            removeItem: () => {},
        }
        const badStore = await coordinateIwtActionSubmit({
            context: ctx,
            payload,
            submitFn: async () => { posts++; return {} },
            storage: brokenStorage,
            locks: createMockLocks(),
        })
        assert.equal(badStore.outcome, 'storage_error')
        assert.equal(posts, 0)
    })

    it('blocks duplicate submit across two tabs when Web Lock is held or conflicting pending snapshot exists', async () => {
        const storage = createMemoryStorage()
        const ctx = { kind: IWT_ACTION_KINDS.receive, userId: 7, companyId: 1, targetId: 88 }
        const payload = {
            client_request_id: UUID_1,
            expected_version: 2,
            note: null,
            lines: [{ transfer_line_id: 501, quantity: '6' }],
        }

        let posts = 0
        const locked = await coordinateIwtActionSubmit({
            context: ctx,
            payload,
            submitFn: async () => { posts++; return {} },
            storage,
            locks: createMockLocks({ busy: true }),
        })
        assert.equal(locked.outcome, 'locked_by_other_tab')
        assert.equal(posts, 0)

        // Save pending receive snapshot on transfer 88 -> blocks reverseDispatch on same transfer 88
        saveIwtPendingSnapshot(ctx, payload, { transferId: 88 }, storage)
        assert.equal(listPendingIwtSnapshotsForTransfer({ userId: 7, companyId: 1, transferId: 88 }, storage).length, 1)

        const revCtx = { kind: IWT_ACTION_KINDS.reverseDispatch, userId: 7, companyId: 1, targetId: 88 }
        const blocked = await coordinateIwtActionSubmit({
            context: revCtx,
            payload: { client_request_id: UUID_2, expected_version: 2, reason: 'Koreksi', confirm_physical_state: true },
            transferId: 88,
            submitFn: async () => { posts++; return {} },
            storage,
            locks: createMockLocks(),
        })
        assert.equal(blocked.outcome, 'conflicting_pending_action')
        assert.equal(posts, 0)
    })

    it('preserves snapshot on 503, empty GET, read error, and retry 422, and confirms via GET even when posting IDs are hidden (can_view_ledger=false)', async () => {
        const storage = createMemoryStorage()
        const locks = createMockLocks()
        const ctx = { kind: IWT_ACTION_KINDS.dispatch, userId: 7, companyId: 1, targetId: 99 }
        const payload = { client_request_id: UUID_1, expected_version: 1, dispatch_reference: 'SJ-1' }

        // 1. 503 uncertain outcome -> snapshot preserved
        const uncertain = await coordinateIwtActionSubmit({
            context: ctx,
            payload,
            submitFn: async () => {
                const err = new Error('503')
                err.response = { status: 503, data: { message: 'Service Unavailable' } }
                throw err
            },
            storage,
            locks,
        })
        assert.equal(uncertain.outcome, 'uncertain')
        assert.equal(inspectIwtPendingSnapshot(ctx, storage).status, 'valid')

        // 2. Empty GET reconciliation -> snapshot MUST remain
        const notFound = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: uncertain.snapshot,
            fetchReadOnlyFn: async () => ({ id: 99, company_id: 1, status: 'draft', dispatch_client_request_id: null }),
            storage,
        })
        assert.equal(notFound.status, 'not_found')
        assert.equal(inspectIwtPendingSnapshot(ctx, storage).status, 'valid')

        // 3. Read error during GET -> snapshot MUST remain
        const readErr = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: uncertain.snapshot,
            fetchReadOnlyFn: async () => { throw new Error('Network down') },
            storage,
        })
        assert.equal(readErr.status, 'read_error')
        assert.equal(inspectIwtPendingSnapshot(ctx, storage).status, 'valid')

        // 4. Retry hitting 422 after uncertain -> snapshot MUST remain
        const retry422 = await coordinateIwtActionSubmit({
            context: ctx,
            payload,
            isRetry: true,
            submitFn: async () => {
                const err = new Error('422')
                err.response = { status: 422, data: { message: 'Validasi gagal' } }
                throw err
            },
            storage,
            locks,
        })
        assert.equal(retry422.outcome, 'retry_rejected')
        assert.equal(inspectIwtPendingSnapshot(ctx, storage).status, 'valid')

        // 5. GET reconciliation succeeds even with can_view_ledger=false (dispatch_stock_posting_id: null)
        const confirmed = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: uncertain.snapshot,
            fetchReadOnlyFn: async () => ({
                id: 99,
                company_id: 1,
                transfer_number: 'IWT-2026-000099',
                status: 'in_transit',
                dispatch_client_request_id: UUID_1,
                can_view_ledger: false,
                dispatch_stock_posting_id: null,
            }),
            storage,
            locks,
        })
        assert.equal(confirmed.status, 'confirmed')
        assert.equal(inspectIwtPendingSnapshot(ctx, storage).status, 'empty')
        const marker = inspectIwtConfirmedMarker(ctx, storage)
        assert.equal(marker.status, 'valid')
        assert.ok(marker.data.confirmedByUuid[UUID_1])
    })

    it('matches receipt & reversal confirmations without requiring ledger IDs', () => {
        assert.ok(matchIwtResourceConfirmation(
            IWT_ACTION_KINDS.receive,
            { id: 301, company_id: 1, transfer_id: 99, receipt_number: 'IWR-2026-000001', status: 'posted', client_request_id: UUID_1, can_view_ledger: false, stock_posting_id: null },
            { companyId: 1, transferId: 99, clientRequestId: UUID_1 },
        ))
        assert.ok(matchIwtResourceConfirmation(
            IWT_ACTION_KINDS.reverseReceipt,
            { id: 301, company_id: 1, transfer_id: 99, receipt_number: 'IWR-2026-000001', status: 'reversed', reversal_client_request_id: UUID_2, can_view_ledger: false, stock_reversal_id: null, reversal_stock_posting_id: null },
            { companyId: 1, transferId: 99, receiptId: 301, clientRequestId: UUID_2 },
        ))
        assert.ok(matchIwtResourceConfirmation(
            IWT_ACTION_KINDS.reverseDispatch,
            { id: 99, company_id: 1, transfer_number: 'IWT-2026-000099', status: 'reversed', reversal_client_request_id: UUID_2, can_view_ledger: false, stock_reversal_id: null },
            { companyId: 1, transferId: 99, clientRequestId: UUID_2 },
        ))
    })

    it('P2.1: blocks stale second-tab create submit under Web Lock with 0 POST and returns latestEvidence', async () => {
        const storage = createMemoryStorage()
        const locks = createMockLocks()
        const ctx = { kind: IWT_ACTION_KINDS.createDraft, userId: 7, companyId: 1, targetId: 0 }
        let postCount = 0

        // Tab A saves draft successfully
        const resA = await coordinateIwtActionSubmit({
            context: ctx,
            payload: { client_request_id: UUID_1, source_location_id: 101, destination_location_id: 201, note: null, lines: [{ item_id: 501, quantity: '10' }] },
            loadedConfirmedMarker: null,
            submitFn: async (body) => {
                postCount++
                return { id: 12, company_id: 1, transfer_number: 'IWT-2026-000012', status: 'draft', client_request_id: body.client_request_id }
            },
            storage,
            locks,
        })
        assert.equal(resA.outcome, 'confirmed')
        assert.equal(postCount, 1)

        // Tab B still holds baseline loadedConfirmedMarker: null and attempts submit with UUID_2 -> 0 POST!
        const resB = await coordinateIwtActionSubmit({
            context: ctx,
            payload: { client_request_id: UUID_2, source_location_id: 101, destination_location_id: 201, note: null, lines: [{ item_id: 501, quantity: '10' }] },
            loadedConfirmedMarker: null,
            submitFn: async () => {
                postCount++
                return {}
            },
            storage,
            locks,
        })
        assert.equal(resB.outcome, 'stale_confirmed_elsewhere')
        assert.equal(resB.latestEvidence?.documentId, 12)
        assert.equal(resB.latestEvidence?.documentNumber, 'IWT-2026-000012')
        assert.equal(postCount, 1)
    })

    it('P2.2: evaluates lost PATCH reconciliation canonically for not_applied, applied, and conflict', () => {
        const intendedPayload = {
            source_location_id: 101,
            destination_location_id: 201,
            note: 'Ubah ke 7 kg',
            lines: [{ item_id: 501, quantity: '7' }],
        }

        // 503 before commit -> server still at v1 with 10.0000
        const beforeCommit = evaluateLostPatchReconciliation({
            version: 1,
            status: 'draft',
            source_location_id: 101,
            destination_location_id: 201,
            note: 'Awal',
            lines: [{ item_id: 501, planned_quantity: '10.0000' }],
        }, { expectedVersion: 1, intendedPayload })
        assert.equal(beforeCommit.outcome, 'not_applied')

        // 503 after commit -> server at v2 with canonical matching 7.0000
        const afterCommit = evaluateLostPatchReconciliation({
            version: 2,
            status: 'draft',
            source_location_id: 101,
            destination_location_id: 201,
            note: '  Ubah ke 7 kg  ',
            lines: [{ item_id: 501, planned_quantity: '7.0000' }],
        }, { expectedVersion: 1, intendedPayload })
        assert.equal(afterCommit.outcome, 'applied')

        // Different change by another user -> v2 with 5.0000
        const differentEdit = evaluateLostPatchReconciliation({
            version: 2,
            status: 'draft',
            source_location_id: 101,
            destination_location_id: 201,
            note: 'Edit user lain',
            lines: [{ item_id: 501, planned_quantity: '5.0000' }],
        }, { expectedVersion: 1, intendedPayload })
        assert.equal(differentEdit.outcome, 'conflict')

        // Dispatched by another user -> status no longer draft
        const dispatched = evaluateLostPatchReconciliation({
            version: 2,
            status: 'in_transit',
            source_location_id: 101,
            destination_location_id: 201,
            note: 'Ubah ke 7 kg',
            lines: [{ item_id: 501, planned_quantity: '7.0000' }],
        }, { expectedVersion: 1, intendedPayload })
        assert.equal(dispatched.outcome, 'conflict')
    })

    it('P2.3: blocks confirmed broadcast when removeItem throws or silently fails, protects other snapshots, and completes cleanup without POST once storage recovers', async () => {
        const baseMap = new Map()
        let failMode = 'throw' // 'throw' | 'noop' | 'none'
        const flakyStorage = {
            get length() { return baseMap.size },
            key(i) { return Array.from(baseMap.keys())[i] ?? null },
            getItem(k) { return baseMap.has(k) ? baseMap.get(k) : null },
            setItem(k, v) { baseMap.set(k, String(v)) },
            removeItem(k) {
                if (failMode === 'throw') throw new Error('Quota / I/O error on removeItem')
                if (failMode === 'noop') return // silent no-op!
                baseMap.delete(k)
            },
        }
        const locks = createMockLocks()
        const events = []
        const channelFactory = () => ({
            postMessage: (msg) => events.push(msg),
            close: () => {},
        })

        const ctx = { kind: IWT_ACTION_KINDS.dispatch, userId: 7, companyId: 1, targetId: 77 }
        const otherCtx = { kind: IWT_ACTION_KINDS.dispatch, userId: 7, companyId: 1, targetId: 78 }
        const payload = { client_request_id: UUID_1, expected_version: 1, dispatch_reference: null }

        // Put an unrelated snapshot on transfer 78 to prove it stays untouched
        saveIwtPendingSnapshot(otherCtx, { client_request_id: UUID_2, expected_version: 1, dispatch_reference: null }, { transferId: 78 }, flakyStorage)

        // 1. removeItem throws -> POST succeeds on server, marker written, but NO confirmed broadcast & outcome is cleanup_pending
        let postCalls = 0
        const resThrow = await coordinateIwtActionSubmit({
            context: ctx,
            payload,
            submitFn: async (body) => {
                postCalls++
                return { id: 77, company_id: 1, transfer_number: 'IWT-2026-000077', status: 'in_transit', dispatch_client_request_id: body.client_request_id }
            },
            storage: flakyStorage,
            locks,
            channelFactory,
        })
        assert.equal(postCalls, 1)
        assert.equal(resThrow.outcome, 'cleanup_pending')
        assert.equal(events.filter((e) => e.type === 'confirmed').length, 0, 'Must NOT broadcast confirmed when removeItem throws')
        assert.equal(inspectIwtConfirmedMarker(ctx, flakyStorage).status, 'valid')
        assert.equal(inspectIwtPendingSnapshot(ctx, flakyStorage).status, 'valid')

        // 2. Silent no-op removeItem -> still cleanup_failed, 0 confirmed events, 0 extra POST
        failMode = 'noop'
        const recNoop = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: resThrow.snapshot,
            fetchReadOnlyFn: async () => { throw new Error('Should not even need fetch when marker already proves UUID') },
            storage: flakyStorage,
            locks,
            channelFactory,
        })
        assert.equal(recNoop.status, 'cleanup_failed')
        assert.equal(events.filter((e) => e.type === 'confirmed').length, 0, 'Must NOT broadcast confirmed when removeItem silently fails')

        // Protect snapshot with wrong UUID
        failMode = 'none'
        const wrongUuidClear = clearIwtPendingSnapshot(ctx, { expectedClientRequestId: UUID_2 }, flakyStorage)
        assert.equal(wrongUuidClear.ok, false)
        assert.equal(wrongUuidClear.reason, 'uuid_mismatch')
        assert.equal(inspectIwtPendingSnapshot(ctx, flakyStorage).status, 'valid')

        // 3. Storage recovers -> reconcile completes verified removal with 0 POST and NOW emits confirmed event!
        const recRecovered = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: resThrow.snapshot,
            fetchReadOnlyFn: async () => { throw new Error('Should complete from confirmed marker without POST') },
            storage: flakyStorage,
            locks,
            channelFactory,
        })
        assert.equal(recRecovered.status, 'confirmed')
        assert.equal(postCalls, 1, 'Recovery after storage heals must send 0 extra POST')
        assert.equal(inspectIwtPendingSnapshot(ctx, flakyStorage).status, 'empty')
        assert.equal(events.filter((e) => e.type === 'confirmed').length, 1, 'Exactly one confirmed event emitted after verified removal')

        // Unrelated snapshot on transfer 78 remains intact
        assert.equal(inspectIwtPendingSnapshot(otherCtx, flakyStorage).status, 'valid')

        // Protect corrupt snapshot from being deleted by clearIwtPendingSnapshot
        flakyStorage.setItem('inventory.iwtAction.pending.v1:iwt_dispatch:u7:c1:t79', '{bad-json')
        const corruptClear = clearIwtPendingSnapshot({ kind: IWT_ACTION_KINDS.dispatch, userId: 7, companyId: 1, targetId: 79 }, { expectedClientRequestId: UUID_1 }, flakyStorage)
        assert.equal(corruptClear.ok, false)
        assert.equal(corruptClear.reason, 'corrupt')
    })

    it('P2 (late GET): does not shift latestClientRequestId backward or replay confirmed event when late GET for A resolves after A and B are confirmed', async () => {
        const UUID_C = '33333333-3333-4333-8333-333333333333'
        const storage = createMemoryStorage()
        const locks = createMockLocks()
        const events = []
        const channelFactory = () => ({
            postMessage: (msg) => events.push(msg),
            close: () => {},
        })

        const ctx = { kind: IWT_ACTION_KINDS.createDraft, userId: 7, companyId: 1, targetId: 0 }
        const payloadA = {
            client_request_id: UUID_1,
            source_location_id: 101,
            destination_location_id: 201,
            note: 'Draft A',
            lines: [{ item_id: 501, quantity: '10' }],
        }
        const payloadB = {
            client_request_id: UUID_2,
            source_location_id: 101,
            destination_location_id: 201,
            note: 'Draft B',
            lines: [{ item_id: 501, quantity: '5' }],
        }
        const payloadC = {
            client_request_id: UUID_C,
            source_location_id: 101,
            destination_location_id: 201,
            note: 'Draft C after B',
            lines: [{ item_id: 501, quantity: '3' }],
        }

        const savedA = saveIwtPendingSnapshot(ctx, payloadA, {}, storage)
        assert.equal(savedA.ok, true)

        const draftAResource = {
            id: 101,
            company_id: 1,
            transfer_number: 'IWT-2026-000101',
            status: 'draft',
            client_request_id: UUID_1,
        }

        // Start GET #1 for UUID A and hold it in flight
        let releaseLateGetA
        const heldGetPromise = new Promise((resolve) => {
            releaseLateGetA = resolve
        })
        const lateReconcilePromise = reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: savedA.snapshot,
            fetchReadOnlyFn: async () => await heldGetPromise,
            storage,
            locks,
            channelFactory,
        })

        // Start & finish GET #2 for UUID A -> confirms A
        const recA2 = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: savedA.snapshot,
            fetchReadOnlyFn: async () => [draftAResource],
            storage,
            locks,
            channelFactory,
        })
        assert.equal(recA2.status, 'confirmed')
        assert.equal(inspectIwtPendingSnapshot(ctx, storage).status, 'empty')

        // Create & confirm new draft with UUID B
        let postCalls = 0
        const markerAfterA = inspectIwtConfirmedMarker(ctx, storage).marker
        const submitB = await coordinateIwtActionSubmit({
            context: ctx,
            payload: payloadB,
            loadedConfirmedMarker: markerAfterA,
            submitFn: async (body) => {
                postCalls++
                return {
                    id: 102,
                    company_id: 1,
                    transfer_number: 'IWT-2026-000102',
                    status: 'draft',
                    client_request_id: body.client_request_id,
                }
            },
            storage,
            locks,
            channelFactory,
        })
        assert.equal(submitB.outcome, 'confirmed')
        assert.equal(postCalls, 1)

        // Capture marker seen by a fresh form opened AFTER B was confirmed
        const markerAfterB = inspectIwtConfirmedMarker(ctx, storage)
        assert.equal(markerAfterB.status, 'valid')
        assert.equal(markerAfterB.data.latestClientRequestId, UUID_2)

        // Release held GET #1 for UUID A
        releaseLateGetA([draftAResource])
        const lateResult = await lateReconcilePromise
        assert.equal(lateResult.status, 'confirmed')

        // Assertions: marker keeps both A and B, latestClientRequestId stays B, confirmed events strictly A -> B, 0 extra POST
        const markerAfterLateGet = inspectIwtConfirmedMarker(ctx, storage)
        assert.equal(markerAfterLateGet.status, 'valid')
        assert.ok(markerAfterLateGet.data.confirmedByUuid[UUID_1], 'Proof for A must remain stored')
        assert.ok(markerAfterLateGet.data.confirmedByUuid[UUID_2], 'Proof for B must remain stored')
        assert.equal(markerAfterLateGet.data.latestClientRequestId, UUID_2, 'latestClientRequestId MUST stay B (must not revert to A)')
        assert.equal(markerAfterLateGet.marker, markerAfterB.marker, 'Marker string must not be rewritten by late GET for A')

        const confirmedEvents = events.filter((e) => e.type === 'confirmed').map((e) => e.clientRequestId)
        assert.deepEqual(confirmedEvents, [UUID_1, UUID_2], 'Confirmed event sequence MUST be strictly A -> B (no replay of A)')

        // Form opened after B (holding markerAfterB.marker) must remain usable and NOT be locked to A!
        const submitC = await coordinateIwtActionSubmit({
            context: ctx,
            payload: payloadC,
            loadedConfirmedMarker: markerAfterB.marker,
            submitFn: async (body) => {
                postCalls++
                return {
                    id: 103,
                    company_id: 1,
                    transfer_number: 'IWT-2026-000103',
                    status: 'draft',
                    client_request_id: body.client_request_id,
                }
            },
            storage,
            locks,
            channelFactory,
        })
        assert.equal(submitC.outcome, 'confirmed', 'Fresh form opened after B must remain usable after late GET for A')
        assert.equal(postCalls, 2)
    })

    it('P2 (late GET): protects pending snapshot of another UUID and corrupt snapshot while finishing already-confirmed UUID', async () => {
        const storage = createMemoryStorage()
        const locks = createMockLocks()
        const events = []
        const channelFactory = () => ({
            postMessage: (msg) => events.push(msg),
            close: () => {},
        })
        const ctx = { kind: IWT_ACTION_KINDS.createDraft, userId: 7, companyId: 1, targetId: 0 }

        // Confirm A cleanly first
        saveIwtPendingSnapshot(ctx, {
            client_request_id: UUID_1,
            source_location_id: 101,
            destination_location_id: 201,
            note: null,
            lines: [{ item_id: 501, quantity: '10' }],
        }, {}, storage)
        const finA = await finalizeConfirmedIwtSnapshot(ctx, {
            clientRequestId: UUID_1,
            documentId: 201,
            documentNumber: 'IWT-2026-000201',
            transferId: 201,
            status: 'draft',
        }, { storage, locks, channelFactory })
        assert.equal(finA.ok, true)

        // Now a brand new pending snapshot for UUID B exists
        saveIwtPendingSnapshot(ctx, {
            client_request_id: UUID_2,
            source_location_id: 101,
            destination_location_id: 201,
            note: 'Pending B',
            lines: [{ item_id: 501, quantity: '4' }],
        }, {}, storage)

        // Late finalize for A must NOT delete B's pending snapshot and must NOT replay confirmed(A)
        const lateFinA = await finalizeConfirmedIwtSnapshot(ctx, {
            clientRequestId: UUID_1,
            documentId: 201,
            documentNumber: 'IWT-2026-000201',
            transferId: 201,
            status: 'draft',
        }, { storage, locks, channelFactory })
        assert.equal(lateFinA.ok, true)
        assert.equal(inspectIwtPendingSnapshot(ctx, storage).snapshot?.payload?.client_request_id, UUID_2, 'Pending snapshot for B must remain protected')
        assert.deepEqual(events.filter((e) => e.type === 'confirmed').map((e) => e.clientRequestId), [UUID_1])

        // If snapshot slot contains corrupt JSON, late finalize must fail closed and leave corrupt entry untouched
        const snapKey = 'inventory.iwtAction.pending.v1:iwt_create_draft:u7:c1:t0'
        storage.setItem(snapKey, '{corrupt')
        const corruptFin = await finalizeConfirmedIwtSnapshot(ctx, {
            clientRequestId: UUID_1,
            documentId: 201,
            documentNumber: 'IWT-2026-000201',
            transferId: 201,
            status: 'draft',
        }, { storage, locks, channelFactory })
        assert.equal(corruptFin.ok, false)
        assert.equal(corruptFin.status, 'cleanup_failed')
        assert.equal(storage.getItem(snapKey), '{corrupt')
    })

    it('P3: POST success followed by confirmed-marker write failure returns cleanup_pending with proven evidence and recovers with exact 1 POST total across all 5 actions', async () => {
        const cases = [
            {
                label: 'createDraft',
                context: { kind: IWT_ACTION_KINDS.createDraft, userId: 7, companyId: 1, targetId: 0 },
                transferId: null,
                payload: { client_request_id: UUID_1, source_location_id: 101, destination_location_id: 201, note: null, lines: [{ item_id: 501, quantity: '5' }] },
                response: (body) => ({ id: 81, company_id: 1, transfer_number: 'IWT-2026-000081', status: 'draft', client_request_id: body.client_request_id }),
            },
            {
                label: 'dispatch',
                context: { kind: IWT_ACTION_KINDS.dispatch, userId: 7, companyId: 1, targetId: 88 },
                transferId: 88,
                payload: { client_request_id: UUID_1, expected_version: 1, dispatch_reference: 'SJ-88' },
                response: (body) => ({ id: 88, company_id: 1, transfer_number: 'IWT-2026-000088', status: 'in_transit', dispatch_client_request_id: body.client_request_id }),
            },
            {
                label: 'receive',
                context: { kind: IWT_ACTION_KINDS.receive, userId: 7, companyId: 1, targetId: 88 },
                transferId: 88,
                payload: { client_request_id: UUID_1, expected_version: 2, note: null, lines: [{ transfer_line_id: 880, quantity: '2' }] },
                response: (body) => ({ id: 301, company_id: 1, transfer_id: 88, receipt_number: 'IWR-2026-000301', status: 'posted', client_request_id: body.client_request_id }),
            },
            {
                label: 'reverseReceipt',
                context: { kind: IWT_ACTION_KINDS.reverseReceipt, userId: 7, companyId: 1, targetId: 301 },
                transferId: 88,
                payload: { client_request_id: UUID_1, expected_version: 3, reason: 'Koreksi fisik', confirm_physical_state: true },
                response: (body) => ({ id: 301, company_id: 1, transfer_id: 88, receipt_number: 'IWR-2026-000301', status: 'reversed', reversal_client_request_id: body.client_request_id }),
            },
            {
                label: 'reverseDispatch',
                context: { kind: IWT_ACTION_KINDS.reverseDispatch, userId: 7, companyId: 1, targetId: 88 },
                transferId: 88,
                payload: { client_request_id: UUID_1, expected_version: 4, reason: 'Batal kirim fisik', confirm_physical_state: true },
                response: (body) => ({ id: 88, company_id: 1, transfer_number: 'IWT-2026-000088', status: 'reversed', reversal_client_request_id: body.client_request_id }),
            },
        ]

        for (const c of cases) {
            const baseMap = new Map()
            let failMarkerWrite = true
            const flakyStorage = {
                get length() { return baseMap.size },
                key(i) { return Array.from(baseMap.keys())[i] ?? null },
                getItem(k) { return baseMap.has(k) ? baseMap.get(k) : null },
                setItem(k, v) {
                    if (failMarkerWrite && k.startsWith('inventory.iwtAction.confirmed.v1:')) {
                        throw new Error('QuotaExceededError on marker write')
                    }
                    baseMap.set(k, String(v))
                },
                removeItem(k) { baseMap.delete(k) },
            }
            const locks = createMockLocks()
            const events = []
            const channelFactory = () => ({
                postMessage: (msg) => events.push(msg),
                close: () => {},
            })

            let postCalls = 0
            const submitRes = await coordinateIwtActionSubmit({
                context: c.context,
                payload: c.payload,
                transferId: c.transferId,
                submitFn: async (body) => {
                    postCalls++
                    return c.response(body)
                },
                storage: flakyStorage,
                locks,
                channelFactory,
            })

            assert.equal(postCalls, 1, `${c.label}: initial POST count must be 1`)
            assert.equal(submitRes.outcome, 'cleanup_pending', `${c.label}: must return cleanup_pending when marker write fails`)
            assert.equal(submitRes.evidence?.clientRequestId, UUID_1, `${c.label}: must return proven evidence`)
            assert.equal(events.filter((e) => e.type === 'confirmed').length, 0, `${c.label}: must not broadcast confirmed before verified cleanup`)

            failMarkerWrite = false
            const finRes = await finalizeConfirmedIwtSnapshot(c.context, submitRes.evidence, {
                storage: flakyStorage,
                locks,
                channelFactory,
            })
            assert.equal(finRes.ok, true, `${c.label}: cleanup must succeed after storage heals`)
            assert.equal(postCalls, 1, `${c.label}: total POST must stay exactly 1 after storage heals`)
            assert.equal(inspectIwtPendingSnapshot(c.context, flakyStorage).status, 'empty', `${c.label}: snapshot must be cleared`)
            assert.equal(inspectIwtConfirmedMarker(c.context, flakyStorage).data?.latestClientRequestId, UUID_1, `${c.label}: confirmed marker must record UUID`)
            assert.deepEqual(events.filter((e) => e.type === 'confirmed').map((e) => e.clientRequestId), [UUID_1], `${c.label}: exactly 1 confirmed broadcast`)
        }
    })

    it('P3 (read-back throw after removeItem): emits exactly 1 confirmed event once storage recovers, and stays idempotent on subsequent reconciliations', async () => {
        const baseMap = new Map()
        let throwOnVerifyGet = false
        const snapKey = 'inventory.iwtAction.pending.v1:iwt_dispatch:u7:c1:t91'
        const flakyStorage = {
            get length() { return baseMap.size },
            key(i) { return Array.from(baseMap.keys())[i] ?? null },
            getItem(k) {
                if (throwOnVerifyGet && k === snapKey) {
                    throwOnVerifyGet = false
                    throw new Error('Transient read-back I/O error after removeItem')
                }
                return baseMap.has(k) ? baseMap.get(k) : null
            },
            setItem(k, v) { baseMap.set(k, String(v)) },
            removeItem(k) {
                baseMap.delete(k)
                if (k === snapKey) {
                    // Snapshot IS physically removed, then the immediate verify getItem throws!
                    throwOnVerifyGet = true
                }
            },
        }
        const locks = createMockLocks()
        const events = []
        const channelFactory = () => ({
            postMessage: (msg) => events.push(msg),
            close: () => {},
        })

        const ctx = { kind: IWT_ACTION_KINDS.dispatch, userId: 7, companyId: 1, targetId: 91 }
        let postCalls = 0
        const submitRes = await coordinateIwtActionSubmit({
            context: ctx,
            payload: { client_request_id: UUID_1, expected_version: 1, dispatch_reference: 'SJ-91' },
            transferId: 91,
            submitFn: async (body) => {
                postCalls++
                return {
                    id: 91,
                    company_id: 1,
                    transfer_number: 'IWT-2026-000091',
                    status: 'in_transit',
                    dispatch_client_request_id: body.client_request_id,
                }
            },
            storage: flakyStorage,
            locks,
            channelFactory,
        })

        assert.equal(postCalls, 1)
        assert.equal(submitRes.outcome, 'cleanup_pending')
        assert.equal(events.filter((e) => e.type === 'confirmed').length, 0, 'Must emit 0 confirmed events when read-back verification throws')
        assert.equal(baseMap.has(snapKey), false, 'Snapshot was physically removed before read-back threw')

        // Storage recovers -> reconciliation finishes verification and MUST emit confirmed ONCE (0 extra POST)
        const rec1 = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: submitRes.snapshot,
            fetchReadOnlyFn: async () => { throw new Error('Should not need GET when marker already holds UUID') },
            storage: flakyStorage,
            locks,
            channelFactory,
        })
        assert.equal(rec1.status, 'confirmed')
        assert.equal(postCalls, 1, 'Recovery must send 0 extra POST')
        assert.deepEqual(
            events.filter((e) => e.type === 'confirmed').map((e) => e.clientRequestId),
            [UUID_1],
            'Exactly 1 confirmed event MUST be emitted once empty read-back is verified after recovery'
        )

        // Subsequent reconciliation MUST be strictly idempotent (still exactly 1 confirmed event total)
        const rec2 = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: submitRes.snapshot,
            fetchReadOnlyFn: async () => { throw new Error('Should stay idempotent without GET') },
            storage: flakyStorage,
            locks,
            channelFactory,
        })
        assert.equal(rec2.status, 'confirmed')
        assert.deepEqual(
            events.filter((e) => e.type === 'confirmed').map((e) => e.clientRequestId),
            [UUID_1],
            'Subsequent reconciliation MUST NOT replay confirmed event'
        )

        // Legacy marker without cleanupVerified property stays backward-compatible (0 replay when snapshot empty)
        const legacyCtx = { kind: IWT_ACTION_KINDS.createDraft, userId: 7, companyId: 1, targetId: 0 }
        const legacyKey = getIwtConfirmedMarkerKey(legacyCtx)
        const legacyStorage = createMemoryStorage()
        legacyStorage.setItem(legacyKey, JSON.stringify({
            version: 1,
            latestClientRequestId: UUID_1,
            confirmedByUuid: {
                [UUID_1]: { documentId: 55, documentNumber: 'IWT-2026-000055', status: 'draft', confirmedAt: '2026-12-02T00:00:00.000Z' },
            },
        }))
        const legacyEvents = []
        const legacyFin = await finalizeConfirmedIwtSnapshot(legacyCtx, {
            clientRequestId: UUID_1,
            documentId: 55,
            documentNumber: 'IWT-2026-000055',
            status: 'draft',
            transferId: 55,
        }, {
            storage: legacyStorage,
            locks,
            channelFactory: () => ({ postMessage: (m) => legacyEvents.push(m), close: () => {} }),
        })
        assert.equal(legacyFin.ok, true)
        assert.equal(legacyFin.alreadyFinalized, true)
        assert.equal(legacyEvents.length, 0, 'Legacy marker without cleanupVerified must stay idempotent with 0 replay')
    })

    it('P2 (cross-user isolation): matches BroadcastChannel messages and storage keys strictly by (kind, userId, companyId, targetId)', () => {
        const ctxUserA = { kind: IWT_ACTION_KINDS.createDraft, userId: 1, companyId: 1, targetId: 0 }
        const ctxUserB = { kind: IWT_ACTION_KINDS.createDraft, userId: 2, companyId: 1, targetId: 0 }
        const msgFromA = {
            type: 'confirmed',
            kind: IWT_ACTION_KINDS.createDraft,
            userId: 1,
            companyId: 1,
            targetId: 0,
            documentId: 10,
            documentNumber: 'IWT-2026-000010',
        }

        assert.equal(isMatchingIwtCrossTabMessage(ctxUserA, msgFromA), true)
        assert.equal(isMatchingIwtCrossTabMessage(ctxUserB, msgFromA), false, 'Different userId in same company MUST NOT match')
        assert.equal(isMatchingIwtCrossTabMessage({ ...ctxUserA, companyId: 2 }, msgFromA), false, 'Different companyId MUST NOT match')
        assert.equal(isMatchingIwtCrossTabMessage({ ...ctxUserA, kind: IWT_ACTION_KINDS.dispatch, targetId: 10 }, msgFromA), false, 'Different kind/targetId MUST NOT match')

        const snapKeyA = getIwtActionStorageKey(ctxUserA)
        const markerKeyA = getIwtConfirmedMarkerKey(ctxUserA)
        assert.equal(isMatchingIwtStorageEventKey(ctxUserA, snapKeyA), true)
        assert.equal(isMatchingIwtStorageEventKey(ctxUserA, markerKeyA), true)
        assert.equal(isMatchingIwtStorageEventKey(ctxUserB, snapKeyA), false, 'User B MUST ignore User A snapshot key')
        assert.equal(isMatchingIwtStorageEventKey(ctxUserB, markerKeyA), false, 'User B MUST ignore User A marker key')
    })

    it('P3 (session proven evidence survives close/reopen + GET 503): blocks 2nd POST and completes from proven evidence once storage heals across all 5 actions', async () => {
        const provenStore = new Map()
        const ctx = { kind: IWT_ACTION_KINDS.createDraft, userId: 7, companyId: 1, targetId: 0 }
        const baseMap = new Map()
        let failMarkerWrite = true
        const flakyStorage = {
            get length() { return baseMap.size },
            key(i) { return Array.from(baseMap.keys())[i] ?? null },
            getItem(k) { return baseMap.has(k) ? baseMap.get(k) : null },
            setItem(k, v) {
                if (failMarkerWrite && k.startsWith('inventory.iwtAction.confirmed.v1:')) {
                    throw new Error('QuotaExceededError on marker write')
                }
                baseMap.set(k, String(v))
            },
            removeItem(k) { baseMap.delete(k) },
        }
        const locks = createMockLocks()
        const events = []
        const channelFactory = () => ({ postMessage: (m) => events.push(m), close: () => {} })

        let postCalls = 0
        const payload = {
            client_request_id: UUID_1,
            source_location_id: 101,
            destination_location_id: 201,
            note: 'Draft close/reopen',
            lines: [{ item_id: 501, quantity: '8' }],
        }
        const res1 = await coordinateIwtActionSubmit({
            context: ctx,
            payload,
            submitFn: async (body) => {
                postCalls++
                return { id: 401, company_id: 1, transfer_number: 'IWT-2026-000401', status: 'draft', client_request_id: body.client_request_id }
            },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore,
        })
        assert.equal(postCalls, 1)
        assert.equal(res1.outcome, 'cleanup_pending')
        assert.ok(getIwtProvenConfirmation(ctx, UUID_1, provenStore), 'Proven confirmation must be stored in page-session cache')

        // Simulate modal close & reopen while storage STILL fails and GET throws 503:
        // Neither reconcile nor direct retry submit may send a 2nd POST!
        const recWhileBroken = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: res1.snapshot,
            fetchReadOnlyFn: async () => { throw { response: { status: 503, data: { message: 'GET 503' } } } },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore,
        })
        assert.equal(recWhileBroken.status, 'marker_error')
        assert.equal(recWhileBroken.evidence?.clientRequestId, UUID_1)

        const retryWhileBroken = await coordinateIwtActionSubmit({
            context: ctx,
            payload,
            isRetry: true,
            submitFn: async () => {
                postCalls++
                throw new Error('MUST NOT send 2nd POST when proven confirmation exists')
            },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore,
        })
        assert.equal(retryWhileBroken.outcome, 'cleanup_pending')
        assert.equal(postCalls, 1, 'Direct retry submit MUST send 0 extra POST')

        // Heal storage while GET STILL returns 503 -> recovery completes cleanly with proven transfer data & exact 1 POST!
        failMarkerWrite = false
        const recAfterHeal = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: res1.snapshot,
            fetchReadOnlyFn: async () => { throw { response: { status: 503, data: { message: 'GET 503' } } } },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore,
        })
        assert.equal(recAfterHeal.status, 'confirmed')
        assert.equal(recAfterHeal.data?.id, 401)
        assert.equal(recAfterHeal.data?.transfer_number, 'IWT-2026-000401')
        assert.equal(postCalls, 1, 'Total POST MUST remain exact 1')
        assert.equal(getIwtProvenConfirmation(ctx, UUID_1, provenStore), null, 'Proven cache must be cleared after verified cleanup')
        assert.deepEqual(events.filter((e) => e.type === 'confirmed').map((e) => e.clientRequestId), [UUID_1])
    })

    it('P3 (verify getItem throw after final cleanupVerified:true marker write): emits 0 -> 1 -> 1 confirmed events with exact 1 POST total', async () => {
        const baseMap = new Map()
        const ctx = { kind: IWT_ACTION_KINDS.createDraft, userId: 7, companyId: 1, targetId: 0 }
        const snapKey = getIwtActionStorageKey(ctx)
        const markerKey = getIwtConfirmedMarkerKey(ctx)
        let throwOnFinalMarkerReadBack = false
        let finalMarkerWrittenBeforeThrow = false

        const flakyStorage = {
            get length() { return baseMap.size },
            key(i) { return Array.from(baseMap.keys())[i] ?? null },
            getItem(k) {
                if (throwOnFinalMarkerReadBack && k === markerKey) {
                    throwOnFinalMarkerReadBack = false
                    throw new Error('Transient read-back I/O error verifying final marker write')
                }
                return baseMap.has(k) ? baseMap.get(k) : null
            },
            setItem(k, v) {
                const str = String(v)
                baseMap.set(k, str)
                if (k === markerKey) {
                    try {
                        const parsed = JSON.parse(str)
                        if (parsed?.confirmedByUuid?.[UUID_1]?.cleanupVerified === true && !finalMarkerWrittenBeforeThrow) {
                            finalMarkerWrittenBeforeThrow = true
                            throwOnFinalMarkerReadBack = true
                        }
                    } catch {
                        // ignore
                    }
                }
            },
            removeItem(k) { baseMap.delete(k) },
        }
        const locks = createMockLocks()
        const provenStore = new Map()
        const events = []
        const channelFactory = () => ({
            postMessage: (msg) => events.push(msg),
            close: () => {},
        })

        let postCalls = 0
        const submitRes = await coordinateIwtActionSubmit({
            context: ctx,
            payload: {
                client_request_id: UUID_1,
                source_location_id: 101,
                destination_location_id: 201,
                note: 'P3 final marker read-back throw',
                lines: [{ item_id: 501, quantity: '6' }],
            },
            submitFn: async (body) => {
                postCalls++
                return {
                    id: 501,
                    company_id: 1,
                    transfer_number: 'IWT-2026-000501',
                    status: 'draft',
                    client_request_id: body.client_request_id,
                }
            },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore,
        })

        // Verify final cleanupVerified:true marker actually persisted BEFORE verification getItem threw
        assert.equal(postCalls, 1)
        assert.equal(finalMarkerWrittenBeforeThrow, true, 'Final cleanupVerified:true marker MUST have been saved before verify getItem threw')
        assert.equal(baseMap.has(snapKey), false, 'Snapshot MUST already be deleted')
        const rawMarkerAfterThrow = JSON.parse(baseMap.get(markerKey))
        assert.equal(rawMarkerAfterThrow.confirmedByUuid[UUID_1].cleanupVerified, true, 'Stored marker already holds cleanupVerified: true')
        assert.equal(submitRes.outcome, 'cleanup_pending')
        assert.equal(events.filter((e) => e.type === 'confirmed').length, 0, 'Event count MUST be 0 when final marker verify read-back throws')

        // Storage recovers -> 1st reconciliation MUST emit exactly 1 confirmed event with 0 extra POST
        const rec1 = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: submitRes.snapshot,
            fetchReadOnlyFn: async () => { throw new Error('Must recover from marker without GET') },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore,
        })
        assert.equal(rec1.status, 'confirmed')
        assert.equal(postCalls, 1, 'Total POST MUST remain exact 1')
        assert.deepEqual(
            events.filter((e) => e.type === 'confirmed').map((e) => e.clientRequestId),
            [UUID_1],
            'Event count MUST transition 0 -> 1 after storage recovers'
        )

        // 2nd reconciliation MUST stay strictly idempotent (still total 1 event: 0 -> 1 -> 1)
        const rec2 = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: submitRes.snapshot,
            fetchReadOnlyFn: async () => { throw new Error('Must remain idempotent without GET') },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore,
        })
        assert.equal(rec2.status, 'confirmed')
        assert.equal(postCalls, 1)
        assert.deepEqual(
            events.filter((e) => e.type === 'confirmed').map((e) => e.clientRequestId),
            [UUID_1],
            'Event count MUST stay 1 on subsequent reconciliation (0 -> 1 -> 1)'
        )
    })

    it('P2 (unfinalized marker with empty snapshot after reload): blocks new draft UUID under Web Lock, recovers original draft even on GET 503, then allows intentional new draft', async () => {
        const baseMap = new Map()
        const ctx = { kind: IWT_ACTION_KINDS.createDraft, userId: 7, companyId: 1, targetId: 0 }
        const snapKey = getIwtActionStorageKey(ctx)
        let armedThrowAfterRemove = true
        let throwOnVerifyGet = false
        const flakyStorage = {
            get length() { return baseMap.size },
            key(i) { return Array.from(baseMap.keys())[i] ?? null },
            getItem(k) {
                if (throwOnVerifyGet && k === snapKey) {
                    throwOnVerifyGet = false
                    throw new Error('Verify getItem threw once after removeItem')
                }
                return baseMap.has(k) ? baseMap.get(k) : null
            },
            setItem(k, v) { baseMap.set(k, String(v)) },
            removeItem(k) {
                baseMap.delete(k)
                if (armedThrowAfterRemove && k === snapKey) {
                    armedThrowAfterRemove = false
                    throwOnVerifyGet = true
                }
            },
        }
        const locks = createMockLocks()
        const events = []
        const channelFactory = () => ({ postMessage: (m) => events.push(m), close: () => {} })

        let postCalls = 0
        const firstSubmit = await coordinateIwtActionSubmit({
            context: ctx,
            payload: { client_request_id: UUID_1, source_location_id: 101, destination_location_id: 201, note: 'Draft asli', lines: [{ item_id: 501, quantity: '10' }] },
            submitFn: async (body) => {
                postCalls++
                return { id: 601, company_id: 1, transfer_number: 'IWT-2026-000601', status: 'draft', client_request_id: body.client_request_id }
            },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore: new Map(),
        })
        assert.equal(postCalls, 1)
        assert.equal(firstSubmit.outcome, 'cleanup_pending')
        assert.equal(baseMap.has(snapKey), false, 'Snapshot is physically empty')
        assert.ok(findUnfinalizedIwtConfirmedEntry(ctx, flakyStorage), 'Unfinalized confirmed marker MUST be detected even when snapshot is empty')

        // Simulate full page reload (fresh empty provenStore) and user attempting to submit new draft with UUID_2:
        // Must be blocked with 0 extra POST!
        const reloadedProvenStore = new Map()
        const loadedMarkerAfterReload = inspectIwtConfirmedMarker(ctx, flakyStorage).marker
        const duplicateAttempt = await coordinateIwtActionSubmit({
            context: ctx,
            payload: { client_request_id: UUID_2, source_location_id: 101, destination_location_id: 201, note: 'Draft duplikat', lines: [{ item_id: 501, quantity: '10' }] },
            loadedConfirmedMarker: loadedMarkerAfterReload,
            submitFn: async () => {
                postCalls++
                throw new Error('MUST NOT send 2nd POST while unfinalized confirmed marker exists')
            },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore: reloadedProvenStore,
        })
        assert.equal(duplicateAttempt.outcome, 'cleanup_pending')
        assert.equal(duplicateAttempt.evidence?.clientRequestId, UUID_1)
        assert.equal(duplicateAttempt.evidence?.documentId, 601)
        assert.equal(postCalls, 1, 'Duplicate attempt after reload MUST send 0 extra POST')

        // Recover with snapshot: null and GET forced to 503 -> completes from marker, returns original ID 601, emits confirmed once!
        const recovered = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: null,
            fetchReadOnlyFn: async () => { throw { response: { status: 503, data: { message: 'GET 503' } } } },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore: reloadedProvenStore,
        })
        assert.equal(recovered.status, 'confirmed')
        assert.equal(recovered.evidence?.documentId, 601)
        assert.equal(findUnfinalizedIwtConfirmedEntry(ctx, flakyStorage), null, 'Marker must now be fully finalized')
        assert.equal(postCalls, 1)
        assert.deepEqual(events.filter((e) => e.type === 'confirmed').map((e) => e.clientRequestId), [UUID_1])

        // After recovery completes, an intentional brand-new draft with UUID_2 succeeds cleanly!
        const markerAfterRecovery = inspectIwtConfirmedMarker(ctx, flakyStorage).marker
        const intentionalNew = await coordinateIwtActionSubmit({
            context: ctx,
            payload: { client_request_id: UUID_2, source_location_id: 101, destination_location_id: 201, note: 'Draft baru disengaja', lines: [{ item_id: 501, quantity: '4' }] },
            loadedConfirmedMarker: markerAfterRecovery,
            submitFn: async (body) => {
                postCalls++
                return { id: 602, company_id: 1, transfer_number: 'IWT-2026-000602', status: 'draft', client_request_id: body.client_request_id }
            },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore: reloadedProvenStore,
        })
        assert.equal(intentionalNew.outcome, 'confirmed')
        assert.equal(intentionalNew.data?.id, 602)
        assert.equal(postCalls, 2)
        assert.deepEqual(events.filter((e) => e.type === 'confirmed').map((e) => e.clientRequestId), [UUID_1, UUID_2])
    })

    it('P3 (setItem fail on post-broadcast confirmedEventSent:true): preserves marker false until recovery, completes marker without re-broadcasting (1 -> 1 -> 1), and keeps exact 1 POST', async () => {
        const baseMap = new Map()
        const ctx = { kind: IWT_ACTION_KINDS.receive, userId: 7, companyId: 1, targetId: 701 }
        const snapKey = getIwtActionStorageKey(ctx)
        const markerKey = getIwtConfirmedMarkerKey(ctx)
        let failConfirmedEventSentWrite = true

        const flakyStorage = {
            get length() { return baseMap.size },
            key(i) { return Array.from(baseMap.keys())[i] ?? null },
            getItem(k) { return baseMap.has(k) ? baseMap.get(k) : null },
            setItem(k, v) {
                const str = String(v)
                if (failConfirmedEventSentWrite && k === markerKey) {
                    const parsed = JSON.parse(str)
                    if (parsed?.confirmedByUuid?.[UUID_1]?.confirmedEventSent === true) {
                        throw new Error('QuotaExceededError on post-broadcast confirmedEventSent:true marker write')
                    }
                }
                baseMap.set(k, str)
            },
            removeItem(k) { baseMap.delete(k) },
        }
        const locks = createMockLocks()
        const provenStore = new Map()
        const events = []
        const channelFactory = () => ({
            postMessage: (msg) => events.push(msg),
            close: () => {},
        })

        let postCalls = 0
        const submitRes = await coordinateIwtActionSubmit({
            context: ctx,
            payload: {
                client_request_id: UUID_1,
                expected_version: 2,
                note: 'Partial 6 kg',
                lines: [{ transfer_line_id: 7010, quantity: '6' }],
            },
            transferId: 701,
            submitFn: async (body) => {
                postCalls++
                return {
                    id: 901,
                    company_id: 1,
                    transfer_id: 701,
                    receipt_number: 'IWR-2026-000901',
                    status: 'posted',
                    client_request_id: body.client_request_id,
                }
            },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore,
        })

        // Snapshot deleted, broadcast succeeded ONCE, stored marker still has confirmedEventSent: false
        assert.equal(postCalls, 1)
        assert.equal(baseMap.has(snapKey), false, 'Pending snapshot MUST already be deleted')
        const markerAfterFail = JSON.parse(baseMap.get(markerKey))
        assert.equal(markerAfterFail.confirmedByUuid[UUID_1].cleanupVerified, true)
        assert.equal(markerAfterFail.confirmedByUuid[UUID_1].confirmedEventSent, false, 'Stored marker MUST still have confirmedEventSent: false')
        assert.equal(events.filter((e) => e.type === 'confirmed').length, 1, 'Initial broadcast count MUST be 1')
        assert.equal(submitRes.outcome, 'cleanup_pending', 'Outcome MUST stay cleanup_pending until post-broadcast marker write is verified')
        assert.equal(getIwtProvenConfirmation(ctx, UUID_1, provenStore)?.broadcastSent, true, 'Session cache MUST retain broadcastSent: true until marker verified')

        // Step 3: Heal storage -> reconcile in SAME page session -> finishes marker write WITHOUT re-broadcasting (events: 1 -> 1 -> 1)
        failConfirmedEventSentWrite = false
        const rec1 = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: submitRes.snapshot,
            fetchReadOnlyFn: async () => { throw new Error('Must recover from marker without GET or POST') },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore,
        })
        assert.equal(rec1.status, 'confirmed')
        assert.equal(postCalls, 1)
        const markerAfterHeal = JSON.parse(baseMap.get(markerKey))
        assert.equal(markerAfterHeal.confirmedByUuid[UUID_1].confirmedEventSent, true, 'Stored marker MUST now be confirmedEventSent: true')
        assert.equal(getIwtProvenConfirmation(ctx, UUID_1, provenStore), null, 'Proven cache cleared ONLY after marker verified')
        assert.deepEqual(
            events.filter((e) => e.type === 'confirmed').map((e) => e.clientRequestId),
            [UUID_1],
            'Events after recovery MUST remain 1 (no replay)'
        )

        // Subsequent reconciliation -> still 1 event total (1 -> 1 -> 1)
        const rec2 = await reconcileIwtPendingSnapshot({
            context: ctx,
            snapshot: submitRes.snapshot,
            fetchReadOnlyFn: async () => { throw new Error('Must stay idempotent') },
            storage: flakyStorage,
            locks,
            channelFactory,
            provenStore,
        })
        assert.equal(rec2.status, 'confirmed')
        assert.equal(postCalls, 1)
        assert.deepEqual(
            events.filter((e) => e.type === 'confirmed').map((e) => e.clientRequestId),
            [UUID_1],
            'Events must remain 1 -> 1 -> 1 across initial broadcast, recovery, and subsequent reconcile'
        )
    })

    it('P3 (BroadcastChannel fallback & reload between broadcast and marker write): handles failed broadcast via storage fallback and recovers safely across reload with 0 extra POST', async () => {
        // Case A: BroadcastChannel throws while localStorage succeeds -> storage fallback completes confirmed finalization
        const storageA = createMemoryStorage()
        const locks = createMockLocks()
        const ctxA = { kind: IWT_ACTION_KINDS.dispatch, userId: 7, companyId: 1, targetId: 702 }
        saveIwtPendingSnapshot(ctxA, { client_request_id: UUID_1, expected_version: 1, dispatch_reference: null }, { transferId: 702 }, storageA)
        const finFallback = await finalizeConfirmedIwtSnapshot(ctxA, {
            clientRequestId: UUID_1,
            documentId: 702,
            documentNumber: 'IWT-2026-000702',
            transferId: 702,
            status: 'in_transit',
        }, {
            storage: storageA,
            locks,
            channelFactory: () => { throw new Error('BroadcastChannel unavailable') },
            provenStore: new Map(),
        })
        assert.equal(finFallback.ok, true)
        assert.equal(finFallback.status, 'confirmed')
        assert.equal(JSON.parse(finFallback.marker).confirmedByUuid[UUID_1].confirmedEventSent, true)

        // Case B: BroadcastChannel throws AND post-broadcast setItem fails -> broadcastSent stays false until storage & channel heal (0 -> 1 -> 1)
        const baseMapB = new Map()
        const ctxB = { kind: IWT_ACTION_KINDS.receive, userId: 7, companyId: 1, targetId: 703 }
        const markerKeyB = getIwtConfirmedMarkerKey(ctxB)
        let failFinalB = true
        const storageB = {
            get length() { return baseMapB.size },
            key(i) { return Array.from(baseMapB.keys())[i] ?? null },
            getItem(k) { return baseMapB.has(k) ? baseMapB.get(k) : null },
            setItem(k, v) {
                const str = String(v)
                if (failFinalB && k === markerKeyB && JSON.parse(str)?.confirmedByUuid?.[UUID_1]?.confirmedEventSent === true) {
                    throw new Error('QuotaExceededError on final write')
                }
                baseMapB.set(k, str)
            },
            removeItem(k) { baseMapB.delete(k) },
        }
        const provenB = new Map()
        saveIwtPendingSnapshot(ctxB, { client_request_id: UUID_1, expected_version: 2, note: null, lines: [{ transfer_line_id: 1, quantity: '2' }] }, { transferId: 703 }, storageB)
        const finFailBoth = await finalizeConfirmedIwtSnapshot(ctxB, {
            clientRequestId: UUID_1,
            documentId: 902,
            documentNumber: 'IWR-2026-000902',
            transferId: 703,
            status: 'posted',
        }, {
            storage: storageB,
            locks,
            channelFactory: () => { throw new Error('BroadcastChannel unavailable') },
            provenStore: provenB,
        })
        assert.equal(finFailBoth.ok, false)
        assert.equal(finFailBoth.status, 'marker_error')
        assert.equal(getIwtProvenConfirmation(ctxB, UUID_1, provenB)?.broadcastSent, false, 'broadcastSent MUST remain false when BroadcastChannel failed')

        failFinalB = false
        const eventsB = []
        const recB = await reconcileIwtPendingSnapshot({
            context: ctxB,
            snapshot: null,
            fetchReadOnlyFn: async () => [],
            storage: storageB,
            locks,
            channelFactory: () => ({ postMessage: (m) => eventsB.push(m), close: () => {} }),
            provenStore: provenB,
        })
        assert.equal(recB.status, 'confirmed')
        assert.deepEqual(eventsB.map((e) => e.clientRequestId), [UUID_1], 'Recovery retries broadcast once when prior BroadcastChannel failed')

        // Case C: Page reload (fresh provenStore) between initial broadcast (1) and failed final marker write (confirmedEventSent: false):
        // Reload wipes in-memory broadcastSent; recovery after reload completes confirmedEventSent: true with 0 POST and 1 post-reload broadcast
        const baseMapC = new Map()
        const ctxC = { kind: IWT_ACTION_KINDS.receive, userId: 7, companyId: 1, targetId: 704 }
        const markerKeyC = getIwtConfirmedMarkerKey(ctxC)
        let failFinalC = true
        const storageC = {
            get length() { return baseMapC.size },
            key(i) { return Array.from(baseMapC.keys())[i] ?? null },
            getItem(k) { return baseMapC.has(k) ? baseMapC.get(k) : null },
            setItem(k, v) {
                const str = String(v)
                if (failFinalC && k === markerKeyC && JSON.parse(str)?.confirmedByUuid?.[UUID_1]?.confirmedEventSent === true) {
                    throw new Error('QuotaExceededError on final write')
                }
                baseMapC.set(k, str)
            },
            removeItem(k) { baseMapC.delete(k) },
        }
        let postCallsC = 0
        const preReloadEvents = []
        const resC = await coordinateIwtActionSubmit({
            context: ctxC,
            payload: { client_request_id: UUID_1, expected_version: 2, note: null, lines: [{ transfer_line_id: 2, quantity: '3' }] },
            transferId: 704,
            submitFn: async (body) => {
                postCallsC++
                return { id: 903, company_id: 1, transfer_id: 704, receipt_number: 'IWR-2026-000903', status: 'posted', client_request_id: body.client_request_id }
            },
            storage: storageC,
            locks,
            channelFactory: () => ({ postMessage: (m) => preReloadEvents.push(m), close: () => {} }),
            provenStore: new Map(),
        })
        assert.equal(resC.outcome, 'cleanup_pending')
        assert.equal(preReloadEvents.filter((e) => e.type === 'confirmed').length, 1)
        assert.equal(postCallsC, 1)

        // Simulate full page reload (fresh empty provenStore) and storage recovery
        failFinalC = false
        const postReloadEvents = []
        const postReloadProven = new Map()
        const recAfterReload = await reconcileIwtPendingSnapshot({
            context: ctxC,
            snapshot: null,
            fetchReadOnlyFn: async () => { throw new Error('Must recover from marker without POST or GET') },
            storage: storageC,
            locks,
            channelFactory: () => ({ postMessage: (m) => postReloadEvents.push(m), close: () => {} }),
            provenStore: postReloadProven,
        })
        assert.equal(recAfterReload.status, 'confirmed')
        assert.equal(postCallsC, 1, 'Post-reload recovery MUST send 0 extra POST')
        assert.equal(postReloadEvents.length, 1, 'After reload clears in-memory cache, unfinalized confirmedEventSent:false broadcasts once in the new session before marking true')
        assert.equal(JSON.parse(baseMapC.get(markerKeyC)).confirmedByUuid[UUID_1].confirmedEventSent, true)

        // Subsequent reconcile sees nothing unfinalized ('empty') and finalizeConfirmedIwtSnapshot stays idempotent (0 additional events)
        const recAfterReload2 = await reconcileIwtPendingSnapshot({
            context: ctxC,
            snapshot: null,
            fetchReadOnlyFn: async () => [],
            storage: storageC,
            locks,
            channelFactory: () => ({ postMessage: (m) => postReloadEvents.push(m), close: () => {} }),
            provenStore: postReloadProven,
        })
        assert.equal(recAfterReload2.status, 'empty')
        const finAfterReload2 = await finalizeConfirmedIwtSnapshot(ctxC, resC.evidence, {
            storage: storageC,
            locks,
            channelFactory: () => ({ postMessage: (m) => postReloadEvents.push(m), close: () => {} }),
            provenStore: postReloadProven,
        })
        assert.equal(finAfterReload2.ok, true)
        assert.equal(finAfterReload2.alreadyFinalized, true)
        assert.equal(postReloadEvents.filter((e) => e.type === 'confirmed').length, 1)
    })
})
