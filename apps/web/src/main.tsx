import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./index.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { config } from "./config";
import { trackVisualViewport } from "./lib/viewport";
import { dismissSplash } from "./splash";
import { Root } from "./Root";

document.title = config.businessName;
document.documentElement.dataset.palette = config.brandPalette;

trackVisualViewport();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

dismissSplash();
