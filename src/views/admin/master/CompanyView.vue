<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
    Plus,
    Edit,
    Trash2,
    Building2,
    X,
    Check,
    Eye,
    RefreshCw,
    AlertCircle,
    Loader2,
    MapPin,
} from '@lucide/vue'
import { createCompanies, getCompanies, updateCompanies, deleteCompanies } from '../../../services/companyServices.js'
import { useAuthStore } from '../../../stores/auth.js'
import {
    COMPANY_ADDRESS_MAX_LENGTH,
    canManageCompanyMaster,
    countUnicodeCodePoints,
    extractCompanyApiError,
    hasCompanyAddressField,
    normalizeCompanyAddress,
    validateCompanyForm,
} from '../../../utils/companyAddress.js'
import { showSuccess, showError, showConfirm } from '../../../utils/swal'
import PageHeader from '../../../components/ui/PageHeader.vue'
import StatusBadge from '../../../components/ui/StatusBadge.vue'
import ToggleSwitch from '../../../components/ui/ToggleSwitch.vue'
import Pagination from '../../../components/ui/Pagination.vue'
import BaseInput from '../../../components/ui/BaseInput.vue'
import SearchInput from '../../../components/ui/SearchInput.vue'
import BaseButton from '../../../components/ui/BaseButton.vue'
import BaseTable from '../../../components/ui/BaseTable.vue'

const authStore = useAuthStore()

const companies = ref([])
const loading = ref(false)
const listError = ref('')
const mutationRevoked = ref(false)
const saving = ref(false)
const deletingId = ref(null)

const pagination = ref({
    current_page: 1,
    last_page: 1,
    from: 0,
    to: 0,
    total: 0,
})

const canManage = computed(() => {
    return !mutationRevoked.value && canManageCompanyMaster(authStore)
})

const tableColumns = computed(() => {
    const cols = [
        { key: 'name', label: 'Company Name' },
        { key: 'code', label: 'Code' },
        { key: 'address', label: 'Alamat Perusahaan' },
        { key: 'status', label: 'Status' },
    ]
    if (canManage.value) {
        cols.push({ key: 'actions', label: 'Actions', class: 'text-right' })
    }
    return cols
})

let fetchSeq = 0
let fetchController = null

const isAbortError = (error) => {
    return (
        error?.name === 'AbortError' ||
        error?.name === 'CanceledError' ||
        error?.code === 'ERR_CANCELED'
    )
}

const fetchCompanies = async (search = '', page = 1) => {
    const seq = ++fetchSeq
    if (fetchController) {
        fetchController.abort()
    }
    const controller = new AbortController()
    fetchController = controller

    loading.value = true
    listError.value = ''

    try {
        const response = await getCompanies(search, page, { signal: controller.signal })
        if (seq !== fetchSeq) return

        companies.value = Array.isArray(response?.data) ? response.data : []

        const resPagination = response?.meta || response || {}
        pagination.value = {
            current_page: resPagination.current_page || 1,
            last_page: resPagination.last_page || 1,
            from: resPagination.from || 0,
            to: resPagination.to || 0,
            total: resPagination.total || 0,
        }
    } catch (error) {
        if (seq !== fetchSeq || isAbortError(error)) return

        const parsed = extractCompanyApiError(error, 'Gagal mengambil data perusahaan.')
        listError.value = parsed.message
    } finally {
        if (seq === fetchSeq) {
            loading.value = false
        }
        if (fetchController === controller) {
            fetchController = null
        }
    }
}

onMounted(() => {
    fetchCompanies()
})

const searchQuery = ref('')
let searchTimeout = null

watch(searchQuery, (newValue) => {
    if (searchTimeout) clearTimeout(searchTimeout)
    searchTimeout = setTimeout(() => {
        fetchCompanies(newValue, 1)
    }, 350)
})

// Modal state (Create / Edit)
const showModal = ref(false)
const isEditing = ref(false)
const editId = ref(null)
const originalHadAddressField = ref(true)
const addressTouched = ref(false)
const modalTriggerEl = ref(null)
const modalFormError = ref('')
const fieldErrors = ref({
    code: '',
    name: '',
    address: '',
    is_active: '',
})
const codeFieldRef = ref(null)
const nameFieldRef = ref(null)
const addressTextareaRef = ref(null)
const modalDialogRef = ref(null)

const form = ref({
    code: '',
    name: '',
    address: '',
    is_active: true,
})

const addressLength = computed(() => countUnicodeCodePoints(form.value.address))
const isAddressOverLimit = computed(() => addressLength.value > COMPANY_ADDRESS_MAX_LENGTH)

const resetFieldErrors = () => {
    modalFormError.value = ''
    fieldErrors.value = {
        code: '',
        name: '',
        address: '',
        is_active: '',
    }
}

const focusFirstInvalidField = async () => {
    await nextTick()
    if (fieldErrors.value.code) {
        codeFieldRef.value?.querySelector('input')?.focus()
        return
    }
    if (fieldErrors.value.name) {
        nameFieldRef.value?.querySelector('input')?.focus()
        return
    }
    if (fieldErrors.value.address) {
        addressTextareaRef.value?.focus()
    }
}

const openModal = (company = null, event = null) => {
    if (!canManage.value) return

    modalTriggerEl.value = event?.currentTarget || document.activeElement
    resetFieldErrors()

    if (company) {
        isEditing.value = true
        editId.value = company.id
        originalHadAddressField.value = hasCompanyAddressField(company)
        addressTouched.value = false
        form.value = {
            code: company.code ?? '',
            name: company.name ?? '',
            address: company.address ?? '',
            is_active: Boolean(company.is_active),
        }
    } else {
        isEditing.value = false
        editId.value = null
        originalHadAddressField.value = true
        addressTouched.value = true
        form.value = {
            code: '',
            name: '',
            address: '',
            is_active: true,
        }
    }
    showModal.value = true
    nextTick(() => {
        codeFieldRef.value?.querySelector('input')?.focus()
    })
}

const closeModal = () => {
    if (saving.value) return
    showModal.value = false
    const trigger = modalTriggerEl.value
    modalTriggerEl.value = null
    nextTick(() => {
        trigger?.focus?.()
    })
}

const handleAddressInput = () => {
    addressTouched.value = true
    if (fieldErrors.value.address && !isAddressOverLimit.value) {
        fieldErrors.value.address = ''
    }
}

const saveCompany = async () => {
    if (!canManage.value || saving.value) return

    resetFieldErrors()
    const validation = validateCompanyForm(form.value, {
        isEditing: isEditing.value,
        originalHadAddressField: originalHadAddressField.value,
        addressTouched: addressTouched.value,
    })

    if (!validation.valid) {
        fieldErrors.value = {
            ...fieldErrors.value,
            ...validation.errors,
        }
        await focusFirstInvalidField()
        return
    }

    saving.value = true
    const wasEditing = isEditing.value

    try {
        const response = wasEditing
            ? await updateCompanies(editId.value, validation.payload)
            : await createCompanies(validation.payload)

        const saved = response?.data
        if (saved && saved.id) {
            form.value = {
                code: saved.code ?? form.value.code,
                name: saved.name ?? form.value.name,
                address: saved.address ?? '',
                is_active: Boolean(saved.is_active),
            }
        }

        saving.value = false
        closeModal()
        showSuccess('Berhasil!', `Data perusahaan berhasil ${wasEditing ? 'diperbarui' : 'disimpan'}.`)
        await fetchCompanies(searchQuery.value, pagination.value.current_page)
    } catch (error) {
        const parsed = extractCompanyApiError(error, 'Gagal menyimpan data perusahaan.')

        if (parsed.status === 403) {
            mutationRevoked.value = true
            saving.value = false
            closeModal()
            showError('Akses Ditolak', parsed.message)
            return
        }

        if (parsed.status === 422 && Object.keys(parsed.fieldErrors).length > 0) {
            fieldErrors.value = {
                ...fieldErrors.value,
                ...parsed.fieldErrors,
            }
            modalFormError.value = parsed.message
            await focusFirstInvalidField()
        } else {
            modalFormError.value = parsed.message
        }
    } finally {
        saving.value = false
    }
}

const deleteCompany = async (id) => {
    if (!canManage.value || deletingId.value !== null) return

    const isConfirmed = await showConfirm(
        'Hapus Perusahaan?',
        'Data ini akan dihapus secara permanen dan tidak dapat dikembalikan.'
    )

    if (!isConfirmed) return

    deletingId.value = id
    try {
        await deleteCompanies(id)
        showSuccess('Terhapus!', 'Data perusahaan berhasil dihapus.')
        await fetchCompanies(searchQuery.value, pagination.value.current_page)
    } catch (error) {
        const parsed = extractCompanyApiError(error, 'Terjadi kesalahan saat menghapus data.')
        if (parsed.status === 403) {
            mutationRevoked.value = true
        }
        showError('Gagal Menghapus!', parsed.message)
    } finally {
        deletingId.value = null
    }
}

// Address full-read detail modal
const viewingAddressCompany = ref(null)
const addressViewerTriggerEl = ref(null)
const addressViewerCloseBtnRef = ref(null)
const addressViewerDialogRef = ref(null)

const openAddressViewer = (company, event = null) => {
    addressViewerTriggerEl.value = event?.currentTarget || document.activeElement
    viewingAddressCompany.value = company
    nextTick(() => {
        addressViewerCloseBtnRef.value?.focus?.()
    })
}

const closeAddressViewer = () => {
    viewingAddressCompany.value = null
    const trigger = addressViewerTriggerEl.value
    addressViewerTriggerEl.value = null
    nextTick(() => {
        trigger?.focus?.()
    })
}

const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'textarea:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(', ')

const getDialogFocusableElements = (container) => {
    if (!container) return []
    return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
        if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false
        return el.offsetParent !== null || el.getClientRects().length > 0
    })
}

const handleGlobalKeydown = (event) => {
    if (event.key === 'Escape') {
        if (viewingAddressCompany.value) {
            event.preventDefault()
            closeAddressViewer()
        } else if (showModal.value && !saving.value) {
            event.preventDefault()
            closeModal()
        }
        return
    }

    if (event.key === 'Tab') {
        const activeDialog = viewingAddressCompany.value
            ? addressViewerDialogRef.value
            : showModal.value
                ? modalDialogRef.value
                : null

        if (!activeDialog) return

        const focusables = getDialogFocusableElements(activeDialog)
        if (focusables.length === 0) {
            event.preventDefault()
            return
        }

        const firstEl = focusables[0]
        const lastEl = focusables[focusables.length - 1]
        const currentEl = document.activeElement

        if (event.shiftKey) {
            if (!activeDialog.contains(currentEl) || currentEl === firstEl) {
                event.preventDefault()
                lastEl.focus()
            }
        } else {
            if (!activeDialog.contains(currentEl) || currentEl === lastEl) {
                event.preventDefault()
                firstEl.focus()
            }
        }
    }
}

onMounted(() => {
    window.addEventListener('keydown', handleGlobalKeydown)
})

onBeforeUnmount(() => {
    if (searchTimeout) clearTimeout(searchTimeout)
    if (fetchController) fetchController.abort()
    window.removeEventListener('keydown', handleGlobalKeydown)
})

const getDisplayAddress = (company) => {
    return normalizeCompanyAddress(company?.address)
}
</script>

<template>
    <div class="flex flex-col gap-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
        <PageHeader title="Companies">
            <template #icon>
                <Building2 class="w-7 h-7" />
            </template>
        </PageHeader>

        <div
            v-if="mutationRevoked"
            role="alert"
            data-testid="company-rbac-revoked-banner"
            class="flex items-start gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
            <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>Izin pengelolaan Master Company tidak tersedia untuk sesi Anda saat ini. Tampilan beralih ke mode baca.</span>
        </div>

        <div class="bg-white rounded-2xl shadow-sm border border-gray-100 flex flex-col overflow-hidden">
            <div class="p-4 border-b border-gray-100 flex flex-col sm:flex-row gap-4 justify-between items-stretch sm:items-center bg-gray-50/30">
                <div class="w-full sm:max-w-xs">
                    <SearchInput v-model="searchQuery" placeholder="Search companies..." />
                </div>

                <div v-if="canManage" class="flex items-center gap-3 w-full sm:w-auto">
                    <BaseButton
                        data-testid="company-add-button"
                        class="w-full sm:w-auto"
                        @click="openModal(null, $event)"
                    >
                        <Plus class="w-4 h-4" />
                        Add Company
                    </BaseButton>
                </div>
            </div>

            <!-- List Error State -->
            <div
                v-if="listError && !loading"
                role="alert"
                data-testid="company-list-error"
                class="m-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
            >
                <div class="flex items-center gap-2">
                    <AlertCircle class="h-4 w-4 shrink-0 text-rose-600" />
                    <span>{{ listError }}</span>
                </div>
                <button
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                    @click="fetchCompanies(searchQuery, pagination.current_page)"
                >
                    <RefreshCw class="h-3.5 w-3.5" />
                    Coba lagi
                </button>
            </div>

            <!-- Loading State -->
            <div
                v-if="loading"
                role="status"
                aria-live="polite"
                class="flex items-center justify-center gap-2 py-12 text-sm text-gray-500"
            >
                <Loader2 class="h-5 w-5 animate-spin text-indigo-600" />
                <span>Memuat data perusahaan...</span>
            </div>

            <!-- Empty State -->
            <div
                v-else-if="!listError && companies.length === 0"
                data-testid="company-list-empty"
                class="py-12 px-6 text-center text-sm text-gray-500"
            >
                <p v-if="searchQuery.trim()">
                    Tidak ada perusahaan yang cocok dengan pencarian "{{ searchQuery }}".
                </p>
                <p v-else>
                    Belum ada data perusahaan.
                </p>
            </div>

            <!-- Table -->
            <BaseTable v-else-if="companies.length > 0" :columns="tableColumns">
                <tr
                    v-for="company in companies"
                    :key="company.id"
                    :data-testid="`company-row-${company.id}`"
                    class="hover:bg-gray-50/80 transition-colors group"
                >
                    <td class="px-6 py-4 align-top">
                        <div class="text-base font-bold text-gray-900 break-words max-w-xs">
                            {{ company.name || '-' }}
                        </div>
                    </td>

                    <td class="px-6 py-4 whitespace-nowrap align-top">
                        <span class="inline-flex items-center px-3 py-1 rounded-lg text-sm font-semibold bg-gray-100 text-gray-700 border border-gray-200">
                            {{ company.code || '-' }}
                        </span>
                    </td>

                    <td class="px-6 py-4 align-top max-w-md">
                        <div v-if="!hasCompanyAddressField(company)" class="text-xs font-medium text-amber-700">
                            Kontrak alamat belum tersedia
                        </div>
                        <div v-else-if="getDisplayAddress(company)" class="space-y-1.5">
                            <p
                                :data-testid="`company-address-cell-${company.id}`"
                                class="text-sm text-gray-700 whitespace-pre-line break-words line-clamp-2"
                            >
                                {{ getDisplayAddress(company) }}
                            </p>
                            <button
                                type="button"
                                :data-testid="`company-view-address-${company.id}`"
                                class="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800 focus:outline-none focus:underline"
                                @click="openAddressViewer(company, $event)"
                            >
                                <Eye class="h-3.5 w-3.5" />
                                Lihat alamat lengkap
                            </button>
                        </div>
                        <span
                            v-else
                            :data-testid="`company-address-empty-${company.id}`"
                            class="inline-flex items-center rounded-md bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 border border-amber-200"
                        >
                            Belum diisi
                        </span>
                    </td>

                    <td class="px-6 py-4 whitespace-nowrap align-top">
                        <StatusBadge :isActive="company.is_active" />
                    </td>

                    <td v-if="canManage" class="px-6 py-4 whitespace-nowrap text-right text-sm font-medium align-top">
                        <div class="flex items-center justify-end gap-2">
                            <button
                                type="button"
                                :data-testid="`company-edit-${company.id}`"
                                :disabled="deletingId === company.id"
                                class="p-2 text-gray-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-xl transition-colors disabled:opacity-40"
                                title="Edit"
                                aria-label="Edit perusahaan"
                                @click="openModal(company, $event)"
                            >
                                <Edit class="w-4 h-4" />
                            </button>
                            <button
                                type="button"
                                :data-testid="`company-delete-${company.id}`"
                                :disabled="deletingId === company.id"
                                class="p-2 text-gray-500 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-colors disabled:opacity-40"
                                title="Delete"
                                aria-label="Hapus perusahaan"
                                @click="deleteCompany(company.id)"
                            >
                                <Loader2 v-if="deletingId === company.id" class="w-4 h-4 animate-spin text-rose-600" />
                                <Trash2 v-else class="w-4 h-4" />
                            </button>
                        </div>
                    </td>
                </tr>
            </BaseTable>

            <Pagination
                :pagination="pagination"
                @change-page="(page) => fetchCompanies(searchQuery, page)"
            />
        </div>

        <!-- Create / Edit Company Modal -->
        <Teleport to="body">
            <div
                v-if="showModal"
                role="dialog"
                aria-modal="true"
                :aria-labelledby="'company-modal-title'"
                class="fixed inset-0 z-[100] flex items-center justify-center p-4"
            >
                <div
                    class="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px] transition-opacity"
                    @click="closeModal"
                ></div>

                <form
                    ref="modalDialogRef"
                    class="relative bg-white rounded-3xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]"
                    @submit.prevent="saveCompany"
                >
                    <div class="px-6 py-5 border-b border-gray-100 flex items-center justify-between bg-white sticky top-0 z-10">
                        <div class="flex items-center gap-3">
                            <div class="p-2 bg-indigo-50 text-indigo-600 rounded-xl">
                                <Building2 class="w-5 h-5" />
                            </div>
                            <h3 id="company-modal-title" class="text-lg font-bold text-gray-900">
                                {{ isEditing ? 'Edit Company' : 'Add New Company' }}
                            </h3>
                        </div>
                        <button
                            type="button"
                            :disabled="saving"
                            class="text-gray-400 hover:text-gray-700 hover:bg-gray-100 p-2 rounded-xl transition-colors disabled:opacity-40"
                            aria-label="Tutup modal"
                            @click="closeModal"
                        >
                            <X class="w-5 h-5" />
                        </button>
                    </div>

                    <div class="px-6 py-6 space-y-5 overflow-y-auto">
                        <div
                            v-if="modalFormError"
                            role="alert"
                            data-testid="company-modal-error"
                            class="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800"
                        >
                            <AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                            <span>{{ modalFormError }}</span>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-5">
                            <div ref="codeFieldRef">
                                <BaseInput
                                    v-model="form.code"
                                    label="Company Code"
                                    placeholder="e.g. CMP-001"
                                    :error="fieldErrors.code"
                                    :disabled="saving"
                                    required
                                />
                            </div>
                            <div>
                                <label class="block text-base font-bold text-slate-700 mb-2">Status</label>
                                <ToggleSwitch v-model="form.is_active" :disabled="saving" />
                                <p v-if="fieldErrors.is_active" class="text-sm text-rose-600 mt-1.5 font-medium">
                                    {{ fieldErrors.is_active }}
                                </p>
                            </div>
                        </div>

                        <div ref="nameFieldRef">
                            <BaseInput
                                v-model="form.name"
                                label="Company Name"
                                placeholder="Enter company name"
                                :error="fieldErrors.name"
                                :disabled="saving"
                                required
                            />
                        </div>

                        <div>
                            <div class="flex items-center justify-between gap-2 mb-2">
                                <label
                                    for="company-address-input"
                                    class="block text-base font-bold text-slate-700"
                                >
                                    Alamat perusahaan
                                </label>
                                <span
                                    data-testid="company-address-counter"
                                    class="text-xs font-semibold tabular-nums"
                                    :class="isAddressOverLimit ? 'text-rose-600' : 'text-slate-500'"
                                >
                                    {{ addressLength.toLocaleString('id-ID') }} / {{ COMPANY_ADDRESS_MAX_LENGTH.toLocaleString('id-ID') }} karakter
                                </span>
                            </div>
                            <textarea
                                id="company-address-input"
                                ref="addressTextareaRef"
                                v-model="form.address"
                                rows="4"
                                :disabled="saving"
                                :aria-invalid="Boolean(fieldErrors.address)"
                                :aria-describedby="fieldErrors.address ? 'company-address-error company-address-hint' : 'company-address-hint'"
                                placeholder="Masukkan alamat fisik pengiriman perusahaan (mendukung beberapa baris)..."
                                class="w-full px-4 py-3 bg-slate-50 border rounded-xl text-sm leading-relaxed transition-all font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white resize-y"
                                :class="[
                                    saving ? 'bg-slate-100 text-slate-400 cursor-not-allowed border-slate-200' : '',
                                    fieldErrors.address || isAddressOverLimit
                                        ? 'border-rose-300 ring-1 ring-rose-400 bg-rose-50/20 text-rose-900 focus:ring-2 focus:ring-rose-400/50 focus:border-rose-500'
                                        : 'border-slate-300 focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500',
                                ]"
                                @input="handleAddressInput"
                            ></textarea>
                            <p
                                v-if="fieldErrors.address"
                                id="company-address-error"
                                role="alert"
                                data-testid="company-address-error"
                                class="text-sm text-rose-600 mt-1.5 font-medium"
                            >
                                {{ fieldErrors.address }}
                            </p>
                            <p id="company-address-hint" class="text-xs text-slate-500 mt-1.5">
                                Alamat ini digunakan otomatis sebagai alamat pengiriman pada dokumen Purchasing baru. Kosongkan untuk menghapus alamat.
                            </p>
                        </div>
                    </div>

                    <div class="px-6 py-5 border-t border-gray-100 bg-gray-50/50 flex items-center justify-end gap-3 rounded-b-3xl">
                        <BaseButton type="button" variant="secondary" :disabled="saving" @click="closeModal">
                            Cancel
                        </BaseButton>
                        <BaseButton type="submit" data-testid="company-save-button" :disabled="saving">
                            <Loader2 v-if="saving" class="w-4 h-4 animate-spin" />
                            <Check v-else class="w-4 h-4" />
                            {{ saving ? 'Menyimpan...' : isEditing ? 'Update Company' : 'Save Company' }}
                        </BaseButton>
                    </div>
                </form>
            </div>
        </Teleport>

        <!-- Full Address Detail Modal -->
        <Teleport to="body">
            <div
                v-if="viewingAddressCompany"
                role="dialog"
                aria-modal="true"
                aria-labelledby="company-address-viewer-title"
                class="fixed inset-0 z-[105] flex items-center justify-center p-4"
            >
                <div
                    class="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
                    @click="closeAddressViewer"
                ></div>

                <div
                    ref="addressViewerDialogRef"
                    class="relative bg-white rounded-3xl shadow-2xl w-full max-w-xl overflow-hidden flex flex-col max-h-[85vh]"
                >
                    <div class="px-6 py-5 border-b border-gray-100 flex items-center justify-between gap-3">
                        <div class="flex items-center gap-3 min-w-0">
                            <div class="p-2 bg-indigo-50 text-indigo-600 rounded-xl shrink-0">
                                <MapPin class="w-5 h-5" />
                            </div>
                            <div class="min-w-0">
                                <h3 id="company-address-viewer-title" class="text-base font-bold text-gray-900 truncate">
                                    Alamat Perusahaan
                                </h3>
                                <p class="text-xs text-gray-500 truncate">
                                    {{ viewingAddressCompany.code }} — {{ viewingAddressCompany.name }}
                                </p>
                            </div>
                        </div>
                        <button
                            ref="addressViewerCloseBtnRef"
                            type="button"
                            class="text-gray-400 hover:text-gray-700 hover:bg-gray-100 p-2 rounded-xl transition-colors"
                            aria-label="Tutup dialog alamat"
                            @click="closeAddressViewer"
                        >
                            <X class="w-5 h-5" />
                        </button>
                    </div>

                    <div class="px-6 py-5 overflow-y-auto">
                        <div
                            data-testid="company-address-viewer-body"
                            class="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm leading-relaxed text-slate-800 whitespace-pre-line break-words select-text"
                        >
                            {{ getDisplayAddress(viewingAddressCompany) || 'Belum diisi' }}
                        </div>
                    </div>

                    <div class="px-6 py-4 border-t border-gray-100 bg-gray-50/50 flex justify-end">
                        <BaseButton type="button" variant="secondary" @click="closeAddressViewer">
                            Tutup
                        </BaseButton>
                    </div>
                </div>
            </div>
        </Teleport>
    </div>
</template>
