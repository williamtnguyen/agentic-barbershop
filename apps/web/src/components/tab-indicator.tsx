/**
 * The pill behind the active tab, sliding from tab to tab. Tabs are equal width, so its
 * position is just the active tab's index. Put it first inside a `relative` TabsList, and
 * give the triggers `data-[state=active]:bg-transparent` so the pill shows through.
 */
export function TabIndicator({ index, count }: { index: number; count: number }) {
  return (
    <span
      aria-hidden
      className="raised absolute inset-y-[3px] left-[3px] rounded-md bg-background transition-transform duration-300 ease-[cubic-bezier(0.3,1.2,0.5,1)] dark:bg-input/60"
      style={{ width: `calc((100% - 6px) / ${count})`, transform: `translateX(${index * 100}%)` }}
    />
  );
}
