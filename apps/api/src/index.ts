import { Hono } from 'hono';
import { createFoundationRoutes, type FoundationOptions } from './routes/foundation.js';
import { health } from './routes/health.js';

export function createApp(options: FoundationOptions = {}) {
  return new Hono().route('/', health).route('/api/v1', createFoundationRoutes(options));
}

export const app = createApp();
export default app;
