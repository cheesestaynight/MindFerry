#!/usr/bin/env node
/**
 * Fail if a singleton dependency resolves to more than one copy in the
 * installed tree.
 *
 * Why this matters (Windows nightly, run #68, 2026-12-06): 68 tests failed
 * with `TypeError: Cannot read properties of null (reading 'useContext')`
 * from @tanstack/react-query's useQueryClient, and 34 more with
 * `AxiosError: Network Error` / spies never called. Both signatures were
 * reproduced locally by planting a second copy of the module:
 *
 * - Duplicate React: ReactCurrentDispatcher is per-copy, so a hook called
 *   from a second copy sees a null dispatcher and throws a null read on
 *   `useContext`/`useEffect`. (React's own message names this cause:
 *   "You might have more than one copy of React in the same app".)
 * - Duplicate axios: jest.spyOn/jest.mock intercepts only the copy the test
 *   resolves, while librechat-data-provider's dist calls a different copy,
 *   so requests go out unmocked and fail in jsdom.
 *
 * package-lock.json pins exactly one copy of each of these. A duplicate
 * therefore means the installed tree diverged from the lockfile — e.g. a
 * stale node_modules cache — and the fix is a fresh `npm ci`, not a test
 * change. This guard fails fast with a clear message instead of letting
 * the suite fail with 100 confusing test errors.
 */
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const SINGLETONS = ['react', 'react-dom', 'axios', '@tanstack/react-query'];
const ROOTS = [
  'node_modules',
  'client/node_modules',
  'packages/client/node_modules',
  'packages/data-provider/node_modules',
];

function packageName(dir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return typeof pkg.name === 'string' ? pkg.name : null;
  } catch {
    return null;
  }
}

/** Collect every installed location of the singleton packages. */
function collect(rootDir, out) {
  // Stack holds node_modules directories only. Each pop reads that dir's
  // packages, records singletons, and queues any nested node_modules dir
  // found inside a package (the only place deeper copies can live).
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    let pkgs;
    try {
      pkgs = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const pkg of pkgs) {
      if (!pkg.isDirectory() || pkg.name.startsWith('.')) continue;
      const pkgDir = path.join(dir, pkg.name);
      if (pkg.name.startsWith('@')) {
        let scoped;
        try {
          scoped = fs.readdirSync(pkgDir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const sub of scoped) {
          if (!sub.isDirectory()) continue;
          const subDir = path.join(pkgDir, sub.name);
          if (sub.name === 'node_modules') {
            // A nested node_modules dir can sit directly under a scope
            // (e.g. node_modules/@tanstack/node_modules/react).
            stack.push(subDir);
            continue;
          }
          const name = packageName(subDir);
          if (name && SINGLETONS.includes(name)) out.push([name, subDir]);
          const nested = path.join(subDir, 'node_modules');
          if (fs.existsSync(nested)) stack.push(nested);
        }
      } else {
        const name = packageName(pkgDir);
        if (name && SINGLETONS.includes(name)) out.push([name, pkgDir]);
        const nested = path.join(pkgDir, 'node_modules');
        if (fs.existsSync(nested)) stack.push(nested);
      }
    }
  }
}

function main() {
  const found = [];
  for (const root of ROOTS) {
    collect(path.join(REPO_ROOT, root), found);
  }
  const byName = new Map();
  for (const [name, dir] of found) {
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(path.relative(REPO_ROOT, dir));
  }
  let failed = false;
  for (const name of SINGLETONS) {
    const locations = byName.get(name) ?? [];
    if (locations.length === 0) {
      console.log(`WARN: ${name} not found in the installed tree`);
    } else if (locations.length > 1) {
      failed = true;
      console.log(`DUPLICATE: ${name} installed at ${locations.length} locations:`);
      for (const loc of locations) console.log(`  - ${loc}`);
    } else {
      console.log(`OK: ${name} single copy at ${locations[0]}`);
    }
  }
  if (failed) {
    console.log(
      '\nDuplicate singleton dependencies break the frontend tests. ' +
        'The installed tree diverged from package-lock.json (likely a stale ' +
        'node_modules cache). Fix: clear the cache so the job runs a fresh ' +
        '`npm ci`, then re-run.',
    );
    process.exit(1);
  }
}

main();
