import type {
  AuditLog,
  ChangeProposal,
  Dashboard,
  EditableProjectData,
  ExecutiveInvitation,
  ExecutiveInvitationCreateResult,
  ImportRecord,
  Issue,
  IssueCreateProposal,
  IssueDeleteProposal,
  MemberBinding,
  MemberInvitation,
  NotificationDelivery,
  OperationalStatus,
  Project,
  ProjectChangeSet,
  ProjectDataOperation,
  ProjectImportCreateResult,
  ProjectReview,
  ProjectVersion,
  RetrospectiveOptions,
  RetrospectiveReport,
  RetrospectiveReview,
} from "./types";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:18000/api/v1";
const TOKEN_KEY = "admin_api_token";

export function setAdminToken(token: string) {
  sessionStorage.setItem(TOKEN_KEY, token);
}

export function clearAdminToken() {
  sessionStorage.removeItem(TOKEN_KEY);
}

export function hasAdminToken() {
  return Boolean(sessionStorage.getItem(TOKEN_KEY));
}

function requestKey(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`;
}

async function request<T>(path: string, options: RequestInit = {}, token = sessionStorage.getItem(TOKEN_KEY)): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: unknown } | null;
    const detail = payload?.detail;
    const message =
      typeof detail === "string"
        ? detail
        : detail && typeof detail === "object" && "message" in detail
          ? String(detail.message)
          : "请求失败，请稍后重试";
    throw Object.assign(new Error(message), { status: response.status });
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

export const executiveAccessApi = {
  listInvitations: (token: string) =>
    request<ExecutiveInvitation[]>("/executive-access/invitations", {}, token),
  createInvitation: (token: string, payload: { display_name: string }) =>
    request<ExecutiveInvitationCreateResult>("/executive-access/invitations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }, token),
  approveInvitation: (token: string, invitationId: string) =>
    request<ExecutiveInvitation>(`/executive-access/invitations/${invitationId}/approve`, {
      method: "POST",
    }, token),
  revokeInvitation: (token: string, invitationId: string) =>
    request<ExecutiveInvitation>(`/executive-access/invitations/${invitationId}/revoke`, {
      method: "POST",
    }, token),
};

export const api = {
  retrospectiveOptions: (projectId: string) => request<RetrospectiveOptions>(`/projects/${projectId}/retrospective-options`),
  listRetrospectives: (projectId: string) => request<RetrospectiveReport[]>(`/projects/${projectId}/retrospectives`),
  getRetrospective: (reportId: string) => request<RetrospectiveReport>(`/retrospectives/${reportId}`),
  createRetrospective: (projectId: string, payload: { baseline_version_number?: number; baseline_plan_name?: string; supersedes_report_id?: string }) =>
    request<RetrospectiveReport>(`/projects/${projectId}/retrospectives`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Idempotency-Key": requestKey("retrospective") }, body: JSON.stringify(payload),
    }),
  updateRetrospective: (reportId: string, payload: RetrospectiveReview & { expected_revision: number }) =>
    request<RetrospectiveReport>(`/retrospectives/${reportId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json", "X-Idempotency-Key": requestKey("retrospective-review") }, body: JSON.stringify(payload),
    }),
  confirmRetrospective: (reportId: string, expectedRevision: number) =>
    request<RetrospectiveReport>(`/retrospectives/${reportId}/confirm`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Idempotency-Key": requestKey("retrospective-confirm") }, body: JSON.stringify({ expected_revision: expectedRevision }),
    }),
  listProjects: () => request<Project[]>("/projects"),
  createProject: (payload: { code: string; name: string }) =>
    request<Project>("/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": requestKey("project"),
      },
      body: JSON.stringify(payload),
    }),
  updateProject: (projectId: string, payload: { code: string; name: string }) =>
    request<Project>(`/projects/${projectId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": requestKey("project-update"),
      },
      body: JSON.stringify(payload),
    }),
  deleteProject: (projectId: string) =>
    request<void>(`/projects/${projectId}`, {
      method: "DELETE",
      headers: { "X-Idempotency-Key": requestKey("project-delete") },
    }),
  dashboard: (projectId: string) => request<Dashboard>(`/projects/${projectId}/dashboard`),
  projectReview: (projectId: string) =>
    request<ProjectReview>(`/projects/${projectId}/review`),
  projectEditableData: (projectId: string) =>
    request<EditableProjectData>(`/projects/${projectId}/editable-data`),
  createProjectChangeSet: (
    projectId: string,
    payload: {
      base_version_number: number;
      reason: string;
      operations: ProjectDataOperation[];
    },
  ) =>
    request<ProjectChangeSet>(`/projects/${projectId}/change-sets`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": requestKey("project-change-set"),
      },
      body: JSON.stringify(payload),
    }),
  publishProjectChangeSet: (changeSetId: string, expectedVersion: number) =>
    request<ProjectVersion>(`/change-sets/${changeSetId}/publish`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": requestKey("project-change-set-publish"),
      },
      body: JSON.stringify({ expected_project_version: expectedVersion }),
    }),
  cancelProjectChangeSet: (changeSetId: string) =>
    request<ProjectChangeSet>(`/change-sets/${changeSetId}/cancel`, {
      method: "POST",
      headers: { "X-Idempotency-Key": requestKey("project-change-set-cancel") },
    }),
  uploadImport: (projectId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<ImportRecord>(`/projects/${projectId}/imports`, {
      method: "POST",
      headers: { "X-Idempotency-Key": requestKey("import") },
      body: form,
    });
  },
  createProjectFromImport: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<ProjectImportCreateResult>("/imports", {
      method: "POST",
      headers: { "X-Idempotency-Key": requestKey("project-import") },
      body: form,
    });
  },
  publishImport: (record: ImportRecord) =>
    request<ProjectVersion>(`/imports/${record.id}/publish`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": requestKey("publish"),
      },
      body: JSON.stringify({ expected_project_version: record.base_version_number }),
    }),
  listVersions: (projectId: string) =>
    request<ProjectVersion[]>(`/projects/${projectId}/versions`),
  listIssues: (projectId: string) => request<Issue[]>(`/projects/${projectId}/issues`),
  listIssueCreateProposals: (projectId: string) =>
    request<IssueCreateProposal[]>(`/projects/${projectId}/issue-create-proposals`),
  approveIssueCreateProposal: (proposalId: string) =>
    request<IssueCreateProposal>(`/issue-create-proposals/${proposalId}/approve`, {
      method: "POST",
      headers: { "X-Idempotency-Key": requestKey("issue-create-approve") },
    }),
  rejectIssueCreateProposal: (proposalId: string, reason: string) =>
    request<IssueCreateProposal>(`/issue-create-proposals/${proposalId}/reject`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": requestKey("issue-create-reject"),
      },
      body: JSON.stringify({ reason }),
    }),
  listIssueDeleteProposals: (projectId: string) =>
    request<IssueDeleteProposal[]>(`/projects/${projectId}/issue-delete-proposals`),
  approveIssueDeleteProposal: (proposalId: string) =>
    request<IssueDeleteProposal>(`/issue-delete-proposals/${proposalId}/approve`, {
      method: "POST",
      headers: { "X-Idempotency-Key": requestKey("issue-delete-approve") },
    }),
  rejectIssueDeleteProposal: (proposalId: string, reason: string) =>
    request<IssueDeleteProposal>(`/issue-delete-proposals/${proposalId}/reject`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": requestKey("issue-delete-reject"),
      },
      body: JSON.stringify({ reason }),
    }),
  createIssue: (
    projectId: string,
    payload: {
      description: string;
      impact: string;
      owner_name: string;
      accountable_names: string[];
      consulted_names: string[];
      informed_names: string[];
      severity: string;
      due_date: string;
    },
  ) =>
    request<IssueCreateProposal>(`/projects/${projectId}/issues`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": requestKey("issue"),
      },
      body: JSON.stringify(payload),
    }),
  updateIssue: (
    issueId: string,
    payload: {
      expected_revision: number;
      description?: string;
      impact?: string;
      owner_name?: string;
      accountable_names?: string[];
      consulted_names?: string[];
      informed_names?: string[];
      severity?: string;
      due_date?: string;
      status?: string;
    },
  ) =>
    request<IssueDeleteProposal>(`/issues/${issueId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": requestKey("issue-update"),
      },
      body: JSON.stringify(payload),
    }),
  deleteIssue: (issueId: string, expectedRevision: number, reason: string) =>
    request<Issue>(`/issues/${issueId}`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": requestKey("issue-delete"),
      },
      body: JSON.stringify({ expected_revision: expectedRevision, reason }),
    }),
  listAuditLogs: (projectId: string) =>
    request<AuditLog[]>(`/projects/${projectId}/audit-logs`),
  listMemberBindings: (projectId: string) =>
    request<MemberBinding[]>(`/projects/${projectId}/member-bindings`),
  createMemberInvitation: (
    projectId: string,
    payload: { member_name: string; expected_phone?: string },
  ) =>
    request<MemberInvitation>(
      `/projects/${projectId}/member-invitations`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": requestKey("member-invitation"),
        },
        body: JSON.stringify(payload),
      },
    ),
  approveMemberBinding: (bindingId: string) =>
    request<MemberBinding>(`/member-bindings/${bindingId}/approve`, {
      method: "POST",
      headers: { "X-Idempotency-Key": requestKey("binding-approve") },
    }),
  listChangeProposals: (projectId: string) =>
    request<ChangeProposal[]>(`/projects/${projectId}/change-proposals`),
  approveChangeProposal: (proposal: ChangeProposal) =>
    request<ProjectVersion>(`/change-proposals/${proposal.id}/approve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": requestKey("proposal-approve"),
      },
      body: JSON.stringify({ expected_project_version: proposal.base_version_number }),
    }),
  rejectChangeProposal: (proposalId: string, reason: string) =>
    request<ChangeProposal>(`/change-proposals/${proposalId}/reject`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": requestKey("proposal-reject"),
      },
      body: JSON.stringify({ reason }),
    }),
  listNotifications: (projectId?: string) =>
    request<NotificationDelivery[]>(
      `/notifications${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ""}`,
    ),
  runNotificationScan: (kind: "daily" | "weekly", businessDate?: string) =>
    request<{ created: number; skipped: number }>(`/notifications/scans/${kind}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ business_date: businessDate ?? null }),
    }),
  retryNotification: (deliveryId: string) =>
    request<{ status: string }>(`/notifications/${deliveryId}/retry`, { method: "POST" }),
  operationsStatus: () => request<OperationalStatus>("/operations/status"),
};
