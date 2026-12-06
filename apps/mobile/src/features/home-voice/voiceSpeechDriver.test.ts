import { expect, it, vi } from "vite-plus/test";

import type { VoiceEngine, VoiceEngineConfig } from "../../../modules/t3-voice-mode";
import type { VoiceChime } from "./voiceChime";
import { DEFAULT_VOICE_TUNING, voiceEngineConfig, voiceSpeechConfig } from "./voiceEngine";
import { createVoiceSpeechDriver } from "./voiceSpeechDriver";

vi.mock("react-native", () => ({ Platform: { OS: "ios", Version: "26.0" } }));
vi.mock("../../../modules/t3-voice-mode", () => ({ voiceEngine: null }));
vi.stubGlobal("__DEV__", false);

function fakeEngine({ instantStop = false } = {}) {
  const calls: string[] = [];
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  let finishStop = () => {};
  const engine: VoiceEngine = {
    configure: async () => {},
    modelStatus: async () => ({ state: "ready", bytesOnDisk: 1 }),
    downloadModels: async () => {},
    deleteModels: async () => {},
    prepare: async () => ({ loadMs: {} }),
    start: async () => {
      calls.push("start");
    },
    stop: instantStop
      ? async () => {}
      : () => {
          calls.push("stop");
          return new Promise<void>((resolve) => {
            finishStop = () => {
              calls.push("stopped");
              resolve();
            };
          });
        },
    setMuted: () => {},
    setSpeaker: (on) => {
      calls.push(`setSpeaker ${on}`);
    },
    playChime: async () => {},
    setVocabulary: async (words) => {
      calls.push(`setVocabulary ${words.map((term) => term.text).join(", ")}`);
    },
    transcribe: async () => ({ text: "" }),
    turnScore: async () => ({ probability: 1 }),
    speak: async () => {},
    duck: () => {},
    stopSpeech: () => {
      calls.push("stopSpeech");
    },
    addListener: (name, listener) => {
      const named = listeners.get(name) ?? new Set();
      named.add(listener as (event: unknown) => void);
      listeners.set(name, named);
      return { remove: () => named.delete(listener as (event: unknown) => void) };
    },
  };
  const emit = (name: string, event: unknown) => {
    for (const listener of listeners.get(name) ?? []) listener(event);
  };
  return { engine, calls, emit, finishStop: () => finishStop() };
}

function engineConfig(logStages: boolean): VoiceEngineConfig {
  return { ...voiceEngineConfig("af_heart", DEFAULT_VOICE_TUNING), logStages };
}

function inputs(
  config: VoiceEngineConfig,
  send: (text: string) => Promise<unknown>,
  speaker = false,
) {
  return {
    engineConfig: config,
    config: voiceSpeechConfig(DEFAULT_VOICE_TUNING),
    speaker,
    send,
    askGate: () => Promise.reject(new Error("no gate")),
    news: async () => {},
    stopRun: async () => {},
    holdSends: async () => {},
  };
}

function open(
  engine: VoiceEngine,
  now: () => number = () => 0,
  log: ((line: string) => void) | null = null,
  send: (text: string) => Promise<unknown> = async () => {},
  overrides: Partial<Parameters<typeof createVoiceSpeechDriver>[0]> = {},
) {
  return createVoiceSpeechDriver({
    engine,
    inputs: inputs(engineConfig(log !== null), send),
    previous: null,
    vocabulary: [{ text: "T3" }, { text: "laptop13" }],
    now,
    newMessageId: () => "m1",
    log: log ?? (() => {}),
    chime: async () => {},
    onReady: () => {},
    onHangUp: () => {},
    onChange: () => {},
    ...overrides,
  });
}

const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

it("hanging up mid-speech stops the voice, and the next call starts only after the stop finishes", async () => {
  const fake = fakeEngine();
  open(fake.engine).dispose();
  expect(fake.calls).toEqual(["stopSpeech", "stop"]);

  open(fake.engine);
  await settle();
  expect(fake.calls).not.toContain("start");

  fake.finishStop();
  await settle();
  fake.finishStop();
  await settle();
  expect(fake.calls.slice(-4)).toEqual([
    "stopped",
    "start",
    "setSpeaker false",
    "setVocabulary T3, laptop13",
  ]);
});

it("sends the speaker choice to the engine when it changes, and only then", async () => {
  const fake = fakeEngine({ instantStop: true });
  const driver = open(fake.engine);
  await settle();
  fake.calls.splice(0);
  const config = engineConfig(false);

  driver.update(inputs(config, async () => {}, true));
  driver.update(inputs(config, async () => {}, true));
  driver.update(inputs(config, async () => {}, false));

  expect(fake.calls).toEqual(["setSpeaker true", "setSpeaker false"]);
  driver.dispose();
});

it("feeds new detector holds from the sliders to the live engine without restarting it", async () => {
  const fake = fakeEngine({ instantStop: true });
  const configured: VoiceEngineConfig["vad"][] = [];
  const engine: VoiceEngine = {
    ...fake.engine,
    configure: async (config) => {
      configured.push(config.vad);
    },
  };
  const driver = open(engine);
  await settle();
  const tuning = { ...DEFAULT_VOICE_TUNING, minSpeechMs: 900, minSilenceMs: 1_200 };
  driver.update(inputs(voiceEngineConfig("af_heart", tuning), async () => {}));
  await settle();

  expect(configured.at(-1)).toMatchObject({ minSpeechMs: 900, minSilenceMs: 1_200 });
  expect(fake.calls.filter((call) => call === "start")).toHaveLength(1);
  driver.dispose();
});

it("ducks the voice in steps rather than one jump, and restores it the same way", async () => {
  const fake = fakeEngine({ instantStop: true });
  vi.useFakeTimers();
  const levels: number[] = [];
  const engine: VoiceEngine = {
    ...fake.engine,
    duck: (level) => {
      levels.push(level);
    },
  };
  let clock = 0;
  const driver = open(engine, () => clock);
  await settle();
  driver.dispatch({
    type: "thread",
    replies: [{ id: "r1", text: "A long answer that keeps going.", streaming: false, runId: null }],
    userMessageIds: new Set(),
    runs: [],
    atMs: 0,
  });

  fake.emit("vad", { speaking: true, probability: 1, level: 0.5, atMs: 0 });
  vi.advanceTimersByTime(200);
  const ducked = levels.splice(0);
  expect(ducked.length).toBeGreaterThan(2);
  expect(ducked.at(-1)).toBe(0.25);
  expect(ducked).toEqual([...ducked].sort((left, right) => right - left));

  clock = 200;
  fake.emit("vad", { speaking: false, probability: 0, level: 0, atMs: clock });
  await settle();
  vi.advanceTimersByTime(200);
  expect(levels.length).toBeGreaterThan(2);
  expect(levels.at(-1)).toBe(1);
  expect(levels).toEqual([...levels].sort((left, right) => left - right));

  driver.dispose();
  vi.useRealTimers();
});

it("stops the agent for words Parakeet hears over it, and plays on when the check fails", async () => {
  const run = async (transcribe: VoiceEngine["transcribe"]) => {
    const fake = fakeEngine({ instantStop: true });
    const engine: VoiceEngine = {
      ...fake.engine,
      transcribe,
    };
    const driver = open(engine);
    await settle();
    driver.dispatch({
      type: "thread",
      replies: [
        { id: "r1", text: "A long answer that keeps going.", streaming: false, runId: null },
      ],
      userMessageIds: new Set(),
      runs: [],
      atMs: 0,
    });
    fake.emit("vad", { speaking: true, atMs: 5_000 });
    fake.emit("vad", { speaking: false, atMs: 5_100 });
    await settle();
    driver.dispose();
    return fake.calls.filter((call) => call === "stopSpeech").length;
  };

  expect(await run(async () => ({ text: "Thanks." }))).toBe(2);
  expect(
    await run(async () => {
      throw Object.assign(new Error("busy"), { code: "busy" });
    }),
  ).toBe(1);
});

it("tells the gate how loud his words over the agent were, and how loud his own turns usually peak", async () => {
  const fake = fakeEngine({ instantStop: true });
  const engine: VoiceEngine = {
    ...fake.engine,
    transcribe: async () => ({ text: "Okay." }),
  };
  const asked: Array<unknown> = [];
  const driver = open(
    engine,
    () => 0,
    null,
    async () => {},
    {
      inputs: {
        ...inputs(engineConfig(false), async () => {}),
        askGate: (question) => {
          asked.push(question);
          return new Promise(() => {});
        },
      },
    },
  );
  await settle();
  driver.dispatch({ type: "gate", ready: true });
  for (const peak of [0.3, 0.5, 0.2]) {
    fake.emit("vad", { speaking: true, atMs: 1_000 });
    fake.emit("micLevel", { level: peak / 2, atMs: 1_000 });
    fake.emit("micLevel", { level: peak, atMs: 1_000 });
    fake.emit("vad", { speaking: false, atMs: 1_100 });
  }
  await settle();
  driver.dispatch({
    type: "thread",
    replies: [{ id: "r1", text: "A long answer that keeps going.", streaming: false, runId: null }],
    userMessageIds: new Set(["m1"]),
    runs: [],
    atMs: 0,
  });
  fake.emit("vad", { speaking: true, atMs: 5_000 });
  fake.emit("micLevel", { level: 0.002, atMs: 5_000 });
  fake.emit("micLevel", { level: 0.024, atMs: 5_000 });
  fake.emit("vad", { speaking: false, atMs: 5_100 });
  await settle();

  expect(asked).toMatchObject([
    { heard: "Okay.", micLevel: { median: 0.024, peak: 0.024 }, speakingPeak: 0.3 },
  ]);
  driver.dispose();
});

it("in development, leaves voices at room level out of how loud his turns usually peak", async () => {
  const fake = fakeEngine({ instantStop: true });
  const engine: VoiceEngine = {
    ...fake.engine,
    transcribe: async () => ({ text: "Okay." }),
  };
  const asked: Array<unknown> = [];
  const driver = open(
    engine,
    () => 0,
    null,
    async () => {},
    {
      inputs: {
        ...inputs(engineConfig(true), async () => {}),
        askGate: (question) => {
          asked.push(question);
          return new Promise(() => {});
        },
      },
    },
  );
  await settle();
  driver.dispatch({ type: "gate", ready: true });
  for (let index = 0; index < 70; index++) fake.emit("micLevel", { level: 0.002, atMs: 0 });
  for (const peak of [0.004, 0.004, 0.004, 0.3]) {
    fake.emit("vad", { speaking: true, atMs: 1_000 });
    fake.emit("micLevel", { level: peak, atMs: 1_000 });
    fake.emit("vad", { speaking: false, atMs: 1_100 });
  }
  await settle();
  driver.dispatch({
    type: "thread",
    replies: [{ id: "r1", text: "A long answer that keeps going.", streaming: false, runId: null }],
    userMessageIds: new Set(["m1"]),
    runs: [],
    atMs: 0,
  });
  fake.emit("vad", { speaking: true, atMs: 5_000 });
  fake.emit("micLevel", { level: 0.024, atMs: 5_000 });
  fake.emit("vad", { speaking: false, atMs: 5_100 });
  await settle();

  expect(asked).toMatchObject([{ heard: "Okay.", speakingPeak: 0.3 }]);
  driver.dispose();
});

it("hands Smart Turn and Parakeet the engine's own times for his speech, and sends what Parakeet heard", async () => {
  const fake = fakeEngine({ instantStop: true });
  const asked: string[] = [];
  const sent: string[] = [];
  const engine: VoiceEngine = {
    ...fake.engine,
    turnScore: async (fromMs, toMs) => {
      asked.push(`turnScore ${fromMs}-${toMs}`);
      return { probability: 0.9 };
    },
    transcribe: async (fromMs, toMs) => {
      asked.push(`transcribe ${fromMs}-${toMs}`);
      return { text: "Merge it." };
    },
  };
  const driver = open(
    engine,
    () => 1_800_000_000_000,
    null,
    async (text) => {
      sent.push(text);
    },
  );
  await settle();

  fake.emit("vad", { speaking: true, probability: 0.9, level: 0.4, atMs: 5_000 });
  fake.emit("vad", { speaking: false, probability: 0.1, level: 0, atMs: 6_200 });
  await settle();
  expect(asked).toEqual(["turnScore 5000-6200", "transcribe 4600-6200"]);
  expect(sent).toEqual(["Merge it."]);

  driver.dispose();
});

it("a sentence the engine couldn't voice reaches the call as a failed reply", async () => {
  const fake = fakeEngine({ instantStop: true });
  const states: Array<ReadonlyMap<string, unknown>> = [];
  const engine: VoiceEngine = {
    ...fake.engine,
    speak: async () => {
      throw Object.assign(new Error("noise stage failed"), { code: "synth_failed" });
    },
  };
  const driver = open(
    engine,
    () => 0,
    null,
    async () => {},
    {
      onChange: (state) => states.push(state.shown),
    },
  );
  await settle();
  driver.dispatch({
    type: "thread",
    replies: [{ id: "r1", text: "Hello there.", streaming: false, runId: null }],
    userMessageIds: new Set(),
    runs: [],
    atMs: 0,
  });
  await settle();

  expect(states.at(-1)?.get("r1")).toEqual({ kind: "cut", heard: 0 });
  driver.dispose();
});

it("in development, judges each voice against the room heard while he has no turn open, and drops one at room level", async () => {
  const fake = fakeEngine({ instantStop: true });
  const logs: string[] = [];
  const scored: number[] = [];
  const sent: string[] = [];
  const engine: VoiceEngine = {
    ...fake.engine,
    turnScore: async (fromMs) => {
      scored.push(fromMs);
      return { probability: 1 };
    },
    transcribe: async () => ({ text: "Go on." }),
  };
  const driver = open(
    engine,
    () => 0,
    (line) => logs.push(line),
    async (text) => {
      sent.push(text);
    },
  );
  await settle();
  const segment = (atMs: number, levels: ReadonlyArray<number>) => {
    fake.emit("vad", { speaking: true, atMs });
    for (const level of levels) fake.emit("micLevel", { level, atMs });
    fake.emit("vad", { speaking: false, atMs: atMs + 500 });
  };
  const room = (windows: number, level: number) => {
    for (let index = 0; index < windows; index++) {
      fake.emit("micLevel", { level, atMs: 0 });
    }
  };

  fake.emit("route", { output: "Speaker" });
  room(70, 0.002);
  segment(1_000, [0.001, 0.004]);
  await settle();
  expect(scored).toEqual([]);

  segment(2_000, [0.3]);
  room(400, 0.05);
  segment(4_000, [0.2]);
  await settle();
  expect(scored).toEqual([2_000, 2_000]);
  expect(sent).toEqual(["Go on."]);

  fake.emit("route", { output: "Receiver" });
  segment(6_000, [0.004]);

  expect(logs.filter((line) => line.includes("near-silence"))).toEqual([
    "+0.000s [voice] near-silence: peak 0.0040, floor 0.0020, ratio 2.0, starts a turn, dropped",
    "+0.000s [voice] near-silence: peak 0.3000, floor 0.0020, ratio 150.0, starts a turn, kept",
    "+0.000s [voice] near-silence: peak 0.2000, floor 0.0020, ratio 100.0, kept",
    "+0.000s [voice] near-silence: peak 0.0040, floor warming up (0.0 s of 2 s), over the agent, kept",
  ]);
  expect(logs).toContain("+0.000s [voice] noise floor 0.0020");
  driver.dispose();
});

function listening(fake: ReturnType<typeof fakeEngine>) {
  const engine: VoiceEngine = {
    ...fake.engine,
    stop: async () => {
      fake.calls.push("stop");
    },
    speak: async ({ id }) => {
      fake.calls.push(`speak ${id}`);
    },
  };
  const chime = async (sound: VoiceChime) => {
    fake.calls.push(`chime ${sound}`);
  };
  return { engine, chime };
}

it("plays the start chime through the started engine, before the call goes live", async () => {
  const fake = fakeEngine();
  const { engine, chime } = listening(fake);
  const driver = open(
    engine,
    () => 0,
    null,
    async () => {},
    { chime, onReady: () => fake.calls.push("ready") },
  );
  await settle();

  expect(fake.calls.slice(0, 6)).toEqual([
    "stop",
    "start",
    "setSpeaker false",
    "chime start",
    "setVocabulary T3, laptop13",
    "ready",
  ]);
  driver.dispose();
  await settle();
});

it("hanging up a live call plays the end chime once, before the engine stops", async () => {
  const fake = fakeEngine();
  const { engine, chime } = listening(fake);
  const driver = open(
    engine,
    () => 0,
    null,
    async () => {},
    { chime },
  );
  await settle();
  fake.calls.splice(0);

  driver.dispose();
  await settle();
  expect(fake.calls).toEqual(["stopSpeech", "chime end", "stop"]);
});

it("ending the call with [end call] plays the end chime once, after the goodbye has played", async () => {
  const fake = fakeEngine();
  const { engine, chime } = listening(fake);
  let driver: ReturnType<typeof open> | null = null;
  driver = open(
    engine,
    () => 0,
    null,
    async () => {},
    {
      chime,
      onHangUp: () => driver?.dispose(),
    },
  );
  await settle();
  fake.calls.splice(0);

  driver.dispatch({
    type: "thread",
    replies: [{ id: "r1", text: "Bye for now. [end call]", streaming: false, runId: null }],
    userMessageIds: new Set(),
    runs: [],
    atMs: 0,
  });
  await settle();
  fake.emit("playback", { id: "r1:0", state: "started" });
  fake.emit("playback", { id: "r1:0", state: "finished" });
  await settle();

  expect(fake.calls).toEqual(["speak r1:0", "stopSpeech", "chime end", "stop"]);
});

it("hanging up before the call is live plays no end chime", async () => {
  const fake = fakeEngine();
  const { engine, chime } = listening(fake);
  open(
    engine,
    () => 0,
    null,
    async () => {},
    { chime },
  ).dispose();
  await settle();

  expect(fake.calls).not.toContain("chime end");
  expect(fake.calls).not.toContain("start");
});

it("a failed end chime doesn't hold up hanging up or the next call", async () => {
  const fake = fakeEngine();
  const { engine } = listening(fake);
  const failing = () => Promise.reject(new Error("no audio"));
  const hungUp = open(
    engine,
    () => 0,
    null,
    async () => {},
    { chime: failing },
  );
  await settle();
  hungUp.dispose();
  fake.calls.splice(0);

  const next = open(
    engine,
    () => 0,
    null,
    async () => {},
    { chime: failing },
  );
  await settle();
  expect(fake.calls).toContain("start");
  next.dispose();
  await settle();
});

it("queues Home's news through its own input, not as Amar's line", async () => {
  const fake = fakeEngine();
  const said: string[] = [];
  const news: string[] = [];
  const driver = open(
    fake.engine,
    () => 0,
    null,
    async (text) => said.push(text),
    {
      inputs: {
        ...inputs(engineConfig(false), async (text) => said.push(text)),
        news: async (text) => news.push(text),
      },
    },
  );
  driver.dispatch({ type: "news", text: "[Home update] Home replied: PR 43 merged." });
  await settle();
  expect(news).toEqual(["[Home update] Home replied: PR 43 merged."]);
  expect(said).toEqual([]);
  driver.dispose();
});
