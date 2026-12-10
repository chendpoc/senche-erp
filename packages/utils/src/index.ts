export function normalizeListQuery(input: Record<string, unknown>, flag: 'active' | 'enabled') {
  const fields = { ...input };
  for (const key of ['page', 'pageSize']) {
    const value = fields[key];
    if (typeof value === 'string' && /^\d+$/.test(value)) fields[key] = Number(value);
  }
  if (fields[flag] === 'true') fields[flag] = true;
  if (fields[flag] === 'false') fields[flag] = false;
  return fields;
}

export function assertNever(value: never): never {
  throw new Error('Unexpected variant: ' + String(value));
}
