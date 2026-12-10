import { expect, it } from "@effect/vitest";

import { callerNameFor } from "./agentCall.ts";

it("names the caller after its thread, without Markdown or ids", () => {
  expect(callerNameFor("home:hub", "anything")).toBe("Home");
  expect(callerNameFor("thread-1", "New thread")).toBe("T3 agent");
  expect(callerNameFor("thread-1", undefined)).toBe("T3 agent");
  expect(callerNameFor("thread-1", "Review [PR #81](https://x) `3b2dd4195b` voice")).toBe(
    "Review PR voice",
  );
  expect(callerNameFor("thread-1", "Thread 0d6f1c62-3b1e-4f0a-9b55-6f0e2b1c9a10 cleanup")).toBe(
    "Thread cleanup",
  );
  expect(
    callerNameFor("thread-1", "Investigate why the release workflow keeps getting disabled"),
  ).toBe("Investigate why the release");
});
