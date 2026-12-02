const VERSION = 'v1';

export function encodeId(module: string, action: string, args: readonly (string | number)[] = []): string {
  const parts = [module, action, ...args.map(String)];
  for (const part of parts) {
    if (part.includes(':')) throw new Error(`custom_id part contains ":": ${part}`);
  }
  const id = [module, action, VERSION, ...parts.slice(2)].join(':');
  if (id.length > 100) throw new Error(`custom_id too long (${id.length}): ${id}`);
  return id;
}

export function decodeId(id: string): { route: string; args: string[] } | null {
  const parts = id.split(':');
  const [module, action, version] = parts;
  if (!module || !action || version !== VERSION) return null;
  return { route: `${module}:${action}`, args: parts.slice(3) };
}
