import api from './api.js'

export const createCompanies = async (data) => {
    const response = await api.post('/api/v1/companies/store', data)

    return response.data
}

export const getCompanies = async (search = '', page = 1, config = {}) => {
    const response = await api.get('/api/v1/companies/get-all', {
        ...config,
        params: {
            search,
            page,
            ...(config?.params || {}),
        },
    })

    return response.data
}

export const updateCompanies = async (id, data) => {
    const response = await api.patch(`/api/v1/companies/${id}/update`, data)

    return response.data
}

export const searchCompanies = async (search = '', config = {}) => {
    const response = await api.get('/api/v1/companies/search', {
        ...config,
        params: {
            search,
            ...(config?.params || {}),
        },
    })

    return response.data
}

export const deleteCompanies = async (id) => {
    const response = await api.delete(`/api/v1/companies/${id}/delete`)

    return response.data
}