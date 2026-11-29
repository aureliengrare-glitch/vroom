import type { SessionRecord } from '../auth/types.ts';

/** Hono environment shared by all routes. */
export interface AppEnv {
  Variables: {
    /** Set by requireSession(). */
    session: SessionRecord;
    /** Resolved by clientIp() middleware: real client IP (X-Forwarded-For only from trusted proxies). */
    clientIp: string;
  };
}
