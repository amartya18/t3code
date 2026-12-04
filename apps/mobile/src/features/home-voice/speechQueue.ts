export type SpeechSource = "front" | "home";

export interface SpeechItem {
  readonly id: string;
  readonly text: string;
  readonly source: SpeechSource;
  readonly revision: number;
}

export interface SpeechQueue {
  readonly revision: number;
  readonly sent: ReadonlyArray<SpeechItem>;
  readonly waiting: ReadonlyArray<SpeechItem>;
}

export interface SpeechQueueStep {
  readonly queue: SpeechQueue;
  readonly speak: ReadonlyArray<SpeechItem>;
}

export type PlaybackEvent = {
  readonly id: string;
  readonly state: "started" | "finished" | "stopped";
};

export const EMPTY_SPEECH_QUEUE: SpeechQueue = { revision: 0, sent: [], waiting: [] };

/** Paradee voices one clip per call, so the engine synthesizes this many ahead to avoid gaps. */
const LOOKAHEAD = 3;

export function enqueue(queue: SpeechQueue, item: SpeechItem): SpeechQueueStep {
  if (item.revision < queue.revision) return { queue, speak: [] };
  const firstFront = queue.waiting.findIndex((waiting) => waiting.source === "front");
  const at = item.source === "home" && firstFront !== -1 ? firstFront : queue.waiting.length;
  return fill({
    ...queue,
    waiting: [...queue.waiting.slice(0, at), item, ...queue.waiting.slice(at)],
  });
}

export function onPlayback(queue: SpeechQueue, event: PlaybackEvent): SpeechQueueStep {
  if (event.state === "started") return { queue, speak: [] };
  return fill({ ...queue, sent: queue.sent.filter((item) => item.id !== event.id) });
}

export function bargeIn(queue: SpeechQueue): {
  readonly queue: SpeechQueue;
  readonly stop: ReadonlyArray<string>;
} {
  return {
    queue: { revision: queue.revision + 1, sent: [], waiting: [] },
    stop: queue.sent.map((item) => item.id),
  };
}

export function isSpeaking(queue: SpeechQueue): boolean {
  return queue.sent.length > 0;
}

function fill(queue: SpeechQueue): SpeechQueueStep {
  const room = Math.max(0, LOOKAHEAD - queue.sent.length);
  const speak = queue.waiting.slice(0, room);
  return {
    queue: { ...queue, sent: [...queue.sent, ...speak], waiting: queue.waiting.slice(room) },
    speak,
  };
}
