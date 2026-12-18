<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
    Plus,
    Edit,
    Trash2,
    Layers,
    X,
    Check,
    Copy,
    AlertCircle,
    Loader2,
    RefreshCw,
} from '@lucide/vue'
import { createDivision, getDivisions, updateDivision, deleteDivision } from '../../../services/divisionServices.js'
import { getCompanies, searchCompanies } from '../../../services/companyServices.js'
import { useAuthStore } from '../../../stores/auth.js'
import {
    fetchAllCompaniesPaginated,
    formatCompanyOptionLabel,
    isAbortError,
    normalizePositiveIntId,
    useDivisionCopy,
} from '../../../composables/useDivisionCopy.js'
import { showLoading, showSuccess, showError, showConfirm } from '../../../utils/swal'
import PageHeader from '../../../components/ui/PageHeader.vue'
import StatusBadge from '../../../components/ui/StatusBadge.vue'
import ToggleSwitch from '../../../components/ui/ToggleSwitch.vue'
import Pagination from '../../../components/ui/Pagination.vue'
import BaseInput from '../../../components/ui/BaseInput.vue'
import SearchInput from '../../../components/ui/SearchInput.vue'
import BaseButton from '../../../components/ui/BaseButton.vue'
import BaseTable from '../../../components/ui/BaseTable.vue'
import SearchableSelect from '../../../components/ui/SearchableSelect.vue'
import DivisionCopyDialog from '../../../components/admin/master/DivisionCopyDialog.vue'

const router = useRouter()
const authStore = useAuthStore()
const divisionCopy = useDivisionCopy({
    authStore,
    onUnauthorized: () => {
        if (router && typeof router.push === 'function') {
            router.push({ name: 'login' }).catch(() => {})
        }
    },
})

const divisions = ref([])
const listLoading = ref(false)
const listError = ref('')
const companiesList = ref([])
const filterCompanies = ref([])
const filterCompanyId = ref('')
const searchQuery = ref('')

const pagination = ref({
    current_page: 1,
    last_page: 1,
    from: 0,
    to: 0,
    total: 0,
})

const tableColumns = [
    { key: 'name', label: 'Division Name' },
    { key: 'code', label: 'Code' },
    { key: 'company', label: 'Company' },
    { key: 'status', label: 'Status' },
    { key: 'actions', label: 'Actions', class: 'text-right' },
]

let divisionsFetchSeq = 0
let divisionsAbortController = null
let filterCompaniesAbortController = null
let postCopyRefreshGen = 0
let unknownOutcomeRefreshGen = 0

const requestedContext = ref({
    search: '',
    page: 1,
    companyId: '',
})
const loadedContextKey = ref(null)

const makeContextKey = (search, page, companyId) => {
    const normalizedCompanyId = normalizePositiveIntId(companyId)
    return `${normalizedCompanyId || ''}|${String(search ?? '')}|${Number(page || 1)}`
}

const fetchDivisions = async (
    search = searchQuery.value,
    page = 1,
    companyId = filterCompanyId.value
) => {
    if (searchTimeout) {
        clearTimeout(searchTimeout)
        searchTimeout = null
    }

    const seq = ++divisionsFetchSeq
    if (divisionsAbortController) {
        divisionsAbortController.abort()
    }
    const controller = new AbortController()
    divisionsAbortController = controller

    const normalizedCompanyId = normalizePositiveIntId(companyId)
    const normalizedCompanyStr = normalizedCompanyId ? String(normalizedCompanyId) : ''
    const targetPage = Number(page || 1)
    const targetKey = makeContextKey(search, targetPage, normalizedCompanyStr)

    requestedContext.value = {
        search: String(search ?? ''),
        page: targetPage,
        companyId: normalizedCompanyStr,
    }

    if (loadedContextKey.value !== targetKey) {
        divisions.value = []
        loadedContextKey.value = null
        pagination.value = {
            current_page: targetPage,
            last_page: 1,
            from: 0,
            to: 0,
            total: 0,
        }
    }

    listLoading.value = true
    listError.value = ''

    const params = {}
    if (normalizedCompanyId) {
        params['filter[company_id]'] = normalizedCompanyId
    }

    try {
        const response = await getDivisions(search, targetPage, {
            signal: controller.signal,
            params,
        })
        if (seq !== divisionsFetchSeq) return false

        divisions.value = Array.isArray(response?.data) ? response.data : []
        loadedContextKey.value = targetKey

        const resPagination = response?.meta || response || {}
        pagination.value = {
            current_page: resPagination.current_page || targetPage,
            last_page: resPagination.last_page || 1,
            from: resPagination.from || 0,
            to: resPagination.to || 0,
            total: resPagination.total || 0,
        }
        return true
    } catch (error) {
        if (seq !== divisionsFetchSeq || isAbortError(error)) return false
        divisions.value = []
        loadedContextKey.value = null
        listError.value = error?.response?.data?.message || 'Gagal memuat daftar divisi. Silakan coba lagi.'
        return false
    } finally {
        if (seq === divisionsFetchSeq) {
            listLoading.value = false
        }
        if (divisionsAbortController === controller) {
            divisionsAbortController = null
        }
    }
}

const isLoadingCompanies = ref(false)

const fetchCompaniesList = async (query = '') => {
    try {
        isLoadingCompanies.value = true
        const response = await searchCompanies(query)
        companiesList.value = response.data || []
    } catch (error) {
        console.error('Failed to load companies list', error)
    } finally {
        isLoadingCompanies.value = false
    }
}

const loadFilterCompanies = async () => {
    if (filterCompaniesAbortController) {
        filterCompaniesAbortController.abort()
    }
    const controller = new AbortController()
    filterCompaniesAbortController = controller
    try {
        const list = await fetchAllCompaniesPaginated(getCompanies, { signal: controller.signal })
        filterCompanies.value = list
    } catch (error) {
        if (!isAbortError(error)) {
            console.error('Failed to load filter companies', error)
        }
    } finally {
        if (filterCompaniesAbortController === controller) {
            filterCompaniesAbortController = null
        }
    }
}

const companyOptions = computed(() => {
    if (!companiesList.value || !Array.isArray(companiesList.value)) return []
    return companiesList.value.map((c) => ({
        value: c.id,
        label: c.name,
    }))
})

const filterCompanyOptions = computed(() => {
    return filterCompanies.value.map((c) => ({
        value: normalizePositiveIntId(c.id),
        label: c.is_active
            ? formatCompanyOptionLabel(c)
            : `${formatCompanyOptionLabel(c)} (Nonaktif)`,
    }))
})

onMounted(() => {
    fetchDivisions('', 1, '')
    fetchCompaniesList()
    loadFilterCompanies()
})

let searchTimeout = null
let suppressNextFilterWatch = false

watch(searchQuery, (newValue) => {
    if (suppressNextFilterWatch) {
        suppressNextFilterWatch = false
        return
    }
    if (searchTimeout) {
        clearTimeout(searchTimeout)
        searchTimeout = null
    }
    // Immediately invalidate stale in-flight GET and hide stale rows during debounce
    divisionsFetchSeq += 1
    if (divisionsAbortController) {
        divisionsAbortController.abort()
        divisionsAbortController = null
    }
    postCopyRefreshGen += 1
    postCopyRefreshing.value = false
    divisions.value = []
    loadedContextKey.value = null
    listError.value = ''
    listLoading.value = true
    requestedContext.value = {
        search: String(newValue ?? ''),
        page: 1,
        companyId: filterCompanyId.value,
    }
    searchTimeout = setTimeout(() => {
        searchTimeout = null
        fetchDivisions(newValue, 1, filterCompanyId.value)
    }, 350)
})

const handleCompanyFilterChange = (event) => {
    const val = event.target.value
    filterCompanyId.value = val ? String(val) : ''
    postCopyRefreshGen += 1
    postCopyRefreshing.value = false
    if (searchTimeout) {
        clearTimeout(searchTimeout)
        searchTimeout = null
    }
    fetchDivisions(searchQuery.value, 1, filterCompanyId.value)
}

// Post-copy table refresh state (separated from POST so retry NEVER re-POSTs)
const postCopyRefreshError = ref('')
const postCopyRefreshing = ref(false)
const lastCopiedTargetCompanyId = ref(null)

// Unknown-outcome target refresh state (strictly bound to failed POST snapshot target + submitId)
const unknownOutcomeRefreshing = ref(false)
const unknownOutcomeRefreshStatus = ref('idle')
const unknownOutcomeRefreshMessage = ref('')
const unknownOutcomeRefreshSnapshotId = ref(null)

const resetUnknownOutcomeRefreshState = () => {
    unknownOutcomeRefreshGen += 1
    unknownOutcomeRefreshing.value = false
    unknownOutcomeRefreshStatus.value = 'idle'
    unknownOutcomeRefreshMessage.value = ''
    unknownOutcomeRefreshSnapshotId.value = null
}

watch(
    () => [
        divisionCopy.lastSubmitSnapshot.value?.submitId ?? null,
        divisionCopy.isOpen.value,
        divisionCopy.submitUnknownOutcome.value,
        divisionCopy.submitting.value,
    ],
    ([submitId, isOpen, isUnknown, isSubmitting], prev) => {
        const [prevSubmitId, prevIsOpen] = prev || []
        if (!isOpen || !isUnknown || isSubmitting || submitId !== prevSubmitId || prevIsOpen !== isOpen) {
            resetUnknownOutcomeRefreshState()
        }
    }
)

const refreshTableForTargetCompany = async (targetCompanyId) => {
    const targetId = normalizePositiveIntId(targetCompanyId)
    if (!targetId) return false

    const refreshGen = ++postCopyRefreshGen
    lastCopiedTargetCompanyId.value = targetId
    postCopyRefreshError.value = ''
    postCopyRefreshing.value = true

    if (searchTimeout) {
        clearTimeout(searchTimeout)
        searchTimeout = null
    }
    filterCompanyId.value = String(targetId)
    if (searchQuery.value !== '') {
        suppressNextFilterWatch = true
        searchQuery.value = ''
    }

    const ok = await fetchDivisions('', 1, targetId)
    if (refreshGen !== postCopyRefreshGen) return ok
    postCopyRefreshing.value = false
    if (!ok) {
        postCopyRefreshError.value = listError.value || 'Gagal memuat daftar divisi perusahaan tujuan.'
    }
    return ok
}

const handleRefreshTargetBeforeRetry = async (payload) => {
    const rawTargetId = typeof payload === 'object' && payload !== null ? payload.targetCompanyId : payload
    const snapshotSubmitId = typeof payload === 'object' && payload !== null
        ? payload.submitId
        : (divisionCopy.lastSubmitSnapshot.value?.submitId ?? null)
    const targetId = normalizePositiveIntId(rawTargetId)
    if (!targetId) return

    const reqGen = ++unknownOutcomeRefreshGen
    unknownOutcomeRefreshing.value = true
    unknownOutcomeRefreshStatus.value = 'idle'
    unknownOutcomeRefreshMessage.value = ''
    unknownOutcomeRefreshSnapshotId.value = snapshotSubmitId

    const ok = await refreshTableForTargetCompany(targetId)
    if (
        reqGen !== unknownOutcomeRefreshGen
        || !divisionCopy.isOpen.value
        || !divisionCopy.submitUnknownOutcome.value
        || (divisionCopy.lastSubmitSnapshot.value?.submitId ?? null) !== snapshotSubmitId
    ) {
        return
    }
    unknownOutcomeRefreshing.value = false
    unknownOutcomeRefreshSnapshotId.value = snapshotSubmitId
    if (ok) {
        unknownOutcomeRefreshStatus.value = 'success'
        unknownOutcomeRefreshMessage.value = 'Daftar divisi perusahaan tujuan berhasil dimuat ulang. Periksa tabel sebelum mencoba kirim ulang.'
    } else {
        unknownOutcomeRefreshStatus.value = 'error'
        unknownOutcomeRefreshMessage.value = listError.value || 'Gagal memuat ulang daftar divisi perusahaan tujuan.'
    }
}

const handleOpenCopyDialog = async () => {
    if (!divisionCopy.canCopy.value) return
    postCopyRefreshGen += 1
    postCopyRefreshing.value = false
    postCopyRefreshError.value = ''
    resetUnknownOutcomeRefreshState()
    await divisionCopy.open({
        initialSourceCompanyId: normalizePositiveIntId(filterCompanyId.value),
    })
}

const handleCopied = async ({ snapshot }) => {
    if (snapshot?.targetCompanyId) {
        await refreshTableForTargetCompany(snapshot.targetCompanyId)
    }
}

const handleRetryTableRefresh = async () => {
    if (lastCopiedTargetCompanyId.value) {
        await refreshTableForTargetCompany(lastCopiedTargetCompanyId.value)
    }
}

const showModal = ref(false)
const isEditing = ref(false)
const editId = ref(null)

const form = ref({
    company_id: '',
    code: '',
    name: '',
    is_active: true,
})

const openModal = (division = null) => {
    if (division && division.id) {
        isEditing.value = true
        editId.value = division.id
        form.value = {
            company_id: division.company_id,
            code: division.code,
            name: division.name,
            is_active: division.is_active === undefined ? true : Boolean(division.is_active),
        }
    } else {
        isEditing.value = false
        editId.value = null
        form.value = {
            company_id: normalizePositiveIntId(filterCompanyId.value) || '',
            code: '',
            name: '',
            is_active: true,
        }
    }
    showModal.value = true
}

const closeModal = () => {
    showModal.value = false
}

const saveDivision = async () => {
    try {
        showLoading('Menyimpan Data...', 'Mohon tunggu sebentar.')

        if (isEditing.value) {
            await updateDivision(editId.value, form.value)
        } else {
            await createDivision(form.value)
        }

        closeModal()
        showSuccess('Berhasil!', `Data divisi berhasil ${isEditing.value ? 'diperbarui' : 'disimpan'}.`)

        await fetchDivisions(searchQuery.value, pagination.value.current_page, filterCompanyId.value)
    } catch (error) {
        showError('Gagal Menyimpan!', 'Terjadi kesalahan pada sistem.', error)
    }
}

const deleteDiv = async (id) => {
    const isConfirmed = await showConfirm(
        'Hapus Divisi?',
        'Data ini akan dihapus secara permanen dan tidak dapat dikembalikan.'
    )

    if (isConfirmed) {
        try {
            showLoading('Menghapus Data...', 'Mohon tunggu sebentar.')

            await deleteDivision(id)
            showSuccess('Terhapus!', 'Data divisi berhasil dihapus.')

            await fetchDivisions(searchQuery.value, pagination.value.current_page, filterCompanyId.value)
        } catch (error) {
            showError('Gagal Menghapus!', 'Terjadi kesalahan saat menghapus data.', error)
        }
    }
}

onBeforeUnmount(() => {
    if (searchTimeout) clearTimeout(searchTimeout)
    if (divisionsAbortController) divisionsAbortController.abort()
    if (filterCompaniesAbortController) filterCompaniesAbortController.abort()
})
</script>

<template>
    <div class="flex flex-col gap-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
        <PageHeader title="Divisions">
            <template #icon>
                <Layers class="w-7 h-7" />
            </template>
        </PageHeader>

        <div class="bg-white rounded-2xl shadow-sm border border-gray-100 flex flex-col overflow-hidden">
            <div class="p-4 border-b border-gray-100 flex flex-col lg:flex-row gap-3 justify-between items-stretch lg:items-center bg-gray-50/30">
                <div class="flex flex-col sm:flex-row gap-3 w-full lg:w-auto lg:flex-1">
                    <div class="w-full sm:max-w-xs">
                        <SearchInput v-model="searchQuery" placeholder="Search divisions..." />
                    </div>
                    <div class="w-full sm:w-64">
                        <label for="division-company-filter" class="sr-only">Filter Perusahaan</label>
                        <select
                            id="division-company-filter"
                            data-testid="division-company-filter"
                            :value="filterCompanyId"
                            aria-label="Filter Perusahaan"
                            class="w-full min-h-11 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                            @change="handleCompanyFilterChange"
                        >
                            <option value="">Semua Perusahaan</option>
                            <option
                                v-for="opt in filterCompanyOptions"
                                :key="opt.value"
                                :value="String(opt.value)"
                            >
                                {{ opt.label }}
                            </option>
                        </select>
                    </div>
                </div>

                <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full lg:w-auto">
                    <BaseButton
                        v-if="divisionCopy.canCopy.value"
                        type="button"
                        variant="secondary"
                        data-testid="division-copy-open-btn"
                        class="w-full sm:w-auto"
                        @click="handleOpenCopyDialog"
                    >
                        <Copy class="w-4 h-4" />
                        Salin Divisi
                    </BaseButton>
                    <BaseButton type="button" @click="openModal()" class="w-full sm:w-auto">
                        <Plus class="w-4 h-4" />
                        Add Division
                    </BaseButton>
                </div>
            </div>

            <!-- Error state -->
            <div
                v-if="listError && !listLoading"
                role="alert"
                data-testid="division-list-error"
                class="m-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
            >
                <div class="flex items-center gap-2">
                    <AlertCircle class="h-4 w-4 shrink-0 text-rose-600" />
                    <span>{{ listError }}</span>
                </div>
                <button
                    type="button"
                    data-testid="division-list-retry-btn"
                    class="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                    @click="fetchDivisions(requestedContext.search, requestedContext.page, requestedContext.companyId)"
                >
                    <RefreshCw class="h-3.5 w-3.5" />
                    Coba lagi
                </button>
            </div>

            <!-- Loading state -->
            <div
                v-if="listLoading"
                role="status"
                aria-live="polite"
                class="flex items-center justify-center gap-2 py-12 text-sm text-gray-500"
            >
                <Loader2 class="h-5 w-5 animate-spin text-[#014BAA]" />
                <span>Memuat data divisi...</span>
            </div>

            <!-- Empty state -->
            <div
                v-else-if="!listError && divisions.length === 0"
                data-testid="division-list-empty"
                class="py-12 px-6 text-center text-sm text-gray-500"
            >
                <p v-if="searchQuery.trim() || filterCompanyId">
                    Tidak ada divisi yang cocok dengan filter atau pencarian saat ini.
                </p>
                <p v-else>
                    Belum ada data divisi.
                </p>
            </div>

            <BaseTable v-else-if="!listError && divisions.length > 0" :columns="tableColumns">
                <tr
                    v-for="division in divisions"
                    :key="division.id"
                    :data-testid="`division-row-${division.id}`"
                    class="hover:bg-gray-50/80 transition-colors group"
                >
                    <td class="px-6 py-5 whitespace-nowrap">
                        <div class="flex items-center gap-4">
                            <div>
                                <div class="text-base font-bold text-gray-900">{{ division.name || '-' }}</div>
                            </div>
                        </div>
                    </td>

                    <td class="px-6 py-5 whitespace-nowrap">
                        <span class="inline-flex items-center px-3 py-1.5 rounded-lg text-sm font-semibold bg-gray-100 text-gray-700 border border-gray-200">
                            {{ division.code || '-' }}
                        </span>
                    </td>

                    <td class="px-6 py-5 whitespace-nowrap">
                        <div class="text-sm font-medium text-gray-700">
                            {{ division.company?.name || '-' }}
                        </div>
                    </td>

                    <td class="px-6 py-5 whitespace-nowrap">
                        <StatusBadge :isActive="Boolean(division.is_active)" />
                    </td>

                    <td class="px-6 py-5 whitespace-nowrap text-right text-sm font-medium">
                        <div class="flex items-center justify-end gap-2 transition-opacity">
                            <button
                                type="button"
                                @click="openModal(division)"
                                class="p-2 text-gray-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-xl transition-colors"
                                title="Edit"
                            >
                                <Edit class="w-4 h-4" />
                            </button>
                            <button
                                type="button"
                                @click="deleteDiv(division.id)"
                                class="p-2 text-gray-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-colors"
                                title="Delete"
                            >
                                <Trash2 class="w-4 h-4" />
                            </button>
                        </div>
                    </td>
                </tr>
            </BaseTable>

            <Pagination
                v-if="!listError && !listLoading && divisions.length > 0"
                :pagination="pagination"
                @change-page="(page) => fetchDivisions(searchQuery, page, filterCompanyId)"
            />
        </div>

        <!-- Copy Divisions Dialog -->
        <DivisionCopyDialog
            :copy-state="divisionCopy"
            :table-refresh-error="postCopyRefreshError"
            :table-refreshing="postCopyRefreshing"
            :unknown-outcome-refreshing="unknownOutcomeRefreshing"
            :unknown-outcome-refresh-status="unknownOutcomeRefreshStatus"
            :unknown-outcome-refresh-message="unknownOutcomeRefreshMessage"
            :unknown-outcome-refresh-snapshot-id="unknownOutcomeRefreshSnapshotId"
            @copied="handleCopied"
            @retry-table-refresh="handleRetryTableRefresh"
            @refresh-target-list="handleRefreshTargetBeforeRetry"
        />

        <!-- Existing Add/Edit Division Modal -->
        <Teleport to="body">
            <div v-if="showModal" class="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-0">
                <div class="fixed inset-0 bg-slate-900/40 transition-opacity" @click="closeModal"></div>

                <div class="relative bg-white rounded-3xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]">
                    <div class="px-6 py-5 border-b border-gray-100 flex items-center justify-between bg-white sticky top-0 z-10">
                        <div class="flex items-center gap-3">
                            <div class="p-2 bg-indigo-50 text-indigo-600 rounded-xl">
                                <Layers class="w-5 h-5" />
                            </div>
                            <h3 class="text-lg font-bold text-gray-900">{{ isEditing ? 'Edit Division' : 'Add New Division' }}</h3>
                        </div>
                        <button type="button" @click="closeModal" class="text-gray-400 hover:text-gray-700 hover:bg-gray-100 p-2 rounded-xl transition-colors">
                            <X class="w-5 h-5" />
                        </button>
                    </div>

                    <div class="px-6 py-6 space-y-5 overflow-y-auto overflow-x-hidden min-h-[400px]">
                        <div>
                            <SearchableSelect
                                v-model="form.company_id"
                                label="Company"
                                :options="companyOptions"
                                placeholder="Select a company"
                                :loading="isLoadingCompanies"
                                @search="fetchCompaniesList"
                                required
                            />
                        </div>

                        <div class="grid grid-cols-2 gap-5">
                            <div class="col-span-2 sm:col-span-1">
                                <BaseInput
                                    v-model="form.code"
                                    label="Division Code"
                                    placeholder="e.g. DIV-001"
                                    required
                                />
                            </div>
                            <div class="col-span-2 sm:col-span-1">
                                <label class="block text-sm font-bold text-gray-700 mb-1.5">Status</label>
                                <ToggleSwitch v-model="form.is_active" />
                            </div>
                        </div>

                        <div>
                            <BaseInput
                                v-model="form.name"
                                label="Division Name"
                                placeholder="Enter division name"
                                required
                            />
                        </div>
                    </div>

                    <div class="px-6 py-5 border-t border-gray-100 bg-gray-50/50 flex items-center justify-end gap-3 rounded-b-3xl">
                        <BaseButton type="button" variant="secondary" @click="closeModal">
                            Cancel
                        </BaseButton>
                        <BaseButton type="button" @click="saveDivision">
                            <Check class="w-4 h-4" />
                            {{ isEditing ? 'Update Division' : 'Save Division' }}
                        </BaseButton>
                    </div>
                </div>
            </div>
        </Teleport>
    </div>
</template>
