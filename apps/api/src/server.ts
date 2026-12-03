import { serve } from '@hono/node-server';
import app from './app.js';

const publicListener = process.argv.includes('--public');
const hostname = publicListener ? '0.0.0.0' : '127.0.0.1';
const port = publicListener ? Number(process.env.PORT ?? '10000') : 3001;

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer from 1 to 65535.');
}

serve({ fetch: app.fetch, hostname, port }, ({ port: listeningPort }) => {
  console.log(`Kodnexus API listening on http://${hostname}:${listeningPort}`);
});
