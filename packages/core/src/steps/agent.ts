import type { Role, StepContext, StepDef, System } from '../types';
import { AGENT_ACCOUNT, PATHS, firstLine, lastLine, probe, quote } from '../util';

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

/** Does the agent account exist, and is it (wrongly) an admin? */
export async function agentAccount(ctx: StepContext): Promise<{ exists: boolean; admin: boolean }> {
  const r = await probe(ctx, PATHS.dscl, ['.', '-read', `/Users/${AGENT_ACCOUNT}`, 'UniqueID']);
  if (r.code !== 0 || !/^UniqueID:\s*\d+/m.test(r.stdout)) return { exists: false, admin: false };
  const g = await probe(ctx, PATHS.dseditgroup, ['-o', 'checkmember', '-m', AGENT_ACCOUNT, 'admin']);
  return { exists: true, admin: /^yes\b/.test(g.stdout.trim()) };
}

/**
 * The root script that creates the account. Passwords come from secret files
 * (never the script text, never maclab's own command lines); sysadminctl with
 * an admin's credentials also gives the account a FileVault secure token.
 */
export function createAgentScript(adminUser: string): string {
  return [
    'set -e',
    's="$MACLAB_SECRETS"',
    `${PATHS.sysadminctl} -addUser ${AGENT_ACCOUNT} -fullName Agent -password "$(cat "$s/new-password")" -adminUser ${quote(adminUser)} -adminPassword "$(cat "$s/admin-password")"`,
    'rm -f "$s/new-password" "$s/admin-password"',
  ].join('\n');
}

export const agentSteps: StepDef[] = [
  {
    id: 'account.agent',
    screen: 'agent',
    title: 'Agent account',
    goal: `Standard account "${AGENT_ACCOUNT}" exists`,
    why: `Creates a standard (non-admin) account named "${AGENT_ACCOUNT}" for the runner and the AI tools. You choose its password; this account stays for managing the Mac.`,
    mode: 'auto',
    admin: true,
    password: true,
    newPasswordFor: AGENT_ACCOUNT,
    appliesTo: (c) => c.agent === 'create',
    commands: (_c, sys) => [
      `sudo ${PATHS.sysadminctl} -addUser ${AGENT_ACCOUNT} -fullName Agent -password <new password> -adminUser ${quote(sys.user)} -adminPassword <your password>`,
    ],
    async check(ctx) {
      const a = await agentAccount(ctx);
      if (!a.exists) return { ok: false, detail: `No "${AGENT_ACCOUNT}" account yet` };
      if (a.admin) return { ok: false, detail: `"${AGENT_ACCOUNT}" exists but is an administrator` };
      return { ok: true, detail: `"${AGENT_ACCOUNT}" is a standard account` };
    },
    async apply(ctx) {
      const a = await agentAccount(ctx);
      if (a.exists)
        throw new Error(
          a.admin
            ? `"${AGENT_ACCOUNT}" already exists and is an administrator. In System Settings → Users & Groups, turn off "Allow this user to administer this computer" for it.`
            : `"${AGENT_ACCOUNT}" already exists`,
        );
      if (!ctx.askNewPassword || !ctx.askPassword) throw new Error('This front end cannot ask for passwords');
      const pw = await ctx.askNewPassword(AGENT_ACCOUNT);
      if (pw === null) throw new Error('Cancelled at the password prompt');
      const admin = await ctx.askPassword(`create the "${AGENT_ACCOUNT}" account`);
      if (admin === null) throw new Error('Cancelled at the password prompt');
      ctx.progress('applying');
      ctx.log(`$ ${agentSteps[0]!.commands!(ctx.choices, ctx.sys, ctx.role)[0]}`);
      const r = await ctx.sys.execAsAdmin(createAgentScript(ctx.sys.user), {
        reason: `create the "${AGENT_ACCOUNT}" account`,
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
