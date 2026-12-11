"""Document V1.5 shares the 28-node structural and numbering family."""

import re
import uuid
from pathlib import Path

import pytest
from openpyxl import load_workbook
from sqlalchemy import select
from test_software_template import (
    OLD,
    _import,
    _published,
)
from test_software_template import (
    new_workbook as new_workbook,
)
from test_software_template import (
    registry as registry,
)
from test_software_template import (
    service as service,
)
from test_software_template import (
    sw_dir as sw_dir,
)

from project_manager_api.db.models import MilestoneRuntimeState
from project_manager_api.imports.errors import WorkbookValidationError


@pytest.fixture
def v15(new_workbook: Path) -> Path:
    workbook = load_workbook(new_workbook)
    team = workbook["项目团队构成"]
    for merged in list(team.merged_cells.ranges):
        team.unmerge_cells(str(merged))
    # Copy rather than insert: openpyxl does not translate cross-sheet formulas.
    for row in range(26, 22, -1):
        for column in range(1, 7):
            team.cell(row + 2, column).value = team.cell(row, column).value
    for row, role in ((23, "认证专员"), (24, "品质执行")):
        for column in range(1, 7):
            team.cell(row, column).value = None
        team.cell(row, 2).value = role
        team.cell(row, 3).value = f"测试{role}"
    for row in workbook["项目进度表"]:
        for cell in row:
            if cell.data_type == "f":
                cell.value = re.sub(
                    r"(!C)(2[3-6])\b",
                    lambda m: f"{m[1]}{int(m[2]) + 2}",
                    cell.value,
                )
    progress = workbook["项目进度表"]
    for column in range(2, 30):
        if progress.cell(2, column).value == "认证":
            progress.cell(11, column).value = "='项目团队构成'!C23"
            progress.cell(12, column).value = "='项目团队构成'!C23"
    spec = workbook["产品规格书"]
    spec["A1"] = re.sub(r"V[\d.]+", "V1.5", spec["A1"].value)
    path = new_workbook.with_name("renamed.xlsx")
    workbook.save(path)
    workbook.close()
    return path


def test_v15_roles_formulas_and_report(v15, registry):
    cached = load_workbook(v15, data_only=True)
    assert cached["项目进度表"]["M11"].value is None
    cached.close()
    result = registry.parse(v15)
    source = load_workbook(v15)
    quality_manager = source["项目团队构成"]["C25"].value
    source.close()
    milestones = {milestone.name: milestone for milestone in result.draft.milestones}
    for name in ("EVT可靠性测试", "DVT可靠性测试", "PVT可靠性测试"):
        assert quality_manager in milestones[name].assignments["C"]
    assert result.draft.template_version == "1.1"
    assert result.draft.document_version == result.report.document_version == "V1.5"
    assert len(result.draft.milestones) == 28
    roles = {role.strip() for member in result.draft.members for role in member.role.split("/")}
    assert {"认证专员", "品质执行", "业务执行", "业务总监"} <= roles
    certification = milestones["认证"]
    assert certification.assignments["R"] == ["测试认证专员"]
    assert certification.assignments["A"] == ["测试认证专员"]


@pytest.mark.parametrize("cell", ["B23", "B24"])
@pytest.mark.parametrize("declared", [True, False])
def test_v15_missing_marker_is_precise(v15, registry, cell, declared):
    workbook = load_workbook(v15)
    workbook["项目团队构成"][cell] = "错误角色"
    if not declared:
        workbook["产品规格书"]["A1"] = workbook["产品规格书"]["A1"].value.replace("V1.5", "V1.4")
    workbook.save(v15)
    workbook.close()
    with pytest.raises(WorkbookValidationError, match=f"项目团队构成!{cell}"):
        registry.parse(v15)


@pytest.mark.parametrize("cell", ["C23", "C24", "C27", "C28"])
def test_v15_missing_owner(v15, registry, cell):
    workbook = load_workbook(v15)
    workbook["项目团队构成"][cell] = None
    workbook.save(v15)
    workbook.close()
    with pytest.raises(WorkbookValidationError, match=cell):
        registry.parse(v15)


def test_v15_merges_identity_and_rejects_unknown_assignment(v15, registry):
    workbook = load_workbook(v15)
    workbook["项目团队构成"]["C24"] = workbook["项目团队构成"]["C23"].value
    workbook.save(v15)
    members = registry.parse(v15).draft.members
    member = next(m for m in members if m.name == "测试认证专员")
    assert "认证专员" in member.role and "品质执行" in member.role
    workbook["项目进度表"]["B11"] = "不存在的成员"
    workbook.save(v15)
    workbook.close()
    with pytest.raises(WorkbookValidationError, match="项目进度表!B11"):
        registry.parse(v15)


def test_v15_upgrade_preserves_legacy_codes_and_runtime(v15, registry, service):
    project_id = _published(service, registry, OLD)
    completed = {"state": "scheduled", "start_date": "2026-09-01", "end_date": "2026-09-01"}
    state = MilestoneRuntimeState(
        project_id=project_id,
        milestone_code="M09",
        actual_completion=completed.copy(),
        completion_revision=3,
    )
    service.session.add(state)
    service.session.commit()
    imported = _import(service, registry, project_id, v15)
    assert imported["report"]["document_version"] == "V1.5"
    service.publish_import(uuid.UUID(imported["id"]), 1)
    service.session.commit()
    names = {m["name"]: m["code"] for m in service.review(project_id)["milestones"]}
    assert names["EVT装机"] == "M09"
    assert names["驱动bring up"] == "M25"
    stored = service.session.scalar(select(MilestoneRuntimeState))
    assert stored is not None
    assert stored.completion_revision == 3
    assert stored.actual_completion == completed
    assert _import(service, registry, project_id, v15)["diff"] == []


def test_v15_structural_detection_survives_retitled_workbook(v15, registry):
    workbook = load_workbook(v15)
    workbook["产品规格书"]["A1"] = workbook["产品规格书"]["A1"].value.replace("V1.5", "V1.4")
    workbook.save(v15)
    workbook.close()
    roles = "、".join(m.role for m in registry.parse(v15).draft.members)
    assert "业务执行" in roles and "业务总监" in roles


@pytest.mark.parametrize("cell,role", [("B23", "认证专员"), ("B24", "品质执行")])
def test_v14_partial_marker_keeps_original_range(new_workbook, registry, cell, role):
    workbook = load_workbook(new_workbook)
    workbook["项目团队构成"][cell] = role
    workbook.save(new_workbook)
    workbook.close()
    assert registry.parse(new_workbook).draft.template_version == "1.1"
