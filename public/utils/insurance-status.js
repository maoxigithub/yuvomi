/**
 * Module: Insurance status helpers (FR-02)
 * Purpose: pure helpers for the insurance list: expiry state (expired /
 *          expiring / valid / no end date), the default lead time of the
 *          renewal reminder, sorting by end date (no end date last) and the
 *          client-side filters (search policy number, insurer, type, status).
 * Dependencies: none - DOM-free and importable in node.
 */

/** Vorlauf der Erneuerungserinnerung ohne eigene Angabe (FR-02). */
const INSURANCE_REMINDER_DEFAULT_DAYS = 30;

/**
 * Tage bis zum `end_date` (negativ = abgelaufen), oder null ohne Datum.
 * @param {string | null | undefined} endDate
 * @param {string} todayKey - `YYYY-MM-DD`
 * @returns {number | null}
 */
function insuranceDaysLeft(endDate, todayKey) {
  if (!endDate) return null;
  const end = Date.parse(`${endDate}T00:00:00Z`);
  const today = Date.parse(`${todayKey}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(today)) return null;
  return Math.round((end - today) / 86_400_000);
}

/**
 * Ablauf-Status einer Police: 'expired' | 'expiring' | 'valid' | 'noEndDate'.
 * "Bald" heisst innerhalb des eigenen Vorlaufs (`renewal_reminder_days`, ohne
 * Angabe 30) - dieselbe Zahl, aus der die Erinnerung ihren Termin rechnet.
 * @param {{ end_date?: string | null, renewal_reminder_days?: number | null }} policy
 * @param {string} todayKey
 * @returns {'expired' | 'expiring' | 'valid' | 'noEndDate'}
 */
export function insuranceStatus(policy, todayKey) {
  if (!policy?.end_date) return 'noEndDate';
  const days = insuranceDaysLeft(policy.end_date, todayKey);
  if (days === null) return 'noEndDate';
  const lead = typeof policy.renewal_reminder_days === 'number'
    ? policy.renewal_reminder_days
    : INSURANCE_REMINDER_DEFAULT_DAYS;
  if (days < 0) return 'expired';
  if (days <= lead) return 'expiring';
  return 'valid';
}

/**
 * Kopie der Liste in Anzeigereihenfolge: `end_date` aufsteigend, ohne
 * Enddatum zuletzt, dann id aufsteigend.
 * @param {Array<any>} policies
 */
export function sortInsurancePolicies(policies) {
  return [...(policies || [])].sort((a, b) => {
    const ae = a?.end_date || '';
    const be = b?.end_date || '';
    if (ae && be) return ae.localeCompare(be) || (a.id - b.id);
    if (ae) return -1;
    if (be) return 1;
    return (a.id || 0) - (b.id || 0);
  });
}

/**
 * Clientseitige Filter der Liste (FR-02): Suche ueber die Policy-Nummer,
 * Auswahl nach Versicherer, Policeart und Status.
 * @param {Array<any>} policies
 * @param {{ query?: string, insurer?: string, policyType?: string, status?: string }} filters
 * @param {string} todayKey
 */
export function filterInsurancePolicies(policies, filters = {}, todayKey = '') {
  const query = String(filters.query || '').trim().toLowerCase();
  const insurer = String(filters.insurer || '');
  const policyType = String(filters.policyType || '');
  const status = String(filters.status || '');
  return (policies || []).filter((p) => {
    if (query && !`${p.policy_number || ''} ${p.name || ''}`.toLowerCase().includes(query)) return false;
    if (insurer && (p.insurer || '') !== insurer) return false;
    if (policyType && (p.policy_type || '') !== policyType) return false;
    if (status && insuranceStatus(p, todayKey) !== status) return false;
    return true;
  });
}
