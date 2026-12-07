// Publishes screenshots for a pull request and prints Markdown that shows them.
//
//   bun run pr-shots <pr-number> <file.png>...
//
// Images go to the orphan branch `pr-assets` (folder pr-<n>/), never into the
// code branches. GitHub renders them in the PR for anyone who can see the repo.
// Only test-mode screenshots: hybrid ones show this Mac's real state.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const [pr, ...files] = process.argv.slice(2);
if (!pr || !/^\d+$/.test(pr) || files.length === 0) {
  console.error('usage: bun run pr-shots <pr-number> <file.png>...');
  process.exit(1);
}
const BRANCH = 'pr-assets';
const git = (args: string[], cwd?: string) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();

const repoUrl = git(['remote', 'get-url', 'origin']).replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/');
const dir = mkdtempSync(join(tmpdir(), 'maclab-pr-shots-'));
try {
  const remote = git(['ls-remote', '--heads', 'origin', BRANCH]);
  if (remote) {
    git(['fetch', '-q', 'origin', BRANCH]);
    git(['worktree', 'add', '-q', '--detach', dir, `origin/${BRANCH}`]);
  } else {
    git(['worktree', 'add', '-q', '--detach', dir]);
    git(['checkout', '-q', '--orphan', `${BRANCH}-tmp`], dir);
    git(['rm', '-rq', '--cached', '.'], dir);
    git(['clean', '-fdxq'], dir);
  }
  const folder = join(dir, `pr-${pr}`);
  mkdirSync(folder, { recursive: true });
  for (const f of files) {
    if (!existsSync(f)) throw new Error(`no such file: ${f}`);
    copyFileSync(resolve(f), join(folder, basename(f)));
  }
  git(['add', `pr-${pr}`], dir);
  const trailer = git(['log', '-1', '--format=%(trailers:key=Co-authored-by)', 'HEAD']);
  git(['commit', '-q', '-m', `Screenshots for #${pr}${trailer ? `\n\n${trailer}` : ''}`], dir);
  git(['push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`], dir);
  for (const f of files) {
    const name = basename(f);
    console.log(`![${name.replace(/\.png$/, '')}](${repoUrl}/blob/${BRANCH}/pr-${pr}/${encodeURIComponent(name)}?raw=true)`);
  }
} finally {
  git(['worktree', 'remove', '--force', dir]);
  rmSync(dir, { recursive: true, force: true });
  try {
    git(['branch', '-D', `${BRANCH}-tmp`]);
  } catch {}
}
