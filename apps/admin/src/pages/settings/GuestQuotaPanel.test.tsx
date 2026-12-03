import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockMutation, mockQuery } from "../../test/fixtures";
import { GuestQuotaPanel } from "./GuestQuotaPanel";

const { useGuestQuotaMock, useUpdateGuestQuotaMock, useResetGuestQuotasMock } = vi.hoisted(() => ({
  useGuestQuotaMock: vi.fn(),
  useUpdateGuestQuotaMock: vi.fn(),
  useResetGuestQuotasMock: vi.fn(),
}));

vi.mock("../../api/queries", () => ({
  useGuestQuota: useGuestQuotaMock,
  useUpdateGuestQuota: useUpdateGuestQuotaMock,
  useResetGuestQuotas: useResetGuestQuotasMock,
}));

function makeQuotaData(quota = 15) {
  return {
    quota,
    activeGuests: 3,
    totalExhausted: 0,
    jevRoi: { fastPathHits: 12, l1CacheHits: 4, savedTokensEstimate: 4200, avgLatencyMs: 18 },
  };
}

describe("GuestQuotaPanel（dirty lock · noValidate 焦点恢复 · L3 重置弹窗）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useGuestQuotaMock.mockReturnValue(mockQuery(makeQuotaData(15)));
    useUpdateGuestQuotaMock.mockReturnValue(mockMutation(async (quota: number) => ({ ok: true, quota })));
    useResetGuestQuotasMock.mockReturnValue(mockMutation(async () => ({ ok: true, quota: 15 })));
  });

  it("用户手改后打上 data-user-dirty 锁，后台 refetch 不覆写输入值，保存成功后解锁", async () => {
    const { rerender } = render(<GuestQuotaPanel />);
    const input = document.getElementById("guest-quota-input") as HTMLInputElement;
    expect(input.value).toBe("15");
    expect(input.getAttribute("data-user-dirty")).toBeNull();

    fireEvent.change(input, { target: { value: "88" } });
    expect(input.getAttribute("data-user-dirty")).toBe("true");
    expect(input.value).toBe("88");

    useGuestQuotaMock.mockReturnValue(mockQuery(makeQuotaData(25)));
    rerender(<GuestQuotaPanel />);
    expect((document.getElementById("guest-quota-input") as HTMLInputElement).value).toBe("88");

    fireEvent.click(screen.getByRole("button", { name: "保存额度" }));
    await waitFor(() => expect(input.getAttribute("data-user-dirty")).toBeNull());
    expect(input.value).toBe("88");
  });

  it("表单启用 noValidate：非法提交设置 aria-invalid + aria-describedby 并聚焦输入框", () => {
    const { container } = render(<GuestQuotaPanel />);
    const form = container.querySelector("form") as HTMLFormElement;
    expect(form.noValidate).toBe(true);

    const input = document.getElementById("guest-quota-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.submit(form);

    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole("alert").textContent).toContain("请输入 1 到 100,000 之间的整数额度");
  });

  it("清空已用记录先弹非阻塞确认 Dialog，确认后才调用 reset mutation", async () => {
    const resetMutate = vi.fn(async () => ({ ok: true, quota: 15 }));
    useResetGuestQuotasMock.mockReturnValue({ isPending: false, mutateAsync: resetMutate });

    render(<GuestQuotaPanel />);
    fireEvent.click(screen.getByRole("button", { name: "清空已用记录" }));

    expect(resetMutate).not.toHaveBeenCalled();
    expect(screen.getByText("将清空所有访客的已用额度计数，操作不可撤销。")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(resetMutate).toHaveBeenCalledTimes(1));
  });
});
