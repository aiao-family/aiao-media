import { filmTimeline, type FilmProject } from '@aiao-media/domain/film';
import { computed, signal } from '@angular/core';
import type { LocalFilmSummary, LocalMediaStore } from '../../local-data';
import { LocalMediaError } from '../../local-data/local-media-error';
import { nativeBackend } from '../../platform/local-backend';
import { FilmGapError, FilmSpaceError, FilmStalledError, runFilmEncoding } from './film-encoding';
import { filmExportIssues, FilmSourceError, readFilmSource, type FilmShotNames } from './film-export-issues';
import type { FilmGap } from './film-format';
import { FilmSoundTrack } from './film-sound';

/** 导出做到哪了：没有在导出、检查环境、编码、存进作品库。 */
export type FilmExportPhase = 'idle' | 'checking' | 'encoding' | 'saving';
/** 导出要用到的存储，`LocalMediaStore` 就是。 */
export type FilmExportStore = Pick<LocalMediaStore, 'assetBlob' | 'backupImage' | 'missingFilmSources' | 'saveFilm'>;

const gapNames: Record<Exclude<FilmGap, 'trial'>, string> = {
  video: '画面编码（H.264）',
  audio: '声音编码（AAC）'
};

/** 消息里提到一部成片时的叫法，太长就截短。 */
export function filmName(title: string): string {
  const letters = [...title];
  return `「${letters.length > 20 ? `${letters.slice(0, 20).join('')}…` : title}」`;
}

/** 说的是开始导出时的那一份，之后顺序可能变了：有文案的按文案点名，最多列三个。 */
const byText: FilmShotNames = affected => {
  const names = affected.flatMap(({ shot }) => (shot.text.trim() ? [filmName(shot.text.trim())] : []));
  const blank = affected.filter(({ shot }) => !shot.text.trim()).map(({ at }) => at);
  const more = names.length > 3 ? `等 ${names.length} 个镜头` : '';
  return [
    ...(names.length ? [`镜头${names.slice(0, 3).join('、')}${more}`] : []),
    ...(blank.length ? [`开始导出时的第 ${blank.join('、')} 个镜头`] : [])
  ].join('和');
};

/** 这里不能导出时可以换用什么。 */
const elsewhere = (native: boolean): string =>
  native ?
    '更新系统后再试，或者用 Chrome 或 Edge 打开网页版重新做。'
  : '请用 Mac 或 Windows 电脑上最新的 Chrome 或 Edge。';

/** 说明这个环境为什么不能导出、可以换用什么。 */
export function filmGapMessage(gaps: readonly FilmGap[], native: boolean = nativeBackend): string {
  const names = gaps.flatMap(gap => (gap === 'trial' ? [] : [gapNames[gap]]));
  const reason = names.length ? `缺少${names.join('和')}` : '说自己能编码视频，实际编不出来';
  const subject = native ? `这台电脑的系统组件${reason}，安装版` : `这个浏览器${reason}，`;
  return `${subject}不能导出成片。${elsewhere(native)}`;
}

/** `hidden` 是导出时页面被收起或完全挡住过。macOS 会把这样的页面放得很慢，编码器等不到就报错，试编码也通不过。 */
function explain(error: unknown, hidden: boolean): string {
  const { name, message } = error as Error;
  const untried = error instanceof FilmStalledError || (error instanceof FilmGapError && error.gaps.includes('trial'));
  if (error instanceof FilmGapError && !(untried && hidden)) return filmGapMessage(error.gaps);
  if (error instanceof FilmSpaceError || name === 'QuotaExceededError')
    return '本机空间不足，成片没有写完，已经清掉。清理一些空间后可以再导出，工程没有受影响。';
  if (name === 'LocalMediaError') return message;
  const detail = untried ? '' : `（${message}）`;
  if (hidden)
    return `导出时这个页面被收起或挡住过，系统会把它放慢。请让页面一直留在屏幕上，再试一次。工程没有受影响。${detail}`;
  if (untried) return `试着编码时一直没有反应。工程没有受影响，可以再试一次；还是这样的话，${elsewhere(nativeBackend)}`;
  return `工程没有受影响，可以再试一次。${detail}`;
}

/** 把工程导出成一条本机作品。一份本机副本用一个，同时只做一条。 */
export class FilmExporter {
  /** 正在导出或刚导出的是哪一部。换到别的工程也看得到，消息里都要写上。 */
  private readonly title = signal('');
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
  /** 做到哪了，或者结果怎么样。 */
  readonly message = computed(() => {
    const name = filmName(this.title());
    switch (this.phase()) {
      case 'checking':
        return `正在检查这台设备能不能导出${name}…`;
      case 'encoding':
        return `正在导出${name}…`;
      case 'saving':
        return `正在把${name}存进图库…`;
    }
    return this.finished() ? `${name}已导出，存在图库里。` : this.problem() || this.notice();
  });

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

  /** 图库里删掉了一条成片。刚导出的就是它的话，不再说它存在图库里。 */
  forget(id: string): void {
    if (this.finished()?.id === id) this.finished.set(null);
  }

  private async export(project: FilmProject, title: string): Promise<void> {
    const { signal } = (this.stopping = new AbortController());
    const timeline = filmTimeline(project);
    this.title.set(title);
    this.problem.set('');
    this.notice.set('');
    this.finished.set(null);
    this.ratio.set(0);
    this.phase.set('checking');
    let hidden = document.hidden;
    const watch = () => (hidden ||= document.hidden);
    document.addEventListener('visibilitychange', watch);
    try {
      const lost = await this.lostSources(project);
      if (lost) throw new LocalMediaError('corrupt', lost);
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
      if (signal.aborted) this.notice.set(`已取消导出${filmName(title)}，没有留下文件。`);
      else this.problem.set(`${filmName(title)}没有导出成功：${await this.reason(project, error, hidden)}`);
    } finally {
      document.removeEventListener('visibilitychange', watch);
      this.phase.set('idle');
    }
  }

  private async images(project: FilmProject): Promise<Map<string, Blob>> {
    const images = new Map<string, Blob>();
    for (const jobId of new Set(project.shots.map(shot => shot.imageJobId)))
      images.set(jobId, (await readFilmSource(jobId, () => this.store.backupImage(jobId))).blob);
    return images;
  }

  private async reason(project: FilmProject, error: unknown, hidden: boolean): Promise<string> {
    // 本机数据这时可能已经读不了，那就说原来的原因
    const lost = error instanceof FilmSourceError && (await this.lostSources(project, error.jobId).catch(() => ''));
    return lost || explain(error, hidden);
  }

  /** 哪些镜头的素材不在本机，都在时是空的。`unreadable` 是登记还在、但是读不出来的。 */
  private async lostSources(project: FilmProject, unreadable = ''): Promise<string> {
    const { shots, music } = await this.store.missingFilmSources(project);
    const lost = new Map(shots.map(shot => [shot.shotId, shot]));
    const images = project.shots.map(({ id, imageJobId }) => {
      const missing = lost.get(id)?.image || imageJobId === unreadable;
      return [imageJobId, missing ? 'missing' : 'ready'] as const;
    });
    const voices = project.shots.flatMap(({ id, voice }) => (voice && !lost.get(id)?.voice ? [voice.jobId] : []));
    const audio = new Set([...voices, ...(project.music && !music ? [project.music.jobId] : [])]);
    audio.delete(unreadable);
    return filmExportIssues(project, { images: new Map(images), audio, crowded: new Set() }, byText).blocking.join('');
  }
}
