// Drives the real Electron app (test mode: nothing on this Mac is read or changed) and saves screenshots: the agents' "look at it" loop.
//   bun scripts/drive.ts            → .shots/drive-*.png
import { _electron as electron } from 'playwright-core';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const shots = join(root, '.shots');
const app = await electron.launch({
  executablePath: join(root, 'node_modules/.bin/electron'),
  args: [root, '--test'],
  env: { ...process.env, MACLAB_DEBUG: '1' },
});
const page = await app.firstWindow();
const shot = (name: string) => page.screenshot({ path: join(shots, `drive-${name}.png`) });
const click = (id: string) => page.getByTestId(id).click();

await page.getByTestId('choose-gui-host').waitFor();
await click('choose-gui-host');
await page.getByTestId('step-preset.sleep').waitFor();
await page.getByRole('button', { name: 'About GUI host' }).click();
await shot('1-preset-chosen');
await page.getByRole('button', { name: 'About GUI host' }).click();

await click('apply');
await page.getByTestId('password').waitFor();
await shot('2-password');
await page.getByTestId('password').fill('secret');
await click('password-ok');
await page.waitForFunction(() => document.querySelectorAll('.step.done').length >= 4);
await page.getByTestId('step-preset.filevault').getByRole('button', { name: /FileVault/ }).first().click();
await shot('3-preset-applied');

await click('skip');
await click('apply');
await page.waitForSelector('.progress, .step.running');
await page.waitForTimeout(1500);
await shot('4-essentials-running');
// CLT, Homebrew and Tailscale each ask for the (simulated) password.
for (let i = 0; i < 3; i++) {
  await page.getByTestId('password').waitFor({ timeout: 30000 });
  await page.getByTestId('password').fill('secret');
  await click('password-ok');
}
await page.waitForFunction(() => document.querySelectorAll('.step.done').length >= 7, null, { timeout: 30000 });
await shot('5-essentials-done');

// Override panel: make GitHub CLI fail once, retry it.
await click('panel-toggle');
await page.getByTestId('override-tool.gh').selectOption('fail-once');
await shot('6-override-panel');
await click('panel-toggle');

// Agent account: create it; the new password is checked before the admin password is asked.
await click('nav-agent');
await click('choose-create');
await page.getByTestId('step-account.agent').waitFor();
await shot('7-agent-choice');
await click('apply');
await page.getByTestId('password-confirm').waitFor();
await page.getByTestId('password').fill('agent-pass');
await page.getByTestId('password-confirm').fill('agent-typo');
await click('password-ok');
await page.getByTestId('prompt-error').waitFor();
await shot('8-new-password-mismatch');
await page.getByTestId('password').fill('agent-pass');
await page.getByTestId('password-confirm').fill('agent-pass');
await click('password-ok');
await page.getByTestId('password-confirm').waitFor({ state: 'detached' });
await page.getByTestId('password').fill('secret');
await click('password-ok');
await page.waitForSelector('[data-testid="step-account.agent"].done');
await click('next');
await page.getByTestId('ready').waitFor();
await shot('9-ready-admin-handoff');

// Finishing setup opens the dashboard: Doctor, then Updates.
await click('done');
await page.getByTestId('step-doctor.sessions').waitFor();
await page.waitForFunction(() => !document.querySelector('.step.checking'));
await shot('14-doctor');
await click('nav-updates');
await page.getByTestId('step-update.brew').waitFor();
await page.waitForFunction(() => !document.querySelector('.step.checking'));
await shot('15-updates');
await app.close();

// A standard user: the per-user part, machine-wide screens greyed until Unlock.
const std = await electron.launch({
  executablePath: join(root, 'node_modules/.bin/electron'),
  args: [root, '--test', '--role', 'standard'],
  env: { ...process.env, MACLAB_DEBUG: '1' },
});
const p2 = await std.firstWindow();
const shot2 = (name: string) => p2.screenshot({ path: join(shots, `drive-${name}.png`) });
await p2.getByTestId('choose-orca').waitFor();
await p2.getByTestId('choose-orca').click();
await p2.getByTestId('step-runner.app').waitFor();
await shot2('10-standard-runner');
await p2.getByTestId('nav-essentials').click();
await p2.getByTestId('unlock').waitFor();
await shot2('11-standard-managed');
await p2.getByTestId('unlock').click();
await p2.getByTestId('admin-name').fill('admin');
await p2.getByTestId('password').fill('wrong');
await p2.getByTestId('password-ok').click();
await p2.getByTestId('prompt-error').waitFor();
await shot2('12-unlock-wrong');
await p2.getByTestId('password').fill('secret');
await p2.getByTestId('password-ok').click();
await p2.getByTestId('admin-name').waitFor({ state: 'detached' });
await p2.getByTestId('apply').click();
await p2.waitForFunction(() => document.querySelectorAll('.step.done').length >= 7, null, { timeout: 30000 });
await shot2('13-standard-unlocked-installed');
await std.close();

// A mixed Doctor (partial set), as a standard user who hasn't unlocked: machine-wide rows are managed.
const mixed = await electron.launch({
  executablePath: join(root, 'node_modules/.bin/electron'),
  args: [root, '--test', '--as', 'partial', '--role', 'standard', '--screen', 'doctor'],
  env: { ...process.env, MACLAB_DEBUG: '1' },
});
const p3 = await mixed.firstWindow();
await p3.getByTestId('step-doctor.sessions').waitFor();
await p3.waitForFunction(() => !document.querySelector('.step.checking'));
await p3.screenshot({ path: join(shots, 'drive-16-doctor-standard.png') });
await p3.getByTestId('nav-updates').click();
await p3.getByTestId('step-update.brew').waitFor();
await p3.screenshot({ path: join(shots, 'drive-17-updates-standard.png') });
await mixed.close();
console.log('screenshots in', shots);
