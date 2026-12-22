// @ts-nocheck
/**
 * Modul: Versicherungsseite - Verdrahtung und Zustand (FR-02)
 * Zweck: Der Router baut bei jedem Navigieren einen neuen pageWrapper. Die
 *        Listener duerfen deshalb nicht an einem Modul-Flag haengen: nach dem
 *        zweiten Aufruf von render() muss der neue Container wieder klickbar
 *        sein, ein abort muss die Listener abhaengen, und ein bereits
 *        abgebrochenes signal darf nichts mehr verdrahten. Dazu: render()
 *        setzt den fluechtigen Zustand (Filter, editing, formOpen) zurueck.
 * Ausfuehren: npm run test:insurance (zusammen mit test/test-insurance.js)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { litDocument } from './lit-document.mjs';

const page = await import('../public/pages/insurance/index.ts');

/** @param {number} n */
function clickCount(container) {
  return container.listeners.get('click')?.length ?? 0;
}

test('zwei render() auf neuen Containern: der zweite ist wieder verdrahtet (kein Modul-Flag)', async () => {
  const c1 = litDocument.createElement('div');
  litDocument.documentElement.appendChild(c1);
  await page.render(c1);
  assert.ok(clickCount(c1) > 0, 'erste Seite hat einen Klick-Zuhoerer');

  const c2 = litDocument.createElement('div');
  litDocument.documentElement.appendChild(c2);
  await page.render(c2);
  assert.ok(clickCount(c2) > 0, 'auch der zweite (neue) Container hat seine Zuhoerer');
  assert.equal(clickCount(c1), 0, 'der alte Container ist abgehaengt');

  // Beweis am Verhalten: der Neu-Knopf im zweiten Container oeffnet das Formular.
  const add = c2.querySelector('[data-action="new"]');
  assert.ok(add, 'der Neu-Knopf steht im zweiten Container');
  add.click();
  assert.equal(page.__test.state.formOpen, true, 'der Klick erreicht den Listener');
  assert.ok(c2.querySelector('#insurance-form'), 'das Formular ist gezeichnet');
  const vis = c2.querySelector('#insurance-visibility');
  assert.ok(vis, 'die Sichtbarkeits-Auswahl steht im Formular');
  assert.deepEqual(vis.querySelectorAll('option').map((o) => o.getAttribute('value')), ['family', 'private']);
  assert.ok(c2.querySelector('#insurance-document-help'), 'der Dokument-ID-Hinweis steht am Feld');
});

test('render() setzt den fluechtigen Zustand zurueck (Filter, editing, formOpen)', async () => {
  page.__test.state.query = 'alt';
  page.__test.state.insurer = 'Alt';
  page.__test.state.policyType = 'car';
  page.__test.state.status = 'expired';
  page.__test.state.editing = { id: 1, name: 'alt' };
  page.__test.state.formOpen = true;
  page.__test.state.error = 'alt';

  const c = litDocument.createElement('div');
  litDocument.documentElement.appendChild(c);
  await page.render(c);
  const s = page.__test.state;
  assert.equal(s.query, '');
  assert.equal(s.insurer, '');
  assert.equal(s.policyType, '');
  assert.equal(s.status, '');
  assert.equal(s.editing, null);
  assert.equal(s.formOpen, false);
  assert.equal(s.error, null);
});

test('abort haengt die Listener ab; ein bereits abgebrochenes signal verdrahtet nichts', async () => {
  const c = litDocument.createElement('div');
  litDocument.documentElement.appendChild(c);
  const ac = new AbortController();
  await page.render(c, { signal: ac.signal });
  assert.ok(clickCount(c) > 0);
  ac.abort();
  assert.equal(clickCount(c), 0, 'abort entfernt die Zuhoerer');

  const c2 = litDocument.createElement('div');
  litDocument.documentElement.appendChild(c2);
  const dead = new AbortController();
  dead.abort();
  await page.render(c2, { signal: dead.signal });
  assert.equal(clickCount(c2), 0, 'ein abgebrochenes signal verdrahtet nichts mehr');
});

test('dasselbe Container-Reentry haengt keine doppelten Listener an', async () => {
  const c = litDocument.createElement('div');
  litDocument.documentElement.appendChild(c);
  await page.render(c);
  const first = clickCount(c);
  await page.render(c);
  assert.equal(clickCount(c), first, 'zweites render() auf demselben Container verdoppelt nicht');
  assert.ok(first > 0);
});
