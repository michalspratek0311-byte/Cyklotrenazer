export const AUDIO_MODES = ['all', 'beeps', 'mute'];

let audioCtx = null;
let audioMode = 'all';

export function ensureAudio() {
  if (typeof window === 'undefined') return;
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
}

export function playBeep(freq = 660, durationMs = 120) {
  if (audioMode === 'mute') return;
  try {
    ensureAudio();
    if (!audioCtx) return;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.18, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + durationMs / 1000);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + durationMs / 1000);
  } catch (e) {}
}

export function playHydrationTone() {
  if (audioMode === 'mute') return;
  playBeep(784, 110);
  setTimeout(() => playBeep(1046, 150), 140);
}

export function getAudioMode() {
  return audioMode;
}

export function setAudioMode(mode) {
  audioMode = AUDIO_MODES.includes(mode) ? mode : 'all';
  if (audioMode !== 'all' && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch (e) {}
  }
  return audioMode;
}

export function cycleAudioMode() {
  const idx = AUDIO_MODES.indexOf(audioMode);
  return setAudioMode(AUDIO_MODES[(idx + 1) % AUDIO_MODES.length]);
}

export function setVoiceCoachEnabled(enabled) {
  if (enabled) {
    setAudioMode('all');
  } else if (audioMode === 'all') {
    setAudioMode('beeps');
  }
  return audioMode === 'all';
}

function formatCzechDurationSpeech(durationSec) {
  const s = Math.max(1, Math.round(durationSec));
  if (s < 60) {
    if (s === 1) return 'jednu sekundu';
    if (s >= 2 && s <= 4) return `${s} sekundy`;
    return `${s} sekund`;
  }
  const mins = Math.floor(s / 60);
  const remSec = s % 60;
  let minStr;
  if (mins === 1) minStr = 'jednu minutu';
  else if (mins === 2) minStr = 'dvě minuty';
  else if (mins >= 3 && mins <= 4) minStr = `${mins} minuty`;
  else minStr = `${mins} minut`;

  if (remSec === 0) return minStr;
  return `${minStr} ${remSec} sekund`;
}

/**
 * Pure formatter for upcoming interval voice prompt in Czech.
 * Uses punchy 5s prompt for short intervals (<= 45s) and full 10s prompt for longer blocks.
 * @param {{ name: string, watts: number, durationSec: number }} info
 * @returns {string}
 */
export function formatNextBlockAnnouncement({ name, watts, durationSec }) {
  const cleanName = String(name || 'Další blok').trim();
  const w = Math.round(Number(watts) || 0);
  const dur = Number(durationSec) || 0;
  if (dur > 0 && dur <= 45) {
    return `Za pět: ${w} wattů.`;
  }
  const durStr = formatCzechDurationSpeech(dur);
  return `Za deset sekund: ${cleanName}, ${w} wattů, ${durStr}.`;
}

/**
 * Speak a Czech coaching prompt via Web Speech API with safe fallback.
 * Speaks only in 'all' audio mode.
 * @param {string} text
 * @param {{ priority?: boolean }} options
 */
export function speak(text, { priority = false } = {}) {
  if (audioMode !== 'all' || !text) return;
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

  try {
    const synth = window.speechSynthesis;
    if (priority) {
      synth.cancel();
    }
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'cs-CZ';
    utter.rate = 1.05;

    const voices = synth.getVoices ? synth.getVoices() : [];
    const czVoice =
      voices.find((v) => v.lang && v.lang.toLowerCase() === 'cs-cz') ||
      voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('cs'));
    if (czVoice) {
      utter.voice = czVoice;
    }

    synth.speak(utter);
  } catch (e) {}
}
