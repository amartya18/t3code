import { expect, it } from "@effect/vitest";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { vi, type MockInstance } from "vite-plus/test";

import { VoiceThreads } from "./VoiceThreads.ts";

export const voiceThreadTests = <E>(
  makeHarness: () => {
    readonly projection: () => OrchestrationV2ThreadProjection;
    readonly setProjection: (projection: OrchestrationV2ThreadProjection) => void;
    readonly open: MockInstance;
    readonly start: Effect.Effect<unknown, E>;
  },
) =>
  it.effect("a voice thread's provider session opens knowing the thread is a voice call", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      const { thread } = harness.projection();
      harness.setProjection({ ...harness.projection(), thread: { ...thread, tags: ["voice"] } });
      const afterRestart = new Set<string>();
      const add = vi.spyOn(afterRestart, "add");

      yield* Effect.exit(harness.start.pipe(Effect.provideService(VoiceThreads, afterRestart)));

      expect(add).toHaveBeenCalledWith(thread.id);
      expect(add).toHaveBeenCalledBefore(harness.open);
    }),
  );
