/**
 * Module: row visibility of insurance policies (FR-02)
 * Purpose: the one rule for "can this viewer see this insurance policy" -
 *          `family` rows are open to the household, `private` rows belong to
 *          their creator. The SQL fragment for the list read and the row form
 *          for a loaded row; both read the same two columns.
 * Dependencies: catalog.ts for the Database type only. Erasable TS syntax only.
 */

/**
 * WHERE fragment (without a leading AND) for insurance_policies rows the
 * viewer bound as `viewer` sees.
 * @param {string} alias
 * @param {string} [viewer]
 */
export function insuranceVisibleWhere(alias: string, viewer: string = '?'): string {
  return `(${alias}.visibility = 'family' OR ${alias}.created_by = ${viewer})`;
}

/**
 * The row form for a policy the caller has already loaded.
 * @param {{ visibility?: unknown, created_by?: unknown } | null | undefined} row
 * @param {unknown} viewerId
 */
export function insuranceRowVisible(row: { visibility?: unknown, created_by?: unknown } | null | undefined, viewerId: unknown): boolean {
  if (row == null) return false;
  return row.visibility === 'family' || Number(row.created_by) === Number(viewerId);
}

/**
 * A valid visibility input or null. `null`/`''` means the default `family`.
 * @param {unknown} value
 */
export function insuranceVisibilityValue(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return 'family';
  return value === 'private' || value === 'family' ? value as string : null;
}
