import type { NativeStackHeaderItem } from "@react-navigation/native-stack";
import { act, Profiler, useLayoutEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import { NativeHeaderToolbar } from "../../native/NativeHeaderToolbar";
import type { ThreadDetailScreenProps } from "./ThreadDetailScreen";
import { ThreadScreenBinding, ThreadScreenHost } from "./ThreadScreenHost";

const screen = vi.hoisted(() => ({
  renders: 0,
  buttons: [] as NativeStackHeaderItem[],
  props: null as null | Record<string, unknown>,
}));

vi.mock("@react-navigation/native", async () => {
  const { createContext } = await vi.importActual<typeof import("react")>("react");
  return {
    NavigationContext: createContext({
      setOptions(options: { unstable_headerRightItems?: () => NativeStackHeaderItem[] }) {
        if (options.unstable_headerRightItems) screen.buttons = options.unstable_headerRightItems();
      },
    }),
    NavigationRouteContext: createContext(undefined),
    useRoute: () => ({ key: "Thread" }),
  };
});

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./ThreadDetailScreen", () => ({
  ThreadDetailScreen: (props: Record<string, unknown>) => {
    screen.renders += 1;
    screen.props = props;
    return null;
  },
}));

function Controller(props: {
  readonly title: string;
  readonly feed: ReadonlyArray<string>;
  readonly onSendMessage: () => string;
  readonly threadId?: string;
}) {
  return (
    <ThreadScreenBinding
      header={<h1>{props.title}</h1>}
      {...({
        selectedThread: { environmentId: "env", id: props.threadId ?? "a" },
        selectedThreadFeed: props.feed,
        onSendMessage: props.onSendMessage,
      } as unknown as ThreadDetailScreenProps)}
    />
  );
}

function Header({ title, write }: { title: string; write: (title: string) => void }) {
  useLayoutEffect(() => write(title), [title, write]);
  return (
    <NativeHeaderToolbar placement="right">
      <NativeHeaderToolbar.Button label={title} onPress={vi.fn()} />
    </NativeHeaderToolbar>
  );
}

describe("ThreadScreenHost", () => {
  it("re-renders the thread screen only when its data changes", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const render = (title: string, feed: ReadonlyArray<string>, reply: string) =>
      act(() =>
        root.render(
          <ThreadScreenHost>
            <Controller title={title} feed={feed} onSendMessage={() => reply} />
          </ThreadScreenHost>,
        ),
      );

    render("First", ["a", "b"], "first");
    expect(screen.renders).toBe(1);
    const firstFeed = screen.props?.selectedThreadFeed;

    // A new handler and an equal feed array keep the screen as it is.
    render("First", ["a", "b"], "second");
    expect(screen.renders).toBe(1);
    const onSendMessage = screen.props?.onSendMessage as () => string;
    expect(onSendMessage()).toBe("second");

    // A header-only change updates the header without the screen.
    render("Renamed", ["a", "b"], "second");
    expect(screen.renders).toBe(1);
    expect(container.textContent).toBe("Renamed");

    render("Renamed", ["a", "b", "c"], "second");
    expect(screen.renders).toBe(2);
    expect(screen.props?.selectedThreadFeed).not.toBe(firstFeed);
    expect(screen.props?.selectedThreadFeed).toEqual(["a", "b", "c"]);
  });

  it("keeps the Home toolbar and title when returning from a worker on iOS", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const home = { threadId: "home:1", orchestratorThreadId: "home-orchestrator:1" };
    const main = { environmentId: "env", id: home.threadId };
    const orchestrator = { environmentId: "env", id: home.orchestratorThreadId };
    const commits: string[] = [];
    function Route({ thread }: { thread: typeof main }) {
      const [title, setTitle] = useState("");
      return (
        <>
          <output>{title}</output>
          <Profiler
            id="thread"
            onRender={() => {
              if (screen.props?.selectedThread === thread)
                commits.push(container.textContent ?? "");
            }}
          >
            <ThreadScreenHost>
              <ThreadScreenBinding
                header={<Header title={thread.id} write={setTitle} />}
                {...({
                  selectedThread: thread,
                  serverConfig: { settings: { home } },
                } as unknown as ThreadDetailScreenProps)}
              />
            </ThreadScreenHost>
          </Profiler>
        </>
      );
    }
    const worker = { environmentId: "env", id: "home-launched:worker" };
    act(() => root.render(<Route thread={worker} />));
    for (const thread of [main, orchestrator, main]) {
      commits.length = 0;
      act(() => root.render(<Route thread={thread} />));
      expect(commits[0]).toBe(thread.id);
      expect(screen.buttons).toMatchObject([{ type: "button", label: thread.id }]);
    }
  });

  it("keeps a handler taken on one thread bound to that thread", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    const root = createRoot(document.createElement("div"));
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const render = (threadId: string, reply: string) =>
      act(() =>
        root.render(
          <ThreadScreenHost>
            <Controller title="t" feed={[]} threadId={threadId} onSendMessage={() => reply} />
          </ThreadScreenHost>,
        ),
      );

    render("a", "from a");
    const sendOnA = screen.props!.onSendMessage as () => string;
    // A send awaiting input on thread A must not run thread B's handler once B is shown.
    render("b", "from b");
    expect(sendOnA()).toBe("from a");
    const sendOnB = screen.props!.onSendMessage as () => string;
    expect(sendOnB()).toBe("from b");
  });
});
