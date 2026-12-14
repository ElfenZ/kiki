import { parseProviderModels } from './parseProviderModels';
import { validateProviderCredential } from './provider-error';
import type { DiscoveredModel } from './refreshProviderModels';

export interface DraftProviderProbe {
  readonly type: string;
  readonly baseUrl: string;
  readonly apiKey: string;
}

export type DraftProviderProbeResult =
  | { readonly ok: true; readonly models: string[]; readonly details: DiscoveredModel[] }
  | {
      readonly ok: false;
      readonly error: {
        readonly kind: 'network' | 'unauthorized' | 'endpoint' | 'other';
        readonly message: string;
        readonly status?: number;
      };
    };

export async function probeProviderModels(draft: DraftProviderProbe): Promise<DraftProviderProbeResult> {
  const key = draft.apiKey.trim();
  const credential = validateProviderCredential(draft.apiKey);
  if (!credential.ok && /[\u0000-\u001F\u007F]/.test(draft.apiKey)) {
    return { ok: false, error: { kind: 'other', message: credential.reason ?? 'Invalid provider credential.' } };
  }
  let url: URL;
  try {
    url = new URL(draft.baseUrl.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username !== '' || url.password !== '') {
      throw new TypeError('Invalid endpoint');
    }
  } catch {
    return { ok: false, error: { kind: 'endpoint', message: 'Enter an absolute HTTP(S) provider endpoint without URL credentials.' } };
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (draft.type === 'anthropic') {
    if (key !== '') headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
  } else if (key !== '') {
    headers['Authorization'] = `Bearer ${key}`;
  }
  const basePath = url.pathname.replace(/\/+$/, '');
  url.pathname = `${basePath}/models`;
  const signal = AbortSignal.timeout(15_000);
  const primary = await probeModelsUrl(url, headers, signal);
  if (primary.ok || primary.error.kind !== 'endpoint' || basePath.endsWith('/v1')) return primary;

  const alternateUrl = new URL(url);
  alternateUrl.pathname = `${basePath}/v1/models`;
  const alternate = await probeModelsUrl(alternateUrl, headers, signal);
  if (!alternate.ok && (alternate.error.kind === 'network' ||
    (alternate.error.kind === 'endpoint' && alternate.error.status !== undefined && primary.error.status === undefined))) {
    return primary;
  }
  return alternate;
}

async function probeModelsUrl(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<DraftProviderProbeResult> {
  let response: Response;
  try {
    response = await fetch(url, { headers, redirect: 'error', signal });
  } catch {
    return { ok: false, error: { kind: 'network', message: 'Could not reach the provider endpoint (or the request timed out).' } };
  }
  if (!response.ok) {
    const status = response.status;
    return {
      ok: false,
      error: status === 401 || status === 403
        ? { kind: 'unauthorized', status, message: `Provider rejected the credentials (HTTP ${status}).` }
        : status === 404
          ? { kind: 'endpoint', status, message: 'Provider models endpoint was not found (HTTP 404).' }
          : status === 405
            ? { kind: 'endpoint', status, message: 'Provider models endpoint does not accept GET (HTTP 405).' }
            : { kind: 'other', status, message: `Provider models request failed (HTTP ${status}).` },
    };
  }
  const nonJson = { ok: false, error: { kind: 'endpoint', message: 'Provider endpoint did not return a JSON model list.' } } as const;
  const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
    await response.body?.cancel().catch(() => undefined);
    return nonJson;
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) return nonJson;
    return { ok: false, error: { kind: 'network', message: 'Could not read the provider response (or the request timed out).' } };
  }
  try {
    const details = parseProviderModels(payload);
    if (details.length === 0) throw new TypeError('Empty models list.');
    return { ok: true, models: details.map((entry) => entry.remoteId), details };
  } catch {
    return { ok: false, error: { kind: 'other', message: 'Provider returned an invalid or empty models list.' } };
  }
}
