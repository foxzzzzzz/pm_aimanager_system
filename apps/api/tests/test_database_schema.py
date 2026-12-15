from datetime import UTC, datetime
from pathlib import Path

from alembic import command
from alembic.config import Config
from pytest import MonkeyPatch
from sqlalchemy import create_engine, inspect, select
from sqlalchemy.orm import Session

from project_manager_api.db.base import Base
from project_manager_api.db.models import (
    BindingStatus,
    MemberBinding,
    MobileUser,
    Project,
    ProjectMembership,
    ProjectRole,
    ProjectVersion,
)

ROOT = Path(__file__).resolve().parents[3]


def test_database_metadata_contains_versioned_project_data_tables() -> None:
    assert set(Base.metadata.tables) == {
        "audit_logs",
        "change_proposals",
        "executive_access",
        "idempotency_records",
        "import_records",
        "issues",
        "issue_create_proposals",
        "issue_delete_proposals",
        "issue_status_proposals",
        "in_app_messages",
        "member_bindings",
        "milestone_runtime_states",
        "mobile_sessions",
        "mobile_users",
        "notification_deliveries",
        "project_memberships",
        "project_change_sets",
        "project_versions",
        "projects",
        "retrospective_reports",
        "wechat_subscription_grants",
    }
    assert "base_runtime_revision" in Base.metadata.tables["change_proposals"].c
    assert {
        "schedule_plan_name",
        "schedule_revision",
        "completion_revision",
    }.issubset(Base.metadata.tables["milestone_runtime_states"].c.keys())


def test_database_migration_chain_exists() -> None:
    migrations = list((ROOT / "apps" / "api" / "migrations" / "versions").glob("*.py"))

    assert len(migrations) == 15
    revisions = "\n".join(path.read_text(encoding="utf-8") for path in migrations)
    assert 'revision: str = "0001_phase1"' in revisions
    assert 'revision: str = "0002_phase2"' in revisions
    assert 'revision: str = "0003_phase3"' in revisions
    assert 'revision: str = "0004_phase31"' in revisions
    assert 'revision: str = "0005_phase4"' in revisions
    assert 'revision: str = "0006_change_sets"' in revisions
    assert 'revision: str = "0007_reliability_hardening"' in revisions
    assert 'revision: str = "0008_issue_raci"' in revisions
    assert 'revision: str = "0009_project_manager_permissions"' in revisions
    assert 'revision: str = "0010_issue_create_proposals"' in revisions
    assert 'revision: str = "0011_issue_delete_proposals"' in revisions
    assert 'revision: str = "0012_milestone_runtime_states"' in revisions
    assert 'revision: str = "0013_retrospective_reports"' in revisions
    assert 'revision: str = "0014_issue_status_proposals"' in revisions
    assert 'revision: str = "0015_executive_access"' in revisions
    assert '"base_runtime_revision"' in revisions
    assert "substr(phone, length(phone) - 3, 4)" in revisions
    for table in (
        "audit_logs",
        "change_proposals",
        "idempotency_records",
        "issues",
        "issue_create_proposals",
        "issue_delete_proposals",
        "issue_status_proposals",
        "project_memberships",
        "project_change_sets",
        "mobile_users",
        "mobile_sessions",
        "member_bindings",
        "milestone_runtime_states",
        "in_app_messages",
    ):
        assert f'"{table}",' in revisions


def test_executive_access_migration_preserves_project_data(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.delenv("PROJECT_MANAGER_DATABASE_URL", raising=False)
    _check_executive_access_migration(f"sqlite:///{tmp_path / 'executive-migration.db'}")


def _check_executive_access_migration(database_url: str) -> None:
    config = Config(str(ROOT / "apps" / "api" / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", database_url)
    previous = "0014_issue_status_proposals"
    command.upgrade(config, previous)

    engine = create_engine(database_url)
    tables = [
        Base.metadata.tables[name]
        for name in ("projects", "project_versions", "project_memberships", "member_bindings")
    ]
    try:
        with Session(engine) as session:
            project = Project(code="EX-01", name="Existing project", current_version_number=1)
            user = MobileUser(openid="existing-member", display_name="Existing member")
            session.add_all([project, user])
            session.flush()
            actor_id = f"mobile:{user.id}"
            session.add_all([
                MemberBinding(
                    project_id=project.id,
                    member_name=user.display_name,
                    user_id=user.id,
                    actor_id=actor_id,
                    invitation_token_hash="a" * 64,
                    status=BindingStatus.BOUND,
                    invitation_expires_at=datetime(2026, 12, 10, tzinfo=UTC),
                ),
                ProjectMembership(
                    project_id=project.id, actor_id=actor_id, role=ProjectRole.MANAGER
                ),
                ProjectVersion(
                    project_id=project.id,
                    version_number=1,
                    template_id="lyra",
                    template_version="1.0",
                    document_version="1",
                    content_sha256="b" * 64,
                    snapshot={"members": [{"name": user.display_name}]},
                ),
            ])
            session.commit()

        with engine.connect() as connection:
            before = [connection.execute(select(table)).all() for table in tables]
            assert all(before)

        for revision, has_executive_table in (("head", True), (previous, False), ("head", True)):
            if has_executive_table:
                command.upgrade(config, revision)
            else:
                command.downgrade(config, revision)
            assert inspect(engine).has_table("executive_access") == has_executive_table
            with engine.connect() as connection:
                assert [connection.execute(select(table)).all() for table in tables] == before
    finally:
        engine.dispose()
