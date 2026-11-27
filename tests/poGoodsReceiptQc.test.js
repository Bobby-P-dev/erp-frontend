import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
    PO_GR_PERMISSIONS,
    canReadPoGoodsReceipt,
    canReadQcQueue,
    canStageQc,
    canInspectQc,
    canVerifyQcRequirement,
    canReverseQcTransfer,
    canReverseQcResult,
    listGoodsReceiptQcQueue,
    setGoodsReceiptDetailQcRequirement,
    fetchPoGoodsReceiptDetailItem,
    createGoodsReceiptQcTransfer,
    reverseGoodsReceiptQcTransfer,
    createGoodsReceiptQcResult,
    reverseGoodsReceiptQcResult,
    createGoodsReceiptQcPutaway,
} from '../src/services/poGoodsReceiptServices.js'

import {
    buildInitialReceiptItems,
    getQcRequirementStatus,
    getQcRequirementMeta,
    filterActiveQualityControlLocations,
    filterActiveQuarantineLocations,
    filterActiveRawMaterialLocations,
    getDetailStageAllocationQuantity,
    extractQcPassedSourceLocations,
    validateAndBuildQcTransferPayload,
    validateAndBuildQcResultPayload,
    validateAndBuildQcPutawayPayload,
    isUncertainOutcome,
    isValidPoGoodsReceiptDocument,
    isValidStockReleaseDocument,
    isValidQcTransferDocument,
    isValidQcResultDocument,
    isValidReversalDocument,
    savePendingActionSnapshot,
    loadPendingActionSnapshot,
    clearPendingActionSnapshot,
    loadCrossTabPendingActionSnapshot,
    clearCrossTabPendingActionSnapshot,
    inspectCrossTabPendingActionSnapshot,
    inspectCrossTabConfirmedMarker,
    parseConfirmedMarkerData,
    isUuidConfirmedInMarker,
    readCrossTabConfirmedMarker,
    writeCrossTabConfirmedMarker,
    finalizeConfirmedCreatePoGrSnapshot,
    clearVerifiedCrossTabPendingActionSnapshot,
    migrateLegacyCrossTabSnapshot,
    coordinateCreatePoGrSubmit,
    reconcilePendingReversalSnapshot,
    reconcileReceiptPendingReversals,
    summarizePoGoodsReceiptQc,
    summarizePurchaseOrderQcFromReceiptSummaries,
    extractDetailFromReceipt,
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

function makeMemoryStorage({ throwOnSet = false } = {}) {
    const map = new Map()
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => {
            if (throwOnSet) throw new Error('QuotaExceededError')
            map.set(k, String(v))
        },
        removeItem: (k) => map.delete(k),
        size: () => map.size,
    }
}

describe('Sprint 5 Fase 5 — QC & Putaway Service Exports & Permissions', () => {
    it('exports all QC queue, requirement, transfer, result, putaway, and reversal service functions', () => {
        for (const fn of [
            listGoodsReceiptQcQueue,
            setGoodsReceiptDetailQcRequirement,
            fetchPoGoodsReceiptDetailItem,
            createGoodsReceiptQcTransfer,
            reverseGoodsReceiptQcTransfer,
            createGoodsReceiptQcResult,
            reverseGoodsReceiptQcResult,
            createGoodsReceiptQcPutaway,
        ]) {
            assert.equal(typeof fn, 'function')
        }
        assert.equal(PO_GR_PERMISSIONS.qcRead, 'goods-receipts.qc.read')
        assert.equal(PO_GR_PERMISSIONS.qcStage, 'goods-receipts.qc.stage')
        assert.equal(PO_GR_PERMISSIONS.qcInspect, 'goods-receipts.qc.inspect')
    })

    it('enforces strict role permissions and rejects inactive employees and suppliers', () => {
        const qcReader = makeAuth({ permissions: ['goods-receipts.qc.read'] })
        const qcStager = makeAuth({ permissions: ['goods-receipts.qc.stage'] })
        const qcInspector = makeAuth({ permissions: ['goods-receipts.qc.inspect'] })
        const inactiveSa = makeAuth({ isActive: false, isSuperAdmin: true })
        const supplierSa = makeAuth({ accountType: 'supplier', isSuperAdmin: true })

        assert.equal(canReadQcQueue(qcReader), true)
        assert.equal(canReadPoGoodsReceipt(qcReader), true)
        assert.equal(canStageQc(qcReader), false)
        assert.equal(canInspectQc(qcReader), false)

        assert.equal(canStageQc(qcStager), true)
        assert.equal(canReverseQcTransfer(qcStager), true)
        assert.equal(canReadPoGoodsReceipt(qcStager), true)
        assert.equal(canInspectQc(qcStager), false)

        assert.equal(canInspectQc(qcInspector), true)
        assert.equal(canVerifyQcRequirement(qcInspector), true)
        assert.equal(canReverseQcResult(qcInspector), true)
        assert.equal(canReadPoGoodsReceipt(qcInspector), true)
        assert.equal(canStageQc(qcInspector), false)

        for (const blocked of [inactiveSa, supplierSa]) {
            assert.equal(canReadQcQueue(blocked), false)
            assert.equal(canStageQc(blocked), false)
            assert.equal(canInspectQc(blocked), false)
            assert.equal(canVerifyQcRequirement(blocked), false)
            assert.equal(canReverseQcTransfer(blocked), false)
            assert.equal(canReverseQcResult(blocked), false)
            assert.equal(canReadPoGoodsReceipt(blocked), false)
        }
    })
})

describe('Sprint 5 Fase 5 — QC Requirement Status, Location Filters, & Per-Location Allocations', () => {
    it('classifies qc_required=null as Belum diverifikasi and handles true/false/non-stock', () => {
        assert.equal(getQcRequirementStatus({ is_stock_tracked: true, qc_required: null }), 'unverified')
        assert.equal(getQcRequirementMeta({ is_stock_tracked: true, qc_required: null }).label, 'Belum diverifikasi')
        assert.equal(getQcRequirementStatus({ is_stock_tracked: true, qc_required: true }), 'required')
        assert.equal(getQcRequirementStatus({ is_stock_tracked: true, qc_required: false }), 'not_required')
        assert.equal(getQcRequirementStatus({ is_stock_tracked: false, qc_required: null }), 'not_applicable')
    })

    it('filters active quality_control, quarantine, and raw_material locations on target warehouse only', () => {
        const locs = [
            { id: 1, warehouse_id: 5, type: 'quality_control', is_active: true },
            { id: 2, warehouse_id: 5, type: 'quality_control', is_active: false },
            { id: 3, warehouse_id: 6, type: 'quality_control', is_active: true },
            { id: 4, warehouse_id: 5, type: 'quarantine', is_active: true },
            { id: 5, warehouse_id: 5, type: 'raw_material', is_active: true },
        ]
        assert.deepEqual(filterActiveQualityControlLocations(locs, 5).map((l) => l.id), [1])
        assert.deepEqual(filterActiveQuarantineLocations(locs, 5).map((l) => l.id), [4])
        assert.deepEqual(filterActiveRawMaterialLocations(locs, 5).map((l) => l.id), [5])
    })

    it('computes per-location stage allocations and extracts distinct qc_passed source locations', () => {
        const receipt = {
            id: 70,
            items: [{
                id: 701,
                details: [{
                    id: 7001,
                    stock_allocations: [
                        { id: 1, warehouse_location_id: 20, location_code: 'QC-1', location_name: 'Lab QC 1', stage: 'qc_passed', quantity: '10.0000' },
                        { id: 2, warehouse_location_id: 21, location_code: 'QC-2', location_name: 'Lab QC 2', stage: 'qc_passed', quantity: '15.0000' },
                        { id: 3, warehouse_location_id: 30, location_code: 'QRT-1', location_name: 'Karantina', stage: 'quarantine_held', quantity: '3.0000' },
                    ],
                }],
            }],
        }
        const detail = receipt.items[0].details[0]
        assert.equal(getDetailStageAllocationQuantity(detail, 'qc_passed', 20), '10.0000')
        assert.equal(getDetailStageAllocationQuantity(detail, 'qc_passed', 21), '15.0000')
        assert.equal(getDetailStageAllocationQuantity(detail, 'qc_passed'), '25.0000')
        assert.equal(getDetailStageAllocationQuantity(detail, 'quarantine_held'), '3.0000')
        assert.deepEqual(extractQcPassedSourceLocations(receipt).map((l) => l.id), [20, 21])
    })
})

describe('Sprint 5 Fase 5 — Scale-4 Payload Builders (QC Transfer, Inspection Result, Putaway)', () => {
    it('validates partial QC transfer against receiving_held and whole-number PCS rule', () => {
        const uuid = '11111111-1111-4111-8111-111111111111'
        const ok = validateAndBuildQcTransferPayload({
            destinationLocationId: 20,
            notes: 'Batch 1',
            clientRequestId: uuid,
            rows: [{ goods_receipt_item_detail_id: 501, quantity: '10,5', quantity_receiving_held: '28.0000', allows_fraction: true, unit_code: 'kg' }],
        })
        assert.equal(ok.valid, true)
        assert.deepEqual(ok.payload, {
            client_request_id: uuid,
            destination_location_id: 20,
            notes: 'Batch 1',
            details: [{ goods_receipt_item_detail_id: 501, quantity: '10.5000' }],
        })

        const over = validateAndBuildQcTransferPayload({
            destinationLocationId: 20,
            clientRequestId: uuid,
            rows: [{ goods_receipt_item_detail_id: 501, quantity: '29', quantity_receiving_held: '28.0000', allows_fraction: true, unit_code: 'kg' }],
        })
        assert.equal(over.valid, false)
        assert.ok(over.errors['details.0.quantity'])

        const pcsFrac = validateAndBuildQcTransferPayload({
            destinationLocationId: 20,
            clientRequestId: uuid,
            rows: [{ goods_receipt_item_detail_id: 502, quantity: '1.5', quantity_receiving_held: '5.0000', allows_fraction: false, unit_code: 'pcs' }],
        })
        assert.equal(pcsFrac.valid, false)
        assert.ok(pcsFrac.errors['details.0.quantity'])
    })

    it('builds QC result payload with exact goods_receipt_qc_transfer_line_id and enforces failure_reason + quarantine_location_id', () => {
        const uuid = '22222222-2222-4222-8222-222222222222'
        const missingReasonAndLoc = validateAndBuildQcResultPayload({
            quarantineLocationId: '',
            clientRequestId: uuid,
            rows: [{
                goods_receipt_qc_transfer_line_id: 901,
                quantity_passed: '25',
                quantity_failed: '3',
                failure_reason: '',
                quantity_remaining: '28.0000',
                allows_fraction: true,
                unit_code: 'kg',
            }],
        })
        assert.equal(missingReasonAndLoc.valid, false)
        assert.ok(missingReasonAndLoc.errors['lines.0.failure_reason'])
        assert.ok(missingReasonAndLoc.errors.quarantine_location_id)

        const overRemaining = validateAndBuildQcResultPayload({
            quarantineLocationId: 30,
            clientRequestId: uuid,
            rows: [{
                goods_receipt_qc_transfer_line_id: 901,
                quantity_passed: '26',
                quantity_failed: '3',
                failure_reason: 'Rusak',
                quantity_remaining: '28.0000',
                allows_fraction: true,
                unit_code: 'kg',
            }],
        })
        assert.equal(overRemaining.valid, false)
        assert.ok(overRemaining.errors['lines.0.quantity_passed'])

        const validSplit = validateAndBuildQcResultPayload({
            quarantineLocationId: 30,
            notes: 'Lab #1',
            clientRequestId: uuid,
            rows: [{
                goods_receipt_qc_transfer_line_id: 901,
                quantity_passed: '25',
                quantity_failed: '3',
                failure_reason: 'Kontaminasi 3 kg',
                quantity_remaining: '28.0000',
                allows_fraction: true,
                unit_code: 'kg',
            }],
        })
        assert.equal(validSplit.valid, true)
        assert.deepEqual(validSplit.payload, {
            client_request_id: uuid,
            quarantine_location_id: 30,
            notes: 'Lab #1',
            lines: [{
                goods_receipt_qc_transfer_line_id: 901,
                quantity_passed: '25.0000',
                quantity_failed: '3.0000',
                failure_reason: 'Kontaminasi 3 kg',
            }],
        })
    })

    it('validates QC putaway strictly against qc_passed_at_source and definitive Exim BC', () => {
        const uuid = '33333333-3333-4333-8333-333333333333'
        const noBc = validateAndBuildQcPutawayPayload({
            sourceLocationId: 20,
            destinationLocationId: 40,
            clientRequestId: uuid,
            rows: [{
                goods_receipt_item_detail_id: 501,
                quantity: '10',
                qc_required: true,
                customs_status: 'pending',
                customs_document_number: null,
                qc_passed_at_source: '25.0000',
                allows_fraction: true,
                unit_code: 'kg',
            }],
        })
        assert.equal(noBc.valid, false)
        assert.ok(noBc.errors['details.0.goods_receipt_item_detail_id'])

        const validPutaway = validateAndBuildQcPutawayPayload({
            sourceLocationId: 20,
            destinationLocationId: 40,
            notes: 'Gelombang 1',
            clientRequestId: uuid,
            rows: [{
                goods_receipt_item_detail_id: 501,
                quantity: '10',
                qc_required: true,
                customs_status: 'assigned',
                customs_document_number: 'BC-23-001',
                qc_passed_at_source: '25.0000',
                allows_fraction: true,
                unit_code: 'kg',
            }],
        })
        assert.equal(validPutaway.valid, true)
        assert.deepEqual(validPutaway.payload, {
            client_request_id: uuid,
            source_location_id: 20,
            destination_location_id: 40,
            notes: 'Gelombang 1',
            details: [{ goods_receipt_item_detail_id: 501, quantity: '10.0000' }],
        })
    })
})

describe('Sprint 5 Fase 5 — Strict Response Validation & Snapshot Recovery Isolation', () => {
    it('validates QC transfer, QC result, QC putaway, and reversal response documents strictly', () => {
        const uuid = '44444444-4444-4444-8444-444444444444'
        assert.equal(isUncertainOutcome({ status: 408 }), true)
        assert.equal(isUncertainOutcome({ status: 503 }), true)
        assert.equal(isUncertainOutcome({ isNetworkError: true }), true)
        assert.equal(isUncertainOutcome({ status: 422 }), false)

        // Reject invalid IDs (boolean true, float, non-digit string, mismatched release_type)
        assert.equal(
            isValidPoGoodsReceiptDocument(
                { id: 91, company_id: 10, purchase_order_shipment_id: 14, client_request_id: uuid, items: [{ id: 1 }] },
                { companyId: 10, shipmentId: 14, clientRequestId: uuid }
            ),
            true
        )
        assert.equal(
            isValidPoGoodsReceiptDocument(
                { id: true, company_id: 10, purchase_order_shipment_id: 14, client_request_id: uuid, items: [{ id: 1 }] },
                { companyId: 10, shipmentId: 14, clientRequestId: uuid }
            ),
            false
        )
        assert.equal(
            isValidPoGoodsReceiptDocument(
                { id: 91, company_id: 10, purchase_order_shipment_id: 14, client_request_id: '', items: [{ id: 1 }] },
                { companyId: 10, shipmentId: 14, clientRequestId: uuid }
            ),
            false
        )
        assert.equal(
            isValidPoGoodsReceiptDocument(
                { id: 91, company_id: 99, purchase_order_shipment_id: 14, client_request_id: uuid, items: [{ id: 1 }] },
                { companyId: 10, shipmentId: 14, clientRequestId: uuid }
            ),
            false
        )
        assert.equal(
            isValidPoGoodsReceiptDocument(
                { id: 91, company_id: 10, purchase_order_shipment_id: 14, client_request_id: uuid, items: [] },
                { companyId: 10, shipmentId: 14, clientRequestId: uuid }
            ),
            false
        )
        assert.equal(
            isValidStockReleaseDocument(
                { id: true, company_id: 10, goods_receipt_id: 70, client_request_id: uuid, release_type: 'qc_putaway', details: [{ id: 1 }] },
                { companyId: 10, receiptId: 70, clientRequestId: uuid, expectedReleaseType: 'qc_putaway' }
            ),
            false
        )
        assert.equal(
            isValidStockReleaseDocument(
                { id: 12, company_id: 10, goods_receipt_id: 70, client_request_id: uuid, release_type: 'receiving_release', details: [{ id: 1 }] },
                { companyId: 10, receiptId: 70, clientRequestId: uuid, expectedReleaseType: 'qc_putaway' }
            ),
            false
        )
        assert.equal(
            isValidStockReleaseDocument(
                { id: 12, company_id: 10, goods_receipt_id: 70, client_request_id: uuid, release_type: 'qc_putaway', details: [{ id: 1 }] },
                { companyId: 10, receiptId: 70, clientRequestId: uuid, expectedReleaseType: 'qc_putaway' }
            ),
            true
        )

        assert.equal(
            isValidQcTransferDocument(
                { id: 5, company_id: 10, goods_receipt_id: 70, client_request_id: uuid, lines: [{ id: 1 }] },
                { companyId: 10, receiptId: 70, clientRequestId: uuid }
            ),
            true
        )
        assert.equal(
            isValidQcResultDocument(
                { id: 8, company_id: 10, goods_receipt_qc_transfer_id: 5, goods_receipt_id: 70, client_request_id: uuid, lines: [{ id: 1 }] },
                { companyId: 10, transferId: 5, receiptId: 70, clientRequestId: uuid }
            ),
            true
        )
        assert.equal(
            isValidReversalDocument(
                { id: 12, company_id: 10, status: 'reversed', reversal_client_request_id: uuid },
                { companyId: 10, resourceId: 12, clientRequestId: uuid, expectedStatuses: ['reversed'] }
            ),
            true
        )
        // Strict P2 check: empty/missing/mismatched reversal_client_request_id must NEVER pass even when status & reason match
        assert.equal(
            isValidReversalDocument(
                { id: 12, company_id: 10, status: 'reversed', reversal_client_request_id: null, reversal_reason: 'Koreksi' },
                { companyId: 10, resourceId: 12, clientRequestId: uuid, expectedStatuses: ['reversed'] }
            ),
            false
        )
        assert.equal(
            isValidReversalDocument(
                { id: 12, company_id: 10, status: 'reversed', reversal_client_request_id: '99999999-9999-4999-8999-999999999999' },
                { companyId: 10, resourceId: 12, clientRequestId: uuid, expectedStatuses: ['reversed'] }
            ),
            false
        )
        assert.equal(
            isValidReversalDocument(
                { id: true, company_id: 10, status: 'reversed', reversal_client_request_id: uuid },
                { companyId: 10, resourceId: 1, clientRequestId: uuid, expectedStatuses: ['reversed'] }
            ),
            false
        )
    })

    it('reconciles pending reversal snapshots on GET detail (confirmed, pending, unconfirmed_terminal, uuid_mismatch, isolation & permissions)', () => {
        const storage = makeMemoryStorage()
        const uuid1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        const uuid2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
        const uuid3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
        const uuid4 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
        const otherUuid = '99999999-9999-4999-8999-999999999999'

        // Save 4 pending snapshots across all 4 reversal kinds for user 8, company 10
        assert.equal(savePendingActionSnapshot({ kind: 'reverse_release', userId: 8, companyId: 10, resourceId: 1 }, { client_request_id: uuid1, reason: 'Rev putaway 1' }, storage).ok, true)
        assert.equal(savePendingActionSnapshot({ kind: 'reverse_release', userId: 8, companyId: 10, resourceId: 2 }, { client_request_id: uuid2, reason: 'Rev putaway 2' }, storage).ok, true)
        assert.equal(savePendingActionSnapshot({ kind: 'reverse_qc_result', userId: 8, companyId: 10, resourceId: 3 }, { client_request_id: uuid3, reason: 'Rev hasil 3' }, storage).ok, true)
        assert.equal(savePendingActionSnapshot({ kind: 'reverse_qc_transfer', userId: 8, companyId: 10, resourceId: 4 }, { client_request_id: uuid4, reason: 'Rev transfer 4' }, storage).ok, true)
        assert.equal(savePendingActionSnapshot({ kind: 'reverse_gr', userId: 8, companyId: 10, resourceId: 101 }, { client_request_id: uuid1, reason: 'Rev GR 101' }, storage).ok, true)
        // Snapshot for another user/company must stay untouched
        assert.equal(savePendingActionSnapshot({ kind: 'reverse_release', userId: 9, companyId: 10, resourceId: 1 }, { client_request_id: uuid1, reason: 'Other user' }, storage).ok, true)
        assert.equal(savePendingActionSnapshot({ kind: 'reverse_release', userId: 8, companyId: 20, resourceId: 1 }, { client_request_id: uuid1, reason: 'Other company' }, storage).ok, true)

        const receipt = {
            id: 101,
            company_id: 10,
            status: 'cancelled',
            reversal_client_request_id: null, // unconfirmed terminal
            stock_releases: [
                { id: 1, company_id: 10, status: 'reversed', reversal_client_request_id: uuid1.toUpperCase() }, // confirmed (case-insensitive)
                { id: 2, company_id: 10, status: 'reversed', reversal_client_request_id: null }, // unconfirmed terminal
            ],
            qc_results: [
                { id: 3, company_id: 10, status: 'reversed', reversal_client_request_id: otherUuid }, // uuid mismatch
            ],
            qc_transfers: [
                { id: 4, company_id: 10, status: 'posted', reversal_client_request_id: null }, // still posted -> pending
            ],
        }

        // Without permissions: nothing is exposed and nothing is cleared!
        const noPermRes = reconcileReceiptPendingReversals(
            receipt,
            {
                userId: 8,
                companyId: 10,
                permissions: {
                    canReverseReceipt: false,
                    canReverseRelease: false,
                    canReverseQcResult: false,
                    canReverseQcTransfer: false,
                },
            },
            storage
        )
        assert.equal(noPermRes.receiptRecovery, null)
        assert.deepEqual(noPermRes.releaseRecoveries, {})
        assert.deepEqual(noPermRes.qcResultRecoveries, {})
        assert.deepEqual(noPermRes.qcTransferRecoveries, {})
        assert.equal(noPermRes.confirmedCount, 0)
        assert.notEqual(loadPendingActionSnapshot({ kind: 'reverse_release', userId: 8, companyId: 10, resourceId: 1 }, storage), null)

        // With full permissions:
        const fullRes = reconcileReceiptPendingReversals(
            receipt,
            {
                userId: 8,
                companyId: 10,
                permissions: {
                    canReverseReceipt: true,
                    canReverseRelease: true,
                    canReverseQcResult: true,
                    canReverseQcTransfer: true,
                },
            },
            storage
        )

        // Release #1 confirmed -> cleared ONLY for (u8, c10, r1)
        assert.equal(fullRes.confirmedCount, 1)
        assert.deepEqual(fullRes.confirmedKeys, ['reverse_release:1'])
        assert.equal(fullRes.releaseRecoveries[1], undefined)
        assert.equal(loadPendingActionSnapshot({ kind: 'reverse_release', userId: 8, companyId: 10, resourceId: 1 }, storage), null)
        // Other user & other company snapshots remain intact!
        assert.notEqual(loadPendingActionSnapshot({ kind: 'reverse_release', userId: 9, companyId: 10, resourceId: 1 }, storage), null)
        assert.notEqual(loadPendingActionSnapshot({ kind: 'reverse_release', userId: 8, companyId: 20, resourceId: 1 }, storage), null)

        // Release #2 unconfirmed_terminal -> snapshot preserved
        assert.equal(fullRes.releaseRecoveries[2]?.state, 'unconfirmed_terminal')
        assert.notEqual(loadPendingActionSnapshot({ kind: 'reverse_release', userId: 8, companyId: 10, resourceId: 2 }, storage), null)

        // QC Result #3 uuid_mismatch -> snapshot preserved & serverUuid captured
        assert.equal(fullRes.qcResultRecoveries[3]?.state, 'uuid_mismatch')
        assert.equal(fullRes.qcResultRecoveries[3]?.serverUuid, otherUuid)
        assert.notEqual(loadPendingActionSnapshot({ kind: 'reverse_qc_result', userId: 8, companyId: 10, resourceId: 3 }, storage), null)

        // QC Transfer #4 pending -> snapshot preserved
        assert.equal(fullRes.qcTransferRecoveries[4]?.state, 'pending')
        assert.notEqual(loadPendingActionSnapshot({ kind: 'reverse_qc_transfer', userId: 8, companyId: 10, resourceId: 4 }, storage), null)

        // GR #101 unconfirmed_terminal -> snapshot preserved
        assert.equal(fullRes.receiptRecovery?.state, 'unconfirmed_terminal')
        assert.notEqual(loadPendingActionSnapshot({ kind: 'reverse_gr', userId: 8, companyId: 10, resourceId: 101 }, storage), null)

        // Mismatched company_id on server doc must NEVER confirm/clear snapshot
        const wrongCompanyCheck = reconcilePendingReversalSnapshot(
            {
                kind: 'reverse_release',
                userId: 8,
                companyId: 10,
                doc: { id: 2, company_id: 99, status: 'reversed', reversal_client_request_id: uuid2 },
                expectedStatuses: ['reversed'],
            },
            storage
        )
        assert.equal(wrongCompanyCheck.state, 'unconfirmed_terminal')
        assert.equal(wrongCompanyCheck.cleared, false)
        assert.notEqual(loadPendingActionSnapshot({ kind: 'reverse_release', userId: 8, companyId: 10, resourceId: 2 }, storage), null)
    })

    it('isolates pending snapshots by kind, userId, companyId, and resourceId and fails closed on storage error', () => {
        const storage = makeMemoryStorage()
        const ctxPutaway = { kind: 'qc_putaway', userId: 1, companyId: 10, resourceId: 70 }
        const ctxOtherUser = { kind: 'qc_putaway', userId: 2, companyId: 10, resourceId: 70 }
        const ctxQcResult = { kind: 'qc_result', userId: 1, companyId: 10, resourceId: 5 }

        const putawayPayload = {
            client_request_id: '55555555-5555-4555-8555-555555555555',
            source_location_id: 20,
            destination_location_id: 40,
            details: [{ goods_receipt_item_detail_id: 501, quantity: '10.0000' }],
        }
        const resultPayload = {
            client_request_id: '66666666-6666-4666-8666-666666666666',
            lines: [{ goods_receipt_qc_transfer_line_id: 901, quantity_passed: '25.0000', quantity_failed: '0.0000' }],
        }

        assert.equal(savePendingActionSnapshot(ctxPutaway, putawayPayload, storage).ok, true)
        assert.equal(savePendingActionSnapshot(ctxQcResult, resultPayload, storage).ok, true)

        assert.equal(loadPendingActionSnapshot(ctxPutaway, storage)?.payload?.client_request_id, putawayPayload.client_request_id)
        assert.equal(loadPendingActionSnapshot(ctxOtherUser, storage), null)
        assert.equal(loadPendingActionSnapshot(ctxQcResult, storage)?.payload?.client_request_id, resultPayload.client_request_id)

        // Wrong UUID does NOT clear snapshot
        assert.equal(clearPendingActionSnapshot(ctxPutaway, { expectedClientRequestId: 'wrong-uuid' }, storage), false)
        assert.notEqual(loadPendingActionSnapshot(ctxPutaway, storage), null)

        // Matching UUID clears snapshot
        assert.equal(clearPendingActionSnapshot(ctxPutaway, { expectedClientRequestId: putawayPayload.client_request_id }, storage), true)
        assert.equal(loadPendingActionSnapshot(ctxPutaway, storage), null)

        // Failing storage returns ok:false without throwing
        const failingStorage = makeMemoryStorage({ throwOnSet: true })
        const res = savePendingActionSnapshot(ctxPutaway, putawayPayload, failingStorage)
        assert.equal(res.ok, false)

        // create_po_gr snapshot validation + buildInitialReceiptItems retains zero-remaining items/lots for post-refresh recovery
        const grCtx = { kind: 'create_po_gr', userId: 8, companyId: 10, resourceId: 14 }
        const grPayload = {
            client_request_id: '77777777-7777-4777-8777-777777777777',
            receipt_date: '2026-11-27',
            items: [{
                purchase_order_shipment_item_id: 50,
                details: [{
                    purchase_order_shipment_item_lot_id: 77,
                    quantity_accepted: '10.0000',
                    quantity_rejected: '0.0000',
                }],
            }],
        }
        assert.equal(savePendingActionSnapshot(grCtx, grPayload, storage).ok, true)
        assert.equal(loadPendingActionSnapshot(grCtx, storage)?.payload?.client_request_id, grPayload.client_request_id)
        assert.equal(loadPendingActionSnapshot({ ...grCtx, userId: 9 }, storage), null)
        assert.equal(loadPendingActionSnapshot({ ...grCtx, companyId: 11 }, storage), null)
        assert.equal(loadPendingActionSnapshot({ ...grCtx, resourceId: 15 }, storage), null)

        const zeroSummary = [{
            purchase_order_shipment_item_id: 50,
            purchase_order_item_id: 1,
            item_name: 'Resin ABS',
            unit_code: 'kg',
            shipped_quantity: '10.0000',
            received_quantity: '10.0000',
            remaining_quantity: '0.0000',
            has_supplier_lots: true,
            lots: [{
                purchase_order_shipment_item_lot_id: 77,
                lot_number: 'LOT-FULL',
                remaining_quantity: '0.0000',
            }],
        }]
        assert.equal(buildInitialReceiptItems(zeroSummary).length, 0)
        const restored = buildInitialReceiptItems(zeroSummary, { includePayload: grPayload })
        assert.equal(restored.length, 1)
        assert.equal(restored[0].details.length, 1)
        assert.equal(restored[0].details[0].purchase_order_shipment_item_lot_id, 77)
    })

    it('coordinates create_po_gr snapshots atomically across tabs, migrates legacy sessionStorage, enforces isolation, and fails closed on storage/lock errors', async () => {
        const localStore = makeMemoryStorage()
        const sessionStore = makeMemoryStorage()
        const ctx = { kind: 'create_po_gr', userId: 8, companyId: 10, resourceId: 14 }
        const makeGrPayload = (uuid, qty = '5.0000') => ({
            client_request_id: uuid,
            receipt_date: '2026-11-27',
            items: [{
                purchase_order_shipment_item_id: 50,
                details: [{
                    purchase_order_shipment_item_lot_id: 77,
                    quantity_accepted: qty,
                    quantity_rejected: '0.0000',
                }],
            }],
        })

        const heldLocks = new Set()
        const mockWebLocks = {
            async request(name, options, cb) {
                if (heldLocks.has(name)) {
                    if (options?.ifAvailable) return cb(null)
                    while (heldLocks.has(name)) {
                        await new Promise((r) => setTimeout(r, 5))
                    }
                }
                heldLocks.add(name)
                try {
                    return await cb({ name })
                } finally {
                    heldLocks.delete(name)
                }
            },
        }

        // 1. Read-only loadCrossTabPendingActionSnapshot does NOT write; migrateLegacyCrossTabSnapshot migrates under mutex + dual clear with UUID check
        const legacyUuid = '11111111-1111-4111-8111-111111111111'
        assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(legacyUuid), sessionStore).ok, true)
        const readOnlyLoaded = loadCrossTabPendingActionSnapshot(ctx, { primaryStorage: localStore, legacyStorage: sessionStore })
        assert.equal(readOnlyLoaded?.payload?.client_request_id, legacyUuid)
        assert.equal(loadPendingActionSnapshot(ctx, localStore), null, 'Read-only load must NOT write to localStorage')
        const migRes = await migrateLegacyCrossTabSnapshot(ctx, { primaryStorage: localStore, legacyStorage: sessionStore, locks: mockWebLocks })
        assert.equal(migRes.ok, true)
        assert.equal(migRes.action, 'migrated')
        assert.equal(loadPendingActionSnapshot(ctx, localStore)?.payload?.client_request_id, legacyUuid)

        // Isolation across user, company, and shipment
        assert.equal(loadCrossTabPendingActionSnapshot({ ...ctx, userId: 9 }, { primaryStorage: localStore, legacyStorage: sessionStore }), null)
        assert.equal(loadCrossTabPendingActionSnapshot({ ...ctx, companyId: 11 }, { primaryStorage: localStore, legacyStorage: sessionStore }), null)
        assert.equal(loadCrossTabPendingActionSnapshot({ ...ctx, resourceId: 15 }, { primaryStorage: localStore, legacyStorage: sessionStore }), null)

        // Wrong UUID must NOT clear either store
        assert.equal(clearCrossTabPendingActionSnapshot(ctx, { expectedClientRequestId: 'wrong-uuid' }, { primaryStorage: localStore, legacyStorage: sessionStore }), false)
        assert.notEqual(loadPendingActionSnapshot(ctx, localStore), null)
        assert.notEqual(loadPendingActionSnapshot(ctx, sessionStore), null)

        // Matching UUID clears BOTH stores
        assert.equal(clearCrossTabPendingActionSnapshot(ctx, { expectedClientRequestId: legacyUuid }, { primaryStorage: localStore, legacyStorage: sessionStore }), true)
        assert.equal(loadPendingActionSnapshot(ctx, localStore), null)
        assert.equal(loadPendingActionSnapshot(ctx, sessionStore), null)

        // 2. Concurrent two-tab race under simulated Web Locks -> ONLY ONE executes POST

        const deps = { primaryStorage: localStore, legacyStorage: sessionStore, locks: mockWebLocks }
        const executedUuids = []
        const uuidA = 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa'
        const uuidB = 'bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb'

        const [resA, resB] = await Promise.all([
            coordinateCreatePoGrSubmit(ctx, {
                payload: makeGrPayload(uuidA),
                isRetry: false,
                expectedConfirmedMarker: null,
                onExecute: async (snap) => {
                    executedUuids.push(snap.payload.client_request_id)
                    await new Promise((r) => setTimeout(r, 30))
                    return 'done'
                },
            }, deps),
            coordinateCreatePoGrSubmit(ctx, {
                payload: makeGrPayload(uuidB),
                isRetry: false,
                expectedConfirmedMarker: null,
                onExecute: async (snap) => {
                    executedUuids.push(snap.payload.client_request_id)
                    return 'should-not-run'
                },
            }, deps),
        ])

        assert.equal(executedUuids.length, 1, 'Exactly one tab may execute POST during concurrent clicks')
        assert.equal(executedUuids[0], uuidA)
        assert.equal(resA.ok, true)
        assert.equal(resB.ok, false)
        assert.equal(resB.reason, 'in_flight_other_tab')
        assert.equal(resB.snapshot?.payload?.client_request_id, uuidA)

        // 3. Stale summary guard: once confirmed marker advances, another tab with stale marker cannot submit old draft
        clearCrossTabPendingActionSnapshot(ctx, { expectedClientRequestId: uuidA }, deps)
        const marker = writeCrossTabConfirmedMarker(ctx, { clientRequestId: uuidA, receiptId: 1, grnNumber: 'GRN-1' }, deps)
        assert.ok(marker)
        assert.equal(readCrossTabConfirmedMarker(ctx, deps), marker)

        let staleExecuted = false
        const staleRes = await coordinateCreatePoGrSubmit(ctx, {
            payload: makeGrPayload('cccccccc-3333-4ccc-8ccc-cccccccccccc'),
            isRetry: false,
            expectedConfirmedMarker: null, // stale tab loaded before marker existed
            onExecute: async () => { staleExecuted = true },
        }, deps)
        assert.equal(staleRes.ok, false)
        assert.equal(staleRes.reason, 'stale_summary_confirmed_elsewhere')
        assert.equal(staleExecuted, false)

        // Fresh tab with updated expectedConfirmedMarker CAN submit a new legitimate partial receipt
        let freshExecuted = false
        const freshUuid = 'dddddddd-4444-4ddd-8ddd-dddddddddddd'
        const freshRes = await coordinateCreatePoGrSubmit(ctx, {
            payload: makeGrPayload(freshUuid),
            isRetry: false,
            expectedConfirmedMarker: marker,
            onExecute: async () => { freshExecuted = true },
        }, deps)
        assert.equal(freshRes.ok, true)
        assert.equal(freshExecuted, true)
        clearCrossTabPendingActionSnapshot(ctx, { expectedClientRequestId: freshUuid }, deps)

        // 4. Fail-closed on storage failure and lock coordination failure (ZERO POST)
        let failExec = false
        const failStorageRes = await coordinateCreatePoGrSubmit(ctx, {
            payload: makeGrPayload('eeeeeeee-5555-4eee-8eee-eeeeeeeeeeee'),
            isRetry: false,
            expectedConfirmedMarker: marker,
            onExecute: async () => { failExec = true },
        }, { primaryStorage: makeMemoryStorage({ throwOnSet: true }), legacyStorage: sessionStore, locks: mockWebLocks })
        assert.equal(failStorageRes.ok, false)
        assert.equal(failStorageRes.reason, 'storage_unavailable')
        assert.equal(failExec, false)

        const failingLocks = {
            async request() {
                throw new Error('Web Locks blocked')
            },
        }
        const failLockRes = await coordinateCreatePoGrSubmit(ctx, {
            payload: makeGrPayload('ffffffff-6666-4fff-8fff-ffffffffffff'),
            isRetry: false,
            expectedConfirmedMarker: marker,
            onExecute: async () => { failExec = true },
        }, { primaryStorage: localStore, legacyStorage: sessionStore, locks: failingLocks })
        assert.equal(failLockRes.ok, false)
        assert.equal(failLockRes.reason, 'coordination_failed')
        assert.equal(failExec, false)

        // 5. Web Locks unavailable (locks: null) MUST fail closed with ZERO POST (no 15s localStorage lease fallback!)
        let noLockExec = 0
        const [noLockA, noLockB] = await Promise.all([
            coordinateCreatePoGrSubmit(ctx, {
                payload: makeGrPayload('12121212-1111-4111-8111-121212121212'),
                isRetry: false,
                expectedConfirmedMarker: marker,
                onExecute: async () => { noLockExec++ },
            }, { primaryStorage: localStore, legacyStorage: sessionStore, locks: null }),
            coordinateCreatePoGrSubmit(ctx, {
                payload: makeGrPayload('34343434-2222-4222-8222-343434343434'),
                isRetry: false,
                expectedConfirmedMarker: marker,
                onExecute: async () => { noLockExec++ },
            }, { primaryStorage: localStore, legacyStorage: sessionStore, locks: null }),
        ])
        assert.equal(noLockExec, 0, 'Without Web Locks, neither tab may execute POST')
        assert.equal(noLockA.ok, false)
        assert.equal(noLockA.reason, 'web_locks_unavailable')
        assert.match(noLockA.error, /Web Locks/i)
        assert.equal(noLockB.ok, false)
        assert.equal(noLockB.reason, 'web_locks_unavailable')

        // 6. Probe passes, but reading snapshot key OR confirmed marker key throws -> ZERO POST & existing snapshot intact
        const protectedUuid = '56565656-5656-4565-8565-565656565656'
        assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(protectedUuid), localStore).ok, true)
        const snapKey = `inventory.poGrAction.pending.v1:create_po_gr:u${ctx.userId}:c${ctx.companyId}:r${ctx.resourceId}`
        const markerKey = `inventory.poGrAction.confirmed.v1:create_po_gr:u${ctx.userId}:c${ctx.companyId}:r${ctx.resourceId}`

        const readErrorOnSnapStorage = {
            getItem(k) {
                if (k === snapKey) throw new Error('Simulated snapshot getItem failure')
                return localStore.getItem(k)
            },
            setItem(k, v) { return localStore.setItem(k, v) },
            removeItem(k) { return localStore.removeItem(k) },
        }
        let readErrExec = 0
        const snapReadErrRes = await coordinateCreatePoGrSubmit(ctx, {
            payload: makeGrPayload('78787878-7878-4787-8787-787878787878'),
            isRetry: false,
            expectedConfirmedMarker: marker,
            onExecute: async () => { readErrExec++ },
        }, { primaryStorage: readErrorOnSnapStorage, legacyStorage: sessionStore, locks: mockWebLocks })
        assert.equal(readErrExec, 0)
        assert.equal(snapReadErrRes.ok, false)
        assert.equal(snapReadErrRes.reason, 'storage_read_failed')
        assert.equal(loadPendingActionSnapshot(ctx, localStore)?.payload?.client_request_id, protectedUuid, 'Snapshot must stay intact on read failure')

        // Legacy sessionStorage migration must NOT overwrite localStorage when localStorage has read error or corrupt value
        assert.equal(savePendingActionSnapshot(ctx, makeGrPayload('90909090-9090-4909-8909-909090909090'), sessionStore).ok, true)
        const inspectOnReadErr = inspectCrossTabPendingActionSnapshot(ctx, { primaryStorage: readErrorOnSnapStorage, legacyStorage: sessionStore })
        assert.equal(inspectOnReadErr.status, 'read_error')
        assert.equal(loadPendingActionSnapshot(ctx, localStore)?.payload?.client_request_id, protectedUuid, 'Legacy sessionStorage must NOT overwrite localStorage on read error')

        const corruptLocal = makeMemoryStorage()
        corruptLocal.setItem(snapKey, '{corrupt-json')
        const inspectOnCorrupt = inspectCrossTabPendingActionSnapshot(ctx, { primaryStorage: corruptLocal, legacyStorage: sessionStore })
        assert.equal(inspectOnCorrupt.status, 'corrupt')
        assert.equal(corruptLocal.getItem(snapKey), '{corrupt-json', 'Legacy sessionStorage must NOT overwrite corrupt localStorage snapshot')
        clearPendingActionSnapshot(ctx, {}, sessionStore)

        // Probe passes, snapshot is empty, but confirmed marker getItem throws -> ZERO POST
        clearPendingActionSnapshot(ctx, { expectedClientRequestId: protectedUuid }, localStore)
        const readErrorOnMarkerStorage = {
            getItem(k) {
                if (k === markerKey) throw new Error('Simulated marker getItem failure')
                return localStore.getItem(k)
            },
            setItem(k, v) { return localStore.setItem(k, v) },
            removeItem(k) { return localStore.removeItem(k) },
        }
        assert.equal(inspectCrossTabConfirmedMarker(ctx, { primaryStorage: readErrorOnMarkerStorage }).status, 'read_error')
        const markerReadErrRes = await coordinateCreatePoGrSubmit(ctx, {
            payload: makeGrPayload('79797979-7979-4797-8797-797979797979'),
            isRetry: false,
            expectedConfirmedMarker: marker,
            onExecute: async () => { readErrExec++ },
        }, { primaryStorage: readErrorOnMarkerStorage, legacyStorage: sessionStore, locks: mockWebLocks })
        assert.equal(readErrExec, 0)
        assert.equal(markerReadErrRes.ok, false)
        assert.equal(markerReadErrRes.reason, 'marker_read_failed')

        // 7. finalizeConfirmedCreatePoGrSnapshot: writes & verifies confirmed marker BEFORE deleting snapshot
        const finUuid = 'abababab-abab-4aba-8aba-abababababab'
        assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(finUuid), localStore).ok, true)
        const failMarkerWriteStorage = {
            getItem(k) { return localStore.getItem(k) },
            setItem(k, v) {
                if (k === markerKey) throw new Error('QuotaExceededError on marker')
                return localStore.setItem(k, v)
            },
            removeItem(k) { return localStore.removeItem(k) },
        }
        const finFailRes = await finalizeConfirmedCreatePoGrSnapshot(
            ctx,
            { expectedClientRequestId: finUuid, receiptId: 91, grnNumber: 'GRN-91' },
            { primaryStorage: failMarkerWriteStorage, legacyStorage: sessionStore, locks: mockWebLocks }
        )
        assert.equal(finFailRes.ok, false)
        assert.equal(finFailRes.reason, 'marker_write_failed')
        assert.equal(finFailRes.snapshotPreserved, true)
        assert.equal(loadPendingActionSnapshot(ctx, localStore)?.payload?.client_request_id, finUuid, 'Snapshot MUST remain intact when marker write fails')

        // Once storage recovers, finalization writes & verifies marker THEN clears & verifies snapshot deletion!
        const finOkRes = await finalizeConfirmedCreatePoGrSnapshot(
            ctx,
            { expectedClientRequestId: finUuid, receiptId: 91, grnNumber: 'GRN-91' },
            { primaryStorage: localStore, legacyStorage: sessionStore, locks: mockWebLocks }
        )
        assert.equal(finOkRes.ok, true)
        assert.equal(finOkRes.snapshotPreserved, false)
        assert.equal(localStore.getItem(markerKey), finOkRes.marker)
        assert.equal(loadPendingActionSnapshot(ctx, localStore), null)

        // Verified clear on first-attempt 422 fails closed if deletion cannot be verified
        const clearUuid = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd'
        assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(clearUuid), localStore).ok, true)
        const failRemoveStorage = {
            getItem(k) { return localStore.getItem(k) },
            setItem(k, v) { return localStore.setItem(k, v) },
            removeItem() { /* silently fails to delete */ },
        }
        const badClear = await clearVerifiedCrossTabPendingActionSnapshot(
            ctx,
            { expectedClientRequestId: clearUuid },
            { primaryStorage: failRemoveStorage, legacyStorage: sessionStore, locks: mockWebLocks }
        )
        assert.equal(badClear.ok, false)
        assert.equal(loadPendingActionSnapshot(ctx, localStore)?.payload?.client_request_id, clearUuid)

        const goodClear = await clearVerifiedCrossTabPendingActionSnapshot(
            ctx,
            { expectedClientRequestId: clearUuid },
            { primaryStorage: localStore, legacyStorage: sessionStore, locks: mockWebLocks }
        )
        assert.equal(goodClear.ok, true)
        assert.equal(loadPendingActionSnapshot(ctx, localStore), null)
    })

    it('P1 & P2 legacy sessionStorage migration: read-only inspect, mutex-guarded migration preserves Tab B UUID, and confirmed legacy UUID never resurrects', async () => {
        const ctx = { kind: 'create_po_gr', userId: 8, companyId: 10, resourceId: 14 }
        const snapKey = `inventory.poGrAction.pending.v1:create_po_gr:u${ctx.userId}:c${ctx.companyId}:r${ctx.resourceId}`
        const makeGrPayload = (uuid, qty = '5.0000', note = '') => ({
            client_request_id: uuid,
            receipt_date: '2026-11-27',
            ...(note ? { notes: note } : {}),
            items: [{
                purchase_order_shipment_item_id: 50,
                details: [{
                    purchase_order_shipment_item_lot_id: 77,
                    quantity_accepted: qty,
                    quantity_rejected: '0.0000',
                }],
            }],
        })

        const heldLocks = new Set()
        const mockWebLocks = {
            async request(name, options, cb) {
                if (heldLocks.has(name)) {
                    if (options?.ifAvailable) return cb(null)
                    while (heldLocks.has(name)) {
                        await new Promise((r) => setTimeout(r, 5))
                    }
                }
                heldLocks.add(name)
                try {
                    return await cb({ name })
                } finally {
                    heldLocks.delete(name)
                }
            },
        }

        // --- P1: Read-only inspect NEVER writes to localStorage & mutex migration preserves Tab B's active UUID + full payload ---
        const localStore = makeMemoryStorage()
        const sessionStoreA = makeMemoryStorage()
        const uuidLegacy = '11111111-aaaa-4111-8111-111111111111'
        const uuidTabB = '22222222-bbbb-4222-8222-222222222222'
        const payloadTabB = makeGrPayload(uuidTabB, '6.0000', 'Tab B aktif')

        assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(uuidLegacy, '5.0000', 'Legacy A'), sessionStoreA).ok, true)

        // Read-only inspect in Tab A MUST NOT write to localStorage
        const readOnlyInspect = inspectCrossTabPendingActionSnapshot(ctx, {
            primaryStorage: localStore,
            legacyStorage: sessionStoreA,
        })
        assert.equal(readOnlyInspect.status, 'valid')
        assert.equal(readOnlyInspect.source, 'session')
        assert.equal(localStore.getItem(snapKey), null, 'Read-only inspect MUST NOT write legacy snapshot into localStorage')

        // Tab B writes active uuidTabB under mutex BEFORE Tab A acquires mutex for migration
        assert.equal(savePendingActionSnapshot(ctx, payloadTabB, localStore).ok, true)

        // Tab A attempts mutex migration -> re-reads localStorage under mutex -> MUST preserve Tab B's UUID & full payload!
        const migRaceRes = await migrateLegacyCrossTabSnapshot(ctx, {
            primaryStorage: localStore,
            legacyStorage: sessionStoreA,
            locks: mockWebLocks,
        })
        assert.equal(migRaceRes.ok, true)
        assert.equal(migRaceRes.action, 'kept_active_local')
        assert.deepEqual(loadPendingActionSnapshot(ctx, localStore)?.payload, payloadTabB, 'Tab B active UUID & full payload MUST remain intact')

        // Retry from coordinateCreatePoGrSubmit using Tab B's active snapshot MUST execute with Tab B's UUID
        const retriedPayloads = []
        const retryTabB = await coordinateCreatePoGrSubmit(ctx, {
            payload: payloadTabB,
            isRetry: true,
            expectedConfirmedMarker: null,
            onExecute: async (snap) => {
                retriedPayloads.push(snap.payload)
                return 'replayed'
            },
        }, { primaryStorage: localStore, legacyStorage: sessionStoreA, locks: mockWebLocks })
        assert.equal(retryTabB.ok, true)
        assert.equal(retriedPayloads.length, 1)
        assert.deepEqual(retriedPayloads[0], payloadTabB)

        // --- Valid unconfirmed legacy snapshot migrates cleanly under mutex when localStorage is empty ---
        const freshLocal = makeMemoryStorage()
        const freshSession = makeMemoryStorage()
        const validLegacyPayload = makeGrPayload('33333333-cccc-4333-8333-333333333333', '5.0000', 'Unconfirmed legacy')
        assert.equal(savePendingActionSnapshot(ctx, validLegacyPayload, freshSession).ok, true)

        const executedLegacy = []
        const legacyRetryRes = await coordinateCreatePoGrSubmit(ctx, {
            payload: validLegacyPayload,
            isRetry: true,
            expectedConfirmedMarker: null,
            onExecute: async (snap) => {
                executedLegacy.push(snap.payload)
                return 'ok'
            },
        }, { primaryStorage: freshLocal, legacyStorage: freshSession, locks: mockWebLocks })
        assert.equal(legacyRetryRes.ok, true, 'Valid unconfirmed legacy retry must migrate under mutex without deadlock')
        assert.equal(executedLegacy.length, 1)
        assert.deepEqual(executedLegacy[0], validLegacyPayload)
        assert.deepEqual(loadPendingActionSnapshot(ctx, freshLocal)?.payload, validLegacyPayload)

        // --- P2: Confirmed legacy snapshot in Tab A sessionStorage NEVER resurrects into localStorage after Tab B replays 200 ---
        const p2Local = makeMemoryStorage()
        const p2SessionA = makeMemoryStorage()
        const p2SessionB = makeMemoryStorage()
        const p2Uuid = '44444444-dddd-4444-8444-444444444444'
        const p2Payload = makeGrPayload(p2Uuid, '5.0000', 'P2 legacy')
        assert.equal(savePendingActionSnapshot(ctx, p2Payload, p2SessionA).ok, true)
        assert.equal(savePendingActionSnapshot(ctx, p2Payload, p2Local).ok, true)

        // Tab B confirms/replays 200 -> writes confirmed marker & clears localStorage (Tab A's private sessionStorage still has p2Uuid!)
        const finB = await finalizeConfirmedCreatePoGrSnapshot(
            ctx,
            { expectedClientRequestId: p2Uuid, receiptId: 91, grnNumber: 'GRN-91' },
            { primaryStorage: p2Local, legacyStorage: p2SessionB, locks: mockWebLocks }
        )
        assert.equal(finB.ok, true)
        assert.equal(loadPendingActionSnapshot(ctx, p2Local), null)
        assert.equal(loadPendingActionSnapshot(ctx, p2SessionA)?.payload?.client_request_id, p2Uuid)

        // Tab A read-only inspect detects legacy_already_confirmed and does NOT resurrect into localStorage!
        const inspectA = inspectCrossTabPendingActionSnapshot(ctx, {
            primaryStorage: p2Local,
            legacyStorage: p2SessionA,
        })
        assert.equal(inspectA.status, 'legacy_already_confirmed')
        assert.equal(loadPendingActionSnapshot(ctx, p2Local), null, 'Confirmed legacy UUID must NEVER be copied back to localStorage')

        // Tab A mutex cleanup removes ONLY the matching confirmed legacy copy from Tab A sessionStorage
        const cleanA = await migrateLegacyCrossTabSnapshot(ctx, {
            primaryStorage: p2Local,
            legacyStorage: p2SessionA,
            locks: mockWebLocks,
        })
        assert.equal(cleanA.ok, true)
        assert.equal(cleanA.action, 'cleaned_confirmed_legacy')
        assert.equal(loadPendingActionSnapshot(ctx, p2Local), null)
        assert.equal(loadPendingActionSnapshot(ctx, p2SessionA), null)

        // Tab C (empty sessionStorage, shared localStorage) sees clean empty state!
        const inspectC = inspectCrossTabPendingActionSnapshot(ctx, {
            primaryStorage: p2Local,
            legacyStorage: makeMemoryStorage(),
        })
        assert.equal(inspectC.status, 'empty')

        // If confirmed marker is for a DIFFERENT UUID, legacy snapshot is NOT deleted and remains recoverable
        const diffLocal = makeMemoryStorage()
        const diffSession = makeMemoryStorage()
        const otherConfirmedUuid = '55555555-eeee-4555-8555-555555555555'
        const unconfirmedLegacyUuid = '66666666-ffff-4666-8666-666666666666'
        writeCrossTabConfirmedMarker(ctx, { clientRequestId: otherConfirmedUuid, receiptId: 50, grnNumber: 'GRN-50' }, { primaryStorage: diffLocal })
        assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(unconfirmedLegacyUuid), diffSession).ok, true)
        const diffInspect = inspectCrossTabPendingActionSnapshot(ctx, { primaryStorage: diffLocal, legacyStorage: diffSession })
        assert.equal(diffInspect.status, 'valid')
        assert.equal(diffInspect.snapshot?.payload?.client_request_id, unconfirmedLegacyUuid)

        // If migration write fails or Web Locks unavailable, recovery data is preserved and submit is blocked (0 POST)
        let blockedExec = 0
        const migFailStore = {
            getItem(k) { return freshLocal.getItem(k) },
            setItem(k, v) {
                if (k === snapKey) throw new Error('QuotaExceededError on migration')
                return freshLocal.setItem(k, v)
            },
            removeItem(k) { return freshLocal.removeItem(k) },
        }
        clearPendingActionSnapshot(ctx, {}, freshLocal)
        const migFailRes = await coordinateCreatePoGrSubmit(ctx, {
            payload: validLegacyPayload,
            isRetry: true,
            expectedConfirmedMarker: null,
            onExecute: async () => { blockedExec++ },
        }, { primaryStorage: migFailStore, legacyStorage: freshSession, locks: mockWebLocks })
        assert.equal(migFailRes.ok, false)
        assert.equal(migFailRes.reason, 'migration_write_failed')
        assert.equal(blockedExec, 0)
        assert.equal(loadPendingActionSnapshot(ctx, freshSession)?.payload?.client_request_id, validLegacyPayload.client_request_id)
    })

    it('P1 & P2 eager mutex migration & per-UUID confirmation evidence: preserves prior confirmed UUIDs after subsequent GR and broadcasts migrated snapshot', async () => {
        const ctx = { kind: 'create_po_gr', userId: 8, companyId: 10, resourceId: 15 }
        const snapKey = `inventory.poGrAction.pending.v1:create_po_gr:u${ctx.userId}:c${ctx.companyId}:r${ctx.resourceId}`
        const markerKey = `inventory.poGrAction.confirmed.v1:create_po_gr:u${ctx.userId}:c${ctx.companyId}:r${ctx.resourceId}`
        const makeGrPayload = (uuid, qty = '5.0000') => ({
            client_request_id: uuid,
            receipt_date: '2026-11-27',
            items: [{
                purchase_order_shipment_item_id: 50,
                details: [{
                    purchase_order_shipment_item_lot_id: 77,
                    quantity_accepted: qty,
                    quantity_rejected: '0.0000',
                }],
            }],
        })

        const heldLocks = new Set()
        const mockWebLocks = {
            async request(name, options, cb) {
                if (heldLocks.has(name)) {
                    if (options?.ifAvailable) return cb(null)
                    while (heldLocks.has(name)) {
                        await new Promise((r) => setTimeout(r, 5))
                    }
                }
                heldLocks.add(name)
                try {
                    return await cb({ name })
                } finally {
                    heldLocks.delete(name)
                }
            },
        }

        // 1. P2 multi-UUID evidence: uuidA confirms, THEN uuidB confirms -> uuidA stays confirmed, uuidC stays unconfirmed
        const localStore = makeMemoryStorage()
        const sessionA = makeMemoryStorage()
        const sessionB = makeMemoryStorage()
        const uuidA = 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa'
        const uuidB = 'bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb'
        const uuidC = 'cccccccc-3333-4ccc-8ccc-cccccccccccc'

        assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(uuidA), sessionA).ok, true)
        assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(uuidA), localStore).ok, true)

        const finA = await finalizeConfirmedCreatePoGrSnapshot(
            ctx,
            { expectedClientRequestId: uuidA, receiptId: 101, grnNumber: 'GRN-101' },
            { primaryStorage: localStore, legacyStorage: sessionB, locks: mockWebLocks }
        )
        assert.equal(finA.ok, true)

        assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(uuidB), localStore).ok, true)
        const finB = await finalizeConfirmedCreatePoGrSnapshot(
            ctx,
            { expectedClientRequestId: uuidB, receiptId: 102, grnNumber: 'GRN-102' },
            { primaryStorage: localStore, legacyStorage: sessionB, locks: mockWebLocks }
        )
        assert.equal(finB.ok, true)

        const rawMarker = localStore.getItem(markerKey)
        const parsed = parseConfirmedMarkerData(rawMarker)
        assert.equal(parsed.ok, true)
        assert.equal(JSON.parse(rawMarker).version, 2)
        assert.equal(parsed.latestClientRequestId, uuidB)
        assert.equal(Object.keys(parsed.confirmedByUuid).length, 2)
        assert.equal(isUuidConfirmedInMarker(rawMarker, uuidA).confirmed, true, 'UUID A evidence must persist after UUID B confirms')
        assert.equal(isUuidConfirmedInMarker(rawMarker, uuidB).confirmed, true, 'UUID B evidence must be present')
        assert.equal(isUuidConfirmedInMarker(rawMarker, uuidC).confirmed, false, 'Unconfirmed UUID C must remain false')

        // Tab A returns with legacy uuidA in sessionStorage -> cleaned without copying to localStorage!
        const inspA = inspectCrossTabPendingActionSnapshot(ctx, { primaryStorage: localStore, legacyStorage: sessionA })
        assert.equal(inspA.status, 'legacy_already_confirmed')
        const migA = await migrateLegacyCrossTabSnapshot(ctx, { primaryStorage: localStore, legacyStorage: sessionA, locks: mockWebLocks })
        assert.equal(migA.ok, true)
        assert.equal(migA.action, 'cleaned_confirmed_legacy')
        assert.equal(localStore.getItem(snapKey), null, 'UUID A must NEVER resurrect to localStorage after UUID B confirmed')
        assert.equal(sessionA.getItem(snapKey), null, 'Confirmed UUID A legacy copy must be cleaned')

        // Unconfirmed UUID C in legacy sessionStorage is NOT deleted by marker containing A & B, and eagerly migrates under mutex!
        const sessionC = makeMemoryStorage()
        assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(uuidC), sessionC).ok, true)
        const migC = await migrateLegacyCrossTabSnapshot(ctx, { primaryStorage: localStore, legacyStorage: sessionC, locks: mockWebLocks })
        assert.equal(migC.ok, true)
        assert.equal(migC.action, 'migrated')
        assert.equal(loadPendingActionSnapshot(ctx, localStore)?.payload?.client_request_id, uuidC)

        // 2. Corrupt confirmation marker fails closed on merge (never overwrites or drops snapshot)
        const corruptLocal = makeMemoryStorage()
        const corruptSession = makeMemoryStorage()
        const uuidD = 'dddddddd-4444-4ddd-8ddd-dddddddddddd'
        corruptLocal.setItem(markerKey, '{bad-json')
        assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(uuidD), corruptLocal).ok, true)
        const finCorrupt = await finalizeConfirmedCreatePoGrSnapshot(
            ctx,
            { expectedClientRequestId: uuidD, receiptId: 103, grnNumber: 'GRN-103' },
            { primaryStorage: corruptLocal, legacyStorage: corruptSession, locks: mockWebLocks }
        )
        assert.equal(finCorrupt.ok, false)
        assert.equal(finCorrupt.reason, 'marker_write_failed')
        assert.equal(finCorrupt.snapshotPreserved, true)
        assert.equal(loadPendingActionSnapshot(ctx, corruptLocal)?.payload?.client_request_id, uuidD)

        for (const invalidMarker of [
            '',
            '{bad-json',
            JSON.stringify({ version: 2, latestClientRequestId: uuidD, confirmedByUuid: { [uuidD]: null } }),
            JSON.stringify({ version: 2, latestClientRequestId: uuidD, receiptId: 103, confirmedByUuid: {} }),
        ]) {
            const primaryStorage = makeMemoryStorage()
            const legacyStorage = makeMemoryStorage()
            const deps = { primaryStorage, legacyStorage, locks: mockWebLocks }
            primaryStorage.setItem(markerKey, invalidMarker)
            assert.equal(inspectCrossTabConfirmedMarker(ctx, deps).status, 'corrupt')

            const submit = (isRetry) => coordinateCreatePoGrSubmit(ctx, {
                payload: makeGrPayload(uuidD),
                expectedConfirmedMarker: invalidMarker,
                isRetry,
                onExecute: () => assert.fail('A corrupt marker must block POST'),
            }, deps)
            assert.equal((await submit(false)).reason, 'marker_corrupt')
            assert.equal(primaryStorage.getItem(snapKey), null)

            assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(uuidD), legacyStorage).ok, true)
            const legacyBefore = legacyStorage.getItem(snapKey)
            assert.equal((await migrateLegacyCrossTabSnapshot(ctx, deps)).reason, 'marker_corrupt')
            assert.equal(legacyStorage.getItem(snapKey), legacyBefore)

            assert.equal(savePendingActionSnapshot(ctx, makeGrPayload(uuidD), primaryStorage).ok, true)
            const localBefore = primaryStorage.getItem(snapKey)
            assert.equal((await submit(true)).reason, 'marker_corrupt')
            assert.equal(primaryStorage.getItem(snapKey), localBefore)
            assert.equal(primaryStorage.getItem(markerKey), invalidMarker)
        }

        const oldMarker = JSON.stringify({ clientRequestId: uuidA.toUpperCase(), receiptId: 101, grnNumber: 'GRN-101' })
        assert.equal(isUuidConfirmedInMarker(oldMarker, uuidA).confirmed, true)
    })
})

describe('Sprint 5 Fase 5 — Purchasing QC & Quarantine Separation Without Altering PO Progress', () => {
    it('separates unloading rejected, QC failed, Quarantine held, and released quantities per PO item', () => {
        const receipt = {
            id: 70,
            grn_number: 'GRN-28',
            status: 'completed',
            items: [{
                id: 701,
                purchase_order_item_id: 1001,
                item_description: 'Resin Polimer',
                quantity_rejected: '2.0000',
                unit: { code: 'kg', name: 'Kilogram' },
                details: [{
                    id: 7001,
                    is_stock_tracked: true,
                    qc_required: true,
                    quantity_accepted: '28.0000',
                    quantity_rejected: '2.0000',
                    quantity_released: '25.0000',
                    stock_allocations: [
                        { id: 1, warehouse_location_id: 30, stage: 'quarantine_held', quantity: '3.0000' },
                    ],
                }],
            }],
            qc_transfers: [{ id: 1, status: 'posted' }],
            qc_results: [{
                id: 1,
                status: 'posted',
                lines: [{ id: 1, goods_receipt_item_id: 701, quantity_passed: '25.0000', quantity_failed: '3.0000' }],
            }],
            stock_releases: [{ id: 1, status: 'posted', release_type: 'qc_putaway', is_qc_putaway: true }],
        }

        const map = summarizePurchaseOrderQcFromReceiptSummaries({
            101: { goods_receipts: [receipt] },
        })
        const row = map.get(1001)
        assert.equal(row.unloading_rejected_quantity, '2.0000')
        assert.equal(row.qc_failed_quantity, '3.0000')
        assert.equal(row.quarantine_held_quantity, '3.0000')
        assert.equal(row.released_quantity, '25.0000')
        assert.equal(row.has_qc_activity, true)

        const grQcStats = summarizePoGoodsReceiptQc(receipt)
        assert.equal(grQcStats.activePutawayCount, 1)
        assert.equal(grQcStats.quarantineDetailsCount, 1)
        assert.equal(grQcStats.hasActiveQcDocuments, true)

        const extracted = extractDetailFromReceipt(receipt, 7001)
        assert.equal(extracted.grn_number, 'GRN-28')
        assert.equal(extracted.item_description, 'Resin Polimer')
    })
})
