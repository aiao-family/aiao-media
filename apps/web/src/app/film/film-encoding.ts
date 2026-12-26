import type { FilmProject } from '@aiao-media/domain/film';
import type { FilmPart } from '../../local-data';
import type { FilmGap } from './film-format';

/** 页面发给导出线程的消息。 */
export type FilmExportRequest =
  | { type: 'export'; project: FilmProject; images: ReadonlyMap<string, Blob>; part: FilmPart }
  | { type: 'sound'; samples: Float32Array<ArrayBuffer> }
  | { type: 'cancel' };
/** 导出线程发回来的消息。 */
export type FilmExportReply =
  | { type: 'checked'; gaps: FilmGap[] }
  | { type: 'sound'; startFrame: number; frames: number }
  | { type: 'progress'; ratio: number }
  | { type: 'done' }
  | { type: 'failed'; full: boolean; message: string };

/** 这个环境编不出成片。 */
export class FilmGapError extends Error {
  constructor(readonly gaps: readonly FilmGap[]) {
    super('当前环境不能编码成片。');
    this.name = 'FilmGapError';
  }
}
/** 本机空间不够，成片没有写完。 */
export class FilmSpaceError extends Error {
  constructor() {
    super('本机空间不足。');
    this.name = 'FilmSpaceError';
  }
}

/** 试编码最多等多久。旧版 Safari 的编码器可能一直没有反应。 */
const CHECK_LIMIT_MS = 10_000;
/** 要求停下以后最多等多久。正常不到 0.2 秒，编码器没有反应时不能一直等。 */
const STOP_LIMIT_MS = 3000;

export interface FilmEncoding {
  project: FilmProject;
  /** 用到的图片，按标识。 */
  images: ReadonlyMap<string, Blob>;
  part: FilmPart;
  /** 混出从某一帧起的一段声音。 */
  sound(startFrame: number, frames: number): Promise<Float32Array<ArrayBuffer>>;
  /** 编了多少，从 0 到 1。检查通过时先报一次 0。 */
  progress(ratio: number): void;
  signal: AbortSignal;
}

const createWorker = () => new Worker(new URL('./film-export.worker', import.meta.url), { type: 'module' });

/** 在后台线程里检查编码能力，再把成片编码进文件，页面照样可以操作。取消或失败时，等线程放开文件才抛错。 */
export async function runFilmEncoding(encoding: FilmEncoding, create: () => Worker = createWorker): Promise<void> {
  const { project, images, part, signal } = encoding;
  signal.throwIfAborted();
  const worker = create();
  const post = (request: FilmExportRequest, transfer: Transferable[] = []) => worker.postMessage(request, transfer);
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const finished = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  let timer = window.setTimeout(() => reject(new FilmGapError(['trial'])), CHECK_LIMIT_MS);
  let stopped: unknown = null;
  /** 让线程停下，等它放开文件再报原因。 */
  const stop = (reason: unknown) => {
    stopped ??= reason;
    post({ type: 'cancel' });
    clearTimeout(timer);
    timer = window.setTimeout(() => reject(stopped), STOP_LIMIT_MS);
  };
  const cancel = () => stop(signal.reason);

  const answer = (reply: FilmExportReply): void => {
    switch (reply.type) {
      case 'checked':
        if (reply.gaps.length) reject(new FilmGapError(reply.gaps));
        else if (!stopped) {
          clearTimeout(timer);
          encoding.progress(0);
        }
        break;
      case 'sound':
        encoding
          .sound(reply.startFrame, reply.frames)
          .then(samples => post({ type: 'sound', samples }, [samples.buffer]), stop);
        break;
      case 'progress':
        encoding.progress(reply.ratio);
        break;
      case 'done':
        resolve();
        break;
      case 'failed':
        reject(stopped ?? (reply.full ? new FilmSpaceError() : new Error(reply.message)));
    }
  };

  signal.addEventListener('abort', cancel, { once: true });
  worker.onerror = event => reject(new Error(event.message || '导出程序没有加载成功。'));
  worker.onmessage = ({ data }: MessageEvent<FilmExportReply>) => answer(data);
  post({ type: 'export', project, images, part });
  try {
    await finished;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    worker.terminate();
  }
}
