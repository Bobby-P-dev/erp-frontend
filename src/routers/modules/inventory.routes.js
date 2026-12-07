import { useAuthStore } from '../../stores/auth.js'
import {
    STOCK_PERMISSIONS,
    canAccessStockWorkspace,
    canEnterStockWorkspaceRoute,
    hasStockPermission,
} from '../../services/stockInventoryServices.js'
import {
    canCreatePoGoodsReceipt,
    canReadPoGoodsReceipt,
    canReadCustomsQueue,
    canReadQcQueue,
} from '../../services/poGoodsReceiptServices.js'
import {
    canViewManufacturingBoms,
    canViewManufacturingWorkOrders,
} from '../../services/manufacturingServices.js'

const requireStockWorkspaceEntry = () => () => {
    const auth = useAuthStore()
    if (!canEnterStockWorkspaceRoute(auth)) {
        return { name: 'user.dashboard' }
    }
}

const requireStockAccess = (extraPermissions = []) => () => {
    const auth = useAuthStore()
    if (!canAccessStockWorkspace(auth)) {
        return { name: 'user.dashboard' }
    }
    if (extraPermissions.some((permission) => !hasStockPermission(auth, permission))) {
        return { name: 'user.inventory.stock' }
    }
}

const requirePoGrGuard = (checker) => () => {
    const auth = useAuthStore()
    if (!checker(auth)) {
        return { name: 'user.dashboard' }
    }
}

export const inventoryRoutes = [
    {
        path: '/inventory',
        component: () => import('../../layouts/UserLayouts.vue'),
        meta: {
            requiresAuth: true,
        },
        children: [
            {
                path: '',
                name: 'user.inventory',
                component: () => import('../../views/inventory/InventoryHomeView.vue'),
                meta: { requiresAuth: true, title: 'Gudang & Persediaan (Inventory)' },
            },
            {
                path: 'goods-receipts',
                name: 'user.inventory.goods-receipts',
                alias: '/dashboard/inventory/goods-receipts',
                component: () => import('../../views/inventory/GoodsReceiptListView.vue'),
                meta: { requiresAuth: true, title: 'Penerimaan Barang (Goods Receipts)' },
            },
            {
                path: 'goods-receipts/:id',
                name: 'user.inventory.goods-receipts.detail',
                alias: '/dashboard/inventory/goods-receipts/:id',
                component: () => import('../../views/inventory/GoodsReceiptDetailView.vue'),
                meta: { requiresAuth: true, title: 'Detail Surat Jalan & Penerimaan Fisik' },
            },
            {
                path: 'stock',
                name: 'user.inventory.stock',
                component: () => import('../../views/inventory/InventoryStockView.vue'),
                meta: { requiresAuth: true, title: 'Stok Gudang' },
                beforeEnter: requireStockWorkspaceEntry(),
            },
            {
                path: 'stock/opening-balances/create',
                name: 'user.inventory.stock.opening-balances.create',
                component: () => import('../../views/inventory/StockOpeningBalanceFormView.vue'),
                meta: { requiresAuth: true, title: 'Buat Saldo Awal Stok' },
                beforeEnter: requireStockAccess([STOCK_PERMISSIONS.openingBalanceManage]),
            },
            {
                path: 'stock/opening-balances/:id/edit',
                name: 'user.inventory.stock.opening-balances.edit',
                component: () => import('../../views/inventory/StockOpeningBalanceFormView.vue'),
                meta: { requiresAuth: true, title: 'Ubah Draft Saldo Awal Stok' },
                beforeEnter: requireStockAccess([
                    STOCK_PERMISSIONS.openingBalanceManage,
                    STOCK_PERMISSIONS.openingBalanceRead,
                ]),
            },
            {
                path: 'stock/transfers/create',
                name: 'user.inventory.stock.transfers.create',
                component: () => import('../../views/inventory/StockTransferFormView.vue'),
                meta: { requiresAuth: true, title: 'Transfer Stok Dalam Gudang' },
                beforeEnter: requireStockAccess([STOCK_PERMISSIONS.transferPost]),
            },
            {
                path: 'companies/:companyId/shipments/:shipmentId/record-receipt',
                name: 'user.inventory.po-goods-receipts.record',
                component: () => import('../../views/inventory/PoGoodsReceiptCreateView.vue'),
                meta: { requiresAuth: true, title: 'Catat Penerimaan Barang PO' },
                beforeEnter: requirePoGrGuard(canCreatePoGoodsReceipt),
            },
            {
                path: 'companies/:companyId/goods-receipts/:receiptId',
                name: 'user.inventory.po-goods-receipts.detail',
                component: () => import('../../views/inventory/PoGoodsReceiptDetailView.vue'),
                meta: { requiresAuth: true, title: 'Detail Goods Receipt PO' },
                beforeEnter: requirePoGrGuard(canReadPoGoodsReceipt),
            },
            {
                path: 'exim/customs-queue',
                name: 'user.inventory.exim.customs-queue',
                component: () => import('../../views/inventory/EximCustomsQueueView.vue'),
                meta: { requiresAuth: true, title: 'Antrean & Penetapan Nomor BC Exim' },
                beforeEnter: requirePoGrGuard(canReadCustomsQueue),
            },
            {
                path: 'qc/queue',
                name: 'user.inventory.qc.queue',
                component: () => import('../../views/inventory/QcInspectionQueueView.vue'),
                meta: { requiresAuth: true, title: 'Antrean Inspeksi QC' },
                beforeEnter: requirePoGrGuard(canReadQcQueue),
            },
            {
                path: 'boms',
                name: 'user.inventory.boms',
                component: () => import('../../views/inventory/ManufacturingBomView.vue'),
                meta: { requiresAuth: true, title: 'Bill of Materials (BOM)' },
                beforeEnter: requirePoGrGuard(canViewManufacturingBoms),
            },
            {
                path: 'work-orders',
                name: 'user.inventory.work-orders',
                component: () => import('../../views/inventory/ManufacturingWorkOrderView.vue'),
                meta: { requiresAuth: true, title: 'Work Order Manufaktur' },
                beforeEnter: requirePoGrGuard(canViewManufacturingWorkOrders),
            },
        ],
    },
]
