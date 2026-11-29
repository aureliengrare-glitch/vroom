import { BlockList, isIP } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from './env.ts';

function normalizeIp(raw: string): string {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    const v4 = trimmed.slice(7);
    if (isIP(v4) === 4) return v4;
  }
  return trimmed;
}

function buildBlockList(trusted: readonly string[]): BlockList {
  const list = new BlockList();
  for (const entry of trusted) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const slash = trimmed.indexOf('/');
    if (slash === -1) {
      const ip = normalizeIp(trimmed);
      const kind = isIP(ip);
      if (kind === 4) list.addAddress(ip, 'ipv4');
      else if (kind === 6) list.addAddress(ip, 'ipv6');
    } else {
      const net = normalizeIp(trimmed.slice(0, slash));
      const prefix = Number(trimmed.slice(slash + 1));
      const kind = isIP(net);
      if (kind === 4 && Number.isInteger(prefix) && prefix >= 0 && prefix <= 32) {
        list.addSubnet(net, prefix, 'ipv4');
      } else if (kind === 6 && Number.isInteger(prefix) && prefix >= 0 && prefix <= 128) {
        list.addSubnet(net, prefix, 'ipv6');
      }
    }
  }
  return list;
}

/** Loopback, RFC1918, link-local and shared address space (100.64/10: Tailscale) for IPv4; ::1, fc00::/7, fe80::/10 for IPv6. */
const PRIVATE_RANGES = [
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  '100.64.0.0/10',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
];

const PRIVATE_ADDRESSES = buildBlockList(PRIVATE_RANGES);

/**
 * Whether an IP literal is one a service may bind to or talk to without crossing the public
 * Internet. Names are not resolved: anything that is not an IP literal is false.
 */
export function isPrivateIp(raw: string): boolean {
  const ip = normalizeIp(raw);
  const kind = isIP(ip);
  if (kind === 0) return false;
  return PRIVATE_ADDRESSES.check(ip, kind === 4 ? 'ipv4' : 'ipv6');
}

/**
 * Checks whether a peer IP matches any entry (IP or CIDR) in `trusted`.
 * IPv4-mapped IPv6 addresses (e.g. `::ffff:127.0.0.1`) are normalized to IPv4.
 */
export function isTrustedPeer(peer: string, trusted: readonly string[]): boolean {
  const ip = normalizeIp(peer);
  const kind = isIP(ip);
  if (kind === 0) return false;
  const list = buildBlockList(trusted);
  return list.check(ip, kind === 4 ? 'ipv4' : 'ipv6');
}

function resolveFromForwardedFor(header: string, list: BlockList): string | null {
  const parts = header
    .split(',')
    .map((p) => normalizeIp(p))
    .filter((p) => isIP(p) !== 0);
  if (parts.length === 0) return null;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const candidate = parts[i];
    if (!candidate) continue;
    const kind = isIP(candidate);
    if (!list.check(candidate, kind === 4 ? 'ipv4' : 'ipv6')) {
      return candidate;
    }
  }
  return parts[0] ?? null;
}

/**
 * Resolves the client IP into c.var.clientIp.
 * Peer address comes from @hono/node-server getConnInfo(). X-Forwarded-For is honoured
 * only when the peer is in TRUSTED_PROXIES (IP or CIDR); then take the right-most
 * address that is not itself a trusted proxy. Used for rate limiting and logs only:
 * Origin/RP checks never depend on forwarded headers.
 */
export function clientIp(trusted: readonly string[]): MiddlewareHandler<AppEnv> {
  const list = buildBlockList(trusted);
  return async (c, next) => {
    let peer = 'unknown';
    try {
      const info = getConnInfo(c);
      if (info?.remote?.address) {
        peer = normalizeIp(info.remote.address);
      }
    } catch {
      // Not running on a Node HTTP socket (e.g. app.request() in tests).
    }

    let resolved = peer;
    const peerKind = isIP(peer);
    if (peerKind !== 0 && list.check(peer, peerKind === 4 ? 'ipv4' : 'ipv6')) {
      const xff = c.req.header('x-forwarded-for');
      if (xff) {
        resolved = resolveFromForwardedFor(xff, list) ?? peer;
      }
    }

    c.set('clientIp', resolved);
    await next();
  };
}
