import { createFilmProject, createFilmShot, type FilmProject, type FilmShot } from '@aiao-media/domain/film';
import { describe, expect, it } from 'vitest';
import { filmExportIssues, type FilmExportSources } from './film-export-issues';
import { speaker, uuid } from './film-fixture';

const voice = (text: string, n = 20) => ({ jobId: uuid(n), text, speaker, durationMs: 1000 });
const film = (...shots: Partial<FilmShot>[]): FilmProject => ({
  ...createFilmProject(
    uuid(0),
    shots.map((patch, n) => ({ ...createFilmShot(uuid(10 + n), uuid(1)), ...patch }))
  ),
  speaker
});
const sources = (patch: Partial<FilmExportSources> = {}): FilmExportSources => ({
  images: new Map([[uuid(1), 'ready']]),
  audio: new Set([uuid(20), uuid(30)]),
  crowded: new Set(),
  ...patch
});

describe('导出前的检查', () => {
  it('素材齐全、文案和配音一致时没有问题', () => {
    const project = { ...film({ text: '你好', voice: voice('你好') }, {}), music: { jobId: uuid(30) } };
    expect(filmExportIssues(project, sources())).toEqual({ loading: false, blocking: [], notes: [] });
  });

  it('缺图片、缺配音、缺音乐都不能导出，指出是哪个镜头', () => {
    const project = {
      ...film({ imageJobId: uuid(2) }, { text: '你好', voice: voice('你好', 21) }, { imageJobId: uuid(2) }),
      music: { jobId: uuid(31) }
    };
    const images = new Map([
      [uuid(1), 'ready' as const],
      [uuid(2), 'missing' as const]
    ]);
    expect(filmExportIssues(project, sources({ images })).blocking).toEqual([
      '第 1、3 个镜头的图片不在本机，请换图或删除镜头。',
      '第 2 个镜头的配音不在本机，请重新生成。',
      '背景音乐不在本机，请换一段或不用音乐。'
    ]);
  });

  it('文案改过、配音没重做时不能导出，由用户选择重做或改回', () => {
    const project = film({ text: '你好', voice: voice('你好') }, { text: '改过了', voice: voice('你好') });
    const issues = filmExportIssues(project, sources());
    expect(issues.blocking).toEqual(['第 2 个镜头的文案改过，和配音对不上。请重做配音，或改回原来的文案。']);
  });

  it('不使用配音时，配音缺了或对不上都不管', () => {
    const project = { ...film({ text: '改过了', voice: voice('你好', 21) }), narration: false };
    expect(filmExportIssues(project, sources())).toEqual({ loading: false, blocking: [], notes: [] });
  });

  it('没有配音、换过声音、字幕放不下，只提醒，照样可以导出', () => {
    const project = {
      ...film({ text: '还没配' }, { text: '你好', voice: voice('你好') }, { text: '' }),
      speaker: { ...speaker, voiceId: 'other' }
    };
    expect(filmExportIssues(project, sources({ crowded: new Set([uuid(10)]) }))).toEqual({
      loading: false,
      blocking: [],
      notes: [
        '第 1 个镜头还没有配音，成片里这里没有说话声。',
        '第 2 个镜头用的还是换声音之前的配音。',
        '第 1 个镜头的字幕放不下，成片里只有前两行。'
      ]
    });
  });

  it('图片或音频还没读完时先不下结论', () => {
    const project = film({ text: '你好', voice: voice('你好', 21) });
    expect(filmExportIssues(project, sources({ audio: null }))).toEqual({ loading: true, blocking: [], notes: [] });
    const images = new Map([[uuid(1), 'loading' as const]]);
    expect(filmExportIssues(film({}), sources({ images })).loading).toBe(true);
  });
});
