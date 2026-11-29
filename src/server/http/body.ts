import type { Context } from 'hono';
import type { AppEnv } from './env.ts';

/** Cap on JSON request bodies for /auth/* (a WebAuthn response is a few KB; nothing legitimate comes close). */
export const MAX_JSON_BODY_BYTES = 64 * 1024;

/**
 * 413 for an oversized body. `Connection: close` so the Node server drops the socket with the
 * half-read request instead of keeping it alive with a stalled upload on it.
 */
export function payloadTooLarge(c: Context<AppEnv>): Response {
  c.header('Connection', 'close');
  return c.json({ error: 'payload_too_large' }, 413);
}

export type JsonBodyResult = { ok: true; body: Record<string, unknown> } | { ok: false; response: Response };

/**
 * Reads and parses a JSON object body, counting bytes while streaming so a missing or understated
 * Content-Length (chunked encoding) cannot bypass MAX_JSON_BODY_BYTES. The stream is released, not
 * cancelled, on overflow: cancelling would destroy the socket before the 413 can be written.
 */
export async function readJsonBody(c: Context<AppEnv>): Promise<JsonBodyResult> {
  const reader = c.req.raw.body?.getReader();
  if (!reader) return { ok: false, response: c.json({ error: 'bad_request' }, 400) };

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_JSON_BODY_BYTES) return { ok: false, response: payloadTooLarge(c) };
      chunks.push(value);
    }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks, total)));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, response: c.json({ error: 'bad_request' }, 400) };
    }
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, response: c.json({ error: 'bad_request' }, 400) };
  } finally {
    reader.releaseLock();
  }
}
