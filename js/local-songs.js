// Songs a visitor adds from a folder on their own disk: read in the browser,
// kept in IndexedDB and listed beside the collection as "yours". Nothing
// leaves the browser, so anyone can bring their own transcriptions without
// an account and without publishing them. The pure parts (grouping a folder's
// files into songs, checking them, building index rows) run in Node for the
// tests; the store takes any IndexedDB, or a memory map where there is none.
//
// The database holds two stores keyed by song id. `rows` has the light record
// { id, added, updated, root, row, hash } the home page lists; `songs` has the
// full record with `song` and `files` (every parsed track, 20-80 KB a song) as
// well, so a song page reads it in one get. `hash` is a content hash of song +
// files: a re-import tells unchanged songs from changed ones from the rows alone.

import { formatTime, foldText } from './util.js';

const DB_NAME = 'nagori';
const DB_VERSION = 2;
const ROWS_STORE = 'rows';
const SONGS_STORE = 'songs';
const LEGACY_STORE = 'local-songs'; // version 1: one store holding the full records
const LIGHT_KEYS = ['id', 'added', 'updated', 'root', 'row', 'hash'];
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const KINDS = ['guitar', 'bass'];
const SKIP_DIRS = new Set(['node_modules', '__pycache__']);

/** Folders never worth reading: version control, dependencies, caches, anything hidden. */
const skipDir = (name) => name.startsWith('.') || SKIP_DIRS.has(name);
const skipPath = (path) => path.split('/').slice(0, -1).some(skipDir);

// --- Reading a folder ----------------------------------------------------------

/** A folder's files as entries [{ path, text() }] from an <input webkitdirectory> or a plain file list. */
export function entriesFromFileList(files) {
  return [...files].map((file) => ({ path: file.webkitRelativePath || file.name, text: () => file.text() })).filter((entry) => !skipPath(entry.path));
}

/** The same from a directory handle (showDirectoryPicker), walking it. */
async function entriesFromDirectoryHandle(handle, prefix = handle.name) {
  const out = [];
  for await (const [name, child] of handle.entries()) {
    const path = prefix ? `${prefix}/${name}` : name;
    if (child.kind === 'directory') {
      if (!skipDir(name)) out.push(...(await entriesFromDirectoryHandle(child, path)));
    } else out.push({ path, text: () => child.getFile().then((file) => file.text()) });
  }
  return out;
}

/** The same from a drop: folders are walked through the (WebKit) entry API, single files taken as they are. */
export async function entriesFromDataTransfer(transfer) {
  const items = [...(transfer.items || [])];
  const entries = items.map((item) => (item.kind === 'file' && item.webkitGetAsEntry ? item.webkitGetAsEntry() : null));
  if (!entries.some(Boolean)) return entriesFromFileList(transfer.files || []);
  const out = [];
  const readAll = (reader) =>
    new Promise((resolve, reject) => {
      const batches = [];
      const next = () =>
        reader.readEntries((batch) => {
          if (!batch.length) return resolve(batches);
          batches.push(...batch);
          next();
        }, reject);
      next();
    });
  const walk = async (entry) => {
    if (!entry) return;
    if (entry.isDirectory) {
      if (skipDir(entry.name)) return;
      for (const child of await readAll(entry.createReader())) await walk(child);
    } else if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      out.push({ path: entry.fullPath.replace(/^\/+/, ''), text: () => file.text() });
    }
  };
  for (const entry of entries) await walk(entry);
  return out;
}

/** Let the visitor choose a folder: the directory picker where the browser has it, an <input webkitdirectory> elsewhere. Resolves to entries, or null when they cancel. */
export async function pickFolderEntries(doc = document) {
  if (typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function') {
    try {
      return await entriesFromDirectoryHandle(await window.showDirectoryPicker({ mode: 'read' }));
    } catch (err) {
      if (err && err.name === 'AbortError') return null;
      throw err;
    }
  }
  return new Promise((resolve) => {
    const input = doc.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.setAttribute('webkitdirectory', '');
    input.addEventListener('change', () => resolve(entriesFromFileList(input.files)));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

// --- Songs out of entries ---------------------------------------------------------

const dirname = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const basename = (path) => path.slice(path.lastIndexOf('/') + 1);
const join = (folder, file) => (folder ? `${folder}/${file.replace(/^\.?\//, '')}` : file.replace(/^\.?\//, ''));

/** The folder name as a song id: "Tárrega Lágrima" -> "tarrega-lagrima". */
export function slugify(name) {
  return foldText(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// The tab renderer writes these fields into its SVG markup as they are, so a
// track reaches it only when they have the types it expects. Optional fields
// may be absent or null (the renderer reads them with `&&` / `||`).
const isObject = (value) => Boolean(value) && typeof value === 'object';
const intPair = (value, min = -Infinity) => Array.isArray(value) && value.length === 2 && value.every((n) => Number.isInteger(n) && n >= min);
const wellFormedNote = (note) => isObject(note) && Number.isInteger(note.f) && Number.isInteger(note.s) && (note.bend == null || Number.isFinite(note.bend));
const wellFormedBeat = (beat) =>
  isObject(beat) &&
  intPair(beat.d) &&
  (beat.tuplet == null || (Number.isInteger(beat.tuplet) && beat.tuplet >= 2)) &&
  (beat.notes == null || (Array.isArray(beat.notes) && beat.notes.every(wellFormedNote)));
const wellFormedMeasure = (measure) => isObject(measure) && (measure.sig == null || intPair(measure.sig, 1)) && Array.isArray(measure.beats) && measure.beats.every(wellFormedBeat);

/** The 1-based number of the first bar with a beat or note the renderer cannot trust, 0 when every bar is well formed. */
const badBar = (measures) => measures.findIndex((measure) => !wellFormedMeasure(measure)) + 1;

/** Problems with a song and its track files, as [{ key, params }] for t(); empty when it can be shown. */
export function checkSong(song, files) {
  const problems = [];
  const problem = (key, params = {}) => problems.push({ key: `local.check.${key}`, params });
  if (!song || typeof song !== 'object') return [{ key: 'local.check.json', params: { file: 'song.json' } }];
  if (typeof song.id !== 'string' || !ID_RE.test(song.id)) problem('id');
  for (const field of ['title', 'artist']) if (typeof song[field] !== 'string' || !song[field].trim()) problem('field', { field });
  if (!Number.isInteger(song.bars) || song.bars <= 0) problem('field', { field: 'bars' });
  if (!Array.isArray(song.timeSignature) || song.timeSignature.length !== 2) problem('field', { field: 'timeSignature' });
  if (!Array.isArray(song.tracks) || !song.tracks.length) {
    problem('field', { field: 'tracks' });
    return problems;
  }
  for (const meta of song.tracks) {
    const id = meta && meta.id ? meta.id : '?';
    if (!meta || typeof meta.id !== 'string' || typeof meta.file !== 'string') {
      problem('track', { id, file: meta && meta.file ? meta.file : '?' });
      continue;
    }
    if (!KINDS.includes(meta.kind)) problem('kind', { id });
    const track = files[meta.file];
    if (!track) {
      problem('track', { id, file: meta.file });
      continue;
    }
    if (!Array.isArray(track.measures)) problem('measures', { id });
    else if (Number.isInteger(song.bars) && track.measures.length !== song.bars) problem('bars', { id, n: track.measures.length, bars: song.bars });
    const strings = track.strings ?? meta.strings;
    const tuning = track.tuning ?? meta.tuning;
    if (!Number.isInteger(strings) || strings < 4 || strings > 8 || !Array.isArray(tuning) || tuning.length !== strings) problem('tuning', { id });
    if (Array.isArray(track.measures)) {
      const bar = badBar(track.measures);
      if (bar) problem('notes', { id, bar }); // one per track: the first bad bar is where to look
    }
  }
  return problems;
}

/** One home-page row for a song, like data/songs.json has (a curation.json beside it supplies duration and sort name). */
export function indexRow(song, { added, duration = null, sortArtist = null } = {}) {
  const row = {
    id: song.id,
    title: song.title,
    artist: song.artist,
    album: song.album ?? null,
    year: song.year ?? null,
    key: song.key ?? null,
    bpm: song.bpm ?? null,
    tuning: song.tuning ?? null,
    duration: duration || song.duration || null,
    tracks: song.tracks.length,
    video: Boolean(song.video),
    added,
  };
  if (sortArtist) row.artistSort = sortArtist;
  return row;
}

/**
 * Every song among the entries: a song.json with its track files beside it,
 * one folder or a whole collection. Returns { songs: [{ folder, root, song,
 * files, curation }], problems: [{ folder, key, params }] }; a song with
 * problems is left out and reported. `root` is the top folder the visitor
 * chose, so a later import of the same folder can tell which songs it no
 * longer holds.
 */
export async function readSongFolders(entries) {
  const byPath = new Map(entries.map((entry) => [entry.path.replace(/^\/+/, ''), entry]));
  const songs = [];
  const problems = [];
  const parse = async (entry) => JSON.parse(await entry.text());
  for (const [path, entry] of byPath) {
    if (basename(path) !== 'song.json') continue;
    const folder = dirname(path);
    const label = basename(folder) || 'song.json';
    let song;
    try {
      song = await parse(entry);
    } catch {
      problems.push({ folder: label, key: 'local.check.json', params: { file: 'song.json' } });
      continue;
    }
    if (song && typeof song === 'object' && !song.id && slugify(label)) song.id = slugify(label);
    const files = {};
    let broken = false;
    for (const meta of Array.isArray(song?.tracks) ? song.tracks : []) {
      if (!meta || typeof meta.file !== 'string') continue;
      const trackEntry = byPath.get(join(folder, meta.file));
      if (!trackEntry) continue;
      try {
        files[meta.file] = await parse(trackEntry);
      } catch {
        problems.push({ folder: label, key: 'local.check.json', params: { file: meta.file } });
        broken = true;
      }
    }
    if (broken) continue;
    const found = checkSong(song, files);
    if (found.length) {
      for (const { key, params } of found) problems.push({ folder: label, key, params });
      continue;
    }
    let curation = null;
    const curationEntry = byPath.get(join(folder, 'curation.json'));
    if (curationEntry) {
      try {
        curation = await parse(curationEntry);
      } catch {
        curation = null; // optional; a broken one is ignored
      }
    }
    songs.push({ folder: label, root: path.split('/')[0] === 'song.json' ? label : path.split('/')[0], song, files, curation });
  }
  return { songs, problems };
}

/**
 * A deterministic 53-bit hash (cyrb53) of a song and its track files, as a
 * string. Stored with each record so a later import can tell an unchanged
 * song from a changed one without reading the tracks back.
 */
export function contentHash(song, files) {
  const text = `${JSON.stringify(song)}\u0000${JSON.stringify(files)}`;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * What an import means against what the store holds (its light records):
 * records to write (new songs, and changed ones keeping their original added
 * date), the ids left as they were, and the leftovers, songs from an earlier
 * import of the same top folder that this import no longer contains. A song
 * is unchanged when its content hash and root match the stored ones; a record
 * without a hash counts as changed. A song whose id was last added from
 * another folder is replaced and reported as such; later duplicates of an id
 * within one import are dropped and reported. Folders are told apart by their
 * name alone.
 */
export async function planImport(found, existing, today = new Date().toISOString().slice(0, 10)) {
  const previous = new Map(existing.map((record) => [record.id, record]));
  const seen = new Set();
  const roots = new Set();
  const plan = { records: [], added: [], updated: [], replaced: [], unchanged: [], duplicates: [], leftovers: [] };
  for (const item of found) {
    roots.add(item.root);
    if (seen.has(item.song.id)) {
      plan.duplicates.push({ folder: item.folder, id: item.song.id });
      continue;
    }
    seen.add(item.song.id);
    const old = previous.get(item.song.id);
    const hash = contentHash(item.song, item.files);
    if (old && old.hash && old.hash === hash && old.root === item.root) {
      plan.unchanged.push(item.song.id);
      continue;
    }
    const record = { ...(await makeRecord(item, old ? old.added : today, hash)), root: item.root };
    if (old) record.updated = today;
    plan.records.push(record);
    if (!old) plan.added.push(item.song.id);
    else if (old.root && old.root !== item.root) plan.replaced.push({ id: item.song.id, title: item.song.title, from: old.root });
    else plan.updated.push(item.song.id);
  }
  for (const record of existing) if (record.root && roots.has(record.root) && !seen.has(record.id)) plan.leftovers.push(record.id);
  return plan;
}

/** The tab's length as m:ss from the tempo map, the way make index computes it. */
export async function songLength(song, files) {
  const { tabClock } = await import('./tab-audio.js');
  const measures = files[song.tracks[0].file].measures;
  const clock = tabClock(song, measures, song.tracks.map((meta) => files[meta.file].measures));
  return formatTime(Math.round(clock.end));
}

/** A store record for a song read from a folder: its row ready for the home page, and the content hash a later import compares against (pass one already computed to save the work). */
export async function makeRecord({ song, files, curation }, added = new Date().toISOString().slice(0, 10), hash = contentHash(song, files)) {
  const duration = curation?.duration || song.duration || (await songLength(song, files).catch(() => null));
  return { id: song.id, added, song, files, row: indexRow(song, { added, duration, sortArtist: curation?.sortArtist || null }), hash };
}

// --- The store --------------------------------------------------------------------

/** The light part of a record: what list() returns and the `rows` store holds. */
const lightRecord = (record) => Object.fromEntries(LIGHT_KEYS.filter((key) => record[key] !== undefined).map((key) => [key, record[key]]));

/**
 * Version 2's stores, and version 1's single store copied into them (each old
 * record gains its hash). Everything chains requests synchronously on the
 * versionchange transaction, which allows nothing else; the old store goes
 * once its cursor is exhausted.
 */
function upgrade(db, tx) {
  if (!db.objectStoreNames.contains(ROWS_STORE)) db.createObjectStore(ROWS_STORE, { keyPath: 'id' });
  if (!db.objectStoreNames.contains(SONGS_STORE)) db.createObjectStore(SONGS_STORE, { keyPath: 'id' });
  if (!db.objectStoreNames.contains(LEGACY_STORE)) return;
  const rows = tx.objectStore(ROWS_STORE);
  const songs = tx.objectStore(SONGS_STORE);
  const cursor = tx.objectStore(LEGACY_STORE).openCursor();
  cursor.onsuccess = () => {
    const current = cursor.result;
    if (!current) {
      db.deleteObjectStore(LEGACY_STORE);
      return;
    }
    const record = { ...current.value, hash: contentHash(current.value.song, current.value.files) };
    songs.put(record);
    rows.put(lightRecord(record));
    current.continue();
  };
}

/**
 * A store over IndexedDB: list() the light records, get(id) a full one,
 * put(record) a full record (as makeRecord returns) into both stores at once,
 * remove(id), clear(). Null where IndexedDB is unavailable or refuses to open.
 */
export async function openStore(idb = typeof indexedDB !== 'undefined' ? indexedDB : null) {
  if (!idb) return null;
  let db;
  try {
    db = await new Promise((resolve, reject) => {
      const request = idb.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => upgrade(request.result, request.transaction);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('blocked'));
    });
  } catch {
    return null; // private mode in some browsers, or storage switched off
  }
  db.onversionchange = () => db.close(); // a newer page in another tab may upgrade; this one's next call fails instead of blocking it
  const read = (name, fn) =>
    new Promise((resolve, reject) => {
      const request = fn(db.transaction(name, 'readonly').objectStore(name));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  const write = (fn) =>
    new Promise((resolve, reject) => {
      const tx = db.transaction([ROWS_STORE, SONGS_STORE], 'readwrite');
      fn(tx.objectStore(ROWS_STORE), tx.objectStore(SONGS_STORE));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('aborted'));
    });
  return {
    list: () => read(ROWS_STORE, (rows) => rows.getAll()),
    get: (id) => read(SONGS_STORE, (songs) => songs.get(id)),
    put: async (record) => {
      await write((rows, songs) => {
        songs.put(record);
        rows.put(lightRecord(record));
      });
      return record.id;
    },
    remove: (id) =>
      write((rows, songs) => {
        rows.delete(id);
        songs.delete(id);
      }),
    clear: () =>
      write((rows, songs) => {
        rows.clear();
        songs.clear();
      }),
  };
}

/** The same interface over a Map, for tests and for a page without IndexedDB (songs then last until the page is left): list() gives light copies, get(id) the full record. */
export function memoryStore() {
  const map = new Map();
  return {
    list: async () => [...map.values()].map(lightRecord),
    get: async (id) => map.get(id),
    put: async (record) => {
      map.set(record.id, record);
      return record.id;
    },
    remove: async (id) => {
      map.delete(id);
    },
    clear: async () => map.clear(),
  };
}
