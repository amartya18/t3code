import { useAtom, useAtomValue } from "@effect/atom-react";
import type { LegendListRef } from "@legendapp/list/react";
import { useGT } from "gt-react";
import { ReplyIcon } from "lucide-react";
import { use, useRef, useState, type ReactNode, type RefObject } from "react";
import { useComposerHandleContext } from "~/composerHandleContext";
import { cn } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { homeQuestionsAtom } from "~/state/home";
import { ComposerBanner } from "../chat/ComposerBanner";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { Button } from "../ui/button";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { DraftId, type ComposerThreadTarget } from "~/composerDraftStore";
import { useHomeTexting } from "./homeTexting.fork";
import { homeDraftKey, homeReplyAtom, type HomeReply } from "@t3tools/client-runtime/state/home";

export function useHomeComposer(
  environmentId: EnvironmentId,
  threadId: ThreadId | undefined,
  routeThreadKey: string,
  queuedRunEdit: { isEditing: boolean; draftTarget: ComposerThreadTarget },
) {
  const main = useHomeTexting(environmentId, threadId);
  const homeReply = useAtomValue(
    homeReplyAtom(main && !queuedRunEdit.isEditing ? routeThreadKey : null),
  );
  const composerDraftTarget =
    homeReply?.source?.notice === "ask"
      ? DraftId.make(homeDraftKey(routeThreadKey, homeReply))
      : queuedRunEdit.draftTarget;
  return { homeReply, composerDraftTarget };
}

export function jumpToHomeItem(listRef: RefObject<LegendListRef | null>, id: string) {
  const list = listRef.current;
  if (!list) return;
  const rows: readonly MessagesTimelineRow[] = list.getState().data;
  const index = rows.findIndex((row) =>
    row.kind === "message"
      ? row.message.id === id
      : row.kind === "work" &&
        row.groupedEntries.some((entry) => entry.projectedItem?.item.id === id),
  );
  if (index < 0) return;
  void list.scrollToIndex({ index, viewPosition: 0.5, animated: false }).then(() => {
    if (listRef.current !== list) return;
    const element: HTMLElement | undefined = list.getState().elementAtIndex(index);
    const card = element?.querySelector<HTMLElement>("[data-home-item]");
    if (card?.dataset.homeItem === id) card.focus({ preventScroll: true });
  });
}

export function HomeBubble({
  target,
  mine,
  children,
  canReply = true,
  showReply,
}: {
  target: HomeReply;
  mine?: boolean;
  children: ReactNode;
  canReply?: boolean;
  showReply?: boolean;
}) {
  const gt = useGT();
  const { routeThreadKey, canOperateThread } = use(TimelineRowCtx);
  const composer = useComposerHandleContext();
  const start = useRef<{ x: number; y: number } | null>(null);
  const [actions, setActions] = useState(false);
  const reply = () => {
    if (!canOperateThread || !canReply) return;
    appAtomRegistry.set(homeReplyAtom(routeThreadKey), target);
    setActions(false);
    composer?.current?.focusAtEnd();
  };
  return (
    <div className={cn("flex min-w-0", mine && "justify-end")}>
      <div
        data-home-item={target.id}
        tabIndex={-1}
        className={cn(
          "group/talk relative min-w-0 max-w-[calc(100%-2.5rem)] rounded-2xl outline-none focus:ring-inset focus:ring-2 focus:ring-ring/50 sm:max-w-[80%]",
          mine ? "w-fit" : "w-fit rounded-bl-md bg-muted/70 px-3 py-2",
          target.source?.notice === "ask" && "my-1 border bg-card px-3.5 py-3",
          canReply && target.source?.notice === "ask" && "border-warning/40",
        )}
        onTouchStart={(event) => {
          const point = event.touches[0];
          start.current =
            event.touches.length === 1 && point ? { x: point.clientX, y: point.clientY } : null;
        }}
        onTouchCancel={() => {
          start.current = null;
        }}
        onTouchEnd={(event) => {
          const point = event.changedTouches[0];
          const from = start.current;
          start.current = null;
          if (
            point &&
            from &&
            point.clientX - from.x >= 55 &&
            Math.abs(point.clientY - from.y) < 30
          )
            reply();
        }}
        onContextMenu={(event) => {
          if (
            !canOperateThread ||
            !event.currentTarget.ownerDocument.defaultView?.matchMedia("(pointer: coarse)").matches
          )
            return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          setActions(true);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setActions(false);
        }}
      >
        {children}
        {canReply && canOperateThread && showReply ? (
          <Button variant="ghost-muted" size="compact" onClick={reply}>
            <ReplyIcon aria-hidden />
            {gt`Reply in chat`}
          </Button>
        ) : canReply && canOperateThread && target.text.trim() ? (
          <div
            className={cn(
              "absolute top-1/2 -translate-y-1/2 px-1 group-hover/talk:opacity-100 focus-within:opacity-100",
              mine ? "right-full" : "left-full",
              !actions &&
                "pointer-events-none opacity-0 group-hover/talk:pointer-events-auto focus-within:pointer-events-auto",
            )}
          >
            <Button
              size="icon-sm"
              variant="ghost-muted"
              onClick={reply}
              aria-label={gt`Reply to ${{ message: target.text }}`}
              title={gt`Reply`}
            >
              <ReplyIcon aria-hidden />
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function HomeReplyPreview({
  threadKey,
  onJump,
}: {
  threadKey: string;
  onJump: (id: string) => void;
}) {
  const gt = useGT();
  const [reply, setReply] = useAtom(homeReplyAtom(threadKey));
  const questions = useAtomValue(homeQuestionsAtom(threadKey));
  if (!reply) return null;
  const stale = reply.source?.notice === "ask" && !questions.some((q) => q.itemId === reply.id);
  return (
    <ComposerBanner.Root detached className="mb-2">
      <ComposerBanner.Row>
        <ComposerBanner.Icon>
          <ReplyIcon aria-hidden />
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          <button
            type="button"
            className="flex min-w-0 flex-1 flex-col py-1 text-left"
            onClick={() => onJump(reply.id)}
          >
            <span className="font-medium">
              {stale ? gt`Question no longer open` : gt`Replying to ${{ name: reply.title }}`}
            </span>
            <span className="line-clamp-2 text-muted-foreground">{reply.text}</span>
          </button>
        </ComposerBanner.Content>
        <ComposerBanner.Actions>
          <ComposerBanner.Dismiss aria-label={gt`Cancel reply`} onClick={() => setReply(null)} />
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
    </ComposerBanner.Root>
  );
}
