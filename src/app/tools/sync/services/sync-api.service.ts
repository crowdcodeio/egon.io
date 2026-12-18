import { inject, Injectable } from '@angular/core';
import { IconSetExportConfiguration } from 'src/app/domain/entities/icon-set-export-configuration';
import {
  SyncChangesRequest,
  SyncChangesResponse,
  SyncCommitResult,
  SyncSnapshot,
} from 'src/app/tools/sync/domain/sync-types';
import { SyncConfigService } from 'src/app/tools/sync/services/sync-config.service';

const STORY_PATH = '/api/v1/story';

/** The story the request was meant for is no longer the open one (HTTP 409). */
export class StoryChangedError extends Error {
  constructor() {
    super('The open story has changed');
  }
}

export class SyncHttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP error ${status}`);
  }
}

/** The REST endpoints of the skald-service. */
@Injectable({
  providedIn: 'root',
})
export class SyncApiService {
  private readonly config = inject(SyncConfigService);

  openEvents(): EventSource {
    return new EventSource(
      `${this.url('/events')}?clientId=${encodeURIComponent(this.config.clientId)}`,
    );
  }

  async getSnapshot(): Promise<SyncSnapshot> {
    const response = await this.send('', { method: 'GET' });
    return response.json();
  }

  async postChanges(request: SyncChangesRequest): Promise<SyncChangesResponse> {
    const response = await this.send('/changes', json('POST', request));
    return response.json();
  }

  async putIconSet(iconSet: IconSetExportConfiguration): Promise<void> {
    await this.send('/icon-set', json('PUT', iconSet));
  }

  async postRendering(requestId: string, png: Blob): Promise<void> {
    await this.send(`/renderings/${encodeURIComponent(requestId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: png,
    });
  }

  async commit(): Promise<SyncCommitResult> {
    const response = await this.send('/commit', { method: 'POST' });
    return response.json();
  }

  private url(path: string): string {
    return this.config.baseUrl + STORY_PATH + path;
  }

  private async send(path: string, init: RequestInit): Promise<Response> {
    const response = await fetch(this.url(path), init);
    if (response.status === 409) {
      throw new StoryChangedError();
    }
    if (!response.ok) {
      throw new SyncHttpError(response.status);
    }
    return response;
  }
}

function json(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}
