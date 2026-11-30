const assert = require("node:assert/strict");
const catalog = require("../catalog.json");

assert.equal(catalog.currency, "NPR", "Store currency must remain NPR");
assert.ok(Array.isArray(catalog.products) && catalog.products.length > 0, "Catalogue must contain products");

const productIds = new Set();
const variantIds = new Set();

for (const product of catalog.products) {
  assert.ok(product.id && product.name, "Every product needs an id and name");
  assert.ok(!productIds.has(product.id), "Duplicate product id: " + product.id);
  productIds.add(product.id);

  if (!Array.isArray(product.variants) || product.variants.length === 0) {
    assert.equal(
      product.priceStatus,
      "quote",
      product.name + " must have priced variants or explicitly be marked quote-only"
    );
    continue;
  }

  for (const variant of product.variants) {
    assert.ok(variant.id && variant.label, product.name + " has an incomplete variant");
    assert.ok(!variantIds.has(variant.id), "Duplicate variant id: " + variant.id);
    variantIds.add(variant.id);
    assert.ok(Number.isSafeInteger(variant.price) && variant.price > 0, variant.id + " has an invalid NPR price");
  }
}

console.log(
  "Catalogue valid:",
  productIds.size,
  "products,",
  variantIds.size,
  "priced plans."
);
