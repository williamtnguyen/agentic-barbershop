import { AlertCircle, ArrowUp, CalendarDays, ScanFace } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { Suggestion } from "@/lib/api";
import { cn } from "@/lib/utils";

import { ChatCards } from "./ChatCards";
import type { Message, useChat } from "./useChat";

export type PillAction = NonNullable<Suggestion["action"]>;

const QUICK_REPLIES: Suggestion[] = [
  { text: "Book a haircut" },
  { text: "What do you offer?" },
  { text: "Help me pick a cut", action: "consult" },
];

const ACTION_ICONS = { consult: ScanFace, book: CalendarDays };

interface Voice {
  /** Screen-reader name for the other side, e.g. "Front desk". */
  name: string;
  placeholder: string;
  quickReplies: Suggestion[];
}

const FRONT_DESK: Voice = {
  name: "Front desk",
  placeholder: "Message the front desk",
  quickReplies: QUICK_REPLIES,
};
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function Bubble({
  message,
  lastInRun,
  name,
  onPick,
}: {
  message: Message;
  lastInRun: boolean;
  name: string;
  /** Sends a tapped time or service from a card; only the latest reply's cards are live. */
  onPick?: (text: string) => void;
}) {
  const mine = message.from === "client";
  return (
    <li className={cn("rise-in flex flex-col gap-1", mine ? "items-end" : "items-start")}>
      <div className="max-w-[85%]">
        <div
          className={cn(
            "rounded-[18px] px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]",
            mine ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
            lastInRun && (mine ? "rounded-br-[5px]" : "rounded-bl-[5px]"),
          )}
        >
          <span className="sr-only">{mine ? "You: " : `${name}: `}</span>
          {message.text}
        </div>
      </div>
      {message.cards && message.cards.length > 0 && <ChatCards cards={message.cards} onPick={onPick} />}
      {lastInRun && (
        <time
          className={cn("font-mono text-[10px] tracking-wide text-muted-foreground", mine ? "pr-1" : "pl-1")}
          dateTime={message.at.toISOString()}
        >
          {timeFormat.format(message.at)}
        </time>
      )}
    </li>
  );
}

/** The conversation and composer. Chat state lives in the parent so it survives tab switches. */
export function ChatPanel({
  chat,
  draft,
  setDraft,
  inputRef,
  voice = FRONT_DESK,
  onAction,
}: {
  chat: ReturnType<typeof useChat>;
  draft: string;
  setDraft: (value: string) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  voice?: Voice;
  /** Opens another part of the app for a pill with an action (without one, pills just send). */
  onAction?: (action: PillAction) => void;
}) {
  const { messages, pending, error, suggestions, send, retry } = chat;
  const thread = useRef<HTMLElement>(null);
  const started = messages.some((m) => m.from === "client");
  // Fixed quick replies to start; after that, suggestions for the latest reply.
  const pills = started ? suggestions : voice.quickReplies;

  // Scroll the conversation itself: scrollIntoView can also scroll the page on iOS.
  const toLatest = useCallback(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, []);
  useEffect(toLatest, [messages, pending, error, pills, toLatest]);

  // When the keyboard opens the conversation gets shorter; keep the latest message in view.
  useEffect(() => {
    const vv = window.visualViewport;
    vv?.addEventListener("resize", toLatest);
    return () => vv?.removeEventListener("resize", toLatest);
  }, [toLatest]);

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!draft.trim() || pending) return;
    send(draft);
    setDraft("");
    inputRef.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <div className="flex h-full flex-col">
      <section
        aria-label="Conversation"
        aria-live="polite"
        aria-busy={pending}
        ref={thread}
        className="flex-1 overflow-y-auto overscroll-contain px-4 py-5"
      >
        <ol className="flex flex-col gap-1.5">
          {messages.map((m, i) => (
            <Bubble
              key={m.id}
              message={m}
              lastInRun={i === messages.length - 1 || messages[i + 1].from !== m.from}
              name={voice.name}
              onPick={i === messages.length - 1 && !pending ? send : undefined}
            />
          ))}
          {pending && (
            <li className="rise-in mt-1.5 flex" aria-label={`${voice.name} is typing`}>
              <div className="flex gap-1 rounded-[18px] rounded-bl-[5px] bg-muted px-3.5 py-3">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="typing-dot size-1.5 rounded-full bg-muted-foreground" />
                ))}
              </div>
            </li>
          )}
        </ol>

        {!pending && !error && pills.length > 0 && (
          <div className="rise-in mt-4 flex flex-wrap justify-end gap-2 pl-12" aria-label="Suggestions">
            {pills.map((pill) => {
              const action = pill.action && onAction ? pill.action : null;
              const Icon = action ? ACTION_ICONS[action] : null;
              return (
                <Button
                  key={pill.text}
                  variant="outline"
                  size="sm"
                  className={cn("font-normal", action && "border-foreground")}
                  onClick={() => (action ? onAction!(action) : send(pill.text))}
                >
                  {Icon && <Icon aria-hidden />}
                  {pill.text}
                </Button>
              );
            })}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
          >
            <AlertCircle className="size-4 shrink-0" aria-hidden />
            <span className="flex-1">{error}</span>
            <Button variant="outline" size="sm" onClick={retry}>
              Try again
            </Button>
          </div>
        )}
      </section>

      <form onSubmit={submit} className="px-3 pt-2 pb-3">
        <div className="relative">
          <label htmlFor="message" className="sr-only">
            Message
          </label>
          <Textarea
            id="message"
            ref={inputRef}
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            maxLength={2000}
            enterKeyHint="send"
            placeholder={voice.placeholder}
            className="max-h-36 min-h-11 resize-none rounded-[22px] px-4 py-2.5 pr-12 shadow-none pointer-coarse:min-h-12 pointer-coarse:pr-14"
          />
          <Button
            type="submit"
            size="icon"
            aria-label="Send"
            disabled={!draft.trim() || pending}
            className="absolute right-1.5 bottom-1.5 size-8 pointer-coarse:size-9"
          >
            <ArrowUp />
          </Button>
        </div>
        <p className="mt-2 hidden text-center text-[11px] text-muted-foreground sm:block">
          Press Enter to send, Shift + Enter for a new line
        </p>
      </form>
    </div>
  );
}
