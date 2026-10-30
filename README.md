# İstihbarat Blogu

Gemini Spark raporları (.docx / Google Docs) → Drive → otomatik olarak bu siteye. Tasarım dili: [DESIGN.md](DESIGN.md).

## Komutlar
- `npm run dev` – yerel önizleme
- `npm run sync` – Drive'dan raporları `inbox/` içine indirir (ortam değişkenleri gerekir)
- `npm run import` – `inbox/*.docx` → `src/content/posts/*.md`
- `npm run build` – siteyi derler

## Elle ekleme
`.docx` dosyasını `inbox/` klasörüne koy → `npm run import`.
Dosya adında `haftalik`/`weekly` geçerse Haftalık, aksi halde Günlük sayılır. Adda `2026-10-30` biçiminde tarih yoksa dosya tarihi kullanılır.

## Otomatik çekme (GitHub Actions)
`.github/workflows/deploy.yml` günde 2 kez (07:00 ve 13:00 TR) çalışır: Drive → import → build → GitHub Pages.

### Kurulum (bir kez)
1. **Google Cloud:** bir proje seç/oluştur → *Google Drive API*'yi etkinleştir.
2. **Servis hesabı:** IAM → Service Accounts → oluştur → *Keys → Add key → JSON* indir.
3. **Drive klasörünü paylaş:** Spark raporlarının olduğu klasörü servis hesabının e-postasına (`...@...iam.gserviceaccount.com`) **Görüntüleyici** olarak paylaş.
4. **Klasör ID'si:** klasör URL'sindeki `folders/` sonrasındaki kısım.
5. **GitHub repo ayarları:**
   - Settings → Secrets and variables → Actions → **Secrets** → `GOOGLE_SERVICE_ACCOUNT_JSON` = indirdiğin JSON dosyasının tüm içeriği.
   - **Variables** → `DRIVE_FOLDER_IDS` = klasör ID'si (birden fazlaysa virgülle ayır).
   - Settings → Pages → Source: **GitHub Actions**.
6. `astro.config.mjs` içindeki `site`/`base` değerlerini güncelle.
7. Actions sekmesinden *Deploy to GitHub Pages* → **Run workflow** ile ilk çalıştırmayı yap.

### Klasör düzeni ipuçları
- Günlük ve haftalık raporlar ayrı alt klasörlerdeyse (adında "günlük"/"haftalık" geçen) tür otomatik anlaşılır.
- Aynı klasördeyse dosya adında "haftalık" geçmesi gerekir.
- Drive, kaynak gerçektir: siteden bir raporu kaldırmak için Drive'dan sil.
