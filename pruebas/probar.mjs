/** Recorrido completo contra el simulador: subir, generar, editar, regenerar, comparar, aprobar y exportar. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from './ark-simulado.mjs';
import { startApp } from './servidor.mjs';

const DEMO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'demo');
const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-generator-'));
const mock = await startMock({ delay: 0.05 });
const app = await startApp({ baseUrl: mock.baseUrl, port: 4391, outputDir });
const ok = (text) => console.log(`bien  ${text}`);

async function call(route, method = 'GET', body) {
  const form = body instanceof FormData;
  const r = await fetch(app.base + route, { method, headers: body && !form ? { 'Content-Type': 'application/json' } : undefined, body: form ? body : body && JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => null) };
}
async function until(id, test, seconds = 240) {
  for (let i = 0; i < seconds * 4; i++) {
    const { data } = await call(`/api/batch/${id}`);
    if (test(data)) return data;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('se agotó la espera');
}

try {
  // Subir el CSV de demo con su foto
  const form = new FormData();
  form.append('csv', new Blob([fs.readFileSync(path.join(DEMO, 'productos-demo.csv'))]), 'productos-demo.csv');
  form.append('fotos', new Blob([fs.readFileSync(path.join(DEMO, 'taza-blanca.png'))]), 'taza-blanca.png');
  const up = await call('/api/upload', 'POST', form);
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.equal(up.data.total, 5);
  assert.deepEqual(up.data.photos.missing, []);
  assert.equal(up.data.batch.products[0].precio, '12.90 USD');
  const id = up.data.batchId;
  const P = (i) => `/api/batch/${id}/product/${i}`;
  ok('CSV de 5 productos con precio y la foto de la taza');

  assert.equal((await call(`${P(0)}/approve`, 'POST', { checks: {} })).status, 409);
  await call(`/api/batch/${id}/start`, 'POST');
  let maxRunning = 0;
  let batch = await until(id, (b) => { maxRunning = Math.max(maxRunning, b.runningProducts); return b.status === 'completed'; });
  assert.equal(batch.completedProducts, 5, app.log());
  assert.equal(maxRunning, 2);
  assert.equal(mock.calls.length, 35);
  assert.equal(batch.totalCalls, 35, 'el contador coincide con las llamadas reales');
  ok('lote generado de dos en dos: 35 llamadas, 7 por producto');

  // Nada sale sin aprobar
  assert.equal((await call(`/api/batch/${id}/download/1`)).status, 409);
  assert.equal((await call(`/api/batch/${id}/export`, 'POST')).status, 409);
  ok('sin aprobar no se puede exportar');

  // Editar el texto: 0 llamadas, y la voz queda pendiente
  const before = batch.products[1].copy;
  const guion_voz = before.guion_voz.replace(' sin cortes de audio', ' con cancelación de ruido');
  assert.equal((await call(`${P(1)}/copy`, 'PUT', { guion_voz: '' })).status, 400);
  assert.deepEqual((await call(`${P(1)}/copy`, 'PUT', { guion_voz, texto_escena_2: '30 horas de batería' })).data.campos, ['guion_voz', 'texto_escena_2']);
  let p = (await call(P(1))).data;
  assert.equal(p.review.staleVoice, true);
  assert.equal(p.review.changes[0].antes.guion_voz, before.guion_voz);
  assert.equal(mock.calls.length, 35);
  const checks = { apariencia: true, especificaciones: true, precio: true, promesa: true };
  assert.equal((await call(`${P(1)}/approve`, 'POST', { checks })).status, 409);
  ok('editar el texto no llama a la API y bloquea la aprobación hasta rehacer la voz');

  // Regenerar voz, imagen y clip con comentario
  const redo = async (body) => {
    const r = await call(`${P(1)}/regenerate`, 'POST', body);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal((await call(`${P(1)}/regenerate`, 'POST', body)).status, 409, 'una corrección a la vez');
    return (await until(id, (b) => !b.products[1].review.busy)).products[1];
  };
  const comment = 'los audífonos son negros';
  p = await redo({ target: 'voice', comment: 'tono más tranquilo' });
  assert.equal(p.review.staleVoice, false);
  p = await redo({ target: 'image', scene: 3, comment });
  assert.equal(p.review.staleClip, true);
  p = await redo({ target: 'image', scene: 3, comment: 'más cerca' });
  p = await redo({ target: 'clip', comment: 'cámara más lenta' });
  assert.equal(p.review.staleClip, false);
  assert.equal(p.review.changes.length, 5);
  const [first, second] = p.review.changes.filter((c) => c.target === 'image');
  const bytes = async (u) => Buffer.from(await (await fetch(app.base + u)).arrayBuffer());
  assert.notDeepEqual(await bytes(first.antes), await bytes(first.despues));
  assert.deepEqual(await bytes(first.despues), await bytes(second.antes));
  assert.deepEqual(await bytes(second.despues), await bytes(p.assets.sceneUrls[2]));
  assert.equal(mock.calls.length, 39);
  assert.ok(mock.calls[36].prompt.includes(comment) && mock.calls[35].prompt.includes('tono más tranquilo'));
  ok('voz, imagen y clip se rehacen con el comentario; quedan el antes y el después');

  // Si la API falla, se queda lo anterior
  mock.failNext('dola-seedream-5-5-261028');
  const kept = await bytes(p.assets.sceneUrls[0]);
  p = await redo({ target: 'image', scene: 1, comment: 'x' });
  assert.match(p.review.error, /fallo de prueba/);
  assert.equal(p.steps.images.status, 'completed');
  assert.deepEqual(await bytes(p.assets.sceneUrls[0]), kept);
  ok('si una corrección falla, se conserva la versión anterior');

  // Registro de llamadas
  const log = fs.readFileSync(path.join(outputDir, id, 'llamadas.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const real = log.filter((l) => l.step !== 'download_video');
  assert.deepEqual(real.map((l) => l.model).sort(), mock.calls.map((c) => c.model).sort());
  const review = real.filter((l) => l.motivo === 'revisión');
  assert.deepEqual(review.map((l) => l.model), ['dola-seed-audio-1-5-261128', 'dola-seedream-5-5-261028', 'dola-seedream-5-5-261028', 'seedance-1-0-pro-fast-251015', 'dola-seedream-5-5-261028']);
  assert.ok(real.every((l) => Number.isInteger(l.product) && l.nombre));
  ok(`llamadas.jsonl: ${real.length} llamadas con su modelo y su producto, ${review.length} marcadas como revisión`);

  // Aprobar y exportar; un cambio posterior retira la aprobación
  assert.equal((await call(`${P(1)}/approve`, 'POST', { checks: { precio: true } })).status, 400);
  assert.equal((await call(`${P(1)}/approve`, 'POST', { checks })).data.approved, true);
  assert.equal((await call(`${P(0)}/approve`, 'POST', { checks })).data.approved, true);
  const exported = (await call(`/api/batch/${id}/export`, 'POST')).data;
  assert.deepEqual([exported.files.length, exported.pendientes], [2, 3]);
  assert.ok(exported.files.every((f) => fs.statSync(path.join(outputDir, id, 'exportados', f.archivo)).size > 10000));
  assert.equal((await fetch(`${app.base}/api/batch/${id}/download/1`)).status, 200);
  await call(`${P(1)}/copy`, 'PUT', { cta: 'Pídelos hoy' });
  assert.equal((await call(`/api/batch/${id}/download/1`)).status, 409);
  ok('aprobar exige las cuatro comprobaciones; exporta los aprobados y un cambio retira la aprobación');
  console.log('\nTodo bien.');
} finally {
  app.stop();
  mock.close();
  await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(outputDir, { recursive: true, force: true });
}
