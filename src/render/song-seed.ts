/** Stable Diorama song identity shared by all render paths of one job. */

export function songSeed(song: Record<string, any>, payload: Record<string, any> = {}): string {
  const source = String(song.source ?? payload.source ?? '').trim()
  const id = song.id == null ? '' : String(song.id).trim()
  if (id) return source ? `${source}:${id}` : id
  const artists = Array.isArray(song.artists)
    ? song.artists.map((artist: any) => typeof artist === 'string' ? artist : artist?.name ?? '').join(' / ')
    : String(song.artist ?? '')
  return [song.title, artists, song.durationMs].map(value => String(value ?? '').trim()).filter(Boolean).join('|') || 'folia-song'
}
