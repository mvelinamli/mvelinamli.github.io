// Otonom Podcast Özeti Üreticisi (Açık NotebookLM Hattı)
//  - Haftalık tüm raporları + belirlenen tarihten sonraki yeni günlük raporları tarar.
//  - Rapor metni + içindeki birincil kaynak URL'lerinden okunabilir içerik toplar.
//  - Gemini API ile iki sunuculu (Emel & Ahmet) doğal Türkçe podcast senaryosu yazar.
//  - edge-tts + ffmpeg ile 64 kbps mono MP3 üretir.
//  - CI ortamında MP3 ve manifest.json dosyalarını GitHub Release (audio-podcasts) altında saklar;
//    yerel çalışmada (--local) public/audio/ altına kaydeder.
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
const MAX_PER_RUN = Math.max(1, Number(process.env.AUDIO_MAX_PER_RUN || 3));
const MAX_SOURCES = Math.max(0, Number(process.env.AUDIO_MAX_SOURCES || 6));
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const GITHUB_REPO = process.env.GITHUB_REPOSITORY || '';
const GH_TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';

const args = new Set(process.argv.slice(2));
const FORCE = args.has('--force');
const DRY_RUN = args.has('--dry-run');
const FORCE_LOCAL = args.has('--local');
const postArgIdx = process.argv.indexOf('--post');
const ONLY_POST = postArgIdx !== -1 ? process.argv[postArgIdx + 1] : '';

const USE_RELEASE = !FORCE_LOCAL && Boolean(GITHUB_REPO && GH_TOKEN);

const VOICES = {
  Emel: 'tr-TR-EmelNeural',
  Ahmet: 'tr-TR-AhmetNeural',
};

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
      'Otomatik üretilen rapor podcast özetleri (MP3 ve audio-manifest.json).',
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
  return candidates;
}

function htmlToPlainText(html) {
  let text = html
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
  return text;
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
        excerpt: clean.slice(0, 1400),
      });
    } catch {
      // Kaynak erişilemezse sessizce geç
    }
  }
  return results;
}

async function discoverFlashModels() {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(GEMINI_API_KEY)}`,
      { signal: AbortSignal.timeout(10000) }
    );
    if (!res.ok) return [];
    const data = await res.json();
    return (data.models || [])
      .filter(
        (m) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent') &&
          /gemini-[0-9.]+-flash/i.test(m.name || '') &&
          !/tts|image|audio|lite/i.test(m.name || '')
      )
      .map((m) => String(m.name).replace(/^models\//, ''))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

async function callGeminiForScript({ title, type, date, body, sources }) {
  const isWeekly = type === 'haftalik';
  const turnTarget = isWeekly ? '28 ila 38 replik (yaklaşık 8–11 dakika)' : '18 ila 24 replik (yaklaşık 5–7 dakika)';
  const sourcesBlock = sources.length
    ? sources
        .map((s, i) => `### Kaynak ${i + 1}: ${s.label} (${s.url})\n${s.excerpt}`)
        .join('\n\n')
    : '(Ek web kaynağı çekilemedi; yalnızca ana raporu kullan.)';

  const prompt = `Sen "İstihbarat" adlı teknoloji, bilgisayar mühendisliği ve girişimcilik podcast'inin baş senaristisin.

Aşağıdaki Türkçe raporu ve ona ait birincil kaynak özetlerini kullanarak **Emel** (analitik, meraklı sunucu; konuları açar, kritik soruları sorar, iş ve girişimcilik etkisini sorgular) ile **Ahmet** (deneyimli bilgisayar mühendisi ve teknoloji analisti; teknik mekanizmaları sade benzetmeler ve somut örneklerle açıklar) arasında geçen, akıcı ve doğal bir Türkçe podcast diyalogu yaz.

KURALLAR:
1. Bölümün ana akışını ve sıralamasını mutlaka ANA RAPOR belirlesin. Birincil kaynakları yalnızca rapordaki maddeleri derinleştirmek, somut teknik detay/sayı/örnek katmak için kullan.
2. Uzunluk hedefi: ${turnTarget}. Her replik konuşma ritmine uygun (2–4 cümle) olsun; monolog yapma, canlı paslaşmalar kur.
3. Tamamen sesli okunmaya uygun düz Türkçe metin yaz:
   - Markdown işareti (*, #, _, \`), madde imi veya URL KULLANMA.
   - Sayıları ve sembolleri konuşma diline uygun yaz (ör. "$35M" yerine "35 milyon dolar", "%16,4" yerine "yüzde 16 virgül 4", "15x" yerine "15 kat").
   - İngilizce teknik terimleri (ör. proxy, sandbox, benchmark, open-weight) Türkçe dinleyicinin anlayacağı doğal akışta kullan ve gerekirse tek cümleyle aç.
   - "Merhaba sevgili dinleyiciler, harika bir bölümle karşınızdayız" gibi yapay klişelerden kaçın; doğrudan günün/haftanın en çarpıcı gelişmesiyle enerjik ama ciddi bir tonda gir.
4. Raporda "Kişisel Adaptasyon" veya doğrulanmamış/boş bırakılmış bölüm varsa ondan bahsetme. Yalnızca kanıtlı olgulara sadık kal, uydurma bilgi ekleme.

RAPOR BİLGİSİ:
- Başlık: ${title}
- Tür: ${isWeekly ? 'Haftalık Stratejik Sentez' : 'Günlük Özet'}
- Tarih: ${date}

--- ANA RAPOR ---
${body.slice(0, 16000)}

--- BİRİNCİL KAYNAK METİNLERİ ---
${sourcesBlock}`;

  let modelsToTry = [GEMINI_MODEL, 'gemini-3.8-flash', 'gemini-flash-latest'].filter(
    (v, i, arr) => v && arr.indexOf(v) === i
  );
  let discovered = false;

  const requestGemini = async (model, disableThinking) => {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const generationConfig = {
      temperature: 0.75,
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
      ...(disableThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
    };
    return fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig,
      }),
      signal: AbortSignal.timeout(180000),
    });
  };

  let lastErr = null;
  for (let idx = 0; idx < modelsToTry.length; idx++) {
    const model = modelsToTry[idx];
    const t0 = Date.now();
    let res = await requestGemini(model, true);
    if (res.status === 400) {
      // thinkingConfig desteklenmiyorsa standart ayar ile yeniden dene
      res = await requestGemini(model, false);
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      lastErr = new Error(`Gemini (${model}) HTTP ${res.status}: ${errText.slice(0, 300)}`);
      if (res.status === 404) {
        if (!discovered && idx === modelsToTry.length - 1) {
          discovered = true;
          const extra = await discoverFlashModels();
          for (const m of extra) {
            if (!modelsToTry.includes(m)) modelsToTry.push(m);
          }
        }
        continue;
      }
      throw lastErr;
    }

    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      lastErr = new Error(`Gemini (${model}) boş yanıt döndürdü.`);
      continue;
    }
    console.log(`  · Gemini (${model}) ${((Date.now() - t0) / 1000).toFixed(1)}s içinde yanıtladı.`);

    const parsed = JSON.parse(rawText);
    if (!Array.isArray(parsed) || parsed.length < 4) {
      throw new Error('Gemini geçerli bir diyalog dizisi döndürmedi.');
    }
    return parsed
      .map((item) => ({
        speaker: item.speaker === 'Ahmet' ? 'Ahmet' : 'Emel',
        text: String(item.text || '')
          .replace(/[*_`#]+/g, '')
          .replace(/\s+/g, ' ')
          .trim(),
      }))
      .filter((item) => item.text.length > 0);
  }

  throw lastErr || new Error('Gemini API çağrısı başarısız oldu.');
}

async function resolveEdgeTtsCmd() {
  for (const [cmd, baseArgs] of [
    ['edge-tts', []],
    ['python3', ['-m', 'edge_tts']],
  ]) {
    try {
      await execFileAsync(cmd, [...baseArgs, '--version']);
      return { cmd, baseArgs };
    } catch {
      // sıradakini dene
    }
  }
  throw new Error('edge-tts bulunamadı. Kurulum için: pip install edge-tts');
}

async function synthesizeTurn(ttsRunner, voice, text, outPath) {
  let attempt = 0;
  while (attempt < 3) {
    attempt++;
    try {
      await execFileAsync(ttsRunner.cmd, [
        ...ttsRunner.baseArgs,
        '--voice',
        voice,
        '--rate=+4%',
        '--text',
        text,
        '--write-media',
        outPath,
      ]);
      return;
    } catch (err) {
      if (attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, 1200 * attempt));
    }
  }
}

async function buildPodcastMp3(turns, outputMp3Path) {
  const ttsRunner = await resolveEdgeTtsCmd();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'istihbarat-podcast-'));

  try {
    const turnFiles = [];
    const CONCURRENCY = 3;

    for (let i = 0; i < turns.length; i += CONCURRENCY) {
      const batch = turns.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async (turn, offset) => {
          const idx = i + offset;
          const file = path.join(tmpDir, `turn-${String(idx).padStart(3, '0')}.mp3`);
          const voice = VOICES[turn.speaker] || VOICES.Emel;
          await synthesizeTurn(ttsRunner, voice, turn.text, file);
          turnFiles[idx] = file;
        })
      );
    }

    // Konuşmacı geçişleri için 250 ms sessizlik üret
    const silencePath = path.join(tmpDir, 'silence.mp3');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=24000:cl=mono',
      '-t',
      '0.25',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '64k',
      silencePath,
    ]);

    const listPath = path.join(tmpDir, 'concat.txt');
    const concatLines = [];
    turnFiles.forEach((f, idx) => {
      concatLines.push(`file '${f.replace(/'/g, "'\\''")}'`);
      if (idx < turnFiles.length - 1) {
        concatLines.push(`file '${silencePath.replace(/'/g, "'\\''")}'`);
      }
    });
    fs.writeFileSync(listPath, concatLines.join('\n') + '\n', 'utf8');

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
    return { duration, bytes };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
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
    console.warn(
      '[podcast] UYARI: GEMINI_API_KEY tanımlı değil; yeni podcast üretimi atlandı (mevcut manifest korundu).'
    );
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

        const turns = await callGeminiForScript({
          title: item.meta.title || item.id,
          type: item.meta.type || 'gunluk',
          date: item.meta.date || '',
          body: item.body,
          sources,
        });
        console.log(`  · Senaryo oluşturuldu (${turns.length} replik).`);

        const outPath = USE_RELEASE
          ? path.join(workDir, `${item.id}.mp3`)
          : path.join(LOCAL_AUDIO_DIR, `${item.id}.mp3`);

        const { duration, bytes } = await buildPodcastMp3(turns, outPath);
        console.log(`  · MP3 üretildi (${Math.round(duration / 60)} dk ${duration % 60} sn, ${(bytes / 1024 / 1024).toFixed(2)} MB).`);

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

main().catch((err) => {
  console.error('[podcast] Kritik hata:', err);
  process.exit(1);
});
