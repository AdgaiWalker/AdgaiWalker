import { StrictMode } from "react";
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Dialog } from "./Dialog";

describe("Dialog native <dialog> lifecycle", () => {
  it("keeps dialog open under React StrictMode when dialog.close() dispatches async close event", async () => {
    const onClose = vi.fn();
    // Simulate Chromium behavior: close() sets open=false and queues an async 'close' event
    const origShowModal = HTMLDialogElement.prototype.showModal;
    const origClose = HTMLDialogElement.prototype.close;
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute("open");
      queueMicrotask(() => {
        this.dispatchEvent(new Event("close"));
      });
    };

    try {
      render(
        <StrictMode>
          <Dialog open title="同时发到 Goodloop" onClose={onClose}>
            <p>预览内容</p>
          </Dialog>
        </StrictMode>,
      );

      // Flush the queued async 'close' event emitted during StrictMode cleanup
      await act(async () => {
        await Promise.resolve();
      });

      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByText("同时发到 Goodloop")).toBeTruthy();
      expect(screen.getByText("预览内容")).toBeTruthy();

      // Genuine user close (browser removes open attribute before firing close) MUST call onClose
      const dlg = document.querySelector("dialog")!;
      await act(async () => {
        dlg.removeAttribute("open");
        dlg.dispatchEvent(new Event("close"));
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      HTMLDialogElement.prototype.showModal = origShowModal;
      HTMLDialogElement.prototype.close = origClose;
    }
  });
});
