import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dictionaries, t, setLanguage, sectionName, roleName, tuningName, keyName, errorText, themeLabel } from '../js/i18n.js';

const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('the Chinese dictionary covers every English key with the same placeholders', () => {
  const en = Object.keys(dictionaries.en).sort();
  const zh = Object.keys(dictionaries.zh).sort();
  assert.deepEqual(zh, en);
  for (const key of en) assert.deepEqual(placeholders(dictionaries.zh[key]), placeholders(dictionaries.en[key]), key);
  for (const key of en) assert.ok(dictionaries.zh[key].trim().length > 0, `${key} is empty`);
});

test('t interpolates parameters and falls back to English or the key', () => {
  setLanguage('zh');
  assert.equal(t('home.tracks', { n: 3 }), '3 条音轨');
  assert.equal(t('capo.fret', { n: 2 }), '第 2 品');
  assert.equal(t('not.a.key'), 'not.a.key');
  setLanguage('en');
  assert.equal(t('home.tracks', { n: 3 }), '3 tracks');
  assert.equal(t('section.title', { name: 'Verse 1', from: 5, to: 12 }), 'Verse 1: bars 5–12');
});

test('errors are described by their code in the current language, else by their message', () => {
  const coded = (code, extra = {}) => Object.assign(new Error('raw'), { code, ...extra });
  setLanguage('en');
  assert.equal(errorText(coded('http', { status: 404, url: 'data/x.json' })), 'the server answered 404 for data/x.json');
  assert.equal(errorText(coded('network', { url: 'data/x.json' })), 'the file could not be fetched (data/x.json)');
  assert.equal(errorText(coded('yt-player', { data: 150 })), 'YouTube player error 150');
  assert.equal(errorText(coded('audio-unsupported')), 'this browser has no Web Audio, so nothing can be played');
  assert.equal(errorText(new Error('as thrown')), 'as thrown');
  assert.equal(errorText(null), '');
  assert.equal(themeLabel('light'), 'Switch to the light theme');
  setLanguage('zh');
  assert.equal(errorText(coded('yt-timeout')), 'YouTube 播放器加载超时');
  assert.equal(themeLabel('dark'), '切换到深色主题');
  setLanguage('en');
});

test('song data words are translated in Chinese and untouched in English', () => {
  setLanguage('zh');
  assert.equal(sectionName('Verse 1'), '主歌 1');
  assert.equal(sectionName('Intro'), '前奏');
  assert.equal(sectionName('Pre-Verse'), '主歌前段');
  assert.equal(sectionName('Something odd'), 'Something odd');
  assert.equal(roleName('Lead guitar · Fender Telecaster'), '主音吉他 · Fender Telecaster');
  assert.equal(roleName('Bass'), '贝斯');
  assert.equal(roleName('Guitar 2 · Martin D-35'), '吉他 2 · Martin D-35');
  assert.equal(tuningName('Standard (E A D G B E)'), '标准调弦 (E A D G B E)');
  assert.equal(tuningName('Drop D (D A D G B E)'), '降 D 调弦 (D A D G B E)');
  assert.equal(tuningName('D A D F♯ B E'), 'D A D F♯ B E');
  assert.equal(keyName('C minor'), 'C 小调');
  assert.equal(keyName('A major'), 'A 大调');
  assert.equal(keyName('A♭ minor (G minor shapes, capo 1)'), 'A♭ 小调（G 小调指型，变调夹 1 品）');
  setLanguage('en');
  assert.equal(sectionName('Verse 1'), 'Verse 1');
  assert.equal(roleName('Lead guitar · Fender Telecaster'), 'Lead guitar · Fender Telecaster');
  assert.equal(keyName('C minor'), 'C minor');
});
