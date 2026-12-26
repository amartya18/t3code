import type { LiveActivityLayout } from "expo-widgets";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@expo/ui/swift-ui", () => ({
  Divider: "Divider",
  HStack: "HStack",
  Image: "Image",
  Link: "Link",
  Spacer: "Spacer",
  Text: "Text",
  VStack: "VStack",
}));

vi.mock("@expo/ui/swift-ui/modifiers", () => {
  const modifier = (value: unknown) => value;
  return {
    accessibilityElement: modifier,
    accessibilityHidden: modifier,
    accessibilityLabel: modifier,
    activityBackgroundTint: modifier,
    buttonStyle: modifier,
    font: modifier,
    foregroundStyle: modifier,
    frame: modifier,
    layoutPriority: modifier,
    lineLimit: modifier,
    monospacedDigit: modifier,
    padding: modifier,
    resizable: modifier,
    widgetURL: modifier,
  };
});

vi.mock("expo-widgets", () => ({
  createLiveActivity: (_name: string, layout: unknown) => layout,
}));

import { PullRequestGlyph } from "../features/pull-requests/pullRequestGlyphs";
import AgentActivity, {
  type AgentActivityProps,
  type AgentActivityRowProps,
} from "./AgentActivity";

const render = AgentActivity as unknown as (
  props: AgentActivityProps,
  environment: unknown,
) => LiveActivityLayout;

interface Node {
  readonly type: string;
  readonly props: { readonly children?: unknown; readonly [key: string]: unknown };
}

function nodes(value: unknown): ReadonlyArray<Node> {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (value !== null && typeof value === "object" && "type" in value && "props" in value) {
    const node = value as Node;
    return [node, ...nodes(node.props.children)];
  }
  return [];
}
const texts = (value: unknown) =>
  nodes(value)
    .filter((node) => node.type === "Text")
    .map((node) => node.props.children);
const symbols = (value: unknown) =>
  nodes(value)
    .filter((node) => node.type === "Image")
    .map((node) => node.props.systemName ?? node.props.assetName);
const links = (value: unknown) =>
  nodes(value)
    .filter((node) => node.type === "Link")
    .map((node) => node.props.destination);
const childrenOf = (value: unknown): ReadonlyArray<unknown> => {
  const children = nodes(value)[0]?.props.children;
  return Array.isArray(children) ? children : children === undefined ? [] : [children];
};

function row(overrides: Partial<AgentActivityRowProps>): AgentActivityRowProps {
  return {
    environmentId: "env-1",
    threadId: "thread-1",
    projectTitle: "Project",
    threadTitle: "Thread",
    modelTitle: "Model",
    phase: "running",
    status: "Working",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deepLink: "/threads/env-1/thread-1",
    ...overrides,
  };
}

const environment = {
  colorScheme: "dark",
  isLuminanceReduced: false,
  isLiquidGlassAvailable: false,
  isStale: false,
  widgetRenderingMode: "fullColor",
};

const homeLink = "/threads/env-1/home%3Ah1";
const appLink = (path: string) => `t3code://${path.slice(1)}`;

function card(props: Partial<AgentActivityProps>, env: Partial<typeof environment> = {}) {
  const layout = render(
    {
      title: "T3 Code",
      subtitle: "",
      activeCount: 0,
      updatedAt: "2026-01-01T00:00:00.000Z",
      activities: [],
      homeDeepLink: homeLink,
      ...props,
    },
    { ...environment, ...env },
  );
  const [header, divider, rows] = childrenOf(layout.banner);
  return {
    layout,
    header,
    divider,
    rows: childrenOf(rows),
    islandHeader: [layout.expandedLeading, layout.expandedTrailing],
    islandRows: childrenOf(childrenOf(layout.expandedBottom)[0]),
    widgetURL: (layout.banner as unknown as Node).props.modifiers as ReadonlyArray<unknown>,
  };
}

const home = (phase: AgentActivityRowProps["phase"]) =>
  row({ threadId: "home:h1", threadTitle: "Home", phase, deepLink: homeLink });
const child = (
  id: string,
  phase: AgentActivityRowProps["phase"],
  overrides: Partial<AgentActivityRowProps> = {},
) =>
  row({
    threadId: `home-launched:${id}`,
    threadTitle: `Child ${id}`,
    phase,
    deepLink: `/threads/env-1/${id}`,
    ...overrides,
  });
const own = (
  id: string,
  phase: AgentActivityRowProps["phase"],
  overrides: Partial<AgentActivityRowProps> = {},
) =>
  row({
    threadId: id,
    threadTitle: `Own ${id}`,
    projectTitle: `project-${id}`,
    phase,
    deepLink: `/threads/env-1/${id}`,
    ...overrides,
  });

const mixed = () =>
  card({
    activeCount: 4,
    openPullRequestCount: 2,
    activities: [
      child("a", "waiting_for_approval"),
      home("running"),
      child("b", "running", { openPullRequestCount: 1 }),
      own("c", "running"),
      own("d", "completed", { openPullRequestCount: 1 }),
    ],
  });

describe("AgentActivity", () => {
  it("counts Home's threads and the user's own in Home's header", () => {
    const { header, divider, islandHeader } = mixed();
    expect(texts(header)).toEqual(["Home", "1", "2", "2"]);
    expect(symbols(header)).toEqual([
      "house.fill",
      "exclamationmark.circle.fill",
      "circle.dashed",
      PullRequestGlyph.pullRequest,
    ]);
    expect(JSON.stringify(header)).toContain("1 needs you, 2 working, 2 open PRs");
    expect(divider).toMatchObject({ type: "Divider" });
    expect(texts(islandHeader)).toEqual(["Home", "1", "2", "2"]);
  });

  it("counts every thread that needs the user, not only the rows that fit", () => {
    const { header } = card({
      activeCount: 9,
      needCount: 6,
      activities: [
        home("running"),
        ...["a", "b", "c", "d"].map((id) => child(id, "waiting_for_input")),
      ],
    });
    expect(JSON.stringify(header)).toContain("6 need you, 2 working");
  });

  it("shows Home working alone as the working icon with no number", () => {
    const { header, divider, rows, layout } = card({
      activeCount: 1,
      activities: [home("running")],
    });
    expect(texts(header)).toEqual(["Home"]);
    expect(symbols(header)).toEqual(["house.fill", "circle.dashed"]);
    expect(JSON.stringify(header)).toContain("Home is working");
    expect(divider).toBeNull();
    expect(rows).toEqual([]);
    expect(symbols(layout.compactLeading)).toEqual(["circle.dashed"]);
    expect(texts(layout.compactTrailing)).toEqual([]);
    expect(texts(layout.minimal)).toEqual([]);
  });

  it("lists threads without Home's own row, needs-you first, with no status words", () => {
    const { rows } = mixed();
    expect(rows.map((entry) => texts(entry)[0])).toEqual(["Child a", "Child b", "Own c", "Own d"]);
    expect(rows.map((entry) => symbols(entry)[0])).toEqual([
      "exclamationmark.circle.fill",
      "circle.dashed",
      "circle.dashed",
      "checkmark.circle.fill",
    ]);
    expect(rows.flatMap(texts)).not.toContain("Working");
    expect(JSON.stringify(nodes(rows[0]).find((node) => node.type === "Text"))).toContain(
      "semibold",
    );
    expect(JSON.stringify(nodes(rows[1]).find((node) => node.type === "Text"))).not.toContain(
      "semibold",
    );
  });

  it("marks Home's threads with a house and the user's own with their project", () => {
    const { rows } = mixed();
    expect(symbols(rows[1])).toContain("house.fill");
    expect(texts(rows[1])).not.toContain("Project");
    expect(symbols(rows[2])).not.toContain("house.fill");
    expect(texts(rows[2])).toContain("project-c");
  });

  it("puts a PR count only on rows whose thread has open PRs", () => {
    const { rows } = mixed();
    expect(rows.map((entry) => symbols(entry).includes(PullRequestGlyph.pullRequest))).toEqual([
      false,
      true,
      false,
      true,
    ]);
    expect(texts(rows[1])).toEqual(["Child b", "1"]);
  });

  it("opens the right thread from each row and the header", () => {
    const { header, rows, islandHeader, islandRows, widgetURL } = mixed();
    expect(rows.map((entry) => links(entry)[0])).toEqual([
      appLink("/threads/env-1/a"),
      appLink(homeLink),
      appLink("/threads/env-1/c"),
      appLink("/threads/env-1/d"),
    ]);
    expect(links(header)).toEqual([appLink(homeLink)]);
    expect(links(islandHeader)).toEqual([appLink(homeLink), appLink(homeLink)]);
    expect(islandRows.map((entry) => links(entry)[0])).toEqual([
      appLink("/threads/env-1/a"),
      appLink(homeLink),
      appLink("/threads/env-1/c"),
    ]);
    expect(widgetURL).toContain(appLink("/threads/env-1/a"));
  });

  it("opens Home from the whole card when nothing needs the user, else the first thread", () => {
    expect(
      card({ activeCount: 2, activities: [home("running"), own("c", "running")] }).widgetURL,
    ).toContain(appLink(homeLink));
    const homeOff = card({
      homeDeepLink: undefined,
      activeCount: 2,
      activities: [own("c", "running"), own("e", "running")],
    });
    expect(homeOff.widgetURL).toContain(appLink("/threads/env-1/c"));
    expect(homeOff.layout.compactLeading).toMatchObject({
      props: { modifiers: expect.arrayContaining([appLink("/threads/env-1/c")]) },
    });
  });

  it("shows four rows on the Lock Screen and three in the expanded island", () => {
    const { rows, islandRows } = card({
      activeCount: 5,
      activities: ["a", "b", "c", "d", "e"].map((id) => own(id, "running")),
    });
    expect(rows).toHaveLength(4);
    expect(islandRows).toHaveLength(3);
  });

  it.each([
    {
      state: "needs you",
      props: {
        activeCount: 3,
        openPullRequestCount: 1,
        activities: [child("a", "waiting_for_input"), own("c", "running"), own("e", "running")],
      },
      symbol: "questionmark.circle.fill",
      count: "1",
    },
    {
      state: "working",
      props: {
        activeCount: 4,
        openPullRequestCount: 1,
        activities: [
          home("running"),
          own("c", "running"),
          own("e", "running"),
          child("b", "starting"),
        ],
      },
      symbol: "circle.dashed",
      count: "3",
    },
    {
      state: "done with PRs",
      props: {
        activeCount: 0,
        openPullRequestCount: 2,
        activities: [own("c", "completed"), child("b", "completed")],
      },
      symbol: PullRequestGlyph.pullRequest,
      count: "2",
    },
    {
      state: "done",
      props: { activeCount: 0, activities: [own("c", "completed")] },
      symbol: "checkmark.circle.fill",
      count: undefined,
    },
  ])("shows the top state's icon and count in the islands: $state", ({ props, symbol, count }) => {
    const { layout } = card(props);
    const expected = count === undefined ? [] : [count];
    expect(symbols(layout.compactLeading)).toEqual([symbol]);
    expect(texts(layout.compactTrailing)).toEqual(expected);
    expect(symbols(layout.minimal)).toEqual([symbol]);
    expect(texts(layout.minimal)).toEqual(expected);
    expect(symbols([layout.compactLeading, layout.minimal])).not.toContain("house.fill");
  });

  it("stops claiming work once the activity is stale", () => {
    const { header, layout } = card(
      {
        activeCount: 2,
        openPullRequestCount: 1,
        activities: [home("running"), own("c", "running")],
      },
      { isStale: true },
    );
    expect(texts(header)).toEqual(["Home", "Out of date"]);
    expect(symbols(header)).toEqual(["house.fill", "clock.arrow.circlepath"]);
    expect(symbols(layout.compactLeading)).toEqual(["clock.arrow.circlepath"]);
    expect(texts(layout.compactTrailing)).toEqual([]);
  });

  it("keeps a finished card finished after its stale date", () => {
    const { header } = card(
      { activeCount: 0, openPullRequestCount: 2, activities: [own("c", "completed")] },
      { isStale: true },
    );
    expect(texts(header)).toEqual(["Home", "2"]);
    expect(symbols(header)).toEqual(["house.fill", PullRequestGlyph.pullRequest]);
  });

  it("still renders a card started with an older app's copy", () => {
    const olderText = { outOfDate: "Veraltet", needYou: { "1": "1 braucht dich" } };
    const { header } = card({
      text: olderText as unknown as AgentActivityProps["text"],
      activeCount: 3,
      openPullRequestCount: 1,
      activities: [child("a", "waiting_for_approval"), own("c", "running"), own("e", "running")],
    });
    expect(JSON.stringify(header)).toContain("1 braucht dich, 2 working, 1 open PR");
  });

  it("falls back to the product mark and name when Home is off", () => {
    const { header } = card({
      homeDeepLink: undefined,
      activeCount: 1,
      activities: [own("c", "running")],
    });
    expect(texts(header)).toEqual(["T3 Code", "1"]);
    expect(symbols(header)).toEqual(["T3Mark", "circle.dashed"]);
    expect(links(header)).toEqual([]);
  });
});
