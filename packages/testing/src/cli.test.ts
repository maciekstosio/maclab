import { expect, test } from 'bun:test';
import { choiceIntents, parseCli } from '@maclab/core';

test('default is real', () => {
  expect(parseCli([])).toMatchObject({ mode: 'real', overrides: {} });
});
test('--as and --override imply hybrid; later overrides win', () => {
  const o = parseCli(['--as', 'fresh', '--override', 'tool.gh=done']);
  expect(o.mode).toBe('hybrid');
  expect(o.overrides['tool.gh']).toBe('done');
  expect(o.overrides['tool.mise']).toBe('missing');
  expect(parseCli(['--override=tool.codex=fail']).mode).toBe('hybrid');
});
test('--test defaults to the fresh set', () => {
  const o = parseCli(['--test', '--screen', 'essentials']);
  expect(o.mode).toBe('test');
  expect(o.screen).toBe('essentials');
  // Who is logged in is informational: it reads as fine in every set.
  expect(Object.entries(o.overrides).every(([id, v]) => v === (id === 'doctor.sessions' ? 'done' : 'missing'))).toBe(true);
  expect(parseCli(['--test', '--screen', 'doctor']).screen).toBe('doctor');
  expect(parseCli(['--test', '--screen=updates']).screen).toBe('updates');
});
test('--role overrides role detection', () => {
  expect(parseCli([]).role).toBeNull();
  expect(parseCli(['--test', '--role', 'standard']).role).toBe('standard');
  expect(parseCli(['--role=admin']).role).toBe('admin');
  expect(parseCli(['--test', '--screen', 'agent']).screen).toBe('agent');
  expect(() => parseCli(['--role', 'root'])).toThrow('Unknown role');
});
test('bad input is explained', () => {
  expect(() => parseCli(['--as', 'nope'])).toThrow('Unknown set');
  expect(() => parseCli(['--override', 'tool.nope=done'])).toThrow('step id');
  expect(() => parseCli(['--override', 'tool.gh=maybe'])).toThrow('must be one of');
  expect(() => parseCli(['--screen', 'x'])).toThrow('Unknown screen');
  expect(() => parseCli(['--mock'])).toThrow('Unknown option');
});

test('--choose makes choices at start, in wizard order; bad ones are refused', () => {
  const o = parseCli(['--test', '--choose', 'runner=t3code,agent=create,loginAs=me,preset=gui-host']);
  expect(o.choices).toEqual({ runner: 't3code', agent: 'create', loginAs: 'me', preset: 'gui-host' });
  expect(choiceIntents(o.choices)).toEqual([
    { type: 'choosePreset', preset: 'gui-host' },
    { type: 'chooseAgent', agent: 'create' },
    { type: 'choose', id: 'preset.autologin', value: 'me' },
    { type: 'chooseRunner', runner: 't3code' },
  ]);
  expect(() => parseCli(['--choose', 'agent=maybe'])).toThrow('--choose agent=maybe');
  expect(parseCli([]).choices).toEqual({});
  // The agent account's name: any valid short name.
  expect(choiceIntents(parseCli(['--choose', 'agent=create,agentName=bot']).choices)).toEqual([
    { type: 'chooseAgent', agent: 'create' },
    { type: 'nameAgent', name: 'bot' },
  ]);
  expect(() => parseCli(['--choose', 'agentName=Bad Name'])).toThrow('--choose agentName=Bad Name');
});
