# Piyasa Takip — Faz 1–3

BIST, NASDAQ, döviz ve değerli madenler için kişisel takip uygulaması.
Gereksinimler: [ki_isel_piyasa_takip_uygulamas_gereksinim_raporu.md](ki_isel_piyasa_takip_uygulamas_gereksinim_raporu.md)

## Çalıştırma

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
.\.venv\Scripts\python -m uvicorn backend.app:app --port 8000
```

**Hesaplar:** `.env` içinde Supabase ayarı yoksa uygulama tek kullanıcılı yerel modda çalışır (giriş yok).
Hesap sistemi için adım adım kurulum: [SUPABASE_SETUP.md](SUPABASE_SETUP.md). Açıldığında her kullanıcının
çizimleri, alarmları, portföyü, izleme listesi ve indikatör ayarları Supabase'de kendi hesabına kaydedilir.

**İnternette yayınlama (Vercel, ücretsiz):** [VERCEL_SETUP.md](VERCEL_SETUP.md). Vercel'de fiyatlar her
60 saniyede bir sorgulanır ve alarmlar site bir sekmede açıkken kontrol edilir.

Ardından http://localhost:8000 adresini açın. İlk açılışta izleme listesindeki
semboller için 10 yıllık günlük veri indirilir (~15 sn).

## Özellikler

- **Grafik:** Mum / Heikin Ashi / Çizgi / Alan, 1dk–1A zaman dilimleri.
- **Birim dönüşümü:** TL varlıklar USD veya gram altın bazlı, USD varlıklar TL veya ons altın bazlı gösterilebilir.
- **İndikatörler:** SMA, EMA, Bollinger, VWAP (gün içi), Hacim, RSI ve MACD (ayrı panel). Periyot ve renkler
  değiştirilebilir, ayarlar sunucuda saklanır ve şablon olarak kaydedilebilir.
- **Çizim araç çubuğu (TradingView benzeri):** gruplar halinde açılır menüler (grup düğmesindeki `›`).
  - Çizgiler: trend, ışın, uzatılmış çizgi, yatay çizgi, yatay ışın, dikey çizgi; ayrıca paralel kanal, Fibonacci, dikdörtgen, not.
  - **Uzun / kısa pozisyon:** tek tıkla giriş noktası; hedef, stop ve bitiş tutamaçlarından sürüklenir.
    Hedef/stop yüzdesi, R/R oranı ve kutu içindeki mumlara göre durum gösterilir (giriş bekleniyor / açık / hedefe ulaştı / stop oldu).
    Pozisyona çift tıklayıp adet girerseniz kâr/zarar tutarı da yazılır.
  - **Ölçüm:** tarih ve fiyat aralığı, fiyat aralığı, tarih aralığı (fark, %, bar sayısı, süre).
    `Shift`+tık geçici cetvel başlatır (kaydedilmez, bir sonraki tıkta kaybolur).
  - Mıknatıs (OHLC'ye yapışma), çizim modunda kal, tümünü kilitle, tümünü gizle.
  - Kısayollar: `Alt+T` trend, `Alt+H` yatay, `Alt+J` yatay ışın, `Alt+V` dikey, `Alt+F` Fibonacci,
    `Alt+L` long, `Alt+S` short. Seçmek için tıklayın, sürükleyerek taşıyın, `Del` ile silin, `Esc` ile iptal.
  - Çizimler sembol + birim bazlı saklanır, tüm zaman dilimlerinde görünür.
- **Görünüm:** yeni sembol açıldığında grafik otomatik olarak son fiyata odaklanır (fiyat ölçeği otomatik, son ~150 mum).
  Kaydırma/yakınlaştırma sonrası `Alt+R` veya sağ tık → *Grafiği sıfırla* aynı görünüme döner.
- **Sağ tık menüsü:** çizim üzerinde *Çizimi sil* (veya `Del`), yatay çizgilerde *Bu seviyeden alarm kur*;
  boş alanda *Grafiği sıfırla* ve sembolün tüm çizimlerini silme. Çizim sırasında sağ tık aracı iptal eder.
- **Alarmlar:** fiyat yukarı/aşağı kesme, günlük % değişim, RSI seviyesi, fiyatın EMA'yı kesmesi.
  Sayfa içi bildirim + tarayıcı bildirimi + Telegram. Seçili yatay çizgiden 🔔 ile alarm kurulabilir.
  Kesme alarmları oluşturulduktan sonraki ilk kesişimde, eşik alarmları koşul sağlandığı anda bir kez tetiklenir;
  sonra ↻ ile yeniden kurulabilir.

- **Çoklu grafik:** 1, 2 veya 4 grafik yan yana; her birinin sembolü, zaman dilimi ve birimi ayrıdır.
  Araç çubuğu tıklanan (mavi çerçeveli) grafiğe uygulanır.
- **Portföy:** sembol, adet, birim maliyet ve alış tarihi ile alım kaydı. Toplam değer ve K/Z hem TL hem USD;
  USD maliyet alış günündeki USD/TRY kuruyla hesaplanır (TL varlıklarda kur etkisinden arındırılmış getiri).
  Aynı sembolün alımları ağırlıklı ortalama maliyetle birleştirilir; ▸ ile alımlar açılır, ✎ ile düzenlenir.
- **Haber & Takvim:** izleme listesi + portföy sembolleri için Yahoo Finance başlıkları; bilanço ve temettü
  tarihleri; FED/TCMB gibi etkinlikleri elle ekleme. BIST bildirimleri için KAP bağlantısı.
- **Mobil / PWA:** telefon tarayıcısında tek sütun düzen; "Ana ekrana ekle" ile uygulama gibi açılır,
  çevrimdışıyken son yüklenen verileri gösterir.

## Telefondan kullanım

```powershell
.\.venv\Scripts\python -m uvicorn backend.app:app --host 0.0.0.0 --port 8000
```

Aynı ağdaki telefondan `http://<bilgisayar-ip>:8000` açılabilir. Tarayıcılar uygulama olarak yüklemeye
(service worker) yalnızca HTTPS veya localhost üzerinde izin verir; ana ekrana eklemek için HTTPS gerekir
(ör. Tailscale Serve veya bir ters proxy). Uygulamada henüz kimlik doğrulama yoktur: internete açmayın.

## Telegram

`.env.example` dosyasını `.env` olarak kopyalayıp bot token ve chat id girin, sunucuyu yeniden başlatın.
Alarmlar sekmesindeki "test et" ile bağlantıyı deneyebilirsiniz.

## Yapı

| Dosya | Görev |
| --- | --- |
| `backend/catalog.py` | Sembol kataloğu (Yahoo ticker eşlemesi). Yeni sembol buraya eklenir. |
| `backend/data.py` | Yahoo'dan çekme, SQLite önbellek, 4s/1H/1A yeniden örnekleme, Gram Altın/Gümüş türetme |
| `backend/db.py` | SQLite (`data/market.db`), tüm zaman damgaları UTC |
| `backend/market.py` | Piyasa saatleri — kapalı piyasada API çağrısı yapılmaz |
| `backend/alerts.py` | Alarm motoru (her 60 sn'de değerlendirilir) |
| `backend/indicators.py` | Alarmlar için EMA/RSI (frontend ile aynı formüller) |
| `backend/notifier.py` | Telegram gönderimi, `.env` yükleme |
| `backend/app.py` | REST API, WebSocket (`/ws`), 60 sn'lik arka plan işçisi |
| `backend/portfolio.py` | Portföy değerleme (TL/USD, alış tarihi kuru) |
| `backend/news.py` | Haber ve takvim (yfinance, bellek önbelleği) |
| `public/app.js` | Görünümler, çoklu grafik düzeni, araç çubukları, izleme listesi (derleme adımı yok) |
| `public/chartpanel.js` | Tek grafik hücresi: seriler, indikatörler, çizimler, alarm çizgileri (Lightweight Charts v5) |
| `public/portfolio.js` | Portföy görünümü |
| `public/news.js` | Haber & takvim görünümü |
| `public/sw.js`, `manifest.webmanifest` | PWA |
| `public/indicators.js` | İndikatör hesapları ve tanımları |
| `public/drawings.js` | Çizim araçları (series primitive + fare etkileşimi) |
| `public/alerts.js` | Alarm paneli |

## API

- `GET /api/symbols`, `GET /api/intervals`
- `GET /api/candles?symbol=THYAO&interval=1d` — aralıklar: 1m 5m 15m 1h 4h 1d 1w 1mo
- `GET /api/candles?...&unit=USD` — birim dönüşümü (TRY, USD, XAU)
- `GET/POST /api/watchlist`, `DELETE /api/watchlist/{symbol}`
- `GET/POST/PUT/DELETE /api/drawings`
- `GET/POST /api/alerts`, `POST /api/alerts/{id}/rearm`, `DELETE /api/alerts/{id}`, `POST /api/telegram/test`
- `GET/POST /api/portfolio`, `PUT/DELETE /api/portfolio/{id}`
- `GET /api/news[?symbol=]`, `GET /api/calendar[?symbol=]`, `POST /api/events`, `DELETE /api/events/{id}`
- `GET/PUT /api/settings/indicators`, `GET/PUT /api/settings/indicator_templates`

## Bilinen kısıtlar

- Veriler Yahoo Finance'ten, ~15 dk gecikmeli ve resmi SLA yok.
- Ons altın/gümüş/platin COMEX vadeli fiyatıdır (spot değil); Gram Altın bunun üzerinden hesaplanır.
- Resmi tatiller modellenmedi (yalnızca hafta sonu/saat kontrolü).
- Altın bazlı grafik, vadeli ons fiyatından türetilen gram altın ile hesaplanır.
- E-posta bildirimi henüz yok (Telegram + tarayıcı var).
- Grafik kütüphanesi unpkg CDN'den yüklenir; ilk açılışta internet gerekir (sonra service worker önbelleğinde).
- KAP bildirim akışı yok: KAP'ın herkese açık resmi bir API'si olmadığı için yalnızca bağlantı verildi.
- Haber başlıkları çoğunlukla İngilizce ve BIST için sınırlı; FED/TCMB tarihleri elle girilir.
- Portföyde satış işlemi yok; satılan kısım için alım kaydının adedi düzenlenir.
