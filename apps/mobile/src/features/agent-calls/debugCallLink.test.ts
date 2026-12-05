import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../../modules/t3-voip-call", () => ({ voipCalls: null }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "generated-id" }));

import { debugCallPayload } from "./debugCallLink";

const NOW = Date.parse("2026-12-06T10:00:00.000Z");

describe("debugCallPayload", () => {
  it("builds the push the server placed from the link's query", () => {
    expect(
      debugCallPayload(
        "debug/incoming-call?callId=4f1c3a52-1d0e-4a8b-9a51-3c2d7e6f8a90&callerName=Fix%20relay" +
          "&callerThreadId=relay&environmentId=env-1&expiresAt=2026-12-06T10%3A00%3A30.000Z",
        NOW,
      ),
    ).toEqual({
      callId: "4f1c3a52-1d0e-4a8b-9a51-3c2d7e6f8a90",
      callerName: "Fix relay",
      callerThreadId: "relay",
      environmentId: "env-1",
      expiresAt: "2026-12-06T10:00:30.000Z",
    });
  });

  it("rings for 30 s with made-up ids when the link names no call", () => {
    expect(debugCallPayload("/debug/incoming-call", NOW)).toEqual({
      callId: "generated-id",
      callerName: "Dev call",
      callerThreadId: "dev-thread",
      environmentId: "",
      expiresAt: "2026-12-06T10:00:30.000Z",
    });
    expect(debugCallPayload("debug/incoming-call?expiresAt=1800000030000", NOW)?.expiresAt).toBe(
      1_800_000_030_000,
    );
  });

  it("leaves every other link alone", () => {
    expect(debugCallPayload("threads/abc?prompt=debug/incoming-call", NOW)).toBeNull();
    expect(debugCallPayload("voice", NOW)).toBeNull();
  });
});
