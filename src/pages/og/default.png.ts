import sharp from 'sharp';
import { renderOgSvg } from './[id].png';

export async function GET() {
  const svg = renderOgSvg({
    badge: 'TEKNİK İSTİHBARAT ARŞİVİ',
    title: 'BM & Girişimcilik İstihbaratı',
    subtitle: 'Bilgisayar mühendisliği, yapay zekâ, yazılım güvenliği ve girişimcilik üzerine günlük ve haftalık araştırma raporları.',
    meta: 'GÜNLÜK · HAFTALIK · PODCAST',
    accent: '#58a6ff',
  });

  const png = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
  return new Response(new Uint8Array(png), {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
}
