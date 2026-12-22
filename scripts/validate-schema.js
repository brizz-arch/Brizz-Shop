"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const schemaPath = path.join(__dirname, "..", "supabase", "schema.sql");
const schema = fs.readFileSync(schemaPath, "utf8");

// Every PostgreSQL dollar-quote tag must appear in matched pairs.
const dollarTags = schema.match(/\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/g) || [];
const tagCounts = new Map();
for (const tag of dollarTags) {
  tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
}
for (const [tag, count] of tagCounts) {
  assert.equal(count % 2, 0, "Unbalanced PostgreSQL dollar quote: " + tag);
}

// Catch a single-dollar typo that a paired-tag count cannot see.
assert.doesNotMatch(
  schema,
  /\bas\s+\$(?!\$)(?![A-Za-z_][A-Za-z0-9_]*\$)/i,
  "A SQL function appears to use an incomplete dollar-quote delimiter."
);

// Keep fresh installs aligned with the production wallet top-up limit.
assert.match(
  schema,
  /amount_npr bigint not null check\s*\(\s*amount_npr > 0 and\s*\(kind <> 'topup' or amount_npr between 50 and 50000\)\s*\)/i,
  "wallet_transactions must enforce NPR 50–50,000 for top-ups."
);

console.log("Supabase bootstrap schema checks passed.");
