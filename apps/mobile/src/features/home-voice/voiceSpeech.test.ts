import { describe, expect, it } from "vite-plus/test";

import { speechChunks } from "./speakable";
import { withoutVoiceNote } from "./voiceNote";
import {
  needsTicks,
  openVoiceSpeech,
  stepVoiceSpeech,
  THINKING_FILLERS,
  type AgentReply,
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
  voiceBargeIn: true,
  fillers: [],
};
const { minSpeechMs, minSilenceMs } = CONFIG.vad;

/** The engine keeps its own clock; times it reports must come back to it unchanged. */
const ENGINE_CLOCK_AHEAD_MS = 7_000_000;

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
  };
  const answers: Array<() => void> = [];
  const lateTranscripts: Array<() => void> = [];
  const lateScores: Array<() => void> = [];
  let talking: { readonly fromMs: number; readonly text: string } | null = null;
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
  };
  const sent: string[] = [];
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
        const text = [wordsBetween(fromMs, toMs), onNow ? talking!.text : ""].join(" ");
        const answer = () => send({ type: "probed", speechMs, toMs, text });
        (engine.slowParakeet ? lateTranscripts : answers).push(answer);
        return;
      }
      case "send":
        sent.push(effect.text);
        if (thread.delivering) land(effect.messageId, effect.text);
        else thread.held.push({ messageId: effect.messageId, text: effect.text });
        answers.push(() => send({ type: "sent", ok: true, messageId: effect.messageId }));
        return;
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
        engine.chimes.push(effect.sound);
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
      if (needsTicks(state, options.config ?? CONFIG)) send({ type: "tick" });
      settle();
    }
  };

  const land = (messageId: string, text: string) => {
    thread.landed.add(messageId);
    thread.lines.push(text);
  };

  const threadChanged = () =>
    send({
      type: "thread",
      replies,
      userMessageIds: new Set(thread.landed),
    });

  /** He starts talking now; the detector reports it once the voice has held long enough. */
  const startTalking = (text: string) => {
    const fromMs = engineNow();
    talking = { fromMs, text };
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
    send({ type: "vad", speaking: false, speechMs: toMs });
    settle();
    return toMs;
  };

  apply(openVoiceSpeech(options.previous ?? null));
  settle();

  return {
    engine,
    sent,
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
    /** He says `text` for `ms`; returns when the speech really started and ended, on the engine's clock. */
    talk(text: string, ms = 800) {
      const fromMs = startTalking(text);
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
    reply(id: string, text: string, streaming = false) {
      replies = [...replies.filter((reply) => reply.id !== id), { id, text, streaming }];
      threadChanged();
      settle();
    },
    holdDelivery() {
      thread.delivering = false;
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
    expect(needsTicks(voice.state(), CONFIG)).toBe(false);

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
  it("holds a reply that arrives while Amar talks, and plays it once his turn is sent", () => {
    const voice = call();
    voice.startTalking("What is Home doing?");
    voice.reply("r0", "Hi again.");
    expect(voice.engine.synthesizing).toEqual([]);

    voice.stopTalking();
    expect(voice.sent).toEqual(["What is Home doing?"]);
    voice.playAll();
    expect(voice.played).toEqual(["Hi again."]);
  });

  it("still plays the answer to a line Amar followed up on, then the answer to his follow-up", () => {
    const voice = call();
    voice.talk("What is Home doing?");

    voice.startTalking("And PR 43?");
    voice.reply("r1", "Home is checking three threads.", true);
    voice.holdDelivery();
    voice.stopTalking();
    voice.reply("r1", "Home is checking three threads. One is waiting on you.");
    voice.deliver();
    voice.reply("r2", "PR 43 merged.");
    voice.playAll();
    expect(voice.played).toEqual([
      "Home is checking three threads.",
      "One is waiting on you.",
      "PR 43 merged.",
    ]);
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

describe("Home's cues", () => {
  it("wait for a quiet moment and play once", () => {
    const voice = call();
    voice.reply("r1", ONE);
    voice.send({ type: "cue", sound: "sent" });
    voice.send({ type: "cue", sound: "sent" });
    expect(voice.engine.chimes).toEqual([]);

    voice.playAll();
    expect(voice.engine.chimes).toEqual(["sent"]);

    voice.startTalking("And PR 44?");
    voice.send({ type: "cue", sound: "answered" });
    expect(voice.engine.chimes).toEqual(["sent"]);
    voice.stopTalking();
    voice.wait(1_000);
    expect(voice.engine.chimes).toEqual(["sent", "answered"]);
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

describe("thinking fillers", () => {
  const FILLED: VoiceSpeechConfig = { ...CONFIG, fillers: THINKING_FILLERS };
  const LOST = "I've lost the connection to the server.";
  const untilAfterSpeech = (voice: ReturnType<typeof call>, ms: number) =>
    voice.wait(ms - minSilenceMs);

  it("says a word past 2.5 s of silence and asks for a moment only past 6 s", () => {
    const voice = call({ config: FILLED });
    voice.talk("What providers offer Mac cloud builds?");
    untilAfterSpeech(voice, 2_400);
    expect(voice.engine.synthesizing).toEqual([]);
    voice.wait(200);
    voice.playAll();
    voice.wait(3_300);
    voice.playAll();
    expect(voice.played).toEqual(["Okay."]);

    voice.wait(200);
    voice.playAll();
    voice.reply("r1", "MacinCloud and Scaleway are the main options.");
    voice.wait(400);
    voice.playAll();
    expect(voice.played).toEqual([
      "Okay.",
      "One moment.",
      "MacinCloud and Scaleway are the main options.",
    ]);
    expect(voice.logs).toContain(`[voice] turn 1 filler "Okay." at +2500ms`);
  });

  it("says nothing when the answer's words come before 2.5 s", () => {
    const voice = call({ config: FILLED });
    voice.talk("What is Home doing?");
    untilAfterSpeech(voice, 2_400);
    voice.reply("r1", "Home is idle.");
    voice.wait(8_000);
    voice.playAll();

    expect(voice.played).toEqual(["Home is idle."]);
    expect(needsTicks(voice.state(), FILLED)).toBe(false);
  });

  it("says nothing once the answer has words, before its first sentence is whole", () => {
    const voice = call({ config: FILLED });
    voice.talk("What is Home doing?");
    untilAfterSpeech(voice, 2_000);
    voice.reply("r1", "Home is", true);
    voice.wait(8_000);

    expect(voice.engine.synthesizing).toEqual([]);
  });

  it("says nothing when switched off", () => {
    const voice = call();
    voice.talk("What is Home doing?");
    voice.wait(8_000);

    expect(voice.engine.synthesizing).toEqual([]);
    expect(needsTicks(voice.state(), CONFIG)).toBe(false);
  });

  it("holds an answer ready as a filler ends for a 0.4 s beat", () => {
    const voice = call({ config: FILLED });
    voice.talk("What is Home doing?");
    untilAfterSpeech(voice, 2_500);
    expect(voice.engine.synthesizing.map((item) => item.text)).toEqual(["Okay."]);

    voice.startNext();
    voice.reply("r1", "Home is idle.");
    voice.playNext();
    voice.wait(300);
    expect(voice.engine.synthesizing).toEqual([]);
    voice.wait(100);
    expect(voice.engine.synthesizing.map((item) => item.text)).toEqual(["Home is idle."]);
  });

  it("skips to the latest stage due when the line is sent late", () => {
    const voice = call({ config: FILLED });
    voice.engine.slowParakeet = true;
    voice.talk("Why did the build fail?");
    untilAfterSpeech(voice, 6_500);
    expect(voice.engine.synthesizing).toEqual([]);

    voice.transcriptsArrive();
    voice.wait(100);
    voice.playAll();
    expect(voice.played).toEqual(["One moment."]);
  });

  it("after a slow decision, spaces the second filler 3.5 s from the first", () => {
    const voice = call({ config: FILLED });
    voice.engine.smartTurn = (_words, silenceMs) => (silenceMs >= 3_000 ? 0.9 : 0.3);
    voice.talk("Okay so the Mac");
    untilAfterSpeech(voice, 3_600);
    voice.playAll();
    expect(voice.played).toEqual(["Okay."]);

    voice.wait(3_000);
    voice.playAll();
    expect(voice.played).toEqual(["Okay."]);
    voice.wait(600);
    voice.playAll();
    expect(voice.played).toEqual(["Okay.", "One moment."]);
  });

  it("varies each stage's word from one turn to the next", () => {
    const voice = call({ config: FILLED });
    for (const [index, line] of ["First?", "Second?", "Third?", "Fourth?"].entries()) {
      voice.talk(line);
      untilAfterSpeech(voice, 2_500);
      voice.playAll();
      voice.reply(`r${index}`, "Done.");
      voice.wait(400);
      voice.playAll();
    }

    expect(voice.played.filter((line) => line !== "Done.")).toEqual([
      "Okay.",
      "Right.",
      "Sure.",
      "Okay.",
    ]);
  });

  it("never plays while Amar talks", () => {
    const voice = call({ config: FILLED });
    voice.talk("What is Home doing?");
    untilAfterSpeech(voice, 2_000);
    voice.startTalking("And while you're at it, check the build on PR 43 for me please.");
    voice.wait(5_000);

    expect(voice.engine.synthesizing).toEqual([]);
  });

  it("stays quiet once a reply held while Amar talked has arrived", () => {
    const voice = call({ config: FILLED });
    voice.engine.smartTurn = () => 0.3;
    voice.talk("What is Home doing?");
    voice.scoresArrive();
    voice.wait(3_000);
    voice.startTalking("Hmm.");
    voice.reply("r1", "Home is idle.");
    voice.wait(400);
    voice.send({ type: "muted", muted: true });
    voice.send({ type: "muted", muted: false });
    voice.wait(100);
    voice.playAll();
    voice.wait(8_000);
    voice.playAll();

    expect(voice.played).toEqual(["Home is idle."]);
  });

  it("stays quiet once a Home sound has come, and never plays over one", () => {
    const early = call({ config: FILLED });
    early.talk("Ask Home about PR 43.");
    untilAfterSpeech(early, 1_500);
    early.send({ type: "cue", sound: "sent" });
    early.wait(8_000);
    expect(early.engine.chimes).toEqual(["sent"]);
    expect(early.engine.synthesizing).toEqual([]);

    const late = call({ config: FILLED });
    late.talk("Ask Home about PR 43.");
    untilAfterSpeech(late, 2_500);
    late.send({ type: "cue", sound: "sent" });
    expect(late.engine.chimes).toEqual([]);
    late.playAll();
    expect(late.engine.chimes).toEqual(["sent"]);
    late.wait(8_000);
    late.playAll();
    expect(late.played).toEqual(["Okay."]);
  });

  it("stays quiet once the server is lost, and never plays over the warning", () => {
    const voice = call({ config: FILLED });
    voice.talk("What is Home doing?");
    untilAfterSpeech(voice, 1_000);
    voice.send({ type: "connection", online: false });
    voice.wait(4_000);
    voice.playAll();
    voice.send({ type: "connection", online: true });
    voice.playAll();
    voice.wait(8_000);
    voice.playAll();

    expect(voice.played).toEqual([LOST, "I'm back online."]);
  });

  it("says nothing on a turn sent while the server is gone", () => {
    const voice = call({ config: FILLED });
    voice.send({ type: "connection", online: false });
    voice.talk("What is Home doing?");
    voice.wait(8_000);
    voice.playAll();
    voice.wait(8_000);
    voice.playAll();

    expect(voice.played).toEqual([LOST]);
  });

  it("is never noted as unheard, in the transcript or to the agent", () => {
    const voice = call({ config: FILLED });
    voice.talk("What is Home doing?");
    untilAfterSpeech(voice, 2_500);
    voice.startNext();
    voice.talk("Actually, never mind.");
    voice.reply("r1", "Okay, dropping it.");
    voice.playAll();

    expect(voice.engine.stops).toHaveLength(1);
    expect(voice.sent).toEqual(["What is Home doing?", "Actually, never mind."]);
    expect([...voice.state().shown.keys()]).toEqual(["r1"]);
    expect(voice.state().shown.get("r1")).toEqual({ kind: "whole" });
  });
});
