export function redactSecrets(text: string, secrets: readonly (string | undefined | null)[]): string {
  let out = String(text);
  for (const secret of secrets) {
    if (typeof secret !== 'string' || !secret) continue;
    out = out.split(secret).join('[redacted]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) out = out.split(encoded).join('[redacted]');
  }
  out = out.replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [redacted]');
  out = out.replace(/([?&](?:key|token|access_token|sig|X-Amz-Signature)=)[^&\s]+/gi, '$1[redacted]');
  out = out.replace(/(\/\/)[^/@\s]+@/g, '$1[redacted]@');
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[redacted-email]');
  return out;
}

export function displayEndpoint(rawEndpoint: string): string {
  try {
    const url = new URL(rawEndpoint);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return '[endpoint]';
  }
}
