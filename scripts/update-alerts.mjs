import fs from 'node:fs/promises';
import crypto from 'node:crypto';

const ALERTS_FILE = './alerts.json';

// أضف هنا روابط RSS أو واجهات JSON الرسمية متى توفرت لديك
const FEEDS = [
  // مثال:
  // {
  //   mode: 'sea',
  //   carrier: 'خطوط النقل البحري',
  //   route: 'VLC / ALC ⇄ ALG',
  //   url: 'https://example.com/rss.xml'
  // }
];

const KEYWORDS = [
  'alicante', 'valencia', 'albacete', 'murcia', 'argel', 'oran', 'orán',
  'constantine', 'baleària', 'balearia', 'air algérie', 'air algerie',
  'promo', 'promoción', 'descuento', 'oferta', 'horario', 'retraso',
  'cancel', 'تخفيض', 'عرض', 'موعد', 'تعديل', 'إلغاء'
];

function makeId(seed) {
  return 'alt-' + crypto.createHash('sha1').update(seed).digest('hex').slice(0, 10);
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function isRelevant(text) {
  const lower = (text || '').toLowerCase();
  return KEYWORDS.some((k) => lower.includes(k));
}

function detectType(text) {
  const lower = (text || '').toLowerCase();
  if (/(promo|descuento|oferta|تخفيض|عرض)/i.test(lower)) return 'promo';
  return 'schedule';
}

function extractTag(block, tag) {
  const regex = new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i');
  const match = block.match(regex);
  return match ? match[1].replace(/<[^>]+>/g, '').trim() : '';
}

async function fetchRssItems(feed) {
  const res = await fetch(feed.url, { headers: { 'User-Agent': 'AbaraAlertsBot/1.0' } });
  if (!res.ok) return [];
  const xml = await res.text();
  const items = xml.match(/<item[\s\S]*?<\/item>/gi) || [];

  const parsed = [];
  for (const raw of items) {
    const title = extractTag(raw, 'title');
    const summary = extractTag(raw, 'description').slice(0, 240);
    const link = extractTag(raw, 'link');
    const combined = `${title} ${summary}`;

    if (!title || !isRelevant(combined)) continue;

    const type = detectType(combined);
    const validUntilDate = new Date();
    validUntilDate.setDate(validUntilDate.getDate() + 14);

    parsed.push({
      id: makeId(link || title),
      mode: feed.mode,
      type,
      carrier: feed.carrier,
      route: feed.route,
      title,
      summary: summary || 'تحديث وارد من المصدر الرسمي.',
      validUntil: validUntilDate.toISOString().slice(0, 10),
      updatedAt: todayISO(),
      badgeText: type === 'promo' ? 'Promoción · تخفيض' : 'تغيّر موعد',
      actionUrl: link
    });
  }
  return parsed;
}

async function main() {
  let existing = [];
  try {
    const raw = await fs.readFile(ALERTS_FILE, 'utf8');
    const json = JSON.parse(raw);
    if (Array.isArray(json)) existing = json;
  } catch {
    existing = [];
  }

  const today = todayISO();
  // الإبقاء على التنبيهات السارية فقط
  const mergedMap = new Map();
  for (const item of existing) {
    if (!item?.id) continue;
    if (item.validUntil && item.validUntil < today) continue;
    mergedMap.set(item.id, item);
  }

  // جلب المصادر الرسمية إن وُجدت
  for (const feed of FEEDS) {
    try {
      const items = await fetchRssItems(feed);
      for (const item of items) {
        if (!mergedMap.has(item.id)) {
          mergedMap.set(item.id, item);
        }
      }
    } catch (err) {
      console.warn(`تعذّر جلب المصدر ${feed.url}:`, err.message);
    }
  }

  const finalAlerts = Array.from(mergedMap.values()).sort((a, b) =>
    (b.updatedAt || '').localeCompare(a.updatedAt || '')
  );

  // حماية: لا تكتب ملفاً فارغاً إذا فشلت القراءة
  if (finalAlerts.length === 0 && existing.length > 0) {
    console.log('تم الاحتفاظ بالبيانات الحالية لعدم توفر تنبيهات جديدة.');
    return;
  }

  await fs.writeFile(ALERTS_FILE, JSON.stringify(finalAlerts, null, 2) + '\n', 'utf8');
  console.log(`تم تحديث ${ALERTS_FILE} بنجاح (${finalAlerts.length} تنبيه).`);
}

main();
