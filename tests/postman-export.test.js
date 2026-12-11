/* Run with: node --test tests/postman-export.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/export.js'), 'utf8'), { window });
const api = window.SduiExport;
const doc = {
  info: { title: 'Accounts API' },
  servers: [{ url: 'https://example.com/api' }],
  security: [{ BearerAuth: [] }],
  components: { securitySchemes: { BearerAuth: { type: 'http', scheme: 'bearer' } } },
  paths: {
    '/auth/login': { post: { summary: 'Login', responses: {
      '200': { content: { 'application/json': { example: { data: { accessToken: 'sample' } } } } }
    } } },
    '/users/{id}': { get: { summary: 'User' } }
  }
};

const capture = {
  captureToken: true, captureRequest: 'POST /auth/login',
  responsePath: 'data.accessToken', variableName: 'bearerToken'
};

test('collection scope stores variables and test script in collection', () => {
  const collection = api.toPostman(doc, { ...capture, environmentSource: 'collection' });
  assert.equal(collection.variable.find(v => v.key === 'baseUrl').value, 'https://example.com/api');
  assert.ok(collection.variable.some(v => v.key === 'bearerToken'));
  const script = collection.item[0].event[0].script.exec.join('\n');
  assert.match(script, /pm\.collectionVariables\.set\("bearerToken"/);
  assert.match(script, /body\["data"\]\["accessToken"\]/);
});

test('external scope supplies separate environment and uses pm.environment', () => {
  const collection = api.toPostman(doc, { ...capture, environmentSource: 'external' });
  assert.deepEqual(Array.from(collection.variable), []);
  const script = collection.item[0].event[0].script.exec.join('\n');
  assert.match(script, /pm\.environment\.set\("bearerToken"/);
  const environment = api.toPostmanEnvironment(doc, capture);
  assert.equal(environment.values[0].key, 'baseUrl');
  assert.ok(environment.values.some(v => v.key === 'bearerToken' && v.type === 'secret'));
});

test('capture disabled does not add response scripts', () => {
  const collection = api.toPostman(doc, { environmentSource: 'collection' });
  assert.equal(collection.item[0].event, undefined);
});

test('invalid paths and absent operations are rejected', () => {
  assert.throws(() => api.parseResponsePath('data;alert(1)'));
  assert.throws(() => api.toPostman(doc, { ...capture, captureRequest: 'POST /missing' }));
});

test('no-environment export has direct URLs and no variables', () => {
  const collection = api.toPostman(doc, { environmentSource: 'none' });
  assert.equal(collection.variable.length, 0);
  assert.equal(collection.item[0].request.url, 'https://example.com/api/auth/login');
  assert.equal(collection.item[1].request.url, 'https://example.com/api/users/:id');
  assert.equal(collection.auth.bearer[0].value, '');
  assert.equal(collection.item[0].event, undefined);
});

test('no-environment mode rejects token capture', () => {
  assert.throws(() => api.toPostman(doc, { ...capture, environmentSource: 'none' }),
    /requires collection variables or an external environment/);
});

test('token capture finds operations whose path has a colon or trailing slash', () => {
  const d = { ...doc, paths: { '/v1/users:batchGet': { post: { summary: 'Batch' } }, '/login/': { post: {} } } };
  for (const id of ['POST /v1/users:batchGet', 'POST /login/']) {
    const c = api.toPostman(d, { ...capture, captureRequest: id, environmentSource: 'collection' });
    assert.ok(JSON.stringify(c).includes('pm.collectionVariables.set'), id);
  }
});

test('operation-level security overrides the collection auth', () => {
  const d = { ...doc, paths: { '/public': { get: { security: [] } }, '/private': { get: {} } } };
  const c = api.toPostman(d, { environmentSource: 'collection' });
  const byName = Object.fromEntries(c.item.map(i => [i.request.url.raw, i.request]));
  assert.equal(byName['{{baseUrl}}/public'].auth.type, 'noauth');
  assert.equal(byName['{{baseUrl}}/private'].auth, undefined);
});

test('response paths keep "$" field names and unescape quoted brackets', () => {
  assert.deepEqual(Array.from(api.parseResponsePath('$token')), ['$token']);
  assert.deepEqual(Array.from(api.parseResponsePath('$.data.token')), ['data', 'token']);
  assert.deepEqual(Array.from(api.parseResponsePath("$['it\\'s']")), ["it's"]);
});

test('object parameter examples and text bodies are exported as written', () => {
  const d = { ...doc, paths: { '/f/{a}.{b}': { post: {
    parameters: [{ name: 'filter', in: 'query', required: true, example: { x: 1 } }],
    requestBody: { content: { 'text/plain': { example: 'hello' } } }
  } } } };
  const r = api.toPostman(d, { environmentSource: 'collection' }).item[0].request;
  assert.equal(r.url.query[0].value, '{"x":1}');
  assert.equal(r.body.raw, 'hello');
  assert.deepEqual(Array.from(r.url.path), ['f', ':a.:b']);
});
