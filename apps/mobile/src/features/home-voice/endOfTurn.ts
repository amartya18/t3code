const RESCORE_MS = 500;
export const PRE_ROLL_MS = 400;

export interface TurnConfig {
  readonly vad: { readonly minSpeechMs: number; readonly minSilenceMs: number };
  readonly unfinishedWaitMs: number;
  readonly sendScore: number;
}

interface Heard {
  readonly text: string;
  readonly messageId: string;
}

interface Piece {
  readonly fromMs: number;
  readonly heard: Heard | null;
}

/** Engine times, which go back to `turnScore` and `transcribe` as they came. */
interface Speech {
  readonly startMs: number;
  readonly cutMs: number;
  readonly pieces: ReadonlyArray<Piece>;
}

type LiveTurn =
  | { readonly kind: "idle" }
  | { readonly kind: "muted" }
  | ({ readonly kind: "speaking" } & Speech)
  | ({
      readonly kind: "paused";
      readonly endMs: number;
      /** When JS heard the user's speech end; the wait and its scores count from here. */
      readonly endedAtMs: number;
      readonly probability: number | null;
      readonly scoresAsked: number;
      /** The end of the audio Smart Turn is scoring now, which its answer must match. */
      readonly scoringToMs: number | null;
    } & Speech);

type Paused = Extract<LiveTurn, { kind: "paused" }>;

interface DecidedTurn {
  readonly turn: number;
  readonly pieces: ReadonlyArray<Piece>;
}

export interface TurnState {
  readonly live: LiveTurn;
  readonly decided: ReadonlyArray<DecidedTurn>;
  readonly count: number;
}

export type TurnEvent =
  | {
      readonly type: "vad";
      readonly speaking: boolean;
      /** Engine time the user's speech really started or ended. */
      readonly speechMs: number;
      readonly atMs: number;
    }
  | {
      readonly type: "scored";
      readonly toMs: number;
      readonly probability: number;
      readonly atMs: number;
    }
  | {
      readonly type: "transcribed";
      readonly fromMs: number;
      readonly text: string;
      readonly messageId: string;
      readonly atMs: number;
    }
  | { readonly type: "tick"; readonly atMs: number }
  | { readonly type: "muted"; readonly muted: boolean; readonly atMs: number };

export type TurnEffect =
  | { readonly type: "scoreTurn"; readonly fromMs: number; readonly toMs: number }
  | { readonly type: "transcribe"; readonly fromMs: number; readonly toMs: number }
  | {
      readonly type: "score";
      readonly turn: number;
      readonly probability: number;
      readonly silenceMs: number | null;
      readonly decision: "send" | "wait" | "ignore";
    }
  | {
      readonly type: "decided";
      readonly turn: number;
      readonly endedAtMs: number;
      readonly probability: number | null;
      readonly waited: boolean;
    }
  | {
      readonly type: "heard";
      readonly turn: number;
      readonly text: string;
      readonly messageId: string;
    };

export interface TurnStep {
  readonly state: TurnState;
  readonly effects: ReadonlyArray<TurnEffect>;
}

const IDLE: LiveTurn = { kind: "idle" };
const MUTED: LiveTurn = { kind: "muted" };

export const INITIAL_TURN_STATE: TurnState = { live: IDLE, decided: [], count: 0 };

export function stepTurn(state: TurnState, event: TurnEvent, config: TurnConfig): TurnStep {
  switch (event.type) {
    case "muted":
      if (event.muted) return stay({ ...state, live: MUTED });
      return state.live.kind === "muted" ? stay({ ...state, live: IDLE }) : stay(state);
    case "vad":
      return onVad(state, event);
    case "scored":
      return onScored(state, event, config);
    case "transcribed":
      return onTranscribed(state, event);
    case "tick":
      return onTick(state, event.atMs, config);
  }
}

export function isTurnOpen(state: TurnState): boolean {
  return hasLiveTurn(state) || state.decided.length > 0;
}

export function hasLiveTurn(state: TurnState): boolean {
  return state.live.kind === "speaking" || state.live.kind === "paused";
}

export function dropLiveTurn(state: TurnState): TurnState {
  return hasLiveTurn(state) ? { ...state, live: IDLE } : state;
}

function onVad(state: TurnState, event: Extract<TurnEvent, { type: "vad" }>): TurnStep {
  const { live } = state;
  if (event.speaking) {
    if (live.kind === "idle") {
      const speech = { startMs: event.speechMs, cutMs: event.speechMs - PRE_ROLL_MS, pieces: [] };
      return stay({ ...state, live: { kind: "speaking", ...speech } });
    }
    if (live.kind !== "paused") return stay(state);
    const { startMs, cutMs, pieces } = live;
    return stay({ ...state, live: { kind: "speaking", startMs, cutMs, pieces } });
  }
  if (live.kind !== "speaking") return stay(state);
  return score(state, {
    ...live,
    kind: "paused",
    endMs: event.speechMs,
    endedAtMs: event.atMs,
    probability: null,
    scoresAsked: 0,
    scoringToMs: null,
  });
}

function onTick(state: TurnState, atMs: number, config: TurnConfig): TurnStep {
  const { live } = state;
  if (live.kind !== "paused") return stay(state);
  const waitedMs = atMs - live.endedAtMs;
  const waitPlusOnsetHoldMs = config.unfinishedWaitMs + config.vad.minSpeechMs;
  if (waitedMs >= waitPlusOnsetHoldMs) return decide(state, live, true);
  if (live.scoringToMs !== null || waitedMs < live.scoresAsked * RESCORE_MS) return stay(state);
  return score(state, live, waitedMs);
}

function score(state: TurnState, live: Paused, waitedMs = 0): TurnStep {
  const toMs = live.endMs + waitedMs;
  return {
    state: { ...state, live: { ...live, scoresAsked: live.scoresAsked + 1, scoringToMs: toMs } },
    effects: [{ type: "scoreTurn", fromMs: live.startMs, toMs }],
  };
}

function onScored(
  state: TurnState,
  event: Extract<TurnEvent, { type: "scored" }>,
  config: TurnConfig,
): TurnStep {
  const { live } = state;
  const { probability } = event;
  if (live.kind !== "paused" || live.scoringToMs !== event.toMs) {
    const turn = live.kind === "speaking" || live.kind === "paused" ? state.count + 1 : state.count;
    return {
      state,
      effects: [{ type: "score", turn, probability, silenceMs: null, decision: "ignore" }],
    };
  }
  const scored = { ...live, probability, scoringToMs: null };
  const done = probability >= config.sendScore;
  const logged: TurnEffect = {
    type: "score",
    turn: state.count + 1,
    probability,
    silenceMs: event.atMs - live.endedAtMs + config.vad.minSilenceMs,
    decision: done ? "send" : "wait",
  };
  if (done) {
    const decided = decide(state, scored, false);
    return { ...decided, effects: [logged, ...decided.effects] };
  }
  if (live.cutMs >= live.endMs) return { state: { ...state, live: scored }, effects: [logged] };
  return {
    state: {
      ...state,
      live: {
        ...scored,
        cutMs: live.endMs,
        pieces: [...live.pieces, { fromMs: live.cutMs, heard: null }],
      },
    },
    effects: [logged, { type: "transcribe", fromMs: live.cutMs, toMs: live.endMs }],
  };
}

function decide(state: TurnState, live: Paused, waited: boolean): TurnStep {
  const rest = live.cutMs < live.endMs;
  const turn = state.count + 1;
  const pieces = rest ? [...live.pieces, { fromMs: live.cutMs, heard: null }] : live.pieces;
  const settled = settle({
    live: IDLE,
    decided: [...state.decided, { turn, pieces }],
    count: turn,
  });
  return {
    state: settled.state,
    effects: [
      {
        type: "decided",
        turn,
        endedAtMs: live.endedAtMs,
        probability: live.probability,
        waited,
      },
      ...(rest ? [{ type: "transcribe", fromMs: live.cutMs, toMs: live.endMs } as const] : []),
      ...settled.effects,
    ],
  };
}

function onTranscribed(
  state: TurnState,
  event: Extract<TurnEvent, { type: "transcribed" }>,
): TurnStep {
  const heard = { text: event.text, messageId: event.messageId };
  const fill = (pieces: ReadonlyArray<Piece>) =>
    pieces.some((piece) => piece.fromMs === event.fromMs && piece.heard === null)
      ? pieces.map((piece) => (piece.fromMs === event.fromMs ? { ...piece, heard } : piece))
      : pieces;
  const { live } = state;
  if ((live.kind === "speaking" || live.kind === "paused") && fill(live.pieces) !== live.pieces) {
    return stay({ ...state, live: { ...live, pieces: fill(live.pieces) } });
  }
  const index = state.decided.findIndex((turn) => fill(turn.pieces) !== turn.pieces);
  if (index === -1) return stay(state);
  const decided = state.decided.map((turn, at) =>
    at === index ? { ...turn, pieces: fill(turn.pieces) } : turn,
  );
  return settle({ ...state, decided });
}

function settle(state: TurnState): TurnStep {
  const effects: TurnEffect[] = [];
  let decided = state.decided;
  for (const turn of state.decided) {
    const heard = turn.pieces.flatMap((piece) => (piece.heard === null ? [] : [piece.heard]));
    const last = heard.at(-1);
    if (heard.length < turn.pieces.length || last === undefined) break;
    const text = heard
      .map((piece) => piece.text.trim())
      .filter((piece) => piece !== "")
      .join(" ");
    effects.push({ type: "heard", turn: turn.turn, text, messageId: last.messageId });
    decided = decided.slice(1);
  }
  return { state: decided === state.decided ? state : { ...state, decided }, effects };
}

function stay(state: TurnState): TurnStep {
  return { state, effects: [] };
}
