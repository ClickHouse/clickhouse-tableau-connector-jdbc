// Unit tests for the connector's authentication handling. Evaluates the REAL shipped
// connectionProperties.js (no copy), so it tracks the connector.
// Run: node tests/auth/connection_properties.test.js   (Node 14+, no dependencies)
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', '..', 'clickhouse_jdbc');
const buildProps = eval('(' + fs.readFileSync(path.join(dir, 'connectionProperties.js'), 'utf8') + ')');

const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0YWJsZWF1In0.c2lnbmF0dXJl';
const base = { server: 'ch.example.com', port: '8443', sslmode: 'require', 'v-set-session-id': 'false' };
const AUTH_KEYS = ['user', 'password', 'bearer_token', 'access_token', 'ssl_authentication'];
// Only the authentication-related properties; the rest (type mappings, user agent, ...) is not auth.
function authProps(p) {
  const out = {};
  for (const k of AUTH_KEYS) if (k in p) out[k] = p[k];
  return out;
}

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok   - ' + name); }
  catch (e) { failed++; console.log('FAIL - ' + name + '\n       ' + e.message); }
}

test('username/password mode, and workbooks saved before this change, send user and password', () => {
  for (const auth of ['auth-user-pass', undefined]) {
    const p = buildProps({ ...base, authentication: auth, username: 'alice', password: 's3cret' });
    assert.deepStrictEqual(authProps(p), { user: 'alice', password: 's3cret' });
    assert.strictEqual(p.ssl, 'true');
  }
});

test('SSO mode sends the access token from the IdP, never the password', () => {
  const p = buildProps({ ...base, authentication: 'oauth', ACCESSTOKEN: JWT, username: 'alice', password: 'not-a-token' });
  assert.deepStrictEqual(authProps(p), { bearer_token: JWT });
  assert.strictEqual(p.ssl, 'true');
});

// The driver rejects a connection that carries two auth methods; the other properties must not
// change with the auth mode.
test('SSO mode keeps the non-auth connection properties of username/password mode', () => {
  const pw = buildProps({ ...base, authentication: 'auth-user-pass', username: 'alice', password: 's3cret' });
  const sso = buildProps({ ...base, authentication: 'oauth', ACCESSTOKEN: JWT });
  for (const k of AUTH_KEYS) { delete pw[k]; delete sso[k]; }
  assert.deepStrictEqual(sso, pw);
  assert.strictEqual(sso.ignore_unknown_config_key, 'true');
});

test('SSO mode strips a "Bearer " prefix and whitespace from the access token', () => {
  const p = buildProps({ ...base, authentication: 'oauth', ACCESSTOKEN: '  Bearer ' + JWT.slice(0, 20) + '\n' + JWT.slice(20) + ' \n' });
  assert.strictEqual(p.bearer_token, JWT);
});

// The JS branches on these option values; a typo in either file would silently fall back to
// username/password.
test('connection dialog offers exactly the auth modes the connector JS handles', () => {
  const xml = fs.readFileSync(path.join(dir, 'connection-fields.xml'), 'utf8');
  const field = xml.match(/<field name='authentication'[\s\S]*?<\/field>/)[0];
  const values = [...field.matchAll(/<option value='([^']+)'/g)].map(m => m[1]);
  assert.deepStrictEqual(values, ['auth-user-pass', 'oauth']);
  assert.ok(/default-value='auth-user-pass'/.test(field), 'default is not auth-user-pass');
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
