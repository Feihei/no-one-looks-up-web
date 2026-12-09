/**
 * Dedicated input action constants (port of the Rust `src/core/input.rs`).
 *
 * Never scatter magic key codes through gameplay code; gameplay code
 * references these constants only.
 */

/** Movement */
export const MOVE_FORWARD = 'KeyW';
export const MOVE_BACKWARD = 'KeyS';
export const TURN_LEFT = 'KeyA';
export const TURN_RIGHT = 'KeyD';

/** Walk speed (in-game adjustable, 2.0-5.0 m/s; no sprint, no jump). */
export const SPEED_UP = 'KeyE';
export const SPEED_DOWN = 'KeyQ';

/** Pause / release the mouse cursor. */
export const PAUSE = 'Escape';

/** Minimap HUD toggle (only while walking). */
export const MINIMAP_TOGGLE = 'KeyM';

/** Main menu: cycles the season for the run about to start. */
export const SEASON_CYCLE = 'Tab';

/** Development shortcuts: pick a season directly. */
export const DEV_SEASON_SPRING = 'Digit1';
export const DEV_SEASON_SUMMER = 'Digit2';
export const DEV_SEASON_AUTUMN = 'Digit3';
export const DEV_SEASON_WINTER = 'Digit4';
