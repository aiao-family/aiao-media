import {
  createFilmProject,
  createFilmShot,
  FILM_FPS,
  FILM_STYLES,
  filmFrameSize,
  filmTimeline,
  type FilmFrame,
  type FilmProject
} from '@aiao-media/domain/film';
import { AudioBufferSink, BlobSource, BufferTarget, Input, MP4, VideoSampleSink } from 'mediabunny';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { LocalMediaStore } from '../../local-data/browser-media';
import { drawFilmFrame, type FilmPicture } from './film-canvas';
import { encodeFilm } from './film-encoder';
import { FilmGapError, runFilmEncoding } from './film-encoding';
import { FILM_CHANNELS, FILM_FRAME_SAMPLES, filmEncoderGaps } from './film-format';
import { FilmSoundTrack } from './film-sound';

declare module 'vitest' {
  interface ProvidedContext {
    filmExportRequired: boolean;
  }
}

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const speaker = { providerInstanceId: uuid(90), modelId: 'speech', language: 'zh-CN', voiceId: 'voice', speed: 1 };
/** 开源版 Chromium 和 Linux 上的浏览器编不了，那里只验「说明缺什么」。CI 的 film-export 任务要求必须能编。 */
const gaps = await filmEncoderGaps('16:9');

/** 单声道 WAV，前 `silentMs` 没有声音，后面是一个音。 */
function tone(ms: number, hz: number): Blob {
  const rate = 32_000;
  const samples = Int16Array.from({ length: (ms * rate) / 1000 }, (_, n) =>
    Math.round(Math.sin((2 * Math.PI * hz * n) / rate) * 20_000)
  );
  const head = new DataView(new ArrayBuffer(44));
  const text = (at: number, value: string) => [...value].forEach((c, n) => head.setUint8(at + n, c.charCodeAt(0)));
  text(0, 'RIFF');
  head.setUint32(4, 36 + samples.byteLength, true);
  text(8, 'WAVEfmt ');
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true);
  head.setUint16(22, 1, true);
  head.setUint32(24, rate, true);
  head.setUint32(28, rate * 2, true);
  head.setUint16(32, 2, true);
  head.setUint16(34, 16, true);
  text(36, 'data');
  head.setUint32(40, samples.byteLength, true);
  return new Blob([head, samples], { type: 'audio/wav' });
}
/** 四角颜色不同的图片，放错位置或方向就对不上。离中心远的地方也有格子，缩放和平移才看得出来。 */
async function picture(...colors: string[]): Promise<Blob> {
  const canvas = new OffscreenCanvas(800, 600);
  const context = canvas.getContext('2d')!;
  colors.forEach((color, n) => {
    context.fillStyle = color;
    context.fillRect((n % 2) * 400, Math.floor(n / 2) * 300, 400, 300);
  });
  context.fillStyle = '#222';
  for (let n = 0; n < 48; n++) context.fillRect((n % 8) * 100 + 30, Math.floor(n / 8) * 100 + 30, 40, 40);
  return canvas.convertToBlob({ type: 'image/png' });
}

const images = new Map([
  [uuid(1), await picture('#c33', '#3c3', '#33c', '#cc3')],
  [uuid(2), await picture('#3cc', '#c3c', '#666', '#eee')]
]);
/** 三个镜头：2 秒没有配音，1 秒配音，最后 1.5 秒。 */
const film = (frame: FilmFrame = '16:9'): FilmProject => {
  const shots = [uuid(1), uuid(2), uuid(1)].map((image, n) => ({
    ...createFilmShot(uuid(10 + n), image),
    text: ['第一句，有 English 和 123。', '第二句。', ''][n],
    durationMs: [2000, 1000, 1500][n]
  }));
  const voice = { jobId: uuid(20), text: shots[1].text, speaker, durationMs: 1000 };
  shots[1] = { ...shots[1], voice };
  return { ...createFilmProject(uuid(0), shots), frame, speaker };
};
/** 一段配音；一段短音乐；一段没有声音的配音，用来单独量说话时的音乐；一段比片子长的音乐。 */
const sounds: Record<string, Blob> = {
  [uuid(20)]: tone(1000, 440),
  [uuid(21)]: tone(700, 220),
  [uuid(22)]: tone(1000, 0),
  [uuid(23)]: tone(20_000, 220)
};
const port = { assetBlob: async (_: 'audio', jobId: string) => sounds[jobId] };

let store: LocalMediaStore, profileId: string;
beforeEach(async () => {
  profileId = crypto.randomUUID();
  store = await LocalMediaStore.open(profileId);
});
afterEach(async () => {
  await store.close();
});
const files = async (): Promise<string[]> => {
  const found: string[] = [];
  const root = await navigator.storage.getDirectory();
  for await (const [name, entry] of root.entries()) {
    if (!name.includes(profileId) || entry.kind !== 'directory') continue;
    for await (const file of (entry as FileSystemDirectoryHandle).keys()) if (file.endsWith('.mp4')) found.push(file);
  }
  return found;
};
/** 导出一条，返回保存好的文件。 */
async function make(project: FilmProject, progress: (ratio: number) => void = () => undefined, signal?: AbortSignal) {
  const timeline = filmTimeline(project);
  const track = new FilmSoundTrack(port, project, timeline);
  const { id } = await store.saveFilm(
    { id: crypto.randomUUID(), title: '测试', frame: project.frame, frameCount: timeline.frameCount },
    part =>
      runFilmEncoding({
        project,
        images,
        part,
        sound: (start, frames) => track.mix(start, frames),
        progress,
        signal: signal ?? new AbortController().signal
      }),
    signal
  );
  return store.filmBlob(id);
}
async function open(blob: Blob) {
  const input = new Input({ source: new BlobSource(blob), formats: [MP4] });
  return { input, video: (await input.getPrimaryVideoTrack())!, audio: (await input.getPrimaryAudioTrack())! };
}
/** 成片放出来的声音，左声道，从片头算起。 */
async function listen(blob: Blob): Promise<Float32Array> {
  const { audio } = await open(blob);
  const heard = new Float32Array(48_000 * 10);
  for await (const { buffer, timestamp } of new AudioBufferSink(audio).buffers()) {
    const from = Math.round(timestamp * 48_000);
    buffer.getChannelData(0).forEach((value, n) => {
      if (from + n >= 0 && from + n < heard.length) heard[from + n] = value;
    });
  }
  return heard;
}
/** 一格里颜色平均差多少以内算一致。编码会损失一点细节，实测不到 10；字幕或位置不对时有一百多。 */
const CELL_LIMIT = 30;
/** 分成 24 像素见方的小格来比，返回差得最多的一格平均差多少。字幕只占画面一点点，整张平均看不出它没了。 */
function worstCell(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  const totals = new Float64Array(80 * 45);
  for (let at = 0; at < a.length; at += 4) {
    const x = (at / 4) % 1920;
    const y = Math.floor(at / 4 / 1920);
    const cell = Math.floor(y / 24) * 80 + Math.floor(x / 24);
    for (let channel = 0; channel < 3; channel++) totals[cell] += Math.abs(a[at + channel] - b[at + channel]);
  }
  return Math.max(...totals) / (24 * 24 * 3);
}
const loudness = (samples: Float32Array, fromMs: number, toMs: number): number => {
  const part = samples.subarray(fromMs * 48, toMs * 48);
  return Math.sqrt(part.reduce((sum, value) => sum + value * value, 0) / part.length);
};

describe.skipIf(gaps.length > 0)('在真实浏览器里导出成片', () => {
  it.each(['16:9', '9:16', '1:1'] as const)('%s：H.264 加 AAC，1080p，帧数和时长准确', async frame => {
    const project = film(frame);
    const timeline = filmTimeline(project);
    const ratios: number[] = [];
    const { input, video, audio } = await open(await make(project, ratio => ratios.push(ratio)));
    expect([video.codec, audio.codec]).toEqual(['avc', 'aac']);
    expect(await video.getCodecParameterString()).toMatch(/^avc1\.64/);
    expect({ width: video.codedWidth, height: video.codedHeight }).toEqual(filmFrameSize(frame));
    expect((await video.computePacketStats()).packetCount).toBe(timeline.frameCount);
    const seconds = timeline.frameCount / FILM_FPS;
    expect(await video.computeDuration()).toBeCloseTo(seconds, 3);
    expect(Math.abs((await input.computeDuration()) - seconds)).toBeLessThanOrEqual(1 / FILM_FPS);
    expect(ratios[0]).toBe(0);
    expect(ratios).toEqual([...ratios].sort((a, b) => a - b));
  });

  it('不管多长，声音和画面的长度差都不超过一帧', async () => {
    // 声音按 1024 个采样分块，连着 16 种帧数会遇到每一种余数
    for (let frameCount = 30; frameCount < 46; frameCount++) {
      const target = new BufferTarget();
      await encodeFilm(target, {
        size: { width: 320, height: 180 },
        frameCount,
        draw: context => context.fillRect(0, 0, 320, 180),
        sound: async (_, frames) => new Float32Array(frames * FILM_FRAME_SAMPLES * FILM_CHANNELS),
        encoded: () => undefined
      });
      const { audio } = await open(new Blob([target.buffer!]));
      const difference = (await audio.computeDuration()) - frameCount / FILM_FPS;
      expect(Math.abs(difference), `${frameCount} 帧`).toBeLessThan(0.025);
    }
  });

  it.each(['gentle', 'plain', 'bold'] as const)('%s：画面、运动、叠化和字幕同预览逐格一致', async style => {
    const project: FilmProject = { ...film(), style };
    const timeline = filmTimeline(project);
    const { video } = await open(await make(project));
    const pictures = new Map<string, FilmPicture>();
    for (const [jobId, blob] of images) {
      const source = await createImageBitmap(blob);
      pictures.set(jobId, { source, width: source.width, height: source.height });
    }
    const canvas = () => new OffscreenCanvas(1920, 1080).getContext('2d', { willReadFrequently: true })!;
    const [exported, preview] = [canvas(), canvas()];
    const pixels = (context: typeof preview) => context.getImageData(0, 0, 1920, 1080).data;
    const sink = new VideoSampleSink(video);
    const made = async (frame: number) => {
      const sample = (await sink.getSample((frame + 0.5) / FILM_FPS))!;
      sample.draw(exported, 0, 0);
      sample.close();
      return pixels(exported);
    };
    const drawn = (frame: number, shown = project) => {
      drawFilmFrame(preview, shown, timeline, frame, jobId => pictures.get(jobId)!);
      return pixels(preview);
    };
    const cut = timeline.shots[1].startFrame;
    for (const frame of [0, 30, cut, cut + 20, timeline.frameCount - 1])
      expect(worstCell(await made(frame), drawn(frame)), `第 ${frame} 帧`).toBeLessThan(CELL_LIMIT);

    // 同一个办法要认得出错的画面，上面的一致才算数
    const shown = await made(30);
    const say = (text: string) => ({ ...project, shots: project.shots.map(shot => ({ ...shot, text })) });
    const wrong = { 没有字幕: drawn(30, say('')), 别的镜头的字幕: drawn(30, say('第二句。')) };
    if (FILM_STYLES[style].motion !== 'none') Object.assign(wrong, { 画面停在开头不动: drawn(0) });
    for (const [name, picture] of Object.entries(wrong))
      expect(worstCell(shown, picture), name).toBeGreaterThan(CELL_LIMIT * 2);
  });

  it('配音在自己的时刻响起，音乐循环、压低、淡出', async () => {
    const project = film();
    const voiced = await listen(await make(project));
    const { startMs, durationMs } = filmTimeline(project).shots[1].voice!;
    const onset = voiced.findIndex(value => Math.abs(value) > 0.1) / 48;
    expect(Math.abs(onset - startMs)).toBeLessThan(40);
    expect(loudness(voiced, startMs + 100, startMs + durationMs - 100)).toBeCloseTo(
      (0.75 * 20_000) / 32_768 / Math.SQRT2,
      1
    );
    expect(loudness(voiced, 0, startMs - 100)).toBeLessThan(0.001);

    const scored = await listen(await make({ ...project, narration: false, music: { jobId: uuid(21) } }));
    const level = (0.55 * 20_000) / 32_768 / Math.SQRT2;
    for (const at of [300, 1000, 1700]) expect(loudness(scored, at, at + 200)).toBeCloseTo(level, 1);
    // 片长 4.5 秒，最后两秒淡出
    expect(loudness(scored, 3400, 3600)).toBeCloseTo(level / 2, 1);
    expect(loudness(scored, 4400, 4500)).toBeLessThan(level * 0.1);
  });

  it('音乐比片子长时截断并淡出，说话时压低', async () => {
    const project = film();
    const [first, spoken, last] = project.shots;
    const quiet = { ...spoken, voice: { ...spoken.voice!, jobId: uuid(22) } };
    // 说完以后留够时间，量恢复和淡出
    const shots = [first, quiet, { ...last, durationMs: 5000 }];
    const heard = await listen(await make({ ...project, shots, music: { jobId: uuid(23) } }));
    const { startMs, durationMs } = filmTimeline({ ...project, shots }).shots[1].voice!;
    const endMs = (filmTimeline({ ...project, shots }).frameCount * 1000) / FILM_FPS;
    const level = (0.55 * 20_000) / 32_768 / Math.SQRT2;
    expect(loudness(heard, 300, 800)).toBeCloseTo(level, 1);
    expect(loudness(heard, startMs + 100, startMs + durationMs - 100)).toBeLessThan(level * 0.35);
    expect(loudness(heard, endMs - 2600, endMs - 2100)).toBeCloseTo(level, 1);
    expect(loudness(heard, endMs - 100, endMs)).toBeLessThan(level * 0.1);
    expect(loudness(heard, endMs + 100, endMs + 500)).toBe(0);
  });

  it('取消以后不留文件，还可以再导出', async () => {
    const long = film();
    long.shots[2] = { ...long.shots[2], durationMs: 60_000 };
    const abort = new AbortController();
    let ratio = 0;
    const making = make(long, now => (ratio = now), abort.signal);
    await vi.waitFor(() => expect(ratio).toBeGreaterThan(0), 20_000);
    const asked = performance.now();
    abort.abort();
    await expect(making).rejects.toMatchObject({ name: 'AbortError' });
    expect(performance.now() - asked).toBeLessThan(3000);
    expect(await store.films()).toEqual([]);
    expect(await files()).toEqual([]);
    expect((await make(film())).size).toBeGreaterThan(10_000);
  });

  it('有一段声音读不出来就停下，说明原因，不留文件', async () => {
    const project = { ...film(), music: { jobId: uuid(99) } };
    await expect(make(project)).rejects.toThrow();
    expect(await store.films()).toEqual([]);
    expect(await files()).toEqual([]);
  });
});

it.runIf(inject('filmExportRequired'))('这台机器能编码，上面的导出用例都跑了', () => {
  expect(gaps).toEqual([]);
});

describe.runIf(gaps.length > 0)('浏览器缺少编码能力', () => {
  it('开始前就说明缺什么，不留文件', async () => {
    const problem = await make(film()).catch((error: unknown) => error);
    expect(problem).toBeInstanceOf(FilmGapError);
    expect((problem as FilmGapError).gaps).toEqual(gaps);
    expect(await store.films()).toEqual([]);
    expect(await files()).toEqual([]);
  });
});
