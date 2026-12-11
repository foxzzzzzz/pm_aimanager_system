import {
  Alert,
  Button,
  ConfigProvider,
  Form,
  Input,
  Layout,
  Menu,
  Modal,
  Select,
  Skeleton,
  Tag,
  Typography,
} from "antd";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";

import { api, clearAdminToken, hasAdminToken, setAdminToken } from "./api";
import "./styles.css";
import type { Project } from "./types";

const OverviewPage = lazy(() => import("./pages/OverviewPage"));
const ProjectBoardPage = lazy(() => import("./pages/ProjectBoardPage"));
const ProjectReviewPage = lazy(() => import("./pages/ProjectReviewPage"));
const ImportPage = lazy(() => import("./pages/ImportPage"));
const HistoryPage = lazy(() => import("./pages/HistoryPage"));
const IssuesAuditPage = lazy(() => import("./pages/IssuesAuditPage"));
const NotificationsPage = lazy(() => import("./pages/NotificationsPage"));
const ProjectRetrospectivePage = lazy(() => import("./pages/ProjectRetrospectivePage"));
const ExecutiveAccessPage = lazy(() => import("./pages/ExecutiveAccessPage"));

type PageKey = "overview" | "board" | "review" | "imports" | "history" | "issues" | "notifications" | "retrospective" | "executive-access";

interface ProjectForm {
  code: string;
  name: string;
}

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [authenticated, setAuthenticated] = useState(hasAdminToken);
  const [adminToken, setTokenInput] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState<string>();
  const [page, setPage] = useState<PageKey>("overview");
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [projectModalMode, setProjectModalMode] = useState<"create" | "edit">("create");
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deletingProject, setDeletingProject] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [refreshToken, setRefreshToken] = useState(0);
  const [form] = Form.useForm<ProjectForm>();

  useEffect(() => {
    if (!authenticated) {
      setLoading(false);
      return;
    }
    setLoading(true);
    api
      .listProjects()
      .then((items) => {
        setProjects(items);
        setSelectedProjectId((current) => current ?? items[0]?.id);
      })
      .catch((reason: Error & { status?: number }) => {
        setError(reason.message);
        if (reason.status === 401 || reason.status === 403) {
          clearAdminToken();
          setAuthenticated(false);
        }
      })
      .finally(() => setLoading(false));
  }, [authenticated]);

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === selectedProjectId),
    [projects, selectedProjectId],
  );

  const saveProject = async () => {
    const values = await form.validateFields();
    try {
      const project = projectModalMode === "edit" && selectedProject
        ? await api.updateProject(selectedProject.id, values)
        : await api.createProject(values);
      setProjects((current) => [project, ...current.filter((item) => item.id !== project.id)]);
      setSelectedProjectId(project.id);
      setProjectModalOpen(false);
      form.resetFields();
    } catch (reason) {
      setError((reason as Error).message);
    }
  };

  const openCreateProject = () => {
    setProjectModalMode("create");
    form.resetFields();
    setProjectModalOpen(true);
  };

  const openEditProject = () => {
    if (!selectedProject) return;
    setProjectModalMode("edit");
    form.setFieldsValue({ code: selectedProject.code, name: selectedProject.name });
    setProjectModalOpen(true);
  };

  const openDeleteProject = () => {
    if (!selectedProject) return;
    setDeleteConfirmOpen(true);
  };

  const confirmDeleteProject = async () => {
    if (!selectedProject) return;
    setDeletingProject(true);
    try {
      await api.deleteProject(selectedProject.id);
      setProjects((current) => current.filter((item) => item.id !== selectedProject.id));
      setSelectedProjectId((current) => current === selectedProject.id ? undefined : current);
      setDeleteConfirmOpen(false);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setDeletingProject(false);
    }
  };

  const content = {
    overview: <OverviewPage project={selectedProject} />,
    board: <ProjectBoardPage project={selectedProject} onNavigate={setPage} />,
    review: (
      <ProjectReviewPage
        project={selectedProject}
        onPublished={() => setRefreshToken((value) => value + 1)}
      />
    ),
    imports: (
      <ImportPage
        project={selectedProject}
        onProjectCreated={(project) => {
          setProjects((current) => [project, ...current.filter((item) => item.id !== project.id)]);
          setSelectedProjectId(project.id);
        }}
        onPublished={() => {
          setRefreshToken((value) => value + 1);
          setPage("overview");
        }}
      />
    ),
    history: <HistoryPage project={selectedProject} refreshToken={refreshToken} />,
    issues: <IssuesAuditPage project={selectedProject} />,
    notifications: <NotificationsPage project={selectedProject} />,
    retrospective: <ProjectRetrospectivePage key={selectedProject?.id} project={selectedProject} />,
    "executive-access": <ExecutiveAccessPage />,
  }[page];
  const executivePage = page === "executive-access";

  return (
    <ConfigProvider
      theme={{
        token: {
          colorPrimary: "#0f766e",
          colorInfo: "#0f766e",
          borderRadius: 10,
          fontFamily: 'Inter, "PingFang SC", "Microsoft YaHei", sans-serif',
        },
      }}
    >
      <Layout className="app-layout">
        <Layout.Sider className="app-sider" width={248} breakpoint="lg" collapsedWidth={0}>
          <div className="brand-block">
            <div className="brand-mark">PM</div>
            <div>
              <Typography.Title level={4}>AI项目管理系统</Typography.Title>
              <Typography.Text>项目数据中心</Typography.Text>
            </div>
          </div>
          <Menu
            className="main-menu"
            theme="dark"
            mode="inline"
            selectedKeys={[page]}
            onClick={({ key }) => setPage(key as PageKey)}
            items={[
              { key: "overview", label: "项目总览" },
              { key: "board", label: "项目看板" },
              { key: "review", label: "项目核对" },
              { key: "retrospective", label: "项目复盘" },
              { key: "imports", label: "Excel导入" },
              { key: "history", label: "版本历史" },
              { key: "issues", label: "问题与审计" },
              { key: "notifications", label: "通知诊断" },
              { key: "executive-access", label: "高管授权" },
            ]}
          />
          <div className="phase-badge"><Tag color="cyan">Phase 5</Tag><span>真实试点与生产准备</span></div>
        </Layout.Sider>
        <Layout>
          <Layout.Header className="top-bar">
            {executivePage ? (
              <Button onClick={() => setPage("overview")}>返回项目管理</Button>
            ) : (
              <>
                <Select
                  aria-label="当前项目"
                  className="project-select"
                  placeholder="选择项目"
                  loading={loading}
                  value={selectedProjectId}
                  onChange={setSelectedProjectId}
                  options={projects.map((project) => ({
                    value: project.id,
                    label: `${project.code} · ${project.name}`,
                  }))}
                />
                {selectedProject?.current_version_number === 0 && (
                  <>
                    <Button onClick={openEditProject}>编辑项目</Button>
                    <Button danger onClick={openDeleteProject}>删除项目</Button>
                  </>
                )}
                <Button type="primary" onClick={openCreateProject}>新建项目</Button>
              </>
            )}
          </Layout.Header>
          <Layout.Content className="workspace">
            {!executivePage && error && (
              <Alert
                className="global-alert"
                type="error"
                message={error}
                showIcon
                closable
                onClose={() => setError(undefined)}
              />
            )}
            <Suspense fallback={<Skeleton active />}>{content}</Suspense>
          </Layout.Content>
        </Layout>
      </Layout>
      <Modal
        title="管理员认证"
        open={!authenticated && !executivePage}
        closable={false}
        maskClosable={false}
        keyboard={false}
        cancelText="高管授权"
        onCancel={() => setPage("executive-access")}
        okText="进入系统"
        okButtonProps={{ disabled: !adminToken.trim() }}
        onOk={() => {
          setAdminToken(adminToken.trim());
          setAuthenticated(true);
        }}
      >
        <Input.Password
          aria-label="管理员访问令牌"
          value={adminToken}
          onChange={(event) => setTokenInput(event.target.value)}
          placeholder="请输入后台配置的管理员访问令牌"
        />
      </Modal>
      <Modal
        title={projectModalMode === "edit" ? "编辑空项目" : "新建项目"}
        open={projectModalOpen}
        okText="创建"
        cancelText="取消"
        onOk={saveProject}
        onCancel={() => {
          setProjectModalOpen(false);
          form.resetFields();
        }}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="code" label="项目编号" rules={[{ required: true, message: "请输入项目编号" }]}>
            <Input autoComplete="off" placeholder="例如 ZPD1322" />
          </Form.Item>
          <Form.Item name="name" label="项目名称" rules={[{ required: true, message: "请输入项目名称" }]}>
            <Input autoComplete="off" placeholder="例如 Lyra Pro" />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title="删除空项目"
        open={deleteConfirmOpen}
        okText="删除"
        okButtonProps={{ danger: true }}
        confirmLoading={deletingProject}
        onOk={confirmDeleteProject}
        onCancel={() => setDeleteConfirmOpen(false)}
      >
        <p>确定删除项目“{selectedProject?.code} · {selectedProject?.name}”吗？此操作无法恢复。</p>
      </Modal>
    </ConfigProvider>
  );
}
