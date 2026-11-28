// --- Мост «сайт WB Pulse ↔ расширение» (world ISOLATED на домене сайта) ---
// Домены сайта — в manifest.json (content_scripts → matches этого файла): скрипт работает только там.
// Сайт присылает { source: 'wb-promos', type: 'REQUEST', requestId, force }; мост сразу отвечает ACK (сайт так узнаёт,
// что расширение установлено), передаёт запрос фоновому скрипту и возвращает RESULT или ERROR с тем же requestId.
(() => {
  'use strict';
  window.addEventListener('message', event => {
    const message = event.data;
    if (event.source !== window || event.origin !== location.origin) return;
    if (!message || message.source !== 'wb-promos' || message.type !== 'REQUEST') return;
    const requestId = String(message.requestId || '');
    if (!/^[\w-]{6,80}$/.test(requestId)) return;
    const reply = data => window.postMessage(Object.assign({ source: 'wb-promos', requestId }, data), location.origin);
    reply({ type: 'ACK', version: chrome.runtime.getManifest().version });
    chrome.runtime.sendMessage({ kind: 'promos-request', force: message.force === true }, response => {
      if (chrome.runtime.lastError || !response) {
        reply({ type: 'ERROR', error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'Расширение не ответило' });
        return;
      }
      if (!response.ok) reply({ type: 'ERROR', error: response.error, loginRequired: Boolean(response.loginRequired) });
      else
        reply({
          type: 'RESULT',
          cached: Boolean(response.cached),
          fetchedAt: response.fetchedAt,
          supplier: response.supplier || null,
          goods: response.goods || null
        });
    });
  });
})();
