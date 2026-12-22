// @ts-nocheck
/**
 * Test: FR-03 barcode quick entry (server side + the pure scan functions)
 * Purpose: barcode on the pantry product layer (pantry_products.barcode, one
 *          code per product via the partial unique index) and on
 *          inventory_items.barcode; the write paths POST/PUT/PATCH
 *          /api/v1/pantry (written through to the product all its batches
 *          belong to), the conflict answer 409 `pantry_barcode_taken`, the
 *          inventory field and search, plus the pure lookup/Enter logic the
 *          pantry page uses (resolveBarcodeScan / wireBarcodeScanInput) and
 *          the "no outside database" source guards.
 * Run: npm run test:barcode
 */
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import express from 'express';
import { buildOpenApiSpec } from '../server/openapi.js';
import { responseValidator } from './openapi-response-validator.js';
import { withPantry } from './pantry-harness.js';
import { settle } from './overview-harness/stage.js';

const dbmod = await import('../server/db.js');
const { default: pantryRouter } = await import('../server/routes/pantry.js');
const { default: inventoryItemsRouter } = await import('../server/routes/inventory/items.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const { resolveBarcodeScan, wireBarcodeScanInput } = await import('../public/pages/pantry/barcode.ts');
const { writeBarcodeThrough } = await import('../server/services/pantry-products.js');
const db = dbmod.get();

const USER = db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('barcode-owner', 'Owner', 'x', 'member')
`).run().lastInsertRowid;

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(defaultEmptyBody);
app.use((req, _res, next) => {
  req.authUserId = USER;
  req.authRole = 'member';
  req.session = { userId: USER, role: 'member' };
  next();
});
// At their real prefixes: validateRequest() reads the operation from the mount (#2810).
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
  if (/^\/(pantry|inventory\/items)(\/|\?|$)/.test(req.url)) req.url = `/api/v1${req.url}`;
  next();
});
app.use('/api/v1/pantry', pantryRouter);
app.use('/api/v1/inventory/items', inventoryItemsRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => server.close());

async function call(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204/leer */ }
  return { status: res.status, body: json };
}

const spec = buildOpenApiSpec({}, 'test');
const validate = responseValidator(spec);

// --------------------------------------------------------------------------
// Pantry: der Barcode haengt am Produkt (pantry_products), die Charge traegt ihn mit
// --------------------------------------------------------------------------
test('FR-03: POST /pantry mit barcode → Produkt und Charge tragen den Code, GET /pantry nennt ihn', async () => {
  const r = await call('POST', '/pantry', { name: 'Barcode Hafer', quantity: 2, unit: 'l', barcode: '4006381333931' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.barcode, '4006381333931');

  const product = db.prepare('SELECT barcode FROM pantry_products WHERE id = ?').get(r.body.data.product_id);
  assert.equal(product.barcode, '4006381333931');
  // No column on the batch: the product layer IS where the barcode lives (#1448).
  assert.equal(db.prepare("SELECT name FROM pragma_table_info('pantry_items') WHERE name = 'barcode'").get(), undefined);

  const list = await call('GET', '/pantry');
  assert.equal(list.status, 200);
  assert.equal(list.body.data.find((i) => i.id === r.body.data.id).barcode, '4006381333931');
  assert.equal(list.body.products.find((p) => p.id === r.body.data.product_id).barcode, '4006381333931');
  const errors = validate({ $ref: '#/components/schemas/PantryListResponse' }, list.body);
  assert.equal(errors.length, 0, `GET /pantry entspricht PantryListResponse: ${errors.join('; ')}`);
});

test('FR-03: eine weitere Charge desselben Produkts antwortet mit demselben Code (Produktebene)', async () => {
  const before = await call('POST', '/pantry', { name: 'Barcode Joghurt', quantity: 1, unit: 'pcs', barcode: '4012345678901' });
  assert.equal(before.status, 201);
  const again = await call('POST', '/pantry', { name: 'Barcode Joghurt', quantity: 1, unit: 'pcs' });
  assert.equal(again.status, 201);
  assert.equal(again.body.data.product_id, before.body.data.product_id);
  assert.equal(again.body.data.barcode, '4012345678901');
});

test('FR-03: the real form path (FAB, barcode untouched) must not clear a stored product code', async () => {
  const first = await call('POST', '/pantry', { name: 'Formular Milch', quantity: 2, unit: 'l', barcode: '4006381333940' });
  assert.equal(first.status, 201);

  // The page's create dialog, untouched barcode field: capture its POST body.
  let formBody = null;
  await withPantry({ items: [], products: [] }, async (page) => {
    await page.tap('#fab-new-pantry-item');
    const { panel } = page.openDialog();
    panel.querySelector('#pantry-name').value = 'Formular Milch';
    panel.querySelector('#pantry-unit').value = 'l';
    panel.querySelector('#pantry-save').click();
    await settle(20);
    const [, path, body] = page.bodies.at(-1) ?? [];
    assert.equal(path, '/pantry');
    formBody = body;
  });
  assert.ok(formBody && !Object.hasOwn(formBody, 'barcode'), 'the form omits the field when it was not edited');

  // That exact body against the real route must join the coded product, not clear it.
  const again = await call('POST', '/pantry', formBody);
  assert.equal(again.status, 201);
  assert.equal(again.body.data.product_id, first.body.data.product_id, 'the same household product');
  const list = await call('GET', '/pantry');
  assert.equal(list.body.products.find((p) => p.id === first.body.data.product_id).barcode, '4006381333940');
  assert.equal(again.body.data.barcode, '4006381333940');

  // A scan of that code still hits (no silent miss after the extra batch).
  const hit = resolveBarcodeScan(list.body.products, list.body.data, '4006381333940');
  assert.equal(hit.kind, 'hit');
  assert.equal(hit.product.id, first.body.data.product_id);
  assert.ok(hit.items.some((i) => i.id === again.body.data.id));
});

test('FR-03: PUT und PATCH setzen den Barcode durch; null leert ihn', async () => {
  const created = await call('POST', '/pantry', { name: 'Barcode Butter', quantity: 1, unit: 'pcs' });
  const id = created.body.data.id;
  const productId = created.body.data.product_id;

  const put = await call('PUT', `/pantry/${id}`, { name: 'Barcode Butter', quantity: 1, unit: 'pcs', barcode: ' 4006381333932 ' });
  assert.equal(put.status, 200);
  assert.equal(put.body.data.barcode, '4006381333932', 'trimmed like every text field');
  assert.equal(db.prepare('SELECT barcode FROM pantry_products WHERE id = ?').get(productId).barcode, '4006381333932');

  const patch = await call('PATCH', `/pantry/${id}`, { barcode: '4006381333933' });
  assert.equal(patch.status, 200);
  assert.equal(patch.body.data.barcode, '4006381333933');

  const cleared = await call('PATCH', `/pantry/${id}`, { barcode: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.data.barcode, null);
  assert.equal(db.prepare('SELECT barcode FROM pantry_products WHERE id = ?').get(productId).barcode, null);
});

test('FR-03: derselbe Code fuer ein anderes Produkt → 409 pantry_barcode_taken, nichts geschrieben', async () => {
  const first = await call('POST', '/pantry', { name: 'Barcode Kaffee', quantity: 1, unit: 'pcs', barcode: '1111111111116' });
  assert.equal(first.status, 201);

  const clash = await call('POST', '/pantry', { name: 'Barcode Tee', quantity: 1, unit: 'pcs', barcode: '1111111111116' });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.reason, 'pantry_barcode_taken');
  assert.equal(db.prepare('SELECT id FROM pantry_items WHERE name = ?').get('Barcode Tee'), undefined, 'transaction rolled back');
  assert.equal(db.prepare('SELECT id FROM pantry_products WHERE name = ?').get('Barcode Tee'), undefined, 'the product the insert would have made is gone too');

  // The same code on another batch of the SAME product is fine (one code per product).
  const same = await call('POST', '/pantry', { name: 'Barcode Kaffee', quantity: 2, unit: 'pcs', barcode: '1111111111116' });
  assert.equal(same.status, 201);
  assert.equal(same.body.data.product_id, first.body.data.product_id);

  // PUT and PATCH take the same gate.
  const other = await call('POST', '/pantry', { name: 'Barcode Kakao', quantity: 1, unit: 'pcs', barcode: '1111111111117' });
  assert.equal(other.status, 201);
  const putClash = await call('PUT', `/pantry/${other.body.data.id}`, { name: 'Barcode Kakao', quantity: 1, unit: 'pcs', barcode: '1111111111116' });
  assert.equal(putClash.status, 409);
  assert.equal(putClash.body.reason, 'pantry_barcode_taken');
  const patchClash = await call('PATCH', `/pantry/${other.body.data.id}`, { barcode: '1111111111116' });
  assert.equal(patchClash.status, 409);
  assert.equal(patchClash.body.reason, 'pantry_barcode_taken');
  assert.equal(db.prepare('SELECT barcode FROM pantry_products WHERE id = ?').get(other.body.data.product_id).barcode, '1111111111117', 'unchanged after the refused writes');

  // Once the first product's code is cleared, another product may take it.
  const freed = await call('PATCH', `/pantry/${first.body.data.id}`, { barcode: null });
  assert.equal(freed.status, 200);
  const taken = await call('PATCH', `/pantry/${other.body.data.id}`, { barcode: '1111111111116' });
  assert.equal(taken.status, 200);
  assert.equal(taken.body.data.barcode, '1111111111116');
});

test('FR-03: der partielle UNIQUE-Index erlaubt viele NULLs und nur einen Nicht-NULL-Code', () => {
  const idx = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_pantry_products_barcode'").get();
  assert.ok(idx, 'idx_pantry_products_barcode exists');
  assert.match(idx.sql, /UNIQUE/i);
  assert.match(idx.sql, /WHERE\s+barcode\s+IS\s+NOT\s+NULL/i);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM pantry_products WHERE barcode IS NULL").get().c > 1, true, 'many products without a code');
});

test('FR-03: a UNIQUE violation between the pre-check and UPDATE becomes taken, not 500', () => {
  const race = {
    prepare: (/** @type {string} */ sql) => {
      if (sql.includes('SELECT product_id')) return { get: () => ({ product_id: 1 }) };
      if (sql.includes('SELECT id')) return { get: () => undefined };
      return {
        run: () => {
          throw Object.assign(new Error('UNIQUE constraint failed: pantry_products.barcode'), { code: 'SQLITE_CONSTRAINT_UNIQUE' });
        },
      };
    },
  };
  assert.equal(writeBarcodeThrough(/** @type {any} */ (race), 5, '1234567890123'), 'taken');
});

test('FR-03: a barcode-only PATCH on an orphan batch gives it a product and stores the code', async () => {
  const id = Number(db.prepare(`
    INSERT INTO pantry_items (name, quantity, unit, category, created_by)
    VALUES ('Barcode Waise', 1, 'pcs', 'Sonstiges', ?)
  `).run(USER).lastInsertRowid);
  assert.equal(db.prepare('SELECT product_id FROM pantry_items WHERE id = ?').get(id).product_id, null);

  const r = await call('PATCH', `/pantry/${id}`, { barcode: '8888888888888' });
  assert.equal(r.status, 200, 'no silent 200 without a stored code');
  assert.equal(r.body.data.barcode, '8888888888888');
  assert.ok(r.body.data.product_id, 'the orphan batch got a product');
  assert.equal(db.prepare('SELECT barcode FROM pantry_products WHERE id = ?').get(r.body.data.product_id).barcode, '8888888888888');
});

test('FR-03: barcode validation — more than 100 characters and a number are 400', async () => {
  const long = await call('POST', '/pantry', { name: 'Barcode Lang', barcode: 'x'.repeat(101) });
  assert.equal(long.status, 400);
  const num = await call('POST', '/pantry', { name: 'Barcode Zahl', barcode: 123456 });
  assert.equal(num.status, 400);
});

// --------------------------------------------------------------------------
// Inventory: ein eigenes Textfeld, Suchweg inbegriffen
// --------------------------------------------------------------------------
test('FR-03: inventory_items.barcode — POST/PUT round trip and the q search finds it', async () => {
  const created = await call('POST', '/inventory/items', { name: 'Barcode Staubsauger', barcode: '9998887776665' });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.barcode, '9998887776665');
  assert.equal(db.prepare('SELECT barcode FROM inventory_items WHERE id = ?').get(created.body.data.id).barcode, '9998887776665');

  const found = await call('GET', '/inventory/items?q=9998887776665');
  assert.equal(found.status, 200);
  assert.ok(found.body.data.some((i) => i.id === created.body.data.id), 'the barcode is a search field');

  const put = await call('PUT', `/inventory/items/${created.body.data.id}`, { name: 'Barcode Staubsauger', barcode: '9998887776666' });
  assert.equal(put.status, 200);
  assert.equal(put.body.data.barcode, '9998887776666');

  const cleared = await call('PUT', `/inventory/items/${created.body.data.id}`, { name: 'Barcode Staubsauger' });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.data.barcode, null);
});

// --------------------------------------------------------------------------
// The pure scan lookup the page uses (no network, no catalogue)
// --------------------------------------------------------------------------
test('FR-03: resolveBarcodeScan — hit by product, its batches only; miss; empty', () => {
  const products = [
    { id: 1, name: 'Milch', unit: 'l', category: 'Milchprodukte', min_quantity: null, barcode: '4006381333931' },
    { id: 2, name: 'Brot', unit: 'pcs', category: 'Backwaren', min_quantity: null, barcode: null },
    { id: 3, name: 'Saft', unit: 'l', category: 'Getränke', min_quantity: null, barcode: '1234567890123' },
  ];
  const items = [
    { id: 11, product_id: 1, name: 'Milch', unit: 'l', quantity: 1 },
    { id: 12, product_id: 1, name: 'Milch', unit: 'l', quantity: 2 },
    { id: 13, product_id: 2, name: 'Brot', unit: 'pcs', quantity: 1 },
  ];

  const hit = resolveBarcodeScan(products, items, ' 4006381333931 ');
  assert.equal(hit.kind, 'hit');
  assert.equal(hit.product.id, 1);
  assert.deepEqual(hit.items.map((i) => i.id), [11, 12], 'all batches of that product, no other item');

  const miss = resolveBarcodeScan(products, items, '0000000000000');
  assert.deepEqual(miss, { kind: 'miss', code: '0000000000000' });
  assert.deepEqual(resolveBarcodeScan(products, items, '   '), { kind: 'empty' });
  assert.deepEqual(resolveBarcodeScan(products, items, null), { kind: 'empty' });
});

test('FR-03: wireBarcodeScanInput — Enter scans the trimmed code and clears the field; IME and other keys do not', () => {
  /** @type {{ value: string, addEventListener: (t: string, fn: any) => void, listener?: any }} */
  const input = { value: '', addEventListener: (_t, fn) => { input.listener = fn; } };
  /** @type {string[]} */
  const seen = [];
  wireBarcodeScanInput(/** @type {any} */ (input), (code) => seen.push(code));

  let prevented = false;
  input.value = ' 4006381333931 ';
  input.listener({ key: 'Enter', isComposing: false, keyCode: 13, preventDefault: () => { prevented = true; } });
  assert.deepEqual(seen, ['4006381333931']);
  assert.equal(input.value, '', 'cleared so the next scan starts empty');
  assert.equal(prevented, true);

  // An IME confirming a candidate must not fire a scan (Chinese/Japanese keyboards).
  input.value = '4006381333931';
  input.listener({ key: 'Enter', isComposing: true, keyCode: 13, preventDefault() {} });
  input.listener({ key: 'Enter', isComposing: false, keyCode: 229, preventDefault() {} });
  input.listener({ key: 'a', isComposing: false, keyCode: 65, preventDefault() {} });
  assert.deepEqual(seen, ['4006381333931'], 'no new scan from an IME Enter or another key');
  assert.equal(input.value, '4006381333931', 'the field is left alone when the key is not a scan');

  // An empty field is no scan.
  input.value = '   ';
  input.listener({ key: 'Enter', isComposing: false, keyCode: 13, preventDefault() {} });
  assert.deepEqual(seen, ['4006381333931']);
});

// --------------------------------------------------------------------------
// No outside product database (docs/DECISIONS.md §7) - source guards
// --------------------------------------------------------------------------
test('FR-03: the barcode module is native only — no fetch, no XHR, no URL, BarcodeDetector + getUserMedia', () => {
  const src = readFileSync(new URL('../public/pages/pantry/barcode.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bfetch\s*\(/, 'no network call');
  assert.doesNotMatch(src, /XMLHttpRequest|sendBeacon|WebSocket/);
  assert.doesNotMatch(src, /https?:\/\//, 'no external URL');
  assert.match(src, /BarcodeDetector/);
  assert.match(src, /getUserMedia/);
  assert.doesNotMatch(src, /from ['"](?!\/|\.)/, 'no packaged decoder library');
});

test('FR-03: the pantry route/service barcode code makes no outbound request', () => {
  for (const file of ['../server/routes/pantry.js', '../server/services/pantry-products.js']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\bfetch\s*\(|https?:\/\//, `${file}: no network call around the barcode`);
  }
});

test('FR-03: migration 0296 adds the columns and the partial unique index only', () => {
  const src = readFileSync(new URL('../server/migrations/0296.ts', import.meta.url), 'utf8');
  assert.match(src, /ALTER TABLE pantry_products ADD COLUMN barcode TEXT/);
  assert.match(src, /CREATE UNIQUE INDEX idx_pantry_products_barcode ON pantry_products\(barcode\) WHERE barcode IS NOT NULL/);
  assert.match(src, /ALTER TABLE inventory_items ADD COLUMN barcode TEXT/);
  assert.doesNotMatch(src, /INSERT INTO|UPDATE /, 'no seed list of codes');
});

test('FR-03: pantry_products has the barcode column after migration 296', () => {
  assert.ok(db.prepare("SELECT name FROM pragma_table_info('pantry_products') WHERE name = 'barcode'").get());
  assert.ok(db.prepare("SELECT name FROM pragma_table_info('inventory_items') WHERE name = 'barcode'").get());
});
