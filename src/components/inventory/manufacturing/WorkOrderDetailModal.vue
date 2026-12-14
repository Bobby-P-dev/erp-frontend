<script setup>
import { ref, computed, watch, nextTick, onBeforeUnmount, useId } from 'vue'
import { RouterLink } from 'vue-router'
import {
    X,
    CheckCircle2,
    Ban,
    Pencil,
    AlertCircle,
    Info,
    ExternalLink,
    ChevronDown,
    ChevronUp,
    MoreVertical,
    PackagePlus,
    Factory,
    Undo2,
    ShieldCheck,
    ArrowRightLeft,
    Lock,
    Unlock,
} from '@lucide/vue'
import WorkOrderOperationsPanel from './WorkOrderOperationsPanel.vue'
import {
    releaseManufacturingWorkOrder,
    cancelManufacturingWorkOrder,
} from '../../../services/manufacturingServices.js'
import { extractApiError } from '../../../services/stockInventoryServices.js'
import { formatStockQuantity } from '../../../utils/stockQuantity.js'
import {
    getWoStatusMeta,
    formatBomRevisionLabel,
    isUnknownManufacturingOutcome,
    parseScaledDecimal4,
    parsePositiveSafeId,
} from '../../../utils/manufacturing.js'
import {
    resolveWorkOrderCapabilities,
    getWorkOrderCloseBlockers,
    summarizeWorkOrderAvailability,
    resolveWorkOrderActionPlan,
    isPositiveDecimal4,
    parseNonNegativeScaledDecimal4,
} from '../../../utils/manufacturingProduction.js'
import { showSuccess, showError } from '../../../utils/swal.js'

const props = defineProps({
    open: { type: Boolean, default: false },
    companyId: { type: [Number, String], required: true },
    userId: { type: [Number, String], default: null },
    authStore: { type: Object, default: null },
    workOrder: { type: Object, default: null },
    canViewBoms: { type: Boolean, default: false },
})

const emit = defineEmits(['close', 'edit', 'updated', 'reload', 'operational-reload', 'scope-lost'])

const titleId = useId()
const dialogRef = ref(null)
const operationsPanelRef = ref(null)
const moreMenuRef = ref(null)
const moreBtnRef = ref(null)

const activeTab = ref('summary') // 'summary' | 'materials' | 'production' | 'history'
const expandedLineIds = ref({})
const moreMenuOpen = ref(false)
const confirmMode = ref('') // '' | 'release' | 'cancel'
const submitting = ref(false)
const actionError = ref('')
const conflictNotice = ref('')
const suggestBomSwitch = ref(false)

let previousFocusedEl = null
let previousFocusTestId = null
let previousFocusId = null
let previousBodyOverflow = ''

const statusMeta = computed(() => getWoStatusMeta(props.workOrder?.status))
const bomRevisionLabel = computed(() => formatBomRevisionLabel(props.workOrder?.bom_revision))
const bomDetailLinkLocation = computed(() => {
    const query = {}
    const cid = parsePositiveSafeId(props.workOrder?.company_id ?? props.companyId)
    const bid = parsePositiveSafeId(props.workOrder?.bom_id)
    if (cid) query.company_id = String(cid)
    if (bid) query.bom_id = String(bid)
    return { name: 'user.inventory.boms', query }
})
const capabilities = computed(() => resolveWorkOrderCapabilities(props.workOrder))
const closeBlockers = computed(() => getWorkOrderCloseBlockers(props.workOrder))
const availabilitySummary = computed(() => summarizeWorkOrderAvailability(props.workOrder))
const actionPlan = computed(() => resolveWorkOrderActionPlan(props.workOrder, capabilities.value))

const canUpdate = computed(() => capabilities.value.canUpdate)

const isOperationalStatus = computed(() =>
    props.workOrder?.status === 'released' || props.workOrder?.status === 'closed'
)

const hasMaterialProgress = computed(() =>
    isOperationalStatus.value || (props.workOrder?.lines || []).some((line) => line.quantity_issued !== undefined)
)

const hasRawMaterialAvailable = computed(() =>
    (props.workOrder?.lines || []).some((line) => line.raw_material_quantity_available !== undefined)
)

const detailTabs = computed(() => {
    const lineCount = (props.workOrder?.lines || []).length
    const list = [
        { id: 'summary', label: 'Ringkasan' },
        { id: 'materials', label: lineCount > 0 ? `Bahan (${lineCount})` : 'Bahan' },
    ]
    if (isOperationalStatus.value) {
        list.push({ id: 'production', label: 'Produksi & QC' })
    }
    list.push({ id: 'history', label: 'Riwayat' })
    return list
})

const progressPercent = computed(() => {
    const target = parseScaledDecimal4(props.workOrder?.target_quantity)
    const produced = parseNonNegativeScaledDecimal4(props.workOrder?.quantity_produced ?? '0')
    if (!target || target <= 0n || produced === null) return 0
    const pct = Number((produced * 100n) / target)
    return Math.max(0, Math.min(100, pct))
})

const primaryProgressHeadline = computed(() => {
    const produced = formatStockQuantity(props.workOrder?.quantity_produced ?? '0')
    const target = formatStockQuantity(props.workOrder?.target_quantity ?? '0', props.workOrder?.product_unit_code || '')
    return `${produced} dari ${target} diproduksi`
})

const actionIcons = {
    release: CheckCircle2,
    edit: Pencil,
    cancel: Ban,
    material_issue: PackagePlus,
    production_batch: Factory,
    qc_inspect: ShieldCheck,
    qc_putaway: ArrowRightLeft,
    material_return: Undo2,
    close: Lock,
    reopen: Unlock,
}

function primaryButtonClasses(variant) {
    switch (variant) {
        case 'emerald':
            return 'bg-emerald-700 text-white hover:bg-emerald-800'
        case 'indigo':
            return 'bg-indigo-700 text-white hover:bg-indigo-800'
        case 'amber':
            return 'bg-amber-600 text-white hover:bg-amber-700'
        case 'danger':
            return 'bg-rose-600 text-white hover:bg-rose-700'
        case 'blue':
            return 'bg-[#014BAA] text-white hover:bg-[#013C89]'
        case 'neutral':
            return 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
        default:
            return 'bg-[#014BAA] text-white hover:bg-[#013C89]'
    }
}

function selectTab(tabId) {
    activeTab.value = tabId
    moreMenuOpen.value = false
}

function handleTabKeydown(event, idx) {
    const tabs = detailTabs.value
    let nextIdx = null
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length
    else if (event.key === 'Home') nextIdx = 0
    else if (event.key === 'End') nextIdx = tabs.length - 1
    if (nextIdx === null) return
    event.preventDefault()
    const nextTab = tabs[nextIdx]
    selectTab(nextTab.id)
    const btn = event.currentTarget?.parentElement?.querySelector(`[data-testid="wo-tab-${nextTab.id}"]`)
    btn?.focus()
}

function toggleLineExpanded(lineId) {
    expandedLineIds.value = {
        ...expandedLineIds.value,
        [lineId]: !expandedLineIds.value[lineId],
    }
}

function toggleMoreMenu() {
    moreMenuOpen.value = !moreMenuOpen.value
    if (moreMenuOpen.value) {
        nextTick(() => {
            moreMenuRef.value?.querySelector('[role="menuitem"]')?.focus()
        })
    }
}

function closeMoreMenu({ restoreFocus = false } = {}) {
    if (!moreMenuOpen.value) return
    moreMenuOpen.value = false
    if (restoreFocus) {
        nextTick(() => moreBtnRef.value?.focus())
    }
}

function handleMenuKeydown(event) {
    if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeMoreMenu({ restoreFocus: true })
        return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = [...(moreMenuRef.value?.querySelectorAll('[role="menuitem"]') || [])]
    if (items.length === 0) return
    const cur = items.indexOf(document.activeElement)
    const next = event.key === 'ArrowDown'
        ? (cur + 1) % items.length
        : (cur - 1 + items.length) % items.length
    items[next]?.focus()
}

function handleDocumentClick(event) {
    if (!moreMenuOpen.value) return
    const target = event.target
    if (moreMenuRef.value?.contains(target) || moreBtnRef.value?.contains(target)) return
    moreMenuOpen.value = false
}

function triggerAction(item) {
    if (!item || !props.workOrder) return
    moreMenuOpen.value = false
    if (item.kind === 'draft') {
        if (item.action === 'edit') {
            emit('edit', { workOrder: props.workOrder, requireBomSwitch: false })
        } else if (item.action === 'release') {
            confirmMode.value = 'release'
        } else if (item.action === 'cancel') {
            confirmMode.value = 'cancel'
        }
        return
    }
    if (item.kind === 'navigate_production') {
        activeTab.value = 'production'
        nextTick(() => {
            operationsPanelRef.value?.openQuickBatchAction?.(item.action)
        })
        return
    }
    if (item.kind === 'operation') {
        operationsPanelRef.value?.openActionModal?.(item.action)
    }
}

function requestClose() {
    if (submitting.value) return
    if (document.querySelector('[role="alertdialog"], [data-nested-dialog]')) return
    emit('close')
}

function handleDialogKeydown(event) {
    if (!props.open) return
    if (document.querySelector('[role="alertdialog"], [data-nested-dialog]')) return
    if (event.key === 'Escape') {
        event.preventDefault()
        if (moreMenuOpen.value) {
            closeMoreMenu({ restoreFocus: true })
        } else if (confirmMode.value) {
            confirmMode.value = ''
        } else {
            requestClose()
        }
        return
    }
    if (event.key !== 'Tab' || !dialogRef.value) return
    const focusable = [...dialogRef.value.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]')].filter((el) => el.getClientRects().length)
    if (focusable.length === 0) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!dialogRef.value.contains(document.activeElement) || (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault()
        first?.focus()
    } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
    }
}

watch(
    () => [props.open, props.workOrder?.id],
    async ([isOpen, nextId], [wasOpen, prevId] = []) => {
        if (isOpen && !wasOpen) {
            previousFocusedEl = document.activeElement
            previousFocusTestId = previousFocusedEl?.getAttribute?.('data-testid') || null
            previousFocusId = previousFocusedEl?.id || null
            previousBodyOverflow = document.body.style.overflow
            document.body.style.overflow = 'hidden'
            document.addEventListener('keydown', handleDialogKeydown)
            document.addEventListener('mousedown', handleDocumentClick)
        } else if (!isOpen && wasOpen) {
            document.removeEventListener('keydown', handleDialogKeydown)
            document.removeEventListener('mousedown', handleDocumentClick)
            document.body.style.overflow = previousBodyOverflow
            moreMenuOpen.value = false
            const elToFocus = previousFocusedEl?.isConnected
                ? previousFocusedEl
                : (previousFocusTestId
                    ? document.querySelector(`[data-testid="${CSS.escape(previousFocusTestId)}"]`)
                    : (previousFocusId ? document.getElementById(previousFocusId) : null))
            previousFocusedEl = null
            previousFocusTestId = null
            previousFocusId = null
            if (elToFocus?.isConnected && typeof elToFocus.focus === 'function') {
                elToFocus.focus()
            }
            return
        }

        if (!isOpen) return
        if (!wasOpen || nextId !== prevId) {
            activeTab.value = 'summary'
            expandedLineIds.value = {}
            moreMenuOpen.value = false
            confirmMode.value = ''
            actionError.value = ''
            conflictNotice.value = ''
            suggestBomSwitch.value = false
            await nextTick()
            dialogRef.value?.querySelector('[data-testid="wo-tab-summary"]')?.focus()
        }
    },
    { immediate: true }
)

watch(detailTabs, (tabs) => {
    if (!tabs.some((t) => t.id === activeTab.value)) {
        activeTab.value = 'summary'
    }
})

onBeforeUnmount(() => {
    document.removeEventListener('keydown', handleDialogKeydown)
    document.removeEventListener('mousedown', handleDocumentClick)
    if (previousBodyOverflow !== undefined) {
        document.body.style.overflow = previousBodyOverflow
    }
})

async function executeTransition(mode) {
    if (submitting.value || !props.workOrder) return
    const reqCompanyId = Number(props.companyId)
    const reqWoId = Number(props.workOrder.id)
    const reqVersion = Number(props.workOrder.version)
    const isSameContext = () => props.open && Number(props.companyId) === reqCompanyId && Number(props.workOrder?.id) === reqWoId

    submitting.value = true
    actionError.value = ''
    conflictNotice.value = ''
    suggestBomSwitch.value = false
    try {
        const fn = mode === 'release' ? releaseManufacturingWorkOrder : cancelManufacturingWorkOrder
        const updated = await fn(reqCompanyId, reqWoId, {
            expected_version: reqVersion,
        })
        if (!isSameContext()) return
        showSuccess(
            mode === 'release' ? 'Work Order dirilis' : 'Work Order dibatalkan',
            `${updated.wo_number} sekarang berstatus ${getWoStatusMeta(updated.status).label}.`
        )
        confirmMode.value = ''
        emit('updated', { workOrder: updated, companyId: reqCompanyId })
    } catch (err) {
        if (!isSameContext()) return
        const parsed = extractApiError(err, mode === 'release' ? 'Gagal merilis Work Order.' : 'Gagal membatalkan Work Order.')
        if (parsed.status === 409) {
            conflictNotice.value = parsed.message || 'Konflik versi, status, atau revisi BOM aktif.'
            suggestBomSwitch.value = mode === 'release' && /revisi bom|tidak aktif/i.test(String(parsed.message || ''))
            confirmMode.value = ''
            emit('reload', { workOrderId: reqWoId, companyId: reqCompanyId })
        } else if (parsed.status === 403 || parsed.status === 404) {
            showError('Akses ditolak / tidak ditemukan', parsed.message)
            emit('scope-lost', { status: parsed.status, message: parsed.message, companyId: reqCompanyId })
            emit('close')
        } else if (isUnknownManufacturingOutcome(parsed)) {
            conflictNotice.value = 'Respons server belum pasti. Detail Work Order sedang dimuat ulang sebelum aksi ulang ditawarkan.'
            confirmMode.value = ''
            emit('reload', { workOrderId: reqWoId, companyId: reqCompanyId })
        } else {
            actionError.value = parsed.message
        }
    } finally {
        submitting.value = false
    }
}
</script>

<template>
    <div
        v-if="open && workOrder"
        class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-2 sm:p-5"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="titleId"
        data-testid="wo-detail-modal"
        @click.self="requestClose"
    >
        <section
            ref="dialogRef"
            class="flex max-h-[calc(100dvh-16px)] w-full max-w-[1040px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl sm:max-h-[calc(100dvh-40px)]"
        >
            <!-- Sticky Header: Identity + Consistent Primary/Secondary Action Area -->
            <header class="shrink-0 border-b border-slate-200 bg-white px-4 pt-4 sm:px-6 sm:pt-5">
                <div class="flex flex-wrap items-start justify-between gap-x-3 gap-y-2.5 sm:flex-nowrap">
                    <div class="order-1 min-w-0 flex-1 basis-[calc(100%-44px)] sm:basis-auto">
                        <div class="flex flex-wrap items-center gap-2">
                            <h2 :id="titleId" class="text-base font-semibold text-slate-900 sm:text-lg" data-testid="wo-detail-number">
                                {{ workOrder.wo_number }}
                            </h2>
                            <span :class="['inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', statusMeta.badgeClass]" data-testid="wo-detail-status">
                                {{ statusMeta.label }}
                            </span>
                            <span class="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                                v{{ workOrder.version }}
                            </span>
                        </div>
                        <p class="mt-0.5 truncate text-xs text-slate-600 sm:text-sm">
                            {{ workOrder.product_item_code }} — {{ workOrder.product_item_name }}
                        </p>
                    </div>

                    <button
                        type="button"
                        class="order-2 shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 sm:order-3"
                        aria-label="Tutup detail Work Order"
                        @click="requestClose"
                    >
                        <X class="size-5" />
                    </button>

                    <!-- Consistent Role-Aware Action Bar -->
                    <div
                        v-if="actionPlan.primary || actionPlan.secondary.length > 0"
                        class="order-3 flex w-full shrink-0 items-center gap-1.5 sm:order-2 sm:w-auto"
                        data-testid="wo-header-actions"
                    >
                        <button
                            v-if="actionPlan.primary"
                            type="button"
                            :class="[
                                'inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium transition-colors sm:flex-none',
                                primaryButtonClasses(actionPlan.primary.variant),
                            ]"
                            :data-testid="actionPlan.primary.testId"
                            @click="triggerAction(actionPlan.primary)"
                        >
                            <component :is="actionIcons[actionPlan.primary.key]" class="size-3.5 shrink-0" />
                            <span>{{ actionPlan.primary.label }}</span>
                        </button>

                        <!-- Secondary Actions Dropdown Menu -->
                        <div v-if="actionPlan.secondary.length > 0" class="relative">
                            <button
                                ref="moreBtnRef"
                                type="button"
                                class="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                aria-haspopup="menu"
                                :aria-expanded="moreMenuOpen"
                                aria-label="Aksi lainnya"
                                data-testid="wo-more-actions-btn"
                                @click="toggleMoreMenu"
                            >
                                <MoreVertical class="size-4" />
                                <span class="hidden sm:inline">Aksi Lainnya</span>
                            </button>

                            <div
                                v-if="moreMenuOpen"
                                ref="moreMenuRef"
                                role="menu"
                                aria-label="Daftar aksi Work Order lainnya"
                                class="absolute right-0 z-30 mt-1.5 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg"
                                data-testid="wo-more-actions-menu"
                                @keydown="handleMenuKeydown"
                            >
                                <button
                                    v-for="item in actionPlan.secondary"
                                    :key="item.key"
                                    type="button"
                                    role="menuitem"
                                    class="flex w-full flex-col items-start rounded-lg px-3 py-2 text-left text-xs transition-colors hover:bg-slate-50 focus:bg-blue-50 focus:outline-none"
                                    :class="item.variant === 'danger' ? 'text-rose-700 hover:bg-rose-50' : 'text-slate-700'"
                                    :data-testid="item.testId"
                                    @click="triggerAction(item)"
                                >
                                    <span class="inline-flex items-center gap-2 font-medium">
                                        <component :is="actionIcons[item.key]" class="size-3.5 shrink-0" />
                                        {{ item.label }}
                                    </span>
                                    <span
                                        v-if="item.key === 'close' && closeBlockers.length > 0"
                                        class="mt-0.5 pl-5 text-[11px] font-normal text-amber-700"
                                        data-testid="wo-menu-close-blocker"
                                    >
                                        Tertahan: {{ closeBlockers[0] }}
                                    </span>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- 4-Tab Bar (WAI-ARIA keyboard-accessible) -->
                <nav
                    class="-mb-px mt-3 flex items-center gap-1 overflow-x-auto"
                    role="tablist"
                    aria-label="Bagian detail Work Order"
                    data-testid="wo-detail-tablist"
                >
                    <button
                        v-for="(tab, idx) in detailTabs"
                        :key="tab.id"
                        type="button"
                        role="tab"
                        :id="`wo-tab-btn-${tab.id}`"
                        :aria-selected="activeTab === tab.id"
                        :aria-controls="`wo-tabpanel-${tab.id}`"
                        :tabindex="activeTab === tab.id ? 0 : -1"
                        class="whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-medium transition-colors sm:px-4 sm:text-sm"
                        :class="activeTab === tab.id
                            ? 'border-[#014BAA] text-[#014BAA]'
                            : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800'"
                        :data-testid="`wo-tab-${tab.id}`"
                        @click="selectTab(tab.id)"
                        @keydown="handleTabKeydown($event, idx)"
                    >
                        {{ tab.label }}
                    </button>
                </nav>
            </header>

            <!-- Scrollable Body -->
            <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">
                <div class="space-y-4">
                    <!-- Global Conflict, Error & Draft Confirmation Alerts (visible across all tabs) -->
                    <div v-if="conflictNotice" class="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900" data-testid="wo-detail-conflict">
                        <div class="flex items-start gap-2">
                            <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                            <span>{{ conflictNotice }}</span>
                        </div>
                        <div v-if="suggestBomSwitch && canUpdate">
                            <button
                                type="button"
                                class="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800"
                                data-testid="wo-switch-active-bom-btn"
                                @click="emit('edit', { workOrder, requireBomSwitch: true })"
                            >
                                <Pencil class="size-3.5" /> Pilih Revisi BOM Aktif Terbaru
                            </button>
                        </div>
                    </div>

                    <div v-if="actionError" class="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800" data-testid="wo-detail-error">
                        <AlertCircle class="mt-0.5 size-4 shrink-0 text-rose-600" />
                        <span>{{ actionError }}</span>
                    </div>

                    <div v-if="confirmMode === 'release'" class="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs text-emerald-900" data-testid="wo-confirm-release-panel">
                        <p class="font-semibold">Konfirmasi Rilis {{ workOrder.wo_number }}</p>
                        <p class="mt-1">
                            Snapshot {{ bomRevisionLabel }} dan target {{ formatStockQuantity(workOrder.target_quantity, workOrder.product_unit_code || '') }} akan dikunci sebagai Work Order dirilis. Rilis belum mereservasi maupun memutasi stok.
                        </p>
                        <div class="mt-3 flex gap-2">
                            <button
                                type="button"
                                class="rounded-lg bg-emerald-700 px-3.5 py-1.5 font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                                :disabled="submitting"
                                data-testid="wo-confirm-release-btn"
                                @click="executeTransition('release')"
                            >
                                {{ submitting ? 'Memproses...' : 'Ya, Rilis Work Order' }}
                            </button>
                            <button
                                type="button"
                                class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700"
                                :disabled="submitting"
                                @click="confirmMode = ''"
                            >
                                Batal
                            </button>
                        </div>
                    </div>

                    <div v-if="confirmMode === 'cancel'" class="rounded-xl border border-rose-200 bg-rose-50/70 p-4 text-xs text-rose-900" data-testid="wo-confirm-cancel-panel">
                        <p class="font-semibold">Konfirmasi Pembatalan {{ workOrder.wo_number }}</p>
                        <p class="mt-1">Draft Work Order ini akan dibatalkan secara permanen.</p>
                        <div class="mt-3 flex gap-2">
                            <button
                                type="button"
                                class="rounded-lg bg-rose-600 px-3.5 py-1.5 font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                                :disabled="submitting"
                                data-testid="wo-confirm-cancel-btn"
                                @click="executeTransition('cancel')"
                            >
                                {{ submitting ? 'Memproses...' : 'Ya, Batalkan Draft' }}
                            </button>
                            <button
                                type="button"
                                class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700"
                                :disabled="submitting"
                                @click="confirmMode = ''"
                            >
                                Kembali
                            </button>
                        </div>
                    </div>

                    <!-- Unified Wrapper: Keeps WorkOrderOperationsPanel mounted across all tabs for pending/replay & lookup persistence -->
                    <component
                        :is="isOperationalStatus && authStore ? WorkOrderOperationsPanel : 'div'"
                        ref="operationsPanelRef"
                        v-bind="isOperationalStatus && authStore ? {
                            companyId,
                            userId,
                            authStore,
                            workOrder,
                            activeDetailTab: activeTab,
                        } : {}"
                        @refresh-wo="emit('operational-reload', $event)"
                        @scope-lost="emit('scope-lost', $event)"
                    >
                        <!-- TAB 1: RINGKASAN -->
                        <div
                            v-if="activeTab === 'summary'"
                            id="wo-tabpanel-summary"
                            role="tabpanel"
                            aria-labelledby="wo-tab-btn-summary"
                            class="space-y-4"
                            data-testid="wo-panel-summary"
                        >
                            <!-- Primary Progress Card -->
                            <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-4" data-testid="wo-summary-progress-card">
                                <div class="flex flex-wrap items-baseline justify-between gap-2">
                                    <div>
                                        <p class="text-[11px] font-medium uppercase tracking-wider text-slate-500">Progres Produksi</p>
                                        <p class="mt-0.5 text-lg font-semibold tabular-nums text-slate-900 sm:text-xl" data-testid="wo-summary-progress">
                                            {{ primaryProgressHeadline }}
                                        </p>
                                    </div>
                                    <p class="text-xs font-medium tabular-nums text-slate-600" data-testid="wo-summary-remaining">
                                        Sisa target: {{ formatStockQuantity(workOrder.quantity_remaining_to_produce ?? workOrder.target_quantity, workOrder.product_unit_code || '') }}
                                    </p>
                                </div>
                                <div class="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-200" role="progressbar" :aria-valuenow="progressPercent" aria-valuemin="0" aria-valuemax="100">
                                    <div
                                        class="h-full rounded-full bg-[#014BAA] transition-all"
                                        :style="{ width: `${progressPercent}%` }"
                                    />
                                </div>
                                <!-- Contextual non-zero operational highlights -->
                                <div
                                    v-if="isOperationalStatus && (isPositiveDecimal4(workOrder.quantity_finished_goods) || isPositiveDecimal4(workOrder.quantity_pending_qc) || isPositiveDecimal4(workOrder.quantity_passed_pending_putaway) || isPositiveDecimal4(workOrder.quantity_failed))"
                                    class="mt-3 flex flex-wrap gap-2 text-xs"
                                >
                                    <span v-if="isPositiveDecimal4(workOrder.quantity_finished_goods)" class="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-800">
                                        Masuk Barang Jadi: {{ formatStockQuantity(workOrder.quantity_finished_goods, workOrder.product_unit_code || '') }}
                                    </span>
                                    <span v-if="isPositiveDecimal4(workOrder.quantity_pending_qc)" class="rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 font-medium text-indigo-800">
                                        Menunggu QC: {{ formatStockQuantity(workOrder.quantity_pending_qc, workOrder.product_unit_code || '') }}
                                    </span>
                                    <span v-if="isPositiveDecimal4(workOrder.quantity_passed_pending_putaway)" class="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-medium text-amber-900">
                                        Tunggu Putaway: {{ formatStockQuantity(workOrder.quantity_passed_pending_putaway, workOrder.product_unit_code || '') }}
                                    </span>
                                    <span v-if="isPositiveDecimal4(workOrder.quantity_failed)" class="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 font-medium text-rose-800">
                                        Gagal Karantina: {{ formatStockQuantity(workOrder.quantity_failed, workOrder.product_unit_code || '') }}
                                    </span>
                                </div>
                            </div>

                            <!-- Compact Key Facts (Metadata pembuat & status dipindahkan ke tab Riwayat) -->
                            <div class="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm sm:grid-cols-2">
                                <div>
                                    <p class="text-xs text-slate-500">Target Produksi</p>
                                    <p class="mt-0.5 font-semibold tabular-nums text-slate-900" data-testid="wo-detail-target">
                                        {{ formatStockQuantity(workOrder.target_quantity, workOrder.product_unit_code || '') }}
                                    </p>
                                </div>
                                <div>
                                    <p class="text-xs text-slate-500">Gudang Produksi</p>
                                    <p class="mt-0.5 font-medium text-slate-900">
                                        {{ workOrder.warehouse?.code || `#${workOrder.warehouse_id}` }} — {{ workOrder.warehouse?.name || '-' }}
                                    </p>
                                    <span v-if="workOrder.warehouse && workOrder.warehouse.is_active === false" class="inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800">Gudang nonaktif</span>
                                </div>
                                <div>
                                    <p class="text-xs text-slate-500">Revisi BOM (Snapshot)</p>
                                    <p class="mt-0.5 font-medium text-slate-900" data-testid="wo-detail-bom-rev">
                                        {{ bomRevisionLabel }} (Dasar {{ formatStockQuantity(workOrder.bom_base_output_quantity, workOrder.product_unit_code || '') }})
                                    </p>
                                    <RouterLink
                                        v-if="canViewBoms"
                                        :to="bomDetailLinkLocation"
                                        class="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-[#014BAA] hover:underline"
                                        data-testid="wo-bom-link"
                                    >
                                        Buka Detail BOM <ExternalLink class="size-3" />
                                    </RouterLink>
                                </div>
                                <div>
                                    <p class="text-xs text-slate-500">Status Ketersediaan Bahan</p>
                                    <div class="mt-1 flex flex-wrap items-center gap-2" data-testid="wo-summary-availability">
                                        <span
                                            v-if="availabilitySummary.status === 'sufficient'"
                                            class="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700"
                                            data-testid="wo-availability-badge-sufficient"
                                        >
                                            Stok Cukup ({{ availabilitySummary.totalLines }} bahan)
                                        </span>
                                        <span
                                            v-else-if="availabilitySummary.status === 'shortage'"
                                            class="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800"
                                            data-testid="wo-availability-badge-shortage"
                                        >
                                            Kurang ({{ availabilitySummary.shortageCount }} dari {{ availabilitySummary.totalLines }} bahan)
                                        </span>
                                        <span
                                            v-else-if="availabilitySummary.status === 'not_comparable' || availabilitySummary.status === 'mixed'"
                                            class="inline-flex items-center rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700"
                                            data-testid="wo-availability-badge-not-comparable"
                                        >
                                            Belum Bisa Dinilai ({{ availabilitySummary.notComparableCount }} bahan)
                                        </span>
                                        <button
                                            type="button"
                                            class="text-xs font-medium text-[#014BAA] hover:underline"
                                            data-testid="wo-summary-open-materials-btn"
                                            @click="selectTab('materials')"
                                        >
                                            Lihat Bahan →
                                        </button>
                                    </div>
                                </div>
                                <div v-if="workOrder.note" class="sm:col-span-2 border-t border-slate-100 pt-2">
                                    <p class="text-xs text-slate-500">Catatan</p>
                                    <p class="mt-0.5 text-slate-700">{{ workOrder.note }}</p>
                                </div>
                            </div>

                            <!-- Actionable Alerts: Shortage, Not Comparable, Close Blockers, Closed Reason -->
                            <div v-if="availabilitySummary.shortageCount > 0" class="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" data-testid="wo-shortage-notice">
                                <AlertCircle class="mt-0.5 size-4 shrink-0 text-amber-700" />
                                <span>
                                    <strong>{{ availabilitySummary.shortageCount }} bahan</strong> mengalami kekurangan stok di gudang produksi. Work Order tetap dapat dirilis atau dikeluarkan parsial sesuai saldo aktual.
                                </span>
                            </div>

                            <div v-if="availabilitySummary.notComparableCount > 0" class="flex items-start gap-2 rounded-xl border border-slate-300 bg-slate-50 p-3 text-xs text-slate-700" data-testid="wo-not-comparable-notice">
                                <Info class="mt-0.5 size-4 shrink-0 text-slate-500" />
                                <span>
                                    <strong>{{ availabilitySummary.notComparableCount }} bahan</strong> berstatus <strong>Belum bisa dinilai (Tidak dapat dibandingkan)</strong> karena satuan stok bahan berubah atau gudang nonaktif. Snapshot rencana tetap ditampilkan apa adanya.
                                </span>
                            </div>

                            <div
                                v-if="workOrder.status === 'released' && capabilities.canClose && closeBlockers.length > 0"
                                class="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-950"
                                data-testid="wo-close-blocker-summary"
                            >
                                <div class="flex flex-wrap items-start justify-between gap-2">
                                    <div class="space-y-1">
                                        <p class="font-semibold text-amber-900">Penutupan WO masih tertahan:</p>
                                        <ul class="list-disc space-y-0.5 pl-4 text-amber-900">
                                            <li v-for="(blocker, idx) in closeBlockers" :key="idx">{{ blocker }}</li>
                                        </ul>
                                    </div>
                                    <button
                                        type="button"
                                        class="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
                                        data-testid="wo-summary-close-shortcut"
                                        @click="operationsPanelRef?.openActionModal?.('close')"
                                    >
                                        <Lock class="size-3.5" /> Detail Tutup WO
                                    </button>
                                </div>
                            </div>

                            <div
                                v-if="workOrder.status === 'closed' && workOrder.closed_reason"
                                class="rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900"
                                data-testid="wo-detail-closed-reason"
                            >
                                <span class="font-semibold">Alasan Penutupan:</span> {{ workOrder.closed_reason }}
                            </div>
                        </div>

                        <!-- TAB 2: BAHAN -->
                        <div
                            v-else-if="activeTab === 'materials'"
                            id="wo-tabpanel-materials"
                            role="tabpanel"
                            aria-labelledby="wo-tab-btn-materials"
                            class="space-y-3"
                            data-testid="wo-panel-materials"
                        >
                            <!-- Stock & Reservation Context Notice near Materials -->
                            <div class="flex items-start gap-2.5 rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900" data-testid="wo-stock-info-notice">
                                <Info class="mt-0.5 size-4 shrink-0 text-blue-700" />
                                <div class="space-y-0.5">
                                    <p>
                                        <strong>Stok Bahan Baku (Agregat)</strong> menampilkan total saldo lokasi bertipe Bahan Baku di gudang WO; saldo per lokasi asal tetap divalidasi backend saat pengeluaran.
                                    </p>
                                    <p>
                                        <strong>Tersedia Terkini (Agregat)</strong> mencakup Bahan Baku &amp; Barang Jadi aktif. Rilis Work Order bersifat perencanaan dan <strong>belum mereservasi maupun memutasi stok</strong>.
                                    </p>
                                </div>
                            </div>

                            <!-- Responsive Materials List (Clean 5-col layout on desktop, stacked cards on mobile — ZERO horizontal scroll) -->
                            <div class="overflow-hidden rounded-xl border border-slate-200 bg-white" data-testid="wo-lines-table">
                                <!-- Desktop Header -->
                                <div class="hidden border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-slate-600 md:grid md:grid-cols-[minmax(0,2.2fr)_minmax(0,1fr)_minmax(0,1.25fr)_minmax(0,1.25fr)_auto] md:gap-3">
                                    <div>Bahan (Snapshot)</div>
                                    <div class="text-right">Kebutuhan</div>
                                    <div class="text-right">{{ hasRawMaterialAvailable ? 'Stok Bahan Baku' : 'Tersedia Terkini' }}</div>
                                    <div class="text-right">Kekurangan &amp; Status</div>
                                    <div class="w-20 text-right">Rincian</div>
                                </div>

                                <div class="divide-y divide-slate-100">
                                    <div
                                        v-for="(line, idx) in workOrder.lines || []"
                                        :key="line.id"
                                        class="p-3.5 md:px-4 md:py-3"
                                        :data-testid="`wo-line-row-${idx}`"
                                    >
                                        <!-- Primary Row -->
                                        <div class="flex flex-col gap-3 md:grid md:grid-cols-[minmax(0,2.2fr)_minmax(0,1fr)_minmax(0,1.25fr)_minmax(0,1.25fr)_auto] md:items-center md:gap-3">
                                            <!-- Material Identity -->
                                            <div class="min-w-0">
                                                <div class="flex flex-wrap items-center justify-between gap-2 md:justify-start">
                                                    <span class="font-medium text-slate-900">{{ line.component_item_code }}</span>
                                                    <span
                                                        v-if="hasMaterialProgress && isPositiveDecimal4(line.quantity_in_wip)"
                                                        class="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-800"
                                                    >
                                                        WIP {{ formatStockQuantity(line.quantity_in_wip, line.unit_code || '') }}
                                                    </span>
                                                </div>
                                                <p class="text-xs text-slate-500 break-words">{{ line.component_item_name }}</p>
                                            </div>

                                            <!-- Mobile 3-col primary numbers / Desktop aligned columns -->
                                            <div class="grid grid-cols-3 gap-2 text-xs md:contents">
                                                <div class="md:text-right">
                                                    <p class="text-[11px] text-slate-500 md:hidden">Kebutuhan</p>
                                                    <p class="font-semibold tabular-nums text-slate-900 md:text-sm" :data-testid="`wo-line-required-${idx}`">
                                                        {{ formatStockQuantity(line.quantity_required, line.unit_code || '') }}
                                                    </p>
                                                </div>

                                                <div class="md:text-right">
                                                    <p class="text-[11px] text-slate-500 md:hidden">{{ hasRawMaterialAvailable ? 'Bahan Baku' : 'Tersedia' }}</p>
                                                    <template v-if="hasRawMaterialAvailable">
                                                        <p class="font-medium tabular-nums text-slate-800 md:text-sm" :data-testid="`wo-line-raw-available-${idx}`">
                                                            <span v-if="line.availability_status === 'not_comparable' || line.raw_material_quantity_available === null || line.raw_material_quantity_available === undefined" class="text-slate-400">—</span>
                                                            <span v-else>{{ formatStockQuantity(line.raw_material_quantity_available, line.unit_code || '') }}</span>
                                                        </p>
                                                        <p class="text-[10px] text-slate-500 tabular-nums" :data-testid="`wo-line-available-${idx}`">
                                                            <template v-if="line.availability_status === 'not_comparable' || line.quantity_available === null || line.quantity_available === undefined">
                                                                Saldo agregat: —
                                                            </template>
                                                            <template v-else>
                                                                Agregat: {{ formatStockQuantity(line.quantity_available, line.unit_code || '') }}
                                                            </template>
                                                        </p>
                                                    </template>
                                                    <template v-else>
                                                        <p class="font-medium tabular-nums text-slate-800 md:text-sm" :data-testid="`wo-line-available-${idx}`">
                                                            <span v-if="line.availability_status === 'not_comparable' || line.quantity_available === null || line.quantity_available === undefined" class="text-slate-400">—</span>
                                                            <span v-else>{{ formatStockQuantity(line.quantity_available, line.unit_code || '') }}</span>
                                                        </p>
                                                    </template>
                                                </div>

                                                <div class="md:text-right">
                                                    <p class="text-[11px] text-slate-500 md:hidden">Kekurangan</p>
                                                    <p class="tabular-nums md:text-sm" :data-testid="`wo-line-shortage-${idx}`">
                                                        <span v-if="line.availability_status === 'not_comparable' || line.quantity_shortage === null || line.quantity_shortage === undefined" class="text-slate-400">—</span>
                                                        <span
                                                            v-else
                                                            :class="line.quantity_shortage !== '0.0000' ? 'font-semibold text-amber-800' : 'text-emerald-700'"
                                                        >
                                                            {{ formatStockQuantity(line.quantity_shortage, line.unit_code || '') }}
                                                        </span>
                                                    </p>
                                                    <div class="mt-0.5 flex md:justify-end">
                                                        <span
                                                            v-if="line.availability_status === 'not_comparable'"
                                                            class="inline-flex rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700"
                                                            :data-testid="`wo-line-status-${idx}`"
                                                        >
                                                            Tidak dapat dibandingkan
                                                        </span>
                                                        <span
                                                            v-else-if="line.quantity_shortage !== '0.0000'"
                                                            class="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800"
                                                            :data-testid="`wo-line-status-${idx}`"
                                                        >
                                                            Kurang
                                                        </span>
                                                        <span
                                                            v-else
                                                            class="inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700"
                                                            :data-testid="`wo-line-status-${idx}`"
                                                        >
                                                            Cukup
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>

                                            <!-- Expand Button -->
                                            <div class="flex justify-end md:w-20">
                                                <button
                                                    type="button"
                                                    class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                                                    :aria-expanded="Boolean(expandedLineIds[line.id])"
                                                    :aria-controls="`wo-line-details-panel-${line.id}`"
                                                    :data-testid="`wo-line-expand-btn-${idx}`"
                                                    @click="toggleLineExpanded(line.id)"
                                                >
                                                    <span>Rincian</span>
                                                    <ChevronUp v-if="expandedLineIds[line.id]" class="size-3.5" />
                                                    <ChevronDown v-else class="size-3.5" />
                                                </button>
                                            </div>
                                        </div>

                                        <!-- Expandable Per-Material Progress & Snapshot Details -->
                                        <div
                                            v-if="expandedLineIds[line.id]"
                                            :id="`wo-line-details-panel-${line.id}`"
                                            class="mt-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3 text-xs"
                                            :data-testid="`wo-line-details-${idx}`"
                                        >
                                            <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
                                                <div>
                                                    <p class="text-[11px] text-slate-500">Resep BOM (per dasar)</p>
                                                    <p class="mt-0.5 font-medium tabular-nums text-slate-800">
                                                        {{ formatStockQuantity(line.bom_quantity, line.unit_code || '') }}
                                                    </p>
                                                </div>
                                                <template v-if="hasMaterialProgress">
                                                    <div>
                                                        <p class="text-[11px] text-slate-500">Terbit Bruto</p>
                                                        <p class="mt-0.5 font-medium tabular-nums text-slate-800" :data-testid="`wo-line-issued-${idx}`">
                                                            {{ formatStockQuantity(line.quantity_issued ?? '0', line.unit_code || '') }}
                                                        </p>
                                                    </div>
                                                    <div>
                                                        <p class="text-[11px] text-slate-500">Dikembalikan</p>
                                                        <p class="mt-0.5 font-medium tabular-nums text-slate-800" :data-testid="`wo-line-returned-${idx}`">
                                                            {{ formatStockQuantity(line.quantity_returned ?? '0', line.unit_code || '') }}
                                                        </p>
                                                    </div>
                                                    <div>
                                                        <p class="text-[11px] text-slate-500">Terbit Bersih</p>
                                                        <p class="mt-0.5 font-medium tabular-nums text-slate-900" :data-testid="`wo-line-net-issued-${idx}`">
                                                            {{ formatStockQuantity(line.quantity_net_issued ?? '0', line.unit_code || '') }}
                                                        </p>
                                                    </div>
                                                    <div>
                                                        <p class="text-[11px] text-slate-500">Dikonsumsi</p>
                                                        <p class="mt-0.5 font-medium tabular-nums text-slate-900" :data-testid="`wo-line-consumed-${idx}`">
                                                            {{ formatStockQuantity(line.quantity_consumed ?? '0', line.unit_code || '') }}
                                                        </p>
                                                    </div>
                                                    <div>
                                                        <p class="text-[11px] text-slate-500">Tersisa di WIP</p>
                                                        <p class="mt-0.5 font-semibold tabular-nums text-blue-800" :data-testid="`wo-line-in-wip-${idx}`">
                                                            {{ formatStockQuantity(line.quantity_in_wip ?? '0', line.unit_code || '') }}
                                                        </p>
                                                    </div>
                                                    <div>
                                                        <p class="text-[11px] text-slate-500">Sisa Jatah Pengeluaran</p>
                                                        <p class="mt-0.5 font-medium tabular-nums text-slate-800" :data-testid="`wo-line-remaining-issue-${idx}`">
                                                            {{ formatStockQuantity(line.quantity_remaining_to_issue ?? line.quantity_required, line.unit_code || '') }}
                                                        </p>
                                                    </div>
                                                </template>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- TAB 4 HEADER: JEJAK STATUS & METADATA (inside Riwayat tab) -->
                        <div
                            v-else-if="activeTab === 'history'"
                            id="wo-tabpanel-history"
                            role="tabpanel"
                            aria-labelledby="wo-tab-btn-history"
                            class="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs"
                            data-testid="wo-history-metadata"
                        >
                            <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-600">Jejak Status Work Order</h3>
                            <dl class="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                                <div>
                                    <dt class="text-[11px] text-slate-500">Dibuat Oleh</dt>
                                    <dd class="mt-0.5 font-medium text-slate-800">{{ workOrder.created_by_user?.name || '—' }}</dd>
                                </div>
                                <div>
                                    <dt class="text-[11px] text-slate-500">Dirilis Oleh</dt>
                                    <dd class="mt-0.5 font-medium text-slate-800">{{ workOrder.released_by_user?.name || '—' }}</dd>
                                </div>
                                <div>
                                    <dt class="text-[11px] text-slate-500">Ditutup Oleh</dt>
                                    <dd class="mt-0.5 font-medium text-slate-800">{{ workOrder.closed_by_user?.name || '—' }}</dd>
                                </div>
                                <div>
                                    <dt class="text-[11px] text-slate-500">Dibatalkan Oleh</dt>
                                    <dd class="mt-0.5 font-medium text-slate-800">{{ workOrder.cancelled_by_user?.name || '—' }}</dd>
                                </div>
                            </dl>
                            <p v-if="workOrder.closed_reason" class="mt-2.5 border-t border-slate-200 pt-2 text-blue-900">
                                <span class="font-semibold">Alasan Penutupan:</span> {{ workOrder.closed_reason }}
                            </p>
                        </div>
                    </component>
                </div>
            </div>

            <!-- Sticky Footer -->
            <footer class="flex shrink-0 items-center justify-between gap-2 border-t border-slate-100 bg-white px-4 py-3 sm:px-6">
                <p class="text-[11px] text-slate-500">
                    {{ workOrder.wo_number }} · {{ statusMeta.label }} · v{{ workOrder.version }}
                </p>
                <button
                    type="button"
                    class="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    @click="requestClose"
                >
                    Tutup
                </button>
            </footer>
        </section>
    </div>
</template>
