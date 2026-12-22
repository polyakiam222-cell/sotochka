/**
 * Прайс «Соточки»: фиксированные цены на популярные направления
 * и правила (обрат, заезды, ожидание). Все цены в рублях.
 */
const PRICING = {
  CITY_DAY: 150,          // по городу, день (6:00–22:00)
  CITY_NIGHT: 200,        // по городу, ночь (22:00–6:00)
  CITY_ROUND_DAY: 250,    // по городу с обратом, день
  CITY_ROUND_NIGHT: 300,  // по городу с обратом, ночь
  ROUND_TRIP_PCT: 50,     // поездка с обратом — +50% от стоимости
  STOP_FEE: 30,           // заезд (каждая точка без ожидания)
  WAIT_FREE_MIN: 5,       // ожидание бесплатно, мин
  WAIT_PER_MIN: 10,       // ожидание, ₽ за минуту сверх бесплатных
};

// зона: city — внутри Губахи, out — пригород/межгород, industrial — промзоны и СНТ
const DESTINATIONS = [
  // --- особые точки в Губахе ---
  { name: 'Кладбище (Губаха)', zone: 'city', day: 200, night: 200, aliases: ['кладбище губаха', 'кладбище', 'новое кладбище'] },
  { name: 'Ж.Д. Вокзал', zone: 'city', day: 250, night: 300, aliases: ['ж д вокзал', 'вокзал', 'железнодорожный вокзал', 'ж д станция губаха', 'станция губаха'] },
  { name: 'Водокачка', zone: 'city', day: 250, night: 300, aliases: ['водокачка'] },
  { name: 'Гора Крестовая', zone: 'city', day: 450, night: 550, aliases: ['гора крестовая', 'крестовая', 'г крестовая'] },
  { name: 'Монблан', zone: 'city', day: 300, night: 400, aliases: ['монблан'] },

  // --- пригород и межгород ---
  { name: 'Чайка', zone: 'out', day: 200, night: 250, aliases: ['чайка', 'пос чайка', 'чайка губаха'] },
  { name: 'Нагорнский', zone: 'out', day: 300, night: 350, aliases: ['нагорнский', 'п нагорнский', 'нагорнский губаха'] },
  { name: 'Леспромхоз', zone: 'out', day: 330, night: 350, aliases: ['леспромхоз'] },
  { name: 'Горняк', zone: 'out', day: 350, night: 400, aliases: ['горняк', 'пос горняк'] },
  { name: 'Берёзка', zone: 'out', day: 350, night: 400, aliases: ['березка', 'березка снт', 'б березка'] },
  { name: 'Виктория', zone: 'out', day: 350, night: 400, aliases: ['виктория', 'снт виктория'] },
  { name: 'Каменный город', zone: 'out', day: 700, night: 800, aliases: ['каменный город', 'каменный городок'] },
  { name: 'Шумихинский', zone: 'out', day: 900, night: 1300, aliases: ['шумихинский', 'шумиха', 'п шумихинский'] },
  { name: 'Юбилейный', zone: 'out', day: 1300, night: 1900, aliases: ['юбилейный', 'п юбилейный'] },
  { name: 'Усьва (до моста)', zone: 'out', day: 600, night: 700, aliases: ['усьва до моста', 'усьва мост'] },
  { name: 'Усьва (посёлок)', zone: 'out', day: 700, night: 800, aliases: ['усьва поселок', 'усьва', 'п усьва'] },
  { name: 'Усьва пороги', zone: 'out', day: 1200, night: 1400, aliases: ['усьва пороги', 'усьвинские пороги'] },
  { name: 'Гремячинск', zone: 'out', day: 1400, night: 1700, aliases: ['гремячинск', 'гремячинск'] },
  { name: 'Горнозаводск', zone: 'out', day: 3200, night: 3800, aliases: ['горнозаводск'] },
  { name: 'Чусовой', zone: 'out', day: 2700, night: 3200, aliases: ['чусовой', 'г чусовой'] },
  { name: 'Чусовой (новый город)', zone: 'out', day: 2900, night: 3300, aliases: ['чусовой новый город', 'новый город чусовой'] },
  { name: 'Лысьва', zone: 'out', day: 3300, night: 3700, aliases: ['лысьва'] },
  { name: 'Кунгур', zone: 'out', day: 7000, night: 8000, aliases: ['кунгур'] },
  { name: 'Чусовские городки', zone: 'out', day: 4000, night: 4700, aliases: ['чусовские городки', 'городки'] },
  { name: 'Полазна', zone: 'out', day: 6000, night: 7000, aliases: ['полазна', 'полазна добрянка'] },
  { name: 'Добрянка', zone: 'out', day: 6500, night: 7500, aliases: ['добрянка'] },
  { name: 'Пермь', zone: 'out', day: 7000, night: 8000, aliases: ['пермь', 'г пермь'] },
  { name: 'Аэропорт Пермь', zone: 'out', day: 8000, night: 9000, aliases: ['аэропорт пермь', 'аэропорт болшое савино', 'большое савино', 'аэропорт'] },

  // --- промзоны, посёлки и СНТ ---
  { name: 'АТП', zone: 'industrial', day: 200, night: 250, aliases: ['атп'] },
  { name: 'Коксохим', zone: 'industrial', day: 200, night: 250, aliases: ['коксохим'] },
  { name: 'Очистные', zone: 'industrial', day: 200, night: 250, aliases: ['очистные'] },
  { name: 'Крупская', zone: 'industrial', day: 300, night: 350, aliases: ['крупская', 'ул крупской'] },
  { name: 'Швейка', zone: 'industrial', day: 250, night: 300, aliases: ['швейка'] },
  { name: 'АКМ', zone: 'industrial', day: 300, night: 350, aliases: ['акм'] },
  { name: 'Метафракс', zone: 'industrial', day: 300, night: 350, aliases: ['метафракс'] },
  { name: 'Станция Новая', zone: 'industrial', day: 400, night: 450, aliases: ['станция новая', 'новая станция', 'ст новая'] },
  { name: 'Метафракс (нижняя проходная)', zone: 'industrial', day: 400, night: 450, aliases: ['метафракс нижняя проходная', 'метафракс со стороны северного', 'нижняя проходная метафракс'] },
  { name: 'Горнолыжная база', zone: 'industrial', day: 300, night: 400, aliases: ['горнолыжная база', 'горнолыжка'] },
  { name: 'Первомайка', zone: 'industrial', day: 300, night: 400, aliases: ['первомайка'] },
  { name: 'Каменный цветок', zone: 'industrial', day: 300, night: 400, aliases: ['каменный цветок'] },
  { name: 'Кировский', zone: 'industrial', day: 1200, night: 1500, aliases: ['кировский', 'п кировский'] },
  { name: 'Загубашка', zone: 'industrial', day: 300, night: 350, aliases: ['загубашка'] },
  { name: 'В. Губаха, кладбище', zone: 'industrial', day: 330, night: 370, aliases: ['в губаха кладбище', 'верхняя губаха кладбище'] },
  { name: 'В. Губаха (через гору)', zone: 'industrial', day: 650, night: 800, aliases: ['в губаха через гору', 'верхняя губаха через гору'] },
  { name: 'Тюбинг парк «Рассвет»', zone: 'industrial', day: 650, night: 800, aliases: ['тюбинг парк', 'тюбинг', 'тюбинг парк рассвет', 'пл рассвет', 'рассвет'] },
  { name: 'Северный', zone: 'industrial', day: 400, night: 500, aliases: ['северный', 'пос северный', 'северный губаха'] },
  { name: 'Коммуна', zone: 'industrial', day: 400, night: 500, aliases: ['коммуна'] },
  { name: 'Белинская', zone: 'industrial', day: 550, night: 650, aliases: ['белинская', 'ул белинская'] },
  { name: 'Углеуральский', zone: 'industrial', day: 550, night: 650, aliases: ['углеуральский', 'п углеуральский'] },
  { name: 'Ключевская', zone: 'industrial', day: 600, night: 700, aliases: ['ключевская'] },
  { name: 'Половинка', zone: 'industrial', day: 500, night: 600, aliases: ['половинка', 'с половинка'] },
  { name: 'Базовый', zone: 'industrial', day: 550, night: 650, aliases: ['базовый'] },
  { name: 'Старая деревня, кладбище', zone: 'industrial', day: 650, night: 750, aliases: ['старая деревня кладбище', 'кладбище старая деревня', 'старая деревня'] },
  { name: '10 км', zone: 'industrial', day: 700, night: 800, aliases: ['10 км', 'десять км', '10 километр'] },
  { name: '20 км', zone: 'industrial', day: 1000, night: 1200, aliases: ['20 км', 'двадцать км', '20 километр'] },
  { name: 'Широковский', zone: 'industrial', day: 1100, night: 1300, aliases: ['широковский', 'широково', 'широковский гремячинск'] },
  { name: 'Уральский букет', zone: 'industrial', day: 1500, night: 1800, aliases: ['уральский букет'] },
  { name: 'Рудничный', zone: 'industrial', day: 750, night: 850, aliases: ['рудничный', 'рудник'] },
  { name: 'Кизел', zone: 'industrial', day: 800, night: 900, aliases: ['кизел', 'г кизел'] },
  { name: 'Александровск', zone: 'industrial', day: 1400, night: 1700, aliases: ['александровск'] },
  { name: 'Карьер (озёра)', zone: 'industrial', day: 1500, night: 1800, aliases: ['карьер', 'карьер озера', 'озера карьер'] },
  { name: 'Вильва', zone: 'industrial', day: 1800, night: 2100, aliases: ['вильва', 'п вильва'] },
  { name: 'Всесвятский', zone: 'industrial', day: 2700, night: 3000, aliases: ['всесвятский', 'всесвятские'] },
  { name: 'Яйва', zone: 'industrial', day: 2500, night: 2900, aliases: ['яйва'] },
  { name: 'Коспаш', zone: 'industrial', day: 1800, night: 2300, aliases: ['коспаш'] },
  { name: 'Северный Коспаш', zone: 'industrial', day: 2300, night: 2800, aliases: ['северный коспаш'] },
  { name: 'Березники', zone: 'industrial', day: 3000, night: 3600, aliases: ['березники'] },
  { name: 'Соликамск', zone: 'industrial', day: 3600, night: 4200, aliases: ['соликамск'] },
  { name: 'Боровск', zone: 'industrial', day: 4100, night: 4600, aliases: ['боровск'] },
];

function normalize(s) {
  return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
}

/** Подбор направления из прайса по строке назначения */
function findDestination(addr) {
  const norm = normalize(addr);
  if (!norm) return null;
  const toks = norm.split(' ').filter(Boolean);
  let best = null, bestScore = 0, bestTokens = 0;
  for (const d of DESTINATIONS) {
    const aliasList = [normalize(d.name), ...d.aliases.map(normalize)];
    for (const alias of aliasList) {
      const atoks = alias.split(' ').filter(Boolean);
      if (!atoks.length) continue;
      if (atoks.every((t) => toks.includes(t))) {
        const score = atoks.length;
        if (score > bestScore || (score === bestScore && atoks.length > bestTokens)) {
          best = d; bestScore = score; bestTokens = atoks.length;
        }
      }
    }
  }
  return best;
}

/**
 * Итоговая цена: прайс направления -> город -> тарифный расчёт.
 * Справка: roundTrip (с обратом), stops (заезды), waitingMin (ожидание).
 */
function computePrice({ toAddr, fromAddr, km, hour, roundTrip, stops, waitingMin, tariff }) {
  const night = hour >= 22 || hour < 6;
  const stopsN = Math.max(0, Math.min(5, Math.floor(Number(stops) || 0)));
  const waitN = Math.max(0, Math.min(120, Math.floor(Number(waitingMin) || 0)));
  // направление по прайсу: сначала «куда», а для дальних поездок — и «откуда»
  // (поездка Кизел → Губаха стоит столько же, сколько Губаха → Кизел)
  let dest = findDestination(toAddr);
  if (!dest && km > 10 && fromAddr) dest = findDestination(fromAddr);

  let base, priceType, destination = null, prepayRequired = false;
  if (dest) {
    base = night ? dest.night : dest.day;
    destination = dest.name;
    if (dest.zone === 'city') {
      priceType = night ? 'fixed-night' : 'fixed-day';
    } else {
      // межгород и промзоны — по прайсу, вне города нужна 100% предоплата
      priceType = 'intercity';
      prepayRequired = true;
    }
  } else if (km <= 10) {
    base = night ? PRICING.CITY_NIGHT : PRICING.CITY_DAY;
    priceType = night ? 'fixed-night' : 'fixed-day';
  } else {
    const t = tariff;
    base = Math.round(Math.max(t.min, km * t.perKm + (t.perMin || 0) * 0) / 10) * 10;
    // тарифный расчёт: км + минуты
    const minutesApprox = Math.round(km * 2.2);
    base = Math.round(Math.max(t.min, km * t.perKm + minutesApprox * t.perMin) / 10) * 10;
    priceType = 'tariff';
    prepayRequired = true;
  }

  let roundTripFee = 0;
  if (roundTrip) {
    if (priceType === 'fixed-day') roundTripFee = PRICING.CITY_ROUND_DAY - base;
    else if (priceType === 'fixed-night') roundTripFee = PRICING.CITY_ROUND_NIGHT - base;
    else roundTripFee = Math.ceil((base * PRICING.ROUND_TRIP_PCT) / 100 / 10) * 10;
  }

  const stopsFee = stopsN * PRICING.STOP_FEE;
  const waitingFee = Math.max(0, waitN - PRICING.WAIT_FREE_MIN) * PRICING.WAIT_PER_MIN;
  const price = base + roundTripFee + stopsFee + waitingFee;

  return {
    price,
    priceType,
    destination,
    prepayRequired,
    breakdown: {
      base,
      roundTripFee,
      stops: stopsN,
      stopsFee,
      waitingMin: waitN,
      waitingFee,
    },
  };
}

module.exports = { PRICING, DESTINATIONS, findDestination, computePrice, normalize };
