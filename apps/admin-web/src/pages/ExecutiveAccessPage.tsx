import { Alert, Button, Card, Form, Input, Modal, Select, Space, Table, Tag, Typography } from "antd";
import dayjs from "dayjs";
import { useEffect, useRef, useState } from "react";

import { executiveAccessApi } from "../api";
import type { ExecutiveInvitation } from "../types";

const statuses = {
  invited: { label: "待领取", color: "blue" },
  pending_review: { label: "待确认", color: "gold" },
  active: { label: "已授权", color: "green" },
  revoked: { label: "已撤销", color: "default" },
};
type Confirmation = { item: ExecutiveInvitation; action: "approve" | "revoke" };

export default function ExecutiveAccessPage() {
  const [credentialForm] = Form.useForm();
  const [invitationForm] = Form.useForm();
  const [credential, setCredential] = useState("");
  const [items, setItems] = useState<ExecutiveInvitation[]>([]);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string>();
  const [feedback, setFeedback] = useState<string>();
  const [invitationToken, setInvitationToken] = useState<string>();
  const [copyError, setCopyError] = useState(false);
  const [filter, setFilter] = useState("all");
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const generation = useRef(0);
  const inFlight = useRef(false);

  useEffect(() => () => { generation.current += 1; }, []);

  const clear = () => {
    generation.current += 1;
    inFlight.current = false;
    setCredential("");
    setItems([]);
    setReady(false);
    setBusy(false);
    setError(undefined);
    setFeedback(undefined);
    setInvitationToken(undefined);
    setCopyError(false);
    setConfirmation(undefined);
    setFilter("all");
  };

  const fail = (reason: unknown) => {
    const status = (reason as { status?: number }).status;
    if (status === 401 || status === 403) {
      if (!credential) credentialForm.resetFields();
      clear();
      setError("高管授权凭据无效或权限不足，请重新验证凭据。");
      return;
    }
    setItems([]);
    setReady(false);
    setConfirmation(undefined);
    setError(status === 409 ? "记录状态已变化，请刷新列表后重新核对。" : (reason as Error).message || "请求失败，请重试。");
  };

  const load = async (token: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    const current = generation.current;
    setBusy(true);
    setError(undefined);
    try {
      const result = await executiveAccessApi.listInvitations(token);
      if (current !== generation.current) return;
      setCredential(token);
      setItems(result);
      setReady(true);
    } catch (reason) {
      if (current === generation.current) fail(reason);
    } finally {
      if (current === generation.current) { inFlight.current = false; setBusy(false); }
    }
  };

  const mutate = async (operation: () => Promise<unknown>, success: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    const current = generation.current;
    setBusy(true);
    setError(undefined);
    setFeedback(undefined);
    try {
      await operation();
      if (current !== generation.current) return;
      setConfirmation(undefined);
      setFeedback(success);
      const result = await executiveAccessApi.listInvitations(credential);
      if (current !== generation.current) return;
      setItems(result);
      setReady(true);
    } catch (reason) {
      if (current === generation.current) fail(reason);
    } finally {
      if (current === generation.current) { inFlight.current = false; setBusy(false); }
    }
  };

  const create = (values: { display_name: string }) => {
    const current = generation.current;
    setCopyError(false);
    void mutate(async () => {
      const result = await executiveAccessApi.createInvitation(credential, { display_name: values.display_name.trim() });
      if (current === generation.current) {
        setInvitationToken(result.invitation_token);
        invitationForm.resetFields();
      }
    }, "邀请已生成，请妥善传递邀请码。");
  };

  const copy = async () => {
    if (!invitationToken) return;
    const current = generation.current;
    try {
      await navigator.clipboard.writeText(invitationToken);
      if (current === generation.current) {
        setCopyError(false);
        setFeedback("邀请码已复制。");
      }
    } catch {
      if (current === generation.current) setCopyError(true);
    }
  };

  const actionLabel = confirmation?.action === "approve" ? "确认授权" : confirmation?.item.status === "active" ? "撤销授权" : "取消邀请";
  return (
    <div className="page-stack executive-access-page">
      <div className="page-heading">
        <Typography.Title level={2}>高管授权</Typography.Title>
        {credential && (
          <Space wrap>
            <Button onClick={clear}>退出高管授权</Button>
            <Button disabled={busy} loading={busy} onClick={() => void load(credential)}>刷新列表</Button>
          </Space>
        )}
      </div>
      {error && <Alert type="error" showIcon message={error} action={credential ? <Button disabled={busy} onClick={() => void load(credential)}>重试</Button> : undefined} />}
      {feedback && <Alert type="success" showIcon message={feedback} />}
      {!credential ? (
        <Card title="验证高管授权管理权限">
          <Form form={credentialForm} clearOnDestroy layout="vertical" style={{ maxWidth: 420 }} onFinish={(values: { token: string }) => void load(values.token.trim())}>
            <Form.Item name="token" label="高管授权管理员令牌" rules={[{ required: true, whitespace: true, message: "请输入高管授权管理员令牌" }]}>
              <Input.Password autoComplete="off" disabled={busy} />
            </Form.Item>
            <Button type="primary" htmlType="submit" loading={busy}>验证凭据</Button>
          </Form>
        </Card>
      ) : (
        <>
          {invitationToken && <Card title="一次性邀请码">
            <Typography.Paragraph>请在关闭前复制邀请码。邀请码在到期或领取后失效。</Typography.Paragraph>
            <Typography.Paragraph style={{ userSelect: "all", overflowWrap: "anywhere" }}>{invitationToken}</Typography.Paragraph>
            <Space wrap>
              <Button onClick={() => void copy()}>复制邀请码</Button>
              <Button onClick={() => { setInvitationToken(undefined); setCopyError(false); }}>关闭邀请码</Button>
              {copyError && <Typography.Text type="warning" role="status">复制失败，请手动选中并复制。</Typography.Text>}
            </Space>
          </Card>}
          {ready && <>
            <Card title="生成高管邀请">
              <Form form={invitationForm} clearOnDestroy layout="vertical" style={{ maxWidth: 420 }} onFinish={create}>
                <Form.Item name="display_name" label="受邀人姓名" rules={[{ required: true, whitespace: true, message: "请输入受邀人姓名" }]}><Input disabled={busy} /></Form.Item>
                <Button type="primary" htmlType="submit" disabled={busy}>生成邀请</Button>
              </Form>
            </Card>
            <Select aria-label="状态筛选" value={filter} onChange={setFilter} style={{ width: 180 }} options={[{ value: "all", label: "全部状态" }, ...Object.entries(statuses).map(([value, { label }]) => ({ value, label }))]} />
            <Table<ExecutiveInvitation> rowKey="id" loading={busy} scroll={{ x: 900 }} locale={{ emptyText: "暂无高管邀请" }} dataSource={items.filter(item => filter === "all" || item.status === filter).sort((a, b) => Number(b.status === "pending_review") - Number(a.status === "pending_review"))} columns={[
              { title: "预填受邀人", dataIndex: "display_name", width: 140 },
              { title: "申请人", dataIndex: "applicant_display_name", width: 132, render: value => value || "—" },
              { title: "状态", dataIndex: "status", width: 86, render: (value: ExecutiveInvitation["status"]) => <Tag color={statuses[value].color}>{statuses[value].label}</Tag> },
              { title: "操作", width: 204, render: (_, item) => <Space>
                {item.status === "pending_review" && <Button disabled={busy} onClick={() => setConfirmation({ item, action: "approve" })}>确认授权</Button>}
                {item.status !== "revoked" && <Button danger disabled={busy} onClick={() => setConfirmation({ item, action: "revoke" })}>{item.status === "active" ? "撤销授权" : "取消邀请"}</Button>}
              </Space> },
              { title: "申请记录ID", dataIndex: "id" },
              { title: "邀请到期时间", dataIndex: "invitation_expires_at", width: 140, render: (value: string) => dayjs(value).format("YYYY-MM-DD HH:mm") },
            ]} />
          </>}
        </>
      )}
      <Modal title={actionLabel} open={Boolean(confirmation)} onCancel={() => { if (!busy) setConfirmation(undefined); }} cancelButtonProps={{ disabled: busy }} closable={!busy} maskClosable={!busy} confirmLoading={busy} okText={confirmation?.action === "approve" ? "我已核对，确认授权" : confirmation?.item.status === "active" ? "确认撤销" : "确认取消"} onOk={() => {
        if (!confirmation) return;
        const { item, action } = confirmation;
        void mutate(() => action === "approve" ? executiveAccessApi.approveInvitation(credential, item.id) : executiveAccessApi.revokeInvitation(credential, item.id), action === "approve" ? "授权已确认。" : "授权或邀请已撤销。");
      }}>
        <p>预填受邀人：{confirmation?.item.display_name}</p>
        <p>申请人：{confirmation?.item.applicant_display_name || "—"}</p>
        <p>申请记录ID：{confirmation?.item.id}</p>
        <p>{confirmation?.action === "approve"
          ? "请通过已知的联系方式与受邀人核对申请编号和身份。确认后，该账号可查看公司全部已发布项目。"
          : confirmation?.item.status === "active"
            ? "撤销后，该账号将失去项目总览权限。原有项目成员权限继续有效。"
            : "取消后，该邀请码和对应申请将失效。"}</p>
      </Modal>
    </div>
  );
}
