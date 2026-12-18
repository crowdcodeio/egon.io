import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { NEVER, Subject } from 'rxjs';
import { BusinessObject } from 'src/app/domain/entities/business-object';
import { ElementTypes } from 'src/app/domain/entities/element-types';
import { IconSetExportConfiguration } from 'src/app/domain/entities/icon-set-export-configuration';
import { ExportService } from 'src/app/tools/export/services/export.service';
import { IconSet } from 'src/app/domain/entities/icon-set';
import { IconDictionaryService } from 'src/app/tools/icon-set-config/services/icon-dictionary.service';
import { IconSetCustomizationService } from 'src/app/tools/icon-set-config/services/icon-set-customization.service';
import { IconSetImportExportService } from 'src/app/tools/icon-set-config/services/icon-set-import-export.service';
import { DirtyFlagService } from 'src/app/tools/modeler/services/dirty-flag.service';
import { ModelerService } from 'src/app/tools/modeler/services/modeler.service';
import { PropertiesService } from 'src/app/tools/properties/services/properties.service';
import {
  SyncChange,
  SyncChangesRequest,
  SyncChangesResponse,
  SyncElement,
  SyncSnapshot,
} from 'src/app/tools/sync/domain/sync-types';
import {
  StoryChangedError,
  SyncApiService,
} from 'src/app/tools/sync/services/sync-api.service';
import { SyncConfigService } from 'src/app/tools/sync/services/sync-config.service';
import {
  LOCAL_CHANGE_DEBOUNCE_MS,
  SyncService,
} from 'src/app/tools/sync/services/sync.service';

const CLIENT_ID = 'me';
const VIEWBOX = { x: 10, y: 20, width: 300, height: 200, scale: 1.5 };

function actor(id: string, name = 'Customer'): BusinessObject {
  return {
    id,
    name,
    type: ElementTypes.ACTOR + 'Person',
    x: 100,
    y: 100,
    pickedColor: 'black',
  } as BusinessObject;
}

function element(businessObject: BusinessObject, version: number): SyncElement {
  return { id: businessObject.id, version, businessObject };
}

function snapshot(overrides: Partial<SyncSnapshot> = {}): SyncSnapshot {
  return {
    storyId: 'story-1',
    revision: 10,
    title: 'Offer',
    description: '',
    scope: null,
    iconSet: null,
    elements: [element(actor('shape_1'), 3), element(actor('shape_2'), 5)],
    ...overrides,
  };
}

function change(overrides: Partial<SyncChange>): SyncChange {
  return {
    storyId: 'story-1',
    revision: 11,
    origin: 'mcp',
    title: 'Offer',
    description: '',
    scope: null,
    upserts: [],
    deletes: [],
    ...overrides,
  };
}

function accepted(
  ...versions: [id: string, version: number][]
): SyncChangesResponse {
  return {
    revision: 12,
    accepted: versions.map(([id, version]) => ({ id, version })),
    rejected: [],
  };
}

/** Stands in for the diagram-js modeler: keeps what was imported as the story on the canvas. */
class FakeModeler {
  story: BusinessObject[] = [];
  readonly imports: BusinessObject[][] = [];
  readonly log: string[];
  /** what Egon's renderer does to an element while it draws it */
  adjustWhileDrawing: (businessObject: BusinessObject) => void = () =>
    undefined;

  readonly canvas = {
    viewbox: jasmine.createSpy('viewbox').and.returnValue(VIEWBOX),
    zoom: jasmine.createSpy('zoom'),
  };
  readonly selection = {
    get: () => [{ id: 'shape_2' }, { id: 'shape_gone' }],
    select: jasmine.createSpy('select'),
  };
  private readonly handlers: (() => void)[] = [];

  constructor(log: string[]) {
    this.log = log;
  }

  on(_event: string, handler: () => void): void {
    this.handlers.push(handler);
  }

  fireCommandStackChanged(): void {
    this.handlers.forEach((handler) => handler());
  }

  importBusinessObjects(businessObjects: BusinessObject[]): void {
    this.log.push('draw');
    this.imports.push(businessObjects);
    this.story = businessObjects;
    businessObjects.forEach((bo) => this.adjustWhileDrawing(bo));
    // diagram-js and Egon fire events while drawing; they must not be taken for a local change
    this.fireCommandStackChanged();
  }

  get(name: string): unknown {
    switch (name) {
      case 'canvas':
        return this.canvas;
      case 'selection':
        return this.selection;
      case 'elementRegistry':
        return {
          get: (id: string) => this.story.find((bo) => bo.id === id),
          // shapes of 75 x 75 at the place of their businessObject, plus the root, which has no businessObject
          getAll: () => [
            { id: '__implicitroot' },
            ...this.story.map((bo) => ({
              x: bo.x,
              y: bo.y,
              width: 75,
              height: 75,
              businessObject: bo,
            })),
          ],
        };
      default:
        return { cancel: () => undefined };
    }
  }
}

class FakeEventSource {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 0;
  private readonly listeners = new Map<string, (event: Event) => void>();

  addEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.set(type, listener);
  }

  close(): void {}

  emit(type: string, data: unknown): void {
    this.listeners.get(type)!({ data: JSON.stringify(data) } as MessageEvent);
  }
}

describe('SyncService', () => {
  let log: string[];
  let modeler: FakeModeler;
  let eventSource: FakeEventSource;
  let modelerCreated: Subject<void>;
  let api: jasmine.SpyObj<SyncApiService>;
  let exportService: jasmine.SpyObj<ExportService>;
  let snackbar: jasmine.SpyObj<MatSnackBar>;
  let modelerService: jasmine.SpyObj<ModelerService>;
  let iconDictionary: jasmine.SpyObj<IconDictionaryService>;
  let customization: jasmine.SpyObj<IconSetCustomizationService>;
  let browserIconSet: IconSetExportConfiguration | undefined;
  let propertiesService: PropertiesService;
  let dirtyFlagService: DirtyFlagService;

  async function acceptEverything(
    request: SyncChangesRequest,
  ): Promise<SyncChangesResponse> {
    log.push('post');
    return accepted(
      ...request.upserts.map((upsert): [string, number] => [
        upsert.businessObject.id,
        upsert.baseVersion + 1,
      ]),
      ...request.deletes.map((del): [string, number] => [
        del.id,
        del.baseVersion + 1,
      ]),
    );
  }

  function setup(enabled = true): SyncService {
    log = [];
    modeler = new FakeModeler(log);
    eventSource = new FakeEventSource();
    modelerCreated = new Subject<void>();
    browserIconSet = undefined;

    api = jasmine.createSpyObj<SyncApiService>('SyncApiService', [
      'openEvents',
      'getSnapshot',
      'postChanges',
      'putIconSet',
      'postRendering',
      'commit',
    ]);
    api.openEvents.and.returnValue(eventSource as unknown as EventSource);
    api.postChanges.and.callFake(acceptEverything);
    api.putIconSet.and.resolveTo();
    api.postRendering.and.resolveTo();

    exportService = jasmine.createSpyObj<ExportService>('ExportService', [
      'createPNGBlob',
    ]);
    snackbar = jasmine.createSpyObj<MatSnackBar>('MatSnackBar', ['open']);
    modelerService = jasmine.createSpyObj<ModelerService>('ModelerService', [
      'importStory',
    ]);
    modelerService.importStory.and.callFake((story) =>
      modeler.importBusinessObjects(story),
    );
    iconDictionary = jasmine.createSpyObj<IconDictionaryService>(
      'IconDictionaryService',
      ['updateIconRegistries'],
    );
    customization = jasmine.createSpyObj<IconSetCustomizationService>(
      'IconSetCustomizationService',
      ['importConfiguration', 'updateAllIconBehaviorSubjects'],
    );

    TestBed.configureTestingModule({
      providers: [
        {
          provide: SyncConfigService,
          useValue: {
            enabled,
            clientId: CLIENT_ID,
            baseUrl: enabled ? 'http://skald.test' : '',
          },
        },
        { provide: SyncApiService, useValue: api },
        {
          provide: ModelerService,
          useValue: {
            modelerCreated$: modelerCreated.asObservable(),
            getModeler: () => modeler,
            getStory: () => modeler.story,
            importStory: modelerService.importStory,
          },
        },
        {
          provide: IconSetImportExportService,
          useValue: {
            iconSetChanged$: NEVER,
            getCurrentConfigurationForExport: () => browserIconSet,
            // the real one turns the records into dictionaries; the test keeps them as they are
            createIconSetConfiguration: (configuration: unknown) =>
              configuration,
          },
        },
        { provide: IconDictionaryService, useValue: iconDictionary },
        { provide: IconSetCustomizationService, useValue: customization },
        { provide: ExportService, useValue: exportService },
        { provide: MatSnackBar, useValue: snackbar },
      ],
    });

    propertiesService = TestBed.inject(PropertiesService);
    dirtyFlagService = TestBed.inject(DirtyFlagService);
    return TestBed.inject(SyncService);
  }

  beforeEach(() => jasmine.clock().install());
  afterEach(() => jasmine.clock().uninstall());

  /** Lets effects, the debounce and everything in the queue run. */
  async function settle(): Promise<void> {
    for (let pass = 0; pass < 2; pass++) {
      TestBed.tick();
      jasmine.clock().tick(LOCAL_CHANGE_DEBOUNCE_MS);
      // the queue is a chain of promises: give every link its turn
      for (let turn = 0; turn < 50; turn++) {
        await Promise.resolve();
      }
    }
  }

  async function connectWithSnapshot(
    data: SyncSnapshot = snapshot(),
  ): Promise<SyncService> {
    const service = setup();
    modelerCreated.next();
    eventSource.onopen!();
    eventSource.emit('snapshot', data);
    await settle();
    log.length = 0;
    return service;
  }

  function changeOnCanvas(story: BusinessObject[]): void {
    modeler.story = story;
    modeler.fireCommandStackChanged();
  }

  function lastRequest(): SyncChangesRequest {
    return api.postChanges.calls.mostRecent().args[0];
  }

  describe('when the synchronisation is off', () => {
    it('should not connect and not listen to the modeler', async () => {
      const service = setup(false);

      modelerCreated.next();
      modeler.fireCommandStackChanged();
      await settle();

      expect(service.enabled).toBeFalse();
      expect(service.state()).toEqual('off');
      expect(api.openEvents).not.toHaveBeenCalled();
      expect(api.postChanges).not.toHaveBeenCalled();
    });
  });

  describe('connecting', () => {
    it('should open the event stream once the modeler exists and follow its state', async () => {
      const service = setup();
      expect(api.openEvents).not.toHaveBeenCalled();
      expect(service.state()).toEqual('connecting');

      modelerCreated.next();
      expect(api.openEvents).toHaveBeenCalledTimes(1);

      eventSource.onopen!();
      expect(service.state()).toEqual('connected');

      eventSource.onerror!();
      expect(service.state()).toEqual('disconnected');
    });

    it('should keep the one event stream when the modeler restarts', async () => {
      await connectWithSnapshot();

      modelerCreated.next();
      await settle();

      expect(api.openEvents).toHaveBeenCalledTimes(1);
    });
  });

  describe('snapshot', () => {
    it('should draw the story and set title and description', async () => {
      await connectWithSnapshot(
        snapshot({ description: 'How we make an offer' }),
      );

      expect(modeler.imports.length).toBe(1);
      expect(modeler.story.map((bo) => bo.id)).toEqual(['shape_1', 'shape_2']);
      expect(propertiesService.title()).toEqual('Offer');
      expect(propertiesService.description()).toEqual('How we make an offer');
      expect(dirtyFlagService.dirty()).toBeFalse();
    });

    it('should not send anything back for what it just drew', async () => {
      await connectWithSnapshot();

      modeler.fireCommandStackChanged();
      await settle();

      expect(api.postChanges).not.toHaveBeenCalled();
    });

    it('should fit every snapshot into the viewport', async () => {
      await connectWithSnapshot();
      expect(modeler.canvas.zoom).toHaveBeenCalledOnceWith(
        'fit-viewport',
        'auto',
      );

      eventSource.emit('snapshot', snapshot({ storyId: 'story-2' }));
      await settle();

      expect(modeler.canvas.zoom).toHaveBeenCalledTimes(2);
      expect(modeler.canvas.zoom.calls.mostRecent().args).toEqual([
        'fit-viewport',
        'auto',
      ]);
    });

    it('should load the icon set first when the snapshot has icons the browser lacks, and carry the viewbox over the restart', async () => {
      setup();
      browserIconSet = {
        name: 'default',
        actors: { Person: '<svg p/>' },
        workObjects: { Document: '<svg d/>' },
      };
      modelerCreated.next();

      eventSource.emit(
        'snapshot',
        snapshot({
          iconSet: {
            name: 'meeting',
            actors: { Robot: '<svg r/>' },
            workObjects: {},
          },
        }),
      );
      await settle();

      const merged = {
        name: 'meeting',
        actors: { Person: '<svg p/>', Robot: '<svg r/>' },
        workObjects: { Document: '<svg d/>' },
      };
      expect(iconDictionary.updateIconRegistries).toHaveBeenCalledOnceWith(
        merged as unknown as IconSet,
      );
      const [story, iconSet, fitToScreen] =
        modelerService.importStory.calls.mostRecent().args;
      expect(story.map((bo) => bo.id)).toEqual(['shape_1', 'shape_2']);
      expect(iconSet).toEqual(merged as unknown as IconSet);
      expect(fitToScreen).toBeFalse();
      expect(modeler.canvas.viewbox).toHaveBeenCalledWith(VIEWBOX);
      expect(customization.importConfiguration).toHaveBeenCalled();
      // the browser has icons the service lacks, too
      expect(api.putIconSet).toHaveBeenCalledTimes(1);
    });

    it('should send what Egon itself adjusts while drawing', async () => {
      setup();
      modelerCreated.next();
      // the renderer moves the start of a line out of the label of its source, in place
      modeler.adjustWhileDrawing = (bo) => {
        if (bo.id === 'shape_2') {
          bo.y = 104.75;
        }
      };

      eventSource.emit('snapshot', snapshot());
      await settle();

      expect(api.postChanges).toHaveBeenCalledTimes(1);
      expect(lastRequest().upserts).toEqual([
        {
          baseVersion: 5,
          businessObject: { ...actor('shape_2'), y: 104.75 },
        },
      ]);
    });

    it('should report the icon set of the browser when the snapshot has none', async () => {
      const service = setup();
      browserIconSet = {
        name: 'default',
        actors: { Person: '<svg/>' },
        workObjects: { Document: '<svg/>' },
      };
      modelerCreated.next();

      eventSource.emit('snapshot', snapshot({ iconSet: {} }));
      await settle();

      expect(service).toBeTruthy();
      expect(api.putIconSet).toHaveBeenCalledOnceWith(browserIconSet);
    });

    it('should not report the icon set when the snapshot already has all icons', async () => {
      setup();
      browserIconSet = {
        name: 'default',
        actors: { Person: '<svg/>' },
        workObjects: { Document: '<svg/>' },
      };
      modelerCreated.next();

      eventSource.emit('snapshot', snapshot({ iconSet: browserIconSet }));
      await settle();

      expect(api.putIconSet).not.toHaveBeenCalled();
    });
  });

  describe('changes made by hand', () => {
    it('should send only the difference, debounced into one request', async () => {
      await connectWithSnapshot();

      changeOnCanvas([actor('shape_1', 'Clerk'), actor('shape_2')]);
      jasmine.clock().tick(LOCAL_CHANGE_DEBOUNCE_MS - 1);
      changeOnCanvas([actor('shape_1', 'Clerk'), actor('shape_3')]);
      await settle();

      expect(api.postChanges).toHaveBeenCalledTimes(1);
      expect(lastRequest()).toEqual({
        clientId: CLIENT_ID,
        storyId: 'story-1',
        upserts: [
          { baseVersion: 3, businessObject: actor('shape_1', 'Clerk') },
          { baseVersion: 0, businessObject: actor('shape_3') },
        ],
        deletes: [{ id: 'shape_2', baseVersion: 5 }],
      });
    });

    it('should remember accepted versions and mark the story as clean', async () => {
      await connectWithSnapshot();
      dirtyFlagService.makeDirty();

      changeOnCanvas([actor('shape_1', 'Clerk'), actor('shape_2')]);
      await settle();
      expect(dirtyFlagService.dirty()).toBeFalse();

      // nothing new: no further request
      modeler.fireCommandStackChanged();
      await settle();
      expect(api.postChanges).toHaveBeenCalledTimes(1);

      // the next change builds on the accepted version
      changeOnCanvas([actor('shape_1', 'Head clerk'), actor('shape_2')]);
      await settle();
      expect(lastRequest().upserts[0].baseVersion).toBe(4);
    });

    it('should send a changed title and leave out what did not change', async () => {
      await connectWithSnapshot();

      propertiesService.updateTitleAndDescriptionAndScope(
        'Offer 2',
        '',
        undefined,
        false,
      );
      await settle();

      expect(lastRequest()).toEqual({
        clientId: CLIENT_ID,
        storyId: 'story-1',
        title: 'Offer 2',
        upserts: [],
        deletes: [],
      });
    });

    it('should never send two requests at the same time and compare again afterwards', async () => {
      await connectWithSnapshot();
      let answer!: (response: SyncChangesResponse) => void;
      api.postChanges.and.returnValue(
        new Promise<SyncChangesResponse>((resolve) => (answer = resolve)),
      );

      changeOnCanvas([actor('shape_1', 'Clerk'), actor('shape_2')]);
      await settle();
      changeOnCanvas([actor('shape_1', 'Clerk'), actor('shape_2', 'Boss')]);
      await settle();
      expect(api.postChanges).toHaveBeenCalledTimes(1);

      api.postChanges.and.resolveTo(accepted(['shape_2', 6]));
      answer(accepted(['shape_1', 4]));
      await settle();

      expect(api.postChanges).toHaveBeenCalledTimes(2);
      expect(lastRequest().upserts).toEqual([
        { baseVersion: 5, businessObject: actor('shape_2', 'Boss') },
      ]);
    });

    it('should load the snapshot anew when the open story has changed (409)', async () => {
      await connectWithSnapshot();
      api.postChanges.and.rejectWith(new StoryChangedError());
      api.getSnapshot.and.resolveTo(
        snapshot({
          storyId: 'story-2',
          title: 'Other story',
          elements: [element(actor('shape_9'), 1)],
        }),
      );

      changeOnCanvas([actor('shape_1', 'Clerk'), actor('shape_2')]);
      await settle();

      expect(api.getSnapshot).toHaveBeenCalledTimes(1);
      expect(modeler.story.map((bo) => bo.id)).toEqual(['shape_9']);
      expect(propertiesService.title()).toEqual('Other story');
    });
  });

  describe('rejected changes', () => {
    it('should set a stale element back to the state of the server and draw again', async () => {
      await connectWithSnapshot();
      api.postChanges.and.resolveTo({
        revision: 12,
        accepted: [{ id: 'shape_2', version: 6 }],
        rejected: [
          {
            id: 'shape_1',
            reason: 'stale',
            current: element(actor('shape_1', 'their name'), 4),
          },
        ],
      });

      changeOnCanvas([actor('shape_1', 'my name'), actor('shape_2', 'Boss')]);
      await settle();

      expect(modeler.story).toEqual([
        actor('shape_1', 'their name'),
        actor('shape_2', 'Boss'),
      ]);
      expect(snackbar.open).toHaveBeenCalled();
      // the story now equals the known state: nothing is sent again
      expect(api.postChanges).toHaveBeenCalledTimes(1);

      // and the next change of the element builds on the server's version
      api.postChanges.and.resolveTo(accepted(['shape_1', 5]));
      changeOnCanvas([actor('shape_1', 'our name'), actor('shape_2', 'Boss')]);
      await settle();
      expect(lastRequest().upserts).toEqual([
        { baseVersion: 4, businessObject: actor('shape_1', 'our name') },
      ]);
    });

    it('should remove an element that is gone', async () => {
      await connectWithSnapshot();
      api.postChanges.and.resolveTo({
        revision: 12,
        accepted: [],
        rejected: [{ id: 'shape_1', reason: 'gone', current: null }],
      });

      changeOnCanvas([actor('shape_1', 'my name'), actor('shape_2')]);
      await settle();

      expect(modeler.story).toEqual([actor('shape_2')]);
      expect(api.postChanges).toHaveBeenCalledTimes(1);
    });

    it('should send a duplicate again under a new id', async () => {
      await connectWithSnapshot();
      api.postChanges.and.callFake(async (request) => {
        // only the first request meets the taken id
        api.postChanges.and.callFake(acceptEverything);
        return {
          revision: 12,
          accepted: [],
          rejected: [
            {
              id: request.upserts[0].businessObject.id,
              reason: 'duplicate',
              current: element(actor('shape_7', 'theirs'), 1),
            },
          ],
        };
      });

      changeOnCanvas([
        actor('shape_1'),
        actor('shape_2'),
        actor('shape_7', 'mine'),
      ]);
      await settle();

      expect(api.postChanges).toHaveBeenCalledTimes(2);
      const resent = lastRequest().upserts;
      expect(resent.length).toBe(1);
      expect(resent[0].baseVersion).toBe(0);
      expect(resent[0].businessObject.name).toEqual('mine');
      expect(resent[0].businessObject.id).toMatch(/^shape_\d{4}$/);
      expect(resent[0].businessObject.id).not.toEqual('shape_7');
      expect(modeler.story.find((bo) => bo.id === 'shape_7')?.name).toEqual(
        'theirs',
      );
    });
  });

  describe('visible area', () => {
    // the fake canvas shows x 10..310 and y 20..220; the shapes of the snapshot lie at 100/100 and are 75 x 75
    const outside = { ...actor('shape_3'), x: 900, y: 900 };

    it('should fit the story into the viewport when a foreign change puts something out of sight', async () => {
      await connectWithSnapshot();
      modeler.canvas.zoom.calls.reset();

      eventSource.emit('changed', change({ upserts: [element(outside, 1)] }));
      await settle();

      expect(modeler.canvas.zoom).toHaveBeenCalledOnceWith(
        'fit-viewport',
        'auto',
      );
    });

    it('should also fit when a shape is only partly visible', async () => {
      await connectWithSnapshot();
      modeler.canvas.zoom.calls.reset();

      eventSource.emit(
        'changed',
        change({
          upserts: [element({ ...actor('shape_3'), x: 280, y: 100 }, 1)],
        }),
      );
      await settle();

      expect(modeler.canvas.zoom).toHaveBeenCalledTimes(1);
    });

    it('should leave the view alone when everything stays visible after a foreign change', async () => {
      await connectWithSnapshot();
      modeler.canvas.zoom.calls.reset();

      eventSource.emit(
        'changed',
        change({
          upserts: [element({ ...actor('shape_3'), x: 200, y: 120 }, 1)],
        }),
      );
      await settle();

      expect(modeler.story.length).toBe(3);
      expect(modeler.canvas.zoom).not.toHaveBeenCalled();
    });

    it('should never move the view for a change made by hand, not even with its echo', async () => {
      await connectWithSnapshot();
      modeler.canvas.zoom.calls.reset();

      changeOnCanvas([actor('shape_1'), actor('shape_2'), outside]);
      await settle();
      eventSource.emit(
        'changed',
        change({ origin: CLIENT_ID, upserts: [element(outside, 1)] }),
      );
      await settle();

      expect(api.postChanges).toHaveBeenCalledTimes(1);
      expect(modeler.canvas.zoom).not.toHaveBeenCalled();
    });

    it('should not move the view when a foreign change only sets the title', async () => {
      await connectWithSnapshot();
      modeler.story = [actor('shape_1'), actor('shape_2')];
      modeler.canvas.viewbox.and.returnValue({
        ...VIEWBOX,
        x: 5000,
      });
      modeler.canvas.zoom.calls.reset();

      eventSource.emit('changed', change({ title: 'Offer 2' }));
      await settle();

      expect(modeler.canvas.zoom).not.toHaveBeenCalled();
    });
  });

  describe('changes from the service', () => {
    it('should draw a foreign change and keep the selection', async () => {
      await connectWithSnapshot();

      eventSource.emit(
        'changed',
        change({
          title: 'Offer 2',
          upserts: [
            element(actor('shape_1', 'Clerk'), 4),
            element(actor('shape_3'), 1),
          ],
          deletes: ['shape_2'],
        }),
      );
      await settle();

      expect(modeler.story).toEqual([
        actor('shape_1', 'Clerk'),
        actor('shape_3'),
      ]);
      expect(propertiesService.title()).toEqual('Offer 2');
      // what was selected and still exists is selected again
      expect(modeler.selection.select.calls.mostRecent().args[0]).toEqual([]);
      expect(modeler.imports.length).toBe(2);
    });

    it('should select again what was selected and is still there', async () => {
      await connectWithSnapshot();

      eventSource.emit(
        'changed',
        change({ upserts: [element(actor('shape_1', 'Clerk'), 4)] }),
      );
      await settle();

      expect(modeler.selection.select.calls.mostRecent().args[0]).toEqual([
        actor('shape_2'),
      ]);
    });

    it('should neither draw nor complain when another browser made the very same change first', async () => {
      await connectWithSnapshot();
      const theirs = element(actor('shape_1', 'Clerk'), 4);
      api.postChanges.and.resolveTo({
        revision: 12,
        accepted: [],
        rejected: [{ id: 'shape_1', reason: 'stale', current: theirs }],
      });
      modeler.story = [actor('shape_1', 'Clerk'), actor('shape_2')];
      const draws = modeler.imports.length;

      eventSource.emit(
        'changed',
        change({ origin: 'other-browser', upserts: [theirs] }),
      );
      await settle();

      expect(api.postChanges).toHaveBeenCalledTimes(1);
      expect(modeler.imports.length).toBe(draws);
      expect(snackbar.open).not.toHaveBeenCalled();
    });

    it('should not send a foreign change back (no echo)', async () => {
      await connectWithSnapshot();

      eventSource.emit(
        'changed',
        change({
          title: 'Offer 2',
          upserts: [element(actor('shape_1', 'Clerk'), 4)],
          deletes: ['shape_2'],
        }),
      );
      await settle();
      modeler.fireCommandStackChanged();
      await settle();

      expect(api.postChanges).not.toHaveBeenCalled();
    });

    it('should hand copies to the modeler, which changes what it is given', async () => {
      await connectWithSnapshot();

      eventSource.emit(
        'changed',
        change({ upserts: [element(actor('shape_1', 'Clerk'), 4)] }),
      );
      await settle();
      // the modeler changes the object in place, as a move by hand does
      modeler.story.find((bo) => bo.id === 'shape_1')!.x = 500;
      modeler.fireCommandStackChanged();
      await settle();

      expect(lastRequest().upserts).toEqual([
        {
          baseVersion: 4,
          businessObject: { ...actor('shape_1', 'Clerk'), x: 500 },
        },
      ]);
    });

    it('should neither draw nor send for the echo of an own request', async () => {
      await connectWithSnapshot();
      changeOnCanvas([actor('shape_1', 'Clerk'), actor('shape_2')]);
      await settle();
      const draws = modeler.imports.length;

      eventSource.emit(
        'changed',
        change({
          origin: CLIENT_ID,
          revision: 12,
          upserts: [element(actor('shape_1', 'Clerk'), 4)],
        }),
      );
      await settle();
      modeler.fireCommandStackChanged();
      await settle();

      expect(modeler.imports.length).toBe(draws);
      expect(api.postChanges).toHaveBeenCalledTimes(1);
    });

    it('should send local changes first, then apply the foreign change', async () => {
      await connectWithSnapshot();

      // a local change that is still waiting for the debounce
      changeOnCanvas([actor('shape_1'), actor('shape_2', 'Boss')]);
      eventSource.emit(
        'changed',
        change({ upserts: [element(actor('shape_1', 'Clerk'), 4)] }),
      );
      await settle();

      expect(log).toEqual(['post', 'draw']);
      expect(lastRequest().upserts).toEqual([
        { baseVersion: 5, businessObject: actor('shape_2', 'Boss') },
      ]);
      expect(modeler.story).toEqual([
        actor('shape_1', 'Clerk'),
        actor('shape_2', 'Boss'),
      ]);
      expect(api.postChanges).toHaveBeenCalledTimes(1);
    });

    it('should load the snapshot when a change belongs to another story', async () => {
      await connectWithSnapshot();
      api.getSnapshot.and.resolveTo(snapshot({ storyId: 'story-2' }));

      eventSource.emit('changed', change({ storyId: 'story-2' }));
      await settle();

      expect(api.getSnapshot).toHaveBeenCalledTimes(1);
    });
  });

  describe('render-request', () => {
    it('should deliver a PNG without title', async () => {
      await connectWithSnapshot();
      const png = new Blob(['png'], { type: 'image/png' });
      exportService.createPNGBlob.and.resolveTo(png);

      eventSource.emit('render-request', { requestId: 'r-1' });
      await settle();

      expect(exportService.createPNGBlob).toHaveBeenCalledOnceWith(false);
      expect(api.postRendering).toHaveBeenCalledOnceWith('r-1', png);
    });
  });

  describe('commit', () => {
    it('should send unsent changes, commit and show the result', async () => {
      const service = await connectWithSnapshot();
      api.commit.and.callFake(async () => {
        log.push('commit');
        return { committed: true, commitId: 'abc123' };
      });

      changeOnCanvas([actor('shape_1', 'Clerk'), actor('shape_2')]);
      service.commit();
      await settle();

      expect(log).toEqual(['post', 'commit']);
      expect(snackbar.open.calls.mostRecent().args[0]).toContain('abc123');
    });

    it('should show a failed commit', async () => {
      const service = await connectWithSnapshot();
      api.commit.and.rejectWith(new Error('HTTP error 500'));

      service.commit();
      await settle();

      expect(snackbar.open.calls.mostRecent().args[0]).toContain(
        'Commit failed',
      );
    });
  });
});
