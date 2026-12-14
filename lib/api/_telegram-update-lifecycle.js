const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class RetryableUpdateError extends Error {
  constructor(message) {
    super(message);
    this.name = "RetryableUpdateError";
    this.retryable = true;
  }
}

function isRetryableError(error) {
  return Boolean(error && error.retryable === true);
}

function telegramOrderId(checkoutKey) {
  const key = String(checkoutKey || "").trim().toUpperCase();
  if (!/^[A-F0-9]{24}$/.test(key)) {
    throw new Error("A valid 24-character Telegram checkout key is required.");
  }
  return "BRZ-TG-" + key;
}

async function runClaimedUpdate(options) {
  const updateId = options.updateId;
  const claim = await options.claimUpdate(updateId);

  if (!claim || typeof claim !== "object" || typeof claim.claimed !== "boolean") {
    throw new RetryableUpdateError("Telegram update claim returned an unexpected response.");
  }

  if (!claim.claimed) {
    if (claim.status === "processed") return { status: "duplicate" };
    throw new RetryableUpdateError("Telegram update is already being processed; ask Telegram to retry it.");
  }

  const leaseToken = String(claim.lease_token || "");
  if (!UUID_PATTERN.test(leaseToken)) {
    throw new RetryableUpdateError("Telegram update claim did not include a valid lease token.");
  }

  try {
    await options.processUpdate();
    const completed = await options.completeUpdate(updateId, leaseToken);
    if (completed !== true) {
      throw new RetryableUpdateError("Telegram update lease was lost before completion.");
    }
    return { status: "processed" };
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught || "Update processing failed"));
    try {
      const released = await options.releaseUpdate(
        updateId,
        leaseToken,
        String(error.message || "Update processing failed").slice(0, 500)
      );
      if (released !== true) error.leaseReleaseFailed = true;
    } catch (releaseError) {
      error.leaseReleaseFailed = true;
      error.releaseError = releaseError;
    }
    throw error;
  }
}

module.exports = {
  RetryableUpdateError,
  isRetryableError,
  telegramOrderId,
  runClaimedUpdate
};
