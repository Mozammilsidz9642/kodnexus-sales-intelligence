import { Hono } from 'hono';
import {
  createCompanyIntelligenceRoutes,
  type CompanyIntelligenceOptions,
} from './routes/company-intelligence.js';
import { createFoundationRoutes, type FoundationOptions } from './routes/foundation.js';
import { health } from './routes/health.js';

export function createApp(options: FoundationOptions & CompanyIntelligenceOptions = {}) {
  return new Hono()
    .route('/', health)
    .route('/api/v1', createFoundationRoutes(options))
    .route('/api/v1', createCompanyIntelligenceRoutes(options));
}

export const app = createApp();
export default app;
