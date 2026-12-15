import { api } from "../../services/api";
import { mobileSessionErrorMessage } from "../../services/login-page";
import type { ExecutiveAccess } from "../../types";

function statusOf(error: unknown): number | undefined {
  return (error as { status?: number } | null)?.status;
}

function applicationError(error: unknown): string {
  switch (statusOf(error)) {
    case 403: return "当前账号暂不能申请高管授权，请联系系统管理员。";
    case 404: return "邀请码无效、已过期或已被领取，请向系统管理员获取新的高管邀请码。";
    case 409: return "邀请码已领取或申请状态已变化，请刷新授权状态后核对。";
    case 422: return "邀请码格式不正确，请核对后重新输入。";
    default: return "申请结果暂未确认，请检查网络并刷新授权状态后再试。";
  }
}

Page({
  data: {
    accessStatus: "none" as ExecutiveAccess["status"],
    requestId: "",
    invitationToken: "",
    checking: false,
    checked: false,
    busy: false,
    errorMessage: "",
  },
  generation: 0,
  visible: false,
  onShow() {
    this.visible = true;
    void this.refreshAccess();
  },
  onHide() { this.leave(); },
  onUnload() { this.leave(); },
  leave() {
    this.visible = false;
    this.generation += 1;
    this.setData({ invitationToken: "", checking: false, busy: false, checked: false });
  },
  current(generation: number, token: string): boolean {
    return this.visible && this.generation === generation
      && wx.getStorageSync("access_token") === token;
  },
  invalidSession(error: unknown, generation: number, token: string): boolean {
    if ((statusOf(error) !== 401 && !mobileSessionErrorMessage(error))
      || !this.current(generation, token)) return false;
    wx.removeStorageSync("access_token");
    this.leave();
    wx.redirectTo({ url: "/pages/index/index" });
    return true;
  },
  showAccess(access: ExecutiveAccess) {
    this.setData({
      accessStatus: access.status,
      requestId: access.status === "none" ? "" : access.id,
      checked: true,
      errorMessage: "",
      invitationToken: "",
    });
  },
  async refreshAccess() {
    if (this.data.checking || this.data.busy) return;
    const token = wx.getStorageSync<string>("access_token");
    if (!token) {
      this.leave();
      wx.redirectTo({ url: "/pages/index/index" });
      return;
    }
    const generation = ++this.generation;
    this.setData({ checking: true, checked: false, errorMessage: "" });
    try {
      const access = await api.executiveAccess();
      if (this.current(generation, token)) this.showAccess(access);
    } catch (error) {
      if (!this.current(generation, token) || this.invalidSession(error, generation, token)) return;
      this.setData({ errorMessage: "授权状态加载失败，请检查网络或联系系统管理员后重试。" });
    } finally {
      if (this.current(generation, token)) this.setData({ checking: false });
    }
  },
  onTokenInput(event: { detail: { value: string } }) {
    if (!this.data.busy && !this.data.checking) {
      this.setData({ invitationToken: event.detail.value, errorMessage: "" });
    }
  },
  async apply() {
    if (!this.data.checked || this.data.busy || this.data.checking
      || !["none", "revoked"].includes(this.data.accessStatus)) return;
    const invitationToken = this.data.invitationToken.trim();
    if (!invitationToken) {
      this.setData({ errorMessage: "请输入高管邀请码。" });
      return;
    }
    const token = wx.getStorageSync<string>("access_token");
    if (!token) {
      this.leave();
      wx.redirectTo({ url: "/pages/index/index" });
      return;
    }
    const generation = ++this.generation;
    this.setData({ busy: true, errorMessage: "", invitationToken: "" });
    try {
      const access = await api.acceptExecutiveInvitation(invitationToken);
      if (this.current(generation, token)) this.showAccess(access);
    } catch (error) {
      if (!this.current(generation, token) || this.invalidSession(error, generation, token)) return;
      // A lost POST response may still have created the application.
      this.setData({ checking: true, checked: false });
      try {
        const access = await api.executiveAccess();
        if (!this.current(generation, token)) return;
        this.showAccess(access);
        if (access.status === "none" || access.status === "revoked") {
          this.setData({ errorMessage: applicationError(error) });
        }
      } catch (refreshError) {
        if (!this.current(generation, token)
          || this.invalidSession(refreshError, generation, token)) return;
        this.setData({ errorMessage: "申请结果暂未确认，请刷新授权状态后再试。" });
      }
    } finally {
      if (this.current(generation, token)) this.setData({ busy: false, checking: false });
    }
  },
  copyRequestId() {
    if (this.data.checked && this.data.accessStatus === "pending_review" && this.data.requestId) {
      wx.setClipboardData({ data: this.data.requestId });
    }
  },
  openPortfolio() {
    if (this.data.checked && this.data.accessStatus === "active") {
      wx.navigateTo({ url: "/pages/portfolio/portfolio" });
    }
  },
});
