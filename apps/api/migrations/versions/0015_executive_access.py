"""Add independent executive invitations and access grants."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0015_executive_access"
down_revision: str | None = "0014_issue_status_proposals"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "executive_access",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("display_name", sa.String(255), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=True),
        sa.Column("invitation_token_hash", sa.String(64), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("invitation_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_by_actor_id", sa.String(128), nullable=False),
        sa.Column("approved_by_actor_id", sa.String(128), nullable=True),
        sa.Column("revoked_by_actor_id", sa.String(128), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["mobile_users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("invitation_token_hash"),
    )
    op.create_index("ix_executive_access_user_id", "executive_access", ["user_id"])
    op.create_index(
        "uq_executive_access_active_user",
        "executive_access",
        ["user_id"],
        unique=True,
        sqlite_where=sa.text("status = 'active'"),
        postgresql_where=sa.text("status = 'active'"),
    )


def downgrade() -> None:
    op.drop_index("uq_executive_access_active_user", table_name="executive_access")
    op.drop_index("ix_executive_access_user_id", table_name="executive_access")
    op.drop_table("executive_access")
