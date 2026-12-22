// @ts-nocheck
import { op, jsonBody, idParam, withValidationRefusal } from '../helpers.js';

/** The 404 both the read and the write routes send for an invisible policy. */
const NOT_FOUND = { description: 'Insurance policy not found (`reason: "insurance_policy_not_found"`)' };

const POLICY_ID = idParam('id', 'Insurance policy ID, plain decimal digits.');

const checked = (options) => withValidationRefusal(op(options));

export function insurancePaths() {
  return {
    '/api/v1/insurance/policies': {
      get: op({
        summary: 'List insurance policies',
        tag: 'Insurance',
        description: 'The policies the caller may see: `family` rows and the caller\'s own `private` rows. '
          + 'Sorted by `end_date` ascending with policies without an end date last, then by id. '
          + 'The expiry state (expired, expiring soon, valid, no end date) is derived by the client from '
          + '`end_date` and `renewal_reminder_days`.',
      }),
      post: checked({
        summary: 'Create an insurance policy',
        tag: 'Insurance',
        stateChanging: true,
        requestBody: jsonBody('#/components/schemas/InsurancePolicyCreate'),
        responses: {
          201: {
            description: 'Insurance policy created',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/InsurancePolicyResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
        description: '`name` is the only required field. All other fields are optional; `null` or `""` means none. '
          + 'When `end_date` is set an `insurance_expiry` reminder is created for the creator: '
          + '`end_date` minus `renewal_reminder_days` (0-365, default 30) at 09:00.',
      }),
    },
    '/api/v1/insurance/policies/{id}': {
      get: checked({
        summary: 'Get an insurance policy',
        tag: 'Insurance',
        params: [POLICY_ID],
        responses: {
          200: {
            description: 'Insurance policy',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/InsurancePolicyResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          404: NOT_FOUND,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      patch: checked({
        summary: 'Update an insurance policy',
        tag: 'Insurance',
        params: [POLICY_ID],
        stateChanging: true,
        requestBody: jsonBody('#/components/schemas/InsurancePolicyUpdate'),
        responses: {
          200: {
            description: 'Insurance policy updated',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/InsurancePolicyResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          404: NOT_FOUND,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
        description: 'Partial update: only the fields sent are changed. The `insurance_expiry` reminder follows '
          + '`end_date` and `renewal_reminder_days`; a same-date repeat does not reset `dismissed`/`pushed_at`. '
          + '`null` or `""` clears an optional field; `name` cannot be empty.',
      }),
      delete: checked({
        summary: 'Delete an insurance policy',
        tag: 'Insurance',
        params: [POLICY_ID],
        stateChanging: true,
        responses: {
          204: { description: 'Insurance policy deleted, its reminder removed' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          404: NOT_FOUND,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  };
}
