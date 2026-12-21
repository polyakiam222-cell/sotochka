/**
 * Заглушка express только для офлайн-тестов (offline-test.js).
 * Реализует минимальный роутер: маршруты, :параметры, query, JSON-body.
 * В проде используется настоящий express из node_modules.
 */
function match(pattern, path) {
  const a = pattern.split('/').filter(Boolean);
  const b = path.split('?')[0].split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i][0] === ':') params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

function express() {
  const mw = [];
  const routes = [];
  const app = {
    use(fn) { mw.push(fn); },
    get(p, ...hs) { routes.push({ m: 'GET', p, hs }); },
    post(p, ...hs) { routes.push({ m: 'POST', p, hs }); },
    put(p, ...hs) { routes.push({ m: 'PUT', p, hs }); },
    delete(p, ...hs) { routes.push({ m: 'DELETE', p, hs }); },
    static() { return (req, res, next) => next && next(); },
    listen(port, cb) { if (cb) cb(); return { close() {} }; },
    // прямой вызов без HTTP — для тестов
    async __handle(method, url, body, headers) {
      const [pathname, qs] = url.split('?');
      const query = Object.fromEntries(new URLSearchParams(qs || ''));
      const req = { method, url, path: pathname, query, headers: headers || {}, params: {}, body: body || {} };
      let code = 200;
      let bodyOut = null;
      let sent = false;
      const res = {
        setHeader() {},
        status(c) { code = c; return this; },
        sendStatus(c) { code = c; bodyOut = null; sent = true; return this; },
        json(d) { bodyOut = d; sent = true; return this; },
        send(d) { bodyOut = d; sent = true; return this; },
        end(d) { bodyOut = d; sent = true; return this; },
      };
      for (const m of mw) {
        let nextCalled = false;
        await m(req, res, () => { nextCalled = true; });
        if (sent) return { code, body: bodyOut };
        if (!nextCalled) break;
      }
      for (const r of routes) {
        if (r.m !== method) continue;
        const params = match(r.p, pathname);
        if (params) {
          req.params = params;
          for (const h of r.hs) {
            let calledNext = false;
            await h(req, res, async () => { calledNext = true; });
            if (sent) return { code, body: bodyOut };
            if (!calledNext) return { code, body: bodyOut };
          }
          return { code, body: bodyOut };
        }
      }
      return { code: 404, body: { error: 'not found' } };
    },
  };
  return app;
}
express.json = () => (req, res, next) => next && next();
express.static = () => (req, res, next) => next && next();
module.exports = express;
