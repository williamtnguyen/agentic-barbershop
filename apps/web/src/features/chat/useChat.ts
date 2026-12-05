import { useCallback, useRef, useState } from "react";

import {
  type ChatCard,
  type ChatReply,
  ChatError,
  type ChatState,
  sendChat,
  type Suggestion,
  type Turn,
} from "@/lib/api";

export interface Message {
  id: number;
  from: "client" | "desk";
  text: string;
  at: Date;
  /** Exact details shown under a desk reply: services, open times, a booking. */
  cards?: ChatCard[];
}

export const GREETING = "Hey! I can book you in or answer questions about cuts, prices and hours. What do you need?";

/** Sends a message with the turns before it and the last state (the server keeps none). */
type Send = (message: string, history: Turn[], state?: ChatState) => Promise<ChatReply>;
type Suggest = (turns: Turn[]) => Promise<Suggestion[]>;

/**
 * Conversation state for one chat: the front desk by default, or another assistant.
 * With `suggest`, each reply is followed by tappable next replies, fetched in the
 * background so the reply itself never waits for them.
 */
export function useChat({
  send: sendMessage = sendChat,
  greetingText = GREETING,
  suggest,
}: { send?: Send; greetingText?: string; suggest?: Suggest } = {}) {
  const greeting = (): Message => ({ id: 0, from: "desk", text: greetingText, at: new Date() });
  const [messages, setMessages] = useState<Message[]>(() => [greeting()]);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  // The conversation so far, for suggestions (state inside callbacks would be stale).
  const history = useRef<Message[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chatState = useRef<ChatState | undefined>(undefined);
  const nextId = useRef(1);
  const lastFailed = useRef<string | null>(null);
  // Bumped on reset, so a reply to an abandoned conversation is ignored.
  const generation = useRef(0);

  const add = useCallback((message: Message) => {
    history.current = [...history.current, message];
    setMessages((all) => [...all, message]);
  }, []);

  const deliver = useCallback(async (text: string) => {
    const gen = generation.current;
    setPending(true);
    setError(null);
    setSuggestions([]);
    try {
      // Everything before this message (it's always the last turn, on retry too).
      const before = history.current.slice(0, -1).map((m): Turn => ({ who: m.from, text: m.text }));
      const { reply, state, cards } = await sendMessage(text, before, chatState.current);
      if (gen !== generation.current) return;
      chatState.current = state;
      lastFailed.current = null;
      add({ id: nextId.current++, from: "desk", text: reply, at: new Date(), cards });
      if (suggest) {
        const asked = nextId.current;
        const turns = history.current.map((m): Turn => ({ who: m.from, text: m.text }));
        // Only if nothing newer was said meanwhile; no suggestions is fine too.
        suggest(turns)
          .then((next) => gen === generation.current && asked === nextId.current && setSuggestions(next))
          .catch(() => {});
      }
    } catch (err) {
      if (gen !== generation.current) return;
      lastFailed.current = text;
      setError(err instanceof ChatError ? err.message : "Something went wrong. Try again.");
    } finally {
      if (gen === generation.current) setPending(false);
    }
    // sendMessage is fixed for the life of the chat.
  }, []);

  const send = useCallback(
    (raw: string) => {
      const text = raw.trim();
      if (!text || pending) return;
      add({ id: nextId.current++, from: "client", text, at: new Date() });
      void deliver(text);
    },
    [add, deliver, pending],
  );

  const retry = useCallback(() => {
    if (lastFailed.current && !pending) void deliver(lastFailed.current);
  }, [deliver, pending]);

  const reset = useCallback(() => {
    generation.current += 1;
    chatState.current = undefined;
    lastFailed.current = null;
    history.current = [];
    setPending(false);
    setError(null);
    setSuggestions([]);
    setMessages([greeting()]);
    // greeting only depends on greetingText, which is fixed for the life of the chat.
  }, []);

  return { messages, pending, error, suggestions, send, retry, reset };
}
