import type { TestHttpResult, TestRequestOptions, TestRequester } from './http-types.ts';

export type { TestHttpResult, TestRequestOptions, TestRequester } from './http-types.ts';

interface FetchableApp {
  fetch(input: Request): Response | Promise<Response>;
}

export interface CreateRequesterOptions {
  baseUrl?: string;
  rawBodyContentType?: string | null;
  cookieName?: string;
}

/** Extracts a single cookie name=value pair from a Set-Cookie header. */
export function extractCookie(headers: Headers, name = 'math_session'): string {
  const raw = headers.get('set-cookie') || '';
  const match = new RegExp(`(${name}=[^;]+)`).exec(raw);
  return match ? match[1] : '';
}

function buildRequestBody(
  options: TestRequestOptions,
  headers: Headers,
  defaultRawContentType: string | null,
): BodyInit | undefined {
  if (options.formData !== undefined) {
    return options.formData;
  }
  if (options.form !== undefined) {
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/x-www-form-urlencoded');
    }
    return new URLSearchParams(options.form).toString();
  }
  if (options.rawBody !== undefined) {
    if (!headers.has('Content-Type') && defaultRawContentType) {
      headers.set('Content-Type', defaultRawContentType);
    }
    return options.rawBody;
  }
  if (options.body !== undefined) {
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return JSON.stringify(options.body);
  }
  return undefined;
}

function parseJsonText(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Shared HTTP requester for in-process Hono app.fetch calls.
 * Supports cookies, bearer/basic auth, JSON bodies, raw bodies, urlencoded
 * forms, multipart FormData, arbitrary headers, binary downloads and JSON/text.
 */
export function createRequester(
  app: FetchableApp,
  options: CreateRequesterOptions = {},
): TestRequester {
  const baseUrl = options.baseUrl ?? 'http://localhost';
  const cookieName = options.cookieName ?? 'math_session';
  const rawBodyContentType = options.rawBodyContentType ?? null;

  async function req<T = any>(
    method: string,
    urlPath: string,
    opts: TestRequestOptions = {},
  ): Promise<TestHttpResult<T>> {
    const headers = new Headers(opts.headers || {});
    if (opts.accept) headers.set('Accept', opts.accept);
    if (opts.userAgent) headers.set('User-Agent', opts.userAgent);
    const body = buildRequestBody(opts, headers, rawBodyContentType);
    if (opts.cookie) headers.set('Cookie', opts.cookie);
    if (opts.bearer) headers.set('Authorization', `Bearer ${opts.bearer}`);
    if (opts.basic) {
      const encoded = Buffer.from(`${opts.basic.clientId}:${opts.basic.clientSecret}`).toString('base64');
      headers.set('Authorization', `Basic ${encoded}`);
    }

    const response = await app.fetch(
      new Request(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body,
      }),
    );

    const setCookieHeader = response.headers.get('set-cookie') || '';
    const nextCookie = extractCookie(response.headers, cookieName) || opts.cookie || '';
    const contentType = response.headers.get('content-type') || '';
    const rawBuffer = Buffer.from(await response.arrayBuffer());
    const text = rawBuffer.toString('utf8');
    const json = parseJsonText(text) as T;

    return {
      status: response.status,
      headers: response.headers,
      response,
      json,
      text,
      buffer: contentType.includes('application/json') ? null : rawBuffer,
      cookie: nextCookie,
      setCookieHeader,
      rawCookie: setCookieHeader,
    };
  }

  return req;
}

function parseMcpJson(text: string): unknown {
  const parsed = parseJsonText(text);
  if (parsed !== null) return parsed;
  const dataLine = text
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .pop();
  return dataLine ? parseJsonText(dataLine) : null;
}

/** Sends a JSON-RPC request to /api/mcp and decodes plain JSON or SSE responses. */
export async function mcpRequest<T = any>(
  req: TestRequester,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<TestHttpResult<T>> {
  const result = await req<T>('POST', '/api/mcp', {
    bearer: token,
    headers: { Accept: 'application/json, text/event-stream' },
    body: {
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    },
  });
  if (result.json === null) {
    return { ...result, json: parseMcpJson(result.text) as T };
  }
  return result;
}

export function createMcpCall(requester: TestRequester) {
  return async function mcpCall<T = any>(
    token: string,
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<TestHttpResult<T>> {
    return mcpRequest<T>(requester, token, method, params);
  };
}

/** Builds a fetch implementation bound to a Hono app with optional default headers. */
export function createAuthorizedFetch(
  app: FetchableApp,
  authHeaders: Record<string, string> = {},
): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {

  return (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    for (const [key, value] of Object.entries(authHeaders)) {
      if (!headers.has(key)) headers.set(key, value);
    }
    const request =
      input instanceof Request
        ? new Request(input, { ...init, headers })
        : new Request(String(input), { ...init, headers });
    return Promise.resolve(app.fetch(request));
  };
}
