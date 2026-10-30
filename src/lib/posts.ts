import { getCollection, type CollectionEntry } from 'astro:content';

export type Post = CollectionEntry<'posts'>;

export const url = (p = '') => `${import.meta.env.BASE_URL.replace(/\/$/, '')}${p.startsWith('/') ? p : '/' + p}`;

export async function getPosts(): Promise<Post[]> {
  return (await getCollection('posts')).sort((a, b) => +b.data.date - +a.data.date);
}

export const readingMinutes = (post: Post) =>
  Math.max(1, Math.round((post.body ?? '').split(/\s+/).filter(Boolean).length / 200));

export const typeLabel = (t: string) => (t === 'gunluk' ? 'Günlük' : 'Haftalık');

export const fmtDate = (d: Date) =>
  d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export const fmtMonth = (d: Date) =>
  d.toLocaleDateString('tr-TR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function groupByMonth(posts: Post[]) {
  const map = new Map<string, Post[]>();
  for (const p of posts) {
    const k = fmtMonth(p.data.date);
    map.set(k, [...(map.get(k) ?? []), p]);
  }
  return [...map.entries()];
}

