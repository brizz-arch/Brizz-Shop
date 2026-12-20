"use strict";

const SUPPORT_CATEGORIES = Object.freeze(["order", "payment", "product", "account", "technical", "other"]);
const SUPPORT_STATUSES = Object.freeze(["open", "waiting_customer", "waiting_admin", "resolved", "closed"]);

function normalizeMessage(value, maxLength = 3000) {
  const message = String(value == null ? "" : value).replace(/\r\n?/g, "\n").trim();
  if (!message || message.length > maxLength) {
    throw new Error("Message must contain 1–" + maxLength + " characters.");
  }
  return message;
}

function normalizeSubject(value) {
  const subject = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  if (subject.length < 3 || subject.length > 120) {
    throw new Error("Subject must contain 3–120 characters.");
  }
  return subject;
}

function normalizeCategory(value) {
  const category = String(value || "other").trim().toLowerCase();
  if (!SUPPORT_CATEGORIES.includes(category)) throw new Error("Choose a valid support category.");
  return category;
}

function normalizeReference(value) {
  const reference = String(value || "").trim().toUpperCase();
  if (!/^BRZ-[A-F0-9]{24}$/.test(reference)) throw new Error("Enter a valid BRIZZ support reference.");
  return reference;
}

function canTransition(from, to) {
  const allowed = {
    open: ["waiting_customer", "waiting_admin", "resolved", "closed"],
    waiting_customer: ["waiting_admin", "resolved", "closed"],
    waiting_admin: ["waiting_customer", "resolved", "closed"],
    resolved: ["waiting_admin", "closed"],
    closed: []
  };
  return Boolean(allowed[from] && allowed[from].includes(to));
}

module.exports = {
  SUPPORT_CATEGORIES,
  SUPPORT_STATUSES,
  normalizeMessage,
  normalizeSubject,
  normalizeCategory,
  normalizeReference,
  canTransition
};
