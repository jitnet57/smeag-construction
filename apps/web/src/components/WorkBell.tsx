import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';

// Daily work bell: at each time below the open app plays a chime and
// Samantha (the English voice on iPhone / Mac) reads the announcement.
// Times are the device's local clock (the phones on site run Philippine time).
export const BELLS: { time: string; text: string }[] = [
  { time: '07:00', text: "Good morning, everyone. It's 7 a.m. Let's start work." },
  { time: '12:00', text: "It's 12 noon. It's lunch time." },
  { time: '13:00', text: "It's 1 p.m. Lunch time is over. Please return to work." },
  { time: '16:00', text: "It's 4 p.m. Work is finished for today. Thank you for your hard work, everyone." },
];

const ON_KEY = 'workBell.on'; // '0' = muted on this device
const LAST_KEY = 'workBell.last'; // "<YYYY-MM-DD> <HH:MM>" of the last bell rung
// If the phone slept through a bell, ring it when the app comes back within this window.
const CATCH_UP_MIN = 10;
// Keep the screen awake (so the page keeps running) from this long before the
// first bell until this long after the last one, while the app is on screen.
const AWAKE_MARGIN_MIN = 15;

const isOn = () => {
  try {
    return localStorage.getItem(ON_KEY) !== '0';
  } catch {
    return true;
  }
};

const pad = (n: number) => String(n).padStart(2, '0');
const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

// iPhone: "playback" makes web sound play even with the silent switch on (Safari 16.4+).
function setPlaybackSession() {
  try {
    const s = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    if (s && s.type !== 'playback') s.type = 'playback';
  } catch {
    /* not supported */
  }
}

// Samantha first; other devices fall back to a female / US English voice.
function pickVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  const en = voices.filter((v) => /^en[-_]/i.test(v.lang));
  return (
    en.find((v) => /samantha/i.test(v.name)) ??
    en.find((v) => /female/i.test(v.name)) ??
    en.find((v) => v.name === 'Google US English') ??
    en.find((v) => /en[-_]US/i.test(v.lang)) ??
    en[0] ??
    null
  );
}

function say(text: string) {
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    synth.resume(); // Chrome on Android can get stuck "paused"
    const u = new SpeechSynthesisUtterance(text);
    const voice = pickVoice();
    if (voice) u.voice = voice;
    u.lang = voice?.lang ?? 'en-US';
    u.rate = 0.95;
    u.volume = 1;
    synth.speak(u);
  } catch {
    /* no speech on this device */
  }
}

// "Ding-dong-ding" chime as a WAV file, played through an <audio> element:
// unlike Web Audio, that is not silenced by the iPhone's ring/silent switch.
const NOTES = [784, 659, 523, 784];
const NOTE_SEC = 0.5;
const CHIME_MS = 2400;
function chimeWavUrl(): string {
  const rate = 22050;
  const total = Math.ceil(rate * (NOTE_SEC * (NOTES.length - 1) + 0.95));
  const pcm = new Float32Array(total);
  NOTES.forEach((freq, i) => {
    const s0 = Math.floor(i * NOTE_SEC * rate);
    const len = Math.floor(0.95 * rate);
    for (let k = 0; k < len && s0 + k < total; k++) {
      const t = k / rate;
      const env = t < 0.02 ? t / 0.02 : Math.exp(-(t - 0.02) * 6);
      pcm[s0 + k] += Math.sin(2 * Math.PI * freq * t) * env * 0.5;
    }
  });
  const buf = new ArrayBuffer(44 + total * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + total * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, total * 2, true);
  for (let i = 0; i < total; i++) {
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
  }
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

let chime: HTMLAudioElement | null = null;
function getChime(): HTMLAudioElement | null {
  try {
    if (!chime) {
      chime = new Audio(chimeWavUrl());
      chime.preload = 'auto';
    }
    return chime;
  } catch {
    return null;
  }
}

// Web Audio fallback when the <audio> element is refused.
let audioCtx: AudioContext | null = null;
function webAudioChime(): boolean {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return false;
    audioCtx ??= new Ctx();
    const ctx = audioCtx;
    if (ctx.state !== 'running') void ctx.resume().catch(() => undefined);
    const start = ctx.currentTime + 0.05;
    NOTES.forEach((freq, i) => {
      const t0 = start + i * NOTE_SEC;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.4, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.9);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.95);
    });
    return true;
  } catch {
    return false;
  }
}

// Phones only allow sound after a tap. Every tap re-arms the chime, Web Audio
// and speech, so they still work after the phone was locked for a while.
let unlocked = false;
function unlock() {
  setPlaybackSession();
  const a = getChime();
  if (a && a.paused && !unlocked) {
    a.muted = true;
    a.play()
      .then(() => {
        a.pause();
        a.currentTime = 0;
        a.muted = false;
        unlocked = true;
      })
      .catch(() => {
        a.muted = false;
      });
  }
  try {
    if (audioCtx && audioCtx.state !== 'running') void audioCtx.resume().catch(() => undefined);
  } catch {
    /* ignore */
  }
  try {
    const synth = window.speechSynthesis;
    if (synth && !synth.speaking) synth.speak(new SpeechSynthesisUtterance(''));
  } catch {
    /* no speech */
  }
}

function ring(text: string) {
  setPlaybackSession();
  const a = getChime();
  const fallback = () => {
    webAudioChime();
    window.setTimeout(() => say(text), CHIME_MS);
  };
  if (!a) return fallback();
  a.muted = false;
  a.volume = 1;
  a.currentTime = 0;
  a.play()
    .then(() => window.setTimeout(() => say(text), CHIME_MS))
    .catch(fallback);
}

// ---- Scheduler: started once for the whole app, also on the login screen ----

function check() {
  if (!isOn()) return;
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  // The latest bell that is due now or was missed in the last few minutes.
  const bell = [...BELLS]
    .reverse()
    .find((b) => nowMin >= toMin(b.time) && nowMin - toMin(b.time) <= CATCH_UP_MIN);
  if (!bell) return;
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${bell.time}`;
  try {
    if (localStorage.getItem(LAST_KEY) === stamp) return; // already rung (other tab / reload)
    localStorage.setItem(LAST_KEY, stamp);
  } catch {
    /* private mode — may ring once per tab */
  }
  ring(bell.text);
}

// Screen Wake Lock: a locked phone stops the page, so the bell could not ring.
// Only during work hours, only while the bell is on and the app is on screen.
type WakeLock = { release: () => Promise<void>; released: boolean };
let wake: WakeLock | null = null;
async function updateWakeLock() {
  try {
    const wl = (navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<WakeLock> } }).wakeLock;
    if (!wl) return;
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const inHours =
      nowMin >= toMin(BELLS[0].time) - AWAKE_MARGIN_MIN &&
      nowMin <= toMin(BELLS[BELLS.length - 1].time) + AWAKE_MARGIN_MIN;
    const want = isOn() && inHours && document.visibilityState === 'visible';
    if (want && (!wake || wake.released)) wake = await wl.request('screen');
    else if (!want && wake && !wake.released) {
      await wake.release();
      wake = null;
    }
  } catch {
    /* refused (e.g. low battery mode) */
  }
}

let started = false;
export function startWorkBell() {
  if (started || typeof window === 'undefined') return;
  started = true;
  setPlaybackSession();
  // Voices load late on some phones; ask early so Samantha is ready.
  try {
    window.speechSynthesis?.getVoices();
  } catch {
    /* ignore */
  }
  document.addEventListener('pointerdown', unlock, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => {
    void updateWakeLock();
    if (document.visibilityState === 'visible') check();
  });
  window.addEventListener('focus', check);
  window.addEventListener('pageshow', check);
  check();
  void updateWakeLock();
  window.setInterval(() => {
    check();
    void updateWakeLock();
  }, 10_000);
}

/** Top-bar bell button: mute / unmute the work bell on this device. */
export default function WorkBell() {
  const { t } = useI18n();
  const [on, setOn] = useState(isOn);

  useEffect(() => {
    startWorkBell();
  }, []);

  const toggle = () => {
    unlock();
    const next = !on;
    setOn(next);
    try {
      localStorage.setItem(ON_KEY, next ? '1' : '0');
    } catch {
      /* not remembered */
    }
    void updateWakeLock();
    if (next) say('Work bell is on.');
  };

  return (
    <button
      type="button"
      onClick={toggle}
      className="text-base leading-none flex-shrink-0"
      title={`${on ? t('bell.on') : t('bell.off')} · ${BELLS.map((b) => b.time).join(' · ')}`}
      aria-label={on ? t('bell.on') : t('bell.off')}
    >
      {on ? '🔔' : '🔕'}
    </button>
  );
}
