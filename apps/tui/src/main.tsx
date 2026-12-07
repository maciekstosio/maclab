import { render } from 'ink';
import { CLI_HELP, Engine, choiceIntents, parseCli, type System } from '@maclab/core';
import { NodeSystem, ReadOnlySystem } from '@maclab/system-node';
import { NullSystem } from '@maclab/testing';
import { App } from './App';

async function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(CLI_HELP);
    return;
  }
  const interactive = !opts.print && !!process.stdin.isTTY;
  if (opts.mode !== 'test' && process.platform !== 'darwin') throw new Error('maclab runs on macOS. Use --test to try the UI elsewhere.');

  // The TUI asks for the admin password itself and passes it to sudo (works over SSH).
  const sys: System =
    opts.mode === 'real' ? new NodeSystem({ admin: 'sudo' }) : opts.mode === 'hybrid' ? new ReadOnlySystem() : new NullSystem();
  const engine = new Engine(sys, { mode: opts.mode, overrides: opts.overrides, speed: opts.speed, role: opts.role ?? undefined, pollMs: opts.print ? 0 : undefined });
  await engine.start();
  for (const i of choiceIntents(opts.choices)) await engine.dispatch(i);
  if (opts.screen) await engine.dispatch({ type: 'goto', screen: opts.screen });

  const app = render(<App engine={engine} interactive={interactive} initialPanel={opts.panel} />, { exitOnCtrlC: false });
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
