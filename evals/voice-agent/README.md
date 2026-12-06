# Voice agent

Checks the fork's voice agent instructions (`apps/mobile/src/features/home-voice/voice-project`): it answers what it can without Home, relays the rest once with one short line naming the ask before the send and nothing after it, says Home is still answering instead of reading a reply Home is still writing, keeps Home's news brief with an offer of more, answers Amar's newest line before a reply he missed without dropping Home's news or saying what didn't play, keeps replies plain and short, ends the call only on a clear goodbye, and on a call with another agent relays to that agent and names it instead of Home.

It runs real Claude Code sessions through the Claude Agent SDK on your Claude subscription login. Home's tools are stubs with the real descriptions and schemas that record calls. The run refuses an API key. Each sample starts a fresh session in a temporary copy of the voice project outside the repo, and its clock starts only after the session is up, so the timings cover the model turn and not process startup.

Run from `evals/`:

```sh
pnpm voice-agent --out runs/voice-agent-old --ref origin/main --claude <claude executable>
pnpm voice-agent --out runs/voice-agent --claude <claude executable> --baseline runs/voice-agent-old/results.json
```

`--ref` reads the instructions from a git ref instead of the working tree. Instructions that name `t3_voice_relay` get that relay tool, and older ones get `t3_home_send`, so a baseline runs with the tools it shipped with. `--claude` should be the wrapper voice threads use to turn thinking off. Defaults are `--model opus --effort low --samples 3`. Use `--case relay --samples 1` for a smoke run.

`summary.json` gives the run's API-equivalent cost (the subscription is billed as plan usage instead), pass counts per case, where the words before a tool call landed (`text`, or `thinking`, which the phone never speaks), and median milliseconds from sending the line to the first spoken character and to the first tool call. `results.json` keeps every block. A full run is 69 graded turns, about four minutes. Cases with `before` run those turns first in the same session and grade only the last.
