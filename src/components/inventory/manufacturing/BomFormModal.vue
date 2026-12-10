<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { X, Plus, Trash2, AlertCircle, RefreshCw, Search } from '@lucide/vue'
import {
    createManufacturingBom,
    updateManufacturingBom,
    listCatalogStockItems,
    canLookupInventoryCatalog,
} from '../../../services/manufacturingServices.js'
import { extractApiError } from '../../../services/stockInventoryServices.js'
import {
    generateUuidV4,
    formatEditableDecimal,
    validateBomForm,
    buildBomCreatePayload,
    buildBomUpdatePayload,
    isUnknownManufacturingOutcome,
    isReplayAccessBlockedOutcome,
    shouldClearPendingCreateOnError,
    withPendingCreateMutex,
    acquirePendingCreate,
    markPendingCreateUncertain,
    loadPendingCreate,
    clearPendingCreate,
    subscribePendingCreateSync,
    parsePositiveSafeId,
} from '../../../utils/manufacturing.js'
import { showSuccess, showError } from '../../../utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: [Number, String], required: true },
    userId: { type: [Number, String], default: null },
    authStore: { type: Object, required: true },
    editingBom: { type: Object, default: null },
    initialStockItems: { type: Array, default: () => [] },
    catalogDeniedMessage: { type: String, default: '' },
})

const emit = defineEmits(['close', 'saved', 'pending-changed', 'conflict-reload', 'scope-lost'])

const isEdit = computed(() => Boolean(props.editingBom?.id))
const canLookup = computed(() => canLookupInventoryCatalog(props.authStore))

const stockItems = ref([])
const stockItemSearch = ref('')
const stockItemPage = ref(1)
const stockItemLastPage = ref(1)
const stockItemsLoading = ref(false)
const lookupError = ref('')

const form = ref({
    product_stock_item_id: '',
    product_unit_id: '',
    base_output_quantity: '',
    note: '',
    lines: [{ component_stock_item_id: '', unit_id: '', quantity: '' }],
})

const clientRequestId = ref('')
const activePending = ref(null)
const submitting = ref(false)
const fieldErrors = ref({})
const lineErrors = ref({})
const formError = ref('')
const conflictMessage = ref('')
let lookupSeq = 0
let unsubscribePending = () => {}

function syncActivePending() {
    if (isEdit.value) {
        activePending.value = null
        return
    }
    activePending.value = loadPendingCreate(props.userId, props.companyId, 'bom')
}

function bindPendingSync() {
    unsubscribePending()
    if (!props.open || isEdit.value) {
        activePending.value = null
        return
    }
    unsubscribePending = subscribePendingCreateSync(props.userId, props.companyId, 'bom', (record) => {
        activePending.value = record
    })
    syncActivePending()
}

onBeforeUnmount(() => {
    unsubscribePending()
})

const stockItemsById = computed(() => {
    const map = new Map()
    for (const item of stockItems.value) {
        const id = parsePositiveSafeId(item?.id)
        if (id) map.set(id, item)
    }
    if (props.editingBom?.product_stock_item?.id) {
        const p = props.editingBom.product_stock_item
        if (!map.has(Number(p.id))) map.set(Number(p.id), p)
    }
    for (const line of props.editingBom?.lines || []) {
        if (line?.component_stock_item?.id && !map.has(Number(line.component_stock_item.id))) {
            map.set(Number(line.component_stock_item.id), line.component_stock_item)
        }
    }
    return map
})

const selectedProduct = computed(() => {
    const id = parsePositiveSafeId(form.value.product_stock_item_id)
    return id ? stockItemsById.value.get(id) ?? null : null
})

function formatStockItemLabel(stockItem) {
    if (!stockItem) return '-'
    const code = stockItem.item?.code || `#${stockItem.id}`
    const name = stockItem.item?.name || 'Item Stok'
    const unitCode = stockItem.stock_unit?.code || ''
    const fracLabel = stockItem.allows_fraction ? 'desimal' : 'utuh'
    return `${code} — ${name}${unitCode ? ` (${unitCode}, ${fracLabel})` : ''}`
}

async function fetchStockItems(page = 1, append = false) {
    const cid = parsePositiveSafeId(props.companyId)
    if (!cid) return
    if (!canLookup.value) {
        lookupError.value = props.catalogDeniedMessage || 'Izin baca master gudang (warehouse-master.read) diperlukan untuk memuat pilihan item stok.'
        return
    }
    const seq = ++lookupSeq
    stockItemsLoading.value = true
    lookupError.value = ''
    try {
        const res = await listCatalogStockItems(cid, {
            search: stockItemSearch.value.trim(),
            page,
            per_page: 50,
        })
        if (seq !== lookupSeq) return
        if (append) {
            const seen = new Set(stockItems.value.map((i) => Number(i.id)))
            const merged = [...stockItems.value]
            for (const row of res.data) {
                if (!seen.has(Number(row.id))) merged.push(row)
            }
            stockItems.value = merged
        } else {
            stockItems.value = res.data
        }
        stockItemPage.value = res.meta.current_page
        stockItemLastPage.value = res.meta.last_page
    } catch (err) {
        if (seq !== lookupSeq) return
        const parsed = extractApiError(err, 'Gagal memuat daftar item stok.')
        lookupError.value = parsed.status === 403
            ? 'Akses katalog item stok ditolak (403). Diperlukan izin warehouse-master.read.'
            : parsed.message
    } finally {
        if (seq === lookupSeq) stockItemsLoading.value = false
    }
}

function hydrateForm() {
    fieldErrors.value = {}
    lineErrors.value = {}
    formError.value = ''
    conflictMessage.value = ''
    lookupError.value = props.catalogDeniedMessage || ''

    if (props.editingBom) {
        clientRequestId.value = ''
        form.value = {
            product_stock_item_id: String(props.editingBom.product_stock_item_id ?? ''),
            product_unit_id: String(props.editingBom.product_unit_id ?? ''),
            base_output_quantity: formatEditableDecimal(props.editingBom.base_output_quantity),
            note: props.editingBom.note ?? '',
            lines: (props.editingBom.lines || []).length > 0
                ? props.editingBom.lines.map((line) => ({
                    component_stock_item_id: String(line.component_stock_item_id ?? ''),
                    unit_id: String(line.unit_id ?? ''),
                    quantity: formatEditableDecimal(line.quantity),
                }))
                : [{ component_stock_item_id: '', unit_id: '', quantity: '' }],
        }
    } else {
        clientRequestId.value = generateUuidV4()
        form.value = {
            product_stock_item_id: '',
            product_unit_id: '',
            base_output_quantity: '',
            note: '',
            lines: [{ component_stock_item_id: '', unit_id: '', quantity: '' }],
        }
    }
}

watch(
    () => [props.open, props.editingBom, props.companyId, props.userId],
    ([isOpen]) => {
        if (!isOpen) {
            unsubscribePending()
            activePending.value = null
            return
        }
        stockItems.value = Array.isArray(props.initialStockItems) ? [...props.initialStockItems] : []
        stockItemSearch.value = ''
        stockItemPage.value = 1
        stockItemLastPage.value = 1
        hydrateForm()
        bindPendingSync()
        if (stockItems.value.length === 0 && canLookup.value) {
            fetchStockItems(1, false)
        }
    },
    { immediate: true }
)

function onProductChange() {
    const id = parsePositiveSafeId(form.value.product_stock_item_id)
    const meta = id ? stockItemsById.value.get(id) : null
    form.value.product_unit_id = meta?.stock_unit_id ? String(meta.stock_unit_id) : ''
}

function onComponentChange(index) {
    const row = form.value.lines[index]
    if (!row) return
    const id = parsePositiveSafeId(row.component_stock_item_id)
    const meta = id ? stockItemsById.value.get(id) : null
    row.unit_id = meta?.stock_unit_id ? String(meta.stock_unit_id) : ''
}

function addLine() {
    form.value.lines.push({ component_stock_item_id: '', unit_id: '', quantity: '' })
}

function removeLine(index) {
    if (form.value.lines.length <= 1) return
    form.value.lines.splice(index, 1)
}

function mapServerValidationErrors(errors = {}) {
    const top = {}
    const rows = {}
    for (const [key, messages] of Object.entries(errors)) {
        const msg = Array.isArray(messages) ? messages[0] : String(messages)
        const match = /^lines\.(\d+)\.(.+)$/.exec(key)
        if (match) {
            const idx = Number(match[1])
            rows[idx] = { ...(rows[idx] || {}), [match[2]]: msg }
        } else {
            top[key] = msg
        }
    }
    fieldErrors.value = top
    lineErrors.value = rows
}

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
        const result = await createManufacturingBom(reqCompanyId, reqPayload)
        clearPendingCreate(reqUserId, reqCompanyId, 'bom', { expectedClientRequestId: reqUuid })
        emit('pending-changed')
        if (!isSameContext()) return
        syncActivePending()
        const title = result.status === 200 ? 'Draft BOM dipulihkan (Replay)' : 'Draft BOM dibuat'
        showSuccess(title, `Revisi #${result.data.revision} terkonfirmasi dengan UUID asli.`)
        emit('saved', { bom: result.data, status: result.status, companyId: reqCompanyId })
        emit('close')
    } catch (err) {
        const parsed = extractApiError(err, 'Gagal memulihkan pengiriman draft BOM.')
        if (!shouldClearPendingCreateOnError(parsed, { hasPriorUncertainAttempt: true })) {
            markPendingCreateUncertain(reqUserId, reqCompanyId, 'bom', reqUuid)
            emit('pending-changed')
            if (isSameContext()) {
                syncActivePending()
                if (isUnknownManufacturingOutcome(parsed)) {
                    formError.value = 'Respons server masih belum pasti. UUID dan payload asli tetap dipertahankan untuk percobaan ulang.'
                } else if (isReplayAccessBlockedOutcome(parsed)) {
                    formError.value = `Pengiriman ulang tertahan oleh akses/cakupan (${parsed.status}): ${parsed.message} Draft BOM awal mungkin sudah tersimpan di server, sehingga pemulihan pending (UUID & payload asli) tetap dipertahankan dan pembuatan draft baru tetap diblokir sampai akses dipulihkan.`
                } else {
                    if (parsed.status === 422) mapServerValidationErrors(parsed.errors)
                    formError.value = `${parsed.message} Karena percobaan sebelumnya belum terkonfirmasi, pending (UUID & payload asli) tetap dipertahankan agar tidak terjadi duplikasi.`
                }
            }
            return
        }
        clearPendingCreate(reqUserId, reqCompanyId, 'bom', { expectedClientRequestId: reqUuid })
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
    formError.value = ''
    conflictMessage.value = ''
    fieldErrors.value = {}
    lineErrors.value = {}

    if (!isEdit.value) {
        syncActivePending()
        if (activePending.value) {
            await replayActivePending()
            return
        }
    }

    const check = validateBomForm(form.value, {
        stockItemsById: stockItemsById.value,
        isEdit: isEdit.value,
    })
    if (!check.isValid) {
        fieldErrors.value = check.errors
        lineErrors.value = check.lineErrors
        formError.value = 'Periksa kembali isian formulir BOM.'
        return
    }

    const reqCompanyId = parsePositiveSafeId(props.companyId)
    const reqUserId = parsePositiveSafeId(props.userId)
    if (!reqCompanyId) return
    const reqEditBomId = isEdit.value ? Number(props.editingBom.id) : null
    const reqEditVersion = isEdit.value ? Number(props.editingBom.version) : null
    const isSameContext = () => props.open
        && parsePositiveSafeId(props.companyId) === reqCompanyId
        && parsePositiveSafeId(props.userId) === reqUserId
        && (isEdit.value ? Number(props.editingBom?.id) === reqEditBomId : !isEdit.value)

    let reqUuid = null
    let hasPriorUncertainAttempt = false

    submitting.value = true
    try {
        if (isEdit.value) {
            const payload = buildBomUpdatePayload(form.value, reqEditVersion)
            const updated = await updateManufacturingBom(reqCompanyId, reqEditBomId, payload)
            if (!isSameContext()) return
            showSuccess('Draft BOM diperbarui', `Revisi #${updated.revision} (v${updated.version}) berhasil disimpan.`)
            emit('saved', { bom: updated, status: 200, companyId: reqCompanyId })
            emit('close')
            return
        }

        const candidatePayload = buildBomCreatePayload(form.value, clientRequestId.value)
        const acquisition = await withPendingCreateMutex(reqUserId, reqCompanyId, 'bom', () => {
            if (!isSameContext()) {
                return { acquired: false, existing: null, record: null, reused: false, reason: 'context_changed' }
            }
            return acquirePendingCreate(reqUserId, reqCompanyId, 'bom', candidatePayload, {
                summary: {
                    productLabel: formatStockItemLabel(selectedProduct.value),
                    baseOutputQuantity: candidatePayload.base_output_quantity,
                    lineCount: candidatePayload.lines.length,
                },
            })
        })

        if (acquisition.reason === 'context_changed') {
            return
        }

        if (!acquisition.acquired && acquisition.existing) {
            activePending.value = acquisition.existing
            emit('pending-changed')
            formError.value = 'Masih ada pengiriman draft BOM yang belum terkonfirmasi untuk perusahaan ini. Pulihkan pengiriman awal dengan UUID asli agar tidak terjadi duplikasi.'
            return
        }

        if (!acquisition.acquired || !acquisition.record?.payload) {
            if (isSameContext()) {
                formError.value = 'Penyimpanan browser tidak tersedia untuk menyimpan status pemulihan pengiriman. Draft BOM belum dikirim ke server; silakan coba kembali setelah penyimpanan browser tersedia.'
            }
            return
        }

        const reqPayload = acquisition.record.payload
        reqUuid = reqPayload.client_request_id
        hasPriorUncertainAttempt = Boolean(acquisition.reused || acquisition.record.state === 'uncertain')
        clientRequestId.value = reqUuid
        activePending.value = acquisition.record
        emit('pending-changed')

        const result = await createManufacturingBom(reqCompanyId, reqPayload)
        clearPendingCreate(reqUserId, reqCompanyId, 'bom', { expectedClientRequestId: reqUuid })
        emit('pending-changed')
        if (!isSameContext()) return
        syncActivePending()

        const title = result.status === 200 ? 'Draft BOM dipulihkan (Replay)' : 'Draft BOM dibuat'
        showSuccess(title, `Revisi #${result.data.revision} berhasil dicatat.`)
        emit('saved', { bom: result.data, status: result.status, companyId: reqCompanyId })
        emit('close')
    } catch (err) {
        const parsed = extractApiError(err, 'Gagal menyimpan BOM.')
        if (isEdit.value) {
            if (!isSameContext()) return
            if (parsed.status === 422) {
                mapServerValidationErrors(parsed.errors)
                formError.value = parsed.message
            } else if (parsed.status === 409) {
                conflictMessage.value = parsed.message || 'Versi atau status BOM telah berubah. Muat ulang detail sebelum menyimpan.'
            } else if (parsed.status === 403 || parsed.status === 404) {
                showError('Akses ditolak / tidak ditemukan', parsed.message)
                emit('scope-lost', { status: parsed.status, message: parsed.message, companyId: reqCompanyId })
                emit('close')
            } else if (isUnknownManufacturingOutcome(parsed)) {
                conflictMessage.value = 'Respons server belum pasti. Muat ulang detail BOM terlebih dahulu sebelum mencoba menyimpan ulang.'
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
            markPendingCreateUncertain(reqUserId, reqCompanyId, 'bom', reqUuid)
            emit('pending-changed')
            if (isSameContext()) {
                syncActivePending()
                if (isUnknownManufacturingOutcome(parsed)) {
                    formError.value = 'Respons server belum pasti (timeout/jaringan/5xx). UUID dan payload asli disimpan untuk dicoba ulang tanpa membuat duplikat.'
                } else if (isReplayAccessBlockedOutcome(parsed)) {
                    formError.value = `Pengiriman ulang tertahan oleh akses/cakupan (${parsed.status}): ${parsed.message} Draft BOM awal mungkin sudah tersimpan di server, sehingga pemulihan pending (UUID & payload asli) tetap dipertahankan.`
                } else {
                    formError.value = `${parsed.message} Pending (UUID & payload asli) tetap dipertahankan karena percobaan sebelumnya belum terkonfirmasi.`
                }
            }
            return
        }

        // Definitive rejection on first attempt (no prior unconfirmed attempt) -> clear only matching UUID
        clearPendingCreate(reqUserId, reqCompanyId, 'bom', { expectedClientRequestId: reqUuid })
        emit('pending-changed')
        if (!isSameContext()) return
        syncActivePending()

        if (parsed.status === 422) {
            mapServerValidationErrors(parsed.errors)
            formError.value = parsed.message
            clientRequestId.value = generateUuidV4()
        } else if (parsed.status === 409) {
            formError.value = parsed.message
            clientRequestId.value = generateUuidV4()
        } else if (parsed.status === 403 || parsed.status === 404) {
            showError('Akses ditolak', parsed.message)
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
        data-testid="bom-form-modal"
    >
        <div class="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl sm:p-7">
            <div class="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                    <h2 class="text-lg font-semibold text-slate-900">
                        {{ isEdit ? `Ubah Draft BOM — Revisi #${editingBom.revision}` : 'Buat Draft BOM Baru' }}
                    </h2>
                    <p class="mt-1 text-xs text-slate-500">
                        {{ isEdit ? 'Produk ditetapkan saat pembuatan draft. Mengirim lines mengganti seluruh komposisi bahan.' : 'Pilih produk keluaran dan komposisi bahan satu tingkat dengan satuan stok masing-masing.' }}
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
                    data-testid="bom-form-pending-lock"
                >
                    <div class="flex items-start gap-2">
                        <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                        <div>
                            <p class="font-semibold">Pengiriman Draft BOM Sebelumnya Belum Terkonfirmasi</p>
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
                            data-testid="bom-form-retry-pending-btn"
                            @click="replayActivePending"
                        >
                            <RefreshCw class="size-3.5" /> {{ submitting ? 'Mengulang...' : 'Ulangi Kirim (UUID & Payload Asli)' }}
                        </button>
                    </div>
                </div>

                <div v-if="lookupError" class="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" data-testid="bom-lookup-error">
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-600" />
                    <span>{{ lookupError }}</span>
                </div>

                <div v-if="conflictMessage" class="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900" data-testid="bom-form-conflict">
                    <div class="flex items-start gap-2">
                        <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                        <span>{{ conflictMessage }}</span>
                    </div>
                    <div>
                        <button
                            type="button"
                            class="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800"
                            @click="emit('conflict-reload', editingBom.id)"
                        >
                            <RefreshCw class="size-3.5" /> Muat Ulang Detail BOM
                        </button>
                    </div>
                </div>

                <div v-if="formError" class="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800" data-testid="bom-form-error">
                    <AlertCircle class="mt-0.5 size-4 shrink-0 text-rose-600" />
                    <span>{{ formError }}</span>
                </div>

                <!-- Stock item search bar -->
                <div v-if="canLookup" class="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <label class="block text-xs font-medium text-slate-600">Cari Item Stok Perusahaan</label>
                    <div class="mt-1.5 flex flex-wrap items-center gap-2">
                        <div class="relative flex-1">
                            <Search class="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
                            <input
                                v-model="stockItemSearch"
                                type="text"
                                placeholder="Cari kode atau nama item..."
                                class="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-sm focus:border-blue-600 focus:outline-none"
                                data-testid="bom-stock-item-search"
                                @keyup.enter="fetchStockItems(1, false)"
                            />
                        </div>
                        <button
                            type="button"
                            class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                            :disabled="stockItemsLoading"
                            @click="fetchStockItems(1, false)"
                        >
                            Cari
                        </button>
                        <button
                            v-if="stockItemPage < stockItemLastPage"
                            type="button"
                            class="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                            :disabled="stockItemsLoading"
                            data-testid="bom-stock-item-load-more"
                            @click="fetchStockItems(stockItemPage + 1, true)"
                        >
                            Muat Halaman Berikutnya
                        </button>
                    </div>
                </div>

                <!-- Product & Base output -->
                <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                        <label class="block text-xs font-medium text-slate-700">Produk Keluaran *</label>
                        <select
                            v-model="form.product_stock_item_id"
                            :disabled="isEdit || stockItemsLoading"
                            class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100"
                            data-testid="bom-product-select"
                            @change="onProductChange"
                        >
                            <option value="">-- Pilih Produk --</option>
                            <option v-for="item in Array.from(stockItemsById.values())" :key="item.id" :value="String(item.id)">
                                {{ formatStockItemLabel(item) }}
                            </option>
                        </select>
                        <p v-if="fieldErrors.product_stock_item_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.product_stock_item_id }}</p>
                    </div>

                    <div>
                        <label class="block text-xs font-medium text-slate-700">Kuantitas Dasar Keluaran *</label>
                        <div class="mt-1 flex items-center gap-2">
                            <input
                                v-model="form.base_output_quantity"
                                type="text"
                                inputmode="decimal"
                                :placeholder="selectedProduct?.allows_fraction ? 'Contoh: 10 atau 2,5' : 'Contoh: 10'"
                                class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                                data-testid="bom-base-output-input"
                            />
                            <span class="shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-700">
                                {{ selectedProduct?.stock_unit?.code || editingBom?.product_unit?.code || '-' }}
                            </span>
                        </div>
                        <p v-if="fieldErrors.base_output_quantity" class="mt-1 text-xs text-rose-600">{{ fieldErrors.base_output_quantity }}</p>
                        <p v-if="fieldErrors.product_unit_id" class="mt-1 text-xs text-rose-600">{{ fieldErrors.product_unit_id }}</p>
                    </div>
                </div>

                <div>
                    <label class="block text-xs font-medium text-slate-700">Catatan (Opsional)</label>
                    <textarea
                        v-model="form.note"
                        rows="2"
                        maxlength="2000"
                        placeholder="Catatan resep produksi..."
                        class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                        data-testid="bom-note-input"
                    />
                </div>

                <!-- Component lines -->
                <div class="space-y-2.5">
                    <div class="flex items-center justify-between">
                        <label class="text-xs font-semibold uppercase tracking-wider text-slate-700">Komposisi Bahan *</label>
                        <button
                            type="button"
                            class="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
                            data-testid="bom-add-line-btn"
                            @click="addLine"
                        >
                            <Plus class="size-3.5" /> Tambah Bahan
                        </button>
                    </div>
                    <p v-if="fieldErrors.lines" class="text-xs text-rose-600">{{ fieldErrors.lines }}</p>

                    <div
                        v-for="(line, idx) in form.lines"
                        :key="idx"
                        class="rounded-xl border border-slate-200 bg-slate-50/50 p-3"
                        :data-testid="`bom-line-row-${idx}`"
                    >
                        <div class="grid grid-cols-1 gap-3 sm:grid-cols-12">
                            <div class="sm:col-span-7">
                                <label class="block text-[11px] font-medium text-slate-600">Item Bahan</label>
                                <select
                                    v-model="line.component_stock_item_id"
                                    class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                                    :data-testid="`bom-line-item-${idx}`"
                                    @change="onComponentChange(idx)"
                                >
                                    <option value="">-- Pilih Bahan --</option>
                                    <option v-for="item in Array.from(stockItemsById.values())" :key="item.id" :value="String(item.id)">
                                        {{ formatStockItemLabel(item) }}
                                    </option>
                                </select>
                                <p v-if="lineErrors[idx]?.component_stock_item_id" class="mt-1 text-xs text-rose-600">
                                    {{ lineErrors[idx].component_stock_item_id }}
                                </p>
                            </div>
                            <div class="sm:col-span-4">
                                <label class="block text-[11px] font-medium text-slate-600">Kuantitas</label>
                                <div class="mt-1 flex items-center gap-1.5">
                                    <input
                                        v-model="line.quantity"
                                        type="text"
                                        inputmode="decimal"
                                        :placeholder="stockItemsById.get(parsePositiveSafeId(line.component_stock_item_id))?.allows_fraction ? 'Contoh: 4 atau 2,5' : 'Contoh: 4'"
                                        class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm tabular-nums"
                                        :data-testid="`bom-line-qty-${idx}`"
                                    />
                                    <span class="shrink-0 text-xs font-medium text-slate-600">
                                        {{ stockItemsById.get(parsePositiveSafeId(line.component_stock_item_id))?.stock_unit?.code || '-' }}
                                    </span>
                                </div>
                                <p v-if="lineErrors[idx]?.quantity" class="mt-1 text-xs text-rose-600">{{ lineErrors[idx].quantity }}</p>
                                <p v-if="lineErrors[idx]?.unit_id" class="mt-1 text-xs text-rose-600">{{ lineErrors[idx].unit_id }}</p>
                            </div>
                            <div class="flex items-end justify-end sm:col-span-1">
                                <button
                                    type="button"
                                    class="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                                    :disabled="form.lines.length <= 1"
                                    aria-label="Hapus baris bahan"
                                    @click="removeLine(idx)"
                                >
                                    <Trash2 class="size-4" />
                                </button>
                            </div>
                        </div>
                    </div>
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
                    data-testid="bom-submit-btn"
                    @click="handleSubmit"
                >
                    {{ submitting ? 'Menyimpan...' : (!isEdit && activePending ? 'Ulangi Kirim (UUID Asli)' : (isEdit ? 'Simpan Perubahan' : 'Simpan Draft BOM')) }}
                </button>
            </div>
        </div>
    </div>
</template>
