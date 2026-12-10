import { lazy, Suspense, useEffect, useState } from "react";

import { App } from "./App";
import { pageOf, tidyUrl } from "./routes";

// The owner's page is a separate bundle, so clients never download it.
const AdminApp = lazy(() => import("./features/admin/AdminApp"));

const isAdmin = () => pageOf() === "admin";

/** Clients get the booking app; /admin is the owner's page. */
export function Root() {
  const [admin, setAdmin] = useState(() => {
    tidyUrl();
    return isAdmin();
  });

  useEffect(() => {
    const onMove = () => {
      tidyUrl();
      setAdmin(isAdmin());
    };
    window.addEventListener("popstate", onMove);
    window.addEventListener("hashchange", onMove);
    return () => {
      window.removeEventListener("popstate", onMove);
      window.removeEventListener("hashchange", onMove);
    };
  }, []);

  if (!admin) return <App />;
  return (
    <Suspense fallback={<div className="min-h-dvh bg-muted/50" />}>
      <AdminApp />
    </Suspense>
  );
}
