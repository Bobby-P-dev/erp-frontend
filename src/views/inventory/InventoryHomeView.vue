<script setup>
import { computed, ref, onMounted } from 'vue'
import { RouterLink } from 'vue-router'
import { useAuthStore } from '../../stores/auth.js'
import { getGoodsReceipts } from '../../services/inventoryServices.js'
import {
    listGoodsReceiptCustomsQueue,
    listGoodsReceiptQcQueue,
    canReadCustomsQueue,
    canReadQcQueue,
} from '../../services/poGoodsReceiptServices.js'
import {
    canAccessStockWorkspace,
    canEnterStockWorkspaceRoute,
    listStockBalances,
} from '../../services/stockInventoryServices.js'
import {
    canViewManufacturingBoms,
    canViewManufacturingWorkOrders,
    listManufacturingBoms,
    listManufacturingWorkOrders,
} from '../../services/manufacturingServices.js'
import BaseBreadcrumb from '../../components/ui/BaseBreadcrumb.vue'
import {
    Boxes,
    PackageCheck,
    ClipboardCheck,
    FileCheck2,
    Warehouse,
    ArrowUpRight,
    Lock,
    BookOpen,
    ChevronDown,
    PackagePlus,
    Layers,
    ClipboardList,
} from '@lucide/vue'

const authStore = useAuthStore()

const companyId = computed(() => {
    const raw = authStore.user?.employee?.company_id ?? authStore.user?.company_id ?? null
    const parsed = Number(raw)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null
})

const menuGroups = computed(() => {
    const stockWorkspace = canEnterStockWorkspaceRoute(authStore)
    const canQc = canReadQcQueue(authStore)
    const canExim = canReadCustomsQueue(authStore)
    const canBoms = canViewManufacturingBoms(authStore)
    const canWorkOrders = canViewManufacturingWorkOrders(authStore)

    return [
        {
            title: 'Penerimaan & pengendalian mutu',
            description: 'Catat kedatangan barang fisik, lakukan inspeksi kualitas QC, dan tetapkan nomor BC Exim.',
            items: [
                {
                    key: 'goodsReceipts',
                    title: 'Penerimaan Barang',
                    label: 'Goods receipts & BAST',
                    description: 'Catat kedatangan barang fisik, periksa surat jalan, dan kelola serah terima ke pemohon.',
                    to: { name: 'user.inventory.goods-receipts' },
                    icon: PackageCheck,
                    allowed: true,
                    lockedLabel: 'Akses khusus gudang',
                    unit: 'dokumen',
                    highlightUnit: 'belum diambil',
                    tone: 'blue',
                },
                {
                    key: 'qcQueue',
                    title: 'Antrean Inspeksi QC',
                    label: 'Quality control',
                    description: 'Pantau barang menunggu QC, catat hasil inspeksi lulus atau karantina, dan pantau kesiapan putaway.',
                    to: { name: 'user.inventory.qc.queue' },
                    icon: ClipboardCheck,
                    allowed: canQc,
                    lockedLabel: 'Akses khusus tim QC',
                    unit: 'antrean QC',
                    highlightUnit: 'antrean QC',
                    tone: 'violet',
                },
                {
                    key: 'customsQueue',
                    title: 'Antrean BC Exim',
                    label: 'Kepabeanan & Exim',
                    description: 'Tetapkan dan koreksi nomor dokumen BC Exim per rincian material atau lot hasil penerimaan PO.',
                    to: { name: 'user.inventory.exim.customs-queue' },
                    icon: FileCheck2,
                    allowed: canExim,
                    lockedLabel: 'Akses khusus Exim / Gudang',
                    unit: 'menunggu BC',
                    highlightUnit: 'menunggu BC',
                    tone: 'amber',
                },
            ],
        },
        {
            title: 'Stok & persediaan gudang',
            description: 'Kelola saldo fisik, riwayat ledger mutasi, saldo awal, dan transfer internal antar lokasi.',
            items: [
                {
                    key: 'stock',
                    title: 'Stok Gudang',
                    label: 'Saldo, ledger, saldo awal & transfer',
                    description: 'Pantau saldo fisik per gudang dan lokasi, telusuri riwayat ledger, buat saldo awal, serta lakukan transfer stok internal.',
                    to: { name: 'user.inventory.stock' },
                    icon: Warehouse,
                    allowed: stockWorkspace,
                    lockedLabel: 'Akses khusus gudang',
                    unit: 'baris saldo',
                    tone: 'teal',
                },
            ],
        },
        {
            title: 'Perencanaan produksi (Manufaktur)',
            description: 'Susun resep Bill of Materials (BOM) berversi dan kelola rencana Work Order per gudang produksi.',
            items: [
                {
                    key: 'boms',
                    title: 'Bill of Materials (BOM)',
                    label: 'Resep produksi & revisi',
                    description: 'Buat draft komposisi bahan satu tingkat, kelola revisi aktif, dan telusuri histori resep produk.',
                    to: { name: 'user.inventory.boms' },
                    icon: Layers,
                    allowed: canBoms,
                    lockedLabel: 'Akses khusus BOM',
                    unit: 'revisi BOM',
                    tone: 'blue',
                },
                {
                    key: 'workOrders',
                    title: 'Work Order',
                    label: 'Rencana produksi & kecukupan bahan',
                    description: 'Buat rencana produksi dari revisi BOM aktif, tinjau kebutuhan serta kecukupan stok terkini, lalu rilis atau batalkan draft.',
                    to: { name: 'user.inventory.work-orders' },
                    icon: ClipboardList,
                    allowed: canWorkOrders,
                    lockedLabel: 'Akses khusus Work Order',
                    unit: 'work order',
                    tone: 'teal',
                },
            ],
        },
    ]
})

const guideSteps = [
    {
        title: 'Terima barang masuk',
        description: 'Catat kedatangan barang fisik dari PO maupun pembelian langsung di area Penerimaan.',
    },
    {
        title: 'Verifikasi QC & BC Exim',
        description: 'Tim QC memeriksa kualitas material dan tim Exim menetapkan nomor dokumen BC bila diperlukan.',
    },
    {
        title: 'Putaway & serah terima',
        description: 'Pindahkan barang lulus ke lokasi penyimpanan stok atau serahkan langsung ke pemohon via BAST.',
    },
    {
        title: 'Kelola saldo & mutasi',
        description: 'Pantau saldo per lokasi, lakukan transfer internal, dan audit riwayat ledger gudang.',
    },
]

const counts = ref({
    goodsReceipts: null,
    goodsReceiptsPending: null,
    qcQueue: null,
    customsQueue: null,
    stock: null,
    boms: null,
    workOrders: null,
})

const getCardBadge = (item) => {
    if (item.key === 'goodsReceipts') {
        if (counts.value.goodsReceiptsPending !== null && counts.value.goodsReceiptsPending > 0) {
            return {
                text: `${counts.value.goodsReceiptsPending} ${item.highlightUnit}`,
                highlight: true,
            }
        }
        if (counts.value.goodsReceipts !== null) {
            return {
                text: `${counts.value.goodsReceipts} ${item.unit}`,
                highlight: false,
            }
        }
        return null
    }

    const val = counts.value[item.key]
    if (val === null || val === undefined) return null

    const shouldHighlight = (item.key === 'qcQueue' || item.key === 'customsQueue') && val > 0
    return {
        text: `${val} ${shouldHighlight ? item.highlightUnit : item.unit}`,
        highlight: shouldHighlight,
    }
}

const fetchSummaryCounts = async () => {
    const cid = companyId.value
    const tasks = []

    tasks.push(
        getGoodsReceipts('', 1, { per_page: 1 })
            .then((res) => {
                counts.value.goodsReceipts = res?.meta?.total ?? res?.counts?.total ?? null
                counts.value.goodsReceiptsPending = res?.counts?.pending_pickup ?? null
            })
            .catch(() => {})
    )

    if (cid && canReadQcQueue(authStore)) {
        tasks.push(
            listGoodsReceiptQcQueue(cid, { per_page: 1 })
                .then((res) => {
                    counts.value.qcQueue = res?.meta?.total ?? (Array.isArray(res?.data) ? res.data.length : null)
                })
                .catch(() => {})
        )
    }

    if (cid && canReadCustomsQueue(authStore)) {
        tasks.push(
            listGoodsReceiptCustomsQueue(cid, { status: 'pending', per_page: 1 })
                .then((res) => {
                    counts.value.customsQueue = res?.meta?.total ?? (Array.isArray(res?.data) ? res.data.length : null)
                })
                .catch(() => {})
        )
    }

    if (cid && canAccessStockWorkspace(authStore)) {
        tasks.push(
            listStockBalances(cid, { per_page: 1 })
                .then((res) => {
                    counts.value.stock = res?.meta?.total ?? (Array.isArray(res?.data) ? res.data.length : null)
                })
                .catch(() => {})
        )
    }

    if (cid && canViewManufacturingBoms(authStore)) {
        tasks.push(
            listManufacturingBoms(cid, { per_page: 1 })
                .then((res) => {
                    counts.value.boms = res?.meta?.total ?? (Array.isArray(res?.data) ? res.data.length : null)
                })
                .catch(() => {})
        )
    }

    if (cid && canViewManufacturingWorkOrders(authStore)) {
        tasks.push(
            listManufacturingWorkOrders(cid, { per_page: 1 })
                .then((res) => {
                    counts.value.workOrders = res?.meta?.total ?? (Array.isArray(res?.data) ? res.data.length : null)
                })
                .catch(() => {})
        )
    }

    await Promise.allSettled(tasks)
}

onMounted(() => {
    fetchSummaryCounts()
})
</script>

<template>
    <section class="inventory-home space-y-8 pb-4">
        <BaseBreadcrumb :items="[{ label: 'Gudang & Persediaan (Inventory)' }]" />

        <div class="inventory-welcome flex flex-col justify-between gap-6 rounded-2xl px-6 py-7 sm:px-8 sm:py-8 lg:flex-row lg:items-center">
            <div>
                <p class="mb-3 inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-blue-800">
                    <Boxes class="size-4" aria-hidden="true" /> Inventory
                </p>
                <h1 class="text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">Gudang & Persediaan</h1>
                <p class="mt-2 max-w-xl text-sm leading-relaxed text-slate-600">
                    Dari penerimaan barang masuk, inspeksi QC dan penetapan BC Exim, hingga pengelolaan saldo stok gudang. Pilih pekerjaan yang ingin Anda lanjutkan.
                </p>
            </div>
            <RouterLink
                :to="{ name: 'user.inventory.goods-receipts' }"
                class="primary-cta inline-flex shrink-0 items-center justify-center gap-2 self-start rounded-xl bg-[#014BAA] px-5 py-3 text-sm font-medium text-white hover:bg-[#013C89] lg:self-center"
            >
                <PackagePlus class="size-4" aria-hidden="true" /> Buka Penerimaan Barang
            </RouterLink>
        </div>

        <section v-for="group in menuGroups" :key="group.title" class="space-y-4" :aria-label="group.title">
            <div>
                <h2 class="text-lg font-semibold tracking-tight text-slate-900">{{ group.title }}</h2>
                <p class="mt-1 text-sm text-slate-500">{{ group.description }}</p>
            </div>
            <div class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                <component
                    v-for="item in group.items"
                    :is="item.allowed ? RouterLink : 'div'"
                    :key="item.key"
                    :to="item.allowed ? item.to : undefined"
                    :aria-disabled="!item.allowed ? true : undefined"
                    :data-menu="item.key"
                    :data-tone="item.tone"
                    class="inventory-card group flex flex-col rounded-2xl border border-slate-200/80 bg-white p-5 sm:p-6"
                >
                    <div class="flex items-center justify-between gap-3">
                        <span class="card-icon flex size-11 shrink-0 items-center justify-center rounded-xl">
                            <component :is="item.icon" class="size-5" aria-hidden="true" />
                        </span>
                        <Lock v-if="!item.allowed" class="size-4 text-slate-400" aria-hidden="true" />
                        <span
                            v-else-if="getCardBadge(item)"
                            class="text-xs font-medium text-slate-500"
                            :class="{ 'pending-count rounded-full bg-amber-50 px-2.5 py-1 text-amber-900': getCardBadge(item).highlight }"
                        >
                            {{ getCardBadge(item).text }}
                        </span>
                        <span v-else class="text-xs text-slate-400">Jumlah belum tersedia</span>
                    </div>
                    <div class="mt-5 flex-1">
                        <p class="mb-1 text-xs text-slate-500">{{ item.label }}</p>
                        <h3 class="text-base font-semibold tracking-tight text-slate-900">{{ item.title }}</h3>
                        <p class="mt-2 text-sm leading-relaxed text-slate-500">{{ item.description }}</p>
                    </div>
                    <div class="mt-5 flex items-center justify-between gap-3 text-sm">
                        <span :class="item.allowed ? 'font-medium text-slate-700' : 'text-slate-500'">
                            {{ item.allowed ? 'Buka ' + item.title : item.lockedLabel }}
                        </span>
                        <ArrowUpRight v-if="item.allowed" class="card-arrow size-4 shrink-0 text-slate-400" aria-hidden="true" />
                    </div>
                </component>
            </div>
        </section>

        <details class="inventory-guide rounded-xl border border-slate-200/80 bg-white">
            <summary class="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-5 py-4 text-sm text-slate-600">
                <span class="inline-flex items-center gap-2.5">
                    <BookOpen class="size-4 text-slate-500" aria-hidden="true" />
                    Panduan singkat alur gudang &amp; persediaan
                </span>
                <ChevronDown class="guide-chevron size-4 shrink-0 text-slate-400" aria-hidden="true" />
            </summary>
            <div class="border-t border-slate-100 px-5 py-5">
                <p class="mb-5 text-sm text-slate-500">Gambaran umum untuk membantu Anda memilih menu. Tahapan mengikuti jenis penerimaan dan kebijakan perusahaan.</p>
                <ol class="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-4">
                    <li v-for="(step, index) in guideSteps" :key="step.title" class="flex gap-3">
                        <span class="mt-0.5 text-xs font-medium tabular-nums text-blue-700">0{{ index + 1 }}</span>
                        <div>
                            <h3 class="text-sm font-medium text-slate-800">{{ step.title }}</h3>
                            <p class="mt-1 text-sm leading-relaxed text-slate-500">{{ step.description }}</p>
                        </div>
                    </li>
                </ol>
            </div>
        </details>
    </section>
</template>

<style scoped>
.inventory-welcome {
    border: 1px solid #e0e9f5;
    background: linear-gradient(115deg, #edf4ff, #f5f8ff 65%, #f0f6f7);
}
.inventory-card {
    --card-accent: #014baa;
    --card-soft: #edf4ff;
    transition: border-color 160ms, box-shadow 160ms, transform 160ms;
}
.inventory-card[data-tone='teal'] { --card-accent: #08756e; --card-soft: #eaf7f4; }
.inventory-card[data-tone='violet'] { --card-accent: #6953a6; --card-soft: #f3effb; }
.inventory-card[data-tone='amber'] { --card-accent: #946016; --card-soft: #fff6e8; }
.card-icon { color: var(--card-accent); background: var(--card-soft); }
.card-arrow { transition: color 160ms, transform 160ms; }
.inventory-card:not([aria-disabled='true']):hover {
    border-color: var(--card-accent);
    box-shadow: 0 8px 24px rgb(15 23 42 / 5%);
    transform: translateY(-2px);
}
.inventory-card:not([aria-disabled='true']):hover .card-arrow { color: var(--card-accent); transform: translate(2px, -2px); }
.inventory-card[aria-disabled='true'] { background: #f8fafc; }
.inventory-card[aria-disabled='true'] .card-icon { color: #64748b; background: #eef2f6; }
.inventory-card:focus-visible, .primary-cta:focus-visible, summary:focus-visible { outline: 2px solid #014baa; outline-offset: 4px; }
summary::-webkit-details-marker { display: none; }
.inventory-guide[open] .guide-chevron { transform: rotate(180deg); }
@media (prefers-reduced-motion: reduce) {
    .inventory-card, .card-arrow { transition: none; }
    .inventory-card:not([aria-disabled='true']):hover, .inventory-card:not([aria-disabled='true']):hover .card-arrow { transform: none; }
}
</style>
