import assert from 'node:assert/strict';
import test from 'node:test';
import type { Response } from 'express';
import { webSession } from '../src/auth.module.js';

test('web cookies use non-default access and refresh policy values', () => {
  const cookies: Record<string, { value: string; maxAge: number }> = {};
  const response = {
    cookie(name: string, value: string, options: { maxAge: number }) {
      cookies[name] = { value, maxAge: options.maxAge };
    },
  } as unknown as Response;
  const result = webSession(response, {
    access_token: 'a'.repeat(64),
    refresh_token: 'b'.repeat(64),
    expires_in: 1234,
    refresh_expires_in: 5678,
    user: { id: 'admin' },
  });
  assert.equal(cookies.senche_access.maxAge, 1234_000);
  assert.equal(cookies.senche_refresh.maxAge, 5678_000);
  assert.deepEqual(result, {
    ok: true,
    data: { expires_in: 1234, refresh_expires_in: 5678, user: { id: 'admin' } },
  });
});
