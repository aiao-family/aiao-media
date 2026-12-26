import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalMediaStore } from './browser-media';
import type { FilmPart, NewFilm } from './film-works';

let store: LocalMediaStore, profileId: string;
const marker = () => localStorage.getItem(`aiao-local-schema-${profileId}`);
const film = (patch: Partial<NewFilm> = {}): NewFilm => ({
  id: crypto.randomUUID(),
  title: '第一句',
  frame: '16:9',
  frameCount: 90,
  ...patch
});

/** 一个 MP4 盒子。 */
function box(type: string, body: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(8 + body);
  new DataView(bytes.buffer).setUint32(0, bytes.length);
  bytes.set(new TextEncoder().encode(type), 4);
  return bytes;
}
const complete = () => new Blob([box('ftyp', 16), box('mdat', 5000), box('moov', 40)]);

const directory = async (name: string, create = true) =>
  (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create });
async function put({ directory: folder, name }: FilmPart, blob: Blob): Promise<void> {
  const writer = await (await (await directory(folder)).getFileHandle(name, { create: true })).createWritable();
  await writer.write(blob);
  await writer.close();
}
async function names(folder: string): Promise<string[]> {
  const found: string[] = [];
  for await (const name of (await directory(folder)).keys()) found.push(name);
  return found.sort();
}
const works = () => `aiao-media-v1-${profileId}`;
/** 保存成片的目录里的视频文件。 */
const saved = async () => (await names(works())).filter(name => name.startsWith('film-'));

beforeEach(async () => {
  profileId = crypto.randomUUID();
  store = await LocalMediaStore.open(profileId);
});
afterEach(async () => {
  await store.close();
});

describe('真实本机存储里的成片', () => {
  it('完整写好才成为作品，重开后还在，可以读取和删除', async () => {
    const made = film({ frame: '9:16', frameCount: 91 });
    let part: FilmPart | undefined;
    const summary = await store.saveFilm(made, async file => {
      part = file;
      expect(await store.films()).toEqual([]);
      await put(file, complete());
    });
    expect(summary).toMatchObject({
      kind: 'film',
      id: made.id,
      title: '第一句',
      width: 1080,
      height: 1920,
      durationMs: 3033,
      bytes: complete().size,
      status: 'saved'
    });
    expect(marker()).toBe('3');
    expect(await names(part!.directory)).toEqual([]);

    await store.close();
    store = await LocalMediaStore.open(profileId);
    expect(await store.films()).toEqual([summary]);
    expect(await store.listMedia()).toEqual([summary]);
    const blob = await store.filmBlob(made.id);
    expect(blob.type).toBe('video/mp4');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array(await complete().arrayBuffer()));
    const url = await store.previewFilm(made.id);
    expect((await (await fetch(url)).blob()).size).toBe(blob.size);

    await store.deleteFilm(made.id);
    expect(await store.films()).toEqual([]);
    expect(await saved()).toEqual([]);
    await expect(fetch(url)).rejects.toThrow();
  });

  it.each([
    ['写到一半失败', async (part: FilmPart) => (await put(part, complete()), Promise.reject(new Error('编码失败')))],
    ['文件不完整', (part: FilmPart) => put(part, new Blob([box('ftyp', 16), box('mdat', 5000)]))],
    ['文件被截断', (part: FilmPart) => put(part, complete().slice(0, -10))],
    ['什么都没有写', async () => undefined]
  ])('%s：不出现作品，文件也清掉', async (_, write) => {
    let part: FilmPart | undefined;
    await expect(
      store.saveFilm(film(), async file => {
        part = file;
        await write(file);
      })
    ).rejects.toThrow();
    expect(await store.films()).toEqual([]);
    expect(await names(part!.directory)).toEqual([]);
    expect(await saved()).toEqual([]);
  });

  it('写完以后、登记以前取消，也不留下作品', async () => {
    const abort = new AbortController();
    await expect(
      store.saveFilm(
        film(),
        async part => {
          await put(part, complete());
          abort.abort();
        },
        abort.signal
      )
    ).rejects.toThrow();
    expect(await store.films()).toEqual([]);
    expect(await saved()).toEqual([]);
  });

  it('导出时关页留下的文件，下次打开时清掉；做好的成片不受影响', async () => {
    const kept = await store.saveFilm(film(), part => put(part, complete()));
    let part: FilmPart | undefined;
    await store
      .saveFilm(film(), async file => {
        part = file;
        throw new Error('只是为了知道写在哪');
      })
      .catch(() => undefined);
    await store.close();
    // 停在写临时文件，和停在搬进作品目录、还没有登记
    await put(part!, complete());
    await put({ directory: works(), name: `film-${crypto.randomUUID()}.mp4` }, complete());
    // 搬到一半浏览器被强行结束，内容还在 Chrome 的临时文件里
    await put({ directory: works(), name: `film-${crypto.randomUUID()}.mp4.crswap` }, complete());

    store = await LocalMediaStore.open(profileId);
    expect(await names(part!.directory)).toEqual([]);
    expect(await saved()).toEqual([`film-${kept.id}.mp4`]);
    expect(await store.films()).toEqual([kept]);
  });

  it('另一个窗口正在导出：打开时不动它的文件，也不能同时再导出一条', async () => {
    let finish!: () => void;
    let started: FilmPart | undefined;
    const exporting = store.saveFilm(film(), async part => {
      await put(part, complete());
      started = part;
      await new Promise<void>(resolve => (finish = resolve));
    });
    await vi.waitFor(() => expect(started).toBeDefined());
    const part = started!;
    const other = await LocalMediaStore.open(profileId);
    expect(await names(part.directory)).toEqual([part.name]);
    // 导入备份、换工作区也占着这把锁，不能只说是在导出
    await expect(other.saveFilm(film(), file => put(file, complete()))).rejects.toMatchObject({
      code: 'conflict',
      message: '另一个窗口正在导出成片，或者正在导入备份、换本机工作区，请稍后再试。'
    });
    expect(await names(part.directory)).toEqual([part.name]);
    finish();
    const made = await exporting;
    expect(await other.films()).toEqual([made]);
    await other.close();
  });

  it('文件被系统清掉后标为损坏，读取时说明，仍然可以删除', async () => {
    const made = await store.saveFilm(film(), part => put(part, complete()));
    await (await directory(works())).removeEntry(`film-${made.id}.mp4`);
    expect(await store.films()).toMatchObject([{ id: made.id, status: 'broken' }]);
    await expect(store.filmBlob(made.id)).rejects.toMatchObject({ code: 'corrupt' });
    await store.deleteFilm(made.id);
    expect(await store.films()).toEqual([]);
  });

  it('新导出的排在前面', async () => {
    const made: string[] = [];
    for (let n = 0; n < 4; n++) {
      made.unshift((await store.saveFilm(film(), part => put(part, complete()))).id);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect((await store.films()).map(item => item.id)).toEqual(made);
  });

  it('只看得到自己工作区的成片', async () => {
    await store.saveFilm(film(), part => put(part, complete()));
    const other = await LocalMediaStore.open(crypto.randomUUID());
    expect(await other.films()).toEqual([]);
    await other.close();
    expect(await store.films()).toHaveLength(1);
  });
});
