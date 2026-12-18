import { BusinessObject } from 'src/app/domain/entities/business-object';
import { ElementTypes } from 'src/app/domain/entities/element-types';
import {
  SyncDelete,
  SyncElement,
  SyncUpsert,
} from 'src/app/tools/sync/domain/sync-types';

export interface StoryDiff {
  upserts: SyncUpsert[];
  deletes: SyncDelete[];
}

/** Helpers the element factory attaches to every businessObject; they are not part of the story. */
const HELPER_KEYS: ReadonlySet<string> = new Set(['get', 'set', '$instanceOf']);

/**
 * Egon removes `parent` and `children` from a businessObject on every import and only writes `parent` again when
 * the element is moved. They are therefore sent along, but do not count as a difference.
 */
const KEYS_IGNORED_IN_COMPARISON: ReadonlySet<string> = new Set([
  'parent',
  'children',
]);

type Plain =
  null | boolean | number | string | Plain[] | { [key: string]: Plain };

/**
 * Reduces a value to what JSON can carry: no functions, no `undefined` (treated as missing), keys in sorted order.
 * Returns `undefined` for values that have no JSON representation.
 */
function normalize(
  value: unknown,
  ignoredKeys: ReadonlySet<string>,
): Plain | undefined {
  if (value === null) {
    return null;
  }
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      return Number.isFinite(value) ? value : null;
    case 'object':
      break;
    default:
      return undefined;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => normalize(entry, HELPER_KEYS) ?? null);
  }
  const result: { [key: string]: Plain } = {};
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record).sort()) {
    if (ignoredKeys.has(key)) {
      continue;
    }
    const normalized = normalize(record[key], HELPER_KEYS);
    if (normalized !== undefined) {
      result[key] = normalized;
    }
  }
  return result;
}

/** A deep copy of the businessObject with only its JSON-capable fields. This is what is sent and what is drawn. */
export function toPlainBusinessObject(
  businessObject: BusinessObject,
): BusinessObject {
  const plain = normalize(
    businessObject,
    new Set([...HELPER_KEYS, 'children']),
  );
  return plain as unknown as BusinessObject;
}

/** Canonical text of a businessObject. Two businessObjects with the same fingerprint are the same for the sync. */
export function fingerprint(businessObject: BusinessObject): string {
  return JSON.stringify(
    normalize(
      businessObject,
      new Set([...HELPER_KEYS, ...KEYS_IGNORED_IN_COMPARISON]),
    ),
  );
}

export function isSameBusinessObject(
  a: BusinessObject,
  b: BusinessObject,
): boolean {
  return fingerprint(a) === fingerprint(b);
}

export function isConnection(businessObject: BusinessObject): boolean {
  return (
    businessObject.type === ElementTypes.ACTIVITY ||
    businessObject.type === ElementTypes.CONNECTION
  );
}

/**
 * Compares the current story with the state last known from the server, per element id.
 *
 * @param known the last known server state per id
 * @param current the businessObjects currently on the canvas
 * @param suppressed fingerprints per id that must not be sent again (rejected as invalid by the server)
 */
export function diffStory(
  known: ReadonlyMap<string, SyncElement>,
  current: BusinessObject[],
  suppressed: ReadonlyMap<string, string> = new Map(),
): StoryDiff {
  const upserts: SyncUpsert[] = [];
  const currentIds = new Set<string>();

  for (const businessObject of current) {
    if (!businessObject?.id) {
      continue;
    }
    currentIds.add(businessObject.id);

    const currentFingerprint = fingerprint(businessObject);
    if (suppressed.get(businessObject.id) === currentFingerprint) {
      continue;
    }

    const knownElement = known.get(businessObject.id);
    if (!knownElement) {
      upserts.push({
        baseVersion: 0,
        businessObject: toPlainBusinessObject(businessObject),
      });
    } else if (
      fingerprint(knownElement.businessObject) !== currentFingerprint
    ) {
      upserts.push({
        baseVersion: knownElement.version,
        businessObject: toPlainBusinessObject(businessObject),
      });
    }
  }

  // shapes first, so that a connection never precedes its source or target
  upserts.sort(
    (a, b) =>
      Number(isConnection(a.businessObject)) -
      Number(isConnection(b.businessObject)),
  );

  const deletes: SyncDelete[] = [];
  known.forEach((element, id) => {
    if (!currentIds.has(id)) {
      deletes.push({ id, baseVersion: element.version });
    }
  });

  return { upserts, deletes };
}

export function isEmptyDiff(diff: StoryDiff): boolean {
  return diff.upserts.length === 0 && diff.deletes.length === 0;
}
