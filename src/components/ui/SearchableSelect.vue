<script setup>
import { ref, computed, watch, nextTick, onMounted, onUnmounted, useId } from 'vue'
import { ChevronDown, Search, Check, X } from '@lucide/vue'

const props = defineProps({
    id: {
        type: String,
        default: ''
    },
    ariaLabel: {
        type: String,
        default: ''
    },
    modelValue: {
        type: [String, Number],
        default: ''
    },
    label: {
        type: String,
        default: ''
    },
    options: {
        type: Array,
        required: true,
    },
    placeholder: {
        type: String,
        default: 'Pilih opsi'
    },
    searchPlaceholder: {
        type: String,
        default: 'Ketik untuk mencari...'
    },
    required: {
        type: Boolean,
        default: false
    },
    loading: {
        type: Boolean,
        default: false
    },
    disabled: {
        type: Boolean,
        default: false
    },
    clearable: {
        type: Boolean,
        default: false
    },
    searchable: {
        type: Boolean,
        default: true
    },
    error: {
        type: String,
        default: ''
    }
})

const emit = defineEmits(['update:modelValue', 'change', 'search'])

const generatedId = useId()
const triggerId = computed(() => props.id || `searchable-select-${generatedId}`)
const listboxId = computed(() => `${triggerId.value}-listbox`)
const errorId = computed(() => `${triggerId.value}-error`)
const getOptionId = (index) => `${triggerId.value}-option-${index}`

const isOpen = ref(false)
const openUpwards = ref(false)
const searchQuery = ref('')
const highlightedIndex = ref(-1)
const containerRef = ref(null)
const triggerRef = ref(null)
const searchInputRef = ref(null)

let searchTimeout = null
let suppressNextSearchWatch = false

const clearPendingSearchTimeout = () => {
    if (searchTimeout) {
        clearTimeout(searchTimeout)
        searchTimeout = null
    }
}

watch(searchQuery, (newValue) => {
    highlightedIndex.value = -1
    if (suppressNextSearchWatch) {
        suppressNextSearchWatch = false
        return
    }
    clearPendingSearchTimeout()
    searchTimeout = setTimeout(() => {
        if (props.searchable) {
            emit('search', newValue)
        }
    }, 300)
})

watch(isOpen, async (val) => {
    if (val && props.searchable) {
        await nextTick()
        searchInputRef.value?.focus()
    }
})

const filteredOptions = computed(() => {
    if (!props.searchable || !searchQuery.value) {
        return props.options
    }
    const q = searchQuery.value.toLowerCase().trim()
    return props.options.filter(opt =>
        String(opt.label || '').toLowerCase().includes(q) ||
        String(opt.subtitle || '').toLowerCase().includes(q)
    )
})

watch(filteredOptions, () => {
    highlightedIndex.value = -1
})

watch(() => props.loading, (isLoading) => {
    if (isLoading) {
        highlightedIndex.value = -1
    }
})

const activeOptionId = computed(() => {
    if (!isOpen.value || props.loading) return ''
    const idx = highlightedIndex.value
    const opt = filteredOptions.value[idx]
    if (!opt || opt.disabled) return ''
    return getOptionId(idx)
})

const listboxAriaLabel = computed(() => props.ariaLabel || props.label || props.placeholder)
const searchAriaLabel = computed(() => props.searchPlaceholder || (props.ariaLabel || props.label ? `Cari ${props.ariaLabel || props.label}` : 'Cari opsi'))

const selectedOption = computed(() => {
    return props.options.find(opt => opt.value == props.modelValue)
})

const selectedLabel = computed(() => {
    return selectedOption.value ? selectedOption.value.label : ''
})

const calculatePlacement = () => {
    if (!containerRef.value) return
    const rect = containerRef.value.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const spaceAbove = rect.top
    const estimatedHeight = 280
    openUpwards.value = spaceBelow < estimatedHeight && spaceAbove > spaceBelow
}

const openDropdown = () => {
    if (props.disabled || isOpen.value) return
    calculatePlacement()
    highlightedIndex.value = -1
    clearPendingSearchTimeout()
    suppressNextSearchWatch = searchQuery.value !== ''
    searchQuery.value = ''
    isOpen.value = true
    if (props.searchable) {
        emit('search', '')
    }
}

const closeMenu = ({ restoreFocus = false } = {}) => {
    if (!isOpen.value) return
    clearPendingSearchTimeout()
    isOpen.value = false
    highlightedIndex.value = -1
    if (restoreFocus) {
        nextTick(() => {
            triggerRef.value?.focus()
        })
    }
}

const toggleDropdown = () => {
    if (props.disabled) return
    if (isOpen.value) {
        closeMenu({ restoreFocus: false })
    } else {
        openDropdown()
    }
}

const moveHighlight = (delta) => {
    if (props.loading) return
    const list = filteredOptions.value
    if (!list.length) {
        highlightedIndex.value = -1
        return
    }
    const enabledIndices = []
    for (let i = 0; i < list.length; i += 1) {
        if (!list[i]?.disabled) enabledIndices.push(i)
    }
    if (!enabledIndices.length) {
        highlightedIndex.value = -1
        return
    }
    const currentPos = enabledIndices.indexOf(highlightedIndex.value)
    let nextPos
    if (currentPos === -1) {
        nextPos = delta > 0 ? 0 : enabledIndices.length - 1
    } else {
        nextPos = (currentPos + delta + enabledIndices.length) % enabledIndices.length
    }
    highlightedIndex.value = enabledIndices[nextPos]
    nextTick(() => {
        const optionEl = document.getElementById(getOptionId(highlightedIndex.value))
        optionEl?.scrollIntoView?.({ block: 'nearest' })
    })
}

const selectOption = (option, { restoreFocus = true } = {}) => {
    if (!option || option.disabled) return
    emit('update:modelValue', option.value)
    emit('change', option.value)
    closeMenu({ restoreFocus })
}

const handleMenuKeydown = (e) => {
    if (!isOpen.value) return
    if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeMenu({ restoreFocus: true })
        return
    }
    if (e.key === 'Tab') {
        closeMenu({ restoreFocus: false })
        return
    }
    if (e.key === 'ArrowDown') {
        e.preventDefault()
        moveHighlight(1)
        return
    }
    if (e.key === 'ArrowUp') {
        e.preventDefault()
        moveHighlight(-1)
        return
    }
    if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        if (props.loading) return
        const option = filteredOptions.value[highlightedIndex.value]
        if (!option || option.disabled) return
        selectOption(option, { restoreFocus: true })
    }
}

const handleTriggerKeydown = (e) => {
    if (props.disabled) return
    if (!isOpen.value) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            openDropdown()
            if (!props.searchable) {
                nextTick(() => moveHighlight(e.key === 'ArrowDown' ? 1 : -1))
            }
        }
        return
    }
    if (!props.searchable) {
        handleMenuKeydown(e)
    } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeMenu({ restoreFocus: true })
    }
}

const handleContainerKeydown = (e) => {
    if (isOpen.value && e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeMenu({ restoreFocus: true })
    }
}

const handleClear = (e) => {
    e.stopPropagation()
    emit('update:modelValue', '')
    emit('change', '')
}

const closeDropdown = (e) => {
    if (containerRef.value && !containerRef.value.contains(e.target)) {
        closeMenu({ restoreFocus: false })
    }
}

onMounted(() => {
    document.addEventListener('click', closeDropdown)
})

onUnmounted(() => {
    clearPendingSearchTimeout()
    document.removeEventListener('click', closeDropdown)
})
</script>

<template>
    <div class="relative w-full" ref="containerRef" @keydown="handleContainerKeydown">
        <label v-if="label" :for="triggerId" class="block text-base font-bold text-slate-700 mb-2">
            {{ label }} <span v-if="required" class="text-rose-500">*</span>
        </label>

        <div class="relative flex items-center">
            <button
                ref="triggerRef"
                :id="triggerId"
                type="button"
                :disabled="disabled"
                aria-haspopup="listbox"
                :aria-expanded="isOpen ? 'true' : 'false'"
                :aria-controls="isOpen ? listboxId : undefined"
                :aria-activedescendant="!searchable && activeOptionId ? activeOptionId : undefined"
                :aria-invalid="error ? 'true' : undefined"
                :aria-describedby="error ? errorId : undefined"
                :aria-label="!label && !id && ariaLabel ? ariaLabel : undefined"
                @click="toggleDropdown"
                @keydown="handleTriggerKeydown"
                class="w-full px-4 py-3 sm:py-3.5 bg-white border rounded-xl text-base text-left flex items-center justify-between transition-all select-none shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 focus-visible:border-blue-500"
                :class="[
                    disabled ? 'bg-slate-100 text-slate-400 cursor-not-allowed border-slate-200' : 'cursor-pointer hover:border-slate-300',
                    error ? 'border-rose-300 ring-1 ring-rose-400 bg-rose-50/20' : 'border-slate-300',
                    isOpen ? 'ring-2 ring-blue-500/20 border-blue-500 bg-white' : '',
                    clearable && modelValue && !disabled ? 'pr-16' : ''
                ]"
            >
                <span class="flex-1 min-w-0 pr-2 truncate block" :class="selectedLabel ? 'text-slate-900 font-semibold' : 'text-slate-400'">
                    {{ selectedLabel || placeholder }}
                </span>

                <ChevronDown
                    aria-hidden="true"
                    class="w-5 h-5 text-slate-400 transition-transform duration-200 shrink-0"
                    :class="isOpen ? 'rotate-180 text-blue-600' : ''"
                />
            </button>

            <button
                v-if="clearable && modelValue && !disabled"
                type="button"
                @click="handleClear"
                aria-label="Hapus pilihan"
                class="absolute right-10 p-1 text-slate-400 hover:text-slate-600 rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                title="Hapus pilihan"
            >
                <X class="w-4 h-4" aria-hidden="true" />
            </button>
        </div>

        <p v-if="error" :id="errorId" class="text-sm text-rose-600 mt-1.5 font-medium">
            {{ error }}
        </p>

        <div
            v-if="isOpen"
            class="absolute z-[120] w-full bg-white rounded-2xl shadow-xl border border-slate-200 ring-1 ring-black/5 overflow-hidden transition-all duration-150"
            :class="[
                openUpwards ? 'bottom-full mb-2 origin-bottom' : 'top-full mt-2 origin-top'
            ]"
        >
            <div v-if="searchable" class="p-2.5 border-b border-slate-100 bg-slate-50/80 sticky top-0">
                <div class="relative">
                    <Search aria-hidden="true" class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                        ref="searchInputRef"
                        v-model="searchQuery"
                        type="text"
                        role="combobox"
                        aria-autocomplete="list"
                        :aria-expanded="isOpen ? 'true' : 'false'"
                        :aria-controls="listboxId"
                        :aria-activedescendant="activeOptionId || undefined"
                        :aria-label="searchAriaLabel"
                        class="w-full pl-9 pr-3 py-2.5 bg-white border border-slate-200 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-colors"
                        :placeholder="searchPlaceholder"
                        @click.stop
                        @keydown="handleMenuKeydown"
                    >
                </div>
            </div>

            <div
                :id="listboxId"
                role="listbox"
                :aria-label="listboxAriaLabel"
                :aria-busy="loading ? 'true' : 'false'"
                class="max-h-64 overflow-y-auto p-1.5 divide-y divide-slate-50"
            >
                <div v-if="loading" role="status" class="px-4 py-3 text-base text-slate-500 text-center flex items-center justify-center gap-2">
                    <svg aria-hidden="true" class="animate-spin h-5 w-5 text-blue-600" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                        <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                        <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                    <span>Mencari...</span>
                </div>

                <div v-else-if="filteredOptions.length === 0" class="px-4 py-3 text-base text-slate-500 text-center">
                    Tidak ditemukan data yang sesuai.
                </div>

                <div
                    v-for="(option, index) in filteredOptions"
                    :key="option.value"
                    :id="getOptionId(index)"
                    role="option"
                    :aria-selected="modelValue == option.value ? 'true' : 'false'"
                    :aria-disabled="option.disabled ? 'true' : undefined"
                    :data-highlighted="highlightedIndex === index ? 'true' : undefined"
                    @mousedown.prevent
                    @mouseenter="!option.disabled && (highlightedIndex = index)"
                    @click="selectOption(option)"
                    class="flex items-center justify-between px-4 py-3 rounded-xl text-base transition-colors"
                    :class="[
                        option.disabled ? 'opacity-50 cursor-not-allowed bg-slate-50 select-none' : 'cursor-pointer',
                        modelValue == option.value ? 'bg-blue-50 text-blue-700 font-semibold' : (option.disabled ? '' : 'text-slate-700 hover:bg-slate-50'),
                        highlightedIndex === index && !option.disabled ? 'bg-slate-100 ring-1 ring-inset ring-blue-300' : ''
                    ]"
                >
                    <div class="flex-1 min-w-0 pr-2">
                        <div class="truncate font-medium">{{ option.label }}</div>
                        <div v-if="option.subtitle" class="text-sm text-slate-500 mt-0.5 truncate">{{ option.subtitle }}</div>
                    </div>
                    <Check v-if="modelValue == option.value" aria-hidden="true" class="w-5 h-5 text-blue-600 shrink-0" />
                </div>
            </div>
        </div>
    </div>
</template>
