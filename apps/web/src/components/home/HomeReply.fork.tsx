import { useAtom, useAtomValue } from "@effect/atom-react";
import type { LegendListRef } from "@legendapp/list/react";
import { useGT } from "gt-react";
import { ReplyIcon } from "lucide-react";
import {
  createContext,
  use,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useComposerHandleContext } from "~/composerHandleContext";
import { isEditableFocused } from "~/lib/editableFocus";
import { cn } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { homeQuestionsAtom } from "~/state/home";
import { ComposerBanner } from "../chat/ComposerBanner";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import type { MessagesTimelineHistoryControls } from "../chat/MessagesTimeline";
import { toastManager } from "../ui/toast";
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
  if (!list) return false;
  const rows: readonly MessagesTimelineRow[] = list.getState().data;
  const row = rows.find((row) =>
    row.kind === "message"
      ? row.message.id === id
      : row.kind === "work" &&
        row.groupedEntries.some((entry) => entry.projectedItem?.item.id === id),
  );
  if (!row) return false;
  void list.scrollToKey({ key: row.id, viewPosition: 0.5, animated: false }).then(() => {
    if (listRef.current !== list) return;
    const state = list.getState();
    const current = state.data.findIndex((item: MessagesTimelineRow) => item.id === row.id);
    if (current < 0) return;
    const element: HTMLElement | undefined = state.elementAtIndex(current);
    const card = element?.querySelector<HTMLElement>(`[data-home-item="${CSS.escape(id)}"]`);
    if (!card) return;
    card.focus({ preventScroll: true });
    card.setAttribute("data-home-jump", "");
    card.addEventListener("blur", () => card.removeAttribute("data-home-jump"), { once: true });
  });
  return true;
}

export const HomeMessageJump = createContext<((id: string) => void) | null>(null);

export function useHomeMessageJump(
  listRef: RefObject<LegendListRef | null>,
  threadKey: string,
  rows: readonly MessagesTimelineRow[],
  history: MessagesTimelineHistoryControls | undefined,
  navigate: () => void,
) {
  const gt = useGT();
  const pending = useRef<{
    threadKey: string;
    id: string;
    before: readonly MessagesTimelineRow[];
  } | null>(null);
  const unavailable = () =>
    toastManager.add({ type: "warning", title: gt`This context is no longer available.` });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls LegendList after it installs the requested history page
  useLayoutEffect(() => {
    const target = pending.current;
    if (!target || history?.loading) return;
    if (target.threadKey === threadKey && target.before === rows && history && !history.error)
      return;
    pending.current = null;
    if (target.threadKey === threadKey && !jumpToHomeItem(listRef, target.id)) unavailable();
  }, [history, listRef, rows, threadKey, unavailable]);
  return (id: string) => {
    pending.current = null;
    navigate();
    if (jumpToHomeItem(listRef, id)) return;
    if (!history || history.error) return unavailable();
    pending.current = { threadKey, id, before: rows };
    history.onLoadEarlier(id);
  };
}

export function HomeSentQuote({ id, children }: { id: string; children: ReactNode }) {
  const jump = use(HomeMessageJump);
  return (
    <div
      role="button"
      tabIndex={0}
      className="mb-2 cursor-pointer rounded-sm hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("a,button")) return;
        if (!event.currentTarget.ownerDocument.getSelection()?.isCollapsed) return;
        jump?.(id);
      }}
      onKeyDown={(event) => {
        if (event.currentTarget !== event.target || (event.key !== "Enter" && event.key !== " "))
          return;
        event.preventDefault();
        jump?.(id);
      }}
    >
      {children}
    </div>
  );
}

export function HomeBubble({
  target,
  mine,
  children,
  canReply = true,
  wide = false,
  onJump,
}: {
  target: HomeReply;
  mine?: boolean;
  children: ReactNode;
  canReply?: boolean;
  wide?: boolean;
  onJump?: (id: string) => void;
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
    <div className={cn("flex min-w-0", mine && "justify-end", !target.source && "pb-2")}>
      <div
        data-home-item={target.id}
        tabIndex={-1}
        className={cn(
          "group/talk relative min-w-0 max-w-[calc(100%-2.5rem)] rounded-2xl outline-2 -outline-offset-2 outline-transparent focus-visible:outline-ring/60 data-[home-jump]:outline-ring/60 sm:max-w-[80%]",
          wide ? "w-[38rem]" : "w-fit",
          !mine && "rounded-bl-md border border-border",
          !mine &&
            (target.source?.notice === "ask"
              ? "my-1 bg-card px-3.5 py-3"
              : "bg-foreground/8 px-3 py-2 dark:bg-foreground/10"),
          canReply && target.source?.approval && "border-warning/40",
        )}
        onTouchStart={(event) => {
          const point = event.touches[0];
          start.current =
            !isEditableFocused(event.target) && event.touches.length === 1 && point
              ? { x: point.clientX, y: point.clientY }
              : null;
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
            isEditableFocused(event.target) ||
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
        {mine && onJump ? <HomeMessageJump value={onJump}>{children}</HomeMessageJump> : children}
        {canReply && canOperateThread && target.text.trim() ? (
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
