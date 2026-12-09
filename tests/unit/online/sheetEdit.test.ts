import { describe, expect, it } from 'vitest';
import { acceptedEdit, editableFields } from '../../../packages/atlas-host/src/sheets/sheetEdit';
import { isTokenSheets } from '../../../packages/atlas-host/src/sheets/sheets';

const template = (players?: Record<string, string>): unknown => ({
  format: 'atlas-statblock-template', id: 't', layout: { blocks: [] },
  fields: [
    { key: 'hp', label: 'HP', type: 'number' },
    { key: 'ac', label: 'AC', type: 'number', formerKeys: ['armor'] },
    { key: 'notes', label: 'Notes', type: 'text' },
    { key: 'portrait', label: 'Portrait', type: 'image' },
    { key: 'secret', label: 'Secret', type: 'text' },
  ],
  ...(players ? { players } : {}),
});
const statblock = (players?: Record<string, string>, fields: Record<string, unknown> = {}): unknown => ({
  atlasTemplate: 't', template: template(players),
  fields: { name: 'Mira', hp: 12, ac: 14, notes: 'x', portrait: 'a.png', secret: 's', inspired: true, tags: ['a'], list: [1, 2], 'atlas-template': 't', ...fields },
});

describe('editableFields', () => {
  it('offers plain values of a template with no player settings, never reserved keys, images or lists', () => {
    expect(editableFields(statblock()).map((field) => field.key)).toEqual(['hp', 'ac', 'notes', 'secret', 'inspired']);
  });
  it('leaves out fields the template makes read-only or hidden', () => {
    expect(editableFields(statblock({ hp: 'read', secret: 'hidden', ac: 'edit' })).map((field) => field.key)).toEqual(['ac', 'notes', 'inspired']);
  });
  it('treats a setting this does not know as hidden, and honours a former key', () => {
    expect(editableFields(statblock({ hp: 'weird' })).map((field) => field.key)).not.toContain('hp');
    expect(editableFields(statblock({ armor: 'read' })).map((field) => field.key)).not.toContain('ac');
  });
  it('offers nothing without a read template or for another kind of stat block', () => {
    expect(editableFields({ atlasTemplate: 't', template: undefined, fields: { hp: 1 } })).toEqual([]);
    expect(editableFields({ atlasTemplate: 'custom-1', template: undefined, fields: { hp: 1 } })).toEqual([]);
    expect(editableFields({ name: 'Goblin', hp: 7 })).toEqual([]);
  });
  it('offers every plain value of a built-in template\'s note', () => {
    const generic = { atlasTemplate: 'builtin:generic-creature', template: undefined, fields: { name: 'Knight', image: 'a.webp', size: 'Tiny', senses: 'x', hp: 5, actions: [{ name: 'a' }], 'atlas-template': 'builtin:generic-creature', statblock: true } };
    expect(editableFields(generic).map((field) => field.key)).toEqual(['size', 'senses', 'hp']);
    expect(acceptedEdit(generic, 'size', 'Large')).toBe('Large');
    expect(acceptedEdit(generic, 'actions', 'x')).toBeNull();
  });
  it('skips keys that are paths', () => {
    expect(editableFields(statblock(undefined, { 'a.b': 1, '__proto__x': 2, 'x[0]': 3 })).map((field) => field.key)).not.toContain('a.b');
  });
});

describe('acceptedEdit', () => {
  it('accepts a value of the field\'s own kind', () => {
    expect(acceptedEdit(statblock(), 'hp', 30)).toBe(30);
    expect(acceptedEdit(statblock(), 'hp', '30')).toBe(30);
    expect(acceptedEdit(statblock(), 'notes', 'hello')).toBe('hello');
    expect(acceptedEdit(statblock(), 'inspired', false)).toBe(false);
  });
  it('refuses a key that is not offered, or a value of another kind', () => {
    expect(acceptedEdit(statblock({ hp: 'read' }), 'hp', 1)).toBeNull();
    expect(acceptedEdit(statblock(), 'portrait', 'x.png')).toBeNull();
    expect(acceptedEdit(statblock(), 'atlas-template', 'other')).toBeNull();
    expect(acceptedEdit(statblock(), 'hp', 'many')).toBeNull();
    expect(acceptedEdit(statblock(), 'hp', Number.POSITIVE_INFINITY)).toBeNull();
    expect(acceptedEdit(statblock(), 'hp', 1e12)).toBeNull();
    expect(acceptedEdit(statblock(), 'inspired', 'yes')).toBeNull();
    expect(acceptedEdit(statblock(), 'notes', 'a\nb')).toBeNull();
    expect(acceptedEdit(statblock(), 'notes', 'x'.repeat(501))).toBeNull();
    expect(acceptedEdit(statblock(), 42, 1)).toBeNull();
  });
});

describe('sheets message', () => {
  it('carries fields and rejects malformed ones', () => {
    const entry = { tokenId: 't1', name: 'Mira', resources: [], sheet: null };
    expect(isTokenSheets([{ ...entry, fields: [{ key: 'hp', label: 'HP', kind: 'number', value: 3 }] }])).toBe(true);
    expect(isTokenSheets([{ ...entry, fields: [{ key: 'hp', label: 'HP', kind: 'list', value: 3 }] }])).toBe(false);
    expect(isTokenSheets([{ ...entry, fields: [{ key: 'hp', label: 'HP', kind: 'number', value: { a: 1 } }] }])).toBe(false);
  });
});
