import { it as effectIt } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { desktopPreviewWindowName } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { parseKeybindingShortcut } from "@t3tools/shared/keybindings";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import { beforeEach, describe, expect, vi } from "vite-plus/test";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopPrimaryPaste from "../app/DesktopPrimaryPaste.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as BrowserSession from "./BrowserSession.ts";
import * as DesktopBrowserHost from "./DesktopBrowserHost.ts";
import * as PreviewManager from "./Manager.ts";
import * as PreviewPasskeys from "./Passkeys.ts";

const {
  browserWindowConstructor,
  clipboardItemConstructor,
  createFromPath,
  fromId,
  getFocusedWebContents,
  mkdir,
  nativeTheme,
  previewSession,
  showItemInFolder,
  showMessageBoxSync,
  webContentsViewConstructor,
  webviewSend,
  writeFile,
  writeClipboard,
} = vi.hoisted(() => ({
  browserWindowConstructor: vi.fn(),
  webContentsViewConstructor: vi.fn(),
  clipboardItemConstructor: vi.fn(),
  createFromPath: vi.fn((): { readonly isEmpty: () => boolean; readonly toPNG: () => Buffer } => ({
    isEmpty: () => false,
    toPNG: () => Buffer.from("png"),
  })),
  fromId: vi.fn<(_id?: number) => Electron.WebContents | null>((_id?: number) => null),
  getFocusedWebContents: vi.fn(() => null),
  mkdir: vi.fn((_path: string) => undefined),
  nativeTheme: { shouldUseDarkColors: false },
  previewSession: { on: vi.fn() },
  showItemInFolder: vi.fn(),
  showMessageBoxSync: vi.fn(),
  webviewSend: vi.fn(),
  writeFile: vi.fn((_path: string, _data: Uint8Array) => undefined),
  writeClipboard: vi.fn(async () => undefined),
}));

vi.mock("electron", () => ({
  app: { getPath: vi.fn() },
  BrowserWindow: browserWindowConstructor,
  // oxlint-disable-next-line typescript/no-extraneous-class -- This constructor-only mock implements the browser ClipboardItem API.
  ClipboardItem: class {
    constructor(data: Record<string, unknown>) {
      clipboardItemConstructor(data);
    }
  },
  clipboard: {
    write: writeClipboard,
  },
  dialog: {
    showMessageBoxSync,
  },
  nativeImage: {
    createFromPath,
  },
  nativeTheme,
  shell: {
    showItemInFolder,
  },
  session: {
    fromPartition: vi.fn(),
  },
  webContents: {
    fromId,
    getFocusedWebContents,
  },
  WebContentsView: webContentsViewConstructor,
}));

const layerBrowserSession = Layer.succeed(
  BrowserSession.BrowserSession,
  BrowserSession.BrowserSession.of({
    getPartition: () => Effect.succeed("persist:t3code-preview-test"),
    isPartition: (partition) => partition.startsWith("persist:t3code-preview-"),
    getSession: () => Effect.succeed(previewSession as unknown as Electron.Session),
    clearCookies: () => Effect.void,
    cookiesCleared: () => Effect.void,
    clearCache: () => Effect.void,
  }),
);

const layerEnvironment = Layer.succeed(
  DesktopEnvironment.DesktopEnvironment,
  DesktopEnvironment.DesktopEnvironment.of({
    browserArtifactsDir: "/tmp/t3/dev/browser-artifacts",
    dirname: "/tmp/t3/desktop",
    path: {
      join: (...parts: ReadonlyArray<string>) => parts.join("/"),
    },
  } as DesktopEnvironment.DesktopEnvironment["Service"]),
);

const layerFileSystem = FileSystem.layerNoop({
  makeDirectory: (path) =>
    Effect.sync(() => {
      mkdir(path);
    }),
  writeFile: (path, data) =>
    Effect.sync(() => {
      writeFile(path, data);
    }),
});

const layerWindowServices = Layer.mergeAll(
  Layer.mock(DesktopAssets.DesktopAssets)({
    iconPaths: Effect.succeed({ ico: Option.none(), icns: Option.none(), png: Option.none() }),
  }),
  Layer.succeed(DesktopPrimaryPaste.DesktopPrimaryPaste, { enabled: true }),
);

const managerLayer = (platform: NodeJS.Platform = "darwin") =>
  PreviewManager.layer.pipe(
    Layer.provideMerge(
      Layer.succeed(DesktopRendererHistory.DesktopRendererHistory, {
        register: () => Effect.void,
        recordMetrics: () => Effect.void,
        shutdown: Effect.void,
      }),
    ),
    Layer.provideMerge(DesktopBrowserHost.layer),
    Layer.provideMerge(layerBrowserSession),
    Layer.provideMerge(
      Layer.mock(PreviewPasskeys.PreviewPasskeys)({
        bridgeEnabled: false,
        installSessionHandlers: () => {},
        attachGuest: () => () => {},
      }),
    ),
    Layer.provideMerge(layerWindowServices),
    Layer.provideMerge(layerEnvironment),
    Layer.provideMerge(layerFileSystem),
    Layer.provideMerge(Path.layer),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(Layer.succeed(HostProcess.Platform, platform)),
  );

const withManager = <A>(
  use: (
    manager: PreviewManager.PreviewManager["Service"],
  ) => Effect.Effect<A, PreviewManager.PreviewManagerError, Scope.Scope>,
  platform: NodeJS.Platform = "darwin",
) =>
  Effect.gen(function* () {
    const manager = yield* PreviewManager.PreviewManager;
    return yield* use(manager);
  }).pipe(Effect.provide(managerLayer(platform)), Effect.scoped);

interface TestCapturedPreviewImage {
  readonly toJPEG: () => Buffer;
  readonly toBitmap?: () => Buffer;
  readonly getSize: () => { readonly width: number; readonly height: number };
}

type TestDisplayMediaHandler = (
  request: { readonly frame: { readonly frameTreeNodeId: number } | null },
  callback: (streams: { video?: unknown }) => void,
) => void;

interface TestHostWebContents {
  readonly id: number;
  readonly mainFrame: { readonly frameTreeNodeId: number };
  readonly executeJavaScript: ReturnType<typeof vi.fn>;
  readonly isDestroyed: () => boolean;
  readonly session: {
    readonly setDisplayMediaRequestHandler: ReturnType<typeof vi.fn>;
  };
  readonly displayMediaHandler: () => TestDisplayMediaHandler | undefined;
}

type TestPreviewWebContents = Electron.WebContents & {
  readonly setBackgroundThrottling: ReturnType<typeof vi.fn<(enabled: boolean) => void>>;
};

const makeTestHostWebContents = (): TestHostWebContents => {
  let handler: TestDisplayMediaHandler | undefined;
  return {
    id: 7,
    mainFrame: { frameTreeNodeId: 7 },
    executeJavaScript: vi.fn(async () => true),
    isDestroyed: () => false,
    session: {
      setDisplayMediaRequestHandler: vi.fn((next: TestDisplayMediaHandler) => {
        handler = next;
      }),
    },
    displayMediaHandler: () => handler,
  };
};

const makeTestPreviewWebContents = (
  capturePage: () => Promise<TestCapturedPreviewImage>,
  id = 42,
  hostWebContents: TestHostWebContents = makeTestHostWebContents(),
) => {
  const setBackgroundThrottling = vi.fn<(enabled: boolean) => void>();
  return {
    id,
    mainFrame: { routingId: id },
    hostWebContents,
    executeJavaScript: vi.fn(async () => ({ width: 1280, height: 720 })),
    isDestroyed: () => false,
    getType: () => "webview",
    getURL: () => "https://example.com",
    getTitle: () => "Example",
    isLoadingMainFrame: () => false,
    getZoomFactor: () => 1,
    setZoomFactor: vi.fn(),
    setAudioMuted: vi.fn(),
    setBackgroundThrottling,
    isCurrentlyAudible: () => false,
    on: vi.fn(),
    off: vi.fn(),
    ipc: { on: vi.fn(), off: vi.fn() },
    send: webviewSend,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    setIgnoreMenuShortcuts: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    debugger: {
      isAttached: () => false,
      attach: vi.fn(),
      sendCommand: vi.fn(async () => undefined),
      on: vi.fn(),
      off: vi.fn(),
    },
    capturePage,
  } as unknown as TestPreviewWebContents;
};

const makeStillImage = (pixels = "fresh-png") => ({
  toPNG: () => Buffer.from(pixels),
  toJPEG: () => Buffer.from(pixels),
  getSize: () => ({ width: 100, height: 80 }),
});

// Electron mocks and state subscribers call `notify`, so a wait re-checks its
// predicate exactly when the state it reads changes.
const makeChangeSignal = () => {
  const waiters = new Set<() => void>();
  return {
    notify: () => {
      for (const wake of waiters) wake();
    },
    until: (predicate: () => boolean) =>
      Effect.callback<void>((resume) => {
        if (predicate()) return resume(Effect.void);
        const wake = () => {
          if (!predicate()) return;
          waiters.delete(wake);
          resume(Effect.void);
        };
        waiters.add(wake);
        return Effect.sync(() => void waiters.delete(wake));
      }),
  };
};
type ChangeSignal = ReturnType<typeof makeChangeSignal>;

const makeTestEmitter = () => {
  const listeners = new Map<string, Set<(...args: never[]) => void>>();
  const off = (event: string, listener: (...args: never[]) => void) => {
    listeners.get(event)?.delete(listener);
  };
  const on = (event: string, listener: (...args: never[]) => void) => {
    listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
  };
  const once = (event: string, listener: (...args: never[]) => void) => {
    const wrapped = (...args: never[]) => {
      off(event, wrapped);
      listener(...args);
    };
    on(event, wrapped);
  };
  const emit = (event: string, ...args: unknown[]) => {
    for (const listener of Array.from(listeners.get(event) ?? [])) {
      (listener as (...args: unknown[]) => void)(...args);
    }
  };
  return { on: vi.fn(on), once: vi.fn(once), off: vi.fn(off), emit };
};

const makeTestNavigableWebContents = (
  id: number,
  navigation: { readonly entries: Electron.NavigationEntry[]; readonly index: number },
  restored: ChangeSignal,
  type: "webview" | "browserView" = "webview",
  { empty = false }: { readonly empty?: boolean } = {},
) => {
  const renderer = Promise.withResolvers<void>();
  if (!empty) renderer.resolve();
  const restore = vi.fn(async (_options: Electron.RestoreOptions) => {
    renderer.resolve();
    restored.notify();
  });
  const attach = vi.fn();
  const detachListeners = new Set<() => void>();
  const events = makeTestEmitter();
  let destroyed = false;
  const unload = () => {
    if (destroyed) return;
    destroyed = true;
    events.emit("destroyed");
  };
  const close = vi.fn((options?: Electron.CloseOpts) => {
    if (options?.waitForBeforeUnload !== true) unload();
  });
  const wc = Object.assign(
    makeTestPreviewWebContents(async () => makeStillImage(), id),
    {
      getType: () => type,
      hostWebContents: null,
      session: { id: `session-${id}` },
      on: events.on,
      once: events.once,
      off: events.off,
      isDestroyed: () => destroyed,
      close,
      focus: vi.fn(),
      isDevToolsOpened: () => false,
      debugger: {
        isAttached: () => false,
        attach,
        detach: vi.fn(),
        sendCommand: vi.fn(() => renderer.promise),
        on: (event: string, listener: () => void) => {
          if (event === "detach") detachListeners.add(listener);
        },
        off: (event: string, listener: () => void) => {
          if (event === "detach") detachListeners.delete(listener);
        },
      },
      navigationHistory: {
        canGoBack: () => navigation.index > 0,
        canGoForward: () => navigation.index < navigation.entries.length - 1,
        getAllEntries: () => navigation.entries,
        getActiveIndex: () => navigation.index,
        restore,
      },
    },
  );
  /** Chromium dropping the debugger without a detach() call, as it does while a page unloads. */
  const chromiumDetach = () => {
    for (const listener of Array.from(detachListeners)) listener();
  };
  return {
    wc: wc as unknown as Electron.WebContents,
    restore,
    attach,
    close,
    unload,
    chromiumDetach,
    emit: events.emit,
  };
};

const testAppFrame = { frameTreeNodeId: 1, send: vi.fn() } as unknown as Electron.WebFrameMain;

const testWindowOpen = (frameName: string, url = "about:blank") => ({ frameName, url });

const makeTestPreviewWindow = (page: Electron.WebContents, opener = testAppFrame) => {
  const events = makeTestEmitter();
  const barEvents = makeTestEmitter();
  let destroyed = false;
  let barDestroyed = false;
  const bar = {
    id: 90,
    opener,
    isDestroyed: () => barDestroyed,
    close: vi.fn(() => {
      if (barDestroyed) return;
      barDestroyed = true;
      barEvents.emit("destroyed");
    }),
    on: barEvents.on,
    once: barEvents.once,
    focus: vi.fn(),
    getZoomFactor: () => 1,
    setWindowOpenHandler: vi.fn(),
  };
  const pageView = {
    // Electron's view gives up its contents once they're destroyed.
    get webContents() {
      if (page.isDestroyed()) throw new Error("Object has been destroyed");
      return page;
    },
    setBounds: vi.fn(),
    setBackgroundColor: vi.fn(),
  };
  const barView = { webContents: bar, setBounds: vi.fn(), setBackgroundColor: vi.fn() };
  const addChildView = vi.fn();
  const contentEvents = makeTestEmitter();
  let contentBounds = { x: 0, y: 0, width: 1280, height: 800 };
  let visible = false;
  const window = {
    contentView: { addChildView, on: contentEvents.on, getBounds: () => contentBounds },
    on: events.on,
    once: events.once,
    // X11 reports the old size here until after `maximize` and `resize` have fired.
    getContentSize: () => [1280, 800],
    setTitle: vi.fn(),
    isDestroyed: () => destroyed,
    isMinimized: () => false,
    isVisible: () => visible && !destroyed,
    show: vi.fn(() => {
      visible = true;
    }),
    hide: vi.fn(() => {
      visible = false;
    }),
    focus: vi.fn(),
    restore: vi.fn(),
    close: vi.fn(() => {
      if (destroyed) return;
      let prevented = false;
      events.emit("close", { preventDefault: () => (prevented = true) });
      if (prevented) return;
      destroyed = true;
      events.emit("closed");
    }),
    destroy: vi.fn(() => {
      if (destroyed) return;
      destroyed = true;
      events.emit("closed");
    }),
  };
  browserWindowConstructor.mockImplementation(function () {
    return window;
  });
  webContentsViewConstructor.mockImplementation(function (options: { webContents?: unknown }) {
    return options.webContents === undefined ? pageView : barView;
  });
  const maximize = (width: number, height: number) => {
    events.emit("maximize");
    events.emit("resize");
    contentBounds = { x: 0, y: 0, width, height };
    contentEvents.emit("bounds-changed");
  };
  return {
    window,
    bar: bar as unknown as Electron.WebContents,
    pageView,
    barView,
    addChildView,
    maximize,
    emitBar: barEvents.emit,
  };
};

type TestPreviewWindow = ReturnType<typeof makeTestPreviewWindow>;

const requestTestWindow = (
  manager: PreviewManager.PreviewManager["Service"],
  tabId: string,
  bar: Electron.WebContents,
) => {
  const response = manager.windowOpenResponse(
    testWindowOpen(desktopPreviewWindowName(tabId)),
    testAppFrame,
  );
  expect(response?.action).toBe("allow");
  response?.createWindow?.({ webContents: bar } as Electron.BrowserWindowConstructorOptions);
};

const openTestWindow = (
  manager: PreviewManager.PreviewManager["Service"],
  tabId: string,
  bar: Electron.WebContents,
) =>
  Effect.gen(function* () {
    const opened = yield* Deferred.make<PreviewManager.PreviewTabState>();
    yield* manager.subscribeStateChanges((changedTabId, state) =>
      changedTabId === tabId && state.inWindow
        ? Deferred.succeed(opened, state).pipe(Effect.asVoid)
        : Effect.void,
    );
    requestTestWindow(manager, tabId, bar);
    return yield* Deferred.await(opened);
  });

describe("PreviewManager windows", () => {
  beforeEach(() => {
    browserWindowConstructor.mockReset();
    webContentsViewConstructor.mockReset();
    fromId.mockClear();
    getFocusedWebContents.mockReset();
    getFocusedWebContents.mockReturnValue(null);
    mkdir.mockClear();
    nativeTheme.shouldUseDarkColors = false;
    previewSession.on.mockClear();
    writeFile.mockClear();
    showItemInFolder.mockClear();
    clipboardItemConstructor.mockClear();
    writeClipboard.mockClear();
    createFromPath.mockClear();
    webviewSend.mockClear();
    vi.mocked(testAppFrame.send).mockClear();
  });

  effectIt.effect("moves a tab into its own window and back to the panel with its history", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        const restored = makeChangeSignal();
        const guestHistory = {
          entries: [
            { url: "https://example.com/a", title: "A", pageState: "a-state" },
            { url: "https://example.com/b", title: "B", pageState: "b-state" },
          ],
          index: 1,
        };
        const windowHistory = {
          entries: [...guestHistory.entries, { url: "https://example.com/c", title: "C" }],
          index: 2,
        };
        const guest = makeTestNavigableWebContents(42, guestHistory, restored);
        const page = makeTestNavigableWebContents(77, windowHistory, restored, "browserView", {
          empty: true,
        });
        const returned = makeTestNavigableWebContents(
          43,
          { entries: [], index: -1 },
          restored,
          "webview",
          { empty: true },
        );
        const contentsById = new Map([guest, page, returned].map(({ wc }) => [wc.id, wc]));
        fromId.mockImplementation((id) =>
          id === undefined ? null : (contentsById.get(id) ?? null),
        );
        const preview = makeTestPreviewWindow(page.wc);
        const states: PreviewManager.PreviewTabState[] = [];
        const backInPanel = yield* Deferred.make<void>();
        yield* manager.subscribeStateChanges((_tabId, state) =>
          Effect.sync(() => {
            states.push(state);
          }).pipe(
            Effect.andThen(
              states.some((seen) => seen.inWindow) && !state.inWindow
                ? Deferred.succeed(backInPanel, undefined)
                : Effect.void,
            ),
          ),
        );
        yield* manager.createTab("tab_window");
        yield* manager.registerWebview("tab_window", 42);
        expect(
          manager.windowOpenResponse(testWindowOpen("some-other-frame"), testAppFrame),
        ).toBeNull();

        const opened = yield* openTestWindow(manager, "tab_window", preview.bar);

        expect(opened).toMatchObject({ webContentsId: 77, inWindow: true });
        expect(webContentsViewConstructor).toHaveBeenCalledWith({
          webPreferences: expect.objectContaining({
            session: guest.wc.session,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          }),
        });
        expect(preview.addChildView.mock.calls).toEqual([[preview.pageView], [preview.barView]]);
        expect(preview.pageView.setBounds).toHaveBeenLastCalledWith({
          x: 0,
          y: 40,
          width: 1280,
          height: 760,
        });
        yield* manager.setWindowOverlay("tab_window", true);
        expect(preview.barView.setBounds).toHaveBeenLastCalledWith({
          x: 0,
          y: 0,
          width: 1280,
          height: 800,
        });
        yield* manager.setWindowOverlay("tab_window", false);
        preview.maximize(1600, 944);
        expect(preview.pageView.setBounds).toHaveBeenLastCalledWith({
          x: 0,
          y: 40,
          width: 1600,
          height: 904,
        });
        yield* restored.until(() => page.restore.mock.calls.length > 0);
        expect(page.restore).toHaveBeenCalledWith(guestHistory);
        expect(preview.window.show).toHaveBeenCalled();
        expect(page.wc.setIgnoreMenuShortcuts).not.toHaveBeenCalled();

        const staleRegistration = yield* Effect.exit(manager.registerWebview("tab_window", 42));
        expect(Exit.isFailure(staleRegistration)).toBe(true);
        expect(states.at(-1)).toMatchObject({ webContentsId: 77, inWindow: true });

        yield* manager.closeWindow("tab_window");
        expect(page.close).toHaveBeenCalledWith({ waitForBeforeUnload: true });
        expect(preview.window.destroy).not.toHaveBeenCalled();
        page.unload();
        yield* Deferred.await(backInPanel);
        expect(states.at(-1)).toMatchObject({ webContentsId: null, inWindow: false });
        expect(preview.window.destroy).toHaveBeenCalledOnce();
        expect(preview.bar.isDestroyed()).toBe(true);

        yield* manager.prepareWebview(returned.wc);
        yield* manager.registerReturningWebview("tab_window", returned.wc);
        yield* restored.until(() => returned.restore.mock.calls.length > 0);
        expect(returned.restore).toHaveBeenCalledWith(windowHistory);
        expect(states.at(-1)).toMatchObject({ webContentsId: 43, inWindow: false });

        const seen = states.length;
        yield* manager.registerWebview("tab_window", 43);
        expect(returned.restore).toHaveBeenCalledOnce();
        expect(states).toHaveLength(seen);
      }),
    ),
  );

  effectIt.effect("focuses a tab window's address bar for the focus-url shortcut", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        const restored = makeChangeSignal();
        const history = { entries: [{ url: "https://example.com/a", title: "A" }], index: 0 };
        const guest = makeTestNavigableWebContents(46, history, restored);
        const page = makeTestNavigableWebContents(80, history, restored, "browserView", {
          empty: true,
        });
        const contentsById = new Map([guest, page].map(({ wc }) => [wc.id, wc]));
        fromId.mockImplementation((id) =>
          id === undefined ? null : (contentsById.get(id) ?? null),
        );
        const preview = makeTestPreviewWindow(page.wc);
        yield* manager.createTab("tab_window_focus_url");
        yield* manager.registerWebview("tab_window_focus_url", 46);
        yield* manager.setForwardedShortcuts([
          { command: "preview.focusUrl", shortcut: parseKeybindingShortcut("mod+l")! },
        ]);
        yield* openTestWindow(manager, "tab_window_focus_url", preview.bar);
        const focusBar = vi.mocked(preview.bar.focus);
        const send = vi.mocked(testAppFrame.send);
        const key = {
          type: "keyDown",
          key: "l",
          meta: true,
          control: false,
          shift: false,
          alt: false,
        };

        const fromPage = vi.fn();
        page.emit("before-input-event", { preventDefault: fromPage }, key);
        expect(fromPage).toHaveBeenCalled();
        expect(focusBar).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledExactlyOnceWith(
          "desktop:preview-window-focus-url",
          "tab_window_focus_url",
        );
        expect(focusBar.mock.invocationCallOrder[0]).toBeLessThan(
          send.mock.invocationCallOrder[0]!,
        );

        page.emit(
          "before-input-event",
          { preventDefault: vi.fn() },
          { ...key, isAutoRepeat: true },
        );
        preview.emitBar("before-input-event", { preventDefault: vi.fn() }, { ...key, key: "k" });
        expect(send).toHaveBeenCalledOnce();

        const fromBar = vi.fn();
        preview.emitBar("before-input-event", { preventDefault: fromBar }, key);
        expect(fromBar).toHaveBeenCalled();
        expect(focusBar).toHaveBeenCalledTimes(2);
        expect(send).toHaveBeenCalledTimes(2);
      }),
    ),
  );

  effectIt.effect("brings every windowed tab back to the panel with its history", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        const restored = makeChangeSignal();
        const guestHistory = { entries: [{ url: "https://example.com/a", title: "A" }], index: 0 };
        const windowHistory = {
          entries: [...guestHistory.entries, { url: "https://example.com/b", title: "B" }],
          index: 1,
        };
        const guest = makeTestNavigableWebContents(42, guestHistory, restored);
        const page = makeTestNavigableWebContents(77, windowHistory, restored, "browserView", {
          empty: true,
        });
        const returned = makeTestNavigableWebContents(
          43,
          { entries: [], index: -1 },
          restored,
          "webview",
          { empty: true },
        );
        const contentsById = new Map([guest, page, returned].map(({ wc }) => [wc.id, wc]));
        fromId.mockImplementation((id) =>
          id === undefined ? null : (contentsById.get(id) ?? null),
        );
        const preview = makeTestPreviewWindow(page.wc);
        yield* manager.createTab("tab_window_reload");
        yield* manager.registerWebview("tab_window_reload", 42);
        yield* openTestWindow(manager, "tab_window_reload", preview.bar);
        yield* restored.until(() => page.restore.mock.calls.length > 0);

        yield* manager.closeAllWindows();

        expect(page.wc.isDestroyed()).toBe(true);
        expect(preview.bar.isDestroyed()).toBe(true);
        yield* manager.prepareWebview(returned.wc);
        yield* manager.registerReturningWebview("tab_window_reload", returned.wc);
        yield* restored.until(() => returned.restore.mock.calls.length > 0);
        expect(returned.restore).toHaveBeenCalledWith(windowHistory);
      }),
    ),
  );

  effectIt.effect("leaves a closing window's dropped debugger detached", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        const restored = makeChangeSignal();
        const history = { entries: [{ url: "https://example.com/a", title: "A" }], index: 0 };
        const guest = makeTestNavigableWebContents(44, history, restored);
        const page = makeTestNavigableWebContents(78, history, restored, "browserView", {
          empty: true,
        });
        const contentsById = new Map([guest, page].map(({ wc }) => [wc.id, wc]));
        fromId.mockImplementation((id) =>
          id === undefined ? null : (contentsById.get(id) ?? null),
        );
        const preview = makeTestPreviewWindow(page.wc);
        yield* manager.createTab("tab_window_closing");
        yield* manager.registerWebview("tab_window_closing", 44);
        yield* openTestWindow(manager, "tab_window_closing", preview.bar);
        yield* restored.until(() => page.restore.mock.calls.length > 0);
        const attaches = page.attach.mock.calls.length;
        expect(attaches).toBeGreaterThan(0);

        preview.window.close();
        page.chromiumDetach();
        yield* Effect.yieldNow;

        expect(page.attach).toHaveBeenCalledTimes(attaches);
      }),
    ),
  );

  effectIt.effect("keeps a window open with its page controlled when the user stays", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        const restored = makeChangeSignal();
        const history = { entries: [{ url: "https://example.com/a", title: "A" }], index: 0 };
        const guest = makeTestNavigableWebContents(45, history, restored);
        const page = makeTestNavigableWebContents(79, history, restored, "browserView", {
          empty: true,
        });
        const contentsById = new Map([guest, page].map(({ wc }) => [wc.id, wc]));
        fromId.mockImplementation((id) =>
          id === undefined ? null : (contentsById.get(id) ?? null),
        );
        const preview = makeTestPreviewWindow(page.wc);
        yield* manager.createTab("tab_window_stay");
        yield* manager.registerWebview("tab_window_stay", 45);
        yield* openTestWindow(manager, "tab_window_stay", preview.bar);
        yield* restored.until(() => page.restore.mock.calls.length > 0);
        const attaches = page.attach.mock.calls.length;
        const reattached = makeChangeSignal();
        page.attach.mockImplementation(reattached.notify);

        yield* manager.closeWindow("tab_window_stay");
        page.chromiumDetach();
        showMessageBoxSync.mockReturnValueOnce(1);
        const leave = vi.fn();
        page.emit("will-prevent-unload", { preventDefault: leave });
        yield* reattached.until(() => page.attach.mock.calls.length > attaches);

        expect(leave).not.toHaveBeenCalled();
        expect(preview.window.destroy).not.toHaveBeenCalled();
        yield* manager.closeWindow("tab_window_stay");
        expect(page.close.mock.calls).toEqual([
          [{ waitForBeforeUnload: true }],
          [{ waitForBeforeUnload: true }],
        ]);
      }),
    ),
  );

  effectIt.effect("shows the dark app background, not white, until a new window's page loads", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        nativeTheme.shouldUseDarkColors = true;
        const restored = makeChangeSignal();
        const history = { entries: [{ url: "https://example.com/a", title: "A" }], index: 0 };
        const guest = makeTestNavigableWebContents(47, history, restored);
        const page = makeTestNavigableWebContents(81, history, restored, "browserView", {
          empty: true,
        });
        const contentsById = new Map([guest, page].map(({ wc }) => [wc.id, wc]));
        fromId.mockImplementation((id) =>
          id === undefined ? null : (contentsById.get(id) ?? null),
        );
        const preview = makeTestPreviewWindow(page.wc);
        yield* manager.createTab("tab_window_background");
        yield* manager.registerWebview("tab_window_background", 47);
        yield* openTestWindow(manager, "tab_window_background", preview.bar);

        expect(browserWindowConstructor).toHaveBeenCalledWith(
          expect.objectContaining({ backgroundColor: "#000000" }),
        );
        expect(preview.pageView.setBackgroundColor).toHaveBeenLastCalledWith("#000000");
        page.emit("dom-ready");
        expect(preview.pageView.setBackgroundColor).toHaveBeenLastCalledWith("#ffffff");
      }),
    ),
  );

  effectIt.effect("hides a closing window while its page unloads", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        const restored = makeChangeSignal();
        const history = { entries: [{ url: "https://example.com/a", title: "A" }], index: 0 };
        const guest = makeTestNavigableWebContents(46, history, restored);
        const page = makeTestNavigableWebContents(80, history, restored, "browserView", {
          empty: true,
        });
        const contentsById = new Map([guest, page].map(({ wc }) => [wc.id, wc]));
        fromId.mockImplementation((id) =>
          id === undefined ? null : (contentsById.get(id) ?? null),
        );
        const preview = makeTestPreviewWindow(page.wc);
        yield* manager.createTab("tab_window_hide");
        yield* manager.registerWebview("tab_window_hide", 46);
        yield* openTestWindow(manager, "tab_window_hide", preview.bar);
        expect(preview.window.isVisible()).toBe(true);

        yield* manager.closeWindow("tab_window_hide");

        expect(page.close).toHaveBeenCalledWith({ waitForBeforeUnload: true });
        expect(preview.window.isDestroyed()).toBe(false);
        expect(preview.window.isVisible()).toBe(false);
        page.unload();
        expect(preview.window.isDestroyed()).toBe(true);
      }),
    ),
  );

  effectIt.effect("shows a closing window for its page's Leave/Stay box", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        const restored = makeChangeSignal();
        const history = { entries: [{ url: "https://example.com/a", title: "A" }], index: 0 };
        const guest = makeTestNavigableWebContents(47, history, restored);
        const page = makeTestNavigableWebContents(81, history, restored, "browserView", {
          empty: true,
        });
        const contentsById = new Map([guest, page].map(({ wc }) => [wc.id, wc]));
        fromId.mockImplementation((id) =>
          id === undefined ? null : (contentsById.get(id) ?? null),
        );
        const preview = makeTestPreviewWindow(page.wc);
        yield* manager.createTab("tab_window_ask");
        yield* manager.registerWebview("tab_window_ask", 47);
        yield* openTestWindow(manager, "tab_window_ask", preview.bar);
        const visibleWhenAsked: boolean[] = [];
        const ask = (answer: 0 | 1) => {
          showMessageBoxSync.mockImplementationOnce(() => {
            visibleWhenAsked.push(preview.window.isVisible());
            return answer;
          });
          page.emit("will-prevent-unload", { preventDefault: vi.fn() });
        };

        yield* manager.closeWindow("tab_window_ask");
        ask(1);
        expect(preview.window.isVisible()).toBe(true);

        yield* manager.closeWindow("tab_window_ask");
        ask(0);
        expect(preview.window.isVisible()).toBe(false);
        expect(visibleWhenAsked).toEqual([true, true]);
      }),
    ),
  );

  effectIt.effect("keeps a recording tab in the panel", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        fromId.mockReturnValue(makeTestPreviewWebContents(async () => makeStillImage(), 42));
        yield* manager.createTab("tab_window_recording");
        yield* manager.registerWebview("tab_window_recording", 42);
        yield* manager.setMainWindow({
          isDestroyed: () => false,
          once: vi.fn(),
          webContents: { setBackgroundThrottling: vi.fn() },
        } as never);
        yield* manager.startRecording("tab_window_recording");

        expect(
          manager.windowOpenResponse(
            testWindowOpen(desktopPreviewWindowName("tab_window_recording")),
            testAppFrame,
          ),
        ).toEqual({ action: "deny" });
      }),
    ),
  );

  effectIt.effect("keeps the main renderer painting while a tab has its own window", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        const restored = makeChangeSignal();
        const history = { entries: [{ url: "https://example.com/a", title: "A" }], index: 0 };
        const guest = makeTestNavigableWebContents(42, history, restored);
        const page = makeTestNavigableWebContents(77, history, restored, "browserView", {
          empty: true,
        });
        const recorded = makeTestPreviewWebContents(async () => makeStillImage(), 43);
        const contentsById = new Map([
          [42, guest.wc],
          [77, page.wc],
          [43, recorded as Electron.WebContents],
        ]);
        fromId.mockImplementation((id) =>
          id === undefined ? null : (contentsById.get(id) ?? null),
        );
        const throttlingChanged = makeChangeSignal();
        const mainThrottling = vi.fn<(enabled: boolean) => void>(throttlingChanged.notify);
        const preview = makeTestPreviewWindow(page.wc);
        yield* manager.createTab("tab_window_throttling");
        yield* manager.registerWebview("tab_window_throttling", 42);
        yield* manager.createTab("tab_recording_throttling");
        yield* manager.registerWebview("tab_recording_throttling", 43);
        yield* manager.setMainWindow({
          isDestroyed: () => false,
          once: vi.fn(),
          webContents: { setBackgroundThrottling: mainThrottling },
        } as never);

        yield* manager.startRecording("tab_recording_throttling");
        yield* openTestWindow(manager, "tab_window_throttling", preview.bar);
        yield* manager.stopRecording("tab_recording_throttling");
        expect(mainThrottling.mock.calls).toEqual([[false]]);

        yield* manager.closeWindow("tab_window_throttling");
        page.unload();
        yield* throttlingChanged.until(() => mainThrottling.mock.calls.length > 1);
        expect(mainThrottling.mock.calls).toEqual([[false], [true]]);
      }),
    ),
  );

  effectIt.effect("closes a tab's window without returning its history to a later tab", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        const restored = makeChangeSignal();
        const history = { entries: [{ url: "https://example.com/a", title: "A" }], index: 0 };
        const guest = makeTestNavigableWebContents(42, history, restored);
        const page = makeTestNavigableWebContents(77, history, restored, "browserView", {
          empty: true,
        });
        const laterGuest = makeTestPreviewWebContents(async () => makeStillImage(), 44);
        const contentsById = new Map([
          [42, guest.wc],
          [77, page.wc],
          [44, laterGuest as Electron.WebContents],
        ]);
        fromId.mockImplementation((id) =>
          id === undefined ? null : (contentsById.get(id) ?? null),
        );
        const preview = makeTestPreviewWindow(page.wc);
        const states: PreviewManager.PreviewTabState[] = [];
        yield* manager.subscribeStateChanges((_tabId, state) =>
          Effect.sync(() => {
            states.push(state);
          }),
        );
        yield* manager.createTab("tab_window_closed");
        yield* manager.registerWebview("tab_window_closed", 42);
        yield* openTestWindow(manager, "tab_window_closed", preview.bar);
        preview.window.close();

        yield* manager.closeTab("tab_window_closed");

        expect(page.close).toHaveBeenLastCalledWith();
        expect(page.wc.isDestroyed()).toBe(true);
        expect(preview.bar.isDestroyed()).toBe(true);
        expect(preview.window.destroy).toHaveBeenCalledOnce();
        expect(states.at(-1)).toMatchObject({ webContentsId: null, inWindow: false });
        yield* manager.createTab("tab_window_closed");
        yield* manager.registerWebview("tab_window_closed", 44);
        expect(states.at(-1)).toMatchObject({
          webContentsId: 44,
          navStatus: { kind: "Success", url: "https://example.com" },
        });
      }),
    ),
  );

  effectIt.effect("opens a tab's window only for the app's own empty popup", () =>
    withManager((manager) =>
      Effect.gen(function* () {
        const restored = makeChangeSignal();
        const history = { entries: [{ url: "https://example.com/a", title: "A" }], index: 0 };
        const guest = makeTestNavigableWebContents(42, history, restored);
        const page = makeTestNavigableWebContents(77, history, restored, "browserView", {
          empty: true,
        });
        const contentsById = new Map([guest, page].map(({ wc }) => [wc.id, wc]));
        fromId.mockImplementation((id) =>
          id === undefined ? null : (contentsById.get(id) ?? null),
        );
        yield* manager.createTab("tab_window_opener");
        yield* manager.registerWebview("tab_window_opener", 42);
        const frameName = desktopPreviewWindowName("tab_window_opener");

        expect(
          manager.windowOpenResponse(
            testWindowOpen(frameName, "https://example.com/"),
            testAppFrame,
          ),
        ).toEqual({ action: "deny" });

        const settled = makeChangeSignal();
        let moved = false;
        yield* manager.subscribeStateChanges((_tabId, state) =>
          Effect.sync(() => {
            moved ||= state.inWindow;
            settled.notify();
          }),
        );
        const iframe = { frameTreeNodeId: 2 } as Electron.WebFrameMain;
        const preview = makeTestPreviewWindow(page.wc, iframe);
        preview.bar.once("destroyed", settled.notify);
        requestTestWindow(manager, "tab_window_opener", preview.bar);
        yield* settled.until(() => moved || preview.bar.isDestroyed());
        expect(moved).toBe(false);
        expect(browserWindowConstructor).not.toHaveBeenCalled();
      }),
    ),
  );

  effectIt.effect.each([
    {
      stage: "while its views are built",
      fail: ({ pageView }: TestPreviewWindow) =>
        webContentsViewConstructor.mockImplementation(function (options: {
          webContents?: unknown;
        }) {
          if (options.webContents !== undefined) throw new Error("The bar's view failed.");
          return pageView;
        }),
    },
    {
      stage: "while its page attaches to the tab",
      fail: ({ pageView }: TestPreviewWindow) =>
        vi.mocked(pageView.webContents.setZoomFactor).mockImplementation(() => {
          throw new Error("The page is gone.");
        }),
    },
  ])("closes the window and both contents when opening fails $stage", ({ fail }) =>
    withManager((manager) =>
      Effect.gen(function* () {
        const restored = makeChangeSignal();
        const history = { entries: [{ url: "https://example.com/a", title: "A" }], index: 0 };
        const guest = makeTestNavigableWebContents(42, history, restored);
        const page = makeTestNavigableWebContents(77, history, restored, "browserView", {
          empty: true,
        });
        const contentsById = new Map([guest, page].map(({ wc }) => [wc.id, wc]));
        fromId.mockImplementation((id) =>
          id === undefined ? null : (contentsById.get(id) ?? null),
        );
        const preview = makeTestPreviewWindow(page.wc);
        const barClosed = makeChangeSignal();
        preview.bar.once("destroyed", barClosed.notify);
        yield* manager.createTab("tab_window_failed");
        yield* manager.registerWebview("tab_window_failed", 42);
        fail(preview);

        requestTestWindow(manager, "tab_window_failed", preview.bar);
        yield* barClosed.until(() => preview.bar.isDestroyed());

        expect(preview.window.destroy).toHaveBeenCalledOnce();
        expect(page.wc.isDestroyed()).toBe(true);
        expect(preview.window.show).not.toHaveBeenCalled();
      }),
    ),
  );
});
