/**
 * Which values of a stat block a player may change from their sheet, and whether an edit they ask for is one of them.
 *
 * Only a stat block made with an Atlas template (`atlas-template` in its note) can be edited: its values are the
 * note's properties, which the GM's Obsidian can write. A Fantasy Statblocks creature lives in that plugin's data and
 * a built-in template's values in Atlas's code, so they are never offered.
 *
 * What is offered is decided here, on the GM's copy, and an edit is judged again by the same list when it arrives:
 * the player names a key and a value, never a place to write. A field the template hides from players or sets to
 * `read` (Atlas 0.9's `players`) is never offered; a reserved key (images, links, template id…) never is; only plain
 * values (a number, a short text, yes/no) are, never lists or records.
 */
import { FIELD_LIMITS, type FieldKind, type SheetField } from './sheets';
import { isTemplatedStatblock, type TemplatedStatblock } from './templateSheets';

export { FIELD_LIMITS, isSheetEditValue, isSheetFields, type FieldKind, type SheetField } from './sheets';

type Rec = Record<string, unknown>;
const isObject = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Keys that are never a player's to change (the stat block's links, images and housekeeping). */
const RESERVED = new Set(['image', 'token-image', 'token', 'statblock', 'statblock-link', 'layout', 'path', 'extends', 'bestiary', 'note',
  'columns', 'mtime', 'monster', 'creature', 'aliases', 'cssclasses', 'cssclass', 'player', 'position', 'atlas-type', 'atlas-template', 'tags',
  'atlas-share', 'name']);
/** A key that is a plain property name: no path, no dots, no brackets. */
const SAFE_KEY = /^[A-Za-z0-9_][A-Za-z0-9_ -]*$/;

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
  if (typeof value === 'string') return value.length <= FIELD_LIMITS.text && !value.includes('\n') ? 'text' : null;
  return null;
}

/** Image fields and the like are never editable, whatever the note holds. */
const NEVER_TYPES = new Set(['image', 'script']);

/**
 * The values of `statblock` a player may change, in the note's order. Empty for anything but a template's stat block
 * whose template was read (while it is not, nothing is offered: it may hide fields). A built-in template's note has
 * no file to read and no player settings, so all its plain values are offered.
 */
export function editableFields(statblock: unknown): SheetField[] {
  if (!isTemplatedStatblock(statblock)) return [];
  const { template, fields } = statblock;
  // A built-in template's note has no file to read: Atlas gives no per-field settings for it, so every plain value is offered.
  const builtin = statblock.atlasTemplate.startsWith('builtin:');
  if (!isObject(template) && !builtin) return [];
  const known = declared(template);
  const out: SheetField[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (RESERVED.has(key) || key.length > FIELD_LIMITS.key || !SAFE_KEY.test(key)) continue;
    const field = known.get(key);
    if (field && NEVER_TYPES.has(field.type)) continue;
    if (accessOf(template, field, key) !== 'edit') continue;
    const kind = kindOf(value);
    if (!kind) continue;
    out.push({ key, label: (field?.label ?? key).slice(0, FIELD_LIMITS.label), kind, value: value as SheetField['value'] });
    if (out.length >= FIELD_LIMITS.perToken) break;
  }
  return out;
}

/**
 * The value to write for an edit of `key`, as the note's own kind of value: null when the key is not one the player
 * may change, or the value is not one of that kind (a number the player sent as text is read as a number).
 */
export function acceptedEdit(statblock: unknown, key: unknown, value: unknown): number | string | boolean | null {
  if (typeof key !== 'string') return null;
  const field = editableFields(statblock).find((candidate) => candidate.key === key);
  if (!field) return null;
  if (field.kind === 'boolean') return typeof value === 'boolean' ? value : null;
  if (field.kind === 'number') {
    const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    return typeof number === 'number' && Number.isFinite(number) && Math.abs(number) <= FIELD_LIMITS.number ? number : null;
  }
  return typeof value === 'string' && value.length <= FIELD_LIMITS.text && !/[\r\n]/.test(value) ? value : null;
}

/** The statblock's own check that it is one a note can hold values for (for the writer). */
export function isEditableStatblock(statblock: unknown): statblock is TemplatedStatblock {
  return isTemplatedStatblock(statblock) && (isObject(statblock.template) || statblock.atlasTemplate.startsWith('builtin:'));
}
