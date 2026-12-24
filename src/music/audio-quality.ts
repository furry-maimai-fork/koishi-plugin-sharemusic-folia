/** Selectable audio qualities for direct file downloads (Netease `/song/url/v1` levels). */

export interface AudioDownloadQuality {
  id: AudioDownloadQualityId
  level: AudioDownloadQualityId
  label: string
  detail: string
}

export type AudioDownloadQualityId = 'standard' | 'higher' | 'exhigh' | 'lossless' | 'hires' | 'jyeffect' | 'sky' | 'dolby' | 'jymaster'

export const AUDIO_DOWNLOAD_QUALITIES: readonly AudioDownloadQuality[] = Object.freeze([
  { id: 'standard', level: 'standard', label: '标准', detail: '128k MP3' },
  { id: 'higher', level: 'higher', label: '较高', detail: '192k MP3' },
  { id: 'exhigh', level: 'exhigh', label: '极高', detail: '320k MP3' },
  { id: 'lossless', level: 'lossless', label: '无损', detail: '无损 FLAC（可用时）' },
  { id: 'hires', level: 'hires', label: 'Hi-Res', detail: '高解析度无损（可用时）' },
  { id: 'jyeffect', level: 'jyeffect', label: '高清臻音', detail: '高清臻音（可用时）' },
  { id: 'sky', level: 'sky', label: '沉浸环绕声', detail: '沉浸环绕声（可用时）' },
  { id: 'dolby', level: 'dolby', label: '杜比全景声', detail: '杜比全景声（可用时）' },
  { id: 'jymaster', level: 'jymaster', label: '超清母带', detail: '超清母带（可用时）' },
])

export function findAudioDownloadQuality(value: unknown): AudioDownloadQuality | undefined {
  const id = String(value ?? '').trim().toLowerCase()
  return AUDIO_DOWNLOAD_QUALITIES.find(quality => quality.id === id)
}
