let audio: AudioContext | undefined;
let lastCue = -Infinity;

export function unlockSound() {
  if (typeof AudioContext === 'undefined') return;
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume().catch(() => {});
  } catch { /* Some browsers block Web Audio. */ }
}

export function playChime(preview = false) {
  if (document.visibilityState !== 'visible') return false;
  if (preview) unlockSound();
  if (!audio || (!preview && audio.state !== 'running')) return false;
  if (!preview && performance.now() - lastCue < 1500) return true;
  try {
    const start = audio.currentTime;
    for (const [i, hz] of [659, 880].entries()) {
      const at = start + i * 0.13;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = hz;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.09, at + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.38);
      osc.connect(gain).connect(audio.destination);
      osc.start(at);
      osc.stop(at + 0.4);
    }
    lastCue = performance.now();
    return true;
  } catch { return false; }
}

export function vibrate() {
  try { return navigator.vibrate?.([90, 60, 90]) ?? false; }
  catch { return false; }
}

export async function taskBadge(pending: boolean) {
  try {
    if (!window.matchMedia('(display-mode: standalone)').matches || !navigator.setAppBadge || !navigator.clearAppBadge) return;
    if (pending) await navigator.setAppBadge(1);
    else await navigator.clearAppBadge();
    // Remember only that this installation successfully used Badging, never account data.
    await caches.open('worksync-installed-badge-v1');
  } catch { /* Optional on installed PWAs. */ }
}

export function inboxChanged() {
  window.dispatchEvent(new Event('worksync:inbox'));
}
