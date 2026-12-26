/** 正在导出成片，要等它结束：换了本机副本，这一条就没了。 */
export class FilmExportRunning extends Error {
  constructor() {
    super('「图文成片」页面正在导出视频，请先取消导出，或等它做完。');
    this.name = 'FilmExportRunning';
  }
}
