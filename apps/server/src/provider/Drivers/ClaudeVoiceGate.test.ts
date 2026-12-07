import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { openClaudeVoiceGate } from "./ClaudeVoiceGate.ts";

/** Answers each prompt with itself, holding "slow" ones until `released` and exiting on "die". */
const openGate = (apiKeySource = "none", released = new Promise<void>(() => {})) =>
  openClaudeVoiceGate({ binaryPath: "", homePath: "" }, {}, "Stop or go.", ({ prompt }) => {
    const frame = (message: object) => message as SDKMessage;
    async function* answers() {
      if (typeof prompt === "string") return;
      for await (const { message } of prompt) {
        if (message.content === "die") return;
        if (message.content === "slow") await released;
        yield frame({ type: "system", subtype: "init", apiKeySource });
        const type = message.content === "think" ? "thinking" : "text";
        yield frame({ type: "assistant", message: { content: [{ type }] } });
        yield frame({ type: "result", subtype: "success", result: message.content });
      }
    }
    return Object.assign(answers(), { close: () => {} });
  });

describe("openClaudeVoiceGate", () => {
  it.effect("drops a late answer, and the next question gets its own", () =>
    Effect.gen(function* () {
      const { promise, resolve } = Promise.withResolvers<void>();
      const gate = yield* openGate("none", promise);
      const slow = yield* Effect.forkChild(Effect.flip(gate.ask("slow")));
      yield* TestClock.adjust("3 seconds");
      expect((yield* Fiber.join(slow)).message).toBe("no answer in 3 seconds");
      resolve();
      expect(yield* gate.ask("think")).toMatchObject({ text: "think", thinking: true });
      expect(yield* gate.ask("next")).toEqual({ text: "next", thinking: false, modelMs: 0 });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("breaks once Claude answers nothing for 30 seconds", () =>
    Effect.gen(function* () {
      const gate = yield* openGate();
      yield* Effect.forkChild(Effect.flip(gate.ask("slow")));
      yield* TestClock.adjust("30 seconds");
      expect((yield* Effect.flip(gate.broken)).message).toBe("no answer in 30 seconds");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("breaks when Claude exits", () =>
    Effect.gen(function* () {
      const gate = yield* openGate();
      expect((yield* Effect.flip(gate.ask("die"))).message).toBe("claude exited");
      expect((yield* Effect.flip(gate.broken)).message).toBe("claude exited");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a Claude that would bill an API key", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(openGate("user"));
      expect(error.message).toBe("claude would bill an API key (user)");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
