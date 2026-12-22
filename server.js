/**
 * Соточка — бэкенд прототипа такси.
 * Геокодер — geocoder.js (справочник Губахи + Nominatim).
 * Время в пути и маршруты — OSRM (демо-сервер), фолбэк на эвристику.
 * Демо-симуляция: водитель едет по маршруту в реальном времени.
 */
const express = require('express');
const geocoder = require('./geocoder');
const prices = require('./prices');
const Store = require('./store');
const crypto = require('crypto');
const payments = require('./payments');
const path = require('path');
const store = new Store(path.join(__dirname, 'data'));
const app = express();
app.use(express.json());

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Фронтенд раздаётся тем же сервером: один хост и для VK, и для API — CORS не нужен
app.use(express.static(require('fs').existsSync(path.join(__dirname, '..', 'frontend')) ? path.join(__dirname, '..', 'frontend') : __dirname));

// ---------- Данные (mock) ----------
const DRIVERS_BASE = [
  { id: 'd1', name: 'Алексей', car: 'Lada Granta', plate: 'А123ВС | 59', rating: 4.9, lat: 58.8424, lon: 57.5551, online: false },
  { id: 'd2', name: 'Марат', car: 'Kia Rio', plate: 'В456ЕК | 59', rating: 4.8, lat: 58.8370, lon: 57.5546, online: false },
  { id: 'd3', name: 'Ольга', car: 'VW Polo', plate: 'С789МН | 59', rating: 4.95, lat: 58.8313, lon: 57.5587, online: false },
];
// Список водителей целиком живёт в хранилище (backend/data/drivers.json) — правится через админку
const _savedDrivers = store.load('drivers', null);
const drivers = Array.isArray(_savedDrivers) && _savedDrivers.length
  ? _savedDrivers
  : DRIVERS_BASE.map((d) => ({ ...d, ratingCount: 0 }));

const TARIFFS = {
  economy: { title: 'Эконом', perKm: 15, perMin: 5, min: 199 },
  comfort: { title: 'Комфорт', perKm: 24, perMin: 8, min: 299 },
  kids: { title: 'Детский', perKm: 20, perMin: 6, min: 249 },
};

// Фиксированный тариф внутри города; ночная надбавка после 22:00 до 6:00
const CITY_KM_LIMIT = 10;
const PRICE_DAY = 150;
const PRICE_NIGHT = 200;
const isNightHour = (h) => h >= 22 || h < 6;
// Доля водителя от стоимости поездки: 100% — вся цена уходит водителю
const DRIVER_SHARE_PCT = 100;
const driverEarnOf = (o) => (o.driverEarnings != null ? o.driverEarnings : Math.round(((o.price || 0) * DRIVER_SHARE_PCT) / 100));

// Заказы и водители переживают перезапуск (backend/data/*.json)
// ---------- Персистентность через GitHub ----------
// Render перезапускает контейнер и стирает backend/data, поэтому без внешнего
// хранилища водители и заказы пропадали при каждом рестарте. Если заданы
// SOTOCHKA_GITHUB_TOKEN и SOTOCHKA_GITHUB_REPO — сервер хранит снапшот всех
// данных в файле data/state.json репозитория (загрузка при старте, сохранение
// раз в 15 секунд при изменениях).
let stateDirty = false;

const driversSnapshot = () => drivers.map((d) => ({
  id: d.id, name: d.name, car: d.car, plate: d.plate, lat: d.lat, lon: d.lon,
  rating: d.rating, ratingCount: d.ratingCount || 0,
  online: d.online !== false, vkId: d.vkId || null, token: d.token || null,
  phone: d.phone || null, bank: d.bank || null,
  balance: d.balance || 0, paidOut: d.paidOut || 0, payoutCard: d.payoutCard || null,
}));
const saveDrivers = () => { store.save('drivers', driversSnapshot()); stateDirty = true; };

const orders = new Map(store.load('orders', []).slice(-500).map((o) => [o.id, o]));
const saveOrders = () => { store.save('orders', [...orders.values()].slice(-500).map(({ simTimer, ...o }) => o)); stateDirty = true; };

// Привязанные карты: { [userId]: { paymentMethodId, card: { brand, last4 } } }
const users = store.load('users', {});
const saveUsers = () => { store.save('users', users); stateDirty = true; };

const settings = store.load('settings', {});
const saveSettings = () => { store.save('settings', settings); stateDirty = true; };
if (settings.yookassa) payments.configure(settings.yookassa);
let orderSeq = 1;
// продолжаем нумерацию заказов после перезапуска — иначе новый заказ перезапишет старый
if (orders.size) {
  orderSeq = Math.max(...[...orders.keys()].map((k) => Number(k.slice(1)) || 0)) + 1;
}

const GH_TOKEN = String(process.env.SOTOCHKA_GITHUB_TOKEN || '');
const GH_REPO = String(process.env.SOTOCHKA_GITHUB_REPO || '');
const GH_FILE = String(process.env.SOTOCHKA_GITHUB_FILE || 'data/state.json');
let ghSha = null;

function ghHeaders() {
  return {
    Authorization: 'Bearer ' + GH_TOKEN,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'sotochka-server',
    'Content-Type': 'application/json',
  };
}

async function ghGetState() {
  const res = await fetch(`https://api.github.com/repos/${GH_REPO}/contents/${GH_FILE}?ref=main`, { headers: ghHeaders() });
  if (!res.ok) return null;
  const meta = await res.json();
  if (!meta.content) return null;
  return { sha: meta.sha, data: JSON.parse(Buffer.from(meta.content, 'base64').toString('utf8')) };
}

async function ghPutState(attempt) {
  if (attempt === undefined) attempt = 0;
  settings.syncedAt = new Date().toISOString();
  const payload = {
    drivers: driversSnapshot(),
    users,
    settings,
    orders: [...orders.values()].slice(-500).map(({ simTimer, ...o }) => o),
    savedAt: settings.syncedAt,
  };
  const body = { message: 'sotochka: автосохранение данных', content: Buffer.from(JSON.stringify(payload)).toString('base64') };
  if (ghSha) body.sha = ghSha;
  const res = await fetch(`https://api.github.com/repos/${GH_REPO}/contents/${GH_FILE}`, {
    method: 'PUT', headers: ghHeaders(), body: JSON.stringify(body),
  });
  if (res.ok) {
    const j = await res.json();
    ghSha = (j.content || {}).sha || ghSha;
    stateDirty = false;
    return true;
  }
  // файл изменился с последнего чтения — перечитали sha и попробовали ещё раз
  if (res.status === 409 && attempt < 1) {
    const g = await ghGetState();
    ghSha = g ? g.sha : null;
    return ghPutState(attempt + 1);
  }
  console.error('github sync: не удалось сохранить состояние —', res.status);
  return false;
}

async function restoreFromGithub() {
  if (!GH_TOKEN || !GH_REPO) return;
  try {
    const g = await ghGetState();
    if (!g) { console.log('github sync: снапшота ещё нет — начнём новый'); return; }
    const cloudSaved = new Date((g.data && g.data.savedAt) || 0).getTime();
    const localSaved = new Date(settings.syncedAt || 0).getTime();
    if (cloudSaved <= localSaved) { stateDirty = true; return; }
    if (Array.isArray(g.data.drivers) && g.data.drivers.length) {
      drivers.length = 0;
      for (const d of g.data.drivers) drivers.push(d);
    }
    for (const k of Object.keys(g.data.users || {})) users[k] = g.data.users[k];
    if (Array.isArray(g.data.orders)) {
      orders.clear();
      for (const o of g.data.orders) orders.set(o.id, o);
    }
    Object.assign(settings, g.data.settings || {});
    if (settings.yookassa) payments.configure(settings.yookassa);
    orderSeq = orders.size ? Math.max(...[...orders.keys()].map((k) => Number(k.slice(1)) || 0)) + 1 : 1;
    store.save('drivers', driversSnapshot());
    store.save('users', users);
    store.save('orders', [...orders.values()].slice(-500).map(({ simTimer, ...o }) => o));
    store.save('settings', settings);
    console.log(`github sync: восстановлено из репозитория — ${drivers.length} водителей, ${orders.size} заказов`);
  } catch (e) {
    console.error('github sync: восстановление не удалось —', e.message);
  }
}

// сохраняем данные в репозиторий раз в 15 секунд, если что-то менялось
setInterval(() => {
  if (!stateDirty || !GH_TOKEN || !GH_REPO) return;
  ghPutState().catch((e) => console.error('github sync:', e.message));
}, 15000);

const EARTH_R = 6371;
function distanceKm(a, b) {
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.sqrt(h));
}

function busyDriverIds() {
  return new Set(
    [...orders.values()]
      .filter((o) => ACTIVE_STATUSES.includes(o.status) && o.driver)
      .map((o) => o.driver.id)
  );
}

// Свободный и на смене; если никого — null (заказ не принять)
/**
 * Выбор водителя для заказа.
 * Свободный на смене — ближайший. Если все на линии заняты — заказ ставится
 * в очередь ближайшему освобождающемуся: наименьший ETA активного заказа.
 */
function nearestDriver(point) {
  const busy = busyDriverIds();
  const free = drivers
    .filter((d) => d.online !== false && !busy.has(d.id))
    .map((d) => ({ d, dist: distanceKm(d, point) }))
    .sort((a, b) => a.dist - b.dist);
  if (free.length) return { d: free[0].d, queued: false };

  // все на линии заняты: ищем того, кто освободится раньше всех.
  // Водители, у которых уже стоит заказ в очереди, в кандидаты не попадают
  const hasQueued = new Set(
    [...orders.values()].filter((o) => o.queued && o.driver).map((o) => o.driver.id)
  );
  const onlineBusy = drivers
    .filter((d) => d.online !== false && busy.has(d.id) && !hasQueued.has(d.id))
    .map((d) => {
      const acts = [...orders.values()].filter(
        (o) => o.driver && o.driver.id === d.id && ACTIVE_STATUSES.includes(o.status) && !o.queued
      );
      if (!acts.length) return null; // очередь: только queued-заказы, ему нечего «освобождать»
      const eta = Math.min(...acts.map((o) => currentEta(o)));
      return { d, eta, dist: distanceKm(d, point) };
    })
    .filter(Boolean);
  if (!onlineBusy.length) return null; // никто не на смене
  onlineBusy.sort((a, b) => a.eta - b.eta || a.dist - b.dist);
  return { d: onlineBusy[0].d, queued: true, blockingEta: onlineBusy[0].eta };
}

// ---------- OSRM ----------
const OSRM_URL = 'https://router.project-osrm.org/route/v1/driving';
const routeCache = new Map();

/** Альтернативные маршруты OSRM, отсортированы по расстоянию (0 — кратчайший) */
async function osrmRoutes(a, b) {
  const key = 'alts:' + [a.lat, a.lon, b.lat, b.lon].map((v) => v.toFixed(5)).join(',');
  if (routeCache.has(key)) return routeCache.get(key);
  try {
    const url = `${OSRM_URL}/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson&alternatives=true`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    const d = await res.json();
    if (d.code === 'Ok' && d.routes && d.routes.length) {
      const list = d.routes.map((r) => ({
        coords: r.geometry.coordinates.map((c) => ({ lat: c[1], lon: c[0] })),
        distanceKm: r.distance / 1000,
        durationMin: r.duration / 60,
      }));
      list.sort((x, y) => x.distanceKm - y.distanceKm);
      const trimmed = list.slice(0, 3);
      routeCache.set(key, trimmed);
      return trimmed;
    }
  } catch (e) { /* фолбэк на эвристику */ }
  return null;
}

async function osrmRoute(a, b) {
  const key = [a.lat, a.lon, b.lat, b.lon].map((v) => v.toFixed(5)).join(',');
  if (routeCache.has(key)) return routeCache.get(key);
  try {
    const url = `${OSRM_URL}/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    const d = await res.json();
    if (d.code === 'Ok' && d.routes && d.routes[0]) {
      const r = {
        coords: d.routes[0].geometry.coordinates.map((c) => ({ lat: c[1], lon: c[0] })),
        distanceKm: d.routes[0].distance / 1000,
        durationMin: d.routes[0].duration / 60,
      };
      routeCache.set(key, r);
      return r;
    }
  } catch (e) { /* фолбэк на эвристику */ }
  return null;
}

// Точка на ломаной пути по доле пройденного расстояния (0..1)
function pointAt(path, f) {
  if (!path || path.length < 2) return path ? path[0] : null;
  if (f <= 0) return path[0];
  if (f >= 1) return path[path.length - 1];
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + distanceKm(path[i - 1], path[i]));
  const total = cum[cum.length - 1];
  if (total === 0) return path[path.length - 1];
  const target = f * total;
  for (let i = 1; i < cum.length; i++) {
    if (cum[i] >= target) {
      const seg = cum[i] - cum[i - 1];
      const k = seg === 0 ? 0 : (target - cum[i - 1]) / seg;
      return {
        lat: path[i - 1].lat + k * (path[i].lat - path[i - 1].lat),
        lon: path[i - 1].lon + k * (path[i].lon - path[i - 1].lon),
      };
    }
  }
  return path[path.length - 1];
}

// Разрешаем адрес через геокодер, если координаты не переданы
async function resolvePoint(point, addr) {
  if (point && typeof point.lat === 'number' && typeof point.lon === 'number') return point;
  if (!addr) return null;
  const hit = await geocoder.resolve(addr);
  return hit ? { lat: hit.lat, lon: hit.lon, address: hit.title } : null;
}

// ---------- Симуляция движения водителя ----------
const PICKUP_MS = Number(process.env.PICKUP_MS) || 6000;        // путь до пассажира (демо)
const WAIT_CONFIRM_MS = Number(process.env.WAIT_CONFIRM_MS) || 25000; // ожидание подтверждения посадки
const TRIP_MIN_MS = Number(process.env.TRIP_MIN_MS) || 20000;  // мин. длительность поездки в симуляции
const TRIP_MAX_MS = Number(process.env.TRIP_MAX_MS) || 45000;  // макс. длительность поездки в симуляции
const SIM_TICK_MS = Number(process.env.SIM_TICK_MS) || 1000;    // частота тика симуляции

function tripSimMs(order) {
  // реальное время поездки сжимаем для демо (по умолчанию в 5 раз); настраивается через env
  const real = (order.tripDurationMin || 5) * 60 * 1000 * (Number(process.env.TRIP_SPEEDUP) || 0.2);
  return Math.max(TRIP_MIN_MS, Math.min(TRIP_MAX_MS, real));
}

function startSimulation(order, t0 = Date.now()) {
  if (!order.simT0) order.simT0 = t0;
  order.simTimer = setInterval(() => {
    const o = orders.get(order.id);
    if (!o || o.status === 'canceled' || o.status === 'done') {
      clearInterval(order.simTimer);
      return;
    }
    const now = Date.now();
    if (o.status === 'search') {
      // заказ в очереди: едем к пассажиру только когда водитель освободится
      if (o.queued) {
        const busyOther = [...orders.values()].some(
          (x) => x !== o && x.driver && x.driver.id === o.driver.id
            && ACTIVE_STATUSES.includes(x.status) && !x.queued
        );
        if (busyOther) return;
        // водитель освободился: подача с его текущей позиции, отсчёт заново
        o.queued = false;
        o.simT0 = now;
        o.pickupPath = [o.driverPos || o.pickupPath[0], o.from];
        o.pickupDistanceKm = +distanceKm(o.driverPos || o.pickupPath[0], o.from).toFixed(1);
        o.history.push({ at: new Date().toISOString(), status: 'freed' });
      }
      const p = Math.min(1, (now - o.simT0) / PICKUP_MS);
      o.pickupProgress = p;
      o.driverPos = pointAt(o.pickupPath, p);
      if (p >= 1) {
        o.status = 'arrived';
        o.arrivedAt = now;
        o.driverPos = o.from;
        o.history.push({ at: new Date().toISOString(), status: 'arrived' });
        saveOrders();
      }
    } else if (o.status === 'arrived') {
      o.driverPos = o.from;
      if (now - o.simT0 >= WAIT_CONFIRM_MS) goDriving(o);
    } else if (o.status === 'driving') {
      const p = Math.min(1, (now - (o.drivingStart || now)) / tripSimMs(o));
      o.tripProgress = p;
      o.driverPos = pointAt(o.tripPaths[o.tripRouteIdx || 0] || o.tripPaths[0], p);
      if (p >= 1) {
        o.status = 'done';
        o.history.push({ at: new Date().toISOString(), status: 'done' });
        clearInterval(o.simTimer);
        saveOrders();
        // начисление водителю: доля поездки на баланс, авто-выплата на карту если привязана
        const drvRec = drivers.find((x) => x.id === (o.driver && o.driver.id));
        if (drvRec) {
          const earn = driverEarnOf(o);
          o.driverEarnings = earn;
          drvRec.balance = (drvRec.balance || 0) + earn;
          if (drvRec.payoutCard && drvRec.payoutCard.last4) {
            drvRec.paidOut = (drvRec.paidOut || 0) + earn;
            drvRec.balance = 0;
            o.payoutStatus = 'paid';
          } else {
            o.payoutStatus = 'pending';
          }
          saveDrivers();
        }
        saveOrders();
        // авто-списание только для оплаты картой; наличные берёт водитель
        const u = users[o.userId];
        if (o.paymentMethod === 'card' && u && u.paymentMethodId) {
          payments.createPayment({
            amount: o.price,
            description: 'Соточка: поездка ' + o.id,
            paymentMethodId: u.paymentMethodId,
            metadata: { purpose: 'order', orderId: o.id, userId: o.userId },
          }).then((pay) => {
            if (pay.mock) { o.paid = true; o.paidAt = new Date().toISOString(); }
            o.paymentId = pay.id;
            saveOrders();
          }).catch((e) => console.error('авто-списание не прошло:', e.message));
        }
      }
    }
  }, SIM_TICK_MS);
}

function goDriving(order) {
  order.status = 'driving';
  order.drivingStart = Date.now();
  order.history.push({ at: new Date().toISOString(), status: 'driving' });
  saveOrders();
}

// Доразгон после перезапуска сервера: активные заказы продолжают жить
// по сохранённым временным меткам, а не начинают заново.
function resumeSimulation(order) {
  const now = Date.now();
  let t0 = now;
  if (order.status === 'search' && order.searchStart) t0 = order.searchStart;
  else if (order.status === 'arrived' && order.arrivedAt) t0 = order.arrivedAt;
  else if (order.status === 'driving' && order.drivingStart) t0 = order.drivingStart;
  startSimulation(order, t0);
}

function currentEta(order) {
  if (order.status === 'search' && order.queued) {
    // заказ ждёт освобождения водителя: ETA = ETA занятого заказа + подача
    const blocking = [...orders.values()]
      .filter((o) => o !== order && o.driver && o.driver.id === order.driver.id
        && ACTIVE_STATUSES.includes(o.status) && !o.queued)
      .map((o) => currentEta(o));
    const wait = blocking.length ? Math.min(...blocking) : 0;
    if (!wait) return Math.max(1, Math.ceil((order.pickupDurationMin || 3)));
    return Math.max(1, wait + Math.ceil(order.pickupDurationMin || 3));
  }
  if (order.status === 'search') {
    const remain = (order.pickupDurationMin || 3) * 60 * 1000 * (1 - (order.pickupProgress || 0));
    return Math.max(1, Math.ceil(remain / 60000));
  }
  if (order.status === 'arrived') return 0;
  if (order.status === 'driving') {
    return Math.ceil((1 - (order.tripProgress || 0)) * tripSimMs(order) / 60000);
  }
  return 0;
}

function orderView(order) {
  return {
    id: order.id, status: order.status, userId: order.userId, userName: order.userName,
    tariff: order.tariff, from: order.from, to: order.to,
    fromAddr: order.fromAddr, toAddr: order.toAddr,
    roundTrip: !!order.roundTrip, stops: order.stops || 0, waitingMin: order.waitingMin || 0,
    destination: order.destination || null, prepayRequired: !!order.prepayRequired,
    priceBreakdown: order.priceBreakdown || null, cancelFee: order.cancelFee || null,
    distanceKm: order.distanceKm, minutes: order.minutes, price: order.price, priceType: order.priceType, hour: order.hour, paid: !!order.paid, paymentMethod: order.paymentMethod || 'card',
    driver: order.driver ? {
      id: order.driver.id, name: order.driver.name, car: order.driver.car, plate: order.driver.plate,
      rating: order.driver.rating, phone: order.driver.phone || null, bank: order.driver.bank || null,
      lat: order.driver.lat, lon: order.driver.lon,
    } : null,
    driverPos: order.driverPos || (order.driver ? { lat: order.driver.lat, lon: order.driver.lon } : null),
    etaMin: currentEta(order),
    queued: !!order.queued,
    tripProgress: order.tripProgress || 0,
    pickupProgress: order.pickupProgress || 0,
    routeMode: order.routeMode || 'heuristic',
    tripRoutes: order.tripRoutes || null,
    tripRouteIdx: order.tripRouteIdx || 0,
    pickupDistanceKm: order.pickupDistanceKm || null,
    pickupDurationMin: order.pickupDurationMin || null,
    pickupPath: order.pickupPath || null,
    createdAt: order.createdAt, history: order.history, chat: order.chat || [], rating: order.rating || null,
  };
}

// ---------- API ----------
// Прайс-лист для приложения
app.get('/api/prices', (req, res) => {
  res.json({ pricing: prices.PRICING, destinations: prices.DESTINATIONS });
});

app.get('/api/health', (req, res) => res.json({ ok: true, app: 'sotochka', city: geocoder.CITY_CENTER.name }));

app.get('/api/geocode', async (req, res) => {
  const q = req.query.q || '';
  if (String(q).trim().length < 2) return res.json([]);
  try {
    res.json(await geocoder.search(q));
  } catch (e) {
    res.status(502).json({ error: 'Геокодер недоступен' });
  }
});

// Оценка стоимости: координаты ИЛИ адреса; время — OSRM (реальные дороги)
app.get('/api/estimate', async (req, res) => {
  const { fromLat, fromLon, toLat, toLon, fromAddr, toAddr, tariff } = req.query;
  let from, to;
  try {
    from = await resolvePoint(fromLat && fromLon ? { lat: +fromLat, lon: +fromLon } : null, fromAddr);
    to = await resolvePoint(toLat && toLon ? { lat: +toLat, lon: +toLon } : null, toAddr);
  } catch (e) {
    return res.status(502).json({ error: 'Геокодер недоступен' });
  }
  if (!from || !to) return res.status(400).json({ error: 'Не удалось определить точки маршрута' });

  const t = TARIFFS[tariff] || TARIFFS.economy;
  const route = await osrmRoute(from, to);
  const km = route ? route.distanceKm : distanceKm(from, to);
  const minutes = route ? Math.max(5, Math.round(route.durationMin)) : Math.max(5, Math.round(km * 2.2));

  // Время клиентское: фронт передаёт localHour (час по часам пользователя)
  const hRaw = Number(req.query.localHour);
  const hour = Number.isFinite(hRaw) ? ((hRaw % 24) + 24) % 24 : new Date().getHours();
  const night = isNightHour(hour);

  const est = prices.computePrice({
    toAddr: toAddr || (to && to.address) || '',
    fromAddr: fromAddr || (from && from.address) || '',
    km, hour,
    roundTrip: req.query.roundTrip === '1' || req.query.roundTrip === 'true',
    stops: req.query.stops,
    waitingMin: req.query.waitingMin,
    tariff: t,
  });

  res.json({
    from: from.address || null,
    to: to.address || null,
    distanceKm: +km.toFixed(1),
    minutes,
    tariff: t.title,
    price: est.price,
    priceType: est.priceType,
    destination: est.destination,
    prepayRequired: est.prepayRequired,
    breakdown: est.breakdown,
    hour,
    routeMode: route ? 'osrm' : 'heuristic',
    currency: 'RUB',
  });
});

// Создание заказа: координаты ИЛИ адреса
app.post('/api/orders', async (req, res) => {
  const { userId, userName, from, to, fromAddr, toAddr, tariff } = req.body || {};
  let fromPoint, toPoint;
  try {
    fromPoint = await resolvePoint(from, fromAddr);
    toPoint = await resolvePoint(to, toAddr);
  } catch (e) {
    return res.status(502).json({ error: 'Геокодер недоступен' });
  }
  if (!userId || !fromPoint || !toPoint) {
    return res.status(400).json({ error: 'Нужны userId и точки маршрута (from/to или fromAddr/toAddr)' });
  }
  const t = TARIFFS[tariff] || TARIFFS.economy;
  const pick = nearestDriver(fromPoint);
  if (!pick) {
    const anyoneOnLine = drivers.some((d) => d.online !== false);
    return res.status(503).json({
      error: anyoneOnLine
        ? 'Все водители на линии заняты, очередь заполнена. Попробуйте позже'
        : 'Свободных водителей нет — все не на смене. Попросите водителей выйти на линию',
    });
  }
  const driverBase = pick.d;

  // Если все на линии заняты — заказ в очередь ближайшему освобождающемуся:
  // машина поедет к пассажиру от точки, где водитель закончит текущую поездку
  let pickOrigin = driverBase;
  if (pick.queued) {
    const blocking = [...orders.values()]
      .filter((o) => o.driver && o.driver.id === driverBase.id
        && ACTIVE_STATUSES.includes(o.status) && !o.queued)
      .sort((a, b) => currentEta(a) - currentEta(b))[0];
    if (blocking && blocking.to) pickOrigin = { lat: blocking.to.lat, lon: blocking.to.lon };
  }

  // Маршруты: водитель → пассажир, пассажир → назначение (с вариантами)
  const [pickup, tripAlts] = await Promise.all([
    osrmRoute(pickOrigin, fromPoint),
    osrmRoutes(fromPoint, toPoint),
  ]);

  // если OSRM недоступен — один эвристический «кратчайший» маршрут
  const trip = tripAlts
    ? tripAlts[0]
    : { coords: [fromPoint, toPoint], distanceKm: distanceKm(fromPoint, toPoint), durationMin: distanceKm(fromPoint, toPoint) * 2.2 };
  const tripPathList = tripAlts
    ? tripAlts.map((r) => r.coords)
    : [[fromPoint, toPoint]];

  const km = trip.distanceKm;
  const minutes = Math.max(5, Math.round(trip.durationMin));
  const tripRoutes = tripPathList.map((c, i) => ({
    idx: i,
    distanceKm: +(tripAlts ? tripAlts[i].distanceKm : km).toFixed(1),
    durationMin: Math.max(5, Math.round((tripAlts ? tripAlts[i].durationMin : trip.durationMin))),
    shortest: i === 0,
  }));
  const pickupRouteKm = pickup ? pickup.distanceKm : distanceKm(driverBase, fromPoint);
  const pickupRouteMin = Math.max(1, Math.round(pickup ? pickup.durationMin : pickupRouteKm * 2.2));

  const hRaw = Number(req.body && req.body.localHour);
  const hour = Number.isFinite(hRaw) ? ((hRaw % 24) + 24) % 24 : new Date().getHours();
  const night = isNightHour(hour);

  const pricing = prices.computePrice({
    toAddr: toAddr || (to && to.address) || (toPoint && toPoint.address) || '',
    fromAddr: fromAddr || (from && from.address) || (fromPoint && fromPoint.address) || '',
    km, hour,
    roundTrip: req.body.roundTrip,
    stops: req.body.stops,
    waitingMin: req.body.waitingMin,
    tariff: t,
  });
  const price = pricing.price;
  const priceType = pricing.priceType;
  const roundTrip = !!req.body.roundTrip;
  const stops = pricing.breakdown.stops;
  const waitingMin = pricing.breakdown.waitingMin;

  // способ оплаты: наличные при встрече или перевод водителю (по телефону и банку)
  const payMethod = String(req.body.paymentMethod || '').toLowerCase() === 'cash' ? 'cash' : 'transfer';
  const order = {
    id: 'S' + String(orderSeq++).padStart(5, '0'),
    status: 'search',
    userId: String(userId),
    paymentMethod: payMethod,
    userName: userName || null,
    tariff: t.title,
    from: fromPoint,
    to: toPoint,
    fromAddr: fromAddr || fromPoint.address || null,
    toAddr: toAddr || toPoint.address || null,
    distanceKm: +km.toFixed(1),
    minutes,
    price,
    priceType,
    hour,
    roundTrip,
    stops,
    waitingMin,
    destination: pricing.destination,
    prepayRequired: pricing.prepayRequired,
    priceBreakdown: pricing.breakdown,
    routeMode: trip ? 'osrm' : 'heuristic',
    driver: {
      id: driverBase.id, name: driverBase.name, car: driverBase.car, plate: driverBase.plate,
      rating: driverBase.rating, phone: driverBase.phone || null, bank: driverBase.bank || null,
      lat: driverBase.lat, lon: driverBase.lon,
      etaMin: Math.max(1, Math.round(pickup ? pickup.durationMin : 3)),
    },
    pickupPath: pickup ? pickup.coords : [driverBase, fromPoint],
    pickupDistanceKm: +pickupRouteKm.toFixed(1),
    pickupDurationMin: pickupRouteMin,
    pickupDurationMin: pickup ? pickup.durationMin : 3,
    tripPaths: tripPathList,
    tripRoutes,
    tripRouteIdx: 0, // авто-выбор: кратчайший путь
    tripDurationMin: minutes,
    tripDurationMin: trip ? trip.durationMin : 5,
    driverPos: { lat: pickOrigin.lat, lon: pickOrigin.lon },
    queued: !!pick.queued,
    createdAt: new Date().toISOString(),
    searchStart: Date.now(),
    history: [{ at: new Date().toISOString(), status: 'search' }],
    chat: [],
    rating: null,
  };
  orders.set(order.id, order);
  saveOrders();
  startSimulation(order);

  res.status(201).json(orderView(order));
});

app.get('/api/orders/:id', (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  res.json(orderView(order));
});

// Пассажир подтвердил: водитель у машины
app.post('/api/orders/:id/confirm', (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (order.status === 'search') return res.status(400).json({ error: 'Водитель ещё в пути' });
  if (order.status !== 'arrived') return res.status(400).json({ error: 'Подтверждение недоступно' });
  goDriving(order);
  res.json(orderView(order));
});

app.post('/api/orders/:id/cancel', (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (order.status === 'done') return res.status(400).json({ error: 'Заказ уже завершён' });
  if (order.simTimer) clearInterval(order.simTimer);
  // отказ после подачи или в пути — оплата подачи автомобиля
  if (order.status === 'arrived' || order.status === 'driving') {
    order.cancelFee = isNightHour(order.hour) ? PRICE_NIGHT : PRICE_DAY;
  }
  order.status = 'canceled';
  order.history.push({ at: new Date().toISOString(), status: 'canceled' });
  saveOrders();
  res.json(orderView(order));
});

// ---------- Чат с водителем (демо-ответы) ----------
function driverReply(text) {
  const t = String(text || '').toLowerCase();
  if (/привет|здравств|добрый/.test(t)) return 'Здравствуйте! Приятной поездки!';
  if (/выхож|сейчас|иду|готов/.test(t)) return 'Хорошо, жду вас!';
  if (/подожд|минут/.test(t)) return 'Без проблем, подожду.';
  if (/когда|скоро|где/.test(t)) return 'Уже подъезжаю, пара минут!';
  if (/вход|двер/.test(t)) return 'Вижу вас, подхожу к входу!';
  return ['Понял вас!', 'Хорошо!', 'Принято.'][Math.floor(Math.random() * 3)];
}

app.get('/api/orders/:id/chat', (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  res.json(order.chat || []);
});

app.post('/api/orders/:id/chat', (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  const text = String((req.body || {}).text || '').slice(0, 200);
  if (!text.trim()) return res.status(400).json({ error: 'Пустое сообщение' });
  order.chat.push({ from: 'user', text, at: new Date().toISOString() });
  saveOrders();
  // демо-ответ водителя через 2 секунды
  setTimeout(() => {
    order.chat.push({ from: 'driver', text: driverReply(text), at: new Date().toISOString() });
    saveOrders();
  }, 2000);
  res.json(orderView(order));
});

// ---------- Оценка поездки ----------
app.post('/api/orders/:id/rate', (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (order.status !== 'done') return res.status(400).json({ error: 'Оценить можно только завершённую поездку' });
  if (order.rating) return res.status(400).json({ error: 'Поездка уже оценена' });
  const stars = Math.round(Number((req.body || {}).stars) || 0);
  if (stars < 1 || stars > 5) return res.status(400).json({ error: 'Укажите оценку от 1 до 5' });
  order.rating = { stars, at: new Date().toISOString() };
  // обновляем средний рейтинг водителя (скользящее среднее по оценкам в рамках процесса)
  const d = drivers.find((x) => x.id === (order.driver || {}).id);
  if (d) {
    d.ratingCount = (d.ratingCount || 0) + 1;
    d.rating = Math.round(((d.rating * (d.ratingCount - 1) + stars) / d.ratingCount) * 100) / 100;
    saveDrivers();
  }
  saveOrders();
  res.json(orderView(order));
});

// ---------- Оплата ----------
// Привязка карты: в живом режиме возвращает ссылку на форму ЮKassa (save_payment_method),
// в демо-режиме карта привязывается сразу по данным фронтенда.
app.post('/api/payments/bind', async (req, res) => {
  const b = req.body || {};
  const userId = String(b.userId || '');
  if (!userId) return res.status(400).json({ error: 'Нужен userId' });
  const p = await payments.createPayment({
    amount: 1,
    description: 'Соточка: привязка карты',
    saveCard: true,
    metadata: { purpose: 'bind', userId },
  });
  if (p.mock) {
    users[userId] = {
      paymentMethodId: 'mockpm-' + p.id,
      card: { brand: String(b.brand || 'Демо-карта'), last4: String(b.last4 || '').replace(/\D/g, '').slice(-4) || '4444' },
    };
    saveUsers();
    return res.json({ status: 'succeeded', card: users[userId].card, mock: true });
  }
  res.json({ status: p.status, confirmationUrl: p.confirmationUrl, paymentId: p.id, mock: false });
});

// Вебхук ЮKassa: payment.succeeded
app.post('/api/payments/notify', (req, res) => {
  const { event, object } = req.body || {};
  if (event !== 'payment.succeeded' || !object) return res.sendStatus(200);
  const r = payments.applyNotification(object);
  if (!r.ok) return res.sendStatus(200);
  const meta = r.metadata || {};
  if (meta.purpose === 'bind' && meta.userId && r.method) {
    users[meta.userId] = { paymentMethodId: r.method.id, card: { brand: r.method.brand, last4: r.method.last4 } };
    saveUsers();
  } else if (meta.purpose === 'order' && meta.orderId) {
    const o = orders.get(meta.orderId);
    if (o && !o.paid) { o.paid = true; o.paidAt = new Date().toISOString(); saveOrders(); }
  }
  res.sendStatus(200);
});

// Какая карта привязана у пользователя
app.get('/api/payments/method/:userId', (req, res) => {
  const u = users[req.params.userId];
  res.json(u && u.card ? { brand: u.card.brand, last4: u.card.last4 } : null);
});

// Отвязать карту
app.delete('/api/payments/method/:userId', (req, res) => {
  delete users[req.params.userId];
  saveUsers();
  res.json({ ok: true });
});

// Оплата поездки вручную (если авто-списание не сработало или карты не было на момент завершения)
app.post('/api/orders/:id/pay', async (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (order.status !== 'done') return res.status(400).json({ error: 'Оплата доступна после завершения поездки' });
  if (order.paymentMethod === 'cash') {
    return res.status(400).json({ error: 'Эта поездка оплачивается наличными водителю' });
  }
  if (order.paid) return res.json({ status: 'succeeded', paid: true, already: true, card: (users[order.userId] || {}).card || null });
  const u = users[order.userId];
  if (!u || !u.paymentMethodId) {
    return res.status(400).json({ error: 'Сначала привяжите карту во вкладке «Профиль»', needBind: true });
  }
  const p = await payments.createPayment({
    amount: order.price,
    description: 'Соточка: поездка ' + order.id,
    paymentMethodId: u.paymentMethodId,
    metadata: { purpose: 'order', orderId: order.id, userId: order.userId },
  });
  if (p.mock) {
    order.paid = true;
    order.paidAt = new Date().toISOString();
    order.paymentId = p.id;
    saveOrders();
    return res.json({ status: 'succeeded', paid: true, card: u.card, mock: true });
  }
  order.paymentId = p.id;
  saveOrders();
  res.json({ status: p.status, paid: false, message: 'Платёж создан, ждём подтверждения' });
});

// ---------- Водители: регистрация и смена ----------
const GUBAKHA_CENTER = { lat: 58.8402, lon: 57.5589 };

function driverPublic(d) {
  return { id: d.id, name: d.name, car: d.car, plate: d.plate, rating: d.rating, online: d.online !== false, lat: d.lat, lon: d.lon };
}
function driverAuth(req, res, next) {
  const d = drivers.find((x) => x.token && x.token === req.headers['x-driver-token']);
  if (!d) return res.status(401).json({ error: 'Нужно войти как водитель' });
  req.driver = d;
  next();
}

// Регистрация нового водителя (по VK ID)
app.post('/api/driver/register', (req, res) => {
  const b = req.body || {};
  const vkId = String(b.vkId || '').trim();
  const name = String(b.name || '').trim().slice(0, 60);
  const car = String(b.car || '').trim().slice(0, 60);
  const plate = String(b.plate || '').trim().toUpperCase().slice(0, 15);
  const phone = String(b.phone || '').trim().slice(0, 25);
  const bank = String(b.bank || '').trim().slice(0, 60);
  if (!vkId) return res.status(400).json({ error: 'Нужен vkId' });
  if (!name || !car || !plate) return res.status(400).json({ error: 'Нужны имя, марка авто и гос. номер' });
  if (!phone) return res.status(400).json({ error: 'Нужен номер телефона для оплаты' });
  if (!bank) return res.status(400).json({ error: 'Нужен банк для перевода' });
  if (drivers.find((x) => String(x.vkId) === vkId)) {
    return res.status(409).json({ error: 'Этот VK уже зарегистрирован как водитель — войдите' });
  }
  const d = {
    id: 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    vkId,
    name, car, plate, phone, bank,
    rating: 5, ratingCount: 0,
    lat: GUBAKHA_CENTER.lat, lon: GUBAKHA_CENTER.lon,
    online: false,
    token: crypto.randomBytes(16).toString('hex'),
    registeredAt: new Date().toISOString(),
  };
  drivers.push(d);
  saveDrivers();
  res.status(201).json({ token: d.token, driver: driverPublic(d) });
});

// Вход по VK ID (прототип: без проверки подписи VK — см. README)
app.post('/api/driver/login', (req, res) => {
  const vkId = String((req.body || {}).vkId || '').trim();
  if (!vkId) return res.status(400).json({ error: 'Нужен vkId' });
  const d = drivers.find((x) => String(x.vkId) === vkId);
  if (!d) return res.status(404).json({ error: 'Водитель с таким VK не зарегистрирован' });
  res.json({ token: d.token, driver: driverPublic(d) });
});

app.get('/api/driver/me', driverAuth, (req, res) => {
  const d = req.driver;
  const mine = [...orders.values()].filter((o) => o.driver && o.driver.id === d.id && o.status === 'done');
  const today = new Date().toDateString();
  const todayOrders = mine.filter((o) => new Date(o.createdAt).toDateString() === today);
  res.json({
    driver: Object.assign(driverPublic(d), { phone: d.phone || null, bank: d.bank || null }),
    stats: {
      tripsToday: todayOrders.length,
      earningsToday: todayOrders.reduce((s, o) => s + driverEarnOf(o), 0),
      tripsTotal: mine.length,
      earningsTotal: mine.reduce((s, o) => s + driverEarnOf(o), 0),
      balance: d.balance || 0,
      paidOut: d.paidOut || 0,
      sharePct: DRIVER_SHARE_PCT,
    },
  });
});

// Выйти/выйти со смены
app.post('/api/driver/online', driverAuth, (req, res) => {
  req.driver.online = !!(req.body || {}).online;
  saveDrivers();
  res.json({ driver: driverPublic(req.driver) });
});

// Текущий заказ водителя (если есть)
app.get('/api/driver/active-order', driverAuth, (req, res) => {
  const d = req.driver;
  const o = [...orders.values()]
    .filter((x) => x.driver && x.driver.id === d.id && ACTIVE_STATUSES.includes(x.status))
    // текущий заказ приоритетнее заказов из очереди (queued)
    .sort((a, b) => (!!a.queued - !!b.queued) || b.createdAt.localeCompare(a.createdAt))[0];
  if (!o) return res.json(null);
  res.json({
    id: o.id, status: o.status,
    passengerName: o.userName || 'Пассажир',
    fromAddr: o.fromAddr, toAddr: o.toAddr,
    price: o.price, priceType: o.priceType,
    paymentMethod: o.paymentMethod || 'card', paid: !!o.paid,
    driverEarnings: driverEarnOf(o), sharePct: DRIVER_SHARE_PCT,
    tripRoutes: o.tripRoutes || null, tripRouteIdx: o.tripRouteIdx || 0,
    tariff: o.tariff,
  });
});

// Изменение пункта назначения во время активного заказа
app.post('/api/orders/:id/destination', async (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (!['search', 'arrived', 'driving'].includes(order.status)) {
    return res.status(400).json({ error: 'Заказ завершён — пункт назначения изменить нельзя' });
  }
  const toAddr = String((req.body && req.body.toAddr) || '').trim();
  if (!toAddr) return res.status(400).json({ error: 'Укажите новый адрес назначения' });
  let newPoint;
  try {
    newPoint = await resolvePoint(null, toAddr);
  } catch (e) {
    return res.status(502).json({ error: 'Геокодер недоступен' });
  }
  if (!newPoint) return res.status(400).json({ error: 'Не удалось определить новую точку — уточните адрес' });

  // маршрут от текущей позиции водителя (или от точки А, пока едет к пассажиру)
  const origin = order.driverPos || order.from;
  const alts = await osrmRoutes(origin, newPoint);
  const kmHeur = distanceKm(origin, newPoint);
  const list = alts || [{ coords: [origin, newPoint], distanceKm: kmHeur, durationMin: kmHeur * 2.2 }];

  const tEntry = Object.values(TARIFFS).find((x) => x.title === order.tariff) || TARIFFS.economy;
  const pricing = prices.computePrice({
    toAddr, km: list[0].distanceKm, hour: order.hour,
    fromAddr: order.fromAddr || (order.from && order.from.address) || '',
    roundTrip: order.roundTrip, stops: order.stops, waitingMin: order.waitingMin,
    tariff: tEntry,
  });

  const oldAddr = order.toAddr;
  order.to = newPoint;
  order.toAddr = toAddr || newPoint.address || order.toAddr;
  order.tripPaths = list.map((r) => r.coords);
  order.tripRoutes = list.map((r, i) => ({
    idx: i, distanceKm: +r.distanceKm.toFixed(1), durationMin: Math.max(5, Math.round(r.durationMin)), shortest: i === 0,
  }));
  order.tripRouteIdx = 0; // авто-выбор кратчайшего к новой точке
  order.distanceKm = order.tripRoutes[0].distanceKm;
  order.minutes = order.tripRoutes[0].durationMin;
  order.tripDurationMin = order.tripRoutes[0].durationMin;
  order.price = pricing.price;
  order.priceType = pricing.priceType;
  order.destination = pricing.destination;
  order.prepayRequired = pricing.prepayRequired;
  order.priceBreakdown = pricing.breakdown;
  if (order.status === 'driving') {
    // поездка пересчитывается с текущей позиции водителя
    order.drivingStart = Date.now();
    order.tripProgress = 0;
  }
  order.history.push({ at: new Date().toISOString(), status: order.status, note: `назначение: ${oldAddr} → ${order.toAddr}` });
  order.chat.push({ from: 'driver', text: `Пассажир изменил пункт назначения: ${order.toAddr}`, at: new Date().toISOString() });
  saveOrders();
  res.json(orderView(order));
});

// Выбор маршрута водителем (иначе — авто-выбор по кратчайшему, idx 0)
app.post('/api/driver/order/route', driverAuth, (req, res) => {
  const o = [...orders.values()].find(
    (x) => x.driver && x.driver.id === req.driver.id && ['search', 'arrived'].includes(x.status)
  );
  if (!o) return res.status(404).json({ error: 'Активного заказа нет' });
  const idx = Math.floor(Number(req.body && req.body.routeIdx));
  if (!o.tripRoutes || !Number.isInteger(idx) || idx < 0 || idx >= o.tripRoutes.length) {
    return res.status(400).json({ error: 'Неверный номер маршрута' });
  }
  o.tripRouteIdx = idx;
  o.distanceKm = o.tripRoutes[idx].distanceKm;
  o.minutes = o.tripRoutes[idx].durationMin;
  o.tripDurationMin = o.tripRoutes[idx].durationMin;
  saveOrders();
  res.json(orderView(o));
});

// История поездок водителя
app.get('/api/driver/history', driverAuth, (req, res) => {
  const d = req.driver;
  const list = [...orders.values()]
    .filter((o) => o.driver && o.driver.id === d.id && o.status === 'done')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 20)
    .map((o) => ({
      id: o.id, price: o.price, fromAddr: o.fromAddr, toAddr: o.toAddr,
      createdAt: o.createdAt, rating: o.rating ? o.rating.stars : null,
      paid: !!o.paid, paymentMethod: o.paymentMethod || 'card',
      earnings: driverEarnOf(o), payoutStatus: o.payoutStatus || 'pending',
    }));
  res.json(list);
});

// Заработок водителя: сегодня / неделя / месяц / всего (время — по МСК)
const MSK_OFFSET_MS = 3 * 3600 * 1000;
const mskDayKey = (iso) => Math.floor((new Date(iso).getTime() + MSK_OFFSET_MS) / 86400000);

app.get('/api/driver/stats', driverAuth, (req, res) => {
  const now = Date.now();
  const todayKey = mskDayKey(new Date(now).toISOString());
  const mine = [...orders.values()].filter((o) => o.driver && o.driver.id === req.driver.id && o.status === 'done');
  const sum = (arr) => arr.reduce((s, o) => s + driverEarnOf(o), 0);
  const pack = (arr) => ({ earn: sum(arr), trips: arr.length });
  const t = mine.filter((o) => mskDayKey(o.createdAt) === todayKey);
  const w = mine.filter((o) => new Date(o.createdAt).getTime() >= now - 7 * 86400000);
  const m = mine.filter((o) => new Date(o.createdAt).getTime() >= now - 30 * 86400000);
  res.json({ today: pack(t), week: pack(w), month: pack(m), total: pack(mine) });
});

// Профиль водителя: обновить телефон и банк для оплаты
app.post('/api/driver/profile', driverAuth, (req, res) => {
  const b = req.body || {};
  const phone = String(b.phone || '').trim().slice(0, 25);
  const bank = String(b.bank || '').trim().slice(0, 60);
  if (!phone) return res.status(400).json({ error: 'Нужен номер телефона для оплаты' });
  if (!bank) return res.status(400).json({ error: 'Нужен банк для перевода' });
  req.driver.phone = phone;
  req.driver.bank = bank;
  saveDrivers();
  res.json({ driver: Object.assign(driverPublic(req.driver), { phone, bank }) });
});

// Карта для выплат (демо: бренд + последние 4 цифры)
// История поездок этого водителя
app.get('/api/driver/orders', driverAuth, (req, res) => {
  const list = [...orders.values()]
    .filter((o) => o.driver && o.driver.id === req.driver.id)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 60)
    .map((o) => ({
      id: o.id, status: o.status, fromAddr: o.fromAddr, toAddr: o.toAddr || o.destination || '',
      price: o.price, tariff: o.tariff, roundTrip: !!o.roundTrip, stops: o.stops || 0,
      paid: !!o.paid, paymentMethod: o.paymentMethod || 'card', rating: o.rating || null,
      userName: o.userName || '', createdAt: o.createdAt,
    }));
  res.json({ orders: list });
});

app.get('/api/driver/payout-card', driverAuth, (req, res) => {
  res.json(req.driver.payoutCard || null);
});

app.post('/api/driver/payout-card', driverAuth, (req, res) => {
  const b = req.body || {};
  const last4 = String(b.last4 || '').replace(/\D/g, '').slice(-4);
  if (last4.length !== 4) return res.status(400).json({ error: 'Укажите последние 4 цифры карты' });
  req.driver.payoutCard = { brand: String(b.brand || 'Карта').slice(0, 30), last4 };
  saveDrivers();
  res.json({ card: req.driver.payoutCard });
});

app.delete('/api/driver/payout-card', driverAuth, (req, res) => {
  delete req.driver.payoutCard;
  saveDrivers();
  res.json({ ok: true });
});

// Выплата накопленного заработка на карту водителя
app.post('/api/driver/payout', driverAuth, async (req, res) => {
  const d = req.driver;
  if (!d.balance || d.balance <= 0) return res.status(400).json({ error: 'Нет средств к выплате' });
  if (!d.payoutCard || !d.payoutCard.last4) {
    return res.status(400).json({ error: 'Сначала привяжите карту для выплат', needCard: true });
  }
  const amount = d.balance;
  try {
    const p = await payments.createPayout({ amount, description: 'Соточка: выплата ' + d.name });
    d.paidOut = (d.paidOut || 0) + amount;
    d.balance = 0;
    saveDrivers();
    // отметить все отложенные поездки оплаченными
    for (const o of orders.values()) {
      if (o.driver && o.driver.id === d.id && o.status === 'done' && o.payoutStatus === 'pending') {
        o.payoutStatus = 'paid';
        o.payoutId = p.id;
      }
    }
    saveOrders();
    res.json({ status: p.status, paid: true, amount, card: d.payoutCard, mock: p.mock });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// ---------- Админ-панель ----------
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'sotochka-admin';

function requireAdmin(req, res, next) {
  if ((req.headers['x-admin-token'] || '') !== ADMIN_TOKEN) {
    return res.status(401).json({ error: 'Нужен админ-токен в заголовке x-admin-token' });
  }
  next();
}

const ACTIVE_STATUSES = ['search', 'arrived', 'driving'];

// Ключи ЮKassa: статус, запись и сброс (секрет не возвращается)
app.get('/api/admin/payments', requireAdmin, (req, res) => {
  res.json(payments.status());
});

app.post('/api/admin/payments', requireAdmin, (req, res) => {
  const b = req.body || {};
  const shopId = String(b.shopId || '').trim();
  const secret = String(b.secret || '').trim();
  if (!shopId || !secret) return res.status(400).json({ error: 'Нужны оба ключа: Shop ID и секретный ключ' });
  settings.yookassa = { shopId, secret };
  saveSettings();
  payments.configure(settings.yookassa);
  res.json(payments.status());
});

app.delete('/api/admin/payments', requireAdmin, (req, res) => {
  delete settings.yookassa;
  saveSettings();
  payments.configure(null);
  res.json(payments.status());
});

app.get('/api/admin/drivers', requireAdmin, (req, res) => {
  const busyIds = new Set(
    [...orders.values()].filter((o) => ACTIVE_STATUSES.includes(o.status)).map((o) => o.driver.id)
  );
  res.json(drivers.map((d) => ({
    id: d.id, name: d.name, car: d.car, plate: d.plate, lat: d.lat, lon: d.lon,
    rating: d.rating, ratingCount: d.ratingCount || 0, busy: busyIds.has(d.id), online: d.online !== false,
  })));
});

app.post('/api/admin/drivers', requireAdmin, (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const lat = Number(b.lat);
  const lon = Number(b.lon);
  if (!name) return res.status(400).json({ error: 'Укажите имя водителя' });
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return res.status(400).json({ error: 'Укажите координаты lat и lon' });
  const id = 'd' + Date.now().toString(36);
  const d = {
    id,
    name,
    car: String(b.car || '').trim() || '—',
    plate: String(b.plate || '').trim() || '—',
    lat: Math.max(-90, Math.min(90, lat)),
    lon: Math.max(-180, Math.min(180, lon)),
    rating: Math.min(5, Math.max(1, Number(b.rating) || 5)),
    ratingCount: 0,
  };
  drivers.push(d);
  saveDrivers();
  res.status(201).json(d);
});

app.put('/api/admin/drivers/:id', requireAdmin, (req, res) => {
  const d = drivers.find((x) => x.id === req.params.id);
  if (!d) return res.status(404).json({ error: 'Водитель не найден' });
  const b = req.body || {};
  if (b.name !== undefined) d.name = String(b.name).trim() || d.name;
  if (b.car !== undefined) d.car = String(b.car).trim();
  if (b.plate !== undefined) d.plate = String(b.plate).trim();
  if (b.online !== undefined) d.online = !!b.online;
  if (b.lat !== undefined) {
    const v = Number(b.lat);
    if (!Number.isFinite(v)) return res.status(400).json({ error: 'lat должен быть числом' });
    d.lat = v;
  }
  if (b.lon !== undefined) {
    const v = Number(b.lon);
    if (!Number.isFinite(v)) return res.status(400).json({ error: 'lon должен быть числом' });
    d.lon = v;
  }
  if (b.rating !== undefined) {
    const v = Number(b.rating);
    if (!Number.isFinite(v) || v < 1 || v > 5) return res.status(400).json({ error: 'rating — число от 1 до 5' });
    d.rating = Math.round(v * 100) / 100;
  }
  saveDrivers();
  res.json(d);
});

// Удалить водителя может только админ (принудительно, даже если он в поездке)
app.delete('/api/admin/drivers/:id', requireAdmin, (req, res) => {
  const i = drivers.findIndex((x) => x.id === req.params.id);
  if (i === -1) return res.status(404).json({ error: 'Водитель не найден' });
  const [removed] = drivers.splice(i, 1);
  // заказы удалённого водителя отменяем — пассажир получит новый поиск
  let canceled = 0;
  for (const o of orders.values()) {
    if (o.driver && o.driver.id === removed.id && ACTIVE_STATUSES.includes(o.status)) {
      o.status = 'canceled';
      o.history = (o.history || []).concat({ at: new Date().toISOString(), status: 'canceled', note: 'Водитель удалён администратором' });
      canceled++;
    }
  }
  saveDrivers();
  saveOrders();
  res.json({ ok: true, removed: removed.id, canceledOrders: canceled });
});

// Водители на линии (публично: имя, авто, номер, рейтинг — без контактов)
app.get('/api/drivers/online', (req, res) => {
  res.json(drivers
    .filter((d) => d.online !== false)
    .map((d) => ({ id: d.id, name: d.name, car: d.car, plate: d.plate, rating: d.rating })));
});

// Статистика пассажира: поездки, потрачено, любимые направления
app.get('/api/users/:userId/stats', (req, res) => {
  const uid = String(req.params.userId);
  const done = [...orders.values()].filter((o) => o.userId === uid && o.status === 'done');
  const counts = {};
  for (const o of done) {
    const k = String(o.toAddr || o.destination || '').trim();
    if (!k) continue;
    counts[k] = (counts[k] || 0) + 1;
  }
  res.json({
    trips: done.length,
    spent: done.reduce((s, o) => s + (o.price || 0), 0),
    favorites: Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([to, count]) => ({ to, count })),
  });
});

app.get('/api/users/:userId/orders', (req, res) => {
  const list = [...orders.values()]
    .filter((o) => o.userId === req.params.userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(orderView);
  res.json(list);
});

// ---------- Статистика для админа ----------
app.get('/api/admin/stats', requireAdmin, (req, res) => {
  const todayKey = new Date().toISOString().slice(0, 10);
  const all = [...orders.values()];

  const done = all.filter((o) => o.status === 'done');
  const canceled = all.filter((o) => o.status === 'canceled');
  const active = all.filter((o) => ['search', 'arrived', 'driving'].includes(o.status));

  const today = all.filter((o) => (o.createdAt || '').slice(0, 10) === todayKey);
  const doneToday = today.filter((o) => o.status === 'done');
  const canceledToday = today.filter((o) => o.status === 'canceled');
  const revenueToday = doneToday.reduce((s, o) => s + (o.price || 0), 0) + canceledToday.reduce((s, o) => s + (o.cancelFee || 0), 0);
  const revenueAll = done.reduce((s, o) => s + (o.price || 0), 0) + canceled.reduce((s, o) => s + (o.cancelFee || 0), 0);

  // по дням — последние 7 дней
  const byDay = {};
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    byDay[d.toISOString().slice(0, 10)] = { orders: 0, revenue: 0 };
  }
  for (const o of all) {
    const k = (o.createdAt || '').slice(0, 10);
    if (byDay[k]) {
      byDay[k].orders += 1;
      if (o.status === 'done') byDay[k].revenue += o.price || 0;
    }
  }

  // по водителям: поездок, выручка, средний балл
  const byDriver = drivers.map((d) => {
    const list = done.filter((o) => (o.driver || {}).id === d.id);
    const rated = list.filter((o) => o.rating);
    const avg = rated.length
      ? Math.round((rated.reduce((s, o) => s + o.rating.stars, 0) / rated.length) * 100) / 100
      : null;
    return {
      id: d.id, name: d.name, car: d.car,
      trips: list.length,
      revenue: list.reduce((s, o) => s + (o.price || 0), 0),
      avgStars: avg,
      ratingCount: d.ratingCount || 0,
    };
  }).sort((a, b) => b.revenue - a.revenue);

  res.json({
    today: todayKey,
    ordersToday: today.length,
    doneToday: doneToday.length,
    canceledToday: today.filter((o) => o.status === 'canceled').length,
    activeNow: active.length,
    revenueToday,
    avgCheckToday: doneToday.length ? Math.round(revenueToday / doneToday.length) : 0,
    ordersTotal: all.length,
    doneTotal: done.length,
    canceledTotal: canceled.length,
    revenueAll,
    avgCheckAll: done.length ? Math.round(revenueAll / done.length) : 0,
    byDay,
    byDriver,
  });
});

const PORT = process.env.PORT || 3000;

(async () => {
  await restoreFromGithub();
  app.listen(PORT, () => {
    console.log('Соточка API: http://localhost:' + PORT);
    if (GH_TOKEN && GH_REPO) console.log('github sync: данные хранятся в репозитории ' + GH_REPO + ' (' + GH_FILE + ')');
    else console.log('github sync: не настроен — данные живут до перезапуска (задайте SOTOCHKA_GITHUB_TOKEN и SOTOCHKA_GITHUB_REPO)');
    // доразгон зависших заказов (после падения или перезагрузки сервера)
    let resumed = 0;
    for (const o of orders.values()) {
      if (['search', 'arrived', 'driving'].includes(o.status)) {
        resumeSimulation(o);
        resumed += 1;
      }
    }
    if (resumed) console.log('Доразгон: возобновлено активных заказов:', resumed);
  });
})();

module.exports = { app, orders, drivers, resumeSimulation };

// при остановке — дозаписываем хранилище без ожидания дебаунса
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    store.flush('orders', [...orders.values()].slice(-500).map(({ simTimer, ...o }) => o));
    store.flush('drivers', driversSnapshot());
    if (stateDirty && GH_TOKEN && GH_REPO) ghPutState().catch(() => {});
    setTimeout(() => process.exit(0), 800);
  });
}
