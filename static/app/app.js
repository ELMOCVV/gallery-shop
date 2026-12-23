(() => {
  'use strict';
  const tg = window.Telegram && Telegram.WebApp;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ICON_BACK = '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>';
  const ICON_X = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const ICON_GIFT = '<svg viewBox="0 0 24 24"><rect x="3.5" y="8.5" width="17" height="4" rx="1"/><path d="M5 12.5V20h14v-7.5M12 8.5V20"/><path d="M12 8.5S10.6 4 8.2 4.4C6.4 4.7 6.6 7.6 9 8.5M12 8.5s1.4-4.5 3.8-4.1c1.8.3 1.6 3.2-.8 4.1"/></svg>';
  const ICON_NEXT = '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';
  const ICON_BAG = '<svg viewBox="0 0 24 24"><path d="M3 4.5h2.2l2.2 10a1.7 1.7 0 0 0 1.7 1.3h7.6a1.7 1.7 0 0 0 1.6-1.2L20.3 8H6.1"/><circle cx="9.6" cy="19.6" r="1.25"/><circle cx="17" cy="19.6" r="1.25"/></svg>';   // корзина-тележка из магазина

  // обращения к серверу; в песочнице (claude.ai) их подменяет sandbox.js — сам код витрины тот же
  const API = window.SANDBOX || {
    catalog: () => fetch('/api/catalog').then(r => r.json()),
    me: initData => fetch('/api/me', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ init_data: initData }) }).then(r => r.json()),
    order: async body => {
      const r = await fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || 'Ошибка');
      return d;
    },
    promo: async code => {
      const r = await fetch('/api/promo-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || 'Промокод не подошёл');
      return d;
    },
  };

  const S = { data: null, cat: null, sub: null, query: '', kind: '', product: null, sel: {}, photo: null, img: null, mode: 'cart', sale: false };   // sale — каталог открыт с плашки SALE: только картины со скидкой
  // без меню «Сохранить изображение» и перетаскивания картинок (скачать всё равно можно только с водяным знаком)
  document.addEventListener('contextmenu', e => { if (e.target.closest('img, canvas')) e.preventDefault(); });
  document.addEventListener('dragstart', e => { if (e.target.closest('img, canvas')) e.preventDefault(); });
  const PROMO_KEY = 'promo_hidden', CART_KEY = 'cart_v1', CODE_KEY = 'promo_code_v1';

  if (tg) {
    tg.ready(); tg.expand();
    try { tg.setHeaderColor('#0f0e0d'); tg.setBackgroundColor('#0f0e0d'); tg.setBottomBarColor && tg.setBottomBarColor('#0f0e0d'); } catch (e) { }
    try { tg.disableVerticalSwipes && tg.disableVerticalSwipes(); } catch (e) { }
  }
  const haptic = {
    tap() { try { tg.HapticFeedback.impactOccurred('light'); } catch (e) { } },
    soft() { try { tg.HapticFeedback.impactOccurred('soft'); } catch (e) { } },
    ok() { try { tg.HapticFeedback.notificationOccurred('success'); } catch (e) { } },
    sel() { try { tg.HapticFeedback.selectionChanged(); } catch (e) { } },
    err() { try { tg.HapticFeedback.notificationOccurred('error'); } catch (e) { } },
  };
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
  };
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 2600);
  }
  // нормализация для поиска: регистр, ё→е, ї/і/є → и/е, знаки препинания
  const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[ії]/g, 'и').replace(/є/g, 'е').replace(/ґ/g, 'г')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const money = v => `${Number(v).toLocaleString('ru-RU')} ${S.data.settings.currency || 'грн'}`;
  const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 10 || h >= 20) ? b : c; };
  const typeOf = p => S.data.types.find(t => t.id === p.type_id);
  const prod = id => S.data.products.find(p => p.id === +id);
  // ---------- скидки с таймером ----------
  // S.data.sale = {left: миллисекунд до конца}; у картин со скидкой p.sale = {ключ комбинации: новая цена}
  const ICON_CLOCK = '<svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2h6"/></svg>';
  let saleEnd = 0;
  const wasNow = (was, now) => now ? `<s>${money(was)}</s>${money(now)}` : money(was);
  // самый дешёвый вариант со скидкой — его цену показываем на плитке, с ним же картина открывается
  function saleBest(p) {
    const t = p && p.sale && typeOf(p); if (!t) return null;
    return Shop.combos(t, p).map(c => ({ ...c, was: c.price, now: Shop.salePrice(t, p, c.sel) })).filter(c => c.now).sort((a, b) => a.now - b.now)[0] || null;
  }
  // подпись под ценой: у холста — версия, на которую действует скидка
  function saleNote(p, best) {
    const t = typeOf(p), o = t.options.find(x => x.kind === 'choice' && best.sel[x.id] != null);
    return o ? `версия ${(o.values.find(v => v.id === best.sel[o.id]) || {}).name}` : t.name.toLowerCase();
  }
  // сколько осталось: больше суток — только дни, последние 24 часа — живой отсчёт (скидки и 1+1=3)
  const pad2 = n => String(n).padStart(2, '0');
  function leftText(till) {
    const ms = till - Date.now();
    if (ms > 864e5) { const d = Math.ceil(ms / 864e5); return `Ещё ${d} ${plural(d, 'день', 'дня', 'дней')}`; }
    const s = Math.max(0, Math.ceil(ms / 1000));
    return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor(s / 60) % 60)}:${pad2(s % 60)}`;
  }
  const leftHtml = (till = saleEnd) => `<b class="left" data-till="${till}">${leftText(till)}</b>`;
  const bundleEnd = () => { const pr = bundle(); return pr && pr.ends_at ? new Date(pr.ends_at + 'T23:59:59').getTime() : 0; };
  setInterval(() => {
    if (!S.data) return;
    if (saleEnd && Date.now() >= saleEnd) { dropSale(); refreshSale(); }
    if (bundleEnd() && Date.now() > bundleEnd()) { S.data.promos = S.data.promos.filter(p => p.kind !== 'bundle3'); cleanCart(); renderHome(); renderCart(); }
    document.querySelectorAll('.left').forEach(el => { const t = leftText(+el.dataset.till); if (el.textContent !== t) el.textContent = t; });
  }, 1000);
  function startSale() {
    if (!S.data.sale || !(S.data.sale.left > 0)) return dropSale();
    saleEnd = Date.now() + S.data.sale.left;
  }
  function dropSale() { saleEnd = 0; S.data.sale = null; S.data.products.forEach(p => { delete p.sale; }); }
  // время вышло, пока человек в витрине: везде возвращаем обычные цены
  function refreshSale() {
    S.sale = false;
    renderHome(); renderGrid(); renderCart();
    if (S.product && !$('product').hidden) { updatePrice(); if (C.open != null) renderOpts(); }
  }
  const saleList = () => S.data.products.map(p => ({ p, best: saleBest(p) })).filter(r => r.best);
  // «SALE» контуром — на месте и в размере «1+1=3» (Archivo ExtraBold в кривых: у обводки текста видны лишние линии внутри букв)
  const SALE_WORD = '<svg class="sale-word" viewBox="0 0 383 100" preserveAspectRatio="none" role="img" aria-label="SALE"><path d="M46 101.7Q36.5 101.7 28.2 100.1Q19.9 98.4 13.6 94.6Q7.3 90.8 3.6 84.6Q0 78.5 0 69.4V68.1Q0 67.4 0.1 67H25.3Q25.3 67.4 25.3 68Q25.2 68.7 25.2 69.1Q25.2 73.8 27.6 76.6Q30 79.5 34.4 80.7Q38.7 82 44.5 82Q47.7 82 50.5 81.7Q53.3 81.4 55.5 80.6Q57.6 79.9 59.3 78.8Q61 77.7 61.8 76.2Q62.6 74.7 62.6 72.6Q62.6 69.3 60 67.1Q57.5 64.9 53.2 63.5Q48.9 62 43.5 60.7Q38.1 59.4 32.3 57.9Q26.5 56.5 21.1 54.3Q15.7 52.1 11.4 48.8Q7.1 45.4 4.6 40.4Q2 35.4 2 28.2Q2 20.4 5.4 14.6Q8.7 8.9 14.6 5.2Q20.5 1.6 28.2 -0.1Q36 -1.7 44.7 -1.7Q53.3 -1.7 60.8 0Q68.3 1.7 74.1 5.5Q79.9 9.2 83.2 14.8Q86.5 20.4 86.6 28.2V30H61.6V29Q61.6 25.6 59.8 23.1Q57.9 20.5 54.3 19Q50.7 17.5 45.3 17.5Q39.9 17.5 36.2 18.5Q32.5 19.5 30.5 21.4Q28.5 23.3 28.5 25.9Q28.5 29.1 31.1 31.1Q33.6 33.2 38 34.6Q42.4 36.1 47.7 37.3Q53.1 38.6 58.9 40Q64.6 41.3 70 43.4Q75.4 45.6 79.8 48.8Q84.1 52.1 86.7 56.9Q89.2 61.7 89.2 68.6Q89.2 80.5 83.6 87.8Q78 95.1 68.2 98.4Q58.4 101.7 46 101.7ZM98.2 100 135.8 0H167.1L204.6 100H176.8L170.9 82.7H131L125 100ZM137.2 63.2H164.5L157.3 42.1Q156.7 40.5 155.9 38.1Q155.1 35.7 154.3 33Q153.5 30.3 152.8 27.5Q152.1 24.7 151.4 22.7H150.3Q149.8 25.5 148.7 29L146.6 36Q145.4 39.4 144.5 42.1ZM213.6 100V0H239.7V78.6H290.5V100ZM299.5 100V0H382V20.4H325.5V39.2H374.9V59.1H325.5V79.6H383V100Z"/></svg>';
  // плашка на главной — такая же, как у 1+1=3; по нажатию — каталог, где только картины со скидкой
  function renderSale() {
    const list = saleList(), a = list.find(r => baseOf(r.p) === 'canvas'), b = list.find(r => baseOf(r.p) === 'poster');
    const two = [...new Set([a, b, ...list].filter(r => r && r.p.thumb_url))].slice(0, 2);   // картина и постер, если есть оба
    $('saleSec').hidden = !list.length;
    $('saleSec').innerHTML = list.length ? `<div class="deal sale press" id="saleCard" data-in>
      <div class="duo">${two.map((r, i) => `<div class="p p${i + 1}">${canvasFor(r.p)}</div>`).join('')}</div>
      <div class="gift-tag">СКИДКИ</div>
      <div class="t"><div class="timer">${ICON_CLOCK}${leftHtml()}</div>
        ${SALE_WORD}<div class="sub">Распродажа картин и постеров</div>
        <button class="go">Выбрать</button></div></div>` : '';
  }
  const bundle = () => S.data.promos.find(p => p.kind === 'bundle3');

  // ---------- «Назад» в Telegram и блокировка прокрутки ----------
  const backStack = [];
  function pushBack(fn) { backStack.push(fn); if (tg) tg.BackButton.show(); }
  function popBack(fn) { const i = backStack.lastIndexOf(fn); if (i >= 0) backStack.splice(i, 1); if (!backStack.length && tg) tg.BackButton.hide(); }
  if (tg) tg.BackButton.onClick(() => { const fn = backStack[backStack.length - 1]; fn && fn(); });
  let locks = 0;
  const lock = () => { if (locks++ === 0) document.body.style.overflow = 'hidden'; };
  const unlock = () => { if (--locks <= 0) { locks = 0; document.body.style.overflow = ''; } };

  // ---------- заказ (корзина) ----------
  let cart = store.get(CART_KEY) || [];   // [{product_id, sel, promo?, gift?}]
  const saveCart = () => store.set(CART_KEY, cart);
  function itemInfo(it) {
    // «Ваша картина» — своя цена и параметры; свой размер — цену назовёт менеджер (ask), в сумму и акцию не входит
    if (it.custom) { const pr = cuPriceOf(it.custom); return { p: CUSTOM_P, t: { name: 'Холст' }, price: pr || 0, ask: !pr, names: cuNames(it.custom), custom: true }; }
    const p = prod(it.product_id), t = p && typeOf(p);
    if (!p || !t) return null;
    const price = Shop.price(t, p, it.sel || {});
    if (!price) return null;
    const names = Shop.visible(t, p, it.sel).map(({ option, values }) => (values.find(v => v.id === it.sel[option.id]) || {}).name).filter(Boolean);
    return { p, t, price, sale: Shop.salePrice(t, p, it.sel || {}), names, poster: (t.base || 'canvas') === 'poster' };
  }
  function cleanCart() {
    const ok = cart.filter(it => itemInfo(it));
    // акция закончилась — картины остаются, сбрасываем только отметки акции
    cart = bundle() ? ok : ok.map(({ promo, gift, ...rest }) => rest);
    saveCart();
  }
  function updateDot(bump) {
    const d = $('cartDot');
    d.textContent = cart.length; d.classList.toggle('show', cart.length > 0);
    if (bump && cart.length) { d.classList.remove('show'); void d.offsetWidth; d.classList.add('show'); }
  }

  // ---------- загрузка ----------
  // ---- аналитика: анонимно (случайный номер посетителя, без имени и Telegram-id), пачкой раз в 15 с ----
  const AN = (() => {
    const rnd = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    const q = [], sid = rnd();
    let vid, isNew = 0, hold = true, off = false;
    setTimeout(() => { hold = false; }, 8000);   // сервер не ответил — всё равно считаем
    try { vid = localStorage.getItem('wg_vid'); if (!vid) { vid = rnd(); localStorage.setItem('wg_vid', vid); isNew = 1; } }
    catch (e) { vid = sid; isNew = 1; }
    function send(beacon) {
      if (off) { q.length = 0; return; }
      if (!q.length || hold || window.SANDBOX) return;
      const now = Date.now();
      const body = JSON.stringify({ vid, sid, events: q.splice(0, 60).map(x => ({ e: x.e, p: x.p, c: x.c, v: x.v, n: x.n, a: now - x.at })) });
      try {
        if (beacon && navigator.sendBeacon) navigator.sendBeacon('/api/ev', new Blob([body], { type: 'application/json' }));
        else fetch('/api/ev', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
      } catch (e) { /* аналитика не должна мешать витрине */ }
    }
    function ev(e, o = {}) { if (off) return; q.push({ e, ...o, at: Date.now() }); if (window.SANDBOX) (window.__an = window.__an || []).push({ e, ...o }); if (q.length >= 50) send(); }
    setInterval(send, 15000);
    document.addEventListener('visibilitychange', () => { if (document.hidden) send(true); });
    addEventListener('pagehide', () => send(true));
    // админы и люди из списка «не считать» в аналитику не попадают
    function staff(no) { if (no) { off = true; q.length = 0; } hold = false; }
    return { ev, send, staff, isNew: () => isNew };
  })();
  async function load() {
    $('bento').innerHTML = '<div class="skeleton"></div>'.repeat(2);
    S.data = await API.catalog();
    const st = S.data.settings;
    $('shopLogo').alt = st.shop_name || 'Галерея';
    $('shopTag').textContent = st.tagline || '';
    document.title = st.shop_name || 'Галерея';
    startSale();
    cleanCart(); updateDot();
    renderHome(); renderCats(); renderGrid();
    checkAdmin();
    // открыть товар по ссылке: t.me/bot/app?startapp=p12
    const qp = new URLSearchParams(location.search).get('p');
    const start = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || (qp ? 'p' + qp : '');
    const m = /^p(\d+)$/.exec(start);
    // источник визита: ссылка с меткой (startapp=post_dec15) или ссылка на картину
    AN.ev('open', { v: m ? 'ссылка на картину' : (start || 'прямой заход'), n: AN.isNew() });
    if (m) { const p = prod(m[1]); if (p) openProduct(p); }
  }
  async function checkAdmin() {
    if (window.SANDBOX) return AN.staff(false);
    let r = null;
    try { r = await API.me(tg && tg.initData || ''); } catch (e) { /* нет связи — считаем как обычного */ }
    AN.staff(!!(r && r.no_track));
    if (!tg || !tg.initData || !r) return;
    try {
      if (r.is_admin) {
        // админка открывается здесь же, внутри Mini App; доступ сервер проверяет на каждый запрос
        $('btnAdmin').hidden = false;
        $('btnAdmin').onclick = () => { location.href = '/admin/'; };
      }
    } catch (e) { }
  }

  // ---------- картины на холсте: одна функция для всех мест ----------
  const lazy = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) { lazy.unobserve(e.target); paint(e.target); }
  }), { rootMargin: '200px' }) : null;
  function observe(root) { root.querySelectorAll('canvas[data-pid], canvas[data-cu]').forEach(c => lazy ? lazy.observe(c) : paint(c)); }
  async function paint(cv, big) {
    if ('cu' in cv.dataset) { await cuRenderInto(cv, cv.dataset.cu ? JSON.parse(cv.dataset.cu) : { orient: 'h', ver: 'std', style: 'asis' }, { thumb: true }); cv.classList.add('ld'); return; }
    const p = prod(cv.dataset.pid), t = p && typeOf(p);
    if (!p) return;
    const img = await Mockup.loadImage(big ? (p.large_url || p.image_url) : (p.thumb_url || p.image_url));
    if (!img) return;
    let sel = cv.dataset.sel ? JSON.parse(cv.dataset.sel) : null;
    if (!sel && t) { const init = Shop.initial(t, p); sel = init ? init.sel : null; }
    const rp = t && sel ? Shop.renderParams(t, p, sel, S.data.frames) : { base: 'canvas', size: null, frame: null };
    const fit = cv.dataset.fit ? +cv.dataset.fit : 0;
    await Mockup.render(cv, { img, ...rp, crop: { x: p.crop_x, y: p.crop_y }, ...(fit ? { fit } : { thumb: true }) });
    cv.classList.add('ld');   // картинка готова — плавно проявляем (CSS)
  }
  // обложки плиток тоже проявляются плавно, когда догрузились
  document.addEventListener('load', e => { if (e.target.matches && e.target.matches('img.ti')) e.target.classList.add('ld'); }, true);
  const canvasFor = (p, sel) => `<canvas data-pid="${p.id}"${sel ? ` data-sel='${esc(JSON.stringify(sel))}'` : ''}></canvas>`;
  const priceLine = p => p.min_price ? `<small>от</small> ${money(p.min_price)}` : '<small>Цена по запросу</small>';
  // метка «Хит» теперь ставится сама по заказам — ручную такую же не показываем
const badgesOf = p => (p.badges || []).filter(b => !/^\s*(хит|новинка)\s*$/i.test(b));   // «Новинка» — теперь сама (красный NEW)
  // карточка как плитка категории: картина во всю карточку, название и цена прямо на ней
  // карточка: картина целиком на светлом фоне в плитке, название и цена под ней
  // метка вида в углу карточки: картина на холсте — ART, постер — POSTER
  const baseOf = p => ((typeOf(p) || {}).base === 'poster' ? 'poster' : 'canvas');
  // ART/POSTER — только там, где картины и постеры вперемешку; NEW — красным первые дни после добавления
  const kindTag = p => `<span class="kind ${baseOf(p)}">${baseOf(p) === 'poster' ? 'POSTER' : 'ART'}</span>`;
  const isNewP = p => (S.data.new || []).includes(p.id);
  const tags = (p, kind) => (kind || isNewP(p)) ? `<span class="ktags">${kind ? kindTag(p) : ''}${isNewP(p) ? '<span class="kind new">NEW</span>' : ''}</span>` : '';
  const mixed = list => new Set(list.map(baseOf)).size > 1;
  const tileInner = (p, extra = '', price = null, kind = false) => `<div class="pic${p.image_h > p.image_w * 1.05 ? ' tall-art' : ''}">${extra}${tags(p, kind)}
      ${badgesOf(p).length ? `<span class="badge">${badgesOf(p).map(esc).join(' · ')}</span>` : ''}${p.thumb_url ? canvasFor(p) : ''}<div class="gl"></div></div>
      <div class="t">${esc(p.title)}</div><div class="p">${price ?? priceLine(p)}</div>`;
  // метка SALE и новая цена — только когда каталог открыт с плашки SALE; иначе картины выглядят как обычно
  const saleTile = (p, i, kind) => {
    const b = saleBest(p);
    const from = new Set(Object.values(p.sale)).size > 1 ? '<small>от</small> ' : '';
    return `<button class="card press" data-open="${p.id}" style="--i:${Math.min(i, 12)}">
    ${tileInner(p, '<span class="off">SALE</span>', `${from}${wasNow(b.was, b.now)}<em>${esc(saleNote(p, b))}</em>`, kind)}</button>`;
  };
  const card = (p, i = 0, extra = '', kind = false) => `<button class="card press" data-open="${p.id}" style="--i:${Math.min(i, 12)}">
    ${tileInner(p, extra, null, kind)}</button>`;

  // ---------- главная ----------
  function renderHome() {
    renderDeal(); renderBanners(); renderSale(); renderHits(); renderBento();
    observe($('v-home'));
    reveal();
  }
  function renderDeal() {
    const pr = bundle();
    if (!pr) { $('deal').innerHTML = ''; return; }
    // картины на плашке — выбранные в админке; не выбраны — бестселлеры
    const fixed = [pr.pic1_id, pr.pic2_id].map(prod).filter(p => p && p.thumb_url);
    const pool = [...fixed, ...S.data.hits.map(prod), ...S.data.products].filter(p => p && p.thumb_url && p.min_price);
    const two = [...new Set(pool)].slice(0, 2);
    const left = bundleEnd() ? leftHtml(bundleEnd()) : '';
    $('deal').innerHTML = `<div class="deal press" id="dealCard" data-in>
      <div class="duo">${two.map((p, i) => `<div class="p p${i + 1}">${canvasFor(p)}</div>`).join('')}</div>
      ${two.length ? `<div class="gift-tag"><svg viewBox="0 0 24 24"><rect x="3" y="8" width="18" height="5" rx="1"/><path d="M5 13v8h14v-8M12 8v13M12 8C10 4 6.5 4.5 7 7c.3 1.4 3 1 5 1Zm0 0c2-4 5.5-3.5 5-1-.3 1.4-3 1-5 1Z"/></svg>ПОДАРОК</div>` : ''}
      <div class="t">${left ? `<div class="timer"><svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2h6"/></svg>${left}</div>` : ''}
        <div class="big11">${esc(pr.title || '1+1=3')}</div><div class="sub">${esc(pr.text || 'Выберите две картины — третья в подарок')}</div>
        <button class="go">Выбрать</button></div></div>`;
  }
  function renderBanners() {
    const hidden = store.get(PROMO_KEY) || [];
    const list = S.data.promos.filter(p => p.kind !== 'bundle3' && !hidden.includes(p.id + ':' + p.title));
    $('banners').innerHTML = list.map(p => `<div class="promo ${p.image_url ? 'has-img' : ''}" data-promo="${p.id}" style="${p.image_url ? `background-image:url('${p.image_url}')` : ''}">
      <b>${esc(p.title)}</b><span>${esc(p.text)}</span><button class="x" data-hide="${p.id}" aria-label="Скрыть">✕</button></div>`).join('');
  }
  $('banners').onclick = e => {
    const x = e.target.closest('[data-hide]');
    const p = S.data.promos.find(q => q.id === +(x || e.target.closest('[data-promo]') || {}).dataset?.[x ? 'hide' : 'promo']);
    if (!p) return;
    if (x) { store.set(PROMO_KEY, [...(store.get(PROMO_KEY) || []), p.id + ':' + p.title]); return renderBanners(); }
    AN.ev('promo', { v: p.title });
    if (p.link_type === 'category') { const c = S.data.categories.find(c => c.id === +p.link_value); c && openCatById(c.id); }
    else if (p.link_type === 'product') { const pr = prod(p.link_value); pr && openProduct(pr); }
    else if (p.link_type === 'url' && p.link_value) openLink(p.link_value);
  };
  function renderHits() {
    const list = S.data.hits.map(prod).filter(Boolean);
    $('hitsSec').hidden = !list.length;
    $('hits').innerHTML = list.map((p, i) => `<div class="hit"><div class="n">${i + 1}</div>${card(p, 0)}</div>`).join('');
  }

  // категории
  const tops = () => { const cs = S.data.categories; return cs.filter(c => !c.parent_id || !cs.some(x => x.id === c.parent_id)); };
  const subsOf = id => S.data.categories.filter(c => c.parent_id === id);
  function catProducts(id) {
    if (id === 'new') return S.data.new.map(prod).filter(Boolean);
    const ids = new Set([id, ...subsOf(id).map(c => c.id)]);
    // внутри фильма — по номеру работы: №1, №2 … (картина и постер с одним номером — картина первой); без номера — в конце
    const num = p => { const m = /№\s*(\d+)/.exec(p.title || ''); return m ? +m[1] : 1e9; };
    return S.data.products.filter(p => ids.has(p.category_id))
      .sort((a, b) => num(a) - num(b) || (baseOf(a) === 'poster') - (baseOf(b) === 'poster') || a.title.localeCompare(b.title, 'ru'));
  }
  function catCover(c) {
    if (c.cover_url) return c.cover_url;
    const p = catProducts(c.id).find(p => p.large_url || p.image_url);
    return p ? (p.large_url || p.image_url) : '';
  }
  function catInfo(id) {
    if (id === 'new') return { id: 'new', name: 'Новинки', subs: [], sub: 'Новые картины', cover: '' };
    const c = S.data.categories.find(x => x.id === +id);
    const subs = subsOf(c.id);
    return { id: c.id, name: c.name, subs, sub: subs.map(s => s.name).join(' · '), cover: catCover(c), thumb: c.cover_thumb_url || catCover(c), tile: c.tile || 'sq',
      fx: c.cover_x ?? .5, fy: c.cover_y ?? .5, fz: c.cover_zoom || 1 };
  }
  // обложка плитки: картина с точкой кадра и приближением, как выставили в админке
  const coverImg = (info, small) => info.cover ? `<img class="ti" src="${small ? info.thumb : info.cover}" alt="" loading="lazy" decoding="async" style="object-position:${info.fx * 100}% ${info.fy * 100}%;transform:scale(${info.fz});transform-origin:${info.fx * 100}% ${info.fy * 100}%">` : '';
  const TILE_CLS = { sq: '', wide: 'wide', tall: 'tall', big: 'big' };
  function renderBento() {
    // категории — это фильмы и сериалы; размер плиток и порядок задаются в админке. «Новинок» больше нет
    // на главной — только отмеченные хозяином; остальные (и все вместе) — в плитке «Другое»
    const all = tops().filter(c => catProducts(c.id).length);
    const marked = all.filter(c => c.on_home);
    const home = marked.length ? marked : all.slice(0, 4);
    const tiles = home.map(c => ({ id: c.id }));
    const other = all.length > home.length ? otherTile(all.filter(c => !home.includes(c)), all.length, tiles.length) : '';
    $('bento').innerHTML = tiles.map((t, i) => {
      const info = catInfo(t.id), n = catProducts(t.id).length;
      const cls = t.id === 'new' ? 'wide wall' : TILE_CLS[info.tile] || '';
      const art = t.id === 'new' ? catProducts('new').slice(0, 2).map((p, k) => `<canvas data-pid="${p.id}" style="left:${k ? 58 : 6}%;width:${k ? 36 : 58}%"></canvas>`).join('') : '';
      return `<button class="tile ${cls}${info.name.length > 13 ? ' long' : ''}" data-cat="${t.id}" style="--d:${(i * 1.3).toFixed(1)}s">${t.id === 'new' ? art : coverImg(info)}
        <div class="shade"></div><div class="gl"></div><div class="cnt">${n}</div><div class="lb"><b>${esc(info.name)}</b></div></button>`;
    }).join('') + other;
  }
  // «Другое»: всегда квадрат — за стеклом размытые обложки других фильмов, по центру три стеклянные точки
  function otherTile(rest, total, i) {
    const pics = rest.concat(tops()).map(c => catInfo(c.id).thumb).filter(Boolean).filter((u, k, a) => a.indexOf(u) === k).slice(0, 4);
    setTimeout(() => otherBg(pics), 0);
    return `<button class="tile other" data-other style="--d:${(i * 1.3).toFixed(1)}s">
      <canvas class="ob" width="24" height="24"></canvas><div class="og"></div><div class="cnt">${total}</div><div class="lb"><b>Другое</b></div></button>`;
  }
  // фон «Другое»: 4 обложки в крошечный холст 24×24 — растянутый, он сам выглядит размытым, а телефону ничего не стоит
  async function otherBg(pics) {
    const cv = $('bento').querySelector('.tile.other .ob'); if (!cv) return;
    let imgs = (await Promise.all(pics.map(u => Mockup.loadImage(u)))).filter(Boolean);
    if (!imgs.length) return;
    while (imgs.length < 4) imgs = imgs.concat(imgs);   // меньше 4 обложек — повторяем, чтобы не было пустых (светлых) углов
    // сначала 4 обложки в 8×8, потом мягко растягиваем в 64×64 — получается ровное размытие без «квадратиков»
    const t = document.createElement('canvas'); t.width = t.height = 8; const tx = t.getContext('2d');
    imgs.slice(0, 4).forEach((im, k) => { const s = Math.min(im.width, im.height);
      tx.drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, (k % 2) * 4, (k >> 1) * 4, 4, 4); });
    cv.width = cv.height = 64; const x = cv.getContext('2d'); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(t, 0, 0, 8, 8, -8, -8, 80, 80);
  }
  // страница «Другое»: все категории квадратиками — то же стекло, без блика
  function otherPage() {
    // от фильмов с большим числом картин — к меньшему
    const list = tops().filter(c => catProducts(c.id).length).sort((a, b) => catProducts(b.id).length - catProducts(a.id).length);
    return `<div class="op-h"><button class="cp-back press" data-cpback aria-label="Назад">${ICON_BACK}</button>
        <h1>Все категории</h1></div>
      <div class="ogrid">${list.map((c, i) => { const info = catInfo(c.id);
        return `<button class="otile press" data-ocat="${c.id}" style="--i:${Math.min(i, 12)}">${coverImg(info)}<div class="shade"></div>
          <div class="cnt">${catProducts(c.id).length}</div><div class="lb"><b>${esc(info.name)}</b></div></button>`; }).join('')}</div>`;
  }
  function openSubCat(id) {
    if (!flip || flip.sub) return;
    haptic.tap();
    const back = flip.back;
    flip.sub = { scroll: back.scrollTop };
    flip.catId = id;
    AN.ev('cat', { c: id, v: 'из «Другое»' });
    delete back.dataset.sub; delete back.dataset.kind;
    back.innerHTML = catPage(catInfo(id)); back.scrollTop = 0;
    back.classList.add('swap'); setTimeout(() => back.classList.remove('swap'), 400);
    observe(back);
    pushBack(closeSubCat);
  }
  function closeSubCat() {
    if (!flip || !flip.sub) return;
    popBack(closeSubCat);
    const back = flip.back, y = flip.sub.scroll;
    flip.sub = null; flip.catId = null;
    back.innerHTML = otherPage(); back.scrollTop = y;
    back.classList.add('swap'); setTimeout(() => back.classList.remove('swap'), 400);
  }

  // появление блоков при прокрутке
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add('on'); io.unobserve(e.target); }
  }), { threshold: .1 }) : null;
  function reveal() {
    document.querySelectorAll('[data-in]:not(.on)').forEach((el, i) => {
      el.style.transitionDelay = Math.min(i, 4) * 70 + 'ms';
      io ? io.observe(el) : el.classList.add('on');
    });
  }

  // ---------- переворот плитки в страницу категории ----------
  let flip = null;
  function catPage(info) {
    const items = catProducts(info.id);
    return `<div class="cp-hero" style="${info.cover ? `background-image:url('${info.cover}');background-position:${(info.fx ?? .5) * 100}% ${(info.fy ?? .5) * 100}%` : ''}"><button class="cp-back press" data-cpback aria-label="Назад">${ICON_BACK}</button></div>
      <div class="cp-h"><h1>${esc(info.name)}</h1><p>${items.length} ${items.some(p => baseOf(p) === 'poster')
        ? plural(items.length, 'работа', 'работы', 'работ') : plural(items.length, 'картина', 'картины', 'картин')}</p></div>
      ${info.subs.length ? `<div class="chips"><button class="chip on" data-cpsub="">Все</button>${info.subs.map(s => `<button class="chip" data-cpsub="${s.id}">${esc(s.name)}</button>`).join('')}</div>` : ''}
      ${new Set(items.map(baseOf)).size > 1 ? segHtml('data-cpkind') : ''}
      <div class="grid" data-cpgrid>${items.map((p, i) => card(p, i + 3, '', mixed(items))).join('')}</div>`;
  }
  // категория и «Другое» открываются листом снизу: без 3D-переворота — плавно и на старых iPhone
  function openOther(tile) {
    if (flip) return;
    haptic.tap();
    const isOther = 'other' in tile.dataset;
    const el = document.createElement('div');
    el.className = 'flip flat sheetup';
    Object.assign(el.style, { left: '0px', top: '0px', width: innerWidth + 'px', height: innerHeight + 'px' });
    el.innerHTML = `<div class="flip-in"><div class="face back"></div></div>`;
    const back = el.querySelector('.back'); back.innerHTML = isOther ? otherPage() : catPage(catInfo(tile.dataset.cat));
    AN.ev(isOther ? 'other' : 'cat', isOther ? {} : { c: +tile.dataset.cat });
    document.body.appendChild(el);
    lock();
    el.animate([{ opacity: 0, transform: 'translateY(40px)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)' });
    flip = { el, tile, back, catId: isOther ? null : tile.dataset.cat, sub: null, light: true };
    observe(back);
    pushBack(closeCat);
  }
  function openCat(tile) { return openOther(tile); }
  function openCatById(id) {
    showTab('home');
    const t = $('bento').querySelector(`[data-cat="${id}"]`) || $('bento').querySelector('[data-other]');
    if (t) { t.scrollIntoView({ block: 'center' }); setTimeout(() => { openCat(t); if ('other' in t.dataset) setTimeout(() => openSubCat(+id), 320); }, 250); }
    else showTab('catalog');   // такой плитки на главной нет — показываем каталог
  }
  function closeCat() {
    if (!flip || flip.closing) return;
    flip.closing = true;
    if (flip.sub) { popBack(closeSubCat); flip.sub = null; }
    popBack(closeCat);
    const { el } = flip;   // лист просто уезжает вниз
    el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(40px)' }], { duration: 220, easing: 'ease-in', fill: 'forwards' })
      .onfinish = () => { el.remove(); unlock(); flip = null; };
  }
  $('saleSec').onclick = e => { const c = e.target.closest('#saleCard'); if (c) { haptic.tap(); AN.ev('promo', { v: 'Скидки' }); showTab('catalog', true); } };
  $('saleBar').onclick = e => { if (e.target.closest('button')) { haptic.sel(); setSale(false); } };
  $('bento').onclick = e => { const t = e.target.closest('.tile'); if (t) openCat(t); };
  document.addEventListener('click', e => {
    if (!flip) return;
    if (e.target.closest('[data-cpback]')) return flip.sub ? closeSubCat() : closeCat();
    const oc = e.target.closest('[data-ocat]');
    if (oc) return openSubCat(+oc.dataset.ocat);
    // фильтры внутри категории: подкатегория и «Картины / Постеры» — вместе
    const ch = e.target.closest('[data-cpsub], [data-cpkind]');
    if (ch) {
      const st = flip.back.dataset;
      if ('cpsub' in ch.dataset) { ch.parentNode.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === ch)); st.sub = ch.dataset.cpsub; }
      else { if (ch.dataset.cpkind === (st.kind || '')) return; haptic.sel(); st.kind = ch.dataset.cpkind; segSet(ch.closest('.seg'), st.kind); }
      let items = st.sub ? S.data.products.filter(p => p.category_id === +st.sub) : catProducts(catInfo(flip.catId).id);
      if (st.kind) items = items.filter(p => baseOf(p) === st.kind);
      const g = flip.back.querySelector('[data-cpgrid]');
      g.innerHTML = items.map((p, i) => card(p, i, '', mixed(items))).join('') || '<div class="empty" style="grid-column:1/-1">Пока пусто</div>';
      observe(g);
    }
  });

  // ---------- вкладки ----------
  // каталог с плашки SALE — только картины со скидкой; обычный вход во вкладку показывает всё
  function setSale(on) {
    if (S.sale === on) return;
    S.sale = on;
    if (on) { S.kind = ''; S.query = ''; $('searchInput').value = ''; $('searchClear').hidden = true; }
    renderGrid();
    if (on && $('kindChips').querySelector('.seg')) segSet($('kindChips'), '');
  }
  function showTab(t, sale = false) {
    if (flip) closeCat();
    setSale(sale);
    AN.ev('tab', { v: { home: 'Главная', catalog: 'Каталог', cart: 'Корзина' }[t] || t });
    const tabs = [...document.querySelectorAll('.tab')];
    tabs.forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    moveGlass(tabs.findIndex(b => b.dataset.tab === t));
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + t));
    if (t === 'cart') renderCart();
    if (t === 'catalog') observe($('grid'));
    window.scrollTo(0, 0);
  }
  // стеклянная капля под активной вкладкой: переезжает, по пути чуть растягивается — как в Telegram
  let glassAt = 0;
  function moveGlass(i) {
    const g = $('tabGlass');
    if (i < 0 || !g) return;
    g.style.setProperty('--x', i);
    if (i !== glassAt) { g.classList.remove('go'); void g.offsetWidth; g.classList.add('go'); }
    glassAt = i;
  }
  $('tabs').onclick = e => { const b = e.target.closest('.tab'); if (b) { haptic.sel(); showTab(b.dataset.tab); } };
  document.addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) showTab(g.dataset.go); });

  // ---------- каталог ----------
  // фильтры-чипсы над каталогом убраны: разделы теперь в папке «Категории» первой карточкой
  function renderCats() {}
  function inCategory(p) {
    if (S.cat === 'new') return S.data.new.includes(p.id);
    if (S.sub) return p.category_id === S.sub;
    if (S.cat == null) return true;
    if (p.category_id === S.cat) return true;
    const c = S.data.categories.find(x => x.id === p.category_id);
    return !!c && c.parent_id === S.cat;
  }
  function renderGrid() {
    const q = norm(S.query);
    const catName = id => (S.data.categories.find(c => c.id === id) || {}).name || '';
    // ищем по названию, тегам (фильм/сериал/персонажи на трёх языках) и категории; все слова запроса должны найтись
    const words = q.split(' ').filter(Boolean);
    renderKinds();
    $('saleBar').hidden = !S.sale;
    $('saleBar').innerHTML = S.sale ? `<b>SALE</b><i>${ICON_CLOCK}${leftHtml()}</i><button>Показать все</button>` : '';
    const list = S.data.products.filter(p => {
      if (S.kind && baseOf(p) !== S.kind) return false;
      if (S.sale && !saleBest(p)) return false;
      if (!words.length) return inCategory(p);
      const hay = norm([p.title, p.tags || '', catName(p.category_id)].join(' '));
      return words.every(w => hay.includes(w));
    });
    $('empty').hidden = !!list.length;
    if (q.length >= 2) { clearTimeout(renderGrid.t); renderGrid.t = setTimeout(() => { if (renderGrid.last !== q) { renderGrid.last = q; AN.ev('search', { v: q, n: list.length }); } }, 1500); }
    // «Своя картина» — всегда первая в каталоге (кроме поиска и вкладки «Постеры»)
    const cu = !words.length && !S.sale && S.kind !== 'poster' && cuType() ? customCard() : '';
    $('grid').innerHTML = cu + list.map((p, i) => S.sale ? saleTile(p, i, mixed(list)) : card(p, i + (cu ? 1 : 0), '', mixed(list))).join('');
    if (cu) $('empty').hidden = true;
    observe($('grid'));
  }


  // «Все / Картины / Постеры» — только когда в каталоге есть и то и другое
  // переключатель «Все / Картины / Постеры»: одна капсула, золотой бегунок переезжает к выбранному
  const KINDS = [['', 'Все'], ['canvas', 'Картины'], ['poster', 'Постеры']];
  const segHtml = (attr, cur = '') => `<div class="seg"><i class="seg-ind" style="--x:${KINDS.findIndex(k => k[0] === cur)}"></i>${KINDS
    .map(([k, n]) => `<button class="${k === cur ? 'on' : ''}" ${attr}="${k}">${n}</button>`).join('')}</div>`;
  function segSet(seg, k) {
    seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', (b.dataset.kind ?? b.dataset.cpkind) === k));
    seg.querySelector('.seg-ind').style.setProperty('--x', KINDS.findIndex(x => x[0] === k));
  }
  function renderKinds() {
    const has = new Set(S.data.products.map(baseOf)), box = $('kindChips');
    if (has.size < 2) { box.innerHTML = ''; S.kind = ''; return; }
    if (!box.querySelector('.seg')) box.innerHTML = segHtml('data-kind', S.kind);
  }
  $('kindChips').onclick = e => {
    const b = e.target.closest('[data-kind]');
    if (!b || b.dataset.kind === S.kind) return;
    haptic.sel(); S.kind = b.dataset.kind; segSet($('kindChips'), S.kind); renderGrid();
    AN.ev('filter', { v: (KINDS.find(x => x[0] === S.kind) || [, 'Все'])[1] });
  };
  $('searchInput').oninput = e => { S.query = e.target.value; $('searchClear').hidden = !S.query; renderGrid(); };
  $('searchClear').onclick = () => { $('searchInput').value = ''; S.query = ''; $('searchClear').hidden = true; renderGrid(); };

  // открыть картину из любой сетки
  document.addEventListener('click', e => {
    const c = e.target.closest('[data-open]');
    if (c && !e.target.closest('#pick')) openProduct(prod(c.dataset.open));
  });

  // ======================= ВАША КАРТИНА =======================
  // Первая карточка каталога (в любом фильтре и разделе каталога, кроме поиска). Мастер по шагам: ориентация → версия →
  // рамка (у Премиума) → размер → изображение → итог. Готовая картина ложится в корзину со всеми параметрами
  // и участвует в акции 1+1=3 как обычная. Изображение человек присылает менеджеру файлом после заказа.
  // Размеры, цены и доплата — по умолчанию отсюда; админка сможет поменять через настройку custom
  const CU_DEF = {
    sizes: { h: { std: [70, 50], prem: [80, 60] }, v: { std: [55, 65], prem: [65, 75] } },   // ширина × высота, см; у Премиума — вместе с рамкой
    prices: { std: 1500, prem: 3000 }, style: 300,
  };
  const CU_STYLE = {
    asis: ['Без изменений', 'Печатаем ваше изображение как есть — без изменений и без доплат.'],
    art: ['Кастом', 'Доработаем изображение: перерисуем его в стиле наших картин, улучшим качество и детализацию, проработаем цвета и насыщенность.'],
  };
  const cuCfg = () => ({ ...CU_DEF, ...(S.data.settings.custom || {}) });
  const CU_START = { orient: 'h', ver: 'std', own: false, w: 100, h: 70, style: 'asis', frame: null };
  const CU = { ...CU_START, done: {} };   // done — на каких шагах человек уже сам выбрал (до выбора ничего не подсвечено)
  const cuType = () => S.data.types.find(t => t.base !== 'poster' && t.options.some(o => o.kind === 'size'));
  const cuOpt = (t, test) => t && t.options.find(test);
  const isPrem = v => v && /прем/i.test(v.name);
  const cuVerValue = (ver = CU.ver) => { const vr = cuOpt(cuType(), o => /верси/i.test(o.name)); return vr && vr.values.find(v => isPrem(v) === (ver === 'prem')); };
  const frameShort = n => { const t = String(n || '').replace(/багет|рамка/gi, '').replace(/деревянн\S*/gi, '').replace(/\s+/g, ' ').trim() || String(n || '');
    return /^\d+$/.test(t) ? '№ ' + t : t[0] ? t[0].toUpperCase() + t.slice(1) : t; };
  const cuFrameOf = c => (c.ver === 'prem' && c.frame && S.data.frames.find(f => f.id === +c.frame)) || null;
  const cuSizeOf = c => c.own ? [c.w, c.h] : cuCfg().sizes[c.orient][c.ver];
  // цена одной «Вашей картины»: стандартный размер — по таблице (+ доплата за кастом); свой размер — цену назовёт менеджер
  const cuPriceOf = c => c.own ? null : cuCfg().prices[c.ver] + (c.style === 'art' ? cuCfg().style : 0);
  const cuMin = () => Math.min(...Object.values(cuCfg().prices));
  // что писать о картине в корзине и менеджеру
  function cuNames(c) {
    const vr = cuVerValue(c.ver), f = cuFrameOf(c), [w, h] = cuSizeOf(c);
    return [vr ? vr.name : (c.ver === 'prem' ? 'Премиум' : 'Стандарт'), f && (/^рамка\s+\d+$/i.test(f.name) ? f.name : `Рамка «${frameShort(f.name)}»`),
      `${w}×${h} см${c.own ? ' (свой размер)' : ''}`, CU_STYLE[c.style][0]].filter(Boolean);
  }
  const CUSTOM_P = { id: 'custom', title: 'Ваша картина' };

  // заглушка: чёрный холст с большим белым вопросом — рисуется кодом, файлов не нужно
  const cuArt = {};
  function cuPlaceholder(o) {
    if (cuArt[o]) return cuArt[o];
    const W = o === 'h' ? 1200 : 900, H = o === 'h' ? 900 : 1200, c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    const g = x.createRadialGradient(W / 2, H * .45, 0, W / 2, H / 2, Math.max(W, H) * .7);
    g.addColorStop(0, '#262320'); g.addColorStop(1, '#0b0a09'); x.fillStyle = g; x.fillRect(0, 0, W, H);
    x.globalAlpha = .05; x.strokeStyle = '#fff';                          // переплетение холста
    for (let i = 0; i < W; i += 6) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i, H); x.stroke(); }
    for (let i = 0; i < H; i += 6) { x.beginPath(); x.moveTo(0, i); x.lineTo(W, i); x.stroke(); }
    x.globalAlpha = 1;
    x.font = `800 ${Math.round(Math.min(W, H) * .5)}px Manrope, system-ui, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillStyle = '#f6f1e7'; x.fillText('?', W / 2, H / 2 + Math.min(W, H) * .02);
    return (cuArt[o] = c);
  }
  // превью «Вашей картины» в любом холсте (каталог, корзина, рамки): сама картина одного размера, рамка — снаружи
  function cuRenderInto(cv, c, opts = {}) {
    const [w, h] = c.preview || cuSizeOf(c), cfg = cuCfg();
    const band = c.ver === 'prem' && !c.own ? Math.max(0, (cfg.sizes.h.prem[0] - cfg.sizes.h.std[0]) / 2) : 0;
    const aw = Math.max(10, w - 2 * band), ah = Math.max(10, h - 2 * band);
    const reserve = Math.max(band, ...S.data.frames.map(f => (+f.width_cm || 0) + (+f.mat_cm || 0)));
    return Mockup.render(cv, { img: cuPlaceholder(aw >= ah ? 'h' : 'v'), base: 'canvas', size: { width_cm: aw, height_cm: ah },
      frame: cuFrameOf(c), reserveCm: reserve, ...opts });
  }
  // карточка в каталоге
  const customCard = () => `<button class="card press cu-card" data-custom style="--i:0"><div class="pic"><span class="kind custom">CUSTOM</span>
      <canvas data-cu></canvas><div class="gl"></div></div><div class="t">Ваша картина</div>
    <div class="p"><small>от</small> ${money(cuMin())}</div></button>`;
  document.addEventListener('click', e => { if (e.target.closest('[data-custom]')) openCustom(); });

  // ---------- мастер ----------
  const ICO = {
    h: '<svg viewBox="0 0 48 48"><rect x="6" y="13" width="36" height="24" rx="3"/></svg>',
    v: '<svg viewBox="0 0 48 48"><rect x="12" y="6" width="24" height="36" rx="3"/></svg>',
    std: '<svg viewBox="0 0 48 48"><rect x="9" y="9" width="30" height="30" rx="2"/><path d="M9 33l9-9 7 7 5-5 9 9"/></svg>',
    prem: '<svg viewBox="0 0 48 48"><rect x="5" y="5" width="38" height="38" rx="3"/><rect x="11" y="11" width="26" height="26" rx="1"/><path d="M11 31l7-7 5 5 4-4 10 9"/></svg>',
    fix: '<svg viewBox="0 0 48 48"><rect x="8" y="12" width="32" height="24" rx="2"/><path d="M8 42h32M8 40v4M40 40v4"/></svg>',
    own: '<svg viewBox="0 0 48 48"><path d="M10 38 38 10M30 10h8v8M18 38h-8v-8"/></svg>',
    asis: '<svg viewBox="0 0 48 48"><rect x="7" y="10" width="34" height="28" rx="3"/><circle cx="31" cy="19" r="3"/><path d="M7 32l10-10 8 8 5-5 11 11"/></svg>',
    art: '<svg viewBox="0 0 48 48"><path d="M40 6 24 26"/><path d="M27 23l3 3"/><path d="M22 27c-4 0-7 3-7 7 0 3-2 5-6 6 6 2 14 1 17-4 2-3 1-6-1-8Z"/></svg>',
    ask: '<svg viewBox="0 0 24 24"><path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4 3.5V17H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z"/><path d="M8 10h8M8 13h5"/></svg>',
    info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>',
  };
  let cuStep = 0;
  const cuSteps = () => ['orient', 'ver', ...(CU.ver === 'prem' && S.data.frames.length ? ['frame'] : []), 'size', 'style', 'done'];
  const cuFrames = () => { const fr = cuOpt(cuType(), o => o.kind === 'frame');
    return (fr ? fr.values.filter(v => v.frame_id).map(v => S.data.frames.find(f => f.id === v.frame_id)) : S.data.frames).filter(Boolean); };
  function openCustom() {
    if (!cuType()) return toast('Свою картину пока заказать нельзя');
    Object.assign(CU, CU_START, { done: {} });
    cuStep = 0; haptic.tap(); $('custom').classList.remove('kb'); openSheet('custom'); cuRender();
    AN.ev('cu', { v: 'Открыли' });
  }
  // две большие карточки с золотой рамкой выбора — как переключатель в каталоге. Пока не выбрано — ничего не подсвечено
  const pick = (k, cur, items) => { const on = CU.done[k] ? cur : null;
    return `<div class="cu-pick${on == null ? ' none' : ''}" data-k="${k}"><i class="cu-ind" style="--x:${Math.max(0, items.findIndex(i => i[0] === on))}"></i>
    ${items.map(([v, ic, b, sm]) => `<button class="${v === on ? 'on' : ''}" data-v="${v}"><span class="ic">${ic}</span><b>${b}</b>${sm ? `<small>${sm}</small>` : ''}</button>`).join('')}</div>`; };
  const infoBtn = (k, t) => `<button class="cu-info-btn" data-info="${k}">${ICO.info}<span>${t}</span></button>`;
  // у каждого шага одна и та же раскладка: блок выбора фиксированной высоты и под ним полоса доп. действий — ничего не прыгает
  function cuStepHtml(st) {
    const c = cuCfg(), [fw, fh] = c.sizes[CU.orient][CU.ver];
    if (st === 'orient') return pick('orient', CU.orient, [['h', ICO.h, 'Горизонтально'], ['v', ICO.v, 'Вертикально']]) + '<div class="cu-extra"></div>';
    if (st === 'ver') return pick('ver', CU.ver, [['std', ICO.std, (cuVerValue('std') || {}).name || 'Стандарт'], ['prem', ICO.prem, (cuVerValue('prem') || {}).name || 'Премиум']])
      + `<div class="cu-extra">${infoBtn('ver', 'Различия версий')}</div>`;
    if (st === 'frame') return `<div class="cu-frames">${cuFrames().map(f => `<button class="cu-fr${String(CU.frame) === String(f.id) ? ' on' : ''}" data-frame="${f.id}">
        <span class="sw" style="${cuFrameBg(f)}"></span><span class="nm">${esc(frameShort(f.name))}</span></button>`).join('')}</div><div class="cu-extra"></div>`;
    if (st === 'size') return pick('size', CU.own ? 'own' : 'fix', [['fix', ICO.fix, `${fw}×${fh} см`, 'стандартный размер'], ['own', ICO.own, 'Свой размер', 'индивидуальный расчёт']])
      + `<div class="cu-extra"><div class="cu-own" ${CU.own && CU.done.size ? '' : 'hidden'}><input id="cuW" type="number" inputmode="numeric" min="20" max="200" value="${CU.w}"><span>×</span>
         <input id="cuH" type="number" inputmode="numeric" min="20" max="200" value="${CU.h}"><span>см</span></div><p class="cu-err" id="cuOwnErr"></p></div>`;
    if (st === 'style') return pick('style', CU.style, [['asis', ICO.asis, CU_STYLE.asis[0]], ['art', ICO.art, CU_STYLE.art[0], `+${c.style} грн`]])
      + `<div class="cu-extra">${infoBtn('style', 'Что входит в «Кастом»')}</div>`;
    // итог: всё выбранное одной карточкой, крупно
    const p = cuPriceOf(CU), rows = [['Версия', (cuVerValue() || {}).name || ''], ['Рамка', frameShort((cuFrameOf(CU) || {}).name || '')],
      ['Размер', `${cuSizeOf(CU).join(' × ')} см`], ['Изображение', CU_STYLE[CU.style][0]]].filter(r => r[1]);
    return `<div class="cu-sum">
      ${rows.map(([k, v]) => `<div class="cu-sum-r"><span>${k}</span><b>${esc(v)}</b></div>`).join('')}
      ${p ? `<div class="cu-sum-t"><span>Итого</span><b>${money(p)}</b></div>` : ''}</div>
      <div class="cu-note">${ICO.ask}<span>После оформления заказа откроется чат с менеджером — <b>пришлите туда изображение файлом</b>, а не фото</span></div>`;
  }
  function cuRender() {
    const steps = cuSteps(); cuStep = Math.min(cuStep, steps.length - 1);
    const st = steps[cuStep], last = st === 'done';
    $('cuDots').innerHTML = steps.map((_, i) => `<i class="${i < cuStep ? 'past' : i === cuStep ? 'on' : ''}"></i>`).join('');
    $('cuStepN').textContent = last ? 'Готово' : `Шаг ${cuStep + 1} из ${steps.length - 1}`;
    $('cuStepN').classList.toggle('fin', last);
    $('cuStepN').parentElement.classList.toggle('fin', last);
    $('cuPrev').style.visibility = cuStep ? 'visible' : 'hidden';
    $('cuStepBox').innerHTML = `<div class="cu-step${last ? ' fin' : ''}">${cuStepHtml(st)}</div>`;
    $('cuNext').textContent = last ? 'В корзину' : 'Далее';
    $('cuNext').classList.toggle('final', last);
    cuNextState(); cuPriceRender(); cuDraw();
  }
  // «Далее» активна, только когда на шаге уже есть выбор (свой размер — когда размеры введены верно)
  function cuNextState() {
    const st = cuSteps()[cuStep];
    $('cuNext').disabled = st !== 'done' && !(st === 'frame' ? CU.frame : CU.done[st] && !(st === 'size' && CU.own && !CU.ownOk));
  }
  function cuGo(d) {
    const n = cuSteps().length;
    if (cuStep + d < 0) return closeSheet('custom');
    if (cuStep + d >= n) return;
    if (d < 0) {
      // вернулись назад — всё, что выбирали дальше, сбрасывается (свой размер, рамка, изображение)
      const keep = cuSteps().slice(0, cuStep + d + 1);
      for (const k of ['orient', 'ver', 'frame', 'size', 'style']) if (!keep.includes(k)) {
        delete CU.done[k];
        if (k === 'size') { CU.own = false; CU.ownOk = false; CU.w = CU_START.w; CU.h = CU_START.h; }
        if (k === 'frame') CU.frame = null;
        if (k === 'style') CU.style = CU_START.style;
        if (k === 'ver') CU.ver = CU_START.ver;
      }
    }
    cuStep += d; haptic.sel(); cuRender();
    if (d > 0) AN.ev('cu', { v: 'Шаг: ' + ({ orient: 'ориентация', ver: 'версия', frame: 'рамка', size: 'размер', style: 'изображение', done: 'готово' }[cuSteps()[cuStep]] || cuSteps()[cuStep]) });
  }
  function cuPriceRender() {
    const p = cuPriceOf(CU);
    $('cuPrice').innerHTML = !CU.done.ver ? `<small>от</small> ${money(cuMin())}` : p ? money(p) : `<span class="ask">${ICO.ask}Индивидуальный расчёт</span>`;
  }
  // превью: пока размер не выбран, горизонтальная и вертикальная — один и тот же холст, просто повёрнутый
  // превью подстраивается под высоту экрана (телефон, клавиатура) — перерисовываем при изменении размера
  if (window.ResizeObserver) { let raf = 0; new ResizeObserver(() => { if ($('custom').hidden) return; cancelAnimationFrame(raf); raf = requestAnimationFrame(cuDraw); })
    .observe(document.querySelector('.cu-stage')); }
  $('custom').addEventListener('focusin', e => { if (e.target.matches('input')) $('custom').classList.add('kb'); });
  $('custom').addEventListener('focusout', e => { if (e.target.matches('input')) setTimeout(() => {
    if (!$('custom').contains(document.activeElement) || !document.activeElement.matches('input')) { $('custom').classList.remove('kb'); } }, 60); });
  function cuDraw() {
    const c = { ...CU };
    if (!CU.done.size && !CU.own) { const [a, b] = cuCfg().sizes.h[CU.ver]; c.preview = CU.orient === 'h' ? [a, b] : [b, a]; }
    cuRenderInto($('cuMock'), c, { fit: .9 });
  }
  // мини-картины в рамках для шага «рамка»: тот же чёрный холст, что сверху, маленький — чтобы рамку было хорошо видно
  // образец рамки — как на экране обычной картины: фото настоящей рамки (её угол) на светлом холсте, в полном качестве
  function cuFrameBg(f) {
    return f.kind === 'photo' && f.texture_url ? `background:#f4f1eb url('${f.texture_url}') 0 0 / 420% auto no-repeat`
      : f.kind === 'texture' && f.texture_url ? `background:url('${f.texture_url}') center/cover` : `background:${f.color || '#333'}`;
  }
  // подробности — во всплывающем окне, а не под кнопками: раскладка шага не меняется
  function cuInfo(k) {
    const box = $('cuInfo');
    box.querySelector('.txt').innerHTML = k === 'ver'
      ? ['std', 'prem'].map(v => { const x = cuVerValue(v) || {}; return `<h3>${esc(x.name || '')}</h3><p>${esc(x.description || '')}</p>`; }).join('')
      : ['asis', 'art'].map(v => `<h3>${CU_STYLE[v][0]}${v === 'art' ? ` · +${cuCfg().style} грн` : ''}</h3><p>${CU_STYLE[v][1]}</p>`).join('');
    box.hidden = false; requestAnimationFrame(() => box.classList.add('on'));
  }
  const cuInfoClose = () => { const box = $('cuInfo'); box.classList.remove('on'); setTimeout(() => { box.hidden = true; }, 250); };
  $('custom').addEventListener('click', e => {
    if (e.target.closest('#cuInfo')) { if (e.target.closest('.box button') || !e.target.closest('.box')) cuInfoClose(); return; }
    const b = e.target.closest('.cu-pick button'), fr = e.target.closest('[data-frame]'), inf = e.target.closest('[data-info]');
    if (inf) return cuInfo(inf.dataset.info);
    if (b) {
      const grp = b.closest('.cu-pick'), k = grp.dataset.k, v = b.dataset.v, ind = grp.querySelector('.cu-ind');
      const idx = [...grp.querySelectorAll('button')].indexOf(b);
      if (grp.classList.contains('none')) {
        // первый выбор на шаге: рамка выбора сразу появляется на нажатой карточке, без перескока
        ind.style.transition = 'none'; ind.style.setProperty('--x', idx); void ind.offsetWidth; ind.style.transition = '';
        grp.classList.remove('none');
      } else ind.style.setProperty('--x', idx);
      grp.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
      haptic.sel(); CU.done[k] = true;
      if (k === 'size') { CU.own = v === 'own'; $('custom').querySelector('.cu-own').hidden = !CU.own; if (CU.own) { CU.ownOk = true; $('cuW').focus(); } }
      else { if (k === 'orient' && CU.own && (CU.w >= CU.h) !== (v === 'h')) [CU.w, CU.h] = [CU.h, CU.w]; CU[k] = v; }
      if (k === 'ver' && v === 'std') CU.frame = null;
      cuPriceRender(); cuDraw(); cuNextState();
      return;
    }
    if (fr) {
      CU.frame = fr.dataset.frame; haptic.sel();
      fr.parentNode.querySelectorAll('.cu-fr').forEach(x => x.classList.toggle('on', x === fr));
      cuNextState(); cuPriceRender(); return cuDraw();
    }
    if (e.target.closest('#cuBack')) return closeSheet('custom');
    if (e.target.closest('#cuPrev')) return cuGo(-1);
    if (e.target.closest('#cuNext')) return cuSteps()[cuStep] === 'done' ? cuAddToCart() : cuGo(1);
  });
  $('custom').addEventListener('input', e => {
    if (!/^cu[WH]$/.test(e.target.id)) return;
    const w = Math.round(+$('cuW').value), h = Math.round(+$('cuH').value);
    $('cuOwnErr').textContent = (w && (w < 20 || w > 200)) || (h && (h < 20 || h > 200)) ? 'Каждая сторона — от 20 до 200 см' : '';
    CU.ownOk = w >= 20 && w <= 200 && h >= 20 && h <= 200;
    if (CU.ownOk) { CU.w = w; CU.h = h; CU.orient = w >= h ? 'h' : 'v'; cuPriceRender(); cuDraw(); }
    cuNextState();
  });
  // в корзину — со всеми параметрами; дальше всё как с обычной картиной, акция 1+1=3 тоже
  function cuAddToCart() {
    const c = { orient: CU.orient, ver: CU.ver, own: CU.own, w: CU.w, h: CU.h, style: CU.style, frame: CU.ver === 'prem' ? CU.frame : null };
    cart.push({ product_id: 'custom', custom: c }); saveCart(); updateDot(true); haptic.ok();
    AN.ev('cart', { v: 'Ваша картина' }); AN.ev('cu', { v: 'В корзину' });
    closeSheet('custom');
    renderCart();
  }

  // ---------- о нас ----------
  function openLink(url) {
    if (tg && /^https:\/\/t\.me\//.test(url)) tg.openTelegramLink(url);
    else if (tg) tg.openLink(url); else window.open(url, '_blank');
  }
  $('btnAbout').onclick = () => {
    const st = S.data.settings;
    $('aboutTitle').textContent = st.shop_name;
    $('aboutText').textContent = st.about || '';
    // ссылки — длинные кнопки: логотип слева, название, стрелка справа
    $('aboutLinks').innerHTML = (st.links || []).filter(l => l.url).map(l => `<a class="soc" href="${esc(l.url)}" data-url="${esc(l.url)}"><span class="ic">${socIcon(l)}</span><span class="nm">${esc(l.title)}</span></a>`).join('');
    openSheet('about'); AN.ev('about');
  };
  $('aboutLinks').onclick = e => { const a = e.target.closest('a'); if (a) { e.preventDefault(); AN.ev('link', { v: a.querySelector('.nm').textContent }); openLink(a.dataset.url); } };
  $('aboutManager').onclick = () => openLink(`https://t.me/${S.data.settings.manager}`);
  $('aboutClose').onclick = () => closeSheet('about');

  // ---------- листы ----------
  const sheetClosers = {};
  function openSheet(id) {
    $(id).hidden = false; $(id).scrollTop = 0;
    lock();
    sheetClosers[id] = sheetClosers[id] || (() => closeSheet(id));
    pushBack(sheetClosers[id]);
  }
  function closeSheet(id) {
    if ($(id).hidden) return;
    $(id).hidden = true;
    if (id === 'product') { if (C.open != null) closeOpt(); if (!$('photoView').hidden) closePhotos(); }
    unlock(); popBack(sheetClosers[id]);
  }

  // ---------- карточка товара: картина во весь экран, настройка из нижней панели ----------
  // mode: cart — обычная покупка; pick — выбор для акции; gift — выбор подарка (не дороже pk.cap)
  const C = { g: null, view: { s: 1, tx: 0, ty: 0 }, open: null, K: 1, W: 0, H: 0, bb: null, st: {} };
  const kindOf = o => o.kind === 'size' ? 'size' : o.kind === 'frame' ? 'frame' : 'choice';
  const shortName = v => { const n = (v.name || '').replace(/^(Багет|Рамка)\s+/i, '').replace(/\s+деревянная$/i, ''); return /^\d+$/.test(n) ? '№ ' + n : n.charAt(0).toUpperCase() + n.slice(1); };
  const SIZE_PICK = false;   // выбор размера пока выключен: размер показывается справа для информации
  const FRAME_ADD_CM = 10;   // рамка Премиума добавляет к размеру по 10 см в ширину и высоту
  const visOpts = () => Shop.visible(typeOf(S.product), S.product, S.sel);
  const missingOpt = () => visOpts().find(({ option }) => S.sel[option.id] == null);
  // цена, даже пока рамка не выбрана (рамка на цену не влияет)
  function priceNow(fn = Shop.price) {
    const t = typeOf(S.product); if (!t) return null;
    const sel = { ...S.sel };
    for (const { option, values } of Shop.visible(t, S.product, sel)) if (sel[option.id] == null) sel[option.id] = values[0].id;
    return fn(t, S.product, sel);
  }
  function sizeInfo() {
    const vis = visOpts(), so = vis.find(x => kindOf(x.option) === 'size');
    if (!so) return '';
    const v = so.values.find(x => x.id === S.sel[so.option.id]) || so.values[0];
    let [w, h] = S.img ? Mockup.orient(v, S.img) : [+v.width_cm, +v.height_cm];
    const fo = vis.find(x => kindOf(x.option) === 'frame' && x.option.visible_if_value_id);
    const fv = fo && fo.values.find(x => x.id === S.sel[fo.option.id]);
    if (fv && fv.frame_id) { w += FRAME_ADD_CM; h += FRAME_ADD_CM; }
    return `${w}×${h} см`;
  }
  // место под самую широкую рамку этой картины: при смене рамки картина не меняет размер
  function reserveCm() {
    const p = S.product, t = typeOf(p); if (!t) return null;
    const en = new Set(p.enabled_values || []);
    let m = 0;
    for (const o of t.options) if (kindOf(o) === 'frame') for (const v of o.values) if (en.has(v.id) && v.frame_id) {
      const f = S.data.frames.find(x => x.id === v.frame_id); if (f) m = Math.max(m, (+f.width_cm || 0) + (+f.mat_cm || 0));
    }
    return m || null;
  }

  // холст рисуем крупнее экрана, чтобы при наезде на рамку она оставалась чёткой
  function cfgLayout() {
    const el = $('product'); C.W = el.clientWidth; C.H = el.clientHeight; C.bb = null; C.st = {};
    const dpr = Math.min(devicePixelRatio || 1, 3);
    C.K = Math.max(1, Math.min(2.2, Math.sqrt(7e6 / (C.W * C.H * dpr * dpr))));
    $('cfgZoom').style.width = C.W * C.K + 'px'; $('cfgZoom').style.height = C.H * C.K + 'px';
  }
  let drawToken = 0;
  async function draw() {
    const p = S.product, t = typeOf(p);
    if (!S.img || !t) return;
    const my = ++drawToken;
    const rp = Shop.renderParams(t, p, S.sel, S.data.frames);
    const res = S.mode === 'gift' ? null : reserveCm();
    const g = await Mockup.render($('mock'), { img: S.img, ...rp, crop: { x: p.crop_x, y: p.crop_y }, fit: .9, reserveCm: res });
    if (my !== drawToken || !g) return;
    const k = C.K, f = g.frame / k;
    const a = { x: g.x / k + f, y: g.y / k + f, w: g.w / k - 2 * f, h: g.h / k - 2 * f };   // сама картина без рамки
    const ppc = a.w / g.wcm, rp2 = Math.max((res || 0) * ppc, f);                          // пикселей на см, место под рамку
    // C.g — рамка «с запасом»: по ней строятся виды камеры, поэтому смена рамки не двигает камеру
    C.g = { x: a.x - rp2, y: a.y - rp2, w: a.w + 2 * rp2, h: a.h + 2 * rp2, f, rf: rp2, a, wcm: g.wcm, hcm: g.hcm };
  }
  // камера: точка картины (fx, fy) встаёт в точку экрана (sx, sy) с масштабом s
  function setView(s, fx, fy, sx, sy) {
    C.view = { s, tx: sx - fx * s, ty: sy - fy * s };
    const tf = `translate(${C.view.tx}px, ${C.view.ty}px) scale(${s / C.K})`;
    if ($('cfgZoom').style.transform === tf) return placeRulers();
    $('cfgOv').classList.add('moving');
    $('cfgZoom').style.transform = tf;
    clearTimeout(setView.t);
    setView.t = setTimeout(() => { placeRulers(); $('cfgOv').classList.remove('moving'); }, 760);
  }
  const scr = (x, y) => [x * C.view.s + C.view.tx, y * C.view.s + C.view.ty];
  function fitView(top, bottom, pad = .9) {
    const g = C.g; if (!g) return;
    const h = bottom - top, s = Math.min(1, h * pad / g.h, C.W * .9 / g.w);
    setView(s, g.x + g.w / 2, g.y + g.h / 2, C.W / 2, top + h / 2);
  }
  // высоты нижней панели и листа вариантов запоминаем один раз на открытие картины: при смене рамки панель
  // может стать на строку выше или ниже, и камера от этого чуть меняла масштаб. Теперь масштаб не меняется
  const barBottom = () => (C.bb ??= C.H - $('cfgBar').offsetHeight - 30);
  const sheetTop = kind => (C.st[kind] ??= C.H - $('optSheet').offsetHeight);
  const homeView = () => fitView(64, barBottom());
  function focusView(kind) {
    const g = C.g; if (!g) return;
    const top = sheetTop(kind);
    if (kind === 'frame' && g.rf > 0) {   // наезд на правый верхний угол: видно профиль рамки и кусочек картины
      const s = Math.min(C.K * 1.1, 2.4, Math.max(1.5, 36 / g.rf));
      return setView(s, g.a.x + g.a.w + g.rf * .5, g.a.y - g.rf * .5, C.W * .78, Math.max(110, top * .2));
    }
    if (kind === 'size') return fitView(70, top - 20, .72);
    fitView(60, top - 16, .86);
  }
  function placeRulers() {
    const g = C.g && C.g.a; if (!g) return;
    const [x0, y0] = scr(g.x, g.y), [x1, y1] = scr(g.x + g.w, g.y + g.h);
    $('rulH').style.transform = `translate(${x0}px, ${y1 + 22}px)`; $('rulH').style.width = (x1 - x0) + 'px'; $('rulH').querySelector('b').textContent = `${C.g.wcm} см`;
    $('rulV').style.transform = `translate(${x1 + 22}px, ${y0}px)`; $('rulV').style.height = (y1 - y0) + 'px'; $('rulV').querySelector('b').textContent = `${C.g.hcm} см`;
  }

  async function openProduct(p, mode = 'cart') {
    if (!p) return;
    AN.ev('view', { p: p.id, v: mode === 'cart' ? null : mode });
    S.product = p; S.mode = mode; S.img = null; C.g = null; C.open = null; C.bb = null; C.st = {};
    const t = typeOf(p);
    const init = t ? Shop.initial(t, p) : null;
    S.sel = init ? init.sel : {};
    // из скидок картина открывается сразу на варианте со скидкой; рамку Премиума человек выбирает сам
    const sb = mode === 'cart' && S.sale && saleBest(p);
    if (sb && !Shop.salePrice(t, p, S.sel)) {
      S.sel = { ...sb.sel };
      for (const { option } of Shop.visible(t, p, S.sel)) if (option.visible_if_value_id) delete S.sel[option.id];
    }
    // подарок — только Стандарт (без Премиума и рамки): берём самый дешёвый вариант, версию не даём менять
    $('pTitle').textContent = p.title;
    $('buyBtn').textContent = mode === 'pick' ? 'Выбрать для акции' : mode === 'gift' ? 'Забрать в подарок' : 'В корзину';
    const ph = p.photos || [];
    $('photosBtn').hidden = !ph.length; $('photosN').textContent = ph.length ? `Фото ${ph.length}` : '';
    $('product').classList.remove('busy', 'sizing', 'clean'); $('optSheet').classList.remove('on'); $('photoView').hidden = true;
    $('mock').getContext('2d').clearRect(0, 0, 99999, 99999);
    openSheet('product');
    cfgLayout();
    renderParams(); updatePrice();
    $('cfgZoom').style.transition = 'none';
    S.img = await Mockup.loadImage(p.large_url || p.image_url);
    await draw();
    renderParams();   // ориентация картинки известна только после загрузки — размер пересчитываем (55×65, а не 65×55)
    homeView();
    requestAnimationFrame(() => { $('cfgZoom').style.transition = ''; });
  }
  async function refresh() {
    await draw();
    renderParams(); updatePrice();
    if (C.open) { renderOpts(); focusView(kindOf(S.product && typeOf(S.product).options.find(o => o.id === C.open) || {})); }
    else homeView();
  }
  function renderParams() {
    const p = S.product, t = typeOf(p);
    if (!t) { $('params').innerHTML = ''; return; }
    // кнопка — только где есть из чего выбирать: один вариант (размер холста, единственная рамка постера) выбран сам
    const btns = visOpts().filter(({ option: o, values }) => values.length > 1 && (SIZE_PICK || kindOf(o) !== 'size' || values.length > 1)
      && !(S.mode === 'gift' && kindOf(o) !== 'size'))
      .map(({ option: o, values }) => {
        const cur = values.find(v => v.id === S.sel[o.id]), k = kindOf(o);
        const label = k === 'frame' ? 'Рамка' : o.name, val = cur ? (k === 'frame' ? shortName(cur) : cur.name) : 'Выберите';
        return `<button class="prm ${cur ? '' : 'need'}" data-o="${o.id}"><span>${esc(label)}</span><b>${esc(val)}</b></button>`;
      }).join('');
    const sizeBtn = visOpts().some(({ option: o, values }) => kindOf(o) === 'size' && values.length > 1);
    const sz = sizeBtn ? '' : sizeInfo(), szHtml = sz ? `<div class="szinfo"><span>Размер</span><b>${esc(sz)}</b></div>` : '';
    // нет кнопок настроек (подарок) — размер встаёт рядом с названием, без пустой строки
    $('params').innerHTML = btns ? btns + szHtml : '';
    $('titleSize').innerHTML = btns ? '' : szHtml;
  }
  function updatePrice() {
    const price = priceNow(), miss = missingOpt(), sale = S.mode === 'cart' ? priceNow(Shop.salePrice) : null;
    let ok = !!price && !miss, note = '';
    if (S.mode === 'gift' && price) {
      ok = ok && price <= pk.cap;
      $('pPrice').innerHTML = price <= pk.cap ? `<s>${money(price)}</s>${money(0)}` : money(price);
      if (price > pk.cap) note = `Подарок — любая картина до ${money(giftMax())}`;
    } else $('pPrice').innerHTML = price ? wasNow(price, sale) : '—';
    $('pSale').hidden = !sale;
    $('pSale').innerHTML = sale ? `<span>Скидка</span><i>${ICON_CLOCK}${leftHtml()}</i>` : '';
    if (miss && !note) note = `Выберите: ${kindOf(miss.option) === 'frame' ? 'рамку' : miss.option.name.toLowerCase()}`;
    $('pNote').textContent = note;
    $('buyBtn').disabled = !ok;
  }

  // нижний лист с вариантами одной опции
  function priceWith(o, v) { const t = typeOf(S.product); const n = Shop.nearest(t, S.product, { ...S.sel, [o.id]: v.id }, { [o.id]: v.id }); return n ? { price: n.price, sale: S.mode === 'cart' ? Shop.salePrice(t, S.product, n.sel) : null } : {}; }
  // мягкая смена картинки: старый кадр плавно растворяется поверх нового, камера не двигается
  function snapshot() {
    const src = $('mock'); let c = $('mockFade');
    if (!c) { c = document.createElement('canvas'); c.id = 'mockFade'; $('cfgZoom').appendChild(c); }
    c.width = src.width; c.height = src.height; c.getContext('2d').drawImage(src, 0, 0);
    c.style.transition = 'none'; c.style.opacity = '1';
    return () => requestAnimationFrame(() => { c.style.transition = 'opacity .45s ease'; c.style.opacity = '0'; });
  }
  function swatch(o, v) {
    if (kindOf(o) === 'frame') {
      if (!v.frame_id) return `<div class="sw none">без рамки</div>`;
      const f = S.data.frames.find(x => x.id === v.frame_id) || {};
      const bg = f.kind === 'photo' && f.texture_url ? `background:#e9e4da url('${f.texture_url}') 0 0 / 420% auto no-repeat`
        : f.kind === 'texture' && f.texture_url ? `background:url('${f.texture_url}') center/cover` : `background:${f.color || '#333'}`;
      return `<div class="sw" style="${bg}"></div>`;
    }
    if (kindOf(o) === 'size') {
      const vals = o.values.filter(x => S.product.enabled_values.includes(x.id) && x.width_cm && x.height_cm);
      const max = Math.max(...vals.map(x => Math.max(+x.width_cm, +x.height_cm))) || 1;
      const [w, h] = S.img ? Mockup.orient(v, S.img) : [+v.width_cm, +v.height_cm], k = 64 / max;
      return `<div class="sw"><i class="sz" style="width:${w * k}px;height:${h * k}px"></i></div>`;
    }
    return '';
  }
  function openOpt(o) {
    if (!o) return;
    C.open = o.id;
    renderOpts();
    $('product').classList.add('busy'); $('product').classList.toggle('sizing', kindOf(o) === 'size');
    $('optSheet').classList.add('on');
    pushBack(closeOpt);
    haptic.tap();
    requestAnimationFrame(() => focusView(kindOf(o)));
  }
  function renderOpts() {
    const p = S.product, t = typeOf(p);
    const vis = Shop.visible(t, p, S.sel).find(x => x.option.id === C.open);
    if (!vis) return closeOpt();
    const { option: o, values } = vis, cur = values.find(v => v.id === S.sel[o.id]), k = kindOf(o);
    $('shTitle').innerHTML = `${esc(k === 'frame' ? 'Рамка' : o.name)}<small>${esc(cur ? (k === 'frame' ? shortName(cur) : cur.name) : '')}</small>`;
    $('shSize').textContent = sizeInfo() ? 'Размер ' + sizeInfo() : '';
    $('opts').classList.toggle('two', k === 'choice');
    let onSale = false;
    $('opts').innerHTML = values.map(v => {
      const { price: pr = null, sale } = priceWith(o, v), wide = k === 'choice';
      const prTxt = !pr ? 'недоступно' : k === 'frame' ? '' : S.mode === 'gift' ? (pr <= pk.cap ? `<s>${money(pr)}</s>${money(0)}` : `${money(pr)} · дороже`) : wasNow(pr, sale);
      if (sale && prTxt) onSale = true;
      return `<button class="o ${wide ? 'wide' : ''} ${cur && cur.id === v.id ? 'on' : ''}" data-v="${v.id}" ${pr ? '' : 'disabled'}>
        ${swatch(o, v)}<b>${esc(k === 'size' ? v.name + ' см' : k === 'frame' ? shortName(v) : v.name)}</b>${prTxt ? `<span>${prTxt}</span>` : ''}</button>`;
    }).join('');
    $('shSale').hidden = !onSale;
    $('shSale').innerHTML = onSale ? `<span>Скидка</span><i>${ICON_CLOCK}${leftHtml()}</i>` : '';
    // описания версий — не в карточках, а по кнопке «Различия версий»: карточки остаются компактными
    const desc = k === 'choice' && values.some(v => v.description);
    $('optInfo').innerHTML = desc ? `<button class="info-btn" data-info-opt="${o.id}"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>Различия версий</button>` : '';
    const on = $('opts').querySelector('.on'), box = $('opts');
    if (on && k !== 'choice') box.scrollLeft = Math.max(0, on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2);
  }
  function closeOpt() {
    if (C.open == null) return;
    C.open = null; popBack(closeOpt);
    $('optSheet').classList.remove('on'); $('product').classList.remove('busy', 'sizing');
    homeView();
  }
  $('optDone').onclick = closeOpt;
  // окно с описаниями вариантов (версии): всплывает снизу поверх всего
  function infoOpen(html) {
    const m = $('infoModal'); m.querySelector('.txt').innerHTML = html;
    m.hidden = false; requestAnimationFrame(() => m.classList.add('on'));
  }
  function infoClose() { const m = $('infoModal'); m.classList.remove('on'); setTimeout(() => { m.hidden = true; }, 250); }
  $('infoModal').onclick = e => { if (e.target.closest('.box button') || !e.target.closest('.box')) infoClose(); };
  $('optInfo').onclick = e => {
    const b = e.target.closest('[data-info-opt]'); if (!b) return;
    const o = typeOf(S.product).options.find(x => x.id === +b.dataset.infoOpt);
    infoOpen(o.values.filter(v => v.description).map(v => `<h3>${esc(v.name)}</h3><p>${esc(v.description)}</p>`).join(''));
  };
  $('params').onclick = e => { const b = e.target.closest('[data-o]'); if (b) openOpt(typeOf(S.product).options.find(o => o.id === +b.dataset.o)); };
  $('opts').onclick = async e => {
    const b = e.target.closest('[data-v]'); if (!b || b.disabled) return;
    const t = typeOf(S.product), o = t.options.find(x => x.id === C.open), v = +b.dataset.v;
    if (S.sel[o.id] === v) return;
    const before = new Set(visOpts().map(x => x.option.id));
    const next = { ...S.sel, [o.id]: v };
    const fill = sel => { const f = { ...sel }; for (const { option, values } of Shop.visible(t, S.product, f)) if (f[option.id] == null) f[option.id] = values[0].id; return f; };
    if (Shop.price(t, S.product, fill(next))) S.sel = cleanSel(t, next);
    else { const n = Shop.nearest(t, S.product, next, { [o.id]: v }); if (!n) return toast('Такой вариант недоступен'); S.sel = cleanSel(t, n.sel); }
    // опции, которые только что появились (рамка после Премиума), не выбираем за человека
    for (const x of visOpts()) if (!before.has(x.option.id) && x.option.id !== o.id) delete S.sel[x.option.id];
    haptic.sel();
    if (kindOf(o) === 'frame') {   // смена рамки: без наезда/отъезда, мягкое растворение
      const fade = snapshot();
      await draw(); renderParams(); updatePrice(); renderOpts(); fade();
      return;
    }
    // воронка: выбрали Премиум — сразу выбор рамки. Решаем ДО отрисовки: пока грузится картина,
    // человек мог нажать «Готово», и тогда переход на рамку терялся
    const need = visOpts().find(x => !before.has(x.option.id) && kindOf(x.option) === 'frame' && S.sel[x.option.id] == null);
    if (need) { if (C.open == null) openOpt(need.option); else { C.open = need.option.id; renderOpts(); } }
    await refresh();
  };
  // убрать значения скрытых опций (например, рамку после переключения на Стандарт)
  function cleanSel(t, sel) {
    const out = {};
    for (const { option } of Shop.visible(t, S.product, sel)) if (sel[option.id] != null) out[option.id] = sel[option.id];
    return out;
  }
  // чистый вид: только картина
  $('cleanBtn').onclick = e => { e.stopPropagation(); $('product').classList.add('clean'); fitView(24, C.H - 24, .94); };
  $('product').addEventListener('click', e => {
    if ($('product').classList.contains('clean') && !e.target.closest('#cleanBtn')) { $('product').classList.remove('clean'); homeView(); }
  });
  // настоящие фото товара
  $('photosBtn').onclick = () => {
    $('photoStrip').innerHTML = (S.product.photos || []).map(x => `<img src="${x.url}" alt="">`).join('');
    $('photoView').hidden = false; pushBack(closePhotos);
  };
  function closePhotos() { $('photoView').hidden = true; popBack(closePhotos); }
  $('photoClose').onclick = closePhotos;
  window.addEventListener('resize', async () => {
    if (!S.product || $('product').hidden) return;
    cfgLayout(); await draw();
    C.open ? focusView(kindOf(typeOf(S.product).options.find(o => o.id === C.open))) : homeView();
  });
  $('productClose').onclick = () => closeSheet('product');

  $('buyBtn').onclick = () => {
    const item = { product_id: S.product.id, sel: { ...S.sel } };
    if (S.mode === 'pick') {
      pk.sel.push(item); haptic.sel(); closeSheet('product'); renderPick();
      if (pk.sel.length === 2) setTimeout(startGift, 450);   // вторая выбрана — сразу подарок, без кнопки «Подтвердить»
      return;
    }
    if (S.mode === 'gift') { closeSheet('product'); return finishBundle(item); }
    cart.push(item); saveCart(); updateDot(true); haptic.ok();
    AN.ev('cart', { p: item.product_id });
    closeSheet('product');   // без всплывающего окна: точка на «Корзине» и так показывает, что картина добавлена
  };

  // ---------- акция 1+1=3 ----------
  const pk = { step: 1, sel: [], cap: 0 };
  const giftMax = () => +(S.data.settings.gift_max || 1500);   // подарок — всегда до 1 500 грн
  function openPick() {
    const pr = bundle(); if (!pr) return;
    if (flip) closeCat();
    pk.step = 1; pk.sel = []; pk.cap = 0; pk.seen = false; pk.q = ''; $('pkQ').value = '';
    $('pick').hidden = false; $('pick').scrollTop = 0;
    renderPick();
    requestAnimationFrame(() => requestAnimationFrame(() => $('pick').classList.add('on')));
    lock(); pushBack(closePick);
  }
  function closePick() {
    if ($('pick').hidden) return;
    $('pick').classList.remove('on'); unlock(); popBack(closePick);
    setTimeout(() => { if (!$('pick').classList.contains('on')) $('pick').hidden = true; }, 560);
  }
  function renderPick() {
    const pr = bundle() || {};
    $('pkTitle').textContent = pk.step === 1 ? `Акция ${pr.title || '1+1=3'}` : 'Ваш подарок';
    $('pkSub').textContent = pk.step === 1 ? 'Шаг 1 из 2 · выберите две картины и размер' : `Шаг 2 из 2 · подарок до ${money(giftMax())}`;
    $('st2').classList.toggle('on', pk.step === 2);
    // одну и ту же картину можно взять и дважды, и подарком; поиск — по названию
    const q = (pk.q || '').trim().toLowerCase();
    const list = S.data.products.filter(p => p.min_price && typeOf(p) && baseOf(p) !== 'poster' && (!q || p.title.toLowerCase().includes(q)));
    if (pk.step === 2) list.sort((a, b) => (a.min_price > pk.cap) - (b.min_price > pk.cap));
    $('pkGrid').innerHTML = list.map((p, i) => {
      const ns = pk.step === 1 ? pk.sel.map((x, j) => x.product_id === p.id ? j + 1 : 0).filter(Boolean) : [], n = ns.length ? ns[0] - 1 : -1;
      const off = pk.step === 2 && p.min_price > pk.cap;
      const price = pk.step === 2 ? (off ? '<small>Не входит в подарок</small>' : `<s>${money(p.min_price)}</s>${money(0)}`) : priceLine(p);
      return `<button class="card ${n >= 0 ? 'sel' : ''} ${off ? 'dim' : ''}" ${off ? 'disabled' : `data-pk="${p.id}"`} style="--i:${Math.min(i, 12)}">
        ${tileInner(p, `<span class="ck">${ns.join('·')}</span>`, price)}</button>`;
    }).join('');
    if (q && !list.length) $('pkGrid').innerHTML = '<div class="pk-note" style="grid-column:1/-1">Ничего не нашлось</div>';
    if (pk.step === 2 && !q && !list.some(p => p.min_price <= pk.cap)) {
      $('pkGrid').insertAdjacentHTML('afterbegin', `<div class="pk-note" style="grid-column:1/-1">Подарок — любая картина до ${money(giftMax())}, таких сейчас нет.
        <button class="buy wide ghost" data-pkback>Заменить картину в выборе</button></div>`);
    }
    observe($('pkGrid'));
    // ячейки внизу
    // ячейки внизу: выбранные картины с крестиком — можно передумать и выбрать другую
    [0, 1, 2].forEach(i => {
      const el = $('sl' + i), it = pk.sel[i], p = it && prod(it.product_id);
      el.classList.toggle('full', !!p); el.style.backgroundImage = p ? `url('${p.thumb_url}')` : '';
      el.classList.toggle('giftslot', i === 2);
      el.innerHTML = p ? `<button class="sx" data-unpick="${i}" aria-label="Убрать">✕</button>` : i === 2 ? '<span>+1</span>' : '';
    });
    const go = $('pkGo');
    go.disabled = true;
    go.textContent = pk.step === 1 ? `Выберите ещё ${2 - pk.sel.length}` : 'Выберите подарок';
  }
  $('pkGrid').onclick = e => {
    if (e.target.closest('[data-pkback]')) { pk.step = 1; $('pick').scrollTop = 0; return renderPick(); }
    const c = e.target.closest('[data-pk]'); if (!c) return;
    const p = prod(c.dataset.pk);
    if (pk.step === 2) return openProduct(p, 'gift');
    if (pk.sel.length >= 2) return toast('Уже выбраны две — уберите одну крестиком внизу');
    openProduct(p, 'pick');
  };
  $('pkClose').onclick = closePick;
  $('pkQ').oninput = e => { pk.q = e.target.value; renderPick(); };
  function startGift() {
    if (pk.step !== 1 || pk.sel.length < 2) return;
    pk.cap = Math.min(giftMax(), ...pk.sel.map(it => (itemInfo(it) || {}).price || 0));
    if (pk.seen) { pk.step = 2; pk.q = ''; $('pkQ').value = ''; $('pick').scrollTop = 0; return renderPick(); }   // анимацию показываем один раз
    pk.seen = true;
    playGift('invite');
  }
  // крестик на выбранной картине: убрать её и выбрать другую
  document.querySelector('.pk-bar').addEventListener('click', e => {
    const x = e.target.closest('[data-unpick]'); if (!x) return;
    pk.sel.splice(+x.dataset.unpick, 1); pk.step = 1; haptic.sel(); renderPick();
  });
  function finishBundle(gift) {
    cart = cart.filter(i => !pk.sel.includes(i));   // прошлые наборы остаются (каждая третья — подарок); картины из заказа не дублируем
    cart.push(...pk.sel.map(i => ({ ...i, promo: true })), { ...gift, promo: true, gift: true });
    saveCart(); updateDot(true);
    pk.sel.concat([gift]).forEach(i => AN.ev('cart', { p: i.product_id, v: 'акция 1+1=3' }));
    playGift('reveal', gift);
    setTimeout(closePick, 500);
  }

  // подарок: в темноте загорается прожектор, проявляется упакованная картина.
  // Упаковка — фото коробки с золотым бантом (gift.webp, фон прозрачный), вписывается в сцену без обрезки
  let giftImg = null;
  const giftPic = () => giftImg || (giftImg = new Promise(res => { const i = new Image(); i.decoding = 'async'; i.onload = () => res(i); i.onerror = () => res(null); i.src = 'gift.webp'; }));
  async function drawPackage(cv, aspect, opts = {}) {
    const img = await giftPic(); if (!img) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const cw = cv.clientWidth, ch = cv.clientHeight;
    cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
    const x = cv.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, cw, ch);
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    const fit = opts.fit || .96, ia = img.width / img.height;
    let W = cw * fit, H = W / ia; if (H > ch * fit) { H = ch * fit; W = H * ia; }
    x.drawImage(img, (cw - W) / 2, (ch - H) / 2, W, H);
  }
  let dustRun = 0;
  function dust() {
    const c = $('dust'), dpr = Math.min(devicePixelRatio || 1, 2), W = c.clientWidth, H = c.clientHeight;
    c.width = W * dpr; c.height = H * dpr; const x = c.getContext('2d'); x.scale(dpr, dpr);
    const ps = Array.from({ length: 46 }, () => ({ x: W / 2 + (Math.random() - .5) * 220, y: Math.random() * H * .8, r: Math.random() * 1.4 + .4, vy: -(Math.random() * .18 + .05), ph: Math.random() * 6 }));
    const id = ++dustRun;
    (function f(t) {
      if (id !== dustRun) return;
      x.clearRect(0, 0, W, H);
      for (const p of ps) {
        p.y += p.vy; p.x += Math.sin(t / 1800 + p.ph) * .12; if (p.y < -10) p.y = H * .8;
        const a = (.25 + .35 * Math.sin(t / 900 + p.ph * 3) ** 2) * Math.max(0, 1 - Math.abs(p.x - W / 2) / 150);
        x.fillStyle = `rgba(255,226,170,${a})`; x.beginPath(); x.arc(p.x, p.y, p.r, 0, 7); x.fill();
      }
      requestAnimationFrame(f);
    })(performance.now());
  }
  // значок ссылки по адресу и названию: TikTok, отзывы, Telegram, Instagram; остальное — цепочка
  function socIcon(l) {
    const u = (l.url || '').toLowerCase(), t = (l.title || '').toLowerCase();
    const svg = (body, fill = true) => `<svg viewBox="0 0 24 24" class="${fill ? 'f' : 's'}">${body}</svg>`;
    if (/отзыв|review|відгук/.test(t)) return '<img src="icons/reviews.png" alt="">';
    if (/tiktok/.test(u)) return '<img src="icons/tiktok.png" alt="">';
    if (/t\.me|telegram/.test(u)) return '<img src="icons/telegram.png" alt="">';
    if (/instagram/.test(u)) return svg('<rect x="3.5" y="3.5" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="4"/><circle class="dot" cx="17.2" cy="6.8" r=".9"/>', false);
    return svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>', false);
  }
  function giftText(k, t, p, b, n = '') { $('gK').textContent = k; $('gT').textContent = t; $('gP').textContent = p; $('gN').textContent = n; $('giftGo').textContent = b; }
  // сцена подарка — в пропорциях картины и крупно, но с местом под текст
  function giftStage(aspect) {
    const maxW = Math.min(innerWidth * .8, 340), maxH = Math.min(innerHeight * .44, 420);
    let w = maxW, h = w / aspect; if (h > maxH) { h = maxH; w = h * aspect; }
    const fr = document.querySelector('.gframe'); fr.style.width = Math.round(w) + 'px'; fr.style.height = Math.round(h) + 'px';
  }
  // пропорции подарка: выбранный размер, повёрнутый так же, как сама картина
  function giftAspect(t, p, sel) {
    const rp = t ? Shop.renderParams(t, p, sel, S.data.frames) : {};
    let w = rp.size ? +rp.size.width_cm : 0, h = rp.size ? +rp.size.height_cm : 0;
    if (!w || !h) { w = p.image_w || 4; h = p.image_h || 5; }
    const land = (p.image_w || 0) > (p.image_h || 0);
    if (w !== h && (w > h) !== land && p.image_w && p.image_h) [w, h] = [h, w];
    return w / h;
  }
  async function playGift(mode, item) {
    const g = $('gift');
    $('gArt').getContext('2d').clearRect(0, 0, 9999, 9999);
    const gl = g.querySelector('.glint'); gl.removeAttribute('style');
    if (mode === 'reveal') {
      // подарок выбран: без коробки — в темноте загорается свет, картина мягко проявляется, по ней один раз проходит блик
      const p = prod(item.product_id), t = typeOf(p), aspect = giftAspect(t, p, item.sel);
      g.dataset.mode = 'reveal';
      giftText('В ПОДАРОК', p.title, '', 'Перейти в корзину');   // акцент на подарке, название — мельче под ним
      giftStage(aspect);
      g.className = 'gift-ov on';
      $('gEmpty').getContext('2d').clearRect(0, 0, 9999, 9999);
      requestAnimationFrame(() => { g.classList.add('vis'); setTimeout(() => { g.classList.add('lit'); dust(); haptic.soft(); }, 350); });
      // картина могла ещё не загрузиться: ждём не дольше 2,5 с, берём миниатюру
      const wait = (pr, ms) => Promise.race([pr, new Promise(r => setTimeout(() => r(null), ms))]);
      const shown = Date.now();
      try {
        const img = (await wait(Mockup.loadImage(p.large_url || p.image_url), 2500)) || (await wait(Mockup.loadImage(p.thumb_url), 1500));
        const r = img && await Mockup.render($('gArt'), { img, ...Shop.renderParams(t, p, item.sel, S.data.frames), crop: { x: p.crop_x, y: p.crop_y }, fit: .92 });
        // блик — ровно по картине с рамкой, а не по прямоугольнику сцены
        if (r) Object.assign(gl.style, { inset: 'auto', left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
      } catch (e) { }
      setTimeout(() => { g.classList.add('reveal'); haptic.ok(); }, Math.max(0, 900 - (Date.now() - shown)));
      return;
    }
    g.dataset.mode = 'invite';
    giftText('ПОДАРОК', 'Третья картина бесплатно', '', 'Выбрать картину');
    giftStage(4 / 5);
    g.className = 'gift-ov on';
    drawPackage($('gEmpty'), 4 / 5);
    requestAnimationFrame(() => { g.classList.add('vis'); setTimeout(() => { g.classList.add('lit'); dust(); haptic.soft(); }, 350); });
  }
  function closeGift(cb) { const g = $('gift'); g.classList.remove('vis'); setTimeout(() => { g.className = 'gift-ov'; dustRun++; cb && cb(); }, 700); }
  $('giftGo').onclick = () => {
    if ($('gift').dataset.mode === 'reveal') return closeGift(() => showTab('cart'));
    pk.step = 2; pk.q = ''; $('pkQ').value = ''; $('pick').scrollTop = 0; renderPick(); closeGift();
  };
  document.addEventListener('click', e => { if (e.target.closest('#dealCard, [data-act="pick"]')) { giftPic(); openPick(); } });

  // ---------- мой заказ ----------
  // две самые дорогие картины в заказе — с ними подарок может быть дороже всего
  const giftPair = () => cart.filter(i => !i.gift).map(it => ({ it, info: itemInfo(it) })).filter(r => r.info && !r.info.poster && !r.info.ask)
    .sort((a, b) => b.info.price - a.info.price).slice(0, 2);
  function openGiftFromCart() {
    const paid = giftPair();
    openPick();
    if (paid.length < 2) return;
    pk.sel = paid.map(r => r.it);   // те же картины из заказа: при подтверждении они станут картинами акции
    renderPick(); startGift();
  }
  document.addEventListener('click', e => { if (e.target.closest('[data-act="gift"]')) openGiftFromCart(); });
  // Акция 1+1=3 в корзине. Подарок — только картина в версии Стандарт, до giftMax и не дороже двух оплачиваемых.
  // Подарок, выбранный через «Выбрать», сохраняется; иначе корзина подбирает его сама из трёх и больше картин.
  const isPremium = it => ((itemInfo(it) || {}).names || []).some(n => /премиум/i.test(n));
  // Каждая третья — в подарок, без ограничения: 3 картины → 1 подарок, 6 → 2, 9 → 3…
  // Подарок — картина Стандарт до giftMax; выбранные через «Выбрать подарок» — в первую очередь, остальные — самые дешёвые.
  // На каждый подарок — две оплачиваемые не дешевле его.
  function cartBundle() {
    if (!bundle()) return null;
    const rows = cart.map((it, i) => ({ it, i, info: itemInfo(it) })).filter(r => r.info && !r.info.ask && !r.info.poster);
    const k = Math.floor(rows.length / 3);
    if (!k) return null;
    const ok = r => r.info.price <= giftMax() && !isPremium(r.it);
    const fits = gs => {   // хватает ли оплачиваемых: для j-го по цене подарка — не меньше 2·j картин не дешевле
      const paid = rows.filter(r => !gs.includes(r)), sorted = [...gs].sort((a, b) => b.info.price - a.info.price);
      return sorted.every((g, j) => paid.filter(r => r.info.price >= g.info.price).length >= 2 * (j + 1));
    };
    const gifts = [];
    const cands = [...rows.filter(r => r.it.gift && ok(r)), ...rows.filter(r => !r.it.gift && ok(r)).sort((a, b) => a.info.price - b.info.price || b.i - a.i)];
    for (const r of cands) { if (gifts.length >= k) break; if (fits([...gifts, r])) gifts.push(r); }
    if (!gifts.length) return { none: true, idx: [], gifts: [] };   // картин хватает, но подарком ни одна быть не может
    return { idx: rows.map(r => r.i), gifts: gifts.map(r => r.i), price: gifts.reduce((a, r) => a + r.info.price, 0), n: rows.length };
  }
  // промокод: проверен сервером при вводе и ещё раз при оформлении; с акцией 1+1=3 не складывается
  let code = store.get(CODE_KEY);
  const codeOff = () => { const B = cartBundle(); return !!(B && !B.none); };
  // скидка с таймером не складывается ни с 1+1=3 (картины акции идут по обычной цене), ни с промокодом (он — только на картины без скидки)
  const saleOf = (info, i, B) => (info && info.sale && !(B && !B.none && B.idx.includes(i)) ? info.sale : null);
  const codeBase = () => { const B = cartBundle(); return cart.reduce((a, it, i) => { const f = itemInfo(it); return a + (f && !saleOf(f, i, B) ? f.price : 0); }, 0); };
  const codeDisc = sum => !code ? 0 : code.kind === 'percent' ? Math.floor(sum * code.value / 100) : Math.min(code.value, sum);
  function codeBlock() {
    if (!code) return `<div class="pcode"><input id="pcIn" placeholder="Промокод" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="30">
        <button class="press" id="pcApply">Применить</button></div><div class="pcerr" id="pcErr"></div>`;
    return `<div class="pcode on${codeOff() ? ' off' : ''}"><span class="pct"><b>${esc(code.code)}</b><em>${esc(code.label)}</em></span>
        <button class="press" id="pcDel">Убрать</button></div>
      ${codeOff() ? '<div class="pcerr show">Промокод не суммируется с акцией 1+1=3 — сейчас действует акция</div>' : !codeBase() ? '<div class="pcerr show">Промокод не действует на картины со скидкой</div>' : ''}`;
  }
  function cartTail() {
    const pr = bundle(), rows = cart.map(it => ({ it, info: itemInfo(it) })).filter(r => r.info);
    const B = cartBundle();
    const full = rows.reduce((a, r) => a + r.info.price, 0), disc = B && !B.none ? B.price : 0, asks = rows.filter(r => r.info.ask).length;
    const cdisc = disc ? 0 : codeDisc(codeBase());
    const sdisc = cart.reduce((a, it, i) => { const f = itemInfo(it), s = saleOf(f, i, B); return a + (s ? f.price - s : 0); }, 0);
    const saleOff = disc && B.idx.some(i => (itemInfo(cart[i]) || {}).sale);   // скидка была, но сработала акция 1+1=3
    // уже две картины в заказе, а акция действует — вместо подсказки кнопка «выберите подарок»
    const paid = giftPair();
    const more = B && !B.none && B.n % 3 === 2;   // ещё одна картина — и она тоже в подарок
    const promoBlock = !pr ? '' : more ? `<button class="gcta press" data-act="gift"><span class="gi">${ICON_GIFT}</span>
          <span class="gx"><b>Ещё одна картина в подарок</b><em>до ${money(giftMax())}</em></span>
          <span class="ga">${ICON_NEXT}</span></button>` : (B && !B.none) ? '' : B && B.none
      ? `<div class="gnote"><b>${esc(pr.title)}</b><span>Подарком может быть только картина в версии Стандарт до ${money(giftMax())}. Смените версию одной из картин или выберите подарок.</span>
          <button class="buy press" data-act="gift">Выбрать подарок</button></div>`
      : paid.length === 2
      ? `<button class="gcta press" data-act="gift"><span class="gi">${ICON_GIFT}</span>
          <span class="gx"><b>Третья картина в подарок</b><em>до ${money(giftMax())}</em></span>
          <span class="ga">${ICON_NEXT}</span></button>`
      : null;
    // в заказе есть постеры, а акция не сложилась — объясняем, почему (одной плашкой с подсказкой акции)
    const posters = pr && !(B && !B.none) && rows.some(r => r.info.poster);
    const PN = 'Для участия в акции принимаются только картины — постеры в ней не участвуют.';
    const block = promoBlock !== null ? (posters ? `<div class="gnote"><b>${esc(pr.title)}</b><span>${PN}</span></div>` : '') + promoBlock
      : `<button class="hint press" data-act="pick"><b>${esc(pr.title)}</b><div>${esc(pr.text || 'Выберите две картины — третья в подарок')}${posters ? `<br><em class="pn">${PN}</em>` : ''}</div></button>`;
    return block + codeBlock() +
      `<div class="sum"><div><span>Картины, ${rows.length} шт.</span><span>${wasNow(full, sdisc ? full - sdisc : null)}</span></div>
        ${disc ? `<div class="ds"><span>Акция ${esc(pr ? pr.title : '')}</span><span>−${money(disc)}</span></div>` : ''}
        ${cdisc ? `<div class="ds"><span>Промокод ${esc(code.code)}</span><span>−${money(cdisc)}</span></div>` : ''}
        <div class="tot"><span>Итого</span><span>${money(full - disc - sdisc - cdisc)}</span></div>
        ${saleOff ? '<div class="ds ask"><span>Скидки не суммируются с акцией 1+1=3 — действует акция</span></div>' : ''}
        ${asks ? `<div class="ds ask"><span>«Ваша картина» своего размера</span><span>индивидуальный расчёт</span></div>` : ''}</div>
      <button class="buy wide press" id="sendOrder">Оформить заказ</button>`;
  }
  function renderCart() {
    const box = $('cartBox'), pr = bundle();
    if (!cart.length) {
      box.innerHTML = `<div class="empty">${ICON_BAG}<b>Пока пусто</b>Откройте картину и нажмите «В корзину»</div>
        ${pr ? `<button class="hint press" data-act="pick"><b>${esc(pr.title)}</b><div>${esc(pr.text || 'Выберите две картины — третья в подарок')}</div></button>` : ''}
        <button class="buy wide ghost" data-go="catalog">Перейти в каталог</button>`;
      return;
    }
    const rows = cart.map((it, i) => ({ it, i, info: itemInfo(it) })).filter(r => r.info);
    const B = cartBundle(), gifts = B && !B.none ? B.gifts : [];
    box.innerHTML = `<div id="cartRows">${rows.map(({ it, i, info }) => `<div class="row" data-i="${i}" style="--i:${i}">
        <button class="th" ${info.custom ? 'data-custom' : `data-open="${info.p.id}"`}>${info.custom ? `<canvas data-cu='${esc(JSON.stringify(it.custom))}'></canvas>` : info.p.thumb_url ? canvasFor(info.p, it.sel) : ''}</button>
        <div class="in"><b>${esc(info.p.title)}${gifts.includes(i) ? '<span class="gtag">ПОДАРОК</span>' : ''}</b><span>${esc([info.t.name, ...info.names].join(' · '))}</span></div>
        <div class="pr">${info.ask ? '<small>индивид.<br>расчёт</small>' : gifts.includes(i) ? `<s>${money(info.price)}</s>${money(0)}` : wasNow(info.price, saleOf(info, i, B))}</div>
        <button class="x" data-rm aria-label="Убрать">${ICON_X}</button></div>`).join('')}</div><div id="cartTail">${cartTail()}</div>`;
    observe(box);
  }
  $('cartBox').addEventListener('click', async e => {
    const rm = e.target.closest('[data-rm]');
    if (rm) {
      const idx = +rm.closest('.row').dataset.i, it = cart[idx];
      if (!it) return;
      // строка (или вся акция) плавно схлопывается, остальные подъезжают — без перерисовки всего списка
      const gone = [idx], before = JSON.stringify(cartBundle());
      const rows = gone.map(i => $('cartBox').querySelector(`.row[data-i="${i}"]`)).filter(Boolean);
      await Promise.all(rows.map(r => r.animate([
        { opacity: 1, height: r.offsetHeight + 'px', paddingTop: '10px', paddingBottom: '10px' },
        { opacity: 0, height: '0px', paddingTop: '0px', paddingBottom: '0px' }],
        { duration: 320, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' }).finished));
      rows.forEach(r => r.remove());
      cart = cart.filter((_, i) => !gone.includes(i));
      // убрали картину из выбранного набора — остальные остаются обычными, подарок корзина подберёт сама
      if (it.promo) cart.forEach(c => { delete c.promo; delete c.gift; });
      saveCart(); updateDot();
      if (!cart.length) return renderCart();
      // поменялся подарок — перерисовываем список, чтобы метка «ПОДАРОК» встала на нужную картину
      const nb = cartBundle(), wasGift = before !== 'null' && !JSON.parse(before).none;
      if (wasGift || (nb && !nb.none)) return renderCart();
      // остальные строки остаются как есть (без перерисовки картинок), только пересчитываем номера и итог
      [...$('cartRows').children].forEach((r, n) => { r.dataset.i = n; });
      $('cartTail').innerHTML = cartTail();
      return;
    }
    if (e.target.closest('#sendOrder')) sendOrder(e.target.closest('#sendOrder'));
    if (e.target.closest('#pcApply')) applyCode();
    if (e.target.closest('#pcDel')) { code = null; store.set(CODE_KEY, null); $('cartTail').innerHTML = cartTail(); }
  });
  $('cartBox').addEventListener('keydown', e => { if (e.target.id === 'pcIn' && e.key === 'Enter') { e.preventDefault(); applyCode(); } });
  async function applyCode() {
    const inp = $('pcIn'), btn = $('pcApply'), val = (inp.value || '').replace(/\s+/g, '').toUpperCase();
    if (!val) return inp.focus();
    btn.disabled = true;
    try {
      code = await API.promo(val);
      store.set(CODE_KEY, code); haptic.ok();
      $('cartTail').innerHTML = cartTail();
    } catch (err) {
      haptic.err();
      const el = $('pcErr'); el.textContent = err.message || 'Промокод не подошёл'; el.classList.add('show');
    } finally { if (btn.isConnected) btn.disabled = false; }
  }
  async function sendOrder(btn) {
    btn.disabled = true;
    try {
      const d = await API.order({ init_data: tg ? tg.initData : '', items: (() => { const B = cartBundle(), on = B && !B.none;
        return cart.map((i, n) => ({ ...(i.custom ? { custom: { ...i.custom, names: cuNames(i.custom), price: cuPriceOf(i.custom) } } : { product_id: i.product_id, selection: i.sel }),
          promo: !!(on && B.idx.includes(n)), gift: !!(on && B.gifts.includes(n)) })); })(),
        promo_code: code && !codeOff() && codeBase() ? code.code : '' });
      haptic.ok();
      AN.ev('order', { n: cart.length }); AN.send();
      // сразу в чат с менеджером: сообщение с заказом уже написано
      if (tg) tg.openTelegramLink(d.url);
      else if (window.SANDBOX) toast('В Telegram сейчас откроется чат с менеджером с готовым заказом');
      else window.open(d.url, '_blank');
      cart = []; saveCart(); updateDot();
      code = null; store.set(CODE_KEY, null); renderCart();
    } catch (err) {
      // код успели использовать или выключили — убираем его, сумма пересчитается
      if (/промокод/i.test(err.message || '')) { code = null; store.set(CODE_KEY, null); renderCart(); }
      toast(err.message || 'Не получилось оформить заказ');
    } finally { btn.disabled = false; }
  }

  // затемнение под шапкой — только когда страница прокручена
  const onPageScroll = () => document.querySelector('.top').classList.toggle('scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onPageScroll, { passive: true });
  onPageScroll();

  load().catch(() => { $('bento').innerHTML = ''; toast('Не удалось загрузить каталог'); });
})();
