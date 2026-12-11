import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listInvitations: vi.fn(), createInvitation: vi.fn(), approveInvitation: vi.fn(), revokeInvitation: vi.fn(),
}));
vi.mock("../api", () => ({ executiveAccessApi: mocks }));
import ExecutiveAccessPage from "./ExecutiveAccessPage";

const record = {
  id: "request-123", status: "pending_review", display_name: "预填王总",
  user_id: "wechat-user-42", applicant_display_name: "申请人李总",
  created_at: "2026-12-10T01:00:00Z", invitation_expires_at: "2026-12-17T01:00:00Z",
  accepted_at: "2026-12-10T02:00:00Z", approved_at: null, revoked_at: null,
  created_by_actor_id: "admin", approved_by_actor_id: null, revoked_by_actor_id: null,
};

async function authenticate(token = "executive-secret") {
  fireEvent.change(screen.getByLabelText("高管授权管理员令牌"), { target: { value: token } });
  fireEvent.click(screen.getByRole("button", { name: /验证凭据/ }));
  await screen.findByRole("button", { name: /退出高管授权/ });
}

describe("ExecutiveAccessPage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    sessionStorage.setItem("admin_api_token", "ordinary-admin-secret");
    mocks.listInvitations.mockResolvedValue([record]);
    mocks.createInvitation.mockResolvedValue({ ...record, id: "new-request", status: "invited", invitation_token: "one-time-invite" });
    mocks.approveInvitation.mockResolvedValue({ ...record, status: "active" });
    mocks.revokeInvitation.mockResolvedValue({ ...record, status: "revoked" });
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("requires an explicit dedicated credential and preserves the ordinary Web session on rejection", async () => {
    mocks.listInvitations.mockRejectedValueOnce(Object.assign(new Error("凭据无效"), { status: 403 }));
    render(<ExecutiveAccessPage />);
    expect(mocks.listInvitations).not.toHaveBeenCalled();
    expect(screen.queryByText(record.display_name)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("高管授权管理员令牌"), { target: { value: "ordinary-admin-secret" } });
    fireEvent.click(screen.getByRole("button", { name: /验证凭据/ }));
    await screen.findByText(/凭据无效/);
    expect(screen.queryByText(record.display_name)).not.toBeInTheDocument();
    expect(sessionStorage.getItem("admin_api_token")).toBe("ordinary-admin-secret");
    expect(mocks.listInvitations).toHaveBeenCalledWith("ordinary-admin-secret");
  });

  it("keeps the dedicated credential in component memory and discards it on remount", async () => {
    const view = render(<ExecutiveAccessPage />);
    await authenticate();
    await screen.findByText(record.display_name);
    expect(JSON.stringify(sessionStorage)).not.toContain("executive-secret");
    expect(JSON.stringify(localStorage)).not.toContain("executive-secret");
    expect(sessionStorage.getItem("admin_api_token")).toBe("ordinary-admin-secret");
    view.unmount();
    render(<ExecutiveAccessPage />);
    expect(screen.getByLabelText("高管授权管理员令牌")).toHaveValue("");
    expect(screen.queryByText(record.display_name)).not.toBeInTheDocument();
    expect(mocks.listInvitations).toHaveBeenCalledTimes(1);
  });

  it("shows the one-time invitation only after creation and removes it when dismissed", async () => {
    render(<ExecutiveAccessPage />);
    await authenticate();
    fireEvent.change(screen.getByLabelText("受邀人姓名"), { target: { value: "新高管" } });
    fireEvent.click(screen.getByRole("button", { name: /生成邀请/ }));
    await screen.findByText("one-time-invite");
    expect(mocks.createInvitation).toHaveBeenCalledWith("executive-secret", { display_name: "新高管" });
    expect(JSON.stringify(sessionStorage)).not.toContain("one-time-invite");
    expect(JSON.stringify(localStorage)).not.toContain("one-time-invite");
    expect(screen.getByRole("button", { name: /复制邀请码/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /关闭邀请码/ }));
    await waitFor(() => expect(screen.queryByText("one-time-invite")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /刷新列表/ }));
    await waitFor(() => expect(mocks.listInvitations).toHaveBeenCalledTimes(3));
    expect(screen.queryByText("one-time-invite")).not.toBeInTheDocument();
  });

  it("shows applicant identity and request ID before explicit confirmation", async () => {
    render(<ExecutiveAccessPage />);
    await authenticate();
    await screen.findByText(record.applicant_display_name);
    expect(screen.getByText(record.id)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^确认授权$/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(`申请人：${record.applicant_display_name}`)).toBeInTheDocument();
    expect(within(dialog).getByText(`申请记录ID：${record.id}`)).toBeInTheDocument();
    expect(mocks.approveInvitation).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: /我已核对，确认授权/ }));
    await waitFor(() => expect(mocks.approveInvitation).toHaveBeenCalledWith("executive-secret", record.id));
  });

  it("requires confirmation before revoking active authorization", async () => {
    mocks.listInvitations.mockResolvedValue([{ ...record, status: "active" }]);
    render(<ExecutiveAccessPage />);
    await authenticate();
    fireEvent.click(await screen.findByRole("button", { name: /^撤销授权$/ }));
    expect(mocks.revokeInvitation).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /确认撤销/ }));
    await waitFor(() => expect(mocks.revokeInvitation).toHaveBeenCalledWith("executive-secret", record.id));
  });

  it("prevents duplicate create submissions while the request is pending", async () => {
    let complete!: (value: object) => void;
    mocks.createInvitation.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
    render(<ExecutiveAccessPage />);
    await authenticate();
    fireEvent.change(screen.getByLabelText("受邀人姓名"), { target: { value: "新高管" } });
    const button = screen.getByRole("button", { name: /生成邀请/ });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.createInvitation).toHaveBeenCalledTimes(1));
    expect(button).toBeDisabled();
    await act(async () => complete({ ...record, status: "invited", invitation_token: "one-time-invite" }));
    await screen.findByText("one-time-invite");
  });

  it("clears stale rows after a mutation conflict and offers an actionable refresh", async () => {
    mocks.approveInvitation.mockRejectedValueOnce(Object.assign(new Error("申请状态已变更"), { status: 409 }));
    render(<ExecutiveAccessPage />);
    await authenticate();
    fireEvent.click(await screen.findByRole("button", { name: /^确认授权$/ }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /我已核对，确认授权/ }));
    await screen.findByText(/记录状态已变化/);
    await waitFor(() => expect(screen.queryByRole("button", { name: /^确认授权$/ })).not.toBeInTheDocument());
    mocks.listInvitations.mockResolvedValue([]);
    fireEvent.click(screen.getByRole("button", { name: /刷新列表/ }));
    await waitFor(() => expect(mocks.listInvitations).toHaveBeenCalledTimes(2));
  });

  it("locks repeated approval clicks and reports a network failure with a working retry", async () => {
    let reject!: (reason: Error) => void;
    mocks.approveInvitation.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    render(<ExecutiveAccessPage />);
    await authenticate();
    fireEvent.click(await screen.findByRole("button", { name: /^确认授权$/ }));
    const button = within(await screen.findByRole("dialog")).getByRole("button", { name: /我已核对，确认授权/ });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mocks.approveInvitation).toHaveBeenCalledTimes(1);
    await act(async () => reject(new Error("网络中断，请重试")));
    await screen.findByText("网络中断，请重试");
    expect(screen.queryByText(record.display_name)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^重\s*试$/ }));
    await screen.findByText(record.display_name);
    expect(mocks.listInvitations).toHaveBeenCalledTimes(2);
  });

  it("clears the list and credential when a subsequent request loses authorization", async () => {
    render(<ExecutiveAccessPage />);
    await authenticate();
    await screen.findByText(record.display_name);
    mocks.listInvitations.mockRejectedValueOnce(Object.assign(new Error("expired"), { status: 401 }));
    fireEvent.click(screen.getByRole("button", { name: /刷新列表/ }));
    await screen.findByText(/高管授权凭据无效或权限不足/);
    expect(screen.queryByText(record.display_name)).not.toBeInTheDocument();
    expect(screen.getByLabelText("高管授权管理员令牌")).toHaveValue("");
    expect(sessionStorage.getItem("admin_api_token")).toBe("ordinary-admin-secret");
  });

  it("clears data on logout and ignores a list response that arrives afterwards", async () => {
    let complete!: (value: object[]) => void;
    render(<ExecutiveAccessPage />);
    await authenticate();
    await screen.findByText(record.display_name);
    mocks.listInvitations.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: /刷新列表/ }));
    fireEvent.click(screen.getByRole("button", { name: /退出高管授权/ }));
    await act(async () => complete([record]));
    expect(screen.queryByText(record.display_name)).not.toBeInTheDocument();
    expect(screen.queryByText(record.applicant_display_name)).not.toBeInTheDocument();
    expect(screen.getByLabelText("高管授权管理员令牌")).toHaveValue("");
    expect(sessionStorage.getItem("admin_api_token")).toBe("ordinary-admin-secret");
  });
});
