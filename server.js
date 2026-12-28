import express from 'express';
import multer from 'multer';
import dotenv from 'dotenv';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { v4 as uuidv4 } from 'uuid';
import { BatchManager } from './services/batchManager.js';
import { checkFfmpeg } from './services/videoComposer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });

const app = express();
const PORT = Number(process.env.PORT) || 3000;
// Por defecto solo escucha en este equipo: la API no tiene login y gasta saldo de ModelArk.
// Para abrirla a la red local: HOST=0.0.0.0 en el .env
const HOST = process.env.HOST || '127.0.0.1';
const DEFAULT_BASE_URL = 'https://ark.ap-southeast.bytepluses.com/api/v3';
const OUTPUT_DIR = path.resolve(__dirname, process.env.OUTPUT_DIR || 'output');

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

const manager = new BatchManager({ outputDir: OUTPUT_DIR, rootDir: __dirname });

const arkConfig = () => ({
  apiKey: process.env.ARK_API_KEY,
  baseUrl: process.env.ARK_BASE_URL || DEFAULT_BASE_URL,
  ttsSpeaker: process.env.ARK_TTS_SPEAKER || null
});

// Middleware
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/output', express.static(OUTPUT_DIR, { dotfiles: 'deny' }));

// El CSV y sus imágenes se procesan en memoria (sin archivos temporales en uploads/)
const MAX_CSV_BYTES = 5 * 1024 * 1024;
const MAX_UPLOAD_PHOTOS = 100;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: MAX_UPLOAD_PHOTOS + 1 },
  fileFilter: (req, file, cb) => {
    if (file.fieldname !== 'csv') return cb(null, true);   // las imágenes se validan por su contenido
    const ok = /\.csv$/i.test(file.originalname) || /csv|excel|text\/plain/i.test(file.mimetype);
    cb(ok ? null : new Error('El archivo debe ser un CSV (.csv)'), ok);
  }
});

function uploadErrorMessage(error) {
  switch (error.code) {
    case 'LIMIT_FILE_SIZE': return `${error.field === 'csv' ? 'El CSV' : 'Una de las imágenes'} supera 10 MB`;
    case 'LIMIT_FILE_COUNT': return `Demasiados archivos: como máximo ${MAX_UPLOAD_PHOTOS} imágenes por subida`;
    case 'LIMIT_UNEXPECTED_FILE': return `Campo de archivo inesperado: ${error.field}`;
    default: return error.message;
  }
}

/** Busboy entrega los nombres de archivo como latin1: se recupera el UTF-8 (cámara.jpg). */
function uploadedName(file) {
  const fixed = Buffer.from(file.originalname, 'latin1').toString('utf8');
  return fixed.includes('\uFFFD') ? file.originalname : fixed;
}

const photosFromUpload = (files = []) => files.map(f => ({ name: uploadedName(f), buffer: f.buffer }));

// ============================================
// CSV
// ============================================

/** Decodifica el CSV como UTF-8 y, si no lo es (Excel en Windows), como Windows-1252. */
function decodeCsv(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

/** Excel en español exporta con ";" como separador. */
function detectSeparator(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const count = (ch) => firstLine.split(ch).length - 1;
  if (count(';') > count(',')) return ';';
  if (count('\t') > count(',')) return '\t';
  return ',';
}

// Columnas con un formato reconocible: sirven para saber si una fila quedó desplazada
const TYPED_COLUMNS = [
  [k => k.startsWith('precio') || k === 'price' || k === 'stock' || k === 'id' || k === 'cantidad',
    v => /^\D{0,4}\d[\d.,\s]*\D{0,4}$/.test(v)],
  [k => k.startsWith('foto') || k.startsWith('imagen') || k === 'image' || k === 'photo',
    v => /^https?:\/\/\S+$/i.test(v) || /\.(jpe?g|png|webp|gif|bmp|avif|heic)$/i.test(v)],
];

function rowScore(keys, cells) {
  let score = 0;
  keys.forEach((k, i) => {
    const v = (cells[i] || '').trim();
    const column = TYPED_COLUMNS.find(([matches]) => matches(k));
    if (v && column) score += column[1](v) ? 1 : -1;
  });
  return score;
}

/**
 * Una fila con más celdas que columnas casi siempre es un texto con comas sin comillas
 * (Raspberry Pi 5 con 8GB RAM, procesador...). Se vuelven a unir las celdas sobrantes
 * en la columna donde la fila encaja mejor (precio numérico, foto con extensión de imagen),
 * para que precio y foto no queden desplazados.
 */
function realignRow(cells, keys, separator) {
  const extra = cells.length - keys.length;
  if (extra <= 0) return cells;
  const freeText = keys.findIndex(k => k.startsWith('descrip') || k.startsWith('caracter') || k.includes('feature'));
  let best = null;
  for (let c = 0; c < keys.length; c++) {
    const row = [...cells.slice(0, c), cells.slice(c, c + extra + 1).join(separator), ...cells.slice(c + extra + 1)];
    const score = rowScore(keys, row) + (c === freeText ? 0.5 : 0);
    if (!best || score > best.score) best = { score, row };
  }
  return best.row;
}

function normalizeHeader(key) {
  return key.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * Lector CSV tolerante: las comillas solo son especiales al inicio de un campo,
 * así que valores como  Pantalla 1.4"  (pulgadas) no rompen la fila.
 * Soporta campos entre comillas con separadores, saltos de línea y "" escapadas.
 */
function parseCsvRows(text, separator) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let fieldStart = true;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += c;
      }
      continue;
    }
    if (fieldStart && c === '"') { inQuotes = true; fieldStart = false; continue; }
    if (c === separator) { row.push(field); field = ''; fieldStart = true; continue; }
    if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row);
      row = []; field = ''; fieldStart = true;
      continue;
    }
    field += c;
    fieldStart = false;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(v => v.trim() !== ''));
}

function parseProductsCsv(buffer) {
  const text = decodeCsv(buffer);
  const separator = detectSeparator(text);
  const [headerRow, ...dataRows] = parseCsvRows(text, separator);
  if (!headerRow) return [];

  const keys = headerRow.map(normalizeHeader);
  const products = [];

  for (const rawCells of dataRows) {
    const cells = realignRow(rawCells, keys, separator);
    const product = { nombre: '', caracteristicas: '', precio: '', foto: '' };
    keys.forEach((k, i) => {
      const value = (cells[i] || '').trim();
      if (!value) return;
      if (k.startsWith('nombre') || k === 'name' || k === 'producto') product.nombre ||= value;
      else if (k.startsWith('caracter') || k.includes('feature') || k.startsWith('descrip')) product.caracteristicas ||= value;
      else if (k.startsWith('precio') || k === 'price') product.precio ||= value;
      else if (k.startsWith('foto') || k.startsWith('imagen') || k === 'image' || k === 'photo') product.foto ||= value;
    });
    if (product.nombre || product.caracteristicas) {
      product.nombre ||= 'Producto sin nombre';
      products.push(product);
    }
  }
  return products;
}

// ============================================
// RUTAS
// ============================================

// Historial de lotes
app.get('/api/batches', (req, res) => {
  const batches = manager.list();
  res.json({ total: batches.length, batches });
});

// ¿Hay API key configurada?
app.get('/api/config', (req, res) => {
  res.json({
    hasApiKey: !!process.env.ARK_API_KEY,
    baseUrl: process.env.ARK_BASE_URL || DEFAULT_BASE_URL,
    budget: manager.budget.toPublic()
  });
});

// Guardar API key en .env
app.post('/api/config', (req, res) => {
  const apiKey = String(req.body?.apiKey || '').trim();
  const baseUrl = String(req.body?.baseUrl || '').trim();

  if (!apiKey) return res.status(400).json({ error: 'API key es requerida' });
  if (/\s/.test(apiKey)) return res.status(400).json({ error: 'La API key no puede contener espacios ni saltos de línea' });
  if (baseUrl && (!/^https?:\/\/\S+$/i.test(baseUrl))) {
    return res.status(400).json({ error: 'Base URL inválida (debe empezar por https://)' });
  }

  const envPath = path.join(__dirname, '.env');
  let envContent = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';

  // Se usa una función como reemplazo para que "$&", "$1"... de la key no se interpreten
  const setVar = (name, value) => {
    const regex = new RegExp(`^${name}=.*$`, 'm');
    if (regex.test(envContent)) {
      envContent = envContent.replace(regex, () => `${name}=${value}`);
    } else {
      envContent = `${envContent.replace(/\s*$/, '')}\n${name}=${value}\n`.replace(/^\n/, '');
    }
  };

  setVar('ARK_API_KEY', apiKey);
  if (baseUrl) setVar('ARK_BASE_URL', baseUrl);

  try {
    fs.writeFileSync(envPath, envContent);
  } catch (e) {
    return res.status(500).json({ error: `No se pudo guardar .env: ${e.message}` });
  }

  process.env.ARK_API_KEY = apiKey;
  if (baseUrl) process.env.ARK_BASE_URL = baseUrl;

  res.json({ success: true });
});

// Subir CSV (y, opcionalmente, las imágenes que nombra su columna foto) → crea un lote en estado "ready"
app.post('/api/upload', (req, res) => {
  upload.fields([{ name: 'csv', maxCount: 1 }, { name: 'fotos', maxCount: MAX_UPLOAD_PHOTOS }])(req, res, async (uploadError) => {
    if (uploadError) return res.status(400).json({ error: uploadErrorMessage(uploadError) });
    const csvFile = req.files?.csv?.[0];
    if (!csvFile) return res.status(400).json({ error: 'No se recibió ningún archivo CSV (campo "csv")' });
    if (csvFile.size > MAX_CSV_BYTES) return res.status(400).json({ error: 'El CSV supera 5 MB' });

    try {
      const products = parseProductsCsv(csvFile.buffer);
      if (products.length === 0) {
        return res.status(400).json({
          error: 'No se encontraron productos en el CSV. Revisa que tenga las columnas nombre, características, precio, foto.'
        });
      }

      const batch = manager.create(uuidv4().substring(0, 8), products);
      // Las imágenes se copian al lote: así se previsualizan ya y no dependen de dónde estaban
      const photos = manager.attachPhotos(batch, photosFromUpload(req.files?.fotos));
      res.json({ batchId: batch.id, total: products.length, photos, batch: manager.toPublic(batch) });
    } catch (error) {
      res.status(400).json({ error: `No se pudo leer el CSV: ${error.message}` });
    }
  });
});

// Estado completo de un lote (lo usa el frontend al refrescar la página)
app.get('/api/batch/:batchId', (req, res) => {
  const batch = manager.get(req.params.batchId);
  if (!batch) return res.status(404).json({ error: 'Lote no encontrado' });
  // Si faltaba alguna foto, se vuelve a buscar (quizá se copió después a una de las carpetas)
  if (!manager.active.has(batch.id) && batch.status !== 'completed') manager.attachPhotos(batch);
  res.json(manager.toPublic(batch));
});

// Iniciar / reanudar / reintentar un lote (solo procesa los productos sin video)
app.post('/api/batch/:batchId/start', (req, res) => {
  const result = manager.start(req.params.batchId, arkConfig());
  if (!result.ok) return res.status(result.code || 400).json({ error: result.error });
  res.json(result);
});

// Añadir a un lote las imágenes que faltaban (se emparejan por nombre con la columna foto)
app.post('/api/batch/:batchId/photos', (req, res) => {
  upload.fields([{ name: 'fotos', maxCount: MAX_UPLOAD_PHOTOS }])(req, res, (uploadError) => {
    if (uploadError) return res.status(400).json({ error: uploadErrorMessage(uploadError) });
    const batch = manager.get(req.params.batchId);
    if (!batch) return res.status(404).json({ error: 'Lote no encontrado' });
    if (manager.active.has(batch.id)) {
      return res.status(409).json({ error: 'El lote se está generando: espera a que termine para añadir imágenes' });
    }
    const photos = photosFromUpload(req.files?.fotos);
    if (photos.length === 0) return res.status(400).json({ error: 'No se recibió ninguna imagen (campo "fotos")' });

    const result = manager.attachPhotos(batch, photos);
    manager.emit(batch, 'state', manager.toPublic(batch));
    res.json({ ...result, batch: manager.toPublic(batch) });
  });
});

// Borrar un lote con todos sus archivos (no se puede mientras se genera)
app.delete('/api/batch/:batchId', (req, res) => {
  const result = manager.remove(req.params.batchId);
  if (!result.ok) return res.status(result.code).json({ error: result.error });
  res.json({ ok: true });
});

// SSE: actualizaciones en vivo. Desconectarse NO detiene la generación.
app.get('/api/batch/:batchId/events', (req, res) => {
  const batch = manager.get(req.params.batchId);
  if (!batch) return res.status(404).json({ error: 'Lote no encontrado' });
  manager.subscribe(batch, req, res);
});

// Detalle de un producto
app.get('/api/batch/:batchId/product/:index', (req, res) => {
  const batch = manager.get(req.params.batchId);
  if (!batch) return res.status(404).json({ error: 'Lote no encontrado' });
  const product = batch.products[Number.parseInt(req.params.index, 10)];
  if (!product) return res.status(404).json({ error: 'Producto no encontrado' });
  res.json({ ...manager.publicProduct(batch, product), results: product.results });
});

// ---- Revisión: nada se exporta sin que una persona lo apruebe ----
const reviewRoute = (action) => async (req, res) => {
  try {
    const result = await action(req.params.batchId, Number.parseInt(req.params.index, 10), req.body || {});
    if (!result.ok) return res.status(result.code || 400).json({ error: result.error });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Editar el guion y los textos en pantalla (0 llamadas a la API)
app.put('/api/batch/:batchId/product/:index/copy', reviewRoute((id, i, body) => manager.updateCopy(id, i, body)));
// Regenerar la voz, una imagen o el clip con un comentario (1 llamada). Responde al momento; el avance llega por SSE
app.post('/api/batch/:batchId/product/:index/regenerate', reviewRoute((id, i, body) => manager.regenerate(id, i, body, arkConfig())));
// Aprobar (o quitar la aprobación)
app.post('/api/batch/:batchId/product/:index/approve', reviewRoute((id, i, body) => manager.approve(id, i, body)));
// Copiar los videos aprobados a output/<lote>/exportados
app.post('/api/batch/:batchId/export', reviewRoute((id) => manager.exportApproved(id)));

// Descargar el video final de un producto (solo si está aprobado)
app.get('/api/batch/:batchId/download/:index', (req, res) => {
  const batch = manager.get(req.params.batchId);
  if (!batch) return res.status(404).json({ error: 'Lote no encontrado' });

  const index = Number.parseInt(req.params.index, 10);
  const product = Number.isInteger(index) ? batch.products[index] : null;
  if (!product) return res.status(404).json({ error: 'Producto no encontrado' });

  const videoPath = manager.finalVideoPath(batch, index);
  if (!fs.existsSync(videoPath)) {
    return res.status(404).json({ error: 'El video de este producto todavía no está generado' });
  }
  if (!product.review?.approved) {
    return res.status(409).json({ error: 'Falta aprobar este video: revísalo antes de exportarlo' });
  }

  // Nombre legible: versión ASCII para navegadores antiguos + filename* en UTF-8 (conserva tildes y ñ)
  const baseName = (product.nombre || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || `producto_${index + 1}`;
  const fileName = `${index + 1} - ${baseName}.mp4`;
  const asciiName = fileName.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e]/g, '_');
  const utf8Name = encodeURIComponent(fileName).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

  res.sendFile(videoPath, {
    headers: { 'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${utf8Name}` }
  }, (err) => {
    if (err && !res.headersSent) {
      res.status(500).json({ error: 'Error al descargar el video' });
    }
  });
});

// Galería / resultados de un lote
app.get('/api/batch/:batchId/results', (req, res) => {
  const batch = manager.get(req.params.batchId);
  if (!batch) return res.status(404).json({ error: 'Lote no encontrado' });

  const data = manager.toPublic(batch);
  res.json({
    batchId: batch.id,
    status: batch.status,
    videos: data.products.map(p => ({
      index: p.index,
      nombre: p.nombre,
      status: p.status,
      error: p.error,
      exists: p.videoReady,
      videoUrl: p.downloadUrl,
      directUrl: p.previewUrl
    })),
    resumen: {
      totalProducts: data.totalProducts,
      completedProducts: data.completedProducts,
      failedProducts: data.failedProducts,
      totalCalls: batch.totalCalls || 0,
      totalTime: batch.startTime && batch.endTime ? new Date(batch.endTime) - new Date(batch.startTime) : 0
    }
  });
});

// Rutas /api desconocidas → 404 JSON (no el index.html)
app.use('/api', (req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

// ============================================
// SPA (URLs amigables: /history, /batch/xxx)
// ============================================
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/output/') || req.path.includes('.')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ============================================
// INICIAR SERVIDOR
// ============================================

console.log('\n📂 Cargando historial de lotes...');
const { loaded, interrupted } = manager.loadAll();
console.log(`📊 Historial cargado: ${loaded} lote(s)`);

const ffmpegVersion = await checkFfmpeg();
if (!ffmpegVersion) {
  console.warn('⚠️  ffmpeg no está en el PATH: no se podrá componer el video final.');
}

/**
 * ¿Hay otro proceso escuchando ya en este puerto? En Windows, una copia vieja en 0.0.0.0/::
 * no impide escuchar en 127.0.0.1, y el navegador manda "localhost" (::1) a la vieja.
 */
function portInUse(port) {
  const probe = (host) => new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (inUse) => { socket.destroy(); resolve(inUse); };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
  return Promise.all(['127.0.0.1', '::1'].map(probe)).then((r) => r.some(Boolean));
}

function portBusyExit() {
  console.error(`\n❌ Ya hay otro servidor escuchando en el puerto ${PORT} (¿una copia anterior de esta app?).`);
  console.error(`   Ciérralo antes de arrancar este, o elige otro puerto con PORT en el .env.\n`);
  process.exit(1);
}

if (await portInUse(PORT)) portBusyExit();

const server = app.listen(PORT, HOST, () => {
  const shownHost = HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST;
  console.log(`\n========================================`);
  console.log(`  Generador de Videos Promocionales`);
  console.log(`========================================`);
  console.log(`\n👉 Servidor corriendo en: http://${shownHost}:${PORT}`);
  console.log(`   ffmpeg: ${ffmpegVersion || 'NO encontrado'}`);
  console.log(`\n========================================\n`);

  // Reanudar automáticamente los lotes que se cortaron por un reinicio del servidor
  if (interrupted.length > 0) {
    if (!process.env.ARK_API_KEY) {
      console.warn(`⚠️  Hay ${interrupted.length} lote(s) interrumpido(s), pero no hay API key: reanúdalos desde la web.`);
    } else {
      for (const batchId of interrupted) {
        const result = manager.start(batchId, arkConfig());
        console.log(`🔁 Reanudando lote interrumpido ${batchId}: ${result.ok ? 'ok' : result.error}`);
      }
    }
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') portBusyExit();
  throw err;
});
