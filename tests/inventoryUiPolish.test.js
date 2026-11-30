import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { useDataTable } from '../src/composables/useDataTable.js'
import {
    formatGoodsReceiptQty,
    summarizeGoodsReceiptPhysicalByUnit,
} from '../src/utils/goodsReceiptDisplay.js'
import {
    parseQcQueueRouteQuery,
    buildQcQueueRouteQuery,
    parseEximQueueRouteQuery,
    buildEximQueueRouteQuery,
    buildPoGrDetailOriginQuery,
    canReadPurchaseOrderDetail,
    resolvePoGrBackTarget,
} from '../src/utils/poGoodsReceiptNavigation.js'

function makeAuthStore({
    id = 1,
    accountType = 'employee',
    isActive = true,
    companyId = 10,
    roles = [],
    permissions = [],
} = {}) {
    const roleNames = roles.map((r) => (typeof r === 'string' ? r : r?.name))
    const isSuper = roleNames.includes('Super Admin')
    const isAdmin = roleNames.includes('Admin')
    return {
        isAuthenticated: true,
        user: {
            id,
            account_type: accountType,
            roles: roleNames.map((name) => ({ name })),
            all_permissions: permissions,
            employee: { id, company_id: companyId, is_active: isActive },
        },
        profile: { id, company_id: companyId, is_active: isActive },
        hasPermission: (perm) => isSuper || isAdmin || permissions.includes(perm),
        hasStrictPermission: (perm) => isSuper || permissions.includes(perm),
    }
}

describe('useDataTable Error vs Empty & Contextual Retry', () => {
    it('tracks loadError on failure without marking hasLoaded true and retries active search, filters, and page', async () => {
        const calls = []
        let shouldFail = true

        const fetchFn = async (search, page, perPage, filters) => {
            calls.push({ search, page, perPage, filters })
            if (shouldFail) {
                const err = new Error('Network Error')
                err.response = { status: 500, data: { message: 'Server gagal merespons.' } }
                throw err
            }
            return {
                data: [],
                meta: { current_page: page, last_page: 2, total: 0, per_page: perPage, from: 0, to: 0 },
            }
        }

        const table = useDataTable(fetchFn, {
            immediate: false,
            debounceMs: 10,
            initialFilters: { status: 'completed', handover_status: 'pending_pickup' },
            errorMessage: 'Gagal memuat.',
        })

        table.searchQuery.value = 'GRN-05'
        table.filters.value.handover_status = 'handed_over'
        await new Promise((resolve) => setTimeout(resolve, 25))
        calls.length = 0

        await table.fetchData(2)

        assert.equal(table.hasLoaded.value, false)
        assert.equal(table.loadError.value, 'Server gagal merespons.')
        assert.equal(table.activePage.value, 2)
        assert.equal(table.items.value.length, 0)

        shouldFail = false
        await table.retry()

        assert.equal(calls.length, 2)
        assert.deepEqual(calls[1], {
            search: 'GRN-05',
            page: 2,
            perPage: 10,
            filters: { status: 'completed', handover_status: 'handed_over' },
        })
        assert.equal(table.hasLoaded.value, true)
        assert.equal(table.loadError.value, '')
        assert.deepEqual(table.items.value, [])
    })

    it('marks hasLoaded true only after a successful response', async () => {
        const table = useDataTable(async () => ({ data: [], meta: { total: 0 } }), {
            immediate: false,
        })
        assert.equal(table.hasLoaded.value, false)
        await table.fetchData(1)
        assert.equal(table.hasLoaded.value, true)
        assert.equal(table.loadError.value, '')
    })
})

describe('Goods Receipt Display Helpers (Units & Precision)', () => {
    it('formats quantities alongside item unit without float artifacts', () => {
        assert.equal(formatGoodsReceiptQty(100, { unit: { code: 'PCS', name: 'Pieces' } }), '100 PCS')
        assert.equal(formatGoodsReceiptQty('3.5000', { unit_name: 'DRUM' }), '3,5 DRUM')
        assert.equal(formatGoodsReceiptQty('12.3456', { unit: { code: 'KG' } }), '12,3456 KG')
    })

    it('groups accepted and rejected quantities per unit without mixing units', () => {
        const summary = summarizeGoodsReceiptPhysicalByUnit([
            { quantity_accepted: 10, quantity_rejected: 2, unit: { code: 'PCS' } },
            { quantity_accepted: 5, quantity_rejected: 0, unit: { code: 'PCS' } },
            { quantity_accepted: 2.5, quantity_rejected: 0.5, unit: { code: 'KG' } },
        ])

        assert.equal(summary.totalItems, 3)
        assert.equal(summary.groups.length, 2)
        assert.deepEqual(summary.groups[0], {
            unit: 'PCS',
            acceptedFormatted: '15 PCS',
            rejectedFormatted: '2 PCS',
            hasAccepted: true,
            hasRejected: true,
        })
        assert.deepEqual(summary.groups[1], {
            unit: 'KG',
            acceptedFormatted: '2,5 KG',
            rejectedFormatted: '0,5 KG',
            hasAccepted: true,
            hasRejected: true,
        })
    })
})

describe('PO Goods Receipt Back-Navigation & PO Access Resolution', () => {
    it('round-trips QC queue search, stage filter, location, page, and company through PO GR detail', () => {
        const originQuery = buildPoGrDetailOriginQuery('qc-queue', {
            companyId: 11,
            stage: 'qc_pending',
            warehouseLocationId: 14,
            search: 'ABS LOT-10',
            page: 3,
        })

        assert.deepEqual(originQuery, {
            from: 'qc-queue',
            stage: 'qc_pending',
            warehouse_location_id: '14',
            search: 'ABS LOT-10',
            page: '3',
            company_id: '11',
        })

        const superAdmin = makeAuthStore({ roles: ['Super Admin'] })
        const backTarget = resolvePoGrBackTarget({
            routeQuery: originQuery,
            receipt: { id: 91, purchase_order_id: 5 },
            authStore: superAdmin,
            fallbackCompanyId: 11,
        })

        assert.deepEqual(backTarget, {
            name: 'user.inventory.qc.queue',
            query: {
                stage: 'qc_pending',
                warehouse_location_id: '14',
                search: 'ABS LOT-10',
                page: '3',
                company_id: '11',
            },
        })

        const hydrated = parseQcQueueRouteQuery(backTarget.query)
        assert.deepEqual(hydrated, {
            stage: 'qc_pending',
            warehouseLocationId: '14',
            search: 'ABS LOT-10',
            page: 3,
            companyId: '11',
        })
    })

    it('round-trips Exim queue status, search, page, and company through PO GR detail', () => {
        const originQuery = buildPoGrDetailOriginQuery('exim-queue', {
            companyId: 12,
            status: 'assigned',
            search: 'BC-4.0',
            page: 2,
        })

        const superAdmin = makeAuthStore({ roles: ['Super Admin'] })
        const backTarget = resolvePoGrBackTarget({
            routeQuery: originQuery,
            receipt: { id: 92, purchase_order_id: 8 },
            authStore: superAdmin,
            fallbackCompanyId: 10,
        })

        assert.deepEqual(backTarget, {
            name: 'user.inventory.exim.customs-queue',
            query: {
                status: 'assigned',
                search: 'BC-4.0',
                page: '2',
                company_id: '12',
            },
        })

        const eximUser = makeAuthStore({ permissions: ['goods-receipts.customs.assign'] })
        assert.deepEqual(
            resolvePoGrBackTarget({ routeQuery: originQuery, receipt: { id: 92 }, authStore: eximUser }),
            {
                name: 'user.inventory.exim.customs-queue',
                query: { status: 'assigned', search: 'BC-4.0', page: '2' },
            },
        )

        const eximUrlQuery = buildEximQueueRouteQuery({
            companyId: 12,
            status: 'assigned',
            search: 'BC-4.0',
            page: 2,
        }, { isSuperAdmin: true })
        assert.deepEqual(parseEximQueueRouteQuery(eximUrlQuery), {
            status: 'assigned',
            search: 'BC-4.0',
            page: 2,
            companyId: '12',
        })
    })

    it('falls back safely by user permissions when origin is unauthorized or on direct link', () => {
        // Exim officer opens a shared link that had ?from=qc-queue -> must NOT route to QC queue
        const eximOnly = makeAuthStore({ permissions: ['goods-receipts.customs.assign'] })
        const backFromRevokedOrigin = resolvePoGrBackTarget({
            routeQuery: { from: 'qc-queue', stage: 'qc_pending', search: 'X' },
            receipt: { id: 91, purchase_order_id: 5 },
            authStore: eximOnly,
            fallbackCompanyId: 10,
        })
        assert.deepEqual(backFromRevokedOrigin, { name: 'user.inventory.exim.customs-queue', query: {} })
        assert.equal(canReadPurchaseOrderDetail(eximOnly), false)

        // QC inspector without PO access opens direct link
        const qcOnly = makeAuthStore({ permissions: ['goods-receipts.qc.read', 'goods-receipts.qc.inspect'] })
        assert.deepEqual(
            resolvePoGrBackTarget({ routeQuery: {}, receipt: { id: 91, purchase_order_id: 5 }, authStore: qcOnly }),
            { name: 'user.inventory.qc.queue', query: {} },
        )
        assert.equal(canReadPurchaseOrderDetail(qcOnly), false)

        // Warehouse stager without queue read or PO read opens direct link -> Inventory Hub
        const stagerOnly = makeAuthStore({ permissions: ['goods-receipts.qc.stage'] })
        assert.deepEqual(
            resolvePoGrBackTarget({ routeQuery: {}, receipt: { id: 91, purchase_order_id: 5 }, authStore: stagerOnly }),
            { name: 'user.inventory' },
        )

        // Purchasing user with rfq.read opens direct link -> PO Detail delivery tab
        const purchasingUser = makeAuthStore({ permissions: ['rfq.read', 'rfq.create'] })
        assert.equal(canReadPurchaseOrderDetail(purchasingUser), true)
        assert.deepEqual(
            resolvePoGrBackTarget({ routeQuery: {}, receipt: { id: 91, purchase_order_id: 5 }, authStore: purchasingUser }),
            { name: 'user.purchasing.orders.detail', params: { id: 5 }, query: { tab: 'delivery' } },
        )
    })
})
