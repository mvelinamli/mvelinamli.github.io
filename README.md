# İstihbarat Blogu

1. Gemini Spark `.docx` raporlarını `inbox/` klasörüne koy.
   - Dosya adında `haftalik`/`weekly` geçerse Haftalık, aksi halde Günlük sayılır.
   - Tarih için dosya adına `2026-10-30` biçimi ekle (yoksa dosya tarihi kullanılır).
2. `npm run import` → `src/content/posts/` altına Markdown üretir.
3. `npm run dev` ile önizle, `npm run build` ile derle.
4. GitHub'a push et; Pages ayarında Source = "GitHub Actions" seç. `astro.config.mjs` içindeki `site`/`base` değerlerini güncelle.

