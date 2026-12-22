import { BusinessObject } from 'src/app/domain/entities/business-object';
import { Scope } from 'src/app/domain/entities/scope';
import {
  fingerprint,
  toPlainBusinessObject,
} from 'src/app/tools/sync/domain/story-diff';
import {
  StoryProperties,
  SyncChange,
  SyncChangesRequest,
  SyncChangesResponse,
  SyncElement,
  SyncRejection,
  SyncSnapshot,
} from 'src/app/tools/sync/domain/sync-types';

/** What a change from the server means for the drawing. */
export interface AppliedChange {
  /** elements that are newer than what was known */
  upserts: SyncElement[];
  /** ids that were known and are gone now */
  deletes: string[];
  propertiesChanged: boolean;
}

/** What the rejections of a request mean for the drawing. */
export interface ResolvedRejections {
  /** the story to draw: the local story with the rejected elements set back */
  story: BusinessObject[];
  /** ids the server called invalid and that stay on the canvas; they must not be sent again unchanged */
  suppressed: Map<string, string>;
}

/**
 * The state of the open story as last known from the server: per id the businessObject and its version, plus title,
 * description and scope. Local changes are found by comparing the canvas with this state.
 */
export class KnownStory {
  storyId = '';
  revision = 0;
  title = '';
  description = '';
  scope: Scope | null = null;

  private readonly elementsById = new Map<string, SyncElement>();

  get elements(): ReadonlyMap<string, SyncElement> {
    return this.elementsById;
  }

  get properties(): StoryProperties {
    return {
      title: this.title,
      description: this.description,
      scope: this.scope,
    };
  }

  /** The known businessObjects as deep copies, safe to hand to the modeler. */
  businessObjects(): BusinessObject[] {
    return [...this.elementsById.values()].map((element) =>
      toPlainBusinessObject(element.businessObject),
    );
  }

  applySnapshot(snapshot: SyncSnapshot): void {
    this.storyId = snapshot.storyId;
    this.revision = snapshot.revision;
    this.setProperties(snapshot);
    this.elementsById.clear();
    (snapshot.elements ?? []).forEach((element) => this.set(element));
  }

  /**
   * Takes over a change. Elements whose version is not newer than the known one are skipped: that is the case for
   * the echo of an own request, whose answer was already processed.
   */
  applyChange(change: SyncChange): AppliedChange {
    const upserts = (change.upserts ?? []).filter((element) => {
      const known = this.elementsById.get(element.id);
      return !known || known.version < element.version;
    });
    upserts.forEach((element) => this.set(element));

    const deletes = (change.deletes ?? []).filter((id) =>
      this.elementsById.delete(id),
    );

    const propertiesChanged =
      fingerprintOfProperties(change) !==
      fingerprintOfProperties(this.properties);
    this.setProperties(change);
    this.revision = Math.max(this.revision, change.revision ?? 0);

    return { upserts, deletes, propertiesChanged };
  }

  /** Takes over the versions of the elements the server accepted, with the content that was sent. */
  applyAccepted(
    request: SyncChangesRequest,
    response: SyncChangesResponse,
  ): void {
    const sent = new Map<string, BusinessObject>(
      request.upserts.map((upsert) => [
        upsert.businessObject.id,
        upsert.businessObject,
      ]),
    );
    (response.accepted ?? []).forEach(({ id, version }) => {
      const businessObject = sent.get(id);
      if (businessObject) {
        this.set({ id, version, businessObject });
      } else {
        this.elementsById.delete(id);
      }
    });

    if (request.title !== undefined) {
      this.title = request.title;
    }
    if (request.description !== undefined) {
      this.description = request.description;
    }
    if (request.scope !== undefined) {
      this.scope = request.scope;
    }
    this.revision = Math.max(this.revision, response.revision ?? 0);
  }

  /**
   * Sets rejected elements back as the interface demands:
   * `stale` to `current`, `gone` is removed, `duplicate` keeps the own element under a new id (it is sent again with
   * the next comparison) and adds the element that owns the id, `invalid` goes back to the known state.
   *
   * @param localStory the businessObjects currently on the canvas
   * @param newId supplies an unused id of the same kind as the given one
   */
  resolveRejections(
    rejected: SyncRejection[],
    localStory: BusinessObject[],
    newId: (takenId: string) => string,
  ): ResolvedRejections {
    const story = new Map<string, BusinessObject>(
      localStory.map((businessObject) => [
        businessObject.id,
        toPlainBusinessObject(businessObject),
      ]),
    );
    const suppressed = new Map<string, string>();

    rejected.forEach((rejection) => {
      const { id, current } = rejection;
      switch (rejection.reason) {
        case 'duplicate': {
          const own = story.get(id);
          if (own) {
            const renamed = newId(id);
            this.rename(story, id, renamed);
          }
          this.setBack(story, id, current);
          break;
        }
        case 'invalid': {
          const known = current ?? this.elementsById.get(id) ?? null;
          const own = story.get(id);
          if (!known && own) {
            // a new element the server does not take: it stays, but is not sent again until it changes
            suppressed.set(id, fingerprint(own));
          } else {
            this.setBack(story, id, known);
          }
          break;
        }
        case 'stale':
        case 'gone':
        default:
          this.setBack(story, id, rejection.reason === 'gone' ? null : current);
      }
    });

    return { story: [...story.values()], suppressed };
  }

  private setBack(
    story: Map<string, BusinessObject>,
    id: string,
    current: SyncElement | null,
  ): void {
    if (current) {
      this.set(current);
      story.set(id, toPlainBusinessObject(current.businessObject));
    } else {
      this.elementsById.delete(id);
      story.delete(id);
    }
  }

  /** Gives the own element a new id and lets the own, not yet known elements that pointed to it follow. */
  private rename(
    story: Map<string, BusinessObject>,
    oldId: string,
    renamedId: string,
  ): void {
    const own = story.get(oldId)!;
    story.delete(oldId);
    story.set(renamedId, { ...own, id: renamedId });

    story.forEach((businessObject, id) => {
      const known = this.elementsById.get(id);
      if (
        known &&
        fingerprint(known.businessObject) === fingerprint(businessObject)
      ) {
        return;
      }
      const references = businessObject as unknown as Record<string, unknown>;
      ['source', 'target', 'parent'].forEach((key) => {
        if (references[key] === oldId) {
          references[key] = renamedId;
        }
      });
    });
  }

  private set(element: SyncElement): void {
    this.elementsById.set(element.id, {
      id: element.id,
      version: element.version,
      businessObject: toPlainBusinessObject(element.businessObject),
    });
  }

  private setProperties(properties: StoryProperties): void {
    this.title = properties.title ?? '';
    this.description = properties.description ?? '';
    this.scope = properties.scope ?? null;
  }
}

/** Canonical text of title, description and scope. An empty scope and no scope are the same. */
export function fingerprintOfProperties(properties: StoryProperties): string {
  const scope: Record<string, string> = {};
  Object.entries(properties.scope ?? {})
    .filter(([, value]) => value !== undefined && value !== null)
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([key, value]) => (scope[key] = String(value)));
  return JSON.stringify([
    properties.title ?? '',
    properties.description ?? '',
    scope,
  ]);
}
