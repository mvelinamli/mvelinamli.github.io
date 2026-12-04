// inbox/ klasöründeki .md, .docx ve .pdf raporlarını src/content/posts/*.md dosyalarına çevirir.
//  - Başlık hiyerarşisini düzeltir (gövdedeki h1 -> h2, h2 -> h3).
//  - Bozuk GFM tablo hücrelerini tek satıra normalize eder.
//  - "Kişisel Adaptasyon" bölümlerini tespit edip private-review/ klasörüne ayırır;
//    private-review/approved.json içinde onaylanmadıkça herkese açık yayına eklemez.
import fs from 'node:fs';
import path from 'node:path';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';

const INBOX = 'inbox';
const OUT = 'src/content/posts';
const PRIVATE_DIR = 'private-review';
const APPROVED_FILE = path.join(PRIVATE_DIR, 'approved.json');

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(PRIVATE_DIR, { recursive: true });

const approvedSlugs = new Set(
  fs.existsSync(APPROVED_FILE) ? JSON.parse(fs.readFileSync(APPROVED_FILE, 'utf8')) : []
);
const publishAllPrivate = process.env.PUBLISH_PRIVATE === 'true';

const td = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced' });
td.use(gfm);

/** Collapse <p> tags inside HTML <th>/<td> so turndown-plugin-gfm emits valid single-line GFM table rows. */
function compactHtmlTableCells(html) {
  return html.replace(/<(th|td)(\b[^>]*)>([\s\S]*?)<\/\1>/gi, (_, tag, attrs, inner) => {
    const clean = inner.replace(/<\/?p\b[^>]*>/gi, ' ').replace(/\s+/g, ' ').trim();
    return `<${tag}${attrs}>${clean}</${tag}>`;
  });
}

const slugify = (s) =>
  s.toLowerCase()
    .replace(/ı/g, 'i').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ö/g, 'o').replace(/ç/g, 'c')
    .normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-');

function detectDate(name, stat) {
  const m = name.match(/(\d{4})[-._](\d{2})[-._](\d{2})/) || name.match(/(\d{2})[-._](\d{2})[-._](\d{4})/);
  if (m) {
    const [a, b, c] = m.slice(1);
    return a.length === 4 ? `${a}-${b}-${c}` : `${c}-${b}-${a}`;
  }
  return stat.mtime.toISOString().slice(0, 10);
}

/** Parse optional YAML frontmatter from a Markdown string. */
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

/** Normalize Turndown escapes and broken GFM separator rows inside tables. */
function cleanMarkdown(md) {
  // Başlıklardaki ve köşeli parantezlerdeki gereksiz ters eğik çizgileri temizle
  let out = md.replace(/^(#{1,6}\s+.*)$/gm, (line) => line.replace(/\\([.*_`#()[\]-])/g, '$1'));
  out = out.replace(/\\(\[|\])/g, '$1');

  // Ardışık tekrar eden tablo ayırıcı satırlarını (| --- | --- |) yalnızca ilk başlıktan sonra tut
  const lines = out.split(/\r?\n/);
  const fixed = [];
  let inTable = false;
  let seenSep = false;
  for (const line of lines) {
    const isRow = /^\s*\|.*\|\s*$/.test(line);
    const isSep = /^\s*\|\s*[-: ]+\|[-|: ]*$/.test(line);
    if (isRow) {
      if (isSep) {
        if (inTable && !seenSep) {
          fixed.push(line);
          seenSep = true;
        }
        // İlk ayırıcıdan sonraki tekrar eden ayırıcıları atla
      } else {
        inTable = true;
        fixed.push(line);
      }
    } else {
      inTable = false;
      seenSep = false;
      fixed.push(line);
    }
  }
  return fixed.join('\n');
}

/** Shift headings down so body contains no h1 (# ), preserving semantic hierarchy. */
function normalizeHeadings(md) {
  if (!/^#\s+/m.test(md)) return md;
  return md.replace(/^(#{1,5})(\s+)/gm, (_, hashes, sp) => `${hashes}#${sp}`);
}

/** Extract and guard "Kişisel Adaptasyon" section unless explicitly approved. */
function guardPrivateSection(md, slug, isApproved) {
  const lines = md.split(/\r?\n/);
  const startIdx = lines.findIndex((l) => /^#{1,3}\s+(?:[A-Z]\.\s*)?Kişisel Adaptasyon/i.test(l));
  if (startIdx === -1) return { publicMd: md, hasPrivateSection: false };

  const startLevel = (lines[startIdx].match(/^(#+)/) || ['', '##'])[1].length;
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,3})\s+/);
    if (m && m[1].length <= startLevel) {
      endIdx = i;
      break;
    }
  }

  const privateBlock = lines.slice(startIdx, endIdx).join('\n').trim();
  fs.writeFileSync(path.join(PRIVATE_DIR, `${slug}.md`), privateBlock + '\n');

  if (isApproved) {
    return { publicMd: md, hasPrivateSection: true };
  }

  const kept = [...lines.slice(0, startIdx), ...lines.slice(endIdx)].join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { publicMd: kept, hasPrivateSection: true };
}

function buildTitle(meta, md, base, date, type) {
  if (meta.title && !/^A\.\s*Günün Özeti$/i.test(meta.title)) return meta.title;
  const subTitle = md.match(/^(?:Günlük|Haftalık)\s+BM\s+ve\s+Girişimcilik[^\n]+/m);
  if (subTitle) return subTitle[0].trim();

  const weekM = base.match(/W(\d+)/i);
  const fmtTr = new Date(`${date}T00:00:00Z`).toLocaleDateString('tr-TR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  if (type === 'haftalik') {
    return weekM
      ? `Haftalık BM ve Girişimcilik Sentezi — 2026 W${weekM[1]}`
      : `Haftalık BM ve Girişimcilik Sentezi — ${fmtTr}`;
  }
  return `Günlük BM ve Girişimcilik Özeti — ${fmtTr}`;
}

const isSupported = (f) => /\.(docx|md|markdown|pdf)$/i.test(f) && !f.startsWith('~$');
const files = fs.existsSync(INBOX) ? fs.readdirSync(INBOX).filter(isSupported).sort() : [];
if (!files.length) console.log('inbox/ içinde .md, .docx veya .pdf bulunamadı.');

let privateCount = 0;
for (const file of files) {
  const full = path.join(INBOX, file);
  const ext = path.extname(file).toLowerCase();
  const base = path.basename(file, path.extname(file));
  const stat = fs.statSync(full);
  const buf = fs.readFileSync(full);

  // İçerik imzasını kontrol et (uzantı yanlış olsa bile ikili docx/pdf dosyalarını doğru ayrıştır)
  const isZipDocx = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  const isPdfMagic = buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';

  let rawMd;
  if (ext === '.docx' || isZipDocx) {
    const { value: html } = await mammoth.convertToHtml({ buffer: buf });
    rawMd = td.turndown(compactHtmlTableCells(html));
  } else if (ext === '.pdf' || isPdfMagic) {
    const parser = new PDFParse({ data: buf });
    try {
      const result = await parser.getText();
      rawMd = (result?.text || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n');
    } finally {
      await parser.destroy();
    }
  } else {
    rawMd = buf.toString('utf8');
  }

  const { meta, body } = parseFrontmatter(rawMd);
  let md = normalizeHeadings(cleanMarkdown(body.trim()));

  const lower = base.toLowerCase();
  const type =
    meta.type === 'gunluk' || meta.type === 'haftalik'
      ? meta.type
      : /haftal|weekly/.test(lower)
        ? 'haftalik'
        : 'gunluk';
  const date = meta.date && /^\d{4}-\d{2}-\d{2}/.test(meta.date) ? meta.date.slice(0, 10) : detectDate(base, stat);
  const slug = `${date}-${slugify(base).replace(/^\d{4}-\d{2}-\d{2}-?/, '')}`.replace(/-$/, '');
  const title = buildTitle(meta, md, base, date, type);

  const isApproved = publishAllPrivate || meta.publishPrivate === 'true' || approvedSlugs.has(slug);
  const { publicMd, hasPrivateSection } = guardPrivateSection(md, slug, isApproved);
  md = publicMd;
  if (hasPrivateSection && !isApproved) privateCount++;

  const plain = md
    .replace(/\\([.*_`#()[\]-])/g, '$1')
    .replace(/[#*_`>\[\]()-]/g, '');
  const lines = plain
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 40 && !/^(Günlük|Haftalık) BM ve Girişimcilik|Kapsam Penceresi|Hazırlayan:/i.test(l));
  const firstPara = lines[0] || '';
  const description = (meta.description || firstPara).slice(0, 180).trim();

  const fm =
    `---\ntitle: ${JSON.stringify(title)}\ndate: ${date}\ntype: ${type}\ndescription: ${JSON.stringify(description)}` +
    (hasPrivateSection ? `\nhasPrivateSection: true` : '') +
    `\n---\n\n`;
  fs.writeFileSync(path.join(OUT, `${slug}.md`), fm + md + '\n');
  console.log(`✓ ${file} → ${slug}.md (${type})${hasPrivateSection && !isApproved ? ' [özel bölüm korundu]' : ''}`);
}

if (privateCount > 0) {
  console.log(`\n🔒 ${privateCount} raporda "Kişisel Adaptasyon" bölümü tespit edilip private-review/ içine ayrıldı.`);
}
