# Pigeon (Tauri v2 + Web)

Dört fazın tamamı uygulandı: **Faz 1** (MVP), **Faz 2** (çalışma alanı, sekmeler, kalıcılık), **Faz 3** (ortamlar, Auth, cURL, istek ayarları), **Faz 4** (Postman, testler, komut paleti, üretim derlemeleri).

## Komutlar

| Komut | Açıklama |
| --- | --- |
| `npm run dev:web` | Vite (5173) + proxy sunucusu (3001). Vite `/api` isteklerini proxy'ye yönlendirir. |
| `npm run dev:desktop` | Tauri v2 masaüstü penceresi (hot-reload). |
| `npm run build:web` | `dist/` + `server/dist/`. Üretimde `node server/dist/index.js` hem API'yi hem `dist/`'i sunar. |
| `npm run build:desktop` | Platforma özel kurulum paketi (`src-tauri/target/release/bundle/`). |
| `npm run start:web` | `build:web` çıktısını tek süreçte sunar (API + frontend). |
| `npm test` | Vitest (saf fonksiyonlar). |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Rust testleri. |

## Proxy ortam değişkenleri

- `PORT` / `PROXY_PORT` (varsayılan 3001), `HOST` (varsayılan `127.0.0.1`)
- `CORS_ORIGIN`: Vite proxy'si kullanılmadan farklı origin'den erişilecekse.
- `STATIC_DIR`: sunulacak frontend klasörü (varsayılan `../dist`).

> Proxy her URL'ye istek atabildiği için varsayılan olarak yalnızca loopback'te dinler. İnternete açarken kimlik doğrulama / ağ kısıtlaması ekleyin.

## Mimari notlar

- Bileşenler ve store yalnızca `src/lib/platform` üzerinden konuşur; `isTauri()` adaptörü seçer.
- Hata sözleşmesi her iki platformda aynıdır: `{ kind, code, message }` (`kind`: cancelled / timeout / network / invalid_request / internal).
- 4xx/5xx yanıtları hata değil, normal `HttpResponsePayload` olarak döner. Metin dışı yanıtlar `isBase64: true` ile gelir.
- Tasarım: "API İstemci tasarım sistemi" handoff'u uygulandı. Token'lar `src/index.css` içindeki `@theme` bloğunda, CodeMirror teması `src/components/common/codeTheme.ts` içinde. Fontlar (Inter, JetBrains Mono) `@fontsource` ile pakete gömülüdür (çevrimdışı çalışır). Arayüz dili tasarımla uyumlu olarak İngilizcedir.
- Yanıt panelindeki hata durumları ortak `code` alanına göre çizilir: `ECONNREFUSED`, `ENOTFOUND`, `TIMEOUT`, `SELF_SIGNED_CERT`, `CERT_INVALID`, `PROXY_UNREACHABLE`, `NETWORK_ERROR`.

## Kalıcılık (Faz 2)

| | Masaüstü | Web |
| --- | --- | --- |
| Motor | SQLite (`rusqlite`, bundled) | IndexedDB (`dexie`) |
| Konum | `<app_data_dir>/appdata.db` (macOS: `~/Library/Application Support/dev.apiclient.desktop/`) | Tarayıcıda `api-client` veritabanı |
| Şema | `src-tauri/src/db/mod.rs` — `PRAGMA user_version` ile sürümlü migration | `src/lib/platform/web/storage.ts` — aynı tablolar |

Tablolar: `collections` (`parentId` boşsa koleksiyon, doluysa klasör), `saved_requests` (istek tanımı JSON), `history` (son 200), `kv` (açık sekmeler / oturum).
İki adaptör aynı davranır: koleksiyon silinince alt klasör ve istekleri de silinir; var olmayan üst öğeye kayıt reddedilir.

**Geçmişte arama:** History görünümündeki filtre kutusu serbest metni (URL, metot, hata) ve şu terimleri birlikte (VE) uygular: `method:get,post`, `status:2xx` / `404` / `4xx,5xx` / `>=400` / `err`, `host:api.example`, `time:>500` / `time:>1s`, `since:30m` / `2h` / `7d` / `today`, `body:"not found"` (saklanan yanıt gövdesinde). Durum çipleri (2xx…ERR) `status:` terimini ekleyip çıkarır. Ayrıştırıcı: `src/lib/historyFilter.ts`.

## Kısayollar

| Kısayol | İşlev |
| --- | --- |
| ⌘/Ctrl + Enter | Gönder / iptal |
| ⌘/Ctrl + S | Kaydet (kayıtlı değilse "Save Request" diyaloğu) |
| ⌘/Ctrl + B | Sidebar'ı gizle / göster |
| ⌘/Ctrl + T, ⌘/Ctrl + W | Yeni sekme, sekmeyi kapat (masaüstü) |
| Alt + T, Alt + W | Web'de aynı işlev (tarayıcılar ⌘/Ctrl+T/W'yi kendine ayırır) |
| Ctrl + Tab / Ctrl + Shift + Tab | Sekmeler arası geçiş |
| F2 (ağaçta) | Yeniden adlandır |

macOS menüsünden "Close Window" (⌘W) kaldırıldı; ⌘W pencereyi değil aktif sekmeyi kapatır.

## Ortamlar, Auth ve cURL (Faz 3)

- **Ortamlar:** Üst çubuktaki seçici (`No Environment` + ortamlar) ve *Manage Environments* modalı. Global ortam her zaman uygulanır; öncelik **Aktif ortam → Global**. Gizli (secret) değerler arayüzde maskelenir. Değişiklikler taslakta tutulur, *Save Changes* (⌘/Ctrl+S) ile uygulanır.
- **`{{değişken}}`:** URL, Params, Headers, Auth ve Body'de gönderimden hemen önce çözülür (`src/lib/variableResolver.ts`, `src/lib/requestBuilder.ts`). Tanımlı değişkenler mavi, tanımsızlar kırmızı vurgulanır; üzerine gelince değer ve kaynak ortam görünür.
- **Dinamik değişkenler:** `{{$guid}}`, `{{$randomUUID}}`, `{{$timestamp}}`, `{{$isoTimestamp}}`, `{{$randomInt}}`, `{{$randomEmail}}`, `{{$randomFullName}}`, `{{$randomDateFuture}}` gibi Postman uyumlu yerleşik değişkenler her gönderimde (ve her geçişte) yeni değer üretir; tam liste `src/lib/dynamicVariables.ts`. Aynı adda bir ortam değişkeni tanımlıysa o kullanılır. CLI'da da çalışır.
- **Auth:** No Auth, Bearer Token, Basic Auth, Digest Auth, API Key (header ya da query), OAuth 2.0, AWS Signature (v4).
- **Digest Auth:** İstek önce kimlik bilgisiz gönderilir; sunucu `401` ve Digest challenge dönerse yanıt hesaplanıp istek bir kez daha gönderilir (RFC 7616: MD5, SHA-256 ve `-sess` türleri, `qop=auth`). Süre iki isteğin toplamıdır. Kod: `src/lib/digestAuth.ts`.
- **AWS Signature v4:** Access/secret key, bölge, servis ve isteğe bağlı oturum token'ı; istek gönderilirken son URL, header'lar ve gövde ile imzalanır (`Authorization`, `X-Amz-Date`, S3 için `X-Amz-Content-Sha256`; dosya içeren multipart gövdelerde `UNSIGNED-PAYLOAD`). AWS'nin resmi test vektörleriyle doğrulandı. Kod: `src/lib/awsSigV4.ts`, `src/lib/hash.ts`. Postman içe/dışa aktarmada `digest` ve `awsv4` türleri taşınır.
- **OAuth 2.0:** *Client Credentials* ve *Authorization Code* (PKCE S256 isteğe bağlı). *Get New Access Token* web'de açılır pencerede oturum açtırır (geri dönüş adresi: `<origin>/oauth-callback.html`), masaüstünde sistem tarayıcısını açar ve tek seferlik bir loopback dinleyicisiyle (`http://127.0.0.1:<port>/callback`, RFC 8252) kodu alır. Token isteği diğer istekler gibi proxy / Rust hattından geçer (CORS yok). Token'lar yalnızca bu cihazda saklanır (dışa aktarılmaz), aynı istemci + kapsamı kullanan isteklerce paylaşılır; süresi dolanlar refresh token ile, client credentials'ta ise gönderimde yeniden alınır.
- **cURL:** Sidebar → *Import cURL* (canlı ayrıştırma önizlemesi) veya URL alanına `curl …` yapıştırma. Sekme / istek sağ tık menüsünde *Copy as cURL* (değişkenler ve auth uygulanmış hâli).
- **Tema:** Settings → *Theme*: Dark (varsayılan, tasarımdaki), Light ya da System (işletim sistemi görünümünü anlık izler). Açık tema aynı token adlarını `:root[data-theme='light']` altında yeniden tanımlar (`src/index.css`); bileşenler ve CodeMirror teması CSS değişkenlerini kullandığı için ayrıca stil gerekmez.
- **Çerezler:** Yanıtlardaki `Set-Cookie` değerleri alan adı ve yola göre saklanır ve aynı siteye giden sonraki isteklere `Cookie` başlığıyla eklenir (RFC 6265: Domain/Path/Expires/Max-Age/Secure). Çerez kavanozu açıkken yönlendirmeler uygulama katmanında izlenir; böylece giriş yönlendirmesinin koyduğu oturum çerezi kaybolmaz, kaynak dışına çıkan yönlendirmede `Authorization` başlığı düşürülür. Elle yazılan `Cookie` başlığı aynı adlı çerezde önceliklidir. Settings → *Cookies*: aç/kapat, alan adına göre liste (değerler maskeli), tek tek ya da toplu silme. Kod: `src/lib/cookieJar.ts`, `src/lib/cookieSend.ts`. CLI her koşu için bellekte bir kavanoz tutar (`--no-cookies` ile kapatılır).
- **İstek ayarları:** Sidebar → Settings: timeout, yönlendirme takibi, SSL doğrulama, web proxy URL'si. Hata panellerinde *Increase Timeout* ve *Disable SSL Verification for This Request* eylemleri.

## Postman, testler ve komut paleti (Faz 4)

- **Postman v2.0 / v2.1:** Sidebar → *Import* → *Postman v2.1 JSON* (dosya seç ya da sürükle-bırak). Klasörler, header'lar, raw / urlencoded / graphql gövdeler ve auth (koleksiyon ve klasörden devralma dahil) aktarılır; koleksiyon değişkenleri aynı adlı yeni bir ortam olur. Desteklenmeyenler (dosya gövdesi, OAuth 2 password / implicit vb.) atlanır ve uyarı olarak gösterilir. Dışa aktarma: koleksiyon sağ tık → *Export as Postman v2.1…*.
- **Runner raporları:** Collection Runner bittikten sonra *Export Report* → *JUnit XML (for CI)* (her istek bir `<testcase>`; başarısız test `<failure>`, bağlantı hatası `<error>`, atlanan `<skipped/>`) ya da *HTML Report* (betiksiz, tek dosya, sistemin açık/koyu temasına uyar). Üreticiler: `src/lib/runReport.ts`; masaüstünde yalnızca `.json`, `.xml` ve `.html` uzantılı dosyalar yazılabilir.
- **OpenAPI / Swagger:** Sidebar → *Import* → *OpenAPI / Swagger* (`.json`, `.yaml`, `.yml`; OpenAPI 3.0, 3.1 ve Swagger 2.0). Her ilk etiket (tag) bir klasör olur; URL'ler `{{baseUrl}}` ile başlar ve yol parametreleri `{{petId}}` gibi değişkenlere dönüşür. Sorgu/header parametreleri (zorunlu olmayanlar kapalı), JSON gövdeler (`example` yoksa şemadan üretilir, `$ref`/`allOf` izlenir), form/multipart gövdeler ve güvenlik şemaları (bearer, basic, API key, OAuth 2 authorization code / client credentials) aktarılır. `baseUrl`, yol parametreleri ve kimlik bilgisi yer tutucuları aynı adlı yeni bir ortama yazılır. Postman sekmesine bırakılan OpenAPI JSON dosyası otomatik olarak bu sekmeye yönlendirilir. Dönüştürücü: `src/lib/openapiCompat.ts`.
- **Testler:** İsteğin *Tests* sekmesinde kodsuz kurallar (Status Code, Response Time, JSON Path `$.a.b[0]`, Header × equals / less than / exists / contains). Yanıt gelince otomatik çalışır; sonuçlar *Test Results* sekmesinde ve durum şeridindeki `Tests n/m Passed` rozetinde. Beklenen değer ve yol `{{değişken}}` içerebilir.
- **İstek öncesi script:** İsteğin *Pre-request* sekmesindeki JavaScript her gönderimden hemen önce çalışır (tek istek, Runner ve CLI). Postman'in `pm` API'sinin bir alt kümesi desteklenir: `pm.variables` (yalnızca bu istek), `pm.environment` / `pm.globals` (kalıcı yazar), `pm.request` (URL, metot, header'lar, ham gövde), `pm.info`, `console.*`, `CryptoJS` (SHA256/SHA1/MD5, Hmac*, Hex/Base64/Utf8), `btoa`/`atob`. Çıktı yanıt panelindeki *Console* sekmesinde görünür; script hata verirse istek gönderilmez. Postman içe/dışa aktarmada istek düzeyindeki `prerequest` scriptleri taşınır; klasör/koleksiyon scriptleri ve `test` scriptleri çalıştırılmaz (uyarı verilir).
  - **Güvenlik:** Scriptler QuickJS'in WebAssembly derlemesinde, uygulamadan ayrı bir JS motorunda çalışır: ağ (`fetch`, `pm.sendRequest`), dosya, DOM ve masaüstü komutlarına (Tauri IPC, anahtarlık) erişim yoktur; 1 sn süre ve 32 MB bellek sınırı vardır. Böylece içe aktarılan bir koleksiyondaki script yerel dosyaları ya da gizli değerleri dışarı sızdıramaz; yalnızca kendisine verilen değişkenleri okuyup isteği değiştirebilir. Masaüstü CSP'sine bu yüzden `'wasm-unsafe-eval'` eklendi (JS `eval` değil, yalnızca WebAssembly derlemesi). Motor ilk script çalıştığında yüklenir (~700 KB). Kod: `src/lib/scriptSandbox.ts`, `src/lib/preRequest.ts`.
- **Veriyle çoklu koşu:** Runner'da *Data File…* ile CSV (başlık satırı zorunlu) ya da JSON dizisi (`[{"id": 1}, …]`) seçilir; her satır bir yineleme olur ve sütunlar o yinelemede ortam değişkenlerinin önüne geçen `{{değişken}}`ler olur. *Iterations* boşsa satır sayısı kadar koşar; daha büyük bir sayı girilirse son satır tekrarlanır (en fazla 10 000). Adımlar `#n` ile, raporlarda `Ad [iteration n]` olarak görünür. Kod: `src/lib/runData.ts`.
- **Komut paleti:** ⌘/Ctrl + K — kayıtlı istekler ve komutlar (yeni istek, gönder, kaydet, sidebar, bölme yönü, import, ortamlar, ayarlar, ortam değiştirme).

## Komut satırı runner'ı (CLI)

Uygulamadan dışa aktarılan koleksiyonlar (koleksiyon sağ tık → *Export as Postman v2.1…*) arayüz olmadan, örneğin CI'da çalıştırılabilir. Testler ve yakalamalar dışa aktarılan dosyada `x-pigeon` uzantısıyla taşınır (Postman bu alanı yok sayar). Ortam, *Manage Environments* → indirme simgesiyle Postman ortam dosyası olarak dışa aktarılır; gizli değerler boş bırakılır.

```bash
npm run build:cli
node cli/dist/pigeon.mjs run koleksiyon.json -e Staging.postman_environment.json \
  --var apiToken=$API_TOKEN --junit sonuc.xml --html rapor.html
```

- Çıkış kodu: `0` tüm istekler geçti, `1` test başarısız ya da istek hatası, `2` hatalı kullanım.
- Değişken önceliği: koleksiyon değişkenleri < ortam dosyası < `PIGEON_VAR_<ad>` ortam değişkenleri < `--var`.
- Veriyle çoklu koşu: `-d/--data kullanicilar.csv` (ya da `.json`) her satır için koleksiyonu bir kez koşar; `-n/--iterations <sayı>` yineleme sayısını belirler. Veri sütunları diğer tüm değişkenlerin önüne geçer.
- Seçenekler: `--folder "Üst/Alt"`, `--delay <ms>`, `-d/--data`, `-n/--iterations`, `--no-cookies`, `--bail`, `--timeout <ms>`, `-k/--insecure`, `--ca`, `--cert`, `--key`, `--junit`, `--html`, `--json`, `-q`, `--no-color`.
- Sıra uygulamadaki Runner ile aynıdır (önce klasörler, sonra kökteki istekler); yakalanan değerler sonraki isteklere aktarılır. OAuth 2.0 client credentials token'ı otomatik alınır; authorization code tarayıcı gerektirdiği için CI'da bearer token değişkeni kullanın.
- Paket: `cli/dist/pigeon.mjs` (bağımlılıksız tek dosya, Node 20+). Kaynak: `cli/`; istek hazırlama, testler, yakalamalar ve raporlar uygulamayla aynı `src/lib` kodunu kullanır.

## gRPC

URL satırındaki protokol seçicide *gRPC*; adres `grpc://host:port` (düz) ya da `grpcs://host:port` (TLS).

- **Şema:** *Load Services* sunucu reflection'ı ile (v1, eski sunucular için v1alpha) servisleri ve metotları getirir; *Import .proto…* ile `.proto` dosyaları da kullanılabilir. Masaüstünde dosya yolları saklanır (import'lar dosyanın klasöründe aranır); web'de ve gRPC-Web'de dosya içerikleri istekle birlikte saklanır (aralarındaki import'lar dosya adıyla çözülür). Google'ın standart türleri dahildir. Metot seçilince mesaj editörüne şemadan üretilmiş JSON şablonu gelir.
- **gRPC-Web:** *Transport → gRPC-Web*, Envoy / grpcwebproxy gibi HTTP/1.1 arkasındaki servisler için (metin modu, `application/grpc-web-text`). Unary ve server streaming desteklenir; reflection olmadığı için şema `.proto` dosyalarından gelir. İstek normal HTTP yolundan gider (çerezler, sertifikalar, web proxy aynen geçerli); durum ve trailer'lar son çerçeveden okunur. Mesaj kodlaması web'de ve CLI'da protobufjs ile, masaüstünde Rust (prost-reflect) ile yapılır: protobufjs çalışma anında kod ürettiği için masaüstünün CSP'si (`unsafe-eval` yok) onu bilerek engeller. İstekle kaydedilen şema, sekme açılınca kendiliğinden yüklenir. Kod: `src/lib/grpcWeb.ts`.
- **Çağrı türleri:** unary, server streaming, client streaming ve bidi streaming. Client/bidi streaming'de *Invoke* ile mesaj bir JSON dizisidir (hepsi gönderilip akış kapatılır); ya da **etkileşimli akış**: *Open Stream* → editördeki mesajı *Send Message* ile tek tek gönder, yanıtlar canlı akış görünümünde gelir → *End Stream* ile istek tarafını kapat (sunucu yanıtlamaya devam edebilir) ya da *Cancel*. Streaming yanıtlar bir JSON dizisi olarak gösterilir; akış bitince testler son sonuç üzerinde çalışır. Web'de etkileşimli akış proxy üzerinden SSE ile taşınır.
- **Metadata** sekmesi header tablosudur (`-bin` ile biten anahtarlar ikili gönderilir); Auth (Bearer, Basic, API Key, OAuth 2.0 …), değişkenler, istek öncesi script ve sertifikalar (özel CA, mTLS) aynen uygulanır.
- **Yanıt:** gRPC durum kodu (`OK`, `NOT_FOUND: …`), mesaj gövdesi (proto3 JSON; int64 değerleri metin), yanıt metadata'sı ve trailer'lar Headers sekmesinde. Durum kodu sayısal olarak testlere açıktır: *Status Code equals 0*; JSONPath testleri ve yakalamalar mesaj üzerinde çalışır.
- **Platformlar:** masaüstünde Rust (`tonic`, `prost-reflect`, `protox`); web'de proxy sunucusu (`@grpc/grpc-js`, `protobufjs`) üzerinden — web'de yalnızca reflection kullanılır, `.proto` ve sertifika yolları proxy sunucusundaki dosyaları göstereceği için kabul edilmez; özel ağ engeli (`PROXY_BLOCK_PRIVATE`) ve proxy token'ı gRPC'ye de uygulanır. CLI aynı Node kodunu kullanır: koleksiyondaki gRPC istekleri `pigeon run` ile koşar.
- **Dışa aktarma:** Postman v2.1'de gRPC olmadığı için gRPC istekleri `x-pigeon` uzantısıyla taşınır.
- **Yük testi** gRPC isteklerini de koşturur (durum tablosunda `OK`, `NOT_FOUND` …; `OK` dışı her kod hata sayılır).
- **Sınırlar:** etkileşimli akışta istek öncesi script çalışmaz; TLS'te sertifika doğrulaması kapatılamaz (CA'yı Settings → Certificates'e ekleyin).

## Ekip paylaşımı (Git klasörü)

Masaüstünde bir koleksiyon bir klasörle eşitlenebilir; ekip o klasörü Git ile paylaşır (PR ile inceleme, geçmiş, dal).

- **Kaydet:** koleksiyon menüsü → *Save to Folder (Git)…* → klasör seç. Her istek ayrı bir dosyaya yazılır; sonraki her değişiklik (kaydetme, yeniden adlandırma, taşıma, silme, auth, ortamlar) otomatik yazılır.
- **Aç:** kenar çubuğu → *Open workspace folder* simgesi. Klasör yeni bir koleksiyon olur (aynı koleksiyon zaten varsa onu günceller).
- **Dışarıdaki değişiklikler:** klasör izlenir; `git pull`, dal değiştirme ya da bir editörle yapılan değişiklikler koleksiyona yüklenir. Kaydedilmemiş düzenlemesi olan açık sekmeler korunur (bildirim gösterilir), temiz sekmeler dosyayı izler. Uygulama açılırken klasör esas alınır.
- **Çakışmalar:** Git çözer; birleştirme işaretli ya da bozuk JSON dosyaları adıyla bildirilir, geri kalanı yüklenir (koleksiyon satırında sarı simge).
- **Biçim:** `collection.json`, klasör başına `_folder.json`, `*.request.json`, `environments/*.env.json` (Postman ortam biçimi; gizli değerler boş yazılır, yerel değerler korunur). Çıktı belirlenimcidir (sıralı anahtarlar, satır kimliği yok), değişiklik yoksa diff de olmaz; kimlikler dosyada tutulduğu için yeniden adlandırma yeni öğe yaratmaz. Klasördeki diğer dosyalara (README, `.git` …) dokunulmaz.
- **CLI:** `pigeon run ./api -e ./api/environments/staging.env.json`; klasör doğrudan çalıştırılır, gizli değerler `PIGEON_VAR_*` ile verilir.
- **Güvenlik:** Rust tarafı yalnızca kullanıcının klasör seçicide seçtiği klasörlere erişir (liste web görünümünün yazamadığı ayrı bir dosyada), yalnızca bu biçimin `.json` dosyalarını okur/yazar/siler, klasör dışına çıkan yolları ve sembolik bağlantıları reddeder.
- **Sınırlar:** yalnızca masaüstü; gerçek zamanlı ortak düzenleme yok. Kod: `src/lib/workspaceFolder.ts`, `src/store/folderSync.ts`, `src-tauri/src/commands/workspace_commands.rs`.

## Yük testi

Sekme sağ tık → *Load Test…* (ya da komut paleti → *Load Test Current Request*): sanal kullanıcı sayısı, süre, kademeli başlatma (ramp-up), düşünme süresi ve isteğe bağlı eşikler (p95 gecikme, hata oranı). Canlı olarak istek sayısı, istek/sn, hata oranı, p50/p95/p99, saniyelik grafik, durum kodları ve hatalar görünür; eşiklere göre *Passed / Failed* sonucu verilir. 4xx/5xx yanıtlar, bağlantı hataları ve başarısız testler hata sayılır. Değişkenler (dinamikler dahil) ve istek öncesi script her istekte yeniden hesaplanır; yük testi sırasında scriptlerin ortam değişikliği kaydedilmez ve çerez kavanozu kullanılmaz. Sınırlar: en fazla 100 sanal kullanıcı, 10 dakika. Web sürümünde istekler proxy'den geçtiği ve tarayıcı aynı adrese aynı anda yaklaşık 6 bağlantı açtığı için gerçek eşzamanlılık düşüktür; yüksek yük için masaüstü uygulamasını ya da CLI'ı kullanın. Yalnızca kendi ya da yük testi izniniz olan sunuculara uygulayın.

```bash
node cli/dist/pigeon.mjs load koleksiyon.json -e Staging.json -r "Auth/Login" -u 20 --duration 60 --p95 500 --max-errors 1 --json yuk.json
```

CLI eşikler aşılırsa `1` ile çıkar; CI'da performans kapısı olarak kullanılabilir. Motor: `src/lib/loadTest.ts`.

## Gizli değerler

Ortam değişkenlerinde *Secret* olarak işaretlenen değerler masaüstünde işletim sisteminin kimlik deposunda tutulur: macOS Keychain, Windows Credential Manager ya da Linux'ta Secret Service (`keyring` crate'i, servis adı `dev.apiclient.desktop`, hesap `env/<ortam-id>/<değişken-id>`). SQLite dosyasında yalnızca boş değer ve bir işaret kalır. Daha önce veritabanında düz metin duran gizli değerler ilk açılışta depoya taşınır. Değişkenin işareti kaldırılır ya da değişken veya ortam silinirse depodaki kayıt da silinir. Depo yoksa ya da yazmayı reddederse değerler eskisi gibi veritabanında kalır; *Settings → Secret values* satırı hangisinin kullanıldığını gösterir. Okunamayan bir değer boş görünür ve kaydetme sırasında silinmez. Web sürümünde gizli değerler tarayıcının IndexedDB'sinde kalır. Gerçek depoyla deneme: `cargo test os_keyring -- --ignored` (geçici bir kayıt yazar, okur ve siler).

## Sertifikalar (özel CA ve mTLS)

*Settings → Certificates* (masaüstü):
- **CA certificates:** PEM dosyalarındaki CA'lar sistem köklerine ek olarak güvenilir sayılır (kurum içi / özel CA ile imzalı sunucular için).
- **Client certificates:** host deseni (`api.example.com`, `api.example.com:8443`, `*.example.com`) ve PEM sertifika + şifresiz özel anahtar (PKCS#8, PKCS#1 ya da SEC1; ikisi aynı dosyada olabilir). Eşleşen HTTPS isteklerinde karşılıklı TLS için gönderilir; tam host eşleşmesi joker karaktere üstün gelir. OAuth token istekleri ve GraphQL şema çekme de aynı ayarları kullanır.
- Rust motoru dosyaları istek anında okur; dosyanın boyutu ya da değişiklik zamanı değişince yeni istemci kurulur.
- **CLI:** `--ca <dosya>` (tekrarlanabilir), `--cert <dosya>` ve `--key <dosya>` (tüm HTTPS istekleri için).
- **Web:** istekler proxy üzerinden gittiği için istemci sertifikası desteklenmez; özel CA için proxy'yi `NODE_EXTRA_CA_CERTS=/yol/ca.pem` ile başlatın.

## Örnek yanıtlar ve mock sunucu

- **Örnekler:** Kayıtlı bir isteğin yanıtını, yanıt panelindeki yer imi simgesiyle (*Save as Example*) saklayın. İsteğin *Examples* sekmesinde ad, durum kodu, header'lar ve gövde düzenlenir; değişiklikler doğrudan kayıtlı isteğe yazılır ve sekmeyi "kaydedilmemiş" yapmaz. Örnekler Postman dışa/içe aktarımında `response` dizisi olarak taşınır; OpenAPI içe aktarımı belgelenen yanıtları (`responses`) örneğe çevirir.
- **Masaüstü:** Koleksiyon/klasör sağ tık → *Mock Server…* → *Start Server* (varsayılan port 4000, yalnızca `127.0.0.1`). Pencerede rotalar ve canlı istek günlüğü görünür; çalışırken üst çubukta `Mock :4000` göstergesi çıkar. Rust tarafı (`src-tauri/src/commands/mock_commands.rs`) bağlantıları kabul eder, eşleştirme uygulamadaki koleksiyon verisiyle anlık yapılır.
- **CLI:** `node cli/dist/pigeon.mjs mock koleksiyon.json --port 4000 [--host 127.0.0.1] [--folder Ad]`.
- **Eşleştirme** (`src/lib/mock.ts`, iki taraf da aynı kodu kullanır): yöntem + yol; `{{baseUrl}}` gibi baştaki değişken ve şema/host atılır, `{{id}}` / `:id` / `{id}` segmentleri her değerle eşleşir, sabit segmentler önceliklidir. İlk örnek döner; `x-mock-response-name` ya da `x-mock-response-code` header'ı başka bir örneği seçer. Yanıtlara CORS header'ları ve `X-Mock-Example` eklenir; eşleşme yoksa 404, örneği olmayan istek için 501 ve açıklama döner. Web sürümü port dinleyemediği için CLI'ı önerir.

## Üretim derlemeleri

### Masaüstü

```bash
npm run build:desktop
```

macOS'ta `.app` + `.dmg`, Windows'ta `.msi` / `.exe`, Linux'ta `.AppImage` / `.deb` üretir (her platform kendi üzerinde derlenir). Paketler imzasızdır; dağıtım öncesi imzalama/notarization yapılandırılmalıdır.

> macOS'ta DMG adımı pencere düzenini Finder'a AppleScript ile yaptırır. Terminalin Finder'ı kontrol izni yoksa (`AppleEvent zaman aşımı -1712`) bu adımı atlamak için: `CI=true npm run build:desktop`.

### Web (Docker)

```bash
docker build -t pigeon-web .
docker run --rm -p 127.0.0.1:8787:8787 pigeon-web
```

Tek imaj hem `dist/` arayüzünü hem `/api/proxy`'yi sunar (http://localhost:8787). **Proxy her adrese istek atabildiği için portu yalnızca localhost'a açın** ya da önüne kimlik doğrulamalı bir ters proxy koyun.

Proxy'yi localhost dışına açarken iki koruma vardır (ikisi de varsayılan olarak kapalı):

| Ortam değişkeni | Etkisi |
| --- | --- |
| `PROXY_TOKEN=<gizli>` | `/api/proxy` yalnızca `X-Proxy-Token` header'ı eşleşen istekleri kabul eder; arayüzde Settings → *Web proxy token* alanına aynı değer girilir. |
| `PROXY_BLOCK_PRIVATE=1` | localhost, özel ağlar (10/8, 172.16/12, 192.168/16), link-local / bulut meta veri adresi (169.254.169.254), CGNAT ve IPv6 karşılıkları engellenir. Denetim DNS çözümlemesi anında ve her yönlendirmede yapılır (DNS rebinding'e karşı). |

```bash
docker run --rm -p 8787:8787 -e PROXY_TOKEN="$(openssl rand -hex 24)" -e PROXY_BLOCK_PRIVATE=1 pigeon-web
```

## İmzalama ve otomatik güncelleme

Varsayılan derlemeler imzasızdır ve güncelleme denetimi kapalıdır (Settings → Updates "not configured" der). Etkinleştirmek için:

**1. Güncelleme imza anahtarı** (bir kez, kendi makinenizde; özel anahtarı depoya koymayın):

```bash
npm run tauri signer generate -- -w ~/.tauri/pigeon.key
```

- `~/.tauri/pigeon.key.pub` içeriğini `src-tauri/tauri.updater.conf.json` → `plugins.updater.pubkey` alanına yazın.
- `endpoints` zaten `peritotr/pigeon` sürümlerine bakar; bir fork için kendi deponuzla değiştirin.
- GitHub → Settings → Secrets: `TAURI_SIGNING_PRIVATE_KEY` (özel anahtarın içeriği) ve `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

Bu secret tanımlıysa `release.yml` derlemeyi `--features updater --config src-tauri/tauri.updater.conf.json` ile yapar, güncelleme dosyalarını ve `latest.json`'u release'e ekler. Uygulama Settings → Updates'ten yeni sürümü indirip yeniden başlar.

**2. macOS imzalama ve notarization** (Apple Developer hesabı gerekir):

| Secret | İçerik |
| --- | --- |
| `APPLE_CERTIFICATE` | "Developer ID Application" sertifikasının `.p12` dosyası, base64 |
| `APPLE_CERTIFICATE_PASSWORD` | `.p12` parolası |
| `APPLE_SIGNING_IDENTITY` | Örn. `Developer ID Application: Ad Soyad (TEAMID)` |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | Notarization için Apple ID, app-specific password ve Team ID |

Yerelde imzalı paket için aynı değişkenleri ortamda tanımlayıp `npm run build:desktop` çalıştırmanız yeterli. Windows için kod imzalama sertifikası `bundle.windows.certificateThumbprint` ile yapılandırılır.
