// This classic script runs before the entry module, including on the oldest bundled WebKit.
// Keep it independent of React, storage and Capacitor so the update screen works offline.
export const webviewBootstrap = String.raw`(function () {
  'use strict';
  function provide(target, key, method) {
    if (typeof target[key] !== 'function') {
      Object.defineProperty(target, key, { value: method, configurable: true, writable: true });
    }
  }
  function at(index) {
    var offset = Math.trunc(Number(index)) || 0;
    if (offset < 0) offset += this.length;
    return offset < 0 || offset >= this.length ? undefined : this[offset];
  }
  function findLastIndex(test, receiver) {
    if (typeof test !== 'function') throw new TypeError('Expected a predicate');
    for (var i = this.length - 1; i >= 0; i--) {
      if (test.call(receiver, this[i], i, this)) return i;
    }
    return -1;
  }
  try {
    if (!window.crypto || !window.crypto.getRandomValues || !window.AbortController ||
        !window.TextEncoder || !window.ResizeObserver || !window.requestAnimationFrame ||
        !window.Blob || !Blob.prototype.arrayBuffer) throw new Error('Unsupported web view');
    provide(Array.prototype, 'at', at);
    provide(String.prototype, 'at', at);
    provide(Array.prototype, 'findLastIndex', findLastIndex);
    provide(Array.prototype, 'findLast', function (test, receiver) {
      var index = findLastIndex.call(this, test, receiver);
      return index < 0 ? undefined : this[index];
    });
    provide(Object, 'hasOwn', function (target, key) {
      return Object.prototype.hasOwnProperty.call(target, key);
    });
    provide(window.crypto, 'randomUUID', function () {
      var bytes = new Uint8Array(16);
      window.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      var hex = '';
      for (var i = 0; i < bytes.length; i++) {
        if (i === 4 || i === 6 || i === 8 || i === 10) hex += '-';
        hex += bytes[i].toString(16).padStart(2, '0');
      }
      return hex;
    });
  } catch (error) {
    window.location.replace('./webview-update.html');
  }
})();`;

export const webviewUpdate = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>FeelMyRythm 업데이트 안내</title>
<style>body{background:#0c0d10;color:#fafafa;font:18px/1.6 system-ui;padding:12vh 8vw}main{max-width:32rem;margin:auto}h1{font-size:1.45em}a{display:inline-block;padding:14px 24px;background:#fafafa;color:#111;border-radius:12px}</style>
</head><body><main>
<h1>앱 화면을 열 수 없습니다</h1>
<p>Android에서는 Android 시스템 WebView와 Chrome을, iPhone과 iPad에서는 운영체제를 업데이트해 주세요. 앱도 최신 버전인지 확인해 주세요.</p>
<a href="./index.html">다시 열기</a>
</main></body></html>`;
