export default {
    version: 296,
    description: 'barcode: pantry_products.barcode (partial unique) and inventory_items.barcode',
    // FR-03: a barcode is stored where the identity is. Since #1448 a pantry
    // product (pantry_products) is the household's identity for a thing and
    // its batches (pantry_items) point at it, so the code lives on the product
    // and every batch of it answers with that code. One code names at most one
    // product in the household: a partial unique index, NULL for the many
    // products without a code. `inventory_items.barcode` is the item's own
    // field (an asset has no product layer); it is a plain text column and
    // may repeat.
    up: `
      ALTER TABLE pantry_products ADD COLUMN barcode TEXT;
      CREATE UNIQUE INDEX idx_pantry_products_barcode ON pantry_products(barcode) WHERE barcode IS NOT NULL;

      ALTER TABLE inventory_items ADD COLUMN barcode TEXT;
      CREATE INDEX idx_inventory_items_barcode ON inventory_items(barcode);
    `,
  };
