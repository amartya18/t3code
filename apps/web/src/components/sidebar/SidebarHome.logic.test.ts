import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import { resolveHomeRowStatus, withoutHomeThread } from "./SidebarHome.logic";

describe("withoutHomeThread", () => {
  it("hides only the current Home thread, which has its own row", () => {
    const environmentId = EnvironmentId.make("environment-primary");
    const otherEnvironmentId = EnvironmentId.make("environment-remote");
    const homeThreadId = ThreadId.make("home:current");
    const current = makeThreadFixture({ id: homeThreadId, environmentId });
    const older = makeThreadFixture({ id: ThreadId.make("home:older"), environmentId });
    const sameIdElsewhere = makeThreadFixture({
      id: homeThreadId,
      environmentId: otherEnvironmentId,
    });

    expect(
      withoutHomeThread(
        [current, older, sameIdElsewhere],
        scopedThreadKey(scopeThreadRef(environmentId, homeThreadId)),
      ).map((thread) => `${thread.environmentId}:${thread.id}`),
    ).toEqual([`${environmentId}:home:older`, `${otherEnvironmentId}:${homeThreadId}`]);
  });
});

describe("resolveHomeRowStatus", () => {
  it.each([
    ["Home idle, a child working", "ready", "working", "working"],
    ["Home blocked waiting on a working child", "waiting", "working", "working"],
    ["Home failed, a child still working", "failed", "working", "working"],
    ["a child's question over Home's own work", "working", "question", "input"],
    ["a child's approval", "ready", "approval", "approval"],
    ["Home's own approval over a child's question", "approval", "question", "approval"],
    ["Home's own work over a working child", "preparing", "working", "preparing"],
    ["no children", "waiting", null, "waiting"],
  ] as const)("%s", (_case, own, child, expected) => {
    expect(resolveHomeRowStatus(own, child)).toBe(expected);
  });
});
