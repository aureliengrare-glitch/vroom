/** Max length of the User-Agent hint stored on a setup request and shown by the CLI. */
export const MAX_USER_AGENT_LABEL_LENGTH = 60;

/** Control, format and other invisible characters (CR/LF/TAB/ESC/DEL, bidi overrides, zero-width...). */
const INVISIBLE_CHARS = /\p{C}/gu;

/**
 * Requester hint derived from a User-Agent header: invisible characters replaced by spaces
 * (so a crafted UA cannot inject terminal escape sequences or extra lines into CLI output),
 * whitespace collapsed, trimmed and truncated to MAX_USER_AGENT_LABEL_LENGTH. Null when empty.
 */
export function sanitizeUserAgentLabel(userAgent: string | undefined | null): string | null {
  if (!userAgent) return null;
  const label = userAgent
    .replace(INVISIBLE_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_USER_AGENT_LABEL_LENGTH);
  return label.length > 0 ? label : null;
}
