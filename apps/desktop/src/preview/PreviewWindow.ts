import { DESKTOP_PREVIEW_WINDOW_BAR_HEIGHT, desktopPreviewWindowTabId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { BrowserWindow, dialog, nativeTheme, WebContentsView } from "electron";
import * as Effect from "effect/Effect";
import * as SynchronizedRef from "effect/SynchronizedRef";
import { msg } from "gt-i18n";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopPrimaryPaste from "../app/DesktopPrimaryPaste.ts";
import { getInitialWindowBackgroundColor } from "../electron/ElectronTheme.ts";
import { m } from "../i18n/messages.ts";
import { PREVIEW_WINDOW_FOCUS_URL_CHANNEL } from "../ipc/channels.ts";
import {
  PreviewOperationError,
  PreviewWindowRecordingError,
  type PreviewManagerError,
  type PreviewTabNotFoundError,
  type PreviewTabState,
} from "./Manager.ts";
import * as PreviewPasskeys from "./Passkeys.ts";
import { hardenPreviewGuestPreferences } from "./WebviewPreferences.ts";

const WINDOW_INITIAL_WIDTH = 1280;
const WINDOW_INITIAL_HEIGHT = 800;

export interface WindowSession {
  readonly window: BrowserWindow;
  readonly pageView: WebContentsView;
  readonly barView: WebContentsView;
  // Held directly: a view's contents can't be reached through it once the page is gone.
  readonly page: Electron.WebContents;
  readonly bar: Electron.WebContents;
  readonly webContentsId: number;
  overlay: boolean;
}

export interface NavigationSnapshot {
  readonly entries: Electron.NavigationEntry[];
  readonly index: number;
}

export type GuestContextMenu = (window: BrowserWindow, contents: Electron.WebContents) => void;

const isPrimaryModifierShortcut = (
  input: Electron.Input,
  platform: NodeJS.Platform,
  key: string,
  shift = false,
): boolean =>
  input.type === "keyDown" &&
  input.key.toLowerCase() === key &&
  (platform === "darwin" ? input.meta && !input.control : input.control && !input.meta) &&
  input.shift === shift &&
  !input.alt;

interface OperationContext {
  readonly operation: string;
  readonly tabId?: string;
  readonly webContentsId?: number;
}

export interface PreviewWindowHost {
  readonly guestPreloadPath: string;
  readonly runFork: ReturnType<typeof Effect.runForkWith<never>>;
  readonly attempt: <A>(
    context: OperationContext,
    evaluate: () => A,
  ) => Effect.Effect<A, PreviewOperationError>;
  readonly tabsRef: SynchronizedRef.SynchronizedRef<ReadonlyMap<string, PreviewTabState>>;
  readonly tabLifecycleGenerations: ReadonlyMap<string, number>;
  readonly withTabLifecycleLock: <A, E, R>(
    tabId: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly requireOpenTab: (
    tabId: string,
    expectedGeneration: number | undefined,
  ) => Effect.Effect<PreviewTabState, PreviewTabNotFoundError>;
  readonly requireWebContents: (
    tabId: string,
  ) => Effect.Effect<Electron.WebContents, PreviewManagerError>;
  readonly adoptWebContentsUnlocked: (
    tabId: string,
    tab: PreviewTabState,
    wc: Electron.WebContents,
    expectedGeneration: number | undefined,
  ) => Effect.Effect<void, PreviewManagerError>;
  readonly prepareWebview: (wc: Electron.WebContents) => Effect.Effect<void>;
  readonly registerWebview: (
    tabId: string,
    webContentsId: number,
  ) => Effect.Effect<void, PreviewManagerError>;
  readonly update: (tabId: string, patch: Partial<PreviewTabState>) => Effect.Effect<void>;
  readonly clearPendingRecording: (tabId: string) => void;
  readonly detachControlSession: (webContentsId: number) => Effect.Effect<void>;
  readonly detachListeners: (webContentsId: number) => Effect.Effect<void>;
  readonly cancelPickElement: (tabId: string) => Effect.Effect<void>;
  readonly closePictureInPicture: (tabId: string) => Effect.Effect<void, PreviewManagerError>;
  readonly holdMainRenderer: () => Effect.Effect<void, PreviewManagerError>;
  readonly releaseMainRenderer: () => Effect.Effect<void>;
  readonly restoreControlSession: (
    tabId: string,
    wc: Electron.WebContents,
  ) => Effect.Effect<void, PreviewManagerError>;
  readonly refresh: (tabId: string) => Effect.Effect<void, PreviewManagerError>;
  readonly hardReload: (tabId: string) => Effect.Effect<void, PreviewManagerError>;
  readonly focusesUrl: (input: Electron.Input) => boolean;
  readonly isRecording: (tabId: string) => boolean;
  readonly hasControlSession: (webContentsId: number) => boolean;
}

export interface PreviewWindowOperations {
  /** Registers the empty guest a tab returns to from its window, as the main window attaches it. */
  readonly registerReturningWebview: (
    tabId: string,
    webContents: Electron.WebContents,
  ) => Effect.Effect<void>;
  /**
   * Answers the main renderer's `window.open` for a tab's own window, or null for any other
   * frame. An allowed popup hosts the browser bar above the tab's page in a normal window, and
   * only when `appFrame`, the main window's main frame, opened it.
   */
  readonly windowOpenResponse: (
    details: Pick<Electron.HandlerDetails, "frameName" | "url">,
    appFrame: Electron.WebFrameMain,
  ) => Electron.WindowOpenHandlerResponse | null;
  readonly focusWindow: (tabId: string) => Effect.Effect<void, PreviewManagerError>;
  /** Closes as the window's close button does, so the page's beforeunload can keep it open. */
  readonly closeWindow: (tabId: string) => Effect.Effect<void, PreviewManagerError>;
  readonly setWindowOverlay: (
    tabId: string,
    open: boolean,
  ) => Effect.Effect<void, PreviewManagerError>;
  /** Brings every page back to the panel without asking it, as when the renderer reloads. */
  readonly closeAllWindows: () => Effect.Effect<void>;
  readonly setGuestContextMenu: (install: GuestContextMenu) => Effect.Effect<void>;
}

export interface PreviewWindows {
  readonly sessions: Map<string, WindowSession>;
  readonly pendingNavigations: Map<string, NavigationSnapshot>;
  readonly closingContentsIds: ReadonlySet<number>;
  readonly destroyWindow: (tabId: string, session: WindowSession) => Effect.Effect<void>;
  readonly closeAllWindows: () => Effect.Effect<void>;
  readonly relayoutAll: () => Effect.Effect<void>;
  readonly operations: PreviewWindowOperations;
}

export const make = Effect.fnUntraced(function* (host: PreviewWindowHost) {
  const {
    guestPreloadPath,
    runFork,
    attempt,
    tabsRef,
    tabLifecycleGenerations,
    withTabLifecycleLock,
    requireOpenTab,
    requireWebContents,
    adoptWebContentsUnlocked,
    prepareWebview,
    registerWebview,
    update,
    clearPendingRecording,
    detachControlSession,
    detachListeners,
    cancelPickElement,
    closePictureInPicture,
    holdMainRenderer,
    releaseMainRenderer,
    restoreControlSession,
    refresh,
    hardReload,
    focusesUrl,
    isRecording,
    hasControlSession,
  } = host;
  const assets = yield* DesktopAssets.DesktopAssets;
  const primaryPaste = yield* DesktopPrimaryPaste.DesktopPrimaryPaste;
  const hostPlatform = yield* HostProcess.Platform;
  const passkeys = yield* PreviewPasskeys.PreviewPasskeys;
  const windowIcon = DesktopAssets.windowIconOption(yield* assets.iconPaths, hostPlatform);
  // Changed only under the tab's lifecycle lock.
  const sessions = new Map<string, WindowSession>();
  // History the tab's next contents restore, moving into its window or back to the panel.
  // A window's close event also records it, outside the lock.
  const pendingNavigations = new Map<string, NavigationSnapshot>();
  // Chromium drops the debugger while a closing window unloads; reattaching restarts the close.
  const closingContentsIds = new Set<number>();
  let guestContextMenu: GuestContextMenu = () => {};

  // The renderer reads a guest's id only once it is ready, which the empty guest a tab returns
  // to from its window never is; the main window registers it as it attaches.
  const registerReturningWebview = Effect.fn("PreviewManager.registerReturningWebview")(
    function* (tabId: string, wc: Electron.WebContents) {
      yield* registerWebview(tabId, wc.id);
    },
    (effect) =>
      effect.pipe(
        Effect.catch((error) =>
          Effect.logWarning("Preview tab's returning guest was not registered.", { error }),
        ),
      ),
  );

  const readNavigation = (wc: Electron.WebContents): NavigationSnapshot => ({
    entries: wc.navigationHistory.getAllEntries(),
    index: wc.navigationHistory.getActiveIndex(),
  });

  const destroyWindow = (tabId: string, session: WindowSession) =>
    attempt({ operation: "window.destroy", tabId, webContentsId: session.webContentsId }, () => {
      if (!session.window.isDestroyed()) session.window.destroy();
      // A destroyed window leaves its views' contents alive.
      for (const contents of [session.bar, session.page]) {
        if (!contents.isDestroyed()) contents.close();
      }
    }).pipe(Effect.ignore);

  const layoutWindow = (session: WindowSession): void => {
    const { window, pageView, barView, bar: barContents } = session;
    if (window.isDestroyed()) return;
    // X11 updates getContentSize only after `maximize` and `resize`; the root view is laid out first.
    const { width, height } = window.contentView.getBounds();
    const bar = barContents.isDestroyed()
      ? 0
      : Math.round(DESKTOP_PREVIEW_WINDOW_BAR_HEIGHT * barContents.getZoomFactor());
    pageView.setBounds({ x: 0, y: bar, width, height: Math.max(0, height - bar) });
    barView.setBounds({ x: 0, y: 0, width, height: session.overlay ? height : bar });
  };

  const releaseWindowUnlocked = Effect.fn("PreviewManager.releaseWindowUnlocked")(function* (
    tabId: string,
    session: WindowSession,
  ) {
    if (sessions.get(tabId) !== session) return;
    sessions.delete(tabId);
    const tab = (yield* SynchronizedRef.get(tabsRef)).get(tabId);
    const owned = tab?.webContentsId === session.webContentsId;
    if (owned) {
      clearPendingRecording(tabId);
      yield* Effect.all(
        [
          detachControlSession(session.webContentsId),
          detachListeners(session.webContentsId),
          cancelPickElement(tabId),
        ],
        { concurrency: 3, discard: true },
      );
    }
    if (tab)
      yield* update(tabId, owned ? { webContentsId: null, inWindow: false } : { inWindow: false });
    yield* destroyWindow(tabId, session);
    yield* releaseMainRenderer();
    closingContentsIds.delete(session.webContentsId);
  });

  // Synchronous for setWindowOpenHandler, so a refused open returns null to the renderer.
  const canOpenWindow = (tabId: string): boolean => {
    const tab = SynchronizedRef.getUnsafe(tabsRef).get(tabId);
    return (
      tab !== undefined &&
      tab.webContentsId !== null &&
      !sessions.has(tabId) &&
      // The display-media stream is bound to the current contents, so moving them ends the video.
      !isRecording(tabId)
    );
  };

  const windowOpenResponse = (
    { frameName, url }: Pick<Electron.HandlerDetails, "frameName" | "url">,
    appFrame: Electron.WebFrameMain,
  ): Electron.WindowOpenHandlerResponse | null => {
    const tabId = desktopPreviewWindowTabId(frameName);
    if (tabId === null) return null;
    // The app opens it empty; a link aimed at the name would load its page as the app's bar.
    if (url !== "about:blank" || !canOpenWindow(tabId)) return { action: "deny" };
    return {
      action: "allow",
      // A popup in its own window would sit under the page's view, and so would the bar's menus.
      createWindow: (options) => {
        // Electron passes the popup's contents for the caller to host.
        const bar = (options as { readonly webContents: Electron.WebContents }).webContents;
        runFork(
          openWindow(tabId, bar, appFrame).pipe(
            Effect.catch((error) => Effect.logWarning("Preview window did not open.", { error })),
          ),
        );
        return bar;
      },
    };
  };

  const openWindow = Effect.fn("PreviewManager.openWindow")(
    function* (tabId: string, bar: Electron.WebContents, appFrame: Electron.WebFrameMain) {
      // The handler is told no opener, and the app's sandboxed frames, such as an agent's
      // visual, may open popups too.
      if (bar.opener?.frameTreeNodeId !== appFrame.frameTreeNodeId) {
        return yield* new PreviewOperationError({
          operation: "window.open",
          tabId,
          cause: new Error("Only the app's own document opens a tab's window"),
        });
      }
      const expectedGeneration = tabLifecycleGenerations.get(tabId);
      yield* withTabLifecycleLock(
        tabId,
        Effect.gen(function* () {
          const tab = yield* requireOpenTab(tabId, expectedGeneration);
          if (sessions.has(tabId)) {
            return yield* new PreviewOperationError({
              operation: "window.open",
              tabId,
              cause: new Error("The tab already has its own window"),
            });
          }
          if (isRecording(tabId)) {
            return yield* new PreviewWindowRecordingError({ tabId });
          }
          const wc = yield* requireWebContents(tabId);
          yield* closePictureInPicture(tabId);
          const { navigation, title } = yield* attempt(
            { operation: "window.readNavigation", tabId, webContentsId: wc.id },
            () => ({ navigation: readNavigation(wc), title: wc.getTitle().trim() }),
          );
          const fallbackTitle = m(msg("Browser preview"));
          const session = yield* attempt(
            { operation: "window.create", tabId, webContentsId: wc.id },
            (): WindowSession => {
              const background = getInitialWindowBackgroundColor(nativeTheme.shouldUseDarkColors);
              const window = new BrowserWindow({
                width: WINDOW_INITIAL_WIDTH,
                height: WINDOW_INITIAL_HEIGHT,
                title: title.length > 0 ? title : fallbackTitle,
                show: false,
                autoHideMenuBar: true,
                backgroundColor: background,
                ...windowIcon,
              });
              let pageView: WebContentsView | undefined;
              try {
                pageView = new WebContentsView({
                  webPreferences: hardenPreviewGuestPreferences(
                    { session: wc.session, preload: guestPreloadPath },
                    { passkeyBridge: passkeys.bridgeEnabled, primaryPaste: primaryPaste.enabled },
                  ),
                });
                // The page reloads in a fresh view, which shows this until its first frame.
                pageView.setBackgroundColor(background);
                const barView = new WebContentsView({ webContents: bar });
                // Clear, so the page shows through while the bar covers it for a menu.
                barView.setBackgroundColor("#00000000");
                window.contentView.addChildView(pageView);
                window.contentView.addChildView(barView);
                return {
                  window,
                  pageView,
                  barView,
                  page: pageView.webContents,
                  bar,
                  webContentsId: pageView.webContents.id,
                  overlay: false,
                };
              } catch (error) {
                // Nothing else holds the hidden window or the page yet; the refusal closes the bar.
                window.destroy();
                if (pageView && !pageView.webContents.isDestroyed()) pageView.webContents.close();
                throw error;
              }
            },
          );
          yield* holdMainRenderer().pipe(Effect.onError(() => destroyWindow(tabId, session)));
          const { window } = session;
          const contents = session.page;
          sessions.set(tabId, session);
          pendingNavigations.set(tabId, navigation);
          yield* Effect.gen(function* () {
            yield* attempt(
              { operation: "window.configure", tabId, webContentsId: contents.id },
              () => {
                const layout = () => layoutWindow(session);
                layout();
                window.contentView.on("bounds-changed", layout);
                // The view's color is also the page's default canvas, which is white in a browser.
                contents.once("dom-ready", () => session.pageView.setBackgroundColor("#ffffff"));
                contents.on("page-title-updated", (_event, pageTitle) => {
                  if (!window.isDestroyed()) window.setTitle(pageTitle.trim() || fallbackTitle);
                });
                // Electron closes a window without asking its views, so the page's beforeunload
                // decides here; `closed` is too late to read history.
                window.on("close", (event) => {
                  if (sessions.get(tabId) !== session || contents.isDestroyed()) return;
                  event.preventDefault();
                  if (closingContentsIds.has(contents.id)) return;
                  closingContentsIds.add(contents.id);
                  pendingNavigations.set(tabId, readNavigation(contents));
                  // Chromium can wait up to 500 ms on the page's unload before it lets go,
                  // and the window would sit on screen for it.
                  window.hide();
                  contents.close({ waitForBeforeUnload: true });
                });
                contents.once("destroyed", () => {
                  if (!window.isDestroyed()) window.destroy();
                });
                // Gone without the renderer's say, as when its window.close() reaches the popup.
                bar.once("destroyed", () => {
                  if (!window.isDestroyed()) window.close();
                });
                window.once("closed", () => {
                  runFork(withTabLifecycleLock(tabId, releaseWindowUnlocked(tabId, session)));
                });
                // The window's own contents are empty and take focus on activation off macOS.
                let focused = contents;
                contents.on("focus", () => {
                  focused = contents;
                });
                bar.on("focus", () => {
                  focused = bar;
                });
                window.on("focus", () => {
                  if (!focused.isDestroyed()) focused.focus();
                });
                const windowShortcuts =
                  (reloads: boolean) => (event: Electron.Event, input: Electron.Input) => {
                    if (isPrimaryModifierShortcut(input, hostPlatform, "w")) {
                      event.preventDefault();
                      window.close();
                    } else if (isPrimaryModifierShortcut(input, hostPlatform, "r", true)) {
                      // The app menu's Force Reload would reload the app, not this page.
                      event.preventDefault();
                      runFork(hardReload(tabId).pipe(Effect.ignore));
                    } else if (reloads && isPrimaryModifierShortcut(input, hostPlatform, "r")) {
                      event.preventDefault();
                      runFork(refresh(tabId).pipe(Effect.ignore));
                    } else if (focusesUrl(input)) {
                      // No panel hears this window's keys, so its own bar takes the address focus.
                      event.preventDefault();
                      if (input.isAutoRepeat || bar.isDestroyed()) return;
                      bar.focus();
                      runFork(
                        attempt(
                          { operation: "window.focusUrl", tabId, webContentsId: bar.id },
                          () => appFrame.send(PREVIEW_WINDOW_FOCUS_URL_CHANNEL, tabId),
                        ).pipe(Effect.ignore),
                      );
                    }
                  };
                // The page's own listeners already reload it.
                contents.on("before-input-event", windowShortcuts(false));
                bar.on("before-input-event", windowShortcuts(true));
                // The bar is the app's own document: nothing may navigate it or open from it.
                bar.on("will-navigate", (event) => event.preventDefault());
                bar.setWindowOpenHandler(() => ({ action: "deny" }));
                // Without an answer a page's beforeunload silently cancels every close and navigation.
                contents.on("will-prevent-unload", (event) => {
                  const closing = closingContentsIds.has(contents.id);
                  if (closing) window.show();
                  const options: Electron.MessageBoxOptions = {
                    type: "question",
                    buttons: [m(msg("Leave")), m(msg("Stay"))],
                    // Enter typed into the page must not discard its changes.
                    defaultId: 1,
                    cancelId: 1,
                    noLink: true,
                    message: m(msg("Leave site?")),
                    detail: m(msg("Changes you made may not be saved.")),
                  };
                  // On Windows a box owned by its window can block that window's input until it closes.
                  const response =
                    hostPlatform === "win32"
                      ? dialog.showMessageBoxSync(options)
                      : dialog.showMessageBoxSync(window, options);
                  if (response === 0) {
                    event.preventDefault();
                    if (closing) window.hide();
                  } else if (closingContentsIds.delete(contents.id)) {
                    // The page stays open; give back a session Chromium may have dropped meanwhile.
                    runFork(
                      Effect.gen(function* () {
                        if (hasControlSession(contents.id)) return;
                        yield* restoreControlSession(tabId, contents);
                      }),
                    );
                  }
                });
                guestContextMenu(window, contents);
                guestContextMenu(window, bar);
              },
            );
            yield* prepareWebview(contents);
            yield* adoptWebContentsUnlocked(tabId, tab, contents, expectedGeneration);
            yield* attempt({ operation: "window.show", tabId, webContentsId: contents.id }, () => {
              window.show();
              contents.focus();
            });
          }).pipe(
            Effect.onError(() => {
              pendingNavigations.delete(tabId);
              return releaseWindowUnlocked(tabId, session);
            }),
          );
        }),
      );
    },
    (effect, _tabId, bar) =>
      effect.pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            // A refused open leaves the renderer's popup with nothing to host it.
            if (!bar.isDestroyed()) bar.close();
          }),
        ),
      ),
  );

  const focusWindow = Effect.fn("PreviewManager.focusWindow")(function* (tabId: string) {
    const session = sessions.get(tabId);
    if (!session) return;
    yield* attempt(
      { operation: "window.focus", tabId, webContentsId: session.webContentsId },
      () => {
        const { window, page } = session;
        if (window.isDestroyed()) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
        if (!page.isDestroyed()) page.focus();
      },
    );
  });

  const closeWindow = Effect.fn("PreviewManager.closeWindow")(function* (tabId: string) {
    const session = sessions.get(tabId);
    if (!session) return;
    yield* attempt(
      { operation: "window.close", tabId, webContentsId: session.webContentsId },
      () => {
        if (!session.window.isDestroyed()) session.window.close();
      },
    );
  });

  const setWindowOverlay = Effect.fn("PreviewManager.setWindowOverlay")(function* (
    tabId: string,
    open: boolean,
  ) {
    const session = sessions.get(tabId);
    if (!session || session.overlay === open) return;
    session.overlay = open;
    yield* attempt(
      { operation: "window.layout", tabId, webContentsId: session.webContentsId },
      () => layoutWindow(session),
    );
  });

  const closeAllWindows = Effect.fn("PreviewManager.closeAllWindows")(function* () {
    yield* Effect.forEach(
      Array.from(sessions.keys()),
      (tabId) =>
        withTabLifecycleLock(
          tabId,
          Effect.gen(function* () {
            const session = sessions.get(tabId);
            if (!session) return;
            const page = session.page;
            yield* attempt(
              { operation: "window.readNavigation", tabId, webContentsId: session.webContentsId },
              () => {
                if (!page.isDestroyed()) pendingNavigations.set(tabId, readNavigation(page));
              },
            ).pipe(Effect.ignore);
            yield* releaseWindowUnlocked(tabId, session);
          }),
        ),
      { concurrency: "unbounded", discard: true },
    );
  });

  // App zoom may reach a window's bar, which sets where its page starts.
  const relayoutAll = () =>
    Effect.forEach(
      sessions,
      ([tabId, session]) =>
        attempt({ operation: "window.layout", tabId, webContentsId: session.webContentsId }, () =>
          layoutWindow(session),
        ).pipe(Effect.ignore),
      { discard: true },
    );

  const operations: PreviewWindowOperations = {
    registerReturningWebview,
    windowOpenResponse,
    focusWindow,
    closeWindow,
    setWindowOverlay,
    closeAllWindows,
    setGuestContextMenu: (install) =>
      Effect.sync(() => {
        guestContextMenu = install;
      }),
  };

  return {
    sessions,
    pendingNavigations,
    closingContentsIds,
    destroyWindow,
    closeAllWindows,
    relayoutAll,
    operations,
  };
});
