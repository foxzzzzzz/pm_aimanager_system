import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as loginHelpers from "../miniprogram/services/login-page.js";

import {
  invitationErrorMessage,
  mobileSessionErrorMessage,
  projectAccessErrorState,
  projectAccessState,
} from "../miniprogram/services/login-page.js";

test("project access state exposes the projects entry for bound users", () => {
  assert.deepEqual(projectAccessState([{ id: "project-1" }]), {
    hasProjects: true,
    projectCount: 1,
    projectAccessChecked: true,
    projectAccessError: false,
  });
  assert.deepEqual(projectAccessState([]), {
    hasProjects: false,
    projectCount: 0,
    projectAccessChecked: true,
    projectAccessError: false,
  });
  assert.deepEqual(projectAccessErrorState(), {
    hasProjects: false,
    projectCount: 0,
    projectAccessChecked: true,
    projectAccessError: true,
  });
});

test("invalid invitation errors use an actionable localized message", () => {
  const expected = "邀请码已使用、已过期或已重新生成";

  assert.equal(invitationErrorMessage(new Error("Invitation not found")), expected);
  assert.equal(invitationErrorMessage(new Error("Request failed: 404")), expected);
  assert.equal(invitationErrorMessage(new Error("手机号不匹配")), "手机号不匹配");
  assert.equal(invitationErrorMessage("unknown"), "操作失败");
});

test("invalid mobile sessions require a fresh login", () => {
  assert.equal(
    mobileSessionErrorMessage(new Error("mobile session is invalid or expired")),
    "登录会话已失效，请重新登录后继续绑定",
  );
  assert.equal(mobileSessionErrorMessage(new Error("other failure")), null);
});

test("login page checks bound projects and exposes their entry", async () => {
  const [source, template, projectsSource, projectsTemplate] = await Promise.all([
    readFile(new URL("../miniprogram/pages/index/index.ts", import.meta.url), "utf8"),
    readFile(new URL("../miniprogram/pages/index/index.wxml", import.meta.url), "utf8"),
    readFile(new URL("../miniprogram/pages/projects/projects.ts", import.meta.url), "utf8"),
    readFile(new URL("../miniprogram/pages/projects/projects.wxml", import.meta.url), "utf8"),
  ]);

  assert.match(source, /refreshProjectAccess/);
  assert.match(source, /await api\.projects\(\)/);
  assert.match(source, /wx\.switchTab\(\{ url: "\/pages\/projects\/projects" \}\)/);
  assert.match(template, /进入我的项目/);
  assert.match(template, /projectAccessChecked && !projectAccessError/);
  assert.match(template, /项目权限加载失败/);
  assert.match(template, /bindtap="refreshProjectAccess"/);
  assert.doesNotMatch(template, /loggedIn && \(!hasProjects/);
  assert.match(projectsTemplate, /加入其他项目/);
  assert.match(projectsSource, /openJoinProject/);
  assert.match(projectsSource, /pages\/index\/index\?mode=join/);
});

test("logged-in users can open the invitation form to join another project", async () => {
  const [source, template] = await Promise.all([
    readFile(new URL("../miniprogram/pages/index/index.ts", import.meta.url), "utf8"),
    readFile(new URL("../miniprogram/pages/index/index.wxml", import.meta.url), "utf8"),
  ]);

  assert.match(source, /joinMode:\s*options\.mode === "join"/);
  assert.match(
    template,
    /projectAccessChecked && !projectAccessError && \(!hasProjects \|\| invitationToken \|\| joinMode\)/,
  );
});

test("the login and binding sources contain no phone collection or request fields", async () => {
  const [source, template, apiSource] = await Promise.all([
    readFile(new URL("../miniprogram/pages/index/index.ts", import.meta.url), "utf8"),
    readFile(new URL("../miniprogram/pages/index/index.wxml", import.meta.url), "utf8"),
    readFile(new URL("../miniprogram/services/api.ts", import.meta.url), "utf8"),
  ]);
  assert.match(template, /bindtap="acceptInvitation">提交绑定申请/);
  assert.match(template, /等待项目经理审核/);
  assert.doesNotMatch(`${source}\n${template}\n${apiSource}`, /getphonenumber|手机号|phone_code|\bphone\b/i);
});

async function pageHarness({ accept = async () => ({ status: "pending_review", project_id: "project-2" }), projects = async () => [] } = {}) {
  const source = await readFile(new URL("../miniprogram/pages/index/index.ts", import.meta.url), "utf8");
  let definition;
  const calls = { requests: [], navigation: [], modals: [], toasts: [], login: [], storage: [] };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    exports: {},
    require: (name) => name.includes("config") ? { runtimeConfig: { useDevelopmentLogin: false } }
      : name.includes("login-page") ? loginHelpers
      : { api: {
        projects,
        login: async (code) => { calls.login.push(code); return { access_token: "session-token" }; },
        acceptInvitation: (...args) => { calls.requests.push(args); return accept(...args); },
      } },
    Page: (value) => { definition = value; },
    wx: {
      login: async () => ({ code: "wechat-login-code" }),
      setStorageSync: (...args) => calls.storage.push(args),
      switchTab: (value) => calls.navigation.push(value),
      showModal: (value) => calls.modals.push(value),
      showToast: (value) => calls.toasts.push(value),
      removeStorageSync() {},
    },
  });
  definition.data = { ...definition.data, loggedIn: true, invitationToken: "invite-1", hasProjects: true, projectCount: 1 };
  definition.setData = (value) => Object.assign(definition.data, value);
  return { page: definition, calls };
}

test("WeChat login uses the login code and restores the old member's project entry", async () => {
  const { page, calls } = await pageHarness({ projects: async () => [{ id: "project-1" }] });
  Object.assign(page.data, { loggedIn: false, hasProjects: false, projectCount: 0 });
  await page.login();
  assert.deepEqual(calls.login, ["wechat-login-code"]);
  assert.deepEqual(calls.storage, [["access_token", "session-token"]]);
  assert.equal(page.data.loggedIn, true);
  assert.equal(page.data.hasProjects, true);
  assert.equal(page.data.projectCount, 1);
  assert.equal(calls.requests.length, 0);
});

test("B submission sends only invitation, stays pending, preserves old access and blocks duplicate taps", async () => {
  let resolve;
  const { page, calls } = await pageHarness({ accept: () => new Promise((done) => { resolve = done; }) });
  const submission = page.acceptInvitation();
  await page.acceptInvitation();
  page.onTokenInput({ detail: { value: "changed-during-submit" } });
  assert.equal(calls.requests.length, 1);
  assert.deepEqual(calls.requests[0], ["invite-1"]);
  assert.equal(page.data.invitationToken, "invite-1");
  resolve({ status: "pending_review", project_id: "project-2" });
  await submission;
  await page.acceptInvitation();
  assert.equal(calls.requests.length, 1);
  assert.equal(page.data.bindingStatus, "pending_review");
  assert.equal(page.data.hasProjects, true);
  assert.equal(page.data.projectCount, 1);
  assert.equal(page.data.busy, false);
  assert.equal(calls.navigation.length, 0);
  page.onTokenInput({ detail: { value: "invite-2" } });
  assert.equal(page.data.bindingStatus, "");
});

test("failed submission clears stale status and busy state, expired session requires login", async () => {
  for (const message of ["Invitation not found", "mobile session is invalid or expired"]) {
    const { page, calls } = await pageHarness({ accept: async () => { throw new Error(message); } });
    page.data.bindingStatus = "bound";
    await page.acceptInvitation();
    assert.equal(page.data.bindingStatus, "");
    assert.equal(page.data.busy, false);
    assert.equal(calls.modals.length, 1);
    assert.equal(calls.navigation.length, 0);
    if (message.includes("session")) assert.equal(page.data.loggedIn, false);
  }
});

test("invitation submission does not navigate on a bound response", async () => {
  const { page, calls } = await pageHarness({ accept: async () => ({ status: "bound" }) });
  await page.acceptInvitation();
  assert.equal(calls.navigation.length, 0);
});

test("approval refresh waits for the requested project and clears pending entry after second-project approval", async () => {
  let approved = false;
  const { page, calls } = await pageHarness({
    projects: async () => approved ? [{ id: "project-1" }, { id: "project-2" }] : [{ id: "project-1" }],
  });
  page.data.joinMode = true;
  await page.acceptInvitation();
  await page.refreshProjectAccess();
  assert.equal(page.data.bindingStatus, "pending_review");
  assert.equal(page.data.pendingProjectId, "project-2");
  assert.equal(page.data.invitationToken, "invite-1");
  approved = true;
  await page.refreshProjectAccess();
  assert.equal(page.data.bindingStatus, "");
  assert.equal(page.data.pendingProjectId, "");
  assert.equal(page.data.invitationToken, "");
  assert.equal(page.data.joinMode, false);
  assert.equal(page.data.hasProjects, true);
  assert.equal(page.data.projectCount, 2);
  assert.equal(calls.navigation.length, 0);
  const template = await readFile(new URL("../miniprogram/pages/index/index.wxml", import.meta.url), "utf8");
  assert.match(template, /bindtap="refreshProjectAccess">刷新项目权限/);
});

test("approval refresh does not clear changed invitation input or restore an expired session", async () => {
  for (const resetSession of [false, true]) {
    let resolve;
    const { page } = await pageHarness({ projects: () => new Promise((done) => { resolve = done; }) });
    await page.acceptInvitation();
    const refresh = page.refreshProjectAccess();
    if (resetSession) page.resetInvalidMobileSession(new Error("mobile session is invalid or expired"));
    else page.onTokenInput({ detail: { value: "invite-3" } });
    resolve([{ id: "project-2" }]);
    await refresh;
    assert.equal(page.data.pendingProjectId, "");
    if (resetSession) {
      assert.equal(page.data.loggedIn, false);
      assert.equal(page.data.hasProjects, false);
    } else assert.equal(page.data.invitationToken, "invite-3");
  }
});
