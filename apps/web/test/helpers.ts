/**
 * Shared helpers for Worker tests (run in workerd via @cloudflare/vitest-plugin).
 * Storage is isolated per test FILE: rows persist across `it()`s in a file.
 */
import { env, exports } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../worker/index';

export const BASE = 'https://hermes.test';
export const TEST_PASSPHRASE = 'correct horse battery staple';

let cookie: string | undefined;
let production = false;

/**
 * Route this file's requests through the Worker with `DEMO_MODE=0` (production behaviour, e.g. live
 * food sources, which tests then stub via `fetch`). Tests otherwise run with DEMO_MODE=1.
 */
export function useProductionEnv(on = true): void {
  production = on;
}

/** `exports.default.fetch`, or the production-env Worker after useProductionEnv(). */
export async function workerFetch(input: string, init?: RequestInit): Promise<Response> {
  if (!production) return exports.default.fetch(input, init);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(input, init) as Parameters<typeof worker.fetch>[0], { ...env, DEMO_MODE: '0' } as Env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

async function signIn(): Promise<string> {
  const init = (): RequestInit => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase: TEST_PASSPHRASE }),
  });
  let res = await workerFetch(`${BASE}/api/auth/setup`, init());
  if (!res.ok) res = await workerFetch(`${BASE}/api/auth/login`, init());
  return res.headers.get('set-cookie')?.split(';')[0] ?? '';
}

/** Authenticated request against the Worker. `body` objects are JSON-encoded. */
export async function api(path: string, init: Omit<RequestInit, 'body'> & { body?: unknown } = {}): Promise<Response> {
  cookie ??= await signIn();
  const headers = new Headers(init.headers);
  if (cookie) headers.set('cookie', cookie);
  let body = init.body as BodyInit | undefined;
  if (body !== undefined && typeof body === 'object' && !(body instanceof Uint8Array) && !(body instanceof ArrayBuffer)) {
    body = JSON.stringify(body);
    headers.set('content-type', 'application/json');
  }
  return workerFetch(`${BASE}/api${path}`, { ...init, headers, body });
}

export async function json<T = any>(path: string, init?: Parameters<typeof api>[1]): Promise<T> {
  const res = await api(path, init);
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path} → ${res.status}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

/** Unauthenticated request (for auth tests). */
export const anon = (path: string, init?: RequestInit): Promise<Response> =>
  workerFetch(`${BASE}/api${path}`, init);

export function resetAuthCache(): void {
  cookie = undefined;
}
