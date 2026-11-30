import { lazy, Suspense, useEffect, useState } from "react";

import { App } from "./App";

// The owner's page is a separate bundle, so clients never download it.
const AdminApp = lazy(() => import("./features/admin/AdminApp"));

const isAdmin = () => window.location.hash.startsWith("#admin");

/** Clients get the booking app; /#admin is the owner's page. */
export function Root() {
  const [admin, setAdmin] = useState(isAdmin);

  useEffect(() => {
    const onHash = () => setAdmin(isAdmin());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  if (!admin) return <App />;
  return (
    <Suspense fallback={<div className="min-h-dvh bg-muted/50" />}>
      <AdminApp />
    </Suspense>
  );
}
