/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 *
 * FR-03 barcode quick entry. A USB/Bluetooth scanner types digits and presses
 * Enter (a keyboard); the field #pantry-barcode-scan is a plain type="text"
 * input so the scanner's keystrokes land in it. What a code means is the
 * household's own data only: the barcodes typed or scanned into their own
 * products (pantry_products.barcode). No product database is asked - see
 * docs/DECISIONS.md §7 and the note on barcode in migration 0296.
 *
 * The camera path is native too: BarcodeDetector + getUserMedia, no library.
 * Where either is missing (plain-HTTP LAN is not a secure context, Firefox /
 * Safari without BarcodeDetector) the button says so and the field stays the
 * way - manual entry or a scanner.
 */

import { isImeComposing } from '/utils/ux.js';
import { t } from '/i18n.js';
import { showToast } from '/utils/toast-show.js';
import type { PantryItem, PantryProduct } from './types.ts';

/** One code resolved against what the household already stored. */
type BarcodeScanResult =
  | { kind: 'empty' }
  | { kind: 'miss'; code: string }
  | { kind: 'hit'; code: string; product: PantryProduct; items: PantryItem[] };

/** A barcode is text without surrounding whitespace; anything else is no code. */
function normalizeBarcode(raw: unknown): string {
  return raw == null ? '' : String(raw).trim();
}

/**
 * What a scanned or typed code names in this household: the product carrying
 * it (pantry_products.barcode, one code per product) and the batches pointing
 * at that product. No match is no match - there is no catalogue to ask.
 */
export function resolveBarcodeScan(products: PantryProduct[], items: PantryItem[], raw: unknown): BarcodeScanResult {
  const code = normalizeBarcode(raw);
  if (!code) return { kind: 'empty' };
  const product = products.find((p) => normalizeBarcode(p.barcode) === code);
  if (!product) return { kind: 'miss', code };
  return { kind: 'hit', code, product, items: items.filter((i) => i.product_id === product.id) };
}

/**
 * Wire the barcode field: Enter after a scanner's digits (or after typing)
 * runs the scan. IME composition owns Enter while it composes
 * (isImeComposing), so a Chinese/Japanese keyboard confirming a candidate
 * does not scan halfway through. An empty field is not a scan.
 * @param input the #pantry-barcode-scan field
 * @param onScan called with the trimmed code; the field is cleared first
 */
export function wireBarcodeScanInput(input: HTMLInputElement, onScan: (code: string) => void): void {
  input.addEventListener('keydown', (event) => {
    const e = event as KeyboardEvent;
    if (e.key !== 'Enter' || isImeComposing(e)) return;
    const code = normalizeBarcode(input.value);
    if (!code) return;
    e.preventDefault();
    input.value = '';
    onScan(code);
  });
}

/** Whether this window can try the native camera scan. */
function cameraBarcodeSupported(): boolean {
  const g = globalThis as unknown as {
    BarcodeDetector?: unknown;
    isSecureContext?: boolean;
    navigator?: { mediaDevices?: { getUserMedia?: unknown } };
  };
  if (g.isSecureContext === false) return false;
  if (typeof g.BarcodeDetector !== 'function') return false;
  return typeof g.navigator?.mediaDevices?.getUserMedia === 'function';
}

/** One detected code from a BarcodeDetector-like object; null when it has none. */
function firstDetectedBarcode(results: unknown): string | null {
  if (!Array.isArray(results)) return null;
  for (const entry of results) {
    const raw = (entry as { rawValue?: unknown } | null)?.rawValue;
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return null;
}

/**
 * Open the camera, decode with the native BarcodeDetector and call `onCode`
 * with the first code read. Where the browser cannot do it (no BarcodeDetector,
 * no mediaDevices, not a secure context) it says so in a toast and returns -
 * the field is still there for a scanner or typed digits. Any camera failure
 * (permission, no device) is a toast, never an unhandled rejection.
 * @param onCode called once with the trimmed code; the preview is closed first
 */
export async function startCameraBarcodeScan(onCode: (code: string) => void): Promise<void> {
  if (!cameraBarcodeSupported()) {
    showToast(t('pantry.barcodeCameraUnsupported'), 'danger');
    return;
  }
  const doc = document;
  const overlay = doc.createElement('div');
  overlay.className = 'barcode-camera-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', t('pantry.barcodeLabel'));

  const panel = doc.createElement('div');
  panel.className = 'barcode-camera-panel';
  const video = doc.createElement('video');
  video.className = 'barcode-camera-video';
  video.setAttribute('playsinline', '');
  video.muted = true;
  const status = doc.createElement('p');
  status.className = 'barcode-camera-status';
  status.textContent = t('pantry.barcodeCameraStarting');
  const stop = doc.createElement('button');
  stop.type = 'button';
  stop.className = 'btn btn--secondary';
  stop.textContent = t('common.cancel');

  panel.append(video, status, stop);
  overlay.appendChild(panel);
  doc.body.appendChild(overlay);

  // The signal takes the button and the Escape listener off when closing;
  // `close` also stops whatever the camera gave us, even if it arrives after
  // the user cancelled (a permission prompt can outlive the overlay).
  const controller = new AbortController();
  const { signal } = controller;
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    controller.abort();
    if (timer !== null) clearInterval(timer);
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
      video.srcObject = null;
    }
    overlay.remove();
  };
  stop.addEventListener('click', close, { signal });
  doc.addEventListener('keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Escape') close();
  }, { signal });

  try {
    const granted = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    // Cancelled while the permission prompt was open: stop the stream and do
    // not start the polling loop or bind the video.
    if (closed) {
      granted.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = granted;
    video.srcObject = stream;
    await video.play();
    if (closed) return; // close() already stopped the stream; not an error
    const Detector = (window as unknown as { BarcodeDetector: new () => { detect: (source: unknown) => Promise<unknown> } }).BarcodeDetector;
    const detector = new Detector();
    timer = setInterval(() => {
      if (closed) return;
      detector.detect(video).then((results) => {
        const code = firstDetectedBarcode(results);
        if (!code || closed) return;
        close();
        onCode(code);
      }).catch(() => { /* one failed frame is not a failed scan */ });
    }, 300);
  } catch {
    // A cancel while awaiting getUserMedia()/play() is not a camera failure.
    if (closed) return;
    close();
    showToast(t('pantry.barcodeCameraError'), 'danger');
  }
}
