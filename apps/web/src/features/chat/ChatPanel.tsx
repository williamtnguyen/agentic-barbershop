import { AlertCircle, ArrowUp, CalendarDays, ScanFace } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useRef } from "react";

import { DeskAvatar } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { Suggestion } from "@/lib/api";
import { cn } from "@/lib/utils";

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

function Bubble({ message, lastInRun, name }: { message: Message; lastInRun: boolean; name: string }) {
  const mine = message.from === "client";
  return (
    <li className={cn("rise-in flex flex-col gap-1", mine ? "items-end" : "items-start")}>
      <div className={cn("flex max-w-[85%] items-end gap-2", mine && "flex-row-reverse")}>
        {!mine &&
          (lastInRun ? <DeskAvatar className="size-7" /> : <span className="w-7 shrink-0" />)}
        <div
          className={cn(
            "rounded-2xl px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]",
            mine ? "glossy text-primary-foreground" : "raised border bg-card text-foreground dark:bg-muted",
            lastInRun && (mine ? "rounded-br-sm" : "rounded-bl-sm"),
          )}
        >
          <span className="sr-only">{mine ? "You: " : `${name}: `}</span>
          {message.text}
        </div>
      </div>
      {lastInRun && (
        <time
          className={cn("text-[11px] text-muted-foreground", mine ? "pr-1" : "pl-10")}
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
        className="flex-1 overflow-y-auto overscroll-contain bg-muted/40 px-4 py-5"
      >
        <ol className="flex flex-col gap-1.5">
          {messages.map((m, i) => (
            <Bubble
              key={m.id}
              message={m}
              lastInRun={i === messages.length - 1 || messages[i + 1].from !== m.from}
              name={voice.name}
            />
          ))}
          {pending && (
            <li className="mt-1.5 flex items-end gap-2" aria-label={`${voice.name} is typing`}>
              <DeskAvatar className="size-7" />
              <div className="raised flex gap-1 rounded-2xl rounded-bl-sm border bg-card px-3.5 py-3 dark:bg-muted">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="typing-dot size-1.5 rounded-full bg-muted-foreground" />
                ))}
              </div>
            </li>
          )}
        </ol>

        {!pending && !error && pills.length > 0 && (
          <div
            className="mt-4 flex flex-wrap justify-end gap-2 pl-9 motion-safe:animate-in motion-safe:fade-in"
            aria-label="Suggestions"
          >
            {pills.map((pill) => {
              const action = pill.action && onAction ? pill.action : null;
              const Icon = action ? ACTION_ICONS[action] : null;
              return (
                <Button
                  key={pill.text}
                  variant="outline"
                  size="sm"
                  className={cn("rounded-full", action && "border-primary/40 text-primary hover:text-primary")}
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

      <form onSubmit={submit} className="frosted relative z-10 p-3 shadow-[0_-1px_0_var(--border)]">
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
            className="raised max-h-36 min-h-11 resize-none rounded-xl bg-background py-2.5 pr-12 pointer-coarse:min-h-12 pointer-coarse:pr-14"
          />
          <Button
            type="submit"
            size="icon"
            aria-label="Send"
            disabled={!draft.trim() || pending}
            className="absolute right-1.5 bottom-1.5 size-8 rounded-lg pointer-coarse:size-9"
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
