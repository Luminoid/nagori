import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutTrack, renderSystem, beatIndexAt, beatFractions, beatWidth } from '../js/tab-renderer.js';

function measure(beats, extra = {}) {
  return { beats, ...extra };
}
const q = (notes, extra = {}) => ({ d: [1, 4], t: 4, notes, ...extra });
const e = (notes, extra = {}) => ({ d: [1, 8], t: 8, notes, ...extra });

test('beatWidth grows with duration but not linearly', () => {
  const eighth = beatWidth(e([]));
  const quarter = beatWidth(q([]));
  const whole = beatWidth({ d: [1, 1], t: 1, notes: [] });
  assert.ok(quarter > eighth);
  assert.ok(whole > quarter);
  assert.ok(whole < eighth * 8);
});

test('beatFractions and beatIndexAt follow cumulative durations', () => {
  const m = measure([q([]), e([]), e([]), q([]), q([])]);
  assert.deepEqual(beatFractions(m), [0, 0.25, 0.375, 0.5, 0.75]);
  assert.equal(beatIndexAt(m, 0), 0);
  assert.equal(beatIndexAt(m, 0.3), 1);
  assert.equal(beatIndexAt(m, 0.99), 4);
  assert.equal(beatIndexAt(m, 1), 4);
});

test('layoutTrack packs measures into systems that fill the width', () => {
  const bars = Array.from({ length: 12 }, (_, i) => measure([q([{ s: 5, f: i }]), q([]), q([]), q([])], i === 0 ? { marker: 'Intro' } : {}));
  const systems = layoutTrack({ strings: 6, measures: bars }, 800);
  assert.ok(systems.length >= 2);
  const total = systems.reduce((n, s) => n + s.measures.length, 0);
  assert.equal(total, 12);
  for (const system of systems.slice(0, -1)) {
    const last = system.measures[system.measures.length - 1];
    assert.ok(Math.abs(last.x + last.width - 800) < 0.5, 'full systems end at the right edge');
  }
  assert.equal(systems[0].firstBar, 0);
});

test('renderSystem emits fret numbers, finger digits, chord names, markers and a cursor', () => {
  const track = {
    strings: 6,
    measures: [
      measure([e([{ s: 5, f: 8 }], { chord: 'Cm', ring: true, bs: true }), e([{ s: 2, f: 8 }], { ring: true, be: true }), q([{ s: 1, f: 8, tie: true }]), q([], { rest: true })], { marker: 'Verse 1' }),
      measure([q([{ s: 0, f: 3, dead: true }]), q([{ s: 0, f: 5, slide: 'up' }]), q([{ s: 0, f: 7, hp: true }]), q([{ s: 0, f: 9, bend: 0.5 }])]),
    ],
  };
  const [system] = layoutTrack(track, 600);
  const svg = renderSystem(system, track, { fingerFor: () => 1, lastBar: 1 });
  assert.match(svg, /<svg class="tab-svg"/);
  assert.match(svg, /class="marker"[^>]*>Verse 1</);
  assert.match(svg, /class="chord-name"[^>]*>Cm</);
  assert.match(svg, /class="fret"[^>]*>8</);
  assert.match(svg, /class="fret tied"[^>]*>\(8\)</);
  assert.match(svg, /class="fret dead"[^>]*>x</);
  assert.match(svg, /class="finger"/);
  assert.match(svg, /class="beam"/);
  assert.match(svg, /class="tie"/);
  assert.match(svg, /class="slur"/);
  assert.match(svg, /class="bend"/);
  assert.match(svg, /class="ring-label"[^>]*>let ring</);
  assert.match(svg, /data-cursor/);
  assert.equal((svg.match(/class="measure-hit"/g) || []).length, 2);
  assert.match(svg, /class="barline final"/);
});

test('a system is a labelled group whose drawing is hidden from assistive tech, with translated labels and escaped data', () => {
  const track = {
    strings: 6,
    measures: [
      measure([e([{ s: 5, f: '<b>' }], { ring: true, bs: true, ts: true }), e([{ s: 2, f: 8, bend: '"x' }], { ring: true, be: true, te: true, tuplet: '<i>' })], { sig: ['<', 4] }),
    ],
  };
  const [system] = layoutTrack(track, 600);
  const svg = renderSystem(system, track, { lastBar: 0, ringLabel: '延音', barLabel: (n) => `第 ${n} 小节`, label: '六线谱，第 1–1 小节' });
  assert.match(svg, /<svg class="tab-svg"[^>]*role="group" aria-label="六线谱，第 1–1 小节"/);
  assert.match(svg, /^<svg[^>]*><g aria-hidden="true">/);
  assert.match(svg, /<\/g><rect class="measure-hit"[^>]*aria-label="第 1 小节"/, 'the hit rects follow the hidden drawing');
  assert.match(svg, /class="ring-label"[^>]*>延音</);
  assert.match(svg, /class="fret"[^>]*>&lt;b&gt;</);
  assert.match(svg, /class="time-sig"[^>]*>&lt;</);
  assert.match(svg, /class="tuplet"[^>]*>&lt;i&gt;</);
  assert.match(svg, /class="tech"[^>]*>&quot;x</);
  assert.ok(!/<b>|<i>/.test(svg), 'nothing from the data reaches the markup unescaped');
  const plain = renderSystem(system, track, { lastBar: 0 });
  assert.match(plain, /aria-label="Bars 1–1"/);
  assert.match(plain, /aria-label="Bar 1"/);
});

test('lyrics add a row under the staff, widen a bar whose syllables would collide, and carry a word with a hyphen', () => {
  const bars = [measure([q([{ s: 5, f: 0 }]), q([{ s: 5, f: 2 }]), q([{ s: 5, f: 3 }]), q([{ s: 5, f: 5 }])]), measure([q([]), q([]), q([]), q([])])];
  const track = { strings: 6, measures: bars };
  const plain = layoutTrack(track, 800);
  const lyrics = [
    { bar: 0, pos: 0, text: 'Wake' },
    { bar: 0, pos: 0.5, text: 'from' },
    { bar: 0, pos: 0.625, text: 'your' }, // sung between two of the guitar's beats
    { bar: 0, pos: 0.75, text: 'sleep.' },
    { bar: 1, pos: 0, text: 'dry', join: true },
    { bar: 1, pos: 0.5, text: 'ing' },
  ];
  const [system] = layoutTrack(track, 800, { lyrics });
  assert.equal(system.height, plain[0].height + 16);
  assert.equal(system.measures[0].lyrics.length, 4);
  assert.equal(plain[0].measures[0].width, plain[0].measures[1].width);
  assert.ok(system.measures[0].width > system.measures[1].width, 'the bar with four syllables takes more room');
  const svg = renderSystem(system, track, { lastBar: 1 });
  assert.equal((svg.match(/class="lyric"/g) || []).length, 6);
  assert.match(svg, /class="lyric hyphen"[^>]*>-</);
  assert.match(svg, /data-lyric="3"[^>]*>sleep\.</);
  const xs = [...svg.matchAll(/class="lyric" x="([\d.]+)"/g)].map((m) => Number(m[1]));
  for (let i = 1; i < 4; i++) assert.ok(xs[i] - xs[i - 1] >= 24, `syllable ${i} clears the one before it (${xs[i] - xs[i - 1]}px)`);
  assert.ok(xs[1] < xs[2] && xs[2] < xs[3], 'syllables keep their order');
});

test('layoutTrack without lyrics leaves the systems as they were', () => {
  const track = { strings: 6, measures: [measure([q([{ s: 5, f: 0 }]), q([]), q([]), q([])])] };
  const [system] = layoutTrack(track, 600, { lyrics: [] });
  assert.equal(system.measures[0].lyrics, null);
  assert.doesNotMatch(renderSystem(system, track, {}), /class="lyric"/);
});
