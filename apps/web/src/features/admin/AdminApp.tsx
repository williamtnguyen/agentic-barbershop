import { CalendarDays, LogOut, MessageCircle, RotateCcw } from "lucide-react";
import { type FormEvent, useCallback, useRef, useState } from "react";

import { DeskAvatar } from "@/components/brand";
import { HEADER } from "@/components/header";
import { PAGE, SHELL } from "@/components/shell";
import { TabIndicator } from "@/components/tab-indicator";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { config } from "@/config";
import { messageOf, Notice } from "@/features/booking/shared";
import { ChatPanel } from "@/features/chat/ChatPanel";
import { useChat } from "@/features/chat/useChat";
import { type AdminSession, adminSignIn, ApiError, ChatError, sendAdminChat } from "@/lib/api";
import { cn } from "@/lib/utils";

import { SchedulePanel } from "./SchedulePanel";
import { loadSession, saveSession } from "./session";

export const OWNER_GREETING =
  "Hi! I can check your schedule, book someone in, or move and cancel appointments. What do you need?";

const OWNER_VOICE = {
  name: "Assistant",
  placeholder: "Book, move, cancel, or ask about the schedule",
  quickReplies: [{ text: "What's on today?" }, { text: "Who's in tomorrow?" }, { text: "What's open this Saturday?" }],
};


function SignIn({ onSignedIn }: { onSignedIn: (session: AdminSession) => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await adminSignIn(password));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4 px-6 py-10">
      <div className="flex items-center gap-3">
        <DeskAvatar className="size-10" />
        <div>
          <h2 className="text-lg leading-tight font-semibold">Owner sign-in</h2>
          <p className="text-sm text-muted-foreground">{config.businessName}</p>
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="admin-password">Password</Label>
        <Input
          id="admin-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
        />
      </div>
      {error && <Notice>{error}</Notice>}
      <Button type="submit" className="w-full" disabled={busy || !password}>
        {busy ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}

function Signed({ session, onSignOut }: { session: AdminSession; onSignOut: (expired?: boolean) => void }) {
  const [tab, setTab] = useState("schedule");
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const signedOut = useCallback(() => onSignOut(true), [onSignOut]);

  const chat = useChat({
    greetingText: OWNER_GREETING,
    send: async (message, conversationId) => {
      try {
        return await sendAdminChat(session.token, message, conversationId);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) signedOut();
        throw new ChatError(messageOf(err));
      }
    },
  });
  const chatStarted = chat.messages.some((m) => m.from === "client");

  return (
    <Tabs value={tab} onValueChange={setTab} className="h-full min-h-0 gap-0">
      <header className={HEADER.bar}>
        <div className="flex items-center gap-3">
          <DeskAvatar className={HEADER.avatar} />
          <div className="min-w-0 flex-1">
            <CardTitle className="truncate text-base">{config.businessName}</CardTitle>
            <div className={HEADER.fold}>
              <CardDescription className="overflow-hidden pt-1 text-xs">Owner</CardDescription>
            </div>
          </div>
          {tab === "assistant" && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                chat.reset();
                setDraft("");
              }}
              disabled={!chatStarted}
            >
              <RotateCcw />
              <span className="max-[400px]:sr-only">New chat</span>
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => onSignOut()}>
            <LogOut />
            <span className="max-[400px]:sr-only">Sign out</span>
          </Button>
        </div>
        <TabsList className={HEADER.tabs}>
          <TabIndicator index={tab === "schedule" ? 0 : 1} count={2} />
          <TabsTrigger value="schedule">
            <CalendarDays />
            Schedule
          </TabsTrigger>
          <TabsTrigger value="assistant">
            <MessageCircle />
            Assistant
          </TabsTrigger>
        </TabsList>
        <div
          className={cn(
            "absolute inset-x-0 -bottom-px h-0.5 transition-opacity",
            chat.pending ? "pole-progress opacity-100" : "opacity-0",
          )}
          aria-hidden
        />
      </header>
      <TabsContent value="schedule" className="min-h-0 overflow-y-auto overscroll-contain">
        <SchedulePanel token={session.token} onSignedOut={signedOut} />
      </TabsContent>
      <TabsContent value="assistant" forceMount className="min-h-0 data-[state=inactive]:hidden">
        <ChatPanel chat={chat} draft={draft} setDraft={setDraft} inputRef={input} voice={OWNER_VOICE} />
      </TabsContent>
    </Tabs>
  );
}

/** The owner's page at /#admin: sign in, then the schedule and the booking assistant. */
export default function AdminApp() {
  const [session, setSession] = useState<AdminSession | null>(loadSession);
  const [expired, setExpired] = useState(false);

  const signOut = useCallback((wasExpired = false) => {
    saveSession(null);
    setSession(null);
    setExpired(wasExpired);
  }, []);

  return (
    <div className={PAGE}>
      <Card className={SHELL}>
        {session ? (
          <Signed session={session} onSignOut={signOut} />
        ) : (
          <>
            {expired && (
              <div className="px-6 pt-6">
                <Notice>Your session ended. Sign in again.</Notice>
              </div>
            )}
            <SignIn
              onSignedIn={(next) => {
                saveSession(next);
                setExpired(false);
                setSession(next);
              }}
            />
          </>
        )}
      </Card>
    </div>
  );
}
