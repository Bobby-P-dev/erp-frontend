<script setup>
import { computed, onMounted, ref } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { getEmployees } from '@/services/employeeServices.js'
import { listWarehouseEmployeeAssignments, saveWarehouseEmployeeAssignments } from '@/services/warehouseMasterServices.js'

const props = defineProps({
    companyId: { type: [Number, String], required: true },
    warehouse: { type: Object, required: true },
})
const emit = defineEmits(['close', 'saved'])

const originalIds = ref([])
const assigned = ref([])
const assignmentsLoading = ref(true)
const assignmentsReady = ref(false)
const needsReload = ref(false)
const assignmentError = ref('')
const saving = ref(false)
const query = ref('')
const appliedQuery = ref('')
const employees = ref([])
const page = ref(1)
const lastPage = ref(1)
const employeesLoading = ref(false)
const employeesError = ref('')

const selectedIds = computed(() => assigned.value.map((employee) => employee.id))
const changed = computed(() => selectedIds.value.length !== originalIds.value.length
    || selectedIds.value.some((id) => !originalIds.value.includes(id)))
const hasInactiveEmployee = computed(() => assigned.value.some((employee) => !employee.isActive))
const canSave = computed(() => assignmentsReady.value && !assignmentsLoading.value && !needsReload.value
    && !saving.value && changed.value && !hasInactiveEmployee.value
    && (props.warehouse.is_active || assigned.value.length === 0))

function errorMessage(error, fallback) {
    const details = error.response?.data
    return Object.values(details?.errors ?? {})[0]?.[0] ?? details?.message ?? fallback
}

async function loadAssignments() {
    assignmentsLoading.value = true
    assignmentsReady.value = false
    assignmentError.value = ''
    try {
        const rows = await listWarehouseEmployeeAssignments(props.companyId, props.warehouse.id)
        assigned.value = rows.map(({ employee_id, employee }) => ({
            id: employee_id,
            name: employee?.name ?? `Pegawai #${employee_id}`,
            nik: employee?.nik,
            isActive: employee?.is_active === true,
        }))
        originalIds.value = selectedIds.value.slice()
        assignmentsReady.value = true
        needsReload.value = false
    } catch (error) {
        assignmentError.value = errorMessage(error, 'Penugasan pegawai gagal dimuat.')
    } finally {
        assignmentsLoading.value = false
    }
}

async function loadEmployees(nextPage, search) {
    employeesLoading.value = true
    employeesError.value = ''
    employees.value = []
    try {
        const result = await getEmployees(search, nextPage, { company_id: props.companyId, is_active: 1 })
        employees.value = result.data.filter((employee) =>
            String(employee.company_id) === String(props.companyId) && employee.is_active)
        page.value = result.meta.current_page
        lastPage.value = result.meta.last_page
        appliedQuery.value = search
    } catch (error) {
        employeesError.value = errorMessage(error, 'Daftar pegawai gagal dimuat.')
    } finally {
        employeesLoading.value = false
    }
}

function add(employee) {
    assigned.value.push({ id: employee.id, name: employee.name, nik: employee.nik, isActive: true })
}

async function save() {
    if (!canSave.value) return
    saving.value = true
    assignmentError.value = ''
    try {
        await saveWarehouseEmployeeAssignments(props.companyId, props.warehouse.id, selectedIds.value, originalIds.value)
        emit('saved')
    } catch (error) {
        needsReload.value = error.response?.status === 409
        assignmentError.value = errorMessage(error, 'Penugasan pegawai gagal disimpan.')
    } finally {
        saving.value = false
    }
}

onMounted(() => {
    void loadAssignments()
    if (props.warehouse.is_active) void loadEmployees(1, '')
})
</script>

<template>
    <Dialog :open="true" @update:open="(open) => { if (!open && !saving) emit('close') }">
        <DialogContent class="max-h-[90dvh] overflow-y-auto p-5 sm:max-w-xl">
            <DialogTitle>Penugasan Pegawai</DialogTitle>
            <DialogDescription>{{ warehouse.code }} — {{ warehouse.name }}</DialogDescription>

            <p v-if="assignmentsLoading" role="status" class="text-sm text-slate-600">Memuat penugasan...</p>
            <template v-else-if="assignmentsReady">
                <section class="space-y-2" aria-labelledby="warehouse-assigned-heading">
                    <h3 id="warehouse-assigned-heading" class="text-sm font-semibold">Pegawai yang Ditugaskan</h3>
                    <p v-if="!assigned.length" class="text-sm text-slate-600">Belum ada pegawai yang ditugaskan.</p>
                    <ul v-else class="divide-y divide-slate-100 rounded-lg border border-slate-200">
                        <li v-for="employee in assigned" :key="employee.id" class="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                            <span class="min-w-0 wrap-anywhere">
                                {{ employee.name }}<span v-if="employee.nik" class="text-slate-600"> · {{ employee.nik }}</span>
                                <span v-if="!employee.isActive" class="text-rose-700"> · Tidak aktif</span>
                            </span>
                            <BaseButton type="button" size="xs" variant="ghost" :disabled="saving || needsReload"
                                :aria-label="'Hapus penugasan ' + employee.name"
                                @click="assigned = assigned.filter(({ id }) => id !== employee.id)">Hapus</BaseButton>
                        </li>
                    </ul>
                    <p v-if="hasInactiveEmployee" class="text-sm text-slate-600">Hapus pegawai yang tidak aktif untuk menyimpan perubahan.</p>
                </section>

                <section v-if="warehouse.is_active" class="space-y-2" aria-labelledby="warehouse-available-heading">
                    <h3 id="warehouse-available-heading" class="text-sm font-semibold">Tambah Pegawai</h3>
                    <form class="flex items-end gap-2" @submit.prevent="loadEmployees(1, query)">
                        <label class="min-w-0 flex-1 space-y-1 text-sm">
                            <span>Cari nama atau NIK</span>
                            <input v-model.trim="query" type="search" :disabled="saving || needsReload"
                                class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                        </label>
                        <BaseButton type="submit" size="sm" variant="secondary" :disabled="employeesLoading || saving || needsReload">Cari</BaseButton>
                    </form>
                    <p v-if="employeesLoading" role="status" class="text-sm text-slate-600">Memuat pegawai...</p>
                    <p v-else-if="employeesError" role="alert" class="text-sm text-rose-700">{{ employeesError }}</p>
                    <p v-else-if="!employees.length" class="text-sm text-slate-600">Pegawai aktif tidak ditemukan.</p>
                    <ul v-else class="divide-y divide-slate-100 rounded-lg border border-slate-200">
                        <li v-for="employee in employees" :key="employee.id" class="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                            <span class="min-w-0 wrap-anywhere">
                                {{ employee.name }}<span v-if="employee.nik" class="text-slate-600"> · {{ employee.nik }}</span>
                            </span>
                            <span v-if="selectedIds.includes(employee.id)" class="shrink-0 text-xs text-slate-600">Ditugaskan</span>
                            <BaseButton v-else type="button" size="xs" variant="secondary" :disabled="saving || needsReload"
                                :aria-label="'Tambahkan ' + employee.name" @click="add(employee)">Tambah</BaseButton>
                        </li>
                    </ul>
                    <div v-if="!employeesLoading && !employeesError && lastPage > 1" class="flex items-center justify-between gap-2">
                        <BaseButton type="button" size="xs" variant="secondary" :disabled="page <= 1 || saving || needsReload"
                            @click="loadEmployees(page - 1, appliedQuery)">Sebelumnya</BaseButton>
                        <span class="text-xs text-slate-600">{{ page }} / {{ lastPage }}</span>
                        <BaseButton type="button" size="xs" variant="secondary" :disabled="page >= lastPage || saving || needsReload"
                            @click="loadEmployees(page + 1, appliedQuery)">Berikutnya</BaseButton>
                    </div>
                </section>
                <p v-else-if="assigned.length" class="text-sm text-slate-600">Gudang nonaktif. Kosongkan seluruh daftar untuk mencabut penugasan.</p>
            </template>

            <p v-if="assignmentError" role="alert" class="text-sm text-rose-700">{{ assignmentError }}</p>
            <div class="flex flex-wrap justify-end gap-2">
                <BaseButton type="button" size="sm" variant="secondary" :disabled="saving" @click="emit('close')">Batal</BaseButton>
                <BaseButton v-if="!assignmentsLoading && (!assignmentsReady || needsReload)" type="button" size="sm" @click="loadAssignments">
                    Muat Ulang Daftar
                </BaseButton>
                <BaseButton v-else type="button" size="sm" :disabled="!canSave" @click="save">
                    {{ saving ? 'Menyimpan...' : 'Simpan Penugasan' }}
                </BaseButton>
            </div>
        </DialogContent>
    </Dialog>
</template>
