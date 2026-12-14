<script setup>
import { ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import AdminSidebar from '../components/layout/AdminSidebar.vue'
import AppHeader from '../components/layout/AppHeader.vue'
import AppFooter from '../components/layout/AppFooter.vue'
import UserProfileDropdown from '../components/layout/UserProfileDropdown.vue'
import { Bell, Menu } from '@lucide/vue'
import { useApprovalStore } from '../stores/approvalStore'

const route = useRoute()
const approvalStore = useApprovalStore()
const mobileSidebarOpen = ref(false)
const mobileMenuBtnRef = ref(null)

function openMobileSidebar() {
    mobileSidebarOpen.value = true
}

function closeMobileSidebar({ restoreFocus = false } = {}) {
    if (!mobileSidebarOpen.value) return
    mobileSidebarOpen.value = false
    if (restoreFocus) {
        nextTick(() => mobileMenuBtnRef.value?.focus())
    }
}

function handleWindowKeydown(event) {
    if (event.key === 'Escape' && mobileSidebarOpen.value) {
        event.preventDefault()
        closeMobileSidebar({ restoreFocus: true })
    }
}

watch(() => route.fullPath, () => {
    mobileSidebarOpen.value = false
})

onMounted(() => {
    approvalStore.fetchPendingCount()
    window.addEventListener('keydown', handleWindowKeydown)
})

onBeforeUnmount(() => {
    window.removeEventListener('keydown', handleWindowKeydown)
})
</script>

<template>
    <div class="min-h-screen flex flex-col bg-slate-50 font-sans h-screen overflow-hidden">
        
        <AppHeader isSticky fullWidth>
            <template #left>
                <button
                    ref="mobileMenuBtnRef"
                    type="button"
                    class="lg:hidden inline-flex items-center justify-center p-2 -ml-1 rounded-xl text-slate-600 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
                    aria-label="Buka menu navigasi admin"
                    :aria-expanded="String(mobileSidebarOpen)"
                    aria-controls="admin-mobile-sidebar-drawer"
                    data-testid="admin-mobile-menu-btn"
                    @click="mobileSidebarOpen ? closeMobileSidebar({ restoreFocus: true }) : openMobileSidebar()"
                >
                    <Menu class="w-5 h-5" />
                </button>
                <RouterLink :to="{ name: 'user.dashboard' }" class="flex items-center gap-2.5 sm:gap-3 group select-none cursor-pointer">
                    <img 
                        src="/pses_transparent.png" 
                        alt="Padma Soode ERP Sistem" 
                        class="h-6.5 sm:h-8 w-auto object-contain transition-transform duration-200 group-hover:scale-105" 
                    />
                </RouterLink>
            </template>

            <template #right>
                <button type="button" class="p-2.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-colors relative" title="Notifikasi">
                    <Bell class="w-5 h-5" />
                    <span class="absolute top-1.5 right-1.5 w-2 h-2 bg-red-500 rounded-full border-2 border-white"></span>
                </button>
                
                <div class="w-px h-6 bg-slate-200 mx-1"></div>

                <UserProfileDropdown />
            </template>
        </AppHeader>

        <div class="flex-1 flex min-h-0 px-3 sm:px-6 py-3 sm:py-4 gap-4 w-full">
            <AdminSidebar class="hidden lg:flex z-20" />

            <div class="flex-1 flex flex-col min-w-0 bg-white rounded-2xl shadow-xs border border-slate-200/70 overflow-hidden">
                <main class="flex-1 p-3 sm:p-6 lg:p-8 overflow-y-auto">
                    <div class="w-full">
                        <RouterView />
                    </div>
                </main>
            </div>
        </div>

        <Teleport to="body">
            <div
                v-if="mobileSidebarOpen"
                id="admin-mobile-sidebar-drawer"
                class="lg:hidden fixed inset-0 z-50 flex"
                role="dialog"
                aria-modal="true"
                aria-label="Menu navigasi admin"
                data-testid="admin-mobile-drawer"
            >
                <div
                    class="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
                    data-testid="admin-mobile-drawer-backdrop"
                    @click="closeMobileSidebar({ restoreFocus: true })"
                ></div>
                <div class="relative z-10 flex h-full w-80 max-w-[85vw] p-3">
                    <AdminSidebar
                        mobile-drawer
                        @navigate="closeMobileSidebar()"
                        @close="closeMobileSidebar({ restoreFocus: true })"
                    />
                </div>
            </div>
        </Teleport>

        <AppFooter class="bg-transparent border-t-0 shadow-none z-10" />

    </div>
</template>
