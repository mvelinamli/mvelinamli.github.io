import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { getPosts, url } from '../lib/posts';
import { getPostAudio } from '../lib/audio';

export async function GET(context: APIContext) {
  const posts = await getPosts();
  return rss({
    title: 'İstihbarat — Mühendislik & Girişimcilik',
    description: 'Günlük ve haftalık istihbarat raporları.',
    site: context.site!,
    items: posts.map((p) => {
      const audio = getPostAudio(p.id);
      const enclosureUrl = audio
        ? /^https?:\/\//i.test(audio.url)
          ? audio.url
          : new URL(url(audio.url), context.site!).toString()
        : undefined;
      return {
        title: p.data.title,
        pubDate: p.data.date,
        description: p.data.description,
        link: url(`/yazilar/${p.id}/`),
        ...(enclosureUrl
          ? {
              enclosure: {
                url: enclosureUrl,
                length: audio?.bytes ?? 0,
                type: 'audio/mpeg',
              },
            }
          : {}),
      };
    }),
  });
}

