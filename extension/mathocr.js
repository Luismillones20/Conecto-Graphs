// OCR local de fórmulas matemáticas a LaTeX (TeXlet + onnxruntime-web WASM).
// Todo se ejecuta en el navegador: sin servidor, sin claves y sin guardar la imagen.
(function () {
  const base = () => chrome.runtime.getURL('vendor/mathocr/');
  const SIZE = 384;
  const MEAN = 0.7931;
  const STD = 0.1738;
  let job = null;
  let engine = null;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('No se pudo cargar el motor de fórmulas local.'));
      document.head.append(script);
    });
  }

  async function loadEngine(onProgress) {
    if (engine) return engine;
    onProgress?.({ status: 'loading formula model' });
    let timer;
    try {
      engine = await Promise.race([
        (async () => {
          if (!globalThis.ort?.InferenceSession) await loadScript(base() + 'ort.wasm.min.js');
          const ort = globalThis.ort;
          if (!ort?.InferenceSession) throw new Error('No se pudo cargar el motor de fórmulas local.');
          ort.env.wasm.wasmPaths = base();
          ort.env.wasm.numThreads = 1;
          ort.env.wasm.proxy = false;
          ort.env.wasm.simd = true;
          const [meta, tok, enc, dec] = await Promise.all([
            fetch(base() + 'onnx_meta.json').then((r) => r.json()),
            fetch(base() + 'tokenizer_meta.json').then((r) => r.json()),
            ort.InferenceSession.create(base() + 'encoder.onnx', { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }),
            ort.InferenceSession.create(base() + 'decoder.onnx', { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }),
          ]);
          return { ort, meta, vocab: tok.vocab, enc, dec };
        })(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('El motor de fórmulas tardó demasiado al iniciar. Recarga la extensión e inténtalo de nuevo.')), 60000);
        }),
      ]);
      return engine;
    } catch (e) {
      engine = null;
      throw new Error(e?.message || 'No se pudo iniciar el motor de fórmulas local.');
    } finally {
      clearTimeout(timer);
    }
  }

  async function pixels(file) {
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
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(source, 0, 0);
      const src = canvas.getContext('2d').getImageData(0, 0, w, h).data;
      const gray = new Float32Array(w * h);
      let lo = 255;
      let hi = 0;
      for (let i = 0; i < gray.length; i++) {
        const p = i * 4;
        const v = 0.299 * src[p] + 0.587 * src[p + 1] + 0.114 * src[p + 2];
        gray[i] = v;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      // TeXlet espera tinta oscura sobre fondo claro: invierte capturas de tema oscuro.
      let border = 0;
      let count = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (x < 5 || y < 5 || x >= w - 5 || y >= h - 5) {
            border += gray[y * w + x];
            count++;
          }
        }
      }
      if (count && border / count < 128) {
        for (let i = 0; i < gray.length; i++) gray[i] = 255 - gray[i];
        const oldLo = lo;
        lo = 255 - hi;
        hi = 255 - oldLo;
      }
      // crop_margin (UniMERNet): normaliza contraste y recorta el área de tinta (norm < 200).
      let x0 = 0;
      let y0 = 0;
      let x1 = w;
      let y1 = h;
      if (hi > lo) {
        x0 = w;
        y0 = h;
        x1 = 0;
        y1 = 0;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const norm = ((gray[y * w + x] - lo) / (hi - lo)) * 255;
            if (norm < 200) {
              x0 = Math.min(x0, x);
              y0 = Math.min(y0, y);
              x1 = Math.max(x1, x + 1);
              y1 = Math.max(y1, y + 1);
            }
          }
        }
        const cw = x1 - x0;
        const ch = y1 - y0;
        if (cw < 2 || ch < 2 || Math.max(cw, ch) / Math.min(cw, ch) > 200) {
          x0 = 0;
          y0 = 0;
          x1 = w;
          y1 = h;
        }
      }
      const cw = x1 - x0;
      const ch = y1 - y0;
      const scale = SIZE / Math.min(cw, ch);
      let nw = Math.max(1, Math.round(cw * scale));
      let nh = Math.max(1, Math.round(ch * scale));
      if (nw > SIZE || nh > SIZE) {
        const fit = SIZE / Math.max(nw, nh);
        nw = Math.max(1, Math.round(nw * fit));
        nh = Math.max(1, Math.round(nh * fit));
      }
      const tmp = document.createElement('canvas');
      tmp.width = nw;
      tmp.height = nh;
      const tctx = tmp.getContext('2d');
      const crop = tctx.createImageData(nw, nh);
      for (let y = 0; y < nh; y++) {
        for (let x = 0; x < nw; x++) {
          const sx = Math.min(w - 1, Math.floor(x0 + (x * cw) / nw));
          const sy = Math.min(h - 1, Math.floor(y0 + (y * ch) / nh));
          const v = Math.max(0, Math.min(255, Math.round(gray[sy * w + sx])));
          const p = (y * nw + x) * 4;
          crop.data[p] = crop.data[p + 1] = crop.data[p + 2] = v;
          crop.data[p + 3] = 255;
        }
      }
      tctx.putImageData(crop, 0, 0);
      const full = document.createElement('canvas');
      full.width = full.height = SIZE;
      const fctx = full.getContext('2d');
      fctx.fillStyle = '#000';
      fctx.fillRect(0, 0, SIZE, SIZE);
      fctx.drawImage(tmp, Math.floor((SIZE - nw) / 2), Math.floor((SIZE - nh) / 2));
      const data = fctx.getImageData(0, 0, SIZE, SIZE).data;
      const pv = new Float32Array(SIZE * SIZE);
      for (let i = 0; i < pv.length; i++) pv[i] = (data[i * 4] / 255 - MEAN) / STD;
      return pv;
    } finally {
      source.close?.();
      if (url) URL.revokeObjectURL(url);
    }
  }

  async function recognize(file, onProgress) {
    if (!file || !file.type.startsWith('image/')) throw new Error('Elige una imagen (PNG/JPG).');
    const { ort, meta, vocab, enc, dec } = await loadEngine(onProgress);
    onProgress?.({ status: 'reading formula' });
    const pv = await pixels(file);
    const encOut = await enc.run({ pixel_values: new ort.Tensor('float32', pv, [1, 1, SIZE, SIZE]) });
    const cross = {};
    for (let l = 0; l < meta.layers; l++) {
      cross['cross_k_' + l] = encOut['cross_k_' + l];
      cross['cross_v_' + l] = encOut['cross_v_' + l];
    }
    let past = {};
    for (let l = 0; l < meta.layers; l++) {
      const empty = new ort.Tensor('float32', new Float32Array(0), [1, meta.heads, 0, meta.head_dim]);
      past['past_k_' + l] = empty;
      past['past_v_' + l] = empty;
    }
    const seq = [meta.bos];
    const limit = Math.min(meta.max_new_tokens || 256, 256);
    for (let step = 0; step < limit; step++) {
      const feeds = {
        input_ids: new ort.Tensor('int64', BigInt64Array.of(BigInt(seq[seq.length - 1])), [1, 1]),
        ...past,
        ...cross,
      };
      const out = await dec.run(feeds);
      const logits = out.logits.data;
      let best = 0;
      let bestVal = -Infinity;
      for (let i = 0; i < vocab.length; i++) {
        if (logits[i] > bestVal) {
          bestVal = logits[i];
          best = i;
        }
      }
      if (best === meta.eos || best === meta.pad) break;
      seq.push(best);
      past = {};
      for (let l = 0; l < meta.layers; l++) {
        past['past_k_' + l] = out['present_k_' + l];
        past['past_v_' + l] = out['present_v_' + l];
      }
    }
    const latex = seq
      .slice(1)
      .map((id) => vocab[id] || '')
      .filter((t) => t && !t.startsWith('<'))
      .join(' ')
      .trim();
    if (!latex) throw new Error('No se reconoció ninguna fórmula. Prueba con una captura donde solo aparezca una fórmula.');
    return latex;
  }

  // Una sola ejecución: evita cargar dos sesiones WASM a la vez en el panel lateral.
  globalThis.mathOcrImage = (file, onProgress) => {
    if (job) throw new Error('Ya hay un OCR en curso.');
    job = recognize(file, onProgress).finally(() => { job = null; });
    return job;
  };
})();
