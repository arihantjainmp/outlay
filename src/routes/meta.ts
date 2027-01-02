import { Hono } from 'hono';
import type { AppDependencies } from '../deps';
import { ALL_SCOPES, DEFAULT_TOKEN_SCOPES } from '../domain/agent';
import { DEFAULT_OAUTH_SCOPES, OAUTH_SCOPES } from '../domain/oauth';
import type { AppContext } from '../http/types';

export function createMetaRoutes(_deps: AppDependencies = {}): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  /** GET /v1/meta — API discovery, capabilities, and authenticated caller summary. */
  routes.get('/', (c) => {
    const user = c.get('user');
    const env = c.env;
    return c.json({
      data: {
        service: 'outlay',
        apiVersion: 'v1',
        openapiUrl: '/openapi.json',
        baseUrl: new URL(c.req.url).origin,
        auth: {
          schemes: ['bearer', 'session-cookie', 'x-api-key'],
          bearerTypes: ['session', 'api-token'],
          scopes: ALL_SCOPES,
          defaultTokenScopes: DEFAULT_TOKEN_SCOPES,
        },
        agent: {
          mcpEndpoint: '/mcp',
          mcpTransport: 'streamable-http',
          docsUrl: '/llms.txt',
          activityUrl: '/v1/agent/activity',
          connectionsUrl: '/v1/agent/connections',
          oauth: {
            authorizationServerMetadataUrl: '/.well-known/oauth-authorization-server',
            protectedResourceMetadataUrl: '/.well-known/oauth-protected-resource/mcp',
            authorizationEndpoint: '/oauth/authorize',
            tokenEndpoint: '/oauth/token',
            registrationEndpoint: '/oauth/register',
            revocationEndpoint: '/oauth/revoke',
            scopes: OAUTH_SCOPES,
            defaultScopes: DEFAULT_OAUTH_SCOPES,
            pkce: ['S256'],
            dynamicClientRegistration: true,
          },
        },
        user: {
          id: user.id,
          baseCurrency: user.baseCurrency,
          role: user.role,
        },
        capabilities: {
          auth: true,
          categories: true,
          transactions: true,
          budgets: true,
          budgetOverrides: true,
          recurring: true,
          fxRates: true,
          reports: true,
          overview: true,
          smsPipeline: true,
          transactionIdempotency: true,
          messageIdempotency: true,
          search: true,
          agentActivity: true,
          mcp: true,
          scopedTokens: true,
          oauth: true,
          superAdmin: user.role === 'super_admin',
        },
        ai: {
          decisionModel: env.AI_MODEL_DECISION?.trim() || '@cf/cloudflare/clef-2',
          classificationModel: env.AI_MODEL_CLASSIFICATION?.trim() || '@cf/cloudflare/clef-2',
          extractionModel: env.AI_MODEL_EXTRACTION?.trim() || '@cf/cloudflare/clairic',
        },
        limits: {
          maxPageSize: 100,
          maxBodyBytes: 65536,
          maxMessageMetadataBytes: 8192,
          maxIdempotencyKeyLength: 200,
          trendMonthsMax: 24,
        },
      },
    });
  });

  return routes;
}
