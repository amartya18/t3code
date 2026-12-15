import { describe, expect, it } from "vite-plus/test";

import { createNoiseFloor } from "./noiseFloor";
import { speechChunks } from "./speakable";
import { withoutVoiceNotes } from "./voiceNote";
import { needsTicks, openVoiceSpeech, stepVoiceSpeech } from "./voiceSpeech";
import type {
  AgentReply,
  TurnConfig,
  VoiceRun,
  VoiceSpeechEffect,
  VoiceSpeechEvent,
  VoiceSpeechState,
  VoiceSpeechStep,
} from "./voiceSpeechTypes";

type Input = VoiceSpeechEvent extends infer E
  ? E extends { atMs: number }
    ? Omit<E, "atMs">
    : E
  : never;

const ONE = "Sure, I am checking on that.";
const TWO = "Home is working through the queue.";
const THREE = "It has three threads running right now.";

const CONFIG: TurnConfig = {
  vad: { minSpeechMs: 250, minSilenceMs: 200 },
  unfinishedWaitMs: 3_000,
  sendScore: 0.85,
};
const { minSpeechMs, minSilenceMs } = CONFIG.vad;

const ENGINE_CLOCK_AHEAD_MS = 7_000_000;

const ROOM_LEVEL = 0.002;
const MURMUR_PEAK = 0.0015;
const SPEECH_PEAK = 0.3;

function call(
  options: {
    readonly models?: "ready" | "missing";
    readonly startError?: string;
    readonly config?: TurnConfig;
    readonly gate?: boolean;
    readonly opener?: string;
    readonly slowStart?: boolean;
  } = {},
) {
  let now = 1_000;
  const engineNow = () => now + ENGINE_CLOCK_AHEAD_MS;
  let state: VoiceSpeechState;
  let replies: AgentReply[] = [];
  let ids = 0;
  const thread = {
    delivering: true,
    landed: new Set<string>(),
    lines: [] as string[],
    held: [] as Array<{ messageId: string; text: string }>,
    ids: [] as string[],
    runs: [] as VoiceRun[],
  };
  const runStops: Array<{ runId: string; queued: boolean }> = [];
  const holds: boolean[] = [];
  const answers: Array<() => void> = [];
  const lateTranscripts: Array<() => void> = [];
  const lateScores: Array<() => void> = [];
  const lateStarts: Array<() => void> = [];
  let talking: { readonly fromMs: number; readonly text: string; readonly peak?: number } | null =
    null;
  const room = createNoiseFloor();
  for (let window = 0; window < 100; window++) room.hear(ROOM_LEVEL);
  const engine = {
    muted: false,
    volume: 1,
    downloading: false,
    readyCues: 0,
    hangUps: 0,
    stops: [] as number[],
    synthesizing: [] as Array<{ id: string; text: string }>,
    audio: [] as Array<{ fromMs: number; toMs: number; text: string }>,
    transcribed: [] as Array<readonly [number, number]>,
    probed: [] as Array<readonly [number, number]>,
    smartTurn: (_words: string, _silenceMs: number) => 0.9,
    slowSmartTurn: false,
    slowParakeet: false,
    wordMs: 0,
  };
  const gate = {
    asks: [] as Array<{ id: string; heard: string; agentSaid: string; endsCall: boolean }>,
    asked: [] as string[],
  };
  const sent: string[] = [];
  const news: string[] = [];
  const played: string[] = [];
  const chimes: string[] = [];

  const wordsBetween = (fromMs: number, toMs: number) =>
    engine.audio
      .filter((speech) => speech.fromMs >= fromMs && speech.fromMs < toMs)
      .map((speech) => speech.text)
      .join(" ");

  const run = (effect: VoiceSpeechEffect) => {
    switch (effect.type) {
      case "checkModels":
        answers.push(() => send({ type: "modelStatus", ready: options.models !== "missing" }));
        return;
      case "download":
        engine.downloading = true;
        return;
      case "start":
        (options.slowStart === true ? lateStarts : answers).push(() =>
          send(
            options.startError === undefined
              ? { type: "started" }
              : { type: "startFailed", code: options.startError },
          ),
        );
        return;
      case "stop":
        return;
      case "setMuted":
        engine.muted = effect.muted;
        return;
      case "scoreTurn": {
        const { fromMs, toMs } = effect;
        const lastWordMs = Math.max(
          ...engine.audio.filter((speech) => speech.fromMs < toMs).map((speech) => speech.toMs),
        );
        const probability = engine.smartTurn(wordsBetween(fromMs, toMs), toMs - lastWordMs);
        const answer = () => send({ type: "scored", toMs, probability });
        (engine.slowSmartTurn ? lateScores : answers).push(answer);
        return;
      }
      case "transcribe": {
        const { fromMs, toMs } = effect;
        engine.transcribed.push([fromMs, toMs]);
        const messageId = `m${++ids}`;
        const answer = () =>
          send({ type: "transcribed", fromMs, text: wordsBetween(fromMs, toMs), messageId });
        (engine.slowParakeet ? lateTranscripts : answers).push(answer);
        return;
      }
      case "probe": {
        const { fromMs, toMs, speechMs } = effect;
        engine.probed.push([fromMs, toMs]);
        const onNow = talking !== null && talking.fromMs >= fromMs && talking.fromMs < toMs;
        const sofar = (speech: { readonly fromMs: number; readonly text: string }) =>
          engine.wordMs === 0
            ? speech.text
            : speech.text
                .split(" ")
                .slice(0, Math.floor((toMs - speech.fromMs) / engine.wordMs))
                .join(" ");
        const text = [wordsBetween(fromMs, toMs), onNow ? sofar(talking!) : ""].join(" ");
        const answer = () => send({ type: "probed", speechMs, toMs, text });
        (engine.slowParakeet ? lateTranscripts : answers).push(answer);
        return;
      }
      case "askGate":
        gate.asks.push({
          id: effect.id,
          heard: effect.heard,
          agentSaid: effect.agentSaid,
          endsCall: effect.endsCall,
        });
        gate.asked.push(effect.heard);
        return;
      case "send":
        sent.push(effect.text);
        if (thread.delivering) land(effect.messageId, effect.text);
        else thread.held.push({ messageId: effect.messageId, text: effect.text });
        answers.push(() => send({ type: "sent", ok: true, messageId: effect.messageId }));
        return;
      case "news":
        news.push(effect.text);
        return;
      case "holdSends":
        holds.push(effect.held);
        return;
      case "stopRun": {
        runStops.push({ runId: effect.runId, queued: effect.queued });
        return;
      }
      case "speak":
        engine.synthesizing.push({ id: effect.id, text: effect.text });
        return;
      case "stopSpeech": {
        const doomed = engine.synthesizing;
        engine.synthesizing = [];
        engine.stops.push(effect.fadeMs);
        for (const item of doomed) {
          answers.push(() => send({ type: "playback", id: item.id, state: "stopped" }));
        }
        return;
      }
      case "duck":
        engine.volume = effect.level;
        return;
      case "chime":
        chimes.push(effect.sound);
        return;
      case "ready":
        engine.readyCues += 1;
        return;
      case "hangUp":
        engine.hangUps += 1;
        return;
    }
  };

  const apply = (step: VoiceSpeechStep) => {
    state = step.state;
    for (const effect of step.effects) run(effect);
  };

  const send = (input: Input) => {
    apply(
      stepVoiceSpeech(state, { ...input, atMs: now } as VoiceSpeechEvent, options.config ?? CONFIG),
    );
  };

  const settle = () => {
    while (answers.length > 0) answers.shift()!();
  };

  const wait = (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 100) {
      now += Math.min(100, ms - elapsed);
      if (needsTicks(state)) send({ type: "tick" });
      settle();
    }
  };

  const latestRun = () => {
    const messageId = thread.ids.at(-1);
    return messageId === undefined ? null : `run-${messageId}`;
  };

  const land = (messageId: string, text: string) => {
    thread.landed.add(messageId);
    thread.lines.push(text);
    thread.ids.push(messageId);
  };

  const threadChanged = () =>
    send({
      type: "thread",
      replies,
      userMessageIds: new Set(thread.landed),
      runs: thread.runs,
    });

  const startTalking = (text: string, peak?: number) => {
    const fromMs = engineNow();
    talking = { fromMs, text, peak };
    wait(minSpeechMs);
    send({ type: "vad", speaking: true, speechMs: fromMs });
    settle();
    return fromMs;
  };

  const stopTalking = () => {
    const speech = talking!;
    talking = null;
    const toMs = engineNow();
    engine.audio.push({ fromMs: speech.fromMs, toMs, text: speech.text });
    wait(minSilenceMs);
    if (speech.peak !== undefined) {
      const { fromMs, peak } = speech;
      send({ type: "segment", fromMs, peak, verdict: room.judge(peak), chimeEcho: false });
    }
    send({ type: "vad", speaking: false, speechMs: toMs });
    settle();
    return toMs;
  };

  apply(openVoiceSpeech(null, options.opener));
  settle();
  if (options.gate === true) send({ type: "gate", ready: true });

  return {
    engine,
    gate,
    verdict(verdict: "stop" | "go" | null) {
      const ask = gate.asks.shift()!;
      send({ type: "gated", id: ask.id, verdict });
      settle();
    },
    sent,
    news,
    said: () => sent.map(withoutVoiceNotes),
    played,
    chimes,
    state: () => state,
    send(input: Input) {
      send(input);
      settle();
    },
    wait,
    startTalking,
    stopTalking,
    room,
    talk(text: string, ms = 800, peak?: number) {
      const fromMs = startTalking(text, peak);
      wait(ms - minSpeechMs);
      return { fromMs, toMs: stopTalking() };
    },
    engineStarts() {
      for (const answer of lateStarts.splice(0)) answer();
      settle();
    },
    scoresArrive() {
      for (const answer of lateScores.splice(0)) answer();
      settle();
    },
    transcriptsArrive() {
      for (const answer of lateTranscripts.splice(0)) answer();
      settle();
    },
    reply(id: string, text: string, streaming = false, runId = latestRun()) {
      replies = [...replies.filter((reply) => reply.id !== id), { id, text, streaming, runId }];
      const userMessageId = thread.ids.at(-1);
      if (userMessageId !== undefined && !thread.runs.some((run) => run.id === runId)) {
        const run = { id: `run-${userMessageId}`, userMessageId, tools: [], held: [] };
        thread.runs = [...thread.runs, { ...run, status: streaming ? "running" : "completed" }];
      }
      threadChanged();
      settle();
    },
    holdDelivery() {
      thread.delivering = false;
    },
    runStops,
    holds,
    run(
      status: VoiceRun["status"],
      tools: ReadonlyArray<string> = [],
      userMessageId = thread.ids.at(-1)!,
      held: ReadonlyArray<string> = [],
    ) {
      const run = { id: `run-${userMessageId}`, userMessageId, status, tools, held };
      thread.runs = [...thread.runs.filter((known) => known.id !== run.id), run];
      threadChanged();
      settle();
    },
    type(text: string) {
      land(`typed-${thread.lines.length}`, text);
      threadChanged();
      settle();
    },
    deliver() {
      for (const line of thread.held.splice(0)) land(line.messageId, line.text);
      thread.delivering = true;
      threadChanged();
      settle();
    },
    startNext() {
      send({ type: "playback", id: engine.synthesizing[0]!.id, state: "started" });
      settle();
    },
    playNext() {
      const item = engine.synthesizing.shift();
      if (item === undefined) return;
      played.push(item.text);
      send({ type: "playback", id: item.id, state: "started" });
      send({ type: "playback", id: item.id, state: "finished" });
      settle();
    },
    playAll() {
      while (engine.synthesizing.length > 0) this.playNext();
    },
  };
}

describe("his turn", () => {
  it("sends as soon as Smart Turn calls it done", () => {
    const voice = call();
    expect(voice.state().engine.kind).toBe("listening");

    const speech = voice.talk("What is Home doing?");
    expect(voice.sent).toEqual(["What is Home doing?"]);
    expect(voice.engine.transcribed).toEqual([[speech.fromMs - 400, speech.toMs]]);
    expect(needsTicks(voice.state())).toBe(false);

    voice.wait(500);
    voice.reply("r1", "Home is idle.", true);
    voice.reply("r1", "Home is idle. No threads are running.");
    voice.playAll();
    expect(voice.played).toEqual(["Home is idle. No threads are running."]);
  });

  it("scores an unfinished pause again every 0.5 s and sends once a score reaches 0.85", () => {
    const voice = call();
    voice.engine.smartTurn = (_words, silenceMs) => (silenceMs >= 1_000 ? 0.9 : 0.3);
    voice.talk("Merge the fork branch");
    voice.wait(900);
    expect(voice.sent).toEqual([]);

    voice.wait(100);
    expect(voice.sent).toEqual(["Merge the fork branch"]);
  });

  it("sends when the wait and the detector's onset hold run out with no score reaching 0.85", () => {
    const voice = call();
    voice.engine.smartTurn = () => 0.2;
    voice.talk("So the deploy, and");
    voice.wait(3_200);
    expect(voice.sent).toEqual([]);

    voice.wait(100);
    expect(voice.sent).toEqual(["So the deploy, and"]);
    voice.reply("r1", "Which deploy?");
    voice.playAll();
  });

  it("ignores a score that comes after he spoke again, and one that comes after the turn ended", () => {
    const voice = call();
    voice.engine.slowSmartTurn = true;
    voice.talk("Check the deploy");
    voice.startTalking("and the tests.");
    voice.scoresArrive();
    expect(voice.sent).toEqual([]);

    voice.stopTalking();
    voice.wait(3_300);
    expect(voice.sent).toEqual(["Check the deploy and the tests."]);
    voice.scoresArrive();
    expect(voice.sent).toEqual(["Check the deploy and the tests."]);
  });

  it("transcribes a long turn's earlier pieces while he talks, and only the rest at its end", () => {
    const voice = call();
    voice.engine.smartTurn = (words) => (words.endsWith(",") ? 0.1 : 0.9);
    const first = voice.talk("First, the deploy failed,", 3_000);
    voice.wait(500);
    const second = voice.talk("then the retry passed,", 3_000);
    voice.wait(500);
    expect(voice.engine.transcribed).toEqual([
      [first.fromMs - 400, first.toMs],
      [first.toMs, second.toMs],
    ]);
    expect(voice.sent).toEqual([]);

    const third = voice.talk("so merge it.");
    expect(voice.engine.transcribed.at(-1)).toEqual([second.toMs, third.toMs]);
    expect(voice.engine.transcribed).toHaveLength(3);
    expect(voice.sent).toEqual(["First, the deploy failed, then the retry passed, so merge it."]);
  });

  it("sends nothing when no words came of it, and plays the reply that waited for it", () => {
    const voice = call();
    voice.engine.slowParakeet = true;
    voice.talk("");
    voice.reply("r1", "Home finished the deploy.");
    expect(voice.engine.synthesizing).toEqual([]);

    voice.transcriptsArrive();
    expect(voice.sent).toEqual([]);
    expect(voice.state().own).toBeNull();
    voice.playAll();
    expect(voice.played).toEqual(["Home finished the deploy."]);
  });

  it("shows his line once its words are known, until the thread has it", () => {
    const voice = call();
    voice.engine.slowParakeet = true;
    voice.holdDelivery();
    voice.talk("Merge it.");
    expect(voice.state().own).toBeNull();

    voice.transcriptsArrive();
    expect(voice.state().own).toEqual({ text: "Merge it.", messageId: "m1" });
    voice.reply("r0", "An older reply.");
    expect(voice.state().own).toEqual({ text: "Merge it.", messageId: "m1" });

    voice.deliver();
    expect(voice.state().own).toBeNull();
  });

  it("drops the turn in progress on mute and hears nothing until unmuted", () => {
    const voice = call();
    voice.startTalking("Never mind.");
    voice.send({ type: "muted", muted: true });
    expect(voice.engine.muted).toBe(true);
    voice.stopTalking();
    voice.talk("A secret.");
    voice.wait(5_000);
    expect(voice.sent).toEqual([]);

    voice.send({ type: "muted", muted: false });
    voice.talk("OK, go.");
    expect(voice.sent).toEqual(["OK, go."]);
  });
});

describe("voice speech", () => {
  it("never plays a reply that arrived while Amar talked; it reaches the agent with his line", () => {
    const voice = call();
    voice.startTalking("What is Home doing?");
    voice.reply("r0", "Home finished the deploy.");
    expect(voice.engine.synthesizing).toEqual([]);

    voice.stopTalking();
    expect(voice.sent).toEqual([
      `[Voice note] Amar didn't hear your reply that starts "Home finished the deploy.…".\n\nWhat is Home doing?`,
    ]);
    voice.playAll();
    expect(voice.played).toEqual([]);
    expect(voice.state().playback.get("r0")).toMatchObject({ kind: "cut", heard: 0 });
  });

  it("plays only the answer to Amar's follow-up, not the rest of the reply he talked over", () => {
    const voice = call();
    voice.talk("What is Home doing?");
    voice.reply("r1", "Home is checking three threads. One is waiting on you.");
    voice.startNext();

    voice.startTalking("And PR 43?");
    voice.holdDelivery();
    voice.stopTalking();
    voice.deliver();
    voice.reply("r2", "PR 43 merged.");
    voice.playAll();
    expect(voice.sent.at(-1)).toBe(
      `[Voice note] Amar didn't hear your reply that starts "Home is checking three threads. One is waiting…".\n\nAnd PR 43?`,
    );
    expect(voice.played).toEqual(["PR 43 merged."]);
  });

  it("speaks a streaming reply chunk by chunk, as each chunk completes", () => {
    const voice = call();
    voice.reply("r1", ONE, true);
    expect(voice.engine.synthesizing).toEqual([]);

    voice.reply("r1", `${ONE} Home`, true);
    expect(voice.engine.synthesizing.map((item) => item.text)).toEqual([ONE]);

    voice.reply("r1", `${ONE} ${TWO} ${THREE} PR 43`, true);
    expect(voice.engine.synthesizing.map((item) => item.text)).toEqual([ONE]);

    voice.reply("r1", `${ONE} ${TWO} ${THREE} PR 43 merged an hour ago.`);
    voice.playAll();
    expect(voice.played).toEqual([ONE, `${TWO} ${THREE} PR 43 merged an hour ago.`]);
  });

  it("downloads missing models first and speaks what arrived meanwhile once it listens", () => {
    const voice = call({ models: "missing" });
    expect(voice.engine.downloading).toBe(true);

    voice.send({ type: "models", state: "downloading", part: "asr", fraction: 0.5 });
    const halfway = voice.state().engine;
    expect(halfway.kind === "downloading" ? halfway.fraction : null).toBeCloseTo(0.425);
    voice.reply("r1", "Hi. Home is idle.");
    expect(voice.engine.synthesizing).toEqual([]);

    voice.send({ type: "models", state: "failed", part: null, fraction: 0 });
    expect(voice.state().engine.kind).toBe("downloadFailed");
    voice.send({ type: "retry" });
    expect(voice.state().engine).toEqual({ kind: "downloading", fraction: 0 });

    voice.send({ type: "models", state: "ready", part: null, fraction: 1 });
    expect(voice.state().engine.kind).toBe("listening");
    voice.playAll();
    expect(voice.played).toEqual(["Hi. Home is idle."]);
  });

  it("goes quiet through an audio interruption and listens again after it", () => {
    const voice = call();
    voice.reply("r1", "One. Two.");
    voice.send({ type: "interruption", phase: "began" });
    expect(voice.state().engine.kind).toBe("interrupted");
    expect(voice.engine.stops).toEqual([0]);

    voice.send({ type: "interruption", phase: "ended" });
    voice.reply("r2", "Back.");
    voice.playAll();
    expect(voice.played).toEqual(["Back."]);
  });
});

describe("an agent's call", () => {
  const opener = "Hi Amar, the relay deploy failed. Can I roll it back?";

  it("opens with the caller's words, once, and sends the agent nothing", () => {
    const voice = call({ opener });
    voice.playAll();
    voice.send({ type: "retry" });
    voice.reply("r1", ONE);
    voice.playAll();
    expect(voice.played).toEqual([...speechChunks(opener), ONE]);
    expect(voice.sent).toEqual([]);
  });

  it("waits for Amar to finish a line said while it connects, then says the opener before the answer", () => {
    const voice = call({ opener, slowStart: true });
    voice.startTalking("Hey, can this wait?");
    voice.engineStarts();
    expect(voice.engine.synthesizing).toEqual([]);

    voice.stopTalking();
    expect(voice.sent).toEqual(["Hey, can this wait?"]);
    voice.reply("r1", ONE);
    voice.playAll();
    expect(voice.played).toEqual([...speechChunks(opener), ONE]);
  });

  it("holds its words from when CallKit takes the audio until CallKit gives it back", () => {
    const voice = call({ opener });
    voice.playAll();
    voice.send({ type: "interruption", phase: "began" });
    voice.send({ type: "callAudio", active: false });
    voice.send({ type: "interruption", phase: "ended" });
    voice.reply("r1", ONE);
    expect(voice.state().engine.kind).toBe("suspended");
    expect(voice.engine.synthesizing).toEqual([]);

    voice.send({ type: "callAudio", active: true });
    expect(voice.state().engine.kind).toBe("listening");
    voice.send({ type: "callAudio", active: true });
    voice.playAll();
    expect(voice.played).toEqual([...speechChunks(opener), ONE]);
  });

  it("ducks the opener fully for ongoing words and restores it before the gate answers", () => {
    const voice = call({ opener, gate: true });
    voice.startNext();
    voice.startTalking("Wait a moment.");
    expect(voice.engine.volume).toBeGreaterThan(0.25);
    expect(voice.engine.volume).toBeLessThan(1);
    voice.wait(300);
    expect(voice.engine.volume).toBe(0.25);
    voice.stopTalking();
    expect(voice.engine.volume).toBe(1);
    voice.verdict("stop");
    expect(voice.sent).toEqual(["Wait a moment."]);
  });

  it("stops the opener when Amar talks over it", () => {
    const voice = call({ opener });
    voice.startNext();
    voice.talk("Yes, roll it back.");
    expect(voice.sent).toEqual(["Yes, roll it back."]);
    expect(voice.state().queue).toMatchObject({ sent: [], waiting: [] });
  });
});

describe("interrupting the voice", () => {
  const LONG = `${ONE} ${TWO} ${THREE} PR 43 merged an hour ago, and its checks are all green now.`;
  const CHUNKS = speechChunks(LONG);

  function playing() {
    const voice = call();
    voice.reply("r1", LONG);
    voice.startNext();
    return voice;
  }

  it("ducks at his voice and stops once it outlasts the confirm; what he says is his next turn", () => {
    const voice = playing();
    const fromMs = voice.startTalking("Wait, ask Home instead.");
    expect(voice.engine.volume).toBe(0.25);
    voice.wait(200);
    expect(voice.engine.stops).toEqual([]);

    voice.wait(100);
    expect(voice.engine.stops).toEqual([80]);
    const toMs = voice.stopTalking();
    expect(voice.said()).toEqual(["Wait, ask Home instead."]);
    expect(voice.engine.transcribed).toEqual([[fromMs - 400, toMs]]);

    voice.reply("r1", `${LONG} One more sentence here.`);
    expect(voice.engine.synthesizing).toEqual([]);
    voice.reply("r2", "Asking Home.");
    expect(voice.engine.volume).toBe(1);
    voice.playAll();
    expect(voice.played).toEqual(["Asking Home."]);
  });

  it("plays on through AC noise that outlasts the confirm, as in turn 42 on 30 Nov", () => {
    const voice = playing();
    const fromMs = voice.startTalking("");
    voice.wait(1_500);
    expect(voice.engine.volume).toBe(0.25);
    const toMs = voice.stopTalking();

    expect(voice.engine.probed.at(-1)).toEqual([fromMs - 400, toMs]);
    expect(voice.engine.volume).toBe(1);
    expect(voice.engine.stops).toEqual([]);
    voice.playAll();
    expect(voice.played).toEqual(CHUNKS);
    expect(voice.sent).toEqual([]);
  });

  it("stops for a word shorter than the confirm, and sends it", () => {
    const voice = playing();
    voice.startTalking("Stop.");
    voice.stopTalking();
    expect(voice.engine.stops).toEqual([80]);
    expect(voice.said()).toEqual(["Stop."]);
  });

  it("takes his voice over the agent's last words as his turn when the agent finishes first", () => {
    const voice = call();
    voice.reply("r1", "Done.");
    voice.startTalking("Thanks, now check the queue.");
    voice.playAll();
    expect(voice.engine.stops).toEqual([]);
    voice.stopTalking();
    expect(voice.sent).toEqual(["Thanks, now check the queue."]);
  });

  it("restores the volume when he mutes under a duck, and never stops the agent for it", () => {
    const voice = playing();
    voice.startTalking("");
    voice.send({ type: "muted", muted: true });
    expect(voice.engine.volume).toBe(1);
    voice.wait(1_000);
    expect(voice.engine.stops).toEqual([]);
  });
});

describe("the barge-in gate", () => {
  const LONG = `${ONE} ${TWO} ${THREE} PR 43 merged an hour ago, and its checks are all green now.`;
  const CHUNKS = speechChunks(LONG);

  function playing() {
    const voice = call({ gate: true });
    voice.engine.wordMs = 300;
    voice.reply("r1", LONG);
    voice.startNext();
    return voice;
  }

  it("ducks at once, asks from his second word against the agent's sentence, and a stop makes his whole line the turn", () => {
    const voice = playing();
    voice.startTalking("Wait, ask Home instead.");
    expect(voice.engine.volume).toBe(0.25);
    voice.wait(300);
    expect(voice.gate.asked).toEqual([]);

    voice.wait(200);
    expect(voice.gate.asks).toEqual([
      { id: expect.any(String), heard: "Wait, ask", agentSaid: CHUNKS[0], endsCall: false },
    ]);
    voice.wait(300);
    expect(voice.gate.asked).toEqual(["Wait, ask"]);
    expect(voice.engine.stops).toEqual([]);

    voice.verdict("stop");
    expect(voice.engine.stops).toEqual([80]);
    voice.stopTalking();
    expect(voice.said()).toEqual(["Wait, ask Home instead."]);
  });

  it("tells the gate when the line he talks over is the goodbye, and a go still hangs up after it", () => {
    const voice = call({ gate: true });
    voice.engine.wordMs = 300;
    voice.talk("Can you close the call?");
    voice.reply("r1", `${ONE} Talk soon. [end call]`);
    voice.startNext();
    voice.startTalking("That's funny.");
    voice.wait(500);
    expect(voice.gate.asks).toEqual([
      { id: expect.any(String), heard: "That's funny.", agentSaid: ONE, endsCall: true },
    ]);

    voice.verdict("go");
    voice.stopTalking();
    voice.playAll();
    expect(voice.engine.hangUps).toBe(1);
  });

  it("on go keeps the agent ducked until his voice ends, then plays on and tells the agent next turn", () => {
    const voice = playing();
    voice.startTalking("Mm-hmm, right.");
    voice.wait(500);
    expect(voice.gate.asked).toEqual(["Mm-hmm, right."]);
    voice.verdict("go");
    voice.wait(300);
    expect(voice.engine.volume).toBe(0.25);

    voice.stopTalking();
    expect(voice.engine.volume).toBe(1);
    expect(voice.gate.asked).toEqual(["Mm-hmm, right."]);
    expect(voice.engine.stops).toEqual([]);
    expect(voice.sent).toEqual([]);
    voice.playAll();
    expect(voice.played).toEqual(CHUNKS);

    voice.talk("What about the deploy?");
    expect(voice.sent).toEqual([
      '[Voice note] While you talked, Amar said "Mm-hmm, right." and you kept going.\n\nWhat about the deploy?',
    ]);
  });

  it("asks again when more words follow a go, and stops on them", () => {
    const voice = playing();
    voice.startTalking("Mm-hmm, right, but wait.");
    voice.wait(500);
    voice.verdict("go");
    voice.wait(300);
    expect(voice.gate.asked).toEqual(["Mm-hmm, right,", "Mm-hmm, right, but"]);
    voice.verdict("stop");
    expect(voice.engine.stops).toEqual([80]);
    voice.stopTalking();
    expect(voice.said()).toEqual(["Mm-hmm, right, but wait."]);
  });

  it("waits on one word, then asks with the whole line once his voice ends", () => {
    const voice = playing();
    voice.engine.wordMs = 0;
    voice.startTalking("Stop.");
    voice.wait(600);
    expect(voice.gate.asked).toEqual([]);
    expect(voice.engine.volume).toBe(0.25);

    voice.stopTalking();
    expect(voice.gate.asked).toEqual(["Stop."]);
    voice.verdict("stop");
    expect(voice.engine.stops).toEqual([80]);
    expect(voice.said()).toEqual(["Stop."]);
  });

  it("brings the voice back up after 1.5 s without an answer, and a late go changes nothing", () => {
    const voice = playing();
    voice.talk("Stop.", 600);
    voice.wait(1_400);
    expect(voice.engine.volume).toBe(0.25);
    voice.wait(200);
    expect(voice.engine.volume).toBe(1);

    voice.verdict("go");
    voice.playAll();
    expect(voice.engine.stops).toEqual([]);
    expect(voice.played).toEqual(CHUNKS);
    expect(voice.sent).toEqual([]);
  });

  it("asks about his newer words after 1.5 s, and a late stop to the first ones still stops the agent", () => {
    const voice = playing();
    voice.startTalking("Hold on a second, not that one.");
    voice.wait(500);
    expect(voice.gate.asked).toEqual(["Hold on"]);
    voice.wait(1_600);
    expect(voice.gate.asked).toHaveLength(2);
    expect(voice.engine.stops).toEqual([]);

    voice.verdict("stop");
    expect(voice.engine.stops).toEqual([80]);
    voice.stopTalking();
    expect(voice.said()).toEqual(["Hold on a second, not that one."]);
  });

  it("obeys a late stop after the agent played on, and his words take the turn", () => {
    const voice = playing();
    voice.talk("Hold on.", 600);
    voice.wait(1_600);
    voice.verdict("stop");
    expect(voice.engine.stops).toEqual([80]);
    voice.wait(2_000);
    expect(voice.said()).toEqual(["Hold on."]);
    expect(voice.sent[0]).not.toContain("Amar said");
  });

  it("ignores a late stop once its reply has ended, though another plays, and still passes on his words", () => {
    const voice = playing();
    voice.talk("Hold on.", 600);
    voice.wait(1_600);
    voice.playAll();
    voice.reply("r2", `${ONE} ${TWO}`);
    voice.startNext();
    voice.verdict("stop");
    expect(voice.engine.stops).toEqual([]);

    voice.playAll();
    voice.talk("Next?", 800);
    expect(voice.sent).toEqual([expect.stringContaining('Amar said "Hold on."')]);
  });

  it("lets the agent go on when the gate fails", () => {
    const voice = playing();
    voice.startTalking("Hold on a second.");
    voice.wait(500);
    voice.verdict(null);
    voice.stopTalking();
    expect(voice.engine.stops).toEqual([]);
  });

  it("stops on the first words without asking while the gate is not ready", () => {
    const voice = call();
    voice.reply("r1", LONG);
    voice.startNext();
    voice.startTalking("Thanks.");
    voice.wait(300);
    expect(voice.engine.stops).toEqual([80]);
  });

  it("keeps words it let pass as a note, not a turn, when the agent finishes right after", () => {
    const voice = playing();
    voice.startTalking("Yeah, okay.");
    voice.wait(500);
    voice.verdict("go");
    voice.stopTalking();
    voice.engine.slowParakeet = true;
    voice.playAll();
    expect(voice.sent).toEqual([]);
    voice.engine.slowParakeet = false;
    voice.talk("Next?");
    expect(voice.said()).toEqual(["Next?"]);
    expect(voice.sent[0]).toContain('Amar said "Yeah, okay."');
  });
});

describe("a voice at room level", () => {
  const LONG = `${ONE} ${TWO} ${THREE} PR 43 merged an hour ago, and its checks are all green now.`;
  const CHUNKS = speechChunks(LONG);

  function playing() {
    const voice = call({ gate: true });
    voice.engine.wordMs = 300;
    voice.reply("r1", LONG);
    voice.startNext();
    return voice;
  }

  it("never becomes a turn: nothing is scored, transcribed or sent, and the reply that waited plays", () => {
    const voice = call();
    voice.startTalking("Mm-hmm.", MURMUR_PEAK);
    voice.reply("r1", "Home finished the deploy.");
    expect(voice.engine.synthesizing).toEqual([]);

    voice.stopTalking();
    voice.wait(5_000);
    expect(voice.engine.transcribed).toEqual([]);
    expect(voice.sent).toEqual([]);
    voice.playAll();
    expect(voice.played).toEqual(["Home finished the deploy."]);
  });

  it("starts his turn as usual from three times the room's level, or before the room is known", () => {
    const loud = call();
    loud.talk("Okay.", 800, ROOM_LEVEL * 3);
    const early = call();
    early.room.reset();
    early.talk("Next.", 800, MURMUR_PEAK);

    expect(loud.said()).toEqual(["Okay."]);
    expect(early.said()).toEqual(["Next."]);
  });

  it("over the agent, brings it back up without asking the gate, and the agent never hears of it", () => {
    const voice = playing();
    voice.startTalking("Mm-hmm.", MURMUR_PEAK);
    voice.wait(300);
    expect(voice.engine.volume).toBe(0.25);

    voice.stopTalking();
    voice.wait(1_000);
    expect(voice.engine.volume).toBe(1);
    expect(voice.gate.asked).toEqual([]);
    expect(voice.engine.stops).toEqual([]);
    voice.playAll();
    expect(voice.played).toEqual(CHUNKS);

    voice.talk("What about the deploy?", 800, SPEECH_PEAK);
    expect(voice.sent).toEqual(["What about the deploy?"]);
  });

  it("just after his line went out, lets the run carry on and plays its reply", () => {
    const voice = call({ gate: true });
    voice.talk("What is Home doing?", 800, SPEECH_PEAK);
    voice.run("running");
    voice.reply("r1", "Home is idle.");

    voice.talk("Mm-hmm.", 300, MURMUR_PEAK);
    expect(voice.holds).toEqual([true, false]);
    expect(voice.runStops).toEqual([]);
    expect(voice.gate.asked).toEqual([]);
    voice.playAll();
    expect(voice.played).toEqual(["Home is idle."]);
    expect(voice.sent).toEqual(["What is Home doing?"]);
  });
});

describe("ending the call", () => {
  it("hangs up once the goodbye to Amar's bye has played, never voicing the marker", () => {
    const voice = call();
    voice.talk("Okay, that's all, bye.");
    voice.reply("r1", "Bye, Amar. [end call]", true);
    voice.reply("r1", "Bye, Amar. [end call]");
    expect(voice.engine.synthesizing.map((item) => item.text)).toEqual(["Bye, Amar."]);
    expect(voice.engine.hangUps).toBe(0);

    voice.playAll();
    expect(voice.played).toEqual(["Bye, Amar."]);
    expect(voice.engine.hangUps).toBe(1);
  });

  it("hangs up after the goodbye without passing on Home's news that came during it", () => {
    const voice = call();
    voice.talk("Okay, that's all, bye.");
    voice.reply("r1", "Bye, Amar. [end call]");
    voice.send({ type: "news", text: "[Home update] Home replied: PR 43 merged." });

    voice.playAll();
    expect(voice.engine.hangUps).toBe(1);
    expect(voice.news).toEqual([]);
  });

  it("stays on when the goodbye waited while Amar talked, so he never heard it", () => {
    const voice = call();
    voice.startTalking("Okay, one more thing about the deploy.");
    voice.reply("r1", "Bye for now. [end call]");
    voice.stopTalking();
    voice.deliver();
    voice.playAll();
    expect(voice.played).toEqual([]);
    expect(voice.engine.hangUps).toBe(0);
  });

  it("stays on when Amar talks over the goodbye", () => {
    const voice = call();
    voice.talk("Bye.");
    voice.reply("r1", `${ONE} ${TWO} ${THREE} Bye for now. [end call]`);
    voice.startNext();
    voice.startTalking("Wait, one more thing.");
    voice.wait(300);
    voice.playAll();
    expect(voice.engine.hangUps).toBe(0);
  });
});

describe("what the transcript shows of a reply", () => {
  const OPENER = `${ONE} ${TWO} ${THREE}`;
  const REPLY = `${OPENER} Home will report back soon.`;

  it("shows each chunk as it starts playing, then the whole reply once it has played", () => {
    const voice = call();
    voice.reply("r1", REPLY);
    expect(voice.state().playback.get("r1")).toMatchObject({ started: 0 });

    const [first, second] = voice.engine.synthesizing;
    voice.send({ type: "playback", id: first!.id, state: "started" });
    expect(voice.state().playback.get("r1")).toMatchObject({ kind: "playing", started: 1 });
    voice.send({ type: "playback", id: first!.id, state: "finished" });
    voice.send({ type: "playback", id: second!.id, state: "started" });
    expect(voice.state().playback.get("r1")).toMatchObject({ kind: "playing", started: 2 });
    voice.send({ type: "playback", id: second!.id, state: "finished" });
    expect(voice.state().playback.get("r1")).toEqual({ kind: "whole" });
  });

  it("cuts the reply where Amar cut it off", () => {
    const voice = call();
    voice.reply("r1", REPLY, true);
    voice.playNext();
    voice.reply("r1", `${REPLY} It found two more threads.`, true);
    voice.startNext();
    voice.startTalking("Wait.");
    voice.wait(300);
    voice.reply("r1", `${REPLY} It found two more threads. Both are idle.`);
    voice.playAll();

    expect(voice.state().playback.get("r1")).toMatchObject({ kind: "cut", heard: 1 });
  });

  it("cuts a reply the voice couldn't play", () => {
    const voice = call();
    voice.reply("r1", REPLY);
    const [first] = voice.engine.synthesizing;
    voice.send({ type: "playback", id: first!.id, state: "stopped" });

    expect(voice.state().playback.get("r1")).toMatchObject({ kind: "cut", heard: 0 });
    voice.playAll();
    expect(voice.state().playback.get("r1")).toMatchObject({ kind: "cut", heard: 0 });
    voice.send({ type: "error", code: "engine_restart_failed", message: "gone" });
    expect(voice.state().playback.get("r1")).toMatchObject({ kind: "cut", heard: 0 });
  });
});

describe("losing the audio", () => {
  it("gives up after 30 s on speech whose playback event never comes, and passes on Home's news", () => {
    const voice = call();
    voice.reply("r1", "This sentence never reports back.");
    voice.send({ type: "news", text: "[Home update] Home replied: PR 43 merged." });
    voice.wait(29_000);
    expect(voice.engine.stops).toEqual([]);

    voice.wait(2_000);
    expect(voice.engine.stops).toEqual([0]);
    expect(voice.news).toHaveLength(1);
  });

  it("goes on with a reply still being written when a route change stops a sentence", () => {
    const voice = call();
    voice.reply("r1", `${ONE} Home`, true);
    voice.startNext();
    const [first] = voice.engine.synthesizing.splice(0);
    voice.send({ type: "playback", id: first!.id, state: "stopped" });
    voice.reply("r1", `${ONE} ${TWO}`);
    voice.playAll();
    expect(voice.played).toEqual([TWO]);
  });

  it("hangs up when a phone call cuts off the goodbye", () => {
    const voice = call();
    voice.talk("Bye.");
    voice.reply("r1", "Bye, Amar. [end call]");
    voice.startNext();
    voice.send({ type: "interruption", phase: "began" });
    expect(voice.engine.hangUps).toBe(1);
  });

  it("keeps a line he finished when he mutes before its words arrive", () => {
    const voice = call();
    voice.engine.slowParakeet = true;
    voice.talk("Send it to Bob.");
    voice.startTalking("um");
    voice.send({ type: "muted", muted: true });
    voice.transcriptsArrive();
    expect(voice.sent).toEqual(["Send it to Bob."]);
  });
});

describe("telling the agent what Amar heard", () => {
  const LONG = `${ONE} ${TWO} ${THREE} PR 43 merged an hour ago, and its checks are all green now.`;
  const [FIRST, ...REST] = speechChunks(LONG);

  it("notes a reply cut partway on his next line, once, and never in his own line", () => {
    const voice = call();
    voice.reply("r1", LONG);
    voice.playNext();
    voice.startNext();
    voice.startTalking("Thanks.");
    voice.wait(300);
    voice.stopTalking();

    const heardEnd = FIRST!.split(" ").slice(-8).join(" ");
    expect(REST.length).toBeGreaterThan(0);
    expect(voice.sent).toEqual([
      `[Voice note] Amar heard your reply only up to "…${heardEnd}"; the rest didn't play.\n\nThanks.`,
    ]);
    expect(voice.state().own?.text).toBe("Thanks.");

    voice.reply("r2", "Sure.");
    voice.playAll();
    voice.talk("What else?");
    expect(voice.sent.at(-1)).toBe("What else?");
  });

  it("notes every reply he missed after one prefix, quoting how each starts", () => {
    const voice = call();
    voice.reply("r1", "Home merged PR 43 an hour ago and closed the issue.");
    voice.reply("r2", "PR 44 is waiting on you.");
    voice.startTalking("Hold on.");
    voice.wait(300);
    voice.stopTalking();

    expect(voice.sent).toEqual([
      "[Voice note] " +
        `Amar didn't hear your reply that starts "Home merged PR 43 an hour ago and…". ` +
        `Amar didn't hear your reply that starts "PR 44 is waiting on you.…".` +
        "\n\nHold on.",
    ]);
  });
});

describe("Home's news", () => {
  const NEWS = "[Home update] Home replied: PR 43 merged.";

  it("waits for the agent's reply to play to the end, then goes on its own", () => {
    const voice = call();
    voice.reply("r1", `${ONE} ${TWO} ${THREE}`);
    voice.startNext();
    voice.send({ type: "news", text: NEWS });
    voice.playNext();
    expect(voice.news).toEqual([]);

    voice.playAll();
    expect(voice.played).toEqual([ONE, `${TWO} ${THREE}`]);
    expect(voice.engine.stops).toEqual([]);
    expect(voice.news).toEqual([NEWS]);
  });

  it("waits while Amar talks and while the agent answers him, then goes once the answer has played", () => {
    const voice = call();
    voice.startTalking("What about PR 44?");
    voice.send({ type: "news", text: NEWS });
    voice.stopTalking();
    expect(voice.sent).toEqual(["What about PR 44?"]);
    expect(voice.news).toEqual([]);

    voice.run("running");
    voice.reply("r1", ONE, true);
    expect(voice.news).toEqual([]);

    voice.reply("r1", `${ONE} ${TWO}`);
    voice.run("completed");
    voice.playNext();
    expect(voice.news).toEqual([]);
    voice.playAll();
    expect(voice.played).toEqual([ONE, TWO]);
    expect(voice.news).toEqual([NEWS]);
  });

  it("waits out an agent turn that says nothing, such as a send to Home", () => {
    const voice = call();
    voice.run("running");
    voice.send({ type: "news", text: NEWS });
    expect(voice.news).toEqual([]);

    voice.run("completed");
    expect(voice.news).toEqual([NEWS]);
  });

  it("goes in one message when several arrive while the agent talks", () => {
    const voice = call();
    voice.reply("r1", `${ONE} ${TWO}`);
    voice.startNext();
    voice.send({ type: "news", text: NEWS });
    voice.send({ type: "news", text: '[Home update] "Fix CI" failed.' });
    voice.playAll();
    expect(voice.news).toHaveLength(1);
    expect(voice.news[0]).toContain(`${NEWS}\n\n[Home update] "Fix CI" failed.`);
  });
});

describe("waiting on Home", () => {
  const ASK = 't3_voice_relay with {"message":"Amar (voice): Review this call."}';

  function asked() {
    const voice = call();
    voice.talk("Ask Home to review this call.");
    voice.reply("r1", "Asking Home to review this call.");
    voice.run("completed", [ASK]);
    voice.playAll();
    voice.send({ type: "home", working: true });
    return voice;
  }

  it("taps 1.5 s into the quiet, then every 5 s while Home works on what the call asked, until Home is done", () => {
    const voice = asked();
    voice.wait(1_400);
    expect(voice.chimes).toEqual([]);
    voice.wait(200);
    expect(voice.chimes).toEqual(["waiting"]);
    voice.wait(4_800);
    expect(voice.chimes).toEqual(["waiting"]);
    voice.wait(200);
    expect(voice.chimes).toEqual(["waiting", "waiting"]);

    voice.send({ type: "home", working: false });
    expect(needsTicks(voice.state())).toBe(false);
    voice.wait(20_000);
    expect(voice.chimes).toHaveLength(2);
  });

  it("stays quiet while either of them talks or the agent thinks, and taps 1.5 s into the next quiet", () => {
    const voice = asked();
    voice.wait(1_000);
    voice.talk("Is it done yet?");
    voice.wait(4_000);
    voice.reply("r2", "Not yet, Home is still on it.");
    expect(voice.chimes).toEqual([]);

    voice.playAll();
    voice.wait(1_400);
    expect(voice.chimes).toEqual([]);
    voice.wait(200);
    expect(voice.chimes).toEqual(["waiting"]);
  });

  it("keeps 5 s between taps, and waits 3 s of quiet before a later one so it misses his answer", () => {
    const voice = asked();
    voice.wait(1_600);
    expect(voice.chimes).toEqual(["waiting"]);
    voice.talk("Okay.");
    voice.reply("r2", "Still on it.");
    voice.playAll();
    voice.wait(1_600);
    expect(voice.chimes).toEqual(["waiting"]);
    voice.wait(2_300);
    expect(voice.chimes).toEqual(["waiting"]);
    voice.wait(200);
    expect(voice.chimes).toEqual(["waiting", "waiting"]);

    voice.wait(7_000);
    voice.talk("Anything yet?");
    voice.reply("r3", "Not yet.");
    voice.playAll();
    voice.wait(2_900);
    expect(voice.chimes).toHaveLength(3);
    voice.wait(200);
    expect(voice.chimes).toHaveLength(4);
  });

  it("never taps for Home's work the call didn't ask for, nor after the goodbye", () => {
    const idle = call();
    idle.send({ type: "home", working: true });
    idle.wait(10_000);
    expect(idle.chimes).toEqual([]);

    const voice = asked();
    voice.talk("Thanks, bye.");
    voice.reply("r2", "Bye, Amar. [end call]");
    voice.playAll();
    expect(voice.engine.hangUps).toBe(1);
    voice.wait(10_000);
    expect(voice.chimes).toEqual([]);
  });

  it("plays the offline sound instead while the server is gone, and taps again once it is back", () => {
    const voice = asked();
    voice.send({ type: "connection", online: false });
    voice.wait(3_100);
    expect(voice.chimes).toEqual(["offline"]);
    voice.playAll();
    voice.wait(10_000);
    expect(voice.chimes).toEqual(["offline"]);

    voice.send({ type: "connection", online: true });
    voice.playAll();
    voice.wait(5_100);
    expect(voice.chimes).toEqual(["offline", "waiting"]);
  });
});

describe("losing the server", () => {
  it("says so once the link has been down 3 s, once per drop, and says it is back after", () => {
    const voice = call();
    voice.reply("r1", ONE);
    voice.playAll();
    voice.wait(40_000);
    voice.send({ type: "connection", online: false });
    voice.wait(2_900);
    expect(voice.engine.synthesizing).toEqual([]);
    voice.wait(200);
    voice.send({ type: "connection", online: false });
    voice.wait(5_000);
    voice.playAll();
    expect(voice.played).toEqual([ONE, "I've lost the connection to the server."]);
    expect(voice.chimes).toEqual(["offline"]);

    voice.send({ type: "connection", online: true });
    voice.playAll();
    expect(voice.played.at(-1)).toBe("I'm back online.");
    expect([...voice.state().playback.keys()]).toEqual(["r1"]);
    expect(voice.sent).toEqual([]);
  });

  it("waits for Amar's turn, and drops the notice when the link is back before it played", () => {
    const voice = call();
    voice.startTalking("Ask Home about PR 43, and then tell me what it says about the checks.");
    voice.send({ type: "connection", online: false });
    voice.wait(3_500);
    expect(voice.engine.synthesizing).toEqual([]);
    voice.send({ type: "connection", online: true });
    voice.stopTalking();
    voice.playAll();
    expect(voice.played).toEqual([]);
    expect(voice.chimes).toEqual([]);
  });
});

describe("Amar goes on before the reply plays or its run ends", () => {
  const SENT = 't3_voice_relay with {"message":"Amar (voice): Has PR 43 merged?"}';

  it("holds the run's sends at his first sound; a stop from the gate stops the run and sends his two lines as one", () => {
    const voice = call({ gate: true });
    voice.talk("Ask Home whether PR 43");
    voice.run("running");
    voice.reply("r1", "Asking Home.", true);

    voice.startTalking("merged, or still waiting on checks.");
    expect(voice.holds).toEqual([true]);
    expect(voice.runStops).toEqual([]);
    voice.wait(300);
    expect(voice.gate.asked).toEqual(["merged, or still waiting on checks."]);
    voice.verdict("stop");
    expect(voice.runStops).toEqual([{ runId: "run-m1", queued: false }]);
    voice.reply("r1", "Asking Home.");
    expect(voice.holds).toEqual([true]);
    voice.run("interrupted");
    expect(voice.holds).toEqual([true, false]);
    voice.stopTalking();

    expect(voice.said()).toEqual([
      "Ask Home whether PR 43",
      "Ask Home whether PR 43 merged, or still waiting on checks.",
    ]);
    expect(voice.sent.at(-1)).toBe("Ask Home whether PR 43 merged, or still waiting on checks.");
    voice.reply("r2", "Asking Home.");
    voice.playAll();
    expect(voice.played).toEqual(["Asking Home."]);
    expect(voice.state().playback.get("r1")).toMatchObject({ kind: "cut", heard: 0 });
  });

  it("asks again as the run moves, cancelling it while queued and stopping it once started", () => {
    const voice = call();
    voice.holdDelivery();
    voice.talk("What is Home doing?");

    voice.startTalking("on the fork?");
    voice.wait(300);
    expect(voice.runStops).toEqual([]);
    voice.deliver();
    voice.run("queued");
    voice.run("queued");
    voice.run("starting");
    voice.run("cancelled");
    expect(voice.runStops).toEqual([
      { runId: "run-m1", queued: true },
      { runId: "run-m1", queued: false },
    ]);
  });

  it("lets the run carry on after a sound with no words, releasing its sends", () => {
    const voice = call({ gate: true });
    voice.talk("What is Home doing?");
    voice.run("running");

    voice.talk("", 300);

    expect(voice.sent).toEqual(["What is Home doing?"]);
    expect(voice.runStops).toEqual([]);
    expect(voice.gate.asked).toEqual([]);
    expect(voice.holds).toEqual([true, false]);
    expect(voice.engine.volume).toBe(1);
  });

  it("lets the run carry on when the gate says go, then plays the reply it held", () => {
    const voice = call({ gate: true });
    voice.talk("Ask Home whether PR 43 merged");
    voice.run("running");
    voice.reply("r1", "Asking Home.");
    expect(voice.engine.synthesizing).toHaveLength(1);

    voice.talk("mm okay", 600);
    voice.verdict("go");

    expect(voice.runStops).toEqual([]);
    expect(voice.holds).toEqual([true, false]);
    expect(voice.sent).toEqual(["Ask Home whether PR 43 merged"]);
    voice.playAll();
    expect(voice.played).toEqual(["Asking Home."]);
  });

  it("holds a reply's first audio while it judges a sound made before the reply started", () => {
    const voice = call({ gate: true });
    voice.talk("Ask Home whether PR 43 merged");
    voice.run("running");

    voice.startTalking("mm okay");
    voice.reply("r1", "Asking Home.");
    expect(voice.engine.synthesizing).toEqual([]);
    voice.wait(300);
    voice.verdict("go");
    voice.stopTalking();

    expect(voice.engine.synthesizing.map((item) => item.text)).toEqual(["Asking Home."]);
    expect(voice.engine.volume).toBe(1);
  });

  it("caps the hold at 3 s: a voice with no words yet releases the run, and what follows is his next line", () => {
    const voice = call({ gate: true });
    voice.engine.wordMs = 3_500;
    voice.talk("What is Home doing?");
    voice.run("running");

    voice.startTalking("hmmm actually");
    voice.wait(2_800);
    expect(voice.holds).toEqual([true]);
    voice.wait(200);

    expect(voice.holds).toEqual([true, false]);
    voice.wait(1_000);
    voice.stopTalking();
    expect(voice.runStops).toEqual([]);
    expect(voice.said()).toEqual(["What is Home doing?", "hmmm actually"]);
  });

  it("caps the hold at 3 s: words the gate hasn't let pass stop the run", () => {
    const voice = call({ gate: true });
    voice.engine.wordMs = 700;
    voice.talk("What is Home doing?");
    voice.run("running");

    voice.startTalking("yeah yeah cancel that");
    voice.wait(1_600);
    voice.verdict("go");
    voice.wait(1_200);
    expect(voice.gate.asked).toEqual(["yeah yeah", "yeah yeah cancel"]);
    expect(voice.runStops).toEqual([]);
    voice.wait(200);
    expect(voice.runStops).toEqual([{ runId: "run-m1", queued: false }]);
  });

  it("hears the end of a turn the cap gave him while the agent still talks", () => {
    const voice = call({ gate: true });
    voice.engine.wordMs = 3_500;
    voice.talk("What is Home doing?");
    voice.run("running");
    voice.reply("r1", `${ONE} ${TWO}`);
    voice.startNext();

    voice.startTalking("hmmm actually");
    voice.wait(4_000);
    voice.stopTalking();
    expect(voice.said().at(-1)).toBe("hmmm actually");
  });

  it("sends what he added when the gate never answers within 3 s", () => {
    const voice = call({ gate: true });
    voice.engine.wordMs = 300;
    voice.talk("What is Home doing?");
    voice.run("running");

    voice.talk("on the fork, not on main", 1_900);
    voice.wait(1_300);
    expect(voice.runStops).toEqual([{ runId: "run-m1", queued: false }]);
    voice.run("interrupted");
    voice.wait(2_000);
    expect(voice.said().at(-1)).toBe("What is Home doing? on the fork, not on main");
  });

  it("tells the agent a send its stopped run had held never went out", () => {
    const voice = call({ gate: true });
    voice.talk("Ask Home whether PR 43 merged");
    voice.run("running");

    voice.startTalking("No, don't ask Home.");
    voice.run("running", [], "m1", [SENT]);
    voice.wait(300);
    voice.verdict("stop");
    voice.stopTalking();

    expect(voice.sent.at(-1)).toBe(
      `[Voice note] Amar kept talking before your reply to his line finished, so it was stopped. Its ${SENT} was held while he spoke and never went out.\n\nAsk Home whether PR 43 merged No, don't ask Home.`,
    );
  });

  it("asks the server to hold again when the gate comes back while a stopped run winds down", () => {
    const voice = call({ gate: true });
    voice.talk("Ask Home whether PR 43");
    voice.run("running");
    voice.startTalking("No, don't.");
    voice.wait(300);
    voice.verdict("stop");
    expect(voice.holds).toEqual([true]);

    voice.send({ type: "gate", ready: false });
    voice.send({ type: "gate", ready: true });

    expect(voice.holds).toEqual([true, true]);
    voice.run("interrupted");
    expect(voice.holds).toEqual([true, true, false]);
  });

  it("tells the agent what its stopped reply already sent, and leaves the call standing", () => {
    const voice = call();
    voice.talk("Ask Home whether PR 43 merged");
    voice.reply("r1", "Asking Home.");
    voice.run("completed", [SENT]);

    voice.talk("No wait, PR 44.");

    expect(voice.runStops).toEqual([]);
    expect(voice.sent.at(-1)).toBe(
      `[Voice note] Amar kept talking before your reply to his line finished, so it was stopped, but that turn had already called ${SENT}.\n\nAsk Home whether PR 43 merged No wait, PR 44.`,
    );
    expect(voice.played).toEqual([]);
  });

  it("holds a line he went on from before it went out, and sends it with the rest", () => {
    const voice = call();
    voice.engine.slowParakeet = true;
    voice.talk("Ask Home whether PR 43");
    voice.startTalking("merged.");
    voice.transcriptsArrive();
    expect(voice.sent).toEqual([]);

    voice.stopTalking();
    voice.transcriptsArrive();
    expect(voice.sent).toEqual(["Ask Home whether PR 43 merged."]);
  });

  it("while the reply plays and its run still goes, dips and holds at his first sound, and a stop ends both", () => {
    const voice = call({ gate: true });
    voice.talk("Ask Home whether PR 43 merged");
    voice.run("running");
    voice.reply("r1", "Asking Home.");
    voice.playNext();

    voice.startTalking("No, don't ask Home.");
    expect(voice.engine.volume).toBe(0.25);
    expect(voice.runStops).toEqual([]);
    voice.wait(300);
    voice.verdict("stop");
    expect(voice.runStops).toEqual([{ runId: "run-m1", queued: false }]);
    voice.run("interrupted");
    voice.stopTalking();

    expect(voice.gate.asked).toEqual(["No, don't ask Home."]);
    expect(voice.said()).toEqual([
      "Ask Home whether PR 43 merged",
      "Ask Home whether PR 43 merged No, don't ask Home.",
    ]);
  });

  it("once the reply is playing and its run has ended, leaves talking over it to the gate", () => {
    const voice = call({ gate: true });
    voice.talk("What is Home doing?");
    voice.run("running");
    voice.reply("r1", `${ONE} ${TWO}`);
    voice.startNext();
    voice.run("completed");

    voice.startTalking("Wait, stop.");
    expect(voice.engine.volume).toBe(0.25);
    voice.wait(300);
    voice.verdict("stop");
    voice.stopTalking();

    expect(voice.runStops).toEqual([]);
    expect(voice.gate.asked).toEqual(["Wait, stop."]);
    expect(voice.said().at(-1)).toBe("Wait, stop.");
  });

  it("holds when he talks while the voice is quiet and the run still goes", () => {
    const voice = call();
    voice.talk("Ask Home whether PR 43 merged");
    voice.run("running");
    voice.reply("r1", "Asking Home.");
    voice.playNext();

    voice.startTalking("No, don't.");
    expect(voice.holds).toEqual([true]);
    voice.wait(300);

    expect(voice.runStops).toEqual([{ runId: "run-m1", queued: false }]);
  });

  it("keeps stopping the first run after the merged line goes out, and never plays its reply", () => {
    const voice = call();
    voice.talk("Ask Home whether PR 43");
    voice.run("starting");
    voice.startTalking("merged.");
    voice.stopTalking();
    expect(voice.said().at(-1)).toBe("Ask Home whether PR 43 merged.");

    voice.run("running", [], "m1");
    voice.reply("a1", "PR 43 is merged.", false, "run-m1");
    voice.reply("a2", "Asking Home.", false, "run-m2");
    voice.playAll();

    expect(voice.runStops).toEqual([
      { runId: "run-m1", queued: false },
      { runId: "run-m1", queued: false },
    ]);
    expect(voice.played).toEqual(["Asking Home."]);
  });

  it("never plays a stopped run's reply that streamed in empty first", () => {
    const voice = call();
    voice.talk("Ask Home whether PR 43");
    voice.run("running");
    voice.reply("a1", "", true);
    voice.talk("merged.");

    voice.reply("a1", "PR 43 is merged.", false, "run-m1");
    voice.playAll();

    expect(voice.played).toEqual([]);
  });

  it("sends his first line alone when mute drops the turn he went on with", () => {
    const voice = call();
    voice.talk("What is Home doing?");
    voice.run("running");
    voice.startTalking("and");
    voice.wait(300);

    voice.send({ type: "muted", muted: true });

    expect(voice.said()).toEqual(["What is Home doing?", "What is Home doing?"]);
  });

  it("drops only the stopped run's replies, and reports another run's reply he missed", () => {
    const voice = call();
    voice.talk("What is Home doing?");
    voice.run("queued");
    voice.reply("n1", "Home says PR 43 merged.", false, "run-news");

    voice.talk("On the fork?");

    expect(voice.sent.at(-1)).toBe(
      `[Voice note] Amar didn't hear your reply that starts "Home says PR 43 merged.…".\n\nWhat is Home doing? On the fork?`,
    );
  });

  it("can't be recalled once its run ended with nothing to say", () => {
    const voice = call();
    voice.talk("Thanks.");
    voice.run("completed");

    voice.talk("What else?");

    expect(voice.sent).toEqual(["Thanks.", "What else?"]);
  });
});
