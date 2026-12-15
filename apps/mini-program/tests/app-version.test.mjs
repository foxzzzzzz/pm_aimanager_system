import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

async function setup(envVersion = "release", version = "1.2.3", available = true) {
  const source = await readFile(new URL("../miniprogram/services/app-version.ts", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const callbacks = {};
  const dialogs = [];
  let applied = 0;
  const manager = {
    onCheckForUpdate: cb => { callbacks.check = cb; },
    onUpdateReady: cb => { callbacks.ready = cb; },
    onUpdateFailed: cb => { callbacks.failed = cb; },
    applyUpdate: () => { applied++; },
  };
  const wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion, version } }),
    showModal: options => dialogs.push(options),
    ...(available ? { getUpdateManager: () => manager } : {}),
  };
  const exports = {};
  vm.runInNewContext(code, { wx, exports });
  return { api: exports, callbacks, dialogs, wx, applied: () => applied };
}

test("version information reflects the running environment", async () => {
  for (const [env, label] of [["release", "正式版"], ["trial", "体验版"], ["develop", "开发版"]]) {
    const { api } = await setup(env);
    assert.equal(api.getVersionInfo().environmentLabel, label);
    assert.equal(api.getVersionInfo().versionLabel, env === "release" ? "v1.2.3" : "不可用");
  }
  assert.equal((await setup("release", "v2.0")).api.getVersionInfo().versionLabel, "v2.0");
  assert.equal((await setup("release", "")).api.getVersionInfo().versionLabel, "不可用");
  const missing = await setup();
  delete missing.wx.getAccountInfoSync;
  assert.equal(missing.api.getVersionInfo().environmentLabel, "未知");
});

test("update check reports actual state and applies only on confirmation", async () => {
  const { api, callbacks, dialogs, applied } = await setup();
  api.initAppVersion();
  api.checkUpdate();
  assert.match(dialogs.at(-1).content, /未收到|重新启动/);
  callbacks.check({ hasUpdate: false });
  api.checkUpdate();
  assert.match(dialogs.at(-1).content, /未发现|没有/);
  callbacks.check({ hasUpdate: true });
  api.checkUpdate();
  assert.match(dialogs.at(-1).content, /下载/);
  callbacks.failed();
  api.checkUpdate();
  assert.match(dialogs.at(-1).content, /失败/);
  callbacks.ready();
  api.checkUpdate();
  dialogs.at(-1).success({ confirm: false });
  assert.equal(applied(), 0);
  api.checkUpdate();
  dialogs.at(-1).success({ confirm: true });
  assert.equal(applied(), 1);
});

test("unsupported environments and unavailable update API are safe", async () => {
  for (const env of ["develop", "trial"]) {
    const { api, dialogs } = await setup(env);
    api.initAppVersion();
    api.checkUpdate();
    assert.match(dialogs.at(-1).content, /正式版/);
  }
  const { api, dialogs } = await setup("release", "1.0", false);
  api.initAppVersion();
  api.checkUpdate();
  assert.match(dialogs.at(-1).content, /未收到|重新启动|不支持/);
});

test("initialization registers listeners once and tolerates update API errors", async () => {
  const { api, callbacks } = await setup();
  api.initAppVersion();
  const firstCheck = callbacks.check;
  const firstReady = callbacks.ready;
  const firstFailed = callbacks.failed;
  api.initAppVersion();
  assert.equal(callbacks.check, firstCheck);
  assert.equal(callbacks.ready, firstReady);
  assert.equal(callbacks.failed, firstFailed);
  const broken = await setup();
  broken.wx.getUpdateManager = () => { throw new Error("unsupported"); };
  assert.doesNotThrow(() => broken.api.initAppVersion());
});

test("my tasks exposes version information even when tasks fail or are empty", async () => {
  const template = await readFile(new URL("../miniprogram/pages/my-tasks/my-tasks.wxml", import.meta.url), "utf8");
  const source = await readFile(new URL("../miniprogram/pages/my-tasks/my-tasks.ts", import.meta.url), "utf8");
  const app = await readFile(new URL("../miniprogram/app.ts", import.meta.url), "utf8");
  assert.match(template, /当前版本/);
  assert.match(template, /运行环境/);
  assert.match(template, /bindtap="checkUpdate"/);
  assert.match(source, /getVersionInfo/);
  assert.match(app, /onLaunch[\s\S]*initAppVersion/);
});
