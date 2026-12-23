import { useCallback, useEffect, useState } from "react";

import { Loading } from "@/components/loading";
import { Button } from "@/components/ui/button";
import { messageOf, Notice } from "@/features/booking/shared";
import { getLeaderboard, type ShopNumbers } from "@/lib/api";

import { ShopStats } from "./ShopStats";

/** The Shop stats tab: the shop's own numbers, no names and no sign-in. */
export function ShopStatsView() {
  const [shop, setShop] = useState<ShopNumbers | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    getLeaderboard(null)
      .then((data) => setShop(data.shop))
      .catch((err: unknown) => setError(messageOf(err)));
  }, []);
  useEffect(load, [load]);

  if (shop === undefined) {
    return error ? (
      <Notice
        action={
          <Button variant="outline" size="sm" onClick={load}>
            Try again
          </Button>
        }
      >
        {error}
      </Notice>
    ) : (
      <Loading>Getting the shop stats…</Loading>
    );
  }
  if (!shop || shop.total === 0) {
    return (
      <p className="rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
        Shop stats show up after the next daily update.
      </p>
    );
  }
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">Shop by the numbers</h2>
        <p className="mt-1 text-sm text-muted-foreground">Every cut since the first one. Updated daily.</p>
      </div>
      <ShopStats shop={shop} />
    </div>
  );
}
