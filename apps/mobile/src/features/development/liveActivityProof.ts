// LOCAL PROOF HOOK — not for commit. Starts PR #70's Live Activity with Home-style data
// when EXPO_PUBLIC_LIVE_ACTIVITY_PROOF=1, so the widget can be filmed in the Simulator.
import { AppState } from "react-native";

import {
  getAgentLiveActivities,
  startAgentLiveActivity,
} from "../agent-awareness/agentLiveActivity";
import { agentActivityText } from "../../widgets/agentActivityWidgetTimeline";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function start() {
  void Promise.all(getAgentLiveActivities().map((existing) => existing.end("immediate"))).then(
    () => {
      const activity = startAgentLiveActivity({
        text: agentActivityText(5),
        title: "T3 Code",
        subtitle: "Home",
        activeCount: 4,
        updatedAt: new Date().toISOString(),
        openPullRequestCount: 2,
        homeDeepLink: "/",
        activities: [
          {
            environmentId: "env-local",
            threadId: "home:main",
            projectTitle: "Home",
            threadTitle: "Home",
            modelTitle: "Opus 5.5",
            phase: "running",
            status: "Working",
            updatedAt: minutesAgo(0),
            deepLink: "/",
          },
          {
            environmentId: "env-local",
            threadId: "home-launched:relay-flake",
            projectTitle: "t3code",
            threadTitle: "Fix the relay test flake",
            modelTitle: "Opus 5.5",
            phase: "waiting_for_approval",
            status: "Approval",
            updatedAt: minutesAgo(1),
            deepLink: "/",
          },
          {
            environmentId: "env-local",
            threadId: "home-launched:live-activity",
            projectTitle: "t3code",
            threadTitle: "Live Activity tells Home's story",
            modelTitle: "Opus 5.5",
            phase: "running",
            status: "Working",
            updatedAt: minutesAgo(2),
            deepLink: "/",
            openPullRequestCount: 1,
          },
          {
            environmentId: "env-local",
            threadId: "own-metro-cache",
            projectTitle: "t3code",
            threadTitle: "Tune the Metro cache",
            modelTitle: "Sonnet 5.5",
            phase: "running",
            status: "Working",
            updatedAt: minutesAgo(3),
            deepLink: "/",
          },
          {
            environmentId: "env-local",
            threadId: "home-launched:mac-cli",
            projectTitle: "t3code",
            threadTitle: "Ship macOS CLI archives",
            modelTitle: "Opus 5.5",
            phase: "completed",
            status: "Done",
            updatedAt: minutesAgo(6),
            deepLink: "/",
            openPullRequestCount: 1,
          },
        ],
      });
      console.log(`[live-activity-proof] started: ${activity !== null}`);
    },
  );
}

if (process.env.EXPO_PUBLIC_LIVE_ACTIVITY_PROOF === "1") {
  // ActivityKit only starts an activity while the app is in the foreground.
  const run = () => setTimeout(start, 3_000);
  if (AppState.currentState === "active") run();
  else {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        sub.remove();
        run();
      }
    });
  }
}
