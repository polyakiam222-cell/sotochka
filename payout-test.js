/**
 * Тест выплат водителям. Два прогона (PHASE=1 и PHASE=2), потому что
 * полный цикл поездки занимает ~60 секунд реального времени.
 * PHASE=1: карта выплат → заказ → завершение → авто-выплата.
 * PHASE=2: без карты → заказ → накопление баланса → ручная выплата.
 */
const Module = require('module');
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'express') return require('./express-stub');
  return origLoad.apply(this, arguments);
};

const { app, orders, drivers } = require('./server');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('PASS', name, extra || ''); }
  else { fail++; console.log('FAIL', name, extra || ''); }
};

(async () => {
  const call = (m, p, body, headers) => app.__handle(m, p, body, headers);
  const phase = process.env.PHASE || '1';
  const H = () => ({ 'x-driver-token': tok });

  let r = await call('POST', '/api/driver/register', { vkId: 'vkdrv1', name: 'Сергей', car: 'Niva Legend', plate: 'А001АА | 59' });
  let tok;
  if (r.code === 201) tok = r.body.token;
  else { r = await call('POST', '/api/driver/login', { vkId: 'vkdrv1' }); tok = r.body.token; }
  check('вход водителя', !!tok);

  if (phase === '1') {
    r = await call('POST', '/api/driver/payout', {}, H());
    check('выплата без средств -> 400', r.code === 400);

    r = await call('POST', '/api/driver/payout-card', { brand: 'Сбер', last4: '1111' }, H());
    check('карта выплат привязана', r.body && r.body.card && r.body.card.last4 === '1111');

    r = await call('POST', '/api/driver/online', { online: true }, H());
    check('на смене', r.body.driver.online === true);
    for (const id of ['d1', 'd2', 'd3']) {
      await call('PUT', '/api/admin/drivers/' + id, { online: false }, { 'x-admin-token': 'sotochka-admin' });
    }

    r = await call('POST', '/api/orders', { userId: 'u1', fromAddr: 'тц галеон', toAddr: 'школа', localHour: 14 });
    const oid = r.body.id;
    check('заказ назначен водителю', r.body.driver && r.body.driver.vkId === 'vkdrv1');
    await sleep(7000);
    await call('POST', '/api/orders/' + oid + '/confirm', {});
    console.log('ждём завершения поездки...');
    let done = false;
    for (let i = 0; i < 75; i++) { await sleep(1000); if (orders.get(oid).status === 'done') { done = true; break; } }
    check('поездка завершена', done);

    const o = orders.get(oid);
    const d = drivers.find((x) => x.vkId === 'vkdrv1');
    const expectEarn = o.price; // 100%
    check('начислено 100% водителю', o.driverEarnings === expectEarn, o.driverEarnings + ' из ' + o.price);
    check('авто-выплата на карту', o.payoutStatus === 'paid' && d.balance === 0 && d.paidOut === expectEarn,
      'paidOut=' + d.paidOut + ' balance=' + d.balance);
    r = await call('GET', '/api/driver/me', null, H());
    check('статистика: заработок 100%', r.body.stats.earningsTotal === expectEarn, JSON.stringify(r.body.stats));
  } else {
    r = await call('DELETE', '/api/driver/payout-card', null, H());
    check('карта отвязана', r.body && r.body.ok);

    r = await call('POST', '/api/driver/online', { online: true }, H());
    for (const id of ['d1', 'd2', 'd3']) {
      await call('PUT', '/api/admin/drivers/' + id, { online: false }, { 'x-admin-token': 'sotochka-admin' });
    }

    r = await call('POST', '/api/orders', { userId: 'u2', fromAddr: 'тц галеон', toAddr: 'школа', localHour: 14, paymentMethod: 'cash' });
    const oid = r.body.id;
    await sleep(7000);
    await call('POST', '/api/orders/' + oid + '/confirm', {});
    console.log('ждём завершения поездки (наличные, карта не привязана)...');
    let done = false;
    for (let i = 0; i < 75; i++) { await sleep(1000); if (orders.get(oid).status === 'done') { done = true; break; } }
    check('поездка завершена', done);

    const o = orders.get(oid);
    const d = drivers.find((x) => x.vkId === 'vkdrv1');
    check('заработок на балансе, выплата отложена', o.payoutStatus === 'pending' && d.balance === o.driverEarnings && d.balance > 0,
      'balance=' + d.balance);

    r = await call('POST', '/api/driver/payout', {}, H());
    check('выплата без карты -> needCard', r.code === 400 && r.body.needCard === true);

    await call('POST', '/api/driver/payout-card', { brand: 'МИР', last4: '2222' }, H());
    const balBefore = d.balance;
    r = await call('POST', '/api/driver/payout', {}, H());
    check('ручная выплата прошла', r.body && r.body.paid === true && r.body.amount === balBefore, 'amount=' + (r.body && r.body.amount));
    r = await call('GET', '/api/driver/me', null, H());
    check('баланс обнулился, всё выплачено', r.body.stats.balance === 0 && r.body.stats.paidOut === r.body.stats.earningsTotal,
      JSON.stringify({ balance: r.body.stats.balance, paidOut: r.body.stats.paidOut, earn: r.body.stats.earningsTotal }));

    r = await call('GET', '/api/driver/history', null, H());
    const row = r.body.find((x) => x.id === oid);
    check('история: выплата отмечена', row && row.earnings > 0 && row.payoutStatus === 'paid');
  }

  console.log(`\nPHASE ${phase}: PASS ${pass}, FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})();
