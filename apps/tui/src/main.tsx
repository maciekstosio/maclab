import { render } from 'ink';
import { Engine, FLOW, type ScreenId, type System } from '@maclab/core';
import { createMock, SCENARIOS } from '@maclab/mock';
import { NodeSystem } from '@maclab/system-node';
import { App } from './App';

const HELP = `maclab — set up this Mac as a homelab / AI runner

Usage: maclab [--mock[=<scenario>]] [--screen <id>] [--print]

  --mock[=scenario]  fake Mac, nothing is changed. Scenarios: ${Object.keys(SCENARIOS).join(', ')}
  --screen <id>      open a screen directly: ${FLOW.join(', ')}
  --speed <n>        mock timing multiplier (1 = realistic, 0 = instant)
  --print            render the current screen once and exit (for scripts and agents)
`;

function arg(name: string): string | undefined {
  const i = process.argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  const a = process.argv[i]!;
  if (a.includes('=')) return a.slice(a.indexOf('=') + 1);
  const next = process.argv[i + 1];
  return next && !next.startsWith('--') ? next : '';
}

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    process.stdout.write(HELP);
    return;
  }
  const mock = arg('mock');
  const print = process.argv.includes('--print');
  const interactive = !print && !!process.stdin.isTTY;
  const speed = arg('speed');

  let sys: System;
  let scenario: string | null = null;
  if (mock !== undefined) {
    scenario = mock || 'fresh';
    sys = createMock(scenario, speed !== undefined ? { speed: Number(speed) } : {});
  } else {
    if (process.platform !== 'darwin') throw new Error('maclab runs on macOS. Use --mock to try it elsewhere.');
    sys = new NodeSystem({ admin: 'sudo' });
  }

  const engine = new Engine(sys, { scenario, pollMs: print ? 0 : 3000 });
  await engine.start();
  const screen = arg('screen') as ScreenId | undefined;
  if (screen) {
    if (!FLOW.includes(screen)) throw new Error(`Unknown screen "${screen}". Screens: ${FLOW.join(', ')}`);
    await engine.dispatch({ type: 'goto', screen });
  }

  const app = render(<App engine={engine} interactive={interactive} />, { exitOnCtrlC: false });
  if (!interactive) {
    // Let checks settle, print the final frame, exit.
    await new Promise((r) => setTimeout(r, 200));
    engine.stop();
    app.unmount();
    return;
  }
  await app.waitUntilExit();
  engine.stop();
}

main().catch((e) => {
  process.stderr.write(`maclab: ${(e as Error).message}\n`);
  process.exit(1);
});
