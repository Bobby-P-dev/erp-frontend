import test from 'node:test'
import assert from 'node:assert/strict'
import {
    canManageStockRegistration,
    extractStockRegistrationError,
    findRegisteredStockItem,
    formatCompanyOption,
    isAbortLikeError,
    isFinishedGoodsItem,
    isInternalSuperAdmin,
    isPcsUnitCode,
    mergeCompanyOptions,
    mergeUnitOptions,
    resolveConfirmedTargetCompany,
    resolveInitialStockUnitId,
    resolveOwnCompany,
} from '../src/utils/stockItemRegistration.js'

test('isFinishedGoodsItem only accepts saved Finished Goods SKUs', () => {
    assert.equal(isFinishedGoodsItem({ id: 10, code: 'FG-01', item_type: 'Finished Goods' }), true)
    assert.equal(isFinishedGoodsItem({ id: '10', code: 'FG-01', item_type: 'Finished Goods' }), true)
    assert.equal(isFinishedGoodsItem({ id: null, code: 'FG-01', item_type: 'Finished Goods' }), false)
    assert.equal(isFinishedGoodsItem({ id: 0, code: 'FG-01', item_type: 'Finished Goods' }), false)
    assert.equal(isFinishedGoodsItem({ id: 11, code: 'RM-01', item_type: 'Raw Material' }), false)
    assert.equal(isFinishedGoodsItem({ id: 12, code: 'CS-01', item_type: 'Consumable' }), false)
    assert.equal(isFinishedGoodsItem({ id: 13, code: 'SV-01', item_type: 'Service' }), false)
    assert.equal(isFinishedGoodsItem(null), false)
})

test('permission and internal super admin checks enforce internal employee and warehouse-master.manage', () => {
    const manager = {
        user: {
            employee: { id: 1, company_id: 2, company: { id: 2, code: 'CMP-B', name: 'PT Bravo' } },
            roles: [{ name: 'Warehouse Admin' }],
            all_permissions: ['warehouse-master.manage', 'warehouse-master.read'],
        },
        hasStrictPermission: (perm) => perm === 'warehouse-master.manage',
    }
    assert.equal(canManageStockRegistration(manager), true)
    assert.equal(isInternalSuperAdmin(manager), false)
    assert.deepEqual(resolveOwnCompany(manager), { id: 2, code: 'CMP-B', name: 'PT Bravo' })

    const readerOnly = {
        user: {
            employee: { id: 2, company_id: 2 },
            roles: [{ name: 'Viewer' }],
            all_permissions: ['warehouse-master.read'],
        },
        hasStrictPermission: () => false,
    }
    assert.equal(canManageStockRegistration(readerOnly), false)

    const superAdmin = {
        user: {
            employee: { id: 3, company_id: 1, company: { id: 1, code: 'CMP-A', name: 'PT Alpha' } },
            roles: [{ name: 'Super Admin' }],
            all_permissions: ['warehouse-master.manage'],
        },
        hasStrictPermission: () => true,
    }
    assert.equal(canManageStockRegistration(superAdmin), true)
    assert.equal(isInternalSuperAdmin(superAdmin), true)

    const nonInternalSuperAdmin = {
        user: {
            roles: [{ name: 'Super Admin' }],
            all_permissions: ['warehouse-master.manage'],
        },
        hasStrictPermission: () => true,
    }
    assert.equal(canManageStockRegistration(nonInternalSuperAdmin), false)
    assert.equal(isInternalSuperAdmin(nonInternalSuperAdmin), false)

    const supplier = {
        user: {
            account_type: 'supplier',
            supplier_id: 99,
            roles: [{ name: 'Super Admin' }],
            all_permissions: ['warehouse-master.manage'],
        },
        hasStrictPermission: () => true,
    }
    assert.equal(canManageStockRegistration(supplier), false)
    assert.equal(isInternalSuperAdmin(supplier), false)
})

test('findRegisteredStockItem matches exact data[].item.id across pagination and ignores similar codes', async () => {
    const calls = []
    const fetchPage = async (companyId, params) => {
        calls.push({ companyId, ...params })
        if (params.page === 1) {
            return {
                data: [
                    { id: 101, item: { id: 500, code: 'FG-010', name: 'Panel 10' }, unit: { id: 1, code: 'PCS' }, allows_fraction: false },
                    { id: 102, item: { id: 501, code: 'FG-011', name: 'Panel 11' }, unit: { id: 1, code: 'PCS' }, allows_fraction: false },
                ],
                meta: { current_page: 1, last_page: 2 },
            }
        }
        return {
            data: [
                { id: 205, item: { id: 50, code: 'FG-01', name: 'Panel 01' }, unit: { id: 2, code: 'SET', name: 'Set' }, allows_fraction: true },
            ],
            meta: { current_page: 2, last_page: 2 },
        }
    }

    const result = await findRegisteredStockItem(7, { id: 50, code: 'FG-01' }, fetchPage)
    assert.equal(result.found, true)
    assert.equal(result.stockItem.id, 205)
    assert.equal(result.pagesScanned, 2)
    assert.deepEqual(calls, [
        { companyId: 7, search: 'FG-01', page: 1 },
        { companyId: 7, search: 'FG-01', page: 2 },
    ])
})

test('findRegisteredStockItem returns unregistered only after scanning all pages successfully', async () => {
    const fetchPage = async (_companyId, params) => ({
        data: [
            { id: 300 + params.page, item: { id: 900 + params.page, code: `FG-01-${params.page}` } },
        ],
        meta: { current_page: params.page, last_page: 2 },
    })

    const result = await findRegisteredStockItem(3, { id: 50, code: 'FG-01' }, fetchPage)
    assert.equal(result.found, false)
    assert.equal(result.stockItem, null)
    assert.equal(result.pagesScanned, 2)
})

test('findRegisteredStockItem propagates errors and respects AbortSignal instead of returning unregistered', async () => {
    await assert.rejects(
        () => findRegisteredStockItem(3, { id: 50, code: 'FG-01' }, async () => {
            const err = new Error('Server error')
            err.response = { status: 500, data: { message: 'Internal Server Error' } }
            throw err
        }),
        /Server error/
    )

    const controller = new AbortController()
    controller.abort()
    await assert.rejects(
        () => findRegisteredStockItem(3, { id: 50, code: 'FG-01' }, async () => ({ data: [] }), { signal: controller.signal }),
        (err) => isAbortLikeError(err)
    )
})

test('PCS detection, unit option merging, and initial stock unit preselection work as expected', () => {
    assert.equal(isPcsUnitCode('PCS'), true)
    assert.equal(isPcsUnitCode(' pcs '), true)
    assert.equal(isPcsUnitCode('KG'), false)

    const options = mergeUnitOptions(
        [{ id: 1, code: 'KG', name: 'Kilogram' }],
        { id: 77, unit_id: 2, unit: { id: 2, code: 'PCS', name: 'Pieces' } },
        null
    )
    assert.equal(options.length, 2)
    assert.equal(resolveInitialStockUnitId({ id: 77, unit_id: 2 }, options), 2)
    assert.equal(resolveInitialStockUnitId({ id: 78, unit_id: 999 }, options), '')
})

test('extractStockRegistrationError distinguishes 422 config conflict, 422 validation, 403, and 404', () => {
    const conflict = extractStockRegistrationError({
        response: {
            status: 422,
            data: {
                message: 'Item ini sudah terdaftar dengan pengaturan stok yang berbeda.',
                errors: {
                    stock_unit_id: ['Item ini sudah terdaftar dengan pengaturan stok yang berbeda.'],
                },
            },
        },
    })
    assert.equal(conflict.status, 422)
    assert.equal(conflict.isConfigConflict, true)
    assert.equal(conflict.fieldErrors.stock_unit_id, 'Item ini sudah terdaftar dengan pengaturan stok yang berbeda.')

    const pcsError = extractStockRegistrationError({
        response: {
            status: 422,
            data: {
                message: 'The given data was invalid.',
                errors: {
                    allows_fraction: ['Satuan pcs harus bilangan bulat.'],
                },
            },
        },
    })
    assert.equal(pcsError.status, 422)
    assert.equal(pcsError.isConfigConflict, false)
    assert.equal(pcsError.fieldErrors.allows_fraction, 'Satuan pcs harus bilangan bulat.')

    const forbidden = extractStockRegistrationError({ response: { status: 403, data: {} } })
    assert.equal(forbidden.status, 403)
    assert.match(forbidden.message, /Akses ditolak/i)

    const notFound = extractStockRegistrationError({ response: { status: 404, data: {} } })
    assert.equal(notFound.status, 404)
    assert.match(notFound.message, /tidak ditemukan/i)
})

test('mergeCompanyOptions preserves selected company beyond initial 5 results without duplicates', () => {
    const initialFive = [
        { id: 1, code: 'CMP-01', name: 'PT Satu' },
        { id: 2, code: 'CMP-02', name: 'PT Dua' },
        { id: 3, code: 'CMP-03', name: 'PT Tiga' },
        { id: 4, code: 'CMP-04', name: 'PT Empat' },
        { id: 5, code: 'CMP-05', name: 'PT Lima' },
    ]
    const sixth = { id: 6, code: 'CMP-06', name: 'PT Enam Nusantara' }

    const merged = mergeCompanyOptions(initialFive, sixth)
    assert.equal(merged.length, 6)
    assert.equal(merged[5].value, 6)
    assert.equal(merged[5].label, 'PT Enam Nusantara (CMP-06)')

    const deduped = mergeCompanyOptions([sixth], sixth)
    assert.equal(deduped.length, 1)
    assert.equal(formatCompanyOption({ id: 7, code: '', name: 'PT Tujuh' }).label, 'PT Tujuh')
})

test('resolveConfirmedTargetCompany blocks Super Admin silent fallback on error/loading and enforces confirmed target', () => {
    const own = { id: 1, code: 'CMP-01', name: 'PT Satu' }
    const company6 = { id: 6, code: 'CMP-06', name: 'PT Enam Nusantara' }

    // Operator uses own company when selected matches
    assert.deepEqual(
        resolveConfirmedTargetCompany({
            isSuperAdmin: false,
            ownCompany: own,
            selectedCompanyId: 1,
        }),
        own
    )
    // Operator cannot target a different company
    assert.equal(
        resolveConfirmedTargetCompany({
            isSuperAdmin: false,
            ownCompany: own,
            selectedCompanyId: 6,
        }),
        null
    )

    // Super Admin blocked when companiesError or companiesLoading is set (even if ownCompany exists)
    assert.equal(
        resolveConfirmedTargetCompany({
            isSuperAdmin: true,
            ownCompany: own,
            selectedCompanyId: 1,
            selectedCompanyRecord: own,
            companies: [own],
            companiesError: 'Daftar perusahaan gagal dimuat.',
        }),
        null
    )
    assert.equal(
        resolveConfirmedTargetCompany({
            isSuperAdmin: true,
            ownCompany: own,
            selectedCompanyId: 1,
            selectedCompanyRecord: own,
            companies: [own],
            companiesLoading: true,
        }),
        null
    )
    // Super Admin blocked when selectedCompanyId is not backed by a confirmed company record
    assert.equal(
        resolveConfirmedTargetCompany({
            isSuperAdmin: true,
            ownCompany: own,
            selectedCompanyId: 1,
            selectedCompanyRecord: null,
            companies: [],
        }),
        null
    )
    // Super Admin allowed once confirmed company is selected (even if not in current search page)
    assert.deepEqual(
        resolveConfirmedTargetCompany({
            isSuperAdmin: true,
            ownCompany: own,
            selectedCompanyId: 6,
            selectedCompanyRecord: company6,
            companies: [own],
        }),
        company6
    )
})
