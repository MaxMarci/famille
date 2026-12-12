/* Écran de la maison — ES5 volontairement (vieilles tablettes) */
(function () {
  'use strict';

  var state = null;
  var weather = null;
  var members = {};
  var msgIndex = 0;
  var lastFetchOk = Date.now();
  var DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
  var MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

  function $(id) { return document.getElementById(id); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function hm(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function toMin(s) { var p = s.split(':'); return +p[0] * 60 + +p[1]; }
  function nowMin() { var d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
  function dateKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

  function xhr(method, url, body, cb) {
    var r = new XMLHttpRequest();
    r.open(method, url, true);
    r.withCredentials = true;
    if (body) r.setRequestHeader('Content-Type', 'application/json');
    r.onreadystatechange = function () {
      if (r.readyState !== 4) return;
      if (r.status === 401) { location.reload(); return; }
      var data = null;
      try { data = JSON.parse(r.responseText); } catch (e) { /* ignore */ }
      cb(r.status >= 200 && r.status < 300 ? null : (r.status || 'réseau'), data);
    };
    r.timeout = 15000;
    r.send(body ? JSON.stringify(body) : null);
  }

  // ---------------------------------------------------------------- données
  function load() {
    xhr('GET', '/api/display/state', null, function (err, data) {
      if (err || !data) {
        if (Date.now() - lastFetchOk > 3 * 60000) document.body.className += document.body.className.indexOf('is-offline') < 0 ? ' is-offline' : '';
        return;
      }
      lastFetchOk = Date.now();
      document.body.className = document.body.className.replace(/\s*is-offline/g, '');
      state = data;
      members = {};
      for (var i = 0; i < data.members.length; i++) members[data.members[i].id] = data.members[i];
      render();
    });
  }

  function loadWeather() {
    if (state && state.settings && state.settings.show_weather === false) { weather = null; renderWeather(); return; }
    xhr('GET', '/api/display/weather', null, function (err, data) {
      if (!err && data && !data.unavailable) { weather = data; renderWeather(); }
    });
  }

  // ---------------------------------------------------------------- rendu
  function itemColor(it) {
    if (it.color) return it.color;
    var ids = it.member_ids || [];
    if (ids.length === 1 && members[ids[0]]) return members[ids[0]].color;
    return '#a497ff';
  }

  function who(ids, withNames) {
    var html = '';
    ids = ids || [];
    var total = 0;
    for (var k in members) if (members.hasOwnProperty(k)) total++;
    // toute la famille : un seul pictogramme
    if (ids.length > 2 && ids.length >= total) {
      return '<div class="who"><span class="av" style="background:rgba(255,255,255,.18)">👪</span>' + (withNames ? '<span class="nm">Toute la famille</span>' : '') + '</div>';
    }
    for (var i = 0; i < ids.length; i++) {
      var m = members[ids[i]];
      if (!m) continue;
      html += '<span class="av" style="background:' + esc(m.color) + '55">' + esc(m.avatar) + '</span>';
      if (withNames) html += '<span class="nm">' + esc(m.name) + '</span>';
    }
    return html ? '<div class="who">' + html + '</div>' : '';
  }

  function timeText(it) {
    if (it.all_day) return 'Toute la journée';
    return it.end ? it.start + ' → ' + it.end : it.start;
  }

  // élément en cours : début passé et fin non atteinte (ou 20 min sans heure de fin)
  function isCurrent(it, n) {
    if (it.all_day || !it.start) return false;
    var s = toMin(it.start);
    var e = it.end ? toMin(it.end) : s + 20;
    return s <= n && n < e;
  }

  function setTheme(n) {
    var cls = n < 5 * 60 ? 't-late' : n < 11 * 60 ? 't-morning' : n < 17 * 60 ? 't-day' : n < 21 * 60 ? 't-evening' : 't-late';
    var b = document.body;
    b.className = b.className.replace(/\bt-\w+\b/g, '').replace(/\s+/g, ' ') + ' ' + cls;
  }

  function inNight(n) {
    var s = state && state.settings;
    if (!s || !s.night_start || !s.night_end) return false;
    var a = toMin(s.night_start);
    var b = toMin(s.night_end);
    return a > b ? (n >= a || n < b) : (n >= a && n < b);
  }

  function render() {
    if (!state) return;
    var d = new Date();
    var n = nowMin();
    var today = state.today;
    // si le jour a changé, on recharge
    if (today && today.date !== dateKey(d)) { load(); return; }

    setTheme(n);
    $('title').innerHTML = esc(state.settings.title);
    $('date').innerHTML = esc(DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()]);
    $('holiday').innerHTML = today.holiday ? '🌴 ' + esc(today.holiday) : '';

    var night = inNight(n);
    if (night) {
      if (document.body.className.indexOf('is-night') < 0) document.body.className += ' is-night';
      renderNight();
      return;
    }
    document.body.className = document.body.className.replace(/\s*is-night/g, '');

    var items = today.items;
    var allday = [], timed = [], tasks = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.kind === 'task' && (it.all_day || !it.start)) tasks.push(it);
      else if (it.all_day) allday.push(it);
      else timed.push(it);
    }

    // toute la journée
    var h = '';
    for (i = 0; i < allday.length; i++) {
      h += '<div class="pill" style="border-left-color:' + esc(itemColor(allday[i])) + '">' + esc(allday[i].icon) + ' ' + esc(allday[i].title) + '</div>';
    }
    $('allday').innerHTML = h;
    renderHealth();
    renderMeals();

    // maintenant
    var current = [], upcoming = [];
    for (i = 0; i < timed.length; i++) {
      if (isCurrent(timed[i], n)) current.push(timed[i]);
      else if (toMin(timed[i].start) > n) upcoming.push(timed[i]);
    }
    var nowBox = $('now');
    var label = 'Maintenant';
    var showList = current;
    var soon = false;
    if (!current.length && upcoming.length) {
      // rien en cours : on met en avant le prochain créneau
      var first = toMin(upcoming[0].start);
      showList = [];
      for (i = 0; i < upcoming.length && toMin(upcoming[i].start) === first; i++) showList.push(upcoming[i]);
      upcoming = upcoming.slice(showList.length);
      var delta = first - n;
      label = delta <= 60 ? 'Dans ' + delta + ' min' : 'Prochainement · ' + showList[0].start.replace(':', 'h');
      soon = true;
    }
    $('now-label').innerHTML = esc(label);
    if (!showList.length) {
      nowBox.innerHTML = '<div class="empty">' + (n < 12 * 60 ? '☀️ Belle journée !' : n < 18 * 60 ? '🌈 Temps libre !' : '✨ Plus rien de prévu aujourd\'hui') + '</div>';
    } else {
      h = '';
      var multi = showList.length > 1 ? ' multi' : '';
      for (i = 0; i < Math.min(showList.length, 3); i++) {
        var c = showList[i];
        var pct = 0;
        if (!soon && c.end) pct = Math.max(0, Math.min(100, (n - toMin(c.start)) / (toMin(c.end) - toMin(c.start)) * 100));
        h += '<div class="now-card' + multi + (soon ? ' soon' : '') + (c.checked ? ' checked' : '') + '" data-key="' + esc(c.key) + '" style="border-left-color:' + esc(itemColor(c)) + '">'
          + '<div class="emo">' + esc(c.icon) + '</div>'
          + '<div class="txt"><div class="ttl">' + esc(c.title) + '</div><div class="when">' + esc(timeText(c)) + (c.location ? ' · 📍 ' + esc(c.location) : '') + '</div>'
          + who(c.member_ids, true) + '</div>'
          + (c.checked ? '<div class="tick">✅</div>' : '')
          + (pct ? '<div class="bar" style="width:' + pct.toFixed(1) + '%"></div>' : '') + '</div>';
      }
      nowBox.innerHTML = h;
    }

    // ensuite (ou demain en soirée)
    var nextBox = $('next');
    var nextLabel = 'Ensuite';
    var list = upcoming.slice(0, 4);
    var tomorrowFrom = state.settings.show_tomorrow_from ? toMin(state.settings.show_tomorrow_from) : 24 * 60;
    var isTomorrow = false;
    if (list.length < 2 && n >= tomorrowFrom && state.tomorrow) {
      list = [];
      for (i = 0; i < state.tomorrow.items.length && list.length < 4; i++) {
        if (state.tomorrow.items[i].kind !== 'task') list.push(state.tomorrow.items[i]);
      }
      nextLabel = 'Demain';
      isTomorrow = true;
    }
    $('next-label').innerHTML = esc(nextLabel);
    if (!list.length) {
      nextBox.innerHTML = '<div class="empty">🌙 Rien d\'autre</div>';
    } else {
      h = '';
      for (i = 0; i < list.length; i++) {
        var x = list[i];
        h += '<div class="next-item' + (x.checked && !isTomorrow ? ' checked' : '') + '"' + (isTomorrow ? '' : ' data-key="' + esc(x.key) + '"') + ' style="border-left-color:' + esc(itemColor(x)) + '">'
          + '<div class="t">' + esc(x.all_day ? '—' : x.start) + '</div><div class="e">' + esc(x.icon) + '</div>'
          + '<div class="n">' + esc(x.title) + '</div>' + who(x.member_ids, false) + '</div>';
      }
      nextBox.innerHTML = h;
    }

    // tâches du jour
    h = '';
    for (i = 0; i < tasks.length; i++) {
      var t = tasks[i];
      h += '<div class="task' + (t.checked ? ' checked' : '') + (t.late ? ' late' : '') + '" data-key="' + esc(t.key) + '">'
        + '<span class="box">' + (t.checked ? '✓' : '') + '</span>' + esc(t.icon) + '&nbsp;' + esc(t.title) + '</div>';
    }
    $('tasks').innerHTML = h;

    renderMessage();
  }

  // bandeau discret quand quelqu'un est malade (module Santé)
  function tempColor(v) {
    if (v < 37.5) return '#7ee2a8';
    if (v < 38) return '#f5d76e';
    if (v < 39) return '#ffa064';
    return '#ff7a85';
  }
  function renderHealth() {
    var list = state.health || [];
    var now = new Date().getTime();
    var h = '';
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      var parts = [];
      if (m.temp != null) {
        parts.push('🌡️ <b style="color:' + tempColor(m.temp) + '">' + m.temp.toFixed(1).replace('.', ',') + '°</b> <span class="h-at">' + hm(new Date(m.temp_at)) + '</span>');
      }
      for (var j = 0; j < m.meds.length; j++) {
        var md = m.meds[j];
        var next = new Date(md.next);
        parts.push('💊 ' + esc(md.name) + (next.getTime() <= now ? ' <b class="h-ok">possible</b>' : ' dès <b>' + hm(next) + '</b>'));
      }
      h += '<div class="h-item" style="border-left-color:' + esc(m.color) + '"><span class="h-av">' + esc(m.avatar) + '</span> ' +
        esc(m.name) + ' · ' + parts.join(' · ') + '</div>';
    }
    $('health').innerHTML = h;
  }

  // repas du jour (module Repas) : « Ce midi : 🍝 Pâtes bolognaise · Ce soir : 🥧 Quiche »
  function renderMeals() {
    var list = state.meals || [];
    var h = '';
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      h += '<div class="m-item"><span class="m-lbl">' + esc(m.label) + '</span><span class="m-emo">' + esc(m.emoji) + '</span>'
        + '<span class="m-ttl">' + esc(m.title) + '</span></div>';
    }
    $('meals').innerHTML = h;
  }

  function renderNight() {
    var d = new Date();
    $('night-clock').innerHTML = hm(d);
    var t = state.tomorrow;
    var n = nowMin();
    // après minuit, « demain matin » = aujourd'hui
    var day = n < 12 * 60 ? state.today : t;
    var first = null;
    if (day) {
      for (var i = 0; i < day.items.length; i++) {
        var it = day.items[i];
        if (!it.all_day && it.start && (day !== state.today || toMin(it.start) > n)) { first = it; break; }
      }
    }
    $('night-next').innerHTML = first ? (day === state.today ? 'Ce matin' : 'Demain') + ' · ' + esc(first.start) + ' ' + esc(first.icon) + ' ' + esc(first.title) : '';
  }

  function renderMessage() {
    var box = $('message');
    var msgs = state.messages || [];
    if (!msgs.length) { box.innerHTML = ''; return; }
    var m = msgs[msgIndex % msgs.length];
    box.innerHTML = esc(m.icon) + ' ' + esc(m.text);
  }

  function rotateMessage() {
    if (!state || !state.messages || state.messages.length < 2) return;
    var box = $('message');
    box.className = 'message fade';
    setTimeout(function () { msgIndex++; renderMessage(); box.className = 'message'; }, 700);
  }

  // météo : codes WMO
  function wIcon(code, isDay) {
    if (code === 0) return isDay ? '☀️' : '🌙';
    if (code <= 2) return isDay ? '⛅' : '☁️';
    if (code === 3) return '☁️';
    if (code <= 48) return '🌫️';
    if (code <= 57) return '🌦️';
    if (code <= 67) return '🌧️';
    if (code <= 77) return '❄️';
    if (code <= 82) return '🌧️';
    if (code <= 86) return '🌨️';
    return '⛈️';
  }
  function wTip(w) {
    if (w.code >= 71 && w.code <= 86) return 'Bonnet et gants ! 🧤';
    if (w.rain >= 50) return 'Prends ton parapluie ☂️';
    if (w.min <= 5) return 'Mets ton gros manteau 🧥';
    if (w.max >= 28) return 'Casquette et de l\'eau 🧢';
    if (w.min <= 12) return 'Prends une veste 🧥';
    return '';
  }
  function renderWeather() {
    var box = $('weather');
    if (!weather) { box.innerHTML = ''; return; }
    var tip = wTip(weather);
    box.innerHTML = '<span class="w-ico">' + wIcon(weather.code, weather.isDay) + '</span><div><div class="w-temp">' + weather.temp + '°</div>'
      + '<div class="w-tip">' + weather.min + '° / ' + weather.max + '°' + (tip ? ' · ' + esc(tip) : '') + '</div></div>';
  }

  // ---------------------------------------------------------------- interactions
  function stars(x, y) {
    var emos = ['⭐', '✨', '🌟', '💫'];
    for (var i = 0; i < 6; i++) {
      var s = document.createElement('div');
      s.className = 'star';
      s.innerHTML = emos[i % emos.length];
      s.style.left = (x - 20 + Math.random() * 40) + 'px';
      s.style.top = (y - 20) + 'px';
      s.style.setProperty && s.style.setProperty('--dx', (Math.random() * 30 - 15) + 'vw');
      document.body.appendChild(s);
      (function (el) { setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 1300); })(s);
    }
  }

  function findItem(key) {
    if (!state) return null;
    var items = state.today.items;
    for (var i = 0; i < items.length; i++) if (items[i].key === key) return items[i];
    return null;
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    while (t && t !== document.body && !(t.getAttribute && t.getAttribute('data-key'))) t = t.parentNode;
    if (!t || t === document.body || !t.getAttribute) return;
    var key = t.getAttribute('data-key');
    var it = findItem(key);
    if (!it) return;
    it.checked = !it.checked;
    if (it.checked) stars(e.clientX, e.clientY);
    render();
    xhr('POST', '/api/display/check', { date: state.today.date, key: key, checked: it.checked }, function () {});
  });

  // plein écran + écran toujours allumé
  var wakeLock = null;
  function keepAwake() {
    try {
      if (navigator.wakeLock && !wakeLock) {
        navigator.wakeLock.request('screen').then(function (l) {
          wakeLock = l;
          l.addEventListener('release', function () { wakeLock = null; });
        })['catch'](function () {});
      }
    } catch (e) { /* non supporté */ }
  }
  $('clock').addEventListener('click', function () {
    var el = document.documentElement;
    var req = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen;
    if (req && !(document.fullscreenElement || document.webkitFullscreenElement)) req.call(el);
    keepAwake();
  });
  document.addEventListener('touchstart', keepAwake, { passive: true });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { keepAwake(); load(); } });

  // ---------------------------------------------------------------- boucles
  function tickClock() {
    var t = hm(new Date());
    $('clock').innerHTML = t;
    $('night-clock').innerHTML = t;
  }
  var lastMinute = -1;
  setInterval(function () {
    tickClock();
    var n = nowMin();
    if (n !== lastMinute) { lastMinute = n; render(); }
  }, 1000);
  setInterval(load, 60 * 1000);
  setInterval(loadWeather, 20 * 60 * 1000);
  setInterval(rotateMessage, 12 * 1000);
  // rechargement complet toutes les 6 h (mises à jour de l'appli, fuites mémoire)
  setTimeout(function () { location.reload(); }, 6 * 3600 * 1000);

  tickClock();
  load();
  setTimeout(loadWeather, 1500);
})();
