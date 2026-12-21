/**
 * Page: Insurance (FR-02)
 * Purpose: the independent household insurance module - a list of policies
 *          sorted by expiry date (no end date last) with the state 已过期 /
 *          即将到期 / 有效 / 无到期日, client-side filter by insurer, policy
 *          type and state, search by policy number, and a create/edit form
 *          for all policy fields (optional document attachment included).
 *
 * Entry of the page: render() and __test.
 */

import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { t } from '/i18n.js';
import { api } from '/api.js';
import { draw } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.js';
import { confirmModal, reportFieldErrors } from '/components/modal.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { todayKey } from '/shared/date.js';
import { amountAttrs } from '/utils/amount-attrs.ts';
import { amountFieldError } from '/utils/amount-field.js';
import { parseAmountInput, usableCurrency } from '/utils/money.js';
import {
  filterInsurancePolicies,
  insuranceStatus,
  sortInsurancePolicies,
} from '/utils/insurance-status.js';

type InsurancePolicy = {
  id: number;
  name: string;
  policy_number: string | null;
  insurer: string | null;
  policy_type: string | null;
  holder_name: string | null;
  insured_name: string | null;
  coverage_amount: number | null;
  premium: number | null;
  payment_frequency: string | null;
  start_date: string | null;
  end_date: string | null;
  renewal_reminder_days: number | null;
  note: string | null;
  document_id: number | null;
  visibility: string;
  created_by: number;
  created_at: string;
  updated_at: string;
};

const state = {
  policies: [] as InsurancePolicy[],
  loading: true,
  error: null as string | null,
  query: '',
  insurer: '',
  policyType: '',
  status: '',
  editing: null as InsurancePolicy | null,
  formOpen: false,
};

let root: HTMLElement | null = null;
const wiredContainers = new WeakSet<HTMLElement>();
let unbindCurrent: (() => void) | null = null;

function resetState() {
  state.policies = [];
  state.loading = true;
  state.error = null;
  state.query = '';
  state.insurer = '';
  state.policyType = '';
  state.status = '';
  state.editing = null;
  state.formOpen = false;
}

const STATUS_LABEL = {
  expired: 'insurance.status.expired',
  expiring: 'insurance.status.expiring',
  valid: 'insurance.status.valid',
  noEndDate: 'insurance.status.noEndDate',
} as const;

/** @param {unknown} value */
function statusKey(policy: any, today: string) {
  return insuranceStatus(policy, today);
}

function statusLabel(key: string) {
  return t((STATUS_LABEL as Record<string, string>)[key] || 'insurance.status.noEndDate');
}

function distinctValues(policies: InsurancePolicy[], field: 'insurer' | 'policy_type') {
  return [...new Set(policies.map((p) => p[field]).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b));
}

function listTemplate() {
  const today = todayKey();
  const filtered = sortInsurancePolicies(
    filterInsurancePolicies(state.policies, {
      query: state.query, insurer: state.insurer, policyType: state.policyType, status: state.status,
    }, today),
  );
  if (state.loading) return html`<p class="insurance-empty">${t('common.loading')}</p>`;
  if (state.error) return html`<p class="insurance-empty">${state.error}</p>`;
  if (!filtered.length) {
    return html`<p class="insurance-empty">${state.policies.length ? t('insurance.noResults') : t('insurance.empty')}</p>`;
  }
  return html`${filtered.map((p) => {
    const st = statusKey(p, today);
    return html`
      <article class="insurance-card" data-id=${p.id}>
        <div class="insurance-card__head">
          <h2 class="insurance-card__name">${p.name}</h2>
          <span class="insurance-status insurance-status--${st}">${statusLabel(st)}</span>
        </div>
        <dl class="insurance-card__fields">
          ${p.policy_number ? html`<div><dt>${t('insurance.field.policyNumber')}</dt><dd>${p.policy_number}</dd></div>` : nothing}
          ${p.insurer ? html`<div><dt>${t('insurance.field.insurer')}</dt><dd>${p.insurer}</dd></div>` : nothing}
          ${p.policy_type ? html`<div><dt>${t('insurance.field.policyType')}</dt><dd>${p.policy_type}</dd></div>` : nothing}
          ${p.holder_name ? html`<div><dt>${t('insurance.field.holderName')}</dt><dd>${p.holder_name}</dd></div>` : nothing}
          ${p.insured_name ? html`<div><dt>${t('insurance.field.insuredName')}</dt><dd>${p.insured_name}</dd></div>` : nothing}
          ${p.coverage_amount != null ? html`<div><dt>${t('insurance.field.coverageAmount')}</dt><dd>${p.coverage_amount}</dd></div>` : nothing}
          ${p.premium != null ? html`<div><dt>${t('insurance.field.premium')}</dt><dd>${p.premium}</dd></div>` : nothing}
          ${p.payment_frequency ? html`<div><dt>${t('insurance.field.paymentFrequency')}</dt><dd>${p.payment_frequency}</dd></div>` : nothing}
          ${p.start_date ? html`<div><dt>${t('insurance.field.startDate')}</dt><dd>${p.start_date}</dd></div>` : nothing}
          ${p.end_date ? html`<div><dt>${t('insurance.field.endDate')}</dt><dd>${p.end_date}</dd></div>` : nothing}
          <div><dt>${t('insurance.field.renewalReminderDays')}</dt><dd>${p.renewal_reminder_days ?? 30}</dd></div>
          ${p.note ? html`<div><dt>${t('insurance.field.note')}</dt><dd>${p.note}</dd></div>` : nothing}
          ${p.document_id != null ? html`<div><dt>${t('insurance.field.document')}</dt><dd>#${p.document_id}</dd></div>` : nothing}
        </dl>
        <div class="insurance-card__actions">
          <button type="button" class="btn btn--secondary" data-action="edit" data-id=${p.id}>${t('common.edit')}</button>
          <button type="button" class="btn btn--danger" data-action="delete" data-id=${p.id}>${t('common.delete')}</button>
        </div>
      </article>`;
  })}`;
}

function fieldTemplate(labelKey: string, input: any) {
  return html`<label class="insurance-field"><span class="insurance-field__label">${t(labelKey)}</span>${input}</label>`;
}

function formTemplate() {
  const p = state.editing;
  const value = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  const currency = usableCurrency('');
  return html`
    <form class="insurance-form" id="insurance-form" novalidate>
      <h2 class="insurance-form__title">${p && p.id ? t('insurance.edit') : t('insurance.add')}</h2>
      <div class="insurance-form__grid">
        ${fieldTemplate('insurance.field.name', html`<input class="form-input" name="name" id="insurance-name" type="text" required .value=${live(value(p?.name))} />`)}
        ${fieldTemplate('insurance.field.policyNumber', html`<input class="form-input" name="policy_number" type="text" .value=${live(value(p?.policy_number))} />`)}
        ${fieldTemplate('insurance.field.insurer', html`<input class="form-input" name="insurer" type="text" .value=${live(value(p?.insurer))} />`)}
        ${fieldTemplate('insurance.field.policyType', html`<input class="form-input" name="policy_type" type="text" .value=${live(value(p?.policy_type))} />`)}
        ${fieldTemplate('insurance.field.holderName', html`<input class="form-input" name="holder_name" type="text" .value=${live(value(p?.holder_name))} />`)}
        ${fieldTemplate('insurance.field.insuredName', html`<input class="form-input" name="insured_name" type="text" .value=${live(value(p?.insured_name))} />`)}
        ${fieldTemplate('insurance.field.coverageAmount', html`<input class="form-input" name="coverage_amount" ${amountAttrs(currency, p?.coverage_amount)} />`)}
        ${fieldTemplate('insurance.field.premium', html`<input class="form-input" name="premium" ${amountAttrs(currency, p?.premium)} />`)}
        ${fieldTemplate('insurance.field.paymentFrequency', html`<input class="form-input" name="payment_frequency" type="text" .value=${live(value(p?.payment_frequency))} />`)}
        ${fieldTemplate('insurance.field.startDate', html`<yuvomi-datepicker id="insurance-start-date" name="start_date" type="date" label="${t('insurance.field.startDate')}" value="${value(p?.start_date)}"></yuvomi-datepicker>`)}
        ${fieldTemplate('insurance.field.endDate', html`<yuvomi-datepicker id="insurance-end-date" name="end_date" type="date" label="${t('insurance.field.endDate')}" value="${value(p?.end_date)}"></yuvomi-datepicker>`)}
        ${fieldTemplate('insurance.field.renewalReminderDays', html`<input class="form-input" name="renewal_reminder_days" type="number" step="1" min="0" max="365" placeholder="30" .value=${live(value(p?.renewal_reminder_days))} />`)}
        ${fieldTemplate('common.visibility.label', html`<select class="form-input insurance-select" name="visibility" id="insurance-visibility">
          <option value="family" ?selected=${p?.visibility !== 'private'}>${t('common.visibility.all')}</option>
          <option value="private" ?selected=${p?.visibility === 'private'}>${t('common.visibility.private')}</option>
        </select>`)}
        ${fieldTemplate('insurance.field.document', html`<input class="form-input" name="document_id" type="number" step="1" min="1" aria-describedby="insurance-document-help" .value=${live(value(p?.document_id))} /><span class="insurance-field__help" id="insurance-document-help">${t('insurance.field.documentHelp')}</span>`)}
        ${fieldTemplate('insurance.field.note', html`<textarea class="form-input" name="note" rows="3" .value=${live(p?.note ?? '')}></textarea>`)}
      </div>
      <div class="insurance-form__actions">
        <button type="submit" class="btn btn--primary">${t('common.save')}</button>
        <button type="button" class="btn btn--secondary" data-action="cancel">${t('common.cancel')}</button>
      </div>
    </form>`;
}

function pageTemplate() {
  const insurers = distinctValues(state.policies, 'insurer');
  const types = distinctValues(state.policies, 'policy_type');
  const statuses = ['expired', 'expiring', 'valid', 'noEndDate'];
  return html`
    <div class="insurance-page app-page app-page--reading" data-composition="reading">
      <div class="insurance-head">
        <h1 class="insurance-title">${t('insurance.title')}</h1>
        <button type="button" class="btn btn--primary" data-action="new">${t('insurance.add')}</button>
      </div>
      <div class="insurance-toolbar">
        <input class="form-input insurance-search" id="insurance-search" type="text" autocomplete="off"
          aria-label=${t('insurance.search')} placeholder=${t('insurance.search')} .value=${live(state.query)} />
        <select class="form-input insurance-select" id="insurance-filter-insurer" aria-label=${t('insurance.filter.insurer')}>
          <option value="">${t('insurance.filter.insurer')}: ${t('insurance.all')}</option>
          ${insurers.map((v) => html`<option value=${v} ?selected=${state.insurer === v}>${v}</option>`)}
        </select>
        <select class="form-input insurance-select" id="insurance-filter-type" aria-label=${t('insurance.filter.type')}>
          <option value="">${t('insurance.filter.type')}: ${t('insurance.all')}</option>
          ${types.map((v) => html`<option value=${v} ?selected=${state.policyType === v}>${v}</option>`)}
        </select>
        <select class="form-input insurance-select" id="insurance-filter-status" aria-label=${t('insurance.filter.status')}>
          <option value="">${t('insurance.filter.status')}: ${t('insurance.all')}</option>
          ${statuses.map((s) => html`<option value=${s} ?selected=${state.status === s}>${statusLabel(s)}</option>`)}
        </select>
      </div>
      <div id="insurance-list" class="insurance-list"></div>
      <div id="insurance-form-host"></div>
    </div>`;
}

function redrawList() {
  const host = root?.querySelector('#insurance-list');
  if (host) draw(host, listTemplate());
}

function redrawForm() {
  const host = root?.querySelector('#insurance-form-host');
  if (!host) return;
  if (!state.formOpen) draw(host, nothing);
  else draw(host, formTemplate());
}

function redrawPage() {
  if (!root) return;
  draw(root, pageTemplate());
  redrawList();
  redrawForm();
}

async function loadPolicies() {
  state.loading = true;
  state.error = null;
  redrawList();
  try {
    const res = await api.get('/insurance/policies');
    state.policies = Array.isArray(res?.data) ? res.data : [];
  } catch {
    state.error = t('insurance.loadError');
  } finally {
    state.loading = false;
  }
  redrawPage();
}

async function saveForm(form: HTMLFormElement) {
  const data = new FormData(form);
  const text = (key: string) => String(data.get(key) ?? '').trim();
  const numOrNull = (key: string) => (text(key) === '' ? null : Number(text(key)));
  const currency = usableCurrency('');
  const amountField = (key: string) => form.querySelector<HTMLInputElement>(`input[name="${key}"]`);
  const amountOrNull = (key: string) => (text(key) === '' ? null : parseAmountInput(text(key)));
  // D1: "1.200" wird am Feld benannt statt still zu 1,2 zu werden; ein
  // unangetasteter Bestandswert bleibt speicherbar. Die Route nimmt Zahlen/null.
  const editing = state.editing;
  if (reportFieldErrors([
    amountFieldError(amountField('coverage_amount'), currency, { sign: 'nonNegative', original: editing?.coverage_amount ?? null }),
    amountFieldError(amountField('premium'), currency, { sign: 'nonNegative', original: editing?.premium ?? null }),
  ])) return;
  // Der Kanon-Datepicker ist form-associated und liefert ISO per name; sein
  // .value bleibt der verlaessliche Weg, auch wenn das Element noch nicht
  // aufgebaut ist (FormData kennt es dann nicht).
  const dateOrNull = (key: string) => {
    const picker = form.querySelector<HTMLElement & { value?: string }>(`yuvomi-datepicker[name="${key}"]`);
    return (picker?.value ?? text(key)).trim() || null;
  };
  const body: Record<string, unknown> = {
    name: text('name'),
    policy_number: text('policy_number') || null,
    insurer: text('insurer') || null,
    policy_type: text('policy_type') || null,
    holder_name: text('holder_name') || null,
    insured_name: text('insured_name') || null,
    coverage_amount: amountOrNull('coverage_amount'),
    premium: amountOrNull('premium'),
    payment_frequency: text('payment_frequency') || null,
    start_date: dateOrNull('start_date'),
    end_date: dateOrNull('end_date'),
    renewal_reminder_days: numOrNull('renewal_reminder_days'),
    note: text('note') || null,
    document_id: numOrNull('document_id'),
    visibility: text('visibility') || 'family',
  };
  try {
    if (editing && editing.id) await api.patch(`/insurance/policies/${editing.id}`, body);
    else await api.post('/insurance/policies', body);
  } catch {
    showToast(t('insurance.saveFailed'), 'danger');
    return;
  }
  state.formOpen = false;
  state.editing = null;
  await reloadAfterSave(() => loadPolicies());
  showToast(t('common.savedNamed', { name: String(body.name || '') }), 'success');
}

async function deletePolicy(id: number) {
  const ok = await confirmModal(t('insurance.deleteConfirm'));
  if (!ok) return;
  try {
    await api.delete(`/insurance/policies/${id}`);
  } catch {
    showToast(t('insurance.deleteFailed'), 'danger');
    return;
  }
  await reloadAfterSave(() => loadPolicies());
  showToast(t('insurance.deleted'), 'success');
}

function onClick(event: Event) {
  const target = event.target as HTMLElement | null;
  const button = target?.closest<HTMLElement>('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  if (action === 'new') {
    state.editing = null;
    state.formOpen = true;
    redrawForm();
  } else if (action === 'edit') {
    const id = Number(button.dataset.id);
    state.editing = state.policies.find((p) => p.id === id) || null;
    state.formOpen = true;
    redrawForm();
  } else if (action === 'delete') {
    void deletePolicy(Number(button.dataset.id));
  } else if (action === 'cancel') {
    state.formOpen = false;
    state.editing = null;
    redrawForm();
  }
}

function onInput(event: Event) {
  const target = event.target as HTMLInputElement | null;
  if (target?.id === 'insurance-search') {
    state.query = target.value;
    redrawList();
  }
}

function onChange(event: Event) {
  const target = event.target as HTMLSelectElement | null;
  if (!target) return;
  if (target.id === 'insurance-filter-insurer') state.insurer = target.value;
  else if (target.id === 'insurance-filter-type') state.policyType = target.value;
  else if (target.id === 'insurance-filter-status') state.status = target.value;
  else return;
  redrawList();
}

function onSubmit(event: Event) {
  event.preventDefault();
  const form = event.target as HTMLFormElement;
  if (form?.id === 'insurance-form') void saveForm(form);
}

/**
 * Bind the page listeners to THIS container. The router builds a fresh
 * pageWrapper for every navigation, so a module-level flag would leave every
 * later visit unwired. The WeakSet remembers the containers that are wired
 * right now (not forever), and a signal abort unbinds them so the old
 * container cannot answer after the page has been left.
 * @param {HTMLElement} container
 * @param {AbortSignal} [signal]
 * @returns {() => void} the unbind function
 */
function wire(container: HTMLElement, signal?: AbortSignal) {
  if (wiredContainers.has(container)) return () => {};
  if (unbindCurrent) unbindCurrent();
  const controller = new AbortController();
  container.addEventListener('click', onClick, { signal: controller.signal });
  container.addEventListener('input', onInput, { signal: controller.signal });
  container.addEventListener('change', onChange, { signal: controller.signal });
  container.addEventListener('submit', onSubmit, { signal: controller.signal });
  wiredContainers.add(container);
  const cleanup = () => {
    controller.abort();
    wiredContainers.delete(container);
    if (unbindCurrent === cleanup) unbindCurrent = null;
  };
  unbindCurrent = cleanup;
  if (signal) {
    if (signal.aborted) cleanup();
    else signal.addEventListener('abort', cleanup, { once: true });
  }
  return cleanup;
}

export async function render(container: HTMLElement, { signal }: { signal?: AbortSignal } = {}) {
  if (signal?.aborted) return;
  resetState();
  if (root !== container) unbindCurrent?.();
  root = container;
  wire(container, signal);
  if (signal) signal.addEventListener('abort', () => { if (root === container) root = null; }, { once: true });
  redrawPage();
  await loadPolicies();
  if (signal?.aborted) return;
}

export const __test = { state, statusKey, statusLabel, listTemplate, formTemplate, pageTemplate, wire, resetState, wiredContainers };
