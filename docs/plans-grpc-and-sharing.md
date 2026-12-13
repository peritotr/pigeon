# Plan: gRPC desteği ve ekip paylaşımı

> **Durum (13 Aralık 2026):** Ekip paylaşımı Seçenek A ile, gRPC 1–6. aşamalarıyla uygulandı (bkz. README). Sonradan eklenenler: gRPC yük testi, etkileşimli client/bidi akışı, gRPC-Web modu ve web'de `.proto` içeriği yükleme. Kalan: sunuculu paylaşım (Seçenek B) karar bekliyor.

Aday listesinin kalan iki büyük maddesi. İkisi de mimari karar gerektirdiği için önce bu plan; uygulamaya hangisiyle (ve hangi seçenekle) başlanacağı kararı sizde.

---

## 1. gRPC desteği

### Hedef
`host:port` adresine gRPC çağrısı: servis/metot seçimi, JSON olarak mesaj yazma, metadata, unary ve streaming yanıtlar, testler/yakalamalar ve Runner/CLI içinde çalışma.

### Mimari

| Katman | Yaklaşım | Not |
|---|---|---|
| Masaüstü (Rust) | `tonic` (HTTP/2 istemci) + `prost-reflect` (kod üretmeden dinamik mesaj) | Şema iki yoldan gelir: **server reflection** (`tonic-reflection` istemcisi) ya da **`.proto` dosyaları** (`protox`, saf Rust protobuf derleyicisi). JSON ↔ protobuf dönüşümü `prost-reflect`'in serde desteğiyle yapılır. |
| Web | Proxy sunucusunda `@grpc/grpc-js` + `@grpc/proto-loader` / reflection | Tarayıcı ham HTTP/2 gRPC yapamaz. Yanıtlar, SSE'de olduğu gibi NDJSON olarak akar. |
| CLI | Proxy ile aynı Node kodu | `pigeon run` gRPC isteklerini de koşturur. |
| Ortak (TS) | `RequestProtocol` = `'grpc'`; `grpc: { service, method, message, metadata, protoFiles? }` | Değişkenler, auth (bearer → `authorization` metadata), sertifika ayarları (mTLS) aynen uygulanır. |

### Arayüz
- URL satırında protokol seçimi: HTTP / SSE / WebSocket / **gRPC**. Adres `grpc://host:port` ya da `grpcs://` (TLS).
- **Service/Method** seçici (reflection ile otomatik doldurulur ya da `.proto` içe aktarılır).
- **Message** sekmesi: şemadan üretilmiş JSON şablonu, şemaya göre otomatik tamamlama.
- **Metadata** sekmesi (header tablosunun aynısı).
- Yanıt: unary için JSON gövde + trailer'lar + gRPC durum kodu (`OK`, `NOT_FOUND`…); streaming için mevcut `StreamView`.
- Testler: durum kodu ve JSONPath kuralları gRPC yanıtında da çalışır.

### Aşamalar

1. **Unary + reflection (masaüstü):** Rust komutu, protokol seçimi, servis/metot listesi, mesaj editörü, yanıt görünümü. Rust testleri, gerçek bir tonic test sunucusuyla.
2. **`.proto` içe aktarma:** dosya/klasör seçme, import yolları, şemanın isteğe bağlı saklanması.
3. **Streaming:** server, client ve bidi akışlar; istemci akışı için "Send message" ve "End stream".
4. **Web proxy:** grpc-js ile aynı özellikler; proxy güvenlik kuralları (özel ağ engeli vb.) gRPC'ye de uygulanır.
5. **CLI, Runner, testler:** koleksiyon içinde gRPC istekleri, JUnit raporu.
6. **Dışa/içe aktarma:** Postman v2.1 gRPC'yi desteklemediği için `x-pigeon` uzantısıyla taşıma.

**Tahmini emek:** 5–7 çalışma oturumu (1. aşama tek başına 1–2).
**Riskler:** masaüstü paketinin büyümesi (~2–4 MB, tonic + prost), proto import yollarının karmaşıklığı, grpc-web gereksinimi olan sunucular (ayrı bir mod olarak eklenebilir).

### Karar noktaları
- Yalnızca masaüstü ile mi başlayalım (önerilen), yoksa web/CLI ilk sürümde şart mı?
- Reflection yeterli mi, yoksa `.proto` içe aktarma ilk aşamada mı olmalı?

---

## 2. Ekip paylaşımı / senkronizasyon

### Seçenek A — Git ile dosya tabanlı çalışma alanı (önerilen ilk adım)
Bir koleksiyon bir klasöre **bağlanır**. Her istek ayrı, okunabilir ve diff'lenebilir bir dosyaya yazılır. Paylaşım, ekibin zaten kullandığı Git ile yapılır.

```
api/
  collection.json              # ad, auth, sıralama, şema sürümü
  orders/
    _folder.json               # klasör adı, auth
    create-order.request.json  # istek + testler + yakalamalar + örnekler
    list-orders.request.json
  environments/
    staging.env.json           # gizli değerler boş, "secret": true işaretiyle
```

- **Yazma:** uygulamada kaydedince dosyalar güncellenir (kararlı sıralı JSON, sabit id'ler; gereksiz diff olmaz).
- **Okuma:** dosya izleyici (Rust `notify`) dış değişikliği görünce koleksiyonu yeniden yükler. Açık sekmede kaydedilmemiş değişiklik varsa karşılaştırma penceresi açılır (mevcut `DiffModal` altyapısı).
- **Çakışmalar:** Git çözer; uygulama bozuk JSON'u ya da birleştirme işaretlerini algılar ve dosyayı adıyla raporlar.
- **CLI:** `pigeon run ./api -e environments/staging.env.json`, yani klasörü doğrudan çalıştırır.
- **Sınırlar:** yalnızca masaüstü (dosya sistemi gerekir); gerçek zamanlı ortak düzenleme yok.

**Aşamalar:** (1) klasör biçimi + dışa/içe aktarma ve CLI desteği; (2) "Klasöre bağla" + kaydedince yazma; (3) dosya izleme + yeniden yükleme + çakışma arayüzü; (4) ortamlar (gizli değerler anahtarlıkta kalır).
**Tahmini emek:** 3–4 çalışma oturumu.

### Seçenek B — Sunuculu senkronizasyon
Web proxy sunucusu bir çalışma alanı sunucusuna dönüşür: kullanıcı hesapları, ekipler ve yetkiler, sunucuda veritabanı, WebSocket ile anlık güncelleme ve çakışma çözümü (sürüm numarasıyla "son yazan kazanır" ya da CRDT). Masaüstü ve web aynı çalışma alanını görür.

- Gerekenler: kimlik doğrulama (OAuth/SSO), barındırma ve yedekleme, şifreleme, denetim kaydı, hız sınırlama; çevrimdışı çalışma ve birleştirme.
- **Tahmini emek:** 10+ çalışma oturumu, ayrıca işletme yükü (sunucu, güvenlik, KVKK/GDPR).

### Öneri
Önce **Seçenek A**. Git kullanan ekipler için hemen işe yarar, gözden geçirilebilir (PR), CI ile doğal olarak bütünleşir (CLI klasörü doğrudan koşturur) ve sunucu işletme yükü getirmez. Seçenek B ancak gerçek zamanlı ortak düzenleme ya da Git kullanmayan ekipler gerçek bir ihtiyaçsa düşünülmeli.
