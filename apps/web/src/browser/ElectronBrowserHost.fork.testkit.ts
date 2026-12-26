import {
  desktopPreviewWindowReturnUrl,
  type DesktopPreviewBridge,
  type DesktopPreviewTabState,
} from "@t3tools/contracts/ipc";
import { type PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { beforeAll, describe, expect, it, vi, type Mock } from "vite-plus/test";

import { applyPreviewDesktopState, reconcilePreviewServerSessions } from "~/previewStateStore";

import { act, fakeTimers } from "../../test/render";

export interface ElectronBrowserHostTestHarness {
  readonly threadRef: ScopedThreadRef;
  readonly snapshot: (tabId: string, updatedAt: string) => PreviewSessionSnapshot;
  readonly setup: () => Disposable;
  readonly renderHost: () => Promise<{ readonly container: HTMLElement } & AsyncDisposable>;
  readonly registerWebview: Mock<DesktopPreviewBridge["registerWebview"]>;
  readonly stateListeners: ReadonlySet<(tabId: string, state: DesktopPreviewTabState) => void>;
}

export const describeElectronBrowserHostWindowTests = ({
  threadRef,
  snapshot,
  setup,
  renderHost,
  registerWebview,
  stateListeners,
}: ElectronBrowserHostTestHarness) =>
  describe("ElectronBrowserHost windows", () => {
    const loadThemeAfterAppStyles = () => import("~/index.css");
    beforeAll(loadThemeAfterAppStyles);

    it("shows the dark theme's background, not white, behind a page that hasn't painted", async () => {
      using _state = setup();
      document.documentElement.classList.add("dark");
      using _theme = { [Symbol.dispose]: () => document.documentElement.classList.remove("dark") };
      reconcilePreviewServerSessions(threadRef, {
        sessions: [snapshot("tab_7", "2026-01-01T00:00:01.000Z")],
        serverEpoch: "server-a",
        revision: 1,
      });
      await using screen = await renderHost();

      const background = getComputedStyle(
        screen.container.querySelector("webview")!,
      ).backgroundColor;
      expect(background).not.toBe("rgb(255, 255, 255)");
      expect(background).toBe(getComputedStyle(document.body).backgroundColor);
    });

    it("still recovers a crashed tab after trips to its own window", async () => {
      using _state = setup();
      reconcilePreviewServerSessions(threadRef, {
        sessions: [snapshot("tab_7", "2026-01-01T00:00:01.000Z")],
        serverEpoch: "server-a",
        revision: 1,
      });
      await using screen = await renderHost();
      using _timers = fakeTimers();
      const webview = () => screen.container.querySelector("webview");
      const runtimeTabId = webview()!.getAttribute("data-preview-tab")!;
      const pageUrl = webview()!.getAttribute("src");
      const tabState = (inWindow: boolean) => ({
        hasWebContents: true,
        navStatus: { _tag: "Success" as const, url: "https://example.com/tab_7", title: "tab_7" },
        canGoBack: false,
        canGoForward: false,
        loading: false,
        zoomFactor: 1,
        pictureInPicture: false,
        inWindow,
        viewerSize: null,
        colorScheme: "system" as const,
        audioMuted: false,
        audible: false,
        controller: "none" as const,
        favicon: null,
      });
      const registerGuest = (webContentsId: number) =>
        act(async () => {
          Object.assign(webview()!, { getWebContentsId: () => webContentsId });
          webview()!.dispatchEvent(new Event("dom-ready"));
          await vi.waitFor(() =>
            expect(registerWebview).toHaveBeenLastCalledWith(runtimeTabId, webContentsId),
          );
        });

      for (const webContentsId of [42, 43, 44]) {
        await registerGuest(webContentsId);
        await act(() => applyPreviewDesktopState(threadRef, "tab_7", tabState(true)));
        await act(() => {
          for (const listener of stateListeners) {
            listener(runtimeTabId, { webContentsId: null } as DesktopPreviewTabState);
          }
          applyPreviewDesktopState(threadRef, "tab_7", tabState(false));
        });
        expect(webview()!.getAttribute("src")).toBe(desktopPreviewWindowReturnUrl(runtimeTabId));
      }
      await registerGuest(45);
      await act(async () => {
        webview()!.dispatchEvent(new Event("render-process-gone"));
        await vi.advanceTimersByTimeAsync(1_000);
      });

      expect(webview()!.getAttribute("src")).toBe(pageUrl);
    });
  });
