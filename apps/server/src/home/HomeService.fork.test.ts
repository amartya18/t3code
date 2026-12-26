import type { ThreadCustomMode } from "@t3tools/contracts/threadCustomMode";
import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";

import { mirroredCustomMode } from "./HomeService.ts";

const mode = (status: "on" | "off", skill: string, at: string): ThreadCustomMode => ({
  status,
  skill,
  updatedAt: `2026-12-19T${at}:00.000Z`,
});

describe("mirroredCustomMode", () => {
  it("gives the Orchestrator Main's newer mode, switch or clear", () => {
    expect(mirroredCustomMode(mode("on", "poteto", "10:00"), null)).toEqual(Option.some("poteto"));
    expect(
      mirroredCustomMode(mode("on", "review", "11:00"), mode("on", "poteto", "10:01")),
    ).toEqual(Option.some("review"));
    expect(
      mirroredCustomMode(mode("off", "review", "12:00"), mode("on", "review", "11:01")),
    ).toEqual(Option.some(null));
  });

  it("leaves the Orchestrator when nothing would change", () => {
    expect(mirroredCustomMode(null, mode("on", "poteto", "10:00"))).toEqual(Option.none());
    expect(mirroredCustomMode(mode("off", "poteto", "10:00"), null)).toEqual(Option.none());
    expect(
      mirroredCustomMode(mode("on", "poteto", "11:00"), mode("on", "poteto", "10:00")),
    ).toEqual(Option.none());
  });

  it("keeps a mode set on the Orchestrator itself until Main's next change", () => {
    const main = mode("on", "poteto", "10:00");
    expect(mirroredCustomMode(main, mode("off", "poteto", "10:05"))).toEqual(Option.none());
    expect(mirroredCustomMode(main, mode("on", "review", "10:05"))).toEqual(Option.none());
    expect(
      mirroredCustomMode(mode("on", "poteto", "10:10"), mode("off", "poteto", "10:05")),
    ).toEqual(Option.some("poteto"));
  });
});
