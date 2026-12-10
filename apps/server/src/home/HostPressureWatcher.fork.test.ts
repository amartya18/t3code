import { expect, it } from "@effect/vitest";
import { CALM_HOST_PRESSURE, type HostPressure } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { pressureEpisodes } from "./HostPressureWatcher.ts";

const MINUTE = 60_000;
const calm = CALM_HOST_PRESSURE;
const memory: HostPressure = { ...calm, memory: "severe" };
const memoryAndCpu: HostPressure = { ...memory, cpu: "severe" };
const disk: HostPressure = { ...calm, disk: "severe", diskFreeBytes: 1_000 };

const episodes = (timeline: ReadonlyArray<readonly [afterMinutes: number, HostPressure]>) =>
  Effect.gen(function* () {
    expect(timeline.every(([after]) => Number.isInteger(after) && after >= 1)).toBe(true);
    const samples = Stream.fromIterable(timeline).pipe(
      Stream.mapEffect(([after, pressure]) => Effect.as(Effect.sleep(after * MINUTE), pressure)),
    );
    const fiber = yield* pressureEpisodes(samples, "10 minutes").pipe(
      Stream.mapEffect((edge) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((at) =>
            edge._tag === "Strained"
              ? { minute: at / MINUTE, tag: edge._tag, atMinute: edge.atMs / MINUTE }
              : {
                  minute: at / MINUTE,
                  tag: edge._tag,
                  startedMinute: edge.startedAtMs / MINUTE,
                  kinds: edge.kinds,
                },
          ),
        ),
      ),
      Stream.runCollect,
      Effect.forkChild,
    );
    const minutes = timeline.reduce((sum, [after]) => sum + after, 0) + 10;
    for (let minute = 0; minute < minutes; minute++) yield* TestClock.adjust("1 minute");
    return yield* Fiber.join(fiber);
  });

it.effect("reports onset once, ignoring leading calm and kinds added mid-episode", () =>
  Effect.gen(function* () {
    expect(
      yield* episodes([
        [1, calm],
        [1, memory],
        [1, memoryAndCpu],
      ]),
    ).toEqual([{ minute: 2, tag: "Strained", atMinute: 2 }]);
  }),
);

it.effect("leading calm alone reports nothing", () =>
  Effect.gen(function* () {
    expect(yield* episodes([[1, calm]])).toEqual([]);
  }),
);

it.effect("strain that returns within ten calm minutes stays one episode", () =>
  Effect.gen(function* () {
    expect(
      yield* episodes([
        [1, memory],
        [1, calm],
        [9, disk],
        [1, calm],
      ]),
    ).toEqual([
      { minute: 1, tag: "Strained", atMinute: 1 },
      { minute: 22, tag: "Calm", startedMinute: 1, kinds: ["memory", "disk"] },
    ]);
  }),
);

it.effect("clears only after ten calm minutes, and a later strain is a new episode", () =>
  Effect.gen(function* () {
    expect(
      yield* episodes([
        [1, memory],
        [1, calm],
        [11, memory],
      ]),
    ).toEqual([
      { minute: 1, tag: "Strained", atMinute: 1 },
      { minute: 12, tag: "Calm", startedMinute: 1, kinds: ["memory"] },
      { minute: 13, tag: "Strained", atMinute: 13 },
    ]);
  }),
);
