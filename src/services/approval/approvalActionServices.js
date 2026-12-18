import api from '../api.js'
import { buildQuery, normalizeParams } from '../core/httpQuery.js'
import { ApprovalActionType, normalizeDecision } from './approvalConstants.js'
import { mockPendingRequests, mockHistoryRequests } from './approvalMocks.js'

/**
 * 3. APPROVAL INBOX (PENDING, HISTORY, COUNT)
 */
export const getPendingApprovals = async (arg1 = {}, arg2, arg3) => {
    const params = normalizeParams(arg1, arg2, arg3)
    try {
        const query = buildQuery(params)
        const response = await api.get(`/api/v1/approvals/pending${query}`)
        return response.data
    } catch (error) {
        if (error?.response?.status === 404 || error?.response?.status === 401) {
            let list = [...mockPendingRequests]
            if (params.search) {
                const s = params.search.toLowerCase()
                list = list.filter(item =>
                    item.document_number.toLowerCase().includes(s) ||
                    item.document_title.toLowerCase().includes(s) ||
                    item.requester.name.toLowerCase().includes(s)
                )
            }
            if (params.document_type) {
                list = list.filter(item => item.document_type === params.document_type)
            }
            return {
                message: 'Pending approvals retrieved successfully (Mock Fallback)',
                data: list,
                meta: {
                    current_page: 1,
                    last_page: 1,
                    from: 1,
                    to: list.length,
                    total: list.length,
                    per_page: 15,
                },
            }
        }
        throw error
    }
}

export const getApprovalHistory = async (arg1 = {}, arg2, arg3) => {
    const params = normalizeParams(arg1, arg2, arg3)
    const query = buildQuery(params)
    const response = await api.get(`/api/v1/approvals/history${query}`)
    return response.data
}

export const getPendingApprovalCount = async (params = {}) => {
    try {
        const queryParams = new URLSearchParams()
        for (const [key, value] of Object.entries(params)) {
            if (value !== undefined && value !== null && value !== '') {
                queryParams.append(key, value)
            }
        }
        const qs = queryParams.toString() ? `?${queryParams.toString()}` : ''
        const response = await api.get(`/api/v1/approvals/count${qs}`, {
            skipGlobalLoader: true,
        })
        return response.data
    } catch (error) {
        if (error?.response?.status === 404 || error?.response?.status === 401) {
            return {
                message: 'Count retrieved (Mock Fallback)',
                count: mockPendingRequests.length,
            }
        }
        return { count: 0 }
    }
}

/**
 * 4. APPROVAL TRACKER (STEPPER & AUDIT TRAIL DATA)
 */
export const getApprovalTracker = async (requestId) => {
    const response = await api.get(`/api/v1/approvals/requests/${requestId}/tracker`)
    return response.data
}

export const getApprovalTrackerByDocument = async (documentType, documentId) => {
    const response = await api.get(`/api/v1/approvals/requests/by-document/${documentType}/${documentId}`)
    return response.data
}

export const getApprovalLifecycle = async (requestId) => {
    try {
        const response = await api.get(`/api/v1/approvals/requests/${requestId}/lifecycle`)
        return response.data
    } catch (error) {
        console.warn('Failed to load approval request lifecycle:', error)
        return null
    }
}

/**
 * 5. APPROVAL DECISIONS & MUTATIONS
 */
export const processApprovalDecision = async (requestId, { decision, notes = '', expected_step_order = null, item_decisions = [] }) => {
    const normalizedDecision = normalizeDecision(decision)
    const payload = {
        decision: normalizedDecision,
        notes,
        expected_step_order,
    }

    if (Array.isArray(item_decisions) && item_decisions.length > 0) {
        payload.item_decisions = item_decisions
    }

    const response = await api.post(`/api/v1/approvals/requests/${requestId}/decision`, payload)
    return response.data
}

export const approveDocument = (requestId, notes = '', expectedStepOrder = null, itemDecisions = []) => {
    return processApprovalDecision(requestId, {
        decision: ApprovalActionType.APPROVE,
        notes,
        expected_step_order: expectedStepOrder,
        item_decisions: itemDecisions,
    })
}

export const rejectDocument = (requestId, notes, expectedStepOrder = null) => {
    return processApprovalDecision(requestId, {
        decision: ApprovalActionType.REJECT,
        notes,
        expected_step_order: expectedStepOrder,
    })
}

export const requestRevisionDocument = (requestId, notes, expectedStepOrder = null) => {
    return processApprovalDecision(requestId, {
        decision: ApprovalActionType.REQUEST_REVISION,
        notes,
        expected_step_order: expectedStepOrder,
    })
}

export const resubmitDocument = async (requestId, payload = {}) => {
    const response = await api.post(`/api/v1/approvals/requests/${requestId}/resubmit`, payload)
    return response.data
}

export const resubmitApprovalRequest = resubmitDocument
