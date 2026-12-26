// OCR local (Tesseract.js vendorizado). Solo texto, sin red.
(function () {
  const base = () => chrome.runtime.getURL('vendor/tesseract/');
  const LANGS = {
    spa: { id: 'spa', label: 'español' },
    eng: { id: 'eng', label: 'inglés' },
    'spa+eng': { id: 'spa+eng', label: 'español + inglés' },
  };
  let job = null;

  // Escala capturas pequeñas y normaliza fondos oscuros antes de pasarlas a Tesseract.
  async function preprocess(file) {
    let source;
    let url;
    try {
      if (globalThis.createImageBitmap) source = await createImageBitmap(file);
      else throw new Error('bitmap');
    } catch {
      url = URL.createObjectURL(file);
      source = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('No se pudo leer la imagen.'));
        img.src = url;
      });
    }
    try {
      const w = source.width;
      const h = source.height;
      if (!w || !h) throw new Error('La imagen está vacía.');
      const scale = Math.min(3, Math.max(1, 1200 / Math.max(w, h)));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const pixels = data.data;
      let border = 0;
      let count = 0;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (x < 5 || y < 5 || x >= canvas.width - 5 || y >= canvas.height - 5) {
            const p = (y * canvas.width + x) * 4;
            border += 0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2];
            count++;
          }
        }
      }
      const dark = count > 0 && border / count < 128;
      for (let i = 0; i < pixels.length; i += 4) {
        let v = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
        if (dark) v = 255 - v;
        pixels[i] = pixels[i + 1] = pixels[i + 2] = v;
      }
      ctx.putImageData(data, 0, 0);
      return canvas;
    } finally {
      source.close?.();
      if (url) URL.revokeObjectURL(url);
    }
  }

  async function recognize(file, lang, onProgress) {
    if (!globalThis.Tesseract?.createWorker) throw new Error('No se pudo cargar el OCR local.');
    const chosen = LANGS[lang] || LANGS.spa;
    const options = {
      workerPath: base() + 'worker.min.js',
      // Ruta directa al core (termina en .js): el worker la usa tal cual y evita la autodetección SIMD.
      corePath: base() + 'tesseract-core-lstm.wasm.js',
      langPath: base(),
      gzip: true,
      // Sin caché en IndexedDB: los datos del idioma ya son locales y evita bloqueos al iniciar.
      cacheMethod: 'none',
      workerBlobURL: false,
      logger: (m) => {
        if (!onProgress) return;
        if (m.status === 'recognizing text') onProgress({ status: 'recognizing', pct: Math.round((m.progress || 0) * 100) });
        else if (m.status) onProgress({ status: m.status, pct: Math.round((m.progress || 0) * 100) });
      },
    };
    let timer;
    let worker;
    try {
      worker = await Promise.race([
        Tesseract.createWorker(chosen.id, 1, options),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('El OCR tardó demasiado al iniciar. Recarga la extensión y prueba de nuevo (si persiste, elige un solo idioma).')), 60000); }),
      ]);
    } catch (e) {
      // tesseract.js v5 rechaza sin mensaje si el worker falla al cargar.
      throw new Error(e?.message || 'No se pudo iniciar el motor OCR local. Recarga la extensión e inténtalo de nuevo.');
    } finally {
      clearTimeout(timer);
    }
    try {
      const { data } = await worker.recognize(await preprocess(file));
      return String(data?.text || '').replace(/\s+\n/g, '\n').trim();
    } finally {
      await worker.terminate().catch(() => {});
    }
  }

  // Una sola ejecución: evita cargar varios workers en el panel lateral.
  globalThis.ocrImage = async (file, lang, onProgress) => {
    if (job) throw new Error('Ya hay un OCR en curso.');
    job = recognize(file, lang, onProgress).finally(() => { job = null; });
    return job;
  };
  globalThis.ocrLangLabel = (lang) => (LANGS[lang] || LANGS.spa).label;
})();
