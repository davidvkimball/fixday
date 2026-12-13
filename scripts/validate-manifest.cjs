// Validate manifest.yml with Forge's own schema and validators, offline.
// (forge lint needs a login; this runs anywhere.)
const path = require('node:path');
const fs = require('node:fs');
const store = path.join(__dirname, '..', 'node_modules', '.pnpm');
const dir = fs.readdirSync(store).find((d) => d.startsWith('@forge+manifest@'));
if (!dir) throw new Error('Run pnpm install first.');
const { validate } = require(path.join(store, dir, 'node_modules', '@forge', 'manifest'));
validate(false, path.join(__dirname, '..', 'manifest.yml')).then((r) => {
  for (const e of r.errors ?? []) console.error(`manifest.yml:${e.line}: ${e.message}`);
  if (!r.success) process.exit(1);
  console.log('manifest.yml is valid');
});
