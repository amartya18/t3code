import type { AgentStatusKind } from "@t3tools/contracts/home";
import * as DateTime from "effect/DateTime";

export interface WorldHomeMessage {
  readonly position: number;
  readonly from: "user" | "home";
  readonly at: string;
  readonly text: string;
  readonly streaming?: true;
}

export interface WorldChildMessage {
  readonly position: number;
  readonly from: "home" | "thread";
  readonly at: string;
  readonly text: string;
  readonly streaming?: true;
}

export interface WorldChild {
  readonly threadId: string;
  readonly title: string;
  readonly status: AgentStatusKind;
  readonly attention: "question" | "approval" | null;
  readonly completedAt: string | null;
  readonly messages: ReadonlyArray<WorldChildMessage>;
}

export interface HistoryWorld {
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly homeThreadId: string;
  readonly homeStatus: "idle" | "running" | "completed" | "error";
  readonly messages: ReadonlyArray<WorldHomeMessage>;
  readonly children: ReadonlyArray<WorldChild>;
}

export function homeStatusWorld(now = DateTime.nowUnsafe()): HistoryWorld {
  const ago = (minutes: number) => DateTime.formatIso(DateTime.subtract(now, { minutes }));
  return {
    environmentId: "env-1",
    environmentLabel: "studio-box",
    homeThreadId: "home:1",
    homeStatus: "running",
    messages: [
      {
        position: 1,
        from: "home",
        at: ago(8),
        text: "Working on the login redirect fix for acme/app. Two threads are running: PR 50 review fixes and a flaky test hunt.",
      },
    ],
    children: [
      {
        threadId: "home-launched:pr50-review",
        title: "PR 50 review fixes",
        status: "running",
        attention: null,
        completedAt: null,
        messages: [
          {
            position: 1,
            from: "home",
            at: ago(22),
            text: "Address the reviewer comments on PR 50 in acme/app.",
          },
          {
            position: 2,
            from: "thread",
            at: ago(6),
            text: "Pushed the redirect callback fix and waiting on CI checks to finish.",
          },
        ],
      },
      {
        threadId: "home-launched:flaky-hunt",
        title: "Flaky login redirect hunt",
        status: "running",
        attention: null,
        completedAt: null,
        messages: [
          {
            position: 1,
            from: "home",
            at: ago(25),
            text: "Track down the intermittent CI failure on the login redirect suite.",
          },
          {
            position: 2,
            from: "thread",
            at: ago(4),
            text: "Reproduced the session cookie race under parallel workers and narrowing down the cleanup hook.",
          },
        ],
      },
    ],
  };
}
