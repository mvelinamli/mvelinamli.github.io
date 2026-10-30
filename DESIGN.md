# Tasarım Dili: Liquid Glass

Sitenin ana tasarım dili Apple'ın Liquid Glass (iOS 26 / macOS Tahoe) yaklaşımıdır.
Stitch projesi: `11196023143842239568` · Tasarım sistemi: `assets/12145707871438786882`
Referans ekran: "İstihbarat — Ana Sayfa (Liquid Glass: macOS Tahoe / iOS 26)" (`3e4a890760d440c3a2ca123525d625f3`)

## Yüzeyler
- Kart, çubuk ve düğmeler yarı saydam buzlu cam: `backdrop-filter: blur(24-32px) saturate(160%)`.
- Beyaz %12-28 dolgu, 1px ışıltılı kenar (beyaz %40-60), üst kenarda specular highlight, hafif iç parlama.
- Büyük yuvarlak köşeler: kart 28-32px, düğme ve navigasyon tam hap.
- `backdrop-filter` desteklenmiyorsa opak yarı saydam yüzeye düş (`@supports not`).

## Zemin
- Gradyan mesh: indigo `#5B5BF0`, magenta, turuncu `#F59E0B`, cyan `#06B6D4`; büyük bulanık renk küreleri.

## Renk rolleri
- GÜNLÜK: indigo. HAFTALIK: amber.
- Metin koyu lacivert; cam üzerinde kontrast en az 4.5:1.

## Tipografi
- Inter (SF Pro benzeri). Büyük, kalın, sıkı harf aralıklı başlıklar; gövde 17-18px, satır aralığı 1.7.

## Düzen
- Yüzen hap biçimli cam navigasyon, bento ızgara kartlar, cam alt bilgi kapsülü.
- Açık/koyu tema; koyu modda cam siyah %30-45, kenar beyaz %15-25.

