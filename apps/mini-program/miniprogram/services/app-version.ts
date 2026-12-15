type UpdateState = "unknown" | "current" | "downloading" | "ready" | "failed";
let state: UpdateState = "unknown";
let manager: WechatMiniprogram.UpdateManager | undefined;

function getMiniProgramInfo() {
  try {
    return wx.getAccountInfoSync().miniProgram;
  } catch {
    return undefined;
  }
}

export function getVersionInfo(): { versionLabel: string; environmentLabel: string } {
  const info = getMiniProgramInfo();
  const environmentLabel = info ? { develop: "开发版", trial: "体验版", release: "正式版" }[info.envVersion] || "未知" : "未知";
  const version = info?.envVersion === "release" ? info.version : "";
  return { versionLabel: version ? (/^\d/.test(version) ? `v${version}` : version) : "不可用", environmentLabel };
}

export function initAppVersion(): void {
  if (manager || typeof wx.getUpdateManager !== "function") return;
  try {
    const updateManager = wx.getUpdateManager();
    updateManager.onCheckForUpdate(({ hasUpdate }) => { state = hasUpdate ? "downloading" : "current"; });
    updateManager.onUpdateReady(() => { state = "ready"; });
    updateManager.onUpdateFailed(() => { state = "failed"; });
    manager = updateManager;
  } catch {
    manager = undefined;
  }
}

export function checkUpdate(): void {
  const environment = getMiniProgramInfo()?.envVersion;
  if (environment === "develop" || environment === "trial") {
    wx.showModal({ title: "检查更新", content: "仅正式版支持检查更新。", showCancel: false });
    return;
  }
  if (environment !== "release" || !manager) {
    wx.showModal({ title: "检查更新", content: "当前无法检查更新，请重新启动小程序后再试。", showCancel: false });
    return;
  }
  if (state === "ready") {
    wx.showModal({
      title: "发现新版本",
      content: "新版本已准备就绪，是否重启小程序？",
      confirmText: "立即更新",
      cancelText: "稍后",
      success: (result) => { if (result.confirm) manager?.applyUpdate(); },
    });
    return;
  }
  const content = {
    unknown: "暂未收到更新检查结果，请重新启动小程序后再试。",
    current: "未发现新版本。",
    downloading: "新版本正在下载，请稍后再试。",
    failed: "新版本下载失败，请检查网络并重新启动小程序后再试。",
  }[state];
  wx.showModal({ title: "检查更新", content, showCancel: false });
}
