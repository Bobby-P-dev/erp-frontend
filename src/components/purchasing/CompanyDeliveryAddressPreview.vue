<script setup>
import { computed, ref } from 'vue'
import { getActivePinia } from 'pinia'
import { RouterLink } from 'vue-router'
import { AlertCircle, Building2, ExternalLink, Loader2, MapPin, RefreshCw } from '@lucide/vue'
import { useAuthStore } from '../../stores/auth.js'
import {
    INACTIVE_COMPANY_ADDRESS_MESSAGE,
    LEGACY_COMPANY_ADDRESS_CONTRACT_MESSAGE,
    MISSING_COMPANY_ADDRESS_MESSAGE,
    canManageCompanyMaster,
} from '../../utils/companyAddress.js'

const props = defineProps({
    status: {
        type: String,
        default: 'unselected',
    },
    companyLabel: {
        type: String,
        default: '',
    },
    address: {
        type: String,
        default: null,
    },
    errorMessage: {
        type: String,
        default: '',
    },
    serverError: {
        type: String,
        default: '',
    },
    compact: {
        type: Boolean,
        default: false,
    },
    containerId: {
        type: String,
        default: 'delivery-address-preview',
    },
    unselectedText: {
        type: String,
        default: 'Pilih perusahaan atau sumber pengadaan untuk menampilkan alamat pengiriman.',
    },
    showRefresh: {
        type: Boolean,
        default: true,
    },
})

const emit = defineEmits(['refresh'])

const authStore = getActivePinia() ? useAuthStore() : null
const rootRef = ref(null)

const canNavigateToCompanyMaster = computed(() => {
    return canManageCompanyMaster(authStore)
})

const focusContainer = () => {
    rootRef.value?.focus?.()
    rootRef.value?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
}

defineExpose({
    focus: focusContainer,
})
</script>

<template>
    <div
        :id="containerId"
        ref="rootRef"
        tabindex="-1"
        data-testid="company-delivery-address-preview"
        class="rounded-xl border transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
        :class="[
            compact ? 'p-3' : 'p-4',
            serverError
                ? 'border-rose-300 bg-rose-50/70'
                : status === 'missing' || status === 'inactive' || status === 'legacy_contract'
                    ? 'border-amber-300 bg-amber-50/70'
                    : status === 'error' || status === 'not_found'
                        ? 'border-rose-200 bg-rose-50/50'
                        : 'border-slate-200 bg-slate-50/70',
        ]"
    >
        <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                    <span class="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-600">
                        <MapPin class="h-3.5 w-3.5 shrink-0 text-slate-500" />
                        Alamat pengiriman
                    </span>
                    <span
                        v-if="companyLabel"
                        data-testid="company-delivery-address-company"
                        class="inline-flex max-w-full items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs font-semibold text-slate-700 break-words"
                    >
                        <Building2 class="h-3 w-3 shrink-0 text-slate-400" />
                        <span class="break-words">{{ companyLabel }}</span>
                    </span>
                </div>
            </div>

            <button
                v-if="showRefresh && status !== 'unselected'"
                type="button"
                data-testid="company-delivery-address-refresh"
                :disabled="status === 'loading'"
                class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
                @click="emit('refresh')"
            >
                <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': status === 'loading' }" />
                Muat ulang
            </button>
        </div>

        <div class="mt-2.5 min-w-0" aria-live="polite">
            <!-- Loading -->
            <div
                v-if="status === 'loading'"
                role="status"
                class="flex items-center gap-2 text-sm text-slate-600"
            >
                <Loader2 class="h-4 w-4 shrink-0 animate-spin text-indigo-600" />
                <span>Memuat alamat pengiriman perusahaan...</span>
            </div>

            <!-- Unselected -->
            <p
                v-else-if="status === 'unselected'"
                class="text-sm text-slate-500"
            >
                {{ unselectedText }}
            </p>

            <!-- Resolved -->
            <div
                v-else-if="status === 'resolved' && address"
                data-testid="company-delivery-address-value"
                class="rounded-lg border border-slate-200/80 bg-white px-3 py-2.5 text-sm leading-relaxed text-slate-800 whitespace-pre-line break-words select-text"
            >
                {{ address }}
            </div>

            <!-- Missing (address === null) -->
            <div
                v-else-if="status === 'missing'"
                role="alert"
                data-testid="company-delivery-address-missing"
                class="space-y-2 text-sm text-amber-900"
            >
                <div class="flex items-start gap-2">
                    <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <p class="font-medium leading-relaxed break-words">
                        {{ errorMessage || MISSING_COMPANY_ADDRESS_MESSAGE }}
                    </p>
                </div>
                <div v-if="canNavigateToCompanyMaster" class="pl-6">
                    <RouterLink
                        :to="{ name: 'admin.master.company' }"
                        data-testid="company-delivery-address-master-link"
                        class="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 underline underline-offset-2 hover:text-indigo-900"
                    >
                        Buka Master Company
                        <ExternalLink class="h-3.5 w-3.5" />
                    </RouterLink>
                </div>
            </div>

            <!-- Inactive company (is_active === false) -->
            <div
                v-else-if="status === 'inactive'"
                role="alert"
                data-testid="company-delivery-address-inactive"
                class="space-y-2 text-sm text-amber-900"
            >
                <div class="flex items-start gap-2">
                    <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <p class="font-medium leading-relaxed break-words">
                        {{ errorMessage || INACTIVE_COMPANY_ADDRESS_MESSAGE }}
                    </p>
                </div>
                <div v-if="canNavigateToCompanyMaster" class="pl-6">
                    <RouterLink
                        :to="{ name: 'admin.master.company' }"
                        data-testid="company-delivery-address-master-link"
                        class="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 underline underline-offset-2 hover:text-indigo-900"
                    >
                        Buka Master Company
                        <ExternalLink class="h-3.5 w-3.5" />
                    </RouterLink>
                </div>
            </div>

            <!-- Legacy backend contract -->
            <div
                v-else-if="status === 'legacy_contract'"
                role="alert"
                data-testid="company-delivery-address-legacy"
                class="flex items-start gap-2 text-sm text-amber-900"
            >
                <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <p class="font-medium leading-relaxed break-words">
                    {{ errorMessage || LEGACY_COMPANY_ADDRESS_CONTRACT_MESSAGE }}
                </p>
            </div>

            <!-- Lookup error / not found -->
            <div
                v-else
                role="alert"
                data-testid="company-delivery-address-error"
                class="flex flex-wrap items-start justify-between gap-2 text-sm text-rose-800"
            >
                <div class="flex items-start gap-2 min-w-0 flex-1">
                    <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                    <p class="font-medium leading-relaxed break-words">
                        {{ errorMessage || 'Gagal memuat alamat pengiriman perusahaan.' }}
                    </p>
                </div>
                <button
                    v-if="showRefresh"
                    type="button"
                    class="rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                    @click="emit('refresh')"
                >
                    Muat ulang alamat
                </button>
            </div>

            <!-- Server authoritative validation error (e.g. 422 on submit/publish) -->
            <div
                v-if="serverError"
                role="alert"
                data-testid="company-delivery-address-server-error"
                class="mt-2.5 flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-100/70 px-3 py-2 text-sm font-semibold text-rose-800"
            >
                <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span class="break-words">{{ serverError }}</span>
            </div>
        </div>
    </div>
</template>
