/* Lecture du nombre de tickets/jetons sur une capture (reconnaissance de texte dans le navigateur, Tesseract.js). */
const CDN = {
  script: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
  worker: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
  core: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',
  lang: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int'
};
const B = Object.assign({}, CDN, (typeof window !== 'undefined' && window.__OCR_BASE) || {});
let wp = null;

function loadScript(src) {
  return new Promise((ok, ko) => {
    if (window.Tesseract) { ok(); return; }
    const s = document.createElement('script');
    s.src = src; s.onload = () => ok(); s.onerror = () => ko(new Error('Lecteur de capture indisponible.'));
    document.head.appendChild(s);
  });
}
function worker() {
  if (!wp) {
    wp = (async () => {
      await loadScript(B.script);
      return window.Tesseract.createWorker('eng', 1, { workerPath: B.worker, corePath: B.core, langPath: B.lang, gzip: true });
    })();
    wp.catch(() => { wp = null; });
  }
  return wp;
}
async function prepared(file) {
  const bmp = await createImageBitmap(file);
  let k = bmp.width < 1400 ? 2 : (bmp.width > 2600 ? 2600 / bmp.width : 1);
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  const cx = cv.getContext('2d');
  cx.filter = 'grayscale(1) contrast(1.3)';
  cx.drawImage(bmp, 0, 0, cv.width, cv.height);
  return cv;
}
const FIX = { l: '1', I: '1', '|': '1', O: '0' };
export function parse(text) {
  const out = [], re = /(?:^|[^A-Za-z0-9])[xX×]\s?([0-9lIO|]{1,3})(?![A-Za-z0-9])/g;
  let m;
  while ((m = re.exec(text))) {
    const n = parseInt(m[1].replace(/[lIO|]/g, (c) => FIX[c]), 10);
    if (n >= 1 && n <= 999) out.push(n);
  }
  return out;
}
/* Retourne { count, parts, found } ; count = somme des « xN » lus sur la capture. */
export async function readCount(file) {
  const w = await worker();
  const cv = await prepared(file);
  let parts = [];
  for (const psm of ['6', '11']) {
    await w.setParameters({ tessedit_pageseg_mode: psm });
    const r = await w.recognize(cv);
    parts = parse(r.data.text || '');
    if (parts.length) break;
  }
  return { count: parts.reduce((a, b) => a + b, 0), parts, found: parts.length > 0 };
}
