import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type PushDeviceRegistration,
  type PushLiveActivityRegistration,
} from "@t3tools/contracts/pushNotifications";
import type { RelayDeviceRegistrationRequest } from "@t3tools/contracts/relay";
import { isAuthorizationFailure } from "@t3tools/client-runtime/rpc";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { dismissEndedAgentLiveActivities, getAgentLiveActivities } from "./agentLiveActivity";
import { installedPushTarget } from "./installedPushTarget";

// Forks whose bundle ID the official relay's APNs key cannot reach run their own
// push sender on each T3 server. That server needs this device's token, which
// the relay registration never gives it.
export function toPushDeviceRegistration(
  request: RelayDeviceRegistrationRequest,
): PushDeviceRegistration | null {
  if (
    request.platform !== "ios" ||
    !request.pushToken ||
    !request.bundleId ||
    !request.apsEnvironment
  ) {
    return null;
  }
  return {
    deviceId: request.deviceId,
    apnsToken: request.pushToken,
    apsEnvironment: request.apsEnvironment,
    bundleId: request.bundleId,
    platform: "ios",
    liveActivitiesEnabled: request.preferences.liveActivitiesEnabled,
    notificationsEnabled: request.preferences.notificationsEnabled,
    notifyOnApproval: request.preferences.notifyOnApproval,
    notifyOnInput: request.preferences.notifyOnInput,
    notifyOnCompletion: request.preferences.notifyOnCompletion,
    notifyOnFailure: request.preferences.notifyOnFailure,
  };
}

export type DirectVoip =
  | { readonly kind: "neverOn" }
  | { readonly kind: "off" }
  | { readonly kind: "on"; readonly token: string | null };

type VoipToken = { readonly kind: "set"; readonly token: string } | { readonly kind: "clear" };

type DirectApnsState =
  | {
      readonly kind: "registered";
      readonly registration: PushDeviceRegistration;
      readonly voip: VoipToken | null;
    }
  | { readonly kind: "unregistered"; readonly deviceId: string };

function voipToken(voip: DirectVoip): VoipToken | null {
  switch (voip.kind) {
    case "on":
      return voip.token === null ? null : { kind: "set", token: voip.token };
    case "off":
      return { kind: "clear" };
    case "neverOn":
      return null;
  }
}

// Only iOS reaches the server's list; Android pushes go through the relay. iOS issues a token
// without notification permission, so a missing one is a failed lookup, not a way out. With
// notifications off the device stays card-only. With Live Activities off too, it stays only
// while a card still shows or agents may call it.
function desiredState(request: RelayDeviceRegistrationRequest): DirectApnsState | null {
  if (request.platform !== "ios") return null;
  const { notificationsEnabled, liveActivitiesEnabled } = request.preferences;
  if (!notificationsEnabled && !liveActivitiesEnabled && voip.kind !== "on" && !cardShown()) {
    return { kind: "unregistered", deviceId: request.deviceId };
  }
  const registration = toPushDeviceRegistration(request);
  return registration === null ? null : { kind: "registered", registration, voip: voipToken(voip) };
}

interface SentState {
  readonly generation: number;
  readonly signature: string;
  readonly registration: PushDeviceRegistration | null;
}

// What each server last accepted, on which connection. Only successes are remembered, so an
// unreachable server is retried on the next trigger, and a new session (a reconnect or re-pair)
// sends again because the server may have dropped the device when it revoked the old one.
const sentStates = new Map<EnvironmentId, SentState>();
let lastRequest: RelayDeviceRegistrationRequest | null = null;
// A card can start before any server holds the device (cold start, reconnect); the server
// that takes the device next must still get the card's token, or nothing updates the card.
let lastLiveActivity: PushLiveActivityRegistration | null = null;
let voip: DirectVoip = { kind: "neverOn" };
let watchingSessions = false;
const registeredListeners = new Set<() => void>();
const FORGET_TIMEOUT_MS = 3_000;

const enabledSessionsAtom = Atom.make((get) =>
  [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))]
    .map(
      (environmentId) =>
        `${environmentId}:${get(environmentCatalog.sessionGenerationAtom(environmentId))}`,
    )
    .join(" "),
);

function registeredEnvironmentIds(): EnvironmentId[] {
  return [...sentStates]
    .filter(([, sent]) => sent.registration !== null)
    .map(([environmentId]) => environmentId);
}

// True once any T3 server can alert this device. A card-only registration does not count.
export function isDirectApnsRegistered(): boolean {
  return [...sentStates.values()].some((sent) => sent.registration?.notificationsEnabled === true);
}

export function subscribeDirectApnsRegistered(listener: () => void): () => void {
  registeredListeners.add(listener);
  return () => {
    registeredListeners.delete(listener);
  };
}

function updateSentStates(change: () => void): void {
  const wasRegistered = isDirectApnsRegistered();
  change();
  if (wasRegistered !== isDirectApnsRegistered()) {
    for (const listener of registeredListeners) listener();
  }
}

const QUIET = { reportFailure: false, reportDefect: false };

async function sendState(environmentId: EnvironmentId, state: DirectApnsState) {
  if (state.kind === "unregistered") {
    return runAtomCommand(
      appAtomRegistry,
      serverEnvironment.unregisterPushDevice,
      { environmentId, input: { deviceId: state.deviceId } },
      QUIET,
    );
  }
  const registered = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.registerPushDevice,
    { environmentId, input: state.registration },
    QUIET,
  );
  if (registered._tag !== "Success" || state.voip === null) return registered;
  const { deviceId } = state.registration;
  const voipSent =
    state.voip.kind === "set"
      ? await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.registerPushVoipToken,
          { environmentId, input: { deviceId, voipToken: state.voip.token } },
          QUIET,
        )
      : await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.clearPushVoipToken,
          { environmentId, input: { deviceId } },
          QUIET,
        );
  return voipSent._tag === "Success" || takesNoCalls(environmentId, voipSent)
    ? registered
    : voipSent;
}

// A session the host denies calls holds no VoIP token, nor does a server from before agent
// calls, where Effect RPC dies on the method it lacks. Asking again would only fail again.
// A refusal from a session lookup that merely failed is retried.
function takesNoCalls(
  environmentId: EnvironmentId,
  failure: { readonly cause: Cause.Cause<unknown> },
): boolean {
  if (isAuthorizationFailure(failure.cause)) {
    return sessionDeniesScope(
      appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId)),
      AuthOrchestrationOperateScope,
    );
  }
  const defect = Cause.squash(failure.cause);
  return typeof defect === "string" && defect.startsWith("Unknown request tag:");
}

async function reconcileEnabledEnvironments(
  request: RelayDeviceRegistrationRequest,
): Promise<void> {
  const state = desiredState(request);
  if (state === null) return;
  const signature = JSON.stringify(state);
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  await Promise.all(
    [...enabledEnvironmentIds(catalog)].map(async (environmentId) => {
      const generation = appAtomRegistry.get(
        environmentCatalog.sessionGenerationAtom(environmentId),
      );
      const sent = sentStates.get(environmentId);
      if (sent?.generation === generation && sent.signature === signature) return;
      const result = await sendState(environmentId, state);
      if (result._tag !== "Success") return;
      updateSentStates(() => {
        sentStates.set(environmentId, {
          generation,
          signature,
          registration: state.kind === "registered" ? state.registration : null,
        });
      });
      if (state.kind === "registered") {
        const liveActivity = shownLiveActivity();
        if (liveActivity?.deviceId === state.registration.deviceId) {
          await sendLiveActivity(environmentId, liveActivity);
        }
      }
    }),
  );
}

export async function setDirectApnsVoip(next: DirectVoip): Promise<void> {
  voip = next;
  if (lastRequest) await reconcileEnabledEnvironments(lastRequest);
}

export function hasDirectApnsDevice(): boolean {
  return lastRequest !== null;
}

export async function registerDirectApnsDevice(
  configured: RelayDeviceRegistrationRequest,
): Promise<void> {
  const request = { ...configured, ...(await installedPushTarget()) };
  lastRequest = request;
  // Servers connect, reconnect and get re-paired after the app registers its token, and
  // nothing else re-triggers registration for them.
  if (!watchingSessions) {
    watchingSessions = true;
    appAtomRegistry.subscribe(enabledSessionsAtom, () => {
      if (lastRequest) void reconcileEnabledEnvironments(lastRequest);
    });
  }
  await reconcileEnabledEnvironments(request);
}

function settleWithin(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    promise.then(done, done);
  });
}

// Call before removing servers, while they are still connected. A server that does not
// answer in time keeps the device until it next rejects or revokes it.
export async function forgetDirectApnsEnvironments(
  environmentIds: ReadonlyArray<EnvironmentId>,
): Promise<void> {
  const request = lastRequest;
  if (request?.platform === "ios") {
    const state: DirectApnsState = { kind: "unregistered", deviceId: request.deviceId };
    await Promise.all(
      environmentIds
        .filter((environmentId) => sentStates.get(environmentId)?.registration)
        .map((environmentId) => settleWithin(sendState(environmentId, state), FORGET_TIMEOUT_MS)),
    );
  }
  updateSentStates(() => {
    for (const environmentId of environmentIds) sentStates.delete(environmentId);
  });
}

function cardShown(): boolean {
  try {
    dismissEndedAgentLiveActivities();
  } catch {
    // Binaries built before the native dismissEnded method throw; listing still works.
  }
  try {
    return getAgentLiveActivities().length > 0;
  } catch {
    return false;
  }
}

// An ended card's token must never come back: the server would put alerts inside updates to
// a card that no longer shows, instead of sending them plainly.
function shownLiveActivity(): PushLiveActivityRegistration | null {
  if (!cardShown()) lastLiveActivity = null;
  return lastLiveActivity;
}

function sendLiveActivity(
  environmentId: EnvironmentId,
  registration: PushLiveActivityRegistration,
) {
  return runAtomCommand(
    appAtomRegistry,
    serverEnvironment.registerPushLiveActivity,
    { environmentId, input: registration },
    QUIET,
  );
}

// Only servers that already hold this device can push to its Live Activity.
export async function registerDirectLiveActivity(
  registration: PushLiveActivityRegistration,
): Promise<void> {
  lastLiveActivity = registration;
  await Promise.all(
    registeredEnvironmentIds().map((environmentId) =>
      sendLiveActivity(environmentId, registration),
    ),
  );
}

export function __resetDirectApnsRegistrationForTest(): void {
  sentStates.clear();
  registeredListeners.clear();
  lastRequest = null;
  lastLiveActivity = null;
  voip = { kind: "neverOn" };
  watchingSessions = false;
}
