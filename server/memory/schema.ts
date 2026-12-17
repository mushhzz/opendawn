import type { DatabaseSync } from 'node:sqlite'
import type { Preferences } from '../../shared/app.ts'
import { randomUUID } from 'node:crypto'
import { checkWorkGrant } from './work-access.ts'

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

    CREATE TABLE IF NOT EXISTS work_memory(
      id TEXT PRIMARY KEY, channel TEXT NOT NULL, source TEXT, attention_source TEXT,
      origin TEXT NOT NULL CHECK(origin IN ('settings','instruction','suggestion')),
      approved INTEGER NOT NULL CHECK(approved IN (0,1)),
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      updated_at INTEGER NOT NULL,
      fact TEXT NOT NULL CHECK(json_valid(fact)),
      message_kind TEXT NOT NULL DEFAULT 'messages' CHECK(message_kind='messages'),
      channel_kind TEXT NOT NULL DEFAULT 'channels' CHECK(channel_kind='channels'),
      FOREIGN KEY(message_kind,source) REFERENCES items(kind,id) ON DELETE CASCADE,
      FOREIGN KEY(message_kind,attention_source) REFERENCES items(kind,id),
      FOREIGN KEY(channel_kind,channel) REFERENCES items(kind,id) ON DELETE CASCADE,
      CHECK((origin='settings')=(source IS NULL)),
      CHECK(approved OR origin='suggestion')
    );
    CREATE INDEX IF NOT EXISTS work_memory_channel_idx ON work_memory(channel);
    CREATE INDEX IF NOT EXISTS work_memory_source_idx ON work_memory(source);
    CREATE INDEX IF NOT EXISTS work_attention_source_idx ON work_memory(attention_source);
    CREATE TABLE IF NOT EXISTS work_links(
      owner TEXT NOT NULL REFERENCES work_memory(id) ON DELETE CASCADE,
      target TEXT NOT NULL REFERENCES work_memory(id) ON DELETE CASCADE,
      PRIMARY KEY(owner,target), CHECK(owner<>target)
    );
    -- A short-lived reference to a single new, explicitly typed statement.
    -- Never reconstruct a suggestion by trawling previous conversations.
    CREATE TABLE IF NOT EXISTS work_capture(
      source TEXT PRIMARY KEY, channel TEXT NOT NULL,
      message_kind TEXT NOT NULL DEFAULT 'messages' CHECK(message_kind='messages'),
      channel_kind TEXT NOT NULL DEFAULT 'channels' CHECK(channel_kind='channels'),
      FOREIGN KEY(message_kind,source) REFERENCES items(kind,id) ON DELETE CASCADE,
      FOREIGN KEY(channel_kind,channel) REFERENCES items(kind,id) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS work_capture_finish AFTER UPDATE OF value ON items
    WHEN NEW.kind='jobs' AND json_extract(NEW.value,'$.state') NOT IN ('queued','running')
    BEGIN
      DELETE FROM work_capture WHERE source=json_extract(NEW.value,'$.input');
    END;
    CREATE TRIGGER IF NOT EXISTS work_memory_channel AFTER UPDATE OF value ON items
    WHEN NEW.kind='channels' AND
      (json_extract(NEW.value,'$.archived') OR
       json_extract(NEW.value,'$.kind') IS NOT json_extract(OLD.value,'$.kind') OR
       json_extract(NEW.value,'$.parent') IS NOT json_extract(OLD.value,'$.parent'))
    BEGIN
      DELETE FROM work_memory WHERE channel=NEW.id OR channel IN
        (SELECT id FROM items WHERE kind='channels' AND json_extract(value,'$.parent')=NEW.id);
      DELETE FROM work_capture WHERE channel=NEW.id OR channel IN
        (SELECT id FROM items WHERE kind='channels' AND json_extract(value,'$.parent')=NEW.id);
    END;
    CREATE TRIGGER IF NOT EXISTS work_attention_delete BEFORE DELETE ON items
    WHEN OLD.kind='messages'
    BEGIN
      UPDATE work_memory SET attention_source=NULL, fact=json_set(fact,'$.attention','normal')
        WHERE attention_source=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS work_memory_edit AFTER UPDATE OF value ON items
    WHEN NEW.kind='messages' AND
      (EXISTS (SELECT 1 FROM work_memory WHERE source=NEW.id OR attention_source=NEW.id) OR
       EXISTS (SELECT 1 FROM work_capture WHERE source=NEW.id))
      AND json_remove(NEW.value,'$.updatedAt','$.saved','$.reactions') IS NOT
          json_remove(OLD.value,'$.updatedAt','$.saved','$.reactions')
    BEGIN
      DELETE FROM work_capture WHERE source=NEW.id;
      UPDATE work_memory SET attention_source=NULL, fact=json_set(fact,'$.attention','normal')
        WHERE attention_source=NEW.id;
      DELETE FROM work_memory WHERE source=NEW.id;
    END;
  `)
  const previous = db.prepare("SELECT value FROM app_meta WHERE key='preferences'").get()
  if (previous) checkWorkGrant(db, JSON.parse(String(previous.value)))
}

export function memoryAccess(db: DatabaseSync, prefs: Partial<Preferences>) {
  const previous = db.prepare("SELECT value FROM app_meta WHERE key='preferences'").get()
  const old = previous && (JSON.parse(String(previous.value)) as Partial<Preferences>)
  const changedModel = old?.model?.provider !== prefs.model?.provider || old?.model?.model !== prefs.model?.model
  checkWorkGrant(db, prefs)
  if (changedModel || !prefs.history || !prefs.memory || !prefs.generateMemory) {
    db.exec('DELETE FROM work_capture')
    if (!prefs.history || !prefs.memory || !prefs.generateMemory)
      db.exec('DELETE FROM work_memory WHERE approved=0')
    if (!prefs.history || !prefs.memory) db.exec("DELETE FROM app_meta WHERE key='workMemoryOptions'")
    else if (changedModel || old?.generateMemory !== prefs.generateMemory)
      db.prepare(
        `
        UPDATE app_meta SET value=json_set(value, '$.token', ?, '$.suggest',
          json(CASE WHEN ? AND json_extract(value,'$.suggest') THEN 'true' ELSE 'false' END))
        WHERE key='workMemoryOptions'
      `,
      ).run(randomUUID(), Number(!!prefs.generateMemory))
  }
  // Withdrawing either prerequisite requires an explicit new opt-in.
  // Discard outstanding suggestions. Keep approved ones visible for deletion.
  if (prefs.generateMemory && prefs.history && prefs.memory) return prefs
  db.prepare('DELETE FROM chat_memory WHERE approved=0').run()
  return { ...prefs, generateMemory: false }
}
