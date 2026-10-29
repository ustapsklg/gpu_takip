import * as cheerio from "cheerio";
import { Redis } from "@upstash/redis";
import { PRODUCTS } from "../products.js";

const redis = new Redis({
  url: process.env.KV_REST_API_URL,
  token: process.env.KV_REST_API_TOKEN,
});

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
  "Accept-Language": "tr-TR,tr;q=0.9",
  Accept: "text/html,application/xhtml+xml",
};

// "28.499,00 TL" gibi metni sayıya çevirir
function parsePrice(text) {
  const m = text.replace(/\s/g, "").match(/([\d.]+,\d{2}|[\d.]+)/);
  if (!m) return null;
  const n = parseFloat(m[1].replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

// Bir ürünün tüm tekliflerini (yeni + Warehouse) çeker
async function fetchOffers(asin) {
  const url = `https://www.amazon.com.tr/gp/offer-listing/${asin}?aod=1`;
  const res = await fetch(url, { headers: HEADERS });
  const html = await res.text();

  if (res.status !== 200 || /captcha|robot/i.test(html)) {
    throw new Error(`Amazon engelledi veya hata verdi (HTTP ${res.status})`);
  }

  const $ = cheerio.load(html);
  const offers = [];

  $("#aod-offer, .aod-offer").each((_, el) => {
    const $el = $(el);
    const priceText = $el.find(".a-price .a-offscreen").first().text();
    const price = parsePrice(priceText);
    if (price === null) return;

    const condition = $el.find("#aod-offer-heading, .aod-offer-heading").text().replace(/\s+/g, " ").trim();
    const seller = $el.find("#aod-offer-soldBy a, .aod-offer-soldBy a").first().text().trim();
    const shipsFrom = $el.find("#aod-offer-shipsFrom .a-fixed-left-grid-col.a-col-right, .aod-offer-shipsFrom").text().replace(/\s+/g, " ").trim();

    offers.push({ price, condition, seller, shipsFrom });
  });

  return offers;
}

async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: false }),
  });
}

export default async function handler(req, res) {
  // Basit yetkilendirme: Vercel cron otomatik olarak Authorization başlığı ekler
  if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: "yetkisiz" });
  }

  const results = [];

  for (const p of PRODUCTS) {
    if (!p.asin || p.asin.startsWith("BURAYA")) continue;

    try {
      const offers = await fetchOffers(p.asin);
      const cheap = offers.filter((o) => o.price <= p.target);

      for (const o of cheap) {
        // Aynı teklif için tekrar mesaj atmamak: ASIN + fiyat + satıcı + durum
        const key = `notified:${p.asin}:${o.price}:${o.seller}:${o.condition}`;
        const already = await redis.get(key);
        if (already) continue;

        await redis.set(key, "1", { ex: 60 * 60 * 24 }); // 24 saat sessiz kal

        const isUsed = /kullanılmış|ikinci|warehouse|iyi|çok iyi|kabul edilebilir/i.test(o.condition + o.seller);
        await sendTelegram(
          `🔥 ${p.name} hedefin altında!\n` +
            `Fiyat: ${o.price.toLocaleString("tr-TR")} TL (hedef: ${p.target.toLocaleString("tr-TR")} TL)\n` +
            `Durum: ${o.condition || "Yeni"}${isUsed ? " (ikinci el/Warehouse)" : ""}\n` +
            `Satıcı: ${o.seller || "?"}\n` +
            `https://www.amazon.com.tr/dp/${p.asin}`
        );
      }

      results.push({ name: p.name, offers: offers.length, cheap: cheap.length });
    } catch (err) {
      results.push({ name: p.name, error: err.message });

      // Engelleme olursa günde en fazla bir kez haber ver
      const errKey = `error:${p.asin}`;
      if (!(await redis.get(errKey))) {
        await redis.set(errKey, "1", { ex: 60 * 60 * 6 });
        await sendTelegram(`⚠️ ${p.name} kontrol edilemedi: ${err.message}`);
      }
    }

    // Ürünler arası kısa bekleme (bot gibi görünmemek için)
    await new Promise((r) => setTimeout(r, 1500 + Math.random() * 2000));
  }

  res.status(200).json({ ok: true, results });
}
