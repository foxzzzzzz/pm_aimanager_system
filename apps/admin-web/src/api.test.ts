import { afterEach, describe, expect, it, vi } from "vitest";

import { api, clearAdminToken, executiveAccessApi, setAdminToken } from "./api";

describe("administrator API authentication", () => {
  afterEach(() => {
    clearAdminToken();
    vi.unstubAllGlobals();
  });

  it("uses a runtime bearer token and never sends a caller supplied actor id", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);
    setAdminToken("runtime-secret");

    await api.listProjects();

    const options = fetchMock.mock.calls[0][1] as RequestInit;
    expect(options.headers).toMatchObject({ Authorization: "Bearer runtime-secret" });
    expect(options.headers).not.toHaveProperty("X-Actor-Id");
  });

  it("keeps executive credentials separate across all invitation calls and project calls", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    setAdminToken("project-secret");
    const storageWrite = vi.spyOn(Storage.prototype, "setItem");

    await executiveAccessApi.listInvitations("executive-secret");
    await executiveAccessApi.createInvitation("executive-secret", { display_name: "高管" });
    await executiveAccessApi.approveInvitation("executive-secret", "invitation-1");
    await executiveAccessApi.revokeInvitation("executive-secret", "invitation-1");
    expect(storageWrite).not.toHaveBeenCalled();
    storageWrite.mockRestore();
    await api.listProjects();

    expect(fetchMock.mock.calls.map(([url]) => url.split("/api/v1")[1])).toEqual([
      "/executive-access/invitations", "/executive-access/invitations",
      "/executive-access/invitations/invitation-1/approve",
      "/executive-access/invitations/invitation-1/revoke", "/projects",
    ]);
    for (const [, options] of fetchMock.mock.calls.slice(0, 4)) {
      expect(options.headers).toMatchObject({ Authorization: "Bearer executive-secret" });
      expect(options.headers).not.toHaveProperty("X-Actor-Id");
    }
    expect(fetchMock.mock.calls.slice(0, 4).map(([, options]) => options.method ?? "GET"))
      .toEqual(["GET", "POST", "POST", "POST"]);
    expect(fetchMock.mock.calls[1][1].headers).toHaveProperty("Content-Type", "application/json");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ display_name: "高管" });
    expect(fetchMock.mock.calls[4][1].headers).toMatchObject({ Authorization: "Bearer project-secret" });
  });

  it("never falls back to the project bearer when the executive token is empty", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    setAdminToken("project-secret");

    await executiveAccessApi.listInvitations("");
    await executiveAccessApi.createInvitation("", { display_name: "高管" });
    await executiveAccessApi.approveInvitation("", "invitation-1");
    await executiveAccessApi.revokeInvitation("", "invitation-1");

    for (const [, options] of fetchMock.mock.calls) {
      expect(options.headers).not.toHaveProperty("Authorization");
    }
  });

  it("sends retrospective writes with independent idempotency keys and expected revisions", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    setAdminToken("runtime-secret");
    await api.retrospectiveOptions("p1");
    await api.listRetrospectives("p1");
    await api.getRetrospective("r1");
    await api.createRetrospective("p1", { baseline_version_number: 1, baseline_plan_name: "原计划" });
    await api.updateRetrospective("r1", { expected_revision: 2, baseline_confirmed: true, baseline_note: "已核对", reason_reviews: [], improvements: [] });
    await api.confirmRetrospective("r1", 3);
    expect(fetchMock.mock.calls.map(([url]) => url.split("/api/v1")[1])).toEqual([
      "/projects/p1/retrospective-options", "/projects/p1/retrospectives", "/retrospectives/r1",
      "/projects/p1/retrospectives", "/retrospectives/r1", "/retrospectives/r1/confirm",
    ]);
    const keys = fetchMock.mock.calls.slice(3).map(([, options]) => {
      expect(options.headers).toMatchObject({ Authorization: "Bearer runtime-secret", "Content-Type": "application/json" });
      return options.headers["X-Idempotency-Key"];
    });
    expect(new Set(keys).size).toBe(3);
    expect(fetchMock.mock.calls[4][1].method).toBe("PATCH");
    expect(JSON.parse(fetchMock.mock.calls[5][1].body)).toEqual({ expected_revision: 3 });
  });
});
