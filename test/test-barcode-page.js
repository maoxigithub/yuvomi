// @ts-nocheck
/**
 * Tests: FR-03 barcode quick entry on the real pantry page (pantry-harness).
 * Purpose: the field above the list is a plain type="text" (not a search field),
 *          Enter runs the lookup: a hit opens that batch, a product with
 *          several batches is expanded, a miss opens the create dialog with
 *          the barcode prefilled. The lookup sends no request, the barcode
 *          field is in the dialog and its payload, the search finds the code,
 *          and the camera button degrades to a toast where BarcodeDetector is
 *          missing (never crashes).
 * Run: node --loader ./test/test-browser-loader.mjs --test test/test-barcode-page.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withPantry, batchRow, productRow } from './pantry-harness.js';
import { settle } from './overview-harness/stage.js';

const CODE = '4006381333931';

/** One product with one batch carrying the code. */
const HIT = {
  items: [batchRow({ id: 1, name: 'Barcode Milch', quantity: 2, product_id: 1, barcode: CODE })],
  products: [productRow({ id: 1, name: 'Barcode Milch', barcode: CODE, total_quantity: 2 })],
};

const enter = (/** @type {any} */ page, /** @type {string} */ value) => {
  const input = page.at('#pantry-barcode-scan');
  input.value = value;
  input.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13, preventDefault() {} });
};

test('FR-03: der Barcode-Kopf steht ueber der Liste, das Feld ist type=text (kein Suchfeld)', async () => {
  await withPantry(HIT, (page) => {
    const input = page.at('#pantry-barcode-scan');
    assert.equal(input.getAttribute('type'), 'text');
    assert.equal(input.getAttribute('inputmode'), 'numeric');
    assert.ok(page.at('#pantry-barcode-camera'), 'der Kamera-Knopf steht daneben');
    assert.ok(page.container.querySelector('.pantry-barcode-bar'), 'die Leiste ist da');
    // It belongs to the page, not to the shared search field.
    assert.equal(page.container.querySelectorAll('#pantry-search').length, 1);
  });
});

test('FR-03: Enter mit bekanntem Barcode oeffnet die Charge zum Bearbeiten — ohne Netz', async () => {
  await withPantry(HIT, async (page) => {
    const asked = page.asked.length;
    enter(page, CODE);
    await settle(20);
    assert.equal(page.opened.length, 1, 'ein Dialog geht auf');
    assert.equal(page.opened[0].title, 'common.editItem', 'der Bearbeiten-Dialog der Charge');
    assert.equal(page.asked.length, asked, 'kein Abruf durch den Scan');
    const { panel } = page.openDialog();
    assert.equal(panel.querySelector('#pantry-name').value, 'Barcode Milch');
    assert.equal(panel.querySelector('#pantry-barcode').value, CODE, 'das Barcode-Feld ist gefuellt');
    assert.equal(page.at('#pantry-barcode-scan').value, '', 'das Scannfeld ist wieder leer');
  });
});

test('FR-03: unbekannter Barcode oeffnet den Anlegen-Dialog mit vorgefuelltem Barcode', async () => {
  await withPantry(HIT, async (page) => {
    enter(page, '9999999999999');
    await settle(20);
    assert.equal(page.opened.length, 1);
    assert.equal(page.opened[0].title, 'pantry.addItem');
    const { panel } = page.openDialog();
    assert.equal(panel.querySelector('#pantry-barcode').value, '9999999999999');
    assert.equal(panel.querySelector('#pantry-name').value, '');
    assert.ok(page.toasts.some(([key]) => key === 'pantry.barcodeNotFound'), 'sagt, dass es ein Neuanlegen ist');
  });
});

test('FR-03: mehrere Chargen desselben Produkts → das Produkt wird aufgeklappt', async () => {
  const items = [
    batchRow({ id: 1, name: 'Barcode Milch', quantity: 1, product_id: 1, barcode: CODE }),
    batchRow({ id: 2, name: 'Barcode Milch', quantity: 3, product_id: 1, barcode: CODE, location_id: 2, expires_on: '2026-10-09' }),
  ];
  const products = [productRow({ id: 1, name: 'Barcode Milch', barcode: CODE, batch_count: 2, total_quantity: 4 })];
  await withPantry({ items, products }, async (page) => {
    enter(page, CODE);
    await settle(20);
    assert.equal(page.opened.length, 0, 'kein Dialog: die Produktzeile klappt auf');
    assert.equal(page.door.expandedProducts.has('p1'), true);
    assert.ok(page.container.querySelector('.pantry-product[data-product-key="p1"]'), 'das Produkt steht in der Liste');
  });
});

test('FR-03: Treffer auf ein Produkt ohne Charge → Anlegen vorgefuellt mit Name, Einheit, Kategorie, Code', async () => {
  await withPantry({
    items: [],
    products: [productRow({ id: 5, name: 'Barcode Mehl', unit: 'kg', category: 'Milchprodukte', barcode: '7777777777777' })],
  }, async (page) => {
    enter(page, '7777777777777');
    await settle(20);
    assert.equal(page.opened.length, 1);
    assert.equal(page.opened[0].title, 'pantry.addItem');
    const { panel } = page.openDialog();
    assert.equal(panel.querySelector('#pantry-name').value, 'Barcode Mehl');
    assert.equal(panel.querySelector('#pantry-unit').value, 'kg');
    assert.equal(panel.querySelector('#pantry-category').value, 'Milchprodukte');
    assert.equal(panel.querySelector('#pantry-barcode').value, '7777777777777');
  });
});

test('FR-03: die Suche findet den Barcode, und der Dialog schickt barcode im Payload', async () => {
  await withPantry(HIT, async (page) => {
    page.state.query = CODE;
    assert.deepEqual(page.door.visibleItems().map((i) => i.id), [1], 'visibleItems filtert nach barcode');
    page.state.query = '';

    await page.tap('#fab-new-pantry-item');
    const { panel } = page.openDialog();
    panel.querySelector('#pantry-name').value = 'Neues Barcode-Produkt';
    panel.querySelector('#pantry-barcode').value = ' 5555555555555 ';
    panel.querySelector('#pantry-save').click();
    await settle(20);
    const [, path, body] = page.bodies.at(-1) ?? [];
    assert.equal(path, '/pantry');
    assert.equal(body.barcode, '5555555555555');
  });
});

test('FR-03: ohne BarcodeDetector zeigt der Kamera-Knopf einen Hinweis und stuerzt nicht ab', async () => {
  await withPantry(HIT, async (page) => {
    await page.tap('#pantry-barcode-camera');
    await settle(20);
    assert.equal(page.opened.length, 0);
    assert.ok(page.toasts.some(([key]) => key === 'pantry.barcodeCameraUnsupported'), 'der Hinweis auf Handeingabe');
    assert.equal(page.asked.length, 1, 'nur der Seitenaufruf, kein weiterer Abruf');
  });
});

test('FR-03: der Dialog traegt das Barcode-Feld auch beim Bearbeiten (Wert aus der Antwort)', async () => {
  await withPantry(HIT, async (page) => {
    await page.tap('.pantry-row[data-id="1"] [data-action="edit"]');
    const { panel } = page.openDialog();
    assert.equal(panel.querySelector('#pantry-barcode').value, CODE);
  });
});

test('FR-03: clearing the barcode in the edit form sends null deliberately', async () => {
  await withPantry(HIT, async (page) => {
    await page.tap('.pantry-row[data-id="1"] [data-action="edit"]');
    const { panel } = page.openDialog();
    panel.querySelector('#pantry-barcode').value = '';
    panel.querySelector('#pantry-save').click();
    await settle(20);
    const [, path, body] = page.bodies.at(-1) ?? [];
    assert.equal(path, '/pantry/1');
    assert.equal(body.barcode, null, 'empty field = explicit clear, not omission');
  });
});

test('FR-03: a scan miss opens create with the code, and the form sends it on save', async () => {
  await withPantry(HIT, async (page) => {
    enter(page, '9999999999999');
    await settle(20);
    const { panel } = page.openDialog();
    assert.equal(panel.querySelector('#pantry-barcode').value, '9999999999999');
    panel.querySelector('#pantry-name').value = 'Neues Produkt';
    panel.querySelector('#pantry-save').click();
    await settle(20);
    const [, path, body] = page.bodies.at(-1) ?? [];
    assert.equal(path, '/pantry');
    assert.equal(body.barcode, '9999999999999');
  });
});

/** Native camera APIs staged for a barcode scan; restores everything afterwards. */
async function withCamera(/** @type {any} */ page, /** @type {(f: any) => Promise<void>} */ run) {
  const g = /** @type {any} */ (globalThis);
  const saved = {
    descriptor: Object.getOwnPropertyDescriptor(g, 'navigator'),
    detector: g.BarcodeDetector,
    winDetector: g.window.BarcodeDetector,
    secure: g.isSecureContext,
    setInterval: g.setInterval,
    clearInterval: g.clearInterval,
  };
  let grant, refuse;
  const pending = new Promise((resolve, reject) => { grant = resolve; refuse = reject; });
  let stopped = 0;
  const stream = { getTracks: () => [{ stop: () => { stopped += 1; } }] };
  let intervals = 0;
  let cleared = 0;
  let detected = 0;
  class Detector {
    detect() { detected += 1; return Promise.resolve([]); }
  }
  g.BarcodeDetector = Detector;
  g.window.BarcodeDetector = Detector;
  g.isSecureContext = true;
  Object.defineProperty(g, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia: () => pending } },
  });
  g.setInterval = () => { intervals += 1; return 42; };
  g.clearInterval = () => { cleared += 1; };
  try {
    await run({
      grant, refuse, stream,
      counts: () => ({ intervals, cleared, detected, stopped }),
    });
  } finally {
    if (saved.descriptor) Object.defineProperty(g, 'navigator', saved.descriptor);
    else delete g.navigator;
    g.BarcodeDetector = saved.detector;
    g.window.BarcodeDetector = saved.winDetector;
    g.isSecureContext = saved.secure;
    g.setInterval = saved.setInterval;
    g.clearInterval = saved.clearInterval;
  }
}

test('FR-03: cancelling while the camera permission is pending stops the late stream and unbinds', async () => {
  await withPantry(HIT, async (page) => {
    await withCamera(page, async ({ grant, stream, counts }) => {
      const { startCameraBarcodeScan } = await import('../public/pages/pantry/barcode.ts');
      const before = (page.doc.listeners.get('keydown') ?? []).length;
      const promise = startCameraBarcodeScan(() => { throw new Error('must not scan after cancel'); });
      assert.ok(page.doc.querySelector('.barcode-camera-overlay'), 'the preview is up');
      page.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
      assert.equal(page.doc.querySelector('.barcode-camera-overlay'), null, 'Escape closes the preview');
      grant(stream);
      await promise;
      const c = counts();
      assert.equal(c.stopped, 1, 'a stream granted after close is stopped at once');
      assert.equal(c.intervals, 0, 'no polling timer after close');
      assert.equal(c.detected, 0, 'BarcodeDetector is never asked');
      assert.equal((page.doc.listeners.get('keydown') ?? []).length, before, 'the Escape listener is unbound by the abort signal');
      assert.ok(!page.toasts.some(([key]) => key === 'pantry.barcodeCameraError'), 'cancel is not reported as a camera error');
    });
  });
});

test('FR-03: the cancel button after a granted stream clears the timer, stops tracks and removes the overlay', async () => {
  await withPantry(HIT, async (page) => {
    await withCamera(page, async ({ grant, stream, counts }) => {
      const { startCameraBarcodeScan } = await import('../public/pages/pantry/barcode.ts');
      const promise = startCameraBarcodeScan(() => {});
      const overlay = page.doc.querySelector('.barcode-camera-overlay');
      overlay.querySelector('.barcode-camera-video').play = async () => {};
      grant(stream);
      await settle(20);
      assert.equal(counts().intervals, 1, 'polling started');
      overlay.querySelector('button').click();
      await promise;
      const c = counts();
      assert.equal(c.cleared, 1, 'the polling timer was cleared');
      assert.equal(c.stopped, 1, 'the track was stopped');
      assert.equal(page.doc.querySelector('.barcode-camera-overlay'), null);
      assert.ok(!page.toasts.some(([key]) => key === 'pantry.barcodeCameraError'), 'no false error toast');
    });
  });
});

test('FR-03: a denied camera after the user already cancelled does not report an error', async () => {
  await withPantry(HIT, async (page) => {
    await withCamera(page, async ({ refuse, counts }) => {
      const { startCameraBarcodeScan } = await import('../public/pages/pantry/barcode.ts');
      const promise = startCameraBarcodeScan(() => {});
      const overlay = page.doc.querySelector('.barcode-camera-overlay');
      overlay.querySelector('button').click();
      refuse(new Error('Permission denied'));
      await promise;
      assert.equal(counts().intervals, 0);
      assert.ok(!page.toasts.some(([key]) => key === 'pantry.barcodeCameraError'), 'a late rejection is not a camera failure');
    });
  });
});
