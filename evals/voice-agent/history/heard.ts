// @effect-diagnostics nodeBuiltinImport:off - loads the phone's speech code into a plain script.
import * as NodeModule from "node:module";
import { thinkingIsReply, type Block, type Sample } from "../grade.ts";

// The phone's code imports without extensions, as Metro allows; Node needs the `.ts`.
NodeModule.registerHooks({
  resolve: (specifier, context, nextResolve) => {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

interface PhoneThread {
  readonly messages: ReadonlyArray<{
    readonly id: string;
    readonly role: "assistant";
    readonly text: string;
    readonly streaming: false;
    readonly runId: string;
  }>;
  readonly runs: ReadonlyArray<{
    readonly id: string;
    readonly userMessageId: string;
    readonly status: "completed";
  }>;
  readonly turnItems: ReadonlyArray<
    | {
        readonly type: "assistant_message";
        readonly runId: string;
        readonly ordinal: number;
        readonly messageId: string;
      }
    | {
        readonly type: "dynamic_tool";
        readonly runId: string;
        readonly ordinal: number;
        readonly toolName: string;
        readonly status: "completed";
        readonly input: object;
      }
  >;
}

// Not a literal, so the eval's typecheck doesn't pull in the phone's React Native types.
const phoneModule = new URL(
  "../../../apps/mobile/src/features/home-voice/voiceThreadEvent.ts",
  import.meta.url,
).href;
const { threadEvent } = (await import(phoneModule)) as {
  readonly threadEvent: (thread: PhoneThread) => {
    readonly replies: ReadonlyArray<{ readonly id: string }>;
  };
};

const RUN = "run-1";

/** The turn as Amar hears it: replies the phone speaks once the run ends, and the tool calls. */
export function heard(sample: Sample): Sample {
  const { blocks } = sample;
  const isReply = (block: Block, index: number) =>
    (block.type === "text" && block.text.trim() !== "") || thinkingIsReply(blocks, index);
  const { replies } = threadEvent({
    messages: blocks.flatMap((block, index) =>
      isReply(block, index)
        ? { id: String(index), role: "assistant", text: block.text, streaming: false, runId: RUN }
        : [],
    ),
    runs: [{ id: RUN, userMessageId: "line", status: "completed" }],
    turnItems: blocks.flatMap((block, ordinal) =>
      block.type === "tool_use"
        ? {
            type: "dynamic_tool",
            runId: RUN,
            ordinal,
            toolName: block.tool ?? "",
            status: "completed",
            input: {},
          }
        : isReply(block, ordinal)
          ? { type: "assistant_message", runId: RUN, ordinal, messageId: String(ordinal) }
          : [],
    ),
  });
  const said = new Set(replies.map((reply) => reply.id));
  return {
    ...sample,
    blocks: blocks.flatMap((block, index): Block | [] => {
      if (said.has(String(index))) return { ...block, type: "text" };
      return block.type === "text" ? [] : block;
    }),
  };
}
