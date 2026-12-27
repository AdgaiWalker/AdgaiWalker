import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { vi } from "vitest";
import type { ContentLedgerEntry } from "@walker/shared/ops";

export function makeLedgerEntry(
  overrides: Partial<ContentLedgerEntry> & { slug: string },
): ContentLedgerEntry & { id: string } {
  return {
    id: overrides.slug,
    title: overrides.slug,
    type: "knowledge",
    group: "article",
    stage: "live",
    visibility: "public",
    missing: [],
    dirty: false,
    publication: {
      currentPublicHash: "hash-1",
      publishedHash: null,
      verifiedAt: null,
      indexedHash: null,
      latestAttemptStage: null,
    },
    updatedAt: "2026-11-23T10:00:00.000Z",
    ...overrides,
  };
}

export function mockQuery<T>(
  data: T,
  overrides: { isPending?: boolean; isError?: boolean; error?: unknown; dataUpdatedAt?: number } = {},
) {
  return {
    data,
    dataUpdatedAt: overrides.dataUpdatedAt ?? Date.now(),
    isPending: overrides.isPending ?? false,
    isError: overrides.isError ?? false,
    error: overrides.error ?? null,
    refetch: vi.fn(),
  };
}

export function mockMutation<T = unknown>(mutateAsync: (...args: any[]) => Promise<T> = async () => ({} as T)) {
  return { isPending: false, mutateAsync: vi.fn(mutateAsync) };
}

export function renderAdmin(ui: ReactNode, initialEntry = "/") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(MemoryRouter, { initialEntries: [initialEntry] }, ui),
    ),
  );
}

export function makeExportSeriesMock(
  exportFn: (arg: { series: string; format: "markdown" | "bundle" }) => Promise<any>,
  downloadFn: (filename: string, text: string, mime?: string) => void,
) {
  return async (series: string, format: "markdown" | "bundle") => {
    const res = await exportFn({ series, format });
    if (format === "markdown" && res && "markdown" in res) {
      downloadFn(res.filename, res.markdown, "text/markdown;charset=utf-8");
      return "已导出系列合集";
    }
    if (format === "bundle" && res && "items" in res) {
      downloadFn(`${series}.json`, JSON.stringify(res, null, 2), "application/json");
      return "已导出系列包";
    }
    return "导出完成";
  };
}
