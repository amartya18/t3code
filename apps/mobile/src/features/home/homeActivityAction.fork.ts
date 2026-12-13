import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";

import type { AppBarAction } from "../../components/ui/AppBar.types";
import { serverEnvironment } from "../../state/server";
import { useOpenThread } from "../threads/thread-inspector-navigation";

/** Main's header action that opens the Orchestrator, shown only while one runs. */
export function useHomeActivityAction(
  environmentId: EnvironmentId,
  threadId: string,
): AppBarAction | null {
  const gt = useGT();
  const openThread = useOpenThread();
  const home = useAtomValue(serverEnvironment.settingsValueAtom(environmentId))?.home;
  const orchestratorThreadId = home?.threadId === threadId ? home.orchestratorThreadId : null;
  if (orchestratorThreadId === null || orchestratorThreadId === undefined) return null;
  return {
    accessibilityLabel: gt`Activity`,
    icon: "bubble.left.and.bubble.right",
    separateBackground: false,
    onPress: () => {
      void Haptics.selectionAsync();
      openThread({ environmentId, threadId: orchestratorThreadId });
    },
  };
}
