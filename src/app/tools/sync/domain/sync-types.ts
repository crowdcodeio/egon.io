import { BusinessObject } from 'src/app/domain/entities/business-object';
import { IconSetExportConfiguration } from 'src/app/domain/entities/icon-set-export-configuration';
import { Scope } from 'src/app/domain/entities/scope';

/** Data types of the skald-service interface (REST + Server-Sent Events). */

export interface SyncElement {
  id: string;
  version: number;
  businessObject: BusinessObject;
}

export interface StoryProperties {
  title: string;
  description: string;
  scope: Scope | null;
}

export interface SyncSnapshot extends StoryProperties {
  storyId: string;
  file?: string;
  revision: number;
  iconSet?: Partial<IconSetExportConfiguration> | null;
  elements: SyncElement[];
}

export interface SyncChange extends StoryProperties {
  storyId: string;
  revision: number;
  /** "mcp" or the clientId of the browser that sent the change */
  origin: string;
  upserts: SyncElement[];
  deletes: string[];
}

export interface SyncUpsert {
  /** 0 = new element */
  baseVersion: number;
  businessObject: BusinessObject;
}

export interface SyncDelete {
  id: string;
  baseVersion: number;
}

export interface SyncChangesRequest extends Partial<StoryProperties> {
  clientId: string;
  storyId: string;
  upserts: SyncUpsert[];
  deletes: SyncDelete[];
}

export type SyncRejectionReason = 'stale' | 'gone' | 'duplicate' | 'invalid';

export interface SyncRejection {
  id: string;
  reason: SyncRejectionReason;
  current: SyncElement | null;
}

export interface SyncChangesResponse {
  revision: number;
  accepted: { id: string; version: number }[];
  rejected: SyncRejection[];
}

export interface SyncRenderRequest {
  requestId: string;
}

export interface SyncCommitResult {
  committed: boolean;
  commitId?: string;
}

export type SyncConnectionState =
  'off' | 'connecting' | 'connected' | 'disconnected';
