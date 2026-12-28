'use strict';

(() => {
  const render = (container, config) => {
    const locale = typeof config?.locale === 'string' && config.locale ? config.locale : 'zh-CN';
    const dateElement = document.createElement('div');
    dateElement.className = 'home-clock-date';
    const timeElement = document.createElement('div');
    timeElement.className = 'home-clock-time';
    if (config?.showDate !== false) container.append(dateElement);
    if (config?.showTime !== false) container.append(timeElement);
    const update = () => {
      const now = new Date();
      if (config?.showDate !== false) {
        try {
          const day = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric' }).format(now);
          const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(now);
          dateElement.textContent = `${day} ${weekday}`;
        } catch {
          dateElement.textContent = now.toLocaleDateString();
        }
      }
      if (config?.showTime !== false) {
        try {
          timeElement.textContent = now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
        } catch {
          timeElement.textContent = now.toLocaleTimeString();
        }
      }
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  };
  window.AssosarPlugins.registerWidget('clock', render);
})();
