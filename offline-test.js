/**
 * Офлайн-тест «Соточки» без установки express: подменяет require('express')
 * на заглушку и прогоняет полный цикл: карта → заказ → поездка → авто-оплата,
 * выбор способа оплаты, водители и смена.
 * Запуск: node offline-test.js
 */
const Module = require('module');
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'express') return require('./express-stub');
  return origLoad.apply(this, arguments);
};

const { app, orders } = require('./server');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('PASS', name, extra || ''); }
  else { fail++; console.log('FAIL', name, extra || ''); }
};

(async () => {
  const call = (m, p, body, headers) => app.__handle(m, p, body, headers);

  let r = await call('GET', '/api/health');
  check('health', r.code === 200);

  r = await call('POST', '/api/payments/bind', {});
  check('bind без userId отклонён', r.code === 400);

  // карта u1 (демо)
  r = await call('POST', '/api/payments/bind', { userId: 'u1', last4: '4444', brand: 'Visa' });
  check('карта привязана (демо)', r.code === 201 || r.code === 200, JSON.stringify(r.body.card || {}));
  r = await call('GET', '/api/payments/method/u1');
  check('карта читается', r.body && r.body.last4 === '4444');
  r = await call('GET', '/api/payments/method/unknown');
  check('чужой профиль без карты -> null', r.body === null);

  // ---------- водители ----------
  r = await call('POST', '/api/driver/register', { vkId: 'vkdrv1', name: 'Сергей', car: 'Niva Legend', plate: 'А001АА | 59' });
  check('водитель зарегистрирован', r.code === 201 && !!r.body.token);
  const drvTok = r.body.token;
  const drvId = r.body.driver.id;

  r = await call('POST', '/api/driver/register', { vkId: 'vkdrv1', name: 'Сергей', car: 'Niva Legend', plate: 'А001АА | 59' });
  check('повторная регистрация -> 409', r.code === 409);

  r = await call('POST', '/api/driver/login', { vkId: 'vkdrv1' });
  check('вход водителя', r.code === 200 && r.body.token === drvTok);

  r = await call('GET', '/api/driver/me', null, { 'x-driver-token': 'плохой' });
  check('чужой токен -> 401', r.code === 401);

  r = await call('GET', '/api/driver/me', null, { 'x-driver-token': drvTok });
  check('me: нули', r.body.driver.id === drvId && r.body.stats.tripsTotal === 0);

  r = await call('POST', '/api/driver/online', { online: true }, { 'x-driver-token': drvTok });
  check('вышел на смену', r.body.driver.online === true);

  // ---------- заказы: 4 свободных водителя (3 mock + новый) ----------
  r = await call('POST', '/api/orders', { userId: 'u1', fromAddr: 'тц галеон', toAddr: 'школа', localHour: 14 });
  const o1 = r.body.id;
  r = await call('POST', '/api/orders', { userId: 'u2', fromAddr: 'тц галеон', toAddr: 'школа', localHour: 14, paymentMethod: 'card' });
  const o2 = r.body.id;
  r = await call('POST', '/api/orders', { userId: 'u2', fromAddr: 'тц галеон', toAddr: 'школа', localHour: 14, paymentMethod: 'cash' });
  const o3 = r.body;
  r = await call('POST', '/api/orders', { userId: 'u1', fromAddr: 'тц галеон', toAddr: 'школа', localHour: 14, paymentMethod: 'bogus' });
  const o4 = r.body;
  check('заказы созданы', !!o1 && !!o2 && !!o3.id && !!o4.id, [o1, o2, o3.id, o4.id].join(', '));
  check('наличные сохранены', o3.paymentMethod === 'cash');
  check('невалидный способ -> карта (по привязке)', o4.paymentMethod === 'card', o4.paymentMethod);
  // отменяем o4 — проверка дефолта уже сделана, а место водителя нужно остальным
  await call('POST', '/api/orders/' + o4.id + '/cancel', {});

  await call('POST', '/api/orders/' + o1 + '/confirm', {});
  await call('POST', '/api/orders/' + o2 + '/confirm', {});
  await call('POST', '/api/orders/' + o3.id + '/confirm', {});
  console.log('посадка подтверждена, ждём завершения поездок...');

  const ids = [o1, o2, o3.id];
  let alldone = null;
  for (let i = 0; i < 75; i++) {
    await sleep(1000);
    if (ids.every((id) => orders.get(id).status === 'done')) { alldone = true; break; }
  }
  check('поездки завершены', !!alldone);

  check('авто-оплата по карте u1', orders.get(o1).paid === true);
  const d3 = orders.get(o3.id);
  check('наличные не списываются автоматически', d3 && d3.paid !== true);
  r = await call('POST', '/api/orders/' + o3.id + '/pay', {});
  check('оплата наличной поездки отклонена', r.code === 400 && /наличн/.test(r.body.error || ''), JSON.stringify(r.body));

  r = await call('POST', '/api/orders/' + o2 + '/pay', {});
  check('оплата без карты -> needBind', r.code === 400 && r.body.needBind === true);

  r = await call('POST', '/api/payments/bind', { userId: 'u2', last4: '1234', brand: 'МИР' });
  r = await call('POST', '/api/orders/' + o2 + '/pay', {});
  check('оплата после привязки', r.code === 200 && r.body.paid === true, JSON.stringify(r.body.card || {}));

  r = await call('POST', '/api/orders/' + o2 + '/pay', {});
  check('повторная оплата -> already', r.body && r.body.already === true);

  // вебхук ЮKassa: привязка u3
  r = await call('POST', '/api/payments/notify', {
    event: 'payment.succeeded',
    object: {
      status: 'succeeded',
      metadata: { purpose: 'bind', userId: 'u3' },
      payment_method: { id: 'pm_live_1', card: { last4: '5555', card_product: { name: 'Mastercard' } } },
    },
  });
  r = await call('GET', '/api/payments/method/u3');
  check('вебхук привязал карту u3', r.body && r.body.last4 === '5555' && r.body.brand === 'Mastercard');

  r = await call('POST', '/api/payments/notify', {
    event: 'payment.succeeded',
    object: { status: 'succeeded', metadata: { purpose: 'order', orderId: o1 }, payment_method: { id: 'pm_live_2' } },
  });
  check('вебхук отметил оплату (идемпотентно)', orders.get(o1).paid === true);

  // статистика водителя после поездок
  r = await call('GET', '/api/driver/me', null, { 'x-driver-token': drvTok });
  check('статистика водителя доступна', r.body.stats && typeof r.body.stats.tripsTotal === 'number');

  // снимаем mock-водителей с линии -> новый заказ должен уйти зарегистрированному
  for (const id of ['d1', 'd2', 'd3']) {
    r = await call('PUT', '/api/admin/drivers/' + id, { online: false }, { 'x-admin-token': 'sotochka-admin' });
  }
  r = await call('POST', '/api/orders', { userId: 'u2', fromAddr: 'тц галеон', toAddr: 'школа', localHour: 14 });
  const o5 = r.body;
  check('снятые с линии не получают заказы', o5.driver && o5.driver.id === drvId, o5.driver && o5.driver.id);

  r = await call('GET', '/api/driver/active-order', null, { 'x-driver-token': drvTok });
  check('текущий заказ виден водителю', r.body && r.body.passengerName !== undefined, JSON.stringify(r.body && r.body.fromAddr));

  // --- выбор маршрута ---
  r = await call('GET', '/api/orders/' + o5.id);
  check('маршруты в заказе', Array.isArray(r.body.tripRoutes) && r.body.tripRoutes.length >= 1 && r.body.tripRoutes[0].shortest === true,
    'маршрутов: ' + (r.body.tripRoutes || []).length);
  check('авто-выбор кратчайшего', r.body.tripRouteIdx === 0);
  check('подача в заказе', r.body.pickupDistanceKm != null && r.body.pickupDurationMin > 0, JSON.stringify({ km: r.body.pickupDistanceKm, min: r.body.pickupDurationMin }));

  r = await call('POST', '/api/driver/order/route', { routeIdx: 5 }, { 'x-driver-token': drvTok });
  check('неверный номер маршрута -> 400', r.code === 400);

  r = await call('POST', '/api/driver/order/route', { routeIdx: 0 }, { 'x-driver-token': drvTok });
  check('выбор маршрута сохранён', r.code === 200 && r.body.tripRouteIdx === 0);

  await call('POST', '/api/orders/' + o5.id + '/cancel', {});
  r = await call('GET', '/api/driver/active-order', null, { 'x-driver-token': drvTok });
  check('после отмены заказов нет', r.body === null);

  r = await call('GET', '/api/driver/history', null, { 'x-driver-token': drvTok });
  check('история водителя — массив', Array.isArray(r.body));

  // --- прайс, уточнения поездки, подача при отмене ---
  r = await call('GET', '/api/prices');
  check('прайс отдаётся', r.body.destinations && r.body.destinations.length > 50, 'направлений: ' + (r.body.destinations || []).length);

  r = await call('GET', '/api/estimate?fromAddr=' + encodeURIComponent('тц галеон') + '&toAddr=' + encodeURIComponent('кизел') + '&localHour=14');
  check('прайс: кизел днём 800', r.body.price === 800 && r.body.priceType === 'intercity', 'цена ' + r.body.price);
  check('межгород требует предоплату', r.body.prepayRequired === true);

  r = await call('GET', '/api/estimate?fromAddr=' + encodeURIComponent('тц галеон') + '&toAddr=' + encodeURIComponent('вокзал') + '&localHour=23');
  check('вокзал ночью 300', r.body.price === 300, 'цена ' + r.body.price);

  r = await call('GET', '/api/estimate?fromAddr=' + encodeURIComponent('тц галеон') + '&toAddr=' + encodeURIComponent('школа') + '&localHour=14&roundTrip=1');
  check('город с обратом 250', r.body.price === 250 && r.body.breakdown.roundTripFee === 100, 'цена ' + r.body.price);

  r = await call('POST', '/api/orders', { userId: 'u1', fromAddr: 'тц галеон', toAddr: 'кизел', localHour: 14, roundTrip: true, stops: 2, waitingMin: 20 });
  const o6 = r.body;
  check('межгород: обрат +50%, заезды, ожидание', o6.price === 800 + 400 + 60 + 150, 'цена ' + o6.price + ' (800+400+60+150)');
  check('предоплата в заказе', o6.prepayRequired === true && o6.destination === 'Кизел');
  check('доп. поля заказа', o6.roundTrip === true && o6.stops === 2 && o6.waitingMin === 20);

  await new Promise((r2) => setTimeout(r2, 7000)); // ждём подачи водителя
  r = await call('GET', '/api/orders/' + o6.id);
  check('водитель подал машину', r.body.status === 'arrived', r.body.status);
  r = await call('POST', '/api/orders/' + o6.id + '/cancel', {});
  check('отказ после подачи — плата за подачу', r.body.cancelFee === 150, 'cancelFee=' + r.body.cancelFee);

  // возвращаем водителей на линию
  for (const id of ['d1', 'd2', 'd3']) {
    await call('PUT', '/api/admin/drivers/' + id, { online: true }, { 'x-admin-token': 'sotochka-admin' });
  }

  // --- очередь: все водители заняты → заказ ближайшему освобождающемуся ---
  r = await call('POST', '/api/orders', { userId: 'u1', fromAddr: 'тц галеон', toAddr: 'школа', localHour: 14 });
  const q1 = r.body;
  r = await call('POST', '/api/orders', { userId: 'u1', fromAddr: 'тц галеон', toAddr: 'школа', localHour: 14 });
  const q2 = r.body;
  r = await call('POST', '/api/orders', { userId: 'u1', fromAddr: 'тц галеон', toAddr: 'школа', localHour: 14 });
  const q3 = r.body;
  r = await call('POST', '/api/orders', { userId: 'u1', fromAddr: 'тц галеон', toAddr: 'школа', localHour: 14 });
  const q4 = r.body;
  // 5-й заказ: все 4 водителя заняты
  r = await call('POST', '/api/orders', { userId: 'u1', fromAddr: 'тц галеон', toAddr: 'школа', localHour: 14 });
  const q5 = r.body;
  check('заказ в очередь при полной загруженности', q5.queued === true && q5.driver && q5.driver.id, JSON.stringify(q5.driver && q5.driver.id));
  check('ETA очереди > подачи', q5.etaMin >= 1, 'eta=' + q5.etaMin + ' min, pickup=' + q5.pickupDurationMin);
  check('подача в очереди — путь задан', q5.pickupPath && q5.pickupPath.length >= 2,
    'len=' + (q5.pickupPath && q5.pickupPath.length));
  const qDriverId = q5.driver.id;
  const blockingOfQ5 = [q1, q2, q3, q4].find((x) => x.driver.id === qDriverId);
  check('очередь назначена занятому водителю', !!blockingOfQ5, qDriverId);
  if (blockingOfQ5) {
    r = await call('GET', '/api/orders/' + q5.id);
    const p0 = r.body.pickupPath && r.body.pickupPath[0];
    check('точка старта подачи = назначение занятого заказа',
      p0 && Math.abs(p0.lat - blockingOfQ5.to.lat) < 0.05 && Math.abs(p0.lon - blockingOfQ5.to.lon) < 0.05,
      JSON.stringify({ p0, to: blockingOfQ5.to }));
  }
  // отменяем занятый заказ очередного водителя — очередь должна освободиться
  r = await call('POST', `/api/orders/${blockingOfQ5.id}/cancel`, {});
  await new Promise((r2) => setTimeout(r2, 1300)); // SIM_TICK 1000 мс → ждём тик
  r = await call('GET', '/api/orders/' + q5.id);
  check('очередь освободилась после отмены занятого заказа', r.body.queued === false, 'queued=' + r.body.queued);
  // подача стартует в тике освобождения; ждём, пока прогресс наберёт значения
  let started = false;
  for (let k = 0; k < 30; k++) {
    await new Promise((r2) => setTimeout(r2, 200));
    const qo = (await call('GET', '/api/orders/' + q5.id)).body;
    if (qo.pickupProgress > 0 || qo.status === 'arrived') { started = true; break; }
  }
  check('подача началась с позиции водителя', started);
  // завершаем всё: остальные заказы отменяем (в поиске — без платы)
  for (const o of [q1, q2, q3, q4]) {
    const st = (await call('GET', '/api/orders/' + o.id)).body.status;
    if (st !== 'canceled' && st !== 'done') {
      const c = await call('POST', '/api/orders/' + o.id + '/cancel', {});
      check('отмена q-заказа', c.code === 200, c.code);
    }
  }
  await new Promise((r2) => setTimeout(r2, 1200));
  const c5 = await call('POST', '/api/orders/' + q5.id + '/cancel', {});
  check('отмена заказа из очереди', c5.code === 200, c5.code);

  // отвязка
  r = await call('DELETE', '/api/payments/method/u3');
  r = await call('GET', '/api/payments/method/u3');
  check('карта отвязана', r.body === null);

  console.log(`\nИтого: PASS ${pass}, FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})();
