// La generación ocurre en el servidor. Esta página muestra el estado y se vuelve a conectar sola:
// refrescar o cerrar la pestaña no detiene nada.
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const url = (id) => `/api/batch/${encodeURIComponent(id)}`;

const PASOS = [
  ['analysis', 'Análisis'], ['copy', 'Texto'], ['voice', 'Voz'],
  ['images', 'Imágenes'], ['videoClip', 'Clip'], ['composition', 'Video']
];
const DETALLE = { queued: 'en cola', running: 'generando', succeeded: 'descargando' };
const COMPROBAR = [['apariencia', 'Apariencia'], ['especificaciones', 'Especificaciones'], ['precio', 'Precio'], ['promesa', 'Promesa']];
const PIEZAS = { copy: 'Texto', voice: 'Voz', image: 'Imagen', clip: 'Clip' };
const TEXTOS = [['texto_escena_1', 'En pantalla, escena 1'], ['texto_escena_2', 'En pantalla, escena 2'], ['texto_escena_3', 'En pantalla, escena 3'], ['cta', 'Llamado final']];

let lote = null;
let vista = 'productos';           // dentro del lote: productos | videos
let rev = null;                    // revisión abierta: { index, pieza, escena, borrador, checks }
let stream = null;
let turno = 0;                     // una navegación vieja no pisa a la nueva
let csv = null;
let fotos = [];

// ---------------------------------------------------------------- utilidades
async function api(ruta, metodo = 'GET', cuerpo) {
  const forma = cuerpo instanceof FormData;
  const r = await fetch(ruta, {
    method: metodo,
    headers: cuerpo && !forma ? { 'Content-Type': 'application/json' } : undefined,
    body: forma ? cuerpo : cuerpo && JSON.stringify(cuerpo)
  });
  const datos = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(datos?.error || `Error ${r.status}`), { status: r.status });
  return datos;
}

function mensaje(texto, tipo = '') {
  const el = document.createElement('div');
  el.className = `aviso ${tipo}`;
  el.textContent = texto;
  $('mensajes').append(el);
  setTimeout(() => el.remove(), tipo === 'rojo' ? 9000 : 4500);
}

const duracion = (ms) => {
  const s = Math.round((ms || 0) / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
};

/** Cambia el HTML solo si es distinto: así no se cortan un video, un audio ni un campo en uso. */
function pinta(el, html) {
  if (el._html === html) return false;
  el._html = html;
  el.innerHTML = html;
  return true;
}

function muestra(nombre) {
  document.querySelectorAll('.vista').forEach((v) => v.classList.toggle('activa', v.id === `v-${nombre}`));
}

// ---------------------------------------------------------------- navegación
async function ir(ruta, reemplaza = false) {
  if (location.pathname !== ruta) history[reemplaza ? 'replaceState' : 'pushState']({}, '', ruta);
  scrollTo(0, 0);
  await abre();
}

async function abre() {
  const mio = ++turno;
  const ruta = location.pathname.replace(/(.)\/$/, '$1');
  const m = ruta.match(/^\/batch\/([\w-]+)(?:\/revisar\/(\d+))?$/);
  if (!m) cierraStream();
  if (m) return abreLote(m[1], m[2] ? Number(m[2]) - 1 : null, mio);
  if (ruta === '/history') return historial();
  if (ruta === '/config') return configuracion();
  const config = await api('/api/config').catch(() => null);
  if (mio !== turno) return;
  if (config && !config.hasApiKey) return configuracion();
  muestra('subir');
  pintaZona();
  enCurso();
}

addEventListener('popstate', abre);
document.addEventListener('click', (e) => {
  const enlace = e.target.closest('[data-ir]');
  if (!enlace || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  ir(enlace.dataset.ir);
});

// ---------------------------------------------------------------- configuración
async function configuracion() {
  muestra('config');
  const c = await api('/api/config').catch(() => null);
  if (!c) return;
  $('base-url').value = c.baseUrl;
  $('config-aviso').textContent = c.hasApiKey
    ? 'Ya hay una API key guardada. Escribe otra solo si quieres reemplazarla.'
    : 'La key se queda en tu servidor: el navegador nunca la vuelve a recibir.';
}

$('config').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/config', 'POST', { apiKey: $('api-key').value.trim(), baseUrl: $('base-url').value.trim() });
    $('api-key').value = '';
    ir('/');
  } catch (err) { mensaje(err.message, 'rojo'); }
});

// ---------------------------------------------------------------- subir el CSV
const esImagen = (f) => /^image\//i.test(f.type) || /\.(jpe?g|png|webp|gif|bmp)$/i.test(f.name);

function pintaZona() {
  $('subir').disabled = !csv;
  pinta($('zona'), csv
    ? `<span class="elegido">${esc(csv.name)}</span>
       <strong>${fotos.length ? `y ${fotos.length} ${fotos.length === 1 ? 'imagen' : 'imágenes'}` : 'Listo para subir'}</strong>
       <div class="fotos">${fotos.map((f) => `<span>${esc(f.name)}</span>`).join('')}</div>
       <span class="gris">Haz clic para cambiar el archivo o añadir imágenes</span>`
    : `<strong>Arrastra aquí tu CSV<br>y sus imágenes</strong><span class="gris">o haz clic para elegir los archivos</span>`);
}

function recibe(lista) {
  const archivos = [...lista];
  const nuevo = archivos.find((f) => /\.csv$/i.test(f.name));
  if (nuevo) csv = nuevo;
  for (const f of archivos.filter((x) => x !== nuevo && esImagen(x))) fotos = [...fotos.filter((x) => x.name !== f.name), f];
  if (!csv) mensaje('Falta el archivo CSV', 'rojo');
  pintaZona();
}

$('zona').addEventListener('click', () => $('archivos').click());
$('zona').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('archivos').click(); } });
$('archivos').addEventListener('change', (e) => { recibe(e.target.files); e.target.value = ''; });
for (const tipo of ['dragenter', 'dragover', 'dragleave', 'drop']) {
  $('zona').addEventListener(tipo, (e) => {
    e.preventDefault();
    $('zona').classList.toggle('encima', tipo === 'dragenter' || tipo === 'dragover');
    if (tipo === 'drop') recibe(e.dataTransfer.files);
  });
}

$('subir').addEventListener('click', async () => {
  const datos = new FormData();
  datos.append('csv', csv);
  fotos.forEach((f) => datos.append('fotos', f));
  $('subir').disabled = true;
  try {
    const r = await api('/api/upload', 'POST', datos);
    csv = null; fotos = []; vista = 'productos';
    ir(`/batch/${r.batchId}`);
  } catch (err) { mensaje(err.message, 'rojo'); $('subir').disabled = false; }
});

async function enCurso() {
  const { batches = [] } = await api('/api/batches').catch(() => ({}));
  pinta($('en-curso'), batches.filter((b) => ['running', 'interrupted', 'stopped'].includes(b.status)).map((b) => `
    <div class="aviso amarillo fila entre" style="margin-bottom:20px">
      <span>El lote <code>${esc(b.batchId)}</code> ${{ running: 'se está generando', stopped: 'se detuvo por el tope de gasto' }[b.status] || 'quedó a medias'}: ${b.completedVideos} de ${b.totalProducts} videos</span>
      <a class="boton" href="/batch/${esc(b.batchId)}" data-ir="/batch/${esc(b.batchId)}">Abrir</a>
    </div>`).join(''));
}

// ---------------------------------------------------------------- lote en vivo
async function abreLote(id, index, mio) {
  try {
    if (lote?.batchId !== id) { lote = null; vista = 'productos'; }
    const datos = await api(url(id));
    if (mio !== turno) return;
    if (!lote && datos.status === 'completed') vista = 'videos';
    lote = datos;
  } catch (err) {
    if (mio !== turno) return;
    mensaje(err.status === 404 ? 'Ese lote no existe' : err.message, 'rojo');
    return historial();
  }
  $('flujo').href = `/flow/?batch=${encodeURIComponent(id)}`;
  try { localStorage.setItem('currentBatchId', id); } catch { /* modo privado */ }
  conecta(id);
  if (index !== null && lote.products[index]?.videoReady) {
    if (rev?.index !== index) rev = { index, pieza: 'copy', escena: 1, borrador: {}, checks: {} };
    muestra('revision');
  } else {
    rev = null;
    muestra('lote');
  }
  pintaTodo();
}

function conecta(id) {
  if (stream?.lote === id) return;
  cierraStream();
  stream = new EventSource(`${url(id)}/events`);
  stream.lote = id;
  const recibeLote = (e) => { lote = JSON.parse(e.data); pintaTodo(); };
  stream.addEventListener('state', recibeLote);
  stream.addEventListener('batch_complete', (e) => {
    lote = JSON.parse(e.data);
    vista = 'videos';
    pintaTodo();
  });
  stream.addEventListener('batch_update', (e) => { if (lote) { Object.assign(lote, JSON.parse(e.data)); pintaTodo(); } });
  stream.addEventListener('product_update', (e) => {
    const p = JSON.parse(e.data);
    if (lote?.products[p.index]) { lote.products[p.index] = p; pintaTodo(); }
  });
}

function cierraStream() { stream?.close(); stream = null; }

function pintaTodo() {
  if (!lote) return;
  if (rev) pintaRevision(); else pintaLote();
}

const dolares = (n) => n.toFixed(2).replace('.', ',');

function estadoDe(p) {
  if (p.status === 'running') return ['curso', 'Generando'];
  if (p.status === 'error') return ['error', 'Falló'];
  if (!p.videoReady) return ['', 'En espera'];
  if (p.review.busy) return ['curso', 'Corrigiendo'];
  return p.review.approved ? ['listo', 'Aprobado'] : ['revisar', 'Por revisar'];
}

function pintaLote() {
  const ps = lote.products;
  const listos = ps.filter((p) => p.videoReady).length;
  const aprobados = ps.filter((p) => p.videoReady && p.review.approved).length;
  const enProceso = ps.filter((p) => p.status === 'running').length;
  const faltan = ps.length - listos;
  const corre = lote.status === 'running';

  pinta($('lote-titulo'), lote.status === 'ready' ? `${ps.length} productos leídos` : corre ? 'Generando el lote' : lote.status === 'stopped' ? 'Lote detenido' : 'Videos del lote');
  pinta($('lote-acciones'), `
    ${listos ? `<div class="pestanas"><button data-vista="productos" class="${vista === 'productos' ? 'activa' : ''}">Pasos</button><button data-vista="videos" class="${vista === 'videos' ? 'activa' : ''}">Videos</button></div>` : ''}
    ${!corre && faltan ? `<button class="boton principal" data-generar style="min-height:68px;font-size:26px">${lote.status === 'ready' ? 'Generar lote' : ['interrupted', 'stopped'].includes(lote.status) ? 'Reanudar' : 'Reintentar los que fallaron'}</button>` : ''}
    ${aprobados ? `<button class="boton aprobar" data-exportar>Exportar ${aprobados} ${aprobados === 1 ? 'aprobado' : 'aprobados'}</button>` : ''}`);

  const avance = ps.reduce((n, p) => n + (p.videoReady ? 6 : PASOS.filter(([id]) => ['completed', 'error'].includes(p.steps?.[id]?.status)).length), 0) / (ps.length * 6 || 1);
  pinta($('lote-resumen'), lote.status === 'ready' ? '' : `
    <div><b>${listos}/${ps.length}</b>generados</div>
    ${corre ? `<div><b>${enProceso}</b>a la vez</div>` : ''}
    <div><b>${aprobados}</b>aprobados</div>
    <div><b>${lote.totalCalls || 0}</b>llamadas a la API</div>
    ${lote.startTime && lote.endTime ? `<div><b>${duracion(new Date(lote.endTime) - new Date(lote.startTime))}</b>de procesamiento</div>` : ''}
    ${lote.budget?.spent != null ? `<div title="Estimado a precio de lista, sumando todos los lotes"><b>${dolares(lote.budget.spent)}</b>USD a precio de lista (tope ${dolares(lote.budget.limit)})</div>` : ''}
    <div class="barra"><i style="width:${Math.round(avance * 100)}%"></i></div>`);

  const sinFoto = ps.filter((p) => p.photoMissing);
  pinta($('lote-avisos'), (lote.stopReason && !corre ? `
    <div class="aviso amarillo" style="margin:18px 0">${esc(lote.stopReason)}. El lote no sigue solo: sube <code>MAX_SPEND_USD</code> en el <code>.env</code>, reinicia la app y pulsa «Reanudar».</div>` : '') + (sinFoto.length && !corre ? `
    <div class="aviso amarillo fila entre" style="margin:18px 0">
      <span>No encontré ${sinFoto.map((p) => `<code>${esc(p.fotoOriginal)}</code>`).join(', ')}. Sin su imagen, el video se genera solo con el texto.</span>
      <button class="boton" data-fotos>Añadir imágenes</button></div>` : ''));

  if (vista === 'videos' && listos) {
    pinta($('lote-productos'), `<div class="videos">${ps.map((p) => {
      const [clase, texto] = estadoDe(p);
      return `<article class="video ${clase === 'listo' ? 'aprobado' : clase}">
        ${p.videoReady ? `<button class="tapa" data-revisar="${p.index}" aria-label="Revisar ${esc(p.nombre)}"><img src="${esc(p.posterUrl)}" alt=""></button>` : ''}
        <div class="pie"><div><h3>${esc(p.nombre)}</h3><span class="estado ${clase}" style="margin-top:10px">${texto}</span></div>
        ${p.videoReady ? (p.review.approved
          ? `<a class="boton aprobar" href="${esc(p.downloadUrl)}" download>Exportar</a>`
          : `<button class="boton" data-revisar="${p.index}">Revisar</button>`) : ''}</div></article>`;
    }).join('')}</div>`);
    return;
  }

  const caja = $('lote-productos');
  if (!caja.querySelector('.producto')) pinta(caja, ps.map(() => '<article></article>').join(''));
  ps.forEach((p, i) => {
    const el = caja.children[i];
    const [clase, texto] = estadoDe(p);
    el.className = `producto ${clase === 'listo' ? 'aprobado' : clase === 'error' ? 'fallo' : clase}`;
    const imagen = p.posterUrl || p.assets.sceneUrls[0] || p.fotoPreviewUrl;
    pinta(el, `
      ${imagen ? `<img class="foto" src="${esc(imagen)}" alt="">` : `<div class="foto">${p.photoMissing ? 'Falta la imagen' : 'Sin imagen'}</div>`}
      <div><div class="fila"><h3>${esc(p.nombre)}</h3>${lote.status === 'ready' ? '' : `<span class="estado ${clase}">${texto}</span>`}</div>
        ${lote.status === 'ready' ? `<p class="datos">${esc(p.caracteristicas)}</p>` : `<div class="pasos">${PASOS.map(([id, nombre]) => {
          const s = p.steps?.[id] || {};
          const c = { running: 'curso', completed: 'listo', error: 'error' }[s.status] || '';
          return `<div class="paso ${c}" title="${esc(s.error)}">${nombre}<span>${s.status === 'running' ? esc(DETALLE[s.detail] || s.detail || 'generando') : s.ms && s.status === 'completed' ? duracion(s.ms) : ''}</span></div>`;
        }).join('')}</div>`}
        ${p.error ? `<p class="fallo-texto">${esc(p.error)}</p>` : ''}
      </div>
      ${p.videoReady ? `<button class="boton ${p.review.approved ? '' : 'principal'}" data-revisar="${p.index}">${p.review.approved ? 'Abrir' : 'Revisar'}</button>` : `<span class="precio">${esc(p.precio)}</span>`}`);
  });
}

$('v-lote').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b || !lote) return;
  try {
    if (b.dataset.vista) { vista = b.dataset.vista; pintaLote(); }
    if (b.dataset.revisar) ir(`/batch/${lote.batchId}/revisar/${Number(b.dataset.revisar) + 1}`);
    if ('fotos' in b.dataset) $('fotos-lote').click();
    if ('generar' in b.dataset) { b.disabled = true; vista = 'productos'; await api(`${url(lote.batchId)}/start`, 'POST'); }
    if ('exportar' in b.dataset) await exportaLote();
  } catch (err) { b.disabled = false; mensaje(err.message, 'rojo'); }
});

async function exportaLote() {
  const r = await api(`${url(lote.batchId)}/export`, 'POST');
  mensaje(`${r.files.length} ${r.files.length === 1 ? 'video exportado' : 'videos exportados'} en ${r.carpeta}${r.pendientes ? `. ${r.pendientes} sin aprobar` : ''}`);
}

$('fotos-lote').addEventListener('change', async (e) => {
  const datos = new FormData();
  [...e.target.files].forEach((f) => datos.append('fotos', f));
  e.target.value = '';
  try {
    const r = await api(`${url(lote.batchId)}/photos`, 'POST', datos);
    lote = r.batch;
    pintaLote();
    if (r.unused.length) mensaje(`No coinciden con el CSV: ${r.unused.join(', ')}`, 'rojo');
  } catch (err) { mensaje(err.message, 'rojo'); }
});

// ---------------------------------------------------------------- revisión
const deTipo = (p, pieza, escena) => p.review.changes.filter((c) => c.target === pieza && (pieza !== 'image' || c.scene === escena));

function botonComparar(p, pieza, escena) {
  const lista = deTipo(p, pieza, escena);
  return lista.length ? `<button class="boton" data-comparar="${p.review.changes.indexOf(lista.at(-1))}">Comparar antes y después</button>` : '';
}

function pintaRevision() {
  const p = lote.products[rev.index];
  if (!p?.videoReady) return ir(`/batch/${lote.batchId}`);
  const r = p.review;
  const [clase, texto] = estadoDe(p);
  const vecino = (d) => {
    for (let i = rev.index + d; i >= 0 && i < lote.products.length; i += d) if (lote.products[i].videoReady) return i;
    return null;
  };
  const flecha = (i, t) => `<button class="boton" ${i === null ? 'disabled' : `data-ir="/batch/${lote.batchId}/revisar/${i + 1}"`}>${t}</button>`;

  pinta($('rev-titulo'), `
    <div class="fila"><h1 style="font-size:46px">${esc(p.nombre)}</h1><span class="estado ${clase}" style="font-size:24px">${texto}</span></div>
    <div class="fila" style="gap:12px">${flecha(vecino(-1), 'Anterior')}${flecha(vecino(1), 'Siguiente')}<a class="boton" href="/batch/${esc(lote.batchId)}" data-ir="/batch/${esc(lote.batchId)}">Volver al lote</a></div>`);
  pinta($('rev-video'), `<video controls playsinline preload="metadata" poster="${esc(p.posterUrl)}" src="${esc(p.previewUrl)}"></video>`);
  pinta($('rev-csv'), `${p.fotoPreviewUrl ? `<img src="${esc(p.fotoPreviewUrl)}" alt="Imagen del CSV">` : ''}
    <p><span class="gris">En tu CSV:</span> ${esc(p.caracteristicas).replace(/-/g, "\u2011")}</p><b>${esc(p.precio || 'sin precio')}</b>`);
  pinta($('rev-pestanas'), [['copy', 'Texto'], ['voice', 'Voz'], ['image', 'Imágenes'], ['clip', 'Clip']]
    .map(([id, nombre]) => `<button data-pieza="${id}" class="${rev.pieza === id ? 'activa' : ''}">${nombre}</button>`).join(''));
  if (pinta($('rev-panel'), panelDe(p))) pintaOndas($('rev-panel'));

  const checks = r.approved ? r.checks : rev.checks;
  const completas = COMPROBAR.every(([id]) => checks[id]);
  pinta($('rev-cierre'), `<div class="cierre ${r.approved ? 'aprobado' : ''}">
    ${COMPROBAR.map(([id, nombre]) => `<label class="revisa"><input type="checkbox" data-check="${id}" ${checks[id] ? 'checked' : ''} ${r.approved ? 'disabled' : ''}>${nombre}</label>`).join('')}
    ${r.approved
      ? `<span class="fila"><button class="boton plano" data-aprobar="no">Quitar aprobación</button><a class="boton aprobar" href="${esc(p.downloadUrl)}" download>Exportar video</a></span>`
      : `<button class="boton aprobar" data-aprobar="si" ${completas && !r.busy && !r.staleVoice ? '' : 'disabled'}>Aprobar para exportar</button>`}</div>`);
}

function pedido(p, etiqueta, ejemplo) {
  const ocupado = p.review.busy;
  return `<div class="pedido"><input class="campo" data-comentario maxlength="400" placeholder="${esc(ejemplo)}" ${ocupado ? 'disabled' : ''}>
    <button class="boton principal" data-regenerar ${ocupado ? 'disabled' : ''}>${ocupado ? `Corrigiendo ${PIEZAS[ocupado.target].toLowerCase()}…` : `${etiqueta} <small>1 llamada</small>`}</button></div>`;
}

function panelDe(p) {
  const r = p.review;
  const a = p.assets;
  const aviso = r.error ? `<div class="aviso rojo">No se pudo corregir: ${esc(r.error)}. Se queda la versión anterior.</div>` : '';
  if (rev.pieza === 'copy') {
    return `${aviso}
      <label><span class="etiqueta">Guion de la voz</span><textarea class="campo" rows="3" data-campo="guion_voz" maxlength="600" style="font-size:27px">${esc(p.copy?.guion_voz)}</textarea></label>
      <div class="textos">${TEXTOS.map(([id, nombre]) => `<label><span class="etiqueta">${nombre}</span><textarea class="campo" rows="2" data-campo="${id}" maxlength="80">${esc(p.copy?.[id])}</textarea></label>`).join('')}</div>
      ${r.staleVoice ? `<div class="aviso amarillo fila entre"><span>El guion cambió. La voz todavía dice el texto anterior.</span><button class="boton principal" data-regenerar="voice" ${r.busy ? 'disabled' : ''}>${r.busy ? 'Corrigiendo la voz…' : 'Regenerar la voz <small>1 llamada</small>'}</button></div>` : ''}
      <div class="fila" style="margin-top:auto"><button class="boton principal" data-guardar ${r.busy ? 'disabled' : ''}>Guardar texto <small>0 llamadas</small></button>${botonComparar(p, 'copy')}</div>`;
  }
  if (rev.pieza === 'voice') {
    return `${aviso}<p style="font-size:27px;line-height:1.4">${esc(p.copy?.guion_voz)}</p>
      ${a.voiceUrl ? `<canvas class="onda" data-audio="${esc(a.voiceUrl)}" data-color="#f2f2f2"></canvas>` : '<p class="gris">Este video salió sin voz.</p>'}
      <div class="fila">${botonComparar(p, 'voice')}</div>
      ${pedido(p, 'Regenerar la voz', '¿Qué corrijo? Por ejemplo: lee «30 h» como «treinta horas»')}`;
  }
  if (rev.pieza === 'image') {
    return `${aviso}<div class="escenas">${a.sceneUrls.map((u, i) => `<button class="escena ${rev.escena === i + 1 ? 'activa' : ''}" data-escena="${i + 1}"><img src="${esc(u)}" alt="Escena ${i + 1}"><span>Escena ${i + 1}</span></button>`).join('')}
        <div class="cambios">${p.review.changes.map((c, i) => [c, i]).filter(([c]) => c.target === 'image').reverse().map(([c, i]) => `<div class="cambio"><span><b>Escena ${c.scene}</b>${esc(c.comment || 'Otra versión')}</span><button class="boton" data-comparar="${i}">Comparar</button></div>`).join('') || '<p class="gris">Elige una escena y escribe qué está mal. La imagen anterior se guarda para comparar.</p>'}</div></div>
      ${pedido(p, `Regenerar escena ${rev.escena}`, '¿Qué corrijo? Por ejemplo: los audífonos son negros')}`;
  }
  return `${aviso}<div class="fila" style="align-items:flex-start;gap:28px">${a.clipUrl ? `<video controls muted loop playsinline src="${esc(a.clipUrl)}" style="height:336px"></video>` : '<p class="gris">Este video salió sin clip.</p>'}
      <div style="display:grid;gap:18px;justify-items:start">${r.staleClip ? '<div class="aviso amarillo">Cambiaste la escena 3 y el clip se hizo con la imagen anterior.</div>' : '<p class="gris">El clip se anima a partir de la escena 3.</p>'}${botonComparar(p, 'clip')}</div></div>
    ${pedido(p, 'Regenerar el clip', '¿Qué corrijo? Por ejemplo: cámara más lenta')}`;
}

$('v-revision').addEventListener('input', (e) => {
  if (e.target.dataset.campo) rev.borrador[e.target.dataset.campo] = e.target.value;
  if (e.target.dataset.check) { rev.checks[e.target.dataset.check] = e.target.checked; pintaRevision(); }
});

$('v-revision').addEventListener('click', async (e) => {
  const b = e.target.closest('button, canvas');
  if (!b || !lote || !rev) return;
  const d = b.dataset;
  const base = `${url(lote.batchId)}/product/${rev.index}`;
  try {
    if (d.audio) return suena(b);
    if (d.pieza) { rev.pieza = d.pieza; rev.borrador = {}; pintaRevision(); }
    if (d.escena) { rev.escena = Number(d.escena); pintaRevision(); }
    if (d.comparar) compara(lote.products[rev.index].review.changes[d.comparar]);
    if ('guardar' in d) {
      b.disabled = true;
      const r = await api(`${base}/copy`, 'PUT', rev.borrador);
      rev.borrador = {}; rev.checks = {};
      mensaje(r.campos.length ? 'Texto guardado' : 'No hay cambios en el texto');
      b.disabled = false;
    }
    if ('regenerar' in d) {
      const target = d.regenerar || rev.pieza;
      const comment = $('rev-panel').querySelector('[data-comentario]')?.value.trim() || '';
      rev.checks = {};
      await api(`${base}/regenerate`, 'POST', { target, scene: target === 'image' ? rev.escena : undefined, comment });
    }
    if (d.aprobar) await api(`${base}/approve`, 'POST', { approved: d.aprobar === 'si', checks: rev.checks });
    if (d.aprobar === 'no') rev.checks = {};
  } catch (err) { b.disabled = false; mensaje(err.message, 'rojo'); }
});

// ---------------------------------------------------------------- comparar
function marcaDiferencias(antes, despues) {
  const A = String(antes).split(' ');
  const B = String(despues).split(' ');
  let i = 0;
  while (i < A.length && i < B.length && A[i] === B[i]) i++;
  let j = 0;
  while (j < A.length - i && j < B.length - i && A.at(-1 - j) === B.at(-1 - j)) j++;
  const une = (L) => [L.slice(0, i).map(esc).join(' '), L.slice(i, L.length - j).map(esc).join(' '), L.slice(L.length - j).map(esc).join(' ')];
  return [une(A), une(B)].map(([x, y, z]) => `${x} ${y ? `<mark>${y}</mark>` : ''} ${z}`);
}

function compara(c) {
  if (!c) return;
  const lado = (cual) => {
    if (c.target === 'image') return `<img src="${esc(c[cual])}" alt="">`;
    if (c.target === 'clip') return `<video src="${esc(c[cual])}" autoplay muted loop playsinline></video>`;
    if (c.target === 'voice') return `<canvas class="onda" data-audio="${esc(c[cual])}" data-color="${cual === 'antes' ? '#ff4b5c' : '#4ade80'}"></canvas><p class="gris" style="font-size:24px">Haz clic en la onda para oírla</p>`;
    return c.campos.map((f) => `<p>${marcaDiferencias(c.antes[f] || '', c.despues[f] || '')[cual === 'antes' ? 0 : 1]}</p>`).join('');
  };
  const nota = c.comment ? `«${esc(c.comment)}»` : c.target === 'copy' ? 'Editado a mano' : 'Otra versión';
  $('comparar').innerHTML = `
    <div class="fila entre"><h2>${PIEZAS[c.target]}${c.scene ? ` · escena ${c.scene}` : ''} <span class="gris" style="font-weight:500;letter-spacing:0">${nota}</span></h2><button class="boton" data-cerrar>Cerrar</button></div>
    <div class="lados"><div class="lado"><h2>Antes</h2>${lado('antes')}</div><div class="lado"><h2>Después</h2>${lado('despues')}</div></div>`;
  $('comparar').showModal();
  pintaOndas($('comparar'));
}

$('comparar').addEventListener('click', (e) => {
  if (e.target.closest('[data-cerrar]')) return $('comparar').close();
  const onda = e.target.closest('canvas');
  if (onda) suena(onda);
});
$('comparar').addEventListener('close', () => { calla(); $('comparar').innerHTML = ''; });

// ---------------------------------------------------------------- onda real de la voz
const audio = new Audio();
let sonando = null;
const picos = new Map();

function calla() { audio.pause(); sonando = null; }

function suena(lienzo) {
  if (sonando === lienzo && !audio.paused) { audio.pause(); return; }
  if (sonando !== lienzo) { audio.src = lienzo.dataset.audio; sonando = lienzo; }
  audio.play().catch(() => {});
  const cuadro = () => {
    if (sonando !== lienzo || !lienzo.isConnected) { if (!lienzo.isConnected) calla(); return dibuja(lienzo, 0); }
    dibuja(lienzo, audio.currentTime / (audio.duration || 1));
    if (!audio.paused) requestAnimationFrame(cuadro);
  };
  requestAnimationFrame(cuadro);
}

function dibuja(lienzo, avance) {
  const datos = picos.get(lienzo.dataset.audio);
  if (!datos) return;
  const w = lienzo.width = lienzo.clientWidth * devicePixelRatio;
  const h = lienzo.height = lienzo.clientHeight * devicePixelRatio;
  const g = lienzo.getContext('2d');
  const paso = w / datos.length;
  datos.forEach((v, i) => {
    g.fillStyle = lienzo.dataset.color;
    g.globalAlpha = !avance || i / datos.length < avance ? 1 : .35;
    const alto = Math.max(4, v * h * .86);
    g.fillRect(i * paso + paso * .2, (h - alto) / 2, paso * .6, alto);
  });
}

async function pintaOndas(caja) {
  for (const lienzo of caja.querySelectorAll('canvas[data-audio]')) {
    const ruta = lienzo.dataset.audio;
    if (!picos.has(ruta)) {
      try {
        const bytes = await (await fetch(ruta)).arrayBuffer();
        const pcm = (await new OfflineAudioContext(1, 1, 22050).decodeAudioData(bytes)).getChannelData(0);
        const n = 150;
        const lista = Array.from({ length: n }, (_, i) => {
          let max = 0;
          for (let k = Math.floor(i * pcm.length / n); k < (i + 1) * pcm.length / n; k++) max = Math.max(max, Math.abs(pcm[k] || 0));
          return max;
        });
        const techo = Math.max(...lista) || 1;
        picos.set(ruta, lista.map((v) => v / techo));
      } catch { continue; }
    }
    dibuja(lienzo, 0);
  }
}

// ---------------------------------------------------------------- historial
async function historial() {
  muestra('historial');
  try {
    const { batches } = await api('/api/batches');
    pinta($('historial'), batches.map((b) => {
      const corre = b.status === 'running';
      return `<article class="lote"><div><h3>Lote <code>${esc(b.batchId)}</code></h3>
        <p class="gris">${new Date(b.createdAt).toLocaleString('es', { dateStyle: 'long', timeStyle: 'short' })} · ${b.completedVideos} de ${b.totalProducts} videos · ${b.approvedProducts || 0} aprobados · ${b.totalCalls || 0} llamadas</p></div>
        <a class="boton" href="/batch/${esc(b.batchId)}" data-ir="/batch/${esc(b.batchId)}">Abrir</a>
        <button class="boton plano" data-borrar="${esc(b.batchId)}" data-videos="${b.completedVideos}" ${corre ? 'disabled' : ''}>Borrar</button></article>`;
    }).join('') || '<div class="aviso">Todavía no hay lotes.</div>');
  } catch (err) { mensaje(err.message, 'rojo'); }
}

$('historial').addEventListener('click', (e) => {
  const b = e.target.closest('[data-borrar]');
  if (!b) return;
  $('borrar').innerHTML = `<h2>¿Borrar el lote ${esc(b.dataset.borrar)}?</h2>
    <p style="margin:18px 0 26px">Se eliminan sus ${esc(b.dataset.videos)} videos y todos sus archivos. No se puede deshacer.</p>
    <div class="fila" style="justify-content:flex-end"><button class="boton" data-no>Cancelar</button><button class="boton" style="border-color:var(--rojo);color:var(--rojo)" data-si="${esc(b.dataset.borrar)}">Borrar</button></div>`;
  $('borrar').showModal();
});

$('borrar').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  $('borrar').close();
  if (!b.dataset.si) return;
  try {
    await api(url(b.dataset.si), 'DELETE');
    try { if (localStorage.getItem('currentBatchId') === b.dataset.si) localStorage.removeItem('currentBatchId'); } catch { /* modo privado */ }
    historial();
  } catch (err) { mensaje(err.message, 'rojo'); }
});

abre();
