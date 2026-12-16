import type { DatabaseSync } from 'node:sqlite'
import type { Preferences } from '../../shared/app.ts'

/** Keep reviewed chat preferences outside global notes, goal materials and state snapshots.
 * The only data added for a match is a link and a preset. The source stays in chat.
 * One pending suggestion plus one reviewed value may coexist for a given topic. */
export function createChatMemory(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_memory(
      source TEXT PRIMARY KEY, channel TEXT NOT NULL,
      topic TEXT NOT NULL, preset TEXT NOT NULL,
      approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1)),
      message_kind TEXT NOT NULL DEFAULT 'messages' CHECK(message_kind='messages'),
      channel_kind TEXT NOT NULL DEFAULT 'channels' CHECK(channel_kind='channels'),
      FOREIGN KEY(message_kind,source) REFERENCES items(kind,id) ON DELETE CASCADE,
      FOREIGN KEY(channel_kind,channel) REFERENCES items(kind,id) ON DELETE CASCADE,
      UNIQUE(channel,topic,approved)
    );
    CREATE TRIGGER IF NOT EXISTS chat_memory_channel AFTER UPDATE OF value ON items
    WHEN NEW.kind='channels' AND
      (json_extract(NEW.value,'$.archived') OR
       json_extract(NEW.value,'$.kind') IS NOT json_extract(OLD.value,'$.kind') OR
       json_extract(NEW.value,'$.parent') IS NOT json_extract(OLD.value,'$.parent'))
    BEGIN
      DELETE FROM chat_memory WHERE channel=NEW.id OR channel IN
        (SELECT id FROM items WHERE kind='channels' AND json_extract(value,'$.parent')=NEW.id);
    END;
    CREATE TRIGGER IF NOT EXISTS chat_memory_edit AFTER UPDATE OF value ON items
    WHEN NEW.kind='messages' AND EXISTS (SELECT 1 FROM chat_memory WHERE source=NEW.id)
      AND json_remove(NEW.value,'$.updatedAt','$.saved','$.reactions') IS NOT
          json_remove(OLD.value,'$.updatedAt','$.saved','$.reactions')
    BEGIN
      DELETE FROM chat_memory WHERE source=NEW.id;
    END;
  `)
}

export function memoryAccess(db: DatabaseSync, prefs: Partial<Preferences>) {
  // Withdrawing either prerequisite requires an explicit new opt-in.
  // Discard outstanding suggestions. Keep approved ones visible for deletion.
  if (prefs.generateMemory && prefs.history && prefs.memory) return prefs
  db.prepare('DELETE FROM chat_memory WHERE approved=0').run()
  return { ...prefs, generateMemory: false }
}
