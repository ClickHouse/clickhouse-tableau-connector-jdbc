// Unit tests for the connector's authentication handling. Evaluates the REAL shipped
// connectionProperties.js (no copy), so it tracks the connector.
// Run: node tests/auth/connection_properties.test.js   (Node 14+, no dependencies)
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', '..', 'clickhouse_jdbc');
const buildProps = eval('(' + fs.readFileSync(path.join(dir, 'connectionProperties.js'), 'utf8') + ')');

const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0YWJsZWF1In0.c2lnbmF0dXJl';
const base = { server: 'ch.example.com', port: '8443', sslmode: 'require',
               'v-custom-connection-params': 'socket_timeout=300000' };
// Set by the connector on every connection, whatever the authentication mode.
const DEFAULTS = {
  ignore_unknown_config_key: 'true',
  jdbc_type_mappings: 'UInt64=java.lang.String,Int128=java.lang.String,UInt128=java.lang.String,' +
    'Int256=java.lang.String,UInt256=java.lang.String',
};

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok   - ' + name); }
  catch (e) { failed++; console.log('FAIL - ' + name + '\n       ' + e.message); }
}

test('username/password mode, and workbooks saved before this change, send user and password', () => {
  for (const auth of ['auth-user-pass', undefined]) {
    const p = buildProps({ ...base, authentication: auth, username: 'alice', password: 's3cret' });
    assert.deepStrictEqual(p, { ...DEFAULTS, socket_timeout: '300000', user: 'alice', password: 's3cret', ssl: 'true' });
  }
});

test('SSO mode sends the access token from the IdP, never the password', () => {
  const p = buildProps({ ...base, authentication: 'oauth', ACCESSTOKEN: JWT, username: 'alice', password: 'not-a-token' });
  assert.deepStrictEqual(p, { ...DEFAULTS, socket_timeout: '300000', bearer_token: JWT, ssl: 'true' });
});

// The driver rejects a connection that carries two auth methods.
test('SSO mode sends only bearer_token, dropping credentials from Custom Connection Parameters', () => {
  const p = buildProps({ ...base, authentication: 'oauth', ACCESSTOKEN: JWT,
                         'v-custom-connection-params': 'socket_timeout=1000,user=bob,password=x,access_token=t,' +
                           'ssl_authentication=true,http_header_Authorization=Basic%20x,bearer_token=old' });
  assert.deepStrictEqual(p, { ...DEFAULTS, socket_timeout: '1000', bearer_token: JWT, ssl: 'true' });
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
