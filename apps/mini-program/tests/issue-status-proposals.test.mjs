import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../miniprogram/pages/issues/issues.ts", import.meta.url), "utf8");
function setup(api, wx = {}) {
  let page;
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    exports: {}, require: (path) => path.includes("/api") ? { api } : path.includes("presentation") ? { labelSeverity: () => "高", formatDate: () => "日期", formatDateTime: () => "时间" } : { runtimeConfig: {} },
    Page: (value) => { page = value; }, wx: { showToast: () => {}, ...wx },
  });
  page.data = { ...page.data, projectId: "project", issues: [{ id: "issue", revision: 3, status: "待处理", accountable_names: [], consulted_names: [], informed_names: [] }] };
  page.setData = (data) => Object.assign(page.data, data);
  return page;
}
const event = { currentTarget: { dataset: { id: "issue" } } };

function openEdit(page) {
  Object.assign(page.data.issues[0], {
    description: "原描述", impact: "原影响", owner_name: "张三", severity: "high", due_date: "2026-12-01",
  });
  page.scrollToIssueForm = () => {};
  page.editIssue(event);
}

test("dirty edit must be saved before requesting status and retains entered fields", async () => {
  let submissions = 0;
  let message;
  const page = setup({ createIssueStatusProposal: async () => { submissions++; } }, {
    showToast: ({ title }) => { message = title; },
  });
  openEdit(page);
  page.onDescription({ detail: { value: "未保存描述" } });
  await page.submitStatusProposal("issue", "处理中");
  assert.equal(submissions, 0);
  assert.equal(message, "请先保存其他修改，再申请状态变更");
  assert.equal(page.data.description, "未保存描述");
  assert.equal(page.data.formVisible, true);
});

test("successful status application closes a clean edit form", async () => {
  const page = setup({ createIssueStatusProposal: async () => ({ id: "p", issue_id: "issue", status: "pending", proposed_status: "处理中" }) });
  openEdit(page);
  await page.submitStatusProposal("issue", "处理中");
  assert.equal(page.data.formVisible, false);
  assert.equal(page.data.editingIssueId, "");
  assert.equal(page.data.issues[0].pendingStatus, "处理中");
});

test("input entered during status submission remains open and intact", async () => {
  let finish;
  const page = setup({ createIssueStatusProposal: () => new Promise((resolve) => { finish = resolve; }) });
  openEdit(page);
  const pending = page.submitStatusProposal("issue", "处理中");
  page.onImpact({ detail: { value: "提交期间输入" } });
  await page.createIssue();
  assert.equal(page.data.creating, false);
  finish({ id: "p", issue_id: "issue", status: "pending", proposed_status: "处理中" });
  await pending;
  assert.equal(page.data.formVisible, true);
  assert.equal(page.data.impact, "提交期间输入");
  assert.equal(page.data.editingIssueId, "issue");
});

test("start submits an application without changing the effective issue status", async () => {
  let payload;
  const page = setup({
    issues: async () => [{ id: "issue", revision: 3, status: "待处理", accountable_names: [], consulted_names: [], informed_names: [] }],
    projectReview: async () => ({ members: [] }),
    issueStatusProposals: async () => [],
    createIssueStatusProposal: async (_, data) => {
    payload = data; return { id: "proposal", issue_id: "issue", status: "pending", proposed_status: "处理中" };
  } });
  await page.loadIssues();
  assert.equal(page.data.issues[0].pendingStatus, "");
  await page.startIssue(event);
  assert.equal(payload.status, "处理中");
  assert.equal(payload.expected_revision, 3);
  assert.equal(page.data.issues[0].status, "待处理");
  assert.equal(page.data.statusProposals.length, 1);
  assert.equal(page.data.issues[0].pendingStatus, "处理中");
  await page.startIssue(event);
  assert.equal(page.data.statusProposals.length, 1);
});

test("history failure still allows submission with backend uniqueness checks", async () => {
  let submissions = 0;
  const page = setup({ createIssueStatusProposal: async () => { submissions++; return { id: "p" }; } });
  page.data.statusHistoryError = true;
  await page.startIssue(event);
  assert.equal(page.data.issues.length, 1);
  assert.equal(submissions, 1);
});

test("in-flight application result is not appended after switching project", async () => {
  let finish;
  const page = setup({ createIssueStatusProposal: () => new Promise((resolve) => { finish = resolve; }) });
  const pending = page.startIssue(event);
  page.data.projectId = "other";
  finish({ id: "proposal" });
  await pending;
  assert.equal(page.data.statusProposals.length, 0);
});

test("ordinary editing cannot directly write status", () => {
  const update = source.slice(source.indexOf("saved = await api.updateIssue"), source.indexOf("} else {", source.indexOf("saved = await api.updateIssue")));
  assert.doesNotMatch(update, /status:/);
});

test("PM rejection requires a reason, passes the entered reason and refreshes", async () => {
  const dashboardSource = await readFile(new URL("../miniprogram/pages/dashboard/dashboard.ts", import.meta.url), "utf8");
  let page;
  let reason;
  let modalContent = "   ";
  let refreshes = 0;
  vm.runInNewContext(ts.transpileModule(dashboardSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    exports: {}, require: (path) => path.includes("/api") ? { api: { rejectIssueStatusProposal: async (_, value) => { reason = value; } } } : {},
    Page: (value) => { page = value; },
    wx: { showModal: async () => ({ confirm: true, content: modalContent }), showToast: () => {} },
  });
  page.setData = (data) => Object.assign(page.data, data);
  page.loadDashboard = async () => { refreshes++; return true; };
  const reject = { currentTarget: { dataset: { id: "proposal", action: "reject" } } };
  await page.resolveIssueStatusProposal(reject);
  assert.equal(reason, undefined);
  modalContent = " 请补充验证 ";
  await page.resolveIssueStatusProposal(reject);
  assert.equal(reason, "请补充验证");
  assert.equal(refreshes, 1);
  assert.equal(page.data.resolvingIssueProposalId, "");
});

test("status action in Edit submits the selected target through approval", async () => {
  let payload;
  const page = setup({ createIssueStatusProposal: async (_, data) => {
    payload = data;
    return { id: "proposal", issue_id: "issue", status: "pending", proposed_status: data.status };
  } }, { showActionSheet: async ({ itemList }) => {
    assert.equal(itemList.includes("待处理"), false);
    return { tapIndex: itemList.indexOf("待验证") };
  } });
  openEdit(page);
  await page.requestStatusChange({ currentTarget: { dataset: {} } });
  assert.equal(payload.issue_id, "issue");
  assert.equal(payload.status, "待验证");
  assert.equal(payload.expected_revision, 3);
  assert.equal(page.data.issues[0].status, "待处理");
  assert.equal(page.data.issues[0].pendingStatus, "待验证");
});

test("PM approval calls status approval API before reloading dashboard", async () => {
  const dashboardSource = await readFile(new URL("../miniprogram/pages/dashboard/dashboard.ts", import.meta.url), "utf8");
  let page;
  const calls = [];
  vm.runInNewContext(ts.transpileModule(dashboardSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    exports: {}, require: (path) => path.includes("/api") ? { api: {
      approveIssueStatusProposal: async (id) => { calls.push(["approve", id]); },
    } } : {},
    Page: (value) => { page = value; }, wx: { showToast: () => {} },
  });
  page.setData = (data) => Object.assign(page.data, data);
  page.loadDashboard = async () => { calls.push(["reload"]); return true; };
  await page.resolveIssueStatusProposal({ currentTarget: { dataset: { id: "proposal", action: "approve" } } });
  assert.deepEqual(calls, [["approve", "proposal"], ["reload"]]);
  assert.equal(page.data.resolvingIssueProposalId, "");
});
