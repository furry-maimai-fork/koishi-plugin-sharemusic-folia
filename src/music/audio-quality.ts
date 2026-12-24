/** Selectable audio qualities for direct file downloads (Netease `/song/url/v1` levels). */

export interface AudioDownloadQuality {
  id: 'standard' | 'higher' | 'exhigh' | 'lossless'
  level: 'standard' | 'higher' | 'exhigh' | 'lossless'
  label: string
  detail: string
}

export type AudioDownloadQualityId = AudioDownloadQuality['id']

export const AUDIO_DOWNLOAD_QUALITIES: readonly AudioDownloadQuality[] = Object.freeze([
  { id: 'standard', level: 'standard', label: '标准', detail: '128k MP3' },
  { id: 'higher', level: 'higher', label: '较高', detail: '192k MP3' },
  { id: 'exhigh', level: 'exhigh', label: '极高', detail: '320k MP3' },
  { id: 'lossless', level: 'lossless', label: '无损', detail: '无损 FLAC（可用时）' },
])

export function findAudioDownloadQuality(value: unknown): AudioDownloadQuality | undefined {
  const id = String(value ?? '').trim().toLowerCase()
  return AUDIO_DOWNLOAD_QUALITIES.find(quality => quality.id === id)
}
