import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { MessagesSquareIcon } from "lucide-react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { Button } from "../ui/button";

export function HomeActivityButton(props: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const orchestratorThreadId = useEnvironmentSettings(props.threadRef.environmentId, (settings) =>
    settings.home.threadId === props.threadRef.threadId ? settings.home.orchestratorThreadId : null,
  );
  if (orchestratorThreadId === null) return null;
  return (
    <Button
      variant="ghost-muted"
      size="compact"
      className="ms-auto shrink-0"
      onClick={() =>
        useRightPanelStore.getState().openThread(props.threadRef, orchestratorThreadId)
      }
    >
      <MessagesSquareIcon aria-hidden />
      {gt({ context: "Opens the Orchestrator's chat beside Home" })`Activity`}
    </Button>
  );
}
