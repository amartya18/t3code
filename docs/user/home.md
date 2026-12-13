# Home

Home works across your projects. Ask it to start threads,
check on them, answer their questions, approve their requests, rename, settle,
snooze or archive them.

Each environment can run its own Home: the desktop app, or a T3 Code server you
keep running elsewhere, such as a home server. Turn Home on wherever you want
one.

## Start Home

Open **Settings → Home** in the desktop app, the web app or the mobile app. When
the app is connected to several environments, each has its own block. Pick a
model there and turn Home on. Each Home then sits at the top of the sidebar,
labeled with its environment when that is not this device. Open it from there,
from the command palette, or with its keyboard shortcut, which steps through
your Homes when you have more than one.

Home always runs in full access. It can approve requests in your other threads,
so choose a model you trust with that.

## Working through Home

Talk to Main in Home. It can check progress directly while a second agent,
the Orchestrator, starts threads and follows their work. Both use the model
you choose when you turn on Home.

Tell Main which results you want back. It brings questions and approvals into
your conversation. Reply there, or open the linked thread to answer directly.
If a blocking request stays open, Home brings it to Main even if the
Orchestrator misses it.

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

## Several Homes

Each Home has its own conversations, model, instructions and notes on its own
environment. A thread one Home starts shows under that Home, unless it runs on
another environment that has its own Home on. To swap where Home runs, turn it
on in the new place and off in the old one. Ask the old Home to
hand over any notes it should keep first.

## Instructions and fresh starts

Home's `AGENTS.md` lives in its folder on the environment it runs on. When that
is this device, **Settings → Home → Instructions** opens it. Add standing
instructions below T3 Code's section, including where Home should keep what it
learns. Its folder is scratch space only.

**Start fresh** clears what Home remembers of its chat. It stays the same
thread, and the history above stays visible, but Home no longer sees it. Its
instructions carry over.

Turning Home off stops both agents and archives their threads. Turning it on
again resumes both conversations.
