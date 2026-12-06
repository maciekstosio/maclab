import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const FIXTURE_DIR = join(import.meta.dir, '..', 'fixtures');

/** A recorded command result. `source` says whether it came from a real Mac or was written by hand. */
export interface Fixture {
  cmd: string;
  code: number;
  stdout: string;
  stderr: string;
  source: 'real' | 'synthetic';
  macos?: string;
  note?: string;
}

export function fixture(name: string): Fixture {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, `${name}.json`), 'utf8')) as Fixture;
}

export function fixtureText(name: string): string {
  return readFileSync(join(FIXTURE_DIR, name), 'utf8');
}

export function fixtureNames(): string[] {
  return readdirSync(FIXTURE_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -5));
}

export interface RedactContext {
  user: string;
  home: string;
  hostnames: string[];
}

// Matched anywhere in a key, case-insensitive: storedLoginOrganizationUuid, orgName, Self.DNSName…
const SENSITIVE_KEYS = /(e-?mail|org|account|uuid|user|login(?!.*At$)|key|dns|host|addr|ips?$|tag|cap|tailnet|name|^id$|id$|token|secret|serial|machine)/i;

/** Replaces anything identifying with placeholders. Run on every captured output; review before committing. */
export function redact(text: string, ctx: RedactContext): string {
  let t = text;
  // JSON: redact by key, recursively.
  try {
    const j = JSON.parse(t);
    t = JSON.stringify(redactJson(j), null, 2);
  } catch {
    // not JSON
  }
  if (ctx.home) t = t.split(ctx.home).join('/Users/admin');
  for (const h of ctx.hostnames.filter((x) => x.length > 2)) t = t.split(h).join('mac-mini');
  t = t.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, 'user@example.com');
  t = t.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '00000000-0000-0000-0000-000000000000');
  t = t.replace(/\b[\w-]+\.[\w-]+\.ts\.net\b/g, 'mac-mini.tailnet-0000.ts.net');
  t = t.replace(/\b100\.(\d{1,3}\.){2}\d{1,3}\b/g, '100.64.0.1');
  t = t.replace(/\bfd7a:[0-9a-f:]+/gi, 'fd7a:115c:a1e0::1');
  if (ctx.user && ctx.user.length > 2) t = t.replace(new RegExp(`\\b${escape(ctx.user)}\\b`, 'g'), 'admin');
  return t;
}

function redactJson(v: unknown, key = ''): unknown {
  if (Array.isArray(v)) return v.map((x) => redactJson(x, key));
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, SENSITIVE_KEYS.test(k) && typeof x !== 'boolean' ? placeholder(k, x) : redactJson(x, k)]),
    );
  }
  return v;
}

function placeholder(k: string, x: unknown): unknown {
  if (k === 'DNSName') return 'mac-mini.tailnet-0000.ts.net.';
  if (k === 'TailscaleIPs') return ['100.64.0.1', 'fd7a:115c:a1e0::1'];
  if (Array.isArray(x)) return [];
  if (typeof x === 'number') return 0;
  return 'REDACTED';
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
