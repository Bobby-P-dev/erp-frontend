export const PO_DESTINATION_VERIFY_PERMISSION = 'purchase-orders.destination.verify'
export const PO_DESTINATION_LOOKUP_PERMISSIONS = ['warehouse-master.read', 'warehouse-master.manage']

export const FULFILLMENT_TYPE_LABELS = {
    goods: 'Barang',
    service: 'Jasa',
}

export const DESTINATION_SOURCE_LABELS = {
    company_default: 'Default perusahaan',
    manual_override: 'Pilihan manual',
    historical_verification: 'Verifikasi PO historis',
    destination_redirected: 'Dialihkan',
}

export const SHIPPING_PROGRESS_LABELS = {
    not_applicable: 'Tidak perlu pengiriman',
    not_shipped: 'Belum dikirim',
    partially_shipped: 'Dikirim sebagian',
    fully_shipped: 'Dikirim lengkap',
}

export function isActiveInternalEmployee(authStore) {
    const user = authStore?.user
    if (!user) return false
    if (user.account_type && user.account_type !== 'employee') return false
    if (user.supplier_id != null) return false
    const emp = user.employee ?? authStore?.profile
    if (emp && emp.is_active === false) return false
    return true
}

export function canVerifyOrRedirectDestination(authStore) {
    if (!isActiveInternalEmployee(authStore)) return false
    if (typeof authStore?.hasStrictPermission === 'function') {
        return authStore.hasStrictPermission(PO_DESTINATION_VERIFY_PERMISSION)
    }
    return false
}

export function canLookupWarehouseMaster(authStore) {
    if (!isActiveInternalEmployee(authStore)) return false
    if (typeof authStore?.hasStrictPermission !== 'function') return false
    return PO_DESTINATION_LOOKUP_PERMISSIONS.some((perm) => authStore.hasStrictPermission(perm))
}

export function getEffectiveLineFulfillmentType(item, overrides = {}) {
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, item.id)) {
        return overrides[item.id] || null
    }
    return item?.fulfillment_type || null
}

export function isPureServicePo(po, overrides = {}) {
    const items = po?.items
    if (!Array.isArray(items) || items.length === 0) {
        return po?.requires_receiving_destination === false && !po?.has_unclassified_items
    }
    return items.every((item) => getEffectiveLineFulfillmentType(item, overrides) === 'service')
}

export function hasGoodsLines(po, overrides = {}) {
    const items = po?.items
    if (Array.isArray(items) && items.length > 0) {
        return items.some((item) => getEffectiveLineFulfillmentType(item, overrides) === 'goods')
    }
    return Boolean(po?.requires_receiving_destination)
}

export function hasUnclassifiedLines(po, overrides = {}) {
    const items = po?.items
    if (Array.isArray(items) && items.length > 0) {
        return items.some((item) => !getEffectiveLineFulfillmentType(item, overrides))
    }
    return Boolean(po?.has_unclassified_items)
}

export function getEditableClassificationLines(po, mode = 'draft') {
    const items = Array.isArray(po?.items) ? po.items : []
    if (mode === 'verify') {
        return items.filter((item) => !item.fulfillment_type)
    }
    if (mode === 'draft') {
        return items.filter((item) => item.item_id == null || !item.fulfillment_type)
    }
    return []
}

export function canShowVerifyDestination(po, authStore) {
    return Boolean(po?.needs_destination_verification) && canVerifyOrRedirectDestination(authStore)
}

export function canRedirectDestination(po, authStore, shipmentsState) {
    if (!po || !canVerifyOrRedirectDestination(authStore)) return false
    if (!['issued', 'acknowledged'].includes(po.status)) return false
    if (!po.receiving_location_id || !po.receiving_destination_snapshot) return false
    if (!hasGoodsLines(po)) return false

    const hasReceivedQty = Array.isArray(po.items)
        && po.items.some((item) => Number(item.received_quantity || 0) > 0)
    if (hasReceivedQty) return false

    // Must wait for authoritative shipment history to succeed with zero records (active OR cancelled).
    if (!shipmentsState?.loaded || shipmentsState?.loading || shipmentsState?.error) return false

    const totalShipments = Array.isArray(shipmentsState.shipments) ? shipmentsState.shipments.length : 0
    const activeCount = Number(shipmentsState.summary?.active_shipment_count || 0)
    const cancelledCount = Number(shipmentsState.summary?.cancelled_shipment_count || 0)

    return totalShipments === 0 && activeCount === 0 && cancelledCount === 0
}

export function formatDestinationLabel(destination) {
    if (!destination) return 'Belum ditentukan'
    const warehousePart = [destination.warehouse_code, destination.warehouse_name].filter(Boolean).join(' — ')
    const locationPart = [destination.location_code, destination.location_name].filter(Boolean).join(' — ')
    if (warehousePart && locationPart) return `${warehousePart} · ${locationPart}`
    return warehousePart || locationPart || 'Belum ditentukan'
}

export function destinationSourceLabel(resolvedFrom, hasSnapshot = false) {
    if (resolvedFrom && DESTINATION_SOURCE_LABELS[resolvedFrom]) {
        return DESTINATION_SOURCE_LABELS[resolvedFrom]
    }
    return hasSnapshot ? 'Snapshot terbit' : 'Tujuan draft'
}

export function extractDestinationIssueError(error) {
    const status = error?.response?.status ?? null
    const data = error?.response?.data && typeof error.response.data === 'object' ? error.response.data : {}
    const rawErrors = data?.errors && typeof data.errors === 'object' ? data.errors : {}

    const fieldErrors = {}
    const messages = []

    for (const [key, val] of Object.entries(rawErrors)) {
        const list = Array.isArray(val) ? val : [val]
        const first = list.filter(Boolean)[0]
        if (!first) continue

        if (key === 'receiving_warehouse_id' || key === 'receiving_location_id' || key === 'item_classifications' || key.startsWith('item_classifications.')) {
            const normalizedKey = key.startsWith('item_classifications.') ? 'item_classifications' : key
            if (!fieldErrors[normalizedKey]) fieldErrors[normalizedKey] = first
            if (!messages.includes(first)) messages.push(first)
        }
    }

    const isDestinationError = status === 422 && Object.keys(fieldErrors).length > 0
    const summaryMessage = messages.join(' ') || data?.message || 'Lengkapi tujuan penerimaan dan klasifikasi baris sebelum menerbitkan PO.'

    return {
        isDestinationError,
        status,
        fieldErrors,
        messages,
        summaryMessage,
    }
}

export function extractDestinationApiError(error, fallback = 'Terjadi kesalahan saat memproses tujuan penerimaan.') {
    const status = error?.response?.status ?? null
    const data = error?.response?.data && typeof error.response.data === 'object' ? error.response.data : {}
    const rawErrors = data?.errors && typeof data.errors === 'object' ? data.errors : {}
    const fieldErrors = {}

    for (const [key, val] of Object.entries(rawErrors)) {
        const first = Array.isArray(val) ? val[0] : val
        if (first) {
            fieldErrors[key] = first
            if (key.startsWith('item_classifications.') && !fieldErrors.item_classifications) {
                fieldErrors.item_classifications = first
            }
        }
    }

    const firstFieldError = Object.values(fieldErrors)[0] || ''
    const message = firstFieldError || data?.message || (status ? fallback : 'Koneksi terputus atau server tidak merespons.')

    return {
        status,
        message,
        fieldErrors,
        isForbidden: status === 403,
        isConflict: status === 409,
        isValidation: status === 422,
    }
}

export function warehouseLookupForbiddenMessage(error) {
    const serverMessage = error?.response?.data?.message
    const hint = 'Akses baca master gudang (izin warehouse-master.read atau warehouse-master.manage) diperlukan untuk memuat pilihan gudang dan lokasi Penerimaan.'
    return serverMessage ? `${serverMessage} ${hint}` : hint
}

export function filterActiveCompanyWarehouses(warehouses, companyId) {
    return (Array.isArray(warehouses) ? warehouses : []).filter((wh) => {
        if (!wh?.is_active) return false
        if (companyId != null && wh.company_id != null && Number(wh.company_id) !== Number(companyId)) return false
        return true
    })
}

export function filterActiveReceivingLocations(locations, warehouseId) {
    return (Array.isArray(locations) ? locations : []).filter((loc) => {
        if (!loc?.is_active) return false
        if (loc.type && loc.type !== 'receiving') return false
        if (warehouseId != null && loc.warehouse_id != null && Number(loc.warehouse_id) !== Number(warehouseId)) return false
        return true
    })
}

export function buildDraftDestinationPayload({ po, warehouseId, locationId, classifications = {} }) {
    const pureService = isPureServicePo(po, classifications)
    const payload = pureService
        ? { receiving_warehouse_id: null, receiving_location_id: null }
        : {
            receiving_warehouse_id: warehouseId ? Number(warehouseId) : null,
            receiving_location_id: locationId ? Number(locationId) : null,
        }

    const editable = getEditableClassificationLines(po, 'draft')
    const changed = editable
        .map((item) => {
            const nextType = classifications[item.id] || item.fulfillment_type || null
            if (!nextType || nextType === item.fulfillment_type) return null
            return {
                purchase_order_item_id: Number(item.id),
                fulfillment_type: nextType,
            }
        })
        .filter(Boolean)

    if (changed.length > 0) {
        payload.item_classifications = changed
    }

    return payload
}

export function buildVerifyDestinationPayload({ po, warehouseId, locationId, classifications = {}, notes = '' }) {
    const pureService = isPureServicePo(po, classifications)
    const payload = pureService
        ? { receiving_warehouse_id: null, receiving_location_id: null }
        : {
            receiving_warehouse_id: warehouseId ? Number(warehouseId) : null,
            receiving_location_id: locationId ? Number(locationId) : null,
        }

    const unclassified = getEditableClassificationLines(po, 'verify')
    const mapped = unclassified
        .map((item) => {
            const nextType = classifications[item.id] || null
            if (!nextType) return null
            return {
                purchase_order_item_id: Number(item.id),
                fulfillment_type: nextType,
            }
        })
        .filter(Boolean)

    if (mapped.length > 0) {
        payload.item_classifications = mapped
    }

    const trimmedNotes = String(notes || '').trim()
    if (trimmedNotes) {
        payload.notes = trimmedNotes
    }

    return payload
}

export function buildRedirectDestinationPayload({ warehouseId, locationId, reason = '' }) {
    return {
        receiving_warehouse_id: warehouseId ? Number(warehouseId) : null,
        receiving_location_id: locationId ? Number(locationId) : null,
        reason: String(reason || '').trim(),
    }
}

export function computeReceiptStatus(po) {
    if (isPureServicePo(po)) {
        return { key: 'not_applicable', label: 'Tidak perlu penerimaan gudang', tone: 'slate' }
    }
    if (po?.status === 'completed') {
        return { key: 'completed', label: 'Selesai diterima', tone: 'emerald' }
    }
    if (po?.status === 'partially_received') {
        return { key: 'partially_received', label: 'Diterima sebagian', tone: 'amber' }
    }
    const items = Array.isArray(po?.items) ? po.items : []
    const anyReceived = items.some((item) => Number(item.received_quantity || 0) > 0)
    if (anyReceived) {
        return { key: 'partially_received', label: 'Diterima sebagian', tone: 'amber' }
    }
    return { key: 'not_received', label: 'Belum diterima gudang', tone: 'slate' }
}
