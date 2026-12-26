import { createFilmProject, createFilmShot, type FilmProject } from '@aiao-media/domain/film';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalMediaError } from '../../local-data/local-media-error';
import { FilmGapError, FilmSpaceError, type FilmEncoding } from './film-encoding';
import { FilmExporter } from './film-exporter';
import { fakeStore, uuid } from './film-fixture';

const project: FilmProject = createFilmProject(uuid(0), [
  createFilmShot(uuid(1), uuid(100)),
  createFilmShot(uuid(2), uuid(101)),
  createFilmShot(uuid(3), uuid(100))
]);

describe('导出一条成片', () => {
  afterEach(() => void vi.restoreAllMocks());

  /** 编码由用例控制：`finish` 做完，`fail` 出错。 */
  function rig() {
    const source = fakeStore(2);
    let encoding: FilmEncoding | undefined;
    let finish!: () => void;
    let fail!: (error: unknown) => void;
    const run = vi.fn((next: FilmEncoding) => {
      encoding = next;
      return new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = reject;
        next.signal.addEventListener('abort', () => reject(next.signal.reason));
      });
    });
    const exporter = new FilmExporter(source.store, run);
    const begin = async () => {
      const done = exporter.start(project, '第一句');
      await vi.waitFor(() => expect(encoding).toBeDefined());
      return { done, encoding: encoding! };
    };
    return { source, exporter, run, begin, finish: () => finish(), fail: (error: unknown) => fail(error) };
  }

  it('先检查再编码，存好以后给出这条成片', async () => {
    const page = rig();
    const { done, encoding } = await page.begin();
    expect(page.exporter.phase()).toBe('checking');
    // 同一张图片只读一次
    expect([...encoding.images.keys()]).toEqual([uuid(100), uuid(101)]);
    encoding.progress(0);
    encoding.progress(0.4);
    expect([page.exporter.phase(), page.exporter.ratio()]).toEqual(['encoding', 0.4]);
    page.finish();
    await done;
    expect(page.exporter.busy()).toBe(false);
    expect(page.exporter.finished()).toMatchObject({ kind: 'film', title: '第一句', durationMs: 9000 });
    expect(page.source.calls.saveFilm.mock.calls[0][0]).toMatchObject({ frame: '16:9', frameCount: 270 });
  });

  it('正在导出时再点没有作用', async () => {
    const page = rig();
    const { done } = await page.begin();
    void page.exporter.start(project, '再来');
    page.finish();
    await done;
    expect(page.run).toHaveBeenCalledOnce();
    expect(page.source.films.map(film => film.title)).toEqual(['第一句']);
  });

  it('取消以后不报错，说明没有留下文件，还可以再导出', async () => {
    const page = rig();
    const { done } = await page.begin();
    page.exporter.cancel();
    await done;
    expect(page.exporter.busy()).toBe(false);
    expect(page.exporter.problem()).toBe('');
    expect(page.exporter.notice()).toContain('已取消');
    expect(page.exporter.finished()).toBeNull();
    const again = page.exporter.start(project, '第一句');
    await vi.waitFor(() => expect(page.run).toHaveBeenCalledTimes(2));
    expect(page.exporter.notice()).toBe('');
    page.finish();
    await again;
    expect(page.exporter.finished()).not.toBeNull();
  });

  it.each([
    [new FilmGapError(['audio']), /缺少声音编码（AAC）.*Chrome 或 Edge/],
    [new FilmGapError(['video', 'audio']), /缺少画面编码（H\.264）和声音编码（AAC）/],
    [new FilmGapError(['trial']), /实际编不出/],
    [new FilmSpaceError(), /空间不足/],
    [new DOMException('full', 'QuotaExceededError'), /空间不足/],
    [new LocalMediaError('conflict', '另一个窗口正在导出成片，等它做完再试。'), /^另一个窗口正在导出成片/],
    [new Error('encoder crashed'), /没有导出成功.*encoder crashed/]
  ])('失败时说明原因：%s', async (error, message) => {
    const page = rig();
    const { done } = await page.begin();
    page.fail(error);
    await done;
    expect(page.exporter.busy()).toBe(false);
    expect(page.exporter.problem()).toMatch(message);
    expect(page.exporter.finished()).toBeNull();
  });

  it('导出时页面被收起过，失败时说明要让页面留在屏幕上；没被收起就不提', async () => {
    const page = rig();
    let { done } = await page.begin();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    page.fail(new Error('Encoding task did not complete'));
    await done;
    expect(page.exporter.problem()).toMatch(/收起或挡住.*留在屏幕上.*再试一次/);
    // 原因已经清楚的不改口
    done = page.exporter.start(project, '第一句');
    await vi.waitFor(() => expect(page.run).toHaveBeenCalledTimes(2));
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    page.fail(new FilmSpaceError());
    await done;
    expect(page.exporter.problem()).toContain('空间不足');
    hidden.mockReturnValue(false);
    done = page.exporter.start(project, '第一句');
    await vi.waitFor(() => expect(page.run).toHaveBeenCalledTimes(3));
    page.fail(new Error('encoder crashed'));
    await done;
    expect(page.exporter.problem()).not.toContain('留在屏幕上');
  });

  it('图片读不出来就不开始编码', async () => {
    const page = rig();
    page.source.works.next([]);
    await page.exporter.start(project, '第一句');
    expect(page.run).not.toHaveBeenCalled();
    expect(page.exporter.problem()).toContain('图片');
  });
});
