export type DropPlace = { moveBeforeId?: string; moveAfterId?: string };

export function dropPlace(
  cardIds: string[],
  draggedId: string,
  targetId: string | null,
  sameColumn: boolean,
): DropPlace | null {
  const others = cardIds.filter((id) => id !== draggedId);
  const index = targetId === null ? others.length : others.indexOf(targetId);
  if (index < 0 || (sameColumn && cardIds.indexOf(draggedId) === index)) {
    return null;
  }
  const above = others[index - 1];
  const below = others[index];
  return { ...(above ? { moveBeforeId: above } : {}), ...(below ? { moveAfterId: below } : {}) };
}
