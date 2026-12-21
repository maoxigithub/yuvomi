/**
 * Modul: Medikament-Ablauf (FR-01)
 * Zweck: expires_on + expiry_reminder_days auf medications, die
 *        medication_expiry-Erinnerung (Anlegen, Aendern, Loeschen, Vorlauf,
 *        Klemmung, Default 30) und die Lesewege /reminders/pending.
 * Ausfuehren: npm run test:medication-expiry
 */
process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHealthApp } from './health-app.js';

const dbmod = await import('../server/db.js');
const db = dbmod.get();
const { todayKey, shiftDateKey } = await import('../server/utils/timezone.js');
const { default: remindersRouter } = await import('../server/routes/reminders.js');
const { ORIGIN_MODULE } = await import('../server/services/reminder-origins.js');
const { REMINDER_ORIGINS } = await import('../server/services/notifications.js');
const { HOUSEHOLD_CHANNEL_POLICY } = await import('../server/authorize/index.ts');

db.prepare("INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'UTC') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();

const OWNER = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('medexp-owner', 'Owner', '$2b$12$x', 'member')").run().lastInsertRowid;
const OTHER = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('medexp-other', 'Other', '$2b$12$x', 'member')").run().lastInsertRowid;

let actor = OWNER;
const app = await createHealthApp({
  jsonLimit: '10mb',
  auth: (req, _res, next) => {
    req.authUserId = actor;
    req.authRole = 'member';
    req.session = { userId: actor, role: 'member' };
    next();
  },
  after: [['/api/v1/reminders', remindersRouter]],
});
const server = http.createServer(app);
await new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(undefined)); });
const addr = server.address();
const port = addr && typeof addr === 'object' ? addr.port : 0;
const base = `http://127.0.0.1:${port}/api/v1`;
test.after(() => server.close());

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 */
async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/**
 * Tagesschluessel `days` Tage nach dem Haushalts-Heute.
 * @param {number} days
 */
function dateKeyInDays(days) {
  return shiftDateKey(todayKey(db), days);
}

/** @param {number} medId */
function reminderRows(medId) {
  return db.prepare("SELECT * FROM reminders WHERE entity_type = 'medication_expiry' AND entity_id = ? ORDER BY id").all(medId);
}

/** @param {number} medId */
function countReminders(medId) {
  return db.prepare("SELECT COUNT(*) AS c FROM reminders WHERE entity_type = 'medication_expiry' AND entity_id = ?").get(medId).c;
}

/** Create a medication and return its id. */
async function create(extra = {}) {
  const res = await call('POST', '/health/medications', { name: 'Vitamin D', ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.id;
}

// --------------------------------------------------------
// Spalten und API
// --------------------------------------------------------

test('POST speichert expires_on und expiry_reminder_days und GET gibt beide zurueck', async () => {
  const date = dateKeyInDays(45);
  const res = await call('POST', '/health/medications', { name: 'Vitamin D', expires_on: date, expiry_reminder_days: 10 });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.expires_on, date);
  assert.equal(res.body.data.expiry_reminder_days, 10);

  const list = await call('GET', '/health/medications');
  const row = list.body.data.find((/** @type {any} */ m) => m.id === res.body.data.id);
  assert.equal(row.expires_on, date);
  assert.equal(row.expiry_reminder_days, 10);
});

test('ohne expires_on: keine Erinnerung (wie bisher)', async () => {
  const id = await create();
  assert.equal(countReminders(id), 0);
  const row = (await call('GET', '/health/medications')).body.data.find((/** @type {any} */ m) => m.id === id);
  assert.equal(row.expires_on, null);
  assert.equal(row.expiry_reminder_days, null);
});

test('POST ohne expiry_reminder_days nutzt die 30 Tage Default und legt eine Erinnerung an', async () => {
  const id = await create({ expires_on: dateKeyInDays(20) });
  const rows = reminderRows(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].created_by, OWNER, 'created_by ist die Person des Medikaments');
  assert.equal(rows[0].remind_at, `${todayKey(db)}T09:00`, 'der verstrichene Vorlauf wird auf heute 09:00 geklemmt');
});

test('expiry_reminder_days: eigener Vorlauf, 0 wird respektiert', async () => {
  const id = await create({ expires_on: dateKeyInDays(40), expiry_reminder_days: 5 });
  assert.equal(reminderRows(id)[0].remind_at, `${dateKeyInDays(35)}T09:00`);

  const zero = await create({ name: 'Zero', expires_on: dateKeyInDays(3), expiry_reminder_days: 0 });
  assert.equal(reminderRows(zero)[0].remind_at, `${dateKeyInDays(3)}T09:00`);
});

test('ein abgelaufenes Datum wird nicht zur Erinnerung (das Datum ist der Schalter)', async () => {
  const id = await create({ expires_on: dateKeyInDays(-1) });
  assert.equal(countReminders(id), 0);
});

test('PATCH verschiebt die Erinnerung: alt weg, neu da, keine Dublette', async () => {
  const id = await create({ expires_on: dateKeyInDays(20) });
  assert.equal(countReminders(id), 1);

  const patched = await call('PATCH', `/health/medications/${id}`, { expires_on: dateKeyInDays(200) });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.data.expires_on, dateKeyInDays(200));
  const rows = reminderRows(id);
  assert.equal(rows.length, 1, 'die alte Zeile darf nicht liegen bleiben');
  assert.equal(rows[0].remind_at, `${dateKeyInDays(170)}T09:00`);

  await call('PATCH', `/health/medications/${id}`, { expiry_reminder_days: 10 });
  assert.equal(reminderRows(id)[0].remind_at, `${dateKeyInDays(190)}T09:00`);
  assert.equal(countReminders(id), 1);
});

test('PATCH ohne Aenderung am Ablauf laesst die bestehende Erinnerung stehen (kein erneutes Pushen)', async () => {
  const id = await create({ expires_on: dateKeyInDays(20) });
  const before = reminderRows(id)[0];
  db.prepare("UPDATE reminders SET dismissed = 1, pushed_at = '2026-01-01T00:00:00Z' WHERE id = ?").run(before.id);

  const res = await call('PATCH', `/health/medications/${id}`, { note: 'nur eine Notiz' });
  assert.equal(res.status, 200);
  const rows = reminderRows(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, before.id, 'dieselbe Zeile, nicht neu angelegt');
  assert.equal(rows[0].dismissed, 1, 'dismissed bleibt stehen');
  assert.equal(rows[0].pushed_at, '2026-01-01T00:00:00Z', 'pushed_at bleibt stehen');
  assert.equal(rows[0].remind_at, before.remind_at);

  const sameDate = await call('PATCH', `/health/medications/${id}`, { expires_on: dateKeyInDays(20) });
  assert.equal(sameDate.status, 200);
  assert.equal(reminderRows(id)[0].id, before.id, 'auch das Neusenden desselben Datums legt keine neue Zeile an');
});

test('PATCH null leert expires_on und der Reminder verschwindet', async () => {
  const id = await create({ expires_on: dateKeyInDays(20) });
  assert.equal(countReminders(id), 1);
  const res = await call('PATCH', `/health/medications/${id}`, { expires_on: null });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.expires_on, null);
  assert.equal(countReminders(id), 0);
});

test('DELETE raeumt die Erinnerung mit ab', async () => {
  const id = await create({ expires_on: dateKeyInDays(20) });
  assert.equal(countReminders(id), 1);
  const res = await call('DELETE', `/health/medications/${id}`);
  assert.equal(res.status, 204);
  assert.equal(countReminders(id), 0);
});

// --------------------------------------------------------
// Validierung
// --------------------------------------------------------

test('expiry_reminder_days nur ganze Zahl 0-365', async () => {
  for (const bad of [-1, 366, 1.5, 'abc', true]) {
    const res = await call('POST', '/health/medications', { name: 'X', expires_on: dateKeyInDays(30), expiry_reminder_days: bad });
    assert.equal(res.status, 400, `POST ${JSON.stringify(bad)} -> ${res.status}`);
  }
  for (const ok of [0, 365]) {
    const res = await call('POST', '/health/medications', { name: `Ok${ok}`, expires_on: dateKeyInDays(400), expiry_reminder_days: ok });
    assert.equal(res.status, 201, `POST ${ok}`);
  }
});

test('expires_on muss ein gueltiger Kalendertag YYYY-MM-DD sein', async () => {
  const bad = await call('POST', '/health/medications', { name: 'X', expires_on: '2026-02-30' });
  assert.equal(bad.status, 400);
  assert.match(JSON.stringify(bad.body), /valid calendar date/);
  const format = await call('POST', '/health/medications', { name: 'X', expires_on: '30.09.2026' });
  assert.equal(format.status, 400);
});

// --------------------------------------------------------
// Neue Herkunft: /reminders/pending, Origine, Policy
// --------------------------------------------------------

test('GET /reminders/pending loest den Titel sowie den Ablauf fuer medication_expiry auf', async () => {
  const id = await create({ expires_on: dateKeyInDays(20) });
  db.prepare("UPDATE reminders SET remind_at = '2000-01-01T09:00' WHERE entity_type = 'medication_expiry' AND entity_id = ?").run(id);
  const pending = await call('GET', '/reminders/pending');
  assert.equal(pending.status, 200);
  const row = pending.body.data.find((/** @type {any} */ r) => r.entity_type === 'medication_expiry' && r.entity_id === id);
  assert.ok(row, 'die faellige Erinnerung fehlt in /pending');
  assert.equal(row.entity_title, 'Vitamin D');
});

test('medication_expiry laesst sich nicht von Hand setzen', async () => {
  const id = await create({ expires_on: dateKeyInDays(20) });
  const res = await call('POST', '/reminders', { entity_type: 'medication_expiry', entity_id: id, remind_at: '2099-01-01T09:00' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /derived from the item itself/);
  assert.equal(countReminders(id), 1);
});

test('andere Mitglieder sehen ein privates Medikament nicht', async () => {
  const id = await create({ expires_on: dateKeyInDays(20) });
  actor = OTHER;
  const seen = (await call('GET', '/health/medications')).body.data.some((/** @type {any} */ m) => m.id === id);
  actor = OWNER;
  assert.equal(seen, false);
});

test('die neue Herkunft ist in ORIGIN_MODULE, REMINDER_ORIGINS und Haushaltskanal-Policy eingeordnet', () => {
  assert.equal(ORIGIN_MODULE.medication_expiry, 'health');
  assert.deepEqual(REMINDER_ORIGINS.medication_expiry, { titleKey: 'health.tabs.meds', url: '/health/meds' });
  assert.equal(HOUSEHOLD_CHANNEL_POLICY.medication_expiry, 'personal');
});
