import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { T, useGT } from "gt-react";
import { AppWindow } from "lucide-react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { cn } from "~/lib/utils";

import { previewBridge } from "./previewBridge";
import { openPreviewWindow } from "./previewWindows";

/** Opening an open window focuses it, so `open` also serves as "Focus". */
export function usePreviewWindowActions(runtimeTabId: string | null) {
  const gt = useGT();
  return {
    open: () => {
      if (!runtimeTabId || openPreviewWindow(runtimeTabId)) return;
      toastManager.add({ type: "error", title: gt("Unable to open preview window") });
    },
    close: () => {
      if (!previewBridge || !runtimeTabId) return;
      void previewBridge.window.close(runtimeTabId).catch((error) => {
        toastManager.add({
          type: "error",
          title: gt("Unable to bring preview back"),
          description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
        });
      });
    },
  };
}

export function PreviewWindowPlaceholder(props: {
  readonly runtimeTabId: string;
  readonly className?: string;
}) {
  const { open, close } = usePreviewWindowActions(props.runtimeTabId);
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 bg-background p-4 text-center",
        props.className,
      )}
    >
      <AppWindow className="size-6 text-muted-foreground/70" />
      <p className="text-sm text-muted-foreground">
        <T>This page is open in its own window.</T>
      </p>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={open}>
          <T context="bring a window to the front">Focus</T>
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={close}>
          <T>Bring back</T>
        </Button>
      </div>
    </div>
  );
}

export function PreviewWindowPillButton(props: {
  readonly runtimeTabId: string;
  readonly inWindow: boolean;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const { open, close } = usePreviewWindowActions(props.runtimeTabId);
  if (!previewBridge) return null;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant={props.inWindow ? "secondary" : "ghost"}
          size="icon-xs"
          aria-label={props.inWindow ? gt("Bring back") : gt("Open in window")}
          aria-pressed={props.inWindow ? "true" : "false"}
          disabled={props.disabled}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={props.inWindow ? close : open}
        />
      }
      label={props.inWindow ? gt("Bring back") : gt("Open in window")}
    >
      <AppWindow />
    </SharedTooltipTrigger>
  );
}
