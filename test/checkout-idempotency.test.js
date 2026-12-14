const test = require("node:test");
const assert = require("node:assert/strict");
const { getIdempotencyKey, webOrderId } = require("../lib/api/_checkout-idempotency");

const key = "f7d9a2e1-2b3c-4d5e-8f90-a123456789ab";

test("reads a valid idempotency key from Node request headers", () => {
  assert.equal(getIdempotencyKey({ headers: { "idempotency-key": key } }), key);
});

test("accepts mixed-case header names and UUIDs", () => {
  assert.equal(getIdempotencyKey({ headers: { "Idempotency-Key": key.toUpperCase() } }), key);
});

test("rejects missing or malformed idempotency keys", () => {
  assert.equal(getIdempotencyKey({ headers: {} }), "");
  assert.equal(getIdempotencyKey({ headers: { "idempotency-key": "not-a-uuid" } }), "");
});

test("creates a deterministic website order reference", () => {
  assert.equal(webOrderId(key), "BRZ-WEB-F7D9A2E12B3C4D5E8F90A123");
  assert.equal(webOrderId(key), webOrderId(key));
  assert.throws(() => webOrderId("bad"), /idempotency key/);
});
