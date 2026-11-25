import type { CapacitorConfig } from '@capacitor/cli';

/**
 * The Capacitor configuration for the Android shell.
 *
 * The shell wraps the same `dist/` the browser build ships, so the web and
 * the APK run the identical code. The game is a walk that looks up, so the
 * screen is locked to portrait: the sky fills the tall frame and the thumb
 * stick lands under the right thumb.
 */
const config: CapacitorConfig = {
  appId: 'com.noone.looksup',
  appName: 'No One Looks Up',
  webDir: 'dist',
  android: {
    backgroundColor: '#05060c',
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
