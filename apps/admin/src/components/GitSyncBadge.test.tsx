import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentSyncStatus } from "@walker/shared/ops";
import { GitSyncBadge } from "./GitSyncBadge";

const { useContentSyncStatusMock } = vi.hoisted(() => ({ useContentSyncStatusMock: vi.fn() }));
vi.mock("../api/queries", () => ({ useContentSyncStatus: useContentSyncStatusMock }));

function mockStatus(patch: Partial<ContentSyncStatus> = {}): ContentSyncStatus {
  return {
    available: true, behind: 0, ahead: 0, headCommit: "abc1234", remoteCommit: "abc1234",
    dirtyFiles: [], incomingFiles: [], lastCheckedAt: "2026-11-23T06:00:00Z", ...patch,
  };
}

describe("GitSyncBadge（诚实状态指示，禁止假绿灯）", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    { label: "fetchError 存在时诚实显示远端探测失败", patch: { fetchError: "ssh timeout" }, expected: "远端探测失败" },
    { label: "同篇冲突时诚实暴露冲突数", patch: { dirtyFiles: ["a.md"], conflicts: ["a.md"] }, expected: /存在 1 篇同篇冲突/ },
    { label: "behind > 0 时提示待拉取数量", patch: { behind: 2 }, expected: "待拉取 (2)" },
  ])("$label", ({ patch, expected }) => {
    useContentSyncStatusMock.mockReturnValue({ data: mockStatus(patch) });
    render(<MemoryRouter><GitSyncBadge /></MemoryRouter>);
    expect(screen.getByRole("link", { name: expected }).getAttribute("href")).toBe("/content");
    expect(screen.queryByText(/GitHub 已同步/)).toBeNull();
  });
});
