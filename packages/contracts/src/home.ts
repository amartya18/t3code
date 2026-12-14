import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  MessageId,
  NonNegativeInt,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
  RunId,
  IsoDateTime,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import {
  clampedPositiveInt,
  OrchestratorMcpClientRequestId,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpProviderCapability,
  OrchestratorMcpThreadInterruptInput,
  OrchestratorMcpThreadInterruptResult,
  OrchestratorMcpThreadListInput,
  OrchestratorMcpThreadListResult,
  OrchestratorMcpThreadReadInput,
  OrchestratorMcpThreadReadResult,
  OrchestratorMcpThreadSendInput,
  OrchestratorMcpThreadSendResult,
} from "./orchestratorMcp.ts";
import {
  OrchestrationV2DispatchCommandResult,
  OrchestrationV2RunStatus,
  OrchestrationV2ShellThreadStatus,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "./orchestrationV2.ts";
import { Project } from "./project.ts";
import { CustomModeSkillName } from "./threadCustomMode.ts";
import { ThreadMetadataMcpUpdateResult } from "./threadMetadataMcp.ts";
import {
  ProviderApprovalDecision,
  ProviderApprovalOption,
  ProviderInteractionMode,
  ProviderRequestKind,
  ProviderUserInputAnswers,
  RuntimeMode,
} from "./providerPolicy.ts";

/** A thread Home chose to watch. Threads Home launched are watched without one. */
export const HomeWatch = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type HomeWatch = typeof HomeWatch.Type;

/**
 * Home's state on its host. It lives in server settings so every client sees
 * it with the settings it already streams, but clients cannot patch it: only
 * the Home RPCs and Home's own tools change it.
 */
export const HomeSettings = Schema.Struct({
  /** The current Home thread. Null when Home is off. */
  threadId: Schema.NullOr(ThreadId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** The thread Home resumes when turned on here again. Null while Home is on. */
  parkedThreadId: Schema.NullOr(ThreadId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** Wake Home for every thread in the fleet, not only watched ones. */
  watchAll: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  watches: Schema.Array(HomeWatch).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /**
   * The Orchestrator behind Home, when on: it gets the watch reports and runs the
   * work, and Home's thread becomes Main, the chat the user talks in. Kept while
   * Home is off, so turning Home on again resumes it.
   */
  orchestratorThreadId: Schema.NullOr(ThreadId).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
});
export type HomeSettings = typeof HomeSettings.Type;

export const DEFAULT_HOME_SETTINGS: HomeSettings = {
  threadId: null,
  parkedThreadId: null,
  watchAll: false,
  watches: [],
  orchestratorThreadId: null,
};

/**
 * Every Home thread's id starts with this, the current one and any that
 * turning Home off left behind, so any client can label a message Home sent
 * without knowing which environment it came from.
 */
export const HOME_THREAD_ID_PREFIX = "home:";

export const isHomeThreadId = (threadId: string): boolean =>
  threadId.startsWith(HOME_THREAD_ID_PREFIX);

/**
 * Every thread Home launches has an id that starts with this, chosen before the
 * thread exists. Clients use it to leave those threads to Home instead of
 * notifying the user, with no race against Home's watch settings.
 */
export const HOME_LAUNCHED_THREAD_ID_PREFIX = "home-launched:";

export const isHomeLaunchedThreadId = (threadId: string): boolean =>
  threadId.startsWith(HOME_LAUNCHED_THREAD_ID_PREFIX);

/** The Orchestrator's id starts with this, so Home's clean-up of former `home:` threads leaves it alone. */
export const HOME_ORCHESTRATOR_THREAD_ID_PREFIX = "home-orchestrator:";

export const isHomeOrchestratorThreadId = (threadId: string): boolean =>
  threadId.startsWith(HOME_ORCHESTRATOR_THREAD_ID_PREFIX);

/** Home's thread or its Orchestrator: the threads that act with Home's reach. */
export const isHomeAgentThreadId = (threadId: string): boolean =>
  isHomeThreadId(threadId) || isHomeOrchestratorThreadId(threadId);

/** The Orchestrator's folder sits beside Home's, so clients can skip it without another config field. */
export const orchestratorWorkspaceRoot = (homeWorkspaceRoot: string): string =>
  `${homeWorkspaceRoot}-orchestrator`;

/** Messages T3 Code sends into Home's thread, such as watch reports, have ids that start with this. */
export const HOME_REPORT_MESSAGE_ID_PREFIX = "home-report:";

export const HomeEnableInput = Schema.Struct({ modelSelection: ModelSelection });
export type HomeEnableInput = typeof HomeEnableInput.Type;

export const HomeThreadResult = Schema.Struct({ threadId: ThreadId });
export type HomeThreadResult = typeof HomeThreadResult.Type;

/** Turns the Orchestrator on with a model, or off with null. */
export const HomeOrchestratorSetInput = Schema.Struct({
  modelSelection: Schema.NullOr(ModelSelection),
});
export type HomeOrchestratorSetInput = typeof HomeOrchestratorSetInput.Type;

export const HomeOrchestratorSetResult = Schema.Struct({ threadId: Schema.NullOr(ThreadId) });
export type HomeOrchestratorSetResult = typeof HomeOrchestratorSetResult.Type;

export class HomeUnavailableError extends Schema.TaggedError<HomeUnavailableError>()(
  "HomeUnavailableError",
  { message: Schema.String },
) {}

/** The Home thread that asked, recorded as the sender of messages it causes. */
export const FleetActor = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type FleetActor = typeof FleetActor.Type;

const environmentIdField = OrchestratorMcpEnvironmentTarget;

export const FleetProjectListInput = Schema.Struct({
  environmentId: environmentIdField,
  cursor: Schema.optional(NonNegativeInt),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type FleetProjectListInput = typeof FleetProjectListInput.Type;

export const FleetProjectListResult = Schema.Struct({
  projects: Schema.Array(Project),
  nextCursor: Schema.NullOr(NonNegativeInt),
});
export type FleetProjectListResult = typeof FleetProjectListResult.Type;

export const FleetThreadLaunchInput = Schema.Struct({
  environmentId: environmentIdField,
  /** Chosen by the hub, so Home's watch on the thread exists before the thread does. */
  threadId: Schema.optional(ThreadId),
  projectId: Schema.optional(ProjectId),
  scratch: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Launch without a project, in its own folder under the environment's Scratch project. Not with projectId or workspaceStrategy.",
    }),
  ),
  title: TrimmedNonEmptyString,
  modelSelection: Schema.optional(ModelSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  customMode: Schema.optional(CustomModeSkillName),
  workspaceStrategy: Schema.optional(
    OrchestrationV2ThreadLaunchWorkspaceStrategy.annotate({
      description:
        "Choose where this thread runs before starting its agent: worktree creates and binds a new checkout from baseRef; existing_worktree binds worktreePath; root uses the project checkout. Omitted means root, not the caller's worktree. For a PR stack use the parent branch as baseRef and startFromOrigin:false. Uncommitted changes are not copied.",
    }),
  ),
  message: Schema.optional(
    Schema.String.check(Schema.isMaxLength(120000)).annotate({
      description:
        "First task prompt, delivered after workspace preparation. Omit message and attachments to create an idle thread.",
    }),
  ),
});
export type FleetThreadLaunchInput = typeof FleetThreadLaunchInput.Type;

export const FleetThreadLaunchResult = Schema.Struct({
  threadId: ThreadId,
  /** Paste this whenever you mention the thread, so the user can click to open it. */
  link: Schema.String,
  projectId: ProjectId,
  modelSelection: ModelSelection,
  customMode: Schema.optional(Schema.NullOr(CustomModeSkillName)),
  runId: Schema.NullOr(RunId),
  status: Schema.NullOr(OrchestrationV2RunStatus),
});
export type FleetThreadLaunchResult = typeof FleetThreadLaunchResult.Type;

export const FleetThreadOrganizeAction = Schema.Literals([
  "pin",
  "unpin",
  "snooze",
  "unsnooze",
  "settle",
  "unsettle",
  "archive",
  "unarchive",
  "mark_unread",
]);
export type FleetThreadOrganizeAction = typeof FleetThreadOrganizeAction.Type;

export const FleetThreadOrganizeInput = Schema.Struct({
  environmentId: environmentIdField,
  threadId: Schema.optional(ThreadId),
  action: FleetThreadOrganizeAction,
  snoozedUntil: Schema.optional(IsoDateTime),
});
export type FleetThreadOrganizeInput = typeof FleetThreadOrganizeInput.Type;

export const FleetThreadRenameInput = Schema.Struct({
  environmentId: environmentIdField,
  threadId: ThreadId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type FleetThreadRenameInput = typeof FleetThreadRenameInput.Type;

export const FleetRequestsListInput = Schema.Struct({
  environmentId: environmentIdField,
  threadId: Schema.optional(ThreadId),
});
export type FleetRequestsListInput = typeof FleetRequestsListInput.Type;

export const FleetPendingRequestKind = Schema.Literals(["question", "approval"]);
export type FleetPendingRequestKind = typeof FleetPendingRequestKind.Type;

export const FleetRequestsListResult = Schema.Struct({
  /** Pending user questions. */
  requestIds: Schema.Array(RuntimeRequestId),
  /** Pending approvals. Only Home sees these. */
  approvalRequestIds: Schema.optional(Schema.Array(RuntimeRequestId)),
  /** Every question, approval and secret or link card the thread waits on. Absent from linked environments that predate it. */
  pending: Schema.optional(
    Schema.Array(
      Schema.Struct({
        requestId: RuntimeRequestId,
        kind: Schema.Literals(["question", "approval", "card"]),
      }),
    ),
  ),
});
export type FleetRequestsListResult = typeof FleetRequestsListResult.Type;

export const FleetRequestTarget = Schema.Struct({
  environmentId: environmentIdField,
  threadId: Schema.optional(ThreadId),
  requestId: RuntimeRequestId,
});
export type FleetRequestTarget = typeof FleetRequestTarget.Type;

const FleetQuestion = Schema.Struct({
  id: Schema.String,
  header: Schema.String,
  question: Schema.String,
  options: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      description: Schema.String,
      value: Schema.optional(Schema.String),
    }),
  ),
  multiSelect: Schema.optional(Schema.Boolean),
  allowCustomAnswer: Schema.optional(Schema.Boolean),
  required: Schema.optional(Schema.Boolean),
});

export const FleetRequestReadResult = Schema.Struct({
  requestId: RuntimeRequestId,
  kind: Schema.optional(FleetPendingRequestKind),
  /** The questions of a user-input request; empty for an approval. */
  questions: Schema.Array(FleetQuestion),
  /** What an approval asks to do. */
  approval: Schema.optional(
    Schema.Struct({
      requestKind: ProviderRequestKind,
      prompt: Schema.NullOr(Schema.String),
      appName: Schema.NullOr(Schema.String),
      options: Schema.Array(ProviderApprovalOption),
    }),
  ),
});
export type FleetRequestReadResult = typeof FleetRequestReadResult.Type;

export const FleetRequestRespondInput = Schema.Struct({
  ...FleetRequestTarget.fields,
  answers: Schema.optional(ProviderUserInputAnswers),
  decision: Schema.optional(
    ProviderApprovalDecision.annotate({
      description: "Home only: the decision for a pending approval.",
    }),
  ),
});
export type FleetRequestRespondInput = typeof FleetRequestRespondInput.Type;

/** The providers another environment offers, for picking a model there. */
export const FleetCapabilitiesResult = Schema.Struct({
  providers: Schema.Array(OrchestratorMcpProviderCapability),
});
export type FleetCapabilitiesResult = typeof FleetCapabilitiesResult.Type;

const operation = <const Op extends string, S extends Schema.Top>(op: Op, input: S) =>
  Schema.Struct({ op: Schema.Literal(op), input });

/** One operation Home asks an environment to run, with the user's reach. */
export const FleetRequest = Schema.Union([
  operation("capabilities", Schema.Struct({ environmentId: environmentIdField })),
  operation("projects.list", FleetProjectListInput),
  operation("threads.list", OrchestratorMcpThreadListInput),
  operation("threads.read", OrchestratorMcpThreadReadInput),
  operation("threads.launch", FleetThreadLaunchInput),
  operation("threads.send", OrchestratorMcpThreadSendInput),
  operation("threads.interrupt", OrchestratorMcpThreadInterruptInput),
  operation("threads.organize", FleetThreadOrganizeInput),
  operation("threads.rename", FleetThreadRenameInput),
  operation("requests.list", FleetRequestsListInput),
  operation("requests.read", FleetRequestTarget),
  operation("requests.respond", FleetRequestRespondInput),
]);
export type FleetRequest = typeof FleetRequest.Type;
export type FleetOperation = FleetRequest["op"];

/** The result schema of each operation, which types what `FleetService` returns. */
const FleetResults = {
  capabilities: FleetCapabilitiesResult,
  "projects.list": FleetProjectListResult,
  "threads.list": OrchestratorMcpThreadListResult,
  "threads.read": OrchestratorMcpThreadReadResult,
  "threads.launch": FleetThreadLaunchResult,
  "threads.send": OrchestratorMcpThreadSendResult,
  "threads.interrupt": OrchestratorMcpThreadInterruptResult,
  "threads.organize": OrchestrationV2DispatchCommandResult,
  "threads.rename": ThreadMetadataMcpUpdateResult,
  "requests.list": FleetRequestsListResult,
  "requests.read": FleetRequestReadResult,
  "requests.respond": OrchestrationV2DispatchCommandResult,
} satisfies Record<FleetOperation, Schema.Top>;
export type FleetResult<Op extends FleetOperation> = (typeof FleetResults)[Op]["Type"];
export type FleetInput<Op extends FleetOperation> = Extract<FleetRequest, { op: Op }>["input"];

/** One operation Home runs on its own environment, with the user's reach. */
export const FleetInvokeInput = Schema.Struct({ actor: FleetActor, request: FleetRequest });
export type FleetInvokeInput = typeof FleetInvokeInput.Type;

export const HomeWatchEventKind = Schema.Literals([
  "completed",
  "failed",
  "question",
  "approval",
  // The thread was settled or archived; its watch ends without waking Home.
  "ended",
]);
export type HomeWatchEventKind = typeof HomeWatchEventKind.Type;

export const HomeWatchEvent = Schema.Struct({
  environmentId: EnvironmentId,
  environmentLabel: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  threadId: ThreadId,
  title: Schema.String.check(Schema.isMaxLength(300)),
  kind: HomeWatchEventKind,
  detail: Schema.optional(Schema.String.check(Schema.isMaxLength(1_000))),
  /** The pending question or approval a `question` or `approval` event is about. */
  requestId: Schema.optional(RuntimeRequestId),
  /** That request's text, as the thread asked it. */
  ask: Schema.optional(Schema.String.check(Schema.isMaxLength(4_000))),
});
export type HomeWatchEvent = typeof HomeWatchEvent.Type;

export const HomeWatchReport = Schema.Struct({ events: Schema.Array(HomeWatchEvent) });
export type HomeWatchReport = typeof HomeWatchReport.Type;

/** Where an agent's thread stands, from the agent's point of view. */
export const AgentStatusKind = Schema.Literals(["running", "waiting", "failed", "finished"]);
export type AgentStatusKind = typeof AgentStatusKind.Type;

/** What a waiting thread needs, when that is known. */
export const AgentAttention = Schema.NullOr(Schema.Literals(["question", "approval"]));
export type AgentAttention = typeof AgentAttention.Type;

/** A thread an agent started, as its status shows it. */
export const AgentStatusChild = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: Schema.String,
  link: Schema.String,
  status: AgentStatusKind,
  attention: AgentAttention,
  completedAt: Schema.NullOr(IsoDateTime),
  /** A one-line preview of its latest reply, or the whole reply with `fullChildren`. */
  latestReply: Schema.NullOr(Schema.String),
});
export type AgentStatusChild = typeof AgentStatusChild.Type;

export const AgentStatusChildren = Schema.Struct({
  running: Schema.Array(AgentStatusChild),
  waiting: Schema.Array(AgentStatusChild),
  /** Newest first, at most a few. */
  failed: Schema.Array(AgentStatusChild),
  /** Newest first, at most a few. */
  recentlyFinished: Schema.Array(AgentStatusChild),
});
export type AgentStatusChildren = typeof AgentStatusChildren.Type;

export const HomeReadInput = Schema.Struct({
  limit: Schema.optional(clampedPositiveInt(50)).annotate({ description: "Max 50." }),
  beforePosition: Schema.optional(NonNegativeInt),
  fullChildren: Schema.optional(Schema.Boolean),
});
export type HomeReadInput = typeof HomeReadInput.Type;

/** `thread`: the agent of a thread Home started. */
const HomeMessageFrom = Schema.Literals(["user", "home", "thread"]);

export const HomeMessage = Schema.Struct({
  position: NonNegativeInt,
  from: HomeMessageFrom,
  at: IsoDateTime,
  text: Schema.String,
  /** Home is still writing it, so its text is partial. */
  streaming: Schema.optional(Schema.Literal(true)),
});
export type HomeMessage = typeof HomeMessage.Type;

export const HomeReadResult = Schema.Struct({
  /** The environment that answered: where Home runs, when it is on. */
  environmentId: EnvironmentId,
  environmentLabel: Schema.String,
  /** Null when Home is off here. */
  agent: Schema.NullOr(
    Schema.Struct({
      threadId: ThreadId,
      link: Schema.String,
      status: OrchestrationV2ShellThreadStatus,
      attention: AgentAttention,
      /** The newest page, oldest to newest, each whole up to 20,000 characters. */
      messages: Schema.Array(HomeMessage),
      /** Pass as `beforePosition` for older messages; null when there are none. */
      earlierPosition: Schema.NullOr(NonNegativeInt),
      children: AgentStatusChildren,
    }),
  ),
  note: Schema.optional(Schema.String),
});
export type HomeReadResult = typeof HomeReadResult.Type;

export const HomeThreadReadInput = Schema.Struct({
  threadId: ThreadId.annotate({ description: "Home's thread, or a thread Home started." }),
  beforePosition: Schema.optional(NonNegativeInt),
  afterPosition: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(-1))).annotate({
    description: "Read forward: the messages after this position, oldest first.",
  }),
  limit: Schema.optional(clampedPositiveInt(20)).annotate({ description: "Default 10, max 20." }),
});
export type HomeThreadReadInput = typeof HomeThreadReadInput.Type;

export const HomeThreadReadResult = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  status: OrchestrationV2ShellThreadStatus,
  /** The newest page, oldest to newest, each whole up to 20,000 characters. */
  messages: Schema.Array(HomeMessage),
  /** Pass as `beforePosition` for older messages; null when there are none. */
  earlierPosition: Schema.NullOr(NonNegativeInt),
});
export type HomeThreadReadResult = typeof HomeThreadReadResult.Type;

export const HomeSearchInput = Schema.Struct({
  query: TrimmedNonEmptyString.annotate({ description: "Keywords." }),
  limit: Schema.optional(clampedPositiveInt(10)).annotate({ description: "Default 5, max 10." }),
  oldest: Schema.optional(Schema.Boolean).annotate({
    description: "Oldest first among equal matches, for when something first happened.",
  }),
});
export type HomeSearchInput = typeof HomeSearchInput.Type;

export const HomeSearchMatch = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  /** The message's position in its thread, as `t3_home_thread_read` gives it. */
  position: NonNegativeInt,
  from: HomeMessageFrom,
  at: IsoDateTime,
  text: Schema.String,
  /** The message is longer than `text`. */
  truncated: Schema.optional(Schema.Literal(true)),
});
export type HomeSearchMatch = typeof HomeSearchMatch.Type;

export const HomeSearchResult = Schema.Struct({ matches: Schema.Array(HomeSearchMatch) });
export type HomeSearchResult = typeof HomeSearchResult.Type;

export const HomeSendInput = Schema.Struct({
  message: OrchestratorMcpThreadSendInput.fields.message,
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type HomeSendInput = typeof HomeSendInput.Type;

export const OrchestratorSendInput = Schema.Struct({
  ...HomeSendInput.fields,
  wantsBack: Schema.optional(Schema.String.check(Schema.isMaxLength(500))).annotate({
    description: 'What the user wants back, in their words, such as "tell me when it merges".',
  }),
});
export type OrchestratorSendInput = typeof OrchestratorSendInput.Type;

export const MainNotifyInput = Schema.Struct({
  kind: Schema.Literals(["ask", "failure", "result", "log"]).annotate({
    description:
      "ask: a thread needs the user. failure: a job failed and a retry won't help. result: an outcome the user asked for. log: any other finished work; never wakes Main.",
  }),
  threadId: ThreadId.annotate({ description: "The thread the notice is about." }),
  environmentId: Schema.optional(EnvironmentId).annotate({
    description: "That thread's environment, when it is a linked one.",
  }),
  title: Schema.optional(Schema.String.check(Schema.isMaxLength(300))).annotate({
    description: "The thread's title from the watch report. Needed for a linked thread.",
  }),
  environmentLabel: Schema.optional(Schema.String.check(Schema.isMaxLength(200))).annotate({
    description: "The environment's name from the watch report. Needed for a linked thread.",
  }),
  requestId: Schema.optional(RuntimeRequestId).annotate({
    description:
      "For a pending question or approval: its id from the watch report. Main gets one ask per request id.",
  }),
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8_000)).annotate({
    description: "The ask, verbatim from the thread, or a short line.",
  }),
  why: Schema.optional(Schema.String.check(Schema.isMaxLength(300))).annotate({
    description: "One line on why it matters to the user. Not needed for a log.",
  }),
});
export type MainNotifyInput = typeof MainNotifyInput.Type;

export const MainNotifyResult = Schema.Struct({
  /** False when Main already has this ask. True for a log line once it is written. */
  delivered: Schema.Boolean,
});
export type MainNotifyResult = typeof MainNotifyResult.Type;

export const HomeSendResult = Schema.Struct({
  /** The environment whose Home received the message. */
  environmentId: EnvironmentId,
  threadId: ThreadId,
  link: Schema.String,
  messageId: MessageId,
  runId: RunId,
  /** `folded`: the message joins Home's running turn at its next tool call. */
  delivery: Schema.Literals(["started", "folded", "queued"]),
});
export type HomeSendResult = typeof HomeSendResult.Type;
