import { BusinessObject } from 'src/app/domain/entities/business-object';
import { ElementTypes } from 'src/app/domain/entities/element-types';
import {
  diffStory,
  fingerprint,
  isEmptyDiff,
  isSameBusinessObject,
  toPlainBusinessObject,
} from 'src/app/tools/sync/domain/story-diff';
import { SyncElement } from 'src/app/tools/sync/domain/sync-types';

function actor(id: string, overrides: object = {}): BusinessObject {
  return {
    id,
    name: 'Customer',
    type: ElementTypes.ACTOR + 'Person',
    x: 100,
    y: 100,
    pickedColor: 'black',
    ...overrides,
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
    waypoints: [
      { x: 1, y: 2, original: { x: 0, y: 0 } },
      { x: 3, y: 4 },
    ],
    pickedColor: 'black',
  } as unknown as BusinessObject;
}

function known(...elements: SyncElement[]): Map<string, SyncElement> {
  return new Map(elements.map((element) => [element.id, element]));
}

describe('story-diff', () => {
  describe('fingerprint', () => {
    it('should not depend on the order of the keys', () => {
      const a = { id: 'shape_1', name: 'A', x: 1, y: 2 } as BusinessObject;
      const b = { y: 2, x: 1, name: 'A', id: 'shape_1' } as BusinessObject;

      expect(fingerprint(a)).toEqual(fingerprint(b));
    });

    it('should not depend on the order of the keys in nested objects', () => {
      const a = activity('connection_1', 'shape_1', 'shape_2');
      const b = {
        ...a,
        waypoints: [
          { original: { y: 0, x: 0 }, y: 2, x: 1 },
          { y: 4, x: 3 },
        ],
      } as unknown as BusinessObject;

      expect(isSameBusinessObject(a, b)).toBeTrue();
    });

    it('should treat undefined as missing', () => {
      const a = actor('shape_1', { height: undefined, width: undefined });
      const b = actor('shape_1');

      expect(isSameBusinessObject(a, b)).toBeTrue();
    });

    it('should tell null from missing', () => {
      const a = actor('shape_1', { number: null });
      const b = actor('shape_1');

      expect(isSameBusinessObject(a, b)).toBeFalse();
    });

    it('should ignore the helper functions of the element factory', () => {
      const a = actor('shape_1', {
        get: () => 'shape_1',
        set: () => undefined,
      });
      Object.defineProperty(a, '$instanceOf', { value: () => true });

      expect(isSameBusinessObject(a, actor('shape_1'))).toBeTrue();
    });

    it('should ignore parent and children, which Egon drops on every import', () => {
      const a = actor('shape_1', { parent: 'shape_9', children: [] });

      expect(isSameBusinessObject(a, actor('shape_1'))).toBeTrue();
    });

    it('should see a changed value', () => {
      expect(
        isSameBusinessObject(actor('shape_1'), actor('shape_1', { x: 101 })),
      ).toBeFalse();
    });

    it('should see a changed waypoint', () => {
      const a = activity('connection_1', 'shape_1', 'shape_2');
      const b = toPlainBusinessObject(a) as unknown as {
        waypoints: { x: number }[];
      };
      b.waypoints[1].x = 30;

      expect(
        isSameBusinessObject(a, b as unknown as BusinessObject),
      ).toBeFalse();
    });
  });

  describe('toPlainBusinessObject', () => {
    it('should return a deep copy without functions and children, but with parent', () => {
      const original = activity('connection_1', 'shape_1', 'shape_2');
      Object.assign(original, {
        get: () => 'x',
        parent: 'shape_9',
        children: [],
      });

      const plain = toPlainBusinessObject(original) as unknown as Record<
        string,
        unknown
      >;

      expect(plain['get']).toBeUndefined();
      expect(plain['children']).toBeUndefined();
      expect(plain['parent']).toEqual('shape_9');
      expect(plain['waypoints']).toEqual(
        (original as unknown as Record<string, unknown>)['waypoints'],
      );
      expect(plain['waypoints']).not.toBe(
        (original as unknown as Record<string, unknown>)['waypoints'],
      );
    });
  });

  describe('diffStory', () => {
    it('should report nothing for an unchanged story, even with another key order', () => {
      const knownActor = actor('shape_1');
      const current = {
        pickedColor: 'black',
        y: 100,
        x: 100,
        type: ElementTypes.ACTOR + 'Person',
        name: 'Customer',
        id: 'shape_1',
        get: () => 'shape_1',
        height: undefined,
      } as unknown as BusinessObject;

      const diff = diffStory(
        known({ id: 'shape_1', version: 3, businessObject: knownActor }),
        [current],
      );

      expect(isEmptyDiff(diff)).toBeTrue();
    });

    it('should report a new element with baseVersion 0', () => {
      const diff = diffStory(known(), [actor('shape_1')]);

      expect(diff.deletes).toEqual([]);
      expect(diff.upserts).toEqual([
        { baseVersion: 0, businessObject: actor('shape_1') },
      ]);
    });

    it('should report a changed element with the known version', () => {
      const diff = diffStory(
        known(
          { id: 'shape_1', version: 3, businessObject: actor('shape_1') },
          { id: 'shape_2', version: 5, businessObject: actor('shape_2') },
        ),
        [actor('shape_1', { name: 'Clerk' }), actor('shape_2')],
      );

      expect(diff.deletes).toEqual([]);
      expect(diff.upserts).toEqual([
        { baseVersion: 3, businessObject: actor('shape_1', { name: 'Clerk' }) },
      ]);
    });

    it('should report a deleted element with the known version', () => {
      const diff = diffStory(
        known(
          { id: 'shape_1', version: 3, businessObject: actor('shape_1') },
          { id: 'shape_2', version: 5, businessObject: actor('shape_2') },
        ),
        [actor('shape_2')],
      );

      expect(diff.upserts).toEqual([]);
      expect(diff.deletes).toEqual([{ id: 'shape_1', baseVersion: 3 }]);
    });

    it('should send only JSON-capable fields', () => {
      const current = actor('shape_1', { get: () => 'shape_1' });

      const diff = diffStory(known(), [current]);

      expect(
        Object.keys(diff.upserts[0].businessObject).includes('get'),
      ).toBeFalse();
    });

    it('should put shapes before connections', () => {
      const diff = diffStory(known(), [
        activity('connection_1', 'shape_1', 'shape_2'),
        actor('shape_1'),
        actor('shape_2'),
      ]);

      expect(diff.upserts.map((upsert) => upsert.businessObject.id)).toEqual([
        'shape_1',
        'shape_2',
        'connection_1',
      ]);
    });

    it('should not send an element again that was rejected as invalid and has not changed', () => {
      const current = actor('shape_1');
      const suppressed = new Map([['shape_1', fingerprint(current)]]);

      expect(isEmptyDiff(diffStory(known(), [current], suppressed))).toBeTrue();
      expect(
        diffStory(known(), [actor('shape_1', { x: 5 })], suppressed).upserts
          .length,
      ).toBe(1);
    });
  });
});
