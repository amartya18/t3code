import { describe, expect, it } from "vite-plus/test";

import { endsCall, goodbyeReply, withoutEndCall } from "./endCall";

describe("the end-call marker", () => {
  it("ends the call only from the very end of a reply", () => {
    expect(endsCall("Bye, Amar. [end call]")).toBe(true);
    expect(endsCall("Bye, Amar. [END CALL]\n")).toBe(true);
    expect(endsCall("Bye. [end call] Anything else?")).toBe(false);
    expect(endsCall("Bye, Amar.")).toBe(false);
  });

  it("never reaches the transcript or the voice", () => {
    expect(withoutEndCall("Bye, Amar. [end call]")).toBe("Bye, Amar.");
    expect(withoutEndCall("Bye. [end call] Anything else?")).toBe("Bye. Anything else?");
  });

  it("picks the newest finished reply when it ends with the marker", () => {
    const goodbye = { id: "r2", text: "Bye, Amar. [end call]", streaming: false, runId: null };
    const earlier = { id: "r1", text: "Home is idle.", streaming: false, runId: null };
    expect(goodbyeReply([earlier, goodbye])).toBe("r2");
    expect(goodbyeReply([earlier, { ...goodbye, streaming: true }])).toBeNull();
    expect(goodbyeReply([goodbye, earlier])).toBeNull();
    expect(goodbyeReply([])).toBeNull();
  });
});
