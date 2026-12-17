import { spawn } from 'child_process';
import fs from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import { wrapText } from '../utils/textNormalizer.js';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;
const TRANSITION = 0.5;       // duración de cada fundido entre escenas (s)
const MIN_SCENE = 2.5;        // duración mínima de cada imagen (s)
const MAX_SCENE = 6;          // duración máxima de cada imagen (s)
const DEFAULT_TOTAL = 10;     // duración objetivo si no hay voz (s)

function run(bin, args, options = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { windowsHide: true, ...options });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', d => { stdout += d.toString(); });
    proc.stderr.on('data', d => { stderr += d.toString(); });
    proc.on('error', (err) => {
      reject(err.code === 'ENOENT' ? new Error(`No se encontró "${bin}". Instala ffmpeg y añádelo al PATH.`) : err);
    });
    proc.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`${path.basename(bin)} terminó con código ${code}: ${stderr.trim().split('\n').slice(-8).join('\n')}`));
    });
  });
}

export async function checkFfmpeg() {
  try {
    const out = await run(FFMPEG, ['-hide_banner', '-version']);
    return out.split('\n')[0];
  } catch {
    return null;
  }
}

/** Fotograma del video para la miniatura (el primero es negro por el fundido de entrada). */
export async function extractPoster(videoPath, outputPath, atSeconds = 1.5) {
  const tmp = `${outputPath}.part.jpg`;
  await run(FFMPEG, ['-y', '-v', 'error', '-ss', String(atSeconds), '-i', videoPath,
    '-frames:v', '1', '-vf', 'scale=540:-2', '-q:v', '4', tmp]);
  await fs.rename(tmp, outputPath);
}

export async function probeDuration(filePath) {
  try {
    const out = await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', filePath]);
    const value = parseFloat(out.trim());
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function findFont() {
  const candidates = [];
  if (process.env.VIDEO_FONT) candidates.push(process.env.VIDEO_FONT);
  if (process.platform === 'win32') {
    const fontsDir = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
    candidates.push(path.join(fontsDir, 'arialbd.ttf'), path.join(fontsDir, 'segoeuib.ttf'), path.join(fontsDir, 'arial.ttf'));
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
      '/Library/Fonts/Arial Bold.ttf',
      '/System/Library/Fonts/Supplemental/Arial.ttf'
    );
  } else {
    candidates.push(
      '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
      '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
      '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
      '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf'
    );
  }
  return candidates.find(p => p && existsSync(p)) || null;
}

const fmt = (n) => Number(n).toFixed(3);

export class VideoComposer {
  constructor(workDir) {
    this.workDir = workDir;
  }

  /**
   * Compone el video final. Soporta DOS formatos:
   *
   * 1) NUEVO (recomendado): segments en CUALQUIER ORDEN
   *    segments: [
   *      { type: 'image', path: 'scene_1.jpg', text: 'Texto escena 1', sceneIndex: 0 },
   *      { type: 'video', path: 'clip_scene_1.mp4', text: null, sceneIndex: 0 },
   *      { type: 'image', path: 'scene_2.jpg', text: 'Texto escena 2', sceneIndex: 1 },
   *      { type: 'video', path: 'clip_scene_3.mp4', text: 'CTA final', isCta: true },
   *    ]
   *
   * 2) ANTIGUO (retrocompatibilidad):
   *    { scenePaths, clipPath, texts: { escenas, cta } }
   */
  async composeVideo(options) {
    const { segments: rawSegments = null, audioPath = null, cta = null, outputPath } = options;

    let segments = [];
    let legacyTexts = null;

    if (rawSegments && Array.isArray(rawSegments)) {
      segments = rawSegments.filter(s => {
        if (!s || !s.path || !existsSync(s.path)) return false;
        if (s.type !== 'image' && s.type !== 'video') return false;
        return true;
      });
    } else {
      const { scenePaths = [], clipPath = null, texts = {} } = options;
      legacyTexts = texts;
      const scenes = scenePaths.filter(p => p && existsSync(p));
      const clip = clipPath && existsSync(clipPath) ? clipPath : null;

      scenes.forEach((p, i) => {
        segments.push({
          type: 'image',
          path: p,
          text: texts.escenas?.[i] || null,
          sceneIndex: i
        });
      });

      if (clip) {
        segments.push({
          type: 'video',
          path: clip,
          text: null,
          isLast: true
        });
      }
    }

    if (segments.length === 0) {
      throw new Error('No hay imágenes ni clip para componer el video');
    }

    const audio = audioPath && existsSync(audioPath) ? audioPath : null;

    const tempDir = path.join(this.workDir, `temp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
    await fs.mkdir(tempDir, { recursive: true });

    try {
      const voiceDuration = audio ? await probeDuration(audio) : null;
      const target = voiceDuration ? voiceDuration + 0.8 : DEFAULT_TOTAL;

      const durations = [];
      for (const seg of segments) {
        if (seg.type === 'video') {
          const d = await probeDuration(seg.path);
          durations.push(Math.max(1, d || 5));
        } else {
          durations.push(0);
        }
      }

      const totalVideoDuration = durations.reduce((a, b) => a + b, 0);
      const imageCount = durations.filter(d => d === 0).length;

      if (imageCount > 0) {
        const transitions = segments.length - 1;
        const remaining = target - totalVideoDuration + transitions * TRANSITION;
        let imageDuration = remaining / imageCount;
        imageDuration = Math.min(MAX_SCENE, Math.max(MIN_SCENE, imageDuration));

        for (let i = 0; i < segments.length; i++) {
          if (segments[i].type === 'image' && durations[i] === 0) {
            durations[i] = imageDuration;
          }
        }
      }

      const args = ['-hide_banner', '-loglevel', 'error', '-y'];
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        if (seg.type === 'image') {
          args.push('-loop', '1', '-framerate', String(FPS), '-t', fmt(durations[i]), '-i', seg.path);
        } else {
          args.push('-i', seg.path);
        }
      }

      const filters = [];
      const normalize = `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT},setsar=1,fps=${FPS},format=yuv420p,settb=AVTB`;

      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        if (seg.type === 'video') {
          filters.push(`[${i}:v]trim=duration=${fmt(durations[i])},setpts=PTS-STARTPTS,${normalize}[seg${i}]`);
        } else {
          filters.push(`[${i}:v]${normalize}[seg${i}]`);
        }
      }

      let current = '[seg0]';
      let accumulated = durations[0];
      const segmentStarts = [0];

      for (let i = 1; i < segments.length; i++) {
        const offset = accumulated - TRANSITION;
        segmentStarts.push(offset);
        filters.push(`${current}[seg${i}]xfade=transition=fade:duration=${TRANSITION}:offset=${fmt(offset)}[x${i}]`);
        current = `[x${i}]`;
        accumulated = offset + durations[i];
      }

      let total = accumulated;
      let videoChain = '';
      if (total < target) {
        // Si la voz es más larga que el material visual, congelar el último fotograma
      videoChain += `tpad=stop_mode=clone:stop_duration=${fmt(target - total)},`;
        total = target;
      }

      let textsForBuild = legacyTexts;
      if (!textsForBuild && segments.length > 0) {
        const sceneTexts = [];
        let finalCta = cta;

        for (const seg of segments) {
          if (seg.text && seg.sceneIndex !== undefined) {
            sceneTexts[seg.sceneIndex] = seg.text;
          }
          if (seg.isCta && seg.text) {
            finalCta = seg.text;
          }
        }

        textsForBuild = {
          escenas: sceneTexts.filter(Boolean),
          cta: finalCta
        };
      }

      const drawtexts = await this._buildTextFilters({
        tempDir,
        texts: textsForBuild || {},
        total,
        clipStart: segments[segments.length - 1].type === 'video' ? segmentStarts[segmentStarts.length - 1] : null,
        hasScenes: segments.some(s => s.type === 'image')
      });

      videoChain += [...drawtexts,
        'fade=t=in:st=0:d=0.3',
        `fade=t=out:st=${fmt(total - 0.4)}:d=0.4`
      ].join(',');
      filters.push(`${current}${videoChain}[vout]`);

      const audioIndex = segments.length;
      if (audio) {
        args.push('-i', audio);
      } else {
        args.push('-f', 'lavfi', '-t', fmt(total), '-i', 'anullsrc=r=44100:cl=stereo');
      }
      filters.push(
        `[${audioIndex}:a]aformat=sample_rates=44100:channel_layouts=stereo,apad,atrim=0:${fmt(total)},` +
        `afade=t=out:st=${fmt(Math.max(0, total - 0.4))}:d=0.4[aout]`
      );

      const tmpOutput = path.join(tempDir, 'final.mp4');
      args.push(
        '-filter_complex', filters.join(';'),
        '-map', '[vout]', '-map', '[aout]',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(FPS),
        '-c:a', 'aac', '-b:a', '192k',
        '-movflags', '+faststart',
        '-t', fmt(total),
        tmpOutput
      );

      // cwd = tempDir: la fuente y los textos se referencian por nombre relativo,
      // así se evitan los problemas de escape de rutas de Windows (C:\...) dentro del filtro.
      await run(FFMPEG, args, { cwd: tempDir });

      // Mover al destino final solo cuando está completo (nunca hay un MP4 final a medias)
      try {
        await fs.rename(tmpOutput, outputPath);
      } catch {
        await fs.copyFile(tmpOutput, outputPath);
      }

      return { success: true, outputPath, duration: total, segmentsCount: segments.length };
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Crea los filtros drawtext. Cada línea va en su propio archivo de texto (textfile=)
   * para no tener que escapar comillas, dos puntos, comas o % del copy.
   */
  async _buildTextFilters({ tempDir, texts, total, clipStart, hasScenes }) {
    const fontPath = findFont();
    if (!fontPath) {
      console.warn('⚠️  No se encontró una fuente del sistema: el video se generará sin textos (define VIDEO_FONT).');
      return [];
    }
    await fs.copyFile(fontPath, path.join(tempDir, 'font' + path.extname(fontPath)));
    const fontFile = 'font' + path.extname(fontPath);

    const sceneTexts = (texts.escenas || []).map(t => (t || '').trim()).filter(Boolean);
    const cta = (texts.cta || '').trim();

    let scenesEnd;
    let ctaStart;
    if (clipStart !== null && hasScenes) {
      scenesEnd = clipStart + TRANSITION / 2;
      ctaStart = clipStart + 0.3;
    } else if (clipStart !== null) {
      scenesEnd = total * 0.6;
      ctaStart = total * 0.6;
    } else {
      ctaStart = cta ? Math.max(total - 2.5, total * 0.6) : total;
      scenesEnd = ctaStart;
    }

    const items = [];
    if (sceneTexts.length > 0) {
      const slot = scenesEnd / sceneTexts.length;
      sceneTexts.forEach((text, i) => {
        items.push({ text, start: i * slot + 0.2, end: (i + 1) * slot - 0.1, fontSize: 68, maxChars: 22, centerY: 0.72 });
      });
    }
    if (cta && cta !== sceneTexts[sceneTexts.length - 1]) {
      items.push({ text: cta, start: ctaStart, end: total - 0.2, fontSize: 80, maxChars: 18, centerY: 0.78 });
    } else if (cta && items.length > 0) {
      items[items.length - 1].end = total - 0.2;
    }

    const filters = [];
    let fileIndex = 0;
    for (const item of items) {
      if (item.end - item.start < 0.5) continue;
      const lines = wrapText(item.text, item.maxChars).slice(0, 3);
      const lineHeight = Math.round(item.fontSize * 1.35);
      const blockTop = Math.round(HEIGHT * item.centerY - (lines.length * lineHeight) / 2);
      const a = fmt(item.start);
      const b = fmt(item.end);
      const alpha = `if(lt(t,${a}+0.25),(t-${a})/0.25,if(gt(t,${b}-0.25),(${b}-t)/0.25,1))`;

      for (let i = 0; i < lines.length; i++) {
        const file = `t${fileIndex++}.txt`;
        await fs.writeFile(path.join(tempDir, file), lines[i], 'utf8');
        filters.push(
          `drawtext=fontfile=${fontFile}:textfile=${file}:expansion=none:` +
          `fontsize=${item.fontSize}:fontcolor=white:borderw=5:bordercolor=black@0.85:` +
          `box=1:boxcolor=black@0.35:boxborderw=16:` +
          `x=(w-text_w)/2:y=${blockTop + i * lineHeight}:` +
          `alpha='${alpha}':enable='between(t,${a},${b})'`
        );
      }
    }
    return filters;
  }
}

export default VideoComposer;
