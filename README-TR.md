# kordoc

**모두 파싱해버리겠다.** Hepsini ayrıştır.

[[https://img.shields.io/npm/v/kordoc.svg]](https://www.npmjs.com/package/kordoc)
[[https://img.shields.io/npm/dm/kordoc.svg]](https://www.npmjs.com/package/kordoc)
[[https://img.shields.io/github/stars/chrisryugj/kordoc?style=flat]](https://github.com/chrisryugj/kordoc/stargazers)
[[https://img.shields.io/npm/l/kordoc.svg]](LICENSE)
[[https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fregistry.modelcontextprotocol.io%2Fv0%2Fservers%3Fsearch%3Dio.github.chrisryugj%2Fkordoc%26version%3Dlatest&query=%24.servers%5B0%5D.server.version&label=MCP%20Registry&color=blue]](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.chrisryugj/kordoc)

> *Kore'nin belge cehennemi eşsizdir. Orada yedi yıl hayatta kalan bir kamu görevlisi tarafından geliştirildi.*

kordoc, yapay zekanın Kore kamu belgelerini okuyup yazmasını sağlar. HWP 3.x/5.x, HWPX, HWPML, PDF, XLS/XLSX, DOCX, PPTX ve görselleri (PNG/JPG/WebP/TIFF/GIF/BMP/AVIF/HEIC/PCX) Markdown ve yapılandırılmış veriye dönüştürür; Markdown'dan HWPX veya HWP resmi belgeleri üretir. Kütüphane, CLI, HTTP API veya MCP sunucusu olarak kullanılabilir.

[한국어](README.md) · [English](README-EN.md) · [Kullanım kılavuzu](docs/usage-en.md) · [Kıyaslamalar](docs/benchmarks-en.md) · [Değişiklik günlüğü](CHANGELOG.md)

[docs/readme-hero.gif]

<sub>HWP, HWPX, PDF ve taranmış görsel olarak verilen tek bir mevzuat eki için gerçek çıktı. Dördü de birleştirilmiş hücreleri (`rowspan`, `colspan`) aynı tablo yapısında okur. Görsellerde OCR otomatik olarak devreye girer.</sub>

- 📊 **Herkese açık PDF kıyaslamasında 0.965 genel puan**: opendataloader-bench, 200 belge; herkese açık liderlik tablosundaki 12 ayrıştırıcının tamamından yüksek (2026-09-29 kaydı; 4.24.50 sürümünde ölçüldü). [Ölçüm ayrıntıları](docs/benchmarks-en.md#pdf--markdown--opendataloader-bench)
- 🇰🇷 **%100 Korece belge tablo yapısı eşleşmesi**: 2.424 özgün HWPX belgesindeki **10.344 görünür tablonun** tamamı. [Doğrulama](#doğrulama)
- 🧩 **Claude eklenti dizininde yayımlandı**: **1.700+ kurulum** (2026-11-14 itibarıyla). Ayrıca resmi MCP Registry'de listelenmektedir.

Bu araç size zaman kazandırıyorsa bir GitHub ⭐ başkalarının da bulmasına yardımcı olur.

Videolar (Korece): [herkese açık kıyaslama koşumu](https://youtu.be/9kRbwiTRQLs) (2026-09-27 kesiti, 1 dk 31 sn) · [toplu form doldurma demosu](https://youtu.be/Q13GmgDcIw0)

**İçindekiler**: [Kurulum](#kurulum) · [Hızlı başlangıç](#hızlı-başlangıç) · [Özellikler](#özellikler) · [Doğrulama](#doğrulama) · [Son güncellemeler](#son-güncellemeler) · [SSS](#sss) · [Dokümantasyon ve güvenlik](#dokümantasyon-ve-güvenlik)

## Kurulum

Node.js **20+** · macOS / Linux / Windows

```bash
npm install kordoc
```

CLI'yi genel (global) olarak kurmadan çalıştırın: `npx kordoc`. PDF metinleri, paketle birlikte gelen bir WebAssembly motoru tarafından okunur. OCR, görsel biçimi dönüştürme ve QR okuma bağımlılıkları varsayılan olarak kurulur; bunları `--omit=optional` ile dışarıda bırakmak ilgili özellikleri kısıtlar.

### Bir yapay zeka ajanı bağlama

| Nerede | Nasıl |
| --- | --- |
| Claude Desktop, Claude Code, Cursor, Codex ve diğerleri | `npx -y kordoc setup` kurulu istemcileri bulur ve MCP sunucusunu kaydeder |
| VS Code, Cursor | Aşağıdaki düğmeleri kullanın |
| Claude Code eklentisi | `/plugin marketplace add chrisryugj/kordoc`, ardından `/plugin install kordoc@kordoc` |
| Claude uygulamaları | Eklenti dizininde kordoc'u bulun ve kurun |
| Diğer MCP istemcileri | Resmi MCP Registry [`io.github.chrisryugj/kordoc`](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.chrisryugj/kordoc) veya [elle kurulum](docs/usage-en.md) |

[[https://img.shields.io/badge/VS_Code-Install_kordoc-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white]](https://insiders.vscode.dev/redirect/mcp/install?name=kordoc&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22kordoc%22%2C%22mcp%22%5D%7D) [[https://img.shields.io/badge/Cursor-Install_kordoc-000000?style=flat-square&logo=cursor&logoColor=white]](https://cursor.com/en/install-mcp?name=kordoc&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImtvcmRvYyIsIm1jcCJdfQ%3D%3D)

Ayrıştırma, karşılaştırma, üretim, inceleme, görselleştirme ve daha fazlası için **22 aracı** kullanmaya başlamak üzere istemciyi yeniden başlatın. Kayıt başarısız olursa [elle MCP kurulumu ve kurulum sorun giderme](docs/usage-en.md) bölümüne bakın.

## Hızlı başlangıç

### CLI

```bash
npx kordoc document.hwpx -o document.md
npx kordoc *.pdf --jobs 4 -d ./output
npx kordoc document.pdf --format json --pages 1-3
npx kordoc scan.pdf --ocr -o scan.md
npx kordoc generate report.md --preset report -o report.hwpx
npx kordoc to-hwpx document.hwp -o document.hwpx
npx kordoc to-hwpx ./old-docs   # tüm klasör (alt klasörler dahil): her dosyanın yanına .hwpx yazar, mevcut olanları atlar
npx kordoc document.pdf -o document.hwpx   # PDF, DOCX ve diğerleri okunan içerikten (görseller dahil) HWPX olur
npx kordoc pack build report1.hwpx report2.hwpx report3.hwpx --name Gwangyang -o gwangyang.kpack   # kurum paketi (docs/agency-pack-en.md)
npx kordoc generate new-report.md --pack gwangyang.kpack -o new-report.hwpx
npx kordoc fill --template gian -j values.json -o draft.hwpx
npx kordoc lint report.hwpx --gate --preset report
```

`--jobs` dosyaları paralel olarak dönüştürür ve bellek kullanımını artırır. [Toplu dönüştürme ayrıntıları](docs/parallel-batch.md)

### JavaScript / TypeScript

```typescript
import { parse, markdownToHwpx } from "kordoc"
import { writeFile } from "node:fs/promises"

const result = await parse("document.hwpx")
if (result.success) {
  console.log(result.markdown)
  // result.blocks: yapılandırılmış veri; result.metadata: belge üst verileri
}

const hwpx = await markdownToHwpx("# Plan\n\nBody text", {
  gongmun: { preset: "report" },
})
await writeFile("report.hwpx", Buffer.from(hwpx))
```

[Ayrıştırma seçenekleri, API'ler, formlar ve görselleştirme örnekleri](docs/usage-en.md#-quick-start) · Python veya Java'dan: [Python SDK](sdk/python/README.md), [Java SDK](sdk/java/README.md)

## Özellikler

- **Okuma**: Markdown, IR, sayfa metni, RAG parçaları, yerel OCR (el yazısı dahil), görsellerdeki QR kod değerleri (`--qr-codes`), tüm görseller için tek görsel biçimi (`--image-format png|webp`), tablo olarak grafik verileri ve liste olarak SmartArt (`--charts`, HWP, HWPX, DOCX, PPTX, XLSX)
- **Karşılaştırma ve düzenleme**: Blok/hücre farkları, biçimi koruyan HWPX/HWP yamaları, örnek bir belgenin biçiminde yeni içerik
- **Oluşturma**: Markdown → HWPX veya HWP (HWP için `npm install @rhwp/core`, ardından `-o doc.hwp`), resmi belge ön ayarları, birim şablonları (`--template`) ve rapor PDF görünümü (`--layout`), içindekiler sayfa numaraları, tablolar, denklemler ve grafikler
- **Dönüştürme**: Biçimlendirmeyi koruyarak HWP 5.x → HWPX (yazı tipleri, paragraf biçimleri, tablolar, resimler, şekiller, denklemler, üst bilgiler, dipnotlar, grafikler; dağıtım korumalı ve değişiklik izlemeli belgeler dahil). PDF, DOCX ve diğerleri `-o document.hwpx` ile okunan içerikten HWPX'e dönüştürülür
- **[Kurum paketleri](docs/agency-pack-en.md)**: Kendi kurumunuza ait birkaç belgeden kurumsal stil paketi (`.kpack`) oluşturun ve yeni belgeleri o stilde yazın
- **Form doldurma**: Alanlar, tıkla-yaz denetimleri, iki taslak şablonu ve mühür yerleştirme
- **İnceleme**: Yazım ve resmi dil kuralları, yapı ve yapay zeka yazım denetim kapısı, bütçe hesaplama kontrolleri, açık belgeler için blok düzeyinde lint (`lint-blocks`)
- **Görüntüleme ve koruma**: HWPX/HWP önizlemeleri ve bölge kırpmaları, kişisel veri (PII) maskeleme (adlar ve adresler için isteğe bağlı öğrenilmiş model, `--model`)

Biçimi koruyan yamalar için Markdown'ı `--keep-layout-tables` ile çıkarın. Desteklenmeyen düzenlemeler gerekçesiyle birlikte atlanır. [Biçimi koruyan düzenleme](docs/usage-en.md#format-preserving-editing) · [Tam CLI başvurusu](docs/usage-en.md#-cli)

## Doğrulama

Sonuçlar sabit veri kümeleri ve referans ölçütler kullanılarak elde edilmiştir. Ölçüm sürümleri: varsayılan 4.22.14 (2026-10-19) · görsel yerleşim ve mevzuat ekleri 4.24.24 (2026-10-30) · HWP → HWPX dönüştürme 4.24.29 (2026-10-31) · OCR 4.24.32 (2026-11-01) · PDF tabloları 4.24.35 (2026-11-01) · PDF metni, opendataloader-bench varsayılanları ve OCR 4.24.50 (2026-11-07) · KoOCR-Bench 4.24.68.

| Hedef | Veri kümesi | Sonuç |
| --- | --- | --- |
| HWPX | 2.424 belge · 10.344 tablo | Tablo yapısı eşleşmesi **10.344/10.344 · %100** |
| HWP 5.x ↔ HWPX | 1.130 çift · 4.314 tablo | Eşleştirilmiş belge tablo yapısı eşleşmesi **%100** |
| HWP 5.x → HWPX dönüştürme | Hangul ile kaydedilmiş 264 çift (232'si öznitelik bazında karşılaştırıldı) | Öznitelik eşleşmesi **%99,21** · birebir **69/232** · metin **264/264** · Hangul'da yan yana 80 belge kontrol edildi |
| PDF metin | 744 çift | Karakter yakalama **%99,887** · kesinlik **%99,685** · okuma sırası **%99,398** · kelime sınırı F1 **%99,131** |
| PDF tabloları | 708 çift · 2.331 tablo | Algılama **%99,83** · yapı eşleşmesi **%98,24** · hücre F1 **0.9919** |
| HWPX satır akışı (reflow) | 25.187 çok satırlı paragraf (12 klasör) | Tüm satır başlangıçları eşleşiyor **24.941/25.187 · %99,02** |
| İç içe PDF tabloları (metin katmanı) | 29 belge · 101 tablo | Yapı ve hücre içeriği **101/101 · %100** |
| Mevzuat ekleri | 272 belge · 346 tablo | HWP **346/346**, PDF **343/346 · %99,13** |
| Tüm PDF'ler | 1.911 belgeden puanlanan 1.729 belge | Metin kapsamı **%99,80** |
| OCR | 53 belge · 102 sayfa · 65 tablo | CER **0.0237** · karakter yakalama **%99,33** · tablo yapısı **33/65** |
| KoOCR-Bench v2.0c (harici) | herkese açık 877 sayfa (tablolar, metin, el yazısı, sıra) | varsayılan toplam **0.906** · tablolar **0.916** · el yazısı **0.921** · sıra **0.914** · başlık yakalama 0.930 |
| opendataloader-bench | 200 PDF belgesi | Varsayılanlarla genel **0.965** · `ocr: true` ile **0.967** · OCR kapalıyken 0.939 (4.22.14) |
| HWPX görsel yerleşim | 1.565 Hancom PDF çifti (sayfa sayısı eşleşen 1.508) · 111.480 metin bloğu · 4.300 görsel | Metin konumu (±1.5pt) **106.904 · %95,9** · görsel konumu (±2pt) **4.213 · %98,0** |

Tablo yapısı, hücre içeriği ve görsel sadakat ayrı ölçütlerdir. İç içe tablolardaki %100 sonucu yalnızca bu 101 tablo için geçerlidir; tüm PDF ayrıştırma veya sayfa düzeni için değildir. Kapsam, hariç tutulanlar, seçenek bazlı puanlar ve yeniden üretilebilirlik için [kıyaslama ayrıntılarına](docs/benchmarks-en.md) bakın.

## Son güncellemeler

En son sürüm: **[4.25.35](https://github.com/chrisryugj/kordoc/releases/tag/v4.25.35)** · 2026-12-01

| Sürüm | Neler değişti | Ölçülen değişim |
| --- | --- | --- |
| 4.25.35 | HWP 5.x yaması sekme içeren yeni paragraf veya satırlarda, başka bölümden kopyalanan şablonlarda ve satır ile hücre satırı birlikte eklendiğinde artık bozuk dosya yazmaz. Grafik değer önbellekleri seri başına 10.000 noktayla sınırlıdır (400 baytlık bir grafik Node'u sonlandırabiliyordu); farklı x değerli dağılım serileri hizalanır. Tablo hücresi içindeki kutulardaki PDF/OCR metni hücrede kalır (#257). DOCX dipnot/sonnot ve yorum konumları, XLSX yedek şekilleri, redact model aralıkları, `serve` dosya tanıtıcısı sınırında 503 döner (#260) | 6 HWP yaması hata durumu düzeltildi (5 regresyon testi) · grafik belleği birkaç GB → **10.000 nokta sınırı** · OCR robust 2 belge yükseldi · score 5.465 · formats 146 · roundtrip 75 · annex 544 belgede düşüş 0 · PDF glif normalleştirme FCC 512 sayfa −%5,9 (#259) |
| 4.25.34 | Görsel OCR, −90° ile 90° arasında aşırı eğik veya döndürülmüş fotoğrafları (fiş vb.) düzeltir, arka planlı fotoğrafları metin alanına kırpar ve ters fotoğrafları okur. `KORDOC_ORT_PROVIDERS=auto` OCR, formül ve PII modellerini GPU üzerinde çalıştırır (#256) | Fiş fotoğrafı alan isabeti %49,1 → **%100** (ilk 15 koşulun ortalaması, CER .5022 → .0660) · 20 koşulun tamamı 60/60 · 30°·45°·180° %0 → **%100** · OCR dayanıklılık 11 koşulu ve KoOCR 869 görsel değişmedi · CUDA sayfa başına 12,4 sn → 4,3 sn |
| 4.25.33 | HWPX ve HWP 5.x hücre bölgesi (`cellzone`) kenarlıklarını okur; böylece Hangul'un çizdiği dış çerçeve içindeki satırlar tabloda kalır (görünür tablo referansı aynı kuralı kullanır). İki hücrenin çakışıp aynı metni bölmesine neden olan PDF çizgili ızgara birleştirmelerini ve madde işareti ya da yazı tipi değişimlerindeki hücre satır birleştirmelerini düzeltir. HWP yaması artık sondaki boş sütunu kırpılmış bir tablodan sonraki tabloların hücrelerini de düzenler. `kordoc serve` HTTP sunucusu (#254), `imagePlacement: "flow"` ile tablo hücrelerine yerleştirilen görseller, `pageImages` için doğru renk sırası (#251) ve `watch` yeniden kaydetmeleri (#252) eklendi | HWPX görünür tablolar 10.344 → **10.344** (%100 eşleşme) · PDF tabloları 2 belgede birebir +1 · PDF kapsamı .99803 → **.99806** (9 belge yükseldi) · HWP yama hücre düzenlemeleri 872 → **912** (1.058 düzenleme), tablo eşleme hataları 12 → **0** · ODL 055 .98339 → .98383 · kabul edilen 2 düşüş: 156775701 not kutusu (PDF sayfa çerçevesi), kats UML bölge yakalama −0.00002 |
| 4.25.32 | HWP 5.x yaması tablo satırları (birleştirilmiş tablolar dahil), yeni başlıklar ve vurgulu yeni paragraflar ekler. PDF çerçeveleri ve tablo hücreleri, hücre genişliğine göre sarılmış satırları tek paragrafta birleştirir ve ek kesirlerindeki kalın çizgi ━ geri getirilir. Büyük HWP 3.x tablolarındaki birleştirilmiş hücreler, yedi özel HWP 3.x sembolü ve HWPX'teki kaymış satır adresleri düzeltildi | HWP tablo satırları: 138 eklendi, 138 kaldırıldı (150 belge, tümü rhwp'de açılıyor) · birleştirilmiş tablo satırı 99 eklendi · PDF cümle ortası bölünmeleri 612 → **104** (kaynağa karşı 1.102 belge) · hücrelerdeki fazladan satır sonları 4.866 → **1.627** · ek metin yakalama 0.914 → **1** (hayvancılık gübre yasası ek 1) · puan, biçimler, gidiş-dönüş, ek, üretim, PDF metin, tablolar, ODL: 0 düşüş |
| 4.25.31 | HWP 5.x yaması ayrıca gövde paragrafları ve zorunlu satır sonlu hücrelerdeki satırları ekleyip kaldırır. Büyük belgelerde yama hizalaması artık kesindir (Myers). DOCX yorumlarını ve son notlarını, XLSX ve XLS hücre notlarını, XLSX ve PPTX bağlantılarını ve XLS/XLSX metin kutularını okur. `parse()` çıktısını geri beslemek artık görsel hücrelerini atlamıyor | HWP gövde paragrafları: 158 eklendi, 145 kaldırıldı (200 belge) · hücre satır düzenlemeleri 92 → **98** · notlar 0 → **89** (XLSX 20, XLS 69, dönüştürülen referansa karşı XLS 69/69) · bağlantılar 0 → **185** · düzenlenmemiş raporda atlama 68 → **0** · puan, biçimler, gidiş-dönüş, ek, üretim: 0 düşüş |

Önceki sürümler ve ayrıntılar için [değişiklik günlüğüne](CHANGELOG.md) bakın.

## SSS

**Bir HWP veya HWPX dosyasını Markdown'a nasıl dönüştürürüm?**
`npx kordoc document.hwp -o document.md` komutunu çalıştırın. Dosyayı Hancom Office olmadan doğrudan okur. Birden fazla dosyayı tek seferde dönüştürmek için `npx kordoc *.hwpx -d ./output` kullanın.

**Claude, Cursor veya başka bir yapay zeka ajanının Korece belgeleri okumasını nasıl sağlarım?**
MCP sunucusunu kaydetmek için `npx -y kordoc setup` çalıştırın. Ardından ajan bir dosya yolundan HWP, PDF ve Excel dosyalarını okuyabilir, karşılaştırabilir ve doldurabilir.

**İnternete kapalı (air-gapped) bir ağda çalışır mı?**
Evet. `KORDOC_OFFLINE=1` tüm dış ağ trafiğini engeller ve OCR, API anahtarı olmadan yerel CPU üzerinde çalışır. [Çevrimdışı dağıtım](docs/offline-deployment.md)

**RAG indeksleme için kullanabilir miyim?**
`--format chunks`, başlık yollarıyla (breadcrumbs) yapı parçaları ve bağımsız tablo parçaları üretir. HTML içermeyen tablolar için `--table-format gfm` (API: `tableFormat: "gfm"`) kullanın. Python veya Java'dan [Python SDK](sdk/python/README.md) ya da [Java SDK](sdk/java/README.md) kullanabilirsiniz.

**OCR satır kutularını alabilir veya başka bir model kullanabilir miyim?**
`--ocr --ocr-lines --format json` satır kutularını ve güven puanlarını dışa aktarır (ayrıca `--ocr-line-candidates 3` ile satır başına olasılıklı sıralı okumalar ve `--ocr-chars 3` ile karakter başına güven puanı, kutu ve alternatifler); `--ocr-det` ve `--ocr-det-long-side` algılayıcıyı ve çözünürlüğü, `--ocr-rec handwriting|auto` ise el yazısı tanıyıcıyı seçer. `--page-images png` ayrıca OCR yolunun okuduğu sayfayı görsel olarak döndürür. [OCR satırları ve modelleri](docs/usage-en.md#ocr-lines-and-models)

## Dokümantasyon ve güvenlik

- Tek dosya ayrıştırma ve kuyruklu işler için Node.js 24.15 veya üzeri sürümlerde `kordoc serve` çalıştırın. [HTTP API hızlı başlangıç](docs/usage-en.md#http-api)
- [Kullanım kılavuzu](docs/usage-en.md): tam CLI, MCP araçları, API'ler ve biçim desteği
- [Java SDK](sdk/java/README.md) · [Python SDK](sdk/python/README.md): kalıcı bir motor çalışanı üzerinden Java ve Python sistemlerinden ayrıştırma ([çalışan protokolü](docs/parse-worker-protocol.md), Korece)
- [Resmi belge üretimi](docs/gongmunseo-engine-spec.md) · [Mimari](docs/architecture.md)
- [Çevrimdışı dağıtım](docs/offline-deployment.md): `KORDOC_OFFLINE=1`; `KORDOC_ROOT` ile MCP dosya kapsamı
- [gVisor korumalı alanı](docs/sandbox.md): ana makineyi korumak için ayrıştırıcıyı gVisor içinde çalıştırın (Linux; `KORDOC_SANDBOX=gvisor` veya `docker --runtime=runsc`, Korece)
- [Güvenlik politikası](SECURITY.md) · [MIT lisansı](LICENSE) · [Üçüncü taraf bildirimleri](NOTICE)

## Star History

<a href="https://star-history.dera.page/#chrisryugj/kordoc&type=timeline&legend=bottom-right">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://star-history.dera.page/svg?repos=chrisryugj/kordoc&type=timeline&theme=dark&legend=top-left" />
    <source media="(prefers-color-scheme: light)" srcset="https://star-history.dera.page/svg?repos=chrisryugj/kordoc&type=timeline&legend=top-left" />
    <img alt="Star History Chart" src="https://star-history.dera.page/svg?repos=chrisryugj/kordoc&type=timeline&legend=top-left" />
  </picture>
</a>

## Yazar Hakkında

Kore'de yerel bir kamu görevlisi. Seul'deki Gwangjin-gu İlçe Ofisi'nde yedi yıl boyunca HWP dosyalarıyla boğuştuktan sonra bunu geliştirdi. Beş kamu sektörü projesinde binlerce gerçek resmi belge üzerinde doğrulandı.

Lisans: [MIT](LICENSE)
