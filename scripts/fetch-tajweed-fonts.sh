#!/bin/bash
# Download Quran.com QCF v4 COLRv1 (tajweed-colored) page fonts 1..604 (woff2 for web, ttf for Flutter)
cd /opt/tarteel-api/fonts && mkdir -p v4/ttf v4/woff2
CDN=https://verses.quran.com/fonts/quran/hafs/v4/colrv1
seq 1 604 | xargs -P 8 -I{} sh -c '
  [ -s v4/woff2/p{}.woff2 ] || curl -sfL --retry 3 -o v4/woff2/p{}.woff2 '$CDN'/woff2/p{}.woff2
  [ -s v4/ttf/p{}.ttf ] || curl -sfL --retry 3 -o v4/ttf/p{}.ttf '$CDN'/ttf/p{}.ttf'
echo woff2=$(ls v4/woff2 | wc -l) ttf=$(ls v4/ttf | wc -l); du -sh v4
