<script setup>
import { computed, unref } from 'vue'
import {
    AlertCircle,
    ArrowRight,
    CheckCircle2,
    Copy,
    Info,
    Loader2,
    RefreshCw,
    Search,
    SkipForward,
    X,
} from '@lucide/vue'
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog'
import BaseButton from '@/components/ui/BaseButton.vue'
import Pagination from '@/components/ui/Pagination.vue'
import {
    DIVISION_COPY_MAX_SELECTION,
    formatCompanyOptionLabel,
    formatSkippedReasonLabel,
    normalizePositiveIntId,
} from '@/composables/useDivisionCopy.js'

const props = defineProps({
    copyState: {
        type: Object,
        required: true,
    },
    tableRefreshError: {
        type: String,
        default: '',
    },
    tableRefreshing: {
        type: Boolean,
        default: false,
    },
    unknownOutcomeRefreshing: {
        type: Boolean,
        default: false,
    },
    unknownOutcomeRefreshStatus: {
        type: String,
        default: 'idle',
    },
    unknownOutcomeRefreshMessage: {
        type: String,
        default: '',
    },
    unknownOutcomeRefreshSnapshotId: {
        type: [Number, String],
        default: null,
    },
})

const emit = defineEmits(['copied', 'retry-table-refresh', 'refresh-target-list'])

const s = computed(() => props.copyState)

const isOpen = computed(() => Boolean(unref(s.value.isOpen)))
const submitting = computed(() => Boolean(unref(s.value.submitting)))
const companiesLoading = computed(() => Boolean(unref(s.value.companiesLoading)))
const companiesError = computed(() => unref(s.value.companiesError) || '')
const activeCompanies = computed(() => unref(s.value.activeCompanies) || [])
const sourceCompanyOptions = computed(() => unref(s.value.sourceCompanyOptions) || [])
const targetCompanyOptions = computed(() => unref(s.value.targetCompanyOptions) || [])
const sourceCompanyId = computed(() => unref(s.value.sourceCompanyId))
const targetCompanyId = computed(() => unref(s.value.targetCompanyId))
const sourceCompanyObj = computed(() => unref(s.value.sourceCompanyObj))
const targetCompanyObj = computed(() => unref(s.value.targetCompanyObj))
const sourceSearch = computed(() => unref(s.value.sourceSearch) || '')
const sourceDivisions = computed(() => unref(s.value.sourceDivisions) || [])
const sourcePagination = computed(() => unref(s.value.sourcePagination) || { current_page: 1, last_page: 1, from: 0, to: 0, total: 0 })
const sourceLoading = computed(() => Boolean(unref(s.value.sourceLoading)))
const sourceError = computed(() => unref(s.value.sourceError) || '')
const selectedMap = computed(() => unref(s.value.selectedMap) || new Map())
const selectedItems = computed(() => unref(s.value.selectedItems) || [])
const selectedCount = computed(() => Number(unref(s.value.selectedCount) || 0))
const selectionLimitError = computed(() => unref(s.value.selectionLimitError) || '')
const isCurrentPageAllSelected = computed(() => Boolean(unref(s.value.isCurrentPageAllSelected)))
const isCurrentPagePartiallySelected = computed(() => Boolean(unref(s.value.isCurrentPagePartiallySelected)))
const submitError = computed(() => unref(s.value.submitError) || '')
const submitStatus = computed(() => unref(s.value.submitStatus))
const submitFieldErrors = computed(() => unref(s.value.submitFieldErrors) || {})
const submitIndexErrors = computed(() => unref(s.value.submitIndexErrors) || [])
const submitUnknownOutcome = computed(() => Boolean(unref(s.value.submitUnknownOutcome)))
const copyResult = computed(() => unref(s.value.copyResult))
const mutationRevoked = computed(() => Boolean(unref(s.value.mutationRevoked)))
const canSubmit = computed(() => Boolean(unref(s.value.canSubmit)))

const hasInsufficientActiveCompanies = computed(() => (
    !companiesLoading.value && !companiesError.value && activeCompanies.value.length < 2
))

const isSelected = (divisionId) => {
    const id = normalizePositiveIntId(divisionId)
    return id !== null && selectedMap.value.has(id)
}

const handleOpenChange = (nextOpen) => {
    if (!nextOpen) {
        if (submitting.value) return
        s.value.close()
    }
}

const preventCloseWhileSubmitting = (event) => {
    if (submitting.value) {
        event.preventDefault()
    }
}

const handleSourceChange = (event) => {
    s.value.setSourceCompany(event.target.value)
}

const handleTargetChange = (event) => {
    s.value.setTargetCompany(event.target.value)
}

const handleSearchInput = (event) => {
    s.value.setSourceSearch(event.target.value)
}

const handleHeaderCheckboxChange = (event) => {
    s.value.toggleCurrentPage(Boolean(event.target.checked))
    if (event?.target) {
        event.target.checked = isCurrentPageAllSelected.value
        event.target.indeterminate = isCurrentPagePartiallySelected.value
    }
}

const handleDivisionCheckboxChange = (division, event) => {
    s.value.toggleDivision(division)
    if (event?.target) {
        event.target.checked = isSelected(division.id)
    }
}

const handleSubmit = async () => {
    if (!canSubmit.value) return
    const outcome = await s.value.submitCopy()
    if (outcome?.ok) {
        emit('copied', outcome)
    }
}

const unknownOutcomeSnapshot = computed(() => unref(s.value.lastSubmitSnapshot) || null)
const unknownOutcomeSubmitId = computed(() => unknownOutcomeSnapshot.value?.submitId ?? null)
const unknownOutcomeTargetId = computed(() => unknownOutcomeSnapshot.value?.targetCompanyId ?? null)
const unknownOutcomeTargetLabel = computed(() => {
    return unknownOutcomeSnapshot.value?.targetCompanyLabel
        || (unknownOutcomeTargetId.value ? `PT #${unknownOutcomeTargetId.value}` : '')
})
const hasMatchingUnknownOutcomeRefresh = computed(() => {
    return (
        props.unknownOutcomeRefreshStatus !== 'idle'
        && Boolean(props.unknownOutcomeRefreshMessage)
        && unknownOutcomeSubmitId.value !== null
        && props.unknownOutcomeRefreshSnapshotId === unknownOutcomeSubmitId.value
    )
})

const handleRefreshTargetBeforeRetry = () => {
    const targetId = unknownOutcomeTargetId.value
    if (targetId) {
        emit('refresh-target-list', {
            targetCompanyId: targetId,
            submitId: unknownOutcomeSubmitId.value,
        })
    }
}
</script>

<template>
    <Dialog :open="isOpen" @update:open="handleOpenChange">
        <DialogContent
            data-testid="division-copy-dialog"
            :show-close-button="!submitting"
            class="flex max-h-[90vh] w-[calc(100%-1.5rem)] max-w-3xl flex-col gap-0 overflow-hidden rounded-2xl bg-white p-0 shadow-2xl sm:max-w-3xl"
            @escape-key-down="preventCloseWhileSubmitting"
            @pointer-down-outside="preventCloseWhileSubmitting"
            @interact-outside="preventCloseWhileSubmitting"
        >
            <!-- Header -->
            <DialogHeader class="shrink-0 border-b border-slate-200 px-5 py-4 text-left sm:px-6">
                <div class="flex items-start gap-3 pr-8">
                    <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#014BAA]">
                        <Copy class="h-5 w-5" aria-hidden="true" />
                    </div>
                    <div class="min-w-0">
                        <DialogTitle class="text-base font-bold text-slate-900 sm:text-lg">
                            Salin Divisi Antarperusahaan
                        </DialogTitle>
                        <DialogDescription class="mt-0.5 text-xs text-slate-600 sm:text-sm">
                            Salin struktur divisi aktif beserta relasi jabatan aktif ke perusahaan lain secara independen.
                        </DialogDescription>
                    </div>
                </div>
            </DialogHeader>

            <!-- Scrollable Body -->
            <div class="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 sm:px-6 sm:py-5">
                <!-- Live region for screen readers -->
                <div class="sr-only" aria-live="polite" role="status">
                    <span v-if="submitting">Sedang menyalin divisi...</span>
                    <span v-else-if="copyResult">{{ copyResult.message }} {{ copyResult.created_count }} dibuat, {{ copyResult.skipped_count }} dilewati.</span>
                    <span v-else-if="submitError">{{ submitError }}</span>
                </div>

                <!-- RESULT VIEW (after HTTP 200) -->
                <template v-if="copyResult">
                    <div
                        data-testid="division-copy-result"
                        class="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3"
                    >
                        <div class="flex items-start gap-3">
                            <CheckCircle2 class="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />
                            <div class="min-w-0 flex-1 space-y-1">
                                <p class="text-sm font-bold text-emerald-950">
                                    {{ copyResult.message }}
                                </p>
                                <p class="text-xs text-emerald-900 break-words">
                                    {{ copyResult.sourceCompanyLabel }}
                                    <ArrowRight class="mx-1 inline h-3.5 w-3.5" aria-hidden="true" />
                                    {{ copyResult.targetCompanyLabel }}
                                </p>
                            </div>
                        </div>

                        <div class="grid grid-cols-2 gap-3 pt-1">
                            <div class="rounded-lg border border-emerald-200 bg-white px-3.5 py-2.5">
                                <p class="text-xs font-medium text-slate-500">Berhasil dibuat</p>
                                <p data-testid="division-copy-created-count" class="mt-0.5 font-mono text-xl font-bold text-emerald-700">
                                    {{ copyResult.created_count }}
                                </p>
                            </div>
                            <div class="rounded-lg border border-amber-200 bg-white px-3.5 py-2.5">
                                <p class="text-xs font-medium text-slate-500">Dilewati</p>
                                <p data-testid="division-copy-skipped-count" class="mt-0.5 font-mono text-xl font-bold text-amber-700">
                                    {{ copyResult.skipped_count }}
                                </p>
                            </div>
                        </div>
                    </div>

                    <!-- Post-copy table refresh error banner (no POST retry!) -->
                    <div
                        v-if="tableRefreshError"
                        role="alert"
                        data-testid="division-copy-refresh-error"
                        class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs sm:text-sm text-amber-950"
                    >
                        <div class="flex items-start gap-2 min-w-0 flex-1">
                            <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                            <span>Penyalinan berhasil di server, tetapi daftar tabel tujuan gagal dimuat ulang: {{ tableRefreshError }}</span>
                        </div>
                        <button
                            type="button"
                            data-testid="division-copy-retry-table-refresh"
                            :disabled="tableRefreshing"
                            class="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                            @click="emit('retry-table-refresh')"
                        >
                            <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': tableRefreshing }" />
                            Muat ulang tabel
                        </button>
                    </div>

                    <!-- Created list -->
                    <div v-if="copyResult.created.length > 0" class="space-y-2">
                        <h4 class="text-xs font-bold uppercase tracking-wider text-slate-600">
                            Divisi Baru Dibuat ({{ copyResult.created.length }})
                        </h4>
                        <ul data-testid="division-copy-created-list" class="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                            <li
                                v-for="item in copyResult.created"
                                :key="item.id"
                                class="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm"
                            >
                                <div class="min-w-0">
                                    <span class="font-mono text-xs font-bold text-slate-700 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md mr-2">
                                        {{ item.code }}
                                    </span>
                                    <span class="font-semibold text-slate-900 break-words">{{ item.name }}</span>
                                </div>
                                <span class="text-xs font-medium text-emerald-700">
                                    {{ Array.isArray(item.position_ids) ? item.position_ids.length : 0 }} jabatan disalin
                                </span>
                            </li>
                        </ul>
                    </div>

                    <!-- Skipped list -->
                    <div v-if="copyResult.skipped.length > 0" class="space-y-2">
                        <h4 class="text-xs font-bold uppercase tracking-wider text-slate-600">
                            Divisi Dilewati ({{ copyResult.skipped.length }})
                        </h4>
                        <ul data-testid="division-copy-skipped-list" class="divide-y divide-slate-100 rounded-xl border border-amber-200 bg-amber-50/30">
                            <li
                                v-for="(item, idx) in copyResult.skipped"
                                :key="`${item.source_division_id || idx}-${item.code}`"
                                class="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm"
                            >
                                <div class="flex items-center gap-2 min-w-0">
                                    <SkipForward class="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                                    <span class="font-mono text-xs font-bold text-slate-700 bg-white border border-slate-200 px-2 py-0.5 rounded-md">
                                        {{ item.code || `#${item.source_division_id}` }}
                                    </span>
                                </div>
                                <span class="text-xs font-medium text-amber-900">
                                    {{ formatSkippedReasonLabel(item.reason) }}
                                </span>
                            </li>
                        </ul>
                    </div>
                </template>

                <!-- FORM VIEW -->
                <template v-else>
                    <!-- Revoked 403 banner -->
                    <div
                        v-if="mutationRevoked"
                        role="alert"
                        data-testid="division-copy-revoked-alert"
                        class="flex items-start gap-2.5 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900"
                    >
                        <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
                        <span>{{ submitError || 'Anda tidak memiliki izin untuk menyalin divisi antarperusahaan.' }}</span>
                    </div>

                    <!-- Companies loading / error / insufficient -->
                    <div
                        v-if="companiesLoading"
                        role="status"
                        class="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600"
                    >
                        <Loader2 class="h-4 w-4 animate-spin text-[#014BAA]" aria-hidden="true" />
                        <span>Memuat daftar perusahaan aktif...</span>
                    </div>

                    <div
                        v-else-if="companiesError"
                        role="alert"
                        data-testid="division-copy-companies-error"
                        class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
                    >
                        <div class="flex items-center gap-2">
                            <AlertCircle class="h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
                            <span>{{ companiesError }}</span>
                        </div>
                        <button
                            type="button"
                            class="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                            @click="s.loadCompanies()"
                        >
                            <RefreshCw class="h-3.5 w-3.5" />
                            Muat ulang
                        </button>
                    </div>

                    <div
                        v-else-if="hasInsufficientActiveCompanies"
                        role="status"
                        data-testid="division-copy-insufficient-companies"
                        class="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
                    >
                        <Info class="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                        <span>
                            Dibutuhkan minimal 2 perusahaan berstatus aktif untuk menyalin divisi antarperusahaan.
                            Saat ini tersedia {{ activeCompanies.length }} perusahaan aktif.
                        </span>
                    </div>

                    <!-- Source & Target Company Dropdowns -->
                    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div class="space-y-1.5">
                            <label for="division-copy-source-company" class="block text-xs font-bold uppercase tracking-wider text-slate-700">
                                Perusahaan Sumber <span class="text-rose-500">*</span>
                            </label>
                            <select
                                id="division-copy-source-company"
                                data-testid="division-copy-source-select"
                                :value="sourceCompanyId ?? ''"
                                :disabled="submitting || companiesLoading || mutationRevoked || activeCompanies.length === 0"
                                :aria-invalid="Boolean(submitFieldErrors.source_company_id)"
                                class="w-full min-h-11 rounded-xl border bg-slate-50 px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                                :class="submitFieldErrors.source_company_id ? 'border-rose-400 focus:border-rose-500' : 'border-slate-300 focus:border-[#014BAA]'"
                                @change="handleSourceChange"
                            >
                                <option value="">Pilih perusahaan sumber...</option>
                                <option
                                    v-for="opt in sourceCompanyOptions"
                                    :key="opt.value"
                                    :value="opt.value"
                                >
                                    {{ opt.label }}
                                </option>
                            </select>
                            <p v-if="submitFieldErrors.source_company_id" role="alert" class="text-xs font-medium text-rose-600">
                                {{ submitFieldErrors.source_company_id }}
                            </p>
                        </div>

                        <div class="space-y-1.5">
                            <label for="division-copy-target-company" class="block text-xs font-bold uppercase tracking-wider text-slate-700">
                                Perusahaan Tujuan <span class="text-rose-500">*</span>
                            </label>
                            <select
                                id="division-copy-target-company"
                                data-testid="division-copy-target-select"
                                :value="targetCompanyId ?? ''"
                                :disabled="submitting || companiesLoading || mutationRevoked || targetCompanyOptions.length === 0"
                                :aria-invalid="Boolean(submitFieldErrors.target_company_id)"
                                class="w-full min-h-11 rounded-xl border bg-slate-50 px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                                :class="submitFieldErrors.target_company_id ? 'border-rose-400 focus:border-rose-500' : 'border-slate-300 focus:border-[#014BAA]'"
                                @change="handleTargetChange"
                            >
                                <option value="">Pilih perusahaan tujuan...</option>
                                <option
                                    v-for="opt in targetCompanyOptions"
                                    :key="opt.value"
                                    :value="opt.value"
                                >
                                    {{ opt.label }}
                                </option>
                            </select>
                            <p v-if="submitFieldErrors.target_company_id" role="alert" class="text-xs font-medium text-rose-600">
                                {{ submitFieldErrors.target_company_id }}
                            </p>
                        </div>
                    </div>

                    <!-- Source Active Divisions Picker -->
                    <div class="rounded-xl border border-slate-200 bg-white overflow-hidden">
                        <div class="flex flex-col gap-3 border-b border-slate-200 bg-slate-50/70 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                            <div class="flex flex-wrap items-center gap-2">
                                <h3 class="text-sm font-bold text-slate-900">Divisi Aktif Sumber</h3>
                                <span
                                    data-testid="division-copy-selected-count"
                                    class="inline-flex items-center rounded-full bg-blue-100 px-2.5 py-0.5 text-xs font-bold text-[#014BAA]"
                                >
                                    {{ selectedCount }} / {{ DIVISION_COPY_MAX_SELECTION }} dipilih
                                </span>
                            </div>

                            <div class="relative w-full sm:w-64">
                                <Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                                <input
                                    id="division-copy-source-search"
                                    data-testid="division-copy-source-search"
                                    type="search"
                                    :value="sourceSearch"
                                    :disabled="!sourceCompanyId || submitting"
                                    placeholder="Cari kode atau nama divisi..."
                                    aria-label="Cari divisi aktif sumber"
                                    class="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:bg-slate-100 disabled:text-slate-400"
                                    @input="handleSearchInput"
                                />
                            </div>
                        </div>

                        <!-- Selected summary pills (cross-page cancellation) -->
                        <div
                            v-if="selectedItems.length > 0"
                            data-testid="division-copy-selected-summary"
                            class="border-b border-slate-200 bg-blue-50/40 px-4 py-2.5 space-y-2"
                        >
                            <div class="flex items-center justify-between gap-2">
                                <span class="text-xs font-semibold text-slate-700">
                                    Ringkasan pilihan lintas halaman ({{ selectedCount }}):
                                </span>
                                <button
                                    type="button"
                                    data-testid="division-copy-clear-selection"
                                    :disabled="submitting"
                                    class="text-xs font-semibold text-rose-600 hover:text-rose-800 hover:underline disabled:opacity-40"
                                    @click="s.clearSelection()"
                                >
                                    Kosongkan pilihan
                                </button>
                            </div>
                            <div class="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                                <span
                                    v-for="item in selectedItems"
                                    :key="item.id"
                                    class="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-800"
                                >
                                    <span class="font-mono font-bold text-[#014BAA]">{{ item.code || `#${item.id}` }}</span>
                                    <span class="max-w-[140px] truncate">{{ item.name }}</span>
                                    <button
                                        type="button"
                                        :disabled="submitting"
                                        :aria-label="`Hapus pilihan ${item.code || item.name}`"
                                        class="ml-0.5 rounded p-0.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                                        @click="s.removeSelected(item.id)"
                                    >
                                        <X class="h-3 w-3" />
                                    </button>
                                </span>
                            </div>
                        </div>

                        <!-- Selection limit or division_ids validation error -->
                        <div
                            v-if="selectionLimitError || submitFieldErrors.division_ids"
                            role="alert"
                            data-testid="division-copy-selection-error"
                            class="border-b border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800"
                        >
                            {{ selectionLimitError || submitFieldErrors.division_ids }}
                        </div>

                        <!-- Empty: No source company selected -->
                        <div
                            v-if="!sourceCompanyId"
                            data-testid="division-copy-empty-unselected"
                            class="px-4 py-8 text-center text-sm text-slate-500"
                        >
                            Pilih perusahaan sumber terlebih dahulu untuk melihat daftar divisi aktif.
                        </div>

                        <!-- Loading source divisions -->
                        <div
                            v-else-if="sourceLoading"
                            role="status"
                            data-testid="division-copy-source-loading"
                            class="flex items-center justify-center gap-2 px-4 py-8 text-sm text-slate-600"
                        >
                            <Loader2 class="h-4 w-4 animate-spin text-[#014BAA]" aria-hidden="true" />
                            <span>Memuat divisi aktif...</span>
                        </div>

                        <!-- Error loading source divisions -->
                        <div
                            v-else-if="sourceError"
                            role="alert"
                            data-testid="division-copy-source-error"
                            class="flex flex-wrap items-center justify-between gap-3 bg-rose-50/70 px-4 py-5 text-sm text-rose-800"
                        >
                            <div class="flex items-center gap-2">
                                <AlertCircle class="h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
                                <span>{{ sourceError }}</span>
                            </div>
                            <button
                                type="button"
                                class="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                                @click="s.loadSourceDivisions(sourcePagination.current_page)"
                            >
                                <RefreshCw class="h-3.5 w-3.5" />
                                Coba lagi
                            </button>
                        </div>

                        <!-- Empty source divisions -->
                        <div
                            v-else-if="sourceDivisions.length === 0"
                            data-testid="division-copy-empty-list"
                            class="px-4 py-8 text-center text-sm text-slate-500"
                        >
                            <p v-if="sourceSearch.trim()">
                                Tidak ada divisi aktif yang cocok dengan pencarian "{{ sourceSearch }}".
                            </p>
                            <p v-else>
                                Tidak ada divisi aktif pada perusahaan sumber ini.
                            </p>
                        </div>

                        <!-- Divisions checkbox list -->
                        <template v-else>
                            <div class="border-b border-slate-200 bg-slate-50/50 px-4 py-2.5">
                                <label class="inline-flex cursor-pointer items-center gap-2.5 text-xs font-semibold text-slate-700">
                                    <input
                                        type="checkbox"
                                        data-testid="division-copy-select-page"
                                        :checked="isCurrentPageAllSelected"
                                        :indeterminate.prop="isCurrentPagePartiallySelected"
                                        :disabled="submitting"
                                        class="h-4 w-4 rounded border-slate-300 text-[#014BAA] focus:ring-2 focus:ring-[#014BAA]"
                                        @change="handleHeaderCheckboxChange"
                                    />
                                    <span>Pilih semua pada halaman ini ({{ sourceDivisions.length }} divisi terlihat)</span>
                                </label>
                            </div>

                            <ul class="max-h-64 divide-y divide-slate-100 overflow-y-auto">
                                <li
                                    v-for="division in sourceDivisions"
                                    :key="division.id"
                                    class="hover:bg-slate-50/80 transition-colors"
                                >
                                    <label
                                        class="flex cursor-pointer items-center gap-3 px-4 py-2.5 text-sm"
                                        :class="{ 'bg-blue-50/40': isSelected(division.id) }"
                                    >
                                        <input
                                            type="checkbox"
                                            :data-testid="`division-copy-checkbox-${division.id}`"
                                            :checked="isSelected(division.id)"
                                            :disabled="submitting"
                                            class="h-4 w-4 shrink-0 rounded border-slate-300 text-[#014BAA] focus:ring-2 focus:ring-[#014BAA]"
                                            @change="(e) => handleDivisionCheckboxChange(division, e)"
                                        />
                                        <span class="shrink-0 rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-xs font-bold text-slate-700">
                                            {{ division.code }}
                                        </span>
                                        <span class="min-w-0 flex-1 font-medium text-slate-900 break-words">
                                            {{ division.name }}
                                        </span>
                                    </label>
                                </li>
                            </ul>

                            <Pagination
                                :pagination="sourcePagination"
                                @change-page="(page) => s.loadSourceDivisions(page)"
                            />
                        </template>
                    </div>

                    <!-- Submit error banner (422 index errors / 409 / 500 / timeout) -->
                    <div
                        v-if="submitError && !mutationRevoked"
                        role="alert"
                        data-testid="division-copy-submit-error"
                        class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs sm:text-sm text-rose-900 space-y-2.5"
                    >
                        <div class="flex items-start gap-2">
                            <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
                            <p class="font-semibold">{{ submitError }}</p>
                        </div>

                        <ul v-if="submitIndexErrors.length > 0" data-testid="division-copy-index-errors" class="list-disc pl-6 space-y-1 text-xs text-rose-800">
                            <li v-for="err in submitIndexErrors" :key="`${err.index}-${err.divisionId}`">
                                <span class="font-mono font-bold">
                                    {{ err.code ? `${err.code} (${err.name || `#${err.divisionId}`})` : `ID #${err.divisionId ?? err.index}` }}:
                                </span>
                                {{ err.message }}
                            </li>
                        </ul>

                        <div class="flex flex-wrap gap-2 pt-1">
                            <button
                                v-if="submitStatus === 422 || submitStatus === 409"
                                type="button"
                                class="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100"
                                @click="s.loadCompanies(); s.loadSourceDivisions(sourcePagination.current_page)"
                            >
                                <RefreshCw class="h-3.5 w-3.5" />
                                Muat ulang data sumber & perusahaan
                            </button>
                            <button
                                v-if="submitUnknownOutcome && unknownOutcomeTargetId"
                                type="button"
                                data-testid="division-copy-refresh-target-btn"
                                :disabled="unknownOutcomeRefreshing"
                                class="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-50 disabled:opacity-60"
                                @click="handleRefreshTargetBeforeRetry"
                            >
                                <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': unknownOutcomeRefreshing }" />
                                <span>
                                    {{ unknownOutcomeRefreshing ? 'Memuat ulang daftar tujuan...' : `Muat ulang daftar tujuan (${unknownOutcomeTargetLabel})` }}
                                </span>
                            </button>
                        </div>

                        <p
                            v-if="submitUnknownOutcome && hasMatchingUnknownOutcomeRefresh"
                            role="status"
                            data-testid="division-copy-unknown-refresh-status"
                            class="text-xs font-medium"
                            :class="unknownOutcomeRefreshStatus === 'success' ? 'text-emerald-800' : 'text-rose-800'"
                        >
                            {{ unknownOutcomeRefreshMessage }}
                        </p>
                    </div>

                    <!-- Confirmation Summary -->
                    <div
                        v-if="sourceCompanyObj && targetCompanyObj && selectedCount > 0"
                        data-testid="division-copy-summary-box"
                        class="rounded-xl border border-blue-200 bg-blue-50/60 p-4 text-xs sm:text-sm text-slate-800 space-y-1.5"
                    >
                        <p class="font-bold text-slate-900">Ringkasan Penyalinan</p>
                        <p class="break-words">
                            <span class="font-semibold">{{ formatCompanyOptionLabel(sourceCompanyObj) }}</span>
                            <ArrowRight class="mx-1 inline h-3.5 w-3.5 text-[#014BAA]" aria-hidden="true" />
                            <span class="font-semibold">{{ formatCompanyOptionLabel(targetCompanyObj) }}</span>
                            · <span class="font-bold text-[#014BAA]">{{ selectedCount }} divisi</span>
                        </p>
                        <p class="text-xs text-slate-600 leading-relaxed">
                            Relasi jabatan aktif akan ikut disalin. Kode divisi yang sudah ada pada perusahaan tujuan akan dilewati secara otomatis, dan hasil salinan menjadi master divisi independen.
                        </p>
                    </div>
                </template>
            </div>

            <!-- Footer -->
            <DialogFooter class="shrink-0 border-t border-slate-200 bg-slate-50/70 px-5 py-3.5 sm:px-6">
                <template v-if="copyResult">
                    <div class="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                        <BaseButton
                            type="button"
                            variant="secondary"
                            data-testid="division-copy-new-btn"
                            @click="s.startNewCopy()"
                        >
                            Salin Lagi
                        </BaseButton>
                        <BaseButton
                            type="button"
                            data-testid="division-copy-done-btn"
                            @click="s.close()"
                        >
                            Selesai
                        </BaseButton>
                    </div>
                </template>
                <template v-else>
                    <div class="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                        <BaseButton
                            type="button"
                            variant="secondary"
                            :disabled="submitting"
                            @click="s.close()"
                        >
                            Batal
                        </BaseButton>
                        <BaseButton
                            type="button"
                            data-testid="division-copy-submit-btn"
                            :disabled="!canSubmit"
                            @click="handleSubmit"
                        >
                            <Loader2 v-if="submitting" class="h-4 w-4 animate-spin" aria-hidden="true" />
                            <Copy v-else class="h-4 w-4" aria-hidden="true" />
                            <span>
                                {{ submitting ? 'Menyalin Divisi...' : `Salin ${selectedCount} Divisi` }}
                            </span>
                        </BaseButton>
                    </div>
                </template>
            </DialogFooter>
        </DialogContent>
    </Dialog>
</template>
