import { defineConfig } from 'astro/config';
import { unified } from '@astrojs/markdown-remark';
import rehypeGlossary from './src/lib/rehype-glossary.mjs';

// GitHub Pages için: site ve base değerlerini kendi kullanıcı/repo adınla güncelle.
// Örn: site: 'https://KULLANICI.github.io', base: '/REPO'
export default defineConfig({
  site: 'https://mvelinamli.github.io',
  base: '/',
  markdown: {
    processor: unified({
      rehypePlugins: [rehypeGlossary],
    }),
  },
});

