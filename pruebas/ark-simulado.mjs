/**
 * Imitación local de la API de ModelArk para probar la app sin gastar saldo.
 * Todo lo que devuelve lleva la palabra SIMULADO encima: no sirve como resultado de los modelos.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FONT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'fonts', 'Geist-Bold.ttf');
const COLORS = ['0x3b2a6b', '0x7a3b1e', '0x1e5b52', '0x6b5a1e', '0x5b1e35', '0x1e3b6b', '0x2f5b1e', '0x444444'];
export const TEST_KEY = 'clave-de-prueba-local';

function ffmpeg(cwd, args) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { cwd, windowsHide: true });
  if (r.status !== 0) throw new Error(String(r.stderr));
}

const label = (text, size, y) => `drawtext=fontfile=f.ttf:text='${text}':fontsize=${size}:fontcolor=white:x=(w-text_w)/2:y=${y}`;

export async function startMock({ port = 0, delay = 1 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ark-simulado-'));
  fs.copyFileSync(FONT, path.join(dir, 'f.ttf'));
  const calls = [];
  const tasks = new Map();
  let failure = null; // { model, times, status }
  let images = 0;

  // El clip y la voz se hacen una vez; cada imagen, al pedirla, con su número para distinguirlas
  ffmpeg(dir, ['-f', 'lavfi', '-i', 'color=0x1e3b6b:s=720x1280:r=24:d=5', '-vf', `drawgrid=w=90:h=90:t=2:c=white@0.25,${label('CLIP SIMULADO', 72, '600-40*t')}`, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', 'clip.mp4']);
  ffmpeg(dir, ['-f', 'lavfi', '-i', "aevalsrc='0.35*sin(2*PI*(160+30*sin(5*t))*t)*(0.55+0.45*sin(9*t))*between(mod(t,2.1),0,1.8)':d=8:s=44100", '-b:a', '96k', 'voz.mp3']);

  const wait = (s) => new Promise((r) => setTimeout(r, s * 1000 * delay));
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const fileUrl = (name) => `http://127.0.0.1:${server.address().port}/archivos/${name}`;
    if (url.pathname.startsWith('/archivos/')) {
      const file = path.join(dir, path.basename(url.pathname));
      return fs.existsSync(file) ? fs.createReadStream(file).pipe(res) : json(404, {});
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    const route = url.pathname.replace('/api/v3', '');
    if (req.headers.authorization !== `Bearer ${TEST_KEY}`) return json(401, { error: { code: 'Auth', message: 'key de prueba incorrecta' } });

    if (req.method === 'GET' && route.startsWith('/contents/generations/tasks/')) {
      const age = (Date.now() - tasks.get(route.split('/').pop())) / 1000 / (delay || 0.01);
      return json(200, age < 1 ? { status: 'queued' } : age < 6 ? { status: 'running' }
        : { status: 'succeeded', content: { video_url: fileUrl('clip.mp4') }, usage: { completion_tokens: 104000 } });
    }

    const prompt = body.prompt || body.content?.[0]?.text || JSON.stringify(body.messages || '');
    calls.push({ route, model: body.model, prompt, reference: !!body.image || !!body.content?.[1] });
    if (failure?.model === body.model && failure.times-- > 0) { await wait(1); return json(failure.status, { error: { code: 'Simulado', message: 'fallo de prueba' } }); }

    if (route === '/chat/completions') {
      await wait(3);
      const isCopy = /guion_voz/.test(prompt);
      const nombre = /video promocional VERTICAL de ([^.]+)\./.exec(prompt)?.[1] || /Nombre: ([^\\\n]+)/.exec(prompt)?.[1] || 'Producto';
      const data = isCopy
        ? { guion_voz: `Texto simulado para ${nombre}. Disfruta sin cortes de audio todo el día. Llévalo hoy por 49.90 USD.`, texto_escena_1: nombre.slice(0, 40), texto_escena_2: 'Texto simulado', texto_escena_3: 'Precio simulado', cta: 'Pídelo hoy' }
        : { puntos_fuertes: ['Punto simulado 1', 'Punto simulado 2'], beneficios: ['Beneficio simulado'], publico_objetivo: 'Público simulado', tono_recomendado: 'práctico' };
      return json(200, { choices: [{ message: { content: JSON.stringify(data) } }], usage: { prompt_tokens: 400, completion_tokens: 150, total_tokens: 550 } });
    }
    if (route === '/contents/generations') { await wait(4); return json(200, { content: { audios: [{ url: fileUrl('voz.mp3') }] }, usage: { duration_ms: 8000 } }); }
    if (route === '/images/generations') {
      const name = `imagen_${++images}.jpg`;
      ffmpeg(dir, ['-f', 'lavfi', '-i', `color=${COLORS[images % COLORS.length]}:s=1080x1920`, '-frames:v', '1', '-vf', `${label('SIMULADO', 150, 760)},${label(`imagen ${images}`, 80, 960)}`, '-q:v', '4', name]);
      await wait(4);
      return json(200, { data: [{ url: fileUrl(name) }] });
    }
    if (route === '/contents/generations/tasks') { const id = `tarea-${tasks.size + 1}`; tasks.set(id, Date.now()); return json(200, { id }); }
    json(404, { error: { message: `ruta no simulada: ${route}` } });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/api/v3`,
    calls,
    failNext: (model, { times = 1, status = 400 } = {}) => { failure = { model, times, status }; },
    close: () => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); }
  };
}
