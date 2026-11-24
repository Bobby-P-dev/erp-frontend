<script setup>
import DocumentDetailModal from '../../ui/DocumentDetailModal.vue'
import PurchaseOrderDetail from './PurchaseOrderDetail.vue'
defineProps({
    orderId: { type: [Number, String], required: true },
    initialTab: { type: String, default: 'items' },
    initialIssueError: { type: Object, default: null },
})
defineEmits(['close', 'changed'])
</script>

<template>
    <DocumentDetailModal title="Detail pesanan pembelian" @close="$emit('close')">
        <PurchaseOrderDetail
            :order-id="orderId"
            :initial-tab="initialTab"
            :initial-issue-error="initialIssueError"
            @changed="$emit('changed')"
        />
    </DocumentDetailModal>
</template>
