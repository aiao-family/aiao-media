import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  input,
  output,
  signal,
  viewChild
} from '@angular/core';
import type { LocalFilmSummary, LocalMediaStore } from '../../local-data';
import { saveDownload } from '../../platform/local-backend';
import type { FilmExportIssues } from './film-export-issues';
import type { FilmExporter } from './film-exporter';
import { keepFocus } from './keep-focus';

/** 导出按钮、导出前的提示、进度和结果。没有打开工程时只显示正在导出的和刚导出好的。 */
@Component({
  selector: 'app-film-export-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <!-- 没有内容时也留在页面上：读屏只播报已有区域里的变化 -->
    <p
      #status
      [class.film-warning]="!exporter().busy() && exporter().problem()"
      [class.sr-only]="!exporter().message()"
      role="status"
      tabindex="-1"
    >
      {{ exporter().message() }}
    </p>
    @if (exporter().busy()) {
      <div class="film-export-line">
        <progress [value]="exporter().ratio()" aria-label="导出进度" max="1"></progress>
        <span>{{ percent() }}%</span>
        <button class="secondary sm" #stop (click)="exporter().cancel()" type="button">取消导出</button>
      </div>
      <p>
        可以继续编辑或去本站别的页面，改动不会进入这一条。请让这个页面一直留在屏幕上：关闭就没了，最小化、
        切到别的标签页或被完全挡住，会很慢，也可能失败。
      </p>
    } @else {
      @if (exporter().finished(); as film) {
        <div class="film-export-line">
          <button class="secondary sm" [disabled]="downloading()" (click)="download(film)" type="button">
            下载视频
          </button>
          <button class="secondary sm" (click)="openLibrary.emit($event)" type="button">去图库看</button>
        </div>
        @if (failedDownload()?.id === film.id) {
          <p class="film-warning" role="alert">{{ failedDownload()?.message }}</p>
        }
      }
      @if (issues(); as issues) {
        <button
          class="primary"
          id="film-export"
          #begin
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
    }
  `,
  styles: `
    :host {
      display: block;
    }
    #film-export {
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
      margin-top: 8px;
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
  private readonly status = viewChild.required<ElementRef<HTMLElement>>('status');
  private readonly stop = viewChild<ElementRef<HTMLElement>>('stop');
  private readonly begin = viewChild<ElementRef<HTMLButtonElement>>('begin');

  readonly store = input.required<LocalMediaStore>();
  readonly exporter = input.required<FilmExporter>();
  /** 导出前发现的问题，没有打开工程时为空。 */
  readonly issues = input<FilmExportIssues | null>(null);
  /** 这个环境不能导出的原因，能导出时是空的。 */
  readonly unsupported = input('');
  readonly start = output();
  readonly openLibrary = output<Event>();

  readonly downloading = signal(false);
  /** 没有下载成功的是哪一条、为什么。 */
  readonly failedDownload = signal<{ id: string; message: string } | null>(null);
  readonly percent = computed(() => Math.floor(this.exporter().ratio() * 100));

  constructor() {
    // 导出和取消的按钮会互相替换。取消以后回到导出按钮，别的结束方式到结果上
    keepFocus(
      () => this.exporter().busy(),
      () => {
        if (this.exporter().busy()) return this.stop()?.nativeElement;
        const begin = this.exporter().notice() ? this.begin()?.nativeElement : undefined;
        return begin && !begin.disabled ? begin : this.status().nativeElement;
      }
    );
  }

  async download(film: LocalFilmSummary): Promise<void> {
    this.downloading.set(true);
    this.failedDownload.set(null);
    try {
      await saveDownload(await this.store().filmBlob(film.id), `film-${film.id}.mp4`);
    } catch (error) {
      const message = error instanceof Error ? error.message : '下载失败，成片还在图库里。';
      this.failedDownload.set({ id: film.id, message });
    } finally {
      this.downloading.set(false);
    }
  }
}
