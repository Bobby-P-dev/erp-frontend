<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import BaseButton from '../ui/BaseButton.vue'
import BaseTable from '../ui/BaseTable.vue'
import Pagination from '../ui/Pagination.vue'
import SearchableSelect from '../ui/SearchableSelect.vue'
import SearchInput from '../ui/SearchInput.vue'
import StatusBadge from '../ui/StatusBadge.vue'
import { useDataTable } from '../../composables/useDataTable.js'
import { useFormatter } from '../../composables/useFormatter.js'
import { useAuthStore } from '../../stores/auth.js'
import { searchCompanies } from '../../services/companyServices.js'
import {
    canCreatePoGoodsReceipt,
    canReadPoGoodsReceipt,
    canReadPoReceiptSummary,
    listPendingPoReceiptShipments,
    listPoGoodsReceipts,
} from '../../services/poGoodsReceiptServices.js'
import { parsePositiveIntString } from '../../utils/poGoodsReceiptNavigation.js'
import { formatDestinationLabel } from '../../utils/purchaseOrderDestination.js'

const props = defineProps({ history: Boolean })
const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const { formatDate } = useFormatter()

const employee = computed(() => auth.user?.employee ?? auth.profile)
const ownCompanyId = computed(() => parsePositiveIntString(employee.value?.company_id ?? employee.value?.company?.id))
const isSuperAdmin = computed(() => (auth.user?.roles || []).some((role) => (role?.name ?? role) === 'Super Admin'))
const companyId = computed(() => (isSuperAdmin.value && parsePositiveIntString(route.query.company_id)) || ownCompanyId.value)
const canCreate = computed(() => canCreatePoGoodsReceipt(auth))
const canReadView = computed(() => props.history ? canReadPoGoodsReceipt(auth) : canReadPoReceiptSummary(auth))

const companies = ref([])
const selectedCompany = ref(null)
const companyLoading = ref(false)
const companyError = ref('')
let companyController

function companyOption(company) {
    return {
        value: String(company.id),
        label: [company.code, company.name].filter(Boolean).join(' · '),
    }
}

const companyOptions = computed(() => {
    const options = new Map(companies.value.map((company) => [String(company.id), companyOption(company)]))
    if (selectedCompany.value?.value === companyId.value) {
        options.set(companyId.value, selectedCompany.value)
    }
    return [...options.values()]
})

async function lookupCompanies(search) {
    companyController?.abort()
    const controller = new AbortController()
    companyController = controller
    companyLoading.value = true
    companyError.value = ''
    try {
        const response = await searchCompanies(search, { signal: controller.signal })
        if (!controller.signal.aborted) companies.value = response.data ?? response
    } catch {
        if (!controller.signal.aborted) {
            companies.value = []
            companyError.value = 'Gagal mencari perusahaan. Buka pemilih untuk mencoba lagi.'
        }
    } finally {
        if (!controller.signal.aborted) companyLoading.value = false
    }
}

function selectCompany(id) {
    if (id === companyId.value) return
    selectedCompany.value = companyOptions.value.find((option) => option.value === id)
    router.replace({ query: { ...route.query, company_id: id } })
}

onBeforeUnmount(() => companyController?.abort())
watch([() => auth.user?.id, isSuperAdmin], () => {
    companyController?.abort()
    companies.value = []
    selectedCompany.value = null
    companyLoading.value = false
    companyError.value = ''
})

const {
    items, isLoading, loadError, searchQuery, pagination, fetchData, retry, handlePageChange,
} = useDataTable(async (search, page, perPage) => {
    const id = companyId.value
    if (!id || !canReadView.value) return { data: [] }
    const userId = auth.user?.id
    const params = { search: search.trim(), page, per_page: perPage }
    const response = await (props.history ? listPoGoodsReceipts(id, params) : listPendingPoReceiptShipments(id, params))
    const company = response?.company
    if (isSuperAdmin.value && userId === auth.user?.id && id === companyId.value && String(company?.id) === id) {
        selectedCompany.value = companyOption(company)
    }
    return response
}, { immediate: false, errorMessage: 'Gagal memuat penerimaan PO.' })

watch([() => auth.user?.id, companyId, () => props.history, canReadView], () => fetchData(1), { immediate: true })

const title = computed(() => props.history ? 'Riwayat Penerimaan PO' : 'Menunggu Penerimaan PO')
const columns = computed(() => [
    { key: 'document', label: props.history ? 'No. GRN' : 'No. Kiriman', minWidth: '160px' },
    { key: 'po', label: 'No. PO', minWidth: '150px' },
    { key: 'delivery', label: 'Surat Jalan', minWidth: '130px' },
    { key: 'date', label: props.history ? 'Tanggal Terima' : 'Perkiraan Tiba', minWidth: '130px' },
    { key: 'destination', label: 'Tujuan Penerimaan', minWidth: '185px' },
    ...(props.history ? [{ key: 'status', label: 'Status', minWidth: '110px' }] : []),
    ...(props.history || canCreate.value ? [{ key: 'actions', label: 'Aksi', align: 'right', minWidth: '150px' }] : []),
])

function receiptTarget(row) {
    return {
        name: props.history ? 'user.inventory.po-goods-receipts.detail' : 'user.inventory.po-goods-receipts.record',
        params: { companyId: companyId.value, [props.history ? 'receiptId' : 'shipmentId']: row.id },
        query: { from: 'inventory-receipts' },
    }
}
</script>

<template>
    <section class="min-w-0 rounded-2xl border border-slate-200 bg-white" :aria-label="title">
        <div class="flex flex-wrap items-end justify-between gap-3 border-b border-slate-100 p-4">
            <div class="w-full sm:max-w-sm">
                <SearchInput
                    v-model="searchQuery"
                    :label="history ? 'Cari riwayat penerimaan PO' : 'Cari kiriman PO'"
                    :placeholder="history ? 'Cari GRN, PO, kiriman, atau surat jalan' : 'Cari PO, kiriman, surat jalan, atau supplier'"
                    compact
                    clearable
                />
            </div>
            <div v-if="isSuperAdmin" class="w-full sm:w-64">
                <SearchableSelect
                    label="Perusahaan"
                    :placeholder="companyId ? (isLoading ? 'Memuat nama perusahaan…' : 'Perusahaan terpilih') : 'Pilih perusahaan'"
                    :model-value="companyId"
                    :options="companyOptions"
                    :loading="companyLoading"
                    :error="companyError"
                    @search="lookupCompanies"
                    @update:model-value="selectCompany"
                />
            </div>
        </div>

        <p v-if="!companyId" class="p-6 text-sm text-slate-500">Pilih perusahaan untuk melihat penerimaan PO.</p>
        <p v-else-if="isLoading" role="status" class="p-6 text-sm text-slate-500">Memuat penerimaan PO…</p>
        <div v-else-if="loadError" role="alert" class="flex flex-wrap items-center gap-3 p-6 text-sm text-rose-700">
            <span>{{ loadError }}</span>
            <BaseButton variant="secondary" size="sm" @click="retry">Coba Lagi</BaseButton>
        </div>
        <p v-else-if="items.length === 0" role="status" class="p-6 text-sm text-slate-500">
            {{ history ? 'Belum ada dokumen penerimaan PO yang cocok.' : 'Tidak ada kiriman PO yang menunggu penerimaan.' }}
        </p>
        <template v-else>
            <BaseTable :columns="columns" :label="title">
                <tr v-for="row in items" :key="row.id">
                    <td>
                        <p class="font-medium text-slate-900">{{ history ? row.grn_number : row.shipment_number }}</p>
                        <p v-if="history" class="mt-0.5 text-xs text-slate-500">{{ row.shipment_number }}</p>
                    </td>
                    <td>
                        <p class="font-medium text-slate-800">{{ row.po_number }}</p>
                        <p v-if="row.supplier_name" class="mt-0.5 text-xs text-slate-500">{{ row.supplier_name }}</p>
                    </td>
                    <td>{{ row.delivery_note_number || '—' }}</td>
                    <td>{{ formatDate(history ? row.receipt_date : row.estimated_arrival_date) }}</td>
                    <td>{{ formatDestinationLabel(row.receiving_destination) }}</td>
                    <td v-if="history">
                        <StatusBadge :status="row.status" size="sm" />
                    </td>
                    <td v-if="history || canCreate" class="text-right">
                        <RouterLink
                            :to="receiptTarget(row)"
                            :aria-label="history ? `Lihat ${row.grn_number}` : `Catat penerimaan ${row.shipment_number}`"
                            class="inline-flex whitespace-nowrap rounded-lg border border-blue-200 px-3 py-1.5 text-sm font-semibold text-[#014BAA] hover:bg-blue-50"
                        >
                            {{ history ? 'Lihat Detail' : 'Catat Penerimaan' }}
                        </RouterLink>
                    </td>
                </tr>
            </BaseTable>
            <Pagination :pagination="pagination" @change-page="handlePageChange" />
        </template>
    </section>
</template>
