'use strict';
// Время в конце каждой ошибки и предупреждения в окне сервера: «Карточки кабинета 1: fetch failed (09.12.2026 14:27:38)».
// Время — по часам компьютера. Подключается один раз при запуске сервера (server.js).

const pad = number => String(number).padStart(2, '0');

function logTime(date = new Date()) {
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function addTimeToErrors() {
  for (const method of ['error', 'warn']) {
    const original = console[method].bind(console);
    console[method] = (...args) => original(...args, `(${logTime()})`);
  }
}

module.exports = { addTimeToErrors, logTime };
