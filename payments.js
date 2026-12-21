/**
 * Оплата поездок «Соточки» через ЮKassa.
 * Без ключей (YOOKASSA_SHOP_ID / YOOKASSA_SECRET) работает демо-режим:
 * платежи имитируются мгновенно — удобно для разработки и показа.
 * Для реальных денег: создай магазин на https://yookassa.ru и задай
 * обе переменные окружения — тогда вызовы идут в API ЮKassa, а подтверждение
 * приходит вебхуком на POST /api/payments/notify.
 */
const crypto = require('crypto');

const YOOKASSA_API = 'https://api.yookassa.ru/v3';
const shopId = process.env.YOOKASSA_SHOP_ID || '';
const secret = process.env.YOOKASSA_SECRET || '';

// Ключи можно задать и в рантайме — из админ-панели (хранятся в data/settings.json)
let runtime = null;

function creds() {
  if (runtime && runtime.shopId && runtime.secret) return runtime;
  if (shopId && secret) return { shopId, secret };
  return null;
}

function isLiveNow() { return Boolean(creds()); }

function configure(cfg) {
  runtime = (cfg && cfg.shopId && cfg.secret)
    ? { shopId: String(cfg.shopId).trim(), secret: String(cfg.secret).trim() }
    : null;
}

function status() {
  const c = creds();
  return {
    mode: c ? 'live' : 'mock',
    shopId: c ? c.shopId : '',
    source: !c ? '' : (runtime && c === runtime ? 'admin' : 'env'),
  };
}

/**
 * Создаёт платёж. Возвращает { id, status, confirmationUrl, paymentMethodId, mock }.
 * saveCard — сохранить платёжный метод для последующих списаний;
 * paymentMethodId — списать по ранее сохранённому методу.
 */
async function createPayment({ amount, description, saveCard, paymentMethodId, metadata }) {
  if (!isLiveNow()) {
    return { id: 'mock-' + crypto.randomBytes(8).toString('hex'), status: 'pending', confirmationUrl: null, mock: true };
  }
  const body = {
    amount: { value: Number(amount).toFixed(2), currency: 'RUB' },
    capture: true,
    description: String(description || 'Соточка'),
    metadata: metadata || {},
  };
  if (saveCard) body.save_payment_method = true;
  if (paymentMethodId) body.payment_method_id = paymentMethodId;

  const res = await fetch(YOOKASSA_API + '/payments', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotence-Key': crypto.randomUUID(),
      Authorization: 'Basic ' + Buffer.from(creds().shopId + ':' + creds().secret).toString('base64'),
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error('ЮKassa: ' + ((data && (data.description || data.message)) || 'HTTP ' + res.status));
  }
  return {
    id: data.id,
    status: data.status,
    confirmationUrl: data.confirmation ? data.confirmation.confirmation_url : null,
    mock: false,
  };
}

/**
 * Разбирает уведомление вебхука. Возвращает { ok, metadata, method }.
 * method — сохранённый платёжный метод: { id, brand, last4 } или null.
 */
function applyNotification(object) {
  if (!object || object.status !== 'succeeded') return { ok: false };
  const pm = object.payment_method || {};
  const method = pm.id
    ? { id: pm.id, brand: (pm.card && pm.card.card_product && pm.card.card_product.name) || 'Карта', last4: (pm.card && pm.card.last4) || '----' }
    : null;
  return { ok: true, metadata: object.metadata || {}, method };
}

/**
 * Выплата водителю. Демо-режим имитирует мгновенный перевод.
 * Реальные выплаты — отдельный продукт ЮKassa (нужен договор на выплаты и
 * зарегистрированные адресаты выплат); без него живой режим честно отклоняется.
 */
async function createPayout({ amount, description, metadata }) {
  if (!isLiveNow()) {
    return { id: 'mockpayout-' + crypto.randomBytes(8).toString('hex'), status: 'succeeded', mock: true };
  }
  // ЮKassa payouts: POST /v3/payouts с зарегистрированным payout_destination_id.
  // Подключение описано в README — код готов, но без договораAPI вернёт ошибку.
  const body = {
    amount: { value: Number(amount).toFixed(2), currency: 'RUB' },
    description: String(description || 'Соточка: выплата водителю'),
    metadata: metadata || {},
  };
  const res = await fetch(YOOKASSA_API + '/payouts', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotence-Key': crypto.randomUUID(),
      Authorization: 'Basic ' + Buffer.from(creds().shopId + ':' + creds().secret).toString('base64'),
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error('Выплаты ЮKassa: ' + ((data && (data.description || data.message)) || 'HTTP ' + res.status));
  }
  return { id: data.id, status: data.status, mock: false };
}

module.exports = { createPayment, createPayout, applyNotification, isLiveNow, configure, status };
