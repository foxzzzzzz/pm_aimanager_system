from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import case, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from project_manager_api.db.models import AuditLog, ExecutiveAccess, MobileUser
from project_manager_api.services.errors import (
    ConflictError,
    ForbiddenError,
    NotFoundError,
    ServiceError,
)


def _utc_timestamp(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.replace(tzinfo=value.tzinfo or UTC).astimezone(UTC).isoformat()


def _payload(record: ExecutiveAccess) -> dict[str, Any]:
    return {
        "id": str(record.id),
        "status": record.status,
        "display_name": record.display_name,
        "user_id": str(record.user_id) if record.user_id else None,
        "created_at": _utc_timestamp(record.created_at),
        "invitation_expires_at": _utc_timestamp(record.invitation_expires_at),
        "accepted_at": _utc_timestamp(record.accepted_at),
        "approved_at": _utc_timestamp(record.approved_at),
        "revoked_at": _utc_timestamp(record.revoked_at),
        "created_by_actor_id": record.created_by_actor_id,
        "approved_by_actor_id": record.approved_by_actor_id,
        "revoked_by_actor_id": record.revoked_by_actor_id,
    }


def require_executive_access(session: Session, user: MobileUser) -> None:
    active = session.scalar(
        select(ExecutiveAccess.id).where(
            ExecutiveAccess.user_id == user.id, ExecutiveAccess.status == "active"
        )
    )
    if active is None:
        raise ForbiddenError("active executive access is required")


class ExecutiveAccessService:
    def __init__(self, session: Session) -> None:
        self.session = session

    def create_invitation(
        self, display_name: str, actor_id: str, invitation_days: int
    ) -> dict[str, Any]:
        if not display_name.strip() or len(display_name) > 255 or invitation_days <= 0:
            raise ServiceError("valid display name and positive invitation days are required")
        token = secrets.token_urlsafe(32)
        record = ExecutiveAccess(
            display_name=display_name.strip(),
            invitation_token_hash=hashlib.sha256(token.encode()).hexdigest(),
            invitation_expires_at=datetime.now(UTC) + timedelta(days=invitation_days),
            created_by_actor_id=actor_id,
            status="invited",
        )
        self.session.add(record)
        self.session.flush()
        self._audit(record, actor_id, "executive.invitation_created", None)
        return {**_payload(record), "invitation_token": token}

    def list_invitations(self) -> list[dict[str, Any]]:
        rows = self.session.execute(
            select(ExecutiveAccess, MobileUser.display_name)
            .outerjoin(MobileUser, ExecutiveAccess.user_id == MobileUser.id)
            .order_by(ExecutiveAccess.created_at.desc(), ExecutiveAccess.id)
        )
        return [
            {**_payload(record), "applicant_display_name": applicant_name}
            for record, applicant_name in rows
        ]

    def accept_invitation(self, invitation_token: str, user: MobileUser) -> dict[str, Any]:
        record = self.session.scalar(
            select(ExecutiveAccess).where(
                ExecutiveAccess.invitation_token_hash
                == hashlib.sha256(invitation_token.encode()).hexdigest()
            )
        )
        if record is None:
            raise NotFoundError("executive invitation not found")
        now = datetime.now(UTC)
        changed = self.session.scalar(
            update(ExecutiveAccess)
            .where(
                ExecutiveAccess.id == record.id,
                ExecutiveAccess.status == "invited",
                ExecutiveAccess.user_id.is_(None),
                ExecutiveAccess.invitation_expires_at > now,
            )
            .values(status="pending_review", user_id=user.id, accepted_at=now)
            .returning(ExecutiveAccess.id)
            .execution_options(synchronize_session=False)
        )
        if changed is None:
            raise ConflictError("executive invitation expired or already used")
        self.session.refresh(record)
        return {"id": str(record.id), "status": record.status}

    def status(self, user: MobileUser) -> dict[str, Any]:
        record = self.session.scalar(
            select(ExecutiveAccess)
            .where(ExecutiveAccess.user_id == user.id)
            .order_by(
                case(
                    (ExecutiveAccess.status == "active", 0),
                    (ExecutiveAccess.status == "pending_review", 1),
                    else_=2,
                ),
                ExecutiveAccess.created_at.desc(),
                ExecutiveAccess.id,
            )
            .limit(1)
        )
        return {"id": str(record.id), "status": record.status} if record else {"status": "none"}

    def approve(self, invitation_id: UUID, actor_id: str) -> dict[str, Any]:
        record = self._get(invitation_id)
        if record.status != "pending_review":
            raise ConflictError("executive invitation is not awaiting approval")
        before = _payload(record)
        try:
            with self.session.begin_nested():
                changed = self.session.scalar(
                    update(ExecutiveAccess)
                    .where(
                        ExecutiveAccess.id == invitation_id,
                        ExecutiveAccess.status == "pending_review",
                        ExecutiveAccess.user_id.is_not(None),
                    )
                    .values(
                        status="active",
                        approved_by_actor_id=actor_id,
                        approved_at=datetime.now(UTC),
                    )
                    .returning(ExecutiveAccess.id)
                    .execution_options(synchronize_session=False)
                )
                if changed is None:
                    raise ConflictError("executive invitation is not awaiting approval")
        except IntegrityError as exc:
            raise ConflictError("user already has active executive access") from exc
        self.session.refresh(record)
        self._audit(record, actor_id, "executive.access_approved", before)
        return _payload(record)

    def revoke(self, invitation_id: UUID, actor_id: str) -> dict[str, Any]:
        record = self._get(invitation_id)
        before = _payload(record)
        if record.status == "revoked":
            raise ConflictError("executive access is already revoked")
        changed = self.session.scalar(
            update(ExecutiveAccess)
            .where(
                ExecutiveAccess.id == invitation_id,
                ExecutiveAccess.status == record.status,
            )
            .values(status="revoked", revoked_by_actor_id=actor_id, revoked_at=datetime.now(UTC))
            .returning(ExecutiveAccess.id)
            .execution_options(synchronize_session=False)
        )
        if changed is None:
            raise ConflictError("executive access changed concurrently")
        self.session.refresh(record)
        self._audit(record, actor_id, "executive.access_revoked", before)
        return _payload(record)

    def _get(self, invitation_id: UUID) -> ExecutiveAccess:
        record = self.session.get(ExecutiveAccess, invitation_id, populate_existing=True)
        if record is None:
            raise NotFoundError("executive invitation not found")
        return record

    def _audit(
        self, record: ExecutiveAccess, actor_id: str, action: str, before: dict[str, Any] | None
    ) -> None:
        self.session.add(
            AuditLog(
                project_id=None,
                actor_id=actor_id,
                source="admin",
                action=action,
                entity_type="executive_access",
                entity_id=str(record.id),
                before_value=before,
                after_value=_payload(record),
            )
        )
        self.session.flush()
