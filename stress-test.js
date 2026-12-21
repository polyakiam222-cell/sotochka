/**
 * Стресс-тест «Соточки»: N итераций (STRESS_FROM..STRESS_TO) с заказами,
 * отменами на разных этапах и сменой пункта назначения во время поездки.
 * Тайминги ускорены через env (PICKUP_MS, WAIT_CONFIRM_MS, TRIP_SPEEDUP).
 */
process.env.PICKUP_MS = '300';
process.env.WAIT_CONFIRM_MS = '1200';
process.env.TRIP_SPEEDUP = '0.02';
process.env.TRIP_MIN_MS = '1500';
process.env.TRIP_MAX_MS = '2500';
process.env.SIM_TICK_MS = '50';

const Module = require('module');
const origLoad = Module._load;
Module._load = function (request) {
  if (request === 'express') return require('./express-stub');
  return origLoad.apply(this, arguments);
};

const fs = require('fs');
const { app, orders, drivers, users } = require('./server');
const { computePrice } = require('./prices');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const assert = (cond, msg, extra) => {
  if (cond) { pass++; }
  else { fail++; console.log('FAIL', msg, extra || ''); }
};

const FROM = ['тц галеон', 'автостанция', 'больница'];
const TO = ['школа', 'вокзал', 'кизел', 'пермь', 'усьва', 'нагорнский', 'александровск', 'шумихинский', 'углеуральский', 'больница'];
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const USERS = ['u1', 'u2', 'u3', 'u4', 'u5'];

function globalInvariants(tag) {
  const all = [...orders.values()];
  const act = all.filter((o) => ['search', 'arrived', 'driving'].includes(o.status));
  const seen = new Set();
  const queuedSeen = new Set();
  for (const o of act) {
    const did = o.driver && o.driver.id;
    assert(did, tag + ': у активного заказа есть водитель', o.id);
    if (o.queued) {
      assert(!queuedSeen.has(did), tag + ': у водителя не больше одного заказа в очереди', did);
      queuedSeen.add(did);
    } else {
      assert(!seen.has(did), tag + ': у водителя не больше одного активного заказа', did);
      seen.add(did);
    }
    const d = drivers.find((x) => x.id === did);
    assert(d && d.online !== false, tag + ': назначенный водитель на смене', did);
  }
  // учёт заработка: balance + paidOut = сумма начислений по завершённым
  for (const d of drivers) {
    if (!d.token && !['d1', 'd2', 'd3'].includes(d.id)) continue;
    const earn = all.filter((o) => o.status === 'done' && o.driver && o.driver.id === d.id)
      .reduce((s, o) => s + (o.driverEarnings || 0), 0);
    assert((d.balance || 0) + (d.paidOut || 0) === earn,
      tag + ': баланс+выплачено = начислено у ' + d.id, `b=${d.balance} po=${d.paidOut} earn=${earn}`);
  }
}

async function waitStatus(id, status, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const o = orders.get(id);
    if (o.status === status) return o;
    if (o.status === 'canceled' || o.status === 'done') return o;
    await sleep(50);
  }
  return orders.get(id);
}

(async () => {
  const call = (m, p, body, h) => app.__handle(m, p, body, h);
  const fromN = Number(process.env.STRESS_FROM || '1');
  const toN = Number(process.env.STRESS_TO || '50');

  // привяжем карты двум пользователям (демо-платежи)
  await call('POST', '/api/payments/bind', { userId: 'u1', card: { brand: 'Visa', last4: '1111' } });
  await call('POST', '/api/payments/bind', { userId: 'u2', card: { brand: 'МИР', last4: '2222' } });

  const idsSeen = new Set();
  let changed = 0, cancels = 0, completed = 0, destFails = 0;

  for (let i = fromN; i <= toN; i++) {
    const tag = `ит. ${i}`;
    const userId = USERS[i % USERS.length];
    const hour = i % 6 === 0 ? 23 : 14;
    const cityFee = hour >= 22 ? 200 : 150;
    const fromAddr = pick(FROM);
    let toAddr = pick(TO);
    const scenario = i % 5;

    const r = await call('POST', '/api/orders', {
      userId, fromAddr, toAddr, localHour: hour,
      paymentMethod: i % 3 === 0 ? 'cash' : 'card',
    });
    if (r.code === 503) { console.log(`ит. ${i}: нет свободных водителей — пропуск`); await sleep(600); continue; }
    assert(r.code === 201, tag + ': заказ создан', r.code);
    const oid = r.body.id;
    assert(!idsSeen.has(oid), tag + ': id уникален', oid);
    idsSeen.add(oid);
    const basePrice = r.body.price;

    // иногда меняем назначение ещё до подачи — только в сценарии 0 (обычное завершение)
    if (i % 3 === 0 && scenario === 0) {
      const newTo = pick(TO.filter((x) => x !== toAddr));
      const ch = await call('POST', `/api/orders/${oid}/destination`, { toAddr: newTo });
      assert(ch.code === 200, tag + ': смена назначения в поиске', ch.code);
      if (ch.code === 200) {
        changed++;
        assert(ch.body.toAddr === newTo, tag + ': адрес обновился', ch.body.toAddr);
        const want = computePrice({ toAddr: newTo, km: ch.body.distanceKm, hour, roundTrip: false, stops: 0, waitingMin: 0, tariff: { title: 'Эконом', min: 199, perKm: 15, perMin: 5 } });
        assert(ch.body.price === want.price, tag + ': цена пересчитана', `${ch.body.price} vs ${want.price}`);
        toAddr = newTo;
      }
    }

    if (scenario === 1) {
      // отмена как можно раньше; проверяем плату по фактическому статусу на момент отмены
      const stBefore = orders.get(oid).status;
      const c = await call('POST', `/api/orders/${oid}/cancel`, {});
      cancels++;
      assert(c.code === 200 && c.body.status === 'canceled', tag + ': отменен в поиске');
      if (stBefore === 'search') assert(!c.body.cancelFee, tag + ': без платы за подачу', c.body.cancelFee);
      else assert(c.body.cancelFee === cityFee, tag + ': плата за подачу', c.body.cancelFee);
    } else if (scenario === 2) {
      // отмена после подачи; если поездка успела завершиться из-за сетевых задержек — считаем завершённой
      const o = await waitStatus(oid, 'arrived', 4000);
      if (o.status === 'done') {
        completed++;
      } else {
        assert(o.status === 'arrived', tag + ': водитель подал', o.status);
        const c = await call('POST', `/api/orders/${oid}/cancel`, {});
        cancels++;
        assert(c.code === 200 && c.body.cancelFee === cityFee, tag + ': плата за подачу', c.body.cancelFee);
      }
    } else if (scenario === 3) {
      // отмена в пути
      const o1 = await waitStatus(oid, 'arrived', 3000);
      assert(o1.status === 'arrived', tag + ': подача', o1.status);
      await call('POST', `/api/orders/${oid}/confirm`, {});
      const o2 = await waitStatus(oid, 'driving', 2000);
      assert(o2.status === 'driving', tag + ': поездка началась', o2.status);
      await sleep(80);
      const c = await call('POST', `/api/orders/${oid}/cancel`, {});
      cancels++;
      assert(c.code === 200 && c.body.cancelFee === cityFee, tag + ': плата за подачу в пути', c.body.cancelFee);
    } else {
      // доезжаем; смена назначения в пути
      const o1 = await waitStatus(oid, 'arrived', 4000);
      const alreadyDone = o1.status === 'done';
      if (!alreadyDone) {
        assert(o1.status === 'arrived', tag + ': подача', o1.status);
        await call('POST', `/api/orders/${oid}/confirm`, {});
        await waitStatus(oid, 'driving', 3000);
        await sleep(150);
      } else {
        await sleep(200); // сети могла подлагать — даём дожить циклу симуляции
      }
      if (scenario === 4) {
        const newTo = pick(TO.filter((x) => x !== toAddr));
        const ch = await call('POST', `/api/orders/${oid}/destination`, { toAddr: newTo });
        assert(ch.code === 200, tag + ': смена назначения в пути', ch.code + ' ' + JSON.stringify(ch.body).slice(0, 80));
        if (ch.code === 200) {
          changed++;
          toAddr = newTo;
          assert(ch.body.toAddr === newTo, tag + ': адрес обновился в пути');
          assert(ch.body.tripProgress === 0, tag + ': прогресс сброшен');
          const chatOk = (ch.body.chat || []).some((m) => /изменил пункт назначения/.test(m.text || ''));
          assert(chatOk, tag + ': водитель уведомлён в чате');
        }
      }
      const fin = await waitStatus(oid, 'done', 6000);
      assert(fin.status === 'done', tag + ': поездка завершена', fin.status);
      if (fin.status === 'done') {
        completed++;
        const price = orders.get(oid).price;
        const o = orders.get(oid);
        assert(o.driverEarnings === price, tag + ': водителю 100%', `${o.driverEarnings} vs ${price}`);
        const d = drivers.find((x) => x.id === (o.driver && o.driver.id));
        if (d.payoutCard) {
          assert(o.payoutStatus === 'paid' && d.balance === 0, tag + ': авто-выплата', o.payoutStatus);
        } else {
          assert(o.payoutStatus === 'pending' && (d.balance || 0) >= price, tag + ': заработок на балансе', o.payoutStatus);
        }
      }
    }

    globalInvariants(tag);
  }

  // финальные глобальные проверки
  const all = [...orders.values()];
  const active = all.filter((o) => ['search', 'arrived', 'driving'].includes(o.status));
  assert(active.length === 0, 'все заказы в финальном состоянии', 'активных: ' + active.length);
  const ids = all.map((o) => o.id);
  assert(new Set(ids).size === ids.length, 'нет дубликатов id');
  for (const f of ['data/orders.json', 'data/drivers.json']) {
    try { JSON.parse(fs.readFileSync(f, 'utf8')); assert(true, f + ' — валидный JSON'); }
    catch (e) { assert(false, f + ' повреждён', e.message); }
  }
  const totalOrders = all.length;
  console.log(`\nИтерации: ${fromN}..${toN} · заказов: ${totalOrders} · завершено: ${completed} · отменено: ${cancels} · смен назначения: ${changed}`);
  console.log(`Стресс: PASS ${pass}, FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})();
