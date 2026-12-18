// Tests for the connector's Tableau JS scripts. Run with: node tests/connection.test.js
var fs = require('fs');
var path = require('path');
var assert = require('assert');

function loadScript(name) {
    var src = fs.readFileSync(path.join(__dirname, '..', 'clickhouse_jdbc', name), 'utf8');
    // each script is a single parenthesized function expression
    return eval(src);
}

var dsbuilder = loadScript('connectionBuilder.js');
var propertiesbuilder = loadScript('connectionProperties.js');

function buildUrl(attr) {
    return dsbuilder(attr)[0];
}

function urlParams(url) {
    var query = url.split('/?')[1];
    var params = {};
    if (!query || query.length === 0) {
        return params;
    }
    var parts = query.split('&');
    for (var i = 0; i < parts.length; i++) {
        var eq = parts[i].indexOf('=');
        params[parts[i].substring(0, eq)] = decodeURIComponent(parts[i].substring(eq + 1));
    }
    return params;
}

// The type mappings the connector asks the driver for on every connection.
var DEFAULT_TYPE_MAPPINGS = 'UInt64=java.lang.String,Int128=java.lang.String,UInt128=java.lang.String,'
    + 'Int256=java.lang.String,UInt256=java.lang.String';

function typeMappings(props) {
    var map = {};
    var items = props['jdbc_type_mappings'].split(',');
    for (var i = 0; i < items.length; i++) {
        var eq = items[i].indexOf('=');
        map[items[i].substring(0, eq)] = items[i].substring(eq + 1);
    }
    return map;
}

var failures = 0;
function test(name, fn) {
    try {
        fn();
        console.log('ok   ' + name);
    } catch (e) {
        failures++;
        console.error('FAIL ' + name + '\n     ' + e.message);
    }
}

// --- connectionBuilder.js ---

test('default URL has host:port, join_use_nulls and a generated session_id', function () {
    var url = buildUrl({ server: 'localhost', port: '8123', 'v-set-session-id': 'true' });
    assert.strictEqual(url.indexOf('jdbc:clickhouse://localhost:8123/?'), 0);
    var params = urlParams(url);
    assert.strictEqual(params['clickhouse_setting_join_use_nulls'], '1');
    assert.ok(/^tableau-jdbc-connector-\d+-\d+$/.test(params['clickhouse_setting_session_id']));
});

test('session checkbox off produces no session_id', function () {
    var url = buildUrl({ server: 'localhost', port: '8123', 'v-set-session-id': 'false' });
    assert.strictEqual(url.indexOf('session_id'), -1);
});

test('empty port leaves no colon in the URL', function () {
    var url = buildUrl({ server: 'myhost', port: '', 'v-set-session-id': 'false' });
    assert.strictEqual(url.indexOf('jdbc:clickhouse://myhost/?'), 0);
});

test('server settings field maps keys to clickhouse_setting_ prefix', function () {
    var url = buildUrl({
        server: 'h', port: '8123', 'v-set-session-id': 'false',
        'v-custom-http-params': 'max_result_rows=1000,readonly=2'
    });
    var params = urlParams(url);
    assert.strictEqual(params['clickhouse_setting_max_result_rows'], '1000');
    assert.strictEqual(params['clickhouse_setting_readonly'], '2');
});

test('explicit session_id in URL params overrides the checkbox', function () {
    var url = buildUrl({
        server: 'h', port: '8123', 'v-set-session-id': 'true',
        'v-custom-url-params': 'clickhouse_setting_session_id=my-fixed-session'
    });
    var params = urlParams(url);
    assert.strictEqual(params['clickhouse_setting_session_id'], 'my-fixed-session');
    // no duplicate session_id parameter in the URL
    assert.strictEqual(url.split('clickhouse_setting_session_id=').length, 2);
});

test('values containing = are not truncated and are URL-encoded', function () {
    var url = buildUrl({
        server: 'h', port: '8123', 'v-set-session-id': 'false',
        'v-custom-url-params': 'custom_settings=a=1'
    });
    assert.ok(url.indexOf('custom_settings=a%3D1') >= 0);
});

test('malformed pairs (empty key, empty value, bare items) are skipped', function () {
    var url = buildUrl({
        server: 'h', port: '8123', 'v-set-session-id': 'false',
        'v-custom-http-params': 'a=,=b,,junk',
        'v-custom-url-params': ' = , c '
    });
    var params = urlParams(url);
    var keys = [];
    for (var k in params) {
        keys.push(k);
    }
    assert.deepStrictEqual(keys, ['clickhouse_setting_join_use_nulls']);
});

test('keys and values are trimmed', function () {
    var url = buildUrl({
        server: 'h', port: '8123', 'v-set-session-id': 'false',
        'v-custom-http-params': ' max_result_rows = 1000 '
    });
    assert.strictEqual(urlParams(url)['clickhouse_setting_max_result_rows'], '1000');
});

// --- connectionProperties.js ---

test('defaults: ignore_unknown_config_key=true, user fallback, empty password', function () {
    var props = propertiesbuilder({});
    assert.strictEqual(props['ignore_unknown_config_key'], 'true');
    assert.strictEqual(props['user'], 'default');
    assert.strictEqual(props['password'], '');
});

test('username and password pass through', function () {
    var props = propertiesbuilder({ username: 'bob', password: 'secret' });
    assert.strictEqual(props['user'], 'bob');
    assert.strictEqual(props['password'], 'secret');
});

test('username without a password sends an empty password, not undefined', function () {
    var props = propertiesbuilder({ authentication: 'auth-user-pass', username: 'default' });
    assert.strictEqual(props['user'], 'default');
    assert.strictEqual(props['password'], '');
});

test('SSO mode keeps the connector defaults and the UI database, without user/password', function () {
    var props = propertiesbuilder({ authentication: 'oauth', ACCESSTOKEN: 'a.b.c', schema: 'my_db' });
    assert.deepStrictEqual(props, {
        ignore_unknown_config_key: 'true',
        database: 'my_db',
        jdbc_type_mappings: DEFAULT_TYPE_MAPPINGS,
        bearer_token: 'a.b.c'
    });
});

test('sslmode=require sets only ssl=true, never sslmode', function () {
    var props = propertiesbuilder({ sslmode: 'require' });
    assert.strictEqual(props['ssl'], 'true');
    assert.strictEqual(props['sslmode'], undefined);
});

test('sslmode empty sets no ssl property', function () {
    var props = propertiesbuilder({ sslmode: '' });
    assert.strictEqual(props['ssl'], undefined);
});

test('custom connection params are applied and may override defaults', function () {
    var props = propertiesbuilder({
        'v-custom-connection-params': 'socket_timeout=300000,ignore_unknown_config_key=false'
    });
    assert.strictEqual(props['socket_timeout'], '300000');
    assert.strictEqual(props['ignore_unknown_config_key'], 'false');
});

test('schema picked in the UI becomes the connection database', function () {
    var props = propertiesbuilder({ schema: 'hily_analytics' });
    assert.strictEqual(props['database'], 'hily_analytics');
});

test('empty or missing schema sets no database property', function () {
    assert.strictEqual(propertiesbuilder({ schema: '' })['database'], undefined);
    assert.strictEqual(propertiesbuilder({})['database'], undefined);
});

test('explicit database= in custom params overrides the UI schema', function () {
    var props = propertiesbuilder({
        schema: 'hily_analytics',
        'v-custom-connection-params': 'database=other_db'
    });
    assert.strictEqual(props['database'], 'other_db');
});

// --- type mappings ---

test('large integers are mapped to strings by default', function () {
    assert.strictEqual(propertiesbuilder({})['jdbc_type_mappings'], DEFAULT_TYPE_MAPPINGS);
    assert.strictEqual(propertiesbuilder({ 'v-custom-type-mappings': '' })['jdbc_type_mappings'], DEFAULT_TYPE_MAPPINGS);
});

test('type mappings field overrides a default and adds other types', function () {
    var props = propertiesbuilder({
        'v-custom-type-mappings': 'UInt64=java.math.BigInteger, UInt256 = java.lang.Double ,Int64=java.lang.String'
    });
    assert.deepStrictEqual(typeMappings(props), {
        UInt64: 'java.math.BigInteger',
        Int128: 'java.lang.String',
        UInt128: 'java.lang.String',
        Int256: 'java.lang.String',
        UInt256: 'java.lang.Double',
        Int64: 'java.lang.String'
    });
});

test('malformed type mappings are skipped and the defaults stay', function () {
    var props = propertiesbuilder({ 'v-custom-type-mappings': 'UInt64=,=java.lang.Long,,junk' });
    assert.strictEqual(props['jdbc_type_mappings'], DEFAULT_TYPE_MAPPINGS);
});

test('explicit jdbc_type_mappings in driver properties replaces the whole list', function () {
    var props = propertiesbuilder({
        'v-custom-connection-params': 'jdbc_type_mappings=UInt64=java.lang.Long',
        'v-custom-type-mappings': 'Int64=java.lang.String'
    });
    assert.strictEqual(props['jdbc_type_mappings'], 'UInt64=java.lang.Long');
});

// The driver rejects a connection carrying both names: "Only one of jdbc_type_mappings or
// typeMappings can be specified."
test('typeMappings passed by the user is never doubled with jdbc_type_mappings', function () {
    var viaProps = propertiesbuilder({ 'v-custom-connection-params': 'typeMappings=UInt64=java.lang.Long' });
    assert.strictEqual(viaProps['typeMappings'], 'UInt64=java.lang.Long');
    assert.strictEqual(viaProps['jdbc_type_mappings'], undefined);

    var urlAttr = {
        server: 'h', port: '8123', 'v-set-session-id': 'false',
        'v-custom-url-params': 'typeMappings=UInt64=java.lang.Long'
    };
    assert.strictEqual(propertiesbuilder(urlAttr)['jdbc_type_mappings'], undefined);
    assert.strictEqual(urlParams(buildUrl(urlAttr))['typeMappings'], 'UInt64=java.lang.Long');
});

test('jdbc_type_mappings in URL parameters switches the connector list off', function () {
    var props = propertiesbuilder({ 'v-custom-url-params': 'jdbc_type_mappings=UInt64=java.lang.Long' });
    assert.strictEqual(props['jdbc_type_mappings'], undefined);
});

test('type mappings travel as a driver property, never in the URL', function () {
    var url = buildUrl({
        server: 'h', port: '8123', 'v-set-session-id': 'false',
        'v-custom-type-mappings': 'UInt64=java.math.BigInteger'
    });
    assert.strictEqual(url.toLowerCase().indexOf('mappings'), -1);
});

// Tableau only hands the scripts the attributes listed in the resolver, and only shows the
// fields declared in connection-fields.xml; a name missing from either is silently dropped.
test('every v-* attribute the scripts read is a declared field and a resolver attribute', function () {
    var dir = path.join(__dirname, '..', 'clickhouse_jdbc');
    var js = fs.readFileSync(path.join(dir, 'connectionBuilder.js'), 'utf8')
        + fs.readFileSync(path.join(dir, 'connectionProperties.js'), 'utf8');
    var fields = fs.readFileSync(path.join(dir, 'connection-fields.xml'), 'utf8');
    var resolver = fs.readFileSync(path.join(dir, 'connectionResolver.tdr'), 'utf8');
    var names = js.match(/attr\[['"]v-[a-z-]+['"]\]/g);
    assert.ok(names && names.length >= 5);
    for (var i = 0; i < names.length; i++) {
        var name = names[i].replace(/^attr\[['"]|['"]\]$/g, '');
        assert.ok(fields.indexOf("<field name='" + name + "'") >= 0, name + ' is not in connection-fields.xml');
        assert.ok(resolver.indexOf('<attr>' + name + '</attr>') >= 0, name + ' is not in connectionResolver.tdr');
    }
});

if (failures > 0) {
    console.error('\n' + failures + ' test(s) failed');
    process.exit(1);
}
console.log('\nAll tests passed');
