/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_BUSINESS_NAME?: string;
  readonly VITE_BRAND_STATUS?: string;
  readonly VITE_BRAND_PALETTE?: string;
  readonly VITE_BRAND_HOURS?: string;
  readonly VITE_BRAND_ADDRESS?: string;
  readonly VITE_BRAND_INSTAGRAM?: string;
  readonly VITE_BRAND_PHONE?: string;
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_TURNSTILE_SITE_KEY?: string;
}

/** The installed @mediapipe/tasks-vision version (vite.config.ts). */
declare const __MEDIAPIPE_VERSION__: string;

// Font packages are CSS-only imports.
declare module "@fontsource/*";
declare module "@fontsource-variable/*";
