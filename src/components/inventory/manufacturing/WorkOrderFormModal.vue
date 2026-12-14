<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { X, AlertCircle, RefreshCw, Info } from '@lucide/vue'
import {
    createManufacturingWorkOrder,
    updateManufacturingWorkOrder,
    listManufacturingBoms,
    listCatalogWarehouses,
    canViewManufacturingBoms,
    canLookupInventoryCatalog,
} from '../../../services/manufacturingServices.js'
import { extractApiError } from '../../../services/stockInventoryServices.js'
import { formatStockQuantity } from '../../../utils/stockQuantity.js'
import {
    generateUuidV4,
    formatEditableDecimal,
    formatBomRevisionLabel,
    validateWorkOrderForm,
    buildWorkOrderCreatePayload,
    buildWorkOrderUpdatePayload,
    isUnknownManufacturingOutcome,
    isReplayAccessBlockedOutcome,
    shouldClearPendingCreateOnError,
    withPendingCreateMutex,
    acquirePendingCreate,
    markPendingCreateUncertain,
    loadPendingCreate,
    clearPendingCreate,
    subscribePendingCreateSync,
    mergeUniqueById,
    parsePositiveSafeId,
} from '../../../utils/manufacturing.js'
import { showSuccess, showError } from '../../../utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: [Number, String], required: true },
    userId: { type: [Number, String], default: null },
    authStore: { type: Object, required: true },
    editingWorkOrder: { type: Object, default: null },
    requireBomSwitchNotice: { type: Boolean, default: false },
})

const emit = defineEmits(['close', 'saved', 'pending-changed', 'conflict-reload', 'scope-lost'])

const isEdit = computed(() => Boolean(props.editingWorkOrder?.id))
const canReadBoms = computed(() => canViewManufacturingBoms(props.authStore))
const canReadWarehouses = computed(() => canLookupInventoryCatalog(props.authStore))

const activeBoms = ref([])
const bomPage = ref(1)
const bomLastPage = ref(1)
const bomTotal = ref(0)
const bomsLoading = ref(false)
const bomsLoadingMore = ref(false)
const bomLookupError = ref('')
const bomNextPageError = ref('')

const warehouses = ref([])
const warehousesLoading = ref(false)
const warehouseLookupError = ref('')

const form = ref({
    bom_id: '',
    warehouse_id: '',
    target_quantity: '',
    note: '',
})

const clientRequestId = ref('')
const activePending = ref(null)
const submitting = ref(false)
const fieldErrors = ref({})
const formError = ref('')
const conflictMessage = ref('')
let bomLookupSeq = 0
let whLookupSeq = 0
let unsubscribePending = () => {}

function syncActivePending() {
    if (isEdit.value) {
        activePending.value = null
        return
    }
    activePending.value = loadPendingCreate(props.userId, props.companyId, 'work_order')
}

function bindPendingSync() {
    unsubscribePending()
    if (!props.open || isEdit.value) {
        activePending.value = null
        return
    }
    unsubscribePending = subscribePendingCreateSync(props.userId, props.companyId, 'work_order', (record) => {
        activePending.value = record
    })
    syncActivePending()
}

onBeforeUnmount(() => {
    unsubscribePending()
})

const selectedBom = computed(() => {
    const id = parsePositiveSafeId(form.value.bom_id)
    if (!id) return null
    return activeBoms.value.find((b) => Number(b.id) === id) ?? null
})

const activeWarehouses = computed(() => {
    const list = warehouses.value.filter((w) => w.is_active !== false)
    if (props.editingWorkOrder?.warehouse?.id && !list.some((w) => Number(w.id) === Number(props.editingWorkOrder.warehouse.id))) {
        return [props.editingWorkOrder.warehouse, ...list]
    }
    return list
})

const editingBomRetired = computed(() => {
    if (!isEdit.value || !props.editingWorkOrder?.bom_id) return false
    if (bomsLoading.value || bomLookupError.value) return props.requireBomSwitchNotice
    return !activeBoms.value.some((b) => Number(b.id) === Number(props.editingWorkOrder.bom_id))
})

function formatBomOption(bom) {
    const code = bom.product_stock_item?.item?.code || `#${bom.product_stock_item_id}`
    const name = bom.product_stock_item?.item?.name || 'Produk'
    const unit = bom.product_unit?.code || ''
    return `${code} — ${name} · ${formatBomRevisionLabel(bom.revision)} (Dasar ${formatStockQuantity(bom.base_output_quantity, unit)})`
}

async function fetchActiveBoms(page = 1, append = false) {
    const cid = parsePositiveSafeId(props.companyId)
    if (!cid) return
    if (!canReadBoms.value) {
        bomLookupError.value = 'Izin baca BOM (manufacturing-boms.view) diperlukan untuk memilih revisi BOM aktif.'
        return
    }
    const seq = ++bomLookupSeq
    const reqEditWoId = isEdit.value ? Number(props.editingWorkOrder?.id ?? 0) : null
    if (append) {
        bomsLoadingMore.value = true
        bomNextPageError.value = ''
    } else {
        bomsLoading.value = true
        bomLookupError.value = ''
        bomNextPageError.value = ''
        activeBoms.value = []
        bomPage.value = 1
        bomLastPage.value = 1
        bomTotal.value = 0
    }

    const params = { status: 'active', per_page: 100, page }
    if (isEdit.value && props.editingWorkOrder?.product_stock_item_id) {
        params.product_stock_item_id = props.editingWorkOrder.product_stock_item_id
    }

    try {
        const res = await listManufacturingBoms(cid, params)
        const stillSameContext = seq === bomLookupSeq
            && props.open
            && parsePositiveSafeId(props.companyId) === cid
            && (reqEditWoId === null ? !isEdit.value : Number(props.editingWorkOrder?.id ?? 0) === reqEditWoId)
        if (!stillSameContext) return
        const latestSelectedBomId = form.value.bom_id
        activeBoms.value = append ? mergeUniqueById(activeBoms.value, res.data) : mergeUniqueById([], res.data)
        bomPage.value = res.meta.current_page
        bomLastPage.value = res.meta.last_page
        bomTotal.value = res.meta.total
        form.value.bom_id = latestSelectedBomId
    } catch (err) {
        if (seq !== bomLookupSeq) return
        const parsed = extractApiError(err, 'Gagal memuat daftar BOM aktif.')
        const message = parsed.status === 403
            ? 'Akses daftar BOM aktif ditolak (403). Diperlukan izin manufacturing-boms.view.'
            : parsed.message
        if (append) {
            bomNextPageError.value = message
        } else {
            bomLookupError.value = message
        }
    } finally {
        if (seq === bomLookupSeq) {
            bomsLoading.value = false
            bomsLoadingMore.value = false
        }
    }
}

async function fetchWarehouseOptions() {
    const cid = parsePositiveSafeId(props.companyId)
    if (!cid) return
    warehouseLookupError.value = ''
    warehouses.value = []
    if (!canReadWarehouses.value) {
        warehouseLookupError.value = 'Izin baca master gudang (warehouse-master.read) diperlukan untuk memuat kandidat gudang perusahaan.'
        return
    }
    const seq = ++whLookupSeq
    warehousesLoading.value = true
    try {
        const rows = await listCatalogWarehouses(cid)
        if (seq !== whLookupSeq) return
        warehouses.value = rows
    } catch (err) {
        if (seq !== whLookupSeq) return
        const parsed = extractApiError(err, 'Gagal memuat daftar gudang.')
        warehouseLookupError.value = parsed.status === 403
            ? 'Akses daftar gudang ditolak (403). Diperlukan izin warehouse-master.read.'
            : parsed.message
    } finally {
        if (seq === whLookupSeq) warehousesLoading.value = false
    }
}

async function fetchOptions() {
    await Promise.allSettled([
        fetchActiveBoms(1, false),
        fetchWarehouseOptions(),
    ])
}

function hydrateForm() {
    fieldErrors.value = {}
    formError.value = ''
    conflictMessage.value = ''

    if (props.editingWorkOrder) {
        clientRequestId.value = ''
        form.value = {
            bom_id: String(props.editingWorkOrder.bom_id ?? ''),
            warehouse_id: String(props.editingWorkOrder.warehouse_id ?? ''),
            target_quantity: formatEditableDecimal(props.editingWorkOrder.target_quantity),
            note: props.editingWorkOrder.note ?? '',
        }
    } else {
        clientRequestId.value = generateUuidV4()
        form.value = {
            bom_id: '',
            warehouse_id: '',
            target_quantity: '',
            note: '',
        }
    }
}

watch(
    () => [props.open, props.editingWorkOrder, props.companyId, props.userId],
    ([isOpen]) => {
        bomLookupSeq++
        whLookupSeq++
        if (!isOpen) {
            unsubscribePending()
            activePending.value = null
            return
        }
        hydrateForm()
        bindPendingSync()
        fetchOptions()
    },
    { immediate: true }
)

async function replayActivePending() {
    if (submitting.value || !activePending.value) return
    const reqUserId = parsePositiveSafeId(activePending.value.userId ?? props.userId)
    const reqCompanyId = parsePositiveSafeId(activePending.value.companyId ?? props.companyId)
    const reqUuid = activePending.value.clientRequestId
    const reqPayload = { ...activePending.value.payload, client_request_id: reqUuid }
    const isSameContext = () => props.open && parsePositiveSafeId(props.companyId) === reqCompanyId && parsePositiveSafeId(props.userId) === reqUserId

    submitting.value = true
    formError.value = ''
    try {
        const result = await createManufacturingWorkOrder(reqCompanyId, reqPayload)
        clearPendingCreate(reqUserId, reqCompanyId, 'work_order', { expectedClientRequestId: reqUuid })
        emit('pending-changed')
        if (!isSameContext()) return
        syncActivePending()
        const title = result.status === 200 ? 'Draft Work Order dipulihkan (Replay)' : 'Draft Work Order dibuat'
        showSuccess(title, `${result.data.wo_number} terkonfirmasi dengan UUID asli.`)
        emit('saved', { workOrder: result.data, status: result.status, companyId: reqCompanyId })
        emit('close')
    } catch (err) {
        const parsed = extractApiError(err, 'Gagal memulihkan pengiriman draft Work Order.')
        if (!shouldClearPendingCreateOnError(parsed, { hasPriorUncertainAttempt: true })) {
            markPendingCreateUncertain(reqUserId, reqCompanyId, 'work_order', reqUuid)
            emit('pending-changed')
            if (isSameContext()) {
                syncActivePending()
                if (isUnknownManufacturingOutcome(parsed)) {
                    formError.value = 'Respons server masih belum pasti. UUID dan payload asli tetap dipertahankan untuk percobaan ulang.'
                } else if (isReplayAccessBlockedOutcome(parsed)) {
                    formError.value = `Pengiriman ulang tertahan oleh akses/cakupan (${parsed.status}): ${parsed.message} Draft Work Order awal mungkin sudah tersimpan di server, sehingga pemulihan pending (UUID & payload asli) tetap dipertahankan dan pembuatan draft baru tetap diblokir sampai akses dipulihkan.`
                } else {
                    if (parsed.status === 422) {
                        const flat = {}
                        for (const [k, msgs] of Object.entries(parsed.errors || {})) {
                            flat[k] = Array.isArray(msgs) ? msgs[0] : String(msgs)
                        }
                        fieldErrors.value = flat
                    }
                    formError.value = `${parsed.message} Karena percobaan sebelumnya belum terkonfirmasi, pending (UUID & payload asli) tetap dipertahankan agar tidak terjadi duplikasi.`
                }
            }
            return
        }
        clearPendingCreate(reqUserId, reqCompanyId, 'work_order', { expectedClientRequestId: reqUuid })
        emit('pending-changed')
        if (!isSameContext()) return
        syncActivePending()
        formError.value = parsed.message
        clientRequestId.value = generateUuidV4()
    } finally {
        submitting.value = false
    }
}

async function handleSubmit() {
    if (submitting.value) return
    fieldErrors.value = {}
    formError.value = ''
    conflictMessage.value = ''

    if (!isEdit.value) {
        syncActivePending()
        if (activePending.value) {
            await replayActivePending()
            return
        }
    }

    const check = validateWorkOrderForm(form.value, { selectedBom: selectedBom.value })
    if (!check.isValid) {
        fieldErrors.value = check.errors
        formError.value = 'Periksa kembali isian formulir Work Order.'
        return
    }

    const reqCompanyId = parsePositiveSafeId(props.companyId)
    const reqUserId = parsePositiveSafeId(props.userId)
    if (!reqCompanyId) return
    const reqEditWoId = isEdit.value ? Number(props.editingWorkOrder.id) : null
    const reqEditVersion = isEdit.value ? Number(props.editingWorkOrder.version) : null
    const isSameContext = () => props.open
        && parsePositiveSafeId(props.companyId) === reqCompanyId
        && parsePositiveSafeId(props.userId) === reqUserId
        && (isEdit.value ? Number(props.editingWorkOrder?.id) === reqEditWoId : !isEdit.value)

    let reqUuid = null
    let hasPriorUncertainAttempt = false

    submitting.value = true
    try {
        if (isEdit.value) {
            const payload = buildWorkOrderUpdatePayload(form.value, reqEditVersion)
            const updated = await updateManufacturingWorkOrder(reqCompanyId, reqEditWoId, payload)
            if (!isSameContext()) return
            showSuccess('Draft Work Order diperbarui', `${updated.wo_number} (v${updated.version}) berhasil disimpan.`)
            emit('saved', { workOrder: updated, status: 200, companyId: reqCompanyId })
            emit('close')
            return
        }

        const candidatePayload = buildWorkOrderCreatePayload(form.value, clientRequestId.value)
        const acquisition = await withPendingCreateMutex(reqUserId, reqCompanyId, 'work_order', () => {
            if (!isSameContext()) {
                return { acquired: false, existing: null, record: null, reused: false, reason: 'context_changed' }
            }
            return acquirePendingCreate(reqUserId, reqCompanyId, 'work_order', candidatePayload, {
                summary: {
                    bomLabel: selectedBom.value ? formatBomOption(selectedBom.value) : `BOM #${candidatePayload.bom_id}`,
                    targetQuantity: candidatePayload.target_quantity,
                },
            })
        })

        if (acquisition.reason === 'context_changed') {
            return
        }

        if (!acquisition.acquired && acquisition.existing) {
            activePending.value = acquisition.existing
            emit('pending-changed')
            formError.value = 'Masih ada pengiriman draft Work Order yang belum terkonfirmasi untuk perusahaan ini. Pulihkan pengiriman awal dengan UUID asli agar tidak terjadi duplikasi.'
            return
        }

        if (!acquisition.acquired || !acquisition.record?.payload) {
            if (isSameContext()) {
                formError.value = 'Penyimpanan browser tidak tersedia untuk menyimpan status pemulihan pengiriman. Draft Work Order belum dikirim ke server; silakan coba kembali setelah penyimpanan browser tersedia.'
            }
            return
        }

        const reqPayload = acquisition.record.payload
        reqUuid = reqPayload.client_request_id
        hasPriorUncertainAttempt = Boolean(acquisition.reused || acquisition.record.state === 'uncertain')
        clientRequestId.value = reqUuid
        activePending.value = acquisition.record
        emit('pending-changed')

        const result = await createManufacturingWorkOrder(reqCompanyId, reqPayload)
        clearPendingCreate(reqUserId, reqCompanyId, 'work_order', { expectedClientRequestId: reqUuid })
        emit('pending-changed')
        if (!isSameContext()) return
        syncActivePending()

        const title = result.status === 200 ? 'Draft Work Order dipulihkan (Replay)' : 'Draft Work Order dibuat'
        showSuccess(title, `${result.data.wo_number} berhasil dicatat.`)
        emit('saved', { workOrder: result.data, status: result.status, companyId: reqCompanyId })
        emit('close')
    } catch (err) {
        const parsed = extractApiError(err, 'Gagal menyimpan Work Order.')
        if (isEdit.value) {
            if (!isSameContext()) return
            if (parsed.status === 422) {
                const flat = {}
                for (const [k, msgs] of Object.entries(parsed.errors || {})) {
                    flat[k] = Array.isArray(msgs) ? msgs[0] : String(msgs)
                }
                fieldErrors.value = flat
                formError.value = parsed.message
            } else if (parsed.status === 409) {
                conflictMessage.value = parsed.message || 'Versi Work Order atau revisi BOM aktif telah berubah. Muat ulang dan pilih revisi BOM aktif secara eksplisit.'
            } else if (parsed.status === 403 || parsed.status === 404) {
                showError('Akses ditolak / tidak ditemukan', parsed.message)
                emit('scope-lost', { status: parsed.status, message: parsed.message, companyId: reqCompanyId })
                emit('close')
            } else if (isUnknownManufacturingOutcome(parsed)) {
                conflictMessage.value = 'Respons server belum pasti. Muat ulang detail Work Order sebelum mencoba menyimpan ulang.'
            } else {
                formError.value = parsed.message
            }
            return
        }

        if (!reqUuid) {
            if (isSameContext()) formError.value = parsed.message
            return
        }

        if (!shouldClearPendingCreateOnError(parsed, { hasPriorUncertainAttempt })) {
            markPendingCreateUncertain(reqUserId, reqCompanyId, 'work_order', reqUuid)
            emit('pending-changed')
            if (isSameContext()) {
                syncActivePending()
                if (isUnknownManufacturingOutcome(parsed)) {
                    formError.value = 'Respons server belum pasti (timeout/jaringan/5xx). UUID dan payload asli disimpan agar dapat diulang tanpa duplikasi.'
                } else if (isReplayAccessBlockedOutcome(parsed)) {
                    formError.value = `Pengiriman ulang tertahan oleh akses/cakupan (${parsed.status}): ${parsed.message} Draft Work Order awal mungkin sudah tersimpan di server, sehingga pemulihan pending (UUID & payload asli) tetap dipertahankan.`
                } else {
                    formError.value = `${parsed.message} Pending (UUID & payload asli) tetap dipertahankan karena percobaan sebelumnya belum terkonfirmasi.`
                }
            }
            return
        }

        clearPendingCreate(reqUserId, reqCompanyId, 'work_order', { expectedClientRequestId: reqUuid })
        emit('pending-changed')
        if (!isSameContext()) return
        syncActivePending()

        if (parsed.status === 422) {
            const flat = {}
            for (const [k, msgs] of Object.entries(parsed.errors || {})) {
                flat[k] = Array.isArray(msgs) ? msgs[0] : String(msgs)
            }
            fieldErrors.value = flat
            formError.value = parsed.message
            clientRequestId.value = generateUuidV4()
        } else if (parsed.status === 409) {
            formError.value = parsed.message
            clientRequestId.value = generateUuidV4()
        } else if (parsed.status === 403) {
            formError.value = parsed.message || 'Anda tidak memiliki izin atau penugasan pada gudang produksi yang dipilih.'
            clientRequestId.value = generateUuidV4()
        } else if (parsed.status === 404) {
            showError('Tidak ditemukan', parsed.message)
            emit('scope-lost', { status: parsed.status, message: parsed.message, companyId: reqCompanyId })
            emit('close')
        } else {
            formError.value = parsed.message
            clientRequestId.value = generateUuidV4()
        }
    } finally {
        submitting.value = false
    }
}
</script>

<template>
    <div
        v-if="open"
        class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        role="dialog"
        aria-modal="true"
        data-testid="wo-form-modal"
    >
        <div class="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl sm:p-7">
            <div class="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                    <h2 class="text-lg font-semibold text-slate-900">
                        {{ isEdit ? `Ubah Draft ${editingWorkOrder.wo_number}` : 'Buat Draft Work Order Baru' }}
                    </h2>
                    <p class="mt-1 text-xs text-slate-500">
                        Pilih revisi BOM aktif, satu gudang produksi, dan target produksi. Produk dan kebutuhan bahan dihitung otomatis di server.
                    </p>
                </div>
                <button
                    type="button"
                    class="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                    aria-label="Tutup modal"
                    @click="emit('close')"
                >
                    <X class="size-5" />
                </button>
            </div>

            <div class="mt-4 space-y-4">
                <div
                    v-if="!isEdit && activePending"
                    class="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900"
                    data-testid="wo-form-pending-lock"
                >
                    <div class="flex items-start gap-2">
                        <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                        <div>
                            <p class="font-semibold">Pengiriman Draft Work Order Sebelumnya Belum Terkonfirmasi</p>
                            <p class="mt-0.5">
                                Pembuatan draft baru dengan UUID berbeda diblokir sementara agar tidak terjadi duplikasi.
                                UUID asli: <code>{{ activePending.clientRequestId }}</code>
                            </p>
                        </div>
                    </div>
                    <div>
                        <button
                            type="button"
                            class="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50"
                            :disabled="submitting"
                            data-testid="wo-form-retry-pending-btn"
                            @click="replayActivePending"
                        >
                            <RefreshCw class="size-3.5" /> {{ submitting ? 'Mengulang...' : 'Ulangi Kirim (UUID & Payload Asli)' }}
                        </button>
                    </div>
                </div>

                <div v-if="editingBomRetired || requireBomSwitchNotice" class="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900" data-testid="wo-retired-bom-guidance">
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                    <span>
                        BOM tersimpan ({{ formatBomRevisionLabel(editingWorkOrder?.bom_revision) }}) sudah pensiun. Pilih revisi BOM aktif terbaru secara eksplisit dan simpan untuk meninjau hasil hitung ulang kebutuhan bahan sebelum merilis.
                    </span>
                </div>

                <div v-if="bomLookupError" class="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" data-testid="wo-bom-lookup-error">
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-600" />
                    <span>{{ bomLookupError }}</span>
                </div>

                <div v-if="warehouseLookupError" class="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" data-testid="wo-warehouse-lookup-error">
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-600" />
                    <span>{{ warehouseLookupError }}</span>
                </div>

                <div v-if="conflictMessage" class="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900" data-testid="wo-form-conflict">
                    <div class="flex items-start gap-2">
                        <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                        <span>{{ conflictMessage }}</span>
                    </div>
                    <div>
                        <button
                            type="button"
                            class="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800"
                            @click="emit('conflict-reload', editingWorkOrder.id)"
                        >
                            <RefreshCw class="size-3.5" /> Muat Ulang Detail WO
                        </button>
                    </div>
                </div>

                <div v-if="formError" class="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800" data-testid="wo-form-error">
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-rose-600" />
                    <span>{{ formError }}</span>
                </div>

                <div>
                    <label class="block text-xs font-medium text-slate-700">Revisi BOM Aktif *</label>
                    <select
                        v-model="form.bom_id"
                        :disabled="bomsLoading"
                        class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        data-testid="wo-bom-select"
                    >
                        <option value="">-- Pilih Revisi BOM Aktif --</option>
                        <option
                            v-if="isEdit && editingWorkOrder?.bom_id && !activeBoms.some((b) => Number(b.id) === Number(editingWorkOrder.bom_id))"
                            :value="String(editingWorkOrder.bom_id)"
                        >
                            {{ editingWorkOrder.product_item_code }} — {{ formatBomRevisionLabel(editingWorkOrder.bom_revision) }} (Pensiun — pilih revisi aktif)
                        </option>
                        <option v-for="bom in activeBoms" :key="bom.id" :value="String(bom.id)">
                            {{ formatBomOption(bom) }}
                        </option>
                    </select>
                    <div v-if="bomLastPage > 1 || bomNextPageError" class="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span class="text-slate-500" data-testid="wo-bom-pagination-info">
                            Menampilkan {{ activeBoms.length }} dari {{ bomTotal || activeBoms.length }} BOM aktif
                        </span>
                        <button
                            v-if="bomPage < bomLastPage"
                            type="button"
                            class="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                            :disabled="bomsLoadingMore"
                            data-testid="wo-bom-load-more-btn"
                            @click="fetchActiveBoms(bomPage + 1, true)"
                        >
                            <RefreshCw class="size-3" :class="{ 'animate-spin': bomsLoadingMore }" />
                            {{ bomsLoadingMore ? 'Memuat BOM berikutnya...' : 'Muat BOM berikutnya' }}
                        </button>
                    </div>
                    <p v-if="bomNextPageError" class="mt-1 text-xs text-rose-600" data-testid="wo-bom-load-more-error">
                        {{ bomNextPageError }}
                    </p>
                    <p v-if="fieldErrors.bom_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.bom_id }}</p>
                </div>

                <div v-if="selectedBom" class="rounded-xl border border-blue-100 bg-blue-50/60 p-3 text-xs text-blue-900" data-testid="wo-selected-bom-summary">
                    <p class="font-medium" data-testid="wo-selected-bom-revision">
                        Produk: {{ selectedBom.product_stock_item?.item?.code }} — {{ selectedBom.product_stock_item?.item?.name }} · {{ formatBomRevisionLabel(selectedBom.revision) }}
                    </p>
                    <p class="mt-0.5 text-blue-800" data-testid="wo-selected-bom-base-qty">
                        Kuantitas dasar BOM: {{ formatStockQuantity(selectedBom.base_output_quantity, selectedBom.product_unit?.code || '') }} · Satuan: {{ selectedBom.product_stock_item?.allows_fraction ? 'Desimal (4 angka)' : 'Bilangan bulat' }}
                    </p>
                </div>

                <div>
                    <label class="block text-xs font-medium text-slate-700">Gudang Produksi *</label>
                    <select
                        v-model="form.warehouse_id"
                        :disabled="warehousesLoading"
                        class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        data-testid="wo-warehouse-select"
                    >
                        <option value="">-- Pilih Gudang Produksi --</option>
                        <option v-for="wh in activeWarehouses" :key="wh.id" :value="String(wh.id)">
                            {{ wh.code }} — {{ wh.name }}
                        </option>
                    </select>
                    <p class="mt-1 flex items-center gap-1 text-[11px] text-slate-500">
                        <Info class="size-3 shrink-0" /> Daftar menampilkan gudang aktif perusahaan; penugasan gudang tetap diverifikasi oleh server.
                    </p>
                    <p v-if="fieldErrors.warehouse_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.warehouse_id }}</p>
                </div>

                <div>
                    <label class="block text-xs font-medium text-slate-700">Target Produksi *</label>
                    <div class="mt-1 flex items-center gap-2">
                        <input
                            v-model="form.target_quantity"
                            type="text"
                            inputmode="decimal"
                            :placeholder="selectedBom?.product_stock_item?.allows_fraction ? 'Contoh: 25 atau 12,5' : 'Contoh: 25'"
                            class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                            data-testid="wo-target-input"
                        />
                        <span class="shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-700">
                            {{ selectedBom?.product_unit?.code || editingWorkOrder?.product_unit_code || '-' }}
                        </span>
                    </div>
                    <p v-if="fieldErrors.target_quantity" class="mt-1 text-xs text-rose-600">{{ fieldErrors.target_quantity }}</p>
                    <p v-for="(msg, key) in fieldErrors" :key="key">
                        <span v-if="key.startsWith('lines.')" class="mt-1 block text-xs text-rose-600">{{ msg }}</span>
                    </p>
                </div>

                <div>
                    <label class="block text-xs font-medium text-slate-700">Catatan (Opsional)</label>
                    <textarea
                        v-model="form.note"
                        rows="2"
                        maxlength="2000"
                        placeholder="Catatan rencana produksi..."
                        class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                        data-testid="wo-note-input"
                    />
                </div>
            </div>

            <div class="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
                <button
                    type="button"
                    class="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                    :disabled="submitting"
                    @click="emit('close')"
                >
                    Batal
                </button>
                <button
                    type="button"
                    class="rounded-xl bg-[#014BAA] px-4 py-2 text-sm font-medium text-white hover:bg-[#013C89] disabled:opacity-50"
                    :disabled="submitting"
                    data-testid="wo-submit-btn"
                    @click="handleSubmit"
                >
                    {{ submitting ? 'Menyimpan...' : (!isEdit && activePending ? 'Ulangi Kirim (UUID Asli)' : (isEdit ? 'Simpan Perubahan' : 'Simpan Draft WO')) }}
                </button>
            </div>
        </div>
    </div>
</template>
