import { useAtomValue } from "@effect/atom-react";
import type { LegendListRef } from "@legendapp/list/react";
import { useGT } from "gt-react";
import { ReplyIcon } from "lucide-react";
import {
  createContext,
  use,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useComposerHandleContext } from "~/composerHandleContext";
import { isEditableFocused } from "~/lib/editableFocus";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { homeComposerReplyAtom, legacyHomeRepliesAtom } from "~/state/home";
import { ComposerBanner } from "../chat/ComposerBanner";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import type { MessagesTimelineHistoryControls } from "../chat/MessagesTimeline";
import { toastManager } from "../ui/toast";
import { Button } from "../ui/button";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DraftId, type ComposerThreadTarget } from "~/composerDraftStore";
import { useHomeTexting } from "./homeTexting.fork";
import {
  homeReplyText,
  homeDraftKey,
  homeReplyAtom,
  type HomeReply,
  type SentHomeReply,
} from "@t3tools/client-runtime/state/home";
import type { HomeDay, HomeTimeMark } from "@t3tools/client-runtime/state/home-time";
import "./homeTime.fork.css";

export function useHomeComposer(
  environmentId: EnvironmentId,
  threadId: ThreadId | undefined,
  routeThreadKey: string,
  queuedRunEdit: { isEditing: boolean; draftTarget: ComposerThreadTarget },
) {
  const main = useHomeTexting(environmentId, threadId);
  const homeReply = useAtomValue(
    homeComposerReplyAtom(main && !queuedRunEdit.isEditing ? routeThreadKey : null),
  );
  const composerDraftTarget =
    homeReply?.source?.notice === "ask"
      ? DraftId.make(homeDraftKey(routeThreadKey, homeReply))
      : queuedRunEdit.draftTarget;
  return { homeReply, composerDraftTarget };
}

function jumpToHomeItem(listRef: RefObject<LegendListRef | null>, id: string) {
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
  const animated = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return list.scrollToKey({ key: row.id, viewPosition: 0.5, animated }).then(() => {
    if (listRef.current !== list) return;
    const state = list.getState();
    const current = state.data.findIndex((item: MessagesTimelineRow) => item.id === row.id);
    if (current < 0) return;
    const element: HTMLElement | undefined = state.elementAtIndex(current);
    const card = element?.querySelector<HTMLElement>(`[data-home-item="${CSS.escape(id)}"]`);
    if (!card) return;
    card.setAttribute("data-home-jump", "");
    if (isEditableFocused(card.ownerDocument.activeElement)) {
      window.setTimeout(() => card.removeAttribute("data-home-jump"), 1200);
      return;
    }
    card.focus({ preventScroll: true });
    card.addEventListener("blur", () => card.removeAttribute("data-home-jump"), { once: true });
  });
}

export const HomeMessageJump = createContext<ReturnType<typeof useHomeMessageJump> | null>(null);

export function useHomeMessageJump(
  listRef: RefObject<LegendListRef | null>,
  threadKey: string | null,
  rows: readonly MessagesTimelineRow[],
  history: MessagesTimelineHistoryControls | undefined,
  navigate: () => void,
) {
  const gt = useGT();
  const legacy = useAtomValue(
    legacyHomeRepliesAtom(history?.hasMoreHistory || history?.gaps?.length ? null : threadKey),
  );
  const [pending, setPending] = useState<{
    threadKey: string;
    id: string;
    before: readonly MessagesTimelineRow[];
  } | null>(null);
  if (pending && pending.threadKey !== threadKey) setPending(null);
  const unavailable = () =>
    toastManager.add({ type: "warning", title: gt`This context is no longer available.` });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls LegendList after it installs the requested history page
  useLayoutEffect(() => {
    if (!pending || history?.loading) return;
    if (pending.before === rows && history && !history.error) return;
    const frame = requestAnimationFrame(() => {
      const result = jumpToHomeItem(listRef, pending.id);
      if (!result) unavailable();
      setPending(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [history, listRef, pending, rows, unavailable]);
  const jump = (id: string) => {
    if (!threadKey) return;
    navigate();
    if (jumpToHomeItem(listRef, id)) {
      setPending(null);
      return;
    }
    if (!history || history.error) return unavailable();
    setPending({ threadKey, id, before: rows });
    history.onLoadEarlier(id);
  };
  return { jump, legacy, positioning: pending !== null };
}

function preserveEditorFocus(event: PointerEvent<HTMLElement>) {
  if (isEditableFocused(event.currentTarget.ownerDocument.activeElement)) event.preventDefault();
}

const CLIPPED_QUOTE_MASK_IMAGE =
  "linear-gradient(black, black), linear-gradient(to left, transparent 5.5rem, black 8rem)";
const CLIPPED_QUOTE_MASK = {
  maskImage: CLIPPED_QUOTE_MASK_IMAGE,
  WebkitMaskImage: CLIPPED_QUOTE_MASK_IMAGE,
  maskSize: "100% calc(100% - 1lh), 100% 1lh",
  WebkitMaskSize: "100% calc(100% - 1lh), 100% 1lh",
  maskPosition: "top, bottom",
  WebkitMaskPosition: "top, bottom",
  maskRepeat: "no-repeat",
  WebkitMaskRepeat: "no-repeat",
};

export function HomeSentQuote({
  reply,
  children,
}: {
  reply: SentHomeReply;
  children: (text: string) => ReactNode;
}) {
  const gt = useGT();
  const navigation = use(HomeMessageJump);
  const content = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only the rendered height says whether the quote runs past two lines
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    return observeResize(element, () => {
      const twoLines = Number.parseFloat(getComputedStyle(element).lineHeight) * 2;
      setOverflows(element.offsetHeight > twoLines + 1);
    });
  }, []);
  const clipped = overflows && !expanded;
  return (
    <div className={cn("relative mb-2", clipped && "min-w-48")}>
      <div
        role="button"
        tabIndex={0}
        className="cursor-pointer rounded-sm border-s-2 ps-3 border-s-(color:--home-quote-bar) text-sm leading-relaxed hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
        onPointerDown={preserveEditorFocus}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("a,button")) return;
          const selection = event.currentTarget.ownerDocument.getSelection();
          if (
            selection &&
            !selection.isCollapsed &&
            event.currentTarget.contains(selection.anchorNode)
          )
            return;
          navigation?.jump(reply.id);
        }}
        onKeyDown={(event) => {
          if (event.currentTarget !== event.target || (event.key !== "Enter" && event.key !== " "))
            return;
          event.preventDefault();
          navigation?.jump(reply.id);
        }}
      >
        {reply.title ? <div className="truncate font-medium">{reply.title}</div> : null}
        <div
          className={cn(!expanded && "max-h-[2lh] overflow-clip")}
          style={clipped ? CLIPPED_QUOTE_MASK : undefined}
        >
          <div ref={content}>{children(expanded ? reply.quote : reply.collapsedQuote)}</div>
        </div>
      </div>
      {overflows ? (
        <div
          className={
            expanded ? "mt-1 flex justify-end" : "absolute end-0 bottom-0 bg-(--home-user-bubble)"
          }
        >
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-expanded={expanded}
            data-scroll-anchor-ignore
            onPointerDown={preserveEditorFocus}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? gt`Show less` : gt`Show more`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export const HomeTimeMarks = createContext<ReadonlyMap<string, HomeTimeMark> | null>(null);

function HomeDayDivider({ day }: { day: HomeDay }) {
  const gt = useGT();
  const { date, fullDate } = day;
  const [text, label] =
    day.relative === "today"
      ? [gt`Today · ${{ date }}`, gt`Today, ${{ fullDate }}`]
      : day.relative === "yesterday"
        ? [gt`Yesterday · ${{ date }}`, gt`Yesterday, ${{ fullDate }}`]
        : [date, fullDate];
  return (
    <h2
      aria-label={label}
      className="pt-3.5 pb-2.5 text-center font-semibold text-muted-foreground text-xs select-none"
    >
      {text}
    </h2>
  );
}

/** Where a card's status or action row shows the bubble's time. */
export function HomeTimeSlot({ className }: { className?: string }) {
  return <span data-home-time-slot aria-hidden className={className} />;
}

export function HomeBubble({
  target,
  mine,
  previousRow,
  children,
  canReply = true,
  wide = false,
  onJump,
}: {
  target: HomeReply;
  mine?: boolean;
  previousRow?: MessagesTimelineRow | undefined;
  children: ReactNode;
  canReply?: boolean;
  wide?: boolean;
  onJump?: ReturnType<typeof useHomeMessageJump>;
}) {
  const gt = useGT();
  const { routeThreadKey, canOperateThread } = use(TimelineRowCtx);
  const composer = useComposerHandleContext();
  const start = useRef<{ x: number; y: number } | null>(null);
  const [actions, setActions] = useState(false);
  const mark = use(HomeTimeMarks)?.get(target.id);
  const speakerChanged =
    previousRow?.kind === "message" &&
    (mine
      ? previousRow.message.role === "assistant"
      : previousRow.message.role === "user" && previousRow.message.createdBy === "user");
  const reply = () => {
    if (!canOperateThread || !canReply) return;
    appAtomRegistry.set(homeReplyAtom(routeThreadKey), target);
    setActions(false);
    composer?.current?.focusAtEnd();
  };
  const ask = target.source?.notice === "ask";
  return (
    <>
      {mark?.day ? <HomeDayDivider day={mark.day} /> : null}
      <div
        className={cn(
          "flex min-w-0",
          mine && "justify-end",
          !target.source && "pb-2",
          mark?.spacing === "pause"
            ? "pt-4"
            : mark?.spacing === "long-pause"
              ? "pt-7"
              : speakerChanged && !mark?.day && "pt-1",
        )}
      >
        <div
          data-home-item={target.id}
          data-home-time={mark ? "" : undefined}
          style={
            mark ? ({ "--home-time": JSON.stringify(mark.clock) } as CSSProperties) : undefined
          }
          tabIndex={-1}
          className={cn(
            "group/talk relative min-w-0 max-w-[calc(100%-2.5rem)] rounded-2xl outline-2 -outline-offset-2 outline-transparent focus-visible:outline-ring/60 data-[home-jump]:outline-ring/60 sm:max-w-[80%]",
            wide ? "w-[38rem]" : "w-fit",
            !mine && "rounded-bl-md",
            target.source && "border border-border",
            !mine &&
              (ask
                ? cn(mark && mark.spacing !== "turn" ? "mb-1" : "my-1", "bg-card px-3.5 py-3")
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
              !event.currentTarget.ownerDocument.defaultView?.matchMedia("(pointer: coarse)")
                .matches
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
          {mark ? <span className="sr-only select-none">{mark.label}</span> : null}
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
    </>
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
  const reply = useAtomValue(homeComposerReplyAtom(threadKey));
  if (!reply) return null;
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
            onPointerDown={preserveEditorFocus}
            onClick={() => onJump(reply.id)}
          >
            <span className="font-medium">{gt`Replying to ${{ name: reply.title }}`}</span>
            <span className="line-clamp-2 text-muted-foreground">{homeReplyText(reply)}</span>
          </button>
        </ComposerBanner.Content>
        <ComposerBanner.Actions>
          <ComposerBanner.Dismiss
            aria-label={gt`Cancel reply`}
            onClick={() => appAtomRegistry.set(homeReplyAtom(threadKey), null)}
          />
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
    </ComposerBanner.Root>
  );
}
