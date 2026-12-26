import { filmVoiceState, playedVoice, type FilmProject, type FilmShot } from '@aiao-media/domain/film';
import { LocalMediaError } from '../../local-data/local-media-error';

/** 导出要用的一份素材读不出来。 */
export class FilmSourceError extends Error {
  constructor(readonly jobId: string) {
    super('有素材读不出来。');
    this.name = 'FilmSourceError';
  }
}
/** 读一份素材。读不出来就记下是哪一份；数据锁上了之类的，照原样抛。 */
export async function readFilmSource<T>(jobId: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof LocalMediaError && error.code !== 'corrupt') throw error;
    throw new FilmSourceError(jobId);
  }
}

/** 导出前要看的素材情况。 */
export interface FilmExportSources {
  /** 每张图片读得怎么样，按标识。 */
  images: ReadonlyMap<string, 'loading' | 'missing' | 'ready'>;
  /** 本机读得出来的音频，还没读到时为空。 */
  audio: ReadonlySet<string> | null;
  /** 字幕放不下的镜头。 */
  crowded: ReadonlySet<string>;
}
/** 导出前发现的问题。 */
export interface FilmExportIssues {
  /** 素材还没读完，先不下结论。 */
  loading: boolean;
  /** 解决了才能导出。 */
  blocking: string[];
  /** 只是提醒，照样可以导出。 */
  notes: string[];
}

/** 消息里怎么指明镜头。`at` 是它在工程里排第几。 */
export type FilmShotNames = (affected: readonly { shot: FilmShot; at: number }[]) => string;
const byPosition: FilmShotNames = affected => `第 ${affected.map(({ at }) => at).join('、')} 个镜头`;

/** 导出前检查：素材缺了、文案和配音对不上时不能导出，其余只提醒。默认按现在的顺序数镜头。 */
export function filmExportIssues(
  project: FilmProject,
  sources: FilmExportSources,
  naming: FilmShotNames = byPosition
): FilmExportIssues {
  const { images, audio, crowded } = sources;
  if (!audio || project.shots.some(shot => (images.get(shot.imageJobId) ?? 'loading') === 'loading'))
    return { loading: true, blocking: [], notes: [] };

  /** 有这个问题的镜头是哪几个，后面接上说明。没有就不说。 */
  const about = (affected: (shot: FilmShot) => boolean, message: string): string[] => {
    const found = project.shots.map((shot, index) => ({ shot, at: index + 1 })).filter(({ shot }) => affected(shot));
    return found.length ? [`${naming(found)}${message}`] : [];
  };
  const lost = (shot: FilmShot): boolean => {
    const voice = playedVoice(project, shot);
    return voice !== null && !audio.has(voice.jobId);
  };
  const voiceIs = (state: string) => (shot: FilmShot) => project.narration && filmVoiceState(project, shot) === state;
  return {
    loading: false,
    blocking: [
      ...about(shot => images.get(shot.imageJobId) === 'missing', '的图片不在本机，请换图或删除镜头。'),
      ...about(lost, '的配音不在本机，请重新生成。'),
      ...about(
        shot => voiceIs('reworded')(shot) && !lost(shot),
        '的文案改过，和配音对不上。请重做配音，或改回原来的文案。'
      ),
      ...(project.music && !audio.has(project.music.jobId) ? ['背景音乐不在本机，请换一段或不用音乐。'] : [])
    ],
    notes: [
      ...about(voiceIs('missing'), '还没有配音，成片里这里没有说话声。'),
      ...about(voiceIs('recast'), '用的还是换声音之前的配音。'),
      ...about(shot => crowded.has(shot.id), '的字幕放不下，成片里只有前两行。')
    ]
  };
}
