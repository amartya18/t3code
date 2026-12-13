# Home

Home pairs the user's conversation (Main) with a standing Orchestrator in
each environment. Only the Orchestrator needs the stream of routine job
updates. Main keeps the questions that still need a user decision.
See the [Home user guide](../user/home.md).

## Where it runs and who may act

- Any server can run Home. A server's Home is on when `ServerSettings.home`
  has a `threadId`. Each server's Home is independent, and clients list one
  Home per connected environment that has it on
  (`client-runtime/src/state/home.ts`).
- Its state lives in `ServerSettings.home` so every client gets it with the
  settings stream. Clients cannot patch it: the WebSocket settings update drops
  `home`, and only the Home RPCs and Home's own tools write it.
- While Home is on, Main and the configured Orchestrator have fleet access.
  MCP checks the current settings on each call and fleet operations check
  again before acting. The prefixes distinguish roles for clients and tool
  discovery. They confer no grant.
- The two threads have distinct id prefixes and managed folders so refreshing
  one role's instructions or archiving former Homes leaves the other intact.
  Turning Home off revokes both grants before holding queues and interrupting
  active runs. While off, cleanup only archives the remembered pair. Settings
  that fail to decode look like Home is off even when its threads are live.
- Start fresh resets Main's provider session in place. It interrupts the
  active run and queues a `freshContext` message. Holding the queue would
  also hold the fresh message.
- Home threads are always full-access. The MCP mode check stops a caller from
  acting on a thread broader than itself, and approvals need the widest mode.
  Every change Home makes is checked with `readHomeChangeCaller`: a live Home
  run in full-access/default mode. A user who switches Home to plan mode makes
  it read-only.
- Home never launches into its own folder. That folder's AGENTS.md tells the
  agent it is Home, so Home must name a project or pass `scratch:true`.
- Home thread ids start with `home:` so any client can label Home's messages
  without knowing which environment sent them.

## Reaching other environments

On its host, Home's routed tools run `FleetService` in process: the user's reach
over every project, no deletes.

Elsewhere, Home uses the host's peer links like any thread. `McpToolAccess`
forwards only `HOME_ROUTED_TOOLS` for Home, so a full-access link cannot skip
Home's no-delete rule. On the peer the call is an ordinary linked caller, so
Home cannot answer approvals there; only Home on its own host can.

## Watches

`HomeWatcher` batches local domain events and compares the affected thread
shells. `HomeService.report` queues a notification behind the Orchestrator's
current turn. Clients show a status row and the model receives the full
report. Both Home threads are excluded from those reports to avoid loops.

The Orchestrator hands questions and requested results to Main. A blocking
request still open after a grace period also takes a direct path to Main,
including a request from the Orchestrator itself. Both paths use the same
command receipt keyed by Main, source environment, thread and request id.
This lets either path win without sending the same request twice, even
across restarts. Prose questions have no request id and rely on the model.

Linked environments send no events here, so the watcher polls the
`home-launched:` threads Home started there with `t3_thread_list` and feeds
them to the same diff. An environment is polled only while armed: all are armed
at start-up and whenever either Home thread changes, since Home may have just
launched something, and a poll that finds none of Home's threads open there
disarms it. A secret card leaves a thread's status at `running`, so list items
carry `pendingRequest`. A thread missing from a listing is not treated as ended.

The same listing puts every linked thread on the Live Activity card this server
pushes itself (`DirectAgentActivity`), because each server's card otherwise
holds only its own threads. While that card is on, every link is listed each
poll, armed or not. Each thread shows once: a linked Home's thread is left out,
and so is a child delegated from here, which its parent's row already shows,
unless the child is the one waiting on the user. These rows do not go to the
relay, which hears from each environment directly. A thread missing from a
listing does leave the card.

Explicit watches live in `ServerSettings.home`. The hub assigns
`home-launched:` ids before launch so clients can suppress a job's own
notifications without waiting for a settings update. Those threads remain
watched even after settlement. The first observation of a pre-existing
thread normally establishes a baseline. Blocking requests are an exception
because a restart must not strand a question that was already open.
