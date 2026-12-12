/**
 * Sends each admitted player the sheets of the tokens they control (`token-sheets`): the exact numbers of every
 * resource the token has and its linked stat block, as `atlas-host/src/sheets/sheets.ts` whitelists it. Only to that player, only for
 * tokens they control that their own scene shows them, and never part of a scene's projection. Sent on admission,
 * when their assignments change, when they move to another scene, and after each projection of their scene when
 * something on their sheets changed (a hit lowers HP). A scene whose snapshot is not at hand (parked, loading) keeps
 * the sheets its players have.
 *
 * Rolls from a sheet (`sheet-roll`) are found again on the GM's own copy of the stat block (`sheetRollFormula`) and
 * rolled through the dice host as the player's roll, so a player rolls only what their sheet offers. A roll of a sheet
 * the player threw on Tabletop's board is named the same way (`rollLabel`).
 */
import type { Character, ResourceDefinition, SceneSnapshot, TokenEntity } from '@atlas-vtt/api-types';
import type { TokenControl } from '../control/TokenControl';
import type { SessionHandler, SessionPlayer } from '../GmSession';
import type { ControlMessage } from '../protocol';
import { MAX_CONTROL_MESSAGE_BYTES } from '../protocol';
import type { SceneSession } from '../scene/sceneContracts';
import { admitted } from '../scene/slotAudience';
import type { SlotChange, SlotProjection } from '../scene/slotViews';
import { RateLimit } from '../rateLimit';
import { IMAGE_LIMITS, LIST_LIMITS, SHEET_LIMITS, sheetColor, type AdvantageSide, sheetRollFormula, sheetRollLabel, type PlayerSheet, type SheetResource, type SheetRollRef, type TokenSheet } from '../../../../packages/atlas-host/src/sheets/sheets';
import type { SheetRollExtras } from './DiceHost';
import { combinedSide, writtenSide } from '../../../../packages/atlas-shared/src/index';
import { acceptedEdit, customFieldsAllowed, editableFields, editableLists, imageEditable, validCustomName, type CustomKind } from '../../../../packages/atlas-host/src/sheets/sheetEdit';
import { buildPlayerSheet } from '../../../../packages/atlas-host/src/sheets/templateSheets';
import { cardRollFormula, type SheetCard } from '../../../../packages/atlas-host/src/sheets/sheetCards';

/** A sheets message stays under this, well inside a control message, with room for the envelope. */
const SHEETS_BUDGET_BYTES = Math.floor(MAX_CONTROL_MESSAGE_BYTES * 0.75);
/** How long a stat block read stays fresh without a change heard from the statblock plugin. */
const SHEET_CACHE_MS = 30_000;

export interface SheetHostOptions {
  session: SceneSession;
  control: TokenControl;
  projection: Pick<SlotProjection, 'slotOf' | 'shownSnapshot' | 'audience' | 'onSlotChange'>;
  /** The resources of the collection holding the map at `mapPath`. */
  resources(mapPath: string | null): readonly ResourceDefinition[];
  /** The creature a token links (Fantasy Statblocks' shape, or a templated note's `TemplatedStatblock`), or null: none linked, or it cannot be read. */
  readStatblock(token: Character): unknown;
  /** Atlas's card of the token's stat block (`sheetCards.ts`); null or undefined where there is none (yet). */
  readCard?(token: Character): SheetCard | null | undefined;
  /** Calls `listener` when stat blocks may read differently (the statblock plugin updated); returns the stop. */
  onStatblocksChanged?(listener: () => void): () => void;
  /** Rolls a formula as the player's roll, named after the ability it was rolled from and with its side; false when refused. Without it sheets offer no rolls. */
  rollFor?(player: SessionPlayer, formula: string, extras?: SheetRollExtras): boolean;
  /**
   * Lets players change the editable values of their own sheets (`sheetEdit.ts`): asked at each sheet and each edit,
   * so the GM's switch acts at once. Writes one property of the stat block's note; false when it could not.
   * Without it sheets are read-only.
   */
  edits?: {
    allowed(): boolean;
    dmOnly?(): readonly string[];
    write(notePath: string, key: string, value: number | string | boolean): Promise<boolean>;
    /** Adds an item to a list of the note (`add`) or removes the one at `index`; false when it did not apply. */
    list?(notePath: string, key: string, op: 'add' | 'remove', index?: number): Promise<boolean>;
    /** Adds a field of the player's own to the note's `custom-fields`; false when it did not apply. */
    addCustom?(notePath: string, name: string, kind: CustomKind): Promise<boolean>;
    /** Players may send a new picture for their sheet: kept in the vault and set as the note's `image`. */
    images?: { allowed(): boolean; save(notePath: string, bytes: Uint8Array, extension: 'webp' | 'png' | 'jpg'): Promise<boolean> };
  };
  now?: () => number;
}

const isCharacter = (token: TokenEntity | undefined): token is Character => token?.kind === 'character';

/** A roll's formula without the side written last (`1d20+5 adv`), and that side (Atlas 0.18's `writtenSide`). */
function withoutWrittenSide(written: string): { formula: string; written: AdvantageSide | null } {
  const { formula, side } = writtenSide(written);
  return { formula, written: side };
}

function displayName(token: Character): string | null {
  const name = typeof token.name === 'string' ? token.name.trim() : '';
  if (name) return name.slice(0, SHEET_LIMITS.name);
  const statblockName = typeof token.statblockName === 'string' ? token.statblockName.trim() : '';
  return statblockName ? statblockName.slice(0, SHEET_LIMITS.name) : null;
}

/** The token's numbers for every resource of the collection it has a value for. */
function resourcesOf(token: Character, definitions: readonly ResourceDefinition[]): SheetResource[] {
  const values = typeof token.resources === 'object' && token.resources !== null ? token.resources as Record<string, unknown> : {};
  const found: SheetResource[] = [];
  for (const definition of definitions) {
    const value = values[definition.key] as { current?: unknown; max?: unknown } | undefined;
    const max = typeof value?.max === 'number' && Number.isFinite(value.max) ? value.max : null;
    const current = definition.direction === 'static' ? max : typeof value?.current === 'number' && Number.isFinite(value.current) ? value.current : null;
    if (max === null || current === null) continue;
    const color = sheetColor(definition.color);
    found.push({ name: definition.name.slice(0, 60), current, max, ...(color ? { color } : {}) });
    if (found.length >= SHEET_LIMITS.resources) break;
  }
  return found;
}

/**
 * Keeps a list of sheets inside the budget: the largest cards go first (their text sheet stays), then the longest
 * stat blocks lose their sections, then their stat block.
 */
/** Pictures one player may have kept in a session. */
const IMAGE_UPLOADS_PER_PLAYER = 20;

/** The bytes of a picture a player sent, when they really are a PNG, JPEG or WebP of the type said and small enough; null otherwise. */
function decodeImage(data: string, mime: string): { bytes: Uint8Array; extension: 'webp' | 'png' | 'jpg' } | null {
  let binary: string;
  try {
    binary = atob(data);
  } catch {
    return null;
  }
  if (binary.length < 16 || binary.length > IMAGE_LIMITS.bytes) return null;
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const at = (offset: number, text: string): boolean => [...text].every((char, index) => bytes[offset + index] === char.charCodeAt(0));
  if (mime === 'image/png' && bytes[0] === 0x89 && at(1, 'PNG')) return { bytes, extension: 'png' };
  if (mime === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { bytes, extension: 'jpg' };
  if (mime === 'image/webp' && at(0, 'RIFF') && at(8, 'WEBP')) return { bytes, extension: 'webp' };
  return null;
}

function fitSheets(entries: TokenSheet[]): TokenSheet[] {
  const size = (list: TokenSheet[]): number => new TextEncoder().encode(JSON.stringify(list)).length;
  let fitted = entries;
  // Editable values go first: a player with many fields loses the last ones before they lose the card or a section.
  while (size(fitted) > SHEETS_BUDGET_BYTES && fitted.some((entry) => (entry.fields?.length ?? 0) > 0)) {
    const counts = fitted.map((entry) => entry.fields?.length ?? 0);
    const most = counts.indexOf(Math.max(...counts));
    fitted = fitted.map((entry, index) => {
      if (index !== most || !entry.fields) return entry;
      const fields = entry.fields.slice(0, Math.max(0, Math.floor(entry.fields.length * 0.75)));
      const { fields: _fields, ...rest } = entry;
      return fields.length > 0 ? { ...rest, fields } : rest;
    });
  }
  while (size(fitted) > SHEETS_BUDGET_BYTES && fitted.some((entry) => entry.card)) {
    const cardBytes = fitted.map((entry) => (entry.card ? JSON.stringify(entry.card).length : -1));
    const largest = cardBytes.indexOf(Math.max(...cardBytes));
    fitted = fitted.map((entry, index) => {
      if (index !== largest) return entry;
      const { card: _card, ...rest } = entry;
      return rest;
    });
  }
  while (size(fitted) > SHEETS_BUDGET_BYTES) {
    const largest = fitted.reduce<{ index: number; bytes: number }>((best, entry, index) => {
      const bytes = entry.sheet ? JSON.stringify(entry.sheet).length : 0;
      return bytes > best.bytes ? { index, bytes } : best;
    }, { index: -1, bytes: 0 });
    if (largest.index < 0) return fitted.slice(0, Math.max(0, fitted.length - 1));
    fitted = fitted.map((entry, index) => {
      if (index !== largest.index || !entry.sheet) return entry;
      return entry.sheet.sections.length > 0 ? { ...entry, sheet: { ...entry.sheet, sections: entry.sheet.sections.slice(0, -1) } } : { ...entry, sheet: null };
    });
  }
  return fitted;
}

export class SheetHost implements SessionHandler {
  private readonly stops: Array<() => void> = [];
  /** What each player was sent last (its JSON), so a projection that changes nothing for them sends nothing. */
  private readonly sent = new Map<string, string>();
  private readonly cache = new Map<string, { at: number; sheet: PlayerSheet | null }>();
  private readonly limit = new RateLimit(SHEET_LIMITS.rollsPerSecond);
  private readonly editLimit = new RateLimit(SHEET_LIMITS.editsPerSecond);
  /** When each player's pictures were kept this session: one in ten seconds, a few in all, so a vault does not fill up. */
  private readonly imagesSent = new Map<string, number[]>();

  constructor(private readonly options: SheetHostOptions) {}

  start(): void {
    if (this.stops.length > 0) return;
    const { session, control, projection } = this.options;
    this.stops.push(
      session.use(this),
      control.onChange((playerIds) => playerIds.forEach((playerId) => this.sendIfChanged(playerId))),
      projection.onSlotChange((change) => this.slotChanged(change)),
    );
    const stopStatblocks = this.options.onStatblocksChanged?.(() => {
      this.cache.clear();
      for (const playerId of admitted(session.getPlayers())) this.sendIfChanged(playerId);
    });
    if (stopStatblocks) this.stops.push(stopStatblocks);
  }

  stop(): void {
    this.stops.splice(0).forEach((stop) => stop());
    this.sent.clear();
    this.cache.clear();
  }

  onAdmitted(player: SessionPlayer): void {
    // A reconnect or a new tab has none of what was sent before.
    this.sent.delete(player.playerId);
    this.sendIfChanged(player.playerId);
  }

  onGone(player: SessionPlayer): void {
    this.sent.delete(player.playerId);
  }

  onMessage(player: SessionPlayer, message: ControlMessage): void {
    if (message.type === 'sheet-edit') {
      void this.edit(player, message);
      return;
    }
    if (message.type === 'sheet-list') {
      void this.changeList(player, message);
      return;
    }
    if (message.type === 'sheet-custom') {
      void this.newCustom(player, message);
      return;
    }
    if (message.type === 'sheet-image') {
      void this.newImage(player, message);
      return;
    }
    if (message.type !== 'sheet-roll' || !this.options.rollFor) return;
    if (!this.options.control.controls(player.playerId, message.tokenId) || !this.limit.allow(player.playerId, this.now())) return;
    const found = this.sheetRoll(player, message.tokenId, message.roll);
    if (!found) return;
    // A side written into the text (`+5 adv`, Atlas 0.18) and the one the player asked for with Shift or Alt: opposite sides cancel.
    // The word goes with the roll as its side, not in the formula, so an Atlas before 0.18 (which does not read it) rolls it too.
    const side = combinedSide(found.written, message.roll.side ?? null);
    this.options.rollFor(player, found.formula, { abilityName: found.label, ...(side ? { advantage: side } : {}) });
  }

  /**
   * A player's edit of one value of their own sheet: judged on the GM's own copy of the stat block (the key must be
   * one the template lets players change, the value of that key's kind), then written to its note. The sheets that
   * follow carry what the note holds, so a refused edit simply shows the old value.
   */
  private async edit(player: SessionPlayer, message: Extract<ControlMessage, { type: 'sheet-edit' }>): Promise<void> {
    const { edits, control } = this.options;
    if (!edits?.allowed() || !control.controls(player.playerId, message.tokenId) || !this.editLimit.allow(player.playerId, this.now())) return;
    const scene = this.sceneOf(player.playerId);
    const token = scene?.snapshot.objects.tokens[message.tokenId];
    if (!scene || !isCharacter(token) || !Object.hasOwn(scene.shown, message.tokenId)) return;
    const path = typeof token.statblockPath === 'string' ? token.statblockPath.split('#')[0] ?? '' : '';
    if (!path.toLowerCase().endsWith('.md')) return;
    // Read afresh, never from the cache: what may be changed is what the template says now.
    const value = acceptedEdit(this.read(token), message.key, message.value, edits.dmOnly?.() ?? []);
    if (value === null) {
      this.sendIfChanged(player.playerId, true);
      return;
    }
    let written = false;
    try {
      written = await edits.write(path, message.key, value);
    } catch (error) {
      console.warn('[Atlas VTT Connect] Could not write a player\'s edit to the stat block:', error);
    }
    if (!written) console.warn('[Atlas VTT Connect] A player\'s edit of a stat block was not written.');
    this.cache.clear();
    // The note's cache catches up a moment later (and tells `onStatblocksChanged`); the player gets what is there now either way.
    for (const playerId of admitted(this.options.session.getPlayers())) this.sendIfChanged(playerId, true);
  }

  /** The token and note of a player's own sheet an edit is for, or null when it is not theirs to change. */
  private ownSheet(player: SessionPlayer, tokenId: string): { token: Character; path: string } | null {
    const scene = this.sceneOf(player.playerId);
    const token = scene?.snapshot.objects.tokens[tokenId];
    if (!scene || !isCharacter(token) || !Object.hasOwn(scene.shown, tokenId)) return null;
    const path = typeof token.statblockPath === 'string' ? token.statblockPath.split('#')[0] ?? '' : '';
    return path.toLowerCase().endsWith('.md') ? { token, path } : null;
  }

  /** Sends every player their sheets as the notes hold them now (after a change, or a refused one). */
  private refreshAll(): void {
    this.cache.clear();
    for (const playerId of admitted(this.options.session.getPlayers())) this.sendIfChanged(playerId, true);
  }

  /** A player's wish to add an item to a list of their sheet or remove one: judged against the lists offered, then written. */
  private async changeList(player: SessionPlayer, message: Extract<ControlMessage, { type: 'sheet-list' }>): Promise<void> {
    const { edits, control } = this.options;
    if (!edits?.list || !edits.allowed() || !control.controls(player.playerId, message.tokenId) || !this.editLimit.allow(player.playerId, this.now())) return;
    const own = this.ownSheet(player, message.tokenId);
    if (!own) return;
    const list = editableLists(this.read(own.token), edits.dmOnly?.() ?? []).find((candidate) => candidate.key === message.key);
    const refused = !list || (message.op === 'add' ? list.length >= LIST_LIMITS.items : message.index === undefined || message.index >= list.length);
    let done = false;
    if (!refused) {
      try {
        done = await edits.list(own.path, message.key, message.op, message.index);
      } catch (error) {
        console.warn('[Atlas VTT Connect] Could not change a list of a stat block for a player:', error);
      }
    }
    if (!done) console.warn('[Atlas VTT Connect] A player\'s change of a stat block list was not made.');
    this.refreshAll();
  }

  /** A player's own new field: allowed only where the sheet may hold them, written to the note's `custom-fields`. */
  private async newCustom(player: SessionPlayer, message: Extract<ControlMessage, { type: 'sheet-custom' }>): Promise<void> {
    const { edits, control } = this.options;
    if (!edits?.addCustom || !edits.allowed() || !control.controls(player.playerId, message.tokenId) || !this.editLimit.allow(player.playerId, this.now())) return;
    const own = this.ownSheet(player, message.tokenId);
    if (!own || !validCustomName(message.name) || !customFieldsAllowed(this.read(own.token), undefined, edits.dmOnly?.() ?? [])) return;
    let done = false;
    try {
      done = await edits.addCustom(own.path, message.name, message.kind);
    } catch (error) {
      console.warn('[Atlas VTT Connect] Could not add a field of a player to their stat block:', error);
    }
    if (!done) console.warn('[Atlas VTT Connect] A player\'s own field was not added.');
    this.refreshAll();
  }

  /** A player's new picture for their sheet: it must really be a small PNG, JPEG or WebP, and the template must let players change `image`. */
  private async newImage(player: SessionPlayer, message: Extract<ControlMessage, { type: 'sheet-image' }>): Promise<void> {
    const { edits, control } = this.options;
    const images = edits?.images;
    if (!edits || !images || !edits.allowed() || !images.allowed() || !control.controls(player.playerId, message.tokenId)) return;
    const now = this.now();
    const sent = this.imagesSent.get(player.playerId) ?? [];
    if (sent.filter((time) => now - time < 10_000).length > 0 || sent.length >= IMAGE_UPLOADS_PER_PLAYER) return;
    const own = this.ownSheet(player, message.tokenId);
    if (!own || !imageEditable(this.read(own.token), edits.dmOnly?.() ?? [])) return;
    const decoded = decodeImage(message.data, message.mime);
    if (!decoded) {
      console.warn('[Atlas VTT Connect] A player\'s picture was refused: it is not a small PNG, JPEG or WebP.');
      return;
    }
    this.imagesSent.set(player.playerId, [...sent, now]);
    let saved = false;
    try {
      saved = await images.save(own.path, decoded.bytes, decoded.extension);
    } catch (error) {
      console.warn('[Atlas VTT Connect] Could not keep a player\'s picture for their stat block:', error);
    }
    if (!saved) console.warn('[Atlas VTT Connect] A player\'s picture was not kept.');
    this.refreshAll();
  }

  /** The ability a roll of `player`'s sheet is named after, from the GM's own copy of it; null when they have no such roll. */
  rollLabel(player: SessionPlayer, tokenId: string, roll: SheetRollRef): string | null {
    return this.sheetRoll(player, tokenId, roll)?.label ?? null;
  }

  /** The formula of a roll of `player`'s sheet, from the GM's own copy of it (the rerolls it throws are judged by this, never by the message); null when they have no such roll. */
  rollFormula(player: SessionPlayer, tokenId: string, roll: SheetRollRef): string | null {
    return this.sheetRoll(player, tokenId, roll)?.formula ?? null;
  }

  /**
   * A roll of the sheet of a token `player` controls and their scene shows, found again on the GM's own copy: its
   * formula and the ability it is named after. Null when the player has no such roll.
   */
  private sheetRoll(player: SessionPlayer, tokenId: string, ref: SheetRollRef): { formula: string; written: AdvantageSide | null; label: string } | null {
    if (!this.options.control.controls(player.playerId, tokenId)) return null;
    const scene = this.sceneOf(player.playerId);
    const token = scene?.snapshot.objects.tokens[tokenId];
    if (!scene || !isCharacter(token) || !Object.hasOwn(scene.shown, tokenId)) return null;
    if (ref.kind === 'card') {
      // The card the player was sent last, as the GM's Atlas drew it: a roll is its formula, never the player's.
      const card = this.cardOf(token);
      const roll = card ? card.rolls[ref.index] : undefined;
      const formula = card ? cardRollFormula(card, ref.index, ref.text) : null;
      if (!roll || !formula) return null;
      return { ...withoutWrittenSide(formula), label: (roll.label || displayName(token) || 'Roll').slice(0, SHEET_LIMITS.name) };
    }
    // Read afresh: the roll is what the stat block says now.
    const sheet = buildPlayerSheet(this.read(token), displayName(token));
    const formula = sheet ? sheetRollFormula(sheet, ref) : null;
    if (!sheet || !formula) return null;
    return { ...withoutWrittenSide(formula), label: sheetRollLabel(sheet, ref).slice(0, SHEET_LIMITS.name) };
  }

  playersChanged(players: readonly SessionPlayer[]): void {
    const known = new Set(players.map((player) => player.playerId));
    this.limit.retain(known);
    this.editLimit.retain(known);
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private slotChanged(change: SlotChange): void {
    if (change.kind === 'moved') this.sendIfChanged(change.playerId);
    else if (change.kind === 'projected') {
      // The hub tells its listeners just before it sends the projection: the sheets go right after it.
      const { sceneId } = change.slot;
      void Promise.resolve().then(() => {
        for (const playerId of this.options.projection.audience(sceneId)) this.sendIfChanged(playerId);
      });
    }
  }

  /** The player's scene as the GM has it now, with the tokens their projection shows; null while it is not at hand. */
  private sceneOf(playerId: string): { snapshot: SceneSnapshot; shown: Record<string, unknown>; mapPath: string } | null {
    const slot = this.options.projection.slotOf(playerId);
    if (!slot?.lastSent) return null;
    const snapshot = this.options.projection.shownSnapshot(slot.sceneId);
    return snapshot ? { snapshot, shown: slot.lastSent.tokens, mapPath: slot.mapPath } : null;
  }

  private read(token: Character): unknown {
    try {
      return this.options.readStatblock(token);
    } catch (error) {
      console.warn('[Atlas VTT Connect] Could not read a stat block for a player:', error);
      return null;
    }
  }

  private sheetOf(token: Character): PlayerSheet | null {
    const path = typeof token.statblockPath === 'string' ? token.statblockPath : '';
    const key = path || (typeof token.statblockName === 'string' ? `name:${token.statblockName}` : '');
    if (!key) return null;
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < SHEET_CACHE_MS) return cached.sheet;
    const sheet = buildPlayerSheet(this.read(token), displayName(token));
    this.cache.set(key, { at: this.now(), sheet });
    return sheet;
  }

  /** What the player may change of the token's stat block (values, lists, picture); nothing while the GM has editing off or the note cannot be written. */
  private editsOf(token: Character): Pick<TokenSheet, 'fields' | 'lists' | 'image' | 'custom'> {
    const { edits } = this.options;
    if (!edits?.allowed()) return {};
    const path = typeof token.statblockPath === 'string' ? token.statblockPath.split('#')[0] ?? '' : '';
    if (!path.toLowerCase().endsWith('.md')) return {};
    const statblock = this.read(token);
    const dmOnly = edits.dmOnly?.() ?? [];
    const fields = editableFields(statblock, dmOnly);
    const lists = edits.list ? editableLists(statblock, dmOnly) : [];
    const image = edits.images?.allowed() === true && imageEditable(statblock, dmOnly);
    const custom = edits.addCustom !== undefined && customFieldsAllowed(statblock, undefined, dmOnly);
    return { ...(fields.length > 0 ? { fields } : {}), ...(lists.length > 0 ? { lists } : {}), ...(image ? { image } : {}), ...(custom ? { custom } : {}) };
  }

  private cardOf(token: Character): SheetCard | null {
    try {
      return this.options.readCard?.(token) ?? null;
    } catch (error) {
      console.warn('[Atlas VTT Connect] Could not read a stat block card for a player:', error);
      return null;
    }
  }

  /** The player's sheets now; null while their scene is not at hand (they keep what they have). */
  private sheetsOf(playerId: string): TokenSheet[] | null {
    const controlled = this.options.control.tokensOf(playerId);
    if (controlled.length === 0) return [];
    const scene = this.sceneOf(playerId);
    if (!scene) return null;
    const definitions = this.options.resources(scene.mapPath || null);
    const entries: TokenSheet[] = [];
    for (const tokenId of controlled) {
      const token = scene.snapshot.objects.tokens[tokenId];
      if (!Object.hasOwn(scene.shown, tokenId) || !isCharacter(token)) continue;
      const card = this.cardOf(token);
      const edit = this.editsOf(token);
      entries.push({ tokenId, name: displayName(token), resources: resourcesOf(token, definitions), sheet: this.sheetOf(token), ...(card ? { card } : {}), ...edit });
      if (entries.length >= SHEET_LIMITS.tokens) break;
    }
    return fitSheets(entries);
  }

  /** Sends the player's sheets when they differ from what they have; `force` sends them even so (an edit refused leaves their input showing what they typed). */
  private sendIfChanged(playerId: string, force = false): void {
    const entries = this.sheetsOf(playerId);
    if (entries === null) return;
    const json = JSON.stringify(entries);
    if (!force && this.sent.get(playerId) === json) return;
    this.sent.set(playerId, json);
    this.options.session.send(playerId, { v: 1, type: 'token-sheets', entries });
  }
}
