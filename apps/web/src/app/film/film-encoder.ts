import { FILM_FPS, type FilmSize } from '@aiao-media/domain/film';
import {
  AudioSample,
  AudioSampleSource,
  CanvasSource,
  Mp4OutputFormat,
  NullTarget,
  Output,
  Quality,
  type Target
} from 'mediabunny';
import type { FilmContext } from './film-canvas';
import {
  FILM_AUDIO_BITRATE,
  FILM_CHANNELS,
  FILM_FRAME_SAMPLES,
  FILM_SAMPLE_RATE,
  FILM_VIDEO_CODEC,
  filmVideoBitrate
} from './film-format';

/** 要编码的画面和声音，都按帧取。 */
export interface FilmRender {
  size: FilmSize;
  frameCount: number;
  draw(context: FilmContext, frame: number): void | Promise<void>;
  /** 从某一帧起的一段声音，左声道在前，右声道在后。 */
  sound(startFrame: number, frames: number): Promise<Float32Array<ArrayBuffer>>;
  /** 编好了几帧。抛错就停下。 */
  encoded(frames: number): void | Promise<void>;
}

/** 声音一次取 10 秒。长片不用整条放进内存。 */
const PART_FRAMES = 10 * FILM_FPS;
/** 声音比画面早写半秒，两条轨道在文件里挨着放。 */
const SLICE_FRAMES = FILM_FPS / 2;
/**
 * 声音结尾少写这么多。编码器按 1024 个采样分块，收尾时可能多出一块，声音就会比画面长一帧以上。
 * 成片最后这 21 毫秒不是说完后的留白，就是已经淡出的音乐，少了听不出来。
 */
const TRIMMED_SAMPLES = 1024;
/**
 * 声音开头补这么多静音。编码器自己会在开头多出一小段，文件里不写明的话，苹果的播放器按默认值跳过 2112 个采样，
 * 声音就会早 44 毫秒。补上以后，文件会写明从哪里开始。
 */
const PRIMING_SAMPLES = 2112;

/** 写一段声音。`from` 从片头算起，单位是采样，补的静音在片头之前。 */
async function addSound(source: AudioSampleSource, samples: Float32Array<ArrayBuffer>, from: number): Promise<void> {
  const sample = new AudioSample({
    data: samples,
    format: 'f32-planar',
    numberOfChannels: FILM_CHANNELS,
    sampleRate: FILM_SAMPLE_RATE,
    timestamp: from / FILM_SAMPLE_RATE
  });
  await source.add(sample);
  sample.close();
}

/** 从两个声道连着放的声音里切出一小段，单位是采样。 */
function sliceSound(part: Float32Array<ArrayBuffer>, from: number, count: number): Float32Array<ArrayBuffer> {
  const length = part.length / FILM_CHANNELS;
  const slice = new Float32Array(count * FILM_CHANNELS);
  for (let channel = 0; channel < FILM_CHANNELS; channel++) {
    const at = channel * length + from;
    slice.set(part.subarray(at, at + count), channel * count);
  }
  return slice;
}

/** 把一条成片编码成 MP4，画面 H.264，声音 AAC。中途失败会停掉编码器再抛错。 */
export async function encodeFilm(target: Target, film: FilmRender): Promise<void> {
  const canvas = new OffscreenCanvas(film.size.width, film.size.height);
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('当前浏览器不能绘制成片画面。');
  const video = new CanvasSource(canvas, {
    codec: 'avc',
    fullCodecString: FILM_VIDEO_CODEC,
    quality: new Quality({ bitrate: filmVideoBitrate() }),
    keyFrameInterval: 2
  });
  const audio = new AudioSampleSource({ codec: 'aac', quality: new Quality({ bitrate: FILM_AUDIO_BITRATE }) });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
  output.addVideoTrack(video, { frameRate: FILM_FPS });
  output.addAudioTrack(audio);

  const soundEnd = film.frameCount * FILM_FRAME_SAMPLES - TRIMMED_SAMPLES;
  const encodePart = async (start: number): Promise<void> => {
    const frames = Math.min(PART_FRAMES, film.frameCount - start);
    const sound = await film.sound(start, frames);
    for (let n = 0; n < frames; n++) {
      if (n % SLICE_FRAMES === 0) {
        const at = (start + n) * FILM_FRAME_SAMPLES;
        const count = Math.min(Math.min(SLICE_FRAMES, frames - n) * FILM_FRAME_SAMPLES, soundEnd - at);
        await addSound(audio, sliceSound(sound, n * FILM_FRAME_SAMPLES, count), at);
      }
      await film.draw(context, start + n);
      await video.add((start + n) / FILM_FPS, 1 / FILM_FPS);
      await film.encoded(start + n + 1);
    }
  };

  try {
    await output.start();
    await addSound(audio, new Float32Array(PRIMING_SAMPLES * FILM_CHANNELS), -PRIMING_SAMPLES);
    for (let start = 0; start < film.frameCount; start += PART_FRAMES) await encodePart(start);
    await output.finalize();
  } catch (error) {
    // 已经出错的编码器可能停不干净，要报的是原来的错
    await output.cancel().catch(() => undefined);
    throw error;
  }
}

/** 用导出时同样的参数试编 10 帧，不写文件。编不出来就抛错。 */
export function tryEncoder(size: FilmSize): Promise<void> {
  return encodeFilm(new NullTarget(), {
    size,
    frameCount: 10,
    draw: (context, frame) => {
      context.fillStyle = frame % 2 ? '#000' : '#fff';
      context.fillRect(0, 0, size.width, size.height);
    },
    sound: async (_, frames) => new Float32Array(frames * FILM_FRAME_SAMPLES * FILM_CHANNELS),
    encoded: () => undefined
  });
}
