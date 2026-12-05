// Camera barcode scanning. Uses the browser's BarcodeDetector where it exists (Chrome/Android) and a
// vendored WebAssembly build of ZXing everywhere else (iPhone Safari has no native detector).

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
let detectorP = null;

async function makeDetector() {
  if ('BarcodeDetector' in globalThis) {
    try {
      const supported = await globalThis.BarcodeDetector.getSupportedFormats();
      const formats = FORMATS.filter((f) => supported.includes(f));
      if (formats.length >= 2) return new globalThis.BarcodeDetector({ formats });
    } catch { /* fall through to the polyfill */ }
  }
  const mod = await import('../vendor/barcode-detector.js');
  mod.prepareZXingModule({
    overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? new URL('../vendor/zxing_reader.wasm', import.meta.url).href : prefix + path) },
  });
  return new mod.BarcodeDetector({ formats: FORMATS });
}
export function getDetector() {
  if (!detectorP) detectorP = makeDetector().catch((e) => { detectorP = null; throw e; });
  return detectorP;
}

/** EAN-13 / UPC-A / EAN-8 check digit validation (UPC-E is accepted as-is). */
export function validBarcode(code) {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return /^\d{6,8}$/.test(code);
  const digits = code.split('').map(Number);
  const check = digits.pop();
  let sum = 0;
  for (let i = digits.length - 1, w = 3; i >= 0; i--, w = 4 - w) sum += digits[i] * w;
  return (10 - (sum % 10)) % 10 === check;
}

function pick(results) {
  for (const r of results || []) {
    const v = String(r.rawValue || '').replace(/\D/g, '');
    if (v && validBarcode(v)) return v;
  }
  return null;
}

/**
 * Start scanning from the rear camera into `video`. Calls onCode(code) once for each confirmed read.
 * Returns { stop(), setTorch(on), hasTorch }.
 */
export async function startScanner(video, onCode) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Camera access is not available in this browser.');
  const [detector, stream] = await Promise.all([
    getDetector(),
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }),
  ]);
  video.srcObject = stream;
  video.setAttribute('playsinline', '');
  video.muted = true;
  await video.play().catch(() => {});
  const track = stream.getVideoTracks()[0];
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  // Ask for continuous autofocus where the browser exposes it.
  if (caps.focusMode && caps.focusMode.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});

  let stopped = false, busy = false, last = null, lastAt = 0;
  const tick = async () => {
    if (stopped) return;
    if (!busy && video.readyState >= 2 && video.videoWidth) {
      busy = true;
      try {
        const code = pick(await detector.detect(video));
        if (code && !stopped) {
          const t = Date.now();
          if (code !== last || t - lastAt > 2500) { last = code; lastAt = t; onCode(code); }
        }
      } catch { /* a failed frame is fine; try the next one */ }
      busy = false;
    }
    timer = setTimeout(tick, 120);
  };
  let timer = setTimeout(tick, 200);
  return {
    hasTorch: !!caps.torch,
    setTorch: (on) => track.applyConstraints({ advanced: [{ torch: !!on }] }).catch(() => {}),
    stop: () => { stopped = true; clearTimeout(timer); stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; },
  };
}

/** Decode a barcode from a photo (fallback when live camera access is blocked). */
export async function decodeImage(fileOrBlob) {
  const detector = await getDetector();
  const bmp = await createImageBitmap(fileOrBlob);
  try { return pick(await detector.detect(bmp)); } finally { bmp.close && bmp.close(); }
}
