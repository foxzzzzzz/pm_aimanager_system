export type ExecutiveAccess =
  | { status: "none" }
  | { status: "pending_review" | "active" | "revoked"; id: string };

export type PortfolioStatus = "active" | "closed";

export interface PortfolioProjectSummary {
  project_manager_name: string | null;
  risk_milestones?: PortfolioRiskMilestone[];
  id: string;
  code: string;
  name: string;
  status: PortfolioStatus;
  current_version_number: number;
  business_date: string;
  milestone_total_count: number;
  milestone_completed_count: number;
  milestone_upcoming_count: number;
  milestone_overdue_count: number;
  unresolved_issue_count: number;
}

export interface PortfolioRiskMilestone {
  code: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  risk: "upcoming" | "overdue";
}

export interface PortfolioMilestone {
  code: string;
  name: string;
  state: string | null;
  start_date: string | null;
  end_date: string | null;
  actual_start_date: string | null;
  actual_end_date: string | null;
  risk: "todo" | "upcoming" | "overdue" | "completed";
}

export interface PortfolioIssue {
  id: string;
  description: string;
  status: string;
  severity: Issue["severity"];
  due_date: string;
}

export interface PortfolioProjectDetail extends PortfolioProjectSummary {
  milestones: PortfolioMilestone[];
  issues: PortfolioIssue[];
}

export interface ProjectSummary {
  id: string;
  code: string;
  name: string;
  status: string;
  current_version_number: number;
  business_date: string;
  milestones: Milestone[];
  pending_approval_count: number;
}

export interface Milestone {
  code: string;
  name: string;
  actual_completion: { state: string; start_date: string | null; end_date: string | null };
  plan: { state: string; start_date: string | null; end_date: string | null } | null;
  can_update: boolean;
  can_approve: boolean;
  assignments: Record<"R" | "A" | "C" | "I", string[]>;
}

export interface MobileDashboard {
  project: { id: string; code: string; name: string };
  current_version_number: number;
  business_date: string;
  active_plan_name: string;
  member_name: string;
  is_project_manager: boolean;
  pending_approval_count: number;
  milestones: Milestone[];
}

export interface MyTask extends Milestone {
  kind: "milestone" | "issue";
  task_key: string;
  roles: Array<"R" | "A">;
  risk: "todo" | "upcoming" | "overdue" | "completed";
}

export interface MyTaskProject {
  project: { id: string; code: string; name: string };
  business_date: string;
  member_name: string;
  tasks: MyTask[];
}

export interface ProductSpec {
  row_number: number;
  major_category: string | null;
  category: string | null;
  item: string;
  configuration: string | null;
  core_information: string | null;
  selected_model: string | null;
  notes: string | null;
}

export interface ProjectMember {
  name: string;
  role: string;
  notes: string | null;
}

export interface ReviewMilestone {
  code: string;
  name: string;
  output: string | null;
  schedule: NonNullable<Milestone["plan"]>;
  assignments: Record<"R" | "A" | "C" | "I", string[]>;
}

export interface ProjectReview {
  current_version_number: number;
  document_version: string | null;
  active_plan_name: string | null;
  tbd_count: number;
  product_specs: ProductSpec[];
  members: ProjectMember[];
  milestones: ReviewMilestone[];
}

export interface Issue {
  id: string;
  description: string;
  impact: string;
  owner_name: string;
  accountable_names: string[];
  consulted_names: string[];
  informed_names: string[];
  risk: "todo" | "upcoming" | "overdue" | "completed";
  severity: "low" | "medium" | "high" | "critical";
  due_date: string;
  status: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface IssueCreateProposal {
  id: string;
  project_id: string;
  payload: Omit<Issue, "id" | "risk" | "status" | "revision" | "created_at" | "updated_at">;
  status: "pending" | "approved" | "rejected";
  issue_id: string | null;
  created_at: string;
  createdAtLabel?: string;
}

export interface IssueDeleteProposal {
  id: string;
  project_id: string;
  issue_id: string;
  issue_description: string;
  issue: Issue;
  expected_revision: number;
  reason: string;
  status: "pending" | "approved" | "rejected";
  created_at: string;
  createdAtLabel?: string;
}

export interface ChangeProposal {
  id: string;
  milestone_code: string;
  kind: "completed" | "delay";
  before_value: Milestone["plan"];
  after_value: Milestone["plan"];
  reason: string;
  status: string;
  base_version_number: number;
  created_at: string;
  createdAtLabel?: string;
  is_own_submission: boolean;
  can_resolve: boolean;
  approval_block_reason?: string | null;
}

export interface Message {
  id: string;
  type: string;
  title: string;
  body: string;
  is_read: boolean;
  created_at: string;
}

export interface IssueStatusProposal {
  id: string;
  project_id: string;
  issue_id: string;
  issue_description: string;
  original_status: string;
  proposed_status: string;
  expected_revision: number;
  status: "pending" | "approved" | "rejected";
  resolution_reason: string | null;
  is_stale: boolean;
  created_at: string;
}
