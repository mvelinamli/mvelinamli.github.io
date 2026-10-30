import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { getPosts, url } from '../lib/posts';

export async function GET(context: APIContext) {
  const posts = await getPosts();
  return rss({
    title: 'İstihbarat — Mühendislik & Girişimcilik',
    description: 'Günlük ve haftalık istihbarat raporları.',
    site: context.site!,
    items: posts.map((p) => ({
      title: p.data.title,
      pubDate: p.data.date,
      description: p.data.description,
      link: url(`/yazilar/${p.id}/`),
    })),
  });
}

