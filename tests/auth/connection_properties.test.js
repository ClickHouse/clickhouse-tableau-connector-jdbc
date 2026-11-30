// Unit tests for the connector's authentication handling. Evaluates the REAL shipped
// connectionProperties.js / connectionBuilder.js (no copies), so it tracks the connector.
// Run: node tests/auth/connection_properties.test.js   (Node 14+, no dependencies)
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', '..', 'clickhouse_jdbc');
function load(name) { return eval('(' + fs.readFileSync(path.join(dir, name), 'utf8') + ')'); }
const buildProps = load('connectionProperties.js');
const buildUrl = load('connectionBuilder.js');

const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0YWJsZWF1In0.c2lnbmF0dXJl';
const base = { server: 'ch.example.com', port: '8443', sslmode: 'require',
               'v-custom-connection-params': 'socket_timeout=300000', 'v-set-session-id': 'true' };

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok   - ' + name); }
  catch (e) { failed++; console.log('FAIL - ' + name + '\n       ' + e.message); }
}

test('username/password mode sends user and password (unchanged behaviour)', () => {
  const p = buildProps({ ...base, authentication: 'auth-user-pass', username: 'alice', password: 's3cret' });
  assert.strictEqual(p.user, 'alice');
  assert.strictEqual(p.password, 's3cret');
  assert.ok(!('bearer_token' in p));
  assert.strictEqual(p.ssl, 'true');
  assert.strictEqual(p.socket_timeout, '300000');
});

test('workbooks saved before this change (no auth selection) still use username/password', () => {
  const p = buildProps({ ...base, username: 'alice', password: '' });
  assert.strictEqual(p.user, 'alice');
  assert.strictEqual(p.password, '');
  assert.ok(!('bearer_token' in p));
});

test('JWT mode sends bearer_token and no user/password', () => {
  const p = buildProps({ ...base, authentication: 'auth-pass', password: JWT });
  assert.strictEqual(p.bearer_token, JWT);
  assert.ok(!('user' in p), 'user must not be set: the driver rejects two auth methods');
  assert.ok(!('password' in p), 'password must not be set: the driver rejects two auth methods');
  assert.strictEqual(p.ssl, 'true');
  assert.strictEqual(p.socket_timeout, '300000');
});

test('JWT mode ignores a username left over from username/password mode', () => {
  const p = buildProps({ ...base, authentication: 'auth-pass', username: 'alice', password: JWT });
  assert.ok(!('user' in p));
  assert.strictEqual(p.bearer_token, JWT);
});

test('JWT mode drops every other credential passed via Custom Connection Parameters', () => {
  const p = buildProps({ ...base, authentication: 'auth-pass', password: JWT,
                         'v-custom-connection-params': 'socket_timeout=1000,user=bob,password=x,access_token=t,' +
                           'ssl_authentication=true,http_header_Authorization=Basic%20x,bearer_token=old' });
  assert.deepStrictEqual(Object.keys(p).sort(), ['bearer_token', 'socket_timeout', 'ssl']);
  assert.strictEqual(p.bearer_token, JWT, 'the token from the dialog wins');
  assert.strictEqual(p.socket_timeout, '1000');
});

test('JWT mode with an empty token sends an empty bearer_token (the server rejects it)', () => {
  const p = buildProps({ ...base, authentication: 'auth-pass' });
  assert.strictEqual(p.bearer_token, '');
  assert.ok(!('user' in p) && !('password' in p));
});

test('no ssl property when SSL is off', () => {
  const p = buildProps({ ...base, sslmode: '', authentication: 'auth-pass', password: JWT });
  assert.ok(!('ssl' in p));
});

test('JWT mode strips a pasted "Bearer " prefix and whitespace/newlines', () => {
  const p = buildProps({ ...base, authentication: 'auth-pass', password: '  Bearer ' + JWT.slice(0, 20) + '\n' + JWT.slice(20) + ' \n' });
  assert.strictEqual(p.bearer_token, JWT);
});

test('OAuth mode sends the access token Tableau got from the IdP as bearer_token', () => {
  const p = buildProps({ ...base, authentication: 'oauth', ACCESSTOKEN: JWT, username: 'alice@example.com',
                         password: 'ignored', 'v-custom-connection-params': 'user=bob,access_token=t' });
  assert.strictEqual(p.bearer_token, JWT);
  assert.deepStrictEqual(Object.keys(p).sort(), ['bearer_token', 'ssl']);
});

test('OAuth mode without an access token sends an empty bearer_token (never the password)', () => {
  const p = buildProps({ ...base, authentication: 'oauth', password: 'not-a-token' });
  assert.strictEqual(p.bearer_token, '');
});

test('the OAuth token never ends up in the JDBC URL', () => {
  const url = buildUrl({ ...base, authentication: 'oauth', ACCESSTOKEN: JWT })[0];
  assert.ok(!url.includes(JWT), url);
});

// connectionBuilder.js never reads the password today; this guards against that changing.
test('the token never ends up in the JDBC URL', () => {
  const url = buildUrl({ ...base, authentication: 'auth-pass', password: JWT })[0];
  assert.ok(!url.includes(JWT), url);
  assert.ok(url.startsWith('jdbc:clickhouse://ch.example.com:8443/?'), url);
});

// The tests above run on modern Node; Tableau's connector JS engine is ES5-era.
test('shipped connector JS has no arrow functions, template literals, let, const or class', () => {
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\/.*$/gm, '');
    const m = src.match(/=>|`|\b(let|const|class)\s/);
    assert.ok(!m, f + ' uses ' + (m && m[0]));
  }
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('all tests passed');
