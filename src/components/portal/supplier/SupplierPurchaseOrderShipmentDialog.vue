<script setup>
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import {
    AlertCircle,
    AlertTriangle,
    ArrowLeft,
    ArrowRight,
    CheckCircle2,
    ChevronDown,
    FileCheck2,
    Info,
    Layers,
    Loader2,
    MapPin,
    Plus,
    RefreshCw,
    RotateCcw,
    Send,
    Trash2,
    Truck,
    X,
} from '@lucide/vue'
import BaseButton from '../../ui/BaseButton.vue'
import { createSupplierPortalPurchaseOrderShipment } from '../../../services/supplierPortalServices.js'
import { formatStockQuantity, normalizeQuantityInput } from '../../../utils/stockQuantity.js'
import { formatDestinationLabel } from '../../../utils/purchaseOrderDestination.js'
import { generateUuidV4 } from '../../../utils/uuid.js'
import {
    buildShipmentPayload,
    clearPendingShipmentSnapshot,
    extractValidShipmentId,
    formatScaledQuantity,
    lineAllowsFraction,
    parseScaledQuantity,
    parseShipmentSubmitError,
    savePendingShipmentSnapshot,
    validateShipmentForm,
} from '../../../utils/supplierPurchaseOrderShipment.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    po: { type: Object, default: null },
    shippableLines: { type: Array, default: () => [] },
    receivingDestination: { type: Object, default: null },
    accountKey: { type: [String, Number], default: '' },
    pendingSnapshot: { type: Object, default: null },
    recoveryNote: { type: String, default: '' },
})

const emit = defineEmits(['update:open', 'recorded', 'refresh-needed', 'snapshot-changed'])

const titleId = useId()
const step = ref(1) // 1: Surat Jalan, 2: Material & Lot, 3: Ringkasan
const submitting = ref(false)
const submitError = ref('')
const submitErrorType = ref('') // '' | 'unknown' | 'conflict' | 'validation' | 'forbidden'
const serverFieldErrors = ref({})
const clientErrors = ref({})
const clientLineErrors = ref({})

// Active recovery snapshot (either passed in on reopen/refresh or saved on uncertain outcome)
const activeRecovery = ref(null)
const recoveryOutcomeUncertain = ref(false)

const header = ref({
    delivery_note_number: '',
    customs_document_number: '',
    shipping_carrier: '',
    tracking_number: '',
    shipped_at: '',
    estimated_arrival_date: '',
    notes: '',
})

const lineInputs = ref([])
let submitVersion = 0

const destinationDisplay = computed(() =>
    formatDestinationLabel(props.receivingDestination || props.po?.receiving_destination_snapshot || props.po?.receiving_destination)
)

const shippableById = computed(() =>
    new Map((props.shippableLines || []).map((line) => [Number(line.purchase_order_item_id), line]))
)

const hasServiceLinesInPo = computed(() =>
    (props.po?.items || []).some((item) => item.fulfillment_type === 'service')
)

const selectedCount = computed(() => lineInputs.value.filter((line) => line.selected).length)

const previewValidation = computed(() =>
    validateShipmentForm({
        header: header.value,
        lineInputs: lineInputs.value,
        shippableLines: props.shippableLines,
    })
)

const summaryPayloadItems = computed(() => {
    if (activeRecovery.value?.payload?.items) {
        const meta = activeRecovery.value.itemMeta || {}
        return activeRecovery.value.payload.items.map((item) => {
            const serverLine = shippableById.value.get(Number(item.purchase_order_item_id))
            const m = meta[item.purchase_order_item_id] || {}
            return {
                ...item,
                item_name: m.item_name || serverLine?.item_name || `Item #${item.purchase_order_item_id}`,
                unit_label: m.unit_label || serverLine?.unit_code || serverLine?.unit_name || '',
            }
        })
    }
    return previewValidation.value.validatedItems.map((item) => ({
        ...item,
        item_name: item._meta?.item_name || `Item #${item.purchase_order_item_id}`,
        unit_label: item._meta?.unit_label || '',
    }))
})

const summaryHeader = computed(() => {
    if (activeRecovery.value?.payload) {
        return activeRecovery.value.payload
    }
    return header.value
})

function buildInitialLines() {
    return (props.shippableLines || []).map((line, index) => ({
        purchase_order_item_id: Number(line.purchase_order_item_id),
        selected: props.shippableLines.length === 1 || index === 0,
        quantity_input: '',
        notes: '',
        lots: [],
    }))
}

function resetFormFresh() {
    activeRecovery.value = null
    recoveryOutcomeUncertain.value = false
    step.value = 1
    submitError.value = ''
    submitErrorType.value = ''
    serverFieldErrors.value = {}
    clientErrors.value = {}
    clientLineErrors.value = {}
    header.value = {
        delivery_note_number: '',
        customs_document_number: '',
        shipping_carrier: '',
        tracking_number: '',
        shipped_at: '',
        estimated_arrival_date: '',
        notes: '',
    }
    lineInputs.value = buildInitialLines()
}

function hydrateFromOpen() {
    submitError.value = ''
    submitErrorType.value = ''
    serverFieldErrors.value = {}
    clientErrors.value = {}
    clientLineErrors.value = {}

    if (props.pendingSnapshot) {
        activeRecovery.value = props.pendingSnapshot
        recoveryOutcomeUncertain.value = true
        step.value = 3
        return
    }

    resetFormFresh()
}

function fillRemaining(entry) {
    const serverLine = shippableById.value.get(Number(entry.purchase_order_item_id))
    if (!serverLine) return
    const formatted = formatStockQuantity(serverLine.remaining_quantity).replace(/\./g, '')
    entry.selected = true
    entry.quantity_input = formatted
    clearLineError(entry.purchase_order_item_id)
}

function addLotRow(entry) {
    entry.selected = true
    entry.lots.push({
        lot_number: '',
        quantity_input: '',
        manufacture_date: '',
        expiry_date: '',
        notes: '',
    })
}

function removeLotRow(entry, lotIdx) {
    entry.lots.splice(lotIdx, 1)
    clearLineError(entry.purchase_order_item_id)
}

function clearLineError(itemId) {
    if (clientLineErrors.value[itemId]) {
        const next = { ...clientLineErrors.value }
        delete next[itemId]
        clientLineErrors.value = next
    }
}

function computeLotTotalStatus(entry) {
    const serverLine = shippableById.value.get(Number(entry.purchase_order_item_id))
    const unitLabel = serverLine?.unit_code || serverLine?.unit_name || ''
    const allowsFraction = lineAllowsFraction(serverLine)
    const qtyNorm = normalizeQuantityInput(String(entry.quantity_input ?? ''), { allowsFraction })
    const lineScaled = qtyNorm.valid ? parseScaledQuantity(qtyNorm.scaled) : null

    let lotTotal = 0n
    let hasInvalidLot = false
    for (const lot of entry.lots || []) {
        const lNorm = normalizeQuantityInput(String(lot.quantity_input ?? ''), { allowsFraction })
        if (!lNorm.valid) {
            hasInvalidLot = true
            continue
        }
        lotTotal += parseScaledQuantity(lNorm.scaled) ?? 0n
    }

    const matches = !hasInvalidLot && lineScaled !== null && lotTotal === lineScaled
    return {
        lotTotalFormatted: formatScaledQuantity(lotTotal, unitLabel),
        targetFormatted: lineScaled !== null ? formatScaledQuantity(lineScaled, unitLabel) : '—',
        matches,
    }
}

function goToStep2() {
    clientErrors.value = {}
    const dn = String(header.value.delivery_note_number || '').trim()
    if (!dn) {
        clientErrors.value = { delivery_note_number: 'Nomor surat jalan wajib diisi.' }
        return
    }
    if (dn.length > 100) {
        clientErrors.value = { delivery_note_number: 'Nomor surat jalan maksimal 100 karakter.' }
        return
    }
    if (String(header.value.customs_document_number || '').trim().length > 100) {
        clientErrors.value = { customs_document_number: 'Nomor BC referensi maksimal 100 karakter.' }
        return
    }
    if (!lineInputs.value.length && props.shippableLines.length) {
        lineInputs.value = buildInitialLines()
    }
    step.value = 2
}

function goToStep3() {
    const result = validateShipmentForm({
        header: header.value,
        lineInputs: lineInputs.value,
        shippableLines: props.shippableLines,
    })
    clientErrors.value = result.errors
    clientLineErrors.value = result.lineErrors
    if (!result.valid) return
    step.value = 3
}

async function submitShipment() {
    if (submitting.value || !props.po?.id) return

    const poId = props.po.id
    const accountKey = props.accountKey
    const isRetryFromRecovery = Boolean(activeRecovery.value)
    const wasUncertainBefore = recoveryOutcomeUncertain.value

    let payload
    let itemMeta = {}

    if (isRetryFromRecovery) {
        payload = activeRecovery.value.payload
        itemMeta = activeRecovery.value.itemMeta || {}
    } else {
        const result = validateShipmentForm({
            header: header.value,
            lineInputs: lineInputs.value,
            shippableLines: props.shippableLines,
        })
        clientErrors.value = result.errors
        clientLineErrors.value = result.lineErrors
        if (!result.valid) {
            step.value = result.errors.delivery_note_number || result.errors.customs_document_number ? 1 : 2
            return
        }

        const uuid = generateUuidV4()
        payload = buildShipmentPayload({
            clientRequestId: uuid,
            header: header.value,
            validatedItems: result.validatedItems,
        })
        for (const item of result.validatedItems) {
            itemMeta[item.purchase_order_item_id] = item._meta
        }

        // Persist snapshot BEFORE POST. If storage fails, abort with ZERO POST and keep all form inputs intact.
        const saved = savePendingShipmentSnapshot(accountKey, poId, payload, itemMeta)
        if (!saved.ok) {
            submitErrorType.value = 'storage'
            submitError.value = saved.reason
            serverFieldErrors.value = {}
            return
        }

        activeRecovery.value = saved.record
        emit('snapshot-changed', activeRecovery.value)
    }

    const requestUuid = payload.client_request_id
    const version = ++submitVersion
    submitting.value = true
    submitError.value = ''
    submitErrorType.value = ''
    serverFieldErrors.value = {}

    const isSameActiveContext = () =>
        version === submitVersion
        && props.open
        && String(props.po?.id) === String(poId)
        && String(props.accountKey) === String(accountKey)

    try {
        const response = await createSupplierPortalPurchaseOrderShipment(poId, payload)
        const shipmentId = extractValidShipmentId(response)

        if (shipmentId !== null) {
            // Origin snapshot cleanup is decoupled from active UI context and strictly matched by UUID.
            clearPendingShipmentSnapshot(accountKey, poId, requestUuid)
            if (!isSameActiveContext()) {
                return
            }

            activeRecovery.value = null
            recoveryOutcomeUncertain.value = false
            emit('snapshot-changed', null)
            emit('recorded', {
                response,
                shipmentId,
                isReplay: response?._httpStatus === 200,
                poId,
                accountKey,
            })
            emit('update:open', false)
            return
        }

        // 200/201 response without a valid shipment ID: never overwrite sessionStorage (initial snapshot already persisted before POST).
        if (!isSameActiveContext()) {
            return
        }

        submitErrorType.value = 'unknown'
        recoveryOutcomeUncertain.value = true
        submitError.value = 'Respons server tidak menyertakan ID pengiriman yang valid. Hasil pencatatan belum pasti—gunakan Coba Lagi atau Muat ulang riwayat.'
        emit('snapshot-changed', activeRecovery.value)
    } catch (err) {
        const parsed = parseShipmentSubmitError(err)
        const isDefinitiveFirstRejection = !isRetryFromRecovery
            && !wasUncertainBefore
            && (parsed.isValidation || parsed.isForbidden || parsed.isNotFound)

        if (isDefinitiveFirstRejection) {
            // Clean rejected fresh attempt (server confirmed not saved): clear origin snapshot only when UUID matches.
            clearPendingShipmentSnapshot(accountKey, poId, requestUuid)
        }

        // Never re-write snapshot on error branches; initial snapshot before first POST is sufficient for retry
        // and prevents a late response from overwriting a newer shipment's snapshot on the same PO.
        if (!isSameActiveContext()) {
            return
        }

        submitError.value = parsed.message
        serverFieldErrors.value = parsed.fieldErrors

        if (parsed.isUnknownOutcome) {
            submitErrorType.value = 'unknown'
            recoveryOutcomeUncertain.value = true
            emit('snapshot-changed', activeRecovery.value)
        } else if (parsed.isConflict) {
            submitErrorType.value = 'conflict'
            recoveryOutcomeUncertain.value = true
            emit('snapshot-changed', activeRecovery.value)
            emit('refresh-needed')
        } else if (parsed.isValidation) {
            submitErrorType.value = 'validation'
            if (parsed.shouldRefreshRemaining) {
                emit('refresh-needed')
            }

            if (isRetryFromRecovery || wasUncertainBefore) {
                // Keep snapshot locked when retry of an uncertain request is rejected until confirmed via history/replay.
                recoveryOutcomeUncertain.value = true
                emit('snapshot-changed', activeRecovery.value)
            } else {
                activeRecovery.value = null
                recoveryOutcomeUncertain.value = false
                emit('snapshot-changed', null)

                if (parsed.fieldErrors.delivery_note_number || parsed.fieldErrors.customs_document_number) {
                    step.value = 1
                } else if (Object.keys(parsed.fieldErrors).some((k) => k === 'items' || k.startsWith('items.'))) {
                    step.value = 2
                }
            }
        } else {
            submitErrorType.value = 'forbidden'
            if (!isRetryFromRecovery && !wasUncertainBefore) {
                activeRecovery.value = null
                recoveryOutcomeUncertain.value = false
                emit('snapshot-changed', null)
            } else {
                recoveryOutcomeUncertain.value = true
                emit('snapshot-changed', activeRecovery.value)
            }
        }
    } finally {
        if (version === submitVersion) {
            submitting.value = false
        }
    }
}

function close() {
    if (submitting.value) return
    emit('update:open', false)
}

function onKeydown(event) {
    if (props.open && event.key === 'Escape') {
        event.stopPropagation()
        close()
    }
}

watch(
    [() => props.open, () => props.po?.id, () => props.accountKey],
    ([isOpen]) => {
        submitVersion++
        submitting.value = false
        if (isOpen) {
            hydrateFromOpen()
        }
    },
    { immediate: true }
)

onMounted(() => document.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
    document.removeEventListener('keydown', onKeydown)
    submitVersion++
})
</script>

<template>
    <Teleport to="body">
        <div
            v-if="open"
            class="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/45 p-2.5 sm:p-5 overflow-y-auto"
            @click.self="close"
        >
            <section
                role="dialog"
                aria-modal="true"
                :aria-labelledby="titleId"
                class="my-auto flex w-full max-w-3xl max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
                @click.stop
            >
                <!-- Header -->
                <header class="flex items-start justify-between gap-4 border-b border-slate-200 bg-slate-50 px-5 py-4 sm:px-6">
                    <div class="flex items-start gap-3 min-w-0">
                        <span class="flex size-10 shrink-0 items-center justify-center rounded-xl border border-blue-100 bg-blue-50 text-[#014BAA]">
                            <Truck class="size-5" aria-hidden="true" />
                        </span>
                        <div class="min-w-0">
                            <h3 :id="titleId" class="text-base font-bold text-slate-900 sm:text-lg">
                                {{ activeRecovery ? 'Lanjutkan / Coba Lagi Kiriman' : 'Catat Pengiriman PO' }}
                            </h3>
                            <p class="mt-0.5 text-xs text-slate-500 sm:text-sm">
                                {{ po?.po_number }} · Tujuan: {{ destinationDisplay }}
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        aria-label="Tutup dialog catat pengiriman"
                        :disabled="submitting"
                        class="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 disabled:opacity-40 cursor-pointer"
                        @click="close"
                    >
                        <X class="size-5" />
                    </button>
                </header>

                <!-- Step Indicator (when not in locked recovery mode) -->
                <nav
                    v-if="!activeRecovery"
                    aria-label="Tahapan form pengiriman"
                    class="grid grid-cols-3 border-b border-slate-200 bg-white text-xs font-semibold"
                >
                    <div
                        v-for="s in [{ id: 1, label: '1. Surat Jalan' }, { id: 2, label: '2. Material & Lot' }, { id: 3, label: '3. Ringkasan' }]"
                        :key="s.id"
                        class="border-b-2 px-3 py-2.5 text-center transition-colors"
                        :class="step === s.id
                            ? 'border-[#014BAA] bg-blue-50/50 text-[#014BAA]'
                            : step > s.id
                                ? 'border-emerald-500 text-emerald-700'
                                : 'border-transparent text-slate-400'"
                    >
                        {{ s.label }}
                    </div>
                </nav>

                <!-- Body -->
                <div class="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-5 sm:p-6">
                    <!-- Server / Recovery Error Alert -->
                    <div
                        v-if="submitError || (activeRecovery && recoveryNote)"
                        role="alert"
                        class="rounded-xl border p-4 text-sm space-y-2"
                        :class="submitErrorType === 'unknown' || submitErrorType === 'conflict' || (!submitError && activeRecovery)
                            ? 'border-amber-300 bg-amber-50 text-amber-950'
                            : 'border-rose-200 bg-rose-50 text-rose-900'"
                    >
                        <div class="flex items-start gap-2.5">
                            <AlertTriangle v-if="submitErrorType === 'unknown' || submitErrorType === 'conflict' || (!submitError && activeRecovery)" class="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden="true" />
                            <AlertCircle v-else class="mt-0.5 size-4 shrink-0 text-rose-600" aria-hidden="true" />
                            <div class="min-w-0 space-y-1">
                                <p class="font-semibold">{{ submitError || recoveryNote }}</p>
                                <ul v-if="Object.keys(serverFieldErrors).length > 1" class="list-disc pl-4 text-xs space-y-0.5">
                                    <li v-for="(msg, key) in serverFieldErrors" :key="key">{{ msg }}</li>
                                </ul>
                            </div>
                        </div>
                        <div v-if="activeRecovery" class="flex flex-wrap gap-2 pt-1">
                            <button
                                type="button"
                                class="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer"
                                @click="$emit('refresh-needed')"
                            >
                                <RefreshCw class="size-3.5" />
                                Muat ulang riwayat
                            </button>
                        </div>
                    </div>

                    <!-- STEP 1: Surat Jalan & Referensi -->
                    <div v-if="step === 1 && !activeRecovery" class="space-y-4">
                        <div class="rounded-xl border border-blue-200/80 bg-blue-50/40 px-4 py-3 text-xs text-slate-700 flex items-start gap-2.5">
                            <MapPin class="mt-0.5 size-4 shrink-0 text-[#014BAA]" aria-hidden="true" />
                            <div>
                                <p class="font-semibold text-slate-900">Tujuan penerimaan gudang</p>
                                <p class="mt-0.5">{{ destinationDisplay }}</p>
                            </div>
                        </div>

                        <div class="space-y-1.5">
                            <label for="shp-delivery-note" class="block text-sm font-semibold text-slate-800">
                                Nomor Surat Jalan <span class="text-rose-600">*</span>
                            </label>
                            <input
                                id="shp-delivery-note"
                                v-model="header.delivery_note_number"
                                type="text"
                                maxlength="100"
                                required
                                autocomplete="off"
                                placeholder="Contoh: SJ-2026-11-001"
                                :aria-invalid="Boolean(clientErrors.delivery_note_number || serverFieldErrors.delivery_note_number) || undefined"
                                class="w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#014BAA] focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                                :class="clientErrors.delivery_note_number || serverFieldErrors.delivery_note_number ? 'border-rose-400 ring-1 ring-rose-300' : 'border-slate-300'"
                            />
                            <p v-if="clientErrors.delivery_note_number || serverFieldErrors.delivery_note_number" role="alert" class="text-xs font-medium text-rose-700">
                                {{ clientErrors.delivery_note_number || serverFieldErrors.delivery_note_number }}
                            </p>
                        </div>

                        <div class="space-y-1.5">
                            <label for="shp-customs-number" class="block text-sm font-semibold text-slate-800">
                                Nomor BC Referensi <span class="font-normal text-slate-400">(opsional · 1 nomor per kiriman)</span>
                            </label>
                            <input
                                id="shp-customs-number"
                                v-model="header.customs_document_number"
                                type="text"
                                maxlength="100"
                                autocomplete="off"
                                placeholder="Contoh: BC-23-000123 (opsional)"
                                class="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#014BAA] focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                            />
                            <p class="text-xs text-slate-500">
                                Disimpan sebagai referensi pengiriman saja. Penetapan nomor BC resmi per material/lot dilakukan tim Exim saat penerimaan barang.
                            </p>
                            <p v-if="clientErrors.customs_document_number || serverFieldErrors.customs_document_number" role="alert" class="text-xs font-medium text-rose-700">
                                {{ clientErrors.customs_document_number || serverFieldErrors.customs_document_number }}
                            </p>
                        </div>

                        <!-- Collapsible Optional Logistics Details -->
                        <details class="optional-details rounded-xl border border-slate-200 bg-slate-50/50">
                            <summary class="flex cursor-pointer items-center justify-between gap-2 px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 rounded-xl">
                                <span>Detail tambahan (ekspedisi, nomor resi, jadwal, catatan)</span>
                                <ChevronDown class="opt-chevron size-4 shrink-0 text-slate-400 transition-transform" aria-hidden="true" />
                            </summary>
                            <div class="grid grid-cols-1 gap-4 border-t border-slate-200/80 p-4 sm:grid-cols-2">
                                <div class="space-y-1">
                                    <label for="shp-carrier" class="block text-xs font-semibold text-slate-700">Ekspedisi / kurir</label>
                                    <input
                                        id="shp-carrier"
                                        v-model="header.shipping_carrier"
                                        type="text"
                                        maxlength="100"
                                        placeholder="Contoh: JNE Cargo / Armada Internal"
                                        class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none"
                                    />
                                </div>
                                <div class="space-y-1">
                                    <label for="shp-tracking" class="block text-xs font-semibold text-slate-700">Nomor resi / kendaraan</label>
                                    <input
                                        id="shp-tracking"
                                        v-model="header.tracking_number"
                                        type="text"
                                        maxlength="100"
                                        placeholder="Contoh: TRK-889201"
                                        class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none"
                                    />
                                </div>
                                <div class="space-y-1">
                                    <label for="shp-shipped-at" class="block text-xs font-semibold text-slate-700">Tanggal kirim</label>
                                    <input
                                        id="shp-shipped-at"
                                        v-model="header.shipped_at"
                                        type="date"
                                        class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none"
                                    />
                                </div>
                                <div class="space-y-1">
                                    <label for="shp-eta" class="block text-xs font-semibold text-slate-700">Estimasi tiba</label>
                                    <input
                                        id="shp-eta"
                                        v-model="header.estimated_arrival_date"
                                        type="date"
                                        class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none"
                                    />
                                </div>
                                <div class="space-y-1 sm:col-span-2">
                                    <label for="shp-notes" class="block text-xs font-semibold text-slate-700">Catatan pengiriman</label>
                                    <textarea
                                        id="shp-notes"
                                        v-model="header.notes"
                                        rows="2"
                                        maxlength="2000"
                                        placeholder="Catatan kemasan, suhu, atau instruksi bongkar…"
                                        class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#014BAA] focus:outline-none"
                                    />
                                </div>
                            </div>
                        </details>
                    </div>

                    <!-- STEP 2: Pilih Material & Rincian Lot -->
                    <div v-else-if="step === 2 && !activeRecovery" class="space-y-4">
                        <div v-if="hasServiceLinesInPo" class="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                            <Info class="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden="true" />
                            <span>Hanya baris bertipe <strong>Barang</strong> dengan sisa kirim &gt; 0 yang ditampilkan di sini. Baris jasa tidak dicatat sebagai pengiriman fisik.</span>
                        </div>

                        <p v-if="clientErrors.items || serverFieldErrors.items" role="alert" class="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
                            {{ clientErrors.items || serverFieldErrors.items }}
                        </p>

                        <div class="space-y-4">
                            <article
                                v-for="entry in lineInputs"
                                :key="entry.purchase_order_item_id"
                                class="rounded-xl border p-4 space-y-3 transition-colors"
                                :class="entry.selected ? 'border-blue-300 bg-blue-50/20' : 'border-slate-200 bg-slate-50/40'"
                            >
                                <div class="flex flex-wrap items-start justify-between gap-3">
                                    <label class="flex items-start gap-3 cursor-pointer min-w-0 flex-1">
                                        <input
                                            v-model="entry.selected"
                                            type="checkbox"
                                            class="mt-1 size-4 rounded border-slate-300 accent-[#014BAA]"
                                        />
                                        <span class="min-w-0">
                                            <span class="block text-sm font-bold text-slate-900 break-words">
                                                {{ shippableById.get(entry.purchase_order_item_id)?.item_name }}
                                            </span>
                                            <span class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                                                <span>Dipesan: <strong class="text-slate-700">{{ formatStockQuantity(shippableById.get(entry.purchase_order_item_id)?.ordered_quantity, shippableById.get(entry.purchase_order_item_id)?.unit_code || shippableById.get(entry.purchase_order_item_id)?.unit_name) }}</strong></span>
                                                <span aria-hidden="true">·</span>
                                                <span>Sisa kirim: <strong class="text-[#014BAA]">{{ formatStockQuantity(shippableById.get(entry.purchase_order_item_id)?.remaining_quantity, shippableById.get(entry.purchase_order_item_id)?.unit_code || shippableById.get(entry.purchase_order_item_id)?.unit_name) }}</strong></span>
                                            </span>
                                        </span>
                                    </label>

                                    <button
                                        type="button"
                                        class="shrink-0 rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-xs font-semibold text-[#014BAA] hover:bg-blue-50 cursor-pointer"
                                        @click="fillRemaining(entry)"
                                    >
                                        Isi sisa penuh
                                    </button>
                                </div>

                                <div v-if="entry.selected" class="space-y-3 border-t border-slate-200/80 pt-3">
                                    <div class="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
                                        <div class="space-y-1">
                                            <label :for="`qty-${entry.purchase_order_item_id}`" class="block text-xs font-semibold text-slate-700">
                                                Jumlah dikirim <span class="text-rose-600">*</span>
                                                <span class="font-normal text-slate-500">
                                                    ({{ lineAllowsFraction(shippableById.get(entry.purchase_order_item_id)) ? 'maks. 4 angka desimal' : 'bilangan bulat' }})
                                                </span>
                                            </label>
                                            <div class="flex items-stretch">
                                                <input
                                                    :id="`qty-${entry.purchase_order_item_id}`"
                                                    v-model="entry.quantity_input"
                                                    type="text"
                                                    inputmode="decimal"
                                                    autocomplete="off"
                                                    placeholder="Contoh: 30 atau 12,5"
                                                    :aria-invalid="Boolean(clientLineErrors[entry.purchase_order_item_id]?.quantity) || undefined"
                                                    class="min-w-0 flex-1 rounded-l-xl border bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#014BAA] focus:outline-none"
                                                    :class="clientLineErrors[entry.purchase_order_item_id]?.quantity ? 'border-rose-400' : 'border-slate-300'"
                                                    @input="clearLineError(entry.purchase_order_item_id)"
                                                />
                                                <span class="inline-flex items-center rounded-r-xl border border-l-0 border-slate-300 bg-slate-100 px-3 text-xs font-semibold text-slate-700">
                                                    {{ shippableById.get(entry.purchase_order_item_id)?.unit_code || shippableById.get(entry.purchase_order_item_id)?.unit_name || 'Unit' }}
                                                </span>
                                            </div>
                                            <p v-if="clientLineErrors[entry.purchase_order_item_id]?.quantity" role="alert" class="text-xs font-medium text-rose-700">
                                                {{ clientLineErrors[entry.purchase_order_item_id].quantity }}
                                            </p>
                                        </div>

                                        <div class="flex items-end">
                                            <button
                                                type="button"
                                                class="inline-flex w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                                                @click="addLotRow(entry)"
                                            >
                                                <Plus class="size-3.5 text-[#014BAA]" />
                                                Tambah lot (opsional)
                                            </button>
                                        </div>
                                    </div>

                                    <!-- Optional Lots Editor -->
                                    <div v-if="entry.lots.length" class="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3.5">
                                        <div class="flex flex-wrap items-center justify-between gap-2">
                                            <span class="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                                                <Layers class="size-3.5 text-[#014BAA]" aria-hidden="true" />
                                                Rincian lot ({{ entry.lots.length }} lot)
                                            </span>
                                            <span
                                                class="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                                                :class="computeLotTotalStatus(entry).matches
                                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                    : 'bg-amber-50 text-amber-800 border border-amber-200'"
                                            >
                                                Total lot: {{ computeLotTotalStatus(entry).lotTotalFormatted }} / {{ computeLotTotalStatus(entry).targetFormatted }}
                                            </span>
                                        </div>

                                        <div
                                            v-for="(lot, lotIdx) in entry.lots"
                                            :key="lotIdx"
                                            class="grid grid-cols-1 gap-2.5 rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 sm:grid-cols-12"
                                        >
                                            <div class="sm:col-span-5 space-y-1">
                                                <label :for="`lot-no-${entry.purchase_order_item_id}-${lotIdx}`" class="block text-[11px] font-semibold text-slate-700">
                                                    Nomor Lot <span class="text-rose-600">*</span>
                                                </label>
                                                <input
                                                    :id="`lot-no-${entry.purchase_order_item_id}-${lotIdx}`"
                                                    v-model="lot.lot_number"
                                                    type="text"
                                                    maxlength="100"
                                                    placeholder="Contoh: LOT-26A"
                                                    class="w-full rounded-lg border bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#014BAA] focus:outline-none"
                                                    :class="clientLineErrors[entry.purchase_order_item_id]?.lots?.[lotIdx]?.lot_number ? 'border-rose-400' : 'border-slate-300'"
                                                    @input="clearLineError(entry.purchase_order_item_id)"
                                                />
                                                <p v-if="clientLineErrors[entry.purchase_order_item_id]?.lots?.[lotIdx]?.lot_number" role="alert" class="text-[11px] font-medium text-rose-700">
                                                    {{ clientLineErrors[entry.purchase_order_item_id].lots[lotIdx].lot_number }}
                                                </p>
                                            </div>

                                            <div class="sm:col-span-3 space-y-1">
                                                <label :for="`lot-qty-${entry.purchase_order_item_id}-${lotIdx}`" class="block text-[11px] font-semibold text-slate-700">
                                                    Jumlah ({{ shippableById.get(entry.purchase_order_item_id)?.unit_code || shippableById.get(entry.purchase_order_item_id)?.unit_name }}) <span class="text-rose-600">*</span>
                                                </label>
                                                <input
                                                    :id="`lot-qty-${entry.purchase_order_item_id}-${lotIdx}`"
                                                    v-model="lot.quantity_input"
                                                    type="text"
                                                    inputmode="decimal"
                                                    placeholder="Contoh: 12,5"
                                                    class="w-full rounded-lg border bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#014BAA] focus:outline-none"
                                                    :class="clientLineErrors[entry.purchase_order_item_id]?.lots?.[lotIdx]?.quantity ? 'border-rose-400' : 'border-slate-300'"
                                                    @input="clearLineError(entry.purchase_order_item_id)"
                                                />
                                                <p v-if="clientLineErrors[entry.purchase_order_item_id]?.lots?.[lotIdx]?.quantity" role="alert" class="text-[11px] font-medium text-rose-700">
                                                    {{ clientLineErrors[entry.purchase_order_item_id].lots[lotIdx].quantity }}
                                                </p>
                                            </div>

                                            <div class="sm:col-span-3 space-y-1">
                                                <label :for="`lot-exp-${entry.purchase_order_item_id}-${lotIdx}`" class="block text-[11px] font-semibold text-slate-700">
                                                    Kedaluwarsa (opsional)
                                                </label>
                                                <input
                                                    :id="`lot-exp-${entry.purchase_order_item_id}-${lotIdx}`"
                                                    v-model="lot.expiry_date"
                                                    type="date"
                                                    class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 focus:border-[#014BAA] focus:outline-none"
                                                />
                                            </div>

                                            <div class="sm:col-span-1 flex items-end justify-end">
                                                <button
                                                    type="button"
                                                    :aria-label="`Hapus lot ${lotIdx + 1}`"
                                                    class="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                                                    @click="removeLotRow(entry, lotIdx)"
                                                >
                                                    <Trash2 class="size-4" />
                                                </button>
                                            </div>
                                        </div>

                                        <p v-if="clientLineErrors[entry.purchase_order_item_id]?.lotsSummary" role="alert" class="text-xs font-medium text-rose-700">
                                            {{ clientLineErrors[entry.purchase_order_item_id].lotsSummary }}
                                        </p>
                                    </div>
                                </div>
                            </article>
                        </div>
                    </div>

                    <!-- STEP 3: Ringkasan & Konfirmasi Kirim (atau Mode Pemulihan Retry) -->
                    <div v-else class="space-y-4">
                        <div
                            v-if="activeRecovery"
                            class="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900"
                        >
                            <RotateCcw class="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden="true" />
                            <div class="min-w-0 space-y-1">
                                <p class="font-semibold">Mode pemulihan kiriman tertunda (Idempoten)</p>
                                <p class="leading-relaxed text-amber-800">
                                    Payload dan ID transaksi (<code class="font-mono text-[11px]">{{ activeRecovery.payload.client_request_id }}</code>) dikunci agar percobaan ulang tidak pernah membuat catatan pengiriman ganda.
                                </p>
                            </div>
                        </div>

                        <dl class="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs sm:grid-cols-2">
                            <div>
                                <dt class="text-slate-500">Nomor Surat Jalan</dt>
                                <dd class="mt-0.5 font-mono text-sm font-bold text-slate-900">{{ summaryHeader.delivery_note_number }}</dd>
                            </div>
                            <div>
                                <dt class="text-slate-500">Nomor BC Referensi</dt>
                                <dd class="mt-0.5 font-mono text-sm font-semibold text-[#014BAA]">
                                    <span v-if="summaryHeader.customs_document_number" class="inline-flex items-center gap-1">
                                        <FileCheck2 class="size-3.5" aria-hidden="true" />
                                        {{ summaryHeader.customs_document_number }}
                                    </span>
                                    <span v-else class="font-sans font-normal text-slate-400">Tidak dicantumkan</span>
                                </dd>
                            </div>
                            <div class="sm:col-span-2 border-t border-slate-200/80 pt-2.5">
                                <dt class="text-slate-500">Tujuan Penerimaan Gudang</dt>
                                <dd class="mt-0.5 text-sm font-semibold text-slate-900">{{ destinationDisplay }}</dd>
                            </div>
                            <div v-if="summaryHeader.shipping_carrier || summaryHeader.tracking_number">
                                <dt class="text-slate-500">Ekspedisi / Resi</dt>
                                <dd class="mt-0.5 font-medium text-slate-800">{{ [summaryHeader.shipping_carrier, summaryHeader.tracking_number].filter(Boolean).join(' · ') }}</dd>
                            </div>
                            <div v-if="summaryHeader.notes" class="sm:col-span-2">
                                <dt class="text-slate-500">Catatan</dt>
                                <dd class="mt-0.5 whitespace-pre-line text-slate-700">{{ summaryHeader.notes }}</dd>
                            </div>
                        </dl>

                        <div class="space-y-2.5">
                            <h4 class="text-sm font-semibold text-slate-900">Material yang akan dikirim ({{ summaryPayloadItems.length }} baris)</h4>
                            <div
                                v-for="item in summaryPayloadItems"
                                :key="item.purchase_order_item_id"
                                class="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2"
                            >
                                <div class="flex flex-wrap items-baseline justify-between gap-2">
                                    <p class="text-sm font-bold text-slate-900">{{ item.item_name }}</p>
                                    <p class="text-sm font-bold text-[#014BAA] tabular-nums">
                                        {{ formatStockQuantity(item.quantity_shipped, item.unit_label) }}
                                    </p>
                                </div>
                                <div v-if="item.lots?.length" class="divide-y divide-slate-100 rounded-lg border border-slate-100 bg-slate-50/70">
                                    <div
                                        v-for="(lot, idx) in item.lots"
                                        :key="idx"
                                        class="flex items-center justify-between gap-2 px-3 py-1.5 text-xs"
                                    >
                                        <span class="font-mono font-semibold text-slate-700">{{ lot.lot_number }}</span>
                                        <span class="font-semibold text-slate-900 tabular-nums">{{ formatStockQuantity(lot.quantity, item.unit_label) }}</span>
                                    </div>
                                </div>
                                <p v-else class="text-xs text-slate-400">Tanpa rincian lot.</p>
                            </div>
                        </div>

                        <p class="flex items-center gap-1.5 text-xs text-slate-500">
                            <CheckCircle2 class="size-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
                            <span>Pencatatan pengiriman ini memperbarui progres pengiriman PO dan belum mengubah saldo stok gudang sampai penerimaan (Goods Receipt) diproses.</span>
                        </p>
                    </div>
                </div>

                <!-- Footer -->
                <footer class="flex flex-col-reverse gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                    <div class="flex flex-wrap gap-2">
                        <BaseButton
                            v-if="!activeRecovery && step > 1"
                            type="button"
                            variant="secondary"
                            size="sm"
                            :disabled="submitting"
                            @click="step -= 1"
                        >
                            <ArrowLeft class="size-4" />
                            Kembali
                        </BaseButton>
                        <BaseButton
                            v-if="activeRecovery"
                            type="button"
                            variant="secondary"
                            size="sm"
                            :disabled="submitting"
                            @click="$emit('refresh-needed')"
                        >
                            <RefreshCw class="size-4" />
                            Muat ulang riwayat
                        </BaseButton>
                    </div>

                    <div class="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
                        <BaseButton type="button" variant="secondary" size="sm" :disabled="submitting" @click="close">
                            Batal
                        </BaseButton>

                        <BaseButton v-if="!activeRecovery && step === 1" type="button" size="sm" @click="goToStep2">
                            <span>Lanjut pilih material</span>
                            <ArrowRight class="size-4" />
                        </BaseButton>

                        <BaseButton v-else-if="!activeRecovery && step === 2" type="button" size="sm" :disabled="selectedCount === 0" @click="goToStep3">
                            <span>Tinjau ringkasan</span>
                            <ArrowRight class="size-4" />
                        </BaseButton>

                        <BaseButton
                            v-else
                            type="button"
                            size="sm"
                            :disabled="submitting"
                            @click="submitShipment"
                        >
                            <Loader2 v-if="submitting" class="size-4 animate-spin" />
                            <RotateCcw v-else-if="activeRecovery" class="size-4" />
                            <Send v-else class="size-4" />
                            <span>{{ submitting ? 'Mengirim…' : activeRecovery ? 'Coba Lagi Kirim' : 'Kirim Catatan Pengiriman' }}</span>
                        </BaseButton>
                    </div>
                </footer>
            </section>
        </div>
    </Teleport>
</template>

<style scoped>
.optional-details summary {
    list-style: none;
}
.optional-details summary::-webkit-details-marker {
    display: none;
}
.optional-details[open] > summary .opt-chevron {
    transform: rotate(180deg);
}
@media (prefers-reduced-motion: reduce) {
    .opt-chevron {
        transition: none;
    }
}
</style>
