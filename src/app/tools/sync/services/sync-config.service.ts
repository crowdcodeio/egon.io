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
  );

  readonly enabled = this.baseUrl.length > 0;

  /** identifies this browser tab towards the service */
  readonly clientId = createClientId();
}

/** The query parameter `?skald=<url>` overrides the configured URL; `?skald=` switches the synchronisation off. */
export function resolveSkaldUrl(configuredUrl: string, search: string): string {
  const override = new URLSearchParams(search).get(SKALD_URL_QUERY_PARAMETER);
  return (override ?? configuredUrl ?? '').trim().replace(/\/+$/, '');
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
