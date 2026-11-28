// --- Страница цен кабинета WB (world ISOLATED): передаёт данные из page-hook.js в фоновый скрипт ---
// Скрипт в world MAIN не может обращаться к chrome.runtime, поэтому присылает сообщение на страницу, а этот — дальше.
// Только во вкладке с меткой #wbsync=<номер> (её открыло расширение), только свои сообщения с той же страницы.
(() => {
  'use strict';
  const match = /[#&]wbsync=([\w-]{6,80})/.exec(location.hash);
  if (!match) return;
  const requestId = match[1];
  window.addEventListener('message', event => {
    const message = event.data;
    if (event.source !== window || event.origin !== location.origin) return;
    if (!message || message.source !== 'wb-promos-page' || message.requestId !== requestId) return;
    if (!['PROGRESS', 'DATA', 'FAIL'].includes(message.type)) return;
    chrome.runtime.sendMessage({
      kind: 'promos-page',
      requestId,
      type: message.type,
      loaded: message.loaded,
      goods: message.goods,
      supplier: message.supplier,
      error: message.error
    });
  });
})();
