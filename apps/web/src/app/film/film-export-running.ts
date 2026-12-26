/** 现在不换本机副本。原因可以直接给用户看。 */
export class CopyKept extends Error {}

/** 正在导出成片，要等它结束：换了本机副本，这一条就没了。 */
export class FilmExportRunning extends CopyKept {
  constructor() {
    super('「图文成片」页面正在导出视频，请先取消导出，或等它做完。');
    this.name = 'FilmExportRunning';
  }
}

/** 导出途中拦下过换副本，等用户自己点头：导出的结果还没看，任务也可能刚交到这一份里。 */
export class SwitchUnconfirmed extends CopyKept {
  constructor() {
    super('导出视频时没有换本机工作区，请先点页面最上面的「现在换过去」。');
    this.name = 'SwitchUnconfirmed';
  }
}
