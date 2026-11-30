// Prints {url, props} JSON produced by the connector's REAL connectionBuilder.js and
// connectionProperties.js for the attributes Tableau would pass. Attributes come from env:
//   CH_HOST, CH_PORT, CH_AUTH (auth-user-pass | auth-pass), CH_USER, CH_PASSWORD (password or JWT)
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', '..', 'clickhouse_jdbc');
function load(name) { return eval('(' + fs.readFileSync(path.join(dir, name), 'utf8') + ')'); }
const env = process.env;
const attr = {
  server: env.CH_HOST || '127.0.0.1', port: env.CH_PORT || '8123',
  authentication: env.CH_AUTH || 'auth-user-pass',
  username: env.CH_USER !== undefined ? env.CH_USER : 'default', password: env.CH_PASSWORD || '',
  sslmode: env.CH_SSLMODE || '', 'v-set-session-id': 'true',
};
const url = load('connectionBuilder.js')(attr)[0];
const props = load('connectionProperties.js')(attr);
process.stdout.write(JSON.stringify({ url, props }));
