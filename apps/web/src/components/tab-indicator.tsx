import { useLayoutEffect, useRef, useState } from "react";

/**
 * The underline under the active tab, sliding to the next one. Put it inside a TabsList;
 * it measures the active tab, so tabs can be any width. `active` is the active tab's
 * value, so it re-measures when that changes.
 */
export function TabIndicator({ active }: { active: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<{ left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const list = ref.current?.parentElement;
    if (!list) return;
    const measure = () => {
      const tab = list.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
      if (tab) setBox({ left: tab.offsetLeft, width: tab.offsetWidth });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [active]);

  return (
    <span
      ref={ref}
      aria-hidden
      className="absolute -bottom-px h-[1.5px] bg-foreground transition-[left,width] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]"
      style={box ?? { left: 0, width: 0 }}
    />
  );
}
