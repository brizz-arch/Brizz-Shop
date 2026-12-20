const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeMessage,
  normalizeSubject,
  normalizeCategory,
  normalizeReference,
  canTransition
} = require("../lib/support-domain");

test("support messages are trimmed and bounded", () => {
  assert.equal(normalizeMessage("  hello\r\nthere  "), "hello\nthere");
  assert.throws(() => normalizeMessage("   "), /1–3000/);
  assert.throws(() => normalizeMessage("x".repeat(3001)), /1–3000/);
});

test("support subjects and categories are validated", () => {
  assert.equal(normalizeSubject("  Order   help "), "Order help");
  assert.equal(normalizeCategory("PAYMENT"), "payment");
  assert.throws(() => normalizeSubject("no"), /3–120/);
  assert.throws(() => normalizeCategory("unknown"), /valid support category/);
});

test("support references cannot be guessed from arbitrary input", () => {
  assert.equal(normalizeReference("brz-abcdef1234567890abcdef1234"), "BRZ-ABCDEF1234567890ABCDEF1234");
  assert.throws(() => normalizeReference("BRZ-123"), /valid BRIZZ support reference/);
});

test("support status changes follow the permitted lifecycle", () => {
  assert.equal(canTransition("open", "waiting_admin"), true);
  assert.equal(canTransition("waiting_customer", "resolved"), true);
  assert.equal(canTransition("resolved", "waiting_admin"), true);
  assert.equal(canTransition("closed", "waiting_admin"), false);
  assert.equal(canTransition("waiting_admin", "open"), false);
});
