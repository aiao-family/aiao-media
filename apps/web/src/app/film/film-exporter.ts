import { filmTimeline, type FilmProject } from '@aiao-media/domain/film';
import { computed, signal } from '@angular/core';
import type { LocalFilmSummary, LocalMediaStore } from '../../local-data';
import { nativeBackend } from '../../platform/local-backend';
import { FilmGapError, FilmSpaceError, runFilmEncoding } from './film-encoding';
import type { FilmGap } from './film-format';
import { FilmSoundTrack } from './film-sound';

/** 导出做到哪了：没有在导出、检查环境、编码、存进作品库。 */
export type FilmExportPhase = 'idle' | 'checking' | 'encoding' | 'saving';
/** 导出要用到的存储，`LocalMediaStore` 就是。 */
export type FilmExportStore = Pick<LocalMediaStore, 'assetBlob' | 'backupImage' | 'saveFilm'>;

const gapNames: Record<Exclude<FilmGap, 'trial'>, string> = {
  video: '画面编码（H.264）',
  audio: '声音编码（AAC）'
};

/** 说明这个环境为什么不能导出、可以换用什么。 */
export function filmGapMessage(gaps: readonly FilmGap[], native: boolean = nativeBackend): string {
  const names = gaps.flatMap(gap => (gap === 'trial' ? [] : [gapNames[gap]]));
  const reason = names.length ? `缺少${names.join('和')}` : '说自己能编码视频，实际编不出来';
  return native ?
      `这台电脑的系统组件${reason}，安装版不能导出成片。更新系统后再试，或者用 Chrome 或 Edge 打开网页版重新做。`
    : `这个浏览器${reason}，不能导出成片。请用 Mac 或 Windows 电脑上最新的 Chrome 或 Edge。`;
}

/** `hidden` 是导出时页面被收起或完全挡住过。macOS 会把这样的页面放得很慢，编码器等不到就报错。 */
function explain(error: unknown, hidden: boolean): string {
  if (error instanceof FilmGapError) return filmGapMessage(error.gaps);
  const { name, message } = error as Error;
  if (error instanceof FilmSpaceError || name === 'QuotaExceededError')
    return '本机空间不足，成片没有写完，已经清掉。清理一些空间后可以再导出，工程没有受影响。';
  if (name === 'LocalMediaError') return message;
  if (hidden)
    return `没有导出成功：导出时这个页面被收起或挡住过，系统会把它放慢。请让页面一直留在屏幕上，再试一次。工程没有受影响。（${message}）`;
  return `没有导出成功，工程没有受影响，可以再试一次。（${message}）`;
}

/** 把工程导出成一条本机作品。一份本机副本用一个，同时只做一条。 */
export class FilmExporter {
  private stopping: AbortController | null = null;
  private running: Promise<void> = Promise.resolve();

  readonly phase = signal<FilmExportPhase>('idle');
  readonly busy = computed(() => this.phase() !== 'idle');
  /** 编码了多少，从 0 到 1。 */
  readonly ratio = signal(0);
  readonly problem = signal('');
  readonly notice = signal('');
  /** 刚导出好的成片。 */
  readonly finished = signal<LocalFilmSummary | null>(null);

  constructor(
    private readonly store: FilmExportStore,
    private readonly run = runFilmEncoding
  ) {}

  /** 按现在的内容导出，之后再改工程不影响这一条。结果看 `finished` 和 `problem`，不抛错。 */
  start(project: FilmProject, title: string): Promise<void> {
    if (!this.busy()) this.running = this.export(project, title);
    return this.running;
  }

  cancel(): void {
    this.stopping?.abort();
  }

  /** 等正在导出的那一条结束，不管是做完、失败还是取消。 */
  settled(): Promise<void> {
    return this.running;
  }

  private async export(project: FilmProject, title: string): Promise<void> {
    const { signal } = (this.stopping = new AbortController());
    const timeline = filmTimeline(project);
    this.problem.set('');
    this.notice.set('');
    this.finished.set(null);
    this.ratio.set(0);
    this.phase.set('checking');
    let hidden = document.hidden;
    const watch = () => (hidden ||= document.hidden);
    document.addEventListener('visibilitychange', watch);
    try {
      const film = { id: crypto.randomUUID(), title, frame: project.frame, frameCount: timeline.frameCount };
      const saved = await this.store.saveFilm(
        film,
        async part => {
          const track = new FilmSoundTrack(this.store, project, timeline);
          await this.run({
            project,
            images: await this.images(project),
            part,
            sound: (startFrame, frames) => track.mix(startFrame, frames),
            progress: ratio => {
              this.phase.set('encoding');
              this.ratio.set(ratio);
            },
            signal
          });
          this.phase.set('saving');
        },
        signal
      );
      this.finished.set(saved);
    } catch (error) {
      if (signal.aborted) this.notice.set('已取消导出，没有留下文件。');
      else this.problem.set(explain(error, hidden));
    } finally {
      document.removeEventListener('visibilitychange', watch);
      this.phase.set('idle');
    }
  }

  private async images(project: FilmProject): Promise<Map<string, Blob>> {
    const images = new Map<string, Blob>();
    for (const jobId of new Set(project.shots.map(shot => shot.imageJobId)))
      try {
        images.set(jobId, (await this.store.backupImage(jobId)).blob);
      } catch {
        throw new Error('有一张图片读不出来');
      }
    return images;
  }
}
