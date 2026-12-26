import { FILM_FPS, filmFrameSize, type FilmFrame } from '@aiao-media/domain/film';

/** 成片声音的采样率。 */
export const FILM_SAMPLE_RATE = 48_000;
export const FILM_CHANNELS = 2;
/** 一帧画面对应多少个采样。正好除得尽，所以声音按帧切开也不会错位。 */
export const FILM_FRAME_SAMPLES = FILM_SAMPLE_RATE / FILM_FPS;
/** 声音的码率。 */
export const FILM_AUDIO_BITRATE = 160_000;
/** H.264 High 档，4.0 级，正好容得下 1080p 30 帧。不写明的话，WebKit 上会用画质差的 Baseline 档。 */
export const FILM_VIDEO_CODEC = 'avc1.640028';

/** WebKit 的实际码率只有要求的一半左右，要多要一倍，画质才和 Chrome 相当。 */
export function filmVideoBitrate(userAgent = navigator.userAgent): number {
  const webkit = userAgent.includes('AppleWebKit/') && !/Chrom(e|ium)\//.test(userAgent);
  return webkit ? 16_000_000 : 8_000_000;
}

/** 这个环境缺的编码能力。`trial` 是说自己支持，试着编几帧却失败或没有反应。 */
export type FilmGap = 'video' | 'audio' | 'trial';

/** 问浏览器能不能编码成片要的格式。只是询问，马上就有结果；真正导出前还要试编几帧。 */
export async function filmEncoderGaps(frame: FilmFrame): Promise<FilmGap[]> {
  const video =
    typeof VideoEncoder !== 'undefined' &&
    (await VideoEncoder.isConfigSupported({
      codec: FILM_VIDEO_CODEC,
      ...filmFrameSize(frame),
      bitrate: filmVideoBitrate(),
      framerate: FILM_FPS
    }));
  const audio =
    typeof AudioEncoder !== 'undefined' &&
    (await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate: FILM_SAMPLE_RATE,
      numberOfChannels: FILM_CHANNELS,
      bitrate: FILM_AUDIO_BITRATE
    }));
  return [
    ...(video && video.supported ? [] : ['video' as const]),
    ...(audio && audio.supported ? [] : ['audio' as const])
  ];
}
