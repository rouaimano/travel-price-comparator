import fs from 'node:fs/promises';
import crypto from 'node:crypto';

const ALERTS_FILE = './alerts.json';
const REQUEST_TIMEOUT_MS = 12000;

/**
 * أنواع المصادر المدعومة:
 * 1) kind: 'rss'  -> يقرأ RSS أو Atom (XML)
 * 2) kind: 'json' -> يقرأ JSON API أو مصفوفة عناصر، ويحوّلها عبر mapItem
 *
 * mode: 'air' | 'sea' | 'land' | 'auto'  (auto = يُستنتج من نص الخبر)
 *
 * ملاحظة مهمة: لا يوجد (حسب بحثنا) RSS رسمي معلن لا لدى Baleària ولا Air Algérie ولا Algérie Ferries.
 * لذلك نستخدم Google News RSS بعبارات بحث دقيقة، فهو يلتقط أخبار هذه الشركات من المواقع التي تنشرها
 * (algerie360 وAPS وTSA والصحافة الإسبانية...). الملف يتحمّل فشل أي مصدر ويكمل مع الباقي.
 */
const gnews = (q, { hl = 'fr', gl = 'FR' } = {}) =>
  `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=${hl}&gl=${gl}&ceid=${gl}:${hl}`;

/**
 * فلتر إسبانيا ⇄ الجزائر.
 * - شركات إسبانية (Baleària, Armas, Vueling, Volotea, Iberia): يكفي ذكر الجزائر، فإسبانيا ضمنية.
 * - شركات جزائرية أو نقل داخلي (Algérie Ferries, Air Algérie, SNTF, SOGRAL, Yassir, Heetch, Alsa, Renfe):
 *   يلزم ذكر الجانبين معاً، وإلا فهو خبر محلي أو خط نحو فرنسا ويُهمل.
 */
const SPAIN_RE = /espa[ñn]a|espagne|spain|alicante|alacant|valenc|barcelon|almer[ií]a|madrid|murcia|albacete|m[aá]laga|إسبانيا|اسبانيا|أليكانتي|فالنسيا|برشلونة|مدريد|ألميريا|مورسيا/i;
const ALGERIA_RE = /argelia|alg[ée]rie|algeria|argel\b|\balger\b|\bor[aá]n\b|mostaganem|ghazaouet|annaba|constantine|b[ée]ja[iï]a|tlemcen|skikda|الجزائر|وهران|مستغانم|الغزوات|عنابة|قسنطينة|بجاية/i;

const MUST_ALGERIA = [ALGERIA_RE];
const MUST_BOTH = [SPAIN_RE, ALGERIA_RE];

const ALGERIA_TERMS = 'Argelia OR Argel OR Orán OR Algérie OR Alger OR Oran OR الجزائر';

function brandSource({ id, brand, domain, mode, carrier, route, type = 'schedule', lang = 'es', must = MUST_BOTH, ttl = 10 }) {
  const loc = lang === 'es' ? { hl: 'es', gl: 'ES' } : { hl: 'fr', gl: 'FR' };
  const who = domain ? `(${brand} OR site:${domain})` : `(${brand})`;
  return {
    id,
    kind: 'rss',
    enabled: true,
    mode,
    carrier,
    route,
    defaultType: type,
    ttlDays: ttl,
    filterByKeywords: false, // الفلترة تتم عبر must
    must,
    url: gnews(`${who} (${ALGERIA_TERMS})`, loc)
  };
}

/**
 * لا يوجد (حسب بحثنا) RSS رسمي معلن لهذه الشركات، فنستخدم Google News RSS
 * بعبارة بحث تجمع اسم الشركة أو موقعها الرسمي (site:) مع كلمات الجزائر.
 * النطاقات (domain) مكتوبة من الذاكرة ولم يُتحقق منها؛ إن كان نطاق خاطئاً فالبحث بالاسم يعمل كما هو.
 */
const SOURCES = [
  // ───────── بحر ─────────
  brandSource({ id: 'balearia',        brand: '"Baleària"',                                  domain: 'balearia.com',         mode: 'sea', carrier: 'Baleària',                route: 'VLC / BCN / ALM ⇄ ALG / ORN / MOS / GHA', lang: 'es', must: MUST_ALGERIA }),
  brandSource({ id: 'armas',           brand: '"Armas Trasmediterránea" OR "Naviera Armas"', domain: 'navieraarmas.com',     mode: 'sea', carrier: 'Armas Trasmediterránea',  route: 'ALM ⇄ ORN / GHA',                        lang: 'es', must: MUST_ALGERIA }),
  brandSource({ id: 'algerie-ferries', brand: '"Algérie Ferries"',                           domain: 'algerieferries.dz',    mode: 'sea', carrier: 'Algérie Ferries',         route: 'ALC ⇄ ORN / ALG',                        lang: 'fr' }),
  brandSource({ id: 'nouris-elbahr',   brand: '"Nouris Elbahr" OR "Madar Maritime"',          domain: null,                   mode: 'sea', carrier: 'Nouris Elbahr Ferries',   route: 'ALC ⇄ ALG / ORN',                        lang: 'fr' }),

  // ───────── جو ─────────
  brandSource({ id: 'air-algerie',     brand: '"Air Algérie"',                               domain: 'airalgerie.dz',        mode: 'air', carrier: 'Air Algérie',             route: 'ESP ⇄ ALG / ORN / CZL',  type: 'promo', lang: 'fr' }),
  brandSource({ id: 'vueling',         brand: 'Vueling',                                     domain: 'vueling.com',          mode: 'air', carrier: 'Vueling',                 route: 'BCN / ESP ⇄ ALG / ORN',  type: 'promo', lang: 'es', must: MUST_ALGERIA }),
  brandSource({ id: 'volotea',         brand: 'Volotea',                                     domain: 'volotea.com',          mode: 'air', carrier: 'Volotea',                 route: 'ESP ⇄ ALG / ORN',        type: 'promo', lang: 'es', must: MUST_ALGERIA }),
  brandSource({ id: 'iberia',          brand: 'Iberia',                                      domain: 'iberia.com',           mode: 'air', carrier: 'Iberia',                  route: 'MAD ⇄ ALG',              type: 'promo', lang: 'es', must: MUST_ALGERIA }),

  // ───────── بر (يُقبل فقط إن ارتبط الخبر برحلة إسبانيا ⇄ الجزائر) ─────────
  brandSource({ id: 'alsa',            brand: 'Alsa',                                        domain: 'alsa.es',              mode: 'land', carrier: 'Alsa',                   route: 'ESP ⇄ موانئ/مطارات الرحلات',            lang: 'es' }),
  brandSource({ id: 'renfe',           brand: 'Renfe',                                       domain: 'renfe.com',            mode: 'land', carrier: 'Renfe',                  route: 'ESP ⇄ موانئ/مطارات الرحلات',            lang: 'es' }),
  brandSource({ id: 'sntf',            brand: 'SNTF',                                        domain: 'sntf.dz',              mode: 'land', carrier: 'SNTF',                   route: 'ALG ⇄ ORN (ربط الموانئ والمطارات)',     lang: 'fr' }),
  brandSource({ id: 'sogral',          brand: 'SOGRAL',                                      domain: 'sogral.dz',            mode: 'land', carrier: 'SOGRAL',                 route: 'ALG (محطات الحافلات)',                 lang: 'fr' }),
  brandSource({ id: 'yassir',          brand: 'Yassir',                                      domain: 'yassir.com',           mode: 'land', carrier: 'Yassir',                 route: 'ALG / ORN (نقل من/إلى الميناء والمطار)', lang: 'fr' }),
  brandSource({ id: 'heetch',          brand: 'Heetch',                                      domain: 'heetch.com',           mode: 'land', carrier: 'Heetch',                 route: 'ALG / ORN (نقل من/إلى الميناء والمطار)', lang: 'fr' }),

  // ───────── صحافة عامة (خلاصات مباشرة) ─────────
  {
    // مذكورة في Feeder كخلاصة تعمل؛ لم أستطع جلبها من هنا، فأول تشغيل هو الاختبار.
    id: 'rss-tsa-algerie',
    kind: 'rss',
    enabled: true,
    mode: 'auto',
    carrier: 'TSA Algérie',
    route: '',
    defaultType: 'schedule',
    ttlDays: 7,
    must: MUST_BOTH,
    url: 'https://www.tsa-algerie.com/feed/'
  },
  {
    // مسار WordPress المعتاد لكنه غير مُتحقَّق منه → معطّل حتى تجربه.
    id: 'rss-algerie360-voyages',
    kind: 'rss',
    enabled: false,
    mode: 'auto',
    carrier: 'Algérie 360°',
    route: '',
    defaultType: 'schedule',
    ttlDays: 7,
    must: MUST_BOTH,
    url: 'https://www.algerie360.com/category/tourisme-en-algerie/feed/'
  }
];

const KEYWORDS = [
  'alicante', 'valencia', 'albacete', 'murcia', 'argel', 'oran', 'orán',
  'alger', 'valence', 'mostaganem', 'ghazaouet',
  'constantine', 'baleària', 'balearia', 'air algérie', 'air algerie',
  'algérie ferries', 'algerie ferries', 'nouris', 'madar',
  'promo', 'promoción', 'descuento', 'oferta', 'horario', 'retraso',
  'cancel', 'ferry', 'vuelo', 'bus', 'traversée', 'report', 'réduction', 'horaires',
  'تخفيض', 'عرض', 'موعد', 'تعديل', 'إلغاء'
];

function makeId(seed) {
  return 'alt-' + crypto.createHash('sha1').update(String(seed)).digest('hex').slice(0, 10);
}

function toISODate(d) {
  return d.toISOString().slice(0, 10);
}

function todayISO() {
  return toISODate(new Date());
}

function plusDaysISO(days = 14, from = new Date()) {
  const d = new Date(from);
  d.setDate(d.getDate() + Number(days || 14));
  return toISODate(d);
}

function normalizeMode(value, fallback = 'air') {
  const v = String(value || '').toLowerCase().trim();
  if (['air', 'sea', 'land'].includes(v)) return v;
  return fallback;
}

function detectMode(text, fallback = 'sea') {
  const t = String(text || '').toLowerCase();
  if (/(air alg[ée]rie|vol |vols |a[ée]roport|avion|vuelo|aeropuerto|طيران|رحلة جوية)/i.test(t)) return 'air';
  if (/(ferry|ferries|travers[ée]e|navire|bateau|port |baleària|balearia|barco|ferri|نقل بحري|باخرة)/i.test(t)) return 'sea';
  if (/(autobus|autob[uú]s|autocar|\bbus\b|train|tren|حافلة|قطار)/i.test(t)) return 'land';
  return fallback;
}

function normalizeType(value, text = '', fallback = 'schedule') {
  const v = String(value || '').toLowerCase().trim();
  if (v === 'promo' || v === 'promotion') return 'promo';
  if (v === 'schedule' || v === 'delay' || v === 'cancel') return 'schedule';
  if (/(promo|descuento|oferta|rebaja|r[ée]duction|tarif|تخفيض|عرض|خصم)/i.test(text)) return 'promo';
  return fallback;
}

function isRelevant(text) {
  const lower = String(text || '').toLowerCase();
  return KEYWORDS.some((k) => lower.includes(k));
}

function passesMust(source, text) {
  if (!Array.isArray(source.must)) return true;
  const t = String(text || '');
  return source.must.every((re) => re.test(t));
}

function stripTags(str = '') {
  return String(str)
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&') // آخر خطوة حتى لا يتحول &amp;lt; إلى <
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

function extractPubDate(block) {
  const raw =
    extractTag(block, 'pubDate') ||
    extractTag(block, 'published') ||
    extractTag(block, 'updated') ||
    extractTag(block, 'dc:date');
  const d = raw ? new Date(raw) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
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
        'User-Agent': 'AbaraAlertsBot/1.2 (+github-actions)',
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
  const textForDetect = `${title} ${summary}`;
  const fallbackMode = normalizeMode(source.mode === 'auto' ? '' : source.mode, 'sea');
  const mode =
    source.mode === 'auto' && !rawItem.mode
      ? detectMode(textForDetect, fallbackMode)
      : normalizeMode(rawItem.mode, fallbackMode);
  const type = normalizeType(rawItem.type, textForDetect, source.defaultType || 'schedule');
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

  if (blocks.length === 0) {
    throw new Error('لا توجد عناصر <item>/<entry> — ربما الرابط ليس خلاصة RSS صالحة');
  }

  const ttl = Number(source.ttlDays ?? 14);
  const results = [];
  for (const block of blocks) {
    const title = extractTag(block, 'title');
    const summary = extractTag(block, 'description') || extractTag(block, 'summary') || extractTag(block, 'content');
    const link = extractAtomLink(block) || extractTag(block, 'guid');

    if (!title) continue;
    if (!passesMust(source, `${title} ${summary}`)) continue;
    if (source.filterByKeywords !== false && !isRelevant(`${title} ${summary} ${source.route || ''}`)) {
      continue;
    }

    // لا نُبقي خبراً قديماً: العمر يُحسب من تاريخ النشر، لا من تاريخ الجلب
    const published = extractPubDate(block);
    let validUntil;
    if (published) {
      validUntil = plusDaysISO(ttl, published);
      if (validUntil < todayISO()) continue;
    }

    const record = buildAlertRecord(source, {
      id: link || title,
      title,
      summary,
      actionUrl: link,
      validUntil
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
    if (!passesMust(source, combined)) continue;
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

  // الإبقاء على التنبيهات السارية (يدوية أو سابقة)
  for (const item of existing) {
    if (!item?.id) continue;
    if (item.validUntil && item.validUntil < today) continue;
    mergedMap.set(item.id, item);
  }

  let enabledCount = 0;
  let failedCount = 0;

  for (const source of SOURCES) {
    if (source.enabled === false) continue;
    enabledCount++;

    try {
      const items =
        source.kind === 'json'
          ? await fetchJsonSource(source)
          : await fetchRssSource(source);

      for (const item of items) {
        // تحديث العنصر إن وُجد بنفس id لضمان حداثة السعر/الموعد
        mergedMap.set(item.id, item);
      }
      console.log(`المصدر [${source.id || source.url}]: جلب ${items.length} عنصر.`);
    } catch (err) {
      failedCount++;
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

  // إذا فشلت كل المصادر المفعّلة، نُظهر الفشل في GitHub Actions
  if (enabledCount > 0 && failedCount === enabledCount) {
    console.error('فشلت كل المصادر المفعّلة.');
    process.exitCode = 1;
  }
}

main();
