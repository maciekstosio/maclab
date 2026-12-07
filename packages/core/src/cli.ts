import { OVERRIDE_SETS, ALL_STEPS } from './engine';
import { DASHBOARD, FLOW, OVERRIDES, ROLES, type Choices, type Intent, type Mode, type Override, type Role, type ScreenId } from './types';
import { RUNNERS } from './steps/runner';
import { accountNameError } from './util';

const CHOICE_VALUES: { [K in Exclude<keyof Choices, 'agentName' | 'packagesOff'>]-?: string[] } = {
  preset: ['gui-host', 'secure'],
  runner: Object.keys(RUNNERS),
  agent: ['create', 'self'],
  loginAs: ['agent', 'me'],
};

export interface CliOptions {
  mode: Mode;
  overrides: Record<string, Override>;
  screen: ScreenId | null;
  /** Overrides role detection (`id -Gn`). */
  role: Role | null;
  /** Choices made at start (`--choose agent=create,loginAs=me`): for screenshots and frames. */
  choices: Partial<Choices>;
  speed: number | undefined;
  print: boolean;
  panel: boolean;
  help: boolean;
}

export const CLI_HELP = `maclab — set up this Mac as a homelab / AI runner

Usage: maclab [options]

Modes (default: real — checks this Mac and changes it when you press Apply / Set up):
  --hybrid               real checks (read-only), changes are simulated, overrides allowed
  --as <set>             start from an override set (implies --hybrid): ${Object.keys(OVERRIDE_SETS).join(', ')}
  --override <id>=<v>    override one step (implies --hybrid; repeatable). v: ${OVERRIDES.join(', ')}
  --test                 touch nothing at all, not even reads (every step needs an override; default --as fresh)

Other:
  --screen <id>          open a screen directly: ${[...FLOW, ...DASHBOARD].join(', ')}
  --role <role>          act as an ${ROLES.join(' or a ')} user (default: from your groups; test mode: admin)
  --choose <k=v,…>       make choices at start: ${Object.entries(CHOICE_VALUES).map(([k, v]) => `${k}=${v.join('|')}`).join(', ')}, agentName=<name>
  --speed <n>            simulated timing (1 realistic, 0 instant)
  --print                (TUI) render one frame and exit
  --panel                open the override panel at start (hybrid/test)
  -h, --help             this help

Steps: ${ALL_STEPS.map((s) => s.id).join(', ')}
`;

/** Parses maclab's flags. Throws a readable error for bad input. */
export function parseCli(argv: string[]): CliOptions {
  const o: CliOptions = { mode: 'real', overrides: {}, screen: null, role: null, choices: {}, speed: undefined, print: false, panel: false, help: false };
  let hybrid = false;
  let test = false;
  let set: string | null = null;
  const value = (i: number, name: string): [string, number] => {
    const a = argv[i]!;
    if (a.includes('=') && a.startsWith(`--${name}=`)) return [a.slice(name.length + 3), i];
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`--${name} needs a value`);
    return [v, i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const is = (n: string) => a === `--${n}` || a.startsWith(`--${n}=`);
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '--hybrid') hybrid = true;
    else if (a === '--test') test = true;
    else if (a === '--print') o.print = true;
    else if (a === '--panel') o.panel = true;
    else if (is('as')) {
      [set, i] = value(i, 'as');
      if (!OVERRIDE_SETS[set]) throw new Error(`Unknown set "${set}". Sets: ${Object.keys(OVERRIDE_SETS).join(', ')}`);
    } else if (is('override')) {
      let v: string;
      [v, i] = value(i, 'override');
      const [id, val] = v.split('=');
      if (!id || !val || !ALL_STEPS.some((s) => s.id === id)) throw new Error(`--override ${v}: expected <step id>=<value>; see --help for ids`);
      if (!OVERRIDES.includes(val as Override)) throw new Error(`--override ${v}: value must be one of ${OVERRIDES.join(', ')}`);
      o.overrides[id] = val as Override;
    } else if (is('screen')) {
      let v: string;
      [v, i] = value(i, 'screen');
      if (![...FLOW, ...DASHBOARD].includes(v as ScreenId)) throw new Error(`Unknown screen "${v}". Screens: ${[...FLOW, ...DASHBOARD].join(', ')}`);
      o.screen = v as ScreenId;
    } else if (is('role')) {
      let v: string;
      [v, i] = value(i, 'role');
      if (!ROLES.includes(v as Role)) throw new Error(`Unknown role "${v}". Roles: ${ROLES.join(', ')}`);
      o.role = v as Role;
    } else if (is('choose')) {
      let v: string;
      [v, i] = value(i, 'choose');
      for (const pair of v.split(',')) {
        const [k, val] = pair.split('=') as [keyof Choices, string];
        if (k === 'agentName') {
          const error = accountNameError(val ?? '', '');
          if (error) throw new Error(`--choose ${pair}: ${error}`);
          o.choices.agentName = val;
          continue;
        }
        if (!CHOICE_VALUES[k as keyof typeof CHOICE_VALUES]?.includes(val)) throw new Error(`--choose ${pair}: expected one of ${Object.entries(CHOICE_VALUES).map(([n, vs]) => `${n}=${vs.join('|')}`).join(', ')}`);
        (o.choices as Record<string, string>)[k] = val;
      }
    } else if (is('speed')) {
      let v: string;
      [v, i] = value(i, 'speed');
      o.speed = Number(v);
      if (!Number.isFinite(o.speed) || o.speed < 0) throw new Error('--speed must be a number ≥ 0');
    } else if (a.startsWith('-psn_')) {
      // macOS process serial number from Finder launches.
    } else if (a.startsWith('--')) throw new Error(`Unknown option ${a}. See --help.`);
  }
  const ids = ALL_STEPS.map((s) => s.id);
  if (test) {
    o.mode = 'test';
    o.overrides = { ...OVERRIDE_SETS[set ?? 'fresh']!.overrides(ids), ...o.overrides };
  } else if (hybrid || set || Object.keys(o.overrides).length) {
    o.mode = 'hybrid';
    if (set) o.overrides = { ...OVERRIDE_SETS[set]!.overrides(ids), ...o.overrides };
  }
  return o;
}

/** The intents that make these choices, in wizard order (preset, agent and its name, who logs in, runner). */
export function choiceIntents(c: Partial<Choices>): Intent[] {
  const out: Intent[] = [];
  if (c.preset) out.push({ type: 'choosePreset', preset: c.preset });
  if (c.agent) out.push({ type: 'chooseAgent', agent: c.agent });
  if (c.agentName) out.push({ type: 'nameAgent', name: c.agentName });
  if (c.loginAs) out.push({ type: 'choose', id: 'preset.autologin', value: c.loginAs });
  if (c.runner) out.push({ type: 'chooseRunner', runner: c.runner });
  return out;
}
