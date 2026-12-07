// Real mode writes each run's logs to ~/Library/Logs/maclab/<run>/; other modes never do.
import { expect, test } from 'bun:test';
import { Engine, OVERRIDE_SETS, ALL_STEPS, PATHS } from '@maclab/core';
import { NullSystem, RecordingSystem } from './systems';

const ok = { code: 0, stdout: '', stderr: '' };
const logFiles = (sys: RecordingSystem) => [...sys.files.keys()].filter((p) => p.includes('/Library/Logs/maclab/')).sort();

test('real mode: checks alone write nothing; an install writes <step>.log and session.log', async () => {
  // gh missing until installed: `brew install gh` flips it.
  let ghInstalled = false;
  const sys = new RecordingSystem(
    (cmd, args) => {
      if (cmd === PATHS.brew && args[0] === 'install') {
        ghInstalled = true;
        return { code: 0, stdout: '==> Pouring gh\n🍺 gh was successfully installed!\n', stderr: '' };
      }
      if (cmd === PATHS.gh) return ghInstalled ? { code: 0, stdout: 'gh version 2.106.1\n', stderr: '' } : { code: 127, stdout: '', stderr: 'ENOENT' };
      if (cmd === PATHS.brew) return { code: 0, stdout: 'Homebrew 7.0.19\n', stderr: '' };
      return ok;
    },
    {},
    [PATHS.brew],
  );
  const engine = new Engine(sys, { pollMs: 0 });
  let view = engine.view();
  engine.subscribe((v) => (view = v));
  await engine.start();
  await engine.dispatch({ type: 'goto', screen: 'essentials' });
  await engine.flushLogs();
  expect(logFiles(sys)).toEqual([]);
  expect(view.logDir).toBeNull();

  await engine.dispatch({ type: 'runStep', id: 'tool.gh' });
  await engine.flushLogs();
  const dir = view.logDir!;
  expect(dir).toMatch(/^\/Users\/admin\/Library\/Logs\/maclab\/\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d$/);
  expect(logFiles(sys)).toEqual([`${dir}/session.log`, `${dir}/tool.gh.log`]);

  const stepLog = sys.files.get(`${dir}/tool.gh.log`)!;
  expect(stepLog).toMatch(/^\d\d:\d\d:\d\d \$ \/opt\/homebrew\/bin\/brew install gh$/m);
  expect(stepLog).toContain('gh was successfully installed!');
  const session = sys.files.get(`${dir}/session.log`)!;
  expect(session).toMatch(/tool\.gh: running\n.*tool\.gh: done — gh version 2\.106\.1/);
  expect(session.trim().split('\n')).toHaveLength(2); // no check noise (missing/queued)

  await engine.dispatch({ type: 'openLogs' });
  expect(sys.calls).toContain(`open ${dir}`);
  engine.stop();
});

test('test mode: simulated installs never write logs', async () => {
  const sys = new NullSystem();
  const ids = ALL_STEPS.map((s) => s.id);
  const engine = new Engine(sys, { overrides: OVERRIDE_SETS.fresh!.overrides(ids), speed: 0 });
  engine.subscribe((v) => {
    if (v.prompt) queueMicrotask(() => void engine.dispatch({ type: 'submitPassword', password: 'x' }));
  });
  await engine.start();
  await engine.dispatch({ type: 'goto', screen: 'essentials' });
  await engine.dispatch({ type: 'applyAll' });
  await engine.flushLogs();
  expect(engine.view().logDir).toBeNull();
  expect(sys.violations).toEqual([]);
  engine.stop();
});
