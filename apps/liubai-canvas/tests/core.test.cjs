'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const refs = require('../ui/reference-model.js');
const protocol = require('../ui/task-protocol.js');
const claude = require('../ui/claude-api.js');
const { createSystemProxyResolver } = require('../system-proxy.cjs');
test('reference numbers stay stable and missing mentions are reported', () => {
  const inputs = [{ imageId: 'a', number: 4 }, { imageId: 'b', number: 8 }];
  assert.deepEqual(refs.missingMentions('@图4 @图5 @图8', inputs), [5]);
  assert.match(refs.composePrompt('@图8', inputs), /@图8 对应本次上传的第 2 张/);
  assert.throws(() => refs.composePrompt('@图9', inputs));
});
test('limit and duplicate checks', () => {
  const rows = Array.from({length: 10}, (_, i) => ({ imageId: 'i' + i, number: i + 1 }));
  assert.doesNotThrow(() => refs.normalize({ references: rows }));
  assert.throws(() => refs.normalize({ references: [...rows, { imageId: 'other', number: 11 }] }));
  assert.throws(() => refs.normalize({ references: [rows[0], rows[0]] }));
});
test('jobs distinguish pending, error, image and indeterminate states', () => {
  assert.equal(protocol.inspect({task_id: 'a'}).kind, 'task');
  assert.equal(protocol.inspect({status: 'failed'}).kind, 'failed');
  assert.equal(protocol.inspect({data: [{b64_json: 'AA=='}]}).kind, 'images');
  assert.equal(protocol.inspect({}).kind, 'unknown');
});
test('poll URL stays under the configured service', () => {
  const base = 'https://api.example.com/v1';
  assert.equal(protocol.pollURL(base, '/tasks/{id}', 'a/b'), base + '/tasks/a%2Fb');
  assert.throws(() => protocol.pollURL(base, '//other.example.com/{id}', 'a'));
});
test('agent supports native and compatible request shapes without sending', () => {
  const cfg = {base:'https://api.example.com/v1', model:'test-model', key:'mock'};
  const input = {messages:[{role:'user', text:'hello'}]};
  assert.equal(claude.buildRequest(cfg, input).target, cfg.base + '/messages');
  assert.equal(claude.buildRequest({...cfg, protocol:'openai'}, input).target, cfg.base + '/chat/completions');
  assert.throws(() => claude.validateConfig({...cfg, key:''}));
});
test('resolver respects the current system settings', async () => {
  const resolve = createSystemProxyResolver({
    getSession: () => ({resolveProxy: async () => 'PROXY proxy.example.com:8080'}),
  });
  assert.equal(await resolve('https://api.example.com/v1'), 'http://proxy.example.com:8080');
});
