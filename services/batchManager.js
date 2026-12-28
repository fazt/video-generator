import fs from 'fs';
import os from 'os';
import path from 'path';
import axios from 'axios';
import { ArkService, describeError, sniffImageMime, toDataUri } from './arkService.js';
import { VideoComposer, extractPoster } from './videoComposer.js';
import { reviewMethods, publicReview } from './review.js';
import { Budget, BudgetError, estimate, spendLimit } from './budget.js';

const MAX_PARALLEL = Math.max(1, Number(process.env.MAX_PARALLEL) || 2);
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const isUrl = (value) => /^https?:\/\//i.test(value);

/** Clave para emparejar la columna foto con los archivos subidos: solo el nombre, sin mayúsculas. */
const photoKey = (name) => String(name).split(/[\\/]/).pop().trim().normalize('NFC').toLowerCase();
const stemOf = (key) => key.replace(/\.[^.]+$/, '');

/**
 * Carpetas donde se busca una foto que el CSV nombra solo por su archivo (raspberry.jpg):
 * las de PHOTOS_DIR (separadas por ";"), la del proyecto y las habituales del usuario.
 * El navegador solo envía el CSV, así que sin esto habría que subir cada imagen a mano.
 */
function photoSearchDirs(rootDir) {
  const home = os.homedir();
  const fromEnv = (process.env.PHOTOS_DIR || '').split(path.delimiter).map(d => d.trim()).filter(Boolean);
  const dirs = [
    ...fromEnv,
    rootDir,
    path.join(rootDir, 'fotos'),
    ...['Desktop', 'Escritorio', 'OneDrive/Desktop', 'OneDrive/Escritorio',
      'Downloads', 'Descargas', 'Pictures', 'Imágenes', 'OneDrive/Pictures', 'OneDrive/Imágenes']
      .map(d => path.join(home, d))
  ];
  return [...new Set(dirs.map(d => path.resolve(rootDir, d)))].filter(d => {
    try { return fs.statSync(d).isDirectory(); } catch { return false; }
  });
}
const STATE_FILE = 'estado.json';
const SUMMARY_FILE = 'resumen.json';
const CALLS_FILE = 'llamadas.jsonl';
const SPEND_FILE = 'gasto.json';

/**
 * Gestiona los lotes de generación de forma independiente del navegador:
 *  - El procesamiento corre en el servidor; las pestañas solo se suscriben (SSE).
 *  - El estado se guarda en output/<lote>/estado.json después de cada paso.
 *  - Si el servidor se reinicia a mitad de un lote, al arrancar lo reanuda
 *    reutilizando todo lo ya generado (voz, imágenes, clip y tareas de video en curso).
 */
export class BatchManager {
  constructor({ outputDir, rootDir }) {
    this.outputDir = outputDir;
    this.rootDir = rootDir;
    this.budget = new Budget(path.join(outputDir, SPEND_FILE), spendLimit()); // común a todos los lotes
    this.batches = new Map();   // batchId -> estado
    this.clients = new Map();   // batchId -> Set<res> (conexiones SSE)
    this.active = new Set();    // lotes procesándose en este proceso
    this.reviewing = new Set(); // "lote/índice" de los productos con una corrección en curso

    // Mantiene vivas las conexiones SSE (proxies, antivirus, etc.)
    this.heartbeat = setInterval(() => {
      for (const set of this.clients.values()) {
        for (const res of set) {
          try { res.write(': ping\n\n'); } catch { /* cliente desconectado */ }
        }
      }
    }, 20000);
    this.heartbeat.unref();
  }

  // ===========================================================================
  // Persistencia
  // ===========================================================================

  dirOf(batch) {
    return path.join(this.outputDir, batch.id);
  }

  save(batch) {
    const file = path.join(this.dirOf(batch), STATE_FILE);
    const tmp = `${file}.tmp`;
    const json = JSON.stringify(batch, null, 2);
    try {
      fs.writeFileSync(tmp, json);
      fs.renameSync(tmp, file);
    } catch {
      try { fs.writeFileSync(file, json); } catch (e) { console.error('No se pudo guardar el estado del lote', batch.id, e.message); }
    }
  }

  writeSummary(batch) {
    const summary = {
      batchId: batch.id,
      status: batch.status,
      createdAt: batch.createdAt,
      startTime: batch.startTime,
      endTime: batch.endTime,
      totalProducts: batch.products.length,
      completedProducts: batch.products.filter(p => p.status === 'completed').length,
      failedProducts: batch.products.filter(p => p.status === 'error').length,
      totalCalls: batch.totalCalls,
      totalMs: batch.totalMs,
      totalTime: batch.startTime && batch.endTime ? new Date(batch.endTime) - new Date(batch.startTime) : null
    };
    try {
      fs.writeFileSync(path.join(this.dirOf(batch), SUMMARY_FILE), JSON.stringify(summary, null, 2));
    } catch (e) {
      console.warn('No se pudo escribir resumen.json:', e.message);
    }
  }

  /** Carga los lotes guardados. Los que estaban "running" quedan como "interrupted". */
  loadAll() {
    if (!fs.existsSync(this.outputDir)) return { loaded: 0, interrupted: [] };

    let loaded = 0;
    const interrupted = [];

    for (const id of fs.readdirSync(this.outputDir)) {
      const dir = path.join(this.outputDir, id);
      try {
        if (!fs.statSync(dir).isDirectory()) continue;

        let batch = null;
        const stateFile = path.join(dir, STATE_FILE);
        if (fs.existsSync(stateFile)) {
          batch = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        } else if (fs.existsSync(path.join(dir, SUMMARY_FILE))) {
          batch = this._fromLegacySummary(id, dir);
        }
        if (!batch || !Array.isArray(batch.products)) continue;

        batch.id = id;
        // Coherencia con lo que hay realmente en disco
        for (const product of batch.products) {
          product.steps = product.steps || {};
          product.results = product.results || {};
          if (fs.existsSync(path.join(dir, `${product.index}_final.mp4`))) {
            product.status = 'completed';
          } else if (product.status === 'running' || product.status === 'completed') {
            product.status = 'pending';
          }
          for (const step of Object.values(product.steps)) {
            // Una corrección a medias no toca lo que ya había: el paso sigue listo
            if (step?.status === 'running') step.status = product.status === 'completed' ? 'completed' : 'pending';
          }
          if (product.review) product.review.busy = null;
        }

        if (batch.status === 'running') {
          batch.status = 'interrupted';
          interrupted.push(id);
          this.save(batch);
        }

        this.batches.set(id, batch);
        // Fotos que faltaban al subir: puede que ya estén en una de las carpetas donde se buscan
        if (batch.status !== 'completed') this.attachPhotos(batch);
        loaded++;
      } catch (e) {
        console.warn(`   ⚠️  No se pudo cargar el lote ${id}:`, e.message);
      }
    }

    return { loaded, interrupted };
  }

  /** Lotes creados con la versión anterior (solo tenían resumen.json). */
  _fromLegacySummary(id, dir) {
    const resumen = JSON.parse(fs.readFileSync(path.join(dir, SUMMARY_FILE), 'utf8'));
    const finals = fs.readdirSync(dir).filter(f => /^\d+_final\.mp4$/.test(f)).map(f => parseInt(f, 10));
    const count = Math.max(resumen.totalProducts || 0, finals.length ? Math.max(...finals) + 1 : 0);
    return {
      id,
      status: resumen.status === 'running' ? 'interrupted' : (resumen.status || 'completed'),
      legacy: true,
      createdAt: resumen.startTime || null,
      startTime: resumen.startTime || null,
      endTime: resumen.endTime || null,
      totalCalls: resumen.totalCalls || 0,
      totalMs: resumen.totalMs || 0,
      products: Array.from({ length: count }, (_, index) => ({
        index,
        nombre: `Producto ${index + 1}`,
        caracteristicas: '',
        precio: '',
        foto: '',
        status: finals.includes(index) ? 'completed' : 'pending',
        steps: {},
        results: {}
      }))
    };
  }

  // ===========================================================================
  // Lotes
  // ===========================================================================

  create(batchId, products) {
    const batch = {
      id: batchId,
      status: 'ready',
      createdAt: new Date().toISOString(),
      startTime: null,
      endTime: null,
      totalCalls: 0,
      totalMs: 0,
      products: products.map((p, index) => ({
        index,
        nombre: p.nombre,
        caracteristicas: p.caracteristicas,
        precio: p.precio,
        foto: p.foto,
        status: 'pending',
        steps: {},
        results: {}
      }))
    };

    fs.mkdirSync(this.dirOf(batch), { recursive: true });
    fs.writeFileSync(path.join(this.dirOf(batch), CALLS_FILE), '');
    this.batches.set(batchId, batch);
    this.save(batch);
    this.writeSummary(batch);
    return batch;
  }

  /**
   * Copia a product_N/foto.<ext> la imagen de cada producto cuya columna foto es un nombre
   * de archivo: primero entre las imágenes subidas (por nombre, con o sin extensión) y si no,
   * como ruta en disco (relativa al proyecto o absoluta). Las URL se descargan al generar.
   */
  attachPhotos(batch, uploads = []) {
    const byName = new Map();
    const byStem = new Map();
    for (const upload of uploads) {
      const key = photoKey(upload.name);
      byName.set(key, upload);
      byStem.set(stemOf(key), upload);
    }

    const used = new Set();
    let attached = 0;
    let changed = false;
    for (const product of batch.products) {
      if (!product.foto || isUrl(product.foto)) continue;
      const productDir = path.join(this.dirOf(batch), `product_${product.index}`);
      if (this._photoFile(productDir)) continue;   // ya tiene su imagen

      const key = photoKey(product.foto);
      const upload = byName.get(key) || byStem.get(stemOf(key));
      const buffer = upload ? upload.buffer : this._readLocalPhoto(product.foto);
      const setError = (message) => {
        if (product.photoError !== message) { product.photoError = message; changed = true; }
      };
      if (!buffer) {
        setError(`No se encontró la imagen "${product.foto}"`);
        continue;
      }
      if (upload) used.add(upload);

      const mime = sniffImageMime(buffer);
      if (!mime) {
        setError(`"${upload?.name || product.foto}" no es una imagen compatible (jpg, png, webp, gif o bmp)`);
        continue;
      }
      fs.mkdirSync(productDir, { recursive: true });
      fs.writeFileSync(path.join(productDir, `foto.${mime.split('/')[1]}`), buffer);
      product.photoError = null;
      attached++;
      changed = true;
    }

    if (changed) this.save(batch);
    return {
      attached,
      missing: batch.products.filter(p => p.photoError && !this._photoFile(this._productDir(batch, p))).map(p => p.foto),
      unused: uploads.filter(u => !used.has(u)).map(u => u.name)
    };
  }

  _productDir(batch, product) {
    return path.join(this.dirOf(batch), `product_${product.index}`);
  }

  _photoFile(productDir) {
    return fs.existsSync(productDir) ? fs.readdirSync(productDir).find(f => f.startsWith('foto.')) || null : null;
  }

  /**
   * Lee una foto local: una ruta (relativa al proyecto o absoluta) tal cual, y un nombre de
   * archivo suelto en las carpetas de photoSearchDirs. null si no aparece o pasa de 10 MB.
   */
  _readLocalPhoto(foto) {
    const candidates = /[\\/]/.test(foto) || path.isAbsolute(foto)
      ? [path.resolve(this.rootDir, foto)]
      : photoSearchDirs(this.rootDir).map(dir => path.join(dir, foto.trim()));
    for (const file of candidates) {
      try {
        const stat = fs.statSync(file);
        if (stat.isFile() && stat.size <= MAX_PHOTO_BYTES) return fs.readFileSync(file);
      } catch { /* no está en esta carpeta */ }
    }
    return null;
  }

  /** Borra un lote y su carpeta. No se permite mientras se está generando. */
  remove(batchId) {
    const batch = this.get(batchId);
    if (!batch) return { ok: false, code: 404, error: 'Lote no encontrado' };
    if (this.active.has(batchId) || batch.products.some(p => this.reviewing.has(`${batchId}/${p.index}`))) {
      return { ok: false, code: 409, error: 'El lote se está generando: espera a que termine para borrarlo' };
    }
    const dir = path.resolve(this.dirOf(batch));
    if (path.dirname(dir) !== path.resolve(this.outputDir)) {
      return { ok: false, code: 400, error: 'Carpeta de lote no válida' };
    }

    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (e) {
      return { ok: false, code: 500, error: `No se pudo borrar la carpeta del lote (${e.code || e.message}). Cierra los videos abiertos e inténtalo de nuevo.` };
    }

    // Quien lo tenga abierto deja de recibir actualizaciones
    for (const res of this.clients.get(batchId) || []) {
      try { res.end(); } catch { /* ya cerrada */ }
    }
    this.clients.delete(batchId);
    this.batches.delete(batchId);
    return { ok: true };
  }

  get(batchId) {
    return this.batches.get(batchId) || null;
  }

  finalVideoPath(batch, index) {
    return path.join(this.dirOf(batch), `${index}_final.mp4`);
  }

  posterPath(batch, index) {
    return path.join(this.dirOf(batch), `${index}_poster.jpg`);
  }

  /** Representación para el frontend (sin rutas absolutas del servidor). */
  toPublic(batch) {
    return {
      batchId: batch.id,
      status: batch.status,
      createdAt: batch.createdAt,
      startTime: batch.startTime,
      endTime: batch.endTime,
      totalCalls: batch.totalCalls,
      totalMs: batch.totalMs,
      budget: this.budget.toPublic(),
      stopReason: batch.stopReason || null,
      ...this.counts(batch),
      products: batch.products.map(p => this.publicProduct(batch, p))
    };
  }

  publicProduct(batch, product) {
    const ready = fs.existsSync(this.finalVideoPath(batch, product.index));
    const poster = ready && fs.existsSync(this.posterPath(batch, product.index));
    const base = `/output/${encodeURIComponent(batch.id)}/${product.index}`;
    // Archivos intermedios como URLs servibles (nunca rutas del disco), para la vista de flujo
    const productDir = path.join(this.dirOf(batch), `product_${product.index}`);
    // ?v= cambia con cada corrección, para que el navegador no muestre el archivo anterior
    const version = product.review?.changes?.length ? `?v=${product.review.changes.length}` : '';
    const assetUrl = (name) => fs.existsSync(path.join(productDir, name))
      ? `/output/${encodeURIComponent(batch.id)}/product_${product.index}/${name.split('/').map(encodeURIComponent).join('/')}${version}`
      : null;
    const photoFile = product.foto ? this._photoFile(productDir) : null;
    // Una foto local que no llegó: el video se generaría sin ella
    const photoMissing = !!product.foto && !isUrl(product.foto) && !photoFile && product.status !== 'completed';
    const copy = product.results?.copy;

    // Detectar si la foto original es una URL HTTP para previsualizarla directamente
    const fotoOriginal = product.foto ? product.foto : null;
    const isHttpUrl = fotoOriginal && typeof fotoOriginal === 'string' && /^https?:\/\//i.test(fotoOriginal);
    const photoFileUrl = photoFile ? assetUrl(photoFile) : null;
    const fotoPreviewUrl = isHttpUrl ? fotoOriginal : photoFileUrl;

    return {
      index: product.index,
      nombre: product.nombre,
      caracteristicas: product.caracteristicas,
      precio: product.precio,
      foto: product.foto ? true : false,
      fotoOriginal: fotoOriginal,
      fotoPreviewUrl: fotoPreviewUrl,
      photoMissing,
      photoError: product.photoError || (photoMissing ? `No se encontró la imagen "${product.foto}"` : null),
      status: product.status,
      error: product.error || null,
      steps: product.steps,
      guion: copy?.guion_voz || null,
      analysis: product.results?.analysis || null,
      copy: copy || null,
      assets: {
        photoUrl: fotoPreviewUrl,
        voiceUrl: assetUrl('voice.mp3'),
        sceneUrls: [1, 2, 3].map(n => assetUrl(`scene_${n}.jpg`)).filter(Boolean),
        clipUrl: assetUrl('clip.mp4')
      },
      videoReady: ready,
      review: publicReview(product, assetUrl),
      downloadUrl: ready ? `/api/batch/${batch.id}/download/${product.index}` : null,
      previewUrl: ready ? `${base}_final.mp4${version}` : null,
      posterUrl: poster ? `${base}_poster.jpg${version}` : null
    };
  }

  counts(batch) {
    const products = batch.products;
    return {
      totalProducts: products.length,
      completedProducts: products.filter(p => p.status === 'completed').length,
      approvedProducts: products.filter(p => p.status === 'completed' && p.review?.approved).length,
      failedProducts: products.filter(p => p.status === 'error').length,
      runningProducts: products.filter(p => p.status === 'running').length
    };
  }

  list() {
    return Array.from(this.batches.values())
      .map(batch => ({
        batchId: batch.id,
        status: batch.status,
        createdAt: batch.createdAt || batch.startTime,
        startTime: batch.startTime,
        endTime: batch.endTime,
        totalCalls: batch.totalCalls,
        totalMs: batch.totalMs,
        ...this.counts(batch),
        completedVideos: batch.products.filter(p => fs.existsSync(this.finalVideoPath(batch, p.index))).length
      }))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  }

  // ===========================================================================
  // SSE
  // ===========================================================================

  subscribe(batch, req, res) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write('retry: 3000\n\n');

    if (!this.clients.has(batch.id)) this.clients.set(batch.id, new Set());
    this.clients.get(batch.id).add(res);

    // Estado completo al conectar (sirve tanto para la primera carga como tras refrescar)
    this._send(res, 'state', this.toPublic(batch));
    if (batch.status === 'completed') {
      this._send(res, 'batch_complete', this.toPublic(batch));
    }

    req.on('close', () => {
      this.clients.get(batch.id)?.delete(res);
    });
  }

  _send(res, event, data) {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch { /* cliente desconectado */ }
  }

  emit(batch, event, data) {
    const set = this.clients.get(batch.id);
    if (!set) return;
    for (const res of set) this._send(res, event, data);
  }

  emitProduct(batch, product) {
    this.save(batch);
    this.emit(batch, 'product_update', this.publicProduct(batch, product));
  }

  emitBatch(batch) {
    this.emit(batch, 'batch_update', { status: batch.status, totalCalls: batch.totalCalls, budget: this.budget.toPublic(), ...this.counts(batch) });
  }

  // ===========================================================================
  // Procesamiento
  // ===========================================================================

  /**
   * Inicia (o reanuda / reintenta) un lote. Devuelve inmediatamente; el trabajo
   * sigue en segundo plano aunque no haya ningún navegador conectado.
   */
  start(batchId, arkConfig) {
    const batch = this.get(batchId);
    if (!batch) return { ok: false, code: 404, error: 'Lote no encontrado' };
    if (this.active.has(batchId)) return { ok: true, alreadyRunning: true };
    if (!arkConfig.apiKey) return { ok: false, code: 400, error: 'API key no configurada' };

    const pending = batch.products.filter(p => p.status !== 'completed');
    if (pending.length === 0) return { ok: false, code: 409, error: 'Todos los videos de este lote ya están generados' };
    try {
      this.budget.check(this._pendingCost(batch, pending[0]), 'El siguiente video');
    } catch (e) {
      return { ok: false, code: 409, error: e.message };
    }

    for (const product of pending) {
      product.status = 'pending';
      product.error = null;
      // Que no se vean los errores del intento anterior mientras se reintenta
      for (const [name, step] of Object.entries(product.steps || {})) {
        if (step?.status === 'error') product.steps[name] = { status: 'pending' };
      }
    }

    batch.status = 'running';
    batch.stopReason = null;
    batch.startTime = new Date().toISOString();
    batch.endTime = null;
    this.save(batch);
    this.writeSummary(batch);
    this.emitBatch(batch);
    this.emit(batch, 'state', this.toPublic(batch));

    this.active.add(batchId);
    this._run(batch, arkConfig)
      .catch(err => console.error(`Error inesperado en el lote ${batchId}:`, err))
      .finally(() => this.active.delete(batchId));

    return { ok: true, started: true, pending: pending.length };
  }

  async _run(batch, arkConfig) {
    const ark = new ArkService(arkConfig.apiKey, arkConfig.baseUrl, { ttsSpeaker: arkConfig.ttsSpeaker, budget: this.budget });
    const queue = batch.products.filter(p => p.status !== 'completed');
    console.log(`▶️  Lote ${batch.id}: ${queue.length} producto(s) por generar`);

    const worker = async () => {
      while (queue.length > 0 && !batch.stopReason) {
        const product = queue.shift();
        try {
          // No se empieza un video que no se puede terminar con lo que queda
          const committed = batch.products.filter((p) => p.status === 'running').reduce((sum, p) => sum + this._pendingCost(batch, p), 0);
          this.budget.check(this._pendingCost(batch, product), 'El siguiente video', committed);
          await this._processProduct(batch, product, ark);
        } catch (e) {
          if (!(e instanceof BudgetError)) throw e;
          batch.stopReason ||= e.message;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, queue.length) }, worker));

    // Al llegar al tope el lote se detiene y espera: no se reanuda solo
    batch.status = batch.stopReason ? 'stopped' : 'completed';
    batch.endTime = new Date().toISOString();
    this.save(batch);
    this.writeSummary(batch);
    this.emitBatch(batch);
    this.emit(batch, batch.stopReason ? 'state' : 'batch_complete', this.toPublic(batch));
    const { completedProducts, failedProducts } = this.counts(batch);
    if (batch.stopReason) return console.warn(`⏹️  Lote ${batch.id} detenido con ${completedProducts} video(s). ${batch.stopReason}`);
    console.log(`✅ Lote ${batch.id} terminado: ${completedProducts} video(s), ${failedProducts} con error`);
  }

  /** Lo que falta pagar para terminar un producto, a precio de lista y contando solo las piezas que no existen. */
  _pendingCost(batch, product) {
    const dir = path.join(this.dirOf(batch), `product_${product.index}`);
    const missing = (name) => !fs.existsSync(path.join(dir, name)) || fs.statSync(path.join(dir, name)).size === 0;
    const { analysis, analysisFallback, copy, copyFallback, clipTaskId } = product.results;
    let cost = 0;
    if (!analysis || analysisFallback) cost += estimate.text(1500);
    if (!copy || copyFallback) cost += estimate.text(1000);
    if (copyFallback || missing('voice.mp3')) cost += estimate.voice(copy && !copyFallback ? copy.guion_voz.length : 200);
    for (const n of [1, 2, 3]) if (missing(`scene_${n}.jpg`)) cost += estimate.image(n > 1 || !!product.foto);
    if (missing('clip.mp4') && !clipTaskId) cost += estimate.clip();
    return cost;
  }

  /**
   * Anota una llamada en llamadas.jsonl. La descarga del clip también se anota (trae los tokens
   * que consumió), pero no es otra llamada a un modelo y no suma en el contador.
   */
  _logCall(batch, callData, product = null, extra = {}) {
    if (!callData) return;
    const isCall = callData.step !== 'download_video';
    try {
      fs.appendFileSync(path.join(this.dirOf(batch), CALLS_FILE), JSON.stringify({
        ts: new Date().toISOString(),
        ...(product ? { product: product.index, nombre: product.nombre } : {}),
        ...callData,
        ...extra
      }) + '\n');
    } catch { /* no bloquear la generación por el log */ }
    if (isCall) batch.totalCalls++;
    batch.totalMs += callData.ms || 0;
    this.emitBatch(batch);
  }

  _setStep(batch, product, step, status, extra = {}) {
    product.steps[step] = { ...(product.steps[step] || {}), status, ...extra };
    if (status === 'completed' || status === 'running') delete product.steps[step].error;
    this.emitProduct(batch, product);
  }

  async _processProduct(batch, product, ark) {
    const batchDir = this.dirOf(batch);
    const productDir = path.join(batchDir, `product_${product.index}`);
    const results = product.results;

    product.status = 'running';
    product.error = null;
    this.emitProduct(batch, product);
    this.emitBatch(batch);

    try {
      fs.mkdirSync(productDir, { recursive: true });
      const fileOk = (file) => fs.existsSync(file) && fs.statSync(file).size > 0;

      // --- Foto del producto (ruta local o URL) -------------------------------
      let photoDataUri = null;
      if (product.foto) {
        try {
          photoDataUri = await this._loadPhoto(product.foto, productDir);
          product.photoError = null;
        } catch (e) {
          console.warn(`Producto ${product.index}: no se pudo cargar la foto (${e.message})`);
          product.photoError = e.message;
        }
      }

      // --- 1. Análisis ------------------------------------------------------------
      if (!results.analysis || results.analysisFallback) {
        this._setStep(batch, product, 'analysis', 'running');
        const r = await ark.analyzeProduct(product, photoDataUri);
        this._logCall(batch, r.usage, product);
        if (r.success) {
          results.analysis = r.analysis;
          results.analysisFallback = false;
          this._setStep(batch, product, 'analysis', 'completed', { ms: r.ms });
        } else {
          results.analysis = {
            puntos_fuertes: [product.nombre],
            beneficios: ['Excelente producto'],
            tono_recomendado: 'profesional',
            publico_objetivo: 'General'
          };
          results.analysisFallback = true;
          this._setStep(batch, product, 'analysis', 'error', { ms: r.ms, error: `${r.error} (se usó un análisis genérico)` });
        }
      }

      // --- 2. Copy ----------------------------------------------------------------
      const voicePath = path.join(productDir, 'voice.mp3');
      if (!results.copy || results.copyFallback) {
        this._setStep(batch, product, 'copy', 'running');
        const r = await ark.generateCopy(product, results.analysis);
        this._logCall(batch, r.usage, product);
        if (r.success) {
          // Si la voz se había hecho con el texto genérico, hay que regenerarla con el nuevo guion
          if (results.copyFallback) fs.rmSync(voicePath, { force: true });
          results.copy = r.copy;
          results.copyFallback = false;
          this._setStep(batch, product, 'copy', 'completed', { ms: r.ms });
        } else {
          const caracteristicas = (product.caracteristicas || '').slice(0, 80);
          results.copy = {
            guion_voz: [`Descubre ${product.nombre}.`, caracteristicas, product.precio ? `Por solo ${product.precio}.` : '']
              .filter(Boolean).join(' '),
            texto_escena_1: product.nombre,
            texto_escena_2: 'Excelente calidad',
            texto_escena_3: product.precio ? `Solo ${product.precio}` : '¡Disponible ya!',
            cta: '¡Compra ahora!'
          };
          results.copyFallback = true;
          this._setStep(batch, product, 'copy', 'error', { ms: r.ms, error: `${r.error} (se usó un texto genérico)` });
        }
      }

      // --- 3. Voz -----------------------------------------------------------------
      if (!fileOk(voicePath)) {
        this._setStep(batch, product, 'voice', 'running');
        const r = await ark.generateVoice(results.copy.guion_voz, voicePath);
        this._logCall(batch, r.usage, product);
        if (r.success) {
          this._setStep(batch, product, 'voice', 'completed', { ms: r.ms });
        } else {
          this._setStep(batch, product, 'voice', 'error', { ms: r.ms, error: `${r.error} (el video saldrá sin voz)` });
        }
      } else if (product.steps.voice?.status !== 'completed') {
        this._setStep(batch, product, 'voice', 'completed');
      }

      // --- 4. Imágenes --------------------------------------------------------------
      const prompts = ark.generateScenePrompts(product, results.analysis);
      const scenePaths = [1, 2, 3].map(n => path.join(productDir, `scene_${n}.jpg`));
      const sceneErrors = [];
      const imagesStart = Date.now();

      if (!scenePaths.every(fileOk)) {
        this._setStep(batch, product, 'images', 'running', { detail: '' });
        for (let i = 0; i < 3; i++) {
          if (fileOk(scenePaths[i])) continue;
          this._setStep(batch, product, 'images', 'running', { detail: `escena ${i + 1}/3` });

          // Escena 1: foto del producto como referencia. Escenas 2 y 3: la escena 1, para mantener coherencia.
          let reference = photoDataUri;
          if (i > 0 && fileOk(scenePaths[0])) reference = toDataUri(fs.readFileSync(scenePaths[0]));

          const r = await ark.generateSceneImage(prompts[`escena${i + 1}`], scenePaths[i], reference);
          this._logCall(batch, r.usage, product);
          if (!r.success) sceneErrors.push(`Escena ${i + 1}: ${r.error}`);
        }
      }

      const scenesOk = scenePaths.filter(fileOk);
      if (scenesOk.length === 3) {
        this._setStep(batch, product, 'images', 'completed', { ms: Date.now() - imagesStart, detail: '3/3' });
      } else if (scenesOk.length > 0) {
        this._setStep(batch, product, 'images', 'error', { detail: `${scenesOk.length}/3`, error: sceneErrors.join(' | ') });
      } else {
        this._setStep(batch, product, 'images', 'error', { detail: '0/3', error: sceneErrors.join(' | ') || 'No se generó ninguna imagen' });
      }

      // --- 5. Clip de video (Seedance, asíncrono) --------------------------------------
      const clipPath = path.join(productDir, 'clip.mp4');
      if (!fileOk(clipPath)) {
        const clipImage = [...scenesOk].reverse()[0] || null;
        if (!clipImage) {
          this._setStep(batch, product, 'videoClip', 'error', { error: 'No hay imagen para animar' });
        } else {
          const clipStart = Date.now();
          this._setStep(batch, product, 'videoClip', 'running', { detail: results.clipTaskId ? 'reanudando' : 'creando tarea' });

          // Si ya había una tarea creada (p. ej. el servidor se reinició), se reanuda en lugar de pagar otra.
          if (!results.clipTaskId) {
            const created = await ark.createVideoClip(clipImage, this._clipPrompt(product));
            this._logCall(batch, created.usage, product);
            if (created.success) {
              results.clipTaskId = created.taskId;
              this.save(batch);
            } else {
              this._setStep(batch, product, 'videoClip', 'error', { ms: created.ms, error: `${created.error} (el video saldrá sin clip animado)` });
            }
          }

          if (results.clipTaskId) {
            const waited = await ark.waitAndDownloadVideo(results.clipTaskId, clipPath, {
              onStatus: (status) => this._setStep(batch, product, 'videoClip', 'running', { detail: status })
            });
            if (waited.success) {
              this._logCall(batch, waited.usage, product);
              results.clipTaskId = null;
              this._setStep(batch, product, 'videoClip', 'completed', { ms: Date.now() - clipStart, detail: '' });
            } else {
              // Si la tarea falló o ya no existe, la próxima vez se crea otra; si fue un timeout, se reanuda la misma.
              if (waited.taskGone) results.clipTaskId = null;
              this._setStep(batch, product, 'videoClip', 'error', { detail: '', error: `${waited.error} (el video saldrá sin clip animado)` });
            }
          }
        }
      } else if (product.steps.videoClip?.status !== 'completed') {
        this._setStep(batch, product, 'videoClip', 'completed');
      }

      // --- 6. Composición final (ffmpeg) -----------------------------------------------
      this._setStep(batch, product, 'composition', 'running');
      const composeStart = Date.now();
      await this._compose(batch, product);
      this._setStep(batch, product, 'composition', 'completed', { ms: Date.now() - composeStart });

      product.status = 'completed';
      this.emitProduct(batch, product);
    } catch (error) {
      if (error instanceof BudgetError) {
        // No es un fallo del producto: queda pendiente, con lo que ya tenía hecho
        for (const [name, step] of Object.entries(product.steps)) {
          if (step?.status === 'running') product.steps[name] = { status: 'pending' };
        }
        product.status = 'pending';
        this.emitProduct(batch, product);
        this.emitBatch(batch);
        throw error;
      }
      const message = describeError(error);
      console.error(`Error procesando el producto ${product.index} del lote ${batch.id}:`, message);
      for (const [name, step] of Object.entries(product.steps)) {
        if (step?.status === 'running') product.steps[name] = { ...step, status: 'error', error: message };
      }
      product.status = 'error';
      product.error = message;
      this.emitProduct(batch, product);
    }

    this.emitBatch(batch);
  }

  _clipPrompt(product) {
    return `Movimiento de cámara lento y cinematográfico alrededor de ${product.nombre}, ` +
      'iluminación de estudio, movimiento suave y elegante, estilo anuncio publicitario, sin texto';
  }

  /** Une escenas, clip, voz y textos en el video final (ffmpeg, sin llamadas a la API). */
  async _compose(batch, product) {
    const productDir = this._productDir(batch, product);
    const copy = product.results.copy || {};
    await new VideoComposer(productDir).composeVideo({
      scenePaths: [1, 2, 3].map(n => path.join(productDir, `scene_${n}.jpg`)),
      clipPath: path.join(productDir, 'clip.mp4'),
      audioPath: path.join(productDir, 'voice.mp3'),
      texts: {
        escenas: [copy.texto_escena_1, copy.texto_escena_2, copy.texto_escena_3],
        cta: copy.cta
      },
      outputPath: this.finalVideoPath(batch, product.index)
    });
    try {
      await extractPoster(this.finalVideoPath(batch, product.index), this.posterPath(batch, product.index));
    } catch (e) {
      console.warn(`Producto ${product.index}: no se pudo sacar la miniatura (${e.message})`);
    }
  }

  /** Lee la foto (ruta local relativa al proyecto o URL http/https) y la devuelve como data URI. */
  async _loadPhoto(foto, productDir) {
    const cached = fs.readdirSync(productDir).find(f => f.startsWith('foto.'));
    if (cached) return toDataUri(fs.readFileSync(path.join(productDir, cached)));

    let buffer;
    if (/^https?:\/\//i.test(foto)) {
      const response = await axios.get(foto, {
        responseType: 'arraybuffer',
        timeout: 30000,
        maxContentLength: MAX_PHOTO_BYTES
      });
      buffer = Buffer.from(response.data);
    } else {
      buffer = this._readLocalPhoto(foto);
      if (!buffer) throw new Error(`No se encontró la imagen "${foto}" (súbela junto con el CSV)`);
    }

    const mime = sniffImageMime(buffer);
    if (!mime) throw new Error('El archivo de la foto no es una imagen válida (jpg, png, webp, gif o bmp)');

    fs.writeFileSync(path.join(productDir, `foto.${mime.split('/')[1]}`), buffer);
    return toDataUri(buffer);
  }
}

// Revisión: editar, regenerar, comparar, aprobar y exportar
Object.assign(BatchManager.prototype, reviewMethods);

export default BatchManager;
