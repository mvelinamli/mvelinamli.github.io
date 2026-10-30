// inbox/ klasöründeki .docx raporlarını src/content/posts/*.md dosyalarına çevirir.
import fs from 'node:fs';
import path from 'node:path';
import mammoth from 'mammoth';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';

const INBOX = 'inbox';
const OUT = 'src/content/posts';
fs.mkdirSync(OUT, { recursive: true });

const td = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced' });
td.use(gfm);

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

const files = fs.existsSync(INBOX) ? fs.readdirSync(INBOX).filter((f) => f.toLowerCase().endsWith('.docx') && !f.startsWith('~$')) : [];
if (!files.length) console.log('inbox/ içinde .docx bulunamadı.');

for (const file of files) {
  const full = path.join(INBOX, file);
  const base = path.basename(file, path.extname(file));
  const { value: html } = await mammoth.convertToHtml({ path: full });
  let md = td.turndown(html).trim();

  // Başlık: ilk H1/H2, yoksa dosya adı
  let title = base;
  const h = md.match(/^#{1,2}\s+(.+)$/m);
  if (h) {
    title = h[1].replace(/\*\*/g, '').trim();
    md = md.replace(h[0], '').trim();
  }

  const lower = base.toLowerCase();
  const type = /haftal|weekly/.test(lower) ? 'haftalik' : 'gunluk';
  const date = detectDate(base, fs.statSync(full));
  const plain = md.replace(/[#*_`>\[\]()-]/g, '');
  const firstPara = plain.split('\n').map((l) => l.trim()).find((l) => l.length > 40) || '';
  const description = firstPara.slice(0, 180).replace(/"/g, "'");

  const slug = `${date}-${slugify(base).replace(/^\d{4}-\d{2}-\d{2}-?/, "")}`.replace(/-$/, "");
  const fm = `---\ntitle: "${title.replace(/"/g, "'")}"\ndate: ${date}\ntype: ${type}\ndescription: "${description}"\n---\n\n`;
  fs.writeFileSync(path.join(OUT, `${slug}.md`), fm + md + '\n');
  console.log(`✓ ${file} → ${slug}.md (${type})`);
}
