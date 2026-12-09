/**
 * Keyboard & Bluetooth remote controller mapping.
 * `mapKeyToAction` is strictly DOM-free for Node.js unit testing.
 */

/**
 * Pure mapper from key/code/shift/controlMode to an engine/UI action identifier.
 * @param {string} key
 * @param {string} code
 * @param {boolean} shiftKey
 * @param {'ERG'|'SLOPE'} controlMode
 * @returns {string|null}
 */
export function mapKeyToAction(key, code = '', shiftKey = false, controlMode = 'ERG') {
  if (code === 'Space' || key === ' ' || key === 'MediaPlayPause' || code === 'MediaPlayPause') {
    return 'TOGGLE_PLAY_PAUSE';
  }
  if (key === 'ArrowUp' || key === '+') {
    if (controlMode === 'SLOPE') return 'SLOPE_UP';
    return shiftKey ? 'BIAS_UP_5' : 'BIAS_UP_1';
  }
  if (key === 'ArrowDown' || key === '-') {
    if (controlMode === 'SLOPE') return 'SLOPE_DOWN';
    return shiftKey ? 'BIAS_DOWN_5' : 'BIAS_DOWN_1';
  }
  if (
    key === 'ArrowRight' ||
    key === 'MediaTrackNext' ||
    code === 'MediaTrackNext' ||
    key === 'PageDown'
  ) {
    return 'SKIP_NEXT';
  }
  if (key === 'm' || key === 'M') {
    return 'TOGGLE_MODE';
  }
  if (key === 'v' || key === 'V') {
    return 'CYCLE_VIEW';
  }
  if (key === 'e' || key === 'E') {
    return 'EXTEND_BLOCK';
  }
  if (key === 'h' || key === 'H' || key === '?') {
    return 'TOGGLE_SHORTCUTS_HELP';
  }
  return null;
}

export function isEditableTarget(target) {
  if (!target) return false;
  const tag = (target.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target.isContentEditable);
}

/**
 * Attach global keyboard & BT remote listener to `window`.
 * Ignores events when focus is inside form inputs or when blocked by an open modal.
 */
export function attachKeyboardControls({ getControlMode, isBlocked, onAction }) {
  function handleKeyDown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e.target)) return;
    if (isBlocked?.()) return;

    const action = mapKeyToAction(e.key, e.code, e.shiftKey, getControlMode?.() || 'ERG');
    if (!action) return;

    e.preventDefault();
    onAction?.(action);
  }

  window.addEventListener('keydown', handleKeyDown);
  return () => window.removeEventListener('keydown', handleKeyDown);
}
