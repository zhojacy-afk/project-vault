'use strict';
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ui = path.join(root, 'ui');
const html = fs.readFileSync(path.join(ui, 'index.html'), 'utf8');
let count = 0;
for (const dir of [root, ui, __dirname, path.join(root, 'tests')]) {
  for (const name of fs.readdirSync(dir)) {
    if (!/\.(?:cjs|js)$/.test(name)) continue;
    const file = path.join(dir, name);
    const script = fs.readFileSync(file, 'utf8');
    new vm.Script(script, { filename: file });
    for (const [, ref] of script.matchAll(/require\(['"](\.[^'"]+)['"]\)/g)) {
      assert(fs.existsSync(path.resolve(dir, ref)), 'Unresolved import: ' + ref);
    }
    count++;
  }
}
for (const [, ref] of html.matchAll(/\b(?:src|href)="([^"#:/]+)"/g)) {
  assert(fs.existsSync(path.join(ui, ref)), 'Missing resource: ' + ref);
}
for (const profile of Object.values(require('../config.example.json'))) {
  assert.equal(profile.key, '');
  assert.equal(profile.base, '');
}
console.log('Checked ' + count + ' scripts, local imports, UI resources and sample configuration.');
