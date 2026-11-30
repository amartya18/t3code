import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

vi.stubGlobal("__DEV__", true);
const lines = vi.hoisted(() => [] as string[]);
vi.mock("./voiceLogUpload", () => ({ voiceDevLog: (line: string) => lines.push(line) }));
vi.mock("./useVoiceSpeech", () => ({
  voiceSpeechAtom: Atom.make({ engine: { kind: "listening" } }),
}));

const { logWave } = await import("./waveLog");

it("logs a wave change with the voice's state beside it", () => {
  logWave("call", "resting");
  expect(lines).toEqual(["[voice] wave call: resting (voice listening)"]);
});
