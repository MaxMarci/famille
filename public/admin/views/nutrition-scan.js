// 📷 Lecture d'un code-barres : détection native (Android) sinon zxing-wasm (iPhone, ordinateur)
import { el, toast } from '../core.js';

const NATIVE = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
let zxing = null;

/** Clé de contrôle EAN/UPC : évite de chercher un code mal lu. */
export function validEan(code) {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code)) return false;
  const d = [...code].map(Number);
  const check = d.pop();
  const sum = d.reverse().reduce((s, n, i) => s + n * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

function loadZxing() {
  if (!zxing) {
    zxing = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/vendor/zxing/reader.js';
      s.onload = () => {
        const Z = window.ZXingWASM;
        Z.prepareZXingModule({ overrides: { locateFile: (p, prefix) => (p.endsWith('.wasm') ? '/vendor/zxing/zxing_reader.wasm' : prefix + p) } });
        resolve(Z);
      };
      s.onerror = () => { zxing = null; s.remove(); reject(new Error('Lecteur de code-barres indisponible')); };
      document.head.appendChild(s);
    });
  }
  return zxing;
}

async function makeDetector() {
  if ('BarcodeDetector' in window) {
    try {
      const supported = await window.BarcodeDetector.getSupportedFormats();
      if (supported.includes('ean_13')) {
        const d = new window.BarcodeDetector({ formats: NATIVE.filter((f) => supported.includes(f)) });
        return async (canvas) => (await d.detect(canvas)).map((r) => r.rawValue);
      }
    } catch { /* on passe à zxing */ }
  }
  const Z = await loadZxing();
  return async (canvas) => {
    const img = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const res = await Z.readBarcodes(img, { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE'], tryHarder: true, maxNumberOfSymbols: 1 });
    return res.map((r) => r.text);
  };
}

function toCanvas(source, w, h, max = 1280) {
  const k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d', { willReadFrequently: true }).drawImage(source, 0, 0, c.width, c.height);
  return c;
}

/** Ouvre la caméra en plein écran. Renvoie le code lu ou saisi, ou null. */
export function scanBarcode() {
  return new Promise((resolve) => {
    const ui = el(`<div class="nut-scan">
      <video playsinline muted></video>
      <div class="frame"></div>
      <p data-msg>Placez le code-barres dans le cadre</p>
      <div class="tools">
        <input type="text" inputmode="numeric" maxlength="14" placeholder="…ou tapez les chiffres" data-code>
        <button class="btn primary" data-ok>OK</button>
        <label class="btn">🖼️ Photo du code-barres<input type="file" accept="image/*" capture="environment" hidden data-file></label>
        <button class="btn" data-close>✕ Fermer</button>
      </div></div>`);
    document.body.appendChild(ui);
    const video = ui.querySelector('video');
    const msg = ui.querySelector('[data-msg]');
    let stream = null;
    let done = false;
    let timer = null;

    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      window.removeEventListener('hashchange', abort);
      ui.remove();
      if (code && navigator.vibrate) navigator.vibrate(60);
      resolve(code || null);
    };
    const abort = () => finish(null);
    window.addEventListener('hashchange', abort);
    ui.querySelector('[data-close]').onclick = abort;
    const typed = () => {
      const c = ui.querySelector('[data-code]').value.replace(/\D/g, '');
      if (c.length >= 8) finish(c); else toast('Au moins 8 chiffres', true);
    };
    ui.querySelector('[data-ok]').onclick = typed;
    ui.querySelector('[data-code]').onkeydown = (e) => { if (e.key === 'Enter') typed(); };
    ui.querySelector('[data-file]').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const detect = await makeDetector();
        const bmp = await createImageBitmap(file);
        const codes = (await detect(toCanvas(bmp, bmp.width, bmp.height, 1800))).filter(validEan);
        if (codes.length) finish(codes[0]); else msg.textContent = 'Aucun code-barres lu sur la photo (les plats ne sont pas reconnus) : réessayez à plat ou tapez les chiffres';
      } catch (err) { msg.textContent = err.message; }
      e.target.value = '';
    };

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('nocam');
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        if (done) { s.getTracks().forEach((t) => t.stop()); return; }
        stream = s;
        video.srcObject = s;
        await video.play();
      } catch {
        ui.classList.add('nocam');
        msg.textContent = 'Caméra indisponible ou refusée : prenez une photo ou tapez les chiffres';
        return;
      }
      let detect;
      try { detect = await makeDetector(); } catch (e) { msg.textContent = e.message; return; }
      let last = null;
      const tick = async () => {
        if (done) return;
        if (video.videoWidth) {
          try {
            const codes = (await detect(toCanvas(video, video.videoWidth, video.videoHeight, 960))).filter(validEan);
            // deux lectures identiques d'affilée
            if (codes.length && codes[0] === last) { finish(codes[0]); return; }
            last = codes[0] || last;
          } catch { /* image illisible, on continue */ }
        }
        timer = setTimeout(tick, 150);
      };
      tick();
    })();
  });
}
