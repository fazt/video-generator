import fs from 'fs';
import path from 'path';
import { ArkService, describeError, toDataUri } from './arkService.js';

/**
 * Revisión de un video ya generado. Una persona edita el texto, pide que se rehaga una pieza
 * con un comentario, compara el antes y el después y aprueba. Hasta entonces no se puede exportar.
 *
 * Cada versión de una pieza se guarda en product_N/versiones (v1 = la original), así que una
 * corrección nunca pierde lo anterior, y si la API falla se queda lo que había.
 */

export const CHECKS = ['apariencia', 'especificaciones', 'precio', 'promesa'];
const COPY_FIELDS = ['guion_voz', 'texto_escena_1', 'texto_escena_2', 'texto_escena_3', 'cta'];
const MAX_TEXT = 600;
const MAX_COMMENT = 400;

const PIECES = {
  voice: { step: 'voice', file: () => 'voice.mp3' },
  image: { step: 'images', file: (scene) => `scene_${scene}.jpg` },
  clip: { step: 'videoClip', file: () => 'clip.mp4' }
};

const fail = (code, error) => ({ ok: false, code, error });
const reviewOf = (product) => (product.review ||= { approved: false, approvedAt: null, checks: {}, staleVoice: false, staleClip: false, changes: [] });
const versionName = (file, n) => `versiones/${file.replace(/(\.\w+)$/, `_v${n}$1`)}`;

/** Lo que ve el navegador: con URLs servibles, nunca rutas del disco. */
export function publicReview(product, assetUrl) {
  const review = product.review || {};
  return {
    approved: !!review.approved,
    approvedAt: review.approvedAt || null,
    checks: review.checks || {},
    staleVoice: !!review.staleVoice,
    staleClip: !!review.staleClip,
    busy: review.busy || null,
    error: review.error || null,
    changes: (review.changes || []).map((c) => (c.target === 'copy' ? c : {
      ...c,
      antes: assetUrl(c.antes),
      despues: assetUrl(c.despues)
    }))
  };
}

export const reviewMethods = {
  /** Lote y producto listos para revisar, o el error que corresponde. */
  _forReview(batchId, index) {
    const batch = this.get(batchId);
    if (!batch) return fail(404, 'Lote no encontrado');
    const product = Number.isInteger(index) ? batch.products[index] : null;
    if (!product) return fail(404, 'Producto no encontrado');
    if (product.status !== 'completed' || !fs.existsSync(this.finalVideoPath(batch, index))) {
      return fail(409, 'Este video todavía no está generado');
    }
    if (this.reviewing.has(`${batchId}/${index}`)) return fail(409, 'Hay una corrección en curso en este video');
    return { ok: true, batch, product, key: `${batchId}/${index}` };
  },

  /** Cualquier cambio obliga a volver a revisar y aprobar. */
  _withdrawApproval(product) {
    Object.assign(reviewOf(product), { approved: false, approvedAt: null, checks: {}, error: null });
  },

  /** Une otra vez el video con las piezas actuales. */
  async _recompose(batch, product) {
    const start = Date.now();
    this._setStep(batch, product, 'composition', 'running');
    try {
      await this._compose(batch, product);
    } finally {
      this._setStep(batch, product, 'composition', 'completed', { ms: Date.now() - start });
    }
  },

  /** Edita el guion y los textos en pantalla. No llama a la API. */
  async updateCopy(batchId, index, fields) {
    const found = this._forReview(batchId, index);
    if (!found.ok) return found;
    const { batch, product, key } = found;

    const antes = { ...(product.results.copy || {}) };
    const despues = { ...antes };
    for (const field of COPY_FIELDS) {
      if (typeof fields[field] === 'string') despues[field] = fields[field].replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    }
    if (!despues.guion_voz) return fail(400, 'El guion no puede quedar vacío');
    const campos = COPY_FIELDS.filter((f) => (antes[f] || '') !== (despues[f] || ''));
    if (campos.length === 0) return { ok: true, campos };

    const review = reviewOf(product);
    this._withdrawApproval(product);
    product.results.copy = despues;
    // La voz grabada sigue diciendo el texto anterior hasta que se regenere
    if (campos.includes('guion_voz')) review.staleVoice = true;
    review.changes.push({ ts: new Date().toISOString(), target: 'copy', campos, antes, despues });

    if (campos.some((f) => f !== 'guion_voz')) {
      this.reviewing.add(key);
      review.busy = { target: 'copy' };
      try {
        await this._recompose(batch, product);
      } catch (e) {
        review.error = `No se pudo unir el video: ${e.message}`;
      } finally {
        review.busy = null;
        this.reviewing.delete(key);
      }
    }
    this.emitProduct(batch, product);
    this.emitBatch(batch);
    return { ok: true, campos };
  },

  /** Rehace una pieza con un comentario y vuelve a unir el video. Una llamada a la API. */
  regenerate(batchId, index, { target, scene, comment }, arkConfig) {
    const found = this._forReview(batchId, index);
    if (!found.ok) return found;
    const piece = Object.hasOwn(PIECES, String(target)) ? PIECES[target] : null;
    if (!piece) return fail(400, 'Indica qué regenerar: voice, image o clip');
    const n = target === 'image' ? Number(scene) : null;
    if (target === 'image' && ![1, 2, 3].includes(n)) return fail(400, 'Indica la escena: 1, 2 o 3');
    if (!arkConfig.apiKey) return fail(400, 'API key no configurada');

    const { batch, product, key } = found;
    const note = String(comment || '').replace(/\s+/g, ' ').trim().slice(0, MAX_COMMENT);
    const review = reviewOf(product);
    this.reviewing.add(key);
    review.busy = { target, scene: n };
    review.error = null;
    const before = { ...(product.steps[piece.step] || {}) };
    this._setStep(batch, product, piece.step, 'running', { detail: n ? `escena ${n}` : 'corrigiendo' });

    const ark = new ArkService(arkConfig.apiKey, arkConfig.baseUrl, { ttsSpeaker: arkConfig.ttsSpeaker, budget: this.budget });
    this._regenerate(batch, product, ark, { target, scene: n, comment: note, piece })
      .catch((e) => { review.error = describeError(e); })
      .finally(() => {
        review.busy = null;
        this.reviewing.delete(key);
        // Si falló, el paso vuelve a como estaba: la pieza anterior sigue en su sitio
        if (product.steps[piece.step]?.status === 'running') product.steps[piece.step] = before;
        this.emitProduct(batch, product);
        this.emitBatch(batch);
      });
    return { ok: true, started: true };
  },

  async _regenerate(batch, product, ark, { target, scene, comment, piece }) {
    const dir = this._productDir(batch, product);
    const file = piece.file(scene);
    const current = path.join(dir, file);
    const fresh = path.join(dir, `nuevo_${file}`);
    const log = (usage) => this._logCall(batch, usage, product, { motivo: 'revisión', ...(scene ? { escena: scene } : {}), comentario: comment });

    if (target === 'voice') {
      const r = await ark.generateVoice(product.results.copy.guion_voz, fresh, { comment });
      log(r.usage);
      if (!r.success) throw new Error(r.error);
    } else if (target === 'image') {
      const base = ark.generateScenePrompts(product, product.results.analysis)[`escena${scene}`];
      const prompt = comment
        ? `${base} Corrección pedida en la revisión: ${comment}. Respeta el color, la forma y los detalles reales del producto.`
        : base;
      const r = await ark.generateSceneImage(prompt, fresh, this._referenceFor(dir, scene));
      log(r.usage);
      if (!r.success) throw new Error(r.error);
    } else {
      const image = [3, 2, 1].map((i) => path.join(dir, `scene_${i}.jpg`)).find((f) => fs.existsSync(f));
      if (!image) throw new Error('No hay imagen para animar');
      const prompt = comment ? `${this._clipPrompt(product)}. Corrección pedida en la revisión: ${comment}` : this._clipPrompt(product);
      const created = await ark.createVideoClip(image, prompt);
      log(created.usage);
      if (!created.success) throw new Error(created.error);
      const waited = await ark.waitAndDownloadVideo(created.taskId, fresh, {
        onStatus: (status) => this._setStep(batch, product, 'videoClip', 'running', { detail: status })
      });
      if (!waited.success) throw new Error(waited.error);
      log(waited.usage);
    }

    // La pieza nueva ya está completa en disco: ahora sí se cambia, guardando las dos versiones
    const review = reviewOf(product);
    const n = review.changes.filter((c) => c.target === target && (c.scene || null) === scene).length + 1;
    const antes = versionName(file, n);
    const despues = versionName(file, n + 1);
    fs.mkdirSync(path.join(dir, 'versiones'), { recursive: true });
    if (fs.existsSync(current) && !fs.existsSync(path.join(dir, antes))) fs.copyFileSync(current, path.join(dir, antes));
    fs.copyFileSync(fresh, path.join(dir, despues));
    fs.renameSync(fresh, current);

    this._withdrawApproval(product);
    if (target === 'voice') review.staleVoice = false;
    if (target === 'image' && scene === 3) review.staleClip = true;   // el clip parte de la escena 3
    if (target === 'clip') review.staleClip = false;
    review.changes.push({ ts: new Date().toISOString(), target, scene, comment, antes, despues });
    this._setStep(batch, product, piece.step, 'completed', { detail: target === 'image' ? '3/3' : '' });
    await this._recompose(batch, product);
  },

  /** Referencia para una imagen corregida: la foto real del producto; si no hay, la escena 1. */
  _referenceFor(dir, scene) {
    const photo = this._photoFile(dir);
    if (photo) return toDataUri(fs.readFileSync(path.join(dir, photo)));
    const first = path.join(dir, 'scene_1.jpg');
    return scene > 1 && fs.existsSync(first) ? toDataUri(fs.readFileSync(first)) : null;
  },

  /** Aprueba un video (o quita la aprobación). Exige las cuatro comprobaciones. */
  approve(batchId, index, { approved = true, checks = {} }) {
    const found = this._forReview(batchId, index);
    if (!found.ok) return found;
    const { batch, product } = found;
    const review = reviewOf(product);
    if (approved) {
      const missing = CHECKS.filter((c) => checks[c] !== true);
      if (missing.length) return fail(400, `Falta comprobar: ${missing.join(', ')}`);
      if (review.staleVoice) return fail(409, 'El guion cambió: regenera la voz antes de aprobar');
      Object.assign(review, {
        approved: true,
        approvedAt: new Date().toISOString(),
        checks: Object.fromEntries(CHECKS.map((c) => [c, true])),
        error: null
      });
    } else {
      this._withdrawApproval(product);
    }
    this.emitProduct(batch, product);
    this.emitBatch(batch);
    this.writeSummary(batch);
    return { ok: true, approved: review.approved };
  },

  /** Copia los videos aprobados a output/<lote>/exportados, con un nombre legible. */
  exportApproved(batchId) {
    const batch = this.get(batchId);
    if (!batch) return fail(404, 'Lote no encontrado');
    const ready = batch.products.filter((p) => p.review?.approved && fs.existsSync(this.finalVideoPath(batch, p.index)));
    if (ready.length === 0) return fail(409, 'Todavía no hay ningún video aprobado en este lote');

    const dir = path.join(this.dirOf(batch), 'exportados');
    fs.mkdirSync(dir, { recursive: true });
    const files = ready.map((product) => {
      const name = `${product.index + 1} - ${String(product.nombre).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 80) || 'producto'}.mp4`;
      fs.copyFileSync(this.finalVideoPath(batch, product.index), path.join(dir, name));
      return { index: product.index, archivo: name };
    });
    return { ok: true, carpeta: `output/${batch.id}/exportados`, files, pendientes: batch.products.length - ready.length };
  }
};
