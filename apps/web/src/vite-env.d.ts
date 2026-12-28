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
/** Face tracking's models: on our own site, or Google's storage where the build couldn't fetch them (face-models.ts). */
declare const __FACE_MODEL_URL__: string;
declare const __HAIR_MODEL_URL__: string;

// Font packages are CSS-only imports.
declare module "@fontsource/*";
declare module "@fontsource-variable/*";
