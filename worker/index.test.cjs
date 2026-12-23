const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const source = fs.readFileSync("worker/index.js", "utf8")
  .replace("export default {", "module.exports = {");
const sandbox = { module: { exports: {} }, crypto: webcrypto, TextEncoder, TextDecoder, Response, URL };
vm.runInNewContext(source, sandbox, { filename: "worker/index.js" });
const worker = sandbox.module.exports.default || sandbox.module.exports;

function envFor(secret = "preview_test_secret_123") {
  const seen = new Set();
  return {
    TELEGRAM_WEBHOOK_SECRET: secret,
    DB: {
      prepare(sql) {
        if (sql.includes("INSERT OR IGNORE INTO telegram_updates")) {
          return {
            bind(id, receivedAt) {
              assert.equal(typeof receivedAt, "string");
              return {
                async run() {
                  const duplicate = seen.has(id);
                  seen.add(id);
                  return { meta: { changes: duplicate ? 0 : 1 } };
                }
              };
            }
          };
        }
        if (sql.includes("FROM products WHERE is_active = 1")) {
          return { async all() {
            return { results: [
              { id: "p1", slug: "sample", name: "Sample Product", description: "Preview item", price_npr: 125 }
            ] };
          } };
        }
        throw new Error("Unexpected SQL");
      }
    }
  };
}

test("health endpoint exposes configuration booleans, not secret values", async () => {
  const env = envFor();
  const response = await worker.fetch(new Request("https://preview.test/api/health"), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.database, true);
  assert.equal(body.telegramSecretConfigured, true);
  assert.equal(JSON.stringify(body).includes(env.TELEGRAM_WEBHOOK_SECRET), false);
});

test("Telegram endpoint rejects GET requests", async () => {
  const response = await worker.fetch(new Request("https://preview.test/api/telegram"), envFor());
  assert.equal(response.status, 405);
});

test("Telegram endpoint rejects a missing or incorrect secret", async () => {
  const response = await worker.fetch(new Request("https://preview.test/api/telegram", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ update_id: 1 })
  }), envFor());
  assert.equal(response.status, 401);
});

test("Telegram endpoint accepts an update once and marks its retry duplicate", async () => {
  const env = envFor();
  const makeRequest = () => new Request("https://preview.test/api/telegram", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": env.TELEGRAM_WEBHOOK_SECRET
    },
    body: JSON.stringify({ update_id: 777, message: { text: "/start" } })
  });
  const first = await worker.fetch(makeRequest(), env);
  const firstBody = await first.json();
  const second = await worker.fetch(makeRequest(), env);
  const secondBody = await second.json();
  assert.equal(first.status, 200);
  assert.equal(firstBody.accepted, true);
  assert.equal(firstBody.duplicate, false);
  assert.equal(second.status, 200);
  assert.equal(secondBody.duplicate, true);
});

test("Telegram endpoint rejects invalid update IDs", async () => {
  const env = envFor();
  const response = await worker.fetch(new Request("https://preview.test/api/telegram", {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": env.TELEGRAM_WEBHOOK_SECRET },
    body: JSON.stringify({ update_id: -1 })
  }), env);
  assert.equal(response.status, 400);
});

test("public catalogue returns only active product fields", async () => {
  const response = await worker.fetch(new Request("https://preview.test/api/products"), envFor());
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.products.length, 1);
  assert.equal(body.products[0].price_npr, 125);
  assert.equal("key_ciphertext" in body.products[0], false);
});

test("public catalogue rejects non-GET requests", async () => {
  const response = await worker.fetch(new Request("https://preview.test/api/products", { method: "POST" }), envFor());
  assert.equal(response.status, 405);
});
