function configuredOwnerTelegramId() {
  const explicit = String(process.env.OWNER_TELEGRAM_USER_ID || "").trim();
  if (/^[1-9][0-9]{0,19}$/.test(explicit)) return explicit;

  // A private Telegram chat ID is the same as its owner's user ID.
  // Negative IDs are groups/supergroups and must never grant owner status.
  const adminChatId = String(process.env.ADMIN_CHAT_ID || "").trim();
  return /^[1-9][0-9]{0,19}$/.test(adminChatId) ? adminChatId : "";
}

function isOwnerTelegramUser(userId) {
  const ownerId = configuredOwnerTelegramId();
  return Boolean(ownerId && String(userId || "") === ownerId);
}

function isAdminPrivateChat(chatId, userId) {
  const expected = String(process.env.ADMIN_CHAT_ID || "").trim();
  if (!/^[1-9][0-9]{0,19}$/.test(expected)) return false;

  // Require the configured private chat and its owner user ID to match.
  // This prevents admin buttons/commands from being used in a group chat.
  return String(chatId || "") === expected && String(userId || "") === expected;
}

module.exports = { configuredOwnerTelegramId, isOwnerTelegramUser, isAdminPrivateChat };
