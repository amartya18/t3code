# Voice agent

Checks the fork's voice agent instructions (`apps/mobile/src/features/home-voice/voice-project`): it answers what it can without Home, relays the rest once with one short line naming the ask before the send and nothing after it, says Home is still answering instead of reading a reply Home is still writing, keeps Home's news brief with an offer of more, answers Amar's newest line before a reply he missed without dropping Home's news or saying what didn't play, keeps replies plain and short, ends the call only on a clear goodbye, and on a call with another agent relays to that agent and names it instead of Home.

It runs real Claude Code sessions through the Claude Agent SDK on your Claude subscription login. Home's tools are stubs with the real descriptions and schemas that record calls. The run refuses an API key. Each sample starts a fresh session in a temporary copy of the voice project outside the repo, and its clock starts only after the session is up, so the timings cover the model turn and not process startup.

Run from `evals/`:

```sh
pnpm voice-agent --out runs/voice-agent-old --ref origin/main --claude <claude executable>
pnpm voice-agent --out runs/voice-agent --claude <claude executable> --baseline runs/voice-agent-old/results.json
```

`--ref` reads the instructions from a git ref instead of the working tree. Instructions that name `t3_voice_relay` get that tool, and older ones get `t3_home_send`. `--claude` should be the wrapper voice threads use to turn thinking off. Defaults are `--model opus --effort low --samples 3`. Use `--case relay --samples 1` for a smoke run.

`summary.json` gives pass counts per case, where the words before a tool call landed (`text`, or `thinking`; on a call the server speaks a non-empty thinking block that comes right before a tool call in the same message, and no other thinking), and median milliseconds from sending the line to the first spoken character and to the first tool call. `results.json` keeps every block. A full run is 69 graded turns, about four minutes. Cases with `before` run those turns first in the same session and grade only the last.

## History

`history/` checks how the voice agent answers from Home's history: it reads Home's newest 10 messages, then searches with `t3_home_search` and reads a thread with `t3_home_thread_read`, three looks at most, and relays what it can't find. It runs the shipped instructions unchanged against Home's real tools: their descriptions and schemas, the server's search ranker, and stubs that mirror `HomeService.readThread` and `HomeService.search` over a made-up Home of 164 messages and its threads. The 19 cases put facts near, 21 to 60, or over 100 messages back, add controls that must relay, and ask once when something first happened.

It grades what Amar hears. The server's rule for a thinking line right before a tool call and the phone's `threadEvent` decide which replies are spoken, so a line between two looks is dropped and a line before the relay is kept. The report shows `selfTalk` (words between looks) and `silentRelay` (a relay after a look with no line before it) both raw and heard.

Run from `evals/`:

```sh
pnpm voice-agent:history --out runs/voice-history/<name> --claude <claude executable>
```

Defaults are `--arm ship --world r4 --samples 9 --model opus --effort low`, 171 samples. Use `--case older-settled,older-home-far,not-there --samples 1` for a smoke run. `report.md` sets each measure beside round 4's `v3r4` from `runs/voice-history/r4/summary.json` (`--vs` names another summary). Correct a misgraded sample in `<out>/overrides.json` (`arm`, `id`, `sample`, `from`, `to`, `reason`), then rerun with the same flags and `--resume`. That regrades the saved samples and runs only the missing ones. A run that hits a usage limit stops with the error instead of grading it.
