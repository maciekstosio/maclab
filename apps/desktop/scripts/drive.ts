// Drives the real Electron app (mock mode) and saves screenshots: the agents' "look at it" loop.
//   bun scripts/drive.ts            → .shots/drive-*.png
import { _electron as electron } from 'playwright-core';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const shots = join(root, '.shots');
const app = await electron.launch({
  executablePath: join(root, 'node_modules/.bin/electron'),
  args: [root, '--mock=fresh'],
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
await page.getByTestId('password').waitFor({ timeout: 30000 });
await page.getByTestId('password').fill('secret');
await click('password-ok');
await page.waitForSelector('[data-testid="step-tool.homebrew"] .progress', { timeout: 30000 });
await page.waitForTimeout(800);
await shot('5-homebrew-downloading');

await app.close();
console.log('screenshots in', shots);
