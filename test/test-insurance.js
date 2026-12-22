// @ts-nocheck
/**
 * Modul: Versicherungen (FR-02)
 * Zweck: insurance_policies CRUD, Validierung, Sortierung, Status, Filter,
 *        die insurance_expiry-Erinnerung (Anlegen, Aendern, Loeschen, Vorlauf,
 *        Klemmung, Default 30, Idempotenz), Sichtbarkeit und die Modulregister.
 * Ausfuehren: npm run test:insurance
 */
process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const express = (await import('express')).default;
const dbmod = await import('../server/db.js');
const db = dbmod.get();
const { todayKey, shiftDateKey } = await import('../server/utils/timezone.js');
const { default: insuranceRouter } = await import('../server/routes/insurance.js');
const { default: remindersRouter } = await import('../server/routes/reminders.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const { ORIGIN_MODULE } = await import('../server/services/reminder-origins.js');
const { REMINDER_ORIGINS } = await import('../server/services/notifications.js');
const { HOUSEHOLD_CHANNEL_POLICY, PERMISSION_MODULES } = await import('../server/authorize/index.ts');
const { SCOPE_MODULES, moduleForPath } = await import('../server/scopes.js');
const { TOGGLEABLE_MODULES } = await import('../server/settings/values.ts');
const {
  insuranceStatus, sortInsurancePolicies, filterInsurancePolicies,
} = await import('../public/utils/insurance-status.js');

db.prepare("INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'UTC') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();

const OWNER = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('ins-owner', 'Owner', '$2b$12$x', 'member')").run().lastInsertRowid;
const OTHER = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('ins-other', 'Other', '$2b$12$x', 'member')").run().lastInsertRowid;

let actor = OWNER;
const app = express();
app.use(express.json('10mb'));
app.use(defaultEmptyBody);
app.use((req, _res, next) => {
  req.authUserId = actor;
  req.authRole = 'member';
  req.session = { userId: actor, role: 'member' };
  next();
});
app.use('/api/v1/insurance', insuranceRouter);
app.use('/api/v1/reminders', remindersRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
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

/** @param {number} days */
function dateKeyInDays(days) {
  return shiftDateKey(todayKey(db), days);
}

/** @param {number} policyId */
function reminderRows(policyId) {
  return db.prepare("SELECT * FROM reminders WHERE entity_type = 'insurance_expiry' AND entity_id = ? ORDER BY id").all(policyId);
}

/** @param {number} policyId */
function countReminders(policyId) {
  return db.prepare("SELECT COUNT(*) AS c FROM reminders WHERE entity_type = 'insurance_expiry' AND entity_id = ?").get(policyId).c;
}

/** @param {Record<string, unknown>} [extra] */
async function create(extra = {}) {
  const res = await call('POST', '/insurance/policies', { name: 'Hausrat Versicherung', ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.id;
}

// --------------------------------------------------------
// CRUD und Felder
// --------------------------------------------------------

test('POST speichert alle Policy-Felder, GET Liste und Detail geben sie zurueck', async () => {
  const body = {
    name: 'Hausrat Versicherung', policy_number: 'HV-2026-001', insurer: 'Allianz',
    policy_type: 'household', holder_name: 'Anna', insured_name: 'Familie',
    coverage_amount: 50000, premium: 120.5, payment_frequency: 'yearly',
    start_date: dateKeyInDays(-10), end_date: dateKeyInDays(400), renewal_reminder_days: 14,
    note: 'Police im Ordner', visibility: 'family',
  };
  const res = await call('POST', '/insurance/policies', body);
  assert.equal(res.status, 201);
  const row = res.body.data;
  for (const [k, v] of Object.entries(body)) assert.deepEqual(row[k], v, k);
  assert.equal(row.created_by, OWNER);
  assert.ok(row.created_at && row.updated_at);

  const list = await call('GET', '/insurance/policies');
  assert.equal(list.status, 200);
  assert.ok(list.body.data.some((p) => p.id === row.id));
  const single = await call('GET', `/insurance/policies/${row.id}`);
  assert.equal(single.status, 200);
  assert.equal(single.body.data.id, row.id);
});

test('nur name ist Pflicht; alle anderen Felder sind optional', async () => {
  const res = await call('POST', '/insurance/policies', { name: 'Nur Name' });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.name, 'Nur Name');
  assert.equal(res.body.data.policy_number, null);
  assert.equal(res.body.data.end_date, null);
  assert.equal(res.body.data.renewal_reminder_days, 30);
  assert.equal(res.body.data.visibility, 'family');
});

test('PATCH aendert nur die gesendeten Felder', async () => {
  const id = await create({ policy_number: 'P-1' });
  const res = await call('PATCH', `/insurance/policies/${id}`, { insurer: 'AXA', premium: 10 });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.insurer, 'AXA');
  assert.equal(res.body.data.premium, 10);
  assert.equal(res.body.data.policy_number, 'P-1');
});

test('DELETE entfernt die Police; danach 404', async () => {
  const id = await create();
  const res = await call('DELETE', `/insurance/policies/${id}`);
  assert.equal(res.status, 204);
  const after = await call('GET', `/insurance/policies/${id}`);
  assert.equal(after.status, 404);
  assert.equal(after.body.reason, 'insurance_policy_not_found');
});

test('Validierung: name Pflicht, keine negativen Betraege, Tage 0-365, echtes Datum, visibility', async () => {
  assert.equal((await call('POST', '/insurance/policies', {})).status, 400);
  assert.equal((await call('POST', '/insurance/policies', { name: '  ' })).status, 400);
  assert.equal((await call('POST', '/insurance/policies', { name: 'X', coverage_amount: -1 })).status, 400);
  assert.equal((await call('POST', '/insurance/policies', { name: 'X', premium: -0.01 })).status, 400);
  assert.equal((await call('POST', '/insurance/policies', { name: 'X', renewal_reminder_days: 366 })).status, 400);
  assert.equal((await call('POST', '/insurance/policies', { name: 'X', renewal_reminder_days: 1.5 })).status, 400);
  assert.equal((await call('POST', '/insurance/policies', { name: 'X', end_date: '2026-02-30' })).status, 400);
  assert.equal((await call('POST', '/insurance/policies', { name: 'X', visibility: 'all' })).status, 400);
  assert.equal((await call('POST', '/insurance/policies', { name: 'X', document_id: 999999 })).status, 400);
  for (const ok of [0, 365]) {
    assert.equal((await call('POST', '/insurance/policies', { name: `Ok${ok}`, renewal_reminder_days: ok })).status, 201);
  }
});

test('document_id haengt an family_documents und wird beim Loeschen des Dokuments NULL', async () => {
  const docId = db.prepare(`
    INSERT INTO family_documents (name, original_name, mime_type, file_size, content_data, created_by)
    VALUES ('Police.pdf', 'Police.pdf', 'application/pdf', 3, 'abc', ?)
  `).run(OWNER).lastInsertRowid;
  const id = await create({ document_id: docId });
  assert.equal(db.prepare('SELECT document_id FROM insurance_policies WHERE id = ?').get(id).document_id, docId);
  db.prepare('DELETE FROM family_documents WHERE id = ?').run(docId);
  assert.equal(db.prepare('SELECT document_id FROM insurance_policies WHERE id = ?').get(id).document_id, null);
});

test('document_id prueft die Dokument-Sichtbarkeit: ein fremdes privates Dokument ist 400 wie ein fehlendes', async () => {
  const docId = db.prepare(`
    INSERT INTO family_documents (name, original_name, mime_type, file_size, content_data, visibility, created_by)
    VALUES ('Privat.pdf', 'Privat.pdf', 'application/pdf', 3, 'abc', 'private', ?)
  `).run(OTHER).lastInsertRowid;

  actor = OWNER;
  const hidden = await call('POST', '/insurance/policies', { name: 'X', document_id: docId });
  const missing = await call('POST', '/insurance/policies', { name: 'X', document_id: 999999 });
  assert.equal(hidden.status, 400);
  assert.equal(hidden.body.error, missing.body.error, 'eine fremde private ID nennt sich wie eine, die es nicht gibt');
  actor = OTHER;
  const own = await call('POST', '/insurance/policies', { name: 'Y', document_id: docId });
  assert.equal(own.status, 201, 'der Eigentuemer des Dokuments darf es haengen');
  actor = OWNER;
});

// --------------------------------------------------------
// Sortierung, Status, Filter (pure Helfer)
// --------------------------------------------------------

test('Liste sortiert nach end_date aufsteigend, ohne Datum zuletzt', async () => {
  const far = await create({ name: 'Far', end_date: dateKeyInDays(300) });
  const none = await create({ name: 'None' });
  const near = await create({ name: 'Near', end_date: dateKeyInDays(10) });
  const list = await call('GET', '/insurance/policies');
  const ids = list.body.data.map((p) => p.id);
  assert.ok(ids.indexOf(near) < ids.indexOf(far));
  assert.ok(ids.indexOf(far) < ids.indexOf(none), 'ohne end_date steht zuletzt');

  const sorted = sortInsurancePolicies([
    { id: 1, end_date: null }, { id: 2, end_date: '2026-12-31' }, { id: 3, end_date: '2026-01-01' },
  ]).map((p) => p.id);
  assert.deepEqual(sorted, [3, 2, 1]);
});

test('Status: expired / expiring / valid / noEndDate aus end_date und renewal_reminder_days', () => {
  const today = '2026-06-01';
  assert.equal(insuranceStatus({ end_date: '2026-05-31', renewal_reminder_days: 30 }, today), 'expired');
  assert.equal(insuranceStatus({ end_date: '2026-06-20', renewal_reminder_days: 30 }, today), 'expiring');
  assert.equal(insuranceStatus({ end_date: '2026-07-02', renewal_reminder_days: 30 }, today), 'valid');
  assert.equal(insuranceStatus({ end_date: null }, today), 'noEndDate');
  assert.equal(insuranceStatus({ end_date: '2026-06-10', renewal_reminder_days: 5 }, today), 'valid');
  assert.equal(insuranceStatus({ end_date: '2026-06-06', renewal_reminder_days: 5 }, today), 'expiring');
});

test('Filter: Suche ueber die Policy-Nummer, Auswahl nach Versicherer, Art und Status', () => {
  const today = '2026-06-01';
  const rows = [
    { id: 1, name: 'A', policy_number: 'HV-001', insurer: 'Allianz', policy_type: 'household', end_date: '2026-06-20' },
    { id: 2, name: 'B', policy_number: 'KFZ-002', insurer: 'AXA', policy_type: 'car', end_date: '2026-01-01' },
    { id: 3, name: 'C', policy_number: null, insurer: 'Allianz', policy_type: 'car', end_date: null },
  ];
  assert.deepEqual(filterInsurancePolicies(rows, { query: 'kfz' }, today).map((r) => r.id), [2]);
  assert.deepEqual(filterInsurancePolicies(rows, { query: 'HV-0' }, today).map((r) => r.id), [1]);
  assert.deepEqual(filterInsurancePolicies(rows, { insurer: 'Allianz' }, today).map((r) => r.id), [1, 3]);
  assert.deepEqual(filterInsurancePolicies(rows, { policyType: 'car' }, today).map((r) => r.id), [2, 3]);
  assert.deepEqual(filterInsurancePolicies(rows, { status: 'expired' }, today).map((r) => r.id), [2]);
  assert.deepEqual(filterInsurancePolicies(rows, { status: 'noEndDate' }, today).map((r) => r.id), [3]);
});

// --------------------------------------------------------
// insurance_expiry reminder
// --------------------------------------------------------

test('POST mit end_date legt die Erinnerung an: Default 30 Tage, verstrichener Vorlauf wird auf heute 09:00 geklemmt', async () => {
  const id = await create({ end_date: dateKeyInDays(20) });
  const rows = reminderRows(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].created_by, OWNER);
  assert.equal(rows[0].remind_at, `${todayKey(db)}T09:00`);
});

test('eigener Vorlauf: end_date minus renewal_reminder_days, 0 wird respektiert', async () => {
  const a = await create({ end_date: dateKeyInDays(40), renewal_reminder_days: 5 });
  assert.equal(reminderRows(a)[0].remind_at, `${dateKeyInDays(35)}T09:00`);
  const zero = await create({ name: 'Zero', end_date: dateKeyInDays(3), renewal_reminder_days: 0 });
  assert.equal(reminderRows(zero)[0].remind_at, `${dateKeyInDays(3)}T09:00`);
});

test('ein abgelaufenes Datum bekommt keine Erinnerung (das Datum ist der Schalter)', async () => {
  const id = await create({ end_date: dateKeyInDays(-1) });
  assert.equal(countReminders(id), 0);
});

test('PATCH verschiebt die Erinnerung: alt weg, neu da, keine Dublette', async () => {
  const id = await create({ end_date: dateKeyInDays(20) });
  assert.equal(countReminders(id), 1);
  const patched = await call('PATCH', `/insurance/policies/${id}`, { end_date: dateKeyInDays(200) });
  assert.equal(patched.status, 200);
  const rows = reminderRows(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].remind_at, `${dateKeyInDays(170)}T09:00`);
  await call('PATCH', `/insurance/policies/${id}`, { renewal_reminder_days: 10 });
  assert.equal(reminderRows(id)[0].remind_at, `${dateKeyInDays(190)}T09:00`);
  assert.equal(countReminders(id), 1);
});

test('PATCH ohne Aenderung am Ablauf laesst die bestehende Erinnerung stehen (dismissed/pushed_at bleiben)', async () => {
  const id = await create({ end_date: dateKeyInDays(20) });
  const before = reminderRows(id)[0];
  db.prepare("UPDATE reminders SET dismissed = 1, pushed_at = '2026-01-01T00:00:00Z' WHERE id = ?").run(before.id);

  const res = await call('PATCH', `/insurance/policies/${id}`, { note: 'nur eine Notiz' });
  assert.equal(res.status, 200);
  const rows = reminderRows(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, before.id);
  assert.equal(rows[0].dismissed, 1);
  assert.equal(rows[0].pushed_at, '2026-01-01T00:00:00Z');
  assert.equal(rows[0].remind_at, before.remind_at);

  const sameDate = await call('PATCH', `/insurance/policies/${id}`, { end_date: dateKeyInDays(20) });
  assert.equal(sameDate.status, 200);
  assert.equal(reminderRows(id)[0].id, before.id, 'dasselbe Datum legt keine neue Zeile an');
});

test('PATCH null leert end_date und die Erinnerung verschwindet', async () => {
  const id = await create({ end_date: dateKeyInDays(20) });
  assert.equal(countReminders(id), 1);
  const res = await call('PATCH', `/insurance/policies/${id}`, { end_date: null });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.end_date, null);
  assert.equal(countReminders(id), 0);
});

test('DELETE raeumt die Erinnerung mit ab', async () => {
  const id = await create({ end_date: dateKeyInDays(20) });
  assert.equal(countReminders(id), 1);
  assert.equal((await call('DELETE', `/insurance/policies/${id}`)).status, 204);
  assert.equal(countReminders(id), 0);
});

test('GET /reminders/pending loest den Titel der insurance_expiry-Erinnerung auf', async () => {
  const id = await create({ name: 'Kfz Schutz', end_date: dateKeyInDays(20) });
  db.prepare("UPDATE reminders SET remind_at = '2000-01-01T09:00' WHERE entity_type = 'insurance_expiry' AND entity_id = ?").run(id);
  const pending = await call('GET', '/reminders/pending');
  assert.equal(pending.status, 200);
  const row = pending.body.data.find((r) => r.entity_type === 'insurance_expiry' && r.entity_id === id);
  assert.ok(row, 'die faellige Erinnerung fehlt in /pending');
  assert.equal(row.entity_title, 'Kfz Schutz');
});

test('insurance_expiry laesst sich nicht von Hand setzen', async () => {
  const id = await create({ end_date: dateKeyInDays(20) });
  const res = await call('POST', '/reminders', { entity_type: 'insurance_expiry', entity_id: id, remind_at: '2099-01-01T09:00' });
  assert.equal(res.status, 400);
  assert.equal(countReminders(id), 1);
});

test('die neue Herkunft ist in ORIGIN_MODULE, REMINDER_ORIGINS und Haushaltskanal-Policy eingeordnet', () => {
  assert.equal(ORIGIN_MODULE.insurance_expiry, 'insurance');
  assert.deepEqual(REMINDER_ORIGINS.insurance_expiry, { titleKey: 'nav.insurance', url: '/insurance' });
  assert.equal(HOUSEHOLD_CHANNEL_POLICY.insurance_expiry, 'personal');
});

// --------------------------------------------------------
// Sichtbarkeit und Modulregister
// --------------------------------------------------------

test('private Policen sieht nur der Ersteller; family sieht jedes Mitglied', async () => {
  const priv = await create({ name: 'Privat', visibility: 'private' });
  const fam = await create({ name: 'Familie', visibility: 'family' });
  actor = OTHER;
  const seen = (await call('GET', '/insurance/policies')).body.data.map((p) => p.id);
  assert.equal(seen.includes(priv), false);
  assert.equal(seen.includes(fam), true);
  assert.equal((await call('GET', `/insurance/policies/${priv}`)).status, 404);
  actor = OWNER;
});

test('Modulregister: Scope, Permission, Toggleable und Pfadzuordnung kennen insurance', () => {
  assert.ok(SCOPE_MODULES.some((m) => m.key === 'insurance' && m.prefixes.includes('insurance')));
  assert.equal(moduleForPath('/insurance/policies'), 'insurance');
  const perm = PERMISSION_MODULES.find((m) => m.key === 'insurance');
  assert.deepEqual({ ...perm }, { key: 'insurance', labelKey: 'nav.insurance', icon: 'shield', navIds: ['insurance'] });
  assert.ok(TOGGLEABLE_MODULES.includes('insurance'));
});
