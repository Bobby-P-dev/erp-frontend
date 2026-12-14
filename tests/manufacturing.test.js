import test from 'node:test'
import assert from 'node:assert/strict'

import {
    MANUFACTURING_BOM_PERMISSIONS,
    MANUFACTURING_WO_PERMISSIONS,
    canViewManufacturingBoms,
    canManageManufacturingBomDraft,
    canManageManufacturingBomStatus,
    canViewManufacturingWorkOrders,
    canManageManufacturingWorkOrderDraft,
    canManageManufacturingWorkOrderStatus,
    canLookupInventoryCatalog,
    normalizePaginatedResponse,
    BOM_PRODUCT_ITEM_TYPE,
    listManufacturingBoms,
    listCatalogStockItems,
} from '../src/services/manufacturingServices.js'
import api from '../src/services/api.js'

import {
    isInitialBomRevision,
    formatBomRevisionLabel,
    getBomActivateActionLabel,
    getBomConfirmActivateLabel,
    getBomRetireActionLabel,
    getBomConfirmRetireLabel,
    parseScaledDecimal4,
    normalizeDecimal4String,
    formatEditableDecimal,
    validateDecimal4Input,
    validateBomForm,
    buildBomCreatePayload,
    buildBomUpdatePayload,
    validateWorkOrderForm,
    buildWorkOrderCreatePayload,
    buildWorkOrderUpdatePayload,
    isUnknownManufacturingOutcome,
    isReplayAccessBlockedOutcome,
    shouldClearPendingCreateOnError,
    getPendingCreateStorageKey,
    savePendingCreate,
    acquirePendingCreate,
    markPendingCreateUncertain,
    loadPendingCreate,
    clearPendingCreate,
    mergeUniqueById,
    generateUuidV4,
    normalizeUuidV4,
} from '../src/utils/manufacturing.js'
import { formatStockQuantity, formatStockDelta } from '../src/utils/stockQuantity.js'

function makeAuth({ accountType = 'employee', permissions = [], roles = [] } = {}) {
    const permSet = new Set(permissions)
    const isSuperAdmin = roles.includes('Super Admin')
    return {
        user: {
            id: 10,
            account_type: accountType,
            roles: roles.map((name) => ({ name })),
            employee: accountType === 'employee' ? { id: 5, company_id: 1, name: 'Planner' } : null,
        },
        hasStrictPermission(p) {
            return isSuperAdmin || permSet.has(p)
        },
    }
}

function makeMemoryStorage() {
    const map = new Map()
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => { map.set(k, String(v)) },
        removeItem: (k) => { map.delete(k) },
        clear: () => { map.clear() },
    }
}

test('permission guards enforce view + action separation and exclude suppliers', () => {
    const supplier = makeAuth({ accountType: 'supplier', roles: ['Super Admin'] })
    assert.equal(canViewManufacturingBoms(supplier), false)
    assert.equal(canViewManufacturingWorkOrders(supplier), false)

    const bomViewer = makeAuth({ permissions: [MANUFACTURING_BOM_PERMISSIONS.view] })
    assert.equal(canViewManufacturingBoms(bomViewer), true)
    assert.equal(canManageManufacturingBomDraft(bomViewer), false)
    assert.equal(canManageManufacturingBomStatus(bomViewer), false)
    assert.equal(canViewManufacturingWorkOrders(bomViewer), false)

    const draftWithoutView = makeAuth({ permissions: [MANUFACTURING_BOM_PERMISSIONS.manageDraft] })
    assert.equal(canManageManufacturingBomDraft(draftWithoutView), false)

    const woOnly = makeAuth({ permissions: [MANUFACTURING_WO_PERMISSIONS.view] })
    assert.equal(canViewManufacturingWorkOrders(woOnly), true)
    assert.equal(canViewManufacturingBoms(woOnly), false)
    assert.equal(canLookupInventoryCatalog(woOnly), false)
    assert.equal(canManageManufacturingWorkOrderDraft(woOnly), false)
    assert.equal(canManageManufacturingWorkOrderStatus(woOnly), false)

    const fullPlanner = makeAuth({
        permissions: [
            MANUFACTURING_BOM_PERMISSIONS.view,
            MANUFACTURING_BOM_PERMISSIONS.manageDraft,
            MANUFACTURING_BOM_PERMISSIONS.manageStatus,
            MANUFACTURING_WO_PERMISSIONS.view,
            MANUFACTURING_WO_PERMISSIONS.manageDraft,
            MANUFACTURING_WO_PERMISSIONS.manageStatus,
            'warehouse-master.read',
        ],
    })
    assert.equal(canManageManufacturingBomDraft(fullPlanner), true)
    assert.equal(canManageManufacturingBomStatus(fullPlanner), true)
    assert.equal(canManageManufacturingWorkOrderDraft(fullPlanner), true)
    assert.equal(canManageManufacturingWorkOrderStatus(fullPlanner), true)
    assert.equal(canLookupInventoryCatalog(fullPlanner), true)
})

test('exact decimal scale 4 validation enforces positive, max 4 decimals, overflow, and allows_fraction', () => {
    assert.equal(parseScaledDecimal4('4.0000'), 40000n)
    assert.equal(normalizeDecimal4String('10'), '10.0000')
    assert.equal(normalizeDecimal4String('4.25'), '4.2500')
    assert.equal(parseScaledDecimal4('0'), null)
    assert.equal(parseScaledDecimal4('-1.0000'), null)
    assert.equal(parseScaledDecimal4('1.12345'), null)
    assert.equal(parseScaledDecimal4('999999999999999.0000'), null)

    assert.equal(validateDecimal4Input('10.0000', { allowsFraction: false }), null)
    assert.notEqual(validateDecimal4Input('10.5000', { allowsFraction: false }), null)
    assert.equal(validateDecimal4Input('4.2500', { allowsFraction: true }), null)
})

test('BOM quantity display formatter trims trailing zeros with comma decimals while preserving canonical API payloads', () => {
    assert.equal(formatStockQuantity('10.0000'), '10')
    assert.equal(formatStockQuantity('10.5000'), '10,5')
    assert.equal(formatStockQuantity('10.0500'), '10,05')
    assert.equal(formatStockQuantity('10.0050'), '10,005')
    assert.equal(formatStockQuantity('0.0001'), '0,0001')
    assert.equal(formatStockQuantity('0.0000'), '0')
    assert.equal(formatStockQuantity('10.0000', 'PCS'), '10 PCS')
    assert.equal(formatStockQuantity('10.5000', 'KG'), '10,5 KG')
    assert.equal(formatStockQuantity('99999999999999.9999'), '99.999.999.999.999,9999')
    assert.equal(formatStockDelta('10.5000', 'KG'), '+10,5 KG')
    assert.equal(formatStockDelta('-10.5000', 'KG'), '-10,5 KG')
    assert.equal(formatStockDelta('0.0000', 'KG'), '0 KG')

    // Editable decimal formatting (no thousand separators, empty for null/undefined/blank)
    assert.equal(formatEditableDecimal('10.0000'), '10')
    assert.equal(formatEditableDecimal('10.5000'), '10,5')
    assert.equal(formatEditableDecimal('10.0050'), '10,005')
    assert.equal(formatEditableDecimal('0.0001'), '0,0001')
    assert.equal(formatEditableDecimal('0.0000'), '0')
    assert.equal(formatEditableDecimal('1250.5000'), '1250,5')
    assert.equal(formatEditableDecimal(null), '')
    assert.equal(formatEditableDecimal(''), '')

    // Comma and dot decimal inputs produce identical canonical payloads; invalid inputs remain rejected
    assert.equal(normalizeDecimal4String('10,5'), '10.5000')
    assert.equal(normalizeDecimal4String('10.5'), '10.5000')
    assert.equal(normalizeDecimal4String('10,005'), '10.0050')
    assert.equal(normalizeDecimal4String('0,0001'), '0.0001')
    assert.notEqual(validateDecimal4Input('10,5', { allowsFraction: false }), null)
    assert.notEqual(validateDecimal4Input('', { allowsFraction: true }), null)
    assert.notEqual(validateDecimal4Input('10,12345', { allowsFraction: true }), null)
    assert.notEqual(validateDecimal4Input('1.000,5', { allowsFraction: true }), null)
    assert.equal(validateDecimal4Input('10,5', { allowsFraction: true }), null)

    const stockItemsById = new Map([
        [1, { id: 1, stock_unit_id: 10, allows_fraction: false }],
        [2, { id: 2, stock_unit_id: 11, allows_fraction: true }],
    ])
    const formDot = {
        product_stock_item_id: '1',
        product_unit_id: '10',
        base_output_quantity: '10',
        note: 'Fractional ingredient BOM',
        lines: [
            { component_stock_item_id: '2', unit_id: '11', quantity: '10.5' },
        ],
    }
    const formComma = {
        ...formDot,
        lines: [
            { component_stock_item_id: '2', unit_id: '11', quantity: '10,5' },
        ],
    }
    assert.equal(validateBomForm(formDot, { stockItemsById }).isValid, true)
    assert.equal(validateBomForm(formComma, { stockItemsById }).isValid, true)
    const uuid = generateUuidV4()
    const createPayloadDot = buildBomCreatePayload(formDot, uuid)
    const createPayloadComma = buildBomCreatePayload(formComma, uuid)
    assert.deepEqual(createPayloadComma, createPayloadDot)
    assert.equal(createPayloadComma.base_output_quantity, '10.0000')
    assert.equal(createPayloadComma.lines[0].quantity, '10.5000')
    const updatePayload = buildBomUpdatePayload(formComma, 1)
    assert.equal(updatePayload.base_output_quantity, '10.0000')
    assert.equal(updatePayload.lines[0].quantity, '10.5000')
})

test('BOM form validator detects duplicates, self-component, unit mismatch, and whole-unit fraction', () => {
    const stockItemsById = new Map([
        [1, { id: 1, stock_unit_id: 10, allows_fraction: false }],
        [2, { id: 2, stock_unit_id: 11, allows_fraction: true }],
        [3, { id: 3, stock_unit_id: 10, allows_fraction: false }],
    ])

    const invalid = validateBomForm({
        product_stock_item_id: '1',
        product_unit_id: '10',
        base_output_quantity: '10.5',
        lines: [
            { component_stock_item_id: '1', unit_id: '10', quantity: '1' },
            { component_stock_item_id: '2', unit_id: '10', quantity: '4.0000' },
            { component_stock_item_id: '2', unit_id: '11', quantity: '1.0000' },
        ],
    }, { stockItemsById })

    assert.equal(invalid.isValid, false)
    assert.ok(invalid.errors.base_output_quantity)
    assert.ok(invalid.lineErrors[0].component_stock_item_id)
    assert.ok(invalid.lineErrors[1].unit_id)
    assert.ok(invalid.lineErrors[2].component_stock_item_id)

    const validForm = {
        product_stock_item_id: '1',
        product_unit_id: '10',
        base_output_quantity: '10',
        note: '  Pilot 10 unit ',
        lines: [
            { component_stock_item_id: '2', unit_id: '11', quantity: '4' },
            { component_stock_item_id: '3', unit_id: '10', quantity: '20' },
        ],
    }
    const valid = validateBomForm(validForm, { stockItemsById })
    assert.equal(valid.isValid, true)

    const uuid = generateUuidV4()
    const createPayload = buildBomCreatePayload(validForm, uuid)
    assert.equal(createPayload.client_request_id, normalizeUuidV4(uuid))
    assert.equal(createPayload.base_output_quantity, '10.0000')
    assert.equal(createPayload.note, 'Pilot 10 unit')
    assert.deepEqual(createPayload.lines, [
        { component_stock_item_id: 2, unit_id: 11, quantity: '4.0000' },
        { component_stock_item_id: 3, unit_id: 10, quantity: '20.0000' },
    ])

    const updatePayload = buildBomUpdatePayload(validForm, 3)
    assert.equal(updatePayload.expected_version, 3)
    assert.equal(updatePayload.lines.length, 2)
})

test('Work Order form validator and payload builders preserve scale-4 decimal strings', () => {
    const activeBom = { id: 5, status: 'active', product_stock_item: { allows_fraction: false } }
    const retiredBom = { id: 4, status: 'retired', product_stock_item: { allows_fraction: false } }

    const bad = validateWorkOrderForm({ bom_id: '4', warehouse_id: '1', target_quantity: '25.5' }, { selectedBom: retiredBom })
    assert.equal(bad.isValid, false)
    assert.ok(bad.errors.bom_id)
    assert.ok(bad.errors.target_quantity)

    const goodForm = { bom_id: '5', warehouse_id: '2', target_quantity: '25', note: 'Batch A' }
    assert.equal(validateWorkOrderForm(goodForm, { selectedBom: activeBom }).isValid, true)

    const uuid = generateUuidV4()
    const createPayload = buildWorkOrderCreatePayload(goodForm, uuid)
    assert.equal(createPayload.client_request_id, uuid)
    assert.equal(createPayload.bom_id, 5)
    assert.equal(createPayload.warehouse_id, 2)
    assert.equal(createPayload.target_quantity, '25.0000')

    const updatePayload = buildWorkOrderUpdatePayload(goodForm, 2)
    assert.equal(updatePayload.expected_version, 2)
    assert.equal(updatePayload.target_quantity, '25.0000')
})

test('pending create recovery scopes by user, company, and kind, and handles unknown vs definitive outcomes', () => {
    const storage = makeMemoryStorage()
    const uuid = generateUuidV4()
    const payload = { client_request_id: uuid, bom_id: 5, warehouse_id: 1, target_quantity: '25.0000', note: null }

    assert.equal(getPendingCreateStorageKey(10, 1, 'work_order'), 'inventory.manufacturing.pendingCreate.v1:u10:c1:work_order')
    assert.equal(getPendingCreateStorageKey(10, 1, 'invalid'), null)

    savePendingCreate(10, 1, 'work_order', payload, { storage })
    const loaded = loadPendingCreate(10, 1, 'work_order', { storage })
    assert.equal(loaded.clientRequestId, uuid)
    assert.equal(loaded.payload.target_quantity, '25.0000')

    // Isolated from other company, user, or kind
    assert.equal(loadPendingCreate(10, 2, 'work_order', { storage }), null)
    assert.equal(loadPendingCreate(11, 1, 'work_order', { storage }), null)
    assert.equal(loadPendingCreate(10, 1, 'bom', { storage }), null)

    // Mismatched UUID guard does not clear active pending create
    assert.equal(clearPendingCreate(10, 1, 'work_order', { expectedClientRequestId: generateUuidV4(), storage }), false)
    assert.ok(loadPendingCreate(10, 1, 'work_order', { storage }))

    // Matching UUID clears cleanly
    assert.equal(clearPendingCreate(10, 1, 'work_order', { expectedClientRequestId: uuid, storage }), true)
    assert.equal(loadPendingCreate(10, 1, 'work_order', { storage }), null)

    // Unknown outcomes (network, 500, 408) vs definitive (403, 404, 409, 422)
    assert.equal(isUnknownManufacturingOutcome({ isNetworkError: true, status: null }), true)
    assert.equal(isUnknownManufacturingOutcome({ isNetworkError: false, status: 503 }), true)
    assert.equal(isUnknownManufacturingOutcome({ isNetworkError: false, status: 408 }), true)
    assert.equal(isUnknownManufacturingOutcome({ isNetworkError: false, status: 409 }), false)
    assert.equal(isUnknownManufacturingOutcome({ isNetworkError: false, status: 422 }), false)
    assert.equal(isUnknownManufacturingOutcome({ isNetworkError: false, status: 403 }), false)
})

test('acquirePendingCreate blocks overwriting active/uncertain pending with a new UUID and mergeUniqueById deduplicates options', () => {
    const storage = makeMemoryStorage()
    const uuid1 = generateUuidV4()
    const uuid2 = generateUuidV4()
    const payload1 = { client_request_id: uuid1, bom_id: 1, warehouse_id: 1, target_quantity: '10.0000', note: null }
    const payload2 = { client_request_id: uuid2, bom_id: 1, warehouse_id: 1, target_quantity: '10.0000', note: null }

    const first = acquirePendingCreate(10, 1, 'work_order', payload1, { storage })
    assert.equal(first.acquired, true)
    assert.equal(first.record.clientRequestId, uuid1)

    markPendingCreateUncertain(10, 1, 'work_order', uuid1, { storage })

    // Second attempt with a different UUID MUST NOT overwrite uuid1
    const second = acquirePendingCreate(10, 1, 'work_order', payload2, { storage })
    assert.equal(second.acquired, false)
    assert.equal(second.existing.clientRequestId, uuid1)
    assert.equal(second.existing.state, 'uncertain')
    assert.equal(loadPendingCreate(10, 1, 'work_order', { storage }).clientRequestId, uuid1)

    // Exact same UUID reuse is allowed
    const reuse = acquirePendingCreate(10, 1, 'work_order', payload1, { storage })
    assert.equal(reuse.acquired, true)
    assert.equal(reuse.reused, true)

    // mergeUniqueById merges paginated BOM pages without duplicates
    const merged = mergeUniqueById([{ id: 1, revision: 1 }, { id: 2, revision: 1 }], [{ id: 2, revision: 1 }, { id: 101, revision: 1 }])
    assert.deepEqual(merged.map((b) => b.id), [1, 2, 101])
})

test('normalizePaginatedResponse normalizes meta and links consistently', () => {
    const res = normalizePaginatedResponse({
        data: [{ id: 1 }],
        meta: { current_page: 2, last_page: 3, per_page: 10, total: 21, from: 11, to: 11 },
        links: { next: '/api/v1/inventory/companies/1/boms?status=active&page=3' },
    })
    assert.equal(res.data.length, 1)
    assert.equal(res.meta.current_page, 2)
    assert.equal(res.meta.last_page, 3)
    assert.equal(res.meta.total, 21)
    assert.match(res.links.next, /status=active/)
})

test('acquirePendingCreate fails safely without record on QuotaExceededError or unreadable storage', () => {
    const uuid = generateUuidV4()
    const payload = { client_request_id: uuid, bom_id: 5, warehouse_id: 1, target_quantity: '10.0000', note: null }

    const quotaStorage = {
        getItem() { return null },
        setItem() {
            const err = new Error('QuotaExceededError')
            err.name = 'QuotaExceededError'
            throw err
        },
        removeItem() {},
    }

    const failed = acquirePendingCreate(10, 1, 'work_order', payload, { storage: quotaStorage })
    assert.equal(failed.acquired, false)
    assert.equal(failed.record, null)
    assert.equal(failed.existing, null)
    assert.equal(failed.reason, 'storage_failed')

    const unreadableStorage = {
        getItem() { throw new Error('SecurityError') },
        setItem() {},
        removeItem() {},
    }
    const unavailable = acquirePendingCreate(10, 1, 'bom', payload, { storage: unreadableStorage })
    assert.equal(unavailable.acquired, false)
    assert.equal(unavailable.record, null)
    assert.equal(unavailable.reason, 'storage_unavailable')

    // Missing scope (null userId) must also refuse acquisition
    const missingScope = acquirePendingCreate(null, 1, 'bom', payload, { storage: makeMemoryStorage() })
    assert.equal(missingScope.acquired, false)
    assert.equal(missingScope.record, null)
    assert.equal(missingScope.reason, 'storage_unavailable')
})

test('shouldClearPendingCreateOnError preserves pending on replay 403/404 and clears only definitive first-attempt rejections', () => {
    // First attempt (no prior unconfirmed attempt): 4xx (non-408) clears pending, 5xx/408/network preserves
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: false, status: 422 }, { hasPriorUncertainAttempt: false }), true)
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: false, status: 403 }, { hasPriorUncertainAttempt: false }), true)
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: false, status: 404 }, { hasPriorUncertainAttempt: false }), true)
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: false, status: 409 }, { hasPriorUncertainAttempt: false }), true)
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: false, status: 503 }, { hasPriorUncertainAttempt: false }), false)
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: false, status: 408 }, { hasPriorUncertainAttempt: false }), false)
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: true, status: null }, { hasPriorUncertainAttempt: false }), false)

    // Replay after uncertain initial create: MUST NEVER auto-clear on 404, 403, 409, 422, 503, or network error
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: false, status: 404 }, { hasPriorUncertainAttempt: true }), false)
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: false, status: 403 }, { hasPriorUncertainAttempt: true }), false)
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: false, status: 409 }, { hasPriorUncertainAttempt: true }), false)
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: false, status: 422 }, { hasPriorUncertainAttempt: true }), false)
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: false, status: 503 }, { hasPriorUncertainAttempt: true }), false)
    assert.equal(shouldClearPendingCreateOnError({ isNetworkError: true, status: null }, { hasPriorUncertainAttempt: true }), false)

    // Access-blocked helper specifically identifies 403 and 404
    assert.equal(isReplayAccessBlockedOutcome({ status: 403 }), true)
    assert.equal(isReplayAccessBlockedOutcome({ status: 404 }), true)
    assert.equal(isReplayAccessBlockedOutcome({ status: 422 }), false)
    assert.equal(isReplayAccessBlockedOutcome({ status: 503 }), false)
})

test('listCatalogStockItems forwards item_type, search, pagination, and AbortSignal while filtering unknown params', async () => {
    assert.equal(BOM_PRODUCT_ITEM_TYPE, 'Finished Goods')

    const originalGet = api.get
    const calls = []
    api.get = async (url, config) => {
        calls.push({ url, config })
        return {
            data: {
                data: [
                    {
                        id: 42,
                        item: { id: 9, code: 'FG-ZERO', name: 'Panel Nol', item_type: 'Finished Goods' },
                        unit: { id: 1, code: 'PCS', name: 'Pieces' },
                        allows_fraction: false,
                    },
                ],
                meta: { current_page: 2, last_page: 3, per_page: 25, total: 60, from: 26, to: 50 },
                links: {},
            },
        }
    }

    try {
        const controller = new AbortController()
        const res = await listCatalogStockItems(
            7,
            { search: 'FG', item_type: BOM_PRODUCT_ITEM_TYPE, page: 2, per_page: 25, disallowed: 'x' },
            { signal: controller.signal },
        )

        assert.equal(calls.length, 1)
        assert.equal(calls[0].url, '/api/v1/inventory/companies/7/stock-items')
        assert.deepEqual(calls[0].config.params, {
            search: 'FG',
            item_type: 'Finished Goods',
            page: 2,
            per_page: 25,
        })
        assert.equal(calls[0].config.signal, controller.signal)
        assert.equal(res.data[0].stock_unit_id, 1)
        assert.equal(res.data[0].stock_unit.code, 'PCS')
        assert.equal(res.data[0].item.item_type, 'Finished Goods')
        assert.equal(res.meta.current_page, 2)
        assert.equal(res.meta.last_page, 3)
    } finally {
        api.get = originalGet
    }
})

test('BOM revision labels map revision 1 to BOM Awal and revision >= 2 to Revisi N', () => {
    assert.equal(isInitialBomRevision(1), true)
    assert.equal(isInitialBomRevision('1'), true)
    assert.equal(isInitialBomRevision(2), false)
    assert.equal(isInitialBomRevision(null), false)

    assert.equal(formatBomRevisionLabel(1), 'BOM Awal')
    assert.equal(formatBomRevisionLabel('1'), 'BOM Awal')
    assert.equal(formatBomRevisionLabel(2), 'Revisi 2')
    assert.equal(formatBomRevisionLabel(12), 'Revisi 12')
    assert.equal(formatBomRevisionLabel(0), '-')
    assert.equal(formatBomRevisionLabel(null), '-')

    assert.equal(getBomActivateActionLabel(1), 'Aktifkan BOM')
    assert.equal(getBomActivateActionLabel(2), 'Aktifkan Revisi')
    assert.equal(getBomConfirmActivateLabel(1), 'Ya, Aktifkan BOM')
    assert.equal(getBomConfirmActivateLabel(2), 'Ya, Aktifkan Revisi')
    assert.equal(getBomRetireActionLabel(1), 'Hentikan BOM')
    assert.equal(getBomRetireActionLabel(2), 'Hentikan Revisi')
    assert.equal(getBomConfirmRetireLabel(1), 'Ya, Hentikan BOM')
    assert.equal(getBomConfirmRetireLabel(2), 'Ya, Hentikan Revisi')
})

test('listManufacturingBoms forwards AbortSignal and product_stock_item_id without status filter for full history lookup', async () => {
    const originalGet = api.get
    const calls = []
    api.get = async (url, config) => {
        calls.push({ url, config })
        return {
            data: {
                data: [{ id: 15, revision: 1, status: 'retired', version: 3 }],
                meta: { current_page: 1, last_page: 1, per_page: 1, total: 1, from: 1, to: 1 },
                links: {},
            },
        }
    }

    try {
        const controller = new AbortController()
        const res = await listManufacturingBoms(
            4,
            { product_stock_item_id: 99, per_page: 1, extra: 'ignored' },
            { signal: controller.signal },
        )

        assert.equal(calls.length, 1)
        assert.equal(calls[0].url, '/api/v1/inventory/companies/4/boms')
        assert.deepEqual(calls[0].config.params, {
            product_stock_item_id: 99,
            per_page: 1,
        })
        assert.equal(calls[0].config.signal, controller.signal)
        assert.equal(res.meta.total, 1)
        assert.equal(res.data[0].status, 'retired')
    } finally {
        api.get = originalGet
    }
})
