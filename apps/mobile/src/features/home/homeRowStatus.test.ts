import { describe, expect, it } from "vite-plus/test";

import { resolveHomeRowStatus } from "./homeRowStatus";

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
