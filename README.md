# 🎬 Generador de Videos Promocionales

App web en Node 20+ y Express que genera por lotes videos promocionales verticales (1080×1920) a partir de un CSV de productos, usando la API de BytePlus ModelArk y ffmpeg.

La generación corre **en el servidor**: puedes refrescar la página, cerrar la pestaña o abrir el lote desde otro navegador y la generación sigue. Si el servidor se reinicia a mitad de un lote, al arrancar lo **reanuda solo** y reutiliza todo lo ya generado.

---

## 📋 Requisitos

- **Node.js 20+**
- **ffmpeg** y **ffprobe** en el PATH (para la composición final)
- **API Key de BytePlus ModelArk** (pago por uso, no la del Coding Plan) con los 4 modelos activados

---

## 🚀 Cómo arrancar

```bash
git clone https://github.com/fazt/video-generator.git
cd video-generator
npm install
npm start
```

Abre http://localhost:3000. La API Key se puede configurar desde la web (Configuración, se guarda en `.env`) o copiando `.env.example` a `.env` y rellenándolo. El archivo `.env` y la carpeta `output/` no se suben al repositorio.

| Variable | Para qué |
|---|---|
| `ARK_API_KEY` | API Key de ModelArk |
| `ARK_BASE_URL` | Por defecto `https://ark.ap-southeast.bytepluses.com/api/v3` |
| `PORT` | Puerto (3000) |
| `HOST` | Por defecto `127.0.0.1` (solo este equipo). `0.0.0.0` para abrirla a la red local: la app no tiene login y gasta saldo |
| `ARK_TTS_SPEAKER` | (Opcional) speaker ID para usar la misma voz en todos los videos |
| `MAX_SPEND_USD` | Tope de gasto de toda la app en USD, a precio de lista (3) |
| `MAX_PARALLEL` | (Opcional) productos en paralelo por lote (2) |

> Con `npm run dev` (`node --watch`) el servidor se reinicia al guardar un archivo: los lotes en curso se reanudan solos al volver a arrancar.

---

## 📊 Formato del CSV

| Columna | Descripción |
|---|---|
| `nombre` | Nombre del producto |
| `características` | Descripción / características |
| `precio` | Precio (opcional) |
| `imagen` (o `foto`) | (Opcional) URL `http(s)://`, o nombre de un archivo de imagen (jpg, png, webp, gif o bmp) |

Se acepta `,` o `;` como separador (el CSV de Excel en español usa `;`), UTF-8 o Windows-1252, y comillas sueltas como las pulgadas (`1.4"`). Si una descripción lleva comas sin comillas, las celdas sobrantes se vuelven a unir para que precio y foto no se desplacen.

**Imágenes locales:** si la columna `foto` tiene nombres de archivo (`raspberry.jpg`), el servidor las busca en la carpeta del proyecto, en `fotos/`, en Escritorio, Descargas e Imágenes del usuario y en las carpetas de `PHOTOS_DIR` (`.env`). También se pueden seleccionar o arrastrar **junto con el CSV**. Se copian al lote, así que ya se ven antes de generar. Si alguna no aparece, el lote lo avisa y se puede añadir después con «Añadir imágenes». También vale una ruta relativa a la carpeta del proyecto o una ruta absoluta.

Los lotes se pueden borrar desde el Historial, salvo mientras se están generando.

```csv
nombre,características,precio,foto
Auriculares Pro,Cancelación de ruido ANC,129.99,
Smart Watch,Pantalla AMOLED 1.4",249.00,fotos/reloj.jpg
```

---

## 🔄 Pasos por producto

| Paso | Modelo | Endpoint |
|---|---|---|
| 1. Análisis (usa la foto si existe) | `seed-2-0-lite-260428` | `POST /chat/completions` |
| 2. Copy: guion de ~10 s, 3 textos y CTA | `seed-2-0-lite-260428` | `POST /chat/completions` |
| 3. Voz en español (normaliza `30h` → `30 horas`, `mAh`…) | `dola-seed-audio-1-5-261128` | `POST /contents/generations` (síncrono) |
| 4. 3 escenas 1440×2560 sin texto ni marca de agua | `dola-seedream-5-5-261028` | `POST /images/generations` |
| 5. Clip animado de 5 s desde la última escena | `seedance-1-0-pro-fast-251015` | `POST /contents/generations/tasks` + consulta del estado |
| 6. Composición: fundidos, textos, voz → MP4 1080×1920 H.264/AAC | ffmpeg | — |

Si falla un paso intermedio, el video se compone igual con lo que haya (texto genérico, sin voz o sin clip) y el error real de la API se ve en la tarjeta del producto. Desde la web se pueden **reintentar los fallidos**: solo se regenera lo que falta.

---

Un producto sin errores usa **7 llamadas**: análisis, texto, voz, 3 imágenes y clip. Si una llamada falla por un error pasajero (429, 5xx o red caída) se reintenta **una sola vez**.

### Tope de gasto

Antes de cada llamada la app calcula lo que cuesta a precio de lista (sin descontar los recursos de prueba de la cuenta) y comprueba que quepa en `MAX_SPEND_USD`. El acumulado suma todos los lotes y las correcciones y se guarda en `output/gasto.json`, así que sigue contando al reiniciar la app.

- No se empieza un video que no se pueda terminar con lo que queda.
- Al llegar al tope el lote queda **detenido** y la página lo avisa. No sigue solo: hay que subir `MAX_SPEND_USD`, reiniciar la app y pulsar «Reanudar», que solo genera lo que falta.
- Una corrección que no cabe no llama a la API.
- Si `gasto.json` no se puede leer, no se hacen más llamadas.

Los precios están en `services/budget.js` (factura de diciembre de 2026); revísalos si cambian. Es una estimación: el cobro real es el de tu factura.

---

## Revisión: nada se exporta sin aprobar

Cuando un video termina queda **Por revisar**. Desde el lote (botón «Revisar») o desde la vista de flujo se puede:

| Acción | Llamadas a la API |
|---|---|
| Editar el guion, los textos en pantalla y el llamado final | 0 (solo se vuelve a unir el video) |
| Regenerar la voz, una de las 3 imágenes o el clip, con un comentario | 1 cada vez |
| Comparar el antes y el después de cada cambio | 0 |
| Marcar apariencia, especificaciones, precio y promesa, y aprobar | 0 |
| Exportar los aprobados a `output/<lote>/exportados` | 0 |

Si se cambia el guion, hay que regenerar la voz antes de aprobar. Cualquier cambio posterior retira la aprobación. Las versiones anteriores se guardan en `product_N/versiones`, y si una corrección falla se queda la que había.

`output/<lote>/llamadas.jsonl` anota cada llamada con su modelo, su producto, su duración y su costo a precio de lista (`usd_lista`); las de la revisión llevan `"motivo": "revisión"` y el comentario.

## Pruebas

`npm test` recorre todo contra un simulador local (`pruebas/ark-simulado.mjs`), sin llamar a ModelArk. `demo/` trae un CSV de 5 productos con precios de ejemplo y la imagen de referencia de la taza, generada con Seedream 5.5 (no es una foto real).

---

## 📁 Estructura

```
video-generator/
├── server.js                 # Rutas HTTP (API, SSE, descargas, SPA)
├── services/
│   ├── batchManager.js       # Cola de lotes, persistencia, reanudación, SSE
│   ├── arkService.js         # Llamadas a ModelArk
│   ├── budget.js             # Precios de lista y tope de gasto
│   ├── review.js             # Revisión: editar, regenerar, comparar, aprobar y exportar
│   └── videoComposer.js      # Composición con ffmpeg (una sola pasada)
├── utils/
│   └── textNormalizer.js     # Normalización de texto para la voz
├── public/index.html, app.js # Frontend (URLs: /, /history, /batch/<id>, /batch/<id>/revisar/<n>, /config)
├── public/estilo.css         # Colores y letra, comunes a la página y a la vista de flujo
├── public/flow/              # Vista de flujo ya compilada
├── flow-ui/                  # Código React (Vite) de la vista de flujo
├── .env.example              # Variables de entorno de ejemplo
├── output/gasto.json         # Gasto acumulado a precio de lista
└── output/<loteId>/          # Se crea al generar; no está en el repositorio
    ├── estado.json           # Estado completo del lote (se guarda tras cada paso)
    ├── resumen.json          # Resumen del lote
    ├── llamadas.jsonl        # Una línea por llamada a la API
    ├── product_0/            # foto, voice.mp3, scene_1..3.jpg, clip.mp4
    ├── 0_final.mp4
    └── 1_final.mp4
```

---

## 🌐 API

| Método | Ruta | Descripción |
|---|---|---|
| `POST` | `/api/upload` | Sube el CSV (campo `csv`) y crea un lote "Sin iniciar" |
| `POST` | `/api/batch/:id/start` | Inicia, reanuda o reintenta los productos sin video |
| `GET` | `/api/batch/:id` | Estado completo del lote |
| `GET` | `/api/batch/:id/events` | Progreso en vivo (SSE); desconectarse no detiene nada |
| `PUT` | `/api/batch/:id/product/:index/copy` | Edita los textos |
| `POST` | `/api/batch/:id/product/:index/regenerate` | `{ target: voice, image o clip, scene, comment }` |
| `POST` | `/api/batch/:id/product/:index/approve` | `{ approved, checks }` |
| `POST` | `/api/batch/:id/export` | Copia los aprobados a `exportados/` |
| `GET` | `/api/batch/:id/download/:index` | Descarga el MP4 de un producto aprobado |
| `GET` | `/api/batch/:id/results` | Resumen y videos del lote |
| `GET` | `/api/batches` | Historial |

---

## 🔄 Vista de flujo

El botón **🔄 Flujo** abre en otra pestaña el diagrama del lote abierto (`/flow/?batch=<id>`): cada paso del producto elegido como un nodo con su estado, y al hacer clic, su resultado (análisis, copy, voz, escenas, clip, video final) y su error si lo hubo.

Es una app React aparte (`flow-ui/`) que se sirve ya compilada desde `public/flow`. Si cambias su código, vuelve a compilarla:

```bash
cd flow-ui
npm install
npm run build   # genera ../public/flow
```

---

## ❓ Troubleshooting

- **No se generan videos**: abre el lote y pasa el ratón sobre el paso en rojo, que muestra el error devuelto por la API (saldo, modelo no activado, key inválida…).
- **ffmpeg no se encuentra**: instálalo y añade su carpeta `bin` al PATH, o define `FFMPEG_PATH` / `FFPROBE_PATH`.
- **Textos sin fuente** (Linux/Mac): define `VIDEO_FONT` con la ruta a un `.ttf`.
- **No puedo abrir la app desde el móvil**: pon `HOST=0.0.0.0` en `.env` (cualquiera en tu red podrá usarla).
