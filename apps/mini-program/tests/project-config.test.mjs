import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createRequester } from "../miniprogram/services/request-core.js";

const readJson = async (relativePath) =>
  JSON.parse(await readFile(new URL(relativePath, import.meta.url), "utf8"));

test("mini program declares TypeScript and required pages", async () => {
  const projectConfig = await readJson("../project.config.json");
  const appConfig = await readJson("../miniprogram/app.json");
  const sitemapConfig = await readJson("../miniprogram/sitemap.json");
  const runtimeConfigSource = await readFile(
    new URL("../miniprogram/config.ts", import.meta.url),
    "utf8",
  );

  assert.equal(projectConfig.compileType, "miniprogram");
  assert.deepEqual(projectConfig.setting.useCompilerPlugins, ["typescript"]);
  assert.equal(projectConfig.setting.urlCheck, false);
  assert.doesNotMatch(runtimeConfigSource, /apiBaseUrl:\s*["']http:\/\/localhost/);
  assert.deepEqual(appConfig.pages, [
    "pages/index/index",
    "pages/projects/projects",
    "pages/dashboard/dashboard",
    "pages/notification-target/notification-target",
    "pages/issue-approval-detail/issue-approval-detail",
    "pages/project-review/project-review",
    "pages/milestone-update/milestone-update",
    "pages/issues/issues",
    "pages/messages/messages",
    "pages/my-tasks/my-tasks",
    "pages/executive-access/executive-access",
    "pages/portfolio/portfolio",
    "pages/portfolio-detail/portfolio-detail",
  ]);
  assert.deepEqual(appConfig.tabBar.list.map((item) => item.pagePath), [
    "pages/projects/projects",
    "pages/issues/issues",
    "pages/messages/messages",
    "pages/my-tasks/my-tasks",
  ]);
  assert.deepEqual(sitemapConfig.rules, [{ action: "disallow", page: "*" }]);
});

test("notification target routes subscribed messages to their matching task", async () => {
  const [targetSource, dashboardSource, dashboardTemplate, appConfig] = await Promise.all([
    readFile(new URL("../miniprogram/pages/notification-target/notification-target.ts", import.meta.url), "utf8"),
    readFile(new URL("../miniprogram/pages/dashboard/dashboard.ts", import.meta.url), "utf8"),
    readFile(new URL("../miniprogram/pages/dashboard/dashboard.wxml", import.meta.url), "utf8"),
    readFile(new URL("../miniprogram/app.json", import.meta.url), "utf8"),
  ]);

  assert.match(appConfig, /pages\/notification-target\/notification-target/);
  assert.match(targetSource, /objectType === "issue"/);
  assert.match(targetSource, /focus_issue_id/);
  assert.match(targetSource, /current_project_code/);
  assert.match(targetSource, /current_project_name/);
  assert.match(targetSource, /focusMilestoneCode/);
  assert.match(dashboardSource, /focusedMilestoneCode/);
  assert.match(dashboardSource, /current_project_id/);
  assert.match(dashboardSource, /current_project_code/);
  assert.match(dashboardSource, /current_project_name/);
  assert.match(dashboardSource, /wx\.pageScrollTo/);
  assert.match(dashboardTemplate, /id="milestone-\{\{item\.code\}\}"/);
});

test("mini program has one canonical developer-tools project root", async () => {
  const config = JSON.parse(await readFile(new URL("../project.config.json", import.meta.url), "utf8"));
  assert.equal(config.miniprogramRoot, "miniprogram/");
  assert.deepEqual(config.setting.useCompilerPlugins, ["typescript"]);
  await assert.rejects(access(new URL("../miniprogram/project.config.json", import.meta.url)));
});

test("mini program provides authenticated API and structured update flows", async () => {
  const apiSource = await readFile(
    new URL("../miniprogram/services/api.ts", import.meta.url),
    "utf8",
  );
  const requestSource = await readFile(
    new URL("../miniprogram/services/request-core.js", import.meta.url),
    "utf8",
  );
  const updateSource = await readFile(
    new URL("../miniprogram/pages/milestone-update/milestone-update.ts", import.meta.url),
    "utf8",
  );
  const messagesSource = await readFile(
    new URL("../miniprogram/pages/messages/messages.ts", import.meta.url),
    "utf8",
  );

  assert.match(apiSource, /from ["']\.\/request-core\.js["']/);
  assert.doesNotMatch(apiSource, /request-core\.mjs/);
  assert.match(requestSource, /Authorization/);
  assert.match(apiSource, /mobile\/auth\/wechat/);
  assert.match(apiSource, /mobile\/messages/);
  assert.match(apiSource, /change-proposals/);
  assert.match(apiSource, /messages\/\$\{messageId\}\/read/);
  assert.match(updateSource, /completed/);
  assert.match(updateSource, /delay/);
  assert.match(apiSource, /requires_confirmation/);
  assert.match(apiSource, /mobile\/subscription-grants/);
  assert.match(messagesSource, /requestSubscribeMessage/);
});

test("invitation requests send only the token and subscription grants only the accepted template", async () => {
  const [configSource, apiSource, messagesSource] = await Promise.all([
    "config.ts", "services/api.ts", "pages/messages/messages.ts",
  ].map((file) => readFile(new URL(`../miniprogram/${file}`, import.meta.url), "utf8")));
  const execute = (source, globals = {}) => {
    const exports = {};
    const compiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText;
    vm.runInNewContext(compiled, { exports, ...globals });
    return exports;
  };
  const { runtimeConfig } = execute(configSource);
  const templateId = runtimeConfig.subscriptionTemplateId;
  const requests = [];
  const { api } = execute(apiSource, {
    require: (name) => name === "../config" ? { runtimeConfig } : { createRequester },
    wx: {
      getStorageSync: () => "session-token",
      request: ({ url, method, data, header, success }) => {
        requests.push({ url, method, data: { ...data }, authorization: header.Authorization });
        success({ statusCode: 200, data: { status: "pending_review" } });
      },
    },
  });

  await api.acceptInvitation("invitation-token");
  assert.deepEqual(requests, [{
    url: `${runtimeConfig.apiBaseUrl}/mobile/invitations/accept`, method: "POST",
    data: { invitation_token: "invitation-token" }, authorization: "Bearer session-token",
  }]);

  let page;
  let permission = "reject";
  execute(messagesSource, {
    require: (name) => name === "../../config" ? { runtimeConfig } : { api },
    Page: (definition) => { page = definition; },
    wx: {
      requestSubscribeMessage: async ({ tmplIds }) => {
        assert.deepEqual([...tmplIds], [templateId]);
        return { [templateId]: permission };
      },
      showToast() {},
    },
  });
  await page.enableReminder();
  assert.equal(requests.length, 1);
  permission = "accept";
  await page.enableReminder();
  assert.deepEqual(requests[1], {
    url: `${runtimeConfig.apiBaseUrl}/mobile/subscription-grants`, method: "POST",
    data: { template_id: templateId }, authorization: "Bearer session-token",
  });

  await api.acceptExecutiveInvitation("executive-token");
  await api.executiveAccess();
  await api.portfolioProjects("closed");
  await api.portfolioProjects("all");
  await api.portfolioProject("project-1");
  await api.updateIssue("issue-1", { description: "更新描述" });
  assert.equal(requests[7].method, "PATCH");
  assert.equal(requests[7].url, `${runtimeConfig.apiBaseUrl}/mobile/issues/issue-1`);
  assert.equal(requests[7].data.description, "更新描述");
  assert.deepEqual(requests.slice(2, 7), [
    { url: `${runtimeConfig.apiBaseUrl}/mobile/executive-access/accept`, method: "POST",
      data: { invitation_token: "executive-token" }, authorization: "Bearer session-token" },
    { url: `${runtimeConfig.apiBaseUrl}/mobile/executive-access`, method: "GET",
      data: {}, authorization: "Bearer session-token" },
    { url: `${runtimeConfig.apiBaseUrl}/mobile/portfolio/projects?status=closed`, method: "GET",
      data: {}, authorization: "Bearer session-token" },
    { url: `${runtimeConfig.apiBaseUrl}/mobile/portfolio/projects?status=all`, method: "GET",
      data: {}, authorization: "Bearer session-token" },
    { url: `${runtimeConfig.apiBaseUrl}/mobile/portfolio/projects/project-1`, method: "GET",
      data: {}, authorization: "Bearer session-token" },
  ]);
  await api.issueStatusProposals("project-1");
  await api.createIssueStatusProposal("project-1", { issue_id: "issue-1", expected_revision: 1, status: "处理中" });
  await api.approveIssueStatusProposal("proposal-1");
  await api.rejectIssueStatusProposal("proposal-1", "原因");
  assert.deepEqual(requests.slice(8).map(({ url, method, data }) => ({ url, method, data })), [
    { url: `${runtimeConfig.apiBaseUrl}/mobile/projects/project-1/issue-status-proposals`, method: "GET", data: {} },
    { url: `${runtimeConfig.apiBaseUrl}/mobile/projects/project-1/issue-status-proposals`, method: "POST", data: { issue_id: "issue-1", expected_revision: 1, status: "处理中" } },
    { url: `${runtimeConfig.apiBaseUrl}/mobile/issue-status-proposals/proposal-1/approve`, method: "POST", data: {} },
    { url: `${runtimeConfig.apiBaseUrl}/mobile/issue-status-proposals/proposal-1/reject`, method: "POST", data: { reason: "原因" } },
  ]);
});

test("issue status submits an approval request", async () => {
  const issues = await readFile(new URL("../miniprogram/pages/issues/issues.ts", import.meta.url), "utf8");
  assert.match(issues, /api\.createIssueStatusProposal/);
});

test("mini program guards form submissions and shows the selected project context", async () => {
  const projectsSource = await readFile(
    new URL("../miniprogram/pages/projects/projects.ts", import.meta.url),
    "utf8",
  );
  const issuesSource = await readFile(
    new URL("../miniprogram/pages/issues/issues.ts", import.meta.url),
    "utf8",
  );
  const issuesTemplate = await readFile(
    new URL("../miniprogram/pages/issues/issues.wxml", import.meta.url),
    "utf8",
  );
  const updateSource = await readFile(
    new URL("../miniprogram/pages/milestone-update/milestone-update.ts", import.meta.url),
    "utf8",
  );

  assert.match(projectsSource, /current_project_name/);
  assert.match(issuesSource, /current_project_name/);
  assert.match(issuesTemplate, /当前项目/);
  assert.match(issuesSource, /if \(this\.data\.creating\) return/);
  assert.match(updateSource, /if \(this\.data\.submitting\) return/);
});

test("mini program supports proposal rejection, issue editing, and subscription guards", async () => {
  const apiSource = await readFile(
    new URL("../miniprogram/services/api.ts", import.meta.url),
    "utf8",
  );
  const dashboardSource = await readFile(
    new URL("../miniprogram/pages/dashboard/dashboard.ts", import.meta.url),
    "utf8",
  );
  const issuesSource = await readFile(
    new URL("../miniprogram/pages/issues/issues.ts", import.meta.url),
    "utf8",
  );
  const messagesSource = await readFile(
    new URL("../miniprogram/pages/messages/messages.ts", import.meta.url),
    "utf8",
  );

  assert.match(apiSource, /rejectProposal/);
  assert.match(dashboardSource, /rejectProposal/);
  assert.match(issuesSource, /editingIssueId/);
  assert.match(issuesSource, /severity/);
  assert.match(issuesSource, /due_date/);
  assert.doesNotMatch(issuesSource, /statusOptions:\s*\[[^\]]*"已关闭"/);
  assert.match(messagesSource, /subscriptionConfigured/);
  assert.match(messagesSource, /replace-with-template-id/);
});

test("mini program exposes read-only project specs, members, and RACI", async () => {
  const apiSource = await readFile(
    new URL("../miniprogram/services/api.ts", import.meta.url),
    "utf8",
  );
  const dashboardTemplate = await readFile(
    new URL("../miniprogram/pages/dashboard/dashboard.wxml", import.meta.url),
    "utf8",
  );
  const reviewSource = await readFile(
    new URL("../miniprogram/pages/project-review/project-review.ts", import.meta.url),
    "utf8",
  );
  const reviewTemplate = await readFile(
    new URL("../miniprogram/pages/project-review/project-review.wxml", import.meta.url),
    "utf8",
  );

  assert.match(apiSource, /projectReview/);
  assert.match(dashboardTemplate, /openProjectReview/);
  assert.match(reviewSource, /product_specs/);
  assert.match(reviewSource, /members/);
  assert.match(reviewSource, /milestones/);
  assert.match(reviewTemplate, /产品规格/);
  assert.match(reviewTemplate, /团队成员/);
  assert.match(reviewTemplate, /RACI/);
  assert.match(reviewTemplate, /bindinput="onSpecKeywordInput"/);
  assert.doesNotMatch(reviewTemplate, /<form|bindsubmit|保存|删除/);
});

test("mini program accepts invitation tokens from links and mini-program code scenes", async () => {
  const indexSource = await readFile(
    new URL("../miniprogram/pages/index/index.ts", import.meta.url),
    "utf8",
  );

  assert.match(indexSource, /options\.invitation/);
  assert.match(indexSource, /options\.scene/);
});

test("mini program pages expose loading and localized presentation states", async () => {
  const templates = await Promise.all(
    ["projects", "dashboard", "project-review", "issues", "messages"].map((page) =>
      readFile(
        new URL(`../miniprogram/pages/${page}/${page}.wxml`, import.meta.url),
        "utf8",
      ),
    ),
  );
  const allTemplates = templates.join("\n");
  const updateTemplate = await readFile(
    new URL("../miniprogram/pages/milestone-update/milestone-update.wxml", import.meta.url),
    "utf8",
  );

  for (const template of templates) assert.match(template, /loading/);
  assert.doesNotMatch(
    allTemplates,
    /\{\{item\.(?:type|severity|created_at)\}\}|item\.plan\.state/,
  );
  assert.doesNotMatch(updateTemplate, /completed 完成|delay 延期/);
});
