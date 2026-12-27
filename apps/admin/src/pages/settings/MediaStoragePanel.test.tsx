import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaStorageConfigView } from "@walker/shared/media";
import { mockMutation, mockQuery } from "../../test/fixtures";
import { MediaStoragePanel } from "./MediaStoragePanel";

const {
  useMediaStorageConfigMock,
  useSaveMediaStorageConfigMock,
  useClearMediaStorageConfigMock,
  useTestMediaStorageMock,
} = vi.hoisted(() => ({
  useMediaStorageConfigMock: vi.fn(),
  useSaveMediaStorageConfigMock: vi.fn(),
  useClearMediaStorageConfigMock: vi.fn(),
  useTestMediaStorageMock: vi.fn(),
}));

vi.mock("../../api/queries", () => ({
  useMediaStorageConfig: useMediaStorageConfigMock,
  useSaveMediaStorageConfig: useSaveMediaStorageConfigMock,
  useClearMediaStorageConfig: useClearMediaStorageConfigMock,
  useTestMediaStorage: useTestMediaStorageMock,
}));

function makeConfig(overrides: Partial<MediaStorageConfigView> = {}): MediaStorageConfigView {
  return {
    mode: "local",
    endpoint: "",
    region: "auto",
    bucket: "",
    publicBaseUrl: "",
    accessKeyId: "",
    hasSecretAccessKey: false,
    configLocation: "/tmp/media-storage.json",
    localImageMaxBytes: 8 * 1024 * 1024,
    remoteVideoMaxBytes: 200 * 1024 * 1024,
    ...overrides,
  };
}

describe("MediaStoragePanel（noValidate · data-user-dirty 锁 · L3 清除弹窗）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSaveMediaStorageConfigMock.mockReturnValue(mockMutation());
    useClearMediaStorageConfigMock.mockReturnValue(mockMutation());
    useTestMediaStorageMock.mockReturnValue(mockMutation());
  });

  it("本地静息态隐藏切回本地按钮；noValidate 拦截非法 Endpoint 并聚焦输入框", () => {
    useMediaStorageConfigMock.mockReturnValue(mockQuery(makeConfig()));
    const saveMut = mockMutation();
    useSaveMediaStorageConfigMock.mockReturnValue(saveMut);

    const { container } = render(<MediaStoragePanel />);
    expect(container.querySelector("form")?.hasAttribute("novalidate")).toBe(true);
    expect(screen.queryByRole("button", { name: "切回本地模式" })).toBeNull();

    const endpointInput = screen.getByLabelText("S3 Endpoint 地址");
    fireEvent.change(endpointInput, { target: { value: "http://not-https.example.com" } });
    expect(endpointInput.getAttribute("data-user-dirty")).toBe("true");

    fireEvent.submit(container.querySelector("form")!);
    expect(saveMut.mutateAsync).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(endpointInput);
    expect(screen.getByRole("alert").textContent).toContain("Endpoint");
  });

  it("已配置 R2 时显现切回本地按钮；L3 弹窗取消发 0 请求，确认才执行清除", async () => {
    useMediaStorageConfigMock.mockReturnValue(
      mockQuery(
        makeConfig({
          mode: "s3",
          endpoint: "https://acc.r2.cloudflarestorage.com",
          bucket: "walker-media",
          publicBaseUrl: "https://media.iwalk.pro",
          accessKeyId: "AK123",
          hasSecretAccessKey: true,
        }),
      ),
    );
    const clearMut = mockMutation();
    clearMut.mutateAsync.mockResolvedValue(makeConfig());
    useClearMediaStorageConfigMock.mockReturnValue(clearMut);

    render(<MediaStoragePanel />);
    const clearBtn = screen.getByRole("button", { name: "切回本地模式" });
    expect(clearBtn).toBeTruthy();

    fireEvent.click(clearBtn);
    expect(screen.getByText("确认切回本地图片模式？")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(clearMut.mutateAsync).not.toHaveBeenCalled();

    fireEvent.click(clearBtn);
    fireEvent.click(screen.getByRole("button", { name: "确认清除" }));
    await waitFor(() => expect(clearMut.mutateAsync).toHaveBeenCalledTimes(1));
  });
});
