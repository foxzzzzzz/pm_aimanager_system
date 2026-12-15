from __future__ import annotations

import uuid
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_mobile_workflow import MANIFEST, PM, ROOT, _invite, _login, _published_project

from project_manager_api.api.app import create_app
from project_manager_api.db.base import Base
from project_manager_api.db.models import (
    AuditLog,
    ChangeProposal,
    ExecutiveAccess,
    Issue,
    IssueCreateProposal,
    MemberBinding,
    MilestoneRuntimeState,
    Project,
    ProjectMembership,
    ProjectVersion,
)
from project_manager_api.settings import AppSettings

ADMIN = {"Authorization": "Bearer executive-test-token-with-32-characters"}
MANAGEMENT = "/api/v1/executive-access/invitations"
ACCESS = "/api/v1/mobile/executive-access"
PORTFOLIO = "/api/v1/mobile/portfolio/projects"
SUMMARY_FIELDS = {
    "id",
    "code",
    "name",
    "status",
    "current_version_number",
    "business_date",
    "milestone_total_count",
    "milestone_completed_count",
    "milestone_upcoming_count",
    "milestone_overdue_count",
    "unresolved_issue_count",
    "project_manager_name",
}


@pytest.fixture
def executive_client() -> Iterator[TestClient]:
    with TemporaryDirectory(dir=ROOT / "tmp") as directory:
        workdir = Path(directory)
        app = create_app(
            AppSettings(
                database_url=f"sqlite:///{workdir / 'executive.sqlite'}",
                manifest_paths=[MANIFEST],
                import_storage_path=workdir / "imports",
                max_import_size_bytes=20 * 1024 * 1024,
                allow_development_wechat_login=True,
                admin_api_token="test-admin-token",
                executive_admin_api_token="executive-test-token-with-32-characters",
                admin_actor_id="pm-001",
                phone_hmac_key="test-phone-key",
                phone_encryption_key="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            )
        )
        Base.metadata.create_all(app.state.engine)
        with TestClient(app) as client:
            yield client
        app.state.engine.dispose()


def invitation(client: TestClient) -> dict:
    response = client.post(MANAGEMENT, headers=ADMIN, json={"display_name": "Company leader"})
    assert response.status_code == 201, response.text
    payload = response.json()
    assert payload["invitation_token"]
    assert datetime.fromisoformat(payload["invitation_expires_at"]).utcoffset() == timedelta(0)
    return payload


def accept(client: TestClient, headers: dict, invite: dict):
    return client.post(
        ACCESS + "/accept", headers=headers, json={"invitation_token": invite["invitation_token"]}
    )


def activate(client: TestClient, headers: dict) -> dict:
    invite = invitation(client)
    response = accept(client, headers, invite)
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "pending_review"
    assert response.json()["id"] == invite["id"]
    approved = client.post(f"{MANAGEMENT}/{invite['id']}/approve", headers=ADMIN)
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "active"
    return invite


def assert_no_private_fields(value):
    if isinstance(value, dict):
        assert not set(value).intersection(
            {
                "openid",
                "phone",
                "phone_hash",
                "phone_masked",
                "phone_encrypted",
                "invitation_token",
                "token_hash",
                "assignments",
                "members",
                "approvals",
                "approval_records",
                "source_file",
                "specifications",
                "accountable_names",
                "consulted_names",
                "informed_names",
                "owner_name",
            }
        )
        for child in value.values():
            assert_no_private_fields(child)
    elif isinstance(value, list):
        for child in value:
            assert_no_private_fields(child)


def test_exec01_pending_then_same_session_active_without_membership(executive_client):
    client = executive_client
    project_id = _published_project(client)
    with client.app.state.session_factory() as session:
        memberships_before = list(session.scalars(select(ProjectMembership.id)))
    headers, _ = _login(client, "dev:leader")
    assert client.get(ACCESS, headers=headers).json()["status"] == "none"
    invite = invitation(client)
    assert accept(client, headers, invite).json()["status"] == "pending_review"
    assert client.get(PORTFOLIO, headers=headers).status_code == 403
    assert client.post(f"{MANAGEMENT}/{invite['id']}/approve", headers=ADMIN).status_code == 200
    assert client.get(ACCESS, headers=headers).json()["status"] == "active"
    assert client.get(PORTFOLIO, headers=headers).json()[0]["id"] == project_id
    with client.app.state.session_factory() as session:
        assert session.scalar(select(MemberBinding)) is None
        assert list(session.scalars(select(ProjectMembership.id))) == memberships_before


def test_exec02_wrong_type_unknown_spent_and_racing_tokens(executive_client):
    client = executive_client
    first, _ = _login(client, "dev:first")
    second, _ = _login(client, "dev:second")
    assert (
        accept(client, first, {"invitation_token": "unknown-valid-length-token"}).status_code == 404
    )
    project_id = _published_project(client)
    member_invite = _invite(client, project_id, "成员10", "ordinary-invite")
    assert accept(client, first, member_invite).status_code == 404
    invite = invitation(client)
    ordinary = client.post(
        "/api/v1/mobile/invitations/accept",
        headers=first,
        json={
            "invitation_token": invite["invitation_token"],
            "phone_code": "dev:13800000010",
        },
    )
    assert ordinary.status_code == 404
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda headers: accept(client, headers, invite), [first, second]))
    assert sorted(response.status_code for response in responses) == [200, 409]
    assert accept(client, first, invite).status_code == 409


def test_exec03_admin_boundary_duplicate_approval_and_audit(executive_client):
    client = executive_client
    mobile, _ = _login(client, "dev:leader")
    invite = invitation(client)
    assert accept(client, mobile, invite).status_code == 200
    for headers in ({}, PM, mobile):
        assert client.post(
            MANAGEMENT, headers=headers, json={"display_name": "Denied"}
        ).status_code in (401, 403)
        assert client.get(MANAGEMENT, headers=headers).status_code in (401, 403)
        for action in ("approve", "revoke"):
            assert client.post(
                f"{MANAGEMENT}/{invite['id']}/{action}", headers=headers
            ).status_code in (401, 403)
    assert client.post(f"{MANAGEMENT}/{invite['id']}/approve", headers=ADMIN).status_code == 200
    assert client.post(f"{MANAGEMENT}/{invite['id']}/approve", headers=ADMIN).status_code == 409
    listing = client.get(MANAGEMENT, headers=ADMIN)
    assert listing.status_code == 200
    assert listing.json()[0]["applicant_display_name"] == "dev:leader"
    assert_no_private_fields(listing.json())
    assert client.post(f"{MANAGEMENT}/{invite['id']}/revoke", headers=ADMIN).status_code == 200
    with client.app.state.session_factory() as session:
        actions = set(session.scalars(select(AuditLog.action)))
        assert {
            "executive.invitation_created",
            "executive.access_approved",
            "executive.access_revoked",
        } <= actions


def test_exec04_05_portfolio_publication_filter_and_safe_projection(executive_client):
    client = executive_client
    headers, _ = _login(client, "dev:leader")
    activate(client, headers)
    assert client.get(PORTFOLIO, headers=headers).json() == []
    with client.app.state.session_factory() as session:
        draft = Project(code="DRAFT", name="Unpublished")
        session.add(draft)
        session.commit()
        draft_id = str(draft.id)
    assert client.get(f"{PORTFOLIO}/{draft_id}", headers=headers).status_code == 404
    project_id = _published_project(client)
    response = client.get(PORTFOLIO, headers=headers)
    assert response.status_code == 200
    summary = response.json()[0]
    assert set(summary) == SUMMARY_FIELDS
    assert summary["current_version_number"] == 1
    detail = client.get(f"{PORTFOLIO}/{project_id}", headers=headers)
    assert detail.status_code == 200
    assert set(detail.json()) == SUMMARY_FIELDS | {"milestones", "issues"}
    assert (
        sum(item["state"] != "not_applicable" for item in detail.json()["milestones"])
        == summary["milestone_total_count"]
    )
    for risk in ("completed", "upcoming", "overdue"):
        assert (
            sum(
                item["risk"] == risk and item["state"] != "not_applicable"
                for item in detail.json()["milestones"]
            )
            == summary[f"milestone_{risk}_count"]
        )
    assert_no_private_fields(detail.json())
    with client.app.state.session_factory() as session:
        session.get(Project, uuid.UUID(project_id)).status = "closed"
        session.commit()
    assert client.get(PORTFOLIO, headers=headers).json() == []
    assert (
        client.get(PORTFOLIO, headers=headers, params={"status": "closed"}).json()[0]["id"]
        == project_id
    )
    assert (
        client.get(PORTFOLIO, headers=headers, params={"status": "unsupported"}).status_code == 422
    )


def test_exec10_all_status_and_current_formal_manager(executive_client):
    client = executive_client
    headers, _ = _login(client, "dev:filter-leader")
    access = activate(client, headers)
    project_id = _published_project(client)
    with client.app.state.session_factory() as session:
        current = session.scalar(
            select(ProjectVersion).where(ProjectVersion.project_id == uuid.UUID(project_id))
        )
        current.snapshot = {
            **current.snapshot,
            "members": [{"name": "新经理", "role": "研发 / 项目经理", "phone": "private"}],
        }
        session.add(
            ProjectVersion(
                project_id=current.project_id,
                version_number=2,
                template_id=current.template_id,
                template_version=current.template_version,
                document_version=current.document_version,
                content_sha256="next",
                snapshot={
                    **current.snapshot,
                    "members": [{"name": "未发布经理", "is_project_manager": True}],
                },
            )
        )
        closed = Project(code="CLOSED", name="Closed", status="closed", current_version_number=1)
        session.add(closed)
        session.flush()
        session.add(
            ProjectVersion(
                project_id=closed.id,
                version_number=1,
                template_id=current.template_id,
                template_version=current.template_version,
                document_version=current.document_version,
                content_sha256="closed",
                snapshot={**current.snapshot, "members": []},
            )
        )
        session.add(Project(code="DRAFT", name="Draft"))
        session.commit()
    response = client.get(PORTFOLIO, headers=headers, params={"status": "all"})
    assert response.status_code == 200
    projects = response.json()
    assert {item["code"] for item in projects} == {"ZPD1322", "CLOSED"}
    by_code = {item["code"]: item for item in projects}
    assert by_code["ZPD1322"]["project_manager_name"] == "新经理"
    assert by_code["CLOSED"]["project_manager_name"] is None
    assert_no_private_fields(projects)
    assert len(client.get(PORTFOLIO, headers=headers).json()) == 1
    assert len(client.get(PORTFOLIO, headers=headers, params={"status": "closed"}).json()) == 1
    detail = client.get(f"{PORTFOLIO}/{project_id}", headers=headers).json()
    assert detail["project_manager_name"] == "新经理"
    with client.app.state.session_factory() as session:
        session.get(Project, uuid.UUID(project_id)).current_version_number = 2
        session.commit()
    assert client.get(PORTFOLIO, headers=headers).json()[0]["project_manager_name"] == "未发布经理"
    assert client.get(PORTFOLIO, headers=headers, params={"status": "invalid"}).status_code == 422
    assert client.post(f"{MANAGEMENT}/{access['id']}/revoke", headers=ADMIN).status_code == 200
    assert client.get(PORTFOLIO, headers=headers, params={"status": "all"}).status_code == 403


def test_exec06_07_revocation_preserves_ordinary_binding(executive_client):
    client = executive_client
    project_id = _published_project(client)
    member, _ = _login(client, "dev:member")
    invite = _invite(client, project_id, "成员10", "bind-leader")
    assert (
        client.post(
            "/api/v1/mobile/invitations/accept",
            headers=member,
            json={
                "invitation_token": invite["invitation_token"],
                "phone_code": "dev:13800000010",
            },
        ).status_code
        == 200
    )
    assert client.get(PORTFOLIO, headers=member).status_code == 403
    leader, _ = _login(client, "dev:leader")
    activate(client, leader)
    assert (
        client.get(f"/api/v1/mobile/projects/{project_id}/dashboard", headers=leader).status_code
        == 403
    )
    assert client.get("/api/v1/mobile/projects", headers=leader).json() == []
    denied_write = client.post(
        f"/api/v1/mobile/projects/{project_id}/milestones/M05/proposals",
        headers={**leader, "X-Idempotency-Key": "leader-write"},
        json={
            "kind": "completed",
            "base_version_number": 1,
            "actual_completion_date": "2026-08-12",
            "reason": "Forbidden",
        },
    )
    assert denied_write.status_code == 403
    proposal = client.post(
        f"/api/v1/projects/{project_id}/milestones/M05/progress-proposals",
        headers={**PM, "X-Idempotency-Key": "admin-proposal"},
        json={
            "base_version_number": 1,
            "start_date": "2026-08-10",
            "end_date": "2026-08-12",
            "reason": "Await approval",
        },
    )
    assert proposal.status_code == 201
    denied_approval = client.post(
        f"/api/v1/mobile/change-proposals/{proposal.json()['id']}/approve",
        headers={**leader, "X-Idempotency-Key": "leader-approve"},
        json={"expected_project_version": 1},
    )
    assert denied_approval.status_code == 403
    assert client.get("/api/v1/mobile/messages", headers=leader).json() == []
    dual = activate(client, member)
    assert client.get(PORTFOLIO, headers=member).status_code == 200
    assert client.post(f"{MANAGEMENT}/{dual['id']}/revoke", headers=ADMIN).status_code == 200
    assert client.get(PORTFOLIO, headers=member).status_code == 403
    assert client.get(f"{PORTFOLIO}/{project_id}", headers=member).status_code == 403
    assert (
        client.get(f"/api/v1/mobile/projects/{project_id}/dashboard", headers=member).status_code
        == 200
    )
    assert client.get(ACCESS, headers=member).json()["status"] == "revoked"
    retained_write = client.post(
        f"/api/v1/mobile/projects/{project_id}/milestones/M23/proposals",
        headers={**member, "X-Idempotency-Key": "retained-member-write"},
        json={
            "kind": "completed",
            "base_version_number": 1,
            "actual_completion_date": "2026-08-06",
            "reason": "Member remains authorized",
        },
    )
    assert retained_write.status_code == 201, retained_write.text


def test_expired_invitation_and_concurrent_approvals_for_same_user(executive_client):
    client = executive_client
    headers, _ = _login(client, "dev:leader")
    expired = invitation(client)
    with client.app.state.session_factory() as session:
        session.get(ExecutiveAccess, uuid.UUID(expired["id"])).invitation_expires_at = datetime.now(
            UTC
        ) - timedelta(days=1)
        session.commit()
    assert accept(client, headers, expired).status_code == 409
    first, second = invitation(client), invitation(client)
    assert accept(client, headers, first).status_code == 200
    assert accept(client, headers, second).status_code == 200
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(
                lambda invite: client.post(f"{MANAGEMENT}/{invite['id']}/approve", headers=ADMIN),
                [first, second],
            )
        )
    assert sorted(result.status_code for result in results) == [200, 409]
    with client.app.state.session_factory() as session:
        assert (
            len(
                list(
                    session.scalars(
                        select(ExecutiveAccess).where(ExecutiveAccess.status == "active")
                    )
                )
            )
            == 1
        )


@pytest.mark.parametrize("configuration", ["missing", "shared", "short"])
def test_project_credential_never_falls_back_to_executive_admin(executive_client, configuration):
    client = executive_client
    settings = client.app.state.settings
    project_token = ADMIN["Authorization"].removeprefix("Bearer ")
    settings.admin_api_token = project_token
    executive_token = {"missing": None, "shared": project_token, "short": "short-reserved-token"}[
        configuration
    ]
    settings.executive_admin_api_token = executive_token
    response = client.post(MANAGEMENT, headers=ADMIN, json={"display_name": "Denied"})
    assert response.status_code == 403
    if executive_token:
        reserved_response = client.post(
            MANAGEMENT,
            headers={"Authorization": f"Bearer {executive_token}"},
            json={"display_name": "Denied"},
        )
        assert reserved_response.status_code == 403


def test_exec05_reads_approved_runtime_and_formal_issues_only(executive_client):
    client = executive_client
    project_id = _published_project(client)
    headers, _ = _login(client, "dev:leader")
    activate(client, headers)
    initial = client.get(f"{PORTFOLIO}/{project_id}", headers=headers).json()
    approved_target, pending_target = [
        milestone
        for milestone in initial["milestones"]
        if milestone["actual_end_date"] is None and milestone["state"] != "not_applicable"
    ][:2]
    approval_date = initial["business_date"]
    with client.app.state.session_factory() as session:
        session.add(
            MilestoneRuntimeState(
                project_id=uuid.UUID(project_id),
                milestone_code=approved_target["code"],
                actual_completion={"end_date": approval_date},
                completion_revision=1,
            )
        )
        session.add(
            ChangeProposal(
                project_id=uuid.UUID(project_id),
                milestone_code=pending_target["code"],
                proposal_kind="completed",
                target_path="actual_completion",
                base_version_number=1,
                before_value={},
                after_value={"end_date": approval_date},
                reason="Pending milestone completion",
                submitted_by_actor_id="pm-001",
            )
        )
        session.add(
            Issue(
                project_id=uuid.UUID(project_id),
                description="Formal visible issue",
                impact="Private full impact",
                owner_name="Private member",
                accountable_names=["Private approver"],
                severity="high",
                due_date=date(2026, 12, 31),
                status="open",
                created_by_actor_id="pm-001",
            )
        )
        session.add(
            IssueCreateProposal(
                project_id=uuid.UUID(project_id),
                payload={"description": "Pending secret"},
                submitted_by_actor_id="pm-001",
            )
        )
        session.commit()
    detail = client.get(f"{PORTFOLIO}/{project_id}", headers=headers).json()
    milestones = {milestone["code"]: milestone for milestone in detail["milestones"]}
    assert milestones[approved_target["code"]]["actual_end_date"] == approval_date
    assert milestones[approved_target["code"]]["risk"] == "completed"
    assert milestones[pending_target["code"]] == pending_target
    assert detail["milestone_completed_count"] == initial["milestone_completed_count"] + 1
    assert detail["unresolved_issue_count"] == initial["unresolved_issue_count"] + 1
    assert any(issue["description"] == "Formal visible issue" for issue in detail["issues"])
    assert "Pending secret" not in str(detail)
    assert "Private full impact" not in str(detail)
    assert "Private member" not in str(detail)
    assert_no_private_fields(detail)


def test_exec04_new_publication_and_republication_visible_without_new_grant(executive_client):
    client = executive_client
    headers, _ = _login(client, "dev:leader")
    activate(client, headers)
    assert client.get(PORTFOLIO, headers=headers).json() == []
    project_id = _published_project(client)
    assert client.get(PORTFOLIO, headers=headers).json()[0]["current_version_number"] == 1
    editable = client.get(f"/api/v1/projects/{project_id}/editable-data", headers=PM).json()
    spec = editable["product_specs"][0]
    created = client.post(
        f"/api/v1/projects/{project_id}/change-sets",
        headers={**PM, "X-Idempotency-Key": "executive-republish-change"},
        json={
            "base_version_number": 1,
            "reason": "Publish next version",
            "operations": [
                {
                    "op": "replace",
                    "resource": "product_spec",
                    "key": str(spec["row_number"]),
                    "value": {**spec, "notes": "Updated version"},
                },
            ],
        },
    )
    assert created.status_code == 201, created.text
    published = client.post(
        f"/api/v1/change-sets/{created.json()['id']}/publish",
        headers={**PM, "X-Idempotency-Key": "executive-republish"},
        json={"expected_project_version": 1},
    )
    assert published.status_code == 200, published.text
    assert client.get(PORTFOLIO, headers=headers).json()[0]["current_version_number"] == 2
    detail = client.get(f"{PORTFOLIO}/{project_id}", headers=headers)
    assert detail.status_code == 200
    assert detail.json()["current_version_number"] == 2
    assert_no_private_fields(detail.json())


def test_exec15_batch_matches_detail_and_uses_one_runtime_query(executive_client):
    from sqlalchemy import event

    client = executive_client
    headers, _ = _login(client, "dev:batch-risk")
    activate(client, headers)
    project_id = _published_project(client)
    from project_manager_api.services.operations import current_business_date

    with client.app.state.session_factory() as session:
        original = session.scalar(
            select(ProjectVersion).where(ProjectVersion.project_id == uuid.UUID(project_id))
        )
        second = Project(code="BATCH2", name="Batch 2", status="active", current_version_number=1)
        second.versions.append(
            ProjectVersion(
                version_number=1,
                template_id=original.template_id,
                template_version=original.template_version,
                document_version=original.document_version,
                content_sha256="batch",
                snapshot=original.snapshot,
            )
        )
        session.add(second)
        session.flush()
        second_id = str(second.id)
        snapshot = original.snapshot
        milestone = snapshot["milestones"][0]
        today = current_business_date(client.app.state.settings)
        session.add(
            MilestoneRuntimeState(
                project_id=uuid.UUID(project_id),
                milestone_code=milestone["code"],
                schedule_plan_name=snapshot["active_plan_name"],
                schedule={
                    "state": "scheduled",
                    "start_date": (today - timedelta(days=2)).isoformat(),
                    "end_date": (today - timedelta(days=1)).isoformat(),
                },
            )
        )
        session.commit()
    statements = []

    def record(_conn, _cursor, statement, _parameters, _context, _many):
        if "from milestone_runtime_states" in statement.lower():
            statements.append(statement)

    event.listen(client.app.state.engine, "before_cursor_execute", record)
    try:
        response = client.get(PORTFOLIO, headers=headers, params={"status": "all"})
    finally:
        event.remove(client.app.state.engine, "before_cursor_execute", record)
    assert response.status_code == 200
    assert len(statements) == 1
    item = next(row for row in response.json() if row["id"] == project_id)
    other = next(row for row in response.json() if row["id"] == second_id)
    detail = client.get(f"{PORTFOLIO}/{project_id}", headers=headers).json()
    fields = ("code", "name", "start_date", "end_date", "risk")
    expected = [
        {key: milestone[key] for key in fields}
        for milestone in detail["milestones"]
        if milestone["state"] != "not_applicable" and milestone["risk"] in ("overdue", "upcoming")
    ]
    assert item["risk_milestones"] == expected
    assert any(row["code"] == milestone["code"] and row["risk"] == "overdue" for row in expected)
    assert other["risk_milestones"] == [
        {key: row[key] for key in fields}
        for row in client.get(f"{PORTFOLIO}/{second_id}", headers=headers).json()["milestones"]
        if row["state"] != "not_applicable" and row["risk"] in ("overdue", "upcoming")
    ]
    assert "risk_milestones" not in detail
    assert "risk_milestones" not in client.get(PORTFOLIO, headers=headers).json()[0]
    with client.app.state.session_factory() as session:
        session.get(Project, uuid.UUID(project_id)).status = "closed"
        session.commit()
    assert (
        next(
            row
            for row in client.get(PORTFOLIO, headers=headers, params={"status": "all"}).json()
            if row["id"] == project_id
        )["risk_milestones"]
        == []
    )
