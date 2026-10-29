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

function parsePrice(text) {
  const m = text.replace(/\s/g, "").match(/([\d.]+,\d{2}|[\d.]+)/);
  if (!m) return null;
  const n = parseFloat(m[1].replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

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
    offers.push({ price, condition, seller });
  });

  return offers;
}

async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
}

async function checkProduct(p) {
  try {
    const offers = await fetchOffers(p.asin);
    const cheap = offers.filter((o) => o.price <= p.target);

    for (const o of cheap) {
      const key = `notified:${p.asin}:${o.price}:${o.seller}:${o.condition}`;
      if (await redis.get(key)) continue;
      await redis.set(key, "1", { ex: 60 * 60 * 24 });

      const isUsed = /kullanılmış|ikinci|warehouse|iyi|çok iyi|kabul edilebilir/i.test(o.condition + o.seller);
      await sendTelegram(
        `🔥 ${p.name} hedefin altında!\n` +
          `Fiyat: ${o.price.toLocaleString("tr-TR")} TL (hedef: ${p.target.toLocaleString("tr-TR")} TL)\n` +
          `Durum: ${o.condition || "Yeni"}${isUsed ? " (ikinci el/Warehouse)" : ""}\n` +
          `Satıcı: ${o.seller || "?"}\n` +
          `https://www.amazon.com.tr/dp/${p.asin}`
      );
    }
    return { name: p.name, offers: offers.length, cheap: cheap.length };
  } catch (err) {
    const errKey = `error:${p.asin}`;
    if (!(await redis.get(errKey))) {
      await redis.set(errKey, "1", { ex: 60 * 60 * 6 });
      await sendTelegram(`⚠️ ${p.name} kontrol edilemedi: ${err.message}`);
    }
    return { name: p.name, error: err.message };
  }
}

export default async function handler(req, res) {
  if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: "yetkisiz" });
  }

  const list = PRODUCTS.filter((p) => p.asin && !p.asin.startsWith("BURAYA"));
  const results = [];

  // 5'erli gruplar halinde kontrol et
  for (let i = 0; i < list.length; i += 5) {
    const group = list.slice(i, i + 5);
    results.push(...(await Promise.all(group.map(checkProduct))));
    await new Promise((r) => setTimeout(r, 1000));
  }

  res.status(200).json({ ok: true, results });
}
