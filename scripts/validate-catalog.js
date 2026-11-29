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
  assert.ok(Array.isArray(product.variants) && product.variants.length > 0, product.name + " must have variants");

  for (const variant of product.variants) {
    assert.ok(variant.id && variant.label, product.name + " has an incomplete variant");
    assert.ok(!variantIds.has(variant.id), "Duplicate variant id: " + variant.id);
    variantIds.add(variant.id);
    assert.ok(Number.isSafeInteger(variant.price) && variant.price > 0, variant.id + " has an invalid NPR price");
  }
}

console.log("Catalogue valid:", productIds.size, "products,", variantIds.size, "plans.");