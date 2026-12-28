/** Arranca la app contra el simulador, con un entorno limpio: ninguna key de este equipo llega al proceso. */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_KEY } from './ark-simulado.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function startApp({ baseUrl, port, outputDir, maxSpend = 100 }) {
  if (new URL(baseUrl).hostname !== '127.0.0.1') throw new Error('Las pruebas solo pueden hablar con el simulador local');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ARK_|KEY|TOKEN|SECRET/i.test(k)));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    windowsHide: true,
    env: { ...env, ARK_API_KEY: TEST_KEY, ARK_BASE_URL: baseUrl, PORT: String(port), HOST: '127.0.0.1', OUTPUT_DIR: outputDir, PHOTOS_DIR: '', MAX_SPEND_USD: String(maxSpend) }
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error(log);
    if (await fetch(`${base}/api/config`).then((r) => r.ok, () => false)) return { base, log: () => log, stop: () => child.kill() };
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  throw new Error(`La app no arrancó: ${log}`);
}
