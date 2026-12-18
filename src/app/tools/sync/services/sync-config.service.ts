import { Injectable } from '@angular/core';
import { environment } from '../../../../environments/environment';

export const SKALD_URL_QUERY_PARAMETER = 'skald';

/**
 * Where the skald-service lives and who this browser tab is.
 * With an empty URL the synchronisation is off and Egon behaves as without it.
 */
@Injectable({
  providedIn: 'root',
})
export class SyncConfigService {
  /** base URL of the skald-service without trailing slash; empty = synchronisation off */
  readonly baseUrl = resolveSkaldUrl(
    environment.skaldUrl,
    window.location.search,
    document.baseURI,
  );

  readonly enabled = this.baseUrl.length > 0;

  /** identifies this browser tab towards the service */
  readonly clientId = createClientId();
}

/** configured URL of a build that is served next to the skald-service: the service answers under the base href */
export const SAME_ORIGIN = '/';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * The query parameter `?skald=<url>` overrides the configured URL; `?skald=` switches the synchronisation off.
 * The override only takes a service on this machine: a link must not be able to point Egon at a foreign server,
 * whose stories and icons would then be drawn here. Anything else falls back to the configured URL.
 */
export function resolveSkaldUrl(
  configuredUrl: string,
  search: string,
  baseUri: string,
): string {
  const configured =
    configuredUrl === SAME_ORIGIN
      ? directoryOf(baseUri)
      : (configuredUrl ?? '').trim().replace(/\/+$/, '');
  const override = new URLSearchParams(search).get(SKALD_URL_QUERY_PARAMETER);
  if (override === null) {
    return configured;
  }
  if (override.trim() === '') {
    return '';
  }
  return localOrigin(override.trim()) ?? configured;
}

/** the directory of the base URI without file name, query and fragment; they must not end up in the service URL */
function directoryOf(baseUri: string): string {
  try {
    const directory = new URL('.', baseUri);
    return (directory.origin + directory.pathname).replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function localOrigin(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    const http = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    return http && LOCAL_HOSTS.includes(parsed.hostname)
      ? parsed.origin
      : undefined;
  } catch {
    return undefined;
  }
}

function createClientId(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // crypto.randomUUID needs a secure context; plain http on another host than localhost has none
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}
