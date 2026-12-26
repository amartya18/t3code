import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  MessageCircleQuestionIcon,
  MessagesSquareIcon,
} from "lucide-react";

import { homeQuestionsAtom } from "~/state/home";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";

export function HomeSessionActions(props: {
  threadRef: ScopedThreadRef;
  main: boolean;
  onJump: (id: string) => void;
  onSwitch: () => void;
}) {
  const gt = useGT();
  const label = props.main ? gt`Orchestrator` : gt`Back to Main`;
  return (
    <div className="@container/home flex min-w-0 flex-1 items-center justify-end gap-2 [-webkit-app-region:no-drag]">
      {props.main ? (
        <QuestionCount threadKey={scopedThreadKey(props.threadRef)} onJump={props.onJump} />
      ) : null}
      <div className="@container/switch flex min-w-9 max-w-32 flex-1 justify-end">
        <Button
          aria-label={label}
          title={label}
          variant="ghost-muted"
          size="compact"
          onClick={props.onSwitch}
        >
          {props.main ? <MessagesSquareIcon aria-hidden /> : <ArrowLeftIcon aria-hidden />}
          <span className="hidden @min-[7.5rem]/switch:inline">{label}</span>
        </Button>
      </div>
    </div>
  );
}

function QuestionCount({ threadKey, onJump }: { threadKey: string; onJump: (id: string) => void }) {
  const gt = useGT();
  const questions = useAtomValue(homeQuestionsAtom(threadKey));
  const count = questions.length;
  if (!count) return null;
  const label = gt`${plural({ count }, { one: part`${{ count }} question`, other: part`${{ count }} questions` })}`;
  return (
    <Popover>
      <PopoverTrigger aria-label={label} render={<Button variant="outline" size="sm-pill" />}>
        <MessageCircleQuestionIcon aria-hidden />
        <span className="hidden @min-[17rem]/home:inline">{label}</span>
        <span className="@min-[17rem]/home:hidden">{count}</span>
        <ChevronDownIcon aria-hidden className="hidden @min-[7.5rem]/home:block" />
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-80 max-w-[calc(100vw-2rem)]">
        <div className="px-2 py-1 text-xs font-medium text-muted-foreground">{gt`Jump to a question`}</div>
        <div className="max-h-[50dvh] overflow-y-auto">
          {questions.map(({ itemId, source, text }, index) => (
            <PopoverClose
              key={itemId}
              onClick={() => onJump(itemId)}
              render={
                <button
                  type="button"
                  className="flex w-full flex-col gap-0.5 rounded-lg px-2 py-2 text-left text-sm hover:bg-accent focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
                />
              }
            >
              <span className="text-xs text-muted-foreground">
                {index + 1} · {source.title}
              </span>
              <span className="line-clamp-2">{text}</span>
            </PopoverClose>
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
