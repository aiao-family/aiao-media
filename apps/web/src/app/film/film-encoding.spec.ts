import { createFilmProject, createFilmShot } from '@aiao-media/domain/film';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilmSpaceError, FilmStalledError, runFilmEncoding, type FilmExportReply } from './film-encoding';
import { uuid } from './film-fixture';

/** 导出线程的替身：记下收到的消息，由用例决定怎么回。 */
function fakeWorker() {
  const received: { type: string }[] = [];
  const worker = {
    onmessage: null as ((event: { data: FilmExportReply }) => void) | null,
    onerror: null as ((event: { message: string }) => void) | null,
    postMessage: vi.fn((message: { type: string }) => void received.push(message)),
    terminate: vi.fn()
  };
  return { worker, received, reply: (data: FilmExportReply) => worker.onmessage!({ data }) };
}

describe('后台线程里的导出', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function start(sound = async () => new Float32Array(8)) {
    const { worker, received, reply } = fakeWorker();
    const abort = new AbortController();
    const ratios: number[] = [];
    const running = runFilmEncoding(
      {
        project: createFilmProject(uuid(0), [createFilmShot(uuid(1), uuid(2))]),
        images: new Map(),
        part: { directory: 'parts', name: 'film.mp4' },
        sound,
        progress: ratio => ratios.push(ratio),
        signal: abort.signal
      },
      () => worker as unknown as Worker
    );
    const outcome = running.then(
      () => 'done',
      (error: unknown) => error
    );
    return { worker, received, reply, abort, ratios, outcome };
  }

  it('检查通过后报进度，按要求给声音，做完收掉线程', async () => {
    const run = start();
    run.reply({ type: 'checked', gaps: [] });
    run.reply({ type: 'sound', startFrame: 0, frames: 30 });
    await vi.advanceTimersByTimeAsync(0);
    run.reply({ type: 'progress', ratio: 0.5 });
    // 检查有时限，导出没有
    await vi.advanceTimersByTimeAsync(600_000);
    run.reply({ type: 'done' });
    expect(await run.outcome).toBe('done');
    expect(run.received.map(message => message.type)).toEqual(['export', 'sound']);
    expect(run.ratios).toEqual([0, 0.5]);
    expect(run.worker.terminate).toHaveBeenCalledOnce();
  });

  it('缺少编码能力时报出缺什么', async () => {
    const run = start();
    run.reply({ type: 'checked', gaps: ['audio'] });
    expect(await run.outcome).toMatchObject({ name: 'FilmGapError', gaps: ['audio'] });
    expect(run.worker.terminate).toHaveBeenCalledOnce();
  });

  it('试编码 10 秒没有反应就停下，收掉线程；不说成浏览器不能编码', async () => {
    const run = start();
    run.reply({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await run.outcome).toBeInstanceOf(FilmStalledError);
    expect(run.worker.terminate).toHaveBeenCalledOnce();
  });

  it('导出程序下载得慢，不算进试编码的时间；一分钟还没好才报加载的问题', async () => {
    const slow = start();
    await vi.advanceTimersByTimeAsync(40_000);
    slow.reply({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(9000);
    slow.reply({ type: 'checked', gaps: [] });
    slow.reply({ type: 'done' });
    expect(await slow.outcome).toBe('done');
    const stuck = start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await stuck.outcome).toMatchObject({ message: expect.stringContaining('没有加载好') });
    expect(stuck.worker.terminate).toHaveBeenCalledOnce();
  });

  it('取消时等线程放开文件才结束', async () => {
    const run = start();
    run.reply({ type: 'checked', gaps: [] });
    run.abort.abort();
    await vi.advanceTimersByTimeAsync(100);
    expect(run.received.at(-1)).toEqual({ type: 'cancel' });
    expect(run.worker.terminate).not.toHaveBeenCalled();
    run.reply({ type: 'failed', full: false, message: 'aborted' });
    expect(await run.outcome).toMatchObject({ name: 'AbortError' });
  });

  it('取消以后线程一直没有反应，最多等 3 秒', async () => {
    const run = start();
    run.reply({ type: 'checked', gaps: [] });
    run.abort.abort();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await run.outcome).toMatchObject({ name: 'AbortError' });
    expect(run.worker.terminate).toHaveBeenCalledOnce();
  });

  it('声音读不出来时让线程停下，报的是声音的错', async () => {
    const run = start(async () => Promise.reject(new Error('没有这段音频')));
    run.reply({ type: 'checked', gaps: [] });
    run.reply({ type: 'sound', startFrame: 0, frames: 30 });
    await vi.advanceTimersByTimeAsync(0);
    expect(run.received.at(-1)).toEqual({ type: 'cancel' });
    run.reply({ type: 'failed', full: false, message: 'aborted' });
    expect(await run.outcome).toMatchObject({ message: '没有这段音频' });
  });

  it('分得清空间不足、别的失败和线程没有加载成功', async () => {
    const full = start();
    full.reply({ type: 'failed', full: true, message: 'quota' });
    expect(await full.outcome).toBeInstanceOf(FilmSpaceError);
    const failed = start();
    failed.reply({ type: 'failed', full: false, message: 'encoder crashed' });
    expect(await failed.outcome).toMatchObject({ message: 'encoder crashed' });
    const missing = start();
    missing.worker.onerror!({ message: '' });
    expect(await missing.outcome).toMatchObject({ message: '导出程序没有加载成功。' });
  });
});
