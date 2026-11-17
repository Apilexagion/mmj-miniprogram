import {request} from './request.js';
export const listAuditLogs=(query,signal)=>request('/admin/audit-logs',{query,signal});
