import type { APIContext } from 'astro';
import { getPosts, url } from '../lib/posts';

const xmlEscape = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

export async function GET(context: APIContext) {
  const site = context.site ?? new URL('https://mvelinamli.github.io');
  const posts = await getPosts();
  const latestDate = posts[0]?.data.date.toISOString().slice(0, 10) ?? new Date().toISOString().slice(0, 10);

  const staticPages = [
    { path: '/', changefreq: 'daily', priority: '1.0', lastmod: latestDate },
    { path: '/gunluk/', changefreq: 'daily', priority: '0.9', lastmod: latestDate },
    { path: '/haftalik/', changefreq: 'weekly', priority: '0.9', lastmod: latestDate },
    { path: '/arsiv/', changefreq: 'daily', priority: '0.8', lastmod: latestDate },
    { path: '/ara/', changefreq: 'weekly', priority: '0.6', lastmod: latestDate },
  ];

  const entries = [
    ...staticPages.map((page) => ({
      loc: new URL(url(page.path), site).toString(),
      lastmod: page.lastmod,
      changefreq: page.changefreq,
      priority: page.priority,
    })),
    ...posts.map((post) => ({
      loc: new URL(url(`/yazilar/${post.id}/`), site).toString(),
      lastmod: post.data.date.toISOString().slice(0, 10),
      changefreq: 'monthly',
      priority: post.data.type === 'haftalik' ? '0.8' : '0.7',
    })),
  ];

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries
  .map(
    (item) => `  <url>
    <loc>${xmlEscape(item.loc)}</loc>
    <lastmod>${item.lastmod}</lastmod>
    <changefreq>${item.changefreq}</changefreq>
    <priority>${item.priority}</priority>
  </url>`
  )
  .join('\n')}
</urlset>
`;

  return new Response(body, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });
}
