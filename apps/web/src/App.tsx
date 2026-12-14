import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Masthead, PULL_SCOPE, STAGE } from "@/components/masthead";
import { PullSheet } from "@/components/pull-sheet";
import { PAGE, SHELL } from "@/components/shell";
import { TabIndicator } from "@/components/tab-indicator";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { config } from "@/config";
import { BookPanel, type ChosenStyle } from "@/features/booking/BookPanel";
import { ChatPanel } from "@/features/chat/ChatPanel";
import { type ConsultResult, ConsultPanel } from "@/features/consult/ConsultPanel";
import { preloadFaceTracking } from "@/features/consult/faceTracking";
import type { StylePick } from "@/features/consult/StylePicks";
import { useChat } from "@/features/chat/useChat";
import { VisitsPanel } from "@/features/visits/VisitsPanel";
import { ShopCard } from "@/features/shop/ShopCard";
import { getSuggestions, type PastVisit } from "@/lib/api";
import { pageOf, showTab, type Tab } from "@/routes";

function initialTab(): Tab {
  const page = pageOf();
  return page === "admin" ? "book" : page;
}

export function App() {
  const [tab, setTab] = useState<Tab>(initialTab);
  const chat = useChat({ suggest: getSuggestions });
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const chatStarted = chat.messages.some((m) => m.from === "client");
  const [consult, setConsult] = useState<ConsultResult | null>(null);
  const [shopOpen, setShopOpen] = useState(false);
  const [chosen, setChosen] = useState<ChosenStyle | null>(null);

  // The back button can land on another tab's page (the consult adds an entry per step): follow it.
  useEffect(() => {
    function onPopState() {
      const page = pageOf();
      if (page !== "admin") setTab(page);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function changeTab(next: string) {
    setTab(next as Tab);
    showTab(next as Tab);
  }

  function bookStyle(pick: StylePick) {
    setChosen({ ...pick, id: Date.now() });
    changeTab("book");
  }

  function bookAgain(visit: PastVisit) {
    const [y, m, d] = visit.date.split("-").map(Number);
    const day = new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
    setChosen({
      style: `${visit.service}, like your ${day} visit`,
      note: visit.note ?? "",
      id: Date.now(),
      serviceId: visit.serviceId,
      heading: "Booking again",
    });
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
        <Tabs value={tab} onValueChange={changeTab} className={STAGE} {...PULL_SCOPE}>
          <Masthead
            title={config.businessName}
            status={config.brandStatus}
            busy={chat.pending}
            actions={
              tab === "chat" && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="New chat"
                  onClick={newChat}
                  disabled={!chatStarted}
                  className="-mr-2 text-white hover:bg-white/15 hover:text-white disabled:opacity-40"
                >
                  <RotateCcw />
                </Button>
              )
            }
          />
          <PullSheet
            label="Shop info"
            drawer={<ShopCard open={shopOpen} />}
            onOpenChange={setShopOpen}
            // The tabs are the grip: drag them to pull the sheet down, tap one to switch.
            grip={
              <TabsList>
                <TabIndicator active={tab} />
                <TabsTrigger value="book">Book</TabsTrigger>
                {/* Start loading face tracking as soon as the client reaches for the tab. */}
                <TabsTrigger value="consult" onPointerDown={preloadFaceTracking} onFocus={preloadFaceTracking}>
                  Consultation
                </TabsTrigger>
                <TabsTrigger value="visits">Visits</TabsTrigger>
                <TabsTrigger value="chat">Chat</TabsTrigger>
              </TabsList>
            }
          >
            <TabsContent
              value="book"
              forceMount
              className="min-h-0 overflow-y-auto overscroll-contain data-[state=inactive]:hidden"
            >
              <BookPanel chosen={chosen} />
            </TabsContent>
            <TabsContent value="chat" forceMount className="min-h-0 data-[state=inactive]:hidden">
              <ChatPanel chat={chat} draft={draft} setDraft={setDraft} inputRef={input} onAction={changeTab} />
            </TabsContent>
            {/* Not kept mounted: leaving the tab unmounts it, which turns the camera off. */}
            <TabsContent value="consult" className="min-h-0 overflow-y-auto overscroll-contain">
              <ConsultPanel remembered={consult} onResult={setConsult} onBook={bookStyle} />
            </TabsContent>
            {/* Not kept mounted: opening the tab reads the visits from Square again. */}
            <TabsContent value="visits" className="min-h-0 overflow-y-auto overscroll-contain">
              <VisitsPanel onBook={() => changeTab("book")} onBookAgain={bookAgain} />
            </TabsContent>
          </PullSheet>
        </Tabs>
      </Card>
    </div>
  );
}
