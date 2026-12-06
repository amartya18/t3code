import { describe, expect, it } from "vite-plus/test";

import {
  bargeIn,
  EMPTY_SPEECH_QUEUE,
  enqueue,
  isSpeaking,
  onPlayback,
  type SpeechItem,
  type SpeechQueue,
} from "./speechQueue";

function engine() {
  let queue: SpeechQueue = EMPTY_SPEECH_QUEUE;
  let synthesizing: string[] = [];
  const played: string[] = [];
  const handed = (speak: ReadonlyArray<SpeechItem>) => {
    synthesizing = [...synthesizing, ...speak.map((item) => item.id)];
  };
  return {
    played,
    queue: () => queue,
    synthesizing: () => synthesizing,
    add(id: string, revision = queue.revision) {
      const step = enqueue(queue, { id, text: `text of ${id}`, revision });
      queue = step.queue;
      handed(step.speak);
    },
    finishNext() {
      const [id] = synthesizing;
      if (id === undefined) return;
      synthesizing = synthesizing.slice(1);
      played.push(id);
      queue = onPlayback(queue, { id, state: "started" }).queue;
      const step = onPlayback(queue, { id, state: "finished" });
      queue = step.queue;
      handed(step.speak);
    },
    playAll() {
      while (synthesizing.length > 0) this.finishNext();
    },
    bargeIn() {
      queue = bargeIn(queue);
      synthesizing = [];
    },
  };
}

describe("speech queue", () => {
  it("plays items in the order they arrive", () => {
    const voice = engine();
    for (const id of ["f1", "f2", "f3", "f4", "f5"]) voice.add(id);
    voice.playAll();
    expect(voice.played).toEqual(["f1", "f2", "f3", "f4", "f5"]);
    expect(isSpeaking(voice.queue())).toBe(false);
  });

  it("hands the engine only a few items ahead", () => {
    const voice = engine();
    for (const id of ["f1", "f2", "f3", "f4", "f5"]) voice.add(id);
    expect(voice.synthesizing()).toEqual(["f1", "f2", "f3"]);
  });

  it("drops queued items on a barge-in", () => {
    const voice = engine();
    for (const id of ["f1", "f2", "f3", "f4", "f5"]) voice.add(id);
    voice.finishNext();

    voice.bargeIn();
    expect(isSpeaking(voice.queue())).toBe(false);
    voice.add("next");
    voice.playAll();
    expect(voice.played).toEqual(["f1", "next"]);
  });

  it("never speaks an item that arrives late with a stale revision", () => {
    const voice = engine();
    voice.add("f1");
    const replyRevision = voice.queue().revision;
    voice.bargeIn();

    voice.add("f2-late", replyRevision);
    voice.add("next-reply");
    voice.playAll();
    expect(voice.played).toEqual(["next-reply"]);
  });

  it("ignores playback events for items it no longer holds", () => {
    const voice = engine();
    voice.add("f1");
    voice.bargeIn();
    voice.add("f2");

    const step = onPlayback(voice.queue(), { id: "f1", state: "stopped" });
    expect(step.queue).toEqual(voice.queue());
    expect(step.speak).toEqual([]);
  });
});
