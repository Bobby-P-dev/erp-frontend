<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import { useRoute, useRouter, RouterLink } from 'vue-router'
import { Warehouse, Plus, ArrowLeftRight, AlertCircle, Lock, Building2 } from '@lucide/vue'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import StockBalanceTab from '../../components/inventory/stock/StockBalanceTab.vue'
import StockHistoryTab from '../../components/inventory/stock/StockHistoryTab.vue'
import StockOpeningBalanceTab from '../../components/inventory/stock/StockOpeningBalanceTab.vue'
import InterWarehouseTransferTab from '../../components/inventory/stock/InterWarehouseTransferTab.vue'
import { useAuthStore } from '../../stores/auth.js'
import { searchCompanies } from '../../services/companyServices.js'
import { listWarehouses } from '../../services/warehouseMasterServices.js'
import {
    STOCK_PERMISSIONS,
    canAccessStockWorkspace,
    canEnterStockWorkspaceRoute,
    hasStockPermission,
    extractApiError,
} from '../../services/stockInventoryServices.js'
import { canReadInterWarehouseTransfers } from '../../services/interWarehouseTransferServices.js'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const canViewStockLedger = computed(() => canAccessStockWorkspace(authStore))
const canViewInterWarehouse = computed(() => canReadInterWarehouseTransfers(authStore))
const canAccess = computed(() => canEnterStockWorkspaceRoute(authStore))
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

const canManageOpeningBalance = computed(() => canViewStockLedger.value && hasStockPermission(authStore, STOCK_PERMISSIONS.openingBalanceManage))
const canReadOpeningBalance = computed(() => canViewStockLedger.value && hasStockPermission(authStore, STOCK_PERMISSIONS.openingBalanceRead))
const canPostTransfer = computed(() => canViewStockLedger.value && hasStockPermission(authStore, STOCK_PERMISSIONS.transferPost))

const tabs = computed(() => {
    const items = []
    if (canViewStockLedger.value) {
        items.push({ id: 'balances', label: 'Saldo Stok' })
        items.push({ id: 'history', label: 'Riwayat Mutasi' })
    }
    if (canReadOpeningBalance.value || canManageOpeningBalance.value) {
        items.push({ id: 'opening-balances', label: 'Saldo Awal' })
    }
    if (canViewInterWarehouse.value) {
        items.push({ id: 'inter-warehouse-transfers', label: 'Transfer Antargudang' })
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
    const raw = String(route.query.tab || '')
    const fallback = validTabIds.value[0] || 'balances'
    activeTab.value = validTabIds.value.includes(raw) ? raw : fallback
}

function selectTab(tabId) {
    if (!validTabIds.value.includes(tabId)) return
    activeTab.value = tabId
    const query = { ...route.query, tab: tabId }
    router.replace({ name: 'user.inventory.stock', query })
}

function handleOpenLedgerPosting({ sourceType, postingId }) {
    if (!canViewStockLedger.value || !postingId) return
    activeTab.value = 'history'
    router.replace({
        name: 'user.inventory.stock',
        query: {
            ...route.query,
            tab: 'history',
            source_type: sourceType || undefined,
            posting_id: String(postingId),
        },
    })
}

async function loadWarehouses() {
    const req = ++warehouseRequest
    warehouses.value = []
    headerError.value = ''
    if (!companyId.value || !canViewStockLedger.value) return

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

watch(() => [route.query.tab, validTabIds.value.join(',')], () => {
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
    <div class="inv-list flex min-w-0 flex-col gap-6">
        <BaseBreadcrumb />

        <div v-if="!canAccess" class="bg-rose-50 border border-rose-200 rounded-2xl p-8 text-center space-y-2">
            <Lock class="w-8 h-8 text-rose-600 mx-auto" />
            <h1 class="text-base font-semibold text-rose-900">Akses Workspace Stok Ditolak</h1>
            <p class="text-sm text-rose-700">
                Halaman ini hanya tersedia untuk pegawai internal dengan izin baca/kelola master gudang atau izin transfer antargudang.
            </p>
        </div>

        <template v-else>
            <!-- Page Header -->
            <div class="flex flex-col justify-between gap-4 py-1 lg:flex-row lg:items-center">
                <div class="flex items-start gap-4">
                    <div class="p-3 bg-blue-50 text-[#014BAA] rounded-xl shrink-0">
                        <Warehouse class="w-6 h-6" />
                    </div>
                    <div>
                        <h1 class="text-2xl font-semibold text-slate-900 tracking-tight">
                            Stok Gudang
                        </h1>
                        <p class="text-sm text-slate-500 mt-1">
                            Pantau saldo fisik, riwayat ledger mutasi, saldo awal hitung fisik, transfer internal antar lokasi, dan transfer antargudang.
                        </p>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2.5 self-start lg:self-auto">
                    <RouterLink
                        v-if="canManageOpeningBalance && companyId"
                        :to="{ name: 'user.inventory.stock.opening-balances.create', query: { company_id: companyId } }"
                        class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white text-slate-700 hover:bg-slate-50 border border-slate-200 text-sm font-medium transition-colors"
                    >
                        <Plus class="w-4 h-4 text-[#014BAA]" />
                        <span>Buat Saldo Awal</span>
                    </RouterLink>

                    <RouterLink
                        v-if="canPostTransfer && companyId"
                        :to="{ name: 'user.inventory.stock.transfers.create', query: { company_id: companyId } }"
                        class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#014BAA] hover:bg-[#013C89] text-white text-sm font-medium transition-colors"
                    >
                        <ArrowLeftRight class="w-4 h-4" />
                        <span>Transfer Stok</span>
                    </RouterLink>
                </div>
            </div>

            <div v-if="headerError" class="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 flex items-center gap-2.5">
                <AlertCircle class="w-4 h-4 shrink-0 text-rose-600" />
                <span>{{ headerError }}</span>
            </div>

            <div v-if="!companyId" class="bg-amber-50 border border-amber-200 rounded-2xl p-6 text-center text-sm text-amber-900">
                Data perusahaan pada profil karyawan belum tersedia. Hubungi administrator untuk penugasan perusahaan.
            </div>

            <!-- Unified Workspace Card -->
            <div v-else class="min-w-0 bg-white rounded-2xl border border-slate-200/80 flex flex-col overflow-hidden">
                <!-- Tabs & Company Context Bar -->
                <div class="border-b border-slate-100 px-5 pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <nav class="flex items-center gap-6 overflow-x-auto" role="tablist" aria-label="Tab Workspace Stok">
                        <button
                            v-for="tab in tabs"
                            :key="tab.id"
                            type="button"
                            role="tab"
                            :aria-selected="activeTab === tab.id"
                            @click="selectTab(tab.id)"
                            class="whitespace-nowrap border-b-2 py-3 text-sm transition-colors cursor-pointer"
                            :class="activeTab === tab.id
                                ? 'border-[#014BAA] font-medium text-[#014BAA]'
                                : 'border-transparent text-slate-500 hover:text-slate-800'"
                        >
                            {{ tab.label }}
                        </button>
                    </nav>

                    <div class="flex items-center gap-2 pb-2.5 sm:pb-0 shrink-0">
                        <Building2 class="w-4 h-4 text-slate-400 shrink-0" />
                        <template v-if="isSuperAdmin && companies.length > 0">
                            <label for="stock-company-select" class="sr-only">Pilih Perusahaan</label>
                            <select
                                id="stock-company-select"
                                v-model="companyId"
                                @change="handleCompanyChange"
                                class="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 focus:border-[#014BAA] focus:outline-none focus:ring-2 focus:ring-[#014BAA]/10"
                            >
                                <option v-for="c in companies" :key="c.id" :value="Number(c.id)">
                                    {{ c.code }} — {{ c.name }}
                                </option>
                            </select>
                        </template>
                        <span v-else class="text-sm font-medium text-slate-700">
                            {{ selectedCompanyName }}
                        </span>
                    </div>
                </div>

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

                <InterWarehouseTransferTab
                    v-else-if="activeTab === 'inter-warehouse-transfers'"
                    :company-id="companyId"
                    :warehouses="warehouses"
                    :can-view-ledger="canViewStockLedger"
                    :refresh-key="refreshKey"
                    @mutated="refreshKey++"
                    @open-ledger-posting="handleOpenLedgerPosting"
                />
            </div>
        </template>
    </div>
</template>

<style scoped>
.inv-list :is(a, button, select, input):focus-visible {
    outline: 2px solid #014baa;
    outline-offset: 2px;
}
</style>
