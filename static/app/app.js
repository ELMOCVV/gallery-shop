(() => {
  'use strict';
  const tg = window.Telegram && Telegram.WebApp;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ICON_BACK = '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>';
  const ICON_X = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const ICON_BAG = '<svg viewBox="0 0 24 24"><path d="M5 8h14l-1.2 11.2a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/></svg>';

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
  };

  const S = { data: null, cat: null, sub: null, query: '', product: null, sel: {}, photo: null, img: null, mode: 'cart' };
  const PROMO_KEY = 'promo_hidden', CART_KEY = 'cart_v1';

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
  };
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
  };
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 2600);
  }
  const money = v => `${Number(v).toLocaleString('ru-RU')} ${S.data.settings.currency || 'грн'}`;
  const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 10 || h >= 20) ? b : c; };
  const typeOf = p => S.data.types.find(t => t.id === p.type_id);
  const prod = id => S.data.products.find(p => p.id === +id);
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
    const p = prod(it.product_id), t = p && typeOf(p);
    if (!p || !t) return null;
    const price = Shop.price(t, p, it.sel || {});
    if (!price) return null;
    const names = Shop.visible(t, p, it.sel).map(({ option, values }) => (values.find(v => v.id === it.sel[option.id]) || {}).name).filter(Boolean);
    return { p, t, price, names };
  }
  function cleanCart() {
    const ok = cart.filter(it => itemInfo(it));
    const promo = ok.filter(i => i.promo);
    // акция неполная или закончилась — убираем её целиком, обычные картины оставляем
    const valid = bundle() && promo.length === 3 && promo.filter(i => i.gift).length === 1;
    cart = valid ? ok : ok.filter(i => !i.promo);
    saveCart();
  }
  function updateDot(bump) {
    const d = $('cartDot');
    d.textContent = cart.length; d.classList.toggle('show', cart.length > 0);
    if (bump && cart.length) { d.classList.remove('show'); void d.offsetWidth; d.classList.add('show'); }
  }

  // ---------- загрузка ----------
  async function load() {
    $('bento').innerHTML = '<div class="skeleton"></div>'.repeat(2);
    S.data = await API.catalog();
    const st = S.data.settings;
    $('shopName').textContent = st.shop_name || 'Галерея';
    $('shopTag').textContent = st.tagline || '';
    if (st.avatar_url) { $('shopAvatar').src = st.avatar_url; $('aboutAvatar').src = st.avatar_url; }
    document.title = st.shop_name || 'Галерея';
    cleanCart(); updateDot();
    renderHome(); renderCats(); renderGrid();
    checkAdmin();
    // открыть товар по ссылке: t.me/bot/app?startapp=p12
    const qp = new URLSearchParams(location.search).get('p');
    const start = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || (qp ? 'p' + qp : '');
    const m = /^p(\d+)$/.exec(start);
    if (m) { const p = prod(m[1]); if (p) openProduct(p); }
  }
  async function checkAdmin() {
    if (!tg || !tg.initData) return;
    try {
      const r = await API.me(tg.initData);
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
  function observe(root) { root.querySelectorAll('canvas[data-pid]').forEach(c => lazy ? lazy.observe(c) : paint(c)); }
  async function paint(cv, big) {
    const p = prod(cv.dataset.pid), t = p && typeOf(p);
    if (!p) return;
    const img = await Mockup.loadImage(big ? (p.large_url || p.image_url) : (p.thumb_url || p.image_url));
    if (!img) return;
    let sel = cv.dataset.sel ? JSON.parse(cv.dataset.sel) : null;
    if (!sel && t) { const init = Shop.initial(t, p); sel = init ? init.sel : null; }
    const rp = t && sel ? Shop.renderParams(t, p, sel, S.data.frames) : { base: 'canvas', size: null, frame: null };
    await Mockup.render(cv, { img, ...rp, crop: { x: p.crop_x, y: p.crop_y }, thumb: true });
  }
  const canvasFor = (p, sel) => `<canvas data-pid="${p.id}"${sel ? ` data-sel='${esc(JSON.stringify(sel))}'` : ''}></canvas>`;
  const priceLine = p => p.min_price ? `<small>от</small> ${money(p.min_price)}` : '<small>Цена по запросу</small>';
  // метка «Хит» теперь ставится сама по заказам — ручную такую же не показываем
const badgesOf = p => (p.badges || []).filter(b => !/^\s*хит\s*$/i.test(b));
  const card = (p, i = 0, extra = '') => `<button class="card press" data-open="${p.id}" style="--i:${Math.min(i, 12)}">
    <div class="pic">${extra}${badgesOf(p).length ? `<span class="badge">${badgesOf(p).map(esc).join(' · ')}</span>` : ''}${p.thumb_url ? canvasFor(p) : ''}</div>
    <div class="t">${esc(p.title)}</div><div class="p">${priceLine(p)}</div></button>`;

  // ---------- главная ----------
  function renderHome() {
    renderDeal(); renderBanners(); renderHits(); renderBento();
    $('allCount').textContent = `${S.data.products.length} ${plural(S.data.products.length, 'работа', 'работы', 'работ')} ›`;
    observe($('v-home'));
    reveal();
  }
  function daysLeft(ends) {
    if (!ends) return '';
    const d = Math.ceil((new Date(ends + 'T23:59:59') - new Date()) / 864e5);
    return d <= 1 ? 'Последний день' : `Ещё ${d} ${plural(d, 'день', 'дня', 'дней')}`;
  }
  function renderDeal() {
    const pr = bundle();
    if (!pr) { $('deal').innerHTML = ''; return; }
    const pool = [...S.data.hits.map(prod), ...S.data.products].filter(p => p && p.thumb_url && p.min_price);
    const two = [...new Set(pool)].slice(0, 2);
    const left = daysLeft(pr.ends_at);
    $('deal').innerHTML = `<div class="deal press" id="dealCard" data-in>
      <div class="duo">${two.map((p, i) => `<div class="p p${i + 1}">${canvasFor(p)}</div>`).join('')}${two.length ? '<div class="gift-tag">ПОДАРОК</div>' : ''}</div>
      <div class="t">${left ? `<div class="timer"><svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2h6"/></svg>${left}</div>` : ''}
        <div class="big11">${esc(pr.title || '1+1=3')}</div><div class="sub">${esc(pr.text || 'Выберите две картины — третья в подарок')}</div>
        <button class="go">Выбрать две</button></div></div>`;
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
    if (p.link_type === 'category') { const c = S.data.categories.find(c => c.id === +p.link_value); c && openCatById(c.id); }
    else if (p.link_type === 'product') { const pr = prod(p.link_value); pr && openProduct(pr); }
    else if (p.link_type === 'url' && p.link_value) openLink(p.link_value);
  };
  function renderHits() {
    const list = S.data.hits.map(prod).filter(Boolean);
    $('hitsSec').hidden = !list.length;
    $('hits').innerHTML = list.map((p, i) => `<div class="hit"><div class="n">${i + 1}</div>${card(p, 0, i < 3 ? '<span class="hot">ХИТ</span>' : '')}</div>`).join('');
  }

  // категории
  const tops = () => { const cs = S.data.categories; return cs.filter(c => !c.parent_id || !cs.some(x => x.id === c.parent_id)); };
  const subsOf = id => S.data.categories.filter(c => c.parent_id === id);
  function catProducts(id) {
    if (id === 'new') return S.data.new.map(prod).filter(Boolean);
    const ids = new Set([id, ...subsOf(id).map(c => c.id)]);
    return S.data.products.filter(p => ids.has(p.category_id));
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
    return { id: c.id, name: c.name, subs, sub: subs.map(s => s.name).join(' · '), cover: catCover(c) };
  }
  function renderBento() {
    const T = tops().filter(c => catProducts(c.id).length);
    const tiles = T.map(c => ({ id: c.id }));
    if (S.data.new.length) tiles.splice(Math.min(3, tiles.length), 0, { id: 'new', wide: true });
    // первая — большая, если рядом есть две плитки; последняя одиночная — во всю ширину
    if (T.length >= 3) tiles[0].big = true;
    // одиночная плитка в ряду растягивается на всю ширину, чтобы не было дыр
    const start = tiles[0] && tiles[0].big ? 3 : 0;
    let run = [];
    const flush = () => { if (run.length % 2) run[run.length - 1].wide = true; run = []; };
    tiles.forEach((t, i) => { if (i < start) return; if (t.wide) return flush(); run.push(t); });
    flush();
    $('bento').innerHTML = tiles.map((t, i) => {
      const info = catInfo(t.id), n = catProducts(t.id).length;
      const cls = (t.big ? 'big ' : '') + (t.wide ? 'wide ' : '') + (t.id === 'new' ? 'wall' : '');
      const art = t.id === 'new' ? catProducts('new').slice(0, 2).map((p, k) => `<canvas data-pid="${p.id}" style="left:${k ? 58 : 6}%;width:${k ? 36 : 58}%"></canvas>`).join('') : '';
      return `<button class="tile ${cls}" data-cat="${t.id}" style="--d:${(i * 1.3).toFixed(1)}s;${info.cover ? `background-image:url('${info.cover}')` : ''}">${art}
        <div class="shade"></div><div class="gl"></div><div class="cnt">${n}</div><div class="lb"><b>${esc(info.name)}</b>${info.sub ? `<span>${esc(info.sub)}</span>` : ''}</div></button>`;
    }).join('');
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
  const DUR = 720, EASE = 'cubic-bezier(.65,0,.25,1)';
  function catPage(info) {
    const items = catProducts(info.id);
    return `<div class="cp-hero" style="${info.cover ? `background-image:url('${info.cover}')` : ''}"><button class="cp-back press" data-cpback aria-label="Назад">${ICON_BACK}</button></div>
      <div class="cp-h"><h1>${esc(info.name)}</h1><p>${items.length} ${plural(items.length, 'картина', 'картины', 'картин')}</p></div>
      ${info.subs.length ? `<div class="chips"><button class="chip on" data-cpsub="">Все</button>${info.subs.map(s => `<button class="chip" data-cpsub="${s.id}">${esc(s.name)}</button>`).join('')}</div>` : ''}
      <div class="grid" data-cpgrid>${items.map((p, i) => card(p, i + 3)).join('')}</div>`;
  }
  function openCat(tile) {
    if (flip) return;
    haptic.tap();
    const info = catInfo(tile.dataset.cat);
    const r = tile.getBoundingClientRect();
    const el = document.createElement('div');
    el.className = 'flip';
    const g0 = { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', borderRadius: '30px' };
    const g1 = { left: '0px', top: '0px', width: innerWidth + 'px', height: innerHeight + 'px', borderRadius: '0px' };
    Object.assign(el.style, g0);
    el.innerHTML = `<div class="flip-in"><div class="face front"></div><div class="face back"></div></div>`;
    const front = tile.cloneNode(true); front.removeAttribute('data-cat');
    el.querySelector('.front').appendChild(front);
    tile.querySelectorAll('canvas').forEach((cv, i) => { const d = front.querySelectorAll('canvas')[i]; d.width = cv.width; d.height = cv.height; d.getContext('2d').drawImage(cv, 0, 0); });
    const back = el.querySelector('.back'); back.innerHTML = catPage(info);
    back.querySelectorAll('.grid .card').forEach(x => x.style.animationDelay = `calc(${DUR - 150}ms + var(--i) * 40ms)`);
    document.body.appendChild(el);
    tile.style.visibility = 'hidden';
    lock();
    el.animate([g0, g1], { duration: DUR, easing: EASE, fill: 'forwards' });
    el.querySelector('.flip-in').animate([{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(90deg) scale(1.04)', offset: .5 }, { transform: 'rotateY(180deg)' }],
      { duration: DUR, easing: EASE, fill: 'forwards' }).onfinish = () => {
        // после переворота — обычный плоский экран: Safari (Telegram на iPhone и Mac) «замерзает»,
        // если прокручиваемая страница остаётся внутри 3D-слоя и поверх открывается карточка
        Object.assign(el.style, g1);
        el.getAnimations().forEach(a => a.cancel()); el.querySelector('.flip-in').getAnimations().forEach(a => a.cancel());
        el.classList.add('flat');
        observe(back);
      };
    flip = { el, tile, g1, back };
    pushBack(closeCat);
  }
  function openCatById(id) {
    showTab('home');
    const t = $('bento').querySelector(`[data-cat="${id}"]`);
    if (t) { t.scrollIntoView({ block: 'center' }); setTimeout(() => openCat(t), 250); }
  }
  function closeCat() {
    if (!flip || flip.closing) return;
    flip.closing = true;
    popBack(closeCat);
    const { el, tile, g1 } = flip;
    el.classList.remove('flat');   // обратно в 3D только на время переворота
    const r = tile.getBoundingClientRect();
    const g0 = { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', borderRadius: '30px' };
    el.getAnimations().forEach(a => a.cancel()); el.querySelector('.flip-in').getAnimations().forEach(a => a.cancel());
    el.animate([g1, g0], { duration: DUR, easing: EASE, fill: 'forwards' });
    el.querySelector('.flip-in').animate([{ transform: 'rotateY(180deg)' }, { transform: 'rotateY(90deg) scale(1.04)', offset: .5 }, { transform: 'rotateY(0deg)' }],
      { duration: DUR, easing: EASE, fill: 'forwards' }).onfinish = () => { tile.style.visibility = ''; el.remove(); unlock(); flip = null; };
  }
  $('bento').onclick = e => { const t = e.target.closest('.tile'); if (t) openCat(t); };
  document.addEventListener('click', e => {
    if (!flip) return;
    if (e.target.closest('[data-cpback]')) return closeCat();
    const ch = e.target.closest('[data-cpsub]');
    if (ch) {
      ch.parentNode.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === ch));
      const items = ch.dataset.cpsub ? S.data.products.filter(p => p.category_id === +ch.dataset.cpsub) : catProducts(catInfo(flip.tile.dataset.cat).id);
      const g = flip.back.querySelector('[data-cpgrid]');
      g.innerHTML = items.map((p, i) => card(p, i)).join('') || '<div class="empty" style="grid-column:1/-1">Пока пусто</div>';
      observe(g);
    }
  });

  // ---------- вкладки ----------
  function showTab(t) {
    if (flip) closeCat();
    document.querySelectorAll('.tab').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + t));
    if (t === 'cart') renderCart();
    if (t === 'catalog') observe($('grid'));
    window.scrollTo(0, 0);
  }
  $('tabs').onclick = e => { const b = e.target.closest('.tab'); if (b) { haptic.sel(); showTab(b.dataset.tab); } };
  document.addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) showTab(g.dataset.go); });

  // ---------- каталог ----------
  function renderCats() {
    const T = tops();
    const all = [['', 'Все'], ...T.map(c => [c.id, c.name]), ...(S.data.new.length ? [['new', 'Новинки']] : [])];
    $('cats').innerHTML = all.map(([id, n]) => `<button class="chip ${String(S.cat ?? '') === String(id) ? 'on' : ''}" data-id="${id}">${esc(n)}</button>`).join('');
    const subs = S.cat && S.cat !== 'new' ? subsOf(S.cat) : [];
    $('subcats').innerHTML = subs.length ? [`<button class="chip ${S.sub == null ? 'on' : ''}" data-id="">Все</button>`]
      .concat(subs.map(c => `<button class="chip ${S.sub === c.id ? 'on' : ''}" data-id="${c.id}">${esc(c.name)}</button>`)).join('') : '';
  }
  $('cats').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    S.cat = b.dataset.id === '' ? null : b.dataset.id === 'new' ? 'new' : +b.dataset.id; S.sub = null;
    renderCats(); renderGrid(); b.scrollIntoView({ inline: 'center', behavior: 'smooth', block: 'nearest' });
  };
  $('subcats').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    S.sub = b.dataset.id ? +b.dataset.id : null; renderCats(); renderGrid();
  };
  function inCategory(p) {
    if (S.cat === 'new') return S.data.new.includes(p.id);
    if (S.sub) return p.category_id === S.sub;
    if (S.cat == null) return true;
    if (p.category_id === S.cat) return true;
    const c = S.data.categories.find(x => x.id === p.category_id);
    return !!c && c.parent_id === S.cat;
  }
  function renderGrid() {
    const q = S.query.trim().toLowerCase();
    const catName = id => (S.data.categories.find(c => c.id === id) || {}).name || '';
    const list = S.data.products.filter(p => q ? (p.title + ' ' + (p.description || '') + ' ' + catName(p.category_id)).toLowerCase().includes(q) : inCategory(p));
    $('empty').hidden = !!list.length;
    $('grid').innerHTML = list.map((p, i) => card(p, i)).join('');
    observe($('grid'));
  }
  $('searchInput').oninput = e => { S.query = e.target.value; $('searchClear').hidden = !S.query; renderGrid(); };
  $('searchClear').onclick = () => { $('searchInput').value = ''; S.query = ''; $('searchClear').hidden = true; renderGrid(); };

  // открыть картину из любой сетки
  document.addEventListener('click', e => {
    const c = e.target.closest('[data-open]');
    if (c && !e.target.closest('#pick')) openProduct(prod(c.dataset.open));
  });

  // ---------- о нас ----------
  function openLink(url) {
    if (tg && /^https:\/\/t\.me\//.test(url)) tg.openTelegramLink(url);
    else if (tg) tg.openLink(url); else window.open(url, '_blank');
  }
  $('btnAbout').onclick = () => {
    const st = S.data.settings;
    $('aboutTitle').textContent = st.shop_name;
    $('aboutText').textContent = st.about || '';
    $('aboutLinks').innerHTML = (st.links || []).filter(l => l.url).map(l => `<a href="${esc(l.url)}" data-url="${esc(l.url)}">${esc(l.title)}</a>`).join('');
    openSheet('about');
  };
  $('aboutLinks').onclick = e => { const a = e.target.closest('a'); if (a) { e.preventDefault(); openLink(a.dataset.url); } };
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
  const C = { g: null, view: { s: 1, tx: 0, ty: 0 }, open: null, K: 1, W: 0, H: 0 };
  const kindOf = o => o.kind === 'size' ? 'size' : o.kind === 'frame' ? 'frame' : 'choice';
  const shortName = v => { const n = (v.name || '').replace(/^Багет\s+/i, '').replace(/\s+деревянная$/i, ''); return n.charAt(0).toUpperCase() + n.slice(1); };

  // холст рисуем крупнее экрана, чтобы при наезде на рамку она оставалась чёткой
  function cfgLayout() {
    const el = $('product'); C.W = el.clientWidth; C.H = el.clientHeight;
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
    const g = await Mockup.render($('mock'), { img: S.img, ...rp, crop: { x: p.crop_x, y: p.crop_y }, fit: .9 });
    if (my !== drawToken || !g) return;
    C.g = { x: g.x / C.K, y: g.y / C.K, w: g.w / C.K, h: g.h / C.K, f: g.frame / C.K, wcm: g.wcm, hcm: g.hcm };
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
  const homeView = () => fitView(64, C.H - $('cfgBar').offsetHeight - 30);
  function focusView(kind) {
    const g = C.g; if (!g) return;
    const top = C.H - $('optSheet').offsetHeight;
    if (kind === 'frame' && g.f > 0) {   // наезд на правый верхний угол: видно профиль рамки и кусочек картины
      const s = Math.min(C.K * 1.1, 2.4, Math.max(1.5, 36 / g.f));
      return setView(s, g.x + g.w - g.f * .5, g.y + g.f * .5, C.W * .78, Math.max(110, top * .2));
    }
    if (kind === 'size') return fitView(70, top - 20, .72);
    fitView(60, top - 16, .86);
  }
  function placeRulers() {
    const g = C.g; if (!g) return;
    const [x0, y0] = scr(g.x, g.y), [x1, y1] = scr(g.x + g.w, g.y + g.h);
    $('rulH').style.transform = `translate(${x0}px, ${y1 + 22}px)`; $('rulH').style.width = (x1 - x0) + 'px'; $('rulH').querySelector('b').textContent = `${g.wcm} см`;
    $('rulV').style.transform = `translate(${x1 + 22}px, ${y0}px)`; $('rulV').style.height = (y1 - y0) + 'px'; $('rulV').querySelector('b').textContent = `${g.hcm} см`;
  }

  async function openProduct(p, mode = 'cart') {
    if (!p) return;
    S.product = p; S.mode = mode; S.img = null; C.g = null; C.open = null;
    const t = typeOf(p);
    const init = t ? Shop.initial(t, p) : null;
    S.sel = init ? init.sel : {};
    if (mode === 'gift' && t) {   // подарок: сразу самый подходящий вариант, который укладывается в лимит
      const ok = Shop.combos(t, p).filter(c => c.price <= pk.cap).sort((a, b) => b.price - a.price);
      if (ok.length && !(Shop.price(t, p, S.sel) <= pk.cap)) S.sel = ok[0].sel;
    }
    $('pTitle').textContent = p.title;
    $('pDesc').textContent = [t ? t.name : '', p.description || ''].filter(Boolean).join(' — ');
    $('pDesc').classList.remove('open');
    $('buyBtn').textContent = mode === 'pick' ? 'Выбрать для акции' : mode === 'gift' ? 'Забрать в подарок' : 'В заказ';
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
    $('params').innerHTML = t ? Shop.visible(t, p, S.sel).map(({ option: o, values }) => {
      const cur = values.find(v => v.id === S.sel[o.id]), k = kindOf(o);
      const label = k === 'frame' ? 'Рамка' : o.name, val = cur ? (k === 'frame' ? shortName(cur) : cur.name) : '';
      return `<button class="prm" data-o="${o.id}"><span>${esc(label)}</span><b>${esc(val)}</b></button>`;
    }).join('') : '';
  }
  function updatePrice() {
    const p = S.product, t = typeOf(p);
    const price = t ? Shop.price(t, p, S.sel) : null;
    let ok = !!price, note = '';
    if (S.mode === 'gift' && price) {
      ok = price <= pk.cap;
      $('pPrice').innerHTML = ok ? `<s>${money(price)}</s>${money(0)}` : money(price);
      if (!ok) note = `Подарок может стоить до ${money(pk.cap)} — выберите вариант поменьше`;
    } else $('pPrice').textContent = price ? money(price) : '—';
    $('pNote').textContent = note;
    $('buyBtn').disabled = !ok;
  }

  // нижний лист с вариантами одной опции
  function priceWith(o, v) { const t = typeOf(S.product); const n = Shop.nearest(t, S.product, { ...S.sel, [o.id]: v.id }, { [o.id]: v.id }); return n ? n.price : null; }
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
    $('shTitle').innerHTML = `${esc(o.name)}<small>${esc(cur ? cur.name : '')}</small>`;
    $('opts').innerHTML = values.map(v => {
      const pr = priceWith(o, v), wide = k === 'choice';
      const prTxt = !pr ? 'недоступно' : S.mode === 'gift' ? (pr <= pk.cap ? `<s>${money(pr)}</s>${money(0)}` : `${money(pr)} · дороже`) : money(pr);
      return `<button class="o ${wide ? 'wide' : ''} ${cur && cur.id === v.id ? 'on' : ''}" data-v="${v.id}" ${pr ? '' : 'disabled'}>
        ${swatch(o, v)}<b>${esc(k === 'size' ? v.name + ' см' : v.name)}</b><span>${prTxt}</span>${wide && v.description ? `<p>${esc(v.description)}</p>` : ''}</button>`;
    }).join('');
    const on = $('opts').querySelector('.on'), box = $('opts');
    if (on) box.scrollLeft = Math.max(0, on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2);
  }
  function closeOpt() {
    if (C.open == null) return;
    C.open = null; popBack(closeOpt);
    $('optSheet').classList.remove('on'); $('product').classList.remove('busy', 'sizing');
    homeView();
  }
  $('optDone').onclick = closeOpt;
  $('params').onclick = e => { const b = e.target.closest('[data-o]'); if (b) openOpt(typeOf(S.product).options.find(o => o.id === +b.dataset.o)); };
  $('opts').onclick = async e => {
    const b = e.target.closest('[data-v]'); if (!b || b.disabled) return;
    const t = typeOf(S.product), o = t.options.find(x => x.id === C.open), v = +b.dataset.v;
    const next = { ...S.sel, [o.id]: v };
    if (Shop.price(t, S.product, next)) S.sel = cleanSel(t, next);
    else { const n = Shop.nearest(t, S.product, next, { [o.id]: v }); if (!n) return toast('Такой вариант недоступен'); S.sel = n.sel; }
    haptic.sel();
    await refresh();
  };
  // убрать значения скрытых опций (например, рамку после переключения на Стандарт)
  function cleanSel(t, sel) {
    const out = {};
    for (const { option } of Shop.visible(t, S.product, sel)) if (sel[option.id] != null) out[option.id] = sel[option.id];
    return out;
  }
  // описание раскрывается по нажатию
  $('pDesc').onclick = () => { $('pDesc').classList.toggle('open'); setTimeout(() => C.open == null && homeView(), 0); };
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
    if (S.mode === 'pick') { pk.sel.push(item); haptic.sel(); closeSheet('product'); return renderPick(); }
    if (S.mode === 'gift') { closeSheet('product'); return finishBundle(item); }
    cart.push(item); saveCart(); updateDot(true); haptic.ok();
    closeSheet('product');
    toast(`«${S.product.title}» в заказе`);
  };

  // ---------- акция 1+1=3 ----------
  const pk = { step: 1, sel: [], cap: 0 };
  function openPick() {
    const pr = bundle(); if (!pr) return;
    if (flip) closeCat();
    pk.step = 1; pk.sel = []; pk.cap = 0;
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
    $('pkSub').textContent = pk.step === 1 ? 'Шаг 1 из 2 · выберите две картины и размер' : `Шаг 2 из 2 · подарок до ${money(pk.cap)}`;
    $('st2').classList.toggle('on', pk.step === 2);
    const taken = new Set(pk.sel.map(i => i.product_id));
    const list = S.data.products.filter(p => p.min_price && typeOf(p) && (pk.step === 1 || !taken.has(p.id)));
    if (pk.step === 2) list.sort((a, b) => (a.min_price > pk.cap) - (b.min_price > pk.cap));
    $('pkGrid').innerHTML = list.map((p, i) => {
      const n = pk.step === 1 ? pk.sel.findIndex(x => x.product_id === p.id) : -1;
      const off = pk.step === 2 && p.min_price > pk.cap;
      const price = pk.step === 2 ? (off ? '<small>Дороже выбранных</small>' : `<s>${money(p.min_price)}</s>${money(0)}`) : priceLine(p);
      return `<button class="card ${n >= 0 ? 'sel' : ''} ${off ? 'dim' : ''}" ${off ? 'disabled' : `data-pk="${p.id}"`} style="--i:${Math.min(i, 12)}">
        <div class="pic"><span class="ck">${n >= 0 ? n + 1 : ''}</span>${p.thumb_url ? canvasFor(p, n >= 0 ? pk.sel[n].sel : null) : ''}</div>
        <div class="t">${esc(p.title)}</div><div class="p">${price}</div></button>`;
    }).join('');
    if (pk.step === 2 && !list.some(p => p.min_price <= pk.cap)) {
      $('pkGrid').insertAdjacentHTML('afterbegin', `<div class="pk-note" style="grid-column:1/-1">Подарок может стоить до ${money(pk.cap)} — таких картин нет.
        <button class="buy wide ghost" data-pkback>Заменить картину в выборе</button></div>`);
    }
    observe($('pkGrid'));
    // ячейки внизу
    const all = pk.step === 1 ? pk.sel : pk.sel;
    [0, 1, 2].forEach(i => {
      const el = $('sl' + i), it = all[i], p = it && prod(it.product_id);
      el.classList.toggle('full', !!p); el.style.backgroundImage = p ? `url('${p.thumb_url}')` : '';
    });
    const go = $('pkGo');
    if (pk.step === 1) { go.disabled = pk.sel.length < 2; go.textContent = pk.sel.length < 2 ? `Выберите ещё ${2 - pk.sel.length}` : 'Подтвердить выбор'; }
    else { go.disabled = true; go.textContent = 'Нажмите на картину'; }
  }
  $('pkGrid').onclick = e => {
    if (e.target.closest('[data-pkback]')) { pk.step = 1; $('pick').scrollTop = 0; return renderPick(); }
    const c = e.target.closest('[data-pk]'); if (!c) return;
    const p = prod(c.dataset.pk);
    if (pk.step === 2) return openProduct(p, 'gift');
    const i = pk.sel.findIndex(x => x.product_id === p.id);
    if (i >= 0) { pk.sel.splice(i, 1); haptic.sel(); return renderPick(); }
    if (pk.sel.length >= 2) return toast('Уже выбраны две — нажмите на одну, чтобы заменить');
    openProduct(p, 'pick');
  };
  $('pkClose').onclick = closePick;
  $('pkGo').onclick = () => {
    if (pk.step !== 1 || pk.sel.length < 2) return;
    pk.cap = Math.min(...pk.sel.map(it => (itemInfo(it) || {}).price || 0));
    playGift('invite');
  };
  function finishBundle(gift) {
    cart = cart.filter(i => !i.promo);   // одна акция в заказе
    cart.push(...pk.sel.map(i => ({ ...i, promo: true })), { ...gift, promo: true, gift: true });
    saveCart(); updateDot(true);
    playGift('reveal', gift);
    setTimeout(closePick, 500);
  }

  // подарок: в темноте загорается прожектор, проявляется пустая рама
  const blank = (() => { const c = document.createElement('canvas'); c.width = 400; c.height = 500; const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 0, 500); g.addColorStop(0, '#2a251f'); g.addColorStop(1, '#14110e'); x.fillStyle = g; x.fillRect(0, 0, 400, 500); return c; })();
  const giftFrame = () => { const F = S.data.frames; return F.find(f => f.kind === 'photo' && /gold|зол|багет/i.test((f.name || '') + (f.texture_key || ''))) || F.find(f => f.kind === 'photo') || F[0] || null; };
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
  function giftText(k, t, p, b) { $('gK').textContent = k; $('gT').textContent = t; $('gP').textContent = p; $('giftGo').textContent = b; }
  async function playGift(mode, item) {
    const g = $('gift');
    if (mode === 'reveal') {
      const p = prod(item.product_id), t = typeOf(p);
      g.dataset.mode = 'reveal';
      g.className = 'gift-ov on vis lit swap'; dust();
      const img = await Mockup.loadImage(p.large_url || p.image_url);
      if (img) await Mockup.render($('gArt'), { img, ...Shop.renderParams(t, p, item.sel, S.data.frames), crop: { x: p.crop_x, y: p.crop_y }, thumb: true });
      haptic.ok();
      setTimeout(() => { giftText('ВАША КОЛЛЕКЦИЯ', `«${p.title}» — в подарок`, 'Все три картины уже в заказе', 'Перейти к заказу'); g.classList.add('reveal'); g.classList.remove('swap'); }, 450);
      return;
    }
    g.dataset.mode = 'invite';
    giftText('ПОДАРОК ОТ ГАЛЕРЕИ', 'Третья картина — за наш счёт', 'Выберите, что будет висеть в этой раме', 'Выбрать картину');
    g.className = 'gift-ov on';
    $('gArt').getContext('2d').clearRect(0, 0, 9999, 9999);
    await Mockup.render($('gEmpty'), { img: blank, base: 'canvas', size: { width_cm: 40, height_cm: 50 }, frame: giftFrame(), thumb: true });
    requestAnimationFrame(() => { g.classList.add('vis'); setTimeout(() => { g.classList.add('lit'); dust(); haptic.soft(); }, 350); });
  }
  function closeGift(cb) { const g = $('gift'); g.classList.remove('vis'); setTimeout(() => { g.className = 'gift-ov'; dustRun++; cb && cb(); }, 700); }
  $('giftGo').onclick = () => {
    if ($('gift').dataset.mode === 'reveal') return closeGift(() => showTab('cart'));
    pk.step = 2; $('pick').scrollTop = 0; renderPick(); closeGift();
  };
  document.addEventListener('click', e => { if (e.target.closest('#dealCard, [data-act="pick"]')) openPick(); });

  // ---------- мой заказ ----------
  function renderCart() {
    const box = $('cartBox'), pr = bundle();
    if (!cart.length) {
      box.innerHTML = `<div class="empty">${ICON_BAG}<b>Пока пусто</b>Откройте картину, выберите размер и нажмите «В заказ»</div>
        ${pr ? `<button class="hint press" data-act="pick"><b>${esc(pr.title)}</b><div>${esc(pr.text || 'Выберите две картины — третья в подарок')}</div></button>` : ''}
        <button class="buy wide ghost" data-go="catalog">Перейти в каталог</button>`;
      return;
    }
    const rows = cart.map((it, i) => ({ it, i, info: itemInfo(it) })).filter(r => r.info);
    const full = rows.reduce((a, r) => a + r.info.price, 0), disc = rows.filter(r => r.it.gift).reduce((a, r) => a + r.info.price, 0);
    box.innerHTML = rows.map(({ it, i, info }) => `<div class="row" style="--i:${i}">
        <button class="th" data-open="${info.p.id}">${info.p.thumb_url ? canvasFor(info.p, it.sel) : ''}</button>
        <div class="in"><b>${esc(info.p.title)}${it.gift ? '<span class="gtag">ПОДАРОК</span>' : ''}</b><span>${esc([info.t.name, ...info.names].join(' · '))}</span></div>
        <div class="pr">${it.gift ? `<s>${money(info.price)}</s>${money(0)}` : money(info.price)}</div>
        <button class="x" data-rm="${i}" aria-label="Убрать">${ICON_X}</button></div>`).join('') +
      (pr && !cart.some(i => i.promo) ? `<button class="hint press" data-act="pick"><b>${esc(pr.title)}</b><div>${esc(pr.text || 'Выберите две картины — третья в подарок')}</div></button>` : '') +
      `<div class="sum"><div><span>Картины, ${rows.length} шт.</span><span>${money(full)}</span></div>
        ${disc ? `<div class="ds"><span>Акция ${esc(pr ? pr.title : '')}</span><span>−${money(disc)}</span></div>` : ''}
        <div class="tot"><span>Итого</span><span>${money(full - disc)}</span></div></div>
      <button class="buy wide press" id="sendOrder">Отправить заказ менеджеру</button>`;
    observe(box);
  }
  $('cartBox').addEventListener('click', async e => {
    const rm = e.target.closest('[data-rm]');
    if (rm) {
      const it = cart[+rm.dataset.rm];
      if (it && it.promo) { cart = cart.filter(i => !i.promo); toast('Акция убрана из заказа'); }
      else cart.splice(+rm.dataset.rm, 1);
      saveCart(); updateDot(); return renderCart();
    }
    if (e.target.closest('#sendOrder')) sendOrder(e.target.closest('#sendOrder'));
  });
  let lastOrder = null;
  async function sendOrder(btn) {
    btn.disabled = true;
    try {
      const d = await API.order({ init_data: tg ? tg.initData : '', items: cart.map(i => ({ product_id: i.product_id, selection: i.sel, promo: !!i.promo, gift: !!i.gift })) });
      lastOrder = d;
      $('msgPrev').textContent = d.text;
      openOrderSheet();
    } catch (err) {
      toast(err.message || 'Не получилось оформить заказ');
    } finally { btn.disabled = false; }
  }
  function openOrderSheet() {
    $('osheetBg').style.display = 'block'; lock(); pushBack(closeOrderSheet);
    requestAnimationFrame(() => { $('osheetBg').classList.add('on'); $('osheet').classList.add('on'); });
  }
  function closeOrderSheet() {
    if (!$('osheet').classList.contains('on')) return;
    $('osheetBg').classList.remove('on'); $('osheet').classList.remove('on'); unlock(); popBack(closeOrderSheet);
    setTimeout(() => $('osheetBg').style.display = 'none', 300);
  }
  $('osheetBg').onclick = closeOrderSheet;
  $('sendGo').onclick = () => {
    if (!lastOrder) return;
    haptic.ok();
    if (tg) tg.openTelegramLink(lastOrder.url);
    else if (window.SANDBOX) toast('В Telegram здесь откроется чат с менеджером');
    else window.open(lastOrder.url, '_blank');
    cart = []; saveCart(); updateDot(); closeOrderSheet(); renderCart();
    toast('Заказ передан менеджеру — он ответит в Telegram');
  };

  // затемнение под шапкой — только когда страница прокручена
  const onPageScroll = () => document.querySelector('.top').classList.toggle('scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onPageScroll, { passive: true });
  onPageScroll();

  load().catch(() => { $('bento').innerHTML = ''; toast('Не удалось загрузить каталог'); });
})();
