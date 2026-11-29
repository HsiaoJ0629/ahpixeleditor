// After `npm publish`, tag this commit and create the matching GitHub release, so npm and GitHub stay in step.
// Also safe to run by hand (`node postpublish.mjs`) if a publish succeeded but the release step failed.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// npm runs postpublish even on --dry-run.
if (process.env.npm_config_dry_run === 'true') {
  console.error('dry run: skipping tag and GitHub release');
  process.exit(0);
}

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const tag = `v${version}`;
const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] });
const ok = (cmd, args) => { try { execFileSync(cmd, args, { stdio: 'ignore' }); return true; } catch { return false; } };

if (execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()) {
  console.error(`uncommitted changes: not tagging ${tag}. Commit and push, then run: node postpublish.mjs`);
  process.exit(1);
}
if (!ok('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`])) run('git', ['tag', tag]);
run('git', ['push', 'origin', tag]);
if (ok('gh', ['release', 'view', tag])) console.error(`GitHub release ${tag} already exists`);
else run('gh', ['release', 'create', tag, '--title', tag, '--generate-notes', '--verify-tag', '--latest']);
