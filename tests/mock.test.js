/* Run with: node --test tests/ */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ctx = { window: { fetch: () => Promise.reject(new Error('network')) }, Response, URL, crypto, setTimeout };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/mock.js'), 'utf8'), ctx);
const M = ctx.window.SduiMock;
const json = example => ({ content: { 'application/json': { example } } });

M.setSpec({ paths: {
  '/users/{id}': { get: { responses: { 200: json({ who: 'byid' }) } } },
  '/users/me': { get: { responses: { 200: json({ who: 'me' }) } } },
  '/auth/login': { post: { responses: { 200: json({ accessToken: 'abc' }) } } },
  '/range': { get: { responses: { '2XX': json({ ok: true }) } } },
  '/u/{uid}/posts': { post: { responses: { 201: {} } }, get: { responses: { 200: {} } } },
  '/u/{uid}/posts/{pid}': { get: { responses: { 200: {} } } }
} });

function call(p, init = {}) {
  init.headers = Object.assign({ 'X-Mock-Delay': '0' }, init.headers);
  return ctx.window.fetch(M.ORIGIN + p, init).then(async r => ({ status: r.status, body: await r.text() }));
}

test('a concrete path wins over a templated one', async () => {
  assert.match((await call('/users/me')).body, /"me"/);
});

test('a POST without an item route answers with its documented example', async () => {
  const r = await call('/auth/login', { method: 'POST', body: '{"user":"u"}' });
  assert.match(r.body, /accessToken/);
});

test('a range status code answers instead of hanging', async () => {
  assert.equal((await call('/range')).status, 200);
});

test('nested collections keep their items apart', async () => {
  assert.equal((await call('/u/1/posts', { method: 'POST', body: '{"t":"a"}' })).status, 201);
  assert.doesNotMatch((await call('/u/2/posts')).body, /"t": "a"/);
  assert.match((await call('/u/1/posts')).body, /"t": "a"/);
});

test('examples follow the direction of the message', () => {
  const s = { properties: { id: { type: 'integer', readOnly: true }, pw: { type: 'string', writeOnly: true } } };
  assert.deepEqual(Object.keys(M.exampleFromSchema(s)), ['id']);
  assert.deepEqual(Object.keys(M.exampleFromSchema(s, null, 'request')), ['pw']);
  const all = M.exampleFromSchema({ allOf: [{ properties: { a: { type: 'string' } } }], properties: { b: { type: 'integer' } } });
  assert.deepEqual(Object.keys(all).sort(), ['a', 'b']);
});
