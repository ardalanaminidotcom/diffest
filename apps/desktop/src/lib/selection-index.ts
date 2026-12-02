export function selectionIndex(event: KeyboardEvent, index: number, count: number): number | null {
  const next = {
    ArrowLeft : (index + count - 1) % count,
    ArrowUp   : (index + count - 1) % count,
    ArrowRight: (index + 1) % count,
    ArrowDown : (index + 1) % count,
    Home      : 0,
    End       : count - 1,
  }[event.key];
  if (typeof next !== "number") return null;

  event.preventDefault();
  return next;
}
