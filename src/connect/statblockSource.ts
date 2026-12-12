/**
 * The stat block a token links, read as Atlas reads it (`linkedCreatures` in `packages/atlas-host/src/sheets`, shared
 * with Tabletop), and each note's card as Atlas draws it (`statblockCards.ts`): what players see where their page can
 * show it, unless its template hides fields from players.
 */
import { TFile, type App, type EventRef } from 'obsidian';
import type { Character } from '@atlas-vtt/api-types';
import type { StatblockSource } from '../app/online/atlas/toolParts';
import { addCustomField, changeList, setFieldValue, type CustomKind } from '../../packages/atlas-host/src/sheets/sheetEdit';
import { linkedCreatures, notePath } from '../../packages/atlas-host/src/sheets/linkedCreature';
import { templateHidesFields } from '../../packages/atlas-host/src/sheets/templateSheets';
import { captureCard, cardKey, cardKeyParts, StatblockCards } from './statblockCards';

export function obsidianStatblocks(app: App, options: { editsAllowed?: () => boolean; dmOnly?: () => readonly string[]; imagesAllowed?: () => boolean } = {}): StatblockSource {
  const listeners = new Set<() => void>();
  const notify = (): void => listeners.forEach((listener) => listener());
  const cards = new StatblockCards((key) => {
    const { notePath: path, art } = cardKeyParts(key);
    return captureCard(app, path, art);
  }, notify);
  const linked = linkedCreatures(app, {
    label: 'Atlas VTT Connect',
    onTemplatesRead: () => {
      cards.forget();
      notify();
    },
  });
  return {
    ...(options.editsAllowed ? { editsAllowed: options.editsAllowed } : {}),
    ...(options.dmOnly ? { dmOnly: options.dmOnly } : {}),
    ...(options.imagesAllowed ? { imagesAllowed: options.imagesAllowed } : {}),
    async changeList(path: string, key: string, op: 'add' | 'remove', index?: number): Promise<boolean> {
      const file = app.vault.getAbstractFileByPath(notePath(path));
      if (!(file instanceof TFile) || file.extension !== 'md' || !linked.templated(file.path)) return false;
      let applied = false;
      await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        applied = changeList(frontmatter, key, op, index);
      });
      return applied;
    },
    async addCustom(path: string, name: string, kind: CustomKind): Promise<boolean> {
      const file = app.vault.getAbstractFileByPath(notePath(path));
      if (!(file instanceof TFile) || file.extension !== 'md' || !linked.templated(file.path)) return false;
      let applied = false;
      await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        applied = addCustomField(frontmatter, name, kind);
      });
      return applied;
    },
    async saveImage(path: string, bytes: Uint8Array, extension: 'webp' | 'png' | 'jpg'): Promise<boolean> {
      const file = app.vault.getAbstractFileByPath(notePath(path));
      if (!(file instanceof TFile) || file.extension !== 'md' || !linked.templated(file.path)) return false;
      const folder = 'atlas-vtt/assets/player-uploads';
      if (!await app.vault.adapter.exists(folder)) await app.vault.adapter.mkdir(folder);
      const stem = file.basename.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'sheet';
      const target = `${folder}/${stem}_${Date.now().toString(36)}.${extension}`;
      const copy = new Uint8Array(bytes);
      await app.vault.createBinary(target, copy.buffer);
      await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        frontmatter.image = target;
      });
      return true;
    },
    async write(path: string, key: string, value: number | string | boolean): Promise<boolean> {
      const file = app.vault.getAbstractFileByPath(notePath(path));
      // Only a note that is a template's stat block, only one plain property: never a link, an image or the template itself.
      if (!(file instanceof TFile) || file.extension !== 'md' || !linked.templated(file.path)) return false;
      let applied = false;
      await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        applied = setFieldValue(frontmatter, key, value);
      });
      return applied;
    },
    read(token: Character): unknown {
      return linked.read(token);
    },
    card(token: Character) {
      const path = typeof token.statblockPath === 'string' ? notePath(token.statblockPath) : '';
      const imagePath = typeof token.imagePath === 'string' ? token.imagePath : '';
      const art = imagePath ? { imagePath, ringColor: typeof token.ringColor === 'string' ? token.ringColor : undefined, showRing: token.showRing } : null;
      if (!path) return null;
      // Atlas's card shows every field: none where the template hides some from players (Atlas 0.9's `players`), nor
      // while its template is not read; the player gets the text sheet, which leaves them out.
      const templated = linked.templated(path);
      if (templated && (templated.template === undefined || templateHidesFields(templated.template))) return null;
      return cards.get(cardKey(path, art));
    },
    onChange(listener: () => void): () => void {
      // Once a second at most: a note being typed in changes the cache on every keystroke.
      let timer: number | null = null;
      const changed = (): void => {
        if (timer !== null) return;
        timer = window.setTimeout(() => {
          timer = null;
          listener();
        }, 1000);
      };
      listeners.add(changed);
      const stopTemplates = linked.watchTemplates();
      const refs: EventRef[] = [
        app.metadataCache.on('changed', (file) => {
          cards.forget(file.path);
          changed();
        }),
        ...['fantasy-statblocks:bestiary:resolved', 'fantasy-statblocks:bestiary:updated'].map((name) => app.workspace.on(name as never, (() => {
          cards.forget();
          changed();
        }) as never)),
      ];
      return () => {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        listeners.delete(changed);
        stopTemplates();
        app.metadataCache.offref(refs[0]!);
        for (const ref of refs.slice(1)) app.workspace.offref(ref);
      };
    },
  };
}
