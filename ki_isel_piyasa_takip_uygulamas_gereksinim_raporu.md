# Kişisel Piyasa Takip ve Analiz Uygulaması — Gereksinim ve Özellik Raporu

## 1. Proje Özeti ve Kapsam

Bu rapor; **Borsa İstanbul (BIST)**, **NASDAQ**, **döviz kurları** ve **değerli madenlerin** tek bir arayüz üzerinden, TradingView benzeri interaktif grafikler ve teknik analiz araçlarıyla takip edilmesini sağlayacak kişisel bir uygulamanın fonksiyonel, teknik ve operasyonel gereksinimlerini tanımlar.

* **Hedef Kullanım:** Tek kullanıcılı (kişisel), düşük bakım maliyetli, masaüstü ve mobil tarayıcılardan erişilebilir platform.
* **Temel Değer Önerisi:** Farklı piyasa ve varlık sınıflarını tek bir izleme listesinde toplamak, çizim/indikatörleri kalıcı hale getirmek ve Türkiye piyasasına özgü ihtiyaçları (ör. TL/USD/Altın bazlı grafik dönüşümü, Gram Altın hesabı) doğal olarak desteklemek.

---

## 2. Fonksiyonel Gereksinimler

### 2.1. Piyasa ve Varlık Kapsamı
* **BIST:** Tüm BIST hisseleri, BIST 100 / BIST 30 endeksleri ve sektör endeksleri.
* **NASDAQ:** ABD hisse senetleri, ETF'ler (QQQ, SPY vb.) ve opsiyonel olarak piyasa öncesi/sonrası (Pre-market / After-hours) fiyatlamalar.
* **Döviz Kurları:** Başta USD/TRY, EUR/TRY, EUR/USD, GBP/TRY olmak üzere majör pariteler.
* **Değerli Madenler:** Spot Ons Altın (XAU/USD), Ons Gümüş (XAG/USD), Platin ve otomatik türetilen **Gram Altın / Gram Gümüş (TL)** fiyatları.

### 2.2. Grafik ve Görselleştirme Motoru
* **Grafik Tipleri:** Mum (Candlestick), Çizgi (Line), Alan (Area) ve Heikin Ashi.
* **Zaman Dilimleri:** 1dk, 5dk, 15dk, 1s, 4s, 1G, 1H, 1A.
* **Çizim Araçları ve Kalıcılık:** Trend çizgisi, yatay destek/direnç, kanal, Fibonacci düzeltmesi ve fiyat etiketi/not ekleme. Yapılan çizimler sembol bazlı veritabanına kaydedilmeli ve sayfa yenilendiğinde korunmalıdır.
* **Birim Dönüşümü (Kritik Özellik):** BIST hisselerinin tek tıkla **USD bazlı** veya **Altın bazlı** grafiğine dönüştürülerek enflasyon/kur etkisinden arındırılmış görünüm sağlanması.
* **Çoklu Grafik (Split Screen):** Aynı ekranda 2 veya 4 farklı varlığı eş zamanlı izleyebilme (ör. BIST 100, USD/TRY, NASDAQ ve XAU/USD yan yana).

### 2.3. Teknik Analiz ve İndikatörler
* **Temel İndikatörler:** Hareketli Ortalamalar (SMA, EMA), RSI, MACD, Bollinger Bantları, Hacim (Volume) ve VWAP.
* **Parametre Özelleştirme:** İndikatör periyotlarının (ör. EMA 20/50/200) ve renklerinin kullanıcı tarafından değiştirilebilmesi ve şablon olarak kaydedilebilmesi.

### 2.4. İzleme Listeleri (Watchlist) ve Portföy
* **Kategorize İzleme Listeleri:** Piyasa bazlı veya özel gruplar (ör. "BIST Ana", "ABD Teknoloji", "Emtia & Döviz").
* **Özet Sütunlar:** Son fiyat, günlük yüzdesel değişim, günlük en yüksek/düşük ve mini grafik (sparkline).
* **Basit Portföy Modülü:** Sahip olunan varlıkların alış maliyeti ve adedinin girilmesi; toplam portföy değerinin anlık olarak hem **TL** hem **USD** cinsinden hesaplanması.

### 2.5. Alarm ve Bildirim Sistemi
* **Fiyat Alarmları:** Belirli bir fiyatın yukarı/aşağı kırılması veya günlük %X değişim yaşanması durumunda tetiklenme.
* **İndikatör Alarmları:** Örneğin "RSI 30'un altına düştüğünde" veya "Fiyat 200 günlük EMA'yı kestiğinde" uyarı üretme.
* **Bildirim Kanalları:** Tarayıcı bildirimi (Web Push), e-posta ve kişisel kullanım için en pratik yöntem olan **Telegram Bot** entegrasyonu.

### 2.6. Haber ve Takvim Akışı (İkincil Faz)
* BIST hisseleri için **KAP** (Kamuyu Aydınlatma Platformu) bildirim akışı.
* NASDAQ ve makro veriler için bilanço tarihleri, FED/TCMB faiz kararları takvimi.

---

## 3. Veri Kaynakları ve Maliyet Gerçekleri

Piyasa uygulamalarında en kritik darboğaz **canlı veri lisanslarıdır**. Kişisel bir projede yüksek lisans maliyetlerinden kaçınmak için hibrit bir veri stratejisi izlenmelidir:

| Varlık Sınıfı | Ücretsiz / Düşük Maliyetli Seçenek | Gecikme / Kısıt | Canlı (Real-Time) Seçenek |
| :--- | :--- | :--- | :--- |
| **BIST** | Yahoo Finance (`yfinance`), TradingView gayriresmi köprüler | ~15 dk gecikmeli, resmi SLA yok | Aracı kurum API'leri, Matriks, Foreks, İdeal Data (Ücretli lisans) |
| **NASDAQ** | Finnhub (Ücretsiz katman), Alpha Vantage, Twelve Data, Yahoo Finance | Dakika/günlük çağrı limiti (rate limit) | Polygon.io, Alpaca Markets (Ücretsiz IEX akışı + ücretli SIP) |
| **Döviz** | ExchangeRate-API, Frankfurter, TCMB XML (günlük) | Günlük veya 15-60 dk aralıklı | Twelve Data, Finnhub, OANDA API |
| **Değerli Madenler** | Metals.dev, GoldAPI (sınırlı kota), Yahoo (`GC=F`, `SI=F`) | Aylık istek kotası veya vadeli fiyat farkı | Twelve Data, Spot broker WebSocket akışları |

> **Önemli Not:** Gram Altın (TL) verisini doğrudan API'den almak yerine, güvenilir spot **XAU/USD** ve **USD/TRY** akışlarını çekip aşağıdaki formülle backend'de hesaplamak hem maliyeti düşürür hem de serbest piyasa/banka makası ekleme esnekliği verir:
>
> $$\text{Gram Altın (TL)} = \left(\frac{\text{XAU/USD}}{31.1035}\right) \times \text{USD/TRY}$$

---

## 4. Önerilen Teknik Mimari

| Katman | Önerilen Teknoloji | Seçim Gerekçesi |
| :--- | :--- | :--- |
| **Grafik Motoru** | **TradingView Lightweight Charts** | Açık kaynak, HTML5 Canvas tabanlı, son derece akıcı ve doğrudan TradingView görünüm/hissiyatına sahip. |
| **Frontend** | React / Next.js + Tailwind CSS | Hızlı arayüz geliştirme, WebSocket ile canlı durum yönetimi, PWA desteğiyle mobilde uygulama gibi kullanım. |
| **Backend** | Python (FastAPI) veya Node.js | Python seçilirse `pandas-ta` / `TA-Lib` ile teknik indikatör hesaplamaları ve `yfinance` entegrasyonu çok kolaylaşır. |
| **Veritabanı (Fiyat)** | **PostgreSQL + TimescaleDB** (veya başlangıçta SQLite) | OHLCV (Açılış, Yüksek, Düşük, Kapanış, Hacim) zaman serisi verilerini hızlı sorgulamak ve sıkıştırmak için ideal. |
| **Önbellek (Cache)** | **Redis** | Ücretsiz API'lerin istek limitlerine (rate limit) takılmamak ve son fiyatları milisaniyeler içinde sunmak için kritik. |
| **Gerçek Zamanlı İletişim** | WebSocket | Fiyat güncellemelerini ve alarm tetiklemelerini sayfayı yenilemeden arayüze itmek (push) için. |

---

## 5. Fonksiyonel Olmayan Gereksinimler (NFR)

* **Rate-Limit ve Önbellek Yönetimi:** Dış API'lere her kullanıcı isteğinde değil, yalnızca arka plan işçileri (worker) aracılığıyla belirli aralıklarla istek atılmalı; arayüz veriyi kendi veritabanından/Redis'ten okumalıdır.
* **Saat Dilimi ve Piyasa Saatleri:** Tüm mum verileri veritabanında **UTC** olarak saklanmalı, arayüzde yerel saat dilimine (UTC+3) çevrilmelidir. Piyasa kapalıyken (hafta sonları, resmi tatiller) gereksiz API çağrıları durdurulmalıdır.
* **Güvenlik:** Tüm API anahtarları yalnızca backend ortam değişkenlerinde (`.env`) tutulmalı; uygulama internete açılacaksa tek kullanıcılı basit bir kimlik doğrulama (JWT veya OAuth) eklenmelidir.
* **Barındırma ve Maliyet:** Docker Compose ile tek bir düşük maliyetli VPS (ör. 2 vCPU, 4 GB RAM) üzerinde veya kendi yerel bilgisayarında/ev sunucusunda kolayca çalıştırılabilir olmalıdır.

---

## 6. Geliştirme Yol Haritası (Fazlandırma)

| Faz | Kapsam | Temel Çıktı |
| :--- | :--- | :--- |
| **Faz 1: MVP (Temel Takip)** | Veri çekme servisi (BIST, NASDAQ, Döviz, Altın), OHLCV veritabanı, Lightweight Charts ile temel mum grafiği ve tek izleme listesi. | Çalışan, temel fiyatları ve grafikleri gösteren web uygulaması. |
| **Faz 2: Analiz ve Alarmlar** | SMA/EMA/RSI/MACD indikatörleri, kalıcı çizim araçları, Telegram Bot fiyat alarmları, USD/Altın bazlı grafik dönüşümü. | Günlük aktif kullanıma hazır kişisel TradingView alternatifi. |
| **Faz 3: Portföy ve Zenginleştirme** | Maliyet/kâr-zarar takibi, çoklu ekran (split-screen), KAP/haber akışı, mobil PWA optimizasyonu. | Tam kapsamlı kişisel finans ve piyasa terminali. |