// Detect device class once. Imported by any client module that needs it.
const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const touch = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0);

export const DEVICE = Object.freeze({
  isMobile: !!(coarse && touch),
  isTouch: !!touch,
  isIOS: /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  hasPointerLock: 'pointerLockElement' in document,
  hasFullscreen: !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen),
  hasVibrate: typeof navigator.vibrate === 'function',
  cores: navigator.hardwareConcurrency || 4,
  memory: navigator.deviceMemory || 4,
});

export function haptic(pattern) {
  if (!DEVICE.hasVibrate) return;
  try { navigator.vibrate(pattern); } catch (e) { /* vibration blocked */ }
}
