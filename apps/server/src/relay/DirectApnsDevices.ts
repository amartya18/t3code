import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  PushDeviceRegistration,
  type PushVoipRegistration,
} from "@t3tools/contracts/pushNotifications";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import type { DirectPushDevice } from "./directAgentActivityPolicy.ts";

// APNs tokens are bearer-like identifiers for pushing to a phone, so they live in the secret
// store rather than in settings.json or the database.
const DEVICES_SECRET = "direct-apns-devices";

const StoredPushDevice = Schema.Struct({
  ...PushDeviceRegistration.fields,
  // The auth session that registered the device; revoking it stops the device's pushes.
  sessionId: AuthSessionId,
  activityPushToken: Schema.optional(Schema.String),
  activityArmedAt: Schema.optional(Schema.String),
  voipToken: Schema.optional(Schema.String),
});
type StoredPushDevice = typeof StoredPushDevice.Type;
const DevicesJson = Schema.fromJsonString(Schema.Array(StoredPushDevice));
const decodeDevices = Schema.decodeUnknownEffect(DevicesJson);
const encodeDevices = Schema.encodeEffect(DevicesJson);

export class DirectApnsDevices extends Context.Service<
  DirectApnsDevices,
  {
    /**
     * Keeps the device's Live Activity token: a preference refresh does not end its card. Drops
     * its VoIP token when another session registers it.
     * Revoking `sessionId` forgets the device; its expiry does not.
     */
    readonly register: (
      device: PushDeviceRegistration,
      sessionId: AuthSessionId,
    ) => Effect.Effect<void, ServerSecretStore.SecretStoreError>;
    readonly unregister: (
      deviceId: string,
    ) => Effect.Effect<void, ServerSecretStore.SecretStoreError>;
    readonly list: Effect.Effect<
      ReadonlyArray<DirectPushDevice>,
      ServerSecretStore.SecretStoreError
    >;
    /** Returns the updated device, or none when the device never registered. */
    readonly setActivityToken: (input: {
      readonly deviceId: string;
      readonly activityPushToken: string;
      readonly armedAt: string;
    }) => Effect.Effect<Option.Option<DirectPushDevice>, ServerSecretStore.SecretStoreError>;
    /** Drops an ended or rejected card's token, unless the device has since registered a new one. */
    readonly clearActivityToken: (input: {
      readonly deviceId: string;
      readonly activityPushToken: string;
    }) => Effect.Effect<void, ServerSecretStore.SecretStoreError>;
    /**
     * Lets agents call the device. Only `sessionId`, the session that registered the device,
     * may; returns none for any other, or when the device never registered.
     */
    readonly setVoipToken: (
      input: PushVoipRegistration,
      sessionId: AuthSessionId,
    ) => Effect.Effect<Option.Option<DirectPushDevice>, ServerSecretStore.SecretStoreError>;
    readonly clearVoipToken: (
      input: { readonly deviceId: string },
      sessionId: AuthSessionId,
    ) => Effect.Effect<void, ServerSecretStore.SecretStoreError>;
    /**
     * Stops alerts to a token APNs rejected, unless the device has since registered a new one.
     * A device agents can still call stays, alert-free; any other is forgotten.
     */
    readonly rejectAlertToken: (input: {
      readonly deviceId: string;
      readonly apnsToken: string;
    }) => Effect.Effect<void, ServerSecretStore.SecretStoreError>;
    /** Stops calls to a VoIP token APNs rejected, unless the device has since sent a new one. */
    readonly rejectVoipToken: (input: {
      readonly deviceId: string;
      readonly voipToken: string;
    }) => Effect.Effect<void, ServerSecretStore.SecretStoreError>;
  }
>()("t3/relay/DirectApnsDevices") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const sessions = yield* SessionStore.SessionStore;
  // Registrations, Live Activity token changes and APNs rejections all rewrite one file.
  const lock = yield* Semaphore.make(1);

  const read = secrets.get(DEVICES_SECRET).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed<ReadonlyArray<StoredPushDevice>>([]),
        onSome: (bytes) =>
          decodeDevices(new TextDecoder().decode(bytes)).pipe(
            // A corrupt file must not block registering a fresh token.
            Effect.orElseSucceed((): ReadonlyArray<StoredPushDevice> => []),
          ),
      }),
    ),
  );

  const modify = (
    change: (devices: ReadonlyArray<StoredPushDevice>) => ReadonlyArray<StoredPushDevice>,
  ) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* read;
        const next = change(current);
        if (next.length === current.length && next.every((device, i) => device === current[i])) {
          return next;
        }
        const encoded = yield* encodeDevices(next).pipe(Effect.orDie);
        yield* secrets.set(DEVICES_SECRET, new TextEncoder().encode(encoded));
        return next;
      }),
    );

  const updateDevice = (deviceId: string, change: (device: StoredPushDevice) => StoredPushDevice) =>
    modify((devices) =>
      devices.map((device) => (device.deviceId === deviceId ? change(device) : device)),
    );

  yield* sessions.streamChanges.pipe(
    Stream.runForEach((change) =>
      change.type === "clientRemoved" && change.revoked
        ? modify((devices) =>
            devices.filter((device) => device.sessionId !== change.sessionId),
          ).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("failed to forget push devices of a revoked session", { cause }),
            ),
          )
        : Effect.void,
    ),
    Effect.forkScoped({ startImmediately: true }),
  );

  return DirectApnsDevices.of({
    register: Effect.fn("DirectApnsDevices.register")(function* (registration, sessionId) {
      yield* modify((devices) => {
        const existing = devices.find((device) => device.deviceId === registration.deviceId);
        const device: StoredPushDevice = {
          ...registration,
          sessionId,
          ...(existing?.activityPushToken === undefined
            ? {}
            : {
                activityPushToken: existing.activityPushToken,
                activityArmedAt: existing.activityArmedAt,
              }),
          ...(existing?.voipToken === undefined || existing.sessionId !== sessionId
            ? {}
            : { voipToken: existing.voipToken }),
        };
        return [...devices.filter((other) => other.deviceId !== device.deviceId), device];
      });
    }),
    unregister: Effect.fn("DirectApnsDevices.unregister")(function* (deviceId) {
      yield* modify((devices) => devices.filter((device) => device.deviceId !== deviceId));
    }),
    list: lock.withPermits(1)(read),
    setActivityToken: Effect.fn("DirectApnsDevices.setActivityToken")(function* (input) {
      const devices = yield* updateDevice(input.deviceId, (device) =>
        device.activityPushToken === input.activityPushToken
          ? device
          : {
              ...device,
              activityPushToken: input.activityPushToken,
              activityArmedAt: input.armedAt,
            },
      );
      return Option.fromUndefinedOr(devices.find((device) => device.deviceId === input.deviceId));
    }),
    clearActivityToken: Effect.fn("DirectApnsDevices.clearActivityToken")(function* (input) {
      yield* updateDevice(input.deviceId, (device) => {
        if (device.activityPushToken !== input.activityPushToken) return device;
        const { activityPushToken: _token, activityArmedAt: _armedAt, ...rest } = device;
        return rest;
      });
    }),
    setVoipToken: Effect.fn("DirectApnsDevices.setVoipToken")(function* (input, sessionId) {
      const devices = yield* updateDevice(input.deviceId, (device) =>
        device.sessionId !== sessionId || device.voipToken === input.voipToken
          ? device
          : { ...device, voipToken: input.voipToken },
      );
      return Option.fromUndefinedOr(
        devices.find(
          (device) => device.deviceId === input.deviceId && device.sessionId === sessionId,
        ),
      );
    }),
    clearVoipToken: Effect.fn("DirectApnsDevices.clearVoipToken")(function* (input, sessionId) {
      yield* updateDevice(input.deviceId, (device) => {
        if (device.sessionId !== sessionId || device.voipToken === undefined) return device;
        const { voipToken: _token, ...rest } = device;
        return rest;
      });
    }),
    rejectAlertToken: Effect.fn("DirectApnsDevices.rejectAlertToken")(function* (input) {
      yield* modify((devices) =>
        devices.flatMap((device) => {
          if (device.deviceId !== input.deviceId || device.apnsToken !== input.apnsToken) {
            return [device];
          }
          return device.voipToken === undefined ? [] : [{ ...device, notificationsEnabled: false }];
        }),
      );
    }),
    rejectVoipToken: Effect.fn("DirectApnsDevices.rejectVoipToken")(function* (input) {
      yield* updateDevice(input.deviceId, (device) => {
        if (device.voipToken !== input.voipToken) return device;
        const { voipToken: _token, ...rest } = device;
        return rest;
      });
    }),
  });
});

export const layer = Layer.effect(DirectApnsDevices, make);
