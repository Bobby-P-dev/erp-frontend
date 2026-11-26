import api from './api.js'
import { isActiveInternalEmployee } from '../utils/purchaseOrderDestination.js'
import { extractCustomsModalDetailFromReceipt } from '../utils/poGoodsReceipt.js'

export const PO_GR_PERMISSIONS = {
    read: 'goods-receipts.read',
    create: 'goods-receipts.create',
    reverse: 'goods-receipts.reverse',
    release: 'goods-receipts.release',
    customsAssign: 'goods-receipts.customs.assign',
    stockReversalPost: 'stock-reversals.post',
    rfqCreate: 'rfq.create',
    poDestinationVerify: 'purchase-orders.destination.verify',
}

function hasAnyStrictPermission(authStore, permissions) {
    if (!isActiveInternalEmployee(authStore)) return false
    if (typeof authStore?.hasStrictPermission !== 'function') return false
    return permissions.some((permission) => authStore.hasStrictPermission(permission))
}

export function canReadPoReceiptSummary(authStore) {
    return hasAnyStrictPermission(authStore, [
        PO_GR_PERMISSIONS.read,
        PO_GR_PERMISSIONS.create,
        PO_GR_PERMISSIONS.rfqCreate,
        PO_GR_PERMISSIONS.poDestinationVerify,
    ])
}

export function canCreatePoGoodsReceipt(authStore) {
    return hasAnyStrictPermission(authStore, [PO_GR_PERMISSIONS.create])
}

export function canReadPoGoodsReceipt(authStore) {
    return hasAnyStrictPermission(authStore, [
        PO_GR_PERMISSIONS.read,
        PO_GR_PERMISSIONS.create,
        PO_GR_PERMISSIONS.reverse,
        PO_GR_PERMISSIONS.release,
        PO_GR_PERMISSIONS.customsAssign,
        PO_GR_PERMISSIONS.rfqCreate,
        PO_GR_PERMISSIONS.poDestinationVerify,
    ])
}

export function canReadCustomsQueue(authStore) {
    return hasAnyStrictPermission(authStore, [
        PO_GR_PERMISSIONS.customsAssign,
        PO_GR_PERMISSIONS.read,
        PO_GR_PERMISSIONS.create,
        PO_GR_PERMISSIONS.release,
        PO_GR_PERMISSIONS.reverse,
    ])
}

export function canAssignCustomsDocument(authStore) {
    return hasAnyStrictPermission(authStore, [PO_GR_PERMISSIONS.customsAssign])
}

export function canReleasePoGoodsReceiptStock(authStore) {
    return hasAnyStrictPermission(authStore, [PO_GR_PERMISSIONS.release])
}

export function canReversePoGoodsReceipt(authStore) {
    return hasAnyStrictPermission(authStore, [
        PO_GR_PERMISSIONS.reverse,
        PO_GR_PERMISSIONS.stockReversalPost,
    ])
}

export async function getPoShipmentReceiptSummary(companyId, shipmentId) {
    const response = await api.get(
        `/api/v1/inventory/companies/${companyId}/purchase-order-shipments/${shipmentId}/receipt-summary`
    )
    return response.data?.data ?? response.data
}

export async function createPoGoodsReceipt(companyId, shipmentId, payload) {
    const response = await api.post(
        `/api/v1/inventory/companies/${companyId}/purchase-order-shipments/${shipmentId}/goods-receipts`,
        payload
    )
    return {
        status: response.status,
        message: response.data?.message || 'Penerimaan barang PO berhasil dicatat.',
        data: response.data?.data ?? response.data,
    }
}

export async function getPoGoodsReceiptDetail(companyId, receiptId) {
    const response = await api.get(
        `/api/v1/inventory/companies/${companyId}/goods-receipts/${receiptId}`
    )
    return response.data?.data ?? response.data
}

export async function reversePoGoodsReceipt(companyId, receiptId, payload) {
    const response = await api.post(
        `/api/v1/inventory/companies/${companyId}/goods-receipts/${receiptId}/reverse`,
        payload
    )
    return {
        status: response.status,
        message: response.data?.message || 'Penerimaan barang PO berhasil dibalikkan.',
        data: response.data?.data ?? response.data,
    }
}

export async function listGoodsReceiptCustomsQueue(companyId, params = {}) {
    const cleanParams = {}
    for (const [key, value] of Object.entries(params)) {
        if (value !== null && value !== undefined && value !== '') {
            cleanParams[key] = value
        }
    }
    const response = await api.get(
        `/api/v1/inventory/companies/${companyId}/goods-receipt-details`,
        { params: cleanParams }
    )
    return response.data
}

export async function assignGoodsReceiptCustomsDocument(companyId, detailId, payload) {
    const response = await api.put(
        `/api/v1/inventory/companies/${companyId}/goods-receipt-details/${detailId}/customs-document`,
        payload
    )
    return {
        status: response.status,
        message: response.data?.message || 'Nomor BC rincian penerimaan berhasil disimpan.',
        data: response.data?.data ?? response.data,
    }
}

/**
 * Reloads a single customs detail directly from its parent PO Goods Receipt
 * (authorized for Exim via PurchaseOrderGoodsReceiptPolicy::read), decoupled from queue filters/pagination.
 */
export async function fetchPoGoodsReceiptCustomsDetail(companyId, goodsReceiptId, detailId) {
    const receipt = await getPoGoodsReceiptDetail(companyId, goodsReceiptId)
    const detail = extractCustomsModalDetailFromReceipt(receipt, detailId)
    if (!detail) {
        throw new Error('Rincian penerimaan tidak ditemukan pada dokumen Goods Receipt PO terbaru.')
    }
    return { detail, receipt }
}

export async function createGoodsReceiptStockRelease(companyId, receiptId, payload) {
    const response = await api.post(
        `/api/v1/inventory/companies/${companyId}/goods-receipts/${receiptId}/stock-releases`,
        payload
    )
    return {
        status: response.status,
        message: response.data?.message || 'Pelepasan stok penerimaan ke Bahan Baku berhasil diposting.',
        data: response.data?.data ?? response.data,
    }
}

export async function reverseGoodsReceiptStockRelease(companyId, stockReleaseId, payload) {
    const response = await api.post(
        `/api/v1/inventory/companies/${companyId}/goods-receipt-stock-releases/${stockReleaseId}/reverse`,
        payload
    )
    return {
        status: response.status,
        message: response.data?.message || 'Pelepasan stok penerimaan berhasil dibalikkan ke Penerimaan.',
        data: response.data?.data ?? response.data,
    }
}
