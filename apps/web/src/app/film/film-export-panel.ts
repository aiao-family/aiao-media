import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  Injector,
  input,
  output,
  signal
} from '@angular/core';
import type { LocalFilmSummary, LocalMediaStore } from '../../local-data';
import { saveDownload } from '../../platform/local-backend';
import type { FilmExportIssues } from './film-export-issues';
import type { FilmExporter, FilmExportPhase } from './film-exporter';

const phases: Record<FilmExportPhase, string> = {
  idle: '',
  checking: '正在检查这台设备能不能导出…',
  encoding: '正在导出…',
  saving: '正在存进图库…'
};

/** 导出按钮、导出前的提示、进度和结果。没有打开工程时只显示正在导出的和刚导出好的。 */
@Component({
  selector: 'app-film-export-panel',
  host: { '(window:beforeunload)': 'askBeforeClosing($event)' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (exporter().busy()) {
      <div class="film-export-line">
        <span role="status">{{ phase() }}</span>
        <progress [value]="exporter().ratio()" aria-label="导出进度" max="1"></progress>
        <span>{{ percent() }}%</span>
        <button class="secondary sm" (click)="cancel()" type="button">取消导出</button>
      </div>
      <p>
        可以继续编辑或去本站别的页面，改动不会进入这一条。请让这个页面一直留在屏幕上：关闭就没了，最小化、
        切到别的标签页或被完全挡住，会很慢，也可能失败。
      </p>
    } @else if (issues(); as issues) {
      <button
        class="primary"
        id="film-export"
        [disabled]="issues.loading || !!issues.blocking.length || !!unsupported()"
        (click)="start.emit()"
        aria-describedby="film-export-help"
        type="button"
      >
        导出视频
      </button>
      <div id="film-export-help">
        @if (unsupported()) {
          <p class="film-warning">{{ unsupported() }}</p>
        }
        @for (message of issues.blocking; track message) {
          <p class="film-warning">{{ message }}</p>
        }
        @for (message of issues.notes; track message) {
          <p>{{ message }}</p>
        }
        @if (issues.loading) {
          <p>正在读取素材…</p>
        }
      </div>
    }
    <p [hidden]="!exporter().notice()" role="status">{{ exporter().notice() }}</p>
    @if (exporter().problem(); as problem) {
      <p class="film-warning" role="alert">{{ problem }}</p>
    }
    @if (exporter().finished(); as film) {
      <div class="film-export-line">
        <span role="status">「{{ film.title }}」已导出，存在图库里。</span>
        <button class="secondary sm" [disabled]="downloading()" (click)="download(film)" type="button">下载视频</button>
        <button class="secondary sm" (click)="openLibrary.emit($event)" type="button">去图库看</button>
      </div>
      @if (downloadProblem()) {
        <p class="film-warning" role="alert">{{ downloadProblem() }}</p>
      }
    }
  `,
  styles: `
    :host {
      display: block;
      margin-top: 16px;
    }
    p {
      margin: 8px 0 0;
      color: var(--muted);
      font-size: 13px;
      line-height: 1.7;
    }
    .film-warning {
      color: var(--danger);
    }
    .film-export-line {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-size: 13px;
    }
    progress {
      flex: 1 1 100px;
      min-width: 0;
      accent-color: var(--accent);
    }
  `
})
export class FilmExportPanel {
  private readonly injector = inject(Injector);

  readonly store = input.required<LocalMediaStore>();
  readonly exporter = input.required<FilmExporter>();
  /** 导出前发现的问题，没有打开工程时为空。 */
  readonly issues = input<FilmExportIssues | null>(null);
  /** 这个环境不能导出的原因，能导出时是空的。 */
  readonly unsupported = input('');
  readonly start = output();
  readonly openLibrary = output<Event>();

  readonly downloading = signal(false);
  readonly downloadProblem = signal('');
  readonly phase = computed(() => phases[this.exporter().phase()]);
  readonly percent = computed(() => Math.floor(this.exporter().ratio() * 100));

  /** 关掉网页这一条就没了，让浏览器先问一声。 */
  askBeforeClosing(event: Event): void {
    if (this.exporter().busy()) event.preventDefault();
  }

  cancel(): void {
    this.exporter().cancel();
    // 取消按钮会消失，焦点回到导出按钮上
    const back = () =>
      afterNextRender(() => document.getElementById('film-export')?.focus(), { injector: this.injector });
    void this.exporter().settled().then(back);
  }

  async download(film: LocalFilmSummary): Promise<void> {
    this.downloading.set(true);
    this.downloadProblem.set('');
    try {
      await saveDownload(await this.store().filmBlob(film.id), `film-${film.id}.mp4`);
    } catch (error) {
      this.downloadProblem.set(error instanceof Error ? error.message : '下载失败，成片还在图库里。');
    } finally {
      this.downloading.set(false);
    }
  }
}
