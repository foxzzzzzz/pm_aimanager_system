import { runtimeConfig } from "../../config";
import { api } from "../../services/api";
import {
  INVALID_INVITATION_MESSAGE,
  invitationErrorMessage,
  mobileSessionErrorMessage,
  projectAccessErrorState,
  projectAccessState,
} from "../../services/login-page.js";

interface InputEvent { detail: { value: string } }

Page({
  data: {
    loggedIn: false,
    invitationToken: "",
    bindingStatus: "",
    pendingProjectId: "",
    busy: false,
    checkingProjects: false,
    projectAccessChecked: false,
    projectAccessError: false,
    hasProjects: false,
    projectCount: 0,
    joinMode: false,
  },
  onLoad(options: Record<string, string | undefined>) {
    const loggedIn = Boolean(wx.getStorageSync("access_token"));
    this.setData({
      loggedIn,
      invitationToken: options.invitation || options.scene || "",
      joinMode: options.mode === "join",
    });
    if (loggedIn) void this.refreshProjectAccess();
  },
  async login() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      const code = runtimeConfig.useDevelopmentLogin
        ? runtimeConfig.developmentLoginCode
        : (await wx.login()).code;
      const result = await api.login(code);
      wx.setStorageSync("access_token", result.access_token);
      this.setData({ loggedIn: true });
      await this.refreshProjectAccess();
    } catch (error) {
      this.showError(error);
    } finally {
      this.setData({ busy: false });
    }
  },
  onTokenInput(event: InputEvent) {
    if (this.data.busy) return;
    this.setData({ invitationToken: event.detail.value, bindingStatus: "", pendingProjectId: "" });
  },
  async acceptInvitation() {
    if (this.data.busy || !this.data.loggedIn || this.data.bindingStatus === "pending_review") return;
    if (!this.data.invitationToken) {
      wx.showToast({ title: "请输入邀请令牌", icon: "none" });
      return;
    }
    this.setData({ busy: true, bindingStatus: "", pendingProjectId: "" });
    try {
      const result = await api.acceptInvitation(this.data.invitationToken);
      this.setData({
        bindingStatus: result.status,
        pendingProjectId: result.status === "pending_review" ? result.project_id : "",
      });
    } catch (error) {
      if (this.resetInvalidMobileSession(error)) return;
      const message = invitationErrorMessage(error);
      if (message === INVALID_INVITATION_MESSAGE) {
        wx.showModal({
          title: "邀请码无效",
          content: message,
          showCancel: false,
        });
        return;
      }
      this.showError(error);
    } finally {
      this.setData({ busy: false });
    }
  },
  async refreshProjectAccess() {
    if (this.data.checkingProjects || !this.data.loggedIn) return;
    const pendingProjectId = this.data.pendingProjectId;
    const invitationToken = this.data.invitationToken;
    this.setData({
      checkingProjects: true,
      projectAccessChecked: false,
      projectAccessError: false,
    });
    try {
      const projects = await api.projects();
      if (!this.data.loggedIn) return;
      this.setData(projectAccessState(projects));
      if (pendingProjectId && this.data.pendingProjectId === pendingProjectId
        && this.data.invitationToken === invitationToken
        && this.data.bindingStatus === "pending_review"
        && projects.some((project) => project.id === pendingProjectId)) {
        this.setData({ bindingStatus: "", pendingProjectId: "", invitationToken: "", joinMode: false });
      }
    } catch (error) {
      if (this.resetInvalidMobileSession(error)) return;
      this.setData(projectAccessErrorState());
    } finally {
      this.setData({ checkingProjects: false });
    }
  },
  openProjects() {
    wx.switchTab({ url: "/pages/projects/projects" });
  },
  openExecutiveAccess() {
    wx.navigateTo({ url: "/pages/executive-access/executive-access" });
  },
  resetInvalidMobileSession(error: unknown): boolean {
    const message = mobileSessionErrorMessage(error);
    if (!message) return false;
    wx.removeStorageSync("access_token");
    this.setData({
      loggedIn: false,
      bindingStatus: "",
      pendingProjectId: "",
      hasProjects: false,
      projectCount: 0,
      projectAccessChecked: false,
      projectAccessError: false,
    });
    wx.showModal({ title: "请重新登录", content: message, showCancel: false });
    return true;
  },
  showError(error: unknown) {
    wx.showToast({ title: error instanceof Error ? error.message : "操作失败", icon: "none" });
  },
});
