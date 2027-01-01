// Remember only IDs in this tab. Never display a title outside the current workspace.
let recent: { userId: string; ids: string[] } | undefined;

export function recentJournalIds(userId: string | undefined): readonly string[] {
  return userId && recent?.userId === userId ? recent.ids : [];
}

export function rememberJournal(userId: string, songId: string): void {
  const previous = recentJournalIds(userId);
  recent = { userId, ids: [songId, ...previous.filter((id) => id !== songId)].slice(0, 5) };
}
