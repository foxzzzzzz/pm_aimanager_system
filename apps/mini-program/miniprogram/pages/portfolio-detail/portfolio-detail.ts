import { api } from "../../services/api";
import { mobileSessionErrorMessage } from "../../services/login-page";
import type { PortfolioProjectDetail } from "../../types";

Page({
  data: { project: null as PortfolioProjectDetail | null, projectId: "", loading: true, error: "" },
  requestGeneration: 0,
  onLoad(options: { projectId?: string }) { this.setData({ projectId: options.projectId || "" }); },
  onShow() { return this.loadProject(); },
  onHide() { this.requestGeneration++; this.setData({ project: null }); },
  onUnload() { this.requestGeneration++; },
  async onPullDownRefresh() {
    try { await this.loadProject(); } finally { wx.stopPullDownRefresh(); }
  },
  async loadProject() {
    const generation = ++this.requestGeneration;
    const token = wx.getStorageSync<string>("access_token");
    this.setData({ project: null, loading: true, error: "" });
    if (!token) { wx.redirectTo({ url: "/pages/index/index" }); return; }
    if (!this.data.projectId) { this.setData({ loading: false, error: "unavailable" }); return; }
    const current = () => generation === this.requestGeneration && token === wx.getStorageSync<string>("access_token");
    try {
      const project = await api.portfolioProject(this.data.projectId);
      if (current()) this.setData({ project });
    } catch (error) {
      if (!current()) return;
      const status = (error as { status?: number }).status;
      if (status === 401 || mobileSessionErrorMessage(error)) {
        wx.removeStorageSync("access_token");
        wx.redirectTo({ url: "/pages/index/index" });
      } else this.setData({ error: status === 403 ? "forbidden" : status === 404 ? "unavailable" : "network" });
    } finally {
      if (current()) this.setData({ loading: false });
    }
  },
  openExecutiveAccess() { wx.navigateTo({ url: "/pages/executive-access/executive-access" }); },
});
