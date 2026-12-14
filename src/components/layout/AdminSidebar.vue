<script setup>
import { computed, ref } from 'vue'
import { useRoute, RouterLink } from 'vue-router'
import { 
    LayoutDashboard, 
    Users, 
    Settings,
    ChevronLeft,
    ChevronRight,
    ChevronDown,
    Database,
    Search,
    FileClock,
    Warehouse,
    X
} from '@lucide/vue'
import { useAuthStore } from '../../stores/auth.js'
import { warehouseMasterPermissions } from '../../services/warehouseMasterServices.js'

const props = defineProps({
    mobileDrawer: {
        type: Boolean,
        default: false,
    },
})

const emit = defineEmits(['navigate', 'close'])

const route = useRoute()
const authStore = useAuthStore()
const isCollapsed = ref(false)
const effectiveCollapsed = computed(() => !props.mobileDrawer && isCollapsed.value)
const expandedMenus = ref({})

const toggleMenu = (name) => {
    expandedMenus.value[name] = !expandedMenus.value[name]
}

const handleNavigate = () => {
    if (props.mobileDrawer) {
        emit('navigate')
    }
}

const rawNavigation = [
    { name: 'Dashboard', to: 'admin.dashboard', icon: LayoutDashboard },
    { 
        name: 'Master Data', 
        icon: Database,
        children: [
            {
                name: 'Core',
                children: [
                    { name: 'Companies', to: 'admin.master.company' },
                    { name: 'Divisions', to: 'admin.master.division' },
                    { name: 'Positions', to: 'admin.master.position' },
                    { name: 'Permission Categories', to: 'admin.master.permission-category' },
                    { name: 'Permissions', to: 'admin.master.permission' },
                    { name: 'Roles', to: 'admin.master.role' },
                    { name: 'Job Levels', to: 'admin.master.job-level' },
                    { name: 'Employees', to: 'admin.master.employee' },
                    { name: 'Accounting Categories', to: 'admin.master.accounting-category' },
                    { name: 'Accounting Subcategories', to: 'admin.master.accounting-subcategory' },
                    { name: 'Accounting Accounts', to: 'admin.master.accounting-account' },
                    { name: 'Currencies', to: 'admin.master.currency' },
                    { name: 'Taxes', to: 'admin.master.tax' }
                ]
            },
            {
                name: 'Purchasing',
                children: [
                    { name: 'Suppliers', to: 'admin.master.supplier' },
                    { name: 'Items', to: 'admin.master.item' },
                    { name: 'Units', to: 'admin.master.unit' },
                ]
            }
        ]
    },
    { name: 'Warehouses & Locations', to: 'admin.master.warehouses', icon: Warehouse, permissions: warehouseMasterPermissions },
    { name: 'Users', to: 'admin.master.user', icon: Users },
    { name: 'Audit Trail', to: 'admin.audit-logs', icon: FileClock, permission: 'audit-log.read', strictPermission: true },
    { 
        name: 'Settings', 
        icon: Settings,
        children: [
            { name: 'Approval Workflows', to: 'admin.settings.approval' }
        ]
    },
]

const navigation = computed(() =>
    rawNavigation.filter((item) => {
        if (item.permissions) return item.permissions.some((permission) => authStore.hasStrictPermission(permission))
        if (!item.permission) return true
        return item.strictPermission
            ? authStore.hasStrictPermission(item.permission)
            : authStore.hasPermission(item.permission)
    })
)

const isActive = (routeName) => {
    if (routeName === '#') return false
    if (!route.name) return false
    return route.name === routeName || String(route.name).startsWith(routeName + '.')
}

const isChildActive = (item) => {
    if (!item.children) return false
    return item.children.some(child => {
        if (child.children) return isChildActive(child)
        return isActive(child.to)
    })
}

navigation.value.forEach(item => {
    if (item.children && isChildActive(item)) {
        expandedMenus.value[item.name] = true
        item.children.forEach(child => {
            if (child.children && isChildActive(child)) {
                expandedMenus.value[child.name] = true
            }
        })
    }
})
</script>

<template>
    <aside 
        class="bg-white rounded-2xl border border-slate-200/70 shadow-xs flex flex-col h-full transition-all duration-300 relative z-20 shrink-0"
        :class="mobileDrawer ? 'w-full' : (effectiveCollapsed ? 'w-20' : 'w-80')"
    >
        <button 
            v-if="!mobileDrawer"
            type="button"
            aria-label="Ciutkan atau lebarkan sidebar"
            @click="isCollapsed = !isCollapsed"
            class="absolute -right-3 top-8 w-6 h-6 bg-white border border-gray-200 rounded-full flex items-center justify-center text-gray-500 hover:text-blue-600 hover:border-blue-200 transition-colors shadow-sm z-30 cursor-pointer"
        >
            <ChevronRight v-if="effectiveCollapsed" class="w-4 h-4" />
            <ChevronLeft v-else class="w-4 h-4" />
        </button>

        <div 
            class="h-[76px] flex items-center gap-2 border-b border-slate-200/70 rounded-t-2xl overflow-hidden transition-all duration-300"
            :class="effectiveCollapsed ? 'px-0 justify-center' : 'px-4'"
        >
            <div v-if="!effectiveCollapsed" class="relative flex-1 min-w-0">
                <Search class="w-5 h-5 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input 
                    type="text" 
                    placeholder="Search Menu..." 
                    class="pl-11 pr-4 py-2.5 bg-gray-100/80 border-none rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-blue-500/50 transition-all w-full text-gray-700"
                >
            </div>
            <div v-else class="text-gray-400">
                <Search class="w-5 h-5" />
            </div>
            <button
                v-if="mobileDrawer"
                type="button"
                aria-label="Tutup menu navigasi admin"
                data-testid="admin-mobile-drawer-close"
                class="shrink-0 p-2 rounded-xl text-slate-500 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                @click="emit('close')"
            >
                <X class="w-5 h-5" />
            </button>
        </div>

        <nav class="flex-1 py-4 space-y-1.5 transition-all duration-300" :class="effectiveCollapsed ? 'px-2 overflow-visible' : 'px-3 overflow-y-auto overflow-x-hidden'">
            <div v-for="item in navigation" :key="item.name" class="relative group border border-gray-100 rounded-xl p-1">
                <component
                    :is="item.children ? 'button' : RouterLink"
                    :to="item.children ? undefined : (item.to === '#' ? '' : { name: item.to })"
                    @click="item.children ? toggleMenu(item.name) : handleNavigate()"
                    :class="[
                        'w-full relative flex items-center justify-between py-3 rounded-xl text-base font-semibold transition-all duration-300 cursor-pointer',
                        (item.children ? isChildActive(item) : isActive(item.to))
                            ? 'text-blue-700 bg-blue-50/80' 
                            : 'text-gray-600 hover:text-gray-900 hover:bg-gray-50',
                        effectiveCollapsed ? 'px-0 justify-center' : 'px-4 gap-3'
                    ]"
                >
                    <div class="flex items-center gap-3">
                        <div 
                            v-if="item.children ? isChildActive(item) : isActive(item.to)" 
                            class="absolute left-0 top-1/2 -translate-y-1/2 w-1.5 h-6 bg-blue-600 rounded-r-full"
                        ></div>
                        <component 
                            :is="item.icon" 
                            :class="[
                                'w-5 h-5 shrink-0 transition-colors duration-300',
                                (item.children ? isChildActive(item) : isActive(item.to)) ? 'text-blue-600' : 'text-gray-400 group-hover:text-gray-600'
                            ]" 
                        />
                        <span 
                            class="transition-all duration-300 whitespace-nowrap"
                            :class="effectiveCollapsed ? 'opacity-0 w-0 hidden' : 'opacity-100 w-auto'"
                        >
                            {{ item.name }}
                        </span>
                    </div>

                    <ChevronDown 
                        v-if="item.children && !effectiveCollapsed"
                        class="w-4 h-4 shrink-0 transition-transform duration-300"
                        :class="[
                            expandedMenus[item.name] ? 'rotate-180 text-blue-600' : 'text-gray-400 group-hover:text-gray-600'
                        ]"
                    />
                </component>

                <div 
                    v-if="item.children && !effectiveCollapsed && expandedMenus[item.name]"
                    class="mt-1 space-y-1 overflow-hidden"
                >
                    <template v-for="child in item.children" :key="child.name">
                        <!-- If child has subchildren -->
                        <template v-if="child.children">
                            <button
                                @click="toggleMenu(child.name)"
                                :class="[
                                    'w-full flex items-center justify-between pl-[3.25rem] pr-4 py-2.5 rounded-xl text-sm font-semibold transition-all duration-300 cursor-pointer',
                                    isChildActive(child)
                                        ? 'text-blue-700 bg-blue-50/50'
                                        : 'text-gray-600 hover:text-gray-900 hover:bg-gray-50'
                                ]"
                            >
                                <span>{{ child.name }}</span>
                                <ChevronDown 
                                    class="w-4 h-4 shrink-0 transition-transform duration-300"
                                    :class="[
                                        expandedMenus[child.name] ? 'rotate-180 text-blue-600' : 'text-gray-400'
                                    ]"
                                />
                            </button>
                            
                            <div 
                                v-if="expandedMenus[child.name]"
                                class="mt-1 space-y-1 overflow-hidden"
                            >
                                <RouterLink
                                    v-for="subchild in child.children"
                                    :key="subchild.name"
                                    :to="subchild.to === '#' ? '' : { name: subchild.to }"
                                    @click="handleNavigate"
                                    :class="[
                                        'flex items-center pl-[4.5rem] pr-4 py-2 rounded-xl text-sm font-medium transition-all duration-300',
                                        isActive(subchild.to)
                                            ? 'text-blue-700 bg-blue-50/50 font-semibold'
                                            : 'text-gray-500 hover:text-gray-900 hover:bg-gray-50'
                                    ]"
                                >
                                    {{ subchild.name }}
                                </RouterLink>
                            </div>
                        </template>

                        <!-- If child is a direct link -->
                        <RouterLink
                            v-else
                            :to="child.to === '#' ? '' : { name: child.to }"
                            @click="handleNavigate"
                            :class="[
                                'flex items-center pl-[3.25rem] pr-4 py-2.5 rounded-xl text-sm font-semibold transition-all duration-300',
                                isActive(child.to)
                                    ? 'text-blue-700 bg-blue-50/50'
                                    : 'text-gray-500 hover:text-gray-900 hover:bg-gray-50'
                            ]"
                        >
                            {{ child.name }}
                        </RouterLink>
                    </template>
                </div>

                <div 
                    v-if="item.children && effectiveCollapsed"
                    class="absolute left-full top-0 pl-2 invisible opacity-0 group-hover:visible group-hover:opacity-100 transition-all duration-300 z-50 w-48 origin-left scale-95 group-hover:scale-100"
                >
                    <div class="bg-white border border-gray-100 shadow-lg rounded-xl p-2 flex flex-col gap-1 max-h-[70vh] overflow-y-auto">
                        <div class="px-3 py-1.5 text-xs font-bold text-gray-800 border-b border-gray-50 mb-1">
                            {{ item.name }}
                        </div>
                        <template v-for="child in item.children" :key="child.name">
                            <div v-if="child.children" class="flex flex-col gap-1 mt-1">
                                <div class="px-3 py-1 text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                                    {{ child.name }}
                                </div>
                                <RouterLink
                                    v-for="subchild in child.children"
                                    :key="subchild.name"
                                    :to="subchild.to === '#' ? '' : { name: subchild.to }"
                                    @click="handleNavigate"
                                    :class="[
                                        'block px-3 py-1.5 rounded-lg text-sm font-medium transition-colors',
                                        isActive(subchild.to)
                                            ? 'text-blue-700 bg-blue-50'
                                            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                                    ]"
                                >
                                    {{ subchild.name }}
                                </RouterLink>
                            </div>
                            <RouterLink
                                v-else
                                :to="child.to === '#' ? '' : { name: child.to }"
                                :class="[
                                    'block px-3 py-2 rounded-lg text-sm font-medium transition-colors',
                                    isActive(child.to)
                                        ? 'text-blue-700 bg-blue-50'
                                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                                ]"
                            >
                                {{ child.name }}
                            </RouterLink>
                        </template>
                    </div>
                </div>

                <div 
                    v-if="!item.children && effectiveCollapsed"
                    class="absolute left-full top-1/2 -translate-y-1/2 pl-2 invisible opacity-0 group-hover:visible group-hover:opacity-100 transition-all duration-300 z-50 origin-left scale-95 group-hover:scale-100"
                >
                    <div class="bg-gray-900 text-white text-xs font-medium px-3 py-2 rounded-lg whitespace-nowrap shadow-sm">
                        {{ item.name }}
                    </div>
                </div>

            </div>
        </nav>

    </aside>
</template>
