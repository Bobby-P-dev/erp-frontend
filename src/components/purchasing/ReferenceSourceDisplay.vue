<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ExternalLink, FileText, Loader2, RefreshCw, X } from '@lucide/vue'
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
} from '@/components/ui/dialog'
import { useAuthStore } from '@/stores/auth.js'
import { canReadPurchaseOrderDetail } from '@/utils/poGoodsReceiptNavigation.js'
import {
    REFERENCE_SOURCE_TYPES,
    formatFileSize,
    isSafeInternalReferenceQuotationPath,
} from '@/utils/purchaseRequisitionReference.js'
import {
    downloadPurchaseRequisitionReferenceQuotation,
    getPurchaseRequisitionQuotationUploadCapabilities,
    getPurchaseRequisitionReferenceQuotationDownloadUrl,
} from '@/services/purchaseRequisitionServices.js'
import {
    downloadBlobFromPresignedUrl,
    sanitizeSensitiveErrorMessage,
} from '@/utils/presignedQuotationUpload.js'

const props = defineProps({
    referenceSource: { type: Object, default: null },
    legacyReference: { type: String, default: '' },
    prId: { type: [Number, String], default: null },
    localFile: { type: Object, default: null },
    removeQuotationFile: { type: Boolean, default: false },
    compact: { type: Boolean, default: false },
})

const authStore = useAuthStore()

const pdfLoading = ref(false)
const pdfError = ref('')
const pdfCanRetry = ref(false)
const pdfObjectUrl = ref('')
const pdfViewerOpen = ref(false)
const openPdfButtonRef = ref(null)
const pdfCloseButtonRef = ref(null)
let pdfAbortController = null
let pdfRequestToken = 0
let lastPdfTriggerEl = null
let shouldRestoreFocusOnClose = false

const isPdfDialogOpen = computed(() => pdfViewerOpen.value && Boolean(pdfObjectUrl.value))

const sourceType = computed(() => props.referenceSource?.type || '')
const noteText = computed(() => (props.referenceSource?.note || '').trim())
const purchaseOrder = computed(() => props.referenceSource?.purchase_order || null)
const quotationFile = computed(() => (
    props.removeQuotationFile ? null : (props.referenceSource?.quotation_file || null)
))

const canOpenPo = computed(() => Boolean(
    purchaseOrder.value?.id
    && purchaseOrder.value?.can_open === true
    && canReadPurchaseOrderDetail(authStore)
))

const safeDownloadPath = computed(() => {
    const path = quotationFile.value?.download_path
    if (!path) return null
    return isSafeInternalReferenceQuotationPath(path, props.prId) ? path : null
})

function cleanupPdfViewer({ restoreFocus = false } = {}) {
    shouldRestoreFocusOnClose = restoreFocus
    pdfRequestToken++
    if (pdfAbortController) {
        pdfAbortController.abort()
        pdfAbortController = null
    }
    pdfLoading.value = false
    pdfViewerOpen.value = false
    if (pdfObjectUrl.value) {
        URL.revokeObjectURL(pdfObjectUrl.value)
        pdfObjectUrl.value = ''
    }
}

function closePdfViewer() {
    cleanupPdfViewer({ restoreFocus: true })
}

function handlePdfDialogOpenChange(nextOpen) {
    if (!nextOpen) {
        closePdfViewer()
    }
}

function handlePdfDialogOpenAutoFocus(event) {
    event.preventDefault()
    pdfCloseButtonRef.value?.focus?.()
}

function handlePdfDialogCloseAutoFocus(event) {
    event.preventDefault()
    const shouldRestore = shouldRestoreFocusOnClose
    shouldRestoreFocusOnClose = false
    if (!shouldRestore) {
        lastPdfTriggerEl = null
        return
    }
    nextTick(() => {
        const target = lastPdfTriggerEl?.isConnected && !lastPdfTriggerEl.disabled
            ? lastPdfTriggerEl
            : openPdfButtonRef.value
        if (target && typeof target.focus === 'function' && !target.disabled) {
            target.focus()
        }
        lastPdfTriggerEl = null
    })
}

function resetPdfState() {
    cleanupPdfViewer({ restoreFocus: false })
    lastPdfTriggerEl = null
    pdfError.value = ''
    pdfCanRetry.value = false
}

const activePreviewName = computed(() => (
    props.localFile?.name || quotationFile.value?.name || 'PDF Penawaran Supplier'
))
const activePreviewSize = computed(() => (
    props.localFile?.size ?? quotationFile.value?.size ?? null
))

function openLocalPdf(event) {
    if (!props.localFile || pdfLoading.value) return
    lastPdfTriggerEl = event?.currentTarget instanceof HTMLElement
        ? event.currentTarget
        : openPdfButtonRef.value
    pdfError.value = ''
    pdfCanRetry.value = false
    if (pdfObjectUrl.value) {
        URL.revokeObjectURL(pdfObjectUrl.value)
    }
    pdfObjectUrl.value = URL.createObjectURL(props.localFile)
    pdfViewerOpen.value = true
}

async function fetchSavedPdfBlob(targetPath, signal) {
    const resolveAndFetchOnce = async (allowPresignedRefresh) => {
        let instruction = null
        try {
            const res = await getPurchaseRequisitionReferenceQuotationDownloadUrl(props.prId, { signal })
            instruction = res?.data || null
        } catch (err) {
            if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError' || err?.name === 'AbortError') {
                throw err
            }
            const status = err?.response?.status
            const errorCode = err?.response?.data?.code || ''
            // Fallback to legacy stream ONLY when download-url returns an unstructured 404
            // AND capabilities endpoint also confirms 404 (legacy backend).
            if (status === 404 && !errorCode && isSafeInternalReferenceQuotationPath(targetPath, props.prId)) {
                let isLegacyBackend = false
                try {
                    await getPurchaseRequisitionQuotationUploadCapabilities({ signal })
                } catch (capErr) {
                    if (capErr?.code === 'ERR_CANCELED' || capErr?.name === 'CanceledError' || capErr?.name === 'AbortError') {
                        throw capErr
                    }
                    if (capErr?.response?.status === 404) {
                        isLegacyBackend = true
                    }
                }
                if (isLegacyBackend) {
                    return downloadPurchaseRequisitionReferenceQuotation(targetPath, {
                        prId: props.prId,
                        signal,
                    })
                }
            }
            throw err
        }

        if (instruction?.transport === 'presigned') {
            try {
                return await downloadBlobFromPresignedUrl({
                    url: instruction.url,
                    signal,
                })
            } catch (storageErr) {
                if (storageErr?.name === 'AbortError' || signal.aborted) {
                    throw storageErr
                }
                if (allowPresignedRefresh && storageErr?.canRefreshUrl) {
                    return resolveAndFetchOnce(false)
                }
                throw storageErr
            }
        }

        if (instruction?.transport === 'stream') {
            const streamPath = instruction.download_path
            if (!isSafeInternalReferenceQuotationPath(streamPath, props.prId)) {
                throw Object.assign(new Error('Path unduhan lampiran tidak valid.'), {
                    code: 'invalid_stream_path',
                    canRetry: false,
                })
            }
            return downloadPurchaseRequisitionReferenceQuotation(streamPath, {
                prId: props.prId,
                signal,
            })
        }

        throw Object.assign(new Error('Instruksi unduh PDF dari server tidak dikenali.'), {
            code: 'invalid_download_instruction',
            canRetry: true,
        })
    }

    return resolveAndFetchOnce(true)
}

async function openPdf(event) {
    if (props.localFile) {
        openLocalPdf(event)
        return
    }
    if (!safeDownloadPath.value || pdfLoading.value) return
    lastPdfTriggerEl = event?.currentTarget instanceof HTMLElement
        ? event.currentTarget
        : openPdfButtonRef.value
    const targetPath = safeDownloadPath.value
    const token = ++pdfRequestToken
    if (pdfAbortController) {
        pdfAbortController.abort()
    }
    const controller = new AbortController()
    pdfAbortController = controller

    pdfLoading.value = true
    pdfError.value = ''
    pdfCanRetry.value = false

    try {
        const { blob } = await fetchSavedPdfBlob(targetPath, controller.signal)
        if (token !== pdfRequestToken || controller.signal.aborted) return

        if (pdfObjectUrl.value) {
            URL.revokeObjectURL(pdfObjectUrl.value)
        }
        pdfObjectUrl.value = URL.createObjectURL(blob)
        pdfViewerOpen.value = true
    } catch (err) {
        if (token !== pdfRequestToken || err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError' || err?.name === 'AbortError') {
            return
        }
        const status = err?.response?.status
        if (err?.isPresignedStorageError) {
            pdfError.value = sanitizeSensitiveErrorMessage(
                err.message,
                'PDF penawaran belum dapat dimuat dari penyimpanan. Silakan coba lagi.'
            )
            pdfCanRetry.value = err.canRetry !== false
        } else if (status === 403) {
            pdfError.value = 'Anda tidak memiliki akses untuk membuka lampiran PDF penawaran ini.'
            pdfCanRetry.value = false
        } else if (status === 404) {
            pdfError.value = 'Berkas PDF penawaran tidak lagi tersedia.'
            pdfCanRetry.value = false
        } else if (status === 401) {
            pdfError.value = 'Sesi Anda telah berakhir. Muat ulang halaman untuk masuk kembali.'
            pdfCanRetry.value = false
        } else {
            pdfError.value = sanitizeSensitiveErrorMessage(
                err?.response?.data?.message || err?.message,
                'PDF penawaran belum dapat dimuat. Silakan coba lagi.'
            )
            pdfCanRetry.value = err?.canRetry !== false
        }
    } finally {
        if (token === pdfRequestToken) {
            pdfLoading.value = false
            if (pdfAbortController === controller) {
                pdfAbortController = null
            }
        }
    }
}

watch(
    [
        () => props.prId,
        () => props.referenceSource,
        () => quotationFile.value,
        () => quotationFile.value?.download_path,
        () => quotationFile.value?.name,
        () => quotationFile.value?.size,
        () => quotationFile.value?.id,
        () => quotationFile.value?.sha256,
        () => props.localFile,
        () => props.removeQuotationFile,
        () => sourceType.value,
    ],
    () => {
        resetPdfState()
    }
)

onBeforeUnmount(() => {
    cleanupPdfViewer({ restoreFocus: false })
    lastPdfTriggerEl = null
})
</script>

<template>
    <div class="min-w-0 space-y-1.5 text-sm">
        <!-- PO Sebelumnya -->
        <template v-if="sourceType === REFERENCE_SOURCE_TYPES.PURCHASE_ORDER">
            <div class="flex flex-wrap items-center gap-2">
                <span class="min-w-0 text-base font-semibold text-slate-900 [overflow-wrap:anywhere]">
                    {{ purchaseOrder?.number || legacyReference || 'PO referensi belum dipilih' }}
                </span>
                <router-link
                    v-if="canOpenPo"
                    :to="{ name: 'user.purchasing.orders.detail', params: { id: purchaseOrder.id } }"
                    class="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-sm font-semibold text-[#014BAA] transition-colors hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                >
                    <span>Buka PO</span>
                    <ExternalLink class="size-4 shrink-0" aria-hidden="true" />
                </router-link>
            </div>
            <p v-if="noteText" class="text-sm leading-relaxed text-slate-600 break-words">
                {{ noteText }}
            </p>
        </template>

        <!-- Penawaran Supplier (PDF) -->
        <template v-else-if="sourceType === REFERENCE_SOURCE_TYPES.SUPPLIER_QUOTATION">
            <div v-if="localFile" class="flex min-w-0 flex-wrap items-center gap-2.5">
                <FileText class="size-4 shrink-0 text-[#014BAA]" aria-hidden="true" />
                <span class="min-w-0 text-base font-semibold text-slate-900 [overflow-wrap:anywhere]">{{ localFile.name }}</span>
                <span v-if="localFile.size != null" class="text-sm text-slate-600">({{ formatFileSize(localFile.size) }})</span>
                <span class="rounded-full bg-blue-50 px-2.5 py-0.5 text-sm font-medium text-[#014BAA]">Akan diunggah saat disimpan</span>
                <button
                    ref="openPdfButtonRef"
                    type="button"
                    class="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-sm font-semibold text-[#014BAA] transition-colors hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                    @click="openPdf"
                >
                    <ExternalLink class="size-4 shrink-0" aria-hidden="true" />
                    <span>Buka PDF</span>
                </button>
            </div>
            <div v-else-if="quotationFile" class="min-w-0 space-y-2">
                <div class="flex min-w-0 flex-wrap items-center gap-2.5">
                    <FileText class="size-4 shrink-0 text-[#014BAA]" aria-hidden="true" />
                    <span class="min-w-0 text-base font-semibold text-slate-900 [overflow-wrap:anywhere]">{{ quotationFile.name }}</span>
                    <span v-if="quotationFile.size != null" class="text-sm text-slate-600">({{ formatFileSize(quotationFile.size) }})</span>
                    <button
                        v-if="safeDownloadPath"
                        ref="openPdfButtonRef"
                        type="button"
                        :disabled="pdfLoading"
                        class="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-sm font-semibold text-[#014BAA] transition-colors hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60"
                        @click="openPdf"
                    >
                        <Loader2 v-if="pdfLoading" class="size-4 shrink-0 animate-spin" aria-hidden="true" />
                        <ExternalLink v-else class="size-4 shrink-0" aria-hidden="true" />
                        <span>{{ pdfLoading ? 'Membuka…' : 'Buka PDF' }}</span>
                    </button>
                </div>
                <div v-if="pdfError" role="alert" class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <p>{{ pdfError }}</p>
                    <button
                        v-if="pdfCanRetry"
                        type="button"
                        class="mt-1.5 inline-flex items-center gap-1 rounded-md border border-amber-300 bg-white px-2.5 py-1 font-semibold text-amber-900 hover:bg-amber-100"
                        @click="openPdf"
                    >
                        <RefreshCw class="size-3" aria-hidden="true" />
                        <span>Coba Lagi</span>
                    </button>
                </div>
            </div>
            <p v-else class="text-xs text-slate-500">PDF penawaran belum dilampirkan</p>

            <p v-if="noteText" class="text-xs leading-relaxed text-slate-600 break-words">
                {{ noteText }}
            </p>
        </template>

        <!-- Belum ada referensi / Referensi lama -->
        <template v-else>
            <p class="font-medium text-slate-800 break-words">
                {{ (legacyReference || '').trim() || 'Belum ada referensi' }}
            </p>
        </template>

        <!-- Penampil PDF privat modal berbasis Object URL (otomatis di-revoke saat tutup/unmount) -->
        <Dialog :open="isPdfDialogOpen" @update:open="handlePdfDialogOpenChange">
            <DialogContent
                :show-close-button="false"
                class="z-[180] flex h-[85vh] w-[calc(100vw-1.5rem)] max-w-4xl sm:max-w-4xl flex-col gap-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-0 shadow-2xl"
                @open-auto-focus="handlePdfDialogOpenAutoFocus"
                @close-auto-focus="handlePdfDialogCloseAutoFocus"
            >
                <DialogTitle class="sr-only">Pratinjau PDF penawaran supplier</DialogTitle>
                <DialogDescription class="sr-only">
                    {{ activePreviewName }}
                </DialogDescription>
                <div class="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
                    <div class="min-w-0">
                        <p class="truncate text-sm font-semibold text-slate-900">{{ activePreviewName }}</p>
                        <p v-if="activePreviewSize != null" class="text-xs text-slate-500">{{ formatFileSize(activePreviewSize) }}</p>
                    </div>
                    <div class="flex shrink-0 items-center gap-2">
                        <a
                            :href="pdfObjectUrl"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                        >
                            <span>Tab Baru</span>
                            <ExternalLink class="size-3.5" aria-hidden="true" />
                        </a>
                        <button
                            ref="pdfCloseButtonRef"
                            type="button"
                            aria-label="Tutup pratinjau PDF"
                            class="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                            @click="closePdfViewer"
                        >
                            <X class="size-4" aria-hidden="true" />
                            <span>Tutup</span>
                        </button>
                    </div>
                </div>
                <iframe
                    v-if="pdfObjectUrl"
                    :src="pdfObjectUrl"
                    title="Pratinjau PDF penawaran supplier"
                    tabindex="-1"
                    class="h-full w-full flex-1 bg-slate-100"
                />
            </DialogContent>
        </Dialog>
    </div>
</template>
