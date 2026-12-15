import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { VoiceEngine, VoiceEngineEvents } from "../../../modules/t3-voice-mode";
import { createVoiceSpeechDriver, type VoiceSpeechPorts } from "./voiceSpeechDriver";
import type { VoiceSpeechState } from "./voiceSpeechTypes";

vi.mock("react-native", () => ({ Platform: { OS: "ios", Version: "26.0" } }));
vi.mock("../../../modules/t3-voice-mode", () => ({ voiceEngine: null }));
vi.mock("./voiceDiagnostics", () => ({ voiceLog: () => {} }));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

type Listeners = { [K in keyof VoiceEngineEvents]?: (event: VoiceEngineEvents[K]) => void };

function open(
  ports: Partial<VoiceSpeechPorts> = {},
  overrides: Partial<VoiceEngine> = {},
  agentCall: { readonly opener: string } | null = null,
) {
  const calls: string[] = [];
  const listeners: Listeners = {};
  const did =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args].join(" "));
    };
  const engine: VoiceEngine = {
    configure: async () => {},
    modelStatus: async () => ({ state: "ready", bytesOnDisk: 1 }),
    downloadModels: did("download"),
    deleteModels: async () => {},
    prepare: async () => {},
    start: did("start"),
    stop: did("stop"),
    setMuted: () => {},
    setSpeaker: did("speaker"),
    playChime: async () => {},
    setVocabulary: async () => {},
    transcribe: async () => ({ text: "Wait, stop." }),
    turnScore: async () => ({ probability: 1 }),
    speak: async ({ id, text }) => {
      calls.push(`speak ${text}`);
      listeners.playback?.({ id, state: "started" });
    },
    duck: (level) => calls.push(`duck ${level.toFixed(2)}`),
    stopSpeech: did("stopSpeech"),
    startRecording: async () => 0,
    addListener: (event, listener) => {
      Object.assign(listeners, { [event]: listener });
      return { remove: () => delete listeners[event] };
    },
    ...overrides,
  };
  let clockMs = 1_000;
  let state: VoiceSpeechState | undefined;
  const driver = createVoiceSpeechDriver({
    engine,
    audio: { voiceId: "af_heart", speaker: false },
    heard: [],
    agentCall,
    vocabulary: [],
    ports: {
      send: did("send"),
      news: did("news"),
      askGate: async () => ({ verdict: "go" }),
      holdSends: async () => {},
      stopRun: did("stopRun"),
      chime: async (sound) => void calls.push(`chime ${sound}`),
      record: did("record"),
      newMessageId: () => "m1",
      log: () => {},
      onReady: () => calls.push("ready"),
      onSpeaker: (on) => calls.push(`onSpeaker ${on}`),
      onHangUp: () => calls.push("hangUp"),
      onChange: (next) => (state = next),
      ...ports,
    },
  });
  return {
    driver,
    calls,
    state: () => state!,
    hear<K extends keyof VoiceEngineEvents>(event: K, body: VoiceEngineEvents[K]) {
      listeners[event]?.(body);
    },
    async voice(peak: number, ms = 500) {
      this.hear("vad", { speaking: true, atMs: clockMs });
      this.hear("micLevel", { level: peak, atMs: clockMs });
      await vi.advanceTimersByTimeAsync(ms);
      clockMs += ms;
      this.hear("vad", { speaking: false, atMs: clockMs });
      await vi.advanceTimersByTimeAsync(0);
    },
    agentSays(text: string) {
      const reply = { id: `r:${text}`, text, streaming: false, runId: null };
      driver.dispatch({
        type: "thread",
        replies: [reply],
        userMessageIds: new Set(["m1"]),
        runs: [],
      });
    },
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

it("records, starts and chimes before the call goes live, and chimes before it stops", async () => {
  const call = open();
  await settle();
  expect(call.calls).toEqual(["stop", "record", "start", "speaker false", "chime start", "ready"]);
  call.calls.length = 0;
  await call.driver.dispose();
  expect(call.calls).toEqual(["stopSpeech 0", "chime end", "stop"]);
});

it("leaves the audio session to CallKit on an agent's call, and stops without a chime", async () => {
  const configure = vi.fn<VoiceEngine["configure"]>(async () => {});
  const call = open({}, { configure }, { opener: "Can I deploy?" });
  await settle();
  call.driver.setAudio({ voiceId: "am_puck", speaker: false });
  expect(configure.mock.calls.map(([config]) => config.callKitOwnsAudioSession)).toEqual([
    true,
    true,
  ]);
  expect(call.calls).toContain("speak Can I deploy?");
  call.calls.length = 0;
  await call.driver.dispose();
  expect(call.calls).toEqual(["stopSpeech 0", "stop"]);
});

it("lets iOS pick an agent call's output, and follows it unless Amar taps the app's speaker", async () => {
  const call = open({}, {}, { opener: "Can I deploy?" });
  const speaker = () => call.calls.splice(0).filter((line) => /speaker|^start$/i.test(line));
  call.driver.setAudio({ voiceId: "af_heart", speaker: true });
  await settle();
  expect(speaker()).toEqual(["speaker true", "speaker true", "start"]);

  for (const output of ["Speaker", "BluetoothHFP", "Receiver", "Speaker"]) {
    call.hear("route", { output });
  }
  expect(speaker()).toEqual(["onSpeaker false", "onSpeaker true"]);
  call.driver.setAudio({ voiceId: "af_heart", speaker: false });
  expect(speaker()).toEqual(["speaker false"]);

  const own = open();
  await settle();
  own.hear("route", { output: "Speaker" });
  expect(own.calls.filter((line) => line.startsWith("onSpeaker"))).toEqual([]);
});

it("starts over once CallKit gives the audio back, after the start it broke has settled", async () => {
  const starts: Array<PromiseWithResolvers<void>> = [];
  const start = () => {
    starts.push(Promise.withResolvers<void>());
    return starts.at(-1)!.promise;
  };
  const call = open({}, { start }, { opener: "Can I deploy?" });
  await settle();
  call.driver.dispatch({ type: "callAudio", active: false });
  call.driver.dispatch({ type: "callAudio", active: true });
  await settle();
  expect(starts).toHaveLength(1);

  starts[0]!.reject(new Error("the session is inactive"));
  await settle();
  expect(call.state().engine.kind).toBe("starting");
  starts[1]!.resolve();
  await settle();
  expect(call.calls.filter((line) => line === "ready" || line.startsWith("speak "))).toEqual([
    "ready",
    "speak Can I deploy?",
  ]);

  call.calls.length = 0;
  call.driver.dispatch({ type: "callAudio", active: false });
  await settle();
  expect(call.calls).toEqual(["stopSpeech 0", "stop"]);
});

it("starts the next call only once the last one's engine has stopped", async () => {
  let stopped = () => {};
  const first = open({}, { stop: () => new Promise<void>((resolve) => (stopped = resolve)) });
  void first.driver.dispose();
  const next = open();
  await settle();
  expect(next.calls).toEqual([]);
  stopped();
  await settle();
  expect(next.calls).toContain("start");
});

it("sends what Parakeet heard of his turn", async () => {
  const call = open();
  await settle();
  await call.voice(0.3);
  expect(call.calls).toContain("send Wait, stop. m1");
});

it("ducks in steps, tells the gate how loud he was, and lets the agent go on when no answer comes", async () => {
  const askGate = vi.fn<VoiceSpeechPorts["askGate"]>(() => new Promise(() => {}));
  const call = open({ askGate });
  call.driver.dispatch({ type: "gate", ready: true });
  await settle();
  await call.voice(0.2);
  call.agentSays("Home is working through the queue.");
  call.hear("micLevel", { atMs: 1_500, level: 0.1 });
  await call.voice(0.00002);
  expect(call.calls.filter((line) => line.startsWith("duck"))).toEqual([
    "duck 0.81",
    "duck 0.63",
    "duck 0.44",
    "duck 0.25",
  ]);
  expect(askGate).toHaveBeenCalledWith({
    heard: "Wait, stop.",
    agentSaid: "Home is working through the queue.",
    endsCall: false,
    loudness: 0.5,
  });

  await vi.advanceTimersByTimeAsync(3_200);
  expect(call.calls.at(-1)).toBe("duck 1.00");
  expect(call.calls).not.toContain("stopSpeech 80");
});

it("leaves a loud room's noise out of how loud he usually is, and logs each measurement", async () => {
  const askGate = vi.fn<VoiceSpeechPorts["askGate"]>(() => new Promise(() => {}));
  const lines: string[] = [];
  const call = open({ askGate, log: (line) => lines.push(line) });
  await settle();
  call.hear("route", { output: "Speaker" });
  for (let window = 0; window < 100; window++) call.hear("micLevel", { level: 0.01, atMs: 0 });
  for (const peak of [0.02, 0.02, 0.02, 0.02, 0.3]) await call.voice(peak);
  call.driver.dispatch({ type: "gate", ready: true });
  call.agentSays("Home is working through the queue.");
  await call.voice(0.024);

  expect(askGate.mock.lastCall?.[0].loudness).toBeCloseTo(0.08);
  expect(lines).toContain("route Speaker");
  expect(lines.some((line) => /^gate ask .*"loudness":0\.08/.test(line))).toBe(true);
  expect(lines.some((line) => /"peak":0\.3,.*"floor":0\.01/.test(line))).toBe(true);
});

it("ignores a voice no louder than the room", async () => {
  const call = open();
  await settle();
  for (let window = 0; window < 100; window++) call.hear("micLevel", { level: 0.002, atMs: 0 });
  await call.voice(0.003);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(call.calls.filter((line) => line.startsWith("send"))).toEqual([]);
});

it("keeps the opener audible through repeated sounds while the gate is pending", async () => {
  const askGate = vi.fn<VoiceSpeechPorts["askGate"]>(() => new Promise(() => {}));
  const duck = vi.fn<VoiceEngine["duck"]>();
  let text = "";
  const call = open(
    { askGate },
    { duck, transcribe: async () => ({ text }) },
    { opener: "Hi Amar." },
  );
  call.driver.dispatch({ type: "gate", ready: true });
  await settle();

  call.hear("micLevel", { atMs: 2_500, level: 0.0041 });
  await vi.advanceTimersByTimeAsync(750);
  call.hear("vad", { speaking: true, atMs: 2_760 });
  call.hear("micLevel", { atMs: 2_880, level: 0.00002 });
  await vi.advanceTimersByTimeAsync(300);
  text = "Thank you.";
  call.hear("vad", { speaking: false, atMs: 3_060 });
  await vi.advanceTimersByTimeAsync(100);
  expect(askGate).toHaveBeenCalledWith(expect.objectContaining({ heard: text }));
  expect(duck).toHaveBeenLastCalledWith(1);

  text = "";
  call.hear("vad", { speaking: true, atMs: 3_768 });
  await vi.advanceTimersByTimeAsync(400);
  text = "Thank you.";
  await vi.advanceTimersByTimeAsync(300);
  expect(duck).toHaveBeenLastCalledWith(0.8);
  expect(Math.min(...duck.mock.calls.map(([level]) => level))).toBe(0.8);
  call.hear("vad", { speaking: false, atMs: 4_468 });
  await vi.advanceTimersByTimeAsync(100);
  expect(duck).toHaveBeenLastCalledWith(1);
  expect(call.calls).not.toContain("stopSpeech 80");
});

it("ducks immediately for a soft No just before the opener finishes and sends it", async () => {
  const call = open({}, { transcribe: async () => ({ text: "No" }) }, { opener: "Can I deploy?" });
  await settle();
  call.hear("micLevel", { atMs: 800, level: 0.003 });
  call.hear("vad", { speaking: true, atMs: 1_000 });
  expect(call.calls.at(-1)).toMatch(/^duck 0\./);
  await vi.advanceTimersByTimeAsync(32);
  call.hear("playback", { id: "opener:0", state: "finished" });
  call.hear("micLevel", { atMs: 1_128, level: 0.00002 });
  call.hear("vad", { speaking: false, atMs: 1_250 });
  await settle();
  expect(call.calls).toContain("send No m1");
});

it("still honors a stop after restoring the opener for a quiet Yep", async () => {
  const gate = Promise.withResolvers<{ verdict: "stop" }>();
  const askGate = vi.fn(() => gate.promise);
  const call = open({ askGate }, { transcribe: async () => ({ text: "Yep" }) }, { opener: "Go?" });
  call.driver.dispatch({ type: "gate", ready: true });
  await settle();
  await call.voice(0.0005, 200);
  await vi.advanceTimersByTimeAsync(100);
  expect(askGate).toHaveBeenCalledOnce();
  expect(call.calls.at(-1)).toBe("duck 1.00");
  gate.resolve({ verdict: "stop" });
  await settle();
  expect(call.calls).toContain("stopSpeech 80");
  expect(call.calls).toContain("send Yep m1");
});

it("measures the onset before VAD, excluding the previous segment and audio past the end", async () => {
  const log = vi.fn<VoiceSpeechPorts["log"]>();
  const call = open({ log }, { transcribe: async () => ({ text: "Hello?" }) });
  await settle();
  for (let atMs = 0; atMs < 3_200; atMs += 32) call.hear("micLevel", { atMs, level: 0.002 });
  call.hear("micLevel", { atMs: 3_500, level: 0.5 });
  call.hear("micLevel", { atMs: 3_740, level: 0.195 });
  call.hear("micLevel", { atMs: 4_096, level: 0.002 });
  call.hear("vad", { speaking: true, atMs: 4_000 });
  call.hear("micLevel", { atMs: 4_128, level: 0.002 });
  call.hear("vad", { speaking: false, atMs: 4_300 });
  await settle();
  expect(call.calls).toContain("send Hello? m1");
  expect(log).toHaveBeenCalledWith(expect.stringContaining('"peak":0.195'));
  call.hear("micLevel", { atMs: 4_750, level: 0.4 });
  call.hear("vad", { speaking: true, atMs: 4_600 });
  call.hear("micLevel", { atMs: 4_820, level: 0.7 });
  call.hear("vad", { speaking: false, atMs: 4_800 });
  expect(log).toHaveBeenCalledWith(expect.stringContaining('"peak":0.4'));
  call.hear("vad", { speaking: true, atMs: 4_960 });
  call.hear("vad", { speaking: false, atMs: 5_100 });
  expect(log).toHaveBeenCalledWith(expect.stringContaining('"peak":0.7,'));
  call.hear("vad", { speaking: true, atMs: 5_200 });
  call.hear("micLevel", { atMs: 5_300, level: 0.002 });
  call.hear("vad", { speaking: false, atMs: 5_500 });
  expect(log).toHaveBeenCalledWith(expect.stringContaining('"peak":0.002,'));
});

it("leaves old mic levels behind on mute and route changes", async () => {
  const log = vi.fn<VoiceSpeechPorts["log"]>();
  const call = open({ log });
  await settle();
  call.hear("micLevel", { atMs: 700, level: 0.6 });
  call.driver.dispatch({ type: "muted", muted: true });
  call.driver.dispatch({ type: "muted", muted: false });
  await call.voice(0.1);
  expect(log).toHaveBeenCalledWith(expect.stringContaining('"peak":0.1,'));
  call.hear("micLevel", { atMs: 1_500, level: 0.5 });
  call.hear("route", { output: "Speaker" });
  await call.voice(0.2);
  expect(log).toHaveBeenCalledWith(expect.stringContaining('"peak":0.2,'));
});

it("does not learn the start of a word as room noise", async () => {
  const call = open();
  await settle();
  for (let atMs = 0; atMs < 1_920; atMs += 32) call.hear("micLevel", { atMs, level: 0.002 });
  for (let atMs = 2_000; atMs < 2_400; atMs += 32) call.hear("micLevel", { atMs, level: 0.004 });
  call.hear("vad", { speaking: true, atMs: 2_300 });
  call.hear("micLevel", { atMs: 2_432, level: 0.002 });
  call.hear("vad", { speaking: false, atMs: 2_500 });
  await settle();
  expect(call.calls).toContain("send Wait, stop. m1");
});

it("shows a reply the engine couldn't voice as cut", async () => {
  const call = open({}, { speak: () => Promise.reject(new Error("synth_failed")) });
  await settle();
  call.agentSays("Sure, I am on it.");
  await settle();
  expect([...call.state().playback.values()]).toEqual([{ kind: "cut", heard: 0, reported: false }]);
});

it("asks a refused stop again every 0.5 s until the server takes it", async () => {
  const stopRun = vi
    .fn<VoiceSpeechPorts["stopRun"]>()
    .mockRejectedValueOnce(new Error("not running yet"))
    .mockResolvedValue(undefined);
  const call = open({ stopRun });
  await settle();
  await call.voice(0.3);
  const run = { id: "run-1", userMessageId: "m1", status: "running", tools: [], held: [] } as const;
  call.driver.dispatch({
    type: "thread",
    replies: [],
    userMessageIds: new Set(["m1"]),
    runs: [run],
  });
  await call.voice(0.3);
  expect(stopRun).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(stopRun).toHaveBeenCalledTimes(2);
});

function chimeOnHold(held: string) {
  const done: Array<() => void> = [];
  const chime = vi.fn<VoiceSpeechPorts["chime"]>((sound) =>
    sound === held ? new Promise((resolve) => done.push(resolve)) : Promise.resolve(),
  );
  return { chime, end: () => done.splice(0).forEach((resolve) => resolve()) };
}

it("never sends a voice heard only inside a chime, and sends speech that runs on past it", async () => {
  const waiting = chimeOnHold("waiting");
  const call = open({ chime: waiting.chime });
  await settle();
  const ask = 't3_voice_relay with {"message":"Amar (voice): Review this call."}';
  const run = {
    id: "run-0",
    userMessageId: "m0",
    status: "completed",
    tools: [ask],
    held: [],
  } as const;
  call.driver.dispatch({ type: "thread", replies: [], userMessageIds: new Set(), runs: [run] });
  call.driver.dispatch({ type: "home", working: true });
  await vi.advanceTimersByTimeAsync(1_600);
  expect(waiting.chime).toHaveBeenLastCalledWith("waiting", expect.any(Function));

  await vi.advanceTimersByTimeAsync(150);
  await call.voice(0.3, 300);
  waiting.end();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(call.calls.filter((line) => line.startsWith("send"))).toEqual([]);

  await vi.advanceTimersByTimeAsync(3_000);
  expect(waiting.chime).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(700);
  expect(waiting.chime).toHaveBeenCalledTimes(3);
  call.hear("vad", { speaking: true, atMs: 50_000 });
  await vi.advanceTimersByTimeAsync(300);
  waiting.end();
  await vi.advanceTimersByTimeAsync(1_500);
  call.hear("vad", { speaking: false, atMs: 51_800 });
  await settle();
  expect(call.calls).toContain("send Wait, stop. m1");
});

it("holds the agent's words until the chime before them has played, but never past 2 s", async () => {
  const offline = chimeOnHold("offline");
  vi.setSystemTime(0);
  const call = open({ chime: offline.chime });
  await settle();
  call.driver.dispatch({ type: "connection", online: false, atMs: 0 });
  await vi.advanceTimersByTimeAsync(3_100);
  expect(offline.chime).toHaveBeenLastCalledWith("offline", expect.any(Function));
  await vi.advanceTimersByTimeAsync(1_800);
  expect(call.calls.filter((line) => line.startsWith("speak "))).toEqual([]);

  await vi.advanceTimersByTimeAsync(200);
  expect(call.calls).toContain("speak I've lost the connection to the server.");
});
