const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const nullableRef = (name: string) => ({ oneOf: [ref(name), { type: 'null' }] });
const dataEnvelope = (schema: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'object',
  required: ['data'],
  properties: { data: schema, ...extra },
});
const listEnvelope = (schema: unknown, meta: unknown = { type: 'object' }) => ({
  type: 'object',
  required: ['data'],
  properties: {
    data: { type: 'array', items: schema },
    meta,
  },
});
const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: ref('ErrorEnvelope') } },
});
const ok = (schema: unknown, description = 'Success') => ({
  description,
  content: { 'application/json': { schema } },
});
const created = (schema: unknown) => ok(schema, 'Created');
const noContentSchema = { type: 'object' };
const string = (format?: string) => ({ type: 'string', ...(format ? { format } : {}) });
const nullableString = (format?: string) => ({ type: ['string', 'null'], ...(format ? { format } : {}) });
const integer = { type: 'integer' };

const errorResponses = {
  '400': errorResponse('Validation or request error'),
  '401': errorResponse('Authentication required'),
  '403': errorResponse('Insufficient token scope or forbidden'),
  '404': errorResponse('Resource not found'),
  '409': errorResponse('Conflict'),
  '413': errorResponse('Payload too large'),
  '500': errorResponse('Internal server error'),
};

const idParam = (name = 'id') => ({
  name,
  in: 'path',
  required: true,
  schema: string(),
  description: `The ${name} of the resource`,
});

const monthQuery = {
  name: 'month',
  in: 'query',
  required: false,
  schema: string(),
  description: 'Month in YYYY-MM format; defaults to the current UTC month',
};

const pageLimitParams = [
  { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 100 } },
  { name: 'page', in: 'query', required: false, schema: { type: 'integer', minimum: 1 } },
];

const paginationSchema = {
  type: 'object',
  properties: {
    page: { type: 'integer' },
    limit: { type: 'integer' },
    total: { type: 'integer' },
    totalPages: { type: 'integer' },
    hasNext: { type: 'boolean' },
    hasPrevious: { type: 'boolean' },
  },
};

const bearerAuth = [{ bearerAuth: [] }];
const publicSecurity: Array<Record<string, string[]>> = [];

const transactionInputProperties = {
  type: { type: 'string', enum: ['expense', 'refund', 'transfer', 'fee', 'cash_withdrawal'] },
  amount: { oneOf: [{ type: 'string' }, { type: 'number' }] },
  currency: { type: 'string', pattern: '^[A-Za-z]{3}$' },
  merchant: nullableString(),
  transactionDate: { oneOf: [{ type: 'string' }, { type: 'number' }] },
  category: nullableString(),
  reference: nullableString(),
  account: nullableString(),
  cardLast4: nullableString(),
  notes: nullableString(),
  tags: { type: 'array', items: string(), maxItems: 20 },
};

const transactionPatchProperties = { ...transactionInputProperties };

const recurringInputProperties = {
  ...transactionInputProperties,
  type: { type: 'string', enum: ['expense', 'refund', 'transfer', 'fee', 'cash_withdrawal'] },
  frequency: { type: 'string', enum: ['daily', 'weekly', 'monthly', 'yearly'] },
  nextRunDate: { oneOf: [{ type: 'string' }, { type: 'number' }] },
  active: { type: 'boolean' },
};

export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'Outlay API',
    version: '1.0.0',
    description:
      'Outlay is an API-first personal expense tracker on Cloudflare Workers. All dashboard capabilities are available through this API. Amounts are returned both as exact minor-unit integers and decimal strings. Authenticated routes are scoped to the caller; lists are newest-first.',
  },
  servers: [{ url: '/', description: 'Current deployment' }],
  tags: [
    { name: 'System' },
    { name: 'Auth' },
    { name: 'Categories' },
    { name: 'Transactions' },
    { name: 'Budgets' },
    { name: 'FX rates' },
    { name: 'Recurring' },
    { name: 'Reports' },
    { name: 'Search' },
    { name: 'SMS' },
    { name: 'Overview' },
    { name: 'Agent' },
    { name: 'MCP' },
    { name: 'Admin' },
  ],
  security: bearerAuth,
  paths: {
    '/healthz': {
      get: {
        tags: ['System'],
        summary: 'Health check',
        security: publicSecurity,
        responses: { '200': ok(dataEnvelope(ref('Health'))), '500': errorResponse('Internal server error') },
      },
    },
    '/openapi.json': {
      get: {
        tags: ['System'],
        summary: 'OpenAPI 3.1 specification',
        security: publicSecurity,
        responses: { '200': ok({ type: 'object' }) },
      },
    },
    '/v1/meta': {
      get: {
        tags: ['System'],
        summary: 'API discovery and caller capabilities',
        responses: { '200': ok(dataEnvelope(ref('Meta'))), '401': errorResponses['401'] },
      },
    },
    '/v1/auth/config': {
      get: {
        tags: ['Auth'],
        summary: 'Public signup configuration',
        security: publicSecurity,
        responses: {
          '200': ok(
            dataEnvelope({
              type: 'object',
              required: ['signupMode'],
              properties: { signupMode: { type: 'string', enum: ['open', 'invite'] } },
            }),
          ),
        },
      },
    },
    '/v1/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Create an account and start a session',
        security: publicSecurity,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: string('email'),
                  password: { type: 'string', minLength: 8, maxLength: 200 },
                  displayName: { type: 'string', maxLength: 120 },
                  baseCurrency: { type: 'string', pattern: '^[A-Za-z]{3}$', default: 'INR' },
                  inviteToken: { type: 'string', description: 'Required when signup mode is invite or when following an invite link' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            ...created(dataEnvelope(ref('AuthSession'))),
            headers: { 'Set-Cookie': { schema: string(), description: 'HttpOnly session cookie' } },
          },
          '400': errorResponses['400'],
          '403': errorResponse('Signup invite required'),
          '409': errorResponses['409'],
        },
      },
    },
    '/v1/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Log in with email and password',
        security: publicSecurity,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: { email: string('email'), password: string() },
              },
            },
          },
        },
        responses: {
          '200': ok(dataEnvelope(ref('AuthSession'))),
          '400': errorResponses['400'],
          '401': errorResponse('Invalid credentials'),
          '403': errorResponse('Account disabled'),
        },
      },
    },
    '/v1/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Revoke the current session and clear the cookie',
        security: publicSecurity,
        responses: { '200': ok(dataEnvelope({ type: 'object', properties: { loggedOut: { type: 'boolean' } } })) },
      },
    },
    '/v1/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Get the current account',
        responses: { '200': ok(dataEnvelope(ref('User'))), '401': errorResponses['401'] },
      },
      patch: {
        tags: ['Auth'],
        summary: 'Update display name or base currency',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  displayName: nullableString(),
                  baseCurrency: { type: 'string', pattern: '^[A-Za-z]{3}$' },
                },
              },
            },
          },
        },
        responses: { '200': ok(dataEnvelope(ref('User'))), '400': errorResponses['400'], '401': errorResponses['401'] },
      },
    },
    '/v1/auth/tokens': {
      get: {
        tags: ['Auth'],
        summary: 'List API tokens (never raw tokens), paginated',
        parameters: [...pageLimitParams],
        responses: {
          '200': ok({
            type: 'object',
            required: ['data', 'pagination'],
            properties: {
              data: { type: 'array', items: ref('ApiToken') },
              pagination: ref('Pagination'),
            },
          }),
          '401': errorResponses['401'],
        },
      },
      post: {
        tags: ['Auth'],
        summary: 'Create an API token; the raw token is returned once',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: {
                  name: string(),
                  scopes: {
                    type: 'array',
                    items: { type: 'string', enum: ['read', 'write', 'delete', 'admin'] },
                    minItems: 1,
                    uniqueItems: true,
                    description: 'Token scopes; defaults to read + write. admin is a super-scope for token/profile management.',
                  },
                },
              },
            },
          },
        },
        responses: { '201': created(dataEnvelope(ref('ApiTokenCreated'))), '400': errorResponses['400'] },
      },
    },
    '/v1/auth/tokens/{id}': {
      delete: {
        tags: ['Auth'],
        summary: 'Revoke an API token',
        parameters: [idParam()],
        responses: { '200': ok(dataEnvelope(ref('Deleted'))), '404': errorResponses['404'] },
      },
    },
    '/v1/admin/overview': {
      get: {
        tags: ['Admin'],
        summary: 'Account and invite totals for super admins',
        responses: { '200': ok(dataEnvelope({ type: 'object' })), '403': errorResponses['403'] },
      },
    },
    '/v1/admin/users': {
      get: {
        tags: ['Admin'],
        summary: 'List accounts with search, status, and role filters',
        parameters: [
          { name: 'q', in: 'query', required: false, schema: string(), description: 'Search email or display name' },
          { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['active', 'disabled'] } },
          { name: 'role', in: 'query', required: false, schema: { type: 'string', enum: ['user', 'super_admin'] } },
          ...pageLimitParams,
        ],
        responses: {
          '200': ok({
            type: 'object',
            required: ['data', 'pagination'],
            properties: { data: { type: 'array', items: ref('AdminUser') }, pagination: ref('Pagination') },
          }),
          '403': errorResponses['403'],
        },
      },
    },
    '/v1/admin/users/{id}': {
      get: {
        tags: ['Admin'],
        summary: 'Get account metadata and aggregate counts',
        parameters: [idParam()],
        responses: {
          '200': ok(dataEnvelope(ref('AdminUser'))),
          '403': errorResponses['403'],
          '404': errorResponses['404'],
        },
      },
      patch: {
        tags: ['Admin'],
        summary: 'Enable/disable or promote/demote an account',
        parameters: [idParam()],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  disabled: { type: 'boolean' },
                  role: { type: 'string', enum: ['user', 'super_admin'] },
                },
              },
            },
          },
        },
        responses: {
          '200': ok(dataEnvelope(ref('AdminUser'))),
          '400': errorResponses['400'],
          '403': errorResponses['403'],
          '404': errorResponses['404'],
          '409': errorResponse('Cannot modify self or last active super admin'),
        },
      },
    },
    '/v1/admin/invites': {
      get: {
        tags: ['Admin'],
        summary: 'List signup invites (never raw tokens), paginated',
        parameters: [...pageLimitParams],
        responses: {
          '200': ok({
            type: 'object',
            required: ['data', 'pagination'],
            properties: { data: { type: 'array', items: ref('SignupInvite') }, pagination: ref('Pagination') },
          }),
          '403': errorResponses['403'],
        },
      },
      post: {
        tags: ['Admin'],
        summary: 'Create a signup invite; raw token and URL returned once',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  email: string('email'),
                  maxUses: { type: 'integer', minimum: 1, maximum: 100, default: 1 },
                  expiresInDays: { type: 'integer', minimum: 1, maximum: 90, default: 7 },
                },
              },
            },
          },
        },
        responses: {
          '201': created(dataEnvelope(ref('SignupInvite'))),
          '400': errorResponses['400'],
          '403': errorResponses['403'],
        },
      },
    },
    '/v1/admin/invites/{id}': {
      delete: {
        tags: ['Admin'],
        summary: 'Revoke a signup invite',
        parameters: [idParam()],
        responses: {
          '200': ok(dataEnvelope(ref('SignupInvite'))),
          '403': errorResponses['403'],
          '404': errorResponses['404'],
        },
      },
    },
    '/v1/admin/settings': {
      get: {
        tags: ['Admin'],
        summary: 'Get signup settings',
        responses: {
          '200': ok(
            dataEnvelope({
              type: 'object',
              required: ['signupMode'],
              properties: { signupMode: { type: 'string', enum: ['open', 'invite'] } },
            }),
          ),
          '403': errorResponses['403'],
        },
      },
      patch: {
        tags: ['Admin'],
        summary: 'Update signup mode',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['signupMode'],
                properties: { signupMode: { type: 'string', enum: ['open', 'invite'] } },
              },
            },
          },
        },
        responses: {
          '200': ok(
            dataEnvelope({
              type: 'object',
              required: ['signupMode'],
              properties: { signupMode: { type: 'string', enum: ['open', 'invite'] } },
            }),
          ),
          '400': errorResponses['400'],
          '403': errorResponses['403'],
        },
      },
    },
    '/v1/admin/audit': {
      get: {
        tags: ['Admin'],
        summary: 'List admin audit entries, paginated',
        parameters: [...pageLimitParams],
        responses: {
          '200': ok({
            type: 'object',
            required: ['data', 'pagination'],
            properties: { data: { type: 'array', items: ref('AdminAudit') }, pagination: ref('Pagination') },
          }),
          '403': errorResponses['403'],
        },
      },
    },
    '/v1/categories': {
      get: {
        tags: ['Categories'],
        summary: 'List categories, paginated',
        parameters: [...pageLimitParams],
        responses: {
          '200': ok({
            type: 'object',
            required: ['data', 'pagination'],
            properties: {
              data: { type: 'array', items: ref('Category') },
              pagination: ref('Pagination'),
            },
          }),
        },
      },
      post: {
        tags: ['Categories'],
        summary: 'Create a category',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', required: ['name'], properties: { name: string() } },
            },
          },
        },
        responses: {
          '201': created(dataEnvelope(ref('Category'))),
          '400': errorResponses['400'],
          '409': errorResponses['409'],
        },
      },
    },
    '/v1/categories/{id}': {
      get: {
        tags: ['Categories'],
        summary: 'Get a category',
        parameters: [idParam()],
        responses: { '200': ok(dataEnvelope(ref('Category'))), '404': errorResponses['404'] },
      },
      patch: {
        tags: ['Categories'],
        summary: 'Rename a category (cascades slug changes)',
        parameters: [idParam()],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', required: ['name'], properties: { name: string() } },
            },
          },
        },
        responses: {
          '200': ok(dataEnvelope(ref('Category'))),
          '400': errorResponses['400'],
          '404': errorResponses['404'],
          '409': errorResponses['409'],
        },
      },
      delete: {
        tags: ['Categories'],
        summary: 'Delete a category and detach references',
        parameters: [idParam()],
        responses: {
          '200': ok(dataEnvelope(ref('Deleted'))),
          '404': errorResponses['404'],
          '409': errorResponse('System category'),
        },
      },
    },
    '/v1/transactions': {
      get: {
        tags: ['Transactions'],
        summary: 'List/filter/search transactions with keyset pagination',
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['accepted', 'needs_review', 'rejected'] } },
          { name: 'type', in: 'query', schema: { type: 'string', enum: ['expense', 'refund', 'transfer', 'fee', 'cash_withdrawal', 'unknown'] } },
          { name: 'currency', in: 'query', schema: string() },
          { name: 'category', in: 'query', schema: string() },
          { name: 'source', in: 'query', schema: { type: 'string', enum: ['sms', 'manual', 'recurring'] } },
          { name: 'tag', in: 'query', schema: string() },
          { name: 'q', in: 'query', schema: string(), description: 'Text search across merchant, notes, reference, account, category, tags' },
          { name: 'from', in: 'query', schema: string(), description: 'ISO 8601 date/datetime lower bound' },
          { name: 'to', in: 'query', schema: string(), description: 'ISO 8601 date/datetime upper bound' },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          {
            name: 'page',
            in: 'query',
            schema: { type: 'integer', minimum: 1 },
            description: '1-based page number (offset pagination). Cannot be combined with cursor.',
          },
          { name: 'cursor', in: 'query', schema: string(), description: 'Opaque keyset cursor. Cannot be combined with page.' },
        ],
        responses: {
          '200': ok({
            type: 'object',
            required: ['data', 'pagination'],
            properties: {
              data: { type: 'array', items: ref('Transaction') },
              pagination: {
                type: 'object',
                properties: {
                  nextCursor: nullableString(),
                  total: { type: 'integer' },
                  limit: { type: 'integer' },
                  page: { type: 'integer' },
                  totalPages: { type: 'integer' },
                  hasNext: { type: 'boolean' },
                  hasPrevious: { type: 'boolean' },
                },
              },
            },
          }),
          '400': errorResponses['400'],
        },
      },
      post: {
        tags: ['Transactions'],
        summary: 'Create a manual transaction',
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            schema: { type: 'string', minLength: 1, maxLength: 200 },
            description: 'Repeating the same key and payload returns the existing transaction with 200; a different payload returns 409.',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', required: ['amount'], properties: transactionInputProperties },
            },
          },
        },
        responses: {
          '201': created(dataEnvelope(ref('TransactionDetail'))),
          '200': ok(dataEnvelope(ref('TransactionDetail')), 'Idempotent replay'),
          '400': errorResponses['400'],
          '409': errorResponses['409'],
        },
      },
    },
    '/v1/transactions/{id}': {
      get: {
        tags: ['Transactions'],
        summary: 'Get a transaction and optional source SMS',
        parameters: [idParam()],
        responses: { '200': ok(dataEnvelope(ref('TransactionDetail'))), '404': errorResponses['404'] },
      },
      patch: {
        tags: ['Transactions'],
        summary: 'Edit transaction fields',
        parameters: [idParam()],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: transactionPatchProperties, minProperties: 1 },
            },
          },
        },
        responses: {
          '200': ok(dataEnvelope(ref('TransactionDetail'))),
          '400': errorResponses['400'],
          '404': errorResponses['404'],
        },
      },
      delete: {
        tags: ['Transactions'],
        summary: 'Delete a transaction',
        parameters: [idParam()],
        responses: { '200': ok(dataEnvelope(ref('Deleted'))), '404': errorResponses['404'] },
      },
    },
    '/v1/budgets': {
      get: {
        tags: ['Budgets'],
        summary: 'List effective monthly budgets with spend, alerts, and unconverted totals',
        parameters: [monthQuery, ...pageLimitParams],
        responses: {
          '200': ok({
            type: 'object',
            required: ['data', 'meta', 'pagination'],
            properties: {
              data: { type: 'array', items: ref('BudgetReport') },
              pagination: ref('Pagination'),
              meta: ref('BudgetListMeta'),
            },
          }),
        },
      },
      post: {
        tags: ['Budgets'],
        summary: 'Create a recurring monthly category budget',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['category', 'amount'],
                properties: {
                  category: string(),
                  amount: { oneOf: [{ type: 'string' }, { type: 'number' }] },
                  alertThresholdPct: { type: 'integer', minimum: 1, maximum: 100, default: 80 },
                },
              },
            },
          },
        },
        responses: {
          '201': created(dataEnvelope(ref('Budget'))),
          '400': errorResponses['400'],
          '409': errorResponses['409'],
        },
      },
    },
    '/v1/budgets/alerts': {
      get: {
        tags: ['Budgets'],
        summary: 'List budgets at or over their alert threshold, paginated',
        parameters: [monthQuery, ...pageLimitParams],
        responses: {
          '200': ok(
            dataEnvelope({ type: 'array', items: ref('BudgetAlert') }, { pagination: ref('Pagination') }),
          ),
        },
      },
    },
    '/v1/budgets/{id}': {
      get: {
        tags: ['Budgets'],
        summary: 'Get effective budget detail for a month',
        parameters: [idParam(), monthQuery],
        responses: {
          '200': ok(dataEnvelope(ref('BudgetReport'))),
          '400': errorResponses['400'],
          '404': errorResponses['404'],
        },
      },
      patch: {
        tags: ['Budgets'],
        summary: 'Update a budget',
        parameters: [idParam()],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  category: string(),
                  amount: { oneOf: [{ type: 'string' }, { type: 'number' }] },
                  alertThresholdPct: { type: 'integer', minimum: 1, maximum: 100 },
                },
              },
            },
          },
        },
        responses: {
          '200': ok(dataEnvelope(ref('Budget'))),
          '400': errorResponses['400'],
          '404': errorResponses['404'],
          '409': errorResponses['409'],
        },
      },
      delete: {
        tags: ['Budgets'],
        summary: 'Delete a budget and its overrides',
        parameters: [idParam()],
        responses: { '200': ok(dataEnvelope(ref('Deleted'))), '404': errorResponses['404'] },
      },
    },
    '/v1/budgets/{id}/overrides': {
      get: {
        tags: ['Budgets'],
        summary: 'List monthly overrides for a budget, paginated',
        parameters: [idParam(), ...pageLimitParams],
        responses: {
          '200': ok(
            dataEnvelope(
              { type: 'array', items: ref('BudgetOverride') },
              { pagination: ref('Pagination') },
            ),
          ),
          '404': errorResponses['404'],
        },
      },
    },
    '/v1/budgets/{id}/overrides/{month}': {
      put: {
        tags: ['Budgets'],
        summary: 'Set a one-month budget limit override',
        parameters: [idParam(), { name: 'month', in: 'path', required: true, schema: string() }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', required: ['amount'], properties: { amount: { oneOf: [{ type: 'string' }, { type: 'number' }] } } },
            },
          },
        },
        responses: {
          '200': ok(dataEnvelope(ref('BudgetOverride'))),
          '400': errorResponses['400'],
          '404': errorResponses['404'],
        },
      },
      delete: {
        tags: ['Budgets'],
        summary: 'Remove a monthly budget override',
        parameters: [idParam(), { name: 'month', in: 'path', required: true, schema: string() }],
        responses: { '200': ok(dataEnvelope(ref('Deleted'))), '404': errorResponses['404'] },
      },
    },
    '/v1/fx-rates': {
      get: {
        tags: ['FX rates'],
        summary: 'List manual FX rates for the caller base currency, paginated',
        parameters: [...pageLimitParams],
        responses: {
          '200': ok(
            dataEnvelope({ type: 'array', items: ref('FxRate') }, { pagination: ref('Pagination') }),
          ),
        },
      },
    },
    '/v1/fx-rates/{id}': {
      get: {
        tags: ['FX rates'],
        summary: 'Get an FX rate',
        parameters: [idParam()],
        responses: { '200': ok(dataEnvelope(ref('FxRate'))), '404': errorResponses['404'] },
      },
      delete: {
        tags: ['FX rates'],
        summary: 'Delete an FX rate',
        parameters: [idParam()],
        responses: { '200': ok(dataEnvelope(ref('Deleted'))), '404': errorResponses['404'] },
      },
    },
    '/v1/fx-rates/{currency}': {
      put: {
        tags: ['FX rates'],
        summary: 'Upsert 1 unit of quote currency in base currency units',
        parameters: [{ name: 'currency', in: 'path', required: true, schema: string() }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['rate'],
                properties: {
                  rate: { type: 'number', exclusiveMinimum: 0 },
                  effectiveDate: { oneOf: [{ type: 'string' }, { type: 'number' }] },
                },
              },
            },
          },
        },
        responses: {
          '200': ok(dataEnvelope(ref('FxRate'))),
          '201': created(dataEnvelope(ref('FxRate'))),
          '400': errorResponses['400'],
        },
      },
    },
    '/v1/recurring': {
      get: {
        tags: ['Recurring'],
        summary: 'List recurring templates, paginated',
        parameters: [...pageLimitParams],
        responses: {
          '200': ok(
            dataEnvelope({ type: 'array', items: ref('Recurring') }, { pagination: ref('Pagination') }),
          ),
        },
      },
      post: {
        tags: ['Recurring'],
        summary: 'Create a recurring template',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['type', 'amount', 'frequency'],
                properties: recurringInputProperties,
              },
            },
          },
        },
        responses: { '201': created(dataEnvelope(ref('Recurring'))), '400': errorResponses['400'] },
      },
    },
    '/v1/recurring/{id}': {
      get: {
        tags: ['Recurring'],
        summary: 'Get a recurring template',
        parameters: [idParam()],
        responses: { '200': ok(dataEnvelope(ref('Recurring'))), '404': errorResponses['404'] },
      },
      patch: {
        tags: ['Recurring'],
        summary: 'Update a recurring template',
        parameters: [idParam()],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', properties: recurringInputProperties } } },
        },
        responses: {
          '200': ok(dataEnvelope(ref('Recurring'))),
          '400': errorResponses['400'],
          '404': errorResponses['404'],
        },
      },
      delete: {
        tags: ['Recurring'],
        summary: 'Delete a recurring template',
        parameters: [idParam()],
        responses: { '200': ok(dataEnvelope(ref('Deleted'))), '404': errorResponses['404'] },
      },
    },
    '/v1/recurring/run-due': {
      post: {
        tags: ['Recurring'],
        summary: 'Materialize all due occurrences for the caller',
        responses: {
          '200': ok(
            dataEnvelope({ type: 'array', items: ref('Transaction') }, {
              meta: { type: 'object', properties: { created: integer } },
            }),
          ),
        },
      },
    },
    '/v1/recurring/{id}/run': {
      post: {
        tags: ['Recurring'],
        summary: 'Materialize the next occurrence immediately',
        parameters: [idParam()],
        responses: {
          '201': created(dataEnvelope(ref('Transaction'))),
          '404': errorResponses['404'],
          '409': errorResponses['409'],
        },
      },
    },
    '/v1/reports/dashboard': {
      get: {
        tags: ['Reports'],
        summary: 'Visual report dashboard: comparison, trend, budgets, categories, merchants, daily calendar',
        parameters: [
          monthQuery,
          { name: 'months', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 24, default: 6 } },
        ],
        responses: { '200': ok(dataEnvelope(ref('DashboardReport'))), '400': errorResponses['400'] },
      },
    },
    '/v1/reports/monthly': {
      get: {
        tags: ['Reports'],
        summary: 'Monthly spending, category breakdown, budgets, alerts',
        parameters: [monthQuery],
        responses: { '200': ok(dataEnvelope(ref('MonthlyReport'))), '400': errorResponses['400'] },
      },
    },
    '/v1/reports/trend': {
      get: {
        tags: ['Reports'],
        summary: 'Monthly spending trend',
        parameters: [
          { name: 'toMonth', in: 'query', schema: string(), description: 'YYYY-MM; defaults to current month' },
          { name: 'months', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 24, default: 6 } },
        ],
        responses: { '200': ok(listEnvelope(ref('TrendPoint'), ref('TrendMeta'))), '400': errorResponses['400'] },
      },
    },
    '/v1/search': {
      get: {
        tags: ['Search'],
        summary: 'Global search across transactions, messages, and categories',
        parameters: [
          { name: 'q', in: 'query', required: true, schema: string(), description: 'Search text (1–200 characters)' },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 20, default: 8 } },
        ],
        responses: {
          '200': ok(
            dataEnvelope(ref('SearchResults'), {
              meta: { type: 'object', properties: { limit: integer } },
            }),
          ),
          '400': errorResponses['400'],
        },
      },
    },
    '/v1/messages': {
      post: {
        tags: ['SMS'],
        summary: 'Submit an SMS for storage and AI processing',
        parameters: [
          { name: 'sync', in: 'query', schema: { type: 'string', enum: ['true', '1'] }, description: 'Wait for processing to finish' },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['sender', 'body', 'timestamp'],
                properties: {
                  sender: string(),
                  body: string(),
                  timestamp: { oneOf: [{ type: 'string' }, { type: 'number' }] },
                  location: ref('LocationInput'),
                  metadata: { type: 'object', additionalProperties: true },
                  idempotencyKey: string(),
                },
              },
            },
          },
        },
        responses: {
          '201': created(dataEnvelope(ref('MessageDetail'))),
          '202': ok(dataEnvelope(ref('MessageDetail')), 'Queued for processing'),
          '200': ok(dataEnvelope(ref('MessageDetail')), 'Duplicate message returned'),
          '400': errorResponses['400'],
        },
      },
      get: {
        tags: ['SMS'],
        summary: 'List messages with keyset pagination',
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['pending', 'processing', 'completed', 'failed'] } },
          { name: 'outcome', in: 'query', schema: { type: 'string', enum: ['accepted', 'needs_review', 'rejected', 'not_transaction'] } },
          { name: 'sender', in: 'query', schema: string(), description: 'Case-insensitive substring match on sender' },
          { name: 'q', in: 'query', schema: string(), description: 'Case-insensitive search across sender, body, and location' },
          { name: 'from', in: 'query', schema: string(), description: 'Received-at ISO 8601 date/datetime lower bound' },
          { name: 'to', in: 'query', schema: string(), description: 'Received-at ISO 8601 date/datetime upper bound' },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          {
            name: 'page',
            in: 'query',
            schema: { type: 'integer', minimum: 1 },
            description: '1-based page number (offset pagination). Cannot be combined with cursor.',
          },
          { name: 'cursor', in: 'query', schema: string(), description: 'Opaque keyset cursor. Cannot be combined with page.' },
        ],
        responses: {
          '200': ok({
            type: 'object',
            required: ['data', 'pagination'],
            properties: {
              data: { type: 'array', items: ref('Message') },
              pagination: {
                type: 'object',
                properties: {
                  nextCursor: nullableString(),
                  total: { type: 'integer', description: 'Total messages matching the current filters' },
                  limit: { type: 'integer' },
                  page: { type: 'integer', description: 'Present when page-number pagination is used' },
                  totalPages: { type: 'integer' },
                  hasNext: { type: 'boolean' },
                  hasPrevious: { type: 'boolean' },
                },
              },
            },
          }),
          '400': errorResponses['400'],
        },
      },
    },
    '/v1/messages/{id}': {
      get: {
        tags: ['SMS'],
        summary: 'Get raw SMS, current transaction, and latest run',
        parameters: [idParam()],
        responses: { '200': ok(dataEnvelope(ref('MessageDetail'))), '404': errorResponses['404'] },
      },
      delete: {
        tags: ['SMS'],
        summary: 'Delete a message and its pipeline data',
        description:
          'Permanently deletes the raw SMS, its pipeline runs, and any linked SMS-derived transaction. Requires the delete scope for API tokens.',
        parameters: [idParam()],
        responses: {
          '200': ok(
            dataEnvelope({
              type: 'object',
              required: ['id', 'deleted'],
              properties: {
                id: string(),
                deleted: { type: 'boolean' },
                deletedTransactionId: nullableString(),
              },
            }),
          ),
          '404': errorResponses['404'],
        },
      },
    },
    '/v1/messages/{id}/runs': {
      get: {
        tags: ['SMS'],
        summary: 'Get all processing attempts and stage traces',
        parameters: [idParam()],
        responses: { '200': ok(dataEnvelope({ type: 'array', items: ref('Run') })), '404': errorResponses['404'] },
      },
    },
    '/v1/messages/{id}/reprocess': {
      post: {
        tags: ['SMS'],
        summary: 'Reprocess a message',
        parameters: [idParam()],
        responses: {
          '200': ok(dataEnvelope(ref('MessageDetail'))),
          '202': ok(dataEnvelope(ref('MessageDetail')), 'Queued for reprocessing'),
          '404': errorResponses['404'],
          '409': errorResponses['409'],
        },
      },
    },
    '/v1/overview': {
      get: {
        tags: ['Overview'],
        summary: 'Dashboard aggregates and current-month summary',
        responses: { '200': ok(dataEnvelope(ref('Overview'))) },
      },
    },
    '/v1/agent/connections': {
      get: {
        tags: ['Agent'],
        summary: 'List scoped token agents with connection status and usage',
        parameters: [...pageLimitParams],
        responses: {
          '200': ok({
            type: 'object',
            required: ['data', 'pagination', 'meta'],
            properties: {
              data: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: string(),
                    name: string(),
                    tokenPrefix: string(),
                    scopes: { type: 'array', items: { type: 'string' } },
                    status: { type: 'string', enum: ['connected', 'idle', 'ready'] },
                    createdAt: string('date-time'),
                    lastUsedAt: { oneOf: [string('date-time'), { type: 'null' }] },
                    lastActivityAt: { oneOf: [string('date-time'), { type: 'null' }] },
                    mcpCalls: integer,
                    apiCalls: integer,
                    lastTool: nullableString(),
                  },
                },
              },
              pagination: ref('Pagination'),
              meta: { type: 'object' },
            },
          }),
          '401': errorResponses['401'],
          '403': errorResponses['403'],
        },
      },
    },
    '/v1/agent/activity': {
      get: {
        tags: ['Agent'],
        summary: 'List API/MCP agent activity for the caller',
        parameters: [
          { name: 'interface', in: 'query', schema: { type: 'string', enum: ['api', 'mcp'] } },
          ...pageLimitParams,
        ],
        responses: {
          '200': ok({
            type: 'object',
            required: ['data', 'pagination'],
            properties: {
              data: { type: 'array', items: ref('AgentAudit') },
              pagination: ref('Pagination'),
            },
          }),
          '401': errorResponses['401'],
          '403': errorResponses['403'],
        },
      },
    },
    '/mcp': {
      post: {
        tags: ['MCP'],
         summary: 'Remote MCP server (Streamable HTTP, stateless JSON-RPC)',
         description:
           'MCP clients connect here with an OAuth 2.1 access token or scoped Bearer token (session token works locally). Unauthenticated requests return 401 with WWW-Authenticate resource_metadata pointing at OAuth discovery. Tools, resources, and prompts are filtered by token scopes. See /llms.txt and the MCP protocol.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } },
        },
        responses: {
          '200': { description: 'MCP JSON-RPC response', content: { 'application/json': { schema: { type: 'object' } } } },
          '401': errorResponses['401'],
          '403': errorResponses['403'],
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        description:
          'Session token, scoped API token (outlay_...), or OAuth 2.1 access token. API token scopes: read, write, delete, admin; OAuth scopes: read, write, delete. Insufficient scope returns 403 insufficient_scope.',
      },
      oauth2: {
        type: 'oauth2',
        description:
          'OAuth 2.1 authorization code + PKCE S256 for MCP clients. Discovery: /.well-known/oauth-authorization-server; dynamic registration: POST /oauth/register.',
        flows: {
          authorizationCode: {
            authorizationUrl: '/oauth/authorize',
            tokenUrl: '/oauth/token',
            refreshUrl: '/oauth/token',
            scopes: {
              read: 'Read data and MCP read tools',
              write: 'Create/update data and MCP write tools',
              delete: 'Delete data and destructive MCP tools',
            },
          },
        },
      },
      sessionCookie: {
        type: 'apiKey',
        in: 'cookie',
        name: 'outlay_session',
      },
      apiKeyHeader: {
        type: 'apiKey',
        in: 'header',
        name: 'X-API-Key',
        description: 'Legacy single-owner API key if configured',
      },
    },
    schemas: {
      Pagination: paginationSchema,
      ErrorEnvelope: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: { code: string(), message: string(), details: {} },
          },
        },
      },
      Health: {
        type: 'object',
        required: ['status', 'service', 'time'],
        properties: { status: { type: 'string' }, service: { type: 'string' }, time: string('date-time') },
      },
      Meta: {
        type: 'object',
        properties: {
          service: string(),
          apiVersion: string(),
          openapiUrl: string(),
          baseUrl: string(),
          auth: { type: 'object' },
          agent: { type: 'object' },
          user: { type: 'object' },
          capabilities: { type: 'object' },
          ai: { type: 'object' },
          limits: { type: 'object' },
        },
      },
      Deleted: {
        type: 'object',
        required: ['deleted'],
        properties: { id: string(), deleted: { type: 'boolean' }, transactionsUpdated: integer },
      },
      User: {
        type: 'object',
        required: ['id', 'email', 'baseCurrency', 'role', 'createdAt', 'updatedAt'],
        properties: {
          id: string(),
          email: string('email'),
          displayName: nullableString(),
          baseCurrency: string(),
          role: { type: 'string', enum: ['user', 'super_admin'] },
          createdAt: string('date-time'),
          updatedAt: string('date-time'),
        },
      },
      AdminUser: {
        type: 'object',
        required: ['id', 'email', 'role', 'status', 'counts'],
        properties: {
          id: string(),
          email: string('email'),
          displayName: nullableString(),
          baseCurrency: string(),
          role: { type: 'string', enum: ['user', 'super_admin'] },
          disabledAt: nullableString('date-time'),
          status: { type: 'string', enum: ['active', 'disabled'] },
          createdAt: string('date-time'),
          updatedAt: string('date-time'),
          lastSeenAt: nullableString('date-time'),
          counts: {
            type: 'object',
            properties: {
              messages: integer,
              transactions: integer,
              activeTokens: integer,
            },
          },
        },
      },
      SignupInvite: {
        type: 'object',
        required: ['id', 'status', 'maxUses', 'uses', 'expiresAt'],
        properties: {
          id: string(),
          tokenPrefix: string(),
          email: nullableString('email'),
          label: nullableString(),
          maxUses: integer,
          uses: integer,
          status: { type: 'string', enum: ['active', 'used', 'expired', 'revoked'] },
          expiresAt: string('date-time'),
          revokedAt: nullableString('date-time'),
          lastUsedAt: nullableString('date-time'),
          createdByEmail: nullableString('email'),
          createdAt: string('date-time'),
          token: string(),
          inviteUrl: string(),
        },
      },
      AdminAudit: {
        type: 'object',
        required: ['id', 'actorEmail', 'action', 'createdAt'],
        properties: {
          id: string(),
          actorEmail: string('email'),
          action: string(),
          targetType: nullableString(),
          targetId: nullableString(),
          detail: { type: 'object' },
          createdAt: string('date-time'),
        },
      },
      AuthSession: {
        type: 'object',
        required: ['user', 'token', 'expiresAt'],
        properties: { user: ref('User'), token: string(), expiresAt: string('date-time') },
      },
      ApiToken: {
        type: 'object',
        properties: {
          id: string(),
          name: string(),
          tokenPrefix: string(),
          scopes: { type: 'array', items: { type: 'string', enum: ['read', 'write', 'delete', 'admin'] } },
          lastUsedAt: { oneOf: [string('date-time'), { type: 'null' }] },
          createdAt: string('date-time'),
        },
      },
      AgentAudit: {
        type: 'object',
        properties: {
          id: string(),
          interface: { type: 'string', enum: ['api', 'mcp'] },
          action: string(),
          toolName: nullableString(),
          method: nullableString(),
          path: nullableString(),
          status: integer,
          errorCode: nullableString(),
          durationMs: { type: ['integer', 'null'] },
          tokenId: nullableString(),
          tokenName: nullableString(),
          detail: { type: 'object', additionalProperties: true },
          createdAt: string('date-time'),
        },
      },
      ApiTokenCreated: {
        allOf: [
          ref('ApiToken'),
          { type: 'object', required: ['token'], properties: { token: string() } },
        ],
      },
      Category: {
        type: 'object',
        required: ['id', 'name', 'slug', 'isSystem', 'source'],
        properties: {
          id: string(),
          name: string(),
          slug: string(),
          isSystem: { type: 'boolean' },
          source: string(),
          createdAt: string('date-time'),
          updatedAt: string('date-time'),
        },
      },
      SearchResults: {
        type: 'object',
        properties: {
          query: string(),
          transactions: { type: 'array', items: ref('Transaction') },
          messages: { type: 'array', items: ref('Message') },
          categories: { type: 'array', items: ref('Category') },
        },
      },
      Transaction: {
        type: 'object',
        properties: {
          id: string(),
          messageId: nullableString(),
          source: { type: 'string', enum: ['sms', 'manual', 'recurring'] },
          recurringId: nullableString(),
          type: { type: 'string' },
          status: { type: 'string', enum: ['accepted', 'needs_review', 'rejected'] },
          amountMinor: { type: ['integer', 'null'] },
          currency: string(),
          amount: nullableString(),
          merchant: nullableString(),
          transactionDate: string('date-time'),
          account: nullableString(),
          cardLast4: nullableString(),
          direction: { type: ['string', 'null'], enum: ['debit', 'credit', null] },
          category: nullableString(),
          reference: nullableString(),
          balanceMinor: { type: ['integer', 'null'] },
          balance: nullableString(),
          notes: nullableString(),
          tags: { type: 'array', items: string() },
          confidence: { type: 'number' },
          validationFlags: { type: 'array', items: string() },
          details: { type: 'object', additionalProperties: true },
          createdAt: string('date-time'),
          updatedAt: string('date-time'),
        },
      },
      TransactionDetail: {
        allOf: [ref('Transaction'), { type: 'object', properties: { sourceMessage: nullableRef('Message') } }],
      },
      Budget: {
        type: 'object',
        properties: {
          id: string(),
          categorySlug: string(),
          amountMinor: integer,
          amount: string(),
          alertThresholdPct: integer,
          createdAt: string('date-time'),
          updatedAt: string('date-time'),
        },
      },
      BudgetReport: {
        type: 'object',
        properties: {
          id: string(),
          categorySlug: string(),
          categoryName: nullableString(),
          amountMinor: integer,
          amount: string(),
          isOverride: { type: 'boolean' },
          alertThresholdPct: integer,
          spentMinor: integer,
          spent: string(),
          remainingMinor: integer,
          remaining: string(),
          percentUsed: { type: 'number' },
          status: { type: 'string', enum: ['ok', 'warning', 'exceeded'] },
        },
      },
      BudgetOverride: {
        type: 'object',
        properties: {
          budgetId: string(),
          month: string(),
          amountMinor: integer,
          amount: string(),
          createdAt: string('date-time'),
          updatedAt: string('date-time'),
        },
      },
      BudgetAlert: {
        type: 'object',
        properties: {
          budgetId: string(),
          categorySlug: string(),
          categoryName: nullableString(),
          status: { type: 'string', enum: ['warning', 'exceeded'] },
          percentUsed: { type: 'number' },
          spentMinor: integer,
          amountMinor: integer,
          remainingMinor: integer,
          message: string(),
        },
      },
      BudgetListMeta: {
        type: 'object',
        properties: {
          month: string(),
          baseCurrency: string(),
          totalBudgetMinor: integer,
          totalBudget: string(),
          totalSpentMinor: integer,
          totalSpent: string(),
          totalRemainingMinor: integer,
          totalRemaining: string(),
          alerts: { type: 'array', items: ref('BudgetAlert') },
          unconverted: { type: 'array', items: ref('UnconvertedTransaction') },
        },
      },
      UnconvertedTransaction: {
        type: 'object',
        properties: { transactionId: string(), currency: string(), amountMinor: integer, transactionDate: string('date-time') },
      },
      FxRate: {
        type: 'object',
        properties: {
          id: string(),
          baseCurrency: string(),
          quoteCurrency: string(),
          rate: { type: 'number' },
          effectiveDate: string('date-time'),
          createdAt: string('date-time'),
          updatedAt: string('date-time'),
        },
      },
      Recurring: {
        type: 'object',
        properties: {
          id: string(),
          type: string(),
          amountMinor: integer,
          amount: string(),
          currency: string(),
          merchant: nullableString(),
          category: nullableString(),
          notes: nullableString(),
          tags: { type: 'array', items: string() },
          account: nullableString(),
          cardLast4: nullableString(),
          reference: nullableString(),
          frequency: { type: 'string', enum: ['daily', 'weekly', 'monthly', 'yearly'] },
          nextRunAt: string('date-time'),
          lastRunAt: { oneOf: [string('date-time'), { type: 'null' }] },
          active: { type: 'boolean' },
          createdAt: string('date-time'),
          updatedAt: string('date-time'),
        },
      },
      MonthlyReport: {
        type: 'object',
        properties: {
          month: string(),
          baseCurrency: string(),
          spendingMinor: integer,
          spending: string(),
          transactionCount: integer,
          budgetMinor: integer,
          budget: string(),
          budgetSpentMinor: integer,
          budgetSpent: string(),
          budgetRemainingMinor: integer,
          budgetRemaining: string(),
          byCategory: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                category: nullableString(),
                categoryName: string(),
                spendingMinor: integer,
                spending: string(),
                count: integer,
              },
            },
          },
          budgets: { type: 'array', items: ref('BudgetReport') },
          alerts: { type: 'array', items: ref('BudgetAlert') },
          unconverted: { type: 'array', items: ref('UnconvertedTransaction') },
        },
      },
      DashboardReport: {
        type: 'object',
        properties: {
          month: string(),
          previousMonth: string(),
          baseCurrency: string(),
          elapsedDays: integer,
          daysInMonth: integer,
          availableMonths: { type: 'array', items: string() },
          summary: {
            type: 'object',
            properties: {
              spendingMinor: integer,
              spending: string(),
              previousSpendingMinor: integer,
              previousSpending: string(),
              changeMinor: integer,
              changePct: { oneOf: [{ type: 'number' }, { type: 'null' }] },
              averagePerDayMinor: integer,
              averagePerDay: string(),
              transactionCount: integer,
              averageTransactionMinor: integer,
              averageTransaction: string(),
              budgetMinor: integer,
              budget: string(),
              budgetSpentMinor: integer,
              budgetSpent: string(),
              budgetRemainingMinor: integer,
              budgetRemaining: string(),
              budgetPercentUsed: { type: 'number' },
              budgetCount: integer,
              unbudgetedMinor: integer,
              unbudgeted: string(),
              unbudgetedCount: integer,
              largestCategory: {
                oneOf: [
                  {
                    type: 'object',
                    properties: {
                      category: nullableString(),
                      categoryName: string(),
                      spendingMinor: integer,
                      spending: string(),
                    },
                  },
                  { type: 'null' },
                ],
              },
            },
          },
          byCategory: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                category: nullableString(),
                categoryName: string(),
                spendingMinor: integer,
                spending: string(),
                count: integer,
                sharePct: { type: 'number' },
                previousSpendingMinor: integer,
                previousSpending: string(),
                changeMinor: integer,
                changePct: { oneOf: [{ type: 'number' }, { type: 'null' }] },
                averageMinor: integer,
                average: string(),
              },
            },
          },
          budgets: { type: 'array', items: ref('BudgetReport') },
          alerts: { type: 'array', items: ref('BudgetAlert') },
          merchants: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                merchant: string(),
                spendingMinor: integer,
                spending: string(),
                count: integer,
                sharePct: { type: 'number' },
              },
            },
          },
          merchantCount: integer,
          daily: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                date: string(),
                spendingMinor: integer,
                spending: string(),
                count: integer,
              },
            },
          },
          trend: { type: 'array', items: ref('TrendPoint') },
          unconverted: { type: 'array', items: ref('UnconvertedTransaction') },
        },
      },
      TrendPoint: {
        type: 'object',
        properties: {
          month: string(),
          spendingMinor: integer,
          spending: string(),
          budgetMinor: integer,
          budget: string(),
          transactionCount: integer,
        },
      },
      TrendMeta: {
        type: 'object',
        properties: { toMonth: string(), months: integer, baseCurrency: string() },
      },
      LocationInput: {
        oneOf: [
          string(),
          {
            type: 'object',
            required: ['latitude', 'longitude'],
            additionalProperties: false,
            properties: {
              latitude: { oneOf: [{ type: 'number' }, { type: 'string' }], description: 'Decimal degrees, -90 to 90' },
              longitude: { oneOf: [{ type: 'number' }, { type: 'string' }], description: 'Decimal degrees, -180 to 180' },
              altitude: { oneOf: [{ type: 'number' }, { type: 'string' }, { type: 'null' }], description: 'Metres' },
              name: nullableString(),
              street: nullableString(),
              city: nullableString(),
              state: nullableString(),
              postalCode: nullableString(),
              country: nullableString(),
              label: nullableString(),
            },
          },
        ],
        description:
          'A location label or structured location details. Structured latitude/longitude may be numbers or numeric strings, matching iOS Shortcuts Get Details of Locations output.',
      },
      MessageLocation: {
        type: 'object',
        required: ['latitude', 'longitude'],
        properties: {
          latitude: { type: 'number' },
          longitude: { type: 'number' },
          altitude: { type: 'number' },
          name: string(),
          street: string(),
          city: string(),
          state: string(),
          postalCode: string(),
          country: string(),
        },
      },
      Message: {
        type: 'object',
        properties: {
          id: string(),
          sender: string(),
          body: string(),
          receivedAt: string('date-time'),
          location: nullableString(),
          locationDetails: nullableRef('MessageLocation'),
          metadata: { type: ['object', 'null'], additionalProperties: true },
          status: { type: 'string', enum: ['pending', 'processing', 'completed', 'failed'] },
          outcome: { type: ['string', 'null'] },
          attempts: integer,
          lastError: nullableString(),
          createdAt: string('date-time'),
          updatedAt: string('date-time'),
          processedAt: { oneOf: [string('date-time'), { type: 'null' }] },
        },
      },
      MessageDetail: {
        allOf: [
          ref('Message'),
          {
            type: 'object',
            properties: {
              transaction: nullableRef('Transaction'),
              latestRun: nullableRef('Run'),
            },
          },
        ],
      },
      Run: {
        type: 'object',
        properties: {
          id: string(),
          messageId: string(),
          attempt: integer,
          status: string(),
          stageTrace: { type: 'array', items: { type: 'object' } },
          result: { type: ['object', 'null'] },
          error: nullableString(),
          startedAt: string('date-time'),
          finishedAt: { oneOf: [string('date-time'), { type: 'null' }] },
        },
      },
      Overview: {
        type: 'object',
        properties: {
          user: ref('User'),
          month: string(),
          messages: { type: 'object' },
          transactions: { type: 'object' },
          monthly: { type: ['object', 'null'] },
        },
      },
      NoContent: noContentSchema,
    },
  },
} as const;
