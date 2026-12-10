// Otonom Podcast Özeti Üreticisi (Gemini 4 Hydrogen/Neon + Gemini 3.8 Flash Multi-Speaker TTS)
//  - Haftalık tüm raporları + belirlenen tarihten sonraki yeni günlük raporları tarar.
//  - Rapor metni + içindeki birincil kaynak URL'lerinden okunabilir içerik toplar.
//  - Gemini 4 (gemini-4-hydrogen / gemini-4-neon) ile iki sunuculu doğal Türkçe sohbet senaryosu yazar.
//  - Gemini 3.8 Flash TTS (multiSpeakerVoiceConfig) ile stüdyo kalitesinde iki sesli podcast üretir.
//  - ffmpeg ile 64 kbps mono MP3'e sıkıştırır ve GitHub Release (audio-podcasts) altında saklar.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const POSTS_DIR = 'src/content/posts';
const MANIFEST_PATH = 'src/data/audio-manifest.json';
const LOCAL_AUDIO_DIR = 'public/audio';

const RELEASE_TAG = process.env.AUDIO_RELEASE_TAG || 'audio-podcasts';
const DAILY_CUTOFF = process.env.AUDIO_DAILY_CUTOFF || '2026-12-09';
const MAX_PER_RUN = Math.max(1, Number(process.env.AUDIO_MAX_PER_RUN || 2));
const MAX_SOURCES = Math.max(0, Number(process.env.AUDIO_MAX_SOURCES || 10));
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
const SCRIPT_MODEL = process.env.GEMINI_SCRIPT_MODEL || 'gemini-4-hydrogen';
const TTS_MODEL = process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts';
const GITHUB_REPO = process.env.GITHUB_REPOSITORY || '';
const GH_TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';

const args = new Set(process.argv.slice(2));
const FORCE = args.has('--force');
const DRY_RUN = args.has('--dry-run');
const FORCE_LOCAL = args.has('--local');
const postArgIdx = process.argv.indexOf('--post');
const ONLY_POST = postArgIdx !== -1 ? process.argv[postArgIdx + 1] : '';

const USE_RELEASE = !FORCE_LOCAL && Boolean(GITHUB_REPO && GH_TOKEN);

const SPEAKERS = [
  { speaker: 'Emel', voiceName: 'Kore' },
  { speaker: 'Ahmet', voiceName: 'Charon' },
];

const SKIP_DOMAINS = [
  'drive.google.com',
  'docs.google.com',
  'x.com',
  'twitter.com',
  't.co',
  'youtube.com',
  'youtu.be',
  'linkedin.com',
  'instagram.com',
  'facebook.com',
  'reddit.com',
];

function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: raw };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    meta[kv[1].trim()] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return { meta, body: match[2] };
}

function loadLocalManifest() {
  if (!fs.existsSync(MANIFEST_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function saveLocalManifest(manifest) {
  fs.mkdirSync(path.dirname(MANIFEST_PATH), { recursive: true });
  const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(sorted, null, 2) + '\n', 'utf8');
}

async function fetchReleaseManifest() {
  if (!GITHUB_REPO) return {};
  const manifestUrl = `https://github.com/${GITHUB_REPO}/releases/download/${RELEASE_TAG}/audio-manifest.json`;
  try {
    const headers = GH_TOKEN ? { Authorization: `Bearer ${GH_TOKEN}` } : {};
    const res = await fetch(manifestUrl, { headers, redirect: 'follow', signal: AbortSignal.timeout(10000) });
    if (!res.ok) return {};
    const data = await res.json();
    console.log(`[podcast] Release manifest yüklendi (${Object.keys(data).length} kayıt).`);
    return data;
  } catch {
    return {};
  }
}

async function ensureReleaseExists() {
  try {
    await execFileAsync('gh', ['release', 'view', RELEASE_TAG, '--repo', GITHUB_REPO]);
  } catch {
    console.log(`[podcast] "${RELEASE_TAG}" GitHub Release oluşturuluyor...`);
    await execFileAsync('gh', [
      'release',
      'create',
      RELEASE_TAG,
      '--repo',
      GITHUB_REPO,
      '--title',
      'Podcast Ses Dosyaları',
      '--notes',
      'Gemini 4 + Gemini TTS ile otomatik üretilen rapor podcast özetleri.',
    ]);
  }
}

async function uploadToRelease(filePaths) {
  await ensureReleaseExists();
  await execFileAsync('gh', [
    'release',
    'upload',
    RELEASE_TAG,
    ...filePaths,
    '--repo',
    GITHUB_REPO,
    '--clobber',
  ]);
}

function isEligiblePost(id, meta) {
  if (ONLY_POST) return id === ONLY_POST;
  if (meta.type === 'haftalik') return true;
  if (meta.type === 'gunluk' && meta.date && meta.date >= DAILY_CUTOFF) return true;
  return false;
}

function extractSourceUrls(markdown) {
  const seen = new Set();
  const candidates = [];
  const regex = /\[([^\]]{2,140})\]\((https?:\/\/[^\s)]+)\)/g;
  let m;
  while ((m = regex.exec(markdown)) !== null) {
    const label = m[1].trim();
    const rawUrl = m[2].replace(/[.,;]+$/, '');
    if (seen.has(rawUrl)) continue;
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      continue;
    }
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (SKIP_DOMAINS.some((d) => host === d || host.endsWith('.' + d))) continue;
    if (/\.(pdf|zip|tar|gz|png|jpe?g|webp|svg|mp4|mp3)$/i.test(parsed.pathname)) continue;
    seen.add(rawUrl);
    candidates.push({ label, url: rawUrl, host });
  }

  // Birincil mühendislik blogları, akademik makaleler ve derin analizleri öne al
  const scoreHost = (h, u) => {
    let score = 0;
    if (/arxiv\.org|huggingface\.co|github\.com|anthropic\.com|openai\.com|deepmind\.google|blog\.cloudflare\.com|research|engineering/i.test(u)) score += 30;
    if (/thehackernews\.com|citizenlab|cisa\.gov|techcrunch\.com|webrazzi\.com|egirisim\.com|swipeline\.co|wired\.com/i.test(h)) score += 15;
    if (/\/blog\/|\/research\/|\/engineering\/|\/security\/|\/advisories\//i.test(u)) score += 10;
    return score;
  };
  candidates.sort((a, b) => scoreHost(b.host, b.url) - scoreHost(a.host, a.url));
  return candidates;
}

function htmlToPlainText(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(nav|footer|header|aside|form|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchSourceSnippets(candidates, maxSources) {
  if (maxSources <= 0 || !candidates.length) return [];
  const results = [];
  const pool = candidates.slice(0, maxSources * 2);

  for (const item of pool) {
    if (results.length >= maxSources) break;
    try {
      const res = await fetch(item.url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; IstihbaratPodcastBot/1.0)',
          Accept: 'text/html,text/plain;q=0.9,*/*;q=0.1',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (!ctype.includes('text/html') && !ctype.includes('text/plain')) continue;
      const raw = await res.text();
      const clean = ctype.includes('text/html') ? htmlToPlainText(raw) : raw.replace(/\s+/g, ' ').trim();
      if (clean.length < 350) continue;
      if (/just a moment|enable javascript and cookies|access denied|captcha/i.test(clean.slice(0, 400))) continue;
      results.push({
        label: item.label,
        url: item.url,
        excerpt: clean.slice(0, 3500),
      });
    } catch {
      // Erişilemeyen kaynakları sessizce atla
    }
  }
  return results;
}

async function generatePodcastScript({ title, type, date, body, sources }) {
  const isWeekly = type === 'haftalik';
  const turnTarget = isWeekly ? '24 ila 32 replik (yaklaşık 7–10 dakika)' : '16 ila 22 replik (yaklaşık 4–6 dakika)';
  const sourcesBlock = sources.length
    ? sources.map((s, i) => `### Kaynak ${i + 1}: ${s.label} (${s.url})\n${s.excerpt}`).join('\n\n')
    : '(Ek web kaynağı çekilemedi; yalnızca ana raporu kullan.)';

  const prompt = `Sen "İstihbarat" adlı teknoloji, bilgisayar mühendisliği ve girişimcilik podcast'inin baş senaristisin.

Aşağıdaki Türkçe raporu ve birincil kaynak özetlerini kullanarak **Emel** (analitik, meraklı sunucu; konuları açar, kritik sorular sorar, iş ve girişimcilik etkisini vurgular) ile **Ahmet** (deneyimli bilgisayar mühendisi ve teknoloji analisti; teknik mekanizmaları somut örnekler ve sade benzetmelerle açıklar) arasında geçen, NotebookLM Audio Overview tadında çok doğal, akıcı ve zeki bir Türkçe sohbet senaryosu yaz.

KURALLAR:
1. Bölümün ana omurgasını ve akışını mutlaka ANA RAPOR belirlesin. Birincil kaynak metinlerini ise rapordaki maddeleri YÜZEYSEL tekrarlamak yerine DERİNLEŞTİRMEK için kullan: kaynaklardaki mimari mekanizmaları, somut benchmark/sayısal verileri, kök nedenleri, sınırlamaları/karşıt kanıtları ve girişimcilik/iş modeli sonuçlarını sohbete doğal biçimde dokuyarak aktar.
2. Uygun yerlerde birincil kaynaklara konuşma içinde doğal atıf yap (ör. "Cloudflare'in teknik yazısında dikkat çeken detay...", "Anthropic'in paylaştığı verilere göre...", "The Hacker News analizinde görüldüğü gibi...").
3. Uzunluk hedefi: ${turnTarget}. Her replik 3–5 doğal konuşma cümlesi olsun; canlı paslaşmalar, eleştirel sorular ve somut analitik çıkarımlar ("Peki bu pratikte neyi değiştiriyor?", "Burada gözden kaçan kritik bir sınır var...") kullan.
4. Tamamen sesli okunmaya uygun düz Türkçe metin yaz:
   - Markdown işareti (*, #, _, \`), madde imi veya URL KULLANMA.
   - Sayıları ve sembolleri konuşma diline uygun yaz ("$35M" -> "35 milyon dolar", "%16,4" -> "yüzde 16 virgül 4", "15x" -> "15 kat").
   - "Merhaba sevgili dinleyiciler, harika bir bölümle karşınızdayız" gibi klişe radyo girişlerinden kaçın; doğrudan günün/haftanın en çarpıcı gelişmesiyle enerjik ama ciddi bir sohbet başlat.
5. Yalnızca kanıtlı olgulara sadık kal, uydurma bilgi ekleme. "Kişisel Adaptasyon" veya boş/doğrulanmamış bölümlerden bahsetme.

RAPOR BİLGİSİ:
- Başlık: ${title}
- Tür: ${isWeekly ? 'Haftalık Stratejik Sentez' : 'Günlük Özet'}
- Tarih: ${date}

--- ANA RAPOR ---
${body.slice(0, 22000)}

--- BİRİNCİL KAYNAK METİNLERİ (${sources.length} kaynak) ---
${sourcesBlock}`;

  const modelsToTry = [SCRIPT_MODEL, 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-3.8-flash'].filter(
    (v, i, arr) => v && arr.indexOf(v) === i
  );

  const MAX_ROUNDS = 3;
  const unavailableModels = new Set();
  let lastErr = null;
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    if (round > 1) {
      const waitMs = round === 2 ? 8000 : 20000;
      console.warn(`  · Tüm modeller meşgul; ${waitMs / 1000}s sonra ${round}. tur deneniyor...`);
      await new Promise((r) => setTimeout(r, waitMs));
    }
    for (const model of modelsToTry) {
    if (unavailableModels.has(model)) continue;
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const t0 = Date.now();
    const bodyObj = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.75,
        maxOutputTokens: 16384,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              speaker: { type: 'STRING', enum: ['Emel', 'Ahmet'] },
              text: { type: 'STRING' },
            },
            required: ['speaker', 'text'],
          },
        },
      },
    };

    let res;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': GEMINI_API_KEY,
        },
        body: JSON.stringify(bodyObj),
        signal: AbortSignal.timeout(180000),
      });
    } catch (err) {
      lastErr = new Error(`Senaryo (${model}) ağ/zaman aşımı hatası: ${err.message}`);
      console.warn(`  · ${model} ağ hatası, sıradaki model deneniyor...`);
      continue;
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      lastErr = new Error(`Senaryo (${model}) HTTP ${res.status}: ${errText.slice(0, 300)}`);
      if ([403, 404].includes(res.status)) {
        unavailableModels.add(model);
        console.warn(`  · ${model} atlandı (HTTP ${res.status}), sıradaki model deneniyor...`);
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        console.warn(`  · ${model} atlandı (HTTP ${res.status}), sıradaki model deneniyor...`);
        continue;
      }
      throw lastErr;
    }

    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      lastErr = new Error(`Senaryo (${model}) boş yanıt döndürdü.`);
      continue;
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      lastErr = new Error(`Senaryo (${model}) geçersiz JSON döndürdü.`);
      continue;
    }
    if (!Array.isArray(parsed) || parsed.length < 4) {
      lastErr = new Error(`Senaryo (${model}) geçerli diyalog dizisi döndürmedi.`);
      continue;
    }

    const turns = parsed
      .map((item) => ({
        speaker: item.speaker === 'Ahmet' ? 'Ahmet' : 'Emel',
        text: String(item.text || '')
          .replace(/[*_`#]+/g, '')
          .replace(/\s+/g, ' ')
          .trim(),
      }))
      .filter((item) => item.text.length > 0);

    console.log(`  · Senaryo üretildi: ${model} (${turns.length} replik, ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    return { turns, scriptModel: model };
    }
  }

  throw lastErr || new Error('Senaryo üretimi başarısız oldu.');
}

async function synthesizeDialogueChunk(chunkTurns) {
  const requestParts = chunkTurns.map((t) => ({
    text: t.text,
    speechMetadata: { speaker: t.speaker },
  }));

  const ttsModels = [TTS_MODEL, 'gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'].filter(
    (v, i, arr) => v && arr.indexOf(v) === i
  );

  let lastErr = null;
  for (const model of ttsModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    for (let attempt = 1; attempt <= 4; attempt++) {
      const backoff = () => new Promise((r) => setTimeout(r, 4000 * 2 ** (attempt - 1)));
      let res;
      try {
        res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': GEMINI_API_KEY,
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: requestParts }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                multiSpeakerVoiceConfig: {
                  speakerVoiceConfigs: SPEAKERS.map((s) => ({
                    speaker: s.speaker,
                    voiceConfig: {
                      prebuiltVoiceConfig: { voiceName: s.voiceName },
                    },
                  })),
                },
              },
            },
          }),
          signal: AbortSignal.timeout(180000),
        });
      } catch (err) {
        lastErr = new Error(`TTS (${model}) ağ/zaman aşımı hatası: ${err.message}`);
        await backoff();
        continue;
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        lastErr = new Error(`TTS (${model}) HTTP ${res.status}: ${errText.slice(0, 300)}`);
        if (res.status === 429 || res.status >= 500) {
          await backoff();
          continue;
        }
        if (res.status === 404 || res.status === 403) break;
        throw lastErr;
      }

      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const audioPart = parts.find((p) => p?.inlineData?.data);
      if (!audioPart) {
        lastErr = new Error(`TTS (${model}) ses verisi döndürmedi.`);
        continue;
      }

      return {
        buffer: Buffer.from(audioPart.inlineData.data, 'base64'),
        mimeType: audioPart.inlineData.mimeType || 'audio/L16;codec=pcm;rate=24000',
        ttsModel: model,
      };
    }
  }

  throw lastErr || new Error('Gemini TTS çağrısı başarısız oldu.');
}

async function convertChunkToMp3(buffer, mimeType, rawPath, mp3Path) {
  fs.writeFileSync(rawPath, buffer);
  const lower = mimeType.toLowerCase();
  const isPcm = lower.includes('pcm') || lower.includes('l16');
  const rateMatch = lower.match(/rate=(\d+)/);
  const sampleRate = rateMatch ? rateMatch[1] : '24000';

  const inputArgs = isPcm
    ? ['-f', 's16le', '-ar', sampleRate, '-ac', '1', '-i', rawPath]
    : ['-i', rawPath];

  await execFileAsync('ffmpeg', [
    '-y',
    ...inputArgs,
    '-ac',
    '1',
    '-ar',
    '24000',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '64k',
    mp3Path,
  ]);
}

async function buildPodcastMp3(turns, outputMp3Path) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'istihbarat-gemini-tts-'));
  const CHUNK_SIZE = 10;

  try {
    const chunkMp3s = [];
    let usedTtsModel = TTS_MODEL;

    for (let i = 0; i < turns.length; i += CHUNK_SIZE) {
      const chunkIdx = Math.floor(i / CHUNK_SIZE);
      const chunk = turns.slice(i, i + CHUNK_SIZE);
      const t0 = Date.now();
      const { buffer, mimeType, ttsModel } = await synthesizeDialogueChunk(chunk);
      usedTtsModel = ttsModel;
      console.log(
        `  · TTS bölüm ${chunkIdx + 1}/${Math.ceil(turns.length / CHUNK_SIZE)} (${ttsModel}, ${((Date.now() - t0) / 1000).toFixed(1)}s)`
      );

      const rawPath = path.join(tmpDir, `chunk-${chunkIdx}.raw`);
      const mp3Path = path.join(tmpDir, `chunk-${chunkIdx}.mp3`);
      await convertChunkToMp3(buffer, mimeType, rawPath, mp3Path);
      chunkMp3s.push(mp3Path);
    }

    const listPath = path.join(tmpDir, 'concat.txt');
    const silencePath = path.join(tmpDir, 'pause.mp3');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=24000:cl=mono',
      '-t',
      '0.35',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '64k',
      silencePath,
    ]);

    const lines = [];
    chunkMp3s.forEach((f, idx) => {
      lines.push(`file '${f.replace(/'/g, "'\\''")}'`);
      if (idx < chunkMp3s.length - 1) {
        lines.push(`file '${silencePath.replace(/'/g, "'\\''")}'`);
      }
    });
    fs.writeFileSync(listPath, lines.join('\n') + '\n', 'utf8');

    fs.mkdirSync(path.dirname(outputMp3Path), { recursive: true });
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listPath,
      '-af',
      'loudnorm=I=-16:TP=-1.5:LRA=11',
      '-ac',
      '1',
      '-ar',
      '24000',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '64k',
      outputMp3Path,
    ]);

    let duration = 0;
    try {
      const { stdout } = await execFileAsync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        outputMp3Path,
      ]);
      duration = Math.round(parseFloat(stdout.trim()) || 0);
    } catch {
      duration = 0;
    }

    const bytes = fs.statSync(outputMp3Path).size;
    return { duration, bytes, usedTtsModel };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// Safari/WebKit, GitHub Release'in application/octet-stream yanıtını oynatmaz.
// Bu yüzden MP3'leri build sırasında public/audio/ altına aynalayıp GitHub Pages
// üzerinden (audio/mpeg + Range desteğiyle) sunarız.
async function mirrorAudioForPages() {
  if (!USE_RELEASE || DRY_RUN) return;
  const manifest = loadLocalManifest();
  const ids = Object.keys(manifest).sort((a, b) => b.localeCompare(a));
  if (!ids.length) return;

  const maxBytes = Math.max(50, Number(process.env.AUDIO_PAGES_MAX_MB || 500)) * 1024 * 1024;
  fs.mkdirSync(LOCAL_AUDIO_DIR, { recursive: true });
  let total = 0;
  let mirrored = 0;
  let changed = false;

  for (const id of ids) {
    const entry = manifest[id];
    if (!entry?.url) continue;
    const dest = path.join(LOCAL_AUDIO_DIR, `${id}.mp3`);
    try {
      if (!fs.existsSync(dest)) {
        if (!/^https?:\/\//i.test(entry.url)) continue;
        if (total + (entry.bytes || 0) > maxBytes) {
          console.warn(`[podcast] Pages aynalama sınırı (${maxBytes / 1024 / 1024} MB) doldu; ${id} Release URL'sinde kaldı.`);
          continue;
        }
        const res = await fetch(entry.url, { redirect: 'follow', signal: AbortSignal.timeout(120000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
      }
      total += fs.statSync(dest).size;
      mirrored++;
      const localUrl = `/audio/${id}.mp3`;
      if (entry.url !== localUrl) {
        entry.url = localUrl;
        changed = true;
      }
    } catch (err) {
      console.warn(`[podcast] ${id} aynalanamadı, Release URL'si korunuyor: ${err.message || err}`);
    }
  }

  // Not: Release'e yüklenen manifest tam URL'leri korur; yalnızca build'in yerel kopyası güncellenir.
  if (changed) saveLocalManifest(manifest);
  console.log(`[podcast] ${mirrored} MP3 GitHub Pages için aynalandı (${(total / 1024 / 1024).toFixed(1)} MB).`);
}

async function generateAll() {
  const localManifest = loadLocalManifest();
  const remoteManifest = USE_RELEASE ? await fetchReleaseManifest() : {};
  const manifest = { ...remoteManifest, ...localManifest };

  if (USE_RELEASE && Object.keys(remoteManifest).length > 0) {
    saveLocalManifest(manifest);
  }

  if (!fs.existsSync(POSTS_DIR)) {
    console.log('[podcast] Rapor klasörü bulunamadı, çıkılıyor.');
    return;
  }

  const files = fs
    .readdirSync(POSTS_DIR)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .reverse();

  const queue = [];
  for (const file of files) {
    const id = file.replace(/\.md$/, '');
    const raw = fs.readFileSync(path.join(POSTS_DIR, file), 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    if (!isEligiblePost(id, meta)) continue;
    if (!FORCE && manifest[id]) continue;
    queue.push({ id, meta, body });
  }

  if (queue.length === 0) {
    console.log('[podcast] Yeni podcast üretilecek rapor yok.');
    return;
  }

  const toProcess = ONLY_POST ? queue : queue.slice(0, MAX_PER_RUN);
  console.log(
    `[podcast] ${queue.length} aday rapordan ${toProcess.length} tanesi işlenecek (Depolama: ${USE_RELEASE ? 'GitHub Release' : 'Yerel'}).`
  );

  if (DRY_RUN) {
    for (const item of toProcess) {
      const urls = extractSourceUrls(item.body);
      console.log(`  - [dry-run] ${item.id} (${item.meta.type}, ${item.meta.date}) · ${urls.length} kaynak URL`);
    }
    return;
  }

  if (!GEMINI_API_KEY) {
    console.warn('[podcast] UYARI: GEMINI_API_KEY tanımlı değil; yeni podcast üretimi atlandı.');
    return;
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'istihbarat-out-'));
  let generatedCount = 0;

  try {
    for (const item of toProcess) {
      console.log(`\n[podcast] İşleniyor: ${item.id}`);
      try {
        const candidates = extractSourceUrls(item.body);
        const sources = await fetchSourceSnippets(candidates, MAX_SOURCES);
        console.log(`  · ${candidates.length} bağlantıdan ${sources.length} birincil kaynak metni çekildi.`);

        const { turns } = await generatePodcastScript({
          title: item.meta.title || item.id,
          type: item.meta.type || 'gunluk',
          date: item.meta.date || '',
          body: item.body,
          sources,
        });

        const outPath = USE_RELEASE
          ? path.join(workDir, `${item.id}.mp3`)
          : path.join(LOCAL_AUDIO_DIR, `${item.id}.mp3`);

        const { duration, bytes } = await buildPodcastMp3(turns, outPath);
        console.log(
          `  · MP3 üretildi (${Math.floor(duration / 60)} dk ${duration % 60} sn, ${(bytes / 1024 / 1024).toFixed(2)} MB).`
        );

        const audioUrl = USE_RELEASE
          ? `https://github.com/${GITHUB_REPO}/releases/download/${RELEASE_TAG}/${item.id}.mp3`
          : `/audio/${item.id}.mp3`;

        manifest[item.id] = {
          url: audioUrl,
          duration,
          bytes,
          hosts: ['Emel', 'Ahmet'],
          sourcesUsed: sources.length,
          generatedAt: new Date().toISOString(),
        };

        saveLocalManifest(manifest);

        if (USE_RELEASE) {
          await uploadToRelease([outPath, MANIFEST_PATH]);
          console.log(`  · GitHub Release (${RELEASE_TAG}) üzerine yüklendi.`);
          fs.mkdirSync(LOCAL_AUDIO_DIR, { recursive: true });
          fs.copyFileSync(outPath, path.join(LOCAL_AUDIO_DIR, `${item.id}.mp3`));
        }

        generatedCount++;
      } catch (err) {
        console.error(`[podcast] HATA (${item.id}):`, err.message || err);
      }
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  console.log(`\n[podcast] Tamamlandı: ${generatedCount}/${toProcess.length} yeni podcast üretildi.`);
}

async function main() {
  try {
    await generateAll();
  } finally {
    await mirrorAudioForPages();
  }
}

main().catch((err) => {
  console.error('[podcast] Kritik hata:', err);
  process.exit(1);
});
