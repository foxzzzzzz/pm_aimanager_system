from __future__ import annotations

import uuid
from collections import Counter
from datetime import date
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from project_manager_api.db.models import (
    Issue,
    IssueStatus,
    MobileUser,
    Project,
    ProjectStatus,
    ProjectVersion,
)
from project_manager_api.services.errors import NotFoundError
from project_manager_api.services.executive_access import require_executive_access
from project_manager_api.services.milestone_runtime import effective_project_snapshot
from project_manager_api.services.operations import current_business_date
from project_manager_api.services.projects import milestone_risk
from project_manager_api.settings import AppSettings


class PortfolioService:
    def __init__(self, session: Session, settings: AppSettings, user: MobileUser):
        self.session = session
        self.settings = settings
        self.user = user

    def list_projects(self, status: ProjectStatus = ProjectStatus.ACTIVE) -> list[dict[str, Any]]:
        require_executive_access(self.session, self.user)
        projects = self.session.execute(
            select(Project, ProjectVersion)
            .join(
                ProjectVersion,
                (ProjectVersion.project_id == Project.id)
                & (ProjectVersion.version_number == Project.current_version_number),
            )
            .where(Project.status == status)
            .order_by(Project.created_at.desc(), Project.id)
        ).all()
        if not projects:
            return []
        issue_counts = {
            project_id: count
            for project_id, count in self.session.execute(
                select(Issue.project_id, func.count(Issue.id))
                .where(
                    Issue.project_id.in_([project.id for project, _ in projects]),
                    Issue.status.not_in(_resolved_statuses()),
                )
                .group_by(Issue.project_id)
            )
        }
        business_date = current_business_date(self.settings)
        return [
            self._summary(
                project,
                self._milestones(project, version, business_date),
                business_date,
                issue_counts.get(project.id, 0),
            )
            for project, version in projects
        ]

    def project_detail(self, project_id: uuid.UUID) -> dict[str, Any]:
        require_executive_access(self.session, self.user)
        row = self.session.execute(
            select(Project, ProjectVersion)
            .join(
                ProjectVersion,
                (ProjectVersion.project_id == Project.id)
                & (ProjectVersion.version_number == Project.current_version_number),
            )
            .where(Project.id == project_id)
        ).one_or_none()
        if row is None:
            raise NotFoundError("project not found")
        project, version = row
        business_date = current_business_date(self.settings)
        milestones = self._milestones(project, version, business_date)
        issues = list(
            self.session.scalars(
                select(Issue)
                .where(
                    Issue.project_id == project.id,
                    Issue.status.not_in(_resolved_statuses()),
                )
                .order_by(Issue.due_date, Issue.created_at, Issue.id)
            )
        )
        return {
            **self._summary(project, milestones, business_date, len(issues)),
            "milestones": milestones,
            "issues": [
                {
                    "id": str(issue.id),
                    "description": issue.description,
                    "status": issue.status,
                    "severity": issue.severity,
                    "due_date": issue.due_date.isoformat(),
                }
                for issue in issues
            ],
        }

    def _milestones(
        self, project: Project, version: ProjectVersion, business_date: date
    ) -> list[dict[str, Any]]:
        snapshot = effective_project_snapshot(self.session, project.id, version.snapshot)
        active_plan: dict[str, Any] = next(
            (
                plan
                for plan in snapshot.get("plan_versions", [])
                if plan.get("name") == snapshot.get("active_plan_name")
            ),
            {},
        )
        result = []
        for milestone in snapshot.get("milestones", []):
            plan = active_plan.get("milestones", {}).get(milestone.get("name"))
            completion = milestone.get("actual_completion", {})
            result.append(
                {
                    "code": milestone.get("code"),
                    "name": milestone.get("name"),
                    "state": plan.get("state") if plan else None,
                    "start_date": plan.get("start_date") if plan else None,
                    "end_date": plan.get("end_date") if plan else None,
                    "actual_start_date": completion.get("start_date"),
                    "actual_end_date": completion.get("end_date"),
                    "risk": milestone_risk(
                        {**milestone, "plan": plan},
                        business_date,
                        self.settings.mobile_upcoming_days,
                    ),
                }
            )
        return result

    @staticmethod
    def _summary(
        project: Project,
        milestones: list[dict[str, Any]],
        business_date: date,
        unresolved_issue_count: int,
    ) -> dict[str, Any]:
        risks = Counter(
            milestone["risk"]
            for milestone in milestones
            if milestone["state"] != "not_applicable"
        )
        return {
            "id": str(project.id),
            "code": project.code,
            "name": project.name,
            "status": project.status,
            "current_version_number": project.current_version_number,
            "business_date": business_date.isoformat(),
            "milestone_total_count": sum(risks.values()),
            "milestone_completed_count": risks["completed"],
            "milestone_upcoming_count": risks["upcoming"],
            "milestone_overdue_count": risks["overdue"],
            "unresolved_issue_count": unresolved_issue_count,
        }


def _resolved_statuses() -> tuple[str, ...]:
    return (IssueStatus.RESOLVED, IssueStatus.CLOSED, "resolved", "closed")
