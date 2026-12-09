import { isDeepStrictEqual } from 'node:util';

export interface FieldDiff {
  field_key: string;
  old_value: unknown;
  new_value: unknown;
}

export function fieldDiff(key: string, before: unknown, after: unknown): FieldDiff | undefined {
  const oldValue = before ?? null;
  const newValue = after ?? null;
  if (isDeepStrictEqual(oldValue, newValue)) return undefined;
  return { field_key: key, old_value: oldValue, new_value: newValue };
}
