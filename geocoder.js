/**
 * Геокодер «Соточки» для Губахи и окрестностей.
 * 1) Локальный справочник города — координаты из OpenStreetMap.
 * 2) Фолбэк на публичный Nominatim (OpenStreetMap) с рамкой по Губахинскому округу.
 *
 * Внимание: Nominatim ограничивает частоту (~1 запрос/сек) и требует User-Agent.
 * Для боевого режима — собственный инстанс Nominatim или Яндекс-геокодер.
 */
const CITY_CENTER = { name: 'Губаха', lat: 58.842407, lon: 57.555058 };

const VIEWBOX = '57.30,58.96,57.85,58.72';       // рамка Губахи (по умолчанию)
const KRAI_VIEWBOX = '55.6,61.1,60.9,51.1';       // рамка всего Пермского края

// города и посёлки края: если в запросе упомянут один из них — ищем по всему краю
const KRAI_CITIES = [
  'кизел', 'александровск', 'всеволодо-вильва', 'яйва', 'губаха', 'гремячинск', 'усьва',
  'чусовой', 'лысьва', 'кунгур', 'пермь', 'березники', 'соликамск', 'горнозаводск',
  'добрянка', 'половинка', 'коспаш', 'шумихинский', 'нагорнский', 'узкой', 'губаха-4',
];

function detectKraiCity(q) {
  for (const c of KRAI_CITIES) {
    if (q.includes(c)) return c;
  }
  return null;
}

const PLACES = [
  { title: 'Автостанция Губаха', address: 'проспект Ленина, 54', lat: 58.8313289, lon: 57.5587044, keys: ['автостанция', 'автовокзал', 'автобус', 'вокзал'] },
  { title: 'Городская больница', address: 'улица Суворова, 3', lat: 58.8476312, lon: 57.5454120, keys: ['больница', 'поликлиника', 'горбольница'] },
  { title: 'Администрация Губахинского округа', address: 'улица Суворова, 5', lat: 58.8373979, lon: 57.5445182, keys: ['администрация', 'мэрия'] },
  { title: 'Парк им. Гагарина', address: 'улица Жданова', lat: 58.8329422, lon: 57.5624836, keys: ['парк', 'гагарин'] },
  { title: 'ТЦ «Галеон»', address: 'улица Дегтярёва, 3А', lat: 58.8353084, lon: 57.5493074, keys: ['тц', 'галеон', 'торговый центр'] },
  { title: 'ТЦ «Армада»', address: 'проспект Ленина, 44А', lat: 58.8375002, lon: 57.5554816, keys: ['тц', 'армада', 'торговый центр'] },
  { title: 'Проспект Ленина (центр)', address: 'Новая Губаха', lat: 58.8373361, lon: 57.5543966, keys: ['ленина', 'центр'] },
  { title: 'Улица Кирова', address: 'Новая Губаха', lat: 58.8334893, lon: 57.5489571, keys: ['кирова'] },
  { title: 'Улица Дегтярёва', address: 'Новая Губаха', lat: 58.8362228, lon: 57.5503923, keys: ['дегтяр', 'дегтярев'] },
  { title: 'Улица Орджоникидзе', address: 'Новая Губаха', lat: 58.8396812, lon: 57.5509619, keys: ['орджоникидзе'] },
  { title: 'Улица Космонавтов', address: 'Новая Губаха', lat: 58.8349991, lon: 57.5523493, keys: ['космонавтов'] },
  { title: 'Улица Суворова', address: 'Новая Губаха', lat: 58.8476312, lon: 57.5454120, keys: ['суворова'] },
  { title: 'Улица Заводская (Метафракс)', address: 'Губаха', lat: 58.9053442, lon: 57.5682736, keys: ['заводская', 'метафракс'] },
  { title: 'Улица Мира (Углеуральский)', address: 'посёлок Северный, Углеуральский', lat: 58.9229540, lon: 57.5747762, keys: ['мира', 'северный', 'углеуральский'] },
  { title: 'Центр Губахи', address: 'Губаха', lat: CITY_CENTER.lat, lon: CITY_CENTER.lon, keys: ['центр города', 'центр'] },
  // --- направления прайса за пределами города (цена берётся из прайса, координаты — для расчёта расстояния) ---
  { title: 'Кизел', address: 'Кизеловский округ', lat: 59.0493, lon: 57.6535, keys: ['кизел'] },
  { title: 'Александровск', address: 'Пермский край', lat: 59.1618, lon: 57.5856, keys: ['александровск'] },
  { title: 'Гремячинск', address: 'Пермский край', lat: 58.2383, lon: 57.6873, keys: ['гремячинск'] },
  { title: 'Чусовой', address: 'Пермский край', lat: 58.3133, lon: 57.8191, keys: ['чусовой', 'городки'] },
  { title: 'Лысьва', address: 'Пермский край', lat: 58.1350, lon: 57.8070, keys: ['лысьва'] },
  { title: 'Кунгур', address: 'Пермский край', lat: 57.4292, lon: 56.9447, keys: ['кунгур'] },
  { title: 'Пермь', address: 'Пермский край', lat: 58.0105, lon: 56.2502, keys: ['пермь', 'аэропорт'] },
  { title: 'Березники', address: 'Пермский край', lat: 59.4092, lon: 56.7942, keys: ['березники'] },
  { title: 'Соликамск', address: 'Пермский край', lat: 59.6461, lon: 56.7738, keys: ['соликамск'] },
  { title: 'Горнозаводск', address: 'Пермский край', lat: 58.3953, lon: 58.3488, keys: ['горнозаводск'] },
  { title: 'Добрянка', address: 'Пермский край', lat: 58.5496, lon: 56.3947, keys: ['добрянка', 'полазна'] },
  { title: 'Яйва', address: 'Пермский край', lat: 59.4937, lon: 57.2717, keys: ['яйва'] },
  { title: 'Шумихинский', address: 'Губахинский округ', lat: 58.9077, lon: 57.4185, keys: ['шумихинский', 'шумиха'] },
  { title: 'Углеуральский (Северный)', address: 'Губахинский округ', lat: 58.9229, lon: 57.5747, keys: ['углеуральский', 'северный'] },
  { title: 'Центральный Коспаш', address: 'Кизеловский округ', lat: 59.0463, lon: 57.7720, keys: ['центральный коспаш', 'коспаш'] },
  { title: 'Коспаш', address: 'Кизеловский округ', lat: 59.1313, lon: 57.7858, keys: ['коспаш'] },
  { title: 'Нагорнский', address: 'Губахинский округ', lat: 58.8736, lon: 57.4999, keys: ['нагорнский'] },
  { title: 'Усьва', address: 'Гремячинский округ', lat: 58.3212, lon: 57.5741, keys: ['усьва'] },
  { title: 'Улица Северная', address: 'Новая Губаха', lat: 58.8367344, lon: 57.5658480, keys: ['северная'] },
  { title: 'Улица Первомайская', address: 'Губаха', lat: 58.8725993, lon: 57.5998863, keys: ['первомайская'] },
  { title: 'Улица Советская', address: 'Новая Губаха', lat: 58.8442564, lon: 57.5644369, keys: ['советская'] },
  { title: 'Улица Циолковского', address: 'Новая Губаха', lat: 58.8402054, lon: 57.5485010, keys: ['циолковского'] },
  { title: 'Улица Жданова', address: 'Новая Губаха', lat: 58.8379974, lon: 57.5606111, keys: ['жданова'] },
  { title: 'Улица Уральская', address: 'Губаха', lat: 58.8646726, lon: 57.6090489, keys: ['уральская'] },
  { title: 'Улица Строителей', address: 'Новая Губаха', lat: 58.83989, lon: 57.54590, keys: ['строителей'] },
  { title: 'Улица Молодёжная', address: 'Новая Губаха', lat: 58.82810, lon: 57.56650, keys: ['молодежная', 'молодёжная'] },
  { title: 'Улица Восточная', address: 'Новая Губаха', lat: 58.83012, lon: 57.56131, keys: ['восточная'] },
  { title: 'Улица Горная', address: 'Новая Губаха', lat: 58.82958, lon: 57.56674, keys: ['горная'] },
  { title: 'Улица Пионерская', address: 'снт Заречное, Губаха', lat: 58.86182, lon: 57.61706, keys: ['пионерская'] },
  { title: 'Улица Коммунистическая', address: 'Новая Губаха', lat: 58.84163, lon: 57.56020, keys: ['коммунистическая'] },
  { title: 'Улица Дзержинского', address: 'Новая Губаха', lat: 58.84380, lon: 57.54741, keys: ['дзержинского'] },
  { title: 'Проспект Свердлова', address: 'Новая Губаха', lat: 58.82777, lon: 57.55147, keys: ['свердлова'] },
  { title: 'Октябрьский проспект', address: 'Новая Губаха', lat: 58.82905, lon: 57.56815, keys: ['октябрьский'] },
  { title: 'Детская поликлиника', address: 'улица Дегтярёва, 1', lat: 58.83505, lon: 57.54738, keys: ['детская', 'поликлиника'] },
  { title: 'Пожарная часть № 063', address: 'улица Коммунистическая, 11', lat: 58.84252, lon: 57.55600, keys: ['пожарная', 'пожарка', 'мчс'] },
  { title: 'Почта России', address: 'улица Орджоникидзе', lat: 58.83892, lon: 57.54627, keys: ['почта', 'почта россии'] },
  { title: 'Магазин «Монетка»', address: 'улица Космонавтов', lat: 58.83520, lon: 57.55456, keys: ['монетка', 'универсам'] },
  { title: 'Пятёрочка', address: 'Октябрьский проспект, 9Б', lat: 58.82790, lon: 57.55292, keys: ['пятерочка', 'пятёрочка'] },
  { title: 'Магнит', address: 'проспект Свердлова, 8Г', lat: 58.82593, lon: 57.55339, keys: ['магнит', 'супермаркет'] },
  { title: 'Магазин «Перекрёсток»', address: 'проспект Свердлова, 4Г', lat: 58.82623, lon: 57.54906, keys: ['перекресток', 'перекрёсток', 'супермаркет'] },
  { title: 'Музей', address: 'улица Орджоникидзе, 8', lat: 58.83929, lon: 57.54796, keys: ['музей', 'краеведческий'] },
  { title: 'Школа № 20', address: 'улица Дегтярёва', lat: 58.83868, lon: 57.55897, keys: ['школа', 'учебное'] },
  { title: 'Аптека', address: 'проспект Ленина', lat: 58.83151, lon: 57.55708, keys: ['аптека', 'аптека от склада'] },
  { title: 'Посёлок Углеуральский', address: 'Губахинский округ', lat: 58.91443, lon: 57.57096, keys: ['углеуральский', 'губаха-3'] },
];

// --- нормализация текста ---
function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/пр-?т\b/g, 'проспект')
    .replace(/\bпр\.?\b/g, 'проспект')
    .replace(/\bул\.?\b/g, 'улица')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// --- локальный справочник ---
function searchLocal(query) {
  const q = normalize(query);
  if (!q) return [];
  const tokens = q.split(' ').filter((t) => t.length > 1);
  const results = [];
  for (const p of PLACES) {
    const hay = normalize(p.title + ' ' + p.address + ' ' + (p.keys || []).join(' '));
    // Все токены запроса должны найтись — иначе «улица Рекордная» вернёт весь город
    if (!tokens.every((t) => hay.includes(t))) continue;
    const inTitle = tokens.filter((t) => normalize(p.title).includes(t)).length;
    results.push({
      title: p.title,
      address: p.address + ', Губаха',
      lat: p.lat, lon: p.lon,
      source: 'справочник Губахи',
      score: inTitle * 2 + (tokens.length - inTitle),
    });
  }
  return results.sort((a, b) => b.score - a.score);
}

// --- внешний Nominatim ---
async function searchExternal(query) {
  const q = String(query || '').trim();
  if (!q) return [];
  const nq = normalize(q);

  // упомянут город края — ищем по всему краю, город ставим первым словом
  // (Nominatim лучше распознаёт запросы вида «Кизел, улица Ленина»)
  const city = detectKraiCity(nq);
  let qExt, viewbox;
  if (city) {
    const idx = nq.indexOf(city);
    if (idx === 0) {
      // город уже первым словом (или это часть названия, как «Кизел-Городская») — не переставляем
      qExt = q + ', Пермский край';
    } else {
      const rest = (nq.slice(0, idx).trim() + ' ' + nq.slice(idx + city.length).trim()).replace(/\s+/g, ' ').trim();
      qExt = (city + (rest ? ', ' + rest : '') + ', Пермский край').trim();
    }
    viewbox = KRAI_VIEWBOX;
  } else {
    qExt = q + ', Губаха, Пермский край';
    viewbox = VIEWBOX;
  }

  const url = `https://nominatim.openstreetmap.org/search?` +
    `q=${encodeURIComponent(qExt)}&format=json&limit=5&viewbox=${viewbox}&bounded=1&addressdetails=1`;
  const fetchOnce = async () => {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'SotochkaPrototype/0.3 (mini app taxi)' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const list = await res.json();
    return list.map((r) => ({
      title: r.name || (r.display_name || '').split(',')[0],
      address: r.display_name,
      lat: +r.lat, lon: +r.lon,
      source: 'OpenStreetMap (Nominatim)',
      score: 1,
    }));
  };
  let out = await fetchOnce();
  if (!out.length) {
    await new Promise((r) => setTimeout(r, 1200));
    out = await fetchOnce();
  }
  return out;
}

// «58.01, 56.23» или «58.01 56.23» — точка по координатам (любое место края)
function searchCoordinates(query) {
  const m = String(query || '').trim().match(/^(\d{1,2}[.,]\d{4,6})[\s,;]+(\d{1,3}[.,]\d{4,6})$/);
  if (!m) return [];
  const lat = parseFloat(m[1].replace(',', '.'));
  const lon = parseFloat(m[2].replace(',', '.'));
  if (!(lat >= 50 && lat <= 62) || !(lon >= 54 && lon <= 62)) return [];
  return [{
    title: 'Точка на карте',
    address: `${m[1]}${','} ${m[2]} · Пермский край`,
    lat, lon,
    source: 'координаты',
    score: 5,
  }];
}

function distanceKm(a, b) {
  return Math.hypot((a.lat - b.lat) * 111, (a.lon - b.lon) * 111 * Math.cos((a.lat * Math.PI) / 180));
}

// --- общий поиск: справочник + внешний, с дедупликацией ---
const cache = new Map();
const TTL = 10 * 60 * 1000;

async function search(query) {
  const q = normalize(query);
  if (!q) return [];
  const cached = cache.get(q);
  if (cached && Date.now() - cached.ts < TTL) return cached.results;

  const coords = searchCoordinates(query);
  if (coords.length) return coords;
  const local = searchLocal(query);
  let external = [];
  try {
    external = await searchExternal(query);
  } catch (e) {
    // без интернета остаются результаты справочника
  }
  const merged = [...local];
  for (const e of external) {
    if (!merged.some((l) => distanceKm(l, e) < 0.15)) merged.push(e);
  }
  let results = merged.slice(0, 8);
  if (!results.length) {
    // пользователь написал и улицу, и город — даже если улицы нет в OSM, покажем город
    results = searchLocal(query.split(/\s+/)[0]);
  }
  cache.set(q, { ts: Date.now(), results });
  return results;
}

async function resolve(query) {
  const list = await search(query);
  return list[0] || null;
}

module.exports = { search, resolve, searchLocal, CITY_CENTER };
