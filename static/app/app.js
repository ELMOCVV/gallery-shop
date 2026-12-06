(() => {
  'use strict';
  const tg = window.Telegram && Telegram.WebApp;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const S = { data: null, cat: null, sub: null, query: '', product: null, sel: {}, view: 'front', photo: null, img: null };
  const PROMO_KEY = 'promo_hidden';

  if (tg) {
    tg.ready(); tg.expand();
    try { tg.setHeaderColor('#0f0e0d'); tg.setBackgroundColor('#0f0e0d'); } catch (e) { }
  }

  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
  };

  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 2600);
  }
  const money = v => `${Number(v).toLocaleString('ru-RU')} ${S.data.settings.currency || 'грн'}`;
  const typeOf = p => S.data.types.find(t => t.id === p.type_id);

  // ---------- загрузка ----------
  async function load() {
    $('grid').innerHTML = '<div class="skeleton"></div>'.repeat(4);
    const r = await fetch('/api/catalog');
    S.data = await r.json();
    const st = S.data.settings;
    $('shopName').textContent = st.shop_name || 'Галерея';
    $('shopTag').textContent = st.tagline || '';
    if (st.avatar_url) { $('shopAvatar').src = st.avatar_url; $('aboutAvatar').src = st.avatar_url; }
    document.title = st.shop_name || 'Галерея';
    renderPromo(); renderCats(); renderGrid();
    checkAdmin();
    // открыть товар по ссылке: t.me/bot/app?startapp=p12
    const qp = new URLSearchParams(location.search).get('p');
    const start = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || (qp ? 'p' + qp : '');
    const m = /^p(\d+)$/.exec(start);
    if (m) { const p = S.data.products.find(x => x.id === +m[1]); if (p) openProduct(p); }
  }

  async function checkAdmin() {
    if (!tg || !tg.initData) return;
    try {
      const r = await (await fetch('/api/me', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ init_data: tg.initData }) })).json();
      if (r.is_admin) {
        // админка открывается здесь же, внутри Mini App; доступ сервер проверяет на каждый запрос
        $('btnAdmin').hidden = false;
        $('btnAdmin').onclick = () => { location.href = '/admin/'; };
      }
    } catch (e) { }
  }

  // ---------- акции ----------
  let promoIdx = 0, promoTimer;
  function renderPromo() {
    const hidden = store.get(PROMO_KEY) || [];
    const list = S.data.promos.filter(p => !hidden.includes(p.id + ':' + p.title));
    const box = $('promo');
    clearInterval(promoTimer);
    if (!list.length) { box.innerHTML = ''; return; }
    const draw = () => {
      const p = list[promoIdx % list.length];
      box.innerHTML = `<div class="promo ${p.image_url ? 'has-img' : ''}" style="${p.image_url ? `background-image:url('${p.image_url}')` : ''}">
        <b>${esc(p.title)}</b><span>${esc(p.text)}</span>
        <button class="x" aria-label="Скрыть">✕</button>
        ${list.length > 1 ? `<div class="promo-dots">${list.map((_, i) => `<i class="${i === promoIdx % list.length ? 'on' : ''}"></i>`).join('')}</div>` : ''}
      </div>`;
      const el = box.firstElementChild;
      el.querySelector('.x').onclick = e => {
        e.stopPropagation();
        store.set(PROMO_KEY, [...hidden, p.id + ':' + p.title]);
        renderPromo();
      };
      el.onclick = () => promoClick(p);
    };
    draw();
    if (list.length > 1) promoTimer = setInterval(() => { promoIdx++; draw(); }, 5000);
  }
  function promoClick(p) {
    if (p.link_type === 'category') { S.cat = +p.link_value; S.sub = null; renderCats(); renderGrid(); }
    else if (p.link_type === 'product') { const pr = S.data.products.find(x => x.id === +p.link_value); pr && openProduct(pr); }
    else if (p.link_type === 'url' && p.link_value) openLink(p.link_value);
  }

  // ---------- категории ----------
  function renderCats() {
    const cats = S.data.categories;
    const tops = cats.filter(c => !c.parent_id || !cats.some(x => x.id === c.parent_id));
    // если выбрана подкатегория — подсветить её родителя
    const selected = cats.find(c => c.id === S.cat);
    if (selected && selected.parent_id && tops.every(t => t.id !== selected.id)) { S.sub = selected.id; S.cat = selected.parent_id; }
    $('cats').innerHTML = [`<button class="chip ${S.cat == null ? 'on' : ''}" data-id="">Все</button>`]
      .concat(tops.map(c => `<button class="chip ${S.cat === c.id ? 'on' : ''}" data-id="${c.id}">${esc(c.name)}</button>`)).join('');
    const subs = S.cat ? cats.filter(c => c.parent_id === S.cat) : [];
    $('subcats').innerHTML = subs.length ? [`<button class="chip ${S.sub == null ? 'on' : ''}" data-id="">Все</button>`]
      .concat(subs.map(c => `<button class="chip ${S.sub === c.id ? 'on' : ''}" data-id="${c.id}">${esc(c.name)}</button>`)).join('') : '';
  }
  $('cats').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    S.cat = b.dataset.id ? +b.dataset.id : null; S.sub = null;
    renderCats(); renderGrid(); b.scrollIntoView({ inline: 'center', behavior: 'smooth', block: 'nearest' });
  };
  $('subcats').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    S.sub = b.dataset.id ? +b.dataset.id : null; renderCats(); renderGrid();
  };

  function inCategory(p) {
    if (S.sub) return p.category_id === S.sub;
    if (S.cat == null) return true;
    if (p.category_id === S.cat) return true;
    const c = S.data.categories.find(x => x.id === p.category_id);
    return !!c && c.parent_id === S.cat;
  }

  // ---------- сетка ----------
  function renderGrid() {
    const q = S.query.trim().toLowerCase();
    const list = S.data.products.filter(p => (q ? p.title.toLowerCase().includes(q) : inCategory(p)));
    $('empty').hidden = !!list.length;
    $('grid').innerHTML = list.map((p, i) => {
      return `<button class="card" data-id="${p.id}" style="animation-delay:${Math.min(i, 12) * 30}ms">
        <div class="pic">
          ${p.thumb_url ? `<canvas data-thumb="${p.id}"></canvas>` : ''}
          ${(p.badges || []).length ? `<div class="badge-wrap badge">${p.badges.map(esc).join(' · ')}</div>` : ''}
        </div>
        <div class="t">${esc(p.title)}</div>
        <div class="p">${p.min_price ? `<small>от</small> ${money(p.min_price)}` : '<small>Цена по запросу</small>'}</div>
      </button>`;
    }).join('');
    observeThumbs();
  }

  // Превью в сетке рисуется тем же движком, что и карточка: та же обрезка, рамка и свет.
  // Рисуем только то, что появилось на экране.
  const thumbObserver = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    entries.forEach(en => { if (en.isIntersecting) { thumbObserver.unobserve(en.target); drawThumb(en.target); } });
  }, { rootMargin: '200px' }) : null;
  function observeThumbs() {
    document.querySelectorAll('canvas[data-thumb]').forEach(c => thumbObserver ? thumbObserver.observe(c) : drawThumb(c));
  }
  async function drawThumb(cv) {
    const p = S.data.products.find(x => x.id === +cv.dataset.thumb), t = p && typeOf(p);
    if (!p) return;
    const img = await Mockup.loadImage(p.thumb_url);
    if (!img) return;
    const init = t ? Shop.initial(t, p) : null;
    const rp = t && init ? Shop.renderParams(t, p, init.sel, S.data.frames) : { base: 'canvas', size: null, frame: null };
    Mockup.render(cv, { img, ...rp, crop: { x: p.crop_x, y: p.crop_y }, maxCm: 0, thumb: true });
  }
  $('grid').onclick = e => {
    const c = e.target.closest('.card'); if (!c) return;
    openProduct(S.data.products.find(p => p.id === +c.dataset.id));
  };

  // ---------- поиск ----------
  $('btnSearch').onclick = () => { $('searchBar').hidden = false; $('searchInput').focus(); };
  $('searchClose').onclick = () => { $('searchBar').hidden = true; $('searchInput').value = ''; S.query = ''; renderGrid(); };
  $('searchInput').oninput = e => { S.query = e.target.value; renderGrid(); };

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

  // ---------- листы и кнопка «Назад» ----------
  const openSheets = [];
  function openSheet(id) {
    $(id).hidden = false; $(id).scrollTop = 0;
    openSheets.push(id);
    if (id === 'product') $('buybar').hidden = false;
    document.body.style.overflow = 'hidden';
    if (tg) tg.BackButton.show();
  }
  function closeSheet(id) {
    $(id).hidden = true;
    if (id === 'product') $('buybar').hidden = true;
    const i = openSheets.indexOf(id); if (i >= 0) openSheets.splice(i, 1);
    if (!openSheets.length) { document.body.style.overflow = ''; if (tg) tg.BackButton.hide(); }
  }
  if (tg) tg.BackButton.onClick(() => openSheets.length && closeSheet(openSheets[openSheets.length - 1]));

  // ---------- товар и конфигуратор ----------
  async function openProduct(p) {
    if (!p) return;
    S.product = p; S.view = 'front'; S.photo = null;
    const t = typeOf(p);
    const init = t ? Shop.initial(t, p) : null;
    S.sel = init ? init.sel : {};
    $('pTitle').textContent = p.title;
    $('pType').textContent = t ? t.name + (t.description ? ' — ' + t.description : '') : '';
    $('pDesc').textContent = p.description || '';
    $('pBadges').innerHTML = (p.badges || []).map(b => `<span class="badge">${esc(b)}</span>`).join('');
    document.querySelectorAll('#viewSwitch button').forEach(b => b.classList.toggle('on', b.dataset.view === 'front'));
    renderPhotos();
    openSheet('product');
    setupStage();
    S.img = await Mockup.loadImage(p.large_url || p.image_url);
    renderOptions();
  }

  function renderPhotos() {
    const p = S.product;
    const ph = p.photos || [];
    $('photos').innerHTML = ph.length ? `<button class="mock-thumb ${S.photo == null ? 'on' : ''}" data-i="">Превью</button>` +
      ph.map((x, i) => `<button class="${S.photo === i ? 'on' : ''}" data-i="${i}"><img src="${x.thumb || x.url}" alt=""></button>`).join('') : '';
    $('photoView').hidden = S.photo == null;
    $('viewSwitch').hidden = S.photo != null;
    $('dimLabel').style.visibility = S.photo == null ? '' : 'hidden';
    if (S.photo != null) $('photoView').src = ph[S.photo].url;
  }
  $('photos').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    S.photo = b.dataset.i === '' ? null : +b.dataset.i; renderPhotos();
  };

  function renderOptions() {
    const p = S.product, t = typeOf(p);
    if (!t) { $('pOptions').innerHTML = ''; updatePrice(); return; }
    const avail = Shop.availableValues(t, p);
    const frames = S.data.frames;
    $('pOptions').innerHTML = Shop.visible(t, p, S.sel).map(({ option, values }) => {
      const cur = values.find(v => v.id === S.sel[option.id]);
      let body;
      if (option.kind === 'frame') {
        body = `<div class="swatches">${values.map(v => {
          const f = frames.find(x => x.id === v.frame_id) || {};
          const bg = f.kind === 'photo' && f.texture_url ? `background:${f.color || '#222'} url('${f.texture_url}') 0% 50% / 1400% auto no-repeat`
            : f.kind === 'texture' && f.texture_url ? `background-image:url('${f.texture_url}')` : `background:${f.color || '#333'}`;
          return `<button class="sw ${cur && cur.id === v.id ? 'on' : ''} ${avail.has(v.id) ? '' : 'off'}" data-o="${option.id}" data-v="${v.id}" title="${esc(v.name)}"><i style="${bg}"></i></button>`;
        }).join('')}</div>`;
      } else {
        body = `<div class="seg">${values.map(v => `<button class="${cur && cur.id === v.id ? 'on' : ''} ${avail.has(v.id) ? '' : 'off'}" data-o="${option.id}" data-v="${v.id}">${esc(v.name)}</button>`).join('')}</div>`;
      }
      const desc = cur && cur.description ? `<div class="vdesc">${esc(cur.description)}</div>` : '';
      return `<div class="opt"><div class="opt-name">${esc(option.name)}${cur ? `<b>${esc(cur.name)}</b>` : ''}</div>${body}${desc}</div>`;
    }).join('');
    updatePrice();
    draw();
  }

  $('pOptions').onclick = e => {
    const b = e.target.closest('[data-v]'); if (!b) return;
    const o = +b.dataset.o, v = +b.dataset.v;
    const t = typeOf(S.product);
    const next = { ...S.sel, [o]: v };
    if (Shop.price(t, S.product, next)) S.sel = cleanSel(t, next);
    else {
      const near = Shop.nearest(t, S.product, next, { [o]: v });
      if (!near) return toast('Такой вариант недоступен');
      S.sel = near.sel;
    }
    if (tg && tg.HapticFeedback) tg.HapticFeedback.selectionChanged();
    renderOptions();
  };
  // убрать значения скрытых опций (например, рамку после переключения на Стандарт)
  function cleanSel(t, sel) {
    const out = {};
    for (const { option } of Shop.visible(t, S.product, sel)) if (sel[option.id] != null) out[option.id] = sel[option.id];
    return out;
  }

  function updatePrice() {
    const p = S.product, t = typeOf(p);
    const price = t ? Shop.price(t, p, S.sel) : null;
    $('pPrice').textContent = price ? money(price) : '—';
    const names = t ? Shop.visible(t, p, S.sel).map(({ option, values }) => (values.find(v => v.id === S.sel[option.id]) || {}).name).filter(Boolean) : [];
    $('pNote').textContent = names.join(' · ');
    $('buyBtn').disabled = !price;
  }

  let drawToken = 0;
  async function draw() {
    const p = S.product, t = typeOf(p);
    if (!S.img || !t) return;
    const my = ++drawToken;
    const rp = Shop.renderParams(t, p, S.sel, S.data.frames);
    // масштаб — по самому большому размеру товара, чтобы разница размеров была видна
    const enabled = new Set(p.enabled_values);
    let maxCm = 0, maxFrame = 0;
    t.options.forEach(o => o.values.forEach(v => {
      if (!enabled.has(v.id)) return;
      if (o.kind === 'size') maxCm = Math.max(maxCm, +v.width_cm || 0, +v.height_cm || 0);
      if (o.kind === 'frame') { const f = S.data.frames.find(x => x.id === v.frame_id); if (f) maxFrame = Math.max(maxFrame, (+f.width_cm || 0) + (+f.mat_cm || 0)); }
    }));
    if (my !== drawToken) return;
    await Mockup.render($('mock'), { img: S.img, ...rp, crop: { x: p.crop_x, y: p.crop_y }, maxCm, maxFrameCm: maxFrame, tilt: S.view === 'tilt' });
    if (rp.size) {
      const [w, h] = Mockup.orient(rp.size, S.img);
      $('dimLabel').textContent = `${w}×${h} см`;
    } else $('dimLabel').textContent = '';
  }
  // ---------- липкое превью ----------
  // Сцена прокручивается вверх, пока не останется ~половина, дальше прилипает.
  // Картина при этом плавно уменьшается и остаётся в видимой части — выбор опций видно сразу.
  function setupStage() {
    const st = $('stage');
    st.style.removeProperty('--stage-h');
    const full = st.offsetHeight;
    const min = Math.max(190, Math.round(full * 0.52));
    st.style.setProperty('--stage-h', full + 'px');
    st.style.setProperty('--collapse', (full - min) + 'px');
    st.dataset.full = full; st.dataset.min = min;
    onSheetScroll();
  }
  function onSheetScroll() {
    const st = $('stage');
    const full = +st.dataset.full, min = +st.dataset.min;
    if (!full) return;
    const off = Math.min(Math.max($('product').scrollTop, 0), full - min);
    const s = (full - off) / full;
    st.style.setProperty('--off', off + 'px');
    st.style.setProperty('--s', s.toFixed(4));
    st.classList.toggle('collapsed', off >= full - min - 1);
  }
  $('product').addEventListener('scroll', () => requestAnimationFrame(onSheetScroll), { passive: true });

  $('viewSwitch').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    S.view = b.dataset.view;
    document.querySelectorAll('#viewSwitch button').forEach(x => x.classList.toggle('on', x === b));
    draw();
  };
  window.addEventListener('resize', () => { if (S.product && !$('product').hidden) { setupStage(); draw(); } });
  $('productClose').onclick = () => closeSheet('product');

  // ---------- заказ ----------
  $('buyBtn').onclick = async () => {
    const btn = $('buyBtn');
    btn.disabled = true;
    try {
      const r = await fetch('/api/orders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ product_id: S.product.id, selection: S.sel, init_data: tg ? tg.initData : '' }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || 'Ошибка');
      if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred('success');
      if (tg) tg.openTelegramLink(d.url); else window.open(d.url, '_blank');
      toast('Заказ сформирован — отправьте сообщение менеджеру');
    } catch (e) {
      toast(e.message || 'Не получилось оформить заказ');
    } finally { btn.disabled = false; }
  };

  // затемнение под шапкой — только когда страница прокручена (иначе оно ложится на баннер акции)
  const onPageScroll = () => document.querySelector('.top').classList.toggle('scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onPageScroll, { passive: true });
  onPageScroll();

  load().catch(() => { $('grid').innerHTML = ''; toast('Не удалось загрузить каталог'); });
})();
