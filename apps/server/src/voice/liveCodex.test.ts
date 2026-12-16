import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { openCodex } from "./liveCodex.ts";
import { LiveTrace } from "./liveProtocol.ts";

const allowance = {
  primary: { usedPercent: 12, windowDurationMins: 10080 },
  secondary: null,
  rateLimitReachedType: null,
  spendControlReached: false,
  credits: { hasCredits: false, unlimited: false, balance: "0" },
  individualLimit: null,
  planType: "prolite",
};
const hook = { enabled: true, async: false, trustStatus: "trusted", matcher: null };
const results: Record<string, unknown> = {
  initialize: { userAgent: "t3_voice/0.177.4 (test)" },
  "account/read": { account: { type: "chatgpt", planType: "prolite" } },
  "account/rateLimits/read": {
    ordinaryUsageAllowed: true,
    rateLimits: allowance,
    rateLimitsByLimitId: { codex: allowance },
  },
  "thread/start": {
    thread: { id: "thread", ephemeral: true },
    sandbox: { type: "readOnly", networkAccess: false },
    modelProvider: "openai",
    instructionSources: [],
  },
  "hooks/list": {
    data: [
      {
        hooks: [
          { eventName: "userPromptSubmit", ...hook },
          { eventName: "preModelRequest", ...hook },
        ],
      },
    ],
  },
  "thread/realtime/start": {},
  "thread/realtime/stop": {},
};

const fakeAppServer = Effect.gen(function* () {
  const out = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const exit = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
  const requests: string[] = [];
  const waiters: Array<{ method: string; count: number; heard: Deferred.Deferred<void> }> = [];
  const held = new Set<string>();
  const write = (body: unknown) =>
    Queue.offerUnsafe(out, new TextEncoder().encode(JSON.stringify(body) + "\n"));
  const notify = (method: string, params: object = {}) =>
    write({ method, params: { threadId: "thread", ...params } });
  const receive = (line: string) => {
    const { id, method } = JSON.parse(line) as { id?: number; method: string };
    if (id === undefined) return;
    requests.push(method);
    const count = requests.filter((name) => name === method).length;
    for (const waiter of waiters)
      if (waiter.method === method && waiter.count === count)
        Deferred.doneUnsafe(waiter.heard, Effect.void);
    if (held.has(method)) return;
    write({ id, result: results[method] });
    if (method === "thread/realtime/start") {
      notify("thread/realtime/started", { version: "v3" });
      notify("thread/realtime/sdp", { sdp: "v=0 answer" });
    }
    if (method === "thread/realtime/stop") notify("thread/realtime/closed", { reason: "stopped" });
  };
  const quit = (code: number) =>
    Effect.andThen(Deferred.succeed(exit, ChildProcessSpawner.ExitCode(code)), Queue.end(out)).pipe(
      Effect.asVoid,
    );
  const handle = ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Deferred.await(exit),
    exitStatus: Effect.never,
    isRunning: Effect.succeed(true),
    kill: () => quit(137),
    unref: Effect.succeed(Effect.void),
    stdin: Sink.forEach((chunk: Uint8Array) =>
      Effect.sync(() => new TextDecoder().decode(chunk).trim().split("\n").forEach(receive)),
    ),
    stdout: Stream.fromQueue(out),
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
  const heard = (method: string, count: number) =>
    Effect.gen(function* () {
      const waiter = { method, count, heard: yield* Deferred.make<void>() };
      waiters.push(waiter);
      if (requests.filter((name) => name === method).length >= count)
        yield* Deferred.succeed(waiter.heard, undefined);
      yield* Deferred.await(waiter.heard);
    });
  return { handle, requests, held, notify, quit, heard };
});

const withCli = Effect.fn(function* (app: Effect.Success<typeof fakeAppServer>) {
  const fs = yield* FileSystem.FileSystem;
  const { join } = yield* Path.Path;
  const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const release = join(
    home,
    ".codex/packages/standalone/releases/0.177.4-x86_64-unknown-linux-musl",
  );
  yield* fs.makeDirectory(join(release, "bin"), { recursive: true });
  yield* fs.writeFileString(join(release, "bin/codex"), "");
  yield* fs.makeDirectory(join(home, ".local/bin"), { recursive: true });
  yield* fs.symlink(join(release, "bin/codex"), join(home, ".local/bin/codex"));
  return { home, spawner: ChildProcessSpawner.make(() => Effect.succeed(app.handle)) };
});

const callOpen = Effect.fn(function* (trace: LiveTrace) {
  const app = yield* fakeAppServer;
  const { home, spawner } = yield* withCli(app);
  const codex = yield* openCodex(trace).pipe(
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
  );
  yield* codex.start("v=0 offer", [], []);
  return { app, codex };
});

const closure = { reason: "transport closed by 203.0.113.9 for user@example.com" };
const realtimeClosed = {
  reason: "realtime",
  method: "thread/realtime/closed",
  detail: "withheld, 52 chars",
};

it.live("keeps the first realtime closure when no request is pending", () =>
  Effect.gen(function* () {
    const trace = new LiveTrace(0);
    const { app, codex } = yield* callOpen(trace);
    const events = yield* codex.events.pipe(Stream.runCollect, Effect.forkScoped);
    app.notify("thread/realtime/closed", closure);
    yield* Fiber.join(events);
    expect(yield* trace.report("client")).toMatchObject({ ...realtimeClosed, stage: "connected" });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("keeps the same closure when an allowance check is waiting, not its cleanup", () =>
  Effect.gen(function* () {
    const trace = new LiveTrace(0);
    const { app, codex } = yield* callOpen(trace);
    app.held.add("account/read");
    const check = yield* Effect.forkScoped(Effect.flip(codex.check));
    yield* app.heard("account/read", 3);
    app.notify("thread/realtime/closed", closure);
    expect(yield* Fiber.join(check)).toBe("closed");
    expect(yield* trace.report("closed")).toMatchObject({
      ...realtimeClosed,
      stage: "connected, awaiting account/read",
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("names a CLI exit, and leaves a hang-up to the fallback once cleanup starts", () =>
  Effect.gen(function* () {
    const exited = new LiveTrace(0);
    const first = yield* callOpen(exited);
    yield* first.app.quit(3);
    yield* first.codex.events.pipe(Stream.runDrain);
    expect(yield* exited.report("client")).toMatchObject({ reason: "exit", detail: "code 3" });

    const hungUp = new LiveTrace(0);
    const { app } = yield* Effect.scoped(callOpen(hungUp));
    expect(app.requests).toContain("thread/realtime/stop");
    expect(yield* hungUp.report("client")).toMatchObject({ reason: "client" });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
