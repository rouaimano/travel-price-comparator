import fs from 'node:fs/promises';
import crypto from 'node:crypto';

const ALERTS_FILE = './alerts.json';
const REQUEST_TIMEOUT_MS = 12000;

/**
 * مصادر التحديث (RSS / Atom / JSON API)
 * ملاحظة: هذه خلاصات أخبار وتنبيهات عامة وليست أسعار تذاكر أو حجوزات فورية؛
 * أبقِ filterByKeywords: true لتقليل الضجيج في لوحة «عَبَرَ».
 */
const SOURCES = [
  {
    id: 'avherald-rss',
    kind: 'rss',
    enabled: true,
    mode: 'air',
    carrier: 'Aviation Feed',
    route: 'Europe / Mediterranean',
    defaultType: 'schedule',
    ttlDays: 5,
    filterByKeywords: true,
    url: 'https://avherald.com/xml/rss.xml'
  },
  {
    id: 'euronews-travel-rss',
    kind: 'rss',
    enabled: true,
    mode: 'air',
    carrier: 'Travel News',
    route: 'Spain ⇄ Algeria / Med',
    defaultType: 'promo',
    ttlDays: 7,
    filterByKeywords: true,
    url: 'https://www.euronews.com/rss?level=vertical&name=travel'
  },
  {
    id: 'dgt-revista-rss',
    kind: 'rss',
    enabled: false,
    mode: 'land',
    carrier: 'DGT · Seguridad Vial',
    route: 'Carreteras España',
    defaultType: 'schedule',
    ttlDays: 7,
    filterByKeywords: true,
    url: 'https://revista.dgt.es/es/rss/'
  }
];

const KEYWORDS = [
  'alicante', 'valencia', 'albacete', 'murcia', 'spain', 'españa',
  'argel', 'algeria', 'oran', 'orán', 'constantine', 'mediterranean',
  'baleària', 'balearia', 'air algérie', 'air algerie',
  'promo', 'promoción', 'descuento', 'oferta', 'horario', 'retraso',
  'cancel', 'ferry', 'flight', 'vuelo', 'bus', 'port', 'rail',
  'تخفيض', 'عرض', 'موعد', 'تعديل', 'إلغاء'
];

function makeId(seed) {
  return 'alt-' + crypto.createHash('sha1').update(String(seed)).digest('hex').slice(0, 10);
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function plusDaysISO(days = 14) {
  const d = new Date();
  d.setDate(d.getDate() + Number(days || 14));
  return d.toISOString().slice(0, 10);
}

function normalizeMode(value, fallback = 'air') {
  const v = String(value || '').toLowerCase().trim();
  if (['air', 'sea', 'land'].includes(v)) return v;
  return fallback;
}

function normalizeType(value, text = '', fallback = 'schedule') {
  const v = String(value || '').toLowerCase().trim();
  if (v === 'promo' || v === 'promotion') return 'promo';
  if (v === 'schedule' || v === 'delay' || v === 'cancel') return 'schedule';
  if (/(promo|descuento|oferta|rebaja|تخفيض|عرض|خصم)/i.test(text)) return 'promo';
  return fallback;
}

function isRelevant(text) {
  const lower = String(text || '').toLowerCase();
  return KEYWORDS.some((k) => lower.includes(k));
}

function stripTags(str = '') {
  return String(str)
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(block, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? stripTags(m[1]) : '';
}

function extractAtomLink(block) {
  const hrefMatch = block.match(/<link[^>]*href=["']([^"']+)["'][^>]*>/i);
  if (hrefMatch) return hrefMatch[1].trim();
  return extractTag(block, 'link');
}

function getByPath(obj, pathStr) {
  if (!pathStr) return obj;
  return pathStr.split('.').reduce((acc, key) => (acc && acc[key] !== undefined ? acc[key] : undefined), obj);
}

async function fetchWithTimeout(url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'AbaraAlertsBot/1.1 (+github-actions)',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, application/json, text/plain',
        ...headers
      }
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

function buildAlertRecord(source, rawItem) {
  const title = stripTags(rawItem.title || '');
  if (!title) return null;

  const summary = stripTags(rawItem.summary || '').slice(0, 260) || 'تحديث وارد من المصدر الرسمي.';
  const mode = normalizeMode(rawItem.mode, source.mode);
  const type = normalizeType(rawItem.type, `${title} ${summary}`, source.defaultType || 'schedule');
  const route = stripTags(rawItem.route || source.route || '');
  const carrier = stripTags(rawItem.carrier || source.carrier || 'مصدر رسمي');
  const actionUrl = String(rawItem.actionUrl || '').trim();

  const seed = rawItem.id || actionUrl || `${source.id || source.url}|${title}|${route}`;
  const id = String(rawItem.id || '').startsWith('alt-') ? String(rawItem.id) : makeId(seed);

  const validUntil = /^\d{4}-\d{2}-\d{2}$/.test(String(rawItem.validUntil || ''))
    ? String(rawItem.validUntil)
    : plusDaysISO(source.ttlDays ?? 14);

  return {
    id,
    mode,
    type,
    carrier,
    route,
    title,
    summary,
    validUntil,
    updatedAt: todayISO(),
    badgeText: rawItem.badgeText || (type === 'promo' ? 'Promoción · تخفيض' : 'تغيّر موعد'),
    actionUrl
  };
}

async function fetchRssSource(source) {
  const res = await fetchWithTimeout(source.url, source.headers);
  const xml = await res.text();
  const blocks = [
    ...(xml.match(/<item[\s\S]*?<\/item>/gi) || []),
    ...(xml.match(/<entry[\s\S]*?<\/entry>/gi) || [])
  ];

  const results = [];
  for (const block of blocks) {
    const title = extractTag(block, 'title');
    const summary = extractTag(block, 'description') || extractTag(block, 'summary') || extractTag(block, 'content');
    const link = extractAtomLink(block) || extractTag(block, 'guid');

    if (!title) continue;
    if (source.filterByKeywords !== false && !isRelevant(`${title} ${summary} ${source.route || ''}`)) {
      continue;
    }

    const record = buildAlertRecord(source, {
      id: link || title,
      title,
      summary,
      actionUrl: link
    });
    if (record) results.push(record);
  }
  return results;
}

async function fetchJsonSource(source) {
  const res = await fetchWithTimeout(source.url, source.headers);
  const payload = await res.json();
  const candidate = getByPath(payload, source.itemsPath);
  const list = Array.isArray(candidate) ? candidate : Array.isArray(payload) ? payload : [];

  const results = [];
  for (const raw of list) {
    const mapped = typeof source.mapItem === 'function' ? source.mapItem(raw) : raw;
    if (!mapped) continue;

    const combined = `${mapped.title || ''} ${mapped.summary || ''} ${mapped.route || ''}`;
    if (source.filterByKeywords !== false && !isRelevant(combined)) {
      continue;
    }

    const record = buildAlertRecord(source, mapped);
    if (record) results.push(record);
  }
  return results;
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
  const mergedMap = new Map();

  for (const item of existing) {
    if (!item?.id) continue;
    if (item.validUntil && item.validUntil < today) continue;
    mergedMap.set(item.id, item);
  }

  for (const source of SOURCES) {
    if (source.enabled === false) continue;

    try {
      const items =
        source.kind === 'json'
          ? await fetchJsonSource(source)
          : await fetchRssSource(source);

      for (const item of items) {
        mergedMap.set(item.id, item);
      }
      console.log(`المصدر [${source.id || source.url}]: جلب ${items.length} عنصر.`);
    } catch (err) {
      console.warn(`تعذّر جلب المصدر [${source.id || source.url}]:`, err.message);
    }
  }

  const finalAlerts = Array.from(mergedMap.values()).sort((a, b) =>
    (b.updatedAt || '').localeCompare(a.updatedAt || '')
  );

  if (finalAlerts.length === 0 && existing.length > 0) {
    console.log('تم الاحتفاظ بالبيانات الحالية لعدم توفر تنبيهات سارية.');
    return;
  }

  await fs.writeFile(ALERTS_FILE, JSON.stringify(finalAlerts, null, 2) + '\n', 'utf8');
  console.log(`تم حفظ ${ALERTS_FILE} (${finalAlerts.length} تنبيه).`);
}

main();
