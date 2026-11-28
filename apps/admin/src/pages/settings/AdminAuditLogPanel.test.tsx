import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdminAuditLogPanel } from "./AdminAuditLogPanel";
import { SettingsPage } from "./SettingsPage";

const { useAdminAuditLogMock } = vi.hoisted(() => ({
  useAdminAuditLogMock: vi.fn(),
}));

vi.mock("../../api/queries", () => ({
  useAdminAuditLog: useAdminAuditLogMock,
  useRuntimeMetrics: () => ({ isPending: false, isError: false, data: { completed: 1, failed: 0, interrupted: 0, inFlight: 0, successRate: 1, avgDurationMs: 10, uptimeMs: 5000, droppedLogLines: 0, droppedRequests: 0 }, dataUpdatedAt: Date.now(), refetch: vi.fn() }),
  useRuntimeRequests: () => ({ isPending: false, isError: false, data: { entries: [] }, dataUpdatedAt: Date.now(), refetch: vi.fn() }),
  useRuntimeLogs: () => ({ isPending: false, isError: false, data: { entries: [], counts: { task: 0, chat: 0, sys: 0 }, dropped: 0 }, refetch: vi.fn() }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  useAdminAuditLogMock.mockReturnValue({
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    data: {
      items: [
        { id: "uuid-1", actor: "owner", method: "PUT", path: "/admin/content/:slug", statusCode: 200, durationMs: 12, createdAt: "2026-11-28T10:00:00.000Z" },
      ],
      next: "uuid-1",
    },
  });
});

function renderAudit() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AdminAuditLogPanel />
    </QueryClientProvider>,
  );
}

describe("AdminAuditLogPanel & SettingsPage 系统日志三层归位", () => {
  it("支持「仅看写操作 / 全部」切换与 before 游标翻页，并标明 SQLite fail-closed 口径", () => {
    renderAudit();
    expect(screen.getByText(/持久人工操作审计（SQLite · fail-closed/)).toBeTruthy();
    expect(screen.getByText("PUT /admin/content/:slug")).toBeTruthy();
    expect(useAdminAuditLogMock).toHaveBeenLastCalledWith({ writeOnly: true, before: null });

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    expect(useAdminAuditLogMock).toHaveBeenLastCalledWith({ writeOnly: false, before: null });

    fireEvent.click(screen.getByRole("button", { name: /加载更早/ }));
    expect(useAdminAuditLogMock).toHaveBeenLastCalledWith({ writeOnly: false, before: "uuid-1" });
  });

  it("SettingsPage 删除重复埋点表，展示运行诊断与系统日志三层摘要", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/settings#runtime"]}>
          <SettingsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByText("运行诊断与系统日志")).toBeTruthy();
    expect(screen.getByText("实时指标 · 800行运行日志 · 持久操作审计")).toBeTruthy();
    expect(screen.queryByText(/本次会话交互埋点/)).toBeNull();
    expect(await screen.findByText(/持久人工操作审计/)).toBeTruthy();
  });
});
