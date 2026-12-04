export interface PersonalListInput {
  name: string;
  description: string;
  mediaIds: number[];
}

export interface PersonalList extends PersonalListInput {
  id: number;
}

export function orderedListItems<T extends { id: number }>(
  list: PersonalList,
  items: T[],
): T[] {
  const byID = new Map(items.map((item) => [item.id, item]));
  return list.mediaIds.flatMap((id) => {
    const item = byID.get(id);
    return item ? [item] : [];
  });
}

export function personalListError(caught: unknown): string {
  return caught instanceof Error
    ? caught.message
    : "Could not update your lists. Please try again.";
}
