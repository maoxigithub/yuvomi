/**
 * Module: OpenAPI component schemas - insurance (FR-02)
 * Purpose: the request and response schemas of the independent insurance
 *          module (insurance_policies), composed into the document by
 *          server/openapi/schemas.js.
 */

const nullableText = (maxLength: number, description: string) => ({
  type: ['string', 'null'], maxLength, description,
});

const POLICY_FIELDS = {
  name: { type: 'string', maxLength: 200, description: 'The policy name; required, empty after trimming is refused.' },
  policy_number: nullableText(100, 'The policy number; `null` or `""` means none.'),
  insurer: nullableText(200, 'The insurance company; `null` or `""` means none.'),
  policy_type: nullableText(100, 'The kind of policy (car, health, life ...); `null` or `""` means none.'),
  holder_name: nullableText(200, 'The policy holder; `null` or `""` means none.'),
  insured_name: nullableText(200, 'The insured person; `null` or `""` means none.'),
  coverage_amount: { type: ['number', 'null'], minimum: 0, description: 'The coverage amount; not negative. `null` means none.' },
  premium: { type: ['number', 'null'], minimum: 0, description: 'The premium; not negative. `null` means none.' },
  payment_frequency: nullableText(100, 'The payment frequency (monthly, yearly ...); `null` or `""` means none.'),
  start_date: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: '`YYYY-MM-DD`; `null` or `""` means none.' },
  end_date: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: '`YYYY-MM-DD`; `null` or `""` means none.' },
  renewal_reminder_days: { type: ['integer', 'null'], minimum: 0, maximum: 365, description: 'Days before `end_date` to remind, 0-365; `null` or left out: the default of 30.' },
  note: nullableText(5000, 'Free note; `null` or `""` means none.'),
  document_id: { type: ['integer', 'null'], minimum: 1, description: 'Optional attachment: a family_documents id; `null` means none.' },
  visibility: { type: ['string', 'null'], enum: ['private', 'family', null], description: '`private` or `family`; `null` or left out: `family`.' },
};

export const insuranceSchemas = {
  InsurancePolicy: {
    type: 'object',
    required: ['id', 'name', 'visibility', 'created_by'],
    properties: {
      id: { type: 'integer' },
      ...POLICY_FIELDS,
      created_by: { type: 'integer' },
      creator_name: { type: ['string', 'null'] },
      created_at: { type: 'string' },
      updated_at: { type: 'string' },
    },
  },
  InsurancePolicyCreate: {
    type: 'object',
    required: ['name'],
    properties: POLICY_FIELDS,
  },
  InsurancePolicyUpdate: {
    type: 'object',
    properties: POLICY_FIELDS,
  },
  InsurancePolicyListResponse: {
    type: 'object',
    required: ['data'],
    properties: { data: { type: 'array', items: { $ref: '#/components/schemas/InsurancePolicy' } } },
  },
  InsurancePolicyResponse: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/InsurancePolicy' } },
  },
};
