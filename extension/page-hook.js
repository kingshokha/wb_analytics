// --- Страница цен кабинета WB (world MAIN, document_start): перехват запроса и выгрузка товаров с акциями ---
// Работает только во вкладке, которую открыло само расширение: в адресе метка #wbsync=<номер запроса>. В обычной
// вкладке кабинета скрипт сразу выходит и ничего не трогает.
// Приложение кабинета само запрашивает list/goods/filter с заголовком AuthorizeV3. Скрипт ловит этот первый запрос
// (fetch или XMLHttpRequest), берёт его заголовки и с ними же выгружает все страницы товаров. Заголовки живут только
// в памяти вкладки: не сохраняются, не пишутся в консоль и не передаются — наружу (page-relay.js → background.js →
// сайт) уходят только товары и акции. Только чтение: никаких других запросов к WB, никаких нажатий на странице.
(() => {
  'use strict';
  const match = /[#&]wbsync=([\w-]{6,80})/.exec(location.hash);
  const core = window.__wbPromoCore;
  if (!match || !core) return;
  const requestId = match[1];
  const nativeFetch = window.fetch;
  let started = false;
  const post = message => window.postMessage(Object.assign({ source: 'wb-promos-page', requestId }, message), location.origin);

  async function run(url, headers) {
    post({ type: 'PROGRESS', loaded: 0 });
    try {
      const goods = await core.collectGoods(
        async offset => {
          const response = await nativeFetch.call(window, url, {
            method: 'POST',
            headers,
            credentials: 'include',
            body: JSON.stringify(core.pageBody(offset))
          });
          if (response.status === 401) throw new Error('WB не принял вход (401) — войдите в кабинет WB заново');
          if (!response.ok) throw new Error(`WB ответил ${response.status}`);
          return response.json();
        },
        loaded => post({ type: 'PROGRESS', loaded })
      );
      const name = (
        document.querySelector('[data-testid*="supplier" i] [class*="name" i], [class*="supplier-name" i]')?.textContent || ''
      ).trim();
      post({
        type: 'DATA',
        goods: goods.map(core.slimGood),
        supplier: { id: core.supplierFromCookies(document.cookie), name: name.slice(0, 120) }
      });
    } catch (error) {
      post({ type: 'FAIL', error: String((error && error.message) || error) });
    }
  }
  function start(url, headers) {
    if (started || !headers) return;
    started = true;
    run(String(url), headers);
  }

  window.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' || input instanceof URL ? String(input) : input && input.url;
      if (!started && core.isGoodsFilterUrl(url))
        start(url, core.pickHeaders((init && init.headers) || (input instanceof Request ? input.headers : null)));
    } catch {
      /* перехват не должен ломать приложение кабинета */
    }
    return nativeFetch.apply(this, arguments);
  };

  const xhrInfo = new WeakMap(),
    { open, setRequestHeader, send } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (method, url) {
    xhrInfo.set(this, { url: String(url), headers: [] });
    return open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const info = xhrInfo.get(this);
    if (info) info.headers.push([name, value]);
    return setRequestHeader.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    try {
      const info = xhrInfo.get(this);
      if (info && !started && core.isGoodsFilterUrl(info.url)) start(new URL(info.url, location.href).href, core.pickHeaders(info.headers));
    } catch {
      /* перехват не должен ломать приложение кабинета */
    }
    return send.apply(this, arguments);
  };
})();
