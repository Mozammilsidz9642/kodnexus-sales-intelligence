import { Hono } from 'hono';
import {
  createCompanyIntelligenceRoutes,
  type CompanyIntelligenceOptions,
} from './routes/company-intelligence.js';
import { createCrmRoutes } from './routes/crm.js';
import { createDiscoveryRoutes } from './routes/discovery.js';
import { createFoundationRoutes, type FoundationOptions } from './routes/foundation.js';
import { health } from './routes/health.js';
import { invitations } from './routes/invitations.js';
import { createOutreachRoutes } from './routes/outreach.js';
import { createResearchRoutes } from './routes/research.js';
import { workspaces } from './routes/workspaces.js';

export function createApp(options: FoundationOptions & CompanyIntelligenceOptions = {}) {
  return new Hono()
    .route('/', health)
    .route('/api/v1/workspaces', workspaces)
    .route('/api/v1/workspaces/invitations', invitations)
    .route('/api/v1', createFoundationRoutes(options))
    .route('/api/v1', createCompanyIntelligenceRoutes(options))
    .route('/api/v1', createDiscoveryRoutes(options.resolveActor))
    .route('/api/v1', createResearchRoutes(options.resolveActor))
    .route('/api/v1', createCrmRoutes(options.resolveActor))
    .route('/api/v1', createOutreachRoutes(options.resolveActor));
}

export const app = createApp();
export default app;
