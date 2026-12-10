// Google Drive klasör(ler)indeki raporları inbox/ klasörüne indirir (.md, .docx ve .pdf).
//  - Yerel .md/.markdown, .docx, .pdf dosyaları ve Google Docs belgeleri (docx olarak dışa aktarılır) desteklenir.
//  - Alt klasörler taranır; klasör adı "haftalık/weekly" veya "günlük/daily" içeriyorsa
//    rapor türü dosya adına önek olarak eklenir (içe aktarma betiği türü dosya adından anlar).
//  - Dosya adında tarih yoksa, Drive'daki oluşturulma tarihi dosya zamanı olarak ayarlanır.
//
// Ortam değişkenleri:
//   GOOGLE_API_KEY               Google Cloud API anahtarı (klasör "bağlantısı olan herkes"e açıksa)
//   GOOGLE_SERVICE_ACCOUNT_JSON  Servis hesabı anahtarı (JSON metni, alternatif)
//   DRIVE_FOLDER_IDS             Virgülle ayrılmış klasör ID'leri
import fs from 'node:fs';
import path from 'node:path';
import { GoogleAuth } from 'google-auth-library';

const apiKey = process.env.GOOGLE_API_KEY?.trim();
const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
const folderIds = (process.env.DRIVE_FOLDER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);

if ((!apiKey && !raw) || !folderIds.length) {
  console.log('GOOGLE_API_KEY / GOOGLE_SERVICE_ACCOUNT_JSON veya DRIVE_FOLDER_IDS tanımlı değil, Drive eşitlemesi atlandı.');
  process.exit(0);
}

let client = null;
if (raw) {
  const auth = new GoogleAuth({
    credentials: JSON.parse(raw),
    scopes: ['https://www.googleapis.com/auth/drive.readonly'],
  });
  client = await auth.getClient();
}
const API = 'https://www.googleapis.com/drive/v3';

const GDOC = 'application/vnd.google-apps.document';
const GFOLDER = 'application/vnd.google-apps.folder';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF = 'application/pdf';

const apiOnce = async (p, params = {}, binary = false) => {
  const qs = new URLSearchParams(client ? params : { ...params, key: apiKey }).toString();
  const url = `${API}${p}?${qs}`;
  if (client) {
    const res = await client.request({ url, responseType: binary ? 'arraybuffer' : 'json' });
    return res.data;
  }
  const res = await fetch(url);
  if (!res.ok) {
    const err = new Error(`Drive API hatası (${res.status}): ${await res.text()}`);
    err.status = res.status;
    throw err;
  }
  return binary ? res.arrayBuffer() : res.json();
};

// Geçici ağ hatalarına ve 429/5xx yanıtlarına karşı 3 denemeli yeniden deneme
const api = async (p, params = {}, binary = false) => {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await apiOnce(p, params, binary);
    } catch (err) {
      lastErr = err;
      const status = err.status || err.response?.status;
      const transient = !status || status === 429 || status >= 500;
      if (!transient || attempt === 3) break;
      console.warn(`Drive API geçici hata (deneme ${attempt}/3): ${err.message?.slice(0, 120)}`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  throw lastErr;
};

const typePrefix = (name) => {
  const n = name.toLowerCase();
  if (/haftal|weekly/.test(n)) return 'haftalik';
  if (/g[uü]nl[uü]k|daily/.test(n)) return 'gunluk';
  return '';
};

const safe = (s) => s.replace(/[\\/:*?"<>|]+/g, '-').trim();

async function listChildren(folderId) {
  const out = [];
  let pageToken;
  do {
    const data = await api('/files', {
      q: `'${folderId}' in parents and trashed = false`,
      fields: 'nextPageToken, files(id,name,mimeType,createdTime)',
      pageSize: '100',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      ...(pageToken ? { pageToken } : {}),
    });
    out.push(...data.files);
    pageToken = data.nextPageToken;
  } while (pageToken);
  return out;
}

fs.mkdirSync('inbox', { recursive: true });
let count = 0;

async function walk(folderId, inheritedType, depth = 0) {
  for (const f of await listChildren(folderId)) {
    if (f.mimeType === GFOLDER) {
      if (depth < 3) await walk(f.id, typePrefix(f.name) || inheritedType, depth + 1);
      continue;
    }
    const isGdoc = f.mimeType === GDOC;
    const isMd =
      !isGdoc &&
      (f.mimeType === 'text/markdown' ||
        f.mimeType === 'text/x-markdown' ||
        /\.(md|markdown)$/i.test(f.name));
    const isDocx = !isGdoc && (f.mimeType === DOCX || /\.docx$/i.test(f.name));
    const isPdf = !isGdoc && (f.mimeType === PDF || /\.pdf$/i.test(f.name));
    if (!isGdoc && !isDocx && !isMd && !isPdf) {
      console.log(`↷ Atlandı (${f.mimeType}): ${f.name}`);
      continue;
    }

    const ext = isGdoc ? '.docx' : isMd ? '.md' : isPdf ? '.pdf' : '.docx';
    const base = safe(f.name.replace(/\.(docx|md|markdown|pdf)$/i, ''));
    const type = typePrefix(base) ? '' : inheritedType; // ad zaten türü içeriyorsa önek ekleme
    const date = f.createdTime.slice(0, 10);
    const hasDate = /\d{4}[-._]\d{2}[-._]\d{2}|\d{2}[-._]\d{2}[-._]\d{4}/.test(base);
    const fileName = [hasDate ? '' : date, type, base].filter(Boolean).join('-') + ext;

    const buf = isGdoc
      ? await api(`/files/${f.id}/export`, { mimeType: DOCX }, true)
      : await api(`/files/${f.id}`, { alt: 'media', supportsAllDrives: 'true' }, true);

    const dest = path.join('inbox', fileName);
    fs.writeFileSync(dest, Buffer.from(buf));
    const t = new Date(f.createdTime);
    fs.utimesSync(dest, t, t);
    console.log(`↓ ${f.name} → ${fileName}`);
    count++;
  }
}

for (const id of folderIds) await walk(id, '');
console.log(`Drive eşitlemesi tamam: ${count} dosya.`);

