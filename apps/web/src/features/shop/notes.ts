/** Little notes behind the sheet: one at random each time it's pulled down. Edit freely. */
export const NOTES = [
  "Drink some water. Your hair will thank you.",
  "Eat three meals today. Snacks count.",
  "You look good. Trust us, we'd know.",
  "Call your mom back.",
  "Sunscreen on the ears too.",
  "A fresh cut fixes most things.",
  "Stretch your neck. You've been looking down.",
  "Go outside for ten minutes.",
  "Text the friend you've been meaning to.",
  "Sleep is free. Take some.",
  "Tip your barber. Kidding. Mostly.",
  "Today's a good hair day. We checked.",
];

/** A note, never the same as the last one shown. */
export function pickNote(previous?: string, random: () => number = Math.random): string {
  const choices = NOTES.filter((n) => n !== previous);
  return choices[Math.floor(random() * choices.length)];
}
