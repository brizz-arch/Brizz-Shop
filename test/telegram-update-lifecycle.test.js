const test = require("node:test");
const assert = require("node:assert/strict");
const {
  RetryableUpdateError,
  isRetryableError,
  telegramOrderId,
  runClaimedUpdate
} = require("../lib/api/_telegram-update-lifecycle");

const leaseToken = "f7d9a2e1-2b3c-4d5e-8f90-a123456789ab";

test("creates stable order IDs from a checkout key", () => {
  assert.equal(telegramOrderId("0123456789ABCDEF01234567"), "BRZ-TG-0123456789ABCDEF01234567");
  assert.throws(() => telegramOrderId("not-a-checkout-key"), /24-character/);
});

test("does not process an update already marked processed", async () => {
  let processed = false;
  const result = await runClaimedUpdate({
    updateId: 100,
    claimUpdate: async () => ({ claimed: false, status: "processed" }),
    processUpdate: async () => { processed = true; },
    completeUpdate: async () => true,
    releaseUpdate: async () => true
  });
  assert.deepEqual(result, { status: "duplicate" });
  assert.equal(processed, false);
});

test("asks Telegram to retry when another worker holds the active lease", async () => {
  await assert.rejects(() => runClaimedUpdate({
    updateId: 101,
    claimUpdate: async () => ({ claimed: false, status: "processing" }),
    processUpdate: async () => assert.fail("must not process a leased update"),
    completeUpdate: async () => true,
    releaseUpdate: async () => true
  }), error => isRetryableError(error));
});

test("completes a claimed update with its lease token", async () => {
  const calls = [];
  const result = await runClaimedUpdate({
    updateId: 102,
    claimUpdate: async id => {
      calls.push(["claim", id]);
      return { claimed: true, lease_token: leaseToken };
    },
    processUpdate: async () => calls.push(["process"]),
    completeUpdate: async (id, token) => {
      calls.push(["complete", id, token]);
      return true;
    },
    releaseUpdate: async () => assert.fail("successful updates must not be released")
  });
  assert.deepEqual(result, { status: "processed" });
  assert.deepEqual(calls, [
    ["claim", 102],
    ["process"],
    ["complete", 102, leaseToken]
  ]);
});

test("releases a failed update using the same lease token", async () => {
  const calls = [];
  const failure = new Error("temporary database outage");
  await assert.rejects(() => runClaimedUpdate({
    updateId: 103,
    claimUpdate: async () => ({ claimed: true, lease_token: leaseToken }),
    processUpdate: async () => { throw failure; },
    completeUpdate: async () => assert.fail("failed updates must not complete"),
    releaseUpdate: async (id, token, message) => {
      calls.push([id, token, message]);
      return true;
    }
  }), error => error === failure);
  assert.deepEqual(calls, [[103, leaseToken, "temporary database outage"]]);
});

test("releases a lease if completion reports that the lease was lost", async () => {
  let released = false;
  await assert.rejects(() => runClaimedUpdate({
    updateId: 104,
    claimUpdate: async () => ({ claimed: true, lease_token: leaseToken }),
    processUpdate: async () => {},
    completeUpdate: async () => false,
    releaseUpdate: async (id, token) => {
      assert.equal(id, 104);
      assert.equal(token, leaseToken);
      released = true;
      return true;
    }
  }), error => isRetryableError(error));
  assert.equal(released, true);
});

test("keeps the original failure when releasing a lease also fails", async () => {
  const failure = new Error("processing failed");
  await assert.rejects(() => runClaimedUpdate({
    updateId: 105,
    claimUpdate: async () => ({ claimed: true, lease_token: leaseToken }),
    processUpdate: async () => { throw failure; },
    completeUpdate: async () => true,
    releaseUpdate: async () => { throw new Error("release failed"); }
  }), error => error === failure && error.leaseReleaseFailed === true);
});

test("treats malformed claim responses as retryable", async () => {
  await assert.rejects(() => runClaimedUpdate({
    updateId: 106,
    claimUpdate: async () => true,
    processUpdate: async () => {},
    completeUpdate: async () => true,
    releaseUpdate: async () => true
  }), RetryableUpdateError);
});

test("normalizes non-Error failures and still releases the lease", async () => {
  let releaseMessage = "";
  await assert.rejects(() => runClaimedUpdate({
    updateId: 107,
    claimUpdate: async () => ({ claimed: true, lease_token: leaseToken }),
    processUpdate: async () => { throw "temporary failure"; },
    completeUpdate: async () => true,
    releaseUpdate: async (id, token, message) => {
      releaseMessage = message;
      return true;
    }
  }), error => error instanceof Error && /temporary failure/.test(error.message));
  assert.equal(releaseMessage, "temporary failure");
});
