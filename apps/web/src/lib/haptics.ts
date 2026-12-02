/**
 * One light haptic tick, for moments like a sheet snapping open or shut.
 *
 * Android and other browsers with the Vibration API get a 10 ms pulse. Safari has no
 * Vibration API, but iOS 18 and later play the system haptic when a native switch
 * (<input type="checkbox" switch>) is toggled, so a hidden one is toggled instead. That
 * is a workaround rather than an API: where it doesn't work nothing happens. Call it from
 * a tap or drag handler; browsers ignore both outside a user gesture.
 */
export function hapticTick(win: Window = window) {
  const nav = win.navigator as Navigator & { vibrate?: (pattern: number) => boolean };
  if (typeof nav.vibrate === "function") {
    nav.vibrate(10);
    return;
  }
  const doc = win.document;
  const label = doc.createElement("label");
  const input = doc.createElement("input");
  input.type = "checkbox";
  input.setAttribute("switch", "");
  input.tabIndex = -1;
  label.setAttribute("aria-hidden", "true");
  label.style.cssText = "position:fixed;left:-9999px;opacity:0;pointer-events:none";
  label.append(input);
  doc.body.append(label);
  label.click();
  label.remove();
}
