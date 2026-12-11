import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../api", () => ({ api: { uploadImport: vi.fn(), publishImport: vi.fn() } }));

import ImportPage from "./ImportPage";
import { api } from "../api";

describe("ImportPage", () => {
  afterEach(cleanup);

  it.each(["V1.5", undefined])("shows the document version only when reported (%s)", async (documentVersion) => {
    vi.mocked(api.uploadImport).mockResolvedValueOnce({
      id: "import-one", project_id: "one", filename: "project.xlsx", status: "parsed",
      base_version_number: 1, diff: [], diff_count: 0,
      report: {
        ...(documentVersion ? { document_version: documentVersion } : {}),
        counts: { product_specs: 2, members: 3, milestones: 4, plan_versions: 1 }, warnings: [],
      },
    });
    const { container } = render(
      <ImportPage
        project={{ id: "one", code: "ONE", name: "One", status: "active", current_version_number: 1 }}
        onPublished={vi.fn()} onProjectCreated={vi.fn()}
      />,
    );
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(["workbook"], "project.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })] },
    });
    const analyze = screen.getByRole("button", { name: "解析并生成差异" });
    await waitFor(() => expect(analyze).toBeEnabled());
    fireEvent.click(analyze);
    await screen.findByText("导入报告");
    expect(screen.getByText("规格").closest("tr")).toHaveTextContent("2");
    if (documentVersion) {
      expect(screen.getByText("文档版本")).toBeInTheDocument();
      expect(screen.getByText(documentVersion)).toBeInTheDocument();
    } else {
      expect(screen.queryByText("文档版本")).not.toBeInTheDocument();
    }
  });

  it("clears an analyzed record when the selected project changes", async () => {
    const first = { id: "one", code: "ONE", name: "One", status: "active", current_version_number: 1 };
    const second = { id: "two", code: "TWO", name: "Two", status: "active", current_version_number: 1 };
    const { rerender } = render(
      <ImportPage project={first} onPublished={vi.fn()} onProjectCreated={vi.fn()} />,
    );

    rerender(<ImportPage project={second} onPublished={vi.fn()} onProjectCreated={vi.fn()} />);

    await waitFor(() => expect(screen.getByText("TWO")).toBeInTheDocument());
    expect(screen.queryByText("ONE")).not.toBeInTheDocument();
  });
});
