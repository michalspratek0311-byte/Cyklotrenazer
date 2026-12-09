let audioCtx = null;
let muted = false;
let voiceCoachEnabled = true;

export function ensureAudio() {
  if (typeof window === 'undefined') return;
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
}

export function playBeep(freq = 660, durationMs = 120) {
  if (muted) return;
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
  if (muted) return;
  playBeep(784, 110);
  setTimeout(() => playBeep(1046, 150), 140);
}

export function isMuted() {
  return muted;
}

export function toggleMute() {
  muted = !muted;
  if (muted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch (e) {}
  }
  return muted;
}

export function isVoiceCoachEnabled() {
  return voiceCoachEnabled;
}

export function setVoiceCoachEnabled(enabled) {
  voiceCoachEnabled = Boolean(enabled);
  if (!voiceCoachEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch (e) {}
  }
  return voiceCoachEnabled;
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
 * Pure formatter for the 10-second upcoming interval voice prompt in Czech.
 * @param {{ name: string, watts: number, durationSec: number }} info
 * @returns {string}
 */
export function formatNextBlockAnnouncement({ name, watts, durationSec }) {
  const cleanName = String(name || 'Další blok').trim();
  const w = Math.round(Number(watts) || 0);
  const durStr = formatCzechDurationSpeech(durationSec);
  return `Za deset sekund: ${cleanName}, ${w} wattů, ${durStr}.`;
}

/**
 * Speak a Czech coaching prompt via Web Speech API with safe fallback.
 * Respects both global mute and `voiceCoachEnabled`.
 * @param {string} text
 * @param {{ priority?: boolean }} options
 */
export function speak(text, { priority = false } = {}) {
  if (muted || !voiceCoachEnabled || !text) return;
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
