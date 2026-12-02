import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockQuery, renderAdmin } from "../../test/fixtures";
import { AdminAuditLogPanel } from "./AdminAuditLogPanel";
import { SettingsPage } from "./SettingsPage";

const { useAdminAuditLogMock } = vi.hoisted(() => ({
  useAdminAuditLogMock: vi.fn(),
}));

vi.mock("../../api/queries", () => ({
  useAdminAuditLog: useAdminAuditLogMock,
  useRuntimeMetrics: () => mockQuery({ completed: 1, failed: 0, interrupted: 0, inFlight: 0, successRate: 1, avgDurationMs: 10, uptimeMs: 5000, droppedLogLines: 0, droppedRequests: 0 }),
  useRuntimeRequests: () => mockQuery({ entries: [] }),
  useRuntimeLogs: () => mockQuery({ entries: [], counts: { task: 0, chat: 0, sys: 0 }, dropped: 0 }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  useAdminAuditLogMock.mockReturnValue(mockQuery({
    items: [{ id: "uuid-1", actor: "owner", method: "PUT", path: "/admin/content/:slug", statusCode: 200, durationMs: 12, createdAt: "2026-11-28T10:00:00.000Z" }],
    next: "uuid-1",
  }));
});

describe("AdminAuditLogPanel & SettingsPage 系统日志三层归位", () => {
  it("支持「仅看写操作 / 全部」切换与 before 游标翻页", () => {
    renderAdmin(<AdminAuditLogPanel />);
    expect(screen.getByRole("heading", { name: "人工操作审计" })).toBeTruthy();
    expect(screen.getByText("PUT /admin/content/:slug")).toBeTruthy();
    expect(useAdminAuditLogMock).toHaveBeenLastCalledWith({ writeOnly: true, before: null });

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    expect(useAdminAuditLogMock).toHaveBeenLastCalledWith({ writeOnly: false, before: null });

    fireEvent.click(screen.getByRole("button", { name: /加载更早/ }));
    expect(useAdminAuditLogMock).toHaveBeenLastCalledWith({ writeOnly: false, before: "uuid-1" });
  });

  it("SettingsPage 删除重复埋点表，展示运行诊断与系统日志三层摘要", async () => {
    renderAdmin(<SettingsPage />, "/settings#runtime");
    expect(screen.getByText("运行诊断与系统日志")).toBeTruthy();
    expect(screen.getByText("实时指标 · 800行运行日志 · 持久操作审计")).toBeTruthy();
    expect(screen.queryByText(/本次会话交互埋点/)).toBeNull();
    expect(await screen.findByRole("heading", { name: "人工操作审计" })).toBeTruthy();
  });
});
