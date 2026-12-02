/** custom_ids of every component in a message payload, row by row. */
export function customIdsOf(payload: unknown): string[] {
  const rows = (payload as { components?: { toJSON(): unknown }[] } | undefined)?.components ?? [];
  return rows.flatMap((row) =>
    (row.toJSON() as { components: { custom_id?: string }[] }).components.flatMap((c) =>
      c.custom_id ? [c.custom_id] : [],
    ),
  );
}
