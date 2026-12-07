import type { Role, StepContext, StepDef, System } from '../types';
import { PATHS, agentName, firstLine, lastLine, probe, quote } from '../util';

/** admin if the user is in the admin group (`id -Gn`). Unknown counts as admin, as before roles existed. */
export async function detectRole(sys: System): Promise<Role> {
  try {
    const r = await sys.exec(PATHS.id, ['-Gn'], { timeoutMs: 15000 });
    const groups = r.stdout.trim().split(/\s+/).filter(Boolean);
    if (r.code !== 0 || groups.length === 0) return 'admin';
    return groups.includes('admin') ? 'admin' : 'standard';
  } catch {
    return 'admin';
  }
}

/**
 * Remote Login and Screen Sharing can be limited to some users ("Allow access for:
 * Administrators" — the default on some Macs and VM images): then these groups exist
 * and only list admins. The agent must be in them to log in over SSH / Screen Sharing.
 */
export const ACCESS_GROUPS = [
  { group: 'com.apple.access_ssh', name: 'Remote Login (SSH)' },
  { group: 'com.apple.access_screensharing', name: 'Screen Sharing' },
] as const;

/** Does the agent account exist, is it (wrongly) an admin, and which remote access does it lack? */
export async function agentAccount(ctx: StepContext): Promise<{ exists: boolean; admin: boolean; noAccess: string[] }> {
  const name = agentName(ctx.choices);
  const r = await probe(ctx, PATHS.dscl, ['.', '-read', `/Users/${name}`, 'UniqueID']);
  if (r.code !== 0 || !/^UniqueID:\s*\d+/m.test(r.stdout)) return { exists: false, admin: false, noAccess: [] };
  const g = await probe(ctx, PATHS.dseditgroup, ['-o', 'checkmember', '-m', name, 'admin']);
  const noAccess: string[] = [];
  for (const a of ACCESS_GROUPS) {
    // "yes …" member, "no …" restricted and not a member; anything else: no such group = everyone allowed.
    const m = await probe(ctx, PATHS.dseditgroup, ['-o', 'checkmember', '-m', name, a.group]);
    if (/^no\b/.test(m.stdout.trim())) noAccess.push(a.name);
  }
  return { exists: true, admin: /^yes\b/.test(g.stdout.trim()), noAccess };
}

/** Lets the agent use SSH and Screen Sharing where access is limited to some users. */
export function accessScript(name: string): string {
  return ACCESS_GROUPS.map(
    (a) => `if ${PATHS.dscl} . -read /Groups/${a.group} >/dev/null 2>&1; then ${PATHS.dseditgroup} -o edit -a ${quote(name)} -t user ${a.group}; fi`,
  ).join('\n');
}

/**
 * The root script that creates the account. Passwords come from secret files
 * (never the script text, never maclab's own command lines); sysadminctl with
 * an admin's credentials also gives the account a FileVault secure token.
 */
export function createAgentScript(adminUser: string, name: string): string {
  return [
    'set -e',
    's="$MACLAB_SECRETS"',
    `${PATHS.sysadminctl} -addUser ${quote(name)} -fullName ${quote(fullName(name))} -password "$(cat "$s/new-password")" -adminUser ${quote(adminUser)} -adminPassword "$(cat "$s/admin-password")"`,
    'rm -f "$s/new-password" "$s/admin-password"',
    accessScript(name),
  ].join('\n');
}

/** The account's full name: its short name, capitalised ("agent" → "Agent"). */
export const fullName = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

export const agentSteps: StepDef[] = [
  {
    id: 'account.agent',
    screen: 'agent',
    title: 'Agent account',
    goal: (c) => `Standard account "${agentName(c)}" exists`,
    why: 'Creates a standard (non-admin) account for the runner and the AI tools, named "agent" unless you pick another name. You choose its password; this account stays for managing the Mac.',
    mode: 'auto',
    admin: true,
    password: true,
    newPasswordFor: (c) => agentName(c),
    appliesTo: (c) => c.agent === 'create',
    commands: (c, sys) => {
      const name = agentName(c);
      return [
        `sudo ${PATHS.sysadminctl} -addUser ${quote(name)} -fullName ${quote(fullName(name))} -password <new password> -adminUser ${quote(sys.user)} -adminPassword <your password>`,
        ...ACCESS_GROUPS.map((a) => `sudo ${PATHS.dseditgroup} -o edit -a ${quote(name)} -t user ${a.group}   # if ${a.name} is limited to some users`),
      ];
    },
    async check(ctx) {
      const name = agentName(ctx.choices);
      const a = await agentAccount(ctx);
      if (!a.exists) return { ok: false, detail: `No "${name}" account yet` };
      if (a.admin) return { ok: false, detail: `"${name}" exists but is an administrator` };
      if (a.noAccess.length) return { ok: false, detail: `"${name}" can't use ${a.noAccess.join(' or ')} yet` };
      return { ok: true, detail: `"${name}" is a standard account with SSH and Screen Sharing` };
    },
    async apply(ctx) {
      const name = agentName(ctx.choices);
      const a = await agentAccount(ctx);
      if (a.exists && !a.admin && a.noAccess.length) {
        // Created earlier (or by hand): only grant remote access.
        ctx.progress('applying');
        const r = await ctx.sys.execAsAdmin(accessScript(name), {
          reason: `let "${name}" use ${a.noAccess.join(' and ')}`,
          onLine: (l) => ctx.log(l),
          timeoutMs: 60_000,
        });
        if (r.code !== 0) throw new Error(lastLine(r.stderr) || 'dseditgroup failed');
        return;
      }
      if (a.exists)
        throw new Error(
          a.admin
            ? `"${name}" already exists and is an administrator. In System Settings → Users & Groups, turn off "Allow this user to administer this computer" for it.`
            : `"${name}" already exists`,
        );
      if (!ctx.askNewPassword || !ctx.askPassword) throw new Error('This front end cannot ask for passwords');
      const pw = await ctx.askNewPassword(name);
      if (pw === null) throw new Error('Cancelled at the password prompt');
      const admin = await ctx.askPassword(`create the "${name}" account`);
      if (admin === null) throw new Error('Cancelled at the password prompt');
      ctx.progress('applying');
      ctx.log(`$ ${agentSteps[0]!.commands!(ctx.choices, ctx.sys, ctx.role)[0]}`);
      const r = await ctx.sys.execAsAdmin(createAgentScript(ctx.sys.user, name), {
        reason: `create the "${name}" account`,
        password: admin,
        secrets: { 'new-password': pw, 'admin-password': admin },
        onLine: (l) => ctx.log(l),
        timeoutMs: 5 * 60_000,
      });
      // sysadminctl reports most problems on stderr and still exits 0; the check after apply catches those.
      if (r.code !== 0) throw new Error(lastLine(r.stderr) || firstLine(r.stdout) || 'sysadminctl failed');
    },
  },
];
