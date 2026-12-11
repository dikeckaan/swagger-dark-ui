/* Run with: node --test tests/ */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/export.js'), 'utf8'), ctx);
ctx.SduiExport = ctx.window.SduiExport;
vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/jmeter.js'), 'utf8'), ctx);
const J = ctx.window.SduiJMeter;

const doc = {
  info: { title: 'Items API' },
  servers: [{ url: 'http://localhost:8080/api' }],
  paths: {
    '/items/{id}': { get: { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }] } },
    '/reports': { get: {} }
  }
};

function config(overrides) {
  const ops = J.read.operations(doc);
  const requests = ops.map(o => Object.assign(J.read.request(doc, o), { on: true }));
  return Object.assign({
    mode: 'quota',
    target: J.read.parseBase('http://localhost:8080/api'),
    mix: 'sequence',
    requests,
    think: { delay: 0, range: 0 },
    spike: { burst: 20, bursts: 2, gap: 5 },
    quota: { rpm: 600, minutes: 1, users: 4, rampup: 2 },
    ramp: { startRpm: 60, stepRpm: 60, steps: 3, stepSeconds: 30, users: 5 },
    auth: {
      kind: 'none', header: 'Authorization', prefix: 'Bearer ', value: '', refresh: 'once', ttlMinutes: 30,
      csv: { file: 'keys.csv', variable: 'apiKey' },
      login: { url: '/oauth/token', method: 'POST', contentType: 'application/json', body: '{}', jsonPath: '$.access_token' }
    },
    checks: { allow429: true, allow3xx: false, extraCodes: '', maxMs: 0, connectMs: 10000, timeoutMs: 30000 },
    cookies: false,
    limit: ''
  }, overrides);
}

function wellFormed(xml) {
  try {
    execFileSync('xmllint', ['--noout', '-'], { input: xml, stdio: ['pipe', 'ignore', 'pipe'] });
  } catch (e) {
    if (e.code === 'ENOENT') return; // xmllint not installed — skip the check
    assert.fail('plan is not well-formed XML: ' + e.stderr);
  }
}

function samplerFor(xml, domain) {
  const at = xml.indexOf('<stringProp name="HTTPSampler.domain">' + domain + '</stringProp>');
  assert.notEqual(at, -1, 'no sampler for ' + domain);
  return xml.slice(at, xml.indexOf('</HTTPSamplerProxy>', at));
}

test('every mode produces well-formed XML', () => {
  for (const mode of ['spike', 'quota', 'ramp']) {
    for (const refresh of ['once', 'expiry', 'iteration']) {
      const cfg = config({ mode });
      cfg.auth.kind = 'login';
      cfg.auth.refresh = refresh;
      wellFormed(J.build(doc, cfg).xml);
    }
  }
});

test('a request to another host names its own port and keeps its query', () => {
  const cfg = config();
  cfg.requests.push(Object.assign(J.read.custom('https://other.example.com/v2/things?page=2'), { on: true }));
  const s = samplerFor(J.build(doc, cfg).xml, 'other.example.com');
  assert.match(s, /HTTPSampler\.port">443</);
  assert.match(s, /HTTPSampler\.protocol">https</);
  assert.match(s, /HTTPSampler\.path">\/v2\/things\?page=2</);
});

test('a token endpoint on another host does not inherit the target port', () => {
  const cfg = config();
  cfg.auth.kind = 'login';
  cfg.auth.login.url = 'https://login.example.com/oauth2/token';
  const s = samplerFor(J.build(doc, cfg).xml, 'login.example.com');
  assert.match(s, /HTTPSampler\.port">443</);
  assert.match(s, /HTTPSampler\.path">\/oauth2\/token</);
});

test('thread and loop counts are whole numbers', () => {
  const xml = J.build(doc, config({ quota: { rpm: 100, minutes: 1, users: 2.5, rampup: 1.4 } })).xml;
  assert.match(xml, /num_threads">\$\{__P\(users,3\)\}</);
  assert.match(xml, /ramp_time">1</);
  const spike = J.build(doc, config({ mode: 'spike', spike: { burst: 7.6, bursts: 1.2, gap: 0 } })).xml;
  assert.match(spike, /num_threads">8</);
  assert.match(spike, /groupSize">8</);
  assert.doesNotMatch(spike, /\d\.\d+<\/(stringProp|intProp)>/);
});

test('spike mode syncs once per iteration and ignores leftover think time', () => {
  const cfg = config({ mode: 'spike', mix: 'weighted', think: { delay: 500, range: 100 } });
  const plan = J.build(doc, cfg);
  assert.equal((plan.xml.match(/<SyncTimer /g) || []).length, 1);
  assert.doesNotMatch(plan.xml, /UniformRandomTimer/);
  assert.doesNotMatch(plan.summary, /waits/);
  // The timer is the child of the sync point, not a sibling of the samplers.
  const gate = plan.xml.indexOf('Release all 20 threads together');
  assert.ok(gate !== -1 && gate < plan.xml.indexOf('<SyncTimer '));
});

test('a pasted token is kept out of the __P() call', () => {
  // Inside __P() a comma splits the arguments and ")" has no working escape
  // (JMeter 5.6.3 keeps "\\)" literally), so the value is a plan variable.
  const cfg = config();
  cfg.auth.kind = 'static';
  cfg.auth.value = 'abc,def)g';
  const xml = J.build(doc, cfg).xml;
  assert.match(xml, /\$\{__P\(token,\$\{sduiPastedToken\}\)\}/);
  assert.match(xml, /<stringProp name="Argument.value">abc,def\)g<\/stringProp>/);
});

test('the token request does not carry the Authorization header', () => {
  const cfg = config();
  cfg.auth.kind = 'login';
  const xml = J.build(doc, cfg).xml;
  const tokenCall = xml.slice(xml.indexOf('testname="TOKEN '), xml.indexOf('Read the token out'));
  assert.doesNotMatch(tokenCall, /sduiToken,NO_TOKEN/);
  assert.match(xml, /Header.value">Bearer \$\{__P\(sduiToken,NO_TOKEN\)\}/);
});

test('the token is not written to jmeter.log', () => {
  const cfg = config();
  cfg.auth.kind = 'login';
  assert.doesNotMatch(J.build(doc, cfg).xml, /token acquired: &quot; \+ vars/);
});

test('path parameters are filled in under the base path', () => {
  const xml = J.build(doc, config()).xml;
  assert.match(xml, /HTTPSampler\.path">\/api\/items\/1</);
});
