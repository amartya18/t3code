# Home

Home is one agent that works across your projects. Ask it to start threads,
check on them, answer their questions, approve their requests, rename, settle,
snooze or archive them.

Each environment can run its own Home: the desktop app, or a T3 Code server you
keep running elsewhere, such as a home server. Add Home wherever you want one.

## Start Home

Open **Settings → Home**. On desktop and web, select **Add Home** and choose
an environment, even if only one is available. Pick a model and select
**Add Home** to confirm. On mobile, tap **Turn on Home** for the environment
you want. Home starts with that environment's default model.

Home always runs in full access. It can approve requests in your other threads,
so choose a model you trust with that.

On desktop and web, the sidebar lists each Home by environment. Hover over
a Home to see which threads need you. Open a Home from the sidebar or the
command palette. The Home keyboard shortcut steps through your Homes.

## What Home does on its own

- Threads Home starts are normal threads in your sidebar. You can open and steer
  them yourself.
- Home links every thread it mentions. Click a link to open that thread.
- Home hears about the threads it started on its own environment when they
  finish, fail, ask a question or need an approval, even while no app is open.
  You are not notified about those threads; Home tells you what matters in its
  own thread.
- Home leaves the threads you started alone. Ask it to watch a thread, or every
  thread on its environment, when you want it to step in.
- Home cannot delete threads or projects.
- Agents you connect to T3 Code over MCP read Home's latest messages and the
  threads it started with `t3_home_read`, which never wakes it. To give Home a
  task, they use `t3_home_send`, which finds Home's thread for them.
- A message sent to Home while it works, from the app or over MCP, joins its
  current turn at its next tool call instead of cutting off its reply.

## Other environments

Home reaches the environments its own environment is linked to, the same ones
any thread there can use. To let Home work on another machine, link that
machine from Home's environment; see
[Link another environment](./remote-access.md#link-another-environment).

In a linked environment Home can start threads, read them, send messages and
answer questions. Only you can approve requests there. Threads Home starts
there wake it the same way as threads on its own environment, checked about
every 30 seconds.

## Machine pressure alerts

When disk space, memory, CPU or disk I/O reaches a severe level, the machine
alerts its own Home. A busy Home queues the notice. If that Home is off or
cannot accept the notice, the first available Home that checks over a
**Full access** link takes the incident. Link the machine you want to monitor
from the machine running Home. Both servers need to support pressure alerts.

The same Home gets updates and the all-clear after ten calm minutes. Linked
Homes check about every 30 seconds. If none can connect before the incident
ends, they miss it. The machine keeps pending updates for the chosen Home for
up to a day after recovery or until the server restarts. Revoking the link
stops delivery for that incident, even if you reconnect with a new link or turn
local Home back on. The next incident starts with local Home again. The
[sidebar warning](./background-service.md) works even without Home.

## Several Homes

Each Home has its own thread, model, instructions and notes. A thread that
Home starts appears under the Home on the machine where the thread runs.
If that machine has no Home, the thread appears under the first Home in the
list with a link to that machine.

To move Home, add it on the new machine. Ask the old Home to hand over any
notes you want to keep before removing it.

## Orchestrator

With many threads running, Home's chat fills with their reports. Turn on the
**Orchestrator** in **Settings → Home** to split Home in two. The Orchestrator
starts, watches and settles threads in its own thread, and Home only talks with
you. Home hears about a thread only when it needs you, when a job fails, or with
a result you asked for, such as "tell me when it merges". A question shows in
Home under its thread's name: tap a choice, or answer several in one message
("30 days, and yes, book it") and Home replies to the right threads. A question
or approval the Orchestrator leaves waiting reaches Home after a few minutes
anyway.

Routine news, such as a PR merging, stays out of Home. Ask Home "what
happened?" and it reads its log, or open **Activity** at the top of Home to see
and talk to the Orchestrator.

Turning the Orchestrator on or off starts Home fresh. The Orchestrator has its
own `AGENTS.md` and also follows the instructions in Home's. A
[skill kept on](./composer.md#keep-a-skill-on) in Home also applies to the
Orchestrator and to new threads it starts, on this device and on linked ones. A
mode you set on the Orchestrator itself lasts until you next change Home's.

## Instructions and fresh starts

Home's `AGENTS.md` lives in its folder on the environment it runs on. When that
is this device, **Settings → Home → Instructions** opens it. Add standing
instructions below T3 Code's section, including where Home should keep what it
learns. Its folder is scratch space only.

**Start fresh** clears what Home remembers of its chat. It stays the same
thread, and the history above stays visible, but Home no longer sees it. Its
instructions carry over.

Removing Home stops it from acting and archives its thread. Each environment
keeps one Home thread: adding Home there again brings the same thread back.
While an environment is offline, its Home can't be changed or removed.
