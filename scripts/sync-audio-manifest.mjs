// GitHub Release (audio-podcasts) içindeki audio-manifest.json dosyasını
// build öncesinde src/data/audio-manifest.json konumuna senkronize eder.
// Release henüz yoksa mevcut yerel manifesti korur ve build'i kırmaz.
import fs from 'node:fs';
import path from 'node:path';

const MANIFEST_PATH = 'src/data/audio-manifest.json';
const RELEASE_TAG = process.env.AUDIO_RELEASE_TAG || 'audio-podcasts';
const GITHUB_REPO = process.env.GITHUB_REPOSITORY || '';
const GH_TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';

async function main() {
  if (!GITHUB_REPO) {
    console.log('[sync-audio] GITHUB_REPOSITORY tanımlı değil, yerel manifest korunuyor.');
    return;
  }

  const url = `https://github.com/${GITHUB_REPO}/releases/download/${RELEASE_TAG}/audio-manifest.json`;
  const headers = GH_TOKEN ? { Authorization: `Bearer ${GH_TOKEN}` } : {};

  try {
    const res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(10000) });
    if (!res.ok) {
      console.log(`[sync-audio] "${RELEASE_TAG}" release manifest bulunamadı (HTTP ${res.status}), yerel manifest korunuyor.`);
      return;
    }
    const data = await res.json();
    fs.mkdirSync(path.dirname(MANIFEST_PATH), { recursive: true });
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
    console.log(`[sync-audio] Release manifest senkronize edildi (${Object.keys(data).length} ses kaydı).`);
  } catch (err) {
    console.warn('[sync-audio] Manifest alınamadı, yerel manifest korunuyor:', err.message || err);
  }
}

main();
