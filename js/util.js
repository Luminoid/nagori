// Small DOM, formatting, audio and storage helpers shared by every page.

import { SHARP_NAMES, FLAT_NAMES, pitchClass } from './theory.js';

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style' && typeof value === 'object') {
      for (const [prop, v] of Object.entries(value)) {
        if (prop.startsWith('--')) el.style.setProperty(prop, v);
        else el.style[prop] = v;
      }
    }
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'html') el.innerHTML = value;
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Display form of a chord name: Bb6 -> B♭6, C#m -> C♯m. Slash chords handled on both sides. */
export function formatChord(name) {
  if (!name) return '';
  return String(name)
    .split('/')
    .map((part) => part.replace(/^([A-G])b/, '$1♭').replace(/^([A-G])#/, '$1♯'))
    .join('/');
}

/** Canonical ASCII key for chord lookups: B♭6 -> Bb6, C♯m -> C#m. */
export function chordKey(name) {
  if (!name) return '';
  return String(name).replace(/♭/g, 'b').replace(/♯/g, '#').trim();
}

export function durationValue(beat) {
  return beat.d[0] / beat.d[1];
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** The scroll behavior for the page's own scrolling: 'smooth', or 'auto' when the visitor asked for reduced motion (CSS scroll-behavior does not override an explicit option). */
export function scrollBehavior() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

/** An AudioContext for playback, tuned for low latency; throws an Error with code `audio-unsupported` where the browser has none. */
export function createAudioContext(options = { latencyHint: 'interactive' }) {
  const Context = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
  if (!Context) {
    const err = new Error('Web Audio is not available in this browser');
    err.code = 'audio-unsupported';
    throw err;
  }
  return new Context(options);
}

/** Fetch and parse a JSON file; a failure is an Error with `code` 'http' (and `status`) or 'network', plus `url`, for i18n's errorText. */
export async function loadJSON(url) {
  let response;
  try {
    response = await fetch(url, { cache: 'no-cache' });
  } catch (cause) {
    const err = new Error(`${url} could not be fetched`);
    err.code = 'network';
    err.url = url;
    err.cause = cause;
    throw err;
  }
  if (!response.ok) {
    const err = new Error(`${response.status} ${response.statusText} for ${url}`);
    err.code = 'http';
    err.status = response.status;
    err.url = url;
    throw err;
  }
  return response.json();
}

export const storage = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* private mode or blocked storage: ignore */
    }
  },
};

export function debounce(fn, ms) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Compress a sorted list of 1-based bar numbers into "1–3, 12, 23–24". */
export function formatBarList(bars, max = 6, { separator = ', ', more = '…' } = {}) {
  const sorted = [...new Set(bars)].sort((a, b) => a - b);
  const ranges = [];
  for (const bar of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && bar === last[1] + 1) last[1] = bar;
    else ranges.push([bar, bar]);
  }
  const text = ranges.slice(0, max).map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`));
  if (ranges.length > max) text.push(more);
  return text.join(separator);
}

const THEME_COLORS = { dark: '#0e1013', light: '#f5f5f2' }; // --bg of each theme, for the browser chrome

/** The toggle's label names the theme it switches to, and the theme-color metas follow the page's theme rather than the system's. `label(next)` is the translated text. */
export function setupThemeToggle(label = null) {
  const button = document.getElementById('theme-toggle');
  if (!button) return;
  const root = document.documentElement;
  const current = () => (root.dataset.theme === 'light' || (!root.dataset.theme && matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark');
  const reflect = () => {
    const theme = current();
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute('content', THEME_COLORS[theme]);
    if (label) {
      const text = label(theme === 'light' ? 'dark' : 'light');
      button.setAttribute('aria-label', text);
      button.title = text;
    }
  };
  reflect();
  if (typeof matchMedia === 'function') matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', reflect); // theme.js follows the system; the metas follow it
  button.addEventListener('click', () => {
    const next = current() === 'light' ? 'dark' : 'light';
    root.dataset.theme = next;
    storage.set('nagori:theme', next);
    reflect();
  });
}

/** Print on the light tokens whatever the visitor's theme, and restore it afterwards. */
export function setupPrintTheme() {
  if (typeof window === 'undefined') return;
  const root = document.documentElement;
  let previous = null;
  window.addEventListener('beforeprint', () => {
    previous = root.dataset.theme ?? null;
    root.dataset.theme = 'light';
  });
  window.addEventListener('afterprint', () => {
    if (previous === null) delete root.dataset.theme;
    else root.dataset.theme = previous;
  });
}

/**
 * Tab string labels from MIDI tuning, highest string first; a repeated top-string
 * name is lowercased (e B G D A E). Flats when the tuning has E♭, A♭ or B♭
 * strings (a half-step-down guitar), sharps otherwise (D A D F♯ B E).
 */
export function stringNames(tuning) {
  const classes = tuning.map(pitchClass);
  const flats = classes.some((pc) => pc === 3 || pc === 8 || pc === 10);
  const names = classes.map((pc) => (flats ? FLAT_NAMES : SHARP_NAMES)[pc]);
  if (names.length > 1 && names[0] === names[names.length - 1]) names[0] = names[0].toLowerCase();
  return names;
}

/** Whether keystrokes belong to the focused control rather than to the page's shortcuts. */
export function isEditing(el) {
  return !!el && (el.isContentEditable || /^(input|select|textarea)$/i.test(el.tagName || ''));
}

/** Text for matching: lower case, accents stripped ("Tárrega" -> "tarrega"), so a plain keyboard finds it. */
export function foldText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}
