import type { APIContext } from 'astro';
import { getPosts, url, typeLabel } from '../lib/posts';

export async function GET(context: APIContext) {
  const site = context.site ?? new URL('https://mvelinamli.github.io');
  const abs = (path: string) => new URL(url(path), site).toString();
  const posts = await getPosts();
  const recent = posts.slice(0, 30);

  const lines = [
    '# BM & Girişimcilik İstihbaratı',
    '',
    '> Bilgisayar mühendisliği, yapay zekâ, yazılım güvenliği ve girişimcilik üzerine günlük ve haftalık teknik istihbarat raporları arşivi.',
    '',
    '## Temel Bağlantılar',
    `- Ana Sayfa: ${abs('/')}`,
    `- Günlük Raporlar: ${abs('/gunluk/')}`,
    `- Haftalık Sentezler: ${abs('/haftalik/')}`,
    `- Tüm Arşiv: ${abs('/arsiv/')}`,
    `- Arama: ${abs('/ara/')}`,
    `- RSS & Podcast Akışı: ${abs('/rss.xml')}`,
    `- Site Haritası: ${abs('/sitemap.xml')}`,
    '',
    `## Son Raporlar (Toplam ${posts.length} Rapor)`,
    ...recent.map((post) => {
      const date = post.data.date.toISOString().slice(0, 10);
      const kind = typeLabel(post.data.type);
      const desc = post.data.description ? ` — ${post.data.description.replace(/\s+/g, ' ').trim()}` : '';
      return `- [${post.data.title}](${abs(`/yazilar/${post.id}/`)}) (${date}, ${kind})${desc}`;
    }),
    '',
  ];

  return new Response(lines.join('\n'), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
}
