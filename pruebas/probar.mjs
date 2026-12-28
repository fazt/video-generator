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
let app = await startApp({ baseUrl: mock.baseUrl, port: 4391, outputDir });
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
  // Subir el CSV de demo con su imagen
  const upload = () => {
    const form = new FormData();
    form.append('csv', new Blob([fs.readFileSync(path.join(DEMO, 'productos-demo.csv'))]), 'productos-demo.csv');
    form.append('fotos', new Blob([fs.readFileSync(path.join(DEMO, 'taza-blanca.png'))]), 'taza-blanca.png');
    return call('/api/upload', 'POST', form);
  };
  const up = await upload();
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.equal(up.data.total, 5);
  assert.deepEqual(up.data.photos.missing, []);
  assert.equal(up.data.batch.products[0].precio, '12.90 USD');
  const id = up.data.batchId;
  const P = (i) => `/api/batch/${id}/product/${i}`;
  ok('CSV de 5 productos con precio y la imagen de la taza');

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

  // Reintentos: como máximo uno por paso
  const image = 'dola-seedream-5-5-261028';
  const spent = async () => (await call('/api/config')).data.budget.spent;
  let [n, usd] = [mock.calls.length, await spent()];
  mock.failNext(image, { times: 1, status: 503 });
  p = await redo({ target: 'image', scene: 1, comment: 'x' });
  assert.equal(p.review.error, null);
  assert.equal(mock.calls.length - n, 2, 'falla una vez y se reintenta una vez');
  n = mock.calls.length;
  mock.failNext(image, { times: 9, status: 503 });
  p = await redo({ target: 'image', scene: 1, comment: 'x' });
  assert.match(p.review.error, /503/);
  assert.equal(mock.calls.length - n, 2, 'no insiste más de una vez');
  mock.failNext(null);
  assert.equal((await spent() - usd).toFixed(4), '0.0350', 'solo cuenta la imagen que salió, no los tres rechazos');
  ok('un paso que falla se reintenta una sola vez');

  // El gasto acumulado es la suma de lo anotado en cada llamada
  const costs = (batchId) => fs.readFileSync(path.join(outputDir, batchId, 'llamadas.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).reduce((s, l) => s + (l.usd_lista || 0), 0);
  usd = await spent();
  assert.ok(Math.abs(usd - costs(id)) < 1e-4, `${usd} frente a ${costs(id)}`);
  ok(`gasto acumulado: ${usd.toFixed(2)} USD a precio de lista, igual a la suma de llamadas.jsonl`);

  // Tope: queda para dos videos y dos correcciones. Lo ya gastado sigue contando al reiniciar la app
  const restart = async (maxSpend) => {
    app.stop();
    await new Promise((r) => setTimeout(r, 800));
    app = await startApp({ baseUrl: mock.baseUrl, port: 4391, outputDir, maxSpend });
  };
  const limit = usd + 0.6;
  await restart(limit);
  assert.equal(await spent(), usd);
  const capped = (await upload()).data.batchId;
  n = mock.calls.length;
  await call(`/api/batch/${capped}/start`, 'POST');
  batch = await until(capped, (b) => b.status !== 'running');
  assert.equal(batch.status, 'stopped');
  assert.match(batch.stopReason, /Tope de gasto/);
  assert.equal(batch.completedProducts, 2);
  assert.equal(batch.failedProducts, 0);
  assert.equal(mock.calls.length - n, 14);
  assert.ok(await spent() <= limit);
  n = mock.calls.length;
  await new Promise((r) => setTimeout(r, 4000));
  assert.equal(mock.calls.length, n, 'no sigue solo');
  assert.equal((await call(`/api/batch/${capped}/start`, 'POST')).status, 409);
  assert.equal(mock.calls.length, n);
  ok('al llegar al tope el lote se detiene con 2 videos terminados, avisa y no reintenta');

  const fix = async () => {
    await call(`/api/batch/${capped}/product/0/regenerate`, 'POST', { target: 'image', scene: 2, comment: 'x' });
    return (await until(capped, (b) => !b.products[0].review.busy)).products[0].review;
  };
  let review2 = await fix();
  while (!review2.error) review2 = await fix();
  assert.match(review2.error, /Tope de gasto/);
  assert.ok(mock.calls.length - n >= 1 && await spent() <= limit);
  n = mock.calls.length;
  await fix();
  assert.equal(mock.calls.length, n);
  ok('una corrección que no cabe en el tope no llama a la API');

  // Tras reiniciar tampoco sigue solo; con un tope mayor se reanuda a mano y solo hace lo que falta
  await restart(limit + 2);
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(mock.calls.length, n);
  assert.equal((await call(`/api/batch/${capped}`)).data.status, 'stopped');
  await call(`/api/batch/${capped}/start`, 'POST');
  batch = await until(capped, (b) => b.status === 'completed');
  assert.equal(batch.completedProducts, 5);
  assert.equal(mock.calls.length - n, 21);
  ok('con un tope mayor se reanuda a mano y termina los 3 que faltaban');

  // Dos lotes a la vez: el tope se comprueba también en cada llamada, y las piezas ya pagadas se conservan
  usd = await spent();
  await restart(usd + 0.35);
  const pair = [(await upload()).data.batchId, (await upload()).data.batchId];
  n = mock.calls.length;
  await Promise.all(pair.map((b) => call(`/api/batch/${b}/start`, 'POST')));
  const ended = await Promise.all(pair.map((b) => until(b, (x) => x.status !== 'running')));
  assert.ok(ended.every((b) => b.status === 'stopped' && b.failedProducts === 0));
  assert.ok(await spent() <= usd + 0.35, `${await spent()}`);
  assert.ok(ended.some((b) => b.products[0].status === 'pending' && b.products[0].assets.sceneUrls.length));
  ok(`dos lotes a la vez tampoco lo pasan: ${(await spent() - usd).toFixed(2)} de 0.35 USD`);

  // Si el archivo del gasto se daña, no se adivina: se bloquea
  fs.writeFileSync(path.join(outputDir, 'gasto.json'), '{roto');
  n = mock.calls.length;
  const blocked = await call(`/api/batch/${pair[0]}/start`, 'POST');
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /No puedo leer/);
  assert.equal(mock.calls.length, n);
  ok('con el archivo del gasto dañado no se hace ninguna llamada');
  console.log('\nTodo bien.');
} finally {
  app.stop();
  mock.close();
  await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(outputDir, { recursive: true, force: true });
}
