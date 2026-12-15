import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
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
  return (
    <div className="ms-auto flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
      {props.main ? (
        <QuestionCount threadKey={scopedThreadKey(props.threadRef)} onJump={props.onJump} />
      ) : null}
      <Button variant="ghost-muted" size="compact" onClick={props.onSwitch}>
        {props.main ? <MessagesSquareIcon aria-hidden /> : <ArrowLeftIcon aria-hidden />}
        {props.main ? gt`Orchestrator` : gt`Back to Main`}
      </Button>
    </div>
  );
}

function QuestionCount({ threadKey, onJump }: { threadKey: string; onJump: (id: string) => void }) {
  const gt = useGT();
  const questions = useAtomValue(homeQuestionsAtom(threadKey));
  const count = questions.length;
  if (!count) return null;
  const label = gt`${plural({ count }, { one: part`${{ count }} question`, other: part`${{ count }} questions` })}`;
  const content = (
    <>
      <MessageCircleQuestionIcon aria-hidden />
      <span className="hidden sm:inline">{label}</span>
      <span className="sm:hidden">{count}</span>
      {count > 1 ? <ChevronDownIcon aria-hidden /> : null}
    </>
  );
  if (count === 1) {
    return (
      <Button
        variant="outline"
        size="sm-pill"
        aria-label={label}
        onClick={() => onJump(questions[0]!.itemId)}
      >
        {content}
      </Button>
    );
  }
  return (
    <Popover>
      <PopoverTrigger aria-label={label} render={<Button variant="outline" size="sm-pill" />}>
        {content}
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
