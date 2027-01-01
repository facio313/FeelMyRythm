import { fileURLToPath } from 'node:url';

export default {
  publicDir: false,
  logLevel: 'error',
  build: {
    target: 'safari17',
    minify: 'oxc',
    lib: {
      entry: fileURLToPath(new URL('./bridge.ts', import.meta.url)),
      name: 'ScoreClock',
      fileName: () => 'ScoreClock.js',
      formats: ['iife'],
    },
  },
};
