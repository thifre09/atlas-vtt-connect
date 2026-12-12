// online-client/sheetView.mts
/**
 * The player's sheets: a drawer with the tokens they control, each with its exact numbers and its stat block, where
 * an ability, a save, a skill or a roll in an action's text ("+5", "1d8 + 3", as Atlas's stat block links them) asks
 * the GM to roll it. As in Atlas, a click rolls, Shift-click rolls with advantage and Alt-click (Option) with
 * disadvantage, both at once cancel, and a right-click offers the three. Its button shows only while the player has
 * sheets. Text only, never markup: everything comes from the GM. Shared with the Obsidian scene tab.
 */
import { ABILITY_NAMES, CUSTOM_KEY, CUSTOM_LIMITS, modifierOf, rollableName, textParts, type AdvantageSide, type PlayerSheet, type SheetField, type SheetList, type SheetRollRef, type TokenSheet } from '../packages/atlas-host/src/sheets/sheets';
import { toolIconUrl, type ToolIconName } from '../src/app/online/page/toolIcons';
import { iconElement } from './icons.mts';
import { sheetPicture } from './sheetImage.mts';
import { renderCard } from './cardView.mts';

export interface SheetViewOptions {
  panel: HTMLElement;
  /** Holds the sheet of the token picked. */
  body: HTMLElement;
  /** One button per token, shown with more than one. */
  tabs: HTMLElement;
  closeButton: HTMLButtonElement;
  toggleButton: HTMLButtonElement;
  /** Asks the GM to roll on the sheet of `tokenId`; false when it could not be sent. */
  onRoll(tokenId: string, roll: SheetRollRef): boolean;
  /** Asks the GM to change an editable value of the sheet of `tokenId`; false when it could not be sent. Without it values are not offered for editing. */
  onEdit?(tokenId: string, key: string, value: number | string | boolean): boolean;
  /** Asks the GM to add an item to a list of the sheet of `tokenId`, or remove one. */
  onList?(tokenId: string, key: string, op: 'add' | 'remove', index?: number): boolean;
  /** Sends the GM a new picture for the sheet of `tokenId`. */
  onImage?(tokenId: string, mime: 'image/webp' | 'image/jpeg', data: string): boolean;
  /** Asks the GM to add a field of the player's own to the sheet of `tokenId`. */
  onCustom?(tokenId: string, name: string, kind: 'text' | 'number' | 'boolean'): boolean;
  /** Whether this drawer's surface has the keyboard: inside Obsidian other panes' Escape must not close it. */
  active?: () => boolean;
  doc?: Document;
}

const signed = (value: number): string => (value >= 0 ? `+${value}` : String(value));

/** The side Shift (advantage) and Alt (disadvantage) ask for; both at once cancel (Atlas's `advantageSide`). */
export function advantageSide(shift: boolean, alt: boolean): AdvantageSide | null {
  if (shift === alt) return null;
  return shift ? 'advantage' : 'disadvantage';
}

/**
 * Whether advantage can change a roll: a bare bonus (added to the set's default roll) or a roll with a d20. The GM's
 * Atlas decides by the dice set's own rule, and rolls a roll it does not change as it is.
 */
export function mayHaveAdvantage(formula: string): boolean {
  return /^[+-]\d+$/.test(formula) || /(^|[^\d])d20(?!\d)/i.test(formula);
}

const MENU_CHOICES: ReadonlyArray<{ label: string; icon: ToolIconName; side: AdvantageSide | null }> = [
  { label: 'Roll', icon: 'dices', side: null },
  { label: 'Roll with advantage', icon: 'chevrons-up', side: 'advantage' },
  { label: 'Roll with disadvantage', icon: 'chevrons-down', side: 'disadvantage' },
];
const formatNumber = (value: number): string => (Number.isInteger(value) ? String(value) : value.toFixed(1));

export class SheetView {
  private entries: readonly TokenSheet[] = [];
  private picked: string | null = null;
  private open = false;
  private readonly listeners = new AbortController();
  /** The right-click menu of a roll, while it is open. */
  private menu: { element: HTMLElement; from: HTMLElement } | null = null;
  /** A change of the sheets that came while a value was being typed: drawn once the typing stops, so it is not lost. */
  private deferred = false;
  /** Whether the "Edit sheet" section is open: the sheets are drawn again after every change, and it must not close on the player. */
  private editorOpen = false;

  constructor(private readonly options: SheetViewOptions) {
    const { signal } = this.listeners;
    options.toggleButton.replaceChildren(iconElement(toolIconUrl('scroll-text')));
    options.toggleButton.hidden = true;
    options.panel.hidden = true;
    options.toggleButton.addEventListener('click', () => this.setOpen(!this.open), { signal });
    options.closeButton.addEventListener('click', () => this.close(), { signal });
    (options.doc ?? document).addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.open || this.options.active?.() === false) return;
      event.stopImmediatePropagation();
      // Escape closes the roll menu first, as any menu.
      if (this.menu) this.closeMenu(true);
      else this.close();
    }, { capture: true, signal });
    (options.doc ?? document).addEventListener('pointerdown', (event) => {
      if (this.menu && !this.menu.element.contains(event.target as Node)) this.closeMenu(false);
    }, { capture: true, signal });
    options.body.addEventListener('focusout', () => {
      // After the focus has moved on (to the next value, say): only when it left the fields for good.
      queueMicrotask(() => {
        if (this.deferred && !this.typing()) this.render();
      });
    }, { signal });
    options.panel.addEventListener('scroll', () => this.closeMenu(false), { capture: true, passive: true, signal });
  }

  /** The player's sheets now (`token-sheets`); none hides the button and closes the drawer. */
  receive(entries: readonly TokenSheet[]): void {
    this.entries = entries;
    if (!entries.some((entry) => entry.tokenId === this.picked)) this.picked = entries[0]?.tokenId ?? null;
    this.options.toggleButton.hidden = entries.length === 0;
    if (entries.length === 0 && this.open) this.setOpen(false);
    this.render();
  }

  setOpen(open: boolean): void {
    this.open = open;
    this.options.panel.hidden = !open;
    this.options.toggleButton.setAttribute('aria-expanded', String(open));
    if (open) {
      this.render();
      this.options.closeButton.focus({ preventScroll: true });
    }
  }

  dispose(): void {
    this.listeners.abort();
  }

  private close(): void {
    this.setOpen(false);
    this.options.toggleButton.focus({ preventScroll: true });
  }

  private el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
    const element = this.options.body.ownerDocument.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  private rollButton(tokenId: string, roll: SheetRollRef, label: string, title: string, advantage: boolean): HTMLButtonElement {
    const button = this.el('button', 'sheet-roll', label);
    button.type = 'button';
    this.wireRoll(button, tokenId, roll, title, advantage);
    return button;
  }

  /** Makes `button` (a sheet's roll button, or a dice link of Atlas's card) ask the GM to roll `roll`. */
  private wireRoll(button: HTMLElement, tokenId: string, roll: SheetRollRef, title: string, advantage: boolean): void {
    button.setAttribute('aria-label', `Roll ${title}`);
    const send = (side: AdvantageSide | null): void => {
      this.options.onRoll(tokenId, side && advantage ? { ...roll, side } : roll);
    };
    button.addEventListener('click', (event) => send(advantageSide(event.shiftKey, event.altKey)));
    // Enter and Space roll with the side their modifiers ask for, which a button's own click would drop.
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      send(advantageSide(event.shiftKey, event.altKey));
    });
    button.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      // A menu key or Shift+F10 is no right button: the menu hangs from the roll.
      const box = button.getBoundingClientRect();
      const at = event.button === 2 ? { x: event.clientX, y: event.clientY } : { x: box.left, y: box.bottom };
      this.openMenu(button, at, advantage ? MENU_CHOICES : MENU_CHOICES.slice(0, 1), send);
    });
  }

  /** Opens a roll's menu at a point of the page, inside the drawer. */
  private openMenu(from: HTMLElement, at: { x: number; y: number }, choices: typeof MENU_CHOICES, send: (side: AdvantageSide | null) => void): void {
    this.closeMenu(false);
    const { panel } = this.options;
    const doc = panel.ownerDocument;
    const element = doc.createElement('div');
    element.className = 'toolbar-menu sheet-roll-menu';
    element.setAttribute('role', 'menu');
    for (const choice of choices) {
      const entry = doc.createElement('button');
      entry.type = 'button';
      entry.className = 'menu-entry';
      entry.setAttribute('role', 'menuitem');
      const text = doc.createElement('span');
      text.textContent = choice.label;
      entry.append(iconElement(toolIconUrl(choice.icon)), text);
      entry.addEventListener('click', () => {
        this.closeMenu(true);
        send(choice.side);
      });
      element.append(entry);
    }
    panel.append(element);
    // In the drawer's own frame (an Obsidian pane is a containing block for fixed elements), kept inside it.
    const frame = panel.getBoundingClientRect();
    const left = Math.max(4, Math.min(at.x - frame.left, panel.clientWidth - element.offsetWidth - 4));
    const top = Math.max(4, Math.min(at.y - frame.top + panel.scrollTop, panel.scrollTop + panel.clientHeight - element.offsetHeight - 4));
    element.style.setProperty('--menu-x', `${left}px`);
    element.style.setProperty('--menu-y', `${top}px`);
    this.menu = { element, from };
    element.querySelector<HTMLButtonElement>('.menu-entry')?.focus({ preventScroll: true });
  }

  private closeMenu(refocus: boolean): void {
    const menu = this.menu;
    if (!menu) return;
    this.menu = null;
    menu.element.remove();
    if (refocus) menu.from.focus({ preventScroll: true });
  }

  /** Whether a value of the sheet is being typed in now. */
  private typing(): boolean {
    const active = this.options.body.ownerDocument.activeElement;
    return active instanceof HTMLElement && this.options.body.contains(active) && active.classList.contains('sheet-field-input');
  }

  private render(): void {
    // The GM's copy comes back after each edit: it must not wipe what is being typed.
    if (this.typing()) {
      this.deferred = true;
      return;
    }
    this.deferred = false;
    this.closeMenu(false);
    const { tabs, body, panel } = this.options;
    const scrolled = panel.scrollTop;
    tabs.replaceChildren();
    tabs.hidden = this.entries.length < 2;
    for (const entry of this.entries) {
      const tab = this.el('button', 'sheet-tab', entry.name ?? entry.sheet?.name ?? 'Token');
      tab.type = 'button';
      tab.setAttribute('aria-pressed', String(entry.tokenId === this.picked));
      tab.addEventListener('click', () => {
        this.picked = entry.tokenId;
        this.render();
      });
      tabs.append(tab);
    }
    const entry = this.entries.find((candidate) => candidate.tokenId === this.picked);
    body.replaceChildren(...(entry ? sheetContent(
      entry,
      body.ownerDocument,
      (roll, label, title, advantage) => this.rollButton(entry.tokenId, roll, label, title, advantage),
      (link, roll, title, advantage) => this.wireRoll(link, entry.tokenId, roll, title, advantage),
    ) : []));
    const handlers: SheetEditHandlers | null = entry && this.options.onEdit ? {
      edit: (key, value) => this.options.onEdit?.(entry.tokenId, key, value) ?? false,
      list: (key, op, index) => this.options.onList?.(entry.tokenId, key, op, index) ?? false,
      image: (mime, data) => this.options.onImage?.(entry.tokenId, mime, data) ?? false,
      custom: (name, kind) => this.options.onCustom?.(entry.tokenId, name, kind) ?? false,
      open: this.editorOpen,
      onToggle: (open) => { this.editorOpen = open; },
    } : null;
    const mine = entry && handlers ? customSection(entry, body.ownerDocument, handlers) : null;
    const editor = entry && handlers ? fieldsEditor(entry, body.ownerDocument, handlers) : null;
    if (mine) body.append(mine);
    if (editor) body.append(editor);
    // Drawn again, the panel would jump back to the top: it stays where the player was.
    panel.scrollTop = scrolled;
  }
}

export interface SheetEditHandlers {
  edit: (key: string, value: number | string | boolean) => boolean;
  list: (key: string, op: 'add' | 'remove', index?: number) => boolean;
  image: (mime: 'image/webp' | 'image/jpeg', data: string) => boolean;
  custom: (name: string, kind: 'text' | 'number' | 'boolean') => boolean;
  /** Whether the editor starts open, and where its opening and closing is told. */
  open: boolean;
  onToggle: (open: boolean) => void;
}

/**
 * What a player may change of a stat block, as inputs: values (a number, a text or a tick), the items of its lists and its picture. A value is sent when
 * the input is left or Enter is pressed, and only when it changed; the GM decides, and the sheet that comes back is
 * what the GM's note holds now (a refused value shows as it was).
 */
export function fieldsEditor(entry: Pick<TokenSheet, 'fields' | 'lists' | 'image'>, doc: Document, handlers: SheetEditHandlers): HTMLElement | null {
  // The player's own fields have their section (`customSection`), not a place among the note's values.
  const fields = (entry.fields ?? []).filter((field) => !field.key.startsWith(`${CUSTOM_KEY}.`));
  const lists = (entry.lists ?? []).filter((list) => list.key !== CUSTOM_KEY && !list.key.startsWith(`${CUSTOM_KEY}.`));
  if (fields.length === 0 && lists.length === 0 && !entry.image) return null;
  const edit = (key: string, value: number | string | boolean): boolean => handlers.edit(key, value);
  const box = doc.createElement('details');
  box.className = 'sheet-fields';
  box.open = handlers.open;
  box.addEventListener('toggle', () => { handlers.onToggle(box.open); });
  const summary = doc.createElement('summary');
  summary.textContent = 'Edit sheet';
  box.append(summary);
  if (entry.image) box.append(pictureRow(doc, handlers.image));
  // The innermost list a value is an item of, so each item gets a "Remove" row before its first value.
  const seenItems = new Set<string>();
  const listOf = (key: string): { list: SheetList; index: number } | null => {
    let found: { list: SheetList; index: number } | null = null;
    for (const list of lists) {
      if (!key.startsWith(`${list.key}.`)) continue;
      const index = Number(key.slice(list.key.length + 1).split('.')[0]);
      if (Number.isInteger(index) && (!found || list.key.length > found.list.key.length)) found = { list, index };
    }
    return found;
  };
  for (const field of fields) {
    const item = listOf(field.key);
    if (item && !seenItems.has(`${item.list.key}.${item.index}`)) {
      seenItems.add(`${item.list.key}.${item.index}`);
      const head = doc.createElement('div');
      head.className = 'sheet-field-item';
      const title = doc.createElement('span');
      title.className = 'sheet-label';
      title.textContent = `${item.list.label} › ${item.index + 1}`;
      const remove = doc.createElement('button');
      remove.type = 'button';
      remove.className = 'sheet-field-button';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        if (doc.defaultView?.confirm(`Remove ${item.list.label} ${item.index + 1}?`)) handlers.list(item.list.key, 'remove', item.index);
      });
      head.append(title, remove);
      box.append(head);
    }
    const row = doc.createElement('label');
    row.className = 'sheet-field';
    const name = doc.createElement('span');
    name.className = 'sheet-label';
    name.textContent = field.label;
    const input = valueInput(field, edit);
    row.append(name, input);
    box.append(row);
  }
  if (lists.length > 0) {
    const adds = doc.createElement('div');
    adds.className = 'sheet-field-adds';
    for (const list of lists) {
      const add = doc.createElement('button');
      add.type = 'button';
      add.className = 'sheet-field-button';
      add.textContent = `+ ${list.label}`;
      add.setAttribute('aria-label', `Add an item to ${list.label} (${list.length} now)`);
      add.addEventListener('click', () => { handlers.list(list.key, 'add'); });
      adds.append(add);
    }
    box.append(adds);
  }
  return box;
}

/** The input for one value of the sheet: a number, a text (a box when long) or a tick; sent when it is left or Enter is pressed, if it changed. */
function valueInput(field: SheetField, edit: (key: string, value: number | string | boolean) => boolean): HTMLInputElement | HTMLTextAreaElement {
  const doc = document;
  const multiline = field.kind === 'text' && (String(field.value).includes('\n') || String(field.value).length > 80);
  const input = doc.createElement(multiline ? 'textarea' : 'input');
  input.className = 'sheet-field-input';
  input.setAttribute('aria-label', field.label);
  if (input instanceof HTMLInputElement && field.kind === 'boolean') {
    input.type = 'checkbox';
    input.checked = field.value === true;
    input.addEventListener('change', () => { edit(field.key, input.checked); });
  } else {
    if (input instanceof HTMLInputElement) {
      input.type = field.kind === 'number' ? 'number' : 'text';
      if (field.kind === 'number') input.step = 'any';
    } else input.rows = Math.min(8, Math.max(3, String(field.value).split('\n').length + 1));
    input.value = String(field.value);
    if (field.kind === 'text') input.maxLength = 2000;
    const commit = (): void => {
      if (input.value === String(field.value)) return;
      if (field.kind === 'number') {
        const number = Number(input.value);
        if (input.value.trim() === '' || !Number.isFinite(number)) {
          input.value = String(field.value);
          return;
        }
        edit(field.key, number);
      } else edit(field.key, input.value);
    };
    input.addEventListener('change', commit);
    if (input instanceof HTMLInputElement) {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          input.blur();
        }
      });
    }
  }
  return input;
}

/**
 * "My fields": the fields the player made for themselves (the note's `custom-fields`), always in view like the
 * sheet's own numbers, each a name and a value they can change or remove, and a small form to add another.
 */
export function customSection(entry: Pick<TokenSheet, 'fields' | 'custom'>, doc: Document, handlers: SheetEditHandlers): HTMLElement | null {
  const rows = new Map<number, { name?: SheetField; value?: SheetField }>();
  for (const field of entry.fields ?? []) {
    const found = /^custom-fields\.(\d+)\.(name|value)$/.exec(field.key);
    if (!found) continue;
    const index = Number(found[1]);
    const row = rows.get(index) ?? {};
    if (found[2] === 'name') row.name = field;
    else row.value = field;
    rows.set(index, row);
  }
  if (rows.size === 0 && !entry.custom) return null;
  const section = doc.createElement('section');
  section.className = 'sheet-custom';
  const title = doc.createElement('h4');
  title.className = 'sheet-section';
  title.textContent = 'My fields';
  section.append(title);
  for (const [index, row] of [...rows].sort((a, b) => a[0] - b[0])) {
    if (!row.value) continue;
    const line = doc.createElement('div');
    line.className = 'sheet-custom-row';
    const label = row.name ? valueInput(row.name, handlers.edit) : doc.createElement('span');
    label.classList.add('sheet-custom-name');
    label.setAttribute('aria-label', 'Field name');
    const value = valueInput(row.value, handlers.edit);
    value.classList.add('sheet-custom-value');
    value.setAttribute('aria-label', row.name ? String(row.name.value) : 'Value');
    const remove = doc.createElement('button');
    remove.type = 'button';
    remove.className = 'sheet-field-button sheet-custom-remove';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `Remove ${row.name ? String(row.name.value) : 'field'}`);
    remove.addEventListener('click', () => {
      if (doc.defaultView?.confirm(`Remove "${row.name ? String(row.name.value) : 'this field'}"?`)) handlers.list(CUSTOM_KEY, 'remove', index);
    });
    line.append(label, value, remove);
    section.append(line);
  }
  if (entry.custom) {
    const form = doc.createElement('form');
    form.className = 'sheet-custom-add';
    const name = doc.createElement('input');
    name.type = 'text';
    name.className = 'sheet-field-input';
    name.maxLength = CUSTOM_LIMITS.name;
    name.placeholder = 'New field';
    name.setAttribute('aria-label', 'Name of the new field');
    const kind = doc.createElement('select');
    kind.className = 'sheet-field-input';
    kind.setAttribute('aria-label', 'Kind of value');
    for (const [value, text] of [['text', 'Text'], ['number', 'Number'], ['boolean', 'Yes or no']] as const) {
      const option = doc.createElement('option');
      option.value = value;
      option.textContent = text;
      kind.append(option);
    }
    const add = doc.createElement('button');
    add.type = 'submit';
    add.className = 'sheet-field-button';
    add.textContent = 'Add field';
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const text = name.value.trim();
      const chosen = kind.value;
      if (text.length === 0 || (chosen !== 'text' && chosen !== 'number' && chosen !== 'boolean')) return;
      if (handlers.custom(text, chosen)) name.value = '';
    });
    form.append(name, kind, add);
    section.append(form);
  }
  return section;
}

/** What a roll on the sheet is drawn as: a button that asks the GM to roll it, or plain text in a preview. */
export type RollMaker = (roll: SheetRollRef, label: string, title: string, advantage: boolean) => HTMLElement;
/** What a dice link of Atlas's card does: asks the GM to roll it; nothing in a preview. */
export type RollBinder = (link: HTMLElement, roll: SheetRollRef, title: string, advantage: boolean) => void;

/**
 * A token's sheet as elements: its name, its resources as Atlas's stat block gauges (`TrackView`: a thin track filled in
 * the accent, with "current / max"), and its stat block, the rolls in it made by `roll`. The drawer and the Ctrl+hover
 * preview draw it alike.
 */
export function sheetContent(entry: TokenSheet, doc: Document, roll: RollMaker, bindRoll?: RollBinder): HTMLElement[] {
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const line = (label: string, value: string): HTMLElement => {
    const row = el('p', 'sheet-line');
    row.append(el('span', 'sheet-label', `${label} `), doc.createTextNode(value));
    return row;
  };
  const parts: HTMLElement[] = [];
  const sheet = entry.sheet;
  // Atlas's card, as the GM sees it, where the GM's Atlas drew one: it carries its own name.
  const card = entry.card ? el('div', 'sheet-card') : null;
  if (card && entry.card) {
    renderCard(card, entry.card, (link, index, cardRoll) => {
      if (!bindRoll) return;
      link.classList.add('is-connect-roll');
      bindRoll(link, { kind: 'card', index, text: cardRoll.text }, `${cardRoll.label}: ${cardRoll.formula}`, mayHaveAdvantage(cardRoll.formula));
    });
    parts.push(card);
  } else parts.push(el('h3', 'sheet-name', entry.name ?? sheet?.name ?? 'Token'));
  if (sheet?.subtitle && !card) parts.push(el('p', 'sheet-subtitle', sheet.subtitle));
  // A card leaves out the numbers: the token's bars already show them, and Atlas's card has its own.
  if (entry.resources.length > 0 && !card) {
    const numbers = el('div', 'sheet-numbers');
    for (const resource of entry.resources) {
      const row = el('div', 'sheet-number');
      const label = el('span', 'sheet-number-name', resource.name);
      const gauge = el('span', 'sheet-gauge');
      const track = el('span', 'sheet-gauge-track');
      track.setAttribute('role', 'meter');
      track.setAttribute('aria-label', resource.name);
      track.setAttribute('aria-valuemin', '0');
      track.setAttribute('aria-valuemax', String(resource.max));
      track.setAttribute('aria-valuenow', String(resource.current));
      const fill = el('span', 'sheet-gauge-fill');
      const share = resource.max > 0 ? Math.max(0, Math.min(1, resource.current / resource.max)) : 0;
      fill.style.setProperty('--sheet-gauge-share', String(share));
      track.append(fill);
      gauge.append(track, el('span', 'sheet-number-value', `${formatNumber(resource.current)} / ${formatNumber(resource.max)}`));
      row.append(label, gauge);
      numbers.append(row);
    }
    parts.push(numbers);
  }
  if (card) return parts;
  if (!sheet) {
    parts.push(el('p', 'sheet-empty', 'No stat block is linked to this token.'));
    return parts;
  }
  const basics = [['Armor class', sheet.ac], ['Hit points', sheet.hp], ['Speed', sheet.speed]] as const;
  for (const [label, value] of basics) if (value) parts.push(line(label, value));
  if (sheet.stats) {
    const stats = el('div', 'sheet-stats');
    sheet.stats.forEach((score, index) => {
      const name = ABILITY_NAMES[index] ?? '';
      const cell = el('div', 'sheet-stat');
      cell.append(el('span', 'sheet-stat-name', name), el('span', 'sheet-stat-score', String(score)));
      cell.append(roll({ kind: 'check', index }, signed(modifierOf(score)), `${name} check`, true));
      stats.append(cell);
    });
    parts.push(stats);
  }
  const bonusRow = (title: string, kind: 'save' | 'skill', list: PlayerSheet['saves']): void => {
    if (list.length === 0) return;
    const row = el('div', 'sheet-bonuses');
    row.append(el('span', 'sheet-label', title));
    list.forEach((bonus, index) => row.append(roll({ kind, index }, `${bonus.label} ${signed(bonus.bonus)}`, `${bonus.label}${kind === 'save' ? ' save' : ''}`, true)));
    parts.push(row);
  };
  bonusRow('Saves', 'save', sheet.saves);
  bonusRow('Skills', 'skill', sheet.skills);
  for (const entryLine of sheet.lines) parts.push(line(entryLine.label, entryLine.text));
  sheet.sections.forEach((section, sectionIndex) => {
    // A template's values before its first heading stand under none.
    if (section.title) parts.push(el('h4', 'sheet-section', section.title));
    section.items.forEach((item, itemIndex) => {
      const paragraph = el('p', 'sheet-item');
      if (item.name) paragraph.append(el('strong', '', `${item.name}. `));
      for (const part of textParts(item.desc, item.rollable)) {
        if ('roll' in part) {
          const ref: SheetRollRef = { kind: 'text', section: sectionIndex, item: itemIndex, index: part.roll, text: part.text };
          paragraph.append(roll(ref, part.text, `${rollableName(item, part.roll) || section.title}: ${part.formula}`, mayHaveAdvantage(part.formula)));
        } else paragraph.append(doc.createTextNode(part.text));
      }
      parts.push(paragraph);
    });
  });
  return parts;
}

/** The row to pick a new picture for the sheet: shrunk here, sent to the GM, who keeps it if it is what it says. */
function pictureRow(doc: Document, send: (mime: 'image/webp' | 'image/jpeg', data: string) => boolean): HTMLElement {
  const row = doc.createElement('label');
  row.className = 'sheet-field';
  const name = doc.createElement('span');
  name.className = 'sheet-label';
  name.textContent = 'Picture';
  const input = doc.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/webp,image/gif';
  input.setAttribute('aria-label', 'Picture');
  const status = doc.createElement('span');
  status.className = 'sheet-label';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (!file) return;
    status.textContent = 'Sending…';
    void sheetPicture(file).then((picture) => {
      status.textContent = picture && send(picture.mime, picture.data) ? 'Sent' : 'Could not send this picture';
      input.value = '';
    });
  });
  row.append(name, input, status);
  return row;
}
