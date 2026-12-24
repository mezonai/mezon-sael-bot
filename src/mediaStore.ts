import fs from 'node:fs';
import path from 'node:path';
import type { MezonAttachment } from './media';

export interface StoredMediaMessage {
  messageId: string;
  channelId: string;
  clanId?: string;
  senderId?: string;
  username?: string;
  displayName?: string;
  caption?: string;
  attachments: MezonAttachment[];
  savedAt: number;
}

const DEFAULT_MAX_ENTRIES = 5000;

/**
 * Persistent store for incoming media messages (video/audio).
 *
 * Why this exists:
 * When Mezon finishes transcoding an uploaded video, it broadcasts a `ChannelMessage`
 * update with the same `message_id`, `content.presign_finish`, and `attachments: []`.
 * `mezon-sdk`'s internal cache (`channel.messages` & `mezon-messages-cache.db`) runs
 * `INSERT OR REPLACE` on that update, wiping out the original `attachments`.
 *
 * Saving media messages here whenever `attachments.length > 0` preserves the original
 * CDN attachment URLs and sender metadata across `presign_finish` updates and restarts.
 */
export class MediaMessageStore {
  private readonly filePath: string;
  private readonly maxEntries: number;
  private readonly map = new Map<string, StoredMediaMessage>();

  constructor(
    filePath = path.resolve(process.cwd(), 'mezon-cache', 'media-messages.json'),
    maxEntries = DEFAULT_MAX_ENTRIES
  ) {
    this.filePath = filePath;
    this.maxEntries = maxEntries;
    this.load();
  }

  private key(channelId: string, messageId: string): string {
    return `${channelId}:${messageId}`;
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as StoredMediaMessage[];
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (item?.channelId && item?.messageId && Array.isArray(item.attachments) && item.attachments.length > 0) {
          this.map.set(this.key(item.channelId, item.messageId), item);
        }
      }
    } catch (err) {
      console.warn('[MediaStore] Failed to load cache file, starting empty:', err);
    }
  }

  private flush(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(Array.from(this.map.values())), 'utf-8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      console.warn('[MediaStore] Failed to persist cache file:', err);
    }
  }

  save(entry: Omit<StoredMediaMessage, 'savedAt'>): void {
    if (!entry.channelId || !entry.messageId || entry.attachments.length === 0) return;
    const k = this.key(entry.channelId, entry.messageId);
    // Re-insert so the most recent entries stay at the end (LRU-style eviction)
    this.map.delete(k);
    this.map.set(k, { ...entry, savedAt: Date.now() });

    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (!oldestKey) break;
      this.map.delete(oldestKey);
    }

    this.flush();
  }

  get(channelId: string, messageId: string): StoredMediaMessage | undefined {
    return this.map.get(this.key(channelId, messageId));
  }
}
