import { createFilmProject, createFilmShot, type FilmProject } from '@aiao-media/domain/film';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalMediaError } from '../../local-data/local-media-error';
import { FilmGapError, FilmSpaceError, FilmStalledError, type FilmEncoding } from './film-encoding';
import { FilmExporter } from './film-exporter';
import { clip, fakeStore, uuid } from './film-fixture';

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
    expect(page.exporter.notice()).toBe('已取消导出「第一句」，没有留下文件。');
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
    [new FilmStalledError(), /没有反应.*再试一次.*Chrome 或 Edge/],
    [new FilmSpaceError(), /空间不足/],
    [new DOMException('full', 'QuotaExceededError'), /空间不足/],
    [new LocalMediaError('conflict', '本机工作区正忙，请稍后再试。'), /本机工作区正忙/],
    [new Error('encoder crashed'), /可以再试一次.*encoder crashed/]
  ])('失败时说明原因：%s', async (error, message) => {
    const page = rig();
    const { done } = await page.begin();
    page.fail(error);
    await done;
    expect(page.exporter.busy()).toBe(false);
    expect(page.exporter.problem()).toMatch(message);
    // 换到别的工程、别的页面也看得到，要说清是哪一部
    expect(page.exporter.problem()).toMatch(/^「第一句」没有导出成功/);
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

  it.each([
    ['浏览器说试编码没有成功', new FilmGapError(['trial'])],
    ['试编码没有反应', new FilmStalledError()]
  ])('刚点导出页面就被收起：%s，也说是被收起，不叫人换浏览器', async (_name, error) => {
    const page = rig();
    const { done } = await page.begin();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    page.fail(error);
    await done;
    expect(page.exporter.problem()).toMatch(/收起或挡住.*再试一次/);
    expect(page.exporter.problem()).not.toMatch(/Chrome|不能编码/);
  });

  it('素材已经不在本机：不开始编码，说清是哪几个镜头', async () => {
    const page = rig();
    page.source.works.next(page.source.works.value.slice(0, 1));
    await page.exporter.start(project, '第一句');
    expect(page.run).not.toHaveBeenCalled();
    expect(page.exporter.problem()).toContain('开始导出时的第 2 个镜头的图片不在本机');
    expect(page.exporter.busy()).toBe(false);
  });

  it('声音已经不在本机：点了就说，不等编码到那里', async () => {
    const page = rig();
    page.source.audio.next([]);
    await page.exporter.start({ ...project, music: { jobId: uuid(301) } }, '第一句');
    expect([page.run.mock.calls.length, page.source.calls.saveFilm.mock.calls.length]).toEqual([0, 0]);
    expect(page.exporter.problem()).toBe('「第一句」没有导出成功：背景音乐不在本机，请换一段或不用音乐。');
  });

  it('有文案的镜头按文案点名：导出途中调过顺序，也不会指到别的镜头上', async () => {
    const lost = async (...texts: string[]) => {
      const page = rig();
      const shots = texts.map((text, n) => ({ ...createFilmShot(uuid(10 + n), uuid(900)), text }));
      await page.exporter.start({ ...project, shots }, '片名');
      return page.exporter.problem().replace(/^「片名」没有导出成功：(.*)的图片不在本机，请换图或删除镜头。$/, '$1');
    };
    expect(await lost(' 丙 ')).toBe('镜头「丙」');
    expect(await lost('甲', '  ', '一'.repeat(21), '')).toBe(
      `镜头「甲」、「${'一'.repeat(20)}…」和开始导出时的第 2、4 个镜头`
    );
    expect(await lost('甲', '乙', '丙', '丁')).toBe('镜头「甲」、「乙」、「丙」等 4 个镜头');
  });

  it('图片登记还在、文件读不出来，也说是哪个镜头', async () => {
    const page = rig();
    page.source.calls.backupImage.mockImplementation(async jobId => {
      if (jobId === uuid(100)) throw new LocalMediaError('corrupt', '作品文件未就绪，备份未完成。');
      return { blob: new Blob([jobId]) };
    });
    await page.exporter.start(project, '第一句');
    expect(page.exporter.problem()).toContain('开始导出时的第 1、3 个镜头的图片不在本机');
  });

  it('导出途中后面要用的声音删了、读不出来：说清是哪个镜头；数据锁上了照原样说', async () => {
    vi.stubGlobal('OfflineAudioContext', class {});
    const page = rig();
    page.source.audio.next([clip(300, '乙', false, 1), clip(301, '轻快的钢琴', true, 9)]);
    const speaker = { providerInstanceId: uuid(90), modelId: 'm', language: 'zh-CN', voiceId: 'v', speed: 1 };
    const voice = { jobId: uuid(300), text: '乙', speaker, durationMs: 1000 };
    const scored: FilmProject = {
      ...project,
      shots: project.shots.map((shot, n) => (n === 1 ? { ...shot, text: '乙', voice } : shot)),
      music: { jobId: uuid(301) },
      speaker
    };
    const mixed = async () => {
      const done = page.exporter.start(scored, '第一句');
      await vi.waitFor(() => expect(page.run).toHaveBeenCalled());
      return { done, encoding: page.run.mock.lastCall![0] };
    };
    const first = await mixed();
    page.source.audio.next(page.source.audio.value.slice(1));
    page.fail(await first.encoding.sound(0, 270).catch((error: unknown) => error));
    await first.done;
    expect(page.exporter.problem()).toContain('镜头「乙」的配音不在本机');
    expect(page.exporter.problem()).not.toContain('背景音乐');

    // 登记还在，文件读不出来
    page.source.audio.next([clip(300, '乙', false, 1), clip(301, '轻快的钢琴', true, 9)]);
    page.run.mockClear();
    const unreadable = await mixed();
    page.source.calls.assetBlob.mockRejectedValueOnce(new LocalMediaError('corrupt', '作品文件未就绪。'));
    page.fail(await unreadable.encoding.sound(0, 270).catch((error: unknown) => error));
    await unreadable.done;
    expect(page.exporter.problem()).toContain('镜头「乙」的配音不在本机');

    page.run.mockClear();
    const second = await mixed();
    page.source.calls.assetBlob.mockRejectedValue(new LocalMediaError('locked', '本地数据已锁定。'));
    page.fail(await second.encoding.sound(0, 270).catch((error: unknown) => error));
    await second.done;
    expect(page.exporter.problem()).toContain('本地数据已锁定');
    vi.unstubAllGlobals();
  });

  it('图库里删掉以后，不再说它存在图库里；删的是别的就不变', async () => {
    const page = rig();
    const { done } = await page.begin();
    page.finish();
    await done;
    const { id } = page.exporter.finished()!;
    expect(page.exporter.message()).toBe('「第一句」已导出，存在图库里。');
    page.exporter.forget(uuid(999));
    expect(page.exporter.finished()).not.toBeNull();
    page.exporter.forget(id);
    expect([page.exporter.finished(), page.exporter.message()]).toEqual([null, '']);
  });
});
