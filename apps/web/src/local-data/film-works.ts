import { FILM_FPS, filmFrameSize, type FilmFrame } from '@aiao-media/domain/film';
import { Entity, EntityBase, PropertyType, SyncType } from '@aiao/rx';
import { LocalMediaError } from './local-media-error';

/**
 * 导出好的成片，一条一行。有这一行就说明文件已经完整写好，没有「正在保存」的状态。
 *
 * 成片不是平台任务的结果，没有任务号、供应商和模型，所以不和音频、视频放在一张表里。
 */
@Entity({
  name: 'LocalFilmWork',
  tableName: 'local_film_work',
  namespace: 'media',
  log: false,
  sync: { type: SyncType.None },
  properties: [
    { name: 'filmId', type: PropertyType.string, required: true },
    { name: 'title', type: PropertyType.string, required: true },
    { name: 'frame', type: PropertyType.string, required: true },
    { name: 'frameCount', type: PropertyType.integer, required: true },
    { name: 'bytes', type: PropertyType.integer, required: true }
  ],
  indexes: [{ name: 'local_film_work_id', properties: ['filmId'], unique: true }]
})
export class LocalFilmWork extends EntityBase {
  filmId!: string;
  title!: string;
  frame!: FilmFrame;
  frameCount!: number;
  bytes!: number;
}

/** 要导出的一条成片。 */
export interface NewFilm {
  id: string;
  title: string;
  frame: FilmFrame;
  frameCount: number;
}
/** 导出时先写到哪：浏览器私有文件系统里的目录和文件名。 */
export interface FilmPart {
  directory: string;
  name: string;
}
/** 作品库里的一条成片。`broken` 是文件已经不在本机。 */
export interface LocalFilmSummary {
  kind: 'film';
  id: string;
  title: string;
  width: number;
  height: number;
  durationMs: number;
  bytes: number;
  /** 什么时候导出的。同一个工程可以导出好几条，靠它分辨。 */
  createdAt: string;
  status: 'saved' | 'broken';
}

/** 成片在作品目录里的文件名。 */
export const filmFileName = (id: string): string => `film-${id}.mp4`;
// Chrome 写文件时先写进同名的 .crswap，写到一半被强行结束就留在那里
const filmFile = /^film-[0-9a-f-]{36}\.mp4(\.crswap)?$/;
/** 是不是成片的文件，写到一半的也算，用来找出没有登记的。 */
export const isFilmFile = (name: string): boolean => filmFile.test(name);

export function filmSummary(row: LocalFilmWork, present: boolean): LocalFilmSummary {
  return {
    kind: 'film',
    id: row.filmId,
    title: row.title,
    ...filmFrameSize(row.frame),
    durationMs: Math.round((row.frameCount * 1000) / FILM_FPS),
    bytes: row.bytes,
    createdAt: new Date(row.createdAt).toISOString(),
    status: present ? 'saved' : 'broken'
  };
}

const partDirectory = (userId: string): string => `aiao-media-film-parts-${userId}`;
const partOf = (userId: string, id: string): FilmPart => ({ directory: partDirectory(userId), name: filmFileName(id) });

/** 清掉没有写完的文件。要在占住导出时调用，免得删掉另一个窗口正在写的。 */
export async function clearFilmParts(userId: string): Promise<void> {
  const root = await navigator.storage.getDirectory();
  try {
    await root.removeEntry(partDirectory(userId), { recursive: true });
  } catch (error) {
    if ((error as DOMException).name !== 'NotFoundError') throw error;
  }
}

/** 准备一个空的临时文件。 */
export async function openFilmPart(userId: string, id: string): Promise<FilmPart> {
  await clearFilmParts(userId);
  const root = await navigator.storage.getDirectory();
  await root.getDirectoryHandle(partDirectory(userId), { create: true });
  return partOf(userId, id);
}

/**
 * 取写好的临时文件，核对它是完整的 MP4：从头到尾正好由盒子拼成，画面数据和索引都在。
 *
 * 只读每个盒子的开头，成片可以有几百 MB。
 */
export async function readFilmPart({ directory, name }: FilmPart): Promise<Blob> {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(directory);
  const file = await (await folder.getFileHandle(name)).getFile();
  const types: string[] = [];
  let offset = 0;
  while (offset < file.size) {
    const head = new DataView(await file.slice(offset, offset + 16).arrayBuffer());
    if (head.byteLength < 8) break;
    types.push(String.fromCharCode(...[4, 5, 6, 7].map(at => head.getUint8(at))));
    // 大小写成 1 时，真正的大小在后面 8 个字节里
    const long = head.getUint32(0) === 1;
    const size = long && head.byteLength === 16 ? Number(head.getBigUint64(8)) : head.getUint32(0);
    if (size < 8) break;
    offset += size;
  }
  if (offset !== file.size || types[0] !== 'ftyp' || !types.includes('moov') || !types.includes('mdat'))
    throw new LocalMediaError('write_failed', '成片文件没有写完整，没有保存。');
  return file;
}
