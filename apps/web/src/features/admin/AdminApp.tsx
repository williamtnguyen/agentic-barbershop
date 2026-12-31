import { LogOut, RotateCcw } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";

import { Headline, Masthead, Sheet, STAGE } from "@/components/masthead";
import { PAGE, SHELL } from "@/components/shell";
import { TabIndicator } from "@/components/tab-indicator";
import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { config } from "@/config";
import { messageOf, Notice } from "@/features/booking/shared";
import { ChatPanel } from "@/features/chat/ChatPanel";
import { useChat } from "@/features/chat/useChat";
import { type AdminSession, adminSignIn, ApiError, ChatError, sendAdminChat } from "@/lib/api";

import { DuplicateClients } from "./DuplicateClients";
import { AddedCuts } from "./AddedCuts";
import { BoardClients } from "./BoardClients";
import { LeaderboardCounts } from "./LeaderboardCounts";
import { InstagramConnection } from "./InstagramConnection";
import { PaymentsApiKey } from "./PaymentsApiKey";
import { INSTAGRAM_OUTCOMES, type InstagramOutcome, StylePhotosPanel } from "./StylePhotosPanel";
import { SchedulePanel } from "./SchedulePanel";
import { loadSession, saveSession, timeLeft, useNow } from "@/lib/adminSession";

export const OWNER_GREETING =
  "Hi! I can check your schedule, book someone in, or move and cancel appointments. What do you need?";

const OWNER_VOICE = {
  name: "Assistant",
  placeholder: "Book, move, or ask…",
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
    <form onSubmit={submit} className="space-y-4 px-4 py-6">
      <h2 className="text-[30px] leading-[1.05] font-light tracking-[-0.035em]">Owner sign-in</h2>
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
        {busy && <Spinner />}
        {busy ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}

function Signed({ session, onSignOut }: { session: AdminSession; onSignOut: (expired?: boolean) => void }) {
  // Back from connecting Instagram (instagram.py): open on Styles, saying how it went.
  const [instagram] = useState<InstagramOutcome | null>(() => {
    const said = new URLSearchParams(window.location.search).get("instagram");
    if (said) window.history.replaceState(null, "", window.location.pathname);
    return said ? ((said in INSTAGRAM_OUTCOMES ? said : "meta") as InstagramOutcome) : null;
  });
  const [tab, setTab] = useState(instagram ? "photos" : "schedule");
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const signedOut = useCallback(() => onSignOut(true), [onSignOut]);

  const chat = useChat({
    greetingText: OWNER_GREETING,
    send: async (message, history) => {
      try {
        return await sendAdminChat(session.token, message, history);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) signedOut();
        throw new ChatError(messageOf(err));
      }
    },
  });
  const chatStarted = chat.messages.some((m) => m.from === "client");
  const now = useNow();
  useEffect(() => {
    if (session.expiresAt * 1000 <= now) signedOut();
  }, [now, session.expiresAt, signedOut]);

  return (
    <Tabs value={tab} onValueChange={setTab} className={STAGE}>
      <Masthead
        title={config.businessName}
        titleHref="/"
        status={`Owner · ${timeLeft(session, now)}`}
        busy={chat.pending}
        actions={
          <div className="-mr-2 flex">
            {tab === "assistant" && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="New chat"
                onClick={() => {
                  chat.reset();
                  setDraft("");
                }}
                disabled={!chatStarted}
                className="text-white hover:bg-white/15 hover:text-white disabled:opacity-40"
              >
                <RotateCcw />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label="Sign out"
              onClick={() => onSignOut()}
              className="text-white hover:bg-white/15 hover:text-white disabled:opacity-40"
            >
              <LogOut />
            </Button>
          </div>
        }
      />
      <Sheet>
        <Headline>
          {tab === "schedule"
            ? "Your schedule"
            : tab === "photos"
              ? "Your styles"
              : tab === "manage"
                ? "Clients and connections"
                : "Ask the assistant"}
        </Headline>
        <TabsList>
          <TabIndicator active={tab} />
          <TabsTrigger value="schedule">Schedule</TabsTrigger>
          <TabsTrigger value="photos">Styles</TabsTrigger>
          <TabsTrigger value="manage">Manage</TabsTrigger>
          <TabsTrigger value="assistant">Assistant</TabsTrigger>
        </TabsList>
        <TabsContent value="schedule" className="min-h-0 overflow-y-auto overscroll-contain">
          <SchedulePanel token={session.token} onSignedOut={signedOut} />
        </TabsContent>
        {/* The leaderboard and client tools, and the Instagram connection: set up once, checked now and then. */}
        <TabsContent value="manage" className="min-h-0 overflow-y-auto overscroll-contain pt-4">
          <InstagramConnection token={session.token} onSignedOut={signedOut} />
          <PaymentsApiKey token={session.token} onSignedOut={signedOut} />
          <AddedCuts token={session.token} onSignedOut={signedOut} />
          <BoardClients token={session.token} onSignedOut={signedOut} />
          <LeaderboardCounts token={session.token} onSignedOut={signedOut} />
          <DuplicateClients token={session.token} />
        </TabsContent>
        <TabsContent value="photos" className="min-h-0 overflow-y-auto overscroll-contain">
          <StylePhotosPanel token={session.token} onSignedOut={signedOut} instagram={instagram} />
        </TabsContent>
        <TabsContent value="assistant" forceMount className="min-h-0 data-[state=inactive]:hidden">
          <ChatPanel chat={chat} draft={draft} setDraft={setDraft} inputRef={input} voice={OWNER_VOICE} />
        </TabsContent>
      </Sheet>
    </Tabs>
  );
}

/** The owner's page at /admin: sign in, then the schedule and the booking assistant. */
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
          <div className={`flex flex-col ${STAGE}`}>
            <Masthead title={config.businessName} titleHref="/" status="Owner" />
            <Sheet>
              {expired && (
                <div className="px-4 pt-6">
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
            </Sheet>
          </div>
        )}
      </Card>
    </div>
  );
}
