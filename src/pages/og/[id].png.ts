import type { APIContext } from 'astro';
import sharp from 'sharp';
import { getPosts, fmtDate, typeLabel } from '../../lib/posts';

const xmlEscape = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === maxLines) {
    const usedWords = lines.join(' ').split(/\s+/).length;
    if (usedWords < words.length) {
      lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, Math.max(0, maxChars - 1))}…`;
    }
  }
  return lines;
}

export function renderOgSvg({
  badge,
  title,
  subtitle,
  meta,
  accent,
}: {
  badge: string;
  title: string;
  subtitle: string;
  meta: string;
  accent: string;
}) {
  const titleLines = wrapText(title, 34, 3);
  const subLines = wrapText(subtitle, 62, 2);
  const titleYStart = 215;
  const titleLineHeight = 68;
  const subYStart = titleYStart + titleLines.length * titleLineHeight + 22;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0d1117"/>
      <stop offset="100%" stop-color="#161b22"/>
    </linearGradient>
    <linearGradient id="bar" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${accent}"/>
      <stop offset="100%" stop-color="#3fb950"/>
    </linearGradient>
  </defs>

  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect x="0" y="0" width="1200" height="8" fill="url(#bar)"/>

  <rect x="64" y="56" width="1072" height="518" rx="18" fill="#161b22" stroke="#30363d" stroke-width="2"/>

  <rect x="108" y="102" width="${Math.max(180, badge.length * 13 + 36)}" height="38" rx="8" fill="#1f2937" stroke="${accent}" stroke-width="1.5"/>
  <text x="126" y="127" fill="${accent}" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="18" font-weight="700" letter-spacing="1.2">${xmlEscape(badge)}</text>

  <text x="1092" y="127" text-anchor="end" fill="#8b949e" font-family="DejaVu Sans Mono, Liberation Mono, monospace" font-size="18">${xmlEscape(meta)}</text>

  ${titleLines
    .map(
      (line, idx) =>
        `<text x="108" y="${titleYStart + idx * titleLineHeight}" fill="#e6edf3" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="52" font-weight="700">${xmlEscape(line)}</text>`
    )
    .join('\n  ')}

  ${subLines
    .map(
      (line, idx) =>
        `<text x="108" y="${subYStart + idx * 36}" fill="#9da7b3" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="24">${xmlEscape(line)}</text>`
    )
    .join('\n  ')}

  <line x1="108" y1="494" x2="1092" y2="494" stroke="#30363d" stroke-width="1.5"/>

  <text x="108" y="536" fill="#e6edf3" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="22" font-weight="700">BM &amp; Girişimcilik İstihbaratı</text>
  <text x="1092" y="536" text-anchor="end" fill="#58a6ff" font-family="DejaVu Sans Mono, Liberation Mono, monospace" font-size="20">mvelinamli.github.io</text>
</svg>`;
}

export async function getStaticPaths() {
  const posts = await getPosts();
  return posts.map((post) => ({
    params: { id: post.id },
    props: { post },
  }));
}

export async function GET(context: APIContext) {
  const { post } = context.props as { post: Awaited<ReturnType<typeof getPosts>>[number] };
  const isWeekly = post.data.type === 'haftalik';
  const svg = renderOgSvg({
    badge: isWeekly ? 'HAFTALIK SENTEZ' : 'GÜNLÜK RAPOR',
    title: post.data.title,
    subtitle:
      post.data.description ??
      'Bilgisayar mühendisliği ve girişimcilik üzerine teknik istihbarat raporu.',
    meta: `${typeLabel(post.data.type)} · ${fmtDate(post.data.date)}`,
    accent: isWeekly ? '#d29922' : '#58a6ff',
  });

  const png = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
  return new Response(new Uint8Array(png), {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
}
