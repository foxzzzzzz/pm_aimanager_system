import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as loginPage from "../miniprogram/services/login-page.js";

async function setup(name, api, initialStorage = {}) {
  const source = await readFile(new URL(`../miniprogram/pages/${name}/${name}.ts`, import.meta.url), "utf8");
  let page;
  const storage = new Map(Object.entries({ access_token: "session", ...initialStorage }));
  const navigation = [];
  const writes = [];
  const clipboard = [];
  const wx = {
    getStorageSync: (key) => storage.get(key),
    setStorageSync: (key, value) => { writes.push(key); storage.set(key, value); },
    removeStorageSync: (key) => storage.delete(key),
    navigateTo: ({ url }) => navigation.push(url),
    redirectTo: ({ url }) => navigation.push(url),
    reLaunch: ({ url }) => navigation.push(url),
    switchTab: ({ url }) => navigation.push(url),
    showToast: () => {},
    setClipboardData: ({ data }) => clipboard.push(data),
    stopPullDownRefresh: () => {},
    pageScrollTo: () => {},
  };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    exports: {},
    require: (path) => {
      if (path.includes("/api")) return { api };
      if (path.endsWith("login-page")) return loginPage;
      if (path.endsWith("config")) return { runtimeConfig: {} };
      throw new Error(`Unexpected dependency: ${path}`);
    },
    Page: (value) => { page = value; }, wx,
  });
  page.data = structuredClone(page.data);
  page.setData = (data) => Object.assign(page.data, data);
  return { page, storage, navigation, writes, clipboard };
}

const statusError = (status, message = "请求失败") => Object.assign(new Error(message), { status });
const deferred = () => {
  let resolve;
  const promise = new Promise((finish) => { resolve = finish; });
  return { promise, resolve };
};

async function checkedAccess(api) {
  const result = await setup("executive-access", api);
  result.page.visible = true;
  await result.page.refreshAccess();
  return result;
}

test("claim is single-flight, clears invitation, and exposes pending request ID for administrators", async () => {
  const post = deferred();
  const claims = [];
  const { page, clipboard, navigation } = await checkedAccess({
    executiveAccess: async () => ({ status: "none" }),
    acceptExecutiveInvitation: (token) => { claims.push(token); return post.promise; },
  });
  page.onTokenInput({ detail: { value: " invitation " } });
  const pending = page.apply();
  await page.apply();
  assert.equal(page.data.invitationToken, "");
  assert.deepEqual(claims, ["invitation"]);
  post.resolve({ status: "pending_review", id: "request-1" });
  await pending;
  page.copyRequestId();
  page.openPortfolio();
  assert.equal(page.data.accessStatus, "pending_review");
  assert.deepEqual(clipboard, ["request-1"]);
  assert.equal(navigation.length, 0);
});

test("invalid invitation is explained; lost claim response reconciles to existing application", async () => {
  for (const recovered of [false, true]) {
    let reads = 0;
    const { page } = await checkedAccess({
      executiveAccess: async () => ++reads > 1 && recovered
        ? { status: "pending_review", id: "recovered" } : { status: "none" },
      acceptExecutiveInvitation: async () => { throw statusError(404); },
    });
    page.onTokenInput({ detail: { value: "invitation" } });
    await page.apply();
    assert.equal(reads, 2);
    assert.equal(page.data.busy, false);
    assert.equal(page.data.checked, true);
    if (recovered) {
      assert.equal(page.data.requestId, "recovered");
      assert.equal(page.data.errorMessage, "");
    } else {
      assert.match(page.data.errorMessage, /邀请码无效/);
    }
  }
});

test("active access opens portfolio, while forbidden access preserves the login session", async () => {
  const active = await checkedAccess({ executiveAccess: async () => ({ status: "active", id: "grant" }) });
  active.page.openPortfolio();
  assert.deepEqual(active.navigation, ["/pages/portfolio/portfolio"]);
  for (const status of [401, 403]) {
    const { page, storage, navigation } = await checkedAccess({ executiveAccess: async () => { throw statusError(status); } });
    assert.equal(storage.has("access_token"), status === 403);
    assert.equal(navigation.length, status === 401 ? 1 : 0);
    assert.equal(page.data.checked, false);
  }
});

test("hiding access page invalidates old responses and onShow refreshes access", async () => {
  const old = deferred();
  let calls = 0;
  const { page } = await setup("executive-access", {
    executiveAccess: () => ++calls === 1 ? old.promise : Promise.resolve({ status: "revoked", id: "revoked" }),
  });
  page.onShow();
  page.onHide();
  page.onShow();
  await new Promise(setImmediate);
  old.resolve({ status: "active", id: "stale" });
  await new Promise(setImmediate);
  assert.equal(calls, 2);
  assert.equal(page.data.accessStatus, "revoked");
  assert.equal(page.data.requestId, "revoked");
});

test("unconfirmed claim cannot be repeated until access reconciliation succeeds", async () => {
  let reads = 0;
  let claims = 0;
  const { page } = await checkedAccess({
    executiveAccess: async () => { if (++reads > 1) throw new Error("offline"); return { status: "none" }; },
    acceptExecutiveInvitation: async () => { claims++; throw new Error("offline"); },
  });
  page.onTokenInput({ detail: { value: "invitation" } });
  await page.apply();
  assert.match(page.data.errorMessage, /刷新授权状态/);
  page.onTokenInput({ detail: { value: "invitation" } });
  await page.apply();
  assert.equal(claims, 1);
  assert.equal(page.data.checked, false);
});

test("portfolio reads all summaries once and filters status without member-project storage", async () => {
  const statuses = [];
  const { page, writes, navigation } = await setup("portfolio", {
    portfolioProjects: async (status) => { statuses.push(status); return [{ id: "active/id", name: "Active", status: "active" }, { id: "closed/id", name: "Closed", status: "closed" }]; },
  });
  await page.onShow();
  assert.equal(page.data.projects[0].id, "active/id");
  page.selectStatus({ detail: { value: "2" } });
  await new Promise(setImmediate);
  assert.equal(page.data.projects[0].id, "closed/id");
  page.openProject({ currentTarget: { dataset: { id: "closed/id" } } });
  assert.deepEqual(statuses, ["all"]);
  assert.deepEqual(writes, []);
  assert.match(navigation[0], /portfolio-detail\?projectId=closed%2Fid/);
});

test("portfolio empty, network failure and revoked access clear cached projects", async () => {
  let failure;
  let projects = [{ id: "project", status: "active" }];
  const { page, storage } = await setup("portfolio", {
    portfolioProjects: async () => { if (failure) throw failure; return projects; },
  });
  await page.onShow();
  assert.equal(page.data.projects.length, 1);
  projects = [];
  await page.onShow();
  assert.equal(page.data.projects.length, 0);
  assert.equal(page.data.error, "");
  for (const [error, expected] of [[new Error("offline"), "network"], [statusError(403), "forbidden"]]) {
    page.data.projects = [{ id: "cached" }];
    failure = error;
    await page.onShow();
    assert.equal(page.data.projects.length, 0);
    assert.equal(page.data.error, expected);
    assert.equal(page.data.loading, false);
    assert.equal(storage.get("access_token"), "session");
  }
});

test("portfolio ignores a response completed after hiding and refreshes on return", async () => {
  const old = deferred();
  let calls = 0;
  const { page } = await setup("portfolio", {
    portfolioProjects: () => ++calls === 1 ? old.promise : Promise.resolve([{ id: "fresh", status: "active" }]),
  });
  const pending = page.onShow();
  page.onHide();
  assert.equal(page.data.projects.length, 0);
  await page.onShow();
  old.resolve([{ id: "stale" }]);
  await pending;
  assert.equal(page.data.projects[0].id, "fresh");
});

test("portfolio detail loads the requested summary without selecting a member project, then clears on revocation", async () => {
  const ids = [];
  let revoked = false;
  const { page, writes, storage } = await setup("portfolio-detail", {
    portfolioProject: async (id) => {
      ids.push(id);
      if (revoked) throw statusError(403);
      return { id, name: "Published project", milestones: [], issues: [] };
    },
  }, { current_project_id: "member-project" });
  page.onLoad({ projectId: "executive-project" });
  await page.onShow();
  assert.equal(page.data.project.id, "executive-project");
  assert.deepEqual(writes, []);
  assert.equal(storage.get("current_project_id"), "member-project");
  revoked = true;
  await page.onShow();
  assert.equal(page.data.project, null);
  assert.equal(page.data.error, "forbidden");
  assert.deepEqual(ids, ["executive-project", "executive-project"]);
});

test("portfolio detail distinguishes missing project, network failure and expired session", async () => {
  for (const [status, expected] of [[404, "unavailable"], [500, "network"], [401, ""]]) {
    const { page, storage, navigation } = await setup("portfolio-detail", {
      portfolioProject: async () => { throw statusError(status); },
    });
    page.onLoad({ projectId: "project" });
    await page.onShow();
    assert.equal(page.data.project, null);
    assert.equal(page.data.error, expected);
    assert.equal(storage.has("access_token"), status !== 401);
    assert.equal(navigation.length, status === 401 ? 1 : 0);
  }
});

test("portfolio late unauthorized responses cannot log out a replacement session", async () => {
  for (const name of ["portfolio", "portfolio-detail"]) {
    let reject;
    const pending = new Promise((_, fail) => { reject = fail; });
    const { page, storage, navigation } = await setup(name, {
      portfolioProjects: () => pending,
      portfolioProject: () => pending,
    });
    if (name === "portfolio-detail") page.onLoad({ projectId: "project" });
    const loading = page.onShow();
    page.onHide();
    storage.set("access_token", "new-session");
    reject(statusError(401));
    await loading;
    assert.equal(storage.get("access_token"), "new-session");
    assert.equal(navigation.length, 0);
  }
});

test("portfolio detail template only exposes published summary fields and has no mutation controls", async () => {
  const template = await readFile(new URL("../miniprogram/pages/portfolio-detail/portfolio-detail.wxml", import.meta.url), "utf8");
  assert.match(template, /project\.milestones/);
  assert.match(template, /project\.issues/);
  assert.match(template, /暂无里程碑/);
  assert.match(template, /暂无问题/);
  assert.doesNotMatch(template, /owner_name|accountable|consulted|informed|phone|email|attachment|audit|proposal|revision|member/i);
  const handlers = [...template.matchAll(/bindtap="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(handlers.every((name) => ["loadProject", "openExecutiveAccess"].includes(name)));
});

const expiredSessionError = () => statusError(403, "mobile session is invalid or expired");

const riskProject = (id, overdue = 1, upcoming = 1) => ({
  id, code: id, name: `项目 ${id}`, status: "active",
  milestone_overdue_count: overdue, milestone_upcoming_count: upcoming,
});
const riskMilestone = (code, risk, state = "scheduled") => ({
  code, name: `${code} 完整里程碑名称`, risk, state,
  start_date: "2026-12-01", end_date: "2026-12-11",
});

test("batch risk nodes retain full names and dates and closed cards omit them", async () => {
  const milestones = [riskMilestone("overdue", "overdue"), riskMilestone("upcoming", "upcoming")];
  const {page} = await setup("portfolio", {portfolioProjects: async () => [{...riskProject("a"), risk_milestones: milestones}, {...riskProject("b"), status: "closed", risk_milestones: milestones}]});
  await page.onShow();
  assert.equal(page.data.projects[0].overdueMilestones[0].name, milestones[0].name);
  assert.equal(page.data.projects[0].upcomingMilestones[0].end_date, milestones[1].end_date);
  await page.selectStatus({detail:{value:"2"}});
  assert.equal(page.data.projects[0].overdueMilestones.length, 0);
});

test("risk template exposes full names and both planned dates", async () => {
  const template = await readFile(new URL("../miniprogram/pages/portfolio/portfolio.wxml", import.meta.url), "utf8");
  assert.equal([...template.matchAll(/\{\{milestone\.name\}\}/g)].length, 2);
  assert.equal([...template.matchAll(/milestone\.start_date/g)].length, 2);
  assert.equal([...template.matchAll(/milestone\.end_date/g)].length, 2);
});

test("expired mobile session 403 redirects all executive pages to login", async () => {
  for (const name of ["executive-access", "portfolio", "portfolio-detail"]) {
    const fail = async () => { throw expiredSessionError(); };
    const { page, storage, navigation } = await setup(name, {
      executiveAccess: fail, portfolioProjects: fail, portfolioProject: fail,
    });
    if (name === "portfolio-detail") page.onLoad({ projectId: "project" });
    if (name === "executive-access") {
      page.visible = true;
      await page.refreshAccess();
    } else await page.onShow();
    assert.equal(storage.has("access_token"), false, name);
    assert.deepEqual(navigation, ["/pages/index/index"], name);
  }
});

test("expired session during invitation claim or reconciliation returns to login", async () => {
  for (const duringClaim of [true, false]) {
    let reads = 0;
    const { page, storage, navigation } = await checkedAccess({
      executiveAccess: async () => {
        if (++reads > 1) throw expiredSessionError();
        return { status: "none" };
      },
      acceptExecutiveInvitation: async () => { throw duringClaim ? expiredSessionError() : new Error("offline"); },
    });
    page.onTokenInput({ detail: { value: "invitation" } });
    await page.apply();
    assert.equal(storage.has("access_token"), false);
    assert.deepEqual(navigation, ["/pages/index/index"]);
    assert.equal(reads, duringClaim ? 1 : 2);
  }
});

test("late expired-session 403 cannot log out a replacement session", async () => {
  for (const name of ["executive-access", "portfolio", "portfolio-detail"]) {
    let reject;
    const pending = new Promise((_, fail) => { reject = fail; });
    const { page, storage, navigation } = await setup(name, {
      executiveAccess: () => pending, portfolioProjects: () => pending, portfolioProject: () => pending,
    });
    if (name === "portfolio-detail") page.onLoad({ projectId: "project" });
    page.visible = true;
    const loading = name === "executive-access" ? page.refreshAccess() : page.onShow();
    storage.set("access_token", "new-session");
    reject(expiredSessionError());
    await loading;
    assert.equal(storage.get("access_token"), "new-session", name);
    assert.deepEqual(navigation, [], name);
  }
});
const filterProjects = [
  { ...riskProject("s99", 0, 0), name: "S99 智能终端", code: "S99", project_manager_name: "王磊" },
  { ...riskProject("b06", 0, 0), name: "B-06 真机验收", code: "B06-20261118", project_manager_name: "张敏" },
  { ...riskProject("closed", 0, 0), status: "closed", name: "已完成研发", code: "C01", project_manager_name: "张敏" },
  { ...riskProject("missing", 0, 0), name: "旧项目", code: "OLD", project_manager_name: null },
];
const chooseStatus = (page, value) => page.selectStatus({ detail: { value: String(page.data.statusOptions.findIndex(option => option.value === value)) } });
const chooseManager = (page, name) => page.selectManager({ detail: { value: String(page.data.managerOptions.indexOf(name)) } });
const ids = page => Array.from(page.data.projects, project => project.id);

test("portfolio filters names and codes ignoring case and outer whitespace, and combines manager and status", async () => {
  const requests = [];
  const { page } = await setup("portfolio", {
    portfolioProjects: async status => { requests.push(status); return filterProjects; },
  });
  await page.onShow();
  assert.deepEqual(ids(page), ["s99", "b06", "missing"]);
  assert.equal(page.data.status, "active");
  assert.deepEqual(Array.from(page.data.managerOptions).sort(), ["全部项目经理", "张敏", "王磊"].sort());
  page.onKeywordInput({ detail: { value: "  b06-2026  " } });
  assert.deepEqual(ids(page), ["b06"]);
  page.onKeywordInput({ detail: { value: "真机" } });
  assert.deepEqual(ids(page), ["b06"]);
  chooseManager(page, "王磊");
  assert.deepEqual(ids(page), []);
  chooseManager(page, "张敏");
  assert.deepEqual(ids(page), ["b06"]);
  chooseStatus(page, "closed");
  assert.deepEqual(ids(page), []);
  page.clearKeyword();
  assert.deepEqual(ids(page), ["closed"]);
  chooseStatus(page, "all");
  assert.deepEqual(ids(page), ["b06", "closed"]);
  assert.deepEqual(requests, ["all"]);
  page.resetFilters();
  assert.deepEqual(ids(page), ["s99", "b06", "missing"]);
  assert.equal(page.data.keyword, "");
  assert.equal(page.data.managerName, "");
  assert.equal(page.data.status, "active");
});

test("portfolio retains filters on detail return and refresh, using refreshed formal manager names", async () => {
  let projects = filterProjects;
  const { page } = await setup("portfolio", { portfolioProjects: async () => projects });
  await page.onShow();
  chooseStatus(page, "all");
  chooseManager(page, "张敏");
  page.onKeywordInput({ detail: { value: "真机" } });
  page.openProject({ currentTarget: { dataset: { id: "b06" } } });
  page.onHide();
  assert.deepEqual(ids(page), []);
  await page.onShow();
  assert.equal(page.data.status, "all");
  assert.equal(page.data.managerName, "张敏");
  assert.equal(page.data.keyword, "真机");
  assert.deepEqual(ids(page), ["b06"]);
  projects = filterProjects.map(project => project.id === "b06" ? { ...project, project_manager_name: "王磊" } : project);
  await page.onPullDownRefresh();
  assert.equal(page.data.managerName, "张敏");
  assert.deepEqual(ids(page), []);
  page.clearKeyword();
  assert.deepEqual(ids(page), ["closed"]);
});

test("revoked and expired portfolio cannot restore cached projects or manager names through filters", async () => {
  for (const expired of [false, true]) {
    let failure;
    const { page, storage } = await setup("portfolio", {
      portfolioProjects: async () => { if (failure) throw failure; return filterProjects; },
    });
    await page.onShow();
    failure = expired ? expiredSessionError() : statusError(403);
    await page.onPullDownRefresh();
    page.resetFilters();
    page.clearKeyword();
    chooseStatus(page, "all");
    page.onKeywordInput({ detail: { value: "S99" } });
    assert.deepEqual(ids(page), []);
    assert.deepEqual(Array.from(page.data.managerOptions), ["全部项目经理"]);
    assert.equal(storage.has("access_token"), !expired);
  }
});

test("portfolio filter template binds searchable sticky filters, result count and empty reset", async () => {
  const template = await readFile(new URL("../miniprogram/pages/portfolio/portfolio.wxml", import.meta.url), "utf8");
  const styles = await readFile(new URL("../miniprogram/pages/portfolio/portfolio.wxss", import.meta.url), "utf8");
  assert.match(template, /搜索项目名称或编号/);
  for (const handler of ["onKeywordInput", "clearKeyword", "selectManager", "selectStatus", "resetFilters"]) {
    assert.match(template, new RegExp('(?:bindinput|bindtap|bindchange|catchtap)="' + handler + '"'));
  }
  assert.match(template, /project_manager_name/);
  assert.match(template, /projects\.length/);
  assert.match(styles, /position:\s*sticky/);
});

test("portfolio keeps selected manager when latest formal projects no longer use that name", async () => {
  let projects = filterProjects;
  const { page } = await setup("portfolio", { portfolioProjects: async () => projects });
  await page.onShow();
  await chooseManager(page, "王磊");
  projects = filterProjects.filter(project => project.project_manager_name !== "王磊");
  await page.onPullDownRefresh();
  assert.equal(page.data.managerName, "王磊");
  assert.deepEqual(ids(page), []);
  assert.ok(page.data.managerOptions.includes("王磊"));
  await page.resetFilters();
  assert.equal(page.data.managerOptions.includes("王磊"), false);
  assert.deepEqual(ids(page), ["b06", "missing"]);
});

test("switching account while filtering discards previous session projects and managers", async () => {
  let projects = filterProjects;
  const calls = [];
  const { page, storage } = await setup("portfolio", {
    portfolioProjects: async status => { calls.push(status); return projects; },
  });
  await page.onShow();
  await chooseManager(page, "王磊");
  storage.set("access_token", "replacement-session");
  projects = [{ ...riskProject("new", 0, 0), project_manager_name: "新经理" }];
  await page.resetFilters();
  assert.deepEqual(ids(page), ["new"]);
  assert.deepEqual(Array.from(page.data.managerOptions), ["全部项目经理", "新经理"]);
  assert.deepEqual(calls, ["all", "all"]);
});

test("returning after an account switch resets old filters and shows only the new account projects", async () => {
  let projects = filterProjects;
  const { page, storage } = await setup("portfolio", { portfolioProjects: async () => projects });
  await page.onShow();
  await chooseManager(page, "张敏");
  await chooseStatus(page, "closed");
  await page.onKeywordInput({ detail: { value: "已完成研发" } });
  assert.deepEqual(ids(page), ["closed"]);
  page.onHide();
  storage.set("access_token", "replacement-session");
  projects = [{ ...riskProject("new", 0, 0), project_manager_name: "新经理" }];
  await page.onShow();
  assert.equal(page.data.keyword, "");
  assert.equal(page.data.managerName, "");
  assert.equal(page.data.status, "active");
  assert.equal(page.data.statusIndex, 1);
  assert.deepEqual(Array.from(page.data.managerOptions), ["全部项目经理", "新经理"]);
  assert.deepEqual(ids(page), ["new"]);
});
test("batch portfolio loads 100 projects and 500 nodes in one request", async () => {
  let lists = 0, details = 0, transmissions = 0, bytes = 0;
  const projects = Array.from({length: 100}, (_, i) => ({...riskProject(String(i), 0, 5), risk_milestones: Array.from({length: 5}, (_, j) => riskMilestone(String(j), "upcoming"))}));
  const {page} = await setup("portfolio", {portfolioProjects: async () => { lists++; return projects; }, portfolioProject: async () => { details++; }});
  const setData = page.setData;
  page.setData = patch => { if (patch.projects?.length) { transmissions++; bytes += Buffer.byteLength(JSON.stringify(patch.projects)); } setData(patch); };
  await page.onShow();
  assert.equal(page.data.projects.reduce((sum, p) => sum + p.upcomingMilestones.length, 0), 500);
  await page.onKeywordInput({detail:{value:"项目"}});
  assert.equal(lists, 1); assert.equal(details, 0); assert.equal(transmissions, 1);
  assert.equal("risk_milestones" in page.data.projects[0], false);
  console.log("batch portfolio projects bytes:", bytes);
});
