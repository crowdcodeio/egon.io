import { BusinessObject } from 'src/app/domain/entities/business-object';
import { ElementTypes } from 'src/app/domain/entities/element-types';
import {
  fingerprintOfProperties,
  KnownStory,
} from 'src/app/tools/sync/domain/known-story';
import { diffStory, isEmptyDiff } from 'src/app/tools/sync/domain/story-diff';
import {
  SyncChange,
  SyncChangesRequest,
  SyncElement,
  SyncSnapshot,
} from 'src/app/tools/sync/domain/sync-types';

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

function activity(id: string, source: string, target: string): BusinessObject {
  return {
    id,
    name: 'sends',
    type: ElementTypes.ACTIVITY,
    number: 1,
    source,
    target,
    waypoints: [],
  } as unknown as BusinessObject;
}

function element(businessObject: BusinessObject, version: number): SyncElement {
  return { id: businessObject.id, version, businessObject };
}

function snapshot(...elements: SyncElement[]): SyncSnapshot {
  return {
    storyId: 'story-1',
    revision: 10,
    title: 'Offer',
    description: '',
    scope: null,
    iconSet: null,
    elements,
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

const neverNewId = () => {
  throw new Error('no new id expected');
};

describe('KnownStory', () => {
  let known: KnownStory;

  beforeEach(() => {
    known = new KnownStory();
    known.applySnapshot(
      snapshot(element(actor('shape_1'), 3), element(actor('shape_2'), 5)),
    );
  });

  it('should take over a snapshot', () => {
    expect(known.storyId).toEqual('story-1');
    expect(known.revision).toBe(10);
    expect(known.title).toEqual('Offer');
    expect(known.elements.get('shape_1')?.version).toBe(3);
    expect(known.businessObjects().map((bo) => bo.id)).toEqual([
      'shape_1',
      'shape_2',
    ]);
  });

  it('should hand out copies, so that the modeler cannot change the known state', () => {
    known.businessObjects()[0].name = 'changed by modeler';

    expect(known.elements.get('shape_1')?.businessObject.name).toEqual(
      'Customer',
    );
  });

  describe('applyChange', () => {
    it('should take over newer elements, deletes and properties', () => {
      const applied = known.applyChange(
        change({
          title: 'Offer 2',
          upserts: [
            element(actor('shape_1', 'Clerk'), 4),
            element(actor('shape_3'), 1),
          ],
          deletes: ['shape_2'],
        }),
      );

      expect(applied.upserts.map((e) => e.id)).toEqual(['shape_1', 'shape_3']);
      expect(applied.deletes).toEqual(['shape_2']);
      expect(applied.propertiesChanged).toBeTrue();
      expect(known.elements.get('shape_1')?.version).toBe(4);
      expect(known.elements.has('shape_2')).toBeFalse();
      expect(known.title).toEqual('Offer 2');
      expect(known.revision).toBe(11);
    });

    it('should skip what is already known: the echo of an own request', () => {
      const applied = known.applyChange(
        change({
          origin: 'me',
          upserts: [element(actor('shape_1'), 3)],
          deletes: ['shape_gone_before'],
        }),
      );

      expect(applied).toEqual({
        upserts: [],
        deletes: [],
        propertiesChanged: false,
      });
    });
  });

  describe('applyAccepted', () => {
    it('should remember the new version together with what was sent', () => {
      const request: SyncChangesRequest = {
        clientId: 'me',
        storyId: 'story-1',
        title: 'Offer 2',
        upserts: [
          { baseVersion: 3, businessObject: actor('shape_1', 'Clerk') },
          { baseVersion: 0, businessObject: actor('shape_3') },
        ],
        deletes: [{ id: 'shape_2', baseVersion: 5 }],
      };

      known.applyAccepted(request, {
        revision: 12,
        accepted: [
          { id: 'shape_1', version: 4 },
          { id: 'shape_3', version: 1 },
          { id: 'shape_2', version: 6 },
        ],
        rejected: [],
      });

      expect(known.elements.get('shape_1')).toEqual(
        element(actor('shape_1', 'Clerk'), 4),
      );
      expect(known.elements.get('shape_3')?.version).toBe(1);
      expect(known.elements.has('shape_2')).toBeFalse();
      expect(known.title).toEqual('Offer 2');
      expect(known.description).toEqual('');
      expect(known.revision).toBe(12);
    });

    it('should leave a rejected element as it was known', () => {
      const request: SyncChangesRequest = {
        clientId: 'me',
        storyId: 'story-1',
        upserts: [
          { baseVersion: 3, businessObject: actor('shape_1', 'Clerk') },
        ],
        deletes: [],
      };

      known.applyAccepted(request, {
        revision: 12,
        accepted: [],
        rejected: [],
      });

      expect(known.elements.get('shape_1')).toEqual(
        element(actor('shape_1'), 3),
      );
    });
  });

  describe('resolveRejections', () => {
    it('should set a stale element back to the current state of the server', () => {
      const local = [actor('shape_1', 'my name'), actor('shape_2')];
      const current = element(actor('shape_1', 'their name'), 4);

      const { story } = known.resolveRejections(
        [{ id: 'shape_1', reason: 'stale', current }],
        local,
        neverNewId,
      );

      expect(story.find((bo) => bo.id === 'shape_1')?.name).toEqual(
        'their name',
      );
      expect(known.elements.get('shape_1')?.version).toBe(4);
      // nothing is left to send
      expect(isEmptyDiff(diffStory(known.elements, story))).toBeTrue();
    });

    it('should bring back a stale element that was deleted locally', () => {
      const current = element(actor('shape_1', 'their name'), 4);

      const { story } = known.resolveRejections(
        [{ id: 'shape_1', reason: 'stale', current }],
        [actor('shape_2')],
        neverNewId,
      );

      expect(story.map((bo) => bo.id).sort()).toEqual(['shape_1', 'shape_2']);
    });

    it('should remove an element that is gone', () => {
      const { story } = known.resolveRejections(
        [{ id: 'shape_1', reason: 'gone', current: null }],
        [actor('shape_1', 'my name'), actor('shape_2')],
        neverNewId,
      );

      expect(story.map((bo) => bo.id)).toEqual(['shape_2']);
      expect(known.elements.has('shape_1')).toBeFalse();
      expect(isEmptyDiff(diffStory(known.elements, story))).toBeTrue();
    });

    it('should give a duplicate a new id, keep its connections and add the element that owns the id', () => {
      const local = [
        actor('shape_1'),
        actor('shape_2'),
        actor('shape_7', 'mine'),
        activity('connection_1', 'shape_1', 'shape_7'),
      ];
      const current = element(actor('shape_7', 'theirs'), 1);

      const { story } = known.resolveRejections(
        [{ id: 'shape_7', reason: 'duplicate', current }],
        local,
        () => 'shape_8',
      );

      expect(story.find((bo) => bo.id === 'shape_7')?.name).toEqual('theirs');
      expect(story.find((bo) => bo.id === 'shape_8')?.name).toEqual('mine');
      expect(
        (
          story.find((bo) => bo.id === 'connection_1') as unknown as {
            target: string;
          }
        ).target,
      ).toEqual('shape_8');

      // the own element is sent again as new, under its new id
      const diff = diffStory(known.elements, story);
      expect(
        diff.upserts.map((u) => [u.baseVersion, u.businessObject.id]),
      ).toEqual([
        [0, 'shape_8'],
        [0, 'connection_1'],
      ]);
      expect(diff.deletes).toEqual([]);
    });

    it('should set an invalid change of a known element back to the known state', () => {
      const { story, suppressed } = known.resolveRejections(
        [{ id: 'shape_1', reason: 'invalid', current: null }],
        [actor('shape_1', ''), actor('shape_2')],
        neverNewId,
      );

      expect(story.find((bo) => bo.id === 'shape_1')?.name).toEqual('Customer');
      expect(suppressed.size).toBe(0);
    });

    it('should keep an invalid new element, but not send it again unchanged', () => {
      const local = [actor('shape_1'), actor('shape_2'), actor('shape_9', '')];

      const { story, suppressed } = known.resolveRejections(
        [{ id: 'shape_9', reason: 'invalid', current: null }],
        local,
        neverNewId,
      );

      expect(story.map((bo) => bo.id)).toContain('shape_9');
      expect(
        isEmptyDiff(diffStory(known.elements, story, suppressed)),
      ).toBeTrue();
    });
  });

  describe('fingerprintOfProperties', () => {
    it('should treat no scope and an empty scope as the same', () => {
      const base = { title: 'a', description: 'b' };

      expect(fingerprintOfProperties({ ...base, scope: null })).toEqual(
        fingerprintOfProperties({ ...base, scope: {} }),
      );
    });

    it('should see a changed title', () => {
      const base = { description: 'b', scope: null };

      expect(fingerprintOfProperties({ ...base, title: 'a' })).not.toEqual(
        fingerprintOfProperties({ ...base, title: 'c' }),
      );
    });
  });
});
