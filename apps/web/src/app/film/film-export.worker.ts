import { filmFrameSize, filmScene, filmTimeline } from '@aiao-media/domain/film';
import { StreamTarget, type StreamTargetChunk } from 'mediabunny';
import type { FilmPart } from '../../local-data';
import { drawFilmFrame, type FilmPicture } from './film-canvas';
import { encodeFilm, tryEncoder } from './film-encoder';
import type { FilmExportReply, FilmExportRequest } from './film-encoding';
import { filmEncoderGaps } from './film-format';

/** 只在后台线程里有的写文件办法，网页的类型声明里没有。 */
interface PartHandle {
  write(data: Uint8Array<ArrayBuffer>, options: { at: number }): number;
  flush(): void;
  close(): void;
}
type PartFile = FileSystemFileHandle & { createSyncAccessHandle(): Promise<PartHandle> };
type ExportRequest = Extract<FilmExportRequest, { type: 'export' }>;

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<FilmExportRequest>) => void) | null;
  postMessage(reply: FilmExportReply): void;
};
/** 多久报一次进度。同时把线程让出来，才收得到取消。 */
const REPORT_MS = 200;

const cancelling = new AbortController();
let deliver: ((samples: Float32Array<ArrayBuffer>) => void) | null = null;

/** 混音只能在页面里做，向它要一段。 */
function askSound(startFrame: number, frames: number): Promise<Float32Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    cancelling.signal.throwIfAborted();
    cancelling.signal.addEventListener('abort', () => reject(cancelling.signal.reason), { once: true });
    deliver = resolve;
    scope.postMessage({ type: 'sound', startFrame, frames });
  });
}

/** 按需解码图片，用不到的马上放掉。原图可能很大，20 张一起解码会占几百 MB。 */
class Pictures {
  private readonly decoded = new Map<string, ImageBitmap>();

  constructor(private readonly images: ReadonlyMap<string, Blob>) {}

  async use(jobIds: readonly string[]): Promise<void> {
    for (const [jobId, bitmap] of this.decoded)
      if (!jobIds.includes(jobId)) {
        bitmap.close();
        this.decoded.delete(jobId);
      }
    for (const jobId of jobIds)
      if (!this.decoded.has(jobId)) this.decoded.set(jobId, await createImageBitmap(this.images.get(jobId)!));
  }

  get(jobId: string): FilmPicture {
    const bitmap = this.decoded.get(jobId)!;
    return { source: bitmap, width: bitmap.width, height: bitmap.height };
  }
}

async function openPart({ directory, name }: FilmPart): Promise<PartHandle> {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(directory);
  return ((await folder.getFileHandle(name, { create: true })) as PartFile).createSyncAccessHandle();
}

/** 编好一块写一块。文件的开头要等写完再补，所以每块都带着位置。 */
function writeTo(handle: PartHandle): StreamTarget {
  const write = ({ data, position }: StreamTargetChunk) => {
    if (handle.write(data, { at: position }) !== data.byteLength)
      throw new DOMException('没有全部写进文件。', 'QuotaExceededError');
  };
  return new StreamTarget(new WritableStream({ write }), { chunked: true, chunkSize: 4 * 1024 * 1024 });
}

async function encode({ project, images, part }: ExportRequest): Promise<void> {
  const timeline = filmTimeline(project);
  const pictures = new Pictures(images);
  const handle = await openPart(part);
  let reportedAt = performance.now();
  try {
    await encodeFilm(writeTo(handle), {
      size: filmFrameSize(project.frame),
      frameCount: timeline.frameCount,
      draw: async (context, frame) => {
        await pictures.use(filmScene(project, timeline, frame).layers.map(layer => layer.imageJobId));
        drawFilmFrame(context, project, timeline, frame, jobId => pictures.get(jobId));
      },
      sound: askSound,
      encoded: async frames => {
        if (performance.now() - reportedAt < REPORT_MS) return;
        reportedAt = performance.now();
        scope.postMessage({ type: 'progress', ratio: frames / timeline.frameCount });
        await new Promise(resolve => setTimeout(resolve));
        cancelling.signal.throwIfAborted();
      }
    });
    handle.flush();
  } finally {
    handle.close();
  }
}

async function run(request: ExportRequest): Promise<void> {
  const gaps = await filmEncoderGaps(request.project.frame);
  if (!gaps.length)
    await tryEncoder(filmFrameSize(request.project.frame)).catch(() => {
      gaps.push('trial');
    });
  scope.postMessage({ type: 'checked', gaps });
  if (gaps.length) return;
  await encode(request);
  scope.postMessage({ type: 'done' });
}

scope.onmessage = ({ data }) => {
  if (data.type === 'cancel') cancelling.abort();
  else if (data.type === 'sound') deliver?.(data.samples);
  else
    run(data).catch((error: unknown) => {
      const { name, message } = error as Error;
      scope.postMessage({ type: 'failed', full: name === 'QuotaExceededError', message });
    });
};
// 程序加载好了，页面从这时起才算试编码的时间
scope.postMessage({ type: 'ready' });
