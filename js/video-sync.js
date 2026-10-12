// YouTube player wrapper: maps video time to bars with the bar clock (per-bar sync points).
// Failures carry a `code` (`yt-load`, `yt-timeout`, `yt-player` with `data`) for the page to translate.

import { BarClock } from './bar-clock.js';

export { BarClock };

let apiPromise = null;

/** An Error with a `code` the page can translate, and the player's error number when there is one. */
function playerError(code, data = null) {
  const err = new Error(code === 'yt-player' ? `YouTube player error ${data}` : code === 'yt-timeout' ? 'YouTube player timed out' : 'YouTube player failed to load');
  err.code = code;
  if (data !== null) err.data = data;
  return err;
}

function loadYouTubeAPI() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (!apiPromise) {
    let timer = 0;
    apiPromise = new Promise((resolve, reject) => {
      const previous = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof previous === 'function') previous();
        resolve(window.YT);
      };
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => reject(playerError('yt-load'));
      document.head.append(script);
      timer = setTimeout(() => reject(playerError('yt-timeout')), 15000);
    });
    apiPromise.finally(() => clearTimeout(timer)).catch(() => {}); // settled either way: no timer left behind
    apiPromise.catch(() => {
      apiPromise = null; // a failure is not remembered: the next player tries the API again
    });
  }
  return apiPromise;
}

const YT_PLAYING = 1;
const YT_ENDED = 0;

/**
 * Wraps a YouTube player. Emits 'tick' { time, bar, frac } every animation
 * frame while mounted, and 'state' { playing } on play/pause.
 */
export class VideoSync extends EventTarget {
  constructor({ mount, videoId, clock, offset = 0, title = '' }) {
    super();
    this.mount = mount;
    this.videoId = videoId;
    this.title = title; // the iframe's accessible name
    this.clock = clock;
    this.offset = offset;
    this.player = null;
    this.ready = false;
    this.playing = false;
    this.rate = 1;
    this.loop = null;
    this.lastRaw = 0;
    this.lastRawAt = 0;
    this.raf = 0;
    this.lastEmit = null;
  }

  async init() {
    const YT = await loadYouTubeAPI();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(playerError('yt-timeout')), 20000);
      this.player = new YT.Player(this.mount, {
        host: 'https://www.youtube-nocookie.com',
        videoId: this.videoId,
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1, origin: window.location.origin },
        events: {
          onReady: () => {
            clearTimeout(timer);
            this.ready = true;
            const frame = this.player.getIframe?.();
            if (frame && this.title) frame.title = this.title;
            resolve();
          },
          onError: (e) => {
            clearTimeout(timer);
            this.dispatchEvent(new CustomEvent('error', { detail: e.data }));
            reject(playerError('yt-player', e.data));
          },
          onStateChange: (e) => this.onState(e.data),
          onPlaybackRateChange: (e) => {
            this.rate = e.data;
          },
        },
      });
    });
    this.dispatchEvent(new CustomEvent('ready'));
    this.report();
  }

  onState(state) {
    const playing = state === YT_PLAYING;
    const ended = state === YT_ENDED;
    if (playing !== this.playing || ended) {
      this.playing = playing;
      this.dispatchEvent(new CustomEvent('state', { detail: { playing, ended } }));
    }
    this.report();
  }

  /** Interpolated playback time in seconds, with the user's sync offset applied. */
  get time() {
    if (!this.ready) return 0;
    const raw = this.player.getCurrentTime() || 0;
    const now = performance.now();
    if (raw !== this.lastRaw) {
      this.lastRaw = raw;
      this.lastRawAt = now;
    }
    const drift = this.playing ? Math.min(0.6, ((now - this.lastRawAt) / 1000) * this.rate) : 0;
    return raw + drift + this.offset;
  }

  get duration() {
    return this.ready ? this.player.getDuration() || 0 : 0;
  }

  /** One frame: report the position; keep going only while playing. */
  tick() {
    this.raf = 0;
    if (!this.ready) return;
    const time = this.time;
    if (this.loop && this.playing && time >= this.loop.end) this.seek(this.loop.start);
    else {
      const pos = this.clock.timeToBar(time);
      this.dispatchEvent(new CustomEvent('tick', { detail: { time, ...pos, playing: this.playing } }));
    }
    if (this.playing) this.raf = requestAnimationFrame(() => this.tick());
  }

  /** A single report when something changed while paused, or the first frame of the loop. */
  report() {
    if (!this.raf) this.tick();
  }

  play() {
    this.player?.playVideo();
  }

  pause() {
    this.player?.pauseVideo();
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(t) {
    if (!this.ready) return;
    this.player.seekTo(Math.max(0, t - this.offset), true);
    this.lastRaw = -1;
    if (!this.playing) {
      this.report();
      setTimeout(() => this.report(), 250); // the player reports the new time a moment later
    }
  }

  seekBar(bar, frac = 0) {
    this.seek(this.clock.barToTime(bar, frac));
  }

  setRate(rate) {
    this.rate = rate;
    this.player?.setPlaybackRate(rate);
  }

  /** Loop a bar range [startBar, endBar] inclusive, or null to clear. */
  setLoop(range) {
    if (!range) {
      this.loop = null;
      return;
    }
    this.loop = { start: this.clock.barToTime(range.startBar), end: this.clock.barToTime(range.endBar, 1) - 0.02 };
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.player?.destroy();
  }
}
