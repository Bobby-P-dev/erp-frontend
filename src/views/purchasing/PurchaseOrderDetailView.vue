<script setup>
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import PurchaseOrderDetailModal from '../../components/purchasing/order/PurchaseOrderDetailModal.vue'
const route = useRoute()
const router = useRouter()
const initialTab = computed(() => {
    const tab = String(route.query.tab || '')
    return ['items', 'delivery', 'documents'].includes(tab) ? tab : 'items'
})
</script>

<template>
    <PurchaseOrderDetailModal
        :key="`${route.params.id}-${initialTab}`"
        :order-id="route.params.id"
        :initial-tab="initialTab"
        @close="router.push({ name: 'user.purchasing.orders' })"
    />
</template>
