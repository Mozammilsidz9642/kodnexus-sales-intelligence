type PagesContext = { request: Request; env: { RENDER_API_ORIGIN?: string } };

const requestHeaders = [
  'accept', 'authorization', 'content-type', 'x-workspace-id', 'x-actor-id', 'x-actor-role',
  'x-target-member-id', 'svix-id', 'svix-timestamp', 'svix-signature',
  'x-outreach-timestamp', 'x-outreach-signature',
];

const responseHeaders = [
  'allow', 'content-disposition', 'content-encoding', 'content-language', 'content-type',
  'retry-after', 'www-authenticate',
];

function selectHeaders(source: Headers, names: readonly string[]): Headers {
  const selected = new Headers();
  for (const name of names) {
    const value = source.get(name);
    if (value !== null) selected.set(name, value);
  }
  return selected;
}

function errorResponse(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status, headers: { 'Cache-Control': 'no-store' } });
}

function renderOrigin(value?: string): URL | undefined {
  try {
    const origin = new URL(value?.trim() ?? '');
    if (origin.protocol === 'https:' && origin.href === `${origin.origin}/`) return origin;
  } catch {
    // An unset or malformed runtime binding is a configuration error.
  }
}

export async function onRequest({ request, env }: PagesContext): Promise<Response> {
  const incoming = new URL(request.url);
  if (incoming.pathname !== '/api/v1' && !incoming.pathname.startsWith('/api/v1/')) {
    return errorResponse(404, 'NOT_FOUND', 'API route not found.');
  }
  const upstream = renderOrigin(env.RENDER_API_ORIGIN);
  if (!upstream || upstream.origin === incoming.origin) {
    return errorResponse(503, 'API_PROXY_NOT_CONFIGURED', 'The API origin is unavailable.');
  }
  // Assign URL components separately so a request path cannot choose the destination host.
  upstream.pathname = incoming.pathname;
  upstream.search = incoming.search;

  try {
    const response = await fetch(upstream, {
      method: request.method, body: request.body, headers: selectHeaders(request.headers, requestHeaders),
      redirect: 'manual', cache: 'no-store',
    });
    if (response.status >= 300 && response.status < 400 && response.status !== 304) {
      return errorResponse(502, 'API_PROXY_REDIRECT', 'The API origin returned an unexpected redirect.');
    }
    const headers = selectHeaders(response.headers, responseHeaders);
    headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  } catch {
    return errorResponse(502, 'API_PROXY_UNAVAILABLE', 'The API origin could not be reached. Try again shortly.');
  }
}
