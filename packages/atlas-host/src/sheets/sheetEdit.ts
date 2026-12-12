/**
 * Which values of a stat block a player may change from their sheet, and whether an edit they ask for is one of them.
 *
 * Only a stat block made with an Atlas template (`atlas-template` in its note, a template file or a built-in one) can
 * be edited: its values are the note's properties, which the GM's Obsidian can write. A Fantasy Statblocks creature
 * lives in that plugin's data, so it is never offered.
 *
 * Every plain value of the note is offered (a number, a text, yes/no), at any depth: `hp`, `actions.0.name`. A value
 * is named by its path (`actions.0.name`); what the player sends is that path and a value, never a place to write,
 * and the GM's copy judges it again by the same list. Never offered: the note's structural keys (template id, links,
 * images), a field the template hides from players or sets to `read` (Atlas 0.9's `players`), and anything under a
 * property the GM listed as DM-only (any property of that name, at any depth). List items cannot be added or removed.
 */
import { CUSTOM_KEY, CUSTOM_LIMITS, FIELD_LIMITS, LIST_LIMITS, type FieldKind, type SheetField, type SheetList } from './sheets';
import { isTemplatedStatblock, type TemplatedStatblock } from './templateSheets';

export { FIELD_LIMITS, isSheetEditValue, isSheetFields, type FieldKind, type SheetField, type SheetList } from './sheets';

type Rec = Record<string, unknown>;
const isObject = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Keys that are never a player's to change (the stat block's links, images and housekeeping), at any depth. */
const RESERVED = new Set(['image', 'token-image', 'token', 'statblock', 'statblock-link', 'layout', 'path', 'extends', 'bestiary', 'note',
  'columns', 'mtime', 'monster', 'creature', 'aliases', 'cssclasses', 'cssclass', 'player', 'position', 'atlas-type', 'atlas-template', 'tags',
  'atlas-share']);
/** A key that is a plain property name: no dots (a dot joins a path), no brackets. */
const SAFE_KEY = /^[A-Za-z0-9_][A-Za-z0-9_ -]*$/;
const MAX_DEPTH = 6;
/** Property names compared without case, spaces, dashes and underscores: "DM notes", `dm-notes` and `dm_notes` are one. */
export const dmKey = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

interface DeclaredField { key: string; label: string; type: string; formerKeys: string[] }

function declared(template: unknown): Map<string, DeclaredField> {
  const found = new Map<string, DeclaredField>();
  if (!isObject(template) || !Array.isArray(template.fields)) return found;
  for (const raw of template.fields) {
    if (!isObject(raw) || typeof raw.key !== 'string' || !raw.key || found.has(raw.key)) continue;
    found.set(raw.key, {
      key: raw.key,
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : raw.key,
      type: typeof raw.type === 'string' ? raw.type : 'text',
      formerKeys: Array.isArray(raw.formerKeys) ? raw.formerKeys.filter((key): key is string => typeof key === 'string') : [],
    });
  }
  return found;
}

/** What the template lets players do with a key: its own setting, else one of its former keys', else edit (nothing set). */
function accessOf(template: unknown, field: DeclaredField | undefined, key: string): 'edit' | 'read' | 'hidden' {
  const players = isObject(template) && isObject(template.players) ? template.players : null;
  if (!players) return 'edit';
  const keys = [key, ...(field?.formerKeys ?? [])];
  for (const candidate of keys) {
    if (!Object.hasOwn(players, candidate)) continue;
    const stored = players[candidate];
    return stored === 'edit' || stored === 'read' ? stored : 'hidden';
  }
  return 'edit';
}

function kindOf(value: unknown): FieldKind | null {
  if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= FIELD_LIMITS.number ? 'number' : null;
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'string') return value.length <= FIELD_LIMITS.text ? 'text' : null;
  return null;
}

/** Image fields and the like are never editable, whatever the note holds. */
const NEVER_TYPES = new Set(['image', 'script']);

interface Collected { fields: SheetField[]; lists: SheetList[]; known: Map<string, DeclaredField>; template: unknown; hidden: Set<string> }

function collect(statblock: unknown, dmOnly: readonly string[]): Collected | null {
  if (!isTemplatedStatblock(statblock)) return null;
  const { template, fields } = statblock;
  // A built-in template's note has no file to read: Atlas gives no per-field settings for it, so every plain value is offered.
  const builtin = statblock.atlasTemplate.startsWith('builtin:');
  if (!isObject(template) && !builtin) return null;
  const known = declared(template);
  const hidden = new Set(dmOnly.map(dmKey).filter((name) => name.length > 0));
  const out: SheetField[] = [];
  const lists: SheetList[] = [];
  let visits = 0;

  const visit = (value: unknown, path: string[], labels: string[], depth: number): void => {
    if (++visits > 5000) return;
    const kind = kindOf(value);
    if (kind) {
      const key = path.join('.');
      if (out.length < FIELD_LIMITS.perToken && key.length <= FIELD_LIMITS.key) out.push({ key, label: labels.join(' › ').slice(0, FIELD_LIMITS.label), kind, value: value as SheetField['value'] });
      return;
    }
    if (depth >= MAX_DEPTH) return;
    if (Array.isArray(value) && value.length <= LIST_LIMITS.items && lists.length < LIST_LIMITS.perToken && path.join('.').length <= FIELD_LIMITS.key) {
      lists.push({ key: path.join('.'), label: labels.join(' › ').slice(0, FIELD_LIMITS.label), length: value.length });
    }
    const entries: [string, unknown][] | null = Array.isArray(value) ? value.map((item, index): [string, unknown] => [String(index), item])
      : isObject(value) ? Object.entries(value) : null;
    for (const [name, child] of entries ?? []) {
      if (!Array.isArray(value) && (RESERVED.has(name.toLowerCase()) || !SAFE_KEY.test(name))) continue;
      if (hidden.has(dmKey(name))) continue;
      visit(child, [...path, name], [...labels, Array.isArray(value) ? String(Number(name) + 1) : name], depth + 1);
    }
  };

  for (const [key, value] of Object.entries(fields)) {
    if (RESERVED.has(key.toLowerCase()) || key.length > FIELD_LIMITS.key || !SAFE_KEY.test(key) || hidden.has(dmKey(key))) continue;
    const field = known.get(key);
    if (field && NEVER_TYPES.has(field.type)) continue;
    if (accessOf(template, field, key) !== 'edit') continue;
    visit(value, [key], [field?.label ?? key], 0);
  }
  return { fields: out, lists, known, template, hidden };
}

/**
 * The values of `statblock` a player may change, in the note's order. Empty for anything but a template's stat block
 * whose template was read (while it is not, nothing is offered: it may hide fields). A built-in template's note has
 * no file to read and no player settings, so all its plain values are offered. `dmOnly` names properties the GM keeps
 * to themselves: neither they nor anything inside them is offered.
 */
export function editableFields(statblock: unknown, dmOnly: readonly string[] = []): SheetField[] {
  return collect(statblock, dmOnly)?.fields ?? [];
}

/** The lists of `statblock` a player may add items to and remove them from (same rules as `editableFields`). */
export function editableLists(statblock: unknown, dmOnly: readonly string[] = []): SheetList[] {
  return collect(statblock, dmOnly)?.lists ?? [];
}

/** Whether the player may send a new picture for the stat block: its note is editable, and nothing keeps `image` from them. */
export function imageEditable(statblock: unknown, dmOnly: readonly string[] = []): boolean {
  const found = collect(statblock, dmOnly);
  if (!found || found.hidden.has(dmKey('image'))) return false;
  return accessOf(found.template, found.known.get('image'), 'image') === 'edit';
}

/**
 * The value to write for an edit of `key`, as the note's own kind of value: null when the key is not one the player
 * may change, or the value is not one of that kind (a number the player sent as text is read as a number).
 */
export function acceptedEdit(statblock: unknown, key: unknown, value: unknown, dmOnly: readonly string[] = []): number | string | boolean | null {
  if (typeof key !== 'string') return null;
  const field = editableFields(statblock, dmOnly).find((candidate) => candidate.key === key);
  if (!field) return null;
  if (field.kind === 'boolean') return typeof value === 'boolean' ? value : null;
  if (field.kind === 'number') {
    const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    return typeof number === 'number' && Number.isFinite(number) && Math.abs(number) <= FIELD_LIMITS.number ? number : null;
  }
  return typeof value === 'string' && value.length <= FIELD_LIMITS.text ? value : null;
}

/**
 * Sets the value at `key` (a path like `actions.0.name`) of a note's properties, only where a value of that kind
 * already is: nothing is created, no list grows. False when it did not apply.
 */
export function setFieldValue(properties: unknown, key: string, value: number | string | boolean): boolean {
  const names = key.split('.');
  let at: unknown = properties;
  for (const [index, name] of names.entries()) {
    if (name === '__proto__' || name === 'constructor' || name === 'prototype') return false;
    const container = at as Record<string, unknown> | unknown[];
    if (typeof container !== 'object' || container === null || !Object.hasOwn(container, name)) return false;
    const child = (container as Record<string, unknown>)[name];
    if (index === names.length - 1) {
      if (typeof child !== typeof value) return false;
      (container as Record<string, unknown>)[name] = value;
      return true;
    }
    at = child;
  }
  return false;
}

/** The statblock's own check that it is one a note can hold values for (for the writer). */
export function isEditableStatblock(statblock: unknown): statblock is TemplatedStatblock {
  return isTemplatedStatblock(statblock) && (isObject(statblock.template) || statblock.atlasTemplate.startsWith('builtin:'));
}

/** A list item as empty as `sample` (same shape; nothing of what `sample` holds), so a new item never carries someone's text. */
function blankLike(sample: unknown, depth = 0): unknown {
  if (typeof sample === 'number') return 0;
  if (typeof sample === 'boolean') return false;
  if (Array.isArray(sample)) return [];
  if (isObject(sample) && depth < MAX_DEPTH) return Object.fromEntries(Object.entries(sample).map(([name, child]) => [name, blankLike(child, depth + 1)]));
  return '';
}

/**
 * Adds an item to (`add`, shaped like the last one) or removes the item `index` from (`remove`) the list at `key` of a
 * note's properties. False when there is no such list, or it is at its limit.
 */
export function changeList(properties: unknown, key: string, op: 'add' | 'remove', index?: number): boolean {
  let at: unknown = properties;
  for (const name of key.split('.')) {
    if (name === '__proto__' || name === 'constructor' || name === 'prototype') return false;
    if (typeof at !== 'object' || at === null || !Object.hasOwn(at, name)) return false;
    at = (at as Record<string, unknown>)[name];
  }
  if (!Array.isArray(at)) return false;
  if (op === 'add') {
    if (at.length >= LIST_LIMITS.items) return false;
    at.push(blankLike(at[at.length - 1]));
    return true;
  }
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= at.length) return false;
  at.splice(index, 1);
  return true;
}

/** The kinds of value a player's own field may hold, and what a new one starts as. */
export const CUSTOM_KINDS = ['text', 'number', 'boolean'] as const;
export type CustomKind = (typeof CUSTOM_KINDS)[number];
const CUSTOM_START: Record<CustomKind, string | number | boolean> = { text: '', number: 0, boolean: false };

/** A name for a player's own field: one line, not empty, not long. */
export function validCustomName(name: unknown): name is string {
  return typeof name === 'string' && name.trim().length > 0 && name.length <= CUSTOM_LIMITS.name && !/[\r\n]/.test(name);
}

/**
 * Whether the player may add fields of their own to the stat block: it is one a note can hold, nothing keeps
 * `custom-fields` from players (the template's `players`, the GM's DM-only list), and the list has room.
 */
export function customFieldsAllowed(statblock: unknown, properties: unknown = undefined, dmOnly: readonly string[] = []): boolean {
  const found = collect(statblock, dmOnly);
  if (!found || found.hidden.has(dmKey(CUSTOM_KEY))) return false;
  if (accessOf(found.template, found.known.get(CUSTOM_KEY), CUSTOM_KEY) !== 'edit') return false;
  const current = isObject(properties) ? properties[CUSTOM_KEY] : isTemplatedStatblock(statblock) ? statblock.fields[CUSTOM_KEY] : undefined;
  if (current === undefined) return true;
  return Array.isArray(current) && current.length < CUSTOM_LIMITS.fields;
}

/** Adds a field of the player's own (`{ name, value }`) to the note's properties; false when the list is not one or is full. */
export function addCustomField(properties: unknown, name: string, kind: CustomKind): boolean {
  if (!isObject(properties) || !validCustomName(name) || !CUSTOM_KINDS.includes(kind)) return false;
  const current = properties[CUSTOM_KEY];
  if (current !== undefined && !Array.isArray(current)) return false;
  if ((current?.length ?? 0) >= CUSTOM_LIMITS.fields) return false;
  const list: unknown[] = current ?? [];
  list.push({ name: name.trim(), value: CUSTOM_START[kind] });
  properties[CUSTOM_KEY] = list;
  return true;
}
