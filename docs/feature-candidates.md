# Aday özellikler

Ana planın ve 17 ek özelliğin ardından değerlendirilebilecek fikirler. Kabaca değer/emek sırasına göre dizildi; her biri bağımsız olarak ele alınabilir.

| # | Özellik | Ne kazandırır | Kapsam / notlar | Emek |
|---|---------|---------------|-----------------|------|
| 1 | ✅ **OpenAPI / Swagger içe aktarma** | Mevcut API tanımlarından tek adımda koleksiyon | OpenAPI 3.x ve Swagger 2.0 (JSON/YAML); path → klasör, örnek gövdeler, `servers` → ortam değişkeni, security şemaları → auth. Postman içe aktarma katmanının yanına `openapiCompat.ts` | Orta |
| 2 | ✅ **Geçmişte arama ve filtre** | Büyük geçmişte bir isteği hızla bulmak | URL/metot/durum kodu/tarih filtresi; desktop'ta SQLite FTS5, web'de IndexedDB üzerinde basit indeks | Düşük |
| 3 | ✅ **Runner raporu dışa aktarma** | CI'da ve paylaşımda okunabilir sonuç | Runner çıktısını JUnit XML ve tek dosya HTML raporu olarak kaydetme (`files` platform adaptörü üzerinden) | Düşük |
| 4 | ✅ **Komut satırı runner'ı (CLI)** | Koleksiyonları CI'da arayüzsüz koşturmak | Runner + script sandbox'ını Node'da çalıştıran `pigeon run <koleksiyon> -e <ortam>`; #3'teki raporları üretir | Orta |
| 5 | **gRPC desteği** | REST dışı servisleri aynı araçta test etmek | `.proto` yükleme veya server reflection, unary + streaming çağrılar. Desktop'ta Rust (tonic) doğal; web'de proxy üzerinden gRPC-Web gerekir | Yüksek |
| 6 | ✅ **Mock sunucu** | Henüz yazılmamış API'ye karşı çalışabilmek | Kayıtlı örnek yanıtlardan yerel mock; desktop'ta Rust tarafında hafif HTTP sunucusu, web'de proxy sunucusunda | Orta |
| 7 | **Ekip paylaşımı / senkronizasyon** | Koleksiyon ve ortamları ekipçe kullanmak | En hafif yol: çalışma alanını Git deposuna dosya olarak yazma (diff'lenebilir JSON). Sunuculu senkronizasyon ayrı bir backend ve kimlik gerektirir | Yüksek |
| 8 | ✅ **Gizli değerler için işletim sistemi anahtarlığı** | Token/şifrelerin düz metin saklanmaması | Desktop'ta macOS Keychain / Windows Credential Manager (`keyring` crate); ortam değişkenlerinde "secret" türü | Orta |
| 9 | ~~İstek/yanıt karşılaştırma (diff)~~ | — | **Zaten var:** History sağ tık menüsünde "Compare with Previous Response" / "Select for Compare" (`DiffModal`). Listeden çıkarıldı | — |
| 10 | ✅ **Sertifika ayarları (mTLS, özel CA)** | Kurumsal ve iç ağ API'leri | İstemci sertifikası + özel CA; desktop'ta reqwest ile doğal, web'de proxy tarafında | Orta |

## Önerilen sıra

1. **#2 Geçmişte arama** ve **#3 Runner raporu**: küçük, hemen fayda sağlar.
2. **#1 OpenAPI içe aktarma**: yeni kullanıcı için en büyük kazanç.
3. **#4 CLI runner**: #3'ün üzerine kurulur, CI hikâyesini tamamlar.
4. Daha büyük işler (#5 gRPC, #7 paylaşım) ayrı planlama gerektirir: [plans-grpc-and-sharing.md](plans-grpc-and-sharing.md).

## İkinci tur (13 Aralık 2026)

| # | Özellik | Durum |
|---|---------|-------|
| 11 | Dinamik değişkenler (`{{$guid}}`, `{{$timestamp}}`, `{{$randomInt}}` …) | ✅ `a3a4a39` |
| 12 | Veriyle çoklu koşu (CSV/JSON, yineleme; Runner ve CLI) | ✅ `4593d70` |
| 13 | Çerez kavanozu (yönlendirmelerde dahil; uygulama ve CLI) | ✅ `6ced5fe` |
| 14 | İstek öncesi script (QuickJS/WebAssembly içinde yalıtılmış) | ✅ `28d3a2c` |
| 15 | Ek auth türleri: Digest, AWS Signature v4 | ✅ `bd9ea5f` |
| 16 | Hafif yük testi (uygulama ve `pigeon load`) | ✅ `26fe3c6` |
