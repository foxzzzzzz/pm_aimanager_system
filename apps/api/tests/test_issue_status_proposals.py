from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient
from test_mobile_workflow import (
    PM,
    _invite,
    _login,
    _published_project,
)
from test_mobile_workflow import (
    mobile_workflow as _mobile_workflow,
)


@pytest.fixture
def mobile_workflow():
    yield from _mobile_workflow.__wrapped__()


def _setup(client: TestClient) -> tuple[str, dict[str, str], dict[str, str], dict[str, Any]]:
    project_id = _published_project(client)
    users = []
    for name, phone in [("成员10", "13800000010"), ("成员01", "13800000001")]:
        invitation = _invite(client, project_id, name, f"invite-status-{phone}")
        headers, _ = _login(client, f"dev:status-{phone}")
        accepted = client.post(
            "/api/v1/mobile/invitations/accept",
            headers=headers,
            json={"invitation_token": invitation["invitation_token"], "phone": phone},
        )
        assert accepted.status_code == 200
        users.append(headers)
    owner, manager = users
    created = client.post(
        f"/api/v1/mobile/projects/{project_id}/issue-create-proposals",
        headers={**owner, "X-Idempotency-Key": "create-status-issue"},
        json={
            "description": "状态审批验证",
            "impact": "影响试产",
            "owner_name": "成员10",
            "accountable_names": ["成员02"],
            "severity": "high",
            "due_date": "2026-12-20",
        },
    )
    assert created.status_code == 201, created.json()
    approved = client.post(
        f"/api/v1/mobile/issue-create-proposals/{created.json()['id']}/approve",
        headers={**manager, "X-Idempotency-Key": "approve-status-issue-create"},
    )
    assert approved.status_code == 200, approved.json()
    issue = client.get(f"/api/v1/mobile/projects/{project_id}/issues", headers=owner).json()[0]
    return project_id, owner, manager, issue


def _submit(client, project_id, owner, issue, key="submit-status", status="处理中"):
    return client.post(
        f"/api/v1/mobile/projects/{project_id}/issue-status-proposals",
        headers={**owner, "X-Idempotency-Key": key},
        json={"issue_id": issue["id"], "expected_revision": issue["revision"], "status": status},
    )


def _issue(client, project_id, headers):
    return client.get(f"/api/v1/mobile/projects/{project_id}/issues", headers=headers).json()[0]


def test_status_request_waits_for_mobile_manager_approval(mobile_workflow):
    client = mobile_workflow
    project_id, owner, manager, issue = _setup(client)
    requested = _submit(client, project_id, owner, issue)
    assert requested.status_code == 201, requested.json()
    proposal = requested.json()
    assert proposal["status"] == "pending"
    assert proposal["original_status"] == issue["status"]
    assert proposal["proposed_status"] == "处理中"
    unchanged = _issue(client, project_id, owner)
    assert (unchanged["status"], unchanged["revision"]) == (issue["status"], issue["revision"])
    queue = client.get(
        f"/api/v1/mobile/projects/{project_id}/issue-status-proposals", headers=manager
    )
    assert proposal["id"] in [item["id"] for item in queue.json()]
    approved = client.post(
        f"/api/v1/mobile/issue-status-proposals/{proposal['id']}/approve",
        headers={**manager, "X-Idempotency-Key": "approve-status"},
    )
    assert approved.status_code == 200, approved.json()
    assert approved.json()["status"] == "approved"
    changed = _issue(client, project_id, owner)
    assert (changed["status"], changed["revision"]) == ("处理中", issue["revision"] + 1)
    messages = client.get("/api/v1/mobile/messages", headers=owner).json()
    assert any(item["type"] == "issue_status_approved" for item in messages)
    audit = client.get(f"/api/v1/projects/{project_id}/audit-logs", headers=PM).json()
    actions = [item["action"] for item in audit]
    assert "issue_status_proposal.created" in actions
    assert "issue_status_proposal.approved" in actions
    assert (
        client.post(
            f"/api/v1/mobile/issue-status-proposals/{proposal['id']}/approve",
            headers={**manager, "X-Idempotency-Key": "approve-status-again"},
        ).status_code
        == 409
    )


def test_rejected_status_keeps_issue_and_allows_resubmission(mobile_workflow):
    client = mobile_workflow
    project_id, owner, manager, issue = _setup(client)
    proposal = _submit(client, project_id, owner, issue).json()
    endpoint = f"/api/v1/mobile/issue-status-proposals/{proposal['id']}/reject"
    assert (
        client.post(
            endpoint, headers={**manager, "X-Idempotency-Key": "reject-empty"}, json={"reason": ""}
        ).status_code
        == 422
    )
    rejected = client.post(
        endpoint,
        headers={**manager, "X-Idempotency-Key": "reject-status"},
        json={"reason": "请补充处理证据"},
    )
    assert rejected.status_code == 200, rejected.json()
    assert rejected.json()["status"] == "rejected"
    assert rejected.json()["resolution_reason"] == "请补充处理证据"
    unchanged = _issue(client, project_id, owner)
    assert (unchanged["status"], unchanged["revision"]) == (issue["status"], issue["revision"])
    messages = client.get("/api/v1/mobile/messages", headers=owner).json()
    assert any(item["type"] == "issue_status_rejected" for item in messages)
    resubmitted = _submit(client, project_id, owner, issue, "resubmit-status")
    assert resubmitted.status_code == 201, resubmitted.json()
    assert resubmitted.json()["id"] != proposal["id"]


def test_status_permissions_duplicate_and_stale_protection(mobile_workflow):
    client = mobile_workflow
    project_id, owner, manager, issue = _setup(client)
    assert _submit(client, project_id, manager, issue, "manager-cannot-submit").status_code == 403
    for headers, prefix in [(owner, "/mobile"), (owner, "")]:
        bypass = client.patch(
            f"/api/v1{prefix}/issues/{issue['id']}",
            headers={**headers, "X-Idempotency-Key": f"bypass-{prefix}"},
            json={"expected_revision": issue["revision"], "status": "处理中"},
        )
        assert bypass.status_code == 403, bypass.json()
    proposal = _submit(client, project_id, owner, issue).json()
    assert _submit(client, project_id, owner, issue, "duplicate-status").status_code == 409
    endpoint = f"/api/v1/mobile/issue-status-proposals/{proposal['id']}/approve"
    assert (
        client.post(
            endpoint, headers={**owner, "X-Idempotency-Key": "owner-cannot-approve"}
        ).status_code
        == 403
    )
    edited = client.patch(
        f"/api/v1/mobile/issues/{issue['id']}",
        headers={**owner, "X-Idempotency-Key": "ordinary-edit"},
        json={"expected_revision": issue["revision"], "impact": "更新影响说明"},
    )
    assert edited.status_code == 200, edited.json()
    assert (
        client.post(endpoint, headers={**manager, "X-Idempotency-Key": "approve-stale"}).status_code
        == 409
    )
    assert _issue(client, project_id, owner)["status"] == issue["status"]
    assert _submit(client, project_id, owner, issue, "submit-stale").status_code == 409

    queue = client.get(
        f"/api/v1/mobile/projects/{project_id}/issue-status-proposals", headers=manager
    ).json()
    assert next(item for item in queue if item["id"] == proposal["id"])["is_stale"] is True
    rejected = client.post(
        f"/api/v1/mobile/issue-status-proposals/{proposal['id']}/reject",
        headers={**manager, "X-Idempotency-Key": "reject-stale"},
        json={"reason": "版本已更新，请重新提交"},
    )
    assert rejected.status_code == 200, rejected.json()
    current = _issue(client, project_id, owner)
    assert _submit(client, project_id, owner, current, "resubmit-current").status_code == 201


def test_status_request_cannot_bypass_delete_approval(mobile_workflow):
    client = mobile_workflow
    project_id, owner, _, issue = _setup(client)
    closed = _submit(client, project_id, owner, issue, "cannot-close", status="已关闭")
    assert closed.status_code == 422, closed.json()
    assert _issue(client, project_id, owner)["status"] == issue["status"]


def test_equal_status_edit_preserves_intervening_approval(mobile_workflow, monkeypatch):
    from sqlalchemy import update

    from project_manager_api.db.models import Issue
    from project_manager_api.services.projects import ProjectService

    client = mobile_workflow
    project_id, owner, _, issue = _setup(client)
    update_as_member = ProjectService.update_issue_as_member

    def approve_then_update(service, loaded_issue, payload):
        # Simulate approval after the mobile status check, retaining its stale snapshot.
        service.session.execute(
            update(Issue)
            .where(Issue.id == loaded_issue.id)
            .values(status="处理中", revision=issue["revision"] + 1)
            .execution_options(synchronize_session=False)
        )
        assert loaded_issue.status == issue["status"]
        return update_as_member(service, loaded_issue, payload)

    monkeypatch.setattr(ProjectService, "update_issue_as_member", approve_then_update)
    edited = client.patch(
        f"/api/v1/mobile/issues/{issue['id']}",
        headers={**owner, "X-Idempotency-Key": "edit-racing-status-approval"},
        json={
            "expected_revision": issue["revision"] + 1,
            "status": issue["status"],
            "impact": "更新影响说明",
        },
    )
    assert edited.status_code == 200, edited.json()
    current = _issue(client, project_id, owner)
    assert current["status"] == "处理中"
    assert current["revision"] == issue["revision"] + 2
    assert current["impact"] == "更新影响说明"


def test_concurrent_status_submissions_and_resolutions_have_one_winner(mobile_workflow):
    from concurrent.futures import ThreadPoolExecutor

    client = mobile_workflow
    project_id, owner, manager, issue = _setup(client)
    with ThreadPoolExecutor(max_workers=2) as executor:
        submissions = list(
            executor.map(
                lambda key: _submit(client, project_id, owner, issue, key),
                ["concurrent-submit-one", "concurrent-submit-two"],
            )
        )
    assert sorted(response.status_code for response in submissions) == [201, 409]
    proposal = next(response.json() for response in submissions if response.status_code == 201)

    def resolve(action):
        return client.post(
            f"/api/v1/mobile/issue-status-proposals/{proposal['id']}/{action}",
            headers={**manager, "X-Idempotency-Key": f"concurrent-{action}"},
            json={"reason": "仍需补充信息"} if action == "reject" else None,
        )

    with ThreadPoolExecutor(max_workers=2) as executor:
        resolutions = list(executor.map(resolve, ["approve", "reject"]))
    assert sorted(response.status_code for response in resolutions) == [200, 409]
    winner = next(response.json() for response in resolutions if response.status_code == 200)
    current = _issue(client, project_id, owner)
    if winner["status"] == "approved":
        assert (current["status"], current["revision"]) == ("处理中", issue["revision"] + 1)
    else:
        assert winner["status"] == "rejected"
        assert (current["status"], current["revision"]) == (issue["status"], issue["revision"])
    queue = client.get(
        f"/api/v1/mobile/projects/{project_id}/issue-status-proposals", headers=manager
    ).json()
    assert (
        next(item for item in queue if item["id"] == proposal["id"])["status"] == winner["status"]
    )


def test_status_creation_rolls_back_if_audit_fails(mobile_workflow, monkeypatch):
    from project_manager_api.services.projects import ProjectService

    client = mobile_workflow
    project_id, owner, manager, issue = _setup(client)

    def fail_audit(*args, **kwargs):
        raise RuntimeError("audit persistence failed")

    with monkeypatch.context() as patch:
        patch.setattr(ProjectService, "_audit", fail_audit)
        with pytest.raises(RuntimeError, match="audit persistence failed"):
            _submit(client, project_id, owner, issue, "failed-status-audit")
    queue = client.get(
        f"/api/v1/mobile/projects/{project_id}/issue-status-proposals", headers=manager
    )
    assert queue.status_code == 200
    assert queue.json() == []
    assert _submit(client, project_id, owner, issue, "retry-status-after-audit").status_code == 201
