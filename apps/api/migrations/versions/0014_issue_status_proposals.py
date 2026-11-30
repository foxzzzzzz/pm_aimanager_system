"""Add approval proposals for issue status changes."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0014_issue_status_proposals"
down_revision: str | None = "0013_retrospective_reports"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "issue_status_proposals",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("issue_id", sa.Uuid(), nullable=False),
        sa.Column("expected_revision", sa.Integer(), nullable=False),
        sa.Column("original_status", sa.String(length=32), nullable=False),
        sa.Column("proposed_status", sa.String(length=32), nullable=False),
        sa.Column("owner_name", sa.String(length=255), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("submitted_by_actor_id", sa.String(length=128), nullable=False),
        sa.Column("resolved_by_actor_id", sa.String(length=128), nullable=True),
        sa.Column("resolution_reason", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["issue_id"], ["issues.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["project_id"], ["projects.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_issue_status_proposals_project_id"),
        "issue_status_proposals",
        ["project_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_issue_status_proposals_issue_id"),
        "issue_status_proposals",
        ["issue_id"],
        unique=False,
    )

    op.create_index(
        "uq_issue_status_proposals_pending_issue", "issue_status_proposals", ["issue_id"],
        unique=True, sqlite_where=sa.text("status = 'pending'"),
        postgresql_where=sa.text("status = 'pending'"),
    )


def downgrade() -> None:
    op.drop_index("uq_issue_status_proposals_pending_issue", table_name="issue_status_proposals")
    op.drop_index(op.f("ix_issue_status_proposals_issue_id"), table_name="issue_status_proposals")
    op.drop_index(op.f("ix_issue_status_proposals_project_id"), table_name="issue_status_proposals")
    op.drop_table("issue_status_proposals")
