/** Players' tokens, dice and lasers as hosted parts, over Atlas's `tokens`, `dice` and `lasers` (each exists only on an Atlas that has the capability). */
import type { AtlasExtension, Character, DiceApi, LasersApi, ResourceDefinition, SettingsApi, TokensApi, ViewId } from '@atlas-vtt/api-types';
import type { OptionalParts } from '../hostedSession';
import { TokenControlHost } from '../control/TokenControlHost';
import { DiceHost, foldedRequest, SHEET_AWARE_DICE } from '../tools/DiceHost';
import { DEFAULT_DICE_RULES, offeredDiceRules } from '../tools/physicalRolls';
import type { OfferedDiceRules } from '../tools/toolMessages';
import { LaserRelay } from '../tools/LaserRelay';
import { SheetHost } from '../tools/SheetHost';
import { PingRelay } from '../tools/PingRelay';
import { MeasureHost } from '../tools/MeasureHost';
import type { StockMeasures } from '../../../connect/stockMeasures';
import type { SheetCard } from '../../../../packages/atlas-host/src/sheets/sheetCards';

/** The tokens the GM assigns players, moved through Atlas's `tokens.move`; without `tokens` there is no host and no control list is sent. */
export function tokenControlPart(tokens: TokensApi, movesOnTurn?: () => boolean, resources?: (mapPath: string | null) => readonly ResourceDefinition[]): NonNullable<OptionalParts['tokenControl']> {
  return ({ session, projection, cutscene }) => new TokenControlHost({ session, projection, tokens, ...(movesOnTurn ? { movesOnTurn } : {}), ...(resources ? { resources } : {}), ...(cutscene ? { cutscene } : {}) });
}

/**
 * Whether the GM lets players move only on their turn (Atlas's `initiativeMovesOnTurn`, off by default): read at each
 * move, and false where Atlas reports no such rule, which is how moves went before it had one.
 */
export function movesOnTurn(settings: Pick<SettingsApi, 'get'>): boolean {
  try {
    return (settings.get('playerView') as { movesOnTurn?: unknown }).movesOnTurn === true;
  } catch {
    return false;
  }
}

/** The dice rules of the collection holding a map, as the GM offers them and judges players' physical rolls by; Atlas's defaults when they cannot be read. */
export function offeredRulesOf(atlas: Pick<AtlasExtension, 'rules'>): (mapPath: string | null) => OfferedDiceRules {
  return (mapPath) => {
    try {
      return offeredDiceRules(atlas.rules.forMap(mapPath).dice);
    } catch (error) {
      console.warn('[Atlas VTT Connect] Could not read the dice rules of a map; using the defaults:', error);
      return DEFAULT_DICE_RULES;
    }
  };
}

/**
 * Player rolls are rolled by Atlas with the collection's rules, and every roll Atlas logs reaches the players' log.
 * With `rules`, players' physical rolls are judged by them and published into that log.
 */
export function diceHostPart(dice: DiceApi, rules?: (mapPath: string | null) => OfferedDiceRules, gmRollsShared?: () => boolean): NonNullable<OptionalParts['dice']> {
  return ({ session, projection }) => new DiceHost({
    session, projection, ...(rules ? { rules } : {}), ...(gmRollsShared ? { gmRollsShared } : {}),
    // Connect's stock stand-in hands the ability and the side to Atlas's dice tool; an Atlas API takes neither.
    roll: (request) => dice.roll(SHEET_AWARE_DICE.has(dice) ? request : foldedRequest(request)),
    feed: { subscribe: (listener) => dice.onRolled(listener), publish: (result) => { dice.publish(result); } },
  });
}

/**
 * Whether the GM shares their own rolls with players (Atlas's `showDiceRolls`, off by default): read at each roll, and
 * true where Atlas reports no such rule, which is how rolls went before it had one.
 */
export function gmRollsShared(settings: Pick<SettingsApi, 'get'>): boolean {
  try {
    return (settings.get('playerView') as { showDiceRolls?: unknown }).showDiceRolls !== false;
  } catch {
    return true;
  }
}

/** Lasers are heard from and shown in the view of the scene the GM's view shows; the GM's own is the colour set in Atlas. */
export function laserRelayPart(lasers: LasersApi, settings: Pick<SettingsApi, 'get'>): NonNullable<OptionalParts['laser']> {
  return ({ session, projection, board, colors }) => new LaserRelay({
    session, projection, ...(board ? { board } : {}), ...(colors ? { colorOf: (playerId: string) => colors.colorOf(playerId) } : {}),
    laser: { onLocal: (viewId, listener) => lasers.onLocal(viewId, listener), show: (viewId, laser) => { lasers.show(viewId, laser); } },
    gmColor: () => settings.get('laserPointer').color,
  });
}

/** Reads the stat block a token links: Fantasy Statblocks' creature, or the note's own frontmatter (`statblockSource.ts`). */
export interface StatblockSource {
  read(token: Character): unknown;
  /** Atlas's card of the token's stat block (`sheetCards.ts`): undefined while it is drawn, null where there is none. */
  card?(token: Character): SheetCard | null | undefined;
  /** Calls `listener` when stat blocks may read differently; returns the stop. */
  onChange(listener: () => void): () => void;
  /** Whether players may change values of their sheets now (the GM's setting); absent: never. */
  editsAllowed?(): boolean;
  /** Properties the GM keeps to themselves: players are never offered them (nor what is inside them). */
  dmOnly?(): readonly string[];
  /** Whether players may send a new picture for their sheets now (the GM's setting). */
  imagesAllowed?(): boolean;
  /** Adds an item to a list of a stat block's note, or removes one; false when it did not apply. */
  changeList?(notePath: string, key: string, op: 'add' | 'remove', index?: number): Promise<boolean>;
  /** Adds a field of the player's own to a stat block's note; false when it did not apply. */
  addCustom?(notePath: string, name: string, kind: 'text' | 'number' | 'boolean'): Promise<boolean>;
  /** Keeps a picture in the vault and sets it as the note's `image`; false when the note cannot take it. */
  saveImage?(notePath: string, bytes: Uint8Array, extension: 'webp' | 'png' | 'jpg'): Promise<boolean>;
  /** Writes one property of a stat block's note; false when the note is not a template's stat block or cannot be written. */
  write?(notePath: string, key: string, value: number | string | boolean): Promise<boolean>;
}

/**
 * Players' own sheets over Atlas's rules (the resources of each map's collection) and the stat blocks tokens link;
 * without a stat block source they carry numbers only.
 */
export function sheetHostPart(atlas: Pick<AtlasExtension, 'rules'>, statblocks: StatblockSource | null): NonNullable<OptionalParts['sheets']> {
  return ({ session, projection, control, rollFor }) => new SheetHost({
    session, projection, control,
    resources: (mapPath) => atlas.rules.forMap(mapPath).resources,
    readStatblock: (token) => statblocks?.read(token) ?? null,
    ...(statblocks?.card ? { readCard: (token: Character) => statblocks.card?.(token) ?? null } : {}),
    ...(statblocks ? { onStatblocksChanged: (listener: () => void) => statblocks.onChange(listener) } : {}),
    ...(statblocks?.write && statblocks.editsAllowed ? { edits: {
      allowed: () => statblocks.editsAllowed?.() === true,
      dmOnly: () => statblocks.dmOnly?.() ?? [],
      write: (path: string, key: string, value: number | string | boolean) => statblocks.write?.(path, key, value) ?? Promise.resolve(false),
      ...(statblocks.changeList ? { list: (path: string, key: string, op: 'add' | 'remove', index?: number) => statblocks.changeList?.(path, key, op, index) ?? Promise.resolve(false) } : {}),
      ...(statblocks.addCustom ? { addCustom: (path: string, name: string, kind: 'text' | 'number' | 'boolean') => statblocks.addCustom?.(path, name, kind) ?? Promise.resolve(false) } : {}),
      ...(statblocks.saveImage && statblocks.imagesAllowed ? { images: {
        allowed: () => statblocks.imagesAllowed?.() === true,
        save: (path: string, bytes: Uint8Array, extension: 'webp' | 'png' | 'jpg') => statblocks.saveImage?.(path, bytes, extension) ?? Promise.resolve(false),
      } } : {}),
    } } : {}),
    ...(rollFor ? { rollFor } : {}),
  });
}

/** Shows a ping on a view's map: Connect's stock Atlas stand-in adds it to `lasers` (an Atlas API has none). */
type PingShowing = { showPing?: (viewId: ViewId, ping: { x: number; y: number; color: string }) => void };

/** Players' pings, relayed to the other players of their scene and shown in the GM's view where the lasers can draw. */
export function pingRelayPart(lasers: LasersApi | null): NonNullable<OptionalParts['pings']> {
  // The stand-in's lasers may carry it; an Atlas API's never do.
  const showPing = lasers ? (lasers as unknown as PingShowing).showPing : undefined;
  return ({ session, projection, board, colors }) => new PingRelay({
    session, projection, ...(board ? { board } : {}), ...(colors ? { colorOf: (playerId: string) => colors.colorOf(playerId) } : {}),
    ...(typeof showPing === 'function' ? { show: (viewId: ViewId, ping: { x: number; y: number; color: string }) => showPing.call(lasers, viewId, ping) } : {}),
  });
}

/**
 * Players' templates and spells, written to Atlas's own measures (`measures`: a stock Atlas 0.15's store; null where
 * this Atlas has none, and every request is then refused). Atlas draws them in the GM's view, as its own.
 */
export function measureHostPart(measures: StockMeasures | null): NonNullable<OptionalParts['templates']> {
  return ({ session, projection, board, colors, cutscene }) => new MeasureHost({
    session, projection, measures, ...(board ? { board } : {}), ...(colors ? { colors } : {}), ...(cutscene ? { cutscene } : {}),
  });
}
