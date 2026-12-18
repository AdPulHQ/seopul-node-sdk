import { rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const distDir = path.join(pkgRoot, 'dist');
const cjsDir = path.join(distDir, 'cjs');
const tscBin = path.join(pkgRoot, 'node_modules', '.bin', 'tsc');

rmSync(distDir, { recursive: true, force: true });

execFileSync(tscBin, ['--project', path.join(pkgRoot, 'tsconfig.json')], {
  cwd: pkgRoot,
  stdio: 'inherit',
});

execFileSync(
  tscBin,
  [
    '--project',
    path.join(pkgRoot, 'tsconfig.json'),
    '--module',
    'CommonJS',
    '--moduleResolution',
    'Node',
    '--declaration',
    'false',
    '--outDir',
    cjsDir,
  ],
  {
    cwd: pkgRoot,
    stdio: 'inherit',
  },
);

writeFileSync(path.join(cjsDir, 'package.json'), JSON.stringify({ type: 'commonjs' }, null, 2) + '\n');
writeFileSync(
  path.join(distDir, 'index.cjs'),
  "'use strict';\nmodule.exports = require('./cjs/index.js');\n",
);

console.log('Built dist/index.js (ESM), dist/index.cjs (CJS), and dist/index.d.ts.');
