import { homeRowSummary, resolveHomeRowStatus } from "@t3tools/client-runtime/state/home-row";
import { selectHomeChildren } from "@t3tools/client-runtime/state/home-children";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import { homeRowDetail } from "./homeRowStatus";

describe("resolveHomeRowStatus", () => {
  it("shows a child that needs you over Home's own work", () => {
    expect(resolveHomeRowStatus("working", "question")).toBe("input");
    expect(resolveHomeRowStatus("waiting", "approval")).toBe("approval");
  });

  it("keeps Home's own request for you first", () => {
    expect(resolveHomeRowStatus("approval", "question")).toBe("approval");
    expect(resolveHomeRowStatus("input", "working")).toBe("input");
  });

  it("shows working when only a child is working", () => {
    expect(resolveHomeRowStatus("ready", "working")).toBe("working");
    expect(resolveHomeRowStatus("waiting", "working")).toBe("working");
  });

  it("falls back to Home's own state when no child needs anything", () => {
    expect(resolveHomeRowStatus("ready", null)).toBe("ready");
    expect(resolveHomeRowStatus("failed", null)).toBe("failed");
  });
});

describe("Home row activity", () => {
  const before = "2026-06-01T01:00:00Z";
  const after = "2026-06-01T01:10:00Z";
  const home = makeThreadShellFixture({
    id: ThreadId.make("home:a"),
    lastVisitedAt: before,
    updatedAt: after,
  });
  const ref = { environmentId: home.environmentId, threadId: home.id };
  const question = makeThreadShellFixture({
    id: ThreadId.make("home-launched:a"),
    environmentId: EnvironmentId.make("remote"),
    hasPendingUserInput: true,
    pendingUserInputAt: before,
    updatedAt: after,
  });

  it("uses the oldest question's clock only when every wait has a known ask time", () => {
    const other = { ...question, id: ThreadId.make("home-launched:b"), pendingUserInputAt: after };
    const asked = homeRowSummary(home, selectHomeChildren([other, question], ref), false);
    expect(asked).toMatchObject({
      status: "input",
      environmentId: question.environmentId,
      since: before,
    });
    expect(homeRowDetail(asked, 600_000)).toBe("2 need you · oldest 10m ago");

    const pending = { ...other, hasPendingUserInput: false, pendingUserInputAt: null };
    const unknown = selectHomeChildren(
      [{ ...pending, pendingSubagentRequest: "user_input" }, question],
      ref,
    );
    expect(homeRowDetail(homeRowSummary(home, unknown, false), 600_000)).toBe("2 need you");

    const mixed = selectHomeChildren([{ ...pending, hasPendingApprovals: true }, question], ref);
    const approval = homeRowSummary(home, mixed, false);
    expect(approval.status).toBe("approval");
    expect(homeRowDetail(approval, 600_000)).toBe("2 need you");
    const own = homeRowSummary(
      { ...home, hasPendingUserInput: true, pendingUserInputAt: after },
      mixed,
      false,
    );
    expect(own).toMatchObject({ status: "input", environmentId: home.environmentId, since: after });
    expect(homeRowDetail(own, 12_000)).toBe("Home asked 12s ago · 2 more need you");
    const offline = homeRowSummary(home, mixed, true);
    expect(offline).toMatchObject({ status: "offline", since: after });
    expect(homeRowDetail(offline, 60_000)).toBe("Last active 1m ago");
  });

  it("keeps an action or connection detail while the thread is loading", () => {
    const empty = selectHomeChildren([], ref);
    expect(homeRowDetail(homeRowSummary(undefined, empty, false), 0)).toBe("Open Home");
    expect(homeRowDetail(homeRowSummary(undefined, empty, true), 0)).toBe("Not connected");
    expect(homeRowDetail(homeRowSummary(home, empty, false), 3_600_000)).toBe("Idle 1h");
  });
});
