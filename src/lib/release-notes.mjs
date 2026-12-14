/**
 * Migration and the read-only preview receive rows in release order.
 * @param {string | null} existing
 * @param {{ release_id: number, notes: string }[]} rows
 */
export function mergeReleaseNotes(existing, rows) {
  /** @type {Map<string, number[]>} */
  const texts = new Map();
  for (const { notes, release_id } of rows) {
    if (!notes.trim()) continue;
    const releases = texts.get(notes) ?? [];
    releases.push(release_id);
    texts.set(notes, releases);
  }
  if (!texts.size) return existing;
  const parts = existing?.trim() ? [existing] : [];
  const label = parts.length > 0 || texts.size > 1;
  for (const [text, releases] of texts) {
    if (text !== existing)
      parts.push(label ? `**Release ${releases.join(", ")}**\n\n${text}` : text);
  }
  return parts.join("\n\n");
}
