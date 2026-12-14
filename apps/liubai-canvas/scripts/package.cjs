'use strict';
// Package a clean source selection only. Runtime state and developer files stay out.
const fs = require('node:fs/promises');
const path = require('node:path');
const { packager } = require('@electron/packager');
const root = path.resolve(__dirname, '..');
const manifest = require('../package.json');
const modules = [
  'canvas-store', 'claude-agent', 'credential-store', 'desktop-main', 'desktop-preload',
  'image-store', 'job-broker', 'job-store', 'renderer-recovery', 'server', 'system-proxy',
  'upstream-request',
].map(name => name + '.cjs');
const files = [
  'LICENSE', ...modules, 'ui/app.js', 'ui/claude-agent-ui.css', 'ui/claude-agent-ui.js',
  'ui/claude-api.js', 'ui/index.html', 'ui/reference-model.js', 'ui/style.css',
  'ui/task-protocol.js', 'ui/task-status.js',
];
async function build() {
  const out = path.join(root, 'release');
  await fs.mkdir(out, { recursive: true });
  const dir = await fs.mkdtemp(path.join(out, 'stage-'));
  try {
    await fs.mkdir(path.join(dir, 'ui'));
    for (const file of files) await fs.copyFile(path.join(root, file), path.join(dir, file));
    const { scripts, devDependencies, ...runtime } = manifest;
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify(runtime, null, 2));
    const arch = process.argv[2] || process.arch;
    if (!['x64', 'arm64'].includes(arch)) throw Error('Specify x64 or arm64');
    const paths = await packager({
      dir, out, arch, platform: process.platform, name: 'LiubaiCanvas',
      appBundleId: 'local.liubai.canvas.source', electronVersion: devDependencies.electron,
      prune: false, asar: true, overwrite: false,
    });
    console.log(paths.join('\n'));
  } finally {
    // Only remove the staging directory created by this invocation.
    if (path.dirname(dir) === out && path.basename(dir).startsWith('stage-')) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
}
build().catch(error => { console.error(error.message); process.exitCode = 1; });
