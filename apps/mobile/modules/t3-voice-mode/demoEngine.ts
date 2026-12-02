import type { EventSubscription } from "expo";

import type { SpeechItem, VoiceEngine, VoiceEngineEvents } from "./index";

/**
 * Evidence harness only (never merged into a variant): a scripted caller for the Android emulator,
 * which has no native voice. It drives the real speech driver with mic levels, detector events and
 * transcripts, and plays the agent's speech on a timer, so every call state shows on screen.
 */

type Listener = (event: never) => void;

const WINDOW_MS = 32;
const ROOM = 0.002;
const DETECT_MS = 150;
const SILENCE_MS = 220;
const TRANSCRIBE_MS = 650;
/** Words heard over the agent come back slowly, so the ducked state stays on screen to capture. */
const PROBE_MS = 1_600;
const SYNTH_MS = 300;
const MS_PER_WORD = 300;

export const DEMO_LINES = {
  first: "What's the tallest mountain in Africa?",
  over: "Actually, ask Home how many threads are running right now.",
  bye: "Great, thanks. That's all, bye.",
} as const;

export function createDemoEngine(): VoiceEngine {
  const listeners = new Map<string, Set<Listener>>();
  const emit = <K extends keyof VoiceEngineEvents>(event: K, payload: VoiceEngineEvents[K]) => {
    for (const listener of listeners.get(event) ?? []) (listener as (e: typeof payload) => void)(payload);
  };
  const now = () => performance.now();

  let muted = false;
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const segments: Array<{ fromMs: number; toMs: number; text: string }> = [];
  let talking: { fromMs: number; text: string } | null = null;
  const spoken: string[] = [];
  let playing: { id: string; startedAtMs: number; timer: ReturnType<typeof setTimeout> } | null =
    null;
  const queue: SpeechItem[] = [];
  let lastSpeechAtMs = now();

  let micTimer: ReturnType<typeof setInterval> | undefined;
  const hear = () => {
    const atMs = now();
    if (muted) return;
    let level = ROOM * (0.7 + 0.6 * random());
    if (talking !== null) {
      const t = (atMs - talking.fromMs) / 1000;
      const syllable = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4.2 * t + random());
      level = 0.03 + 0.17 * syllable * (0.6 + 0.4 * random());
    }
    emit("micLevel", { level, atMs });
  };

  const playNext = () => {
    if (playing !== null || queue.length === 0) return;
    const item = queue.shift()!;
    const words = item.text.split(/\s+/).length;
    const startedAtMs = now();
    emit("playback", { id: item.id, state: "started" });
    spoken.push(item.text);
    lastSpeechAtMs = startedAtMs;
    playing = {
      id: item.id,
      startedAtMs,
      timer: setTimeout(
        () => {
          playing = null;
          lastSpeechAtMs = now();
          emit("playback", { id: item.id, state: "finished" });
          playNext();
        },
        Math.max(1200, words * MS_PER_WORD),
      ),
    };
  };

  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const until = async (check: () => boolean, timeoutMs = 120_000) => {
    const deadline = now() + timeoutMs;
    while (!check() && now() < deadline) await wait(100);
  };

  let mutedMidLine = false;
  const say = async (text: string): Promise<void> => {
    await until(() => !muted);
    mutedMidLine = false;
    const fromMs = now();
    talking = { fromMs, text };
    await wait(DETECT_MS);
    emit("vad", { speaking: true, probability: 0.92, level: 0.12, atMs: fromMs });
    await wait(Math.max(900, text.split(/\s+/).length * 330) - DETECT_MS);
    const toMs = now();
    talking = null;
    segments.push({ fromMs, toMs, text });
    await wait(SILENCE_MS);
    emit("vad", { speaking: false, probability: 0.05, level: ROOM, atMs: toMs });
    if (mutedMidLine) {
      await wait(1_500);
      return say(text);
    }
  };

  const script = async () => {
    await wait(3_000);
    await say(DEMO_LINES.first);
    await until(() => playing !== null && now() - playing.startedAtMs > 1_800);
    await say(DEMO_LINES.over);
    await until(() => spoken.some((text) => /home (says|found|reports)/i.test(text)), 180_000);
    await until(() => playing === null && queue.length === 0 && now() - lastSpeechAtMs > 2_500);
    await say(DEMO_LINES.bye);
  };

  return {
    configure: async () => {},
    modelStatus: async () => ({ state: "ready", bytesOnDisk: 0 }),
    downloadModels: async () => {},
    deleteModels: async () => {},
    prepare: async () => ({ loadMs: {} }),
    start: async () => {
      micTimer = setInterval(hear, WINDOW_MS);
      void script();
    },
    stop: async () => {
      clearInterval(micTimer);
    },
    setMuted: (next) => {
      muted = next;
      if (next && talking !== null) mutedMidLine = true;
      if (next) emit("micLevel", { level: 0, atMs: now() });
    },
    setSpeaker: () => {},
    playChime: () => wait(400),
    setVocabulary: async () => {},
    transcribe: async (fromMs, toMs) => {
      await wait(talking === null ? TRANSCRIBE_MS : PROBE_MS);
      const heard = [...segments, ...(talking === null ? [] : [{ ...talking, toMs: now() }])]
        .filter((segment) => segment.fromMs < toMs && segment.toMs > fromMs)
        .map((segment) => segment.text)
        .join(" ");
      return { text: heard };
    },
    turnScore: async () => {
      await wait(80);
      return { probability: 0.95 };
    },
    speak: async (item) => {
      await wait(SYNTH_MS);
      queue.push(item);
      playNext();
    },
    duck: () => {},
    stopSpeech: () => {
      const stopped = [...(playing === null ? [] : [playing.id]), ...queue.map((item) => item.id)];
      if (playing !== null) clearTimeout(playing.timer);
      playing = null;
      queue.length = 0;
      lastSpeechAtMs = now();
      for (const id of stopped) emit("playback", { id, state: "stopped" });
    },
    selfTest: async () => "demo",
    addListener: (event, listener): EventSubscription => {
      const set = listeners.get(event) ?? new Set<Listener>();
      listeners.set(event, set);
      set.add(listener as Listener);
      return { remove: () => set.delete(listener as Listener) };
    },
  };
}
