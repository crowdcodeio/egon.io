import {
  effect,
  inject,
  Injectable,
  Injector,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivityBusinessObject } from 'src/app/domain/entities/activity-business-object';
import { BusinessObject } from 'src/app/domain/entities/business-object';
import {
  INITIAL_TITLE,
  SNACKBAR_DURATION_LONG,
  SNACKBAR_ERROR,
  SNACKBAR_INFO,
  SNACKBAR_SUCCESS,
} from 'src/app/domain/entities/constants';
import { ElementTypes } from 'src/app/domain/entities/element-types';
import { ExportService } from 'src/app/tools/export/services/export.service';
import { IconDictionaryService } from 'src/app/tools/icon-set-config/services/icon-dictionary.service';
import { IconSetCustomizationService } from 'src/app/tools/icon-set-config/services/icon-set-customization.service';
import { IconSetImportExportService } from 'src/app/tools/icon-set-config/services/icon-set-import-export.service';
import { updateMultipleNumberRegistry } from 'src/app/tools/modeler/diagram-js/features/numbering/numbering';
import { DirtyFlagService } from 'src/app/tools/modeler/services/dirty-flag.service';
import { ModelerService } from 'src/app/tools/modeler/services/modeler.service';
import { PropertiesService } from 'src/app/tools/properties/services/properties.service';
import { compareIconSets } from 'src/app/tools/sync/domain/icon-set-comparison';
import {
  fingerprintOfProperties,
  KnownStory,
} from 'src/app/tools/sync/domain/known-story';
import {
  diffStory,
  isConnection,
  isEmptyDiff,
  toPlainBusinessObject,
} from 'src/app/tools/sync/domain/story-diff';
import {
  isAnyElementOutside,
  PlacedElement,
} from 'src/app/tools/sync/domain/visible-area';
import {
  StoryProperties,
  SyncChange,
  SyncChangesRequest,
  SyncChangesResponse,
  SyncConnectionState,
  SyncElement,
  SyncRejection,
  SyncRenderRequest,
  SyncSnapshot,
} from 'src/app/tools/sync/domain/sync-types';
import {
  StoryChangedError,
  SyncApiService,
  SyncHttpError,
} from 'src/app/tools/sync/services/sync-api.service';
import { SyncConfigService } from 'src/app/tools/sync/services/sync-config.service';

const EVENT_COMMANDSTACK_CHANGED = 'commandStack.changed';

export const LOCAL_CHANGE_DEBOUNCE_MS = 150;
const RECONNECT_DELAY_MS = 3000;
const RENDER_TIMEOUT_MS = 10000;
/** how often one flush compares again after an answer before it leaves the rest to the next change */
const MAX_ROUNDS_PER_FLUSH = 5;

/**
 * Keeps the story on the canvas and the story in the skald-service the same, in both directions.
 *
 * Browser to service: after every change the canvas is compared with the state last known from the service, and only
 * the differences are sent. Comparing states instead of recording commands also catches what bypasses the command
 * stack (numbering, group membership) and makes an echo impossible: what was just received is no difference.
 *
 * Service to browser: Server-Sent Events carry the whole story (`snapshot`) or the changed elements (`changed`).
 *
 * Everything that reads or writes the known state runs through one queue, one after the other.
 */
@Injectable({
  providedIn: 'root',
})
export class SyncService {
  private readonly config = inject(SyncConfigService);
  private readonly api = inject(SyncApiService);
  private readonly modelerService = inject(ModelerService);
  private readonly propertiesService = inject(PropertiesService);
  private readonly iconSetImportExportService = inject(
    IconSetImportExportService,
  );
  private readonly iconDictionaryService = inject(IconDictionaryService);
  private readonly exportService = inject(ExportService);
  private readonly dirtyFlagService = inject(DirtyFlagService);
  private readonly snackbar = inject(MatSnackBar);
  private readonly injector = inject(Injector);

  readonly enabled = this.config.enabled;

  private readonly stateSignal = signal<SyncConnectionState>(
    this.enabled ? 'connecting' : 'off',
  );
  readonly state = this.stateSignal.asReadonly();

  private readonly known = new KnownStory();
  private hasSnapshot = false;
  /** names of the icons the service is known to have */
  private reportedIconNames = new Set<string>();
  /** fingerprints per id the service rejected as invalid */
  private readonly suppressed = new Map<string, string>();

  /** true while a state from the service is drawn; changes seen meanwhile are not local changes */
  private applying = false;
  private queue: Promise<void> = Promise.resolve();
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private eventSource: EventSource | undefined;

  constructor() {
    if (!this.enabled) {
      return;
    }

    // the modeler is created anew on every restart, so the listener has to follow
    this.modelerService.modelerCreated$
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.onModelerCreated());

    this.iconSetImportExportService.iconSetChanged$
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.enqueue(() => this.reportIconSet()));

    // title, description and scope live outside the modeler. Egon's dirty flag is watched as well: it is set by
    // changes that bypass the command stack (a new colour) and by every drawing, and the comparison clears it again.
    effect(() => {
      this.propertiesService.title();
      this.propertiesService.description();
      this.propertiesService.scope();
      this.dirtyFlagService.dirty();
      untracked(() => this.onLocalChange());
    });
  }

  /** Commit on demand: sends what is still unsent, then asks the service to commit the story. */
  commit(): Promise<void> {
    return this.enqueue(async () => {
      try {
        await this.flushLocalChanges();
        const result = await this.api.commit();
        this.snackbar.open(
          result.committed
            ? `Story committed (${result.commitId ?? 'no commit id'})`
            : 'Nothing to commit',
          undefined,
          {
            duration: SNACKBAR_DURATION_LONG,
            panelClass: result.committed ? SNACKBAR_SUCCESS : SNACKBAR_INFO,
          },
        );
      } catch (error) {
        this.showError(`Commit failed: ${describe(error)}`);
      }
    });
  }

  private onModelerCreated(): void {
    const modeler = this.modelerService.getModeler();
    if (!modeler?.on) {
      return;
    }
    modeler.on(EVENT_COMMANDSTACK_CHANGED, () => this.onLocalChange());

    if (!this.eventSource) {
      this.connect();
    } else if (!this.applying) {
      // a restart by an import or a new icon set: canvas and icons may differ from the known state now
      this.enqueue(() => this.reportIconSet());
      this.onLocalChange();
    }
  }

  private connect(): void {
    const source = this.api.openEvents();
    this.eventSource = source;

    source.onopen = () => this.stateSignal.set('connected');
    source.onerror = () => {
      this.stateSignal.set('disconnected');
      // EventSource reconnects on its own, except when the service answered with an error
      if (source.readyState === EventSource.CLOSED) {
        source.close();
        setTimeout(() => this.connect(), RECONNECT_DELAY_MS);
      }
    };

    source.addEventListener('snapshot', (event) =>
      this.enqueue(() => this.applySnapshot(parse<SyncSnapshot>(event))),
    );
    source.addEventListener('changed', (event) =>
      this.enqueue(() => this.applyChange(parse<SyncChange>(event))),
    );
    source.addEventListener('render-request', (event) =>
      this.enqueue(() => this.render(parse<SyncRenderRequest>(event))),
    );
  }

  /** Runs the task after all tasks before it. A failing task does not stop the queue. */
  private enqueue(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue
      .then(task)
      .catch((error) => console.error('skald sync failed', error));
    return this.queue;
  }

  // --- browser to service ---

  private onLocalChange(): void {
    if (this.applying || !this.hasSnapshot) {
      return;
    }
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(
      () => this.enqueue(() => this.flushLocalChanges()),
      LOCAL_CHANGE_DEBOUNCE_MS,
    );
  }

  /** Sends the differences between canvas and known state, and compares again until nothing is left. */
  private async flushLocalChanges(): Promise<void> {
    if (!this.hasSnapshot) {
      return;
    }
    for (let round = 0; round < MAX_ROUNDS_PER_FLUSH; round++) {
      const request = this.createChangesRequest();
      if (!request) {
        // nothing is unsent: there is nothing to lose when the page is left
        this.dirtyFlagService.makeClean();
        return;
      }

      let response: SyncChangesResponse;
      try {
        response = await this.api.postChanges(request);
      } catch (error) {
        await this.handleSendError(error);
        return;
      }

      this.known.applyAccepted(request, response);
      if (response.rejected?.length) {
        this.applyRejections(response.rejected);
      }
    }
  }

  private createChangesRequest(): SyncChangesRequest | null {
    const diff = diffStory(
      this.known.elements,
      this.modelerService.getStory(),
      this.suppressed,
    );
    const local = this.localProperties();
    const known = this.known.properties;
    const propertiesChanged =
      fingerprintOfProperties(local) !== fingerprintOfProperties(known);

    if (isEmptyDiff(diff) && !propertiesChanged) {
      return null;
    }

    const request: SyncChangesRequest = {
      clientId: this.config.clientId,
      storyId: this.known.storyId,
      ...diff,
    };
    // a field that is left out stays as it is on the service
    if (local.title !== known.title) {
      request.title = local.title;
    }
    if (local.description !== known.description) {
      request.description = local.description;
    }
    if (
      fingerprintOfProperties({ ...known, scope: local.scope }) !==
      fingerprintOfProperties(known)
    ) {
      request.scope = local.scope;
    }
    return request;
  }

  private localProperties(): StoryProperties {
    const title = this.propertiesService.title();
    return {
      title: title === INITIAL_TITLE ? '' : title,
      description: this.propertiesService.description(),
      scope: this.propertiesService.scope() ?? null,
    };
  }

  private applyRejections(rejected: SyncRejection[]): void {
    const usedIds = new Set<string>([
      ...this.known.elements.keys(),
      ...this.modelerService.getStory().map((bo) => bo.id),
    ]);
    const localStory = this.modelerService.getStory();
    const { story, suppressed } = this.known.resolveRejections(
      rejected,
      localStory,
      (takenId) => createUnusedId(takenId, usedIds),
    );
    suppressed.forEach((value, id) => this.suppressed.set(id, value));

    if (isEmptyDiff(diffStory(asKnown(localStory), story))) {
      // another browser sent the very same change first: nothing to set back, nothing to tell
      return;
    }
    this.redraw(story);

    this.snackbar.open(
      `${rejected.length} change(s) were rejected by the server and set back`,
      undefined,
      { duration: SNACKBAR_DURATION_LONG, panelClass: SNACKBAR_INFO },
    );
  }

  private async handleSendError(error: unknown): Promise<void> {
    if (error instanceof StoryChangedError) {
      await this.reloadSnapshot();
    } else if (error instanceof SyncHttpError) {
      this.showError(
        `Changes could not be sent (${describe(error)}). The story was reloaded from the server.`,
      );
      await this.reloadSnapshot();
    } else {
      // no connection: the differences stay and are sent with the next change or dropped by the next snapshot
      console.warn('skald sync: changes could not be sent', error);
    }
  }

  private async reloadSnapshot(): Promise<void> {
    try {
      await this.applySnapshot(await this.api.getSnapshot());
    } catch (error) {
      console.warn('skald sync: snapshot could not be loaded', error);
    }
  }

  // --- service to browser ---

  /** Replaces the story on the canvas with the story of the service. Unsent local changes are dropped. */
  private async applySnapshot(snapshot: SyncSnapshot): Promise<void> {
    clearTimeout(this.debounceTimer);

    this.known.applySnapshot(snapshot);
    this.hasSnapshot = true;
    this.suppressed.clear();

    const browserIconSet =
      this.iconSetImportExportService.getCurrentConfigurationForExport();
    const icons = compareIconSets(snapshot.iconSet, browserIconSet);
    this.reportedIconNames = iconNames(snapshot.iconSet);

    this.applyProperties();
    if (icons.serverHasUnknownIcons) {
      this.redrawWithIconSet(this.known.businessObjects(), icons.merged);
    } else {
      this.redraw(this.known.businessObjects());
    }
    // a snapshot is a (possibly different) whole story: show all of it
    this.fitStoryIntoView();
    this.dirtyFlagService.makeClean();

    if (icons.browserHasUnknownIcons) {
      await this.reportIconSet();
    }
  }

  /** Takes over a change. Local changes are sent first, so that the service decides who was first. */
  private async applyChange(change: SyncChange): Promise<void> {
    if (!this.hasSnapshot) {
      return;
    }
    if (change.storyId !== this.known.storyId) {
      await this.reloadSnapshot();
      return;
    }
    if (change.origin !== this.config.clientId) {
      await this.flushLocalChanges();
    }

    // the echo of an own request carries nothing new here: its answer was processed before, nothing is drawn
    const applied = this.known.applyChange(change);

    if (applied.propertiesChanged) {
      this.applyProperties();
    }
    if (applied.upserts.length > 0 || applied.deletes.length > 0) {
      // patch the canvas state instead of drawing the known state, so that local changes of other elements stay
      const localStory = this.modelerService.getStory();
      const story = new Map<string, BusinessObject>(
        localStory.map((bo) => [bo.id, bo]),
      );
      applied.deletes.forEach((id) => story.delete(id));
      applied.upserts.forEach((element) =>
        story.set(element.id, element.businessObject),
      );
      const patched = [...story.values()];

      // the canvas may already show the change, e.g. when two browsers adjusted a line in the same way
      if (!isEmptyDiff(diffStory(asKnown(localStory), patched))) {
        this.redraw(patched);
      }
      // what somebody else added must not end up out of sight; changes by hand never move the view
      if (change.origin !== this.config.clientId) {
        this.fitStoryIntoViewIfHidden();
      }
    }
  }

  /**
   * Shows the whole story. diagram-js never zooms in beyond 100 % here, a small story is centred at its real size.
   * Only the view changes, no element is moved, so nothing is sent.
   */
  private fitStoryIntoView(): void {
    this.modelerService.getModeler().get('canvas').zoom('fit-viewport', 'auto');
  }

  /** Leaves the view alone as long as everything is visible, so that nobody is pulled away while working. */
  private fitStoryIntoViewIfHidden(): void {
    const modeler = this.modelerService.getModeler();
    const elements: (PlacedElement & { businessObject?: unknown })[] = modeler
      .get('elementRegistry')
      .getAll();
    const drawn = elements.filter((element) => !!element.businessObject);

    if (isAnyElementOutside(drawn, modeler.get('canvas').viewbox())) {
      this.fitStoryIntoView();
    }
  }

  private applyProperties(): void {
    this.applying = true;
    try {
      this.propertiesService.updateTitleAndDescriptionAndScope(
        this.known.title,
        this.known.description,
        this.known.scope ?? undefined,
        false,
      );
    } finally {
      this.applying = false;
    }
  }

  /**
   * Draws the story into the existing modeler, without restart and without an entry in the undo history.
   * The viewbox survives that on its own (checked in the browser), the selection is set again.
   * The modeler changes the objects it is given, so it gets copies.
   */
  private redraw(story: BusinessObject[]): void {
    const modeler = this.modelerService.getModeler();
    const selection = modeler.get('selection');
    const elementRegistry = modeler.get('elementRegistry');

    const selectedIds: string[] = selection
      .get()
      .map((element: { id: string }) => element.id);
    const copies = withoutDanglingConnections(story.map(toPlainBusinessObject));

    this.applying = true;
    try {
      // an open label editor or a running drag would hold on to elements that are about to be replaced
      modeler.get('directEditing', false)?.cancel();
      modeler.get('dragging', false)?.cancel();

      updateMultipleNumberRegistry(numberedActivities(copies));
      modeler.importBusinessObjects(copies);

      selection.select(
        selectedIds
          .map((id) => elementRegistry.get(id))
          .filter((element: unknown) => !!element),
      );
    } finally {
      this.applying = false;
    }
    this.scheduleFlush();
  }

  /** Loads an icon set the way the import does. That restarts the modeler; the viewbox is carried over. */
  private redrawWithIconSet(
    story: BusinessObject[],
    iconSetConfiguration: ReturnType<typeof compareIconSets>['merged'],
  ): void {
    const viewbox = this.modelerService.getModeler().get('canvas').viewbox();
    const iconSet =
      this.iconSetImportExportService.createIconSetConfiguration(
        iconSetConfiguration,
      );

    this.applying = true;
    try {
      this.iconDictionaryService.updateIconRegistries(iconSet);
      this.modelerService.importStory(
        withoutDanglingConnections(story.map(toPlainBusinessObject)),
        iconSet,
        false,
      );
      this.modelerService.getModeler().get('canvas').viewbox(viewbox);

      // keep the icon set configuration in the settings in step, as the import and the autosave do
      const customization = this.injector.get(IconSetCustomizationService);
      customization.importConfiguration(iconSet, false);
      customization.updateAllIconBehaviorSubjects();
    } finally {
      this.applying = false;
    }
    this.scheduleFlush();
  }

  /** Reports the icon set of the browser, if it has icons the service does not know. */
  private async reportIconSet(): Promise<void> {
    const iconSet =
      this.iconSetImportExportService.getCurrentConfigurationForExport();
    if (!iconSet || !this.hasSnapshot) {
      return;
    }
    const names = iconNames(iconSet);
    if ([...names].every((name) => this.reportedIconNames.has(name))) {
      return;
    }
    try {
      await this.api.putIconSet(iconSet);
      names.forEach((name) => this.reportedIconNames.add(name));
    } catch (error) {
      console.warn('skald sync: icon set could not be reported', error);
    }
  }

  private async render(request: SyncRenderRequest): Promise<void> {
    try {
      const png = await withTimeout(
        this.exportService.createPNGBlob(false),
        RENDER_TIMEOUT_MS,
      );
      await this.api.postRendering(request.requestId, png);
    } catch (error) {
      console.warn('skald sync: rendering could not be delivered', error);
    }
  }

  private showError(message: string): void {
    this.snackbar.open(message, undefined, {
      duration: SNACKBAR_DURATION_LONG,
      panelClass: SNACKBAR_ERROR,
    });
  }
}

function parse<T>(event: Event): T {
  return JSON.parse((event as MessageEvent<string>).data) as T;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function iconNames(
  iconSet:
    | { actors?: Record<string, string>; workObjects?: Record<string, string> }
    | null
    | undefined,
): Set<string> {
  return new Set([
    ...Object.keys(iconSet?.actors ?? {}).map((name) => 'actor:' + name),
    ...Object.keys(iconSet?.workObjects ?? {}).map(
      (name) => 'workObject:' + name,
    ),
  ]);
}

/** A story in the shape of a known state, to compare two stories with each other. */
function asKnown(story: BusinessObject[]): Map<string, SyncElement> {
  return new Map(
    story.map((businessObject) => [
      businessObject.id,
      { id: businessObject.id, version: 0, businessObject },
    ]),
  );
}

function numberedActivities(story: BusinessObject[]): ActivityBusinessObject[] {
  return story
    .filter((bo) => bo.type === ElementTypes.ACTIVITY)
    .map((bo) => bo as ActivityBusinessObject)
    .filter((bo) => bo.number !== null && bo.number !== undefined);
}

/** The modeler cannot draw a connection whose source or target is missing. */
function withoutDanglingConnections(story: BusinessObject[]): BusinessObject[] {
  const ids = new Set(story.map((bo) => bo.id));
  return story.filter((bo) => {
    if (!isConnection(bo)) {
      return true;
    }
    const { source, target } = bo as ActivityBusinessObject;
    return ids.has(source) && ids.has(target);
  });
}

/** An id of the same kind (`shape_NNNN`, `connection_NNNN`) that is not in use. */
function createUnusedId(takenId: string, usedIds: Set<string>): string {
  const separator = takenId.lastIndexOf('_');
  const prefix = separator > 0 ? takenId.substring(0, separator) : 'shape';
  let id: string;
  do {
    id = `${prefix}_${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
  } while (usedIds.has(id));
  usedIds.add(id);
  return id;
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), milliseconds);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
