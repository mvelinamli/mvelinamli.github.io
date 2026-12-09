import rawManifest from '../data/audio-manifest.json';

export interface AudioMeta {
  url: string;
  duration?: number;
  bytes?: number;
  hosts?: string[];
  sourcesUsed?: number;
  generatedAt?: string;
}

const manifest = rawManifest as Record<string, AudioMeta>;

export function getPostAudio(postId: string): AudioMeta | null {
  const entry = manifest[postId];
  if (!entry || !entry.url) return null;
  return entry;
}

export function fmtDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
