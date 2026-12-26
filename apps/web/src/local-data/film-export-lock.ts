/** 导出成片时占住的锁，一份本机副本一把。换工作区会刷新打开着这一份的窗口，也要先占住它。 */
export const filmExportLock = (profileId: string): string => `aiao-media-film-export-${profileId}`;
