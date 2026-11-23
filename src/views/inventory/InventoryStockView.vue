<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import { useRoute, useRouter, RouterLink } from 'vue-router'
import { Warehouse, Plus, ArrowLeftRight, AlertCircle, Lock, Building2 } from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import StockBalanceTab from '../../components/inventory/stock/StockBalanceTab.vue'
import StockHistoryTab from '../../components/inventory/stock/StockHistoryTab.vue'
import StockOpeningBalanceTab from '../../components/inventory/stock/StockOpeningBalanceTab.vue'
import { useAuthStore } from '../../stores/auth.js'
import { searchCompanies } from '../../services/companyServices.js'
import { listWarehouses } from '../../services/warehouseMasterServices.js'
import {
    STOCK_PERMISSIONS,
    canAccessStockWorkspace,
    hasStockPermission,
    extractApiError,
} from '../../services/stockInventoryServices.js'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const canAccess = computed(() => canAccessStockWorkspace(authStore))
const isSuperAdmin = computed(() =>
    authStore.user?.account_type === 'employee'
    && (authStore.user?.roles || []).some((role) => (role?.name ?? role) === 'Super Admin')
)
const ownCompany = computed(() => (authStore.user?.employee ?? authStore.profile)?.company ?? null)
const ownCompanyId = computed(() =>
    ownCompany.value?.id
    ?? (authStore.user?.employee ?? authStore.profile)?.company_id
    ?? ''
)

const canManageOpeningBalance = computed(() => hasStockPermission(authStore, STOCK_PERMISSIONS.openingBalanceManage))
const canReadOpeningBalance = computed(() => hasStockPermission(authStore, STOCK_PERMISSIONS.openingBalanceRead))
const canPostTransfer = computed(() => hasStockPermission(authStore, STOCK_PERMISSIONS.transferPost))

const tabs = computed(() => {
    const items = [
        { id: 'balances', label: 'Saldo Stok' },
        { id: 'history', label: 'Riwayat Mutasi' },
    ]
    if (canReadOpeningBalance.value || canManageOpeningBalance.value) {
        items.push({ id: 'opening-balances', label: 'Saldo Awal' })
    }
    return items
})

const validTabIds = computed(() => tabs.value.map((t) => t.id))
const activeTab = ref('balances')

const companies = ref([])
const companyId = ref('')
const warehouses = ref([])
const warehousesLoading = ref(false)
const headerError = ref('')
const refreshKey = ref(0)

let warehouseRequest = 0

const selectedCompanyName = computed(() => {
    const found = companies.value.find((c) => Number(c.id) === Number(companyId.value))
    return found?.name || ownCompany.value?.name || (companyId.value ? `Perusahaan #${companyId.value}` : '-')
})

function syncTabFromRoute() {
    const raw = String(route.query.tab || 'balances')
    activeTab.value = validTabIds.value.includes(raw) ? raw : 'balances'
}

function selectTab(tabId) {
    if (!validTabIds.value.includes(tabId)) return
    activeTab.value = tabId
    const query = { ...route.query, tab: tabId }
    router.replace({ name: 'user.inventory.stock', query })
}

async function loadWarehouses() {
    const req = ++warehouseRequest
    warehouses.value = []
    headerError.value = ''
    if (!companyId.value) return

    warehousesLoading.value = true
    try {
        const list = await listWarehouses(companyId.value)
        if (req === warehouseRequest) {
            warehouses.value = list || []
        }
    } catch (error) {
        if (req === warehouseRequest) {
            headerError.value = extractApiError(error, 'Gagal memuat daftar gudang perusahaan.').message
        }
    } finally {
        if (req === warehouseRequest) {
            warehousesLoading.value = false
        }
    }
}

async function initCompanies() {
    if (isSuperAdmin.value) {
        try {
            const res = await searchCompanies('')
            companies.value = res?.data || res || []
        } catch {
            companies.value = ownCompany.value ? [ownCompany.value] : []
        }
        const queryCompanyId = Number(route.query.company_id || 0)
        if (queryCompanyId && companies.value.some((c) => Number(c.id) === queryCompanyId)) {
            companyId.value = queryCompanyId
        } else {
            companyId.value = Number(ownCompanyId.value || companies.value[0]?.id || 0) || ''
        }
    } else {
        companyId.value = Number(ownCompanyId.value || 0) || ''
    }
}

function handleCompanyChange() {
    if (isSuperAdmin.value && companyId.value) {
        router.replace({ name: 'user.inventory.stock', query: { ...route.query, company_id: companyId.value } })
    }
}

watch(() => route.query.tab, () => {
    syncTabFromRoute()
})

watch(companyId, () => {
    loadWarehouses()
})

onMounted(async () => {
    syncTabFromRoute()
    if (!canAccess.value) return
    await initCompanies()
})
</script>

<template>
    <div class="space-y-6">
        <BaseBreadcrumb />

        <div v-if="!canAccess" class="bg-rose-50 border border-rose-200 rounded-2xl p-8 text-center space-y-2">
            <Lock class="w-8 h-8 text-rose-600 mx-auto" />
            <h1 class="text-base font-extrabold text-rose-900">Akses Workspace Stok Ditolak</h1>
            <p class="text-sm text-rose-700">
                Halaman ini hanya tersedia untuk pegawai internal dengan izin baca atau kelola master gudang.
            </p>
        </div>

        <template v-else>
            <!-- Header & Actions -->
            <div class="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200/80 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div class="flex items-start gap-3">
                    <span class="inline-flex items-center justify-center p-2.5 rounded-xl bg-blue-50 text-blue-600 border border-blue-100 shrink-0">
                        <Warehouse class="w-5 h-5" />
                    </span>
                    <div>
                        <h1 class="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
                            Stok Gudang
                        </h1>
                        <p class="text-xs sm:text-sm text-slate-500 mt-0.5">
                            Pantau saldo fisik, riwayat ledger mutasi, saldo awal hitung fisik, dan transfer antar lokasi dalam satu gudang.
                        </p>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2.5">
                    <RouterLink
                        v-if="canManageOpeningBalance && companyId"
                        :to="{ name: 'user.inventory.stock.opening-balances.create', query: { company_id: companyId } }"
                        class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white text-slate-800 hover:bg-slate-50 border border-slate-300 text-xs sm:text-sm font-bold shadow-2xs transition-colors"
                    >
                        <Plus class="w-4 h-4 text-blue-600" />
                        <span>Buat Saldo Awal</span>
                    </RouterLink>

                    <RouterLink
                        v-if="canPostTransfer && companyId"
                        :to="{ name: 'user.inventory.stock.transfers.create', query: { company_id: companyId } }"
                        class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-bold shadow-xs transition-colors"
                    >
                        <ArrowLeftRight class="w-4 h-4" />
                        <span>Transfer Stok</span>
                    </RouterLink>
                </div>
            </div>

            <!-- Company Context Bar & Tabs -->
            <div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-4">
                <nav class="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0" aria-label="Tab Workspace Stok">
                    <button
                        v-for="tab in tabs"
                        :key="tab.id"
                        type="button"
                        @click="selectTab(tab.id)"
                        class="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold whitespace-nowrap transition-colors cursor-pointer border"
                        :class="activeTab === tab.id
                            ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'"
                    >
                        {{ tab.label }}
                    </button>
                </nav>

                <div class="flex items-center gap-2.5 shrink-0">
                    <Building2 class="w-4 h-4 text-slate-400 shrink-0" />
                    <template v-if="isSuperAdmin && companies.length > 0">
                        <label for="stock-company-select" class="sr-only">Pilih Perusahaan</label>
                        <select
                            id="stock-company-select"
                            v-model="companyId"
                            @change="handleCompanyChange"
                            class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs sm:text-sm font-semibold text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                        >
                            <option v-for="c in companies" :key="c.id" :value="Number(c.id)">
                                {{ c.code }} — {{ c.name }}
                            </option>
                        </select>
                    </template>
                    <span v-else class="text-xs sm:text-sm font-bold text-slate-800">
                        {{ selectedCompanyName }}
                    </span>
                </div>
            </div>

            <div v-if="headerError" class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 flex items-center gap-2">
                <AlertCircle class="w-4 h-4 shrink-0 text-rose-600" />
                <span>{{ headerError }}</span>
            </div>

            <div v-if="!companyId" class="bg-amber-50 border border-amber-200 rounded-2xl p-6 text-center text-sm text-amber-900">
                Data perusahaan pada profil karyawan belum tersedia. Hubungi administrator untuk penugasan perusahaan.
            </div>

            <template v-else>
                <StockBalanceTab
                    v-if="activeTab === 'balances'"
                    :company-id="companyId"
                    :warehouses="warehouses"
                    :refresh-key="refreshKey"
                />

                <StockHistoryTab
                    v-else-if="activeTab === 'history'"
                    :company-id="companyId"
                    :warehouses="warehouses"
                    :refresh-key="refreshKey"
                    @mutated="refreshKey++"
                />

                <StockOpeningBalanceTab
                    v-else-if="activeTab === 'opening-balances'"
                    :company-id="companyId"
                    :warehouses="warehouses"
                    :refresh-key="refreshKey"
                    @mutated="refreshKey++"
                />
            </template>
        </template>
    </div>
</template>
