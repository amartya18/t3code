# Home

Home is one agent thread per environment that acts with the user's reach across
every project on that environment and the environments it links to. User guide:
[Home](../user/home.md).

## Where it runs and who may act

- Any server can run Home. A server's Home is on when `ServerSettings.home`
  has a `threadId`. Each server's Home is independent, and clients list one
  Home per connected environment that has it on
  (`client-runtime/src/state/home.ts`).
- Its state lives in `ServerSettings.home` so every client gets it with the
  settings stream. Clients cannot patch it: the WebSocket settings update drops
  `home`, and only the Home RPCs and Home's own tools write it.
- The grant is "this thread is `home.threadId`", read on every MCP call in
  `mcp/homeRouting.ts`. Turning Home off revokes the old thread's reach at
  once, then holds its queue (`queue.hold`, under the orchestrator's thread
  lock) and interrupts its active run. Fleet operations check the grant again
  right before they act. No credential carries it.
- Each server keeps at most one unarchived `home:` thread. The start-up and
  watcher pass archives every other `home:` thread while Home is on, but only
  `parkedThreadId` while it is off: a settings file that fails to decode reads
  as the defaults, which look like Home off while its thread is still live.
- Start fresh keeps the thread and its grant. It interrupts the active run and
  queues a `freshContext` message, which starts a new provider session. It
  never holds the queue, since that would hold the fresh message too.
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

Home is woken by watched thread changes on its host, not by polling.
`HomeWatcher` reads the orchestrator's domain events, batches the threads they
touch, diffs their shells with the desktop-notification transitions, and calls
`HomeService.report`, which queues one notification message in Home's thread
behind its current turn. Clients show it as a status row, and the provider gets
the full report as its turn.

Linked environments send no events here, so the watcher polls the
`home-launched:` threads Home started there with `t3_thread_list` and feeds
them to the same diff. An environment is polled only while armed: all are armed
at start-up and whenever Home's thread changes, since Home may have just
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

Watches live in `ServerSettings.home`. Threads Home launches are watched with
reason `launched`. A thread the watcher first sees was either created after the
server started, so its first state is news, or it already existed, so that
first state is only a baseline. A watched thread found already settled,
archived or deleted at start-up ends its watch.

The server that creates the worker gives it a `home-launched:` id. Older peers
recognize only a `home:` sender, so a linked launch by the Orchestrator carries
its live Home's sender header. The peer uses that header only to choose the id
prefix. The Orchestrator keeps its own permissions, retry keys and message
attribution. The prefix lets the watcher find the worker and clients suppress
notifications without waiting for a settings update.

## Orchestrator

An optional second thread, `home.orchestratorThreadId`, takes the noisy half of
Home's job so the thread the user talks to (Main, still `home.threadId`) stays
quiet. Clients keep keying on `home.threadId` for Main. They read
`home.orchestratorThreadId` to show Main as a text chat, open the Orchestrator
from Activity, count its own asks in the status line, and keep its finished
turns from notifying.

- Its id starts with `home-orchestrator:`, not `home:`, because the clean-up
  pass archives every other `home:` thread. It has its own folder and
  AGENTS.md, and the grant covers both threads, so it launches with the
  `home-launched:` prefix and acts with the user's reach.
- Watch reports go to it while it is live; Main hears only what it passes on
  with `t3_main_notify`. Main hands work over with `t3_orchestrator_send`.
  Launched threads' `t3_home_send` goes to it too; a voice call still talks to
  Main, because the phone speaks Main's replies.
- Turning it on or off rewrites the T3 section of Home's AGENTS.md (Main's or
  Home's) and starts Main fresh, since a provider reads that file only when its
  session starts.
- One notice per request id or run: a notice about a request, or about a
  failed Orchestrator run, uses a message id derived from it, so a repeat
  replays the first command's receipt and Main is woken once, whoever sends it.
- Routine news goes to Main's quiet log, `quiet-log.md` in Home's folder,
  through `t3_main_notify` with `kind: "log"`. It never wakes Main. A plain
  file keeps it out of the database; lines logged since Main's last notice
  ride along with the next one, held in memory, so a restart drops only that
  hint, not the log.
- A result is private to Main. Its notification has a `system` source, which
  every client already hides in Main, so an app from before this change shows
  no card either. The report is only in the message Main's model reads, and
  Main's reply is what the user sees. The source names the result's thread
  because an image path in that reply is a file of that thread, perhaps on
  another machine.
- Main's reply is the only copy the user gets, so `reconcileResults` checks
  each one. A result Main left without a reply gets one more turn, and one
  that keeps losing its turn waits until Main completes another. A turn that
  fails at once, as at a usage limit, would otherwise use up every attempt.
  Text from a turn that failed, was stopped or was cut off by a restart isn't an
  answer: it can be half a reply or the provider's own error, and in the
  continuation Main can believe its lost reply was sent. The resend quotes what
  the user did read.
  Only an exact repeat of a result is dropped; Main judges a reworded one,
  since dropping it would lose an answer to a follow-up question.
- A restart holds a thread's queue until the user writes, which would strand a
  result, so start-up releases Main's and the Orchestrator's queues unless
  Stop ended their last turn.
- An ask's or failure's notification source (`kind: "home"`) names its thread and, for an
  ask on this environment, the request's choices, so web and mobile show it
  in place and a tap answers the thread directly without waking Main. A
  question asked as prose in a final reply has no request id; the watch report
  flags a reply that ends in a question so the Orchestrator still treats it as
  an ask.
- The floor is the fixed rule under the Orchestrator's judgement. Every
  pending question, approval or card on a thread whose news goes to Home gets
  a 3-minute timer, one per request; if it is still pending, and the
  Orchestrator still runs, T3 Code hands it to Main itself. Timers are armed
  apart from report delivery, so a failed report can't skip one. A shell
  names only one pending request, so locally the check reads the thread's
  request records and waiting cards. A linked machine is polled: each poll
  lists everything a waiting thread waits on, and a timer asks that list
  again before telling Main. If the list can't be read, Main is not told; the
  next poll arms the timer again while the request still waits. A machine too
  old to list approvals and cards lists its questions by id, so only the
  approval its listing shows gets a timer, and it counts as pending while the
  listing still shows an approval. Timers live in memory:
  they are armed again at start-up, when the Orchestrator comes on, and when
  a watch starts.
- A secret or link card counts as a question. It is no runtime request: it is
  named by its turn item id and follows the shell's rule for a waiting card
  (a secret card while its run is live, a link card until the user writes or
  a later run completes). An approval gets tap choices only when its provider
  takes a plain accept and decline. A tap answers the whole request, so an
  approval or question whose own words don't fit Main's card uncut gets none.
  A secret or link card on Home's machine shows in Main's card itself, so the
  user answers it there; the value goes straight to the thread's server and
  never into Main. Anything else without tap choices is answered in the
  thread. A text ask closes once Main shows a later request of any kind from
  the same thread: a thread that has moved on to a new request is no longer
  waiting on its earlier text ask.
- The Orchestrator cannot report its own failure or ask anyone but Main, so
  when its run fails, or it waits on a question, approval or card itself, T3
  Code tells Main at once, once per run or request.
