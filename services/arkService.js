import axios from 'axios';
import fs from 'fs/promises';
import { normalizeForTTS } from '../utils/textNormalizer.js';
import { BudgetError, actual, estimate } from './budget.js';

/**
 * Cliente de la API de BytePlus ModelArk (pago por uso).
 *
 * Contratos verificados con la documentación oficial:
 *  - Texto:    POST /chat/completions              (messages, choices[0].message.content)
 *  - Voz:      POST /contents/generations          (síncrono, content.audios[0].url)
 *  - Imágenes: POST /images/generations            (data[0].url)
 *  - Video:    POST /contents/generations/tasks    (asíncrono: id)
 *              GET  /contents/generations/tasks/:id (status: queued|running|succeeded|failed|cancelled|expired,
 *                                                     content.video_url)
 */
export const MODELS = {
  text: 'seed-2-0-lite-260428',
  voice: 'dola-seed-audio-1-5-261128',
  image: 'dola-seedream-5-5-261028',
  video: 'seedance-1-0-pro-fast-251015'
};

const TRANSIENT_STATUS = new Set([429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** Extrae el mensaje de error real que devuelve la API (no solo "Request failed with status code 400"). */
export function describeError(error) {
  const data = error?.response?.data;
  let apiMessage = null;

  if (data) {
    let body = data;
    if (Buffer.isBuffer(body) || body instanceof ArrayBuffer) {
      try { body = JSON.parse(Buffer.from(body).toString('utf8')); } catch { body = null; }
    }
    if (body && typeof body === 'object') {
      const err = body.error || body;
      apiMessage = [err.code, err.message].filter(Boolean).join(': ') || null;
    } else if (typeof body === 'string') {
      apiMessage = body.slice(0, 300);
    }
  }

  const status = error?.response?.status;
  if (apiMessage) return status ? `HTTP ${status} - ${apiMessage}` : apiMessage;
  return error?.message || String(error);
}

/** Detecta el tipo de imagen por sus primeros bytes. Devuelve null si no es una imagen conocida. */
export function sniffImageMime(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'image/jpeg';
  if (buffer[0] === 0x89 && buffer.toString('ascii', 1, 4) === 'PNG') return 'image/png';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buffer.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
  if (buffer[0] === 0x42 && buffer[1] === 0x4d) return 'image/bmp';
  return null;
}

/** Construye el data URI (data:image/<formato>;base64,...) que aceptan las APIs. */
export function toDataUri(buffer) {
  return `data:${sniffImageMime(buffer) || 'image/jpeg'};base64,${buffer.toString('base64')}`;
}

export class ArkService {
  constructor(apiKey, baseUrl, options = {}) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
    this.ttsSpeaker = options.ttsSpeaker || null;
    this.budget = options.budget;
    if (!this.budget) throw new Error('Falta el tope de gasto');
    this.client = axios.create({
      baseURL: baseUrl,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: 300000, // 5 minutos
      maxBodyLength: Infinity,
      maxContentLength: Infinity
    });
  }

  /**
   * Única puerta de las llamadas que cuestan. Cada intento se anota antes en el tope de gasto,
   * y si no cabe lanza BudgetError sin llamar. Reintenta como máximo una vez por paso,
   * y solo ante errores transitorios (429 / 5xx / red caída).
   */
  async _post(url, body, cost, { config, retries = { left: 1 } } = {}) {
    for (;;) {
      const charge = this.budget.reserve(cost);
      try {
        const response = await this.client.post(url, body, config);
        return { data: response.data, charge };
      } catch (error) {
        const status = error?.response?.status;
        const notSent = ['EAI_AGAIN', 'ECONNREFUSED', 'ENOTFOUND'].includes(error.code);
        // Si la API contestó con un error no hay cobro. Si se cortó a mitad no se sabe: se deja contado
        if (status || notSent) charge.settle(0);
        const transient = TRANSIENT_STATUS.has(status) || (!status && (notSent || ['ECONNRESET', 'ETIMEDOUT'].includes(error.code)));
        if (!transient || retries.left < 1) throw error;
        retries.left--;
        await sleep(2000);
      }
    }
  }

  async _download(url, outputPath, timeout = 120000) {
    const response = await axios.get(url, { responseType: 'arraybuffer', timeout });
    const buffer = Buffer.from(response.data);
    if (buffer.length === 0) throw new Error('El archivo descargado está vacío');
    // Escribir a un temporal y renombrar: nunca queda un archivo a medias con el nombre final
    const tmpPath = `${outputPath}.part`;
    await fs.writeFile(tmpPath, buffer);
    await fs.rename(tmpPath, outputPath);
    return buffer;
  }

  /** Llamada a chat/completions. Desactiva el razonamiento (más rápido y barato) y reintenta sin él si el modelo no lo acepta. */
  async _chat(messages, { temperature = 0.7, maxTokens = 1500 } = {}) {
    const body = {
      model: MODELS.text,
      messages,
      temperature,
      max_tokens: maxTokens,
      thinking: { type: 'disabled' }
    };

    let response;
    const retries = { left: 1 };
    try {
      response = await this._post('/chat/completions', body, estimate.text(maxTokens), { retries });
    } catch (error) {
      if (error?.response?.status === 400 && retries.left > 0 && /thinking/i.test(describeError(error))) {
        retries.left--;
        delete body.thinking;
        response = await this._post('/chat/completions', body, estimate.text(maxTokens), { retries });
      } else {
        throw error;
      }
    }

    const content = response.data?.choices?.[0]?.message?.content;
    const text = Array.isArray(content)
      ? content.map(part => part?.text || '').join('')
      : (content || '');
    const usage = response.data?.usage || {};
    if (usage.prompt_tokens || usage.completion_tokens) {
      response.charge.settle(actual.text(usage.prompt_tokens || 0, usage.completion_tokens || 0));
    }

    return {
      text,
      usage: {
        input_tokens: usage.prompt_tokens || 0,
        output_tokens: usage.completion_tokens || 0,
        total_tokens: usage.total_tokens || (usage.prompt_tokens || 0) + (usage.completion_tokens || 0),
        usd_lista: response.charge.usd
      }
    };
  }

  /**
   * Paso 1: Analizar producto (texto + foto opcional)
   */
  async analyzeProduct(product, imageDataUri = null) {
    const startTime = Date.now();

    const prompt = `Analiza este producto:

Nombre: ${product.nombre}
Características: ${product.caracteristicas || 'No especificadas'}
Precio: ${product.precio || 'No especificado'}

Devuelve SOLO un JSON válido con:
- puntos_fuertes: array de 3-5 puntos clave
- beneficios: array de 3-5 beneficios para el cliente
- publico_objetivo: descripción del público ideal
- tono_recomendado: tono para el video (ej: profesional, juvenil, lujoso, práctico)`;

    const userContent = imageDataUri
      ? [
          { type: 'image_url', image_url: { url: imageDataUri } },
          { type: 'text', text: `${prompt}\n\nConsidera también la imagen del producto para tu análisis.` }
        ]
      : prompt;

    try {
      const { text, usage } = await this._chat([
        {
          role: 'system',
          content: 'Eres un experto en marketing y análisis de productos. Responde siempre en español y SOLO con JSON válido.'
        },
        { role: 'user', content: userContent }
      ], { temperature: 0.7, maxTokens: 1500 });

      const analysis = this._parseJson(text);
      if (!analysis) throw new Error('El modelo no devolvió un JSON válido');

      const ms = Date.now() - startTime;
      return {
        success: true,
        analysis,
        ms,
        usage: { model: MODELS.text, step: 'analyze_product', ...usage, ms }
      };
    } catch (error) {
      if (error instanceof BudgetError) throw error;
      const ms = Date.now() - startTime;
      const message = describeError(error);
      return {
        success: false,
        error: message,
        ms,
        usage: { model: MODELS.text, step: 'analyze_product', error: message, ms }
      };
    }
  }

  /**
   * Paso 2: Generar copy (guion, textos en pantalla, CTA)
   */
  async generateCopy(product, analysis) {
    const startTime = Date.now();

    const puntosFuertes = Array.isArray(analysis?.puntos_fuertes) ? analysis.puntos_fuertes.join(', ') : (product.caracteristicas || '');
    const beneficios = Array.isArray(analysis?.beneficios) ? analysis.beneficios.join(', ') : '';
    const tono = analysis?.tono_recomendado || 'profesional';

    const prompt = `Genera el guion y textos para un video promocional VERTICAL de ${product.nombre}.

DATOS DEL PRODUCTO:
- Nombre: ${product.nombre}
- Características: ${product.caracteristicas || 'No especificadas'}
- Precio: ${product.precio || 'Consultar'}
- Puntos fuertes: ${puntosFuertes}
- Beneficios: ${beneficios}
- Tono recomendado: ${tono}

REQUISITOS:
El video dura ~10 segundos. Necesito:

1. GUION DE VOZ: texto de ~25-30 palabras que el locutor dirá. En español, tono ${tono}, que incluya el nombre del producto, un beneficio clave y el precio (si hay).

2. TEXTOS EN PANTALLA: 3 textos cortos (máx. 6 palabras cada uno) que aparecerán en cada escena:
   - Texto 1: Presentación del producto
   - Texto 2: Beneficio o característica clave
   - Texto 3: Precio u oferta

3. CTA (Call to Action): frase final corta para animar a comprar (ej: "¡Compra ahora!", "No te lo pierdas", "Disponible hoy").

Devuelve SOLO un JSON válido sin explicaciones:
{
  "guion_voz": "texto para el locutor",
  "texto_escena_1": "texto corto",
  "texto_escena_2": "texto corto",
  "texto_escena_3": "texto corto",
  "cta": "frase CTA"
}`;

    try {
      const { text, usage } = await this._chat([
        {
          role: 'system',
          content: 'Eres un copywriter experto en videos verticales para redes sociales. Devuelve SOLO JSON válido.'
        },
        { role: 'user', content: prompt }
      ], { temperature: 0.8, maxTokens: 1000 });

      const copy = this._parseJson(text);
      if (!copy || typeof copy.guion_voz !== 'string' || !copy.guion_voz.trim()) {
        throw new Error('El modelo no devolvió un JSON válido con guion_voz');
      }

      const ms = Date.now() - startTime;
      return {
        success: true,
        copy,
        ms,
        usage: { model: MODELS.text, step: 'generate_copy', ...usage, ms }
      };
    } catch (error) {
      if (error instanceof BudgetError) throw error;
      const ms = Date.now() - startTime;
      const message = describeError(error);
      return {
        success: false,
        error: message,
        ms,
        usage: { model: MODELS.text, step: 'generate_copy', error: message, ms }
      };
    }
  }

  /**
   * Paso 3: Generar voz con Seed-Audio 1.5 (POST /contents/generations, síncrono).
   * El modelo recibe un prompt que describe al locutor y el texto exacto entre comillas.
   */
  async generateVoice(guion, outputPath, { comment = '' } = {}) {
    const startTime = Date.now();
    const textoNormalizado = normalizeForTTS(guion).replace(/"/g, "'");

    const prompt = 'Locutora publicitaria de unos 30 años, hablante nativa de español latinoamericano neutro, ' +
      'voz cálida, clara y enérgica, con ritmo dinámico de anuncio para redes sociales y una sonrisa en la voz. ' +
      'Solo voz, sin música de fondo ni efectos de sonido. ' +
      (comment ? `Indicación de la revisión: ${comment.replace(/"/g, "'")}. ` : '') +
      `Dice: "${textoNormalizado}"`;

    const content = [{ type: 'text', text: prompt }];
    if (this.ttsSpeaker) {
      // Voz predefinida de la plataforma (misma voz en todos los videos). Ej: ARK_TTS_SPEAKER=<speaker_id>
      content.push({
        type: 'audio_url',
        audio_url: { url: this.ttsSpeaker.startsWith('speaker://') ? this.ttsSpeaker : `speaker://${this.ttsSpeaker}` },
        role: 'reference_audio'
      });
    }

    try {
      const response = await this._post('/contents/generations', {
        model: MODELS.voice,
        content,
        output_format: 'mp3'
      }, estimate.voice(textoNormalizado.length));

      const data = response.data || {};
      if (data.error) throw new Error([data.error.code, data.error.message].filter(Boolean).join(': '));

      if (data.usage?.duration_ms) response.charge.settle(actual.voice(data.usage.duration_ms));

      const audioUrl = data.content?.audios?.[0]?.url;
      if (!audioUrl) throw new Error('La API no devolvió la URL del audio');

      await this._download(audioUrl, outputPath);

      const ms = Date.now() - startTime;
      return {
        success: true,
        audioPath: outputPath,
        ms,
        usage: {
          model: MODELS.voice,
          step: 'generate_voice',
          input_chars: textoNormalizado.length,
          audio_ms: data.usage?.duration_ms || null,
          usd_lista: response.charge.usd,
          ms
        }
      };
    } catch (error) {
      if (error instanceof BudgetError) throw error;
      const ms = Date.now() - startTime;
      const message = describeError(error);
      return {
        success: false,
        error: message,
        ms,
        usage: { model: MODELS.voice, step: 'generate_voice', error: message, ms }
      };
    }
  }

  /**
   * Paso 4: Generar una escena con Seedream (POST /images/generations)
   */
  async generateSceneImage(prompt, outputPath, referenceImageDataUri = null) {
    const startTime = Date.now();

    try {
      const body = {
        model: MODELS.image,
        prompt,
        size: '1440x2560', // 9:16 vertical (3,7 MP, dentro del rango admitido)
        output_format: 'jpeg',
        response_format: 'url',
        watermark: false // por defecto la API añade la marca "AI generated"
      };

      if (referenceImageDataUri) {
        body.image = referenceImageDataUri;
      }

      const response = await this._post('/images/generations', body, estimate.image(!!referenceImageDataUri), { config: { timeout: 180000 } });

      const item = response.data?.data?.[0];
      if (response.data?.error) throw new Error(response.data.error.message || 'Error generando la imagen');
      if (item?.error) throw new Error(item.error.message || 'Error generando la imagen');

      if (item?.url) {
        await this._download(item.url, outputPath);
      } else if (item?.b64_json) {
        await fs.writeFile(outputPath, Buffer.from(item.b64_json, 'base64'));
      } else {
        throw new Error('No se recibió la imagen generada');
      }

      const ms = Date.now() - startTime;
      return {
        success: true,
        imagePath: outputPath,
        ms,
        usage: { model: MODELS.image, step: 'generate_scene', usd_lista: response.charge.usd, ms }
      };
    } catch (error) {
      if (error instanceof BudgetError) throw error;
      const ms = Date.now() - startTime;
      const message = describeError(error);
      return {
        success: false,
        error: message,
        ms,
        usage: { model: MODELS.image, step: 'generate_scene', error: message, ms }
      };
    }
  }

  /**
   * Genera prompts para las escenas en español
   */
  generateScenePrompts(product, analysis) {
    const tono = analysis?.tono_recomendado || 'profesional';
    const publico = analysis?.publico_objetivo || '';
    const puntos = Array.isArray(analysis?.puntos_fuertes) ? analysis.puntos_fuertes.slice(0, 2).join(', ') : '';

    const estiloBase = `formato vertical 9:16 (1080x1920), fotografía profesional de producto para redes sociales, ` +
      `iluminación de estudio cinematográfica, alta resolución, colores vibrantes pero naturales, ` +
      `SIN TEXTO, SIN LETRAS, SIN LOGOTIPOS, SIN MARCAS DE AGUA, estilo ${tono}`;

    return {
      escena1: `Presentación impactante de ${product.nombre}. ${product.nombre} en primer plano perfecto, ` +
        `fondo minimalista elegante que resalta el producto. Ángulo frontal impresionante, enfoque nítido, ` +
        `reflejos sutiles, sensación de producto premium. ${puntos ? `Destacando: ${puntos}.` : ''} ${estiloBase}`,

      escena2: `${product.nombre} en acción o mostrando su característica principal. Ángulo dinámico de 3/4, ` +
        `producto en contexto de uso real o detalle macro que muestra la calidad. Movimiento sugerido, ` +
        `profundidad de campo, desenfoque suave en el fondo, sensación de dinamismo y utilidad. ${estiloBase}`,

      escena3: `${product.nombre} como oferta irresistible. Fondo con gradiente suave o explosión de luz, ` +
        `ambiente de oferta especial y novedad, sin carteles ni etiquetas. ` +
        `Producto ligeramente elevado, iluminación dramática, destellos sutiles, energía y urgencia. ${estiloBase}`
    };
  }

  /**
   * Genera prompts para animar una imagen a video (Seedance)
   * @param {string} productName - Nombre del producto
   * @param {number} sceneIndex - Número de escena (1, 2, 3...)
   * @param {object} options - { type: 'pan'|'zoom'|'orbit'|'reveal'|'parallax', intensity: 'subtle'|'medium'|'dynamic' }
   */
  generateVideoPrompt(productName, sceneIndex, options = {}) {
    const { type = 'auto' } = options;
    const intensity = ['subtle', 'medium', 'dynamic'].includes(options.intensity) ? options.intensity : 'medium';

    const intensityMap = {
      subtle: 'movimiento muy suave y lento, casi imperceptible, cinematográfico',
      medium: 'movimiento suave y elegante, natural, ritmo de anuncio publicitario',
      dynamic: 'movimiento dinámico y enérgico, ritmo rápido para redes sociales'
    };

    const typePrompts = {
      pan: `Desplazamiento horizontal suave de cámara recorriendo el producto de izquierda a derecha o derecha a izquierda, ${intensityMap[intensity]}`,
      zoom: `Zoom suave hacia adentro o hacia afuera, acercándose lentamente al detalle principal o alejándose para mostrar el contexto completo, ${intensityMap[intensity]}`,
      orbit: `Cámara orbitando lentamente alrededor del producto, 3/4 de vuelta, ángulo ligeramente picado o contrapicado, revelando todas las caras del producto, ${intensityMap[intensity]}`,
      reveal: `Revelación del producto: desde un desenfoque inicial hasta un enfoque nítido, o desde una esquina hasta el centro, ${intensityMap[intensity]}`,
      parallax: `Efecto parallax 3D: primer plano (producto) con movimiento ligeramente diferente al fondo, sensación de profundidad y capas, ${intensityMap[intensity]}`,
      auto: `Movimiento de cámara cinematográfico natural para un anuncio publicitario vertical de ${productName}. ` +
        `Cámara lenta y elegante: puede ser un ligero zoom in hacia el detalle, un pequeño paneo horizontal revelando el producto, ` +
        `o una órbita suave de 3/4 de vuelta. Iluminación de estudio, reflejos realistas, ${intensityMap[intensity]}`
    };

    return `Movimiento de cámara profesional para anuncio vertical 9:16. Producto: ${productName}. ` +
      `${typePrompts[type] || typePrompts.auto}. ` +
      `Solo movimiento de cámara, SIN cambiar el contenido, SIN alterar el producto original. ` +
      `Estilo cinematográfico, sin efectos extraños, realista.`;
  }

  /**
   * Paso 5: Crear tarea de video con Seedance (asíncrono)
   */
  async createVideoClip(imagePath, prompt) {
    const startTime = Date.now();

    try {
      const imageBuffer = await fs.readFile(imagePath);

      const response = await this._post('/contents/generations/tasks', {
        model: MODELS.video,
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: toDataUri(imageBuffer) }, role: 'first_frame' }
        ],
        duration: 5
      }, estimate.clip());

      const taskId = response.data?.id;
      if (!taskId) throw new Error('No se recibió el id de la tarea de video');

      const ms = Date.now() - startTime;
      return {
        success: true,
        taskId,
        ms,
        usage: { model: MODELS.video, step: 'create_video_clip', task_id: taskId, usd_lista: response.charge.usd, ms }
      };
    } catch (error) {
      if (error instanceof BudgetError) throw error;
      const ms = Date.now() - startTime;
      const message = describeError(error);
      return {
        success: false,
        error: message,
        ms,
        usage: { model: MODELS.video, step: 'create_video_clip', error: message, ms }
      };
    }
  }

  /**
   * Consultar estado de la tarea de video
   */
  async checkVideoTaskStatus(taskId) {
    try {
      const response = await this.client.get(`/contents/generations/tasks/${encodeURIComponent(taskId)}`, { timeout: 30000 });
      const data = response.data || {};
      return {
        success: true,
        taskId,
        status: data.status, // queued | running | succeeded | failed | cancelled | expired
        videoUrl: data.content?.video_url || null,
        error: data.error ? [data.error.code, data.error.message].filter(Boolean).join(': ') : null,
        usage: data.usage || null
      };
    } catch (error) {
      return {
        success: false,
        taskId,
        httpStatus: error?.response?.status,
        error: describeError(error)
      };
    }
  }

  /**
   * Esperar a que termine la tarea de video y descargarla (polling)
   */
  async waitAndDownloadVideo(taskId, outputPath, { maxWaitMs = 15 * 60 * 1000, pollIntervalMs = 5000, onStatus } = {}) {
    const startTime = Date.now();
    let consecutiveErrors = 0;
    let lastStatus = null;

    while (Date.now() - startTime < maxWaitMs) {
      const result = await this.checkVideoTaskStatus(taskId);

      if (!result.success) {
        // 404: la tarea ya no existe (caducó o se borró) → no tiene sentido seguir esperando
        if (result.httpStatus === 404) {
          return { success: false, taskGone: true, error: `La tarea de video ya no existe: ${result.error}` };
        }
        consecutiveErrors++;
        if (consecutiveErrors >= 10) {
          return { success: false, error: `No se pudo consultar la tarea de video: ${result.error}` };
        }
        await sleep(pollIntervalMs);
        continue;
      }

      consecutiveErrors = 0;
      if (result.status !== lastStatus) {
        lastStatus = result.status;
        onStatus?.(result.status);
      }

      if (result.status === 'succeeded') {
        if (!result.videoUrl) return { success: false, error: 'La tarea terminó pero no devolvió la URL del video' };
        try {
          await this._download(result.videoUrl, outputPath, 180000);
        } catch (error) {
          return { success: false, error: `No se pudo descargar el clip: ${describeError(error)}` };
        }
        const tokens = result.usage?.completion_tokens;
        const extra = tokens ? actual.clip(tokens) - estimate.clip() : 0; // al crearlo se contó un clip típico
        if (extra) this.budget.adjust(extra);
        return {
          success: true,
          videoPath: outputPath,
          usage: {
            model: MODELS.video,
            step: 'download_video',
            task_id: taskId,
            output_tokens: tokens || 0,
            usd_lista: Math.round(extra * 1e6) / 1e6, // ajuste sobre lo anotado al crearlo
            ms: Date.now() - startTime
          }
        };
      }

      if (['failed', 'cancelled', 'expired'].includes(result.status)) {
        return {
          success: false,
          taskGone: true,
          error: result.error || `La generación del video terminó con estado "${result.status}"`
        };
      }

      await sleep(pollIntervalMs);
    }

    return { success: false, error: 'Tiempo de espera agotado esperando el clip de video' };
  }

  /**
   * Parsear JSON de la respuesta del modelo
   */
  _parseJson(text) {
    if (!text || typeof text !== 'string') return null;

    const tryParse = (value) => {
      try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    };

    // ```json ... ```
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    if (fenced) {
      const parsed = tryParse(fenced[1]);
      if (parsed) return parsed;
    }

    const direct = tryParse(text.trim());
    if (direct) return direct;

    // Primer bloque {...}
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return tryParse(text.slice(start, end + 1));
    }

    return null;
  }
}

export default ArkService;
