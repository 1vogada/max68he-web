#!/usr/bin/env node
// npm run sync-schema: copies the keyboard schema from the firmware checkout (its canonical home,
// x68max-firmware/firmware/schema/*.json) into src/schema/. MAX68HE_FIRMWARE_DIR names another checkout.
// tests/schema.test.js fails while the two differ (when the firmware checkout is there). Written with LF line
// endings whatever the checkout has (core.autocrlf=true gives CRLF working copies).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FW = process.env.MAX68HE_FIRMWARE_DIR ?? path.join(ROOT, '..', 'x68max-firmware');
const from = path.join(FW, 'firmware', 'schema');
const to = path.join(ROOT, 'src', 'schema');

if (!fs.existsSync(from)) { console.error(`no schema at ${from}`); process.exit(1); }
const files = fs.readdirSync(from).filter((f) => f.endsWith('.json'));
for (const f of files) fs.writeFileSync(path.join(to, f), fs.readFileSync(path.join(from, f), 'utf8').replace(/\r\n/g, '\n'));
console.log(`copied ${files.length} schema files from ${path.relative(ROOT, from)} to src/schema/`);
