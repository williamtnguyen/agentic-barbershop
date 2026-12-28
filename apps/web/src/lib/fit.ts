import type { StyleFit } from "@/lib/api";

/** How well a style suits a client, in a word ("Great match") and as a verdict ("Great for you"). */
export const FIT_WORD: Record<StyleFit, string> = { great: "Great", good: "Good", neutral: "Okay", avoid: "Not ideal" };
export const VERDICT: Record<StyleFit, string> = {
  great: "Great for you",
  good: "Good for you",
  neutral: "Okay for you",
  avoid: "Not ideal for you",
};
