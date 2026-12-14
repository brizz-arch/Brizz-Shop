const test = require("node:test");
const assert = require("node:assert/strict");
const { orderProgressText } = require("../lib/api/telegram");

test("pending orders show payment review as the next step", () => {
  assert.equal(
    orderProgressText({ status: "pending" }),
    "Order received → • Payment review → Preparation → Delivery"
  );
});

test("payment-confirmed orders show the verification milestone", () => {
  assert.equal(
    orderProgressText({ status: "payment_confirmed" }),
    "✓ Order received → ✓ Payment verified → • Preparation → Delivery"
  );
});

test("processing orders show preparation as complete and delivery as next", () => {
  assert.equal(
    orderProgressText({ status: "processing" }),
    "✓ Order received → ✓ Payment verified → ✓ Preparing → • Delivery"
  );
});

test("delivered orders show every milestone complete", () => {
  assert.equal(
    orderProgressText({ status: "delivered" }),
    "✓ Order received → ✓ Payment verified → ✓ Prepared → ✓ Delivered"
  );
});

test("cancelled and unknown statuses are handled safely", () => {
  assert.equal(orderProgressText({ status: "cancelled" }), "✕ Cancelled");
  assert.equal(orderProgressText({ status: "awaiting_supplier" }), "Current status: awaiting supplier");
});

test("missing status defaults to pending", () => {
  assert.equal(
    orderProgressText({}),
    "Order received → • Payment review → Preparation → Delivery"
  );
});
