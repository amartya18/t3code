import * as Schema from "effect/Schema";
import { describe, expect, it } from "@effect/vitest";

import { VoiceGateOpenInput } from "./voiceGate.ts";

const decode = Schema.decodeUnknownSync(VoiceGateOpenInput);

describe("VoiceGateOpenInput", () => {
  it("opens on an allowed model, or with none from an older phone", () => {
    expect(decode({ callId: "call-1", model: "claude-haiku-5-5" })).toEqual({
      callId: "call-1",
      model: "claude-haiku-5-5",
    });
    expect(decode({ callId: "call-1" })).toEqual({ callId: "call-1" });
  });

  it("names the thread the call relays to", () => {
    expect(decode({ callId: "call-1", peer: "thread-1" })).toEqual({
      callId: "call-1",
      peer: "thread-1",
    });
  });

  it("rejects a model outside the allow-list", () => {
    expect(() => decode({ callId: "call-1", model: "claude-opus-5-5" })).toThrow();
  });
});
