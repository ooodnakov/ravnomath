export interface TestRequestOptions {
  body?: unknown;
  rawBody?: string;
  formData?: FormData;
  form?: Record<string, string> | URLSearchParams;
  cookie?: string;
  bearer?: string;
  basic?: { clientId: string; clientSecret: string } | null;
  headers?: Record<string, string>;
  accept?: string;
  userAgent?: string;
}

export interface TestHttpResult<T = any> {
  status: number;
  headers: Headers;
  response: Response;
  json: T;
  text: string;
  buffer: Buffer | null;
  cookie: string;
  setCookieHeader: string;
  rawCookie: string;
}

export interface TestRequester {
  <T = any>(
    method: string,
    urlPath: string,
    options?: TestRequestOptions,
  ): Promise<TestHttpResult<T>>;
}
