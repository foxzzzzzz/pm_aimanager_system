import { api } from "../../services/api";
import { mobileSessionErrorMessage } from "../../services/login-page";
import type { PortfolioRiskMilestone, PortfolioProjectSummary, PortfolioStatus } from "../../types";

type PortfolioCard = PortfolioProjectSummary & {
  overdueMilestones: PortfolioRiskMilestone[];
  upcomingMilestones: PortfolioRiskMilestone[];
};

Page({
  data: {
    projects: [] as PortfolioCard[], status: "active" as PortfolioStatus | "all",
    keyword: "", managerName: "", managerOptions: ["全部项目经理"], managerIndex: 0,
    statusOptions: [
      { value: "all", label: "全部状态" },
      { value: "active", label: "进行中" },
      { value: "closed", label: "已关闭" },
    ], statusIndex: 1, loading: true, error: "",
  },
  allProjects: [] as PortfolioCard[],
  loadedToken: "",
  clearProjects(clearSelection = false) {
    this.allProjects = [];
    this.setData({ projects: [], managerOptions: ["全部项目经理"], managerIndex: 0,
      ...(clearSelection ? { managerName: "", keyword: "", status: "active" as PortfolioStatus, statusIndex: 1 } : {}),
    });
  },
  requestGeneration: 0,
  onShow() { return this.loadProjects(); },
  onHide() { this.requestGeneration++; this.clearProjects(); },
  onUnload() { this.requestGeneration++; },
  async onPullDownRefresh() {
    try { await this.loadProjects(); } finally { wx.stopPullDownRefresh(); }
  },
  async loadProjects() {
    const generation = ++this.requestGeneration;
    const token = wx.getStorageSync<string>("access_token");
    this.clearProjects(!!this.loadedToken && token !== this.loadedToken);
    this.setData({ loading: true, error: "" });
    if (!token) { this.clearProjects(true); wx.redirectTo({ url: "/pages/index/index" }); return; }
    this.loadedToken = token;
    const current = () => generation === this.requestGeneration && token === wx.getStorageSync<string>("access_token");
    try {
      const projects = await api.portfolioProjects("all");
      if (!current()) return;
      const cards = projects.map(({ risk_milestones, ...project }) => ({
        ...project,
        overdueMilestones: project.status === "active" ? (risk_milestones || []).filter(item => item.risk === "overdue") : [],
        upcomingMilestones: project.status === "active" ? (risk_milestones || []).filter(item => item.risk === "upcoming") : [],
      }));
      this.allProjects = cards;
      const managerOptions = this.buildManagerOptions();
      this.setData({
        managerOptions, managerIndex: Math.max(0, managerOptions.indexOf(this.data.managerName)), loading: false,
      });
      await this.applyFilters();
    } catch (error) {
      if (!current()) return;
      const status = (error as { status?: number }).status;
      if (status === 401 || mobileSessionErrorMessage(error)) {
        this.clearProjects(true);
        wx.removeStorageSync("access_token");
        wx.redirectTo({ url: "/pages/index/index" });
      } else {
        if (status === 403) this.clearProjects(true);
        this.setData({ error: status === 403 ? "forbidden" : "network" });
      }
    } finally {
      if (current()) this.setData({ loading: false });
    }
  },
  async applyFilters() {
    const token = wx.getStorageSync<string>("access_token");
    if (!token) { this.clearProjects(true); wx.redirectTo({ url: "/pages/index/index" }); return; }
    if (token !== this.loadedToken) { this.clearProjects(true); return this.loadProjects(); }
    const keyword = this.data.keyword.trim().toLowerCase();
    const projects = this.allProjects.filter((project: PortfolioCard) =>
      (this.data.status === "all" || project.status === this.data.status) &&
      (!this.data.managerName || project.project_manager_name === this.data.managerName) &&
      (!keyword || project.name.toLowerCase().includes(keyword) || project.code.toLowerCase().includes(keyword)),
    );
    if (projects.length !== this.data.projects.length || projects.some((project: PortfolioCard, index: number) => project.id !== this.data.projects[index].id)) {
      this.setData({ projects });
    }
  },
  onKeywordInput(event: { detail: { value: string } }) {
    this.setData({ keyword: event.detail.value });
    return this.filterChanged();
  },
  filterChanged() {
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    return this.applyFilters();
  },
  clearKeyword() { this.setData({ keyword: "" }); return this.filterChanged(); },
  selectManager(event: { detail: { value: string | number } }) {
    const managerIndex = Number(event.detail.value);
    if (!Number.isInteger(managerIndex) || !this.data.managerOptions[managerIndex]) return;
    this.setData({ managerName: managerIndex ? this.data.managerOptions[managerIndex] : "" });
    const managerOptions = this.buildManagerOptions();
    this.setData({ managerOptions, managerIndex: Math.max(0, managerOptions.indexOf(this.data.managerName)) });
    return this.filterChanged();
  },
  selectStatus(event: { detail: { value: string | number } }) {
    const statusIndex = Number(event.detail.value);
    const option = this.data.statusOptions[statusIndex];
    if (!option) return;
    this.setData({ status: option.value as PortfolioStatus | "all", statusIndex });
    return this.filterChanged();
  },
  resetFilters() {
    this.setData({ keyword: "", managerName: "", managerIndex: 0, status: "active", statusIndex: 1 });
    this.setData({ managerOptions: this.buildManagerOptions() });
    return this.filterChanged();
  },
  buildManagerOptions(): string[] {
    const names = this.allProjects.map((project: PortfolioCard) => project.project_manager_name)
      .filter((name: string | null): name is string => !!name);
    if (this.data.managerName) names.push(this.data.managerName);
    return ["全部项目经理", ...Array.from(new Set<string>(names))
      .sort((left, right) => left.localeCompare(right, "zh-CN"))];
  },
  openProject(event: { currentTarget: { dataset: { id: string } } }) {
    wx.navigateTo({ url: `/pages/portfolio-detail/portfolio-detail?projectId=${encodeURIComponent(event.currentTarget.dataset.id)}` });
  },
  openExecutiveAccess() { wx.navigateTo({ url: "/pages/executive-access/executive-access" }); },
});
