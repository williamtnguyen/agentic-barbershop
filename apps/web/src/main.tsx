import "@fontsource-variable/geist";
import "./index.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { config } from "./config";
import { trackVisualViewport } from "./lib/viewport";
import { Root } from "./Root";

document.title = config.businessName;

trackVisualViewport();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
