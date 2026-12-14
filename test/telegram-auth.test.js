const test = require("node:test");
const assert = require("node:assert/strict");
const {
  configuredOwnerTelegramId,
  isOwnerTelegramUser,
  isAdminPrivateChat
} = require("../lib/api/_telegram-auth");

function withEnv(values, fn) {
  const original = {};
  for (const key of Object.keys(values)) {
    original[key] = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  try { fn(); } finally {
    for (const key of Object.keys(values)) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  }
}

test("uses an explicit positive owner Telegram ID", () => {
  withEnv({ OWNER_TELEGRAM_USER_ID: "123456789", ADMIN_CHAT_ID: "987654321" }, () => {
    assert.equal(configuredOwnerTelegramId(), "123456789");
    assert.equal(isOwnerTelegramUser(123456789), true);
    assert.equal(isOwnerTelegramUser(987654321), false);
  });
});

test("falls back to a positive private admin chat ID", () => {
  withEnv({ OWNER_TELEGRAM_USER_ID: "", ADMIN_CHAT_ID: "123456789" }, () => {
    assert.equal(configuredOwnerTelegramId(), "123456789");
    assert.equal(isOwnerTelegramUser("123456789"), true);
  });
});

test("does not grant owner status to a group chat or invalid ID", () => {
  withEnv({ OWNER_TELEGRAM_USER_ID: "", ADMIN_CHAT_ID: "-1001234567890" }, () => {
    assert.equal(configuredOwnerTelegramId(), "");
    assert.equal(isOwnerTelegramUser("123456789"), false);
  });
});

test("rejects admin commands from groups and mismatched senders", () => {
  withEnv({ ADMIN_CHAT_ID: "123456789" }, () => {
    assert.equal(isAdminPrivateChat("123456789", "123456789"), true);
    assert.equal(isAdminPrivateChat("-1001234567890", "123456789"), false);
    assert.equal(isAdminPrivateChat("123456789", "987654321"), false);
  });
});

test("fails closed when ADMIN_CHAT_ID is missing", () => {
  withEnv({ ADMIN_CHAT_ID: undefined }, () => {
    assert.equal(isAdminPrivateChat("123456789", "123456789"), false);
  });
});
