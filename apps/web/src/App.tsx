import { CalendarDays, MessageCircle, RotateCcw, ScanFace } from "lucide-react";
import { useRef, useState } from "react";

import { DeskAvatar } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { HEADER } from "@/components/header";
import { PAGE, SHELL } from "@/components/shell";
import { TabIndicator } from "@/components/tab-indicator";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { config } from "@/config";
import { BookPanel, type ChosenStyle } from "@/features/booking/BookPanel";
import { ChatPanel } from "@/features/chat/ChatPanel";
import { type ConsultResult, ConsultPanel } from "@/features/consult/ConsultPanel";
import { preloadFaceTracking } from "@/features/consult/faceTracking";
import type { StylePick } from "@/features/consult/StylePicks";
import { useChat } from "@/features/chat/useChat";
import { getSuggestions } from "@/lib/api";
import { cn } from "@/lib/utils";

const TABS = ["chat", "book", "consult"] as const;
type Tab = (typeof TABS)[number];

function initialTab(): Tab {
  const hash = window.location.hash.slice(1);
  return hash === "book" || hash === "consult" ? hash : "chat";
}

export function App() {
  const [tab, setTab] = useState<Tab>(initialTab);
  const chat = useChat({ suggest: getSuggestions });
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const chatStarted = chat.messages.some((m) => m.from === "client");
  const [consult, setConsult] = useState<ConsultResult | null>(null);
  const [chosen, setChosen] = useState<ChosenStyle | null>(null);

  function changeTab(next: string) {
    setTab(next as Tab);
    window.history.replaceState(null, "", next === "chat" ? window.location.pathname : `#${next}`);
  }

  function bookStyle(pick: StylePick) {
    setChosen({ ...pick, id: Date.now() });
    changeTab("book");
  }

  function newChat() {
    chat.reset();
    setDraft("");
    input.current?.focus();
  }

  return (
    <div className={PAGE}>
      <Card className={SHELL}>
        <Tabs value={tab} onValueChange={changeTab} className="h-full min-h-0 gap-0">
          <header className={HEADER.bar}>
            <div className="flex items-center gap-3">
              <DeskAvatar className={HEADER.avatar} />
              <div className="min-w-0 flex-1">
                <CardTitle className="truncate text-base">{config.businessName}</CardTitle>
                <div className={HEADER.fold}>
                  <CardDescription className="flex items-center gap-1.5 overflow-hidden pt-1 text-xs whitespace-nowrap">
                    <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden />
                    <span className="truncate">Open for online booking</span>
                  </CardDescription>
                </div>
              </div>
              {tab === "chat" && (
                <Button variant="ghost" size="sm" onClick={newChat} disabled={!chatStarted}>
                  <RotateCcw />
                  <span className="max-[400px]:sr-only">New chat</span>
                </Button>
              )}
            </div>
            <TabsList className={HEADER.tabs}>
              <TabIndicator index={TABS.indexOf(tab)} count={TABS.length} />
              <TabsTrigger value="chat">
                <MessageCircle />
                Chat
              </TabsTrigger>
              <TabsTrigger value="book">
                <CalendarDays />
                Book
              </TabsTrigger>
              {/* Start loading face tracking as soon as the client reaches for the tab. */}
              <TabsTrigger value="consult" onPointerDown={preloadFaceTracking} onFocus={preloadFaceTracking}>
                <ScanFace />
                Consult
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

          <TabsContent
            value="book"
            forceMount
            className="min-h-0 overflow-y-auto overscroll-contain data-[state=inactive]:hidden"
          >
            <BookPanel chosen={chosen} />
          </TabsContent>
          <TabsContent
            value="chat"
            forceMount
            className="min-h-0 data-[state=inactive]:hidden"
          >
            <ChatPanel chat={chat} draft={draft} setDraft={setDraft} inputRef={input} onAction={changeTab} />
          </TabsContent>
          {/* Not kept mounted: leaving the tab unmounts it, which turns the camera off. */}
          <TabsContent value="consult" className="min-h-0 overflow-y-auto overscroll-contain">
            <ConsultPanel remembered={consult} onResult={setConsult} onBook={bookStyle} />
          </TabsContent>
        </Tabs>
      </Card>
    </div>
  );
}
