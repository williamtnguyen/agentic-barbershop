import { useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { messageOf } from "@/features/booking/shared";
import type { StyleEdit, StyleEffects, StylePhotos } from "@/lib/api";
import { cn } from "@/lib/utils";

/** The dimensions the consult scores a cut on (style_catalog.py), in plain words. */
export const SHAPES: { id: keyof StyleEffects; label: string; less: string; more: string }[] = [
  { id: "height", label: "Height on top", less: "Flat", more: "Tall" },
  { id: "side_width", label: "Width at the sides", less: "Tight", more: "Full" },
  { id: "forehead_cover", label: "Covers the forehead", less: "Off the face", more: "Covers it" },
  { id: "softness", label: "Outline", less: "Sharp", more: "Soft" },
  { id: "jaw_fullness", label: "Fullness at the jaw and nape", less: "None", more: "Full" },
  { id: "chin_length", label: "Length past the chin", less: "None", more: "Long" },
];

export function editOf(style: StylePhotos): StyleEdit {
  const { on, name, ask_for, barber_notes, effects } = style;
  return { on, name, ask_for, barber_notes, effects: { ...effects } };
}

/**
 * The words and the face-matching numbers of a style. For a new style, `starts` lists the
 * built-in cuts it can start from; picking one copies its words and numbers in.
 */
export function StyleForm({
  initial,
  starts,
  submitLabel,
  onSubmit,
  onCancel,
  extra,
}: {
  initial: StyleEdit;
  starts?: StylePhotos[];
  submitLabel: string;
  onSubmit: (edit: StyleEdit, like: string | null) => Promise<void>;
  onCancel?: () => void;
  extra?: React.ReactNode;
}) {
  const [edit, setEdit] = useState<StyleEdit>(initial);
  const [like, setLike] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (changes: Partial<StyleEdit>) => setEdit((e) => ({ ...e, ...changes }));
  const idPrefix = starts ? "new-style" : "style";

  function startFrom(id: string) {
    const from = starts?.find((s) => s.id === id);
    setLike(from ? id : null);
    if (from) set({ ask_for: from.ask_for, barber_notes: from.barber_notes, effects: { ...from.effects } });
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!edit.name.trim()) return setError("Give the style a name.");
    if (starts && !like) return setError("Pick a style to start from.");
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ ...edit, name: edit.name.trim() }, like);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {starts && (
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-like`}>Start from</Label>
          <select
            id={`${idPrefix}-like`}
            value={like ?? ""}
            onChange={(e) => startFrom(e.target.value)}
            className="h-10 w-full rounded-md border bg-background px-3 text-sm pointer-coarse:h-11"
          >
            <option value="">Pick the closest style</option>
            {starts.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">
            It takes the hair types and sides that style works with. Change the words and numbers below.
          </p>
        </div>
      )}
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>
          <span className="font-medium">On</span>
          <span className="block text-xs text-muted-foreground">The consult can pick it</span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={edit.on}
          aria-label="On"
          onClick={() => set({ on: !edit.on })}
          className={cn(
            "relative h-7 w-12 shrink-0 rounded-full transition-colors pointer-coarse:h-8 pointer-coarse:w-14",
            edit.on ? "bg-foreground" : "bg-muted-foreground/30",
          )}
        >
          <span
            className={cn(
              "absolute top-1 left-1 size-5 rounded-full bg-background transition-transform pointer-coarse:size-6",
              edit.on && "translate-x-5 pointer-coarse:translate-x-6",
            )}
          />
        </button>
      </label>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-name`}>Name</Label>
        <Input
          id={`${idPrefix}-name`}
          maxLength={40}
          value={edit.name}
          onChange={(e) => set({ name: e.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-ask`}>Ask for</Label>
        <Textarea
          id={`${idPrefix}-ask`}
          maxLength={240}
          rows={2}
          value={edit.ask_for}
          onChange={(e) => set({ ask_for: e.target.value })}
        />
        <p className="text-xs text-muted-foreground">What the client says in the chair. Shown on the pick.</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-notes`}>Barber notes</Label>
        <Textarea
          id={`${idPrefix}-notes`}
          maxLength={400}
          rows={3}
          value={edit.barber_notes}
          onChange={(e) => set({ barber_notes: e.target.value })}
        />
      </div>
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">How it shapes the face</legend>
        <p className="-mt-1 text-xs text-muted-foreground">
          The consult matches styles to faces with these. A quiff adds height; a fringe covers the forehead.
        </p>
        {SHAPES.map((shape) => {
          const value = edit.effects[shape.id] ?? 0;
          return (
            <div key={shape.id}>
              <div className="flex items-baseline justify-between text-sm">
                <label htmlFor={`${idPrefix}-${shape.id}`}>{shape.label}</label>
                <span className="text-xs text-muted-foreground tabular-nums">{value > 0 ? `+${value}` : value}</span>
              </div>
              <input
                id={`${idPrefix}-${shape.id}`}
                type="range"
                min={-2}
                max={2}
                step={0.5}
                value={value}
                onChange={(e) => set({ effects: { ...edit.effects, [shape.id]: Number(e.target.value) } })}
                className="h-6 w-full accent-foreground pointer-coarse:h-9"
              />
              <div className="-mt-0.5 flex justify-between text-[11px] text-muted-foreground">
                <span>{shape.less}</span>
                <span>{shape.more}</span>
              </div>
            </div>
          );
        })}
      </fieldset>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" className="flex-1 pointer-coarse:h-11" disabled={busy}>
          {busy && <Spinner />}
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="outline" className="flex-1 pointer-coarse:h-11" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
      {extra}
    </form>
  );
}
