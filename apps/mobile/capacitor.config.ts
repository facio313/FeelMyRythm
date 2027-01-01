import type { CapacitorConfig } from '@capacitor/cli';
import { resolveMobileTarget } from './src/buildTarget';

const target = resolveMobileTarget(process.env);

const config: CapacitorConfig = {
  appId: target.id,
  appName: target.name,
  webDir: 'web',
  // Native authentication results must not be written to bridge debug logs.
  loggingBehavior: 'none',
  backgroundColor: '#0C0D10',
  ios: {
    contentInset: 'automatic',
    backgroundColor: '#0C0D10',
    preferredContentMode: 'mobile',
    scheme: 'App',
  },
  android: {
    minWebViewVersion: 100,
    backgroundColor: '#0C0D10',
    allowMixedContent: false,
    captureInput: true,
  },
  server: {
    errorPath: 'webview-update.html',
    hostname: target.webview,
    androidScheme: 'https',
    cleartext: false,
  },
};

export default config;
