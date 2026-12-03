import { describe, expect, it } from "vite-plus/test";

import { createNoiseFloor } from "./noiseFloor";
import { speechChunks } from "./speakable";
import { withoutVoiceNote } from "./voiceNote";
import {
  needsTicks,
  openVoiceSpeech,
  stepVoiceSpeech,
  type AgentReply,
  type VoiceRun,
  type VoiceSpeechConfig,
  type VoiceSpeechEffect,
  type VoiceSpeechEvent,
  type VoiceSpeechState,
  type VoiceSpeechStep,
} from "./voiceSpeech";

type Input = VoiceSpeechEvent extends infer E
  ? E extends { atMs: number }
    ? Omit<E, "atMs">
    : E
  : never;

const ONE = "Sure, I am checking on that.";
const TWO = "Home is working through the queue.";
const THREE = "It has three threads running right now.";

const CONFIG: VoiceSpeechConfig = {
  vad: { minSpeechMs: 250, minSilenceMs: 200 },
  unfinishedWaitMs: 3_000,
  sendScore: 0.85,
  voiceBargeIn: true,
};
const { minSpeechMs, minSilenceMs } = CONFIG.vad;

/** The engine keeps its own clock; times it reports must come back to it unchanged. */
const ENGINE_CLOCK_AHEAD_MS = 7_000_000;

const ROOM_LEVEL = 0.002;
const MURMUR_PEAK = 0.0015;
const SPEECH_PEAK = 0.3;

/**
 * The speech state machine wired to a fake engine on a fake clock. Engine replies queue up
 * and run after every effect of a step, the way the native module answers asynchronously.
 */
function call(
  options: {
    readonly models?: "ready" | "missing";
    readonly startError?: string;
    readonly previous?: VoiceSpeechState;
    readonly config?: VoiceSpeechConfig;
    /** The call's barge-in gate is warm. */
    readonly gate?: boolean;
  } = {},
) {
  let now = 1_000;
  const engineNow = () => now + ENGINE_CLOCK_AHEAD_MS;
  let state: VoiceSpeechState;
  let replies: AgentReply[] = [];
  let ids = 0;
  /** The thread has a line once the outbox delivers it; `delivering` false holds lines back. */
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
  const stopRefusals = { left: 0 };
  const answers: Array<() => void> = [];
  const lateTranscripts: Array<() => void> = [];
  const lateScores: Array<() => void> = [];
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
    chimes: [] as string[],
    stops: [] as number[],
    synthesizing: [] as Array<{ id: string; text: string }>,
    /** What the mic heard of the user, on the engine's clock. */
    audio: [] as Array<{ fromMs: number; toMs: number; text: string }>,
    /** The ranges Parakeet was asked to transcribe. */
    transcribed: [] as Array<readonly [number, number]>,
    /** The ranges Parakeet was asked to check for words over the agent. */
    probed: [] as Array<readonly [number, number]>,
    /** Smart Turn's score for the words of the turn so far, and the silence after them. */
    smartTurn: (_words: string, _silenceMs: number) => 0.9,
    /** Smart Turn answers only when the test lets its scores arrive. */
    slowSmartTurn: false,
    /** Parakeet answers only when the test lets its transcripts arrive. */
    slowParakeet: false,
    /** While he talks, Parakeet hears one more of his words each this many ms; 0 hears them all at once. */
    wordMs: 0,
  };
  /** Questions the gate was asked and has not answered. */
  const gate = {
    asks: [] as Array<{ id: string; heard: string; agentSaid: string; endsCall: boolean }>,
    asked: [] as string[],
  };
  const sent: string[] = [];
  const news: string[] = [];
  const played: string[] = [];
  const logs: string[] = [];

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
        answers.push(() =>
          send(
            options.startError === undefined
              ? { type: "started" }
              : { type: "startFailed", code: options.startError },
          ),
        );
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
        const accepted = stopRefusals.left === 0;
        if (!accepted) stopRefusals.left -= 1;
        answers.push(() => send({ type: "stopAnswered", runId: effect.runId, accepted }));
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
      case "log":
        logs.push(effect.line);
        return;
      case "ready":
        engine.readyCues += 1;
        return;
      case "chime":
        engine.chimes.push(effect.soft ? `${effect.sound} (soft)` : effect.sound);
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

  /** Advances the clock, ticking every 100 ms only while the machine asks for ticks. */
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

  /** He starts talking now; the detector reports it once the voice has held long enough. */
  const startTalking = (text: string, peak?: number) => {
    const fromMs = engineNow();
    talking = { fromMs, text, peak };
    wait(minSpeechMs);
    send({ type: "vad", speaking: true, speechMs: fromMs });
    settle();
    return fromMs;
  };

  /** He stops now; the detector reports it once the silence has held long enough. */
  const stopTalking = () => {
    const speech = talking!;
    talking = null;
    const toMs = engineNow();
    engine.audio.push({ fromMs: speech.fromMs, toMs, text: speech.text });
    wait(minSilenceMs);
    if (speech.peak !== undefined) {
      const { fromMs, peak } = speech;
      send({ type: "segment", fromMs, peak, verdict: room.judge(peak) });
    }
    send({ type: "vad", speaking: false, speechMs: toMs });
    settle();
    return toMs;
  };

  apply(openVoiceSpeech(options.previous ?? null));
  settle();
  if (options.gate === true) send({ type: "gate", ready: true });

  return {
    engine,
    gate,
    /** The gate answers its oldest open question; null is a failed call. */
    verdict(verdict: "stop" | "go" | null) {
      const ask = gate.asks.shift()!;
      send({ type: "gated", id: ask.id, verdict, detail: verdict === null ? "socket closed" : "" });
      settle();
    },
    sent,
    news,
    /** What he said in each sent line, without the note for the agent. */
    said: () => sent.map(withoutVoiceNote),
    played,
    logs,
    state: () => state,
    send(input: Input) {
      send(input);
      settle();
    },
    wait,
    startTalking,
    stopTalking,
    room,
    /** He says `text` for `ms`; returns when the speech really started and ended, on the engine's clock. */
    talk(text: string, ms = 800, peak?: number) {
      const fromMs = startTalking(text, peak);
      wait(ms - minSpeechMs);
      return { fromMs, toMs: stopTalking() };
    },
    scoresArrive() {
      for (const answer of lateScores.splice(0)) answer();
      settle();
    },
    transcriptsArrive() {
      for (const answer of lateTranscripts.splice(0)) answer();
      settle();
    },
    /** A reply from `runId`, by default the run of the latest line in the thread. */
    reply(id: string, text: string, streaming = false, runId = latestRun()) {
      replies = [...replies.filter((reply) => reply.id !== id), { id, text, streaming, runId }];
      threadChanged();
      settle();
    },
    holdDelivery() {
      thread.delivering = false;
    },
    runStops,
    holds,
    refuseStops(count: number) {
      stopRefusals.left = count;
    },
    /** The run of a line, by default the latest in the thread, is now at `status`, having called `tools` and with `held` sends open. */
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
    /** A line typed rather than spoken: it lands in the thread without the mic. */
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
    /** Starts the oldest sentence the engine was handed. */
    startNext() {
      send({ type: "playback", id: engine.synthesizing[0]!.id, state: "started" });
      settle();
    },
    /** Plays the oldest sentence the engine was handed, start to finish. */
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
  it("sends as soon as Smart Turn calls it done, and logs its latency through the first audio", () => {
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
    expect(voice.logs).toEqual([
      "[voice] turn 1 Smart Turn 0.90 after 0.2 s silence: send",
      "[voice] turn 1 from speech end: decided +200ms (Smart Turn 0.90), transcribed +200ms, sent +200ms, first text +700ms, first audio +700ms",
    ]);
  });

  it("sends at once only from a score of 0.85; below it, waits", () => {
    const voice = call();
    voice.engine.smartTurn = (words) => (words.endsWith("?") ? 0.85 : 0.84);
    voice.talk("What is Home doing?");
    expect(voice.sent).toEqual(["What is Home doing?"]);

    voice.talk("So the deploy");
    expect(voice.sent).toEqual(["What is Home doing?"]);
  });

  it("scores an unfinished pause again every 0.5 s and sends once a score reaches 0.85", () => {
    const voice = call();
    voice.engine.smartTurn = (_words, silenceMs) => (silenceMs >= 1_000 ? 0.9 : 0.3);
    voice.talk("Merge the fork branch");
    voice.wait(900);
    expect(voice.sent).toEqual([]);

    voice.wait(100);
    expect(voice.sent).toEqual(["Merge the fork branch"]);
    expect(voice.logs).toEqual([
      "[voice] turn 1 Smart Turn 0.30 after 0.2 s silence: wait",
      "[voice] turn 1 Smart Turn 0.30 after 0.7 s silence: wait",
      "[voice] turn 1 Smart Turn 0.90 after 1.2 s silence: send",
    ]);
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
    expect(voice.logs).toEqual([
      ...[0.2, 0.7, 1.2, 1.7, 2.2, 2.7, 3.2].map(
        (silence) => `[voice] turn 1 Smart Turn 0.20 after ${silence.toFixed(1)} s silence: wait`,
      ),
      "[voice] turn 1 from speech end: decided +3500ms (Smart Turn 0.20, waited), transcribed +3500ms, sent +3500ms, first text +3500ms, first audio +3500ms",
    ]);
  });

  it("sends at once from the score the send slider says", () => {
    const config = { ...CONFIG, sendScore: 0.6 };
    const unfinished = call({ config });
    unfinished.engine.smartTurn = () => 0.59;
    unfinished.talk("So the deploy");
    expect(unfinished.sent).toEqual([]);

    const done = call({ config });
    done.engine.smartTurn = () => 0.6;
    done.talk("What is Home doing?");
    expect(done.sent).toEqual(["What is Home doing?"]);
  });

  it("waits as long as the wait slider says", () => {
    const voice = call({ config: { ...CONFIG, unfinishedWaitMs: 1_500 } });
    voice.engine.smartTurn = () => 0.2;
    voice.talk("So the deploy, and");
    voice.wait(1_700);
    expect(voice.sent).toEqual([]);

    voice.wait(100);
    expect(voice.sent).toEqual(["So the deploy, and"]);
  });

  it("keeps one turn when he speaks again just inside the wait, though the detector reports it after", () => {
    const voice = call();
    voice.engine.smartTurn = (words) => (words.endsWith("and") ? 0.2 : 0.9);
    voice.talk("Check the deploy and");
    voice.wait(2_900);
    voice.talk("tell me if it passed.");
    expect(voice.sent).toEqual(["Check the deploy and tell me if it passed."]);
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
    expect(voice.logs.filter((line) => line.includes("Smart Turn 0.90"))).toEqual([
      "[voice] turn 1 Smart Turn 0.90 came after the pause ended: ignore",
      "[voice] turn 1 Smart Turn 0.90 came after the pause ended: ignore",
    ]);
  });

  it("keeps one turn when he speaks again in the wait", () => {
    const voice = call();
    voice.engine.smartTurn = (words) => (words.endsWith("and") ? 0.2 : 0.9);
    voice.talk("Check the deploy and");
    voice.wait(1_000);
    voice.talk("tell me if it passed.");
    expect(voice.sent).toEqual(["Check the deploy and tell me if it passed."]);

    voice.wait(3_000);
    expect(voice.sent).toHaveLength(1);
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
    expect(voice.logs).toEqual([
      "[voice] turn 1 Smart Turn 0.90 after 0.2 s silence: send",
      "[voice] turn 1 from speech end: decided +200ms (Smart Turn 0.90), transcribed +200ms, no words",
    ]);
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

  it("drops his line when it could not be queued", () => {
    const voice = call();
    voice.talk("Merge it.");
    voice.send({ type: "sent", ok: false, messageId: "m1" });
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
    expect(voice.state().shown.get("r0")).toEqual({ kind: "cut", heard: 0 });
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

  it("drops speech whose playback never reports back, and listens again", () => {
    const voice = call({ config: { ...CONFIG, voiceBargeIn: false } });
    voice.reply("r1", "This sentence never plays.");
    voice.wait(29_000);
    expect(voice.engine.stops).toEqual([]);

    voice.wait(2_000);
    expect(voice.engine.stops).toHaveLength(1);
    voice.talk("Are you there?");
    expect(voice.said()).toEqual(["Are you there?"]);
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

  it("cues once when it starts listening, and not again after an interruption", () => {
    const voice = call({ models: "missing" });
    expect(voice.engine.readyCues).toBe(0);

    voice.send({ type: "models", state: "ready", part: null, fraction: 1 });
    expect(voice.engine.readyCues).toBe(1);
    voice.send({ type: "interruption", phase: "began" });
    voice.send({ type: "interruption", phase: "ended" });
    expect(voice.engine.readyCues).toBe(1);
  });

  it("waits for microphone access", () => {
    const voice = call({ startError: "permission_denied" });
    expect(voice.state().engine.kind).toBe("micDenied");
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

  it("never repeats a reply after the engine restarts in the same session", () => {
    const first = call();
    first.reply("r1", "Already said.");
    first.playAll();

    const second = call({ previous: first.state() });
    second.reply("r1", "Already said.");
    second.reply("r2", "New.");
    second.playAll();
    expect(second.played).toEqual(["New."]);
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

  it("reads a long reply as more than one chunk", () => {
    expect(CHUNKS.length).toBeGreaterThan(1);
  });

  it("ducks at his voice and stops once it outlasts the confirm; what he says is his next turn", () => {
    const voice = playing();
    voice.send({ type: "route", output: "Receiver" });
    const fromMs = voice.startTalking("Wait, ask Home instead.");
    expect(voice.engine.volume).toBe(0.25);
    voice.wait(200);
    expect(voice.engine.stops).toEqual([]);

    voice.wait(100);
    expect(voice.engine.stops).toEqual([80]);
    const toMs = voice.stopTalking();
    expect(voice.said()).toEqual(["Wait, ask Home instead."]);
    expect(voice.engine.transcribed).toEqual([[fromMs - 400, toMs]]);
    expect(voice.logs).toContain(
      "[voice] interrupt from speech onset: duck +250ms, stop +550ms, on Receiver",
    );

    voice.reply("r1", `${LONG} One more sentence here.`);
    expect(voice.engine.synthesizing).toEqual([]);
    voice.reply("r2", "Asking Home.");
    expect(voice.engine.volume).toBe(1);
    voice.playAll();
    expect(voice.played).toEqual(["Asking Home."]);
  });

  it("plays on at full volume after a blip with no words, replaying nothing", () => {
    const voice = playing();
    voice.startTalking("");
    voice.stopTalking();
    expect(voice.engine.volume).toBe(1);
    expect(voice.engine.stops).toEqual([]);
    expect(voice.logs).toEqual([
      "[voice] interrupt from speech onset: duck +250ms, no words +450ms, on unknown",
    ]);

    voice.wait(3_000);
    voice.playAll();
    expect(voice.played).toEqual(CHUNKS);
    expect(voice.sent).toEqual([]);
    expect(voice.state().turn.live.kind).toBe("idle");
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

  it('stops for "Thanks." said over the agent, and sends it as his turn', () => {
    const voice = playing();
    voice.startTalking("Thanks.");
    voice.wait(300);
    expect(voice.engine.stops).toEqual([80]);
    voice.stopTalking();
    expect(voice.said()).toEqual(["Thanks."]);
  });

  it("stops for a word shorter than the confirm, and sends it", () => {
    const voice = playing();
    voice.startTalking("Stop.");
    voice.stopTalking();
    expect(voice.engine.stops).toEqual([80]);
    expect(voice.said()).toEqual(["Stop."]);
  });

  it("checks noise that runs into words from where the noise began", () => {
    const voice = playing();
    voice.engine.slowParakeet = true;
    const fromMs = voice.startTalking("");
    voice.stopTalking();
    voice.startTalking("Hold on, ask Home.");
    voice.transcriptsArrive();
    expect(voice.engine.stops).toEqual([]);

    voice.wait(300);
    voice.transcriptsArrive();
    expect(voice.engine.stops).toEqual([80]);
    expect(voice.engine.probed.at(-1)![0]).toBe(fromMs - 400);
    voice.stopTalking();
    voice.transcriptsArrive();
    expect(voice.said()).toEqual(["Hold on, ask Home."]);
  });

  it("keeps the duck for a reply that arrives under it", () => {
    const voice = playing();
    voice.startTalking("");
    voice.reply("r2", "Also, Home is idle.");
    expect(voice.engine.volume).toBe(0.25);
  });

  it("takes his voice over the agent's last words as his turn when the agent finishes first", () => {
    const voice = call();
    voice.reply("r1", "Done.");
    voice.startTalking("Thanks, now check the queue.");
    voice.playAll();
    expect(voice.engine.stops).toEqual([]);
    voice.stopTalking();
    expect(voice.sent).toEqual(["Thanks, now check the queue."]);
    expect(voice.logs).toContain(
      "[voice] interrupt from speech onset: duck +250ms, end +250ms, on unknown",
    );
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
    expect(voice.logs).toContain(
      '[voice] gate stop on "Wait, ask" from speech onset: duck +250ms, first words +550ms, asked +650ms, answer +1050ms (400ms)',
    );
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

  it("plays on after a lone word the gate lets pass", () => {
    const voice = playing();
    voice.talk("Okay.");
    voice.verdict("go");
    expect(voice.engine.volume).toBe(1);
    expect(voice.engine.stops).toEqual([]);
    expect(voice.sent).toEqual([]);
  });

  it("never asks about noise with no words", () => {
    const voice = playing();
    voice.startTalking("");
    voice.wait(1_000);
    voice.stopTalking();
    expect(voice.gate.asked).toEqual([]);
    expect(voice.engine.volume).toBe(1);
  });

  it("lets the agent go on while a verdict is late, and a late go changes nothing", () => {
    const voice = playing();
    voice.startTalking("Hold on a second.");
    voice.wait(500);
    voice.wait(1_600);
    expect(voice.logs.some((line) => line.startsWith('[voice] gate timed out on "Hold on"'))).toBe(
      true,
    );
    voice.verdict("go");
    voice.verdict("go");
    voice.stopTalking();
    expect(voice.engine.stops).toEqual([]);
    expect(voice.engine.volume).toBe(1);
  });

  it("stops the agent when a late stop arrives after his voice ended, and his words take the turn", () => {
    const voice = playing();
    voice.startTalking("Hold on.");
    voice.wait(500);
    voice.stopTalking();
    voice.wait(1_600);
    expect(voice.engine.stops).toEqual([]);
    expect(voice.engine.volume).toBe(1);

    voice.verdict("stop");
    expect(voice.engine.stops).toEqual([80]);
    voice.wait(2_000);
    expect(voice.said()).toEqual(["Hold on."]);
    expect(voice.sent[0]).not.toContain("Amar said");
  });

  it("stops the agent when a late stop arrives while he is still talking", () => {
    const voice = playing();
    voice.startTalking("Wait, wait, I need to change that.");
    voice.wait(500);
    voice.wait(1_600);
    expect(voice.engine.stops).toEqual([]);
    voice.verdict("stop");
    expect(voice.engine.stops).toEqual([80]);
    voice.stopTalking();
    voice.wait(2_000);
    expect(voice.said()).toEqual(["Wait, wait, I need to change that."]);
  });

  it("lets the agent go on when the gate fails", () => {
    const voice = playing();
    voice.startTalking("Hold on a second.");
    voice.wait(500);
    voice.verdict(null);
    voice.stopTalking();
    expect(voice.engine.stops).toEqual([]);
    expect(
      voice.logs.some((line) =>
        line.startsWith('[voice] gate failed (socket closed) on "Hold on"'),
      ),
    ).toBe(true);
  });

  it("stops on the first words without asking while the gate is not ready, and logs it", () => {
    const voice = call();
    voice.reply("r1", LONG);
    voice.startNext();
    voice.startTalking("Thanks.");
    voice.wait(300);
    expect(voice.engine.stops).toEqual([80]);
    expect(voice.logs).toContain("[voice] gate not ready: words stop the agent");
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

  it("drops a verdict that comes after the agent finished under his voice", () => {
    const voice = playing();
    voice.startTalking("Sure, and then?");
    voice.wait(500);
    voice.playAll();
    voice.verdict("go");
    voice.stopTalking();
    expect(voice.said()).toEqual(["Sure, and then?"]);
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
    expect(voice.logs).toEqual([
      "[voice] near-silence: peak 0.0015, floor 0.0020, ratio 0.8, starts a turn, dropped",
    ]);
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
    expect(loud.logs).toContain(
      "[voice] near-silence: peak 0.0060, floor 0.0020, ratio 3.0, starts a turn, kept",
    );
    expect(early.logs).toContain(
      "[voice] near-silence: peak 0.0015, floor warming up (0.0 s of 2 s), starts a turn, kept",
    );
  });

  it("stays part of his turn when it comes in one of his pauses", () => {
    const voice = call();
    voice.engine.smartTurn = () => 0.5;
    voice.talk("Let me think", 800, SPEECH_PEAK);
    voice.talk("um", 300, MURMUR_PEAK);
    voice.wait(4_000);

    expect(voice.said()).toEqual(["Let me think um"]);
    expect(voice.logs).toContain(
      "[voice] near-silence: peak 0.0015, floor 0.0020, ratio 0.8, kept",
    );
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
    expect(voice.logs).toContain(
      "[voice] near-silence: peak 0.0015, floor 0.0020, ratio 0.8, over the agent, dropped",
    );
    voice.playAll();
    expect(voice.played).toEqual(CHUNKS);

    voice.talk("What about the deploy?", 800, SPEECH_PEAK);
    expect(voice.sent).toEqual(["What about the deploy?"]);
  });

  it("over the agent, ignores the gate's stop when the voice ended before the gate answered", () => {
    const voice = playing();
    voice.startTalking("Yeah, yeah okay.", MURMUR_PEAK);
    voice.wait(500);
    expect(voice.gate.asked).toEqual(["Yeah, yeah"]);

    voice.stopTalking();
    voice.verdict("stop");
    expect(voice.engine.stops).toEqual([]);
    expect(voice.engine.volume).toBe(1);
    voice.playAll();
    expect(voice.played).toEqual(CHUNKS);
    expect(voice.sent).toEqual([]);
  });

  it("over the agent, keeps a stop the gate gave while the voice went on, but never sends the voice", () => {
    const voice = playing();
    voice.startTalking("Yeah, yeah okay.", MURMUR_PEAK);
    voice.wait(500);
    voice.verdict("stop");
    expect(voice.engine.stops).toEqual([80]);

    voice.stopTalking();
    voice.wait(5_000);
    expect(voice.engine.transcribed).toEqual([]);
    expect(voice.sent).toEqual([]);
    expect(voice.state().shown.get("r1")).toEqual({ kind: "cut", heard: 0 });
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

  it("hangs up at once when the voice can't speak the goodbye", () => {
    const voice = call({ startError: "permission_denied" });
    voice.type("I'm done.");
    voice.reply("r1", "Bye, Amar. [end call]");
    expect(voice.engine.hangUps).toBe(1);
  });

  it("hangs up on the agent's marker whatever Amar's line said", () => {
    const voice = call();
    voice.talk("But it doesn't have any context. Anyway. Yeah, let's close the pause.");
    voice.reply("r1", "Bye, Amar. [end call]");
    voice.playAll();
    expect(voice.engine.hangUps).toBe(1);
  });

  it("ignores a marker anywhere but the very end of the reply", () => {
    const voice = call();
    voice.talk("Bye.");
    voice.reply("r1", "Bye. [end call] Anything else before you go?");
    voice.playAll();
    expect(voice.played).toEqual(["Bye. Anything else before you go?"]);
    expect(voice.engine.hangUps).toBe(0);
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
    expect(voice.state().shown.get("r1")).toBeUndefined();

    const [first, second] = voice.engine.synthesizing;
    voice.send({ type: "playback", id: first!.id, state: "started" });
    expect(voice.state().shown.get("r1")).toEqual({ kind: "spoken", text: ONE });
    voice.send({ type: "playback", id: first!.id, state: "finished" });
    voice.send({ type: "playback", id: second!.id, state: "started" });
    expect(voice.state().shown.get("r1")).toEqual({ kind: "spoken", text: REPLY });
    voice.send({ type: "playback", id: second!.id, state: "finished" });
    expect(voice.state().shown.get("r1")).toEqual({ kind: "whole" });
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

    expect(voice.state().shown.get("r1")).toEqual({ kind: "cut", heard: 1 });
  });

  it("cuts a reply with nothing heard when it is cut off before it plays a word", () => {
    const voice = call();
    voice.reply("r1", REPLY);
    voice.startTalking("Wait.");
    voice.wait(300);
    expect(voice.state().shown.get("r1")).toEqual({ kind: "cut", heard: 0 });
  });

  it("cuts a reply the voice couldn't play, and logs it", () => {
    const voice = call();
    voice.reply("r1", REPLY);
    const [first] = voice.engine.synthesizing;
    voice.send({ type: "playback", id: first!.id, state: "stopped" });
    voice.send({ type: "speakFailed", id: first!.id, code: "synth_failed" });

    expect(voice.state().shown.get("r1")).toEqual({ kind: "cut", heard: 0 });
    expect(voice.logs).toContain(
      `[voice] couldn't play ${first!.id} (synth_failed); showing the reply as text`,
    );
    voice.playAll();
    expect(voice.state().shown.get("r1")).toEqual({ kind: "cut", heard: 0 });
    voice.send({ type: "error", code: "engine_restart_failed", message: "gone" });
    expect(voice.state().shown.get("r1")).toEqual({ kind: "cut", heard: 0 });
  });

  it("shows replies whole while the voice can't speak them", () => {
    const voice = call({ models: "missing" });
    voice.reply("r1", "Hi. Home is idle.");
    expect(voice.state().shown.get("r1")).toEqual({ kind: "whole" });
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

  it("sends a line plainly when every reply played", () => {
    const voice = call();
    voice.reply("r1", ONE);
    voice.playAll();
    voice.talk("Okay.");
    expect(voice.sent).toEqual(["Okay."]);
  });
});

describe("Home's news", () => {
  const NEWS = "[Home update] Home replied: PR 43 merged.";

  it("goes to the agent at once when the call is quiet", () => {
    const voice = call();
    voice.send({ type: "news", text: NEWS });
    expect(voice.news).toEqual([NEWS]);
  });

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

    voice.send({ type: "working", working: true });
    voice.reply("r1", ONE, true);
    expect(voice.news).toEqual([]);

    voice.reply("r1", `${ONE} ${TWO}`);
    voice.send({ type: "working", working: false });
    voice.playNext();
    expect(voice.news).toEqual([]);
    voice.playAll();
    expect(voice.played).toEqual([ONE, TWO]);
    expect(voice.news).toEqual([NEWS]);
  });

  it("waits out an agent turn that says nothing, such as a send to Home", () => {
    const voice = call();
    voice.send({ type: "working", working: true });
    voice.send({ type: "news", text: NEWS });
    expect(voice.news).toEqual([]);

    voice.send({ type: "working", working: false });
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

describe("the sent ring", () => {
  it("rings at its event, quieter over the agent's speech or Amar's voice, and is logged", () => {
    const voice = call();
    voice.send({ type: "cue", sound: "sent" });
    expect(voice.engine.chimes).toEqual(["sent"]);

    voice.reply("r1", ONE);
    voice.send({ type: "cue", sound: "sent" });
    expect(voice.engine.chimes).toEqual(["sent", "sent (soft)"]);

    voice.playAll();
    voice.startTalking("And PR 44?");
    voice.send({ type: "cue", sound: "sent" });
    expect(voice.engine.chimes).toEqual(["sent", "sent (soft)", "sent (soft)"]);
    expect(voice.logs).toEqual([
      "[voice] sent ring",
      "[voice] sent ring, quieter: agent speaking",
      "[voice] sent ring, quieter: Amar talking",
    ]);
  });

  it("ring once per event, never held for later", () => {
    const voice = call();
    voice.reply("r1", ONE);
    voice.send({ type: "cue", sound: "sent" });
    voice.send({ type: "cue", sound: "sent" });
    voice.playAll();
    expect(voice.engine.chimes).toEqual(["sent (soft)", "sent (soft)"]);
  });

  it("skip a ring while the voice is paused for another app", () => {
    const voice = call();
    voice.send({ type: "interruption", phase: "began" });
    voice.send({ type: "cue", sound: "sent" });
    voice.send({ type: "interruption", phase: "ended" });
    expect(voice.engine.chimes).toEqual([]);
    expect(voice.logs).toContain("[voice] sent ring skipped: voice interrupted");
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

    voice.send({ type: "connection", online: true });
    voice.playAll();
    expect(voice.played.at(-1)).toBe("I'm back online.");
    expect([...voice.state().shown.keys()]).toEqual(["r1"]);
    expect(voice.sent).toEqual([]);
  });

  it("says nothing for a blip, and nothing about being back when it never said it was gone", () => {
    const voice = call();
    voice.send({ type: "connection", online: false });
    voice.wait(1_000);
    voice.send({ type: "connection", online: true });
    voice.wait(5_000);
    expect(voice.engine.synthesizing).toEqual([]);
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
  });
});

describe("Amar goes on before the reply plays or its run ends", () => {
  const SENT = 't3_home_send with {"message":"Amar (voice): Has PR 43 merged?"}';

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
    expect(voice.state().shown.get("r1")).toEqual({ kind: "cut", heard: 0 });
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
    expect(voice.logs).toContain(
      "[voice] hold capped at 3000ms: no words yet, his voice goes on as his turn",
    );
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
    expect(voice.logs).toContain("[voice] hold capped at 3000ms: words stop the agent");
  });

  it("tells the agent a send its stopped run had held never reached Home", () => {
    const voice = call({ gate: true });
    voice.talk("Ask Home whether PR 43 merged");
    voice.run("running");

    voice.startTalking("No, don't ask Home.");
    voice.run("running", [], "m1", [SENT]);
    voice.wait(300);
    voice.verdict("stop");
    voice.stopTalking();

    expect(voice.sent.at(-1)).toBe(
      `[Voice note] Amar kept talking before your reply to his line finished, so it was stopped. Its ${SENT} was held while he spoke and never reached Home.\n\nAsk Home whether PR 43 merged No, don't ask Home.`,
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

  it("holds nothing while he stays quiet", () => {
    const voice = call({ gate: true });
    voice.talk("Ask Home whether PR 43 merged");
    voice.run("running", [SENT]);
    voice.reply("r1", "Asking Home.");
    voice.playAll();
    voice.run("completed", [SENT]);

    expect(voice.holds).toEqual([]);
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
    expect(voice.logs).toContain(
      "[voice] Amar went on while the agent's run was still going: recalled his line",
    );
  });

  it("tells the agent a relay its stopped run already made while the voice played", () => {
    const voice = call();
    voice.talk("Ask Home whether PR 43 merged");
    voice.run("running");
    voice.reply("r1", "Asking Home.");
    voice.playNext();
    voice.run("running", [SENT]);

    voice.talk("No wait, PR 44.");

    expect(voice.sent.at(-1)).toBe(
      `[Voice note] Amar kept talking before your reply to his line finished, so it was stopped, but that turn had already called ${SENT}.\n\nAsk Home whether PR 43 merged No wait, PR 44.`,
    );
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

  it("leaves talking over the voice alone without barge-in, even while the run still goes", () => {
    const voice = call({ config: { ...CONFIG, voiceBargeIn: false } });
    voice.talk("What is Home doing?");
    voice.run("running");
    voice.reply("r1", `${ONE} ${TWO}`, true);
    voice.startNext();

    voice.startTalking("Asking Home.");

    expect(voice.runStops).toEqual([]);
    expect(voice.engine.stops).toEqual([]);
  });

  it("asks a refused stop again every 0.5 s while the run stays open, at most 8 times", () => {
    const voice = call();
    voice.refuseStops(Number.POSITIVE_INFINITY);
    voice.talk("Ask Home whether PR 43");
    voice.run("running");
    voice.startTalking("merged.");
    voice.wait(300);
    expect(voice.runStops).toHaveLength(1);

    voice.wait(400);
    expect(voice.runStops).toHaveLength(1);
    voice.wait(100);
    expect(voice.runStops).toHaveLength(2);
    expect(voice.logs).toContain("[voice] stopping the recalled line's run (running, ask 2 of 8)");

    voice.stopTalking();
    voice.wait(5_000);
    expect(voice.runStops).toHaveLength(8);
    expect(voice.runStops.every((stop) => stop.runId === "run-m1" && !stop.queued)).toBe(true);
    expect(needsTicks(voice.state())).toBe(false);
  });

  it("asks again when the run moves, even after its refused retries ran out", () => {
    const voice = call();
    voice.refuseStops(8);
    voice.talk("Ask Home whether PR 43");
    voice.run("queued");
    voice.talk("merged.");
    voice.wait(5_000);
    expect(voice.runStops).toHaveLength(8);

    voice.run("running", [], "m1");

    expect(voice.runStops.at(-1)).toEqual({ runId: "run-m1", queued: false });
    expect(voice.runStops).toHaveLength(9);
  });

  it("without barge-in, holds when he talks while the voice is quiet and the run still goes", () => {
    const voice = call({ config: { ...CONFIG, voiceBargeIn: false } });
    voice.talk("Ask Home whether PR 43 merged");
    voice.run("running");
    voice.reply("r1", "Asking Home.");
    voice.playNext();

    voice.startTalking("No, don't.");
    expect(voice.holds).toEqual([true]);
    voice.wait(300);

    expect(voice.runStops).toEqual([{ runId: "run-m1", queued: false }]);
  });

  it("stops asking once a retried stop is accepted, while the run winds down", () => {
    const voice = call();
    voice.refuseStops(1);
    voice.talk("Ask Home whether PR 43");
    voice.run("running");
    voice.talk("merged.");
    voice.wait(2_000);

    expect(voice.runStops).toHaveLength(2);
    expect(needsTicks(voice.state())).toBe(false);
  });

  it("never asks an accepted stop again while the run is still winding down", () => {
    const voice = call();
    voice.talk("Ask Home whether PR 43");
    voice.run("running");
    voice.talk("merged.");
    voice.wait(2_000);

    expect(voice.runStops).toHaveLength(1);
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
    expect(voice.logs).toContain(
      "[voice] recalled line goes out again, alone: his turn was dropped",
    );
  });

  it("sends his first line alone when the call screen remounts mid-turn", () => {
    const before = call();
    before.talk("What is Home doing?");
    before.run("running");
    before.startTalking("and");
    before.wait(300);

    const after = call({ previous: before.state() });

    expect(after.said()).toEqual(["What is Home doing?"]);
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
