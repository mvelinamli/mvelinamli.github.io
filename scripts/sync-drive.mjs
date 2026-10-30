// Google Drive klasör(ler)indeki raporları inbox/ klasörüne indirir (.docx).
//  - Yerel .docx dosyaları ve Google Docs belgeleri (docx olarak dışa aktarılır) desteklenir.
//  - Alt klasörler taranır; klasör adı "haftalık/weekly" veya "günlük/daily" içeriyorsa
//    rapor türü dosya adına önek olarak eklenir (içe aktarma betiği türü dosya adından anlar).
//  - Dosya adında tarih yoksa, Drive'daki oluşturulma tarihi dosya zamanı olarak ayarlanır.
//
// Ortam değişkenleri:
//   GOOGLE_SERVICE_ACCOUNT_JSON  Servis hesabı anahtarı (JSON metni)
//   DRIVE_FOLDER_IDS             Virgülle ayrılmış klasör ID'leri (servis hesabıyla paylaşılmış olmalı)
import fs from 'node:fs';
import path from 'node:path';
import { GoogleAuth } from 'google-auth-library';

const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
const folderIds = (process.env.DRIVE_FOLDER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);

if (!raw || !folderIds.length) {
  console.log('GOOGLE_SERVICE_ACCOUNT_JSON veya DRIVE_FOLDER_IDS tanımlı değil, Drive eşitlemesi atlandı.');
  process.exit(0);
}

const auth = new GoogleAuth({
  credentials: JSON.parse(raw),
  scopes: ['https://www.googleapis.com/auth/drive.readonly'],
});
const client = await auth.getClient();
const API = 'https://www.googleapis.com/drive/v3';

const GDOC = 'application/vnd.google-apps.document';
const GFOLDER = 'application/vnd.google-apps.folder';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const api = async (p, params = {}, binary = false) => {
  const qs = new URLSearchParams(params).toString();
  const res = await client.request({ url: `${API}${p}?${qs}`, responseType: binary ? 'arraybuffer' : 'json' });
  return res.data;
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
    if (f.mimeType !== GDOC && f.mimeType !== DOCX) continue;

    const base = safe(f.name.replace(/\.docx$/i, ''));
    const type = typePrefix(base) ? '' : inheritedType; // ad zaten türü içeriyorsa önek ekleme
    const date = f.createdTime.slice(0, 10);
    const hasDate = /\d{4}[-._]\d{2}[-._]\d{2}|\d{2}[-._]\d{2}[-._]\d{4}/.test(base);
    const fileName = [hasDate ? '' : date, type, base].filter(Boolean).join('-') + '.docx';

    const buf =
      f.mimeType === GDOC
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
