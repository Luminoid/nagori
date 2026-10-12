// Songs a visitor adds from a folder (js/local-songs.js): grouping a folder's files into songs, the checks, the rows, the content hash and the store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readSongFolders, checkSong, indexRow, makeRecord, songLength, slugify, memoryStore, entriesFromFileList, planImport, contentHash } from '../js/local-songs.js';

const root = new URL('../', import.meta.url);
const example = async (prefix = 'twelve-bar-blues') => {
  const files = ['song.json', 'tracks/guitar.json', 'tracks/bass.json'];
  const entries = [];
  for (const file of files) {
    const text = await readFile(new URL(`examples/twelve-bar-blues/${file}`, root), 'utf8');
    entries.push({ path: `${prefix}/${file}`, text: async () => text });
  }
  return entries;
};

test('a song folder becomes a song with its track files, a collection of folders several', async () => {
  const one = await readSongFolders(await example());
  assert.equal(one.problems.length, 0);
  assert.equal(one.songs.length, 1);
  const { folder, song, files, curation } = one.songs[0];
  assert.equal(folder, 'twelve-bar-blues');
  assert.equal(song.id, 'twelve-bar-blues');
  assert.deepEqual(Object.keys(files).sort(), ['tracks/bass.json', 'tracks/guitar.json']);
  assert.equal(files['tracks/guitar.json'].measures.length, song.bars);
  assert.equal(curation, null);

  const many = await readSongFolders([...(await example('collection/twelve-bar-blues')), ...(await example('collection/other')), { path: 'collection/notes.txt', text: async () => 'hi' }]);
  assert.equal(many.songs.length, 2);
  assert.deepEqual(many.songs.map((s) => s.folder).sort(), ['other', 'twelve-bar-blues']);
});

test('a curation.json beside the song supplies its duration and sort name; a missing id takes the folder name', async () => {
  const entries = await example('My Blues Folder');
  const song = JSON.parse(await entries[0].text());
  delete song.id;
  entries[0] = { path: entries[0].path, text: async () => JSON.stringify(song) };
  entries.push({ path: 'My Blues Folder/curation.json', text: async () => JSON.stringify({ duration: '0:29', sortArtist: 'Traditional, The' }) });
  const { songs, problems } = await readSongFolders(entries);
  assert.equal(problems.length, 0);
  assert.equal(songs[0].song.id, 'my-blues-folder');
  const record = await makeRecord(songs[0], '2026-09-24');
  assert.equal(record.id, 'my-blues-folder');
  assert.equal(record.row.duration, '0:29');
  assert.equal(record.row.artistSort, 'Traditional, The');
  assert.equal(record.row.added, '2026-09-24');
  assert.equal(record.row.tracks, 2);
  assert.equal(record.row.video, false);
});

test('without a curated duration the record takes the length the tempo map gives, and carries its content hash', async () => {
  const { songs } = await readSongFolders(await example());
  assert.equal(await songLength(songs[0].song, songs[0].files), '0:29');
  const record = await makeRecord(songs[0], '2026-09-24');
  assert.equal(record.row.duration, '0:29');
  assert.deepEqual(Object.keys(record).sort(), ['added', 'files', 'hash', 'id', 'row', 'song']);
  assert.equal(record.hash, contentHash(songs[0].song, songs[0].files));
  assert.equal((await makeRecord(songs[0], '2026-09-24', 'given')).hash, 'given', 'a hash computed by the caller is taken as is');
});

test('the content hash is a deterministic string that changes with the song or any track', async () => {
  const { songs } = await readSongFolders(await example());
  const { song, files } = songs[0];
  const hash = contentHash(song, files);
  assert.equal(typeof hash, 'string');
  assert.ok(hash.length > 0);
  assert.equal(contentHash(song, files), hash);
  assert.equal(contentHash(structuredClone(song), structuredClone(files)), hash, 'equal content hashes equal, whatever the objects');
  assert.equal(contentHash(JSON.parse(JSON.stringify(song)), JSON.parse(JSON.stringify(files))), hash);
  assert.notEqual(contentHash({ ...song, title: `${song.title}!` }, files), hash, 'a song field changes it');
  const edited = structuredClone(files);
  edited['tracks/guitar.json'].measures[5].beats[0].notes[0].f += 1;
  assert.notEqual(contentHash(song, edited), hash, 'one fret in one track changes it');
  assert.notEqual(contentHash(files, song), hash, 'song and files are not interchangeable');
  assert.notEqual(contentHash({ a: 1 }, {}), contentHash({ a: 2 }, {}));
});

test('broken folders are reported, not added', async () => {
  const entries = await example();
  const song = JSON.parse(await entries[0].text());
  song.bars = 13;
  song.tracks.push({ id: 'drums', kind: 'drums', file: 'tracks/drums.json' });
  const broken = [{ path: entries[0].path, text: async () => JSON.stringify(song) }, ...entries.slice(1), { path: 'bad/song.json', text: async () => '{not json' }, { path: 'empty/song.json', text: async () => '{}' }, { path: 'odd/song.json', text: async () => '{"id":"Bad ID"}' }];
  const { songs, problems } = await readSongFolders(broken);
  assert.equal(songs.length, 0);
  const keys = problems.map((p) => `${p.folder}:${p.key}`).sort();
  assert.ok(keys.includes('twelve-bar-blues:local.check.bars'), keys.join(' '));
  assert.ok(keys.includes('twelve-bar-blues:local.check.track'));
  assert.ok(keys.includes('twelve-bar-blues:local.check.kind'));
  assert.ok(keys.includes('bad:local.check.json'));
  assert.ok(!keys.includes('empty:local.check.id'), 'an empty song takes its folder name as id');
  assert.ok(keys.includes('empty:local.check.field'));
  assert.ok(keys.includes('odd:local.check.id'), 'an id the site cannot use is reported');
  assert.deepEqual(checkSong(null, {}), [{ key: 'local.check.json', params: { file: 'song.json' } }]);
  assert.deepEqual(checkSong({ id: 'x', title: 'T', artist: 'A', bars: 1, timeSignature: [4, 4], tracks: [] }, {}), [{ key: 'local.check.field', params: { field: 'tracks' } }]);
});

test('a beat or note the tab renderer would print as-is is checked for its types, once per track with the first bad bar', async () => {
  const { songs } = await readSongFolders(await example());
  const { song, files } = songs[0];
  assert.deepEqual(checkSong(song, files), []);
  const guitar = 'tracks/guitar.json';
  const only = (mutate) => {
    const copy = structuredClone(files);
    mutate(copy[guitar].measures);
    return checkSong(song, copy);
  };
  const notes = (bar, id = 'guitar') => [{ key: 'local.check.notes', params: { id, bar } }];

  assert.deepEqual(only((m) => (m[2].sig = [4, 'four'])), notes(3), 'a time signature must be two positive integers');
  assert.deepEqual(only((m) => (m[2].sig = [0, 4])), notes(3));
  assert.deepEqual(only((m) => (m[2].sig = [3])), notes(3));
  assert.deepEqual(only((m) => (m[0].sig = null)), [], 'an absent or null signature is fine');
  assert.deepEqual(only((m) => (m[4].beats[1].tuplet = 1)), notes(5), 'a tuplet is an integer of at least 2');
  assert.deepEqual(only((m) => (m[4].beats[1].tuplet = '3')), notes(5));
  assert.deepEqual(only((m) => (m[4].beats[1].tuplet = 3)), []);
  assert.deepEqual(only((m) => (m[1].beats[0].d = [1])), notes(2), 'a duration is an [int, int] pair');
  assert.deepEqual(only((m) => (m[1].beats[0].d = [1, 8.5])), notes(2));
  assert.deepEqual(only((m) => delete m[1].beats[0].d), notes(2));
  assert.deepEqual(only((m) => (m[0].beats[0].notes[1].f = '<script>')), notes(1), 'frets and strings are integers');
  assert.deepEqual(only((m) => (m[0].beats[0].notes[1].s = 4.5)), notes(1));
  assert.deepEqual(only((m) => (m[6].beats[0].notes[0].bend = 'full')), notes(7), 'a bend is a finite number');
  assert.deepEqual(only((m) => (m[6].beats[0].notes[0].bend = Infinity)), notes(7));
  assert.deepEqual(only((m) => (m[6].beats[0].notes[0].bend = 0.5)), []);
  assert.deepEqual(only((m) => (m[3].beats[0].notes = 'none')), notes(4), 'notes, when present, is an array of notes');
  assert.deepEqual(only((m) => (m[3].beats[0] = null)), notes(4));
  assert.deepEqual(only((m) => (m[3].beats = { length: 0 })), notes(4));
  assert.deepEqual(only((m) => (m[3] = 'bar')), notes(4));
  assert.deepEqual(only((m) => (m[3].beats.push({ d: [1, 4], rest: true }))), [], 'a rest has no notes');
  assert.deepEqual(
    only((m) => {
      m[9].beats[0].d = 'long';
      m[2].beats[0].notes[0].f = null;
      m[11].sig = [];
    }),
    notes(3),
    'one problem per track, naming the first bad bar',
  );

  const bass = structuredClone(files);
  bass['tracks/bass.json'].measures[7].beats[0].notes[0].s = 'E';
  bass[guitar].measures[0].beats[0].notes[0].f = -0.5;
  assert.deepEqual(checkSong(song, bass), [...notes(1), ...notes(8, 'bass')], 'each track is reported on its own');
  assert.ok(!checkSong({ ...song, bars: 1 }, files).some((p) => p.key === 'local.check.notes'), 'the existing checks are unchanged');
  assert.ok(checkSong({ ...song, bars: 1 }, files).some((p) => p.key === 'local.check.bars'));
});

test('indexRow has the shape of a data/songs.json row, and slugify makes ids', () => {
  const row = indexRow({ id: 'a', title: 'A', artist: 'B', tracks: [{}, {}], key: 'E', bpm: 100, video: { id: 'x' } }, { added: '2026-09-24' });
  assert.deepEqual(row, { id: 'a', title: 'A', artist: 'B', album: null, year: null, key: 'E', bpm: 100, tuning: null, duration: null, tracks: 2, video: true, added: '2026-09-24' });
  assert.equal(slugify('Tárrega: Lágrima (duo)'), 'tarrega-lagrima-duo');
  assert.equal(slugify('  '), '');
  assert.equal(slugify('--Déjà Vu!!'), 'deja-vu');
  assert.equal(slugify(null), '');
});

test('the memory store lists light records and gets full ones, like the IndexedDB one; file lists become entries', async () => {
  const store = memoryStore();
  const full = { id: 'a', added: '2026-09-20', root: 'repo', song: { id: 'a', title: 'A' }, files: { 'tracks/g.json': { measures: [] } }, row: { id: 'a', title: 'A' }, hash: 'h1' };
  assert.equal(await store.put(full), 'a');
  await store.put({ id: 'b', added: '2026-09-21', updated: '2026-09-22', root: 'repo', song: {}, files: {}, row: { id: 'b' }, hash: 'h2' });
  const listed = await store.list();
  assert.deepEqual(listed.map((r) => r.id), ['a', 'b']);
  assert.deepEqual(listed[0], { id: 'a', added: '2026-09-20', root: 'repo', row: { id: 'a', title: 'A' }, hash: 'h1' }, 'list() leaves out song and files, and absent fields');
  assert.deepEqual(Object.keys(listed[1]).sort(), ['added', 'hash', 'id', 'root', 'row', 'updated']);
  assert.ok(!('song' in listed[1]) && !('files' in listed[1]));
  assert.deepEqual(await store.get('a'), full, 'get() is the full record');
  assert.equal((await store.get('a')).files['tracks/g.json'].measures.length, 0);
  await store.remove('a');
  assert.equal(await store.get('a'), undefined);
  assert.deepEqual((await store.list()).map((r) => r.id), ['b']);
  await store.clear();
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.get('b'), undefined);
  const entries = entriesFromFileList([{ webkitRelativePath: 'folder/song.json', text: async () => '{}' }, { name: 'loose.json', text: async () => '[]' }]);
  assert.deepEqual(entries.map((e) => e.path), ['folder/song.json', 'loose.json']);
  assert.equal(await entries[1].text(), '[]');
});

test('adding a folder again is a sync: unchanged songs stay, changed ones update keeping their date, missing ones are offered for removal', async () => {
  const collection = async (titles) => {
    const entries = [];
    for (const [slug, title] of Object.entries(titles)) {
      for (const e of await example(`repo/songs/${slug}`)) {
        const text = await e.text();
        entries.push({ path: e.path, text: async () => (e.path.endsWith('song.json') ? text.replace('"twelve-bar-blues"', `"${slug}"`).replace('"Twelve-Bar Blues in E"', `"${title}"`) : text) });
      }
    }
    return entries;
  };
  const store = memoryStore();
  const first = await readSongFolders(await collection({ one: 'One', two: 'Two' }));
  assert.deepEqual(first.songs.map((s) => s.root), ['repo', 'repo']);
  const plan1 = await planImport(first.songs, await store.list(), '2026-09-20');
  assert.deepEqual([plan1.added, plan1.updated, plan1.unchanged, plan1.leftovers], [['one', 'two'], [], [], []]);
  for (const record of plan1.records) {
    assert.equal(record.hash, contentHash(record.song, record.files), 'records carry the hash the plan compared');
    await store.put(record);
  }
  assert.equal((await store.get('one')).root, 'repo');
  const light = await store.list();
  assert.ok(light.every((r) => r.hash && r.row && !('song' in r) && !('files' in r)), 'the plan works from light records');

  // Later: "two" edited, "one" untouched, "three" new, and the folder no longer has... nothing yet
  const second = await readSongFolders(await collection({ one: 'One', two: 'Two (edited)', three: 'Three' }));
  const plan2 = await planImport(second.songs, light, '2026-09-24');
  assert.deepEqual([plan2.added, plan2.updated, plan2.unchanged, plan2.leftovers], [['three'], ['two'], ['one'], []]);
  for (const record of plan2.records) await store.put(record);
  const two = await store.get('two');
  assert.equal(two.added, '2026-09-20', 'an update keeps the original added date');
  assert.equal(two.updated, '2026-09-24');
  assert.equal(two.song.title, 'Two (edited)');
  assert.notEqual(two.hash, plan1.records[1].hash, 'the hash follows the content');
  assert.equal((await store.get('one')).updated, undefined);

  // Later still: "one" deleted from the repo, and a duplicate id inside the import
  const third = await readSongFolders([...(await collection({ two: 'Two (edited)', three: 'Three' })), ...(await example('repo/songs/three-copy')).map((e) => ({ path: e.path, text: async () => (await e.text()).replace('"twelve-bar-blues"', '"three"') }))]);
  const plan3 = await planImport(third.songs, await store.list(), '2026-09-25');
  assert.deepEqual(plan3.unchanged, ['two', 'three']);
  assert.deepEqual(plan3.duplicates, [{ folder: 'three-copy', id: 'three' }]);
  assert.deepEqual(plan3.leftovers, ['one']);

  // A single song folder dropped on its own has its own root, so it never claims leftovers from the repo
  const single = await readSongFolders((await example('one')).map((e) => ({ path: e.path, text: async () => (await e.text()).replace('"twelve-bar-blues"', '"one"') })));
  assert.equal(single.songs[0].root, 'one');
  const plan4 = await planImport(single.songs, await store.list(), '2026-09-26');
  assert.deepEqual(plan4.leftovers, []);
  assert.deepEqual(plan4.updated, []);
  assert.deepEqual(plan4.replaced, [{ id: 'one', title: 'Twelve-Bar Blues in E', from: 'repo' }], 'the same id from another folder replaces the copy and says so');
  assert.deepEqual([plan1.replaced, plan2.replaced, plan3.replaced], [[], [], []]);

  // The same content from the same folder is unchanged only while the stored hash says so
  const again = await readSongFolders(await collection({ two: 'Two (edited)', three: 'Three' }));
  const stale = (await store.list()).map((r) => (r.id === 'three' ? { ...r, hash: undefined } : r.id === 'two' ? { ...r, hash: 'elsewhere' } : r));
  const plan5 = await planImport(again.songs, stale, '2026-09-27');
  assert.deepEqual([plan5.added, plan5.updated, plan5.unchanged, plan5.replaced], [[], ['two', 'three'], [], []], 'a missing or different hash counts as changed');
  assert.deepEqual(plan5.records.map((r) => [r.id, r.added, r.updated]), [['two', '2026-09-20'], ['three', '2026-09-24']].map(([id, added]) => [id, added, '2026-09-27']));
});

test('hidden and dependency folders are skipped when reading a file list', () => {
  const entries = entriesFromFileList([
    { webkitRelativePath: 'repo/.git/objects/ab/cd', text: async () => '' },
    { webkitRelativePath: 'repo/node_modules/x/package.json', text: async () => '' },
    { webkitRelativePath: 'repo/songs/a/song.json', text: async () => '{}' },
    { webkitRelativePath: 'repo/.DS_Store', text: async () => '' },
  ]);
  assert.deepEqual(entries.map((e) => e.path), ['repo/songs/a/song.json', 'repo/.DS_Store']);
});
