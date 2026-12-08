/**
 * Persistent Memorae-style Reminders, Lists & Second-Brain Notes (`src/reminders.js`).
 *
 * Persists atomically to `${STORE_DIR}/assistant_store.json` (mounted on Render's
 * `/app/store` persistent disk, or in-memory when `filePath: null` is passed in tests).
 *
 * Supports:
 * - One-time & recurring reminders (`none`, `daily`, `weekly`, `monthly`)
 * - Background due-reminder polling (`popDueReminders`)
 * - Named lists (shopping, todo, packing, etc.)
 * - Quick second-brain notes & recall (`saveNote`, `searchNotes`)
 */

import fs from 'fs';
import path from 'path';
import { DEFAULT_UTC_OFFSET } from './calendar.js';

export function resolveAssistantStorePath() {
  const storeDir = process.env.STORE_DIR || (fs.existsSync('/app/store') ? '/app/store' : null);
  if (storeDir && fs.existsSync(storeDir)) {
    return path.join(storeDir, 'assistant_store.json');
  }
  return path.resolve(process.cwd(), 'assistant_store.json');
}

/**
 * Normalize a due datetime string (e.g. "2026-12-09T09:00:00", "2026-12-09 09:00", or ISO with offset)
 * into a standard ISO-8601 string with UTC offset.
 */
export function normalizeReminderDueAt(input, defaultOffset = DEFAULT_UTC_OFFSET) {
  if (!input) return null;
  let s = String(input).trim().replace(' ', 'T');

  // Date-only -> default 09:00 local time
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    s = `${s}T09:00:00${defaultOffset}`;
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) {
    s = `${s}:00${defaultOffset}`;
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(s)) {
    s = `${s}${defaultOffset}`;
  }

  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return s;
}

/**
 * Compute the next occurrence ISO string for a recurring reminder.
 */
export function advanceRecurrence(dueAtIso, recurrence = 'none') {
  const d = new Date(dueAtIso);
  if (Number.isNaN(d.getTime())) return null;

  const rec = String(recurrence || 'none').toLowerCase();
  if (rec === 'daily') {
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString();
  }
  if (rec === 'weekly') {
    d.setUTCDate(d.getUTCDate() + 7);
    return d.toISOString();
  }
  if (rec === 'monthly') {
    d.setUTCMonth(d.getUTCMonth() + 1);
    return d.toISOString();
  }
  return null;
}

function emptyState() {
  return {
    nextId: 1,
    reminders: [],
    lists: {}, // { [userKey]: { [listName]: [{ text, done, addedAt }] } }
    notes: [], // [{ id, userKey, title, content, updatedAt }]
  };
}

export class AssistantStore {
  constructor({ filePath = resolveAssistantStorePath() } = {}) {
    this.filePath = filePath;
    this.state = emptyState();
    this._load();
  }

  _load() {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      this.state = {
        nextId: Number(raw.nextId) || 1,
        reminders: Array.isArray(raw.reminders) ? raw.reminders : [],
        lists: raw.lists && typeof raw.lists === 'object' ? raw.lists : {},
        notes: Array.isArray(raw.notes) ? raw.notes : [],
      };
    } catch {
      this.state = emptyState();
    }
  }

  _save() {
    if (!this.filePath) return;
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.warn('[assistantStore] Failed to persist store:', err.message);
    }
  }

  // -------------------------------------------------------------------------
  // Reminders
  // -------------------------------------------------------------------------

  createReminder({ userKey = 'default', text, dueAt, recurrence = 'none', now = new Date() }) {
    if (!text || !String(text).trim()) throw new Error('Reminder text is required.');
    const normDue = normalizeReminderDueAt(dueAt);
    if (!normDue) throw new Error(`Invalid due_at datetime: "${dueAt}". Use ISO format like "2026-12-09T09:00:00+03:00".`);

    const rec = ['none', 'daily', 'weekly', 'monthly'].includes(String(recurrence || 'none').toLowerCase())
      ? String(recurrence || 'none').toLowerCase()
      : 'none';

    const reminder = {
      id: `R${this.state.nextId++}`,
      userKey,
      text: String(text).trim(),
      dueAt: normDue,
      recurrence: rec,
      status: 'pending',
      createdAt: now.toISOString(),
      lastSentAt: null,
    };

    this.state.reminders.push(reminder);
    this._save();
    return reminder;
  }

  listReminders({ userKey = 'default', includeCompleted = false } = {}) {
    return this.state.reminders
      .filter((r) => r.userKey === userKey && (includeCompleted || r.status === 'pending'))
      .sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());
  }

  _findReminder(userKey, { id, query }) {
    const userReminders = this.state.reminders.filter((r) => r.userKey === userKey);
    if (id) {
      const cleanId = String(id).trim().toUpperCase();
      return userReminders.find((r) => r.id.toUpperCase() === cleanId) || null;
    }
    if (query) {
      const q = String(query).trim().toLowerCase();
      return (
        userReminders.find((r) => r.status === 'pending' && r.text.toLowerCase().includes(q)) ||
        userReminders.find((r) => r.text.toLowerCase().includes(q)) ||
        null
      );
    }
    return null;
  }

  completeReminder({ userKey = 'default', id, query }) {
    const rem = this._findReminder(userKey, { id, query });
    if (!rem) return null;
    rem.status = 'completed';
    this._save();
    return rem;
  }

  deleteReminder({ userKey = 'default', id, query }) {
    const rem = this._findReminder(userKey, { id, query });
    if (!rem) return null;
    this.state.reminders = this.state.reminders.filter((r) => r.id !== rem.id);
    this._save();
    return rem;
  }

  snoozeReminder({ userKey = 'default', id, query, minutes = 60, newDueAt = null, now = new Date() }) {
    const rem = this._findReminder(userKey, { id, query });
    if (!rem) return null;

    if (newDueAt) {
      const norm = normalizeReminderDueAt(newDueAt);
      if (!norm) throw new Error(`Invalid new_due_at: "${newDueAt}"`);
      rem.dueAt = norm;
    } else {
      const next = new Date(now.getTime() + Number(minutes || 60) * 60 * 1000);
      rem.dueAt = next.toISOString();
    }
    rem.status = 'pending';
    this._save();
    return rem;
  }

  /**
   * Find and process all reminders due at or before `now`.
   * Recurring reminders advance to their next occurrence; one-time reminders are marked `sent`.
   */
  popDueReminders(now = new Date()) {
    const nowMs = now.getTime();
    const due = [];
    let dirty = false;

    for (const rem of this.state.reminders) {
      if (rem.status !== 'pending') continue;
      const dueMs = new Date(rem.dueAt).getTime();
      if (Number.isNaN(dueMs) || dueMs > nowMs) continue;

      due.push({ ...rem });
      rem.lastSentAt = now.toISOString();
      dirty = true;

      if (rem.recurrence && rem.recurrence !== 'none') {
        let nextIso = advanceRecurrence(rem.dueAt, rem.recurrence);
        // Catch up if server was offline for multiple cycles
        let guard = 0;
        while (nextIso && new Date(nextIso).getTime() <= nowMs && guard < 365) {
          nextIso = advanceRecurrence(nextIso, rem.recurrence);
          guard++;
        }
        rem.dueAt = nextIso || rem.dueAt;
      } else {
        rem.status = 'sent';
      }
    }

    if (dirty) this._save();
    return due;
  }

  // -------------------------------------------------------------------------
  // Lists (Shopping, To-do, Packing, etc.)
  // -------------------------------------------------------------------------

  _normListName(name = 'todo') {
    return String(name || 'todo').trim().toLowerCase() || 'todo';
  }

  addListItems({ userKey = 'default', listName = 'todo', items = [], now = new Date() }) {
    const key = this._normListName(listName);
    if (!this.state.lists[userKey]) this.state.lists[userKey] = {};
    if (!Array.isArray(this.state.lists[userKey][key])) this.state.lists[userKey][key] = [];

    const list = this.state.lists[userKey][key];
    const added = [];
    for (const raw of items) {
      const text = String(raw || '').trim();
      if (!text) continue;
      const exists = list.some((it) => it.text.toLowerCase() === text.toLowerCase());
      if (!exists) {
        const entry = { text, done: false, addedAt: now.toISOString() };
        list.push(entry);
        added.push(text);
      }
    }
    this._save();
    return { listName: key, added, items: list.map((it) => it.text) };
  }

  getLists({ userKey = 'default', listName = '' } = {}) {
    const userLists = this.state.lists[userKey] || {};
    if (listName) {
      const key = this._normListName(listName);
      const items = (userLists[key] || []).map((it) => it.text);
      return { listName: key, items };
    }
    const summary = {};
    for (const [name, entries] of Object.entries(userLists)) {
      if (entries.length > 0) summary[name] = entries.map((it) => it.text);
    }
    return { lists: summary };
  }

  removeListItems({ userKey = 'default', listName = 'todo', items = [], clearAll = false }) {
    const key = this._normListName(listName);
    const userLists = this.state.lists[userKey] || {};
    if (!userLists[key]) return { listName: key, removed: [], items: [] };

    if (clearAll) {
      const removed = userLists[key].map((it) => it.text);
      userLists[key] = [];
      this._save();
      return { listName: key, removed, items: [] };
    }

    const targets = items.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
    const removed = [];
    userLists[key] = userLists[key].filter((entry) => {
      const match = targets.some((t) => entry.text.toLowerCase().includes(t));
      if (match) removed.push(entry.text);
      return !match;
    });
    this._save();
    return { listName: key, removed, items: userLists[key].map((it) => it.text) };
  }

  // -------------------------------------------------------------------------
  // Second-Brain Notes
  // -------------------------------------------------------------------------

  saveNote({ userKey = 'default', title = '', content, now = new Date() }) {
    if (!content || !String(content).trim()) throw new Error('Note content is required.');
    const cleanTitle = String(title || '').trim();
    const cleanContent = String(content).trim();

    if (cleanTitle) {
      const existing = this.state.notes.find(
        (n) => n.userKey === userKey && n.title.toLowerCase() === cleanTitle.toLowerCase()
      );
      if (existing) {
        existing.content = cleanContent;
        existing.updatedAt = now.toISOString();
        this._save();
        return existing;
      }
    }

    const note = {
      id: `N${this.state.nextId++}`,
      userKey,
      title: cleanTitle || cleanContent.slice(0, 40),
      content: cleanContent,
      updatedAt: now.toISOString(),
    };
    this.state.notes.push(note);
    this._save();
    return note;
  }

  searchNotes({ userKey = 'default', query = '' } = {}) {
    const q = String(query || '').trim().toLowerCase();
    return this.state.notes
      .filter((n) => {
        if (n.userKey !== userKey) return false;
        if (!q) return true;
        return n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q);
      })
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }

  deleteNote({ userKey = 'default', id, query }) {
    const userNotes = this.state.notes.filter((n) => n.userKey === userKey);
    let target = null;
    if (id) {
      const cleanId = String(id).trim().toUpperCase();
      target = userNotes.find((n) => n.id.toUpperCase() === cleanId);
    } else if (query) {
      const q = String(query).trim().toLowerCase();
      target = userNotes.find((n) => n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q));
    }
    if (!target) return null;
    this.state.notes = this.state.notes.filter((n) => n.id !== target.id);
    this._save();
    return target;
  }
}

let sharedStore = null;
export function getSharedAssistantStore() {
  if (!sharedStore) sharedStore = new AssistantStore();
  return sharedStore;
}
