// @ts-nocheck
/**
 * Modul: Versicherungen (Insurance) - FR-02
 * Zweck: REST-API fuer die unabhaengigen Haushalts-Policen (insurance_policies):
 *        Liste, Detail, Anlegen, Aendern, Loeschen. Eine Police traegt ihre
 *        eigenen Felder (Nummer, Versicherer, Art, Versicherte, Betraege,
 *        Laufzeit) und optional einen Dokument-Anhang (document_id).
 *
 * Die Erinnerung an den Ablauf (entity_type `insurance_expiry`) wird hier
 * synchron gehalten: Anlegen, Aendern und Loeschen richten sie nach demselben
 * Muster wie medication_expiry (server/routes/health/medications.js) ein.
 */

import express from 'express';
import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import * as v from '../api/formats.ts';
import { validateRequest } from '../api/validate-request.ts';
import { filterVisible, insuranceVisibleWhere, insuranceVisibilityValue } from '../authorize/index.ts';
import { reminderDateBefore, reminderIsInThePast, REMINDER_TIME_SUFFIX } from '../utils/reminder-schedule.js';
import { todayKey } from '../utils/timezone.js';

const router = express.Router();

const RENEWAL_REMINDER_MIN_DAYS = 0;
const RENEWAL_REMINDER_MAX_DAYS = 365;
const RENEWAL_REMINDER_DEFAULT_DAYS = 30;

const MAX_NAME = 200;
const MAX_SHORT = 100;
const MAX_TEXT = 5000;

/** @param {any} req */
function viewerId(req) {
  return Number(req.authUserId || req.session?.userId || 0);
}

/** @param {any} res @param {string[]} errors */
function badRequest(res, errors) {
  return res.status(400).json({ error: errors.join(' '), code: 400 });
}

/**
 * `renewal_reminder_days` is optional: `null`/`""` means the default of 30
 * (the date is the switch, not the lead time). 0-365 only.
 * @param {unknown} value
 * @returns {{ value: number | null | undefined, error: string | null }}
 */
function renewalReminderDaysCheck(value) {
  if (value === undefined) return { value: undefined, error: null };
  if (value === null || value === '') return { value: RENEWAL_REMINDER_DEFAULT_DAYS, error: null };
  const parsed = v.num(value, 'renewal_reminder_days');
  if (parsed.error) return parsed;
  const days = parsed.value;
  if (days === null || !Number.isInteger(days) || days < RENEWAL_REMINDER_MIN_DAYS || days > RENEWAL_REMINDER_MAX_DAYS) {
    return { value: null, error: `renewal_reminder_days must be an integer between ${RENEWAL_REMINDER_MIN_DAYS} and ${RENEWAL_REMINDER_MAX_DAYS}.` };
  }
  return { value: days, error: null };
}

/**
 * `document_id` is an optional attachment: `null`/`""` means none. Any other
 * value must be a document the VIEWER may see (the documents row rule:
 * created_by, visibility family or an explicit family_document_access entry).
 * An invisible id answers the same 400 as a missing one so the field cannot
 * be used to probe someone else's private document.
 * @param {unknown} value
 * @param {number} viewer
 * @returns {{ value: number | null | undefined, error: string | null }}
 */
function documentIdCheck(value, viewer) {
  if (value === undefined) return { value: undefined, error: null };
  if (value === null || value === '') return { value: null, error: null };
  const parsed = v.num(value, 'document_id');
  if (parsed.error) return parsed;
  const id = parsed.value;
  if (id === null || !Number.isInteger(id) || id <= 0) {
    return { value: null, error: 'document_id must be a positive integer.' };
  }
  if (!filterVisible(db.get(), 'documents', [id], viewer).length) {
    return { value: null, error: 'document_id does not reference an existing document.' };
  }
  return { value: id, error: null };
}

/**
 * Erinnerungs-Sync fuer den Ablauf einer Police, nach dem Muster von
 * medication_expiry: steht schon genau EINE Zeile mit dem gewollten Termin,
 * bleibt sie unangetastet (ein PATCH, der nur den Namen aendert, darf
 * dismissed/pushed_at nicht zuruecksetzen). Sonst: erst loeschen, dann neu.
 * Eigentuemer ist `created_by` = die Person, die die Police angelegt hat.
 *
 * Der Vorlauf ist `renewal_reminder_days` (0-365, ohne Angabe 30). Liegt der
 * Termin (`end_date` minus Vorlauf, 09:00) schon in der Vergangenheit, wird er
 * auf den heutigen 09:00 geklemmt; ein bereits abgelaufenes Datum bekommt
 * keine Erinnerung.
 * @param {{ id: number, created_by: number, end_date: string | null, renewal_reminder_days: number | null }} policy
 */
function syncInsuranceExpiryReminder(policy) {
  const database = db.get();
  const existing = database.prepare(`
    SELECT id, remind_at FROM reminders
    WHERE entity_type = 'insurance_expiry' AND entity_id = ?
    ORDER BY id
  `).all(policy.id);

  let remindAt = null;
  if (policy.end_date && policy.created_by) {
    const lead = typeof policy.renewal_reminder_days === 'number' ? policy.renewal_reminder_days : RENEWAL_REMINDER_DEFAULT_DAYS;
    remindAt = reminderDateBefore(policy.end_date, lead);
    if (reminderIsInThePast(remindAt)) {
      const today = todayKey(database);
      remindAt = policy.end_date < today ? null : `${today}${REMINDER_TIME_SUFFIX}`;
    }
  }

  if (remindAt !== null && existing.length === 1 && existing[0].remind_at === remindAt) return;

  database.prepare(`
    DELETE FROM reminders WHERE entity_type = 'insurance_expiry' AND entity_id = ?
  `).run(policy.id);
  if (remindAt === null) return;

  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('insurance_expiry', ?, ?, ?)
  `).run(policy.id, remindAt, policy.created_by);
}

const POLICY_SELECT = `
  SELECT p.*, u.display_name AS creator_name
  FROM insurance_policies p
  LEFT JOIN users u ON u.id = p.created_by
`;

const POLICY_VISIBLE = insuranceVisibleWhere('p', '?');

/**
 * Load one policy the viewer may see, or null.
 * @param {any} database @param {number} id @param {number} viewer
 */
function visiblePolicy(database, id, viewer) {
  return database.prepare(`
    ${POLICY_SELECT}
    WHERE p.id = ? AND ${POLICY_VISIBLE}
  `).get(id, viewer) || null;
}

/** Read one policy by id after a write (already allowed). */
function policyById(id) {
  return db.get().prepare(`${POLICY_SELECT} WHERE p.id = ?`).get(id);
}

/**
 * Liest die gemeinsamen Text-/Datums-/Zahlenfelder aus dem Body. Gibt die
 * geprueften Werte und die Fehlerliste zurueck; `partial` heisst PATCH (nur
 * die tatsaechlich gesendeten Schluessel).
 * @param {any} body
 * @param {boolean} create
 */
function readPolicyFields(body, create, viewer) {
  const errors = [];
  /** @type {Record<string, any>} */
  const fields = {};
  const touched = (key) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;
  const put = (key, result) => {
    if (result.error) { errors.push(result.error); return; }
    if (create || touched(key)) fields[key] = result.value;
  };

  if (create || touched('name')) put('name', v.str(body.name, 'name', { max: MAX_NAME, required: true }));
  put('policy_number', v.str(body.policy_number, 'policy_number', { max: MAX_SHORT, required: false }));
  put('insurer', v.str(body.insurer, 'insurer', { max: MAX_NAME, required: false }));
  put('policy_type', v.str(body.policy_type, 'policy_type', { max: MAX_SHORT, required: false }));
  put('holder_name', v.str(body.holder_name, 'holder_name', { max: MAX_NAME, required: false }));
  put('insured_name', v.str(body.insured_name, 'insured_name', { max: MAX_NAME, required: false }));
  put('payment_frequency', v.str(body.payment_frequency, 'payment_frequency', { max: MAX_SHORT, required: false }));
  put('note', v.str(body.note, 'note', { max: MAX_TEXT, required: false }));
  put('start_date', v.date(body.start_date, 'start_date'));
  put('end_date', v.date(body.end_date, 'end_date'));
  put('coverage_amount', v.num(body.coverage_amount, 'coverage_amount'));
  put('premium', v.num(body.premium, 'premium'));
  for (const key of ['coverage_amount', 'premium']) {
    if (typeof fields[key] === 'number' && fields[key] < 0) {
      errors.push(`${key} must not be negative.`);
      delete fields[key];
    }
  }

  const days = renewalReminderDaysCheck(body.renewal_reminder_days);
  if (days.error) errors.push(days.error);
  else if (days.value !== undefined) fields.renewal_reminder_days = days.value;

  const documentId = documentIdCheck(body.document_id, viewer);
  if (documentId.error) errors.push(documentId.error);
  else if (documentId.value !== undefined) fields.document_id = documentId.value;

  if (body.visibility !== undefined) {
    const visibility = insuranceVisibilityValue(body.visibility);
    if (visibility === null) errors.push('visibility must be one of: private, family.');
    else fields.visibility = visibility;
  }

  return { fields, errors };
}

/**
 * GET /api/v1/insurance/policies
 * Alle sichtbaren Policen: nach undatierter Frist zuletzt, dann end_date
 * aufsteigend, dann id.
 */
router.get('/policies', validateRequest(), (req, res) => {
  const rows = db.get().prepare(`
    ${POLICY_SELECT}
    WHERE ${POLICY_VISIBLE}
    ORDER BY (p.end_date IS NULL), p.end_date ASC, p.id ASC
  `).all(viewerId(req));
  res.json({ data: rows });
});

/**
 * GET /api/v1/insurance/policies/:id
 */
router.get('/policies/:id', validateRequest(), (req, res) => {
  const row = visiblePolicy(db.get(), Number(req.params.id), viewerId(req));
  if (!row) return res.status(404).json({ error: 'Insurance policy not found.', code: 404, reason: 'insurance_policy_not_found' });
  res.json({ data: row });
});

/**
 * POST /api/v1/insurance/policies
 */
router.post('/policies', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const { fields, errors } = readPolicyFields(req.body || {}, true, viewer);
  if (errors.length) return badRequest(res, errors);

  const id = withTx(db.get(), () => {
    const result = db.get().prepare(`
      INSERT INTO insurance_policies (
        name, policy_number, insurer, policy_type, holder_name, insured_name,
        coverage_amount, premium, payment_frequency, start_date, end_date,
        renewal_reminder_days, note, document_id, visibility, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      fields.name, fields.policy_number ?? null, fields.insurer ?? null, fields.policy_type ?? null,
      fields.holder_name ?? null, fields.insured_name ?? null, fields.coverage_amount ?? null,
      fields.premium ?? null, fields.payment_frequency ?? null, fields.start_date ?? null,
      fields.end_date ?? null, fields.renewal_reminder_days ?? RENEWAL_REMINDER_DEFAULT_DAYS,
      fields.note ?? null, fields.document_id ?? null, fields.visibility ?? 'family', viewer,
    );
    syncInsuranceExpiryReminder(db.get().prepare('SELECT * FROM insurance_policies WHERE id = ?').get(result.lastInsertRowid));
    return result.lastInsertRowid;
  });
  res.status(201).json({ data: policyById(id) });
});

/**
 * PATCH /api/v1/insurance/policies/:id
 */
router.patch('/policies/:id', validateRequest(), (req, res) => {
  const id = Number(req.params.id);
  const viewer = viewerId(req);
  const existing = visiblePolicy(db.get(), id, viewer);
  if (!existing) return res.status(404).json({ error: 'Insurance policy not found.', code: 404, reason: 'insurance_policy_not_found' });

  const { fields, errors } = readPolicyFields(req.body || {}, false, viewer);
  if (errors.length) return badRequest(res, errors);

  const keys = Object.keys(fields);
  const updated = withTx(db.get(), () => {
    if (keys.length) {
      const setSql = keys.map((k) => `${k} = ?`).join(', ');
      db.get().prepare(`UPDATE insurance_policies SET ${setSql}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`)
        .run(...keys.map((k) => fields[k]), id);
    } else {
      db.get().prepare("UPDATE insurance_policies SET updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?").run(id);
    }
    const row = db.get().prepare('SELECT * FROM insurance_policies WHERE id = ?').get(id);
    syncInsuranceExpiryReminder(row);
    return row;
  });
  res.json({ data: policyById(updated.id) });
});

/**
 * DELETE /api/v1/insurance/policies/:id
 */
router.delete('/policies/:id', validateRequest(), (req, res) => {
  const id = Number(req.params.id);
  const existing = visiblePolicy(db.get(), id, viewerId(req));
  if (!existing) return res.status(404).json({ error: 'Insurance policy not found.', code: 404, reason: 'insurance_policy_not_found' });

  withTx(db.get(), () => {
    db.get().prepare("DELETE FROM reminders WHERE entity_type = 'insurance_expiry' AND entity_id = ?").run(id);
    db.get().prepare('DELETE FROM insurance_policies WHERE id = ?').run(id);
  });
  res.status(204).end();
});

export default router;
