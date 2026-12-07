// Electron main process: owns the engine and the System; the window only renders.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, shell, Tray } from 'electron';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CLI_HELP, Engine, choiceIntents, parseCli, type CliOptions, type Intent, type System } from '@maclab/core';
import { NodeSystem, ReadOnlySystem } from '@maclab/system-node';
import { NullSystem } from '@maclab/testing';

/** User args only: drop Electron's own (app path) and debugger flags Playwright adds. */
function userArgs(): string[] {
  const args = process.argv.slice(app.isPackaged ? 1 : 2);
  return args.filter((a) => !/^--(inspect|remote-debugging-port)/.test(a));
}

function systemFor(mode: CliOptions['mode']): System {
  // GUI: admin steps use the native macOS password dialog.
  if (mode === 'real') return new NodeSystem({ admin: 'osascript' });
  if (mode === 'hybrid') return new ReadOnlySystem();
  return new NullSystem();
}

app.setName('maclab');

/** Set when the person (or the system) really quits; closing the window only hides it. */
let quitting = false;
app.on('before-quit', () => {
  quitting = true;
});

app.whenReady().then(async () => {
  let opts: CliOptions;
  try {
    opts = parseCli(userArgs());
  } catch (e) {
    dialog.showErrorBox('maclab', `${(e as Error).message}\n\n${CLI_HELP}`);
    app.exit(2);
    return;
  }
  if (opts.help) {
    process.stdout.write(CLI_HELP);
    app.exit(0);
    return;
  }

  const engine = new Engine(systemFor(opts.mode), { mode: opts.mode, overrides: opts.overrides, speed: opts.speed, role: opts.role ?? undefined });

  // Each user's maclab starts at login, in the menu bar. Only for the packaged app in real mode:
  // a dev build (bun run gui) would register Electron itself (packaging: issue #1).
  // Opened at login: just the menu bar icon, no window (macOS 13+ has no "open hidden" flag for login items).
  if (app.isPackaged && opts.mode === 'real') app.setLoginItemSettings({ openAtLogin: true });
  const startedHidden = app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin;

  const win = new BrowserWindow({
    show: !startedHidden,
    width: 1040,
    // Agents: MACLAB_SCREENSHOT_HEIGHT=1400 captures long screens (the Doctor) whole.
    height: Number(process.env.MACLAB_SCREENSHOT_HEIGHT) || 740,
    minWidth: 760,
    minHeight: 560,
    title: 'maclab',
    titleBarStyle: 'hiddenInset',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
    webPreferences: {
      preload: join(app.getAppPath(), 'dist', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  // External links open in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // Menu bar: maclab keeps running there; closing the window just hides it.
  const show = () => {
    if (win.isDestroyed()) return;
    win.show();
    win.focus();
  };
  const icon = nativeImage.createFromPath(join(app.getAppPath(), 'assets', 'trayTemplate.png'));
  icon.setTemplateImage(true);
  const tray = new Tray(icon);
  tray.setToolTip('maclab');
  const menu = Menu.buildFromTemplate([
    { label: 'Open maclab', click: show },
    { type: 'separator' },
    { label: 'Quit maclab', role: 'quit' },
  ]);
  tray.on('click', show);
  tray.on('right-click', () => tray.popUpContextMenu(menu));
  app.on('activate', show);
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });
  if (process.env.MACLAB_DEBUG || process.env.MACLAB_SCREENSHOT) {
    win.webContents.on('console-message', (e) => console.log(`[renderer ${e.level}] ${e.message}`));
    win.webContents.on('preload-error', (_e, p, err) => console.log(`[preload] ${p}: ${err.message}`));
  }

  ipcMain.handle('maclab:dispatch', (_e, intent: Intent) => engine.dispatch(intent));
  ipcMain.handle('maclab:view', () => engine.view());
  engine.subscribe((v) => {
    if (!win.isDestroyed()) win.webContents.send('maclab:view', v);
  });

  await engine.start();
  for (const i of choiceIntents(opts.choices)) await engine.dispatch(i);
  if (opts.screen) await engine.dispatch({ type: 'goto', screen: opts.screen });
  await win.loadFile(join(app.getAppPath(), 'dist', 'renderer', 'index.html'), { query: opts.panel ? { panel: '1' } : {} });

  if (process.env.MACLAB_SCREENSHOT) {
    // Agents: capture the window once it has rendered, then quit.
    setTimeout(async () => {
      const img = await win.webContents.capturePage();
      await writeFile(process.env.MACLAB_SCREENSHOT!, img.toPNG());
      app.quit();
    }, Number(process.env.MACLAB_SCREENSHOT_DELAY ?? 1200));
  }

  app.on('will-quit', () => {
    engine.stop();
    tray.destroy();
  });
});
