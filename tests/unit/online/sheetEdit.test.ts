import { describe, expect, it } from 'vitest';
import { acceptedEdit, addCustomField, changeList, customFieldsAllowed, editableFields, editableLists, imageEditable, setFieldValue } from '../../../packages/atlas-host/src/sheets/sheetEdit';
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
  fields: { name: 'Mira', hp: 12, ac: 14, notes: 'x', portrait: 'a.png', secret: 's', inspired: true, tags: ['a'], 'atlas-template': 't', ...fields },
});
const keys = (list: { key: string }[]): string[] => list.map((field) => field.key);

describe('editableFields', () => {
  it('offers plain values of a template with no player settings, never reserved keys or images', () => {
    expect(keys(editableFields(statblock()))).toEqual(['name', 'hp', 'ac', 'notes', 'secret', 'inspired']);
  });
  it('offers values inside lists and blocks, by path', () => {
    const fields = editableFields(statblock(undefined, { actions: [{ name: 'Claws', damage: { dice: '1d6', bonus: 2 } }], speed: { walk: 30 } }));
    expect(keys(fields)).toEqual(expect.arrayContaining(['actions.0.name', 'actions.0.damage.dice', 'actions.0.damage.bonus', 'speed.walk']));
    expect(fields.find((field) => field.key === 'actions.0.name')?.label).toBe('actions › 1 › name');
  });
  it('leaves out fields the template makes read-only or hidden, with what is inside them', () => {
    const listed = keys(editableFields(statblock({ hp: 'read', secret: 'hidden', ac: 'edit' }, { secret: { a: 'x' } })));
    expect(listed).toEqual(['name', 'ac', 'notes', 'inspired']);
  });
  it('treats a setting this does not know as hidden, and honours a former key', () => {
    expect(keys(editableFields(statblock({ hp: 'weird' })))).not.toContain('hp');
    expect(keys(editableFields(statblock({ armor: 'read' })))).not.toContain('ac');
  });
  it('leaves out what the GM keeps to themselves, at any depth and however it is spelled', () => {
    const extra = { 'DM notes': 'plans', actions: [{ name: 'Claws', 'dm_notes': 'x' }], deep: { 'dm-notes': { a: 1 }, ok: 1 } };
    const listed = keys(editableFields(statblock(undefined, extra), ['dm-notes']));
    expect(listed).toEqual(expect.arrayContaining(['actions.0.name', 'deep.ok']));
    expect(listed.filter((key) => /dm/i.test(key))).toEqual([]);
    expect(listed.filter((key) => key.startsWith('deep.') && key !== 'deep.ok')).toEqual([]);
    expect(keys(editableFields(statblock(undefined, extra)))).toContain('DM notes');
  });
  it('offers every plain value of a built-in template\'s note', () => {
    const generic = { atlasTemplate: 'builtin:generic-creature', template: null, fields: { name: 'Knight', image: 'a.webp', size: 'Tiny', senses: 'x', actions: [{ name: 'a' }], 'atlas-template': 'builtin:generic-creature', statblock: true } };
    expect(keys(editableFields(generic))).toEqual(['name', 'size', 'senses', 'actions.0.name']);
    expect(acceptedEdit(generic, 'size', 'Large')).toBe('Large');
    expect(acceptedEdit(generic, 'actions.0.name', 'Bite')).toBe('Bite');
    expect(acceptedEdit(generic, 'actions', 'x')).toBeNull();
    expect(acceptedEdit(generic, 'image', 'x.png')).toBeNull();
  });
  it('offers nothing without a read template or for another kind of stat block', () => {
    expect(editableFields({ atlasTemplate: 't', template: undefined, fields: { hp: 1 } })).toEqual([]);
    expect(editableFields({ atlasTemplate: 'custom-1', template: null, fields: { hp: 1 } })).toEqual([]);
    expect(editableFields({ name: 'Goblin', hp: 7 })).toEqual([]);
  });
  it('skips keys that are paths and caps how many values one sheet offers', () => {
    expect(keys(editableFields(statblock(undefined, { 'a.b': 1, 'x[0]': 3 })))).not.toContain('a.b');
    const many = Object.fromEntries(Array.from({ length: 400 }, (_, index) => [`f${index}`, index]));
    expect(editableFields(statblock(undefined, many))).toHaveLength(150);
  });
});

describe('acceptedEdit', () => {
  it('accepts a value of the field\'s own kind', () => {
    expect(acceptedEdit(statblock(), 'hp', 30)).toBe(30);
    expect(acceptedEdit(statblock(), 'hp', '30')).toBe(30);
    expect(acceptedEdit(statblock(), 'notes', 'hello')).toBe('hello');
    expect(acceptedEdit(statblock(), 'notes', 'a\nb')).toBe('a\nb');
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
    expect(acceptedEdit(statblock(), 'notes', 'x'.repeat(2001))).toBeNull();
    expect(acceptedEdit(statblock(), 42, 1)).toBeNull();
  });
  it('refuses a DM-only property even when the player names it', () => {
    const extra = { 'dm-notes': 'plans' };
    expect(acceptedEdit(statblock(undefined, extra), 'dm-notes', 'mine', ['DM notes'])).toBeNull();
    expect(acceptedEdit(statblock(undefined, extra), 'dm-notes', 'mine')).toBe('mine');
  });
});

describe('setFieldValue', () => {
  it('sets a value that is already there, at any depth, of the same kind', () => {
    const note = { hp: 3, actions: [{ name: 'Claws', damage: { bonus: 2 } }] };
    expect(setFieldValue(note, 'hp', 9)).toBe(true);
    expect(setFieldValue(note, 'actions.0.name', 'Bite')).toBe(true);
    expect(setFieldValue(note, 'actions.0.damage.bonus', 5)).toBe(true);
    expect(note).toEqual({ hp: 9, actions: [{ name: 'Bite', damage: { bonus: 5 } }] });
  });
  it('creates nothing and never changes the kind of a value', () => {
    const note = { hp: 3, actions: [{ name: 'Claws' }] };
    expect(setFieldValue(note, 'mp', 1)).toBe(false);
    expect(setFieldValue(note, 'actions.1.name', 'x')).toBe(false);
    expect(setFieldValue(note, 'hp', 'many')).toBe(false);
    expect(setFieldValue(note, 'actions', 'x')).toBe(false);
    expect(setFieldValue(note, '__proto__.polluted', true)).toBe(false);
    expect(setFieldValue(note, 'constructor.prototype.x', 1)).toBe(false);
    expect(note).toEqual({ hp: 3, actions: [{ name: 'Claws' }] });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('lists', () => {
  const withLists = (players?: Record<string, string>): unknown => statblock(players, { actions: [{ name: 'Claws', bonus: 4 }, { name: 'Bite', bonus: 5 }], spells: ['a', 'b'], 'dm-notes': [{ x: 'secret' }] });
  it('offers the lists a player may grow, not DM-only ones nor read-only ones', () => {
    expect(editableLists(withLists(), ['dm-notes']).map((list) => [list.key, list.length])).toEqual([['actions', 2], ['spells', 2]]);
    expect(editableLists(withLists()).map((list) => list.key)).toContain('dm-notes');
    expect(editableLists(withLists({ spells: 'read' }), ['dm-notes']).map((list) => list.key)).toEqual(['actions']);
    expect(editableLists({ name: 'Goblin' })).toEqual([]);
  });
  it('adds an item shaped like the last one but empty, and removes one by index', () => {
    const note = { actions: [{ name: 'Claws', bonus: 4, ok: true }], spells: ['a'] };
    expect(changeList(note, 'actions', 'add')).toBe(true);
    expect(note.actions[1]).toEqual({ name: '', bonus: 0, ok: false });
    expect(changeList(note, 'spells', 'add')).toBe(true);
    expect(note.spells).toEqual(['a', '']);
    expect(changeList(note, 'actions', 'remove', 0)).toBe(true);
    expect(note.actions).toEqual([{ name: '', bonus: 0, ok: false }]);
  });
  it('refuses what is not a list, a bad index, a full list, and a path out of the note', () => {
    const note = { hp: 3, actions: [{ name: 'a' }], big: Array.from({ length: 60 }, () => 'x') };
    expect(changeList(note, 'hp', 'add')).toBe(false);
    expect(changeList(note, 'nope', 'add')).toBe(false);
    expect(changeList(note, 'actions', 'remove', 3)).toBe(false);
    expect(changeList(note, 'actions', 'remove')).toBe(false);
    expect(changeList(note, 'actions', 'remove', -1)).toBe(false);
    expect(changeList(note, 'big', 'add')).toBe(false);
    expect(changeList(note, '__proto__', 'add')).toBe(false);
    expect(note.actions).toEqual([{ name: 'a' }]);
  });
});

describe('custom fields', () => {
  it('adds a field of the player\'s own, trimmed and empty, creating the list when there is none', () => {
    const note: Record<string, unknown> = { hp: 3 };
    expect(addCustomField(note, '  Gold  ', 'number')).toBe(true);
    expect(addCustomField(note, 'Rage', 'boolean')).toBe(true);
    expect(addCustomField(note, 'Motto', 'text')).toBe(true);
    expect(note['custom-fields']).toEqual([{ name: 'Gold', value: 0 }, { name: 'Rage', value: false }, { name: 'Motto', value: '' }]);
  });
  it('refuses a bad name, an unknown kind, something in the way and a full list', () => {
    const note: Record<string, unknown> = {};
    expect(addCustomField(note, '', 'text')).toBe(false);
    expect(addCustomField(note, '   ', 'text')).toBe(false);
    expect(addCustomField(note, 'a\nb', 'text')).toBe(false);
    expect(addCustomField(note, 'x'.repeat(61), 'text')).toBe(false);
    expect(addCustomField(note, 'Gold', 'object' as never)).toBe(false);
    expect(addCustomField({ 'custom-fields': 'oops' }, 'Gold', 'text')).toBe(false);
    expect(addCustomField({ 'custom-fields': Array.from({ length: 40 }, () => ({ name: 'a', value: '' })) }, 'Gold', 'text')).toBe(false);
    expect(note).toEqual({});
  });
  it('is offered unless the template, the GM or a full list keeps it from players', () => {
    expect(customFieldsAllowed(statblock())).toBe(true);
    expect(customFieldsAllowed(statblock({ 'custom-fields': 'read' }))).toBe(false);
    expect(customFieldsAllowed(statblock(), undefined, ['Custom fields'])).toBe(false);
    expect(customFieldsAllowed(statblock(undefined, { 'custom-fields': [{ name: 'a', value: 1 }] }))).toBe(true);
    expect(customFieldsAllowed(statblock(undefined, { 'custom-fields': 'oops' }))).toBe(false);
    expect(customFieldsAllowed(statblock(undefined, { 'custom-fields': Array.from({ length: 40 }, () => ({ name: 'a', value: 1 })) }))).toBe(false);
    expect(customFieldsAllowed({ atlasTemplate: 'builtin:generic-creature', template: null, fields: {} })).toBe(true);
    expect(customFieldsAllowed({ name: 'Goblin' })).toBe(false);
  });
  it('are then edited and removed with the same paths as any value', () => {
    const sb = statblock(undefined, { 'custom-fields': [{ name: 'Gold', value: 5 }] });
    expect(acceptedEdit(sb, 'custom-fields.0.value', 9)).toBe(9);
    expect(acceptedEdit(sb, 'custom-fields.0.name', 'Coins')).toBe('Coins');
    expect(editableLists(sb).map((list) => list.key)).toContain('custom-fields');
  });
});

describe('imageEditable', () => {
  it('is true unless the template or the GM keeps the picture from players', () => {
    expect(imageEditable(statblock())).toBe(true);
    expect(imageEditable(statblock({ image: 'read' }))).toBe(false);
    expect(imageEditable(statblock({ image: 'hidden' }))).toBe(false);
    expect(imageEditable(statblock(), ['Image'])).toBe(false);
    expect(imageEditable({ atlasTemplate: 'builtin:generic-creature', template: null, fields: {} })).toBe(true);
    expect(imageEditable({ name: 'Goblin' })).toBe(false);
  });
});

describe('sheets message', () => {
  it('carries fields and rejects malformed ones', () => {
    const entry = { tokenId: 't1', name: 'Mira', resources: [], sheet: null };
    expect(isTokenSheets([{ ...entry, fields: [{ key: 'hp', label: 'HP', kind: 'number', value: 3 }] }])).toBe(true);
    expect(isTokenSheets([{ ...entry, fields: [{ key: 'hp', label: 'HP', kind: 'list', value: 3 }] }])).toBe(false);
    expect(isTokenSheets([{ ...entry, fields: [{ key: 'hp', label: 'HP', kind: 'number', value: { a: 1 } }] }])).toBe(false);
    expect(isTokenSheets([{ ...entry, lists: [{ key: 'actions', label: 'Actions', length: 2 }], image: true }])).toBe(true);
    expect(isTokenSheets([{ ...entry, lists: [{ key: 'actions', label: 'Actions', length: 61 }] }])).toBe(false);
    expect(isTokenSheets([{ ...entry, image: 'yes' }])).toBe(false);
    expect(isTokenSheets([{ ...entry, custom: true }])).toBe(true);
    expect(isTokenSheets([{ ...entry, custom: 'yes' }])).toBe(false);
  });
});
