(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tg = window.Telegram && Telegram.WebApp && Telegram.WebApp.initData ? Telegram.WebApp : null;
  const TOUCH = matchMedia('(pointer: coarse)').matches;
  let D = null;            // все данные админки
  let section = 'products';

  // ---------------- запросы ----------------
  // Внутри Mini App: каждый запрос подписан Telegram (заголовок с initData), токенов нет вообще.
  // На компьютере: HttpOnly-cookie, её не видит даже наш JS; заголовок X-Requested-With — защита от CSRF.
  function authHeaders(extra = {}) {
    const h = { 'X-Requested-With': 'gallery-admin', ...extra };
    if (tg) h['X-Telegram-Init-Data'] = tg.initData;
    return h;
  }
  async function api(method, path, body) {
    const r = await fetch(path, {
      method, credentials: 'same-origin', headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (r.status === 401) { showLogin(); throw new Error('Нужно войти'); }
    if (r.status === 403 && tg) { showDenied(); throw new Error('Нет доступа'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.detail || 'Ошибка ' + r.status);
    return d;
  }
  async function upload(kind, file) {
    const fd = new FormData(); fd.append('file', file);
    const r = await fetch('/api/admin-upload/' + kind, { method: 'POST', credentials: 'same-origin', headers: authHeaders(), body: fd });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.detail || 'Не удалось загрузить');
    return d;
  }

  // ---------------- диалоги (свои: системные confirm/prompt в Telegram работают не везде) ----------------
  function dialog({ text, input = null, ok = 'Да', cancel = 'Отмена', danger = false }) {
    return new Promise(resolve => {
      const box = $('dlg');
      box.innerHTML = `<div class="dlg-box"><p>${esc(text)}</p>
        ${input !== null ? `<input id="dlgInput" placeholder="${esc(input)}">` : ''}
        <div class="row" style="justify-content:flex-end;margin-top:14px">
          <button class="btn sec" data-r="0">${esc(cancel)}</button>
          <button class="btn ${danger ? 'red' : ''}" data-r="1">${esc(ok)}</button></div></div>`;
      box.hidden = false;
      const inp = $('dlgInput');
      if (inp) setTimeout(() => inp.focus(), 50);
      const done = v => { box.hidden = true; box.innerHTML = ''; resolve(v); };
      box.onclick = e => {
        const b = e.target.closest('[data-r]');
        if (b) done(b.dataset.r === '1' ? (inp ? inp.value.trim() || null : true) : (inp ? null : false));
        else if (e.target === box) done(inp ? null : false);
      };
      if (inp) inp.onkeydown = e => { if (e.key === 'Enter') done(inp.value.trim() || null); };
    });
  }
  const ask = (text, opts = {}) => dialog({ text, ...opts });
  const askText = (text, placeholder) => dialog({ text, input: placeholder, ok: 'Добавить' });

  function toast(m) { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 2500); }
  const fail = e => toast('⚠️ ' + (e.message || e));
  function fields(root) {
    const o = {};
    root.querySelectorAll('[data-f]').forEach(el => {
      const k = el.dataset.f;
      if (el.type === 'checkbox') o[k] = el.checked;
      else if (el.type === 'number') o[k] = el.value === '' ? null : Number(el.value);
      else if (el.dataset.int !== undefined) o[k] = el.value === '' ? null : Number(el.value);
      else o[k] = el.value;
    });
    return o;
  }
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(v) === String(cur ?? '') ? 'selected' : ''}>${esc(label)}</option>`;
  const allValues = () => D.types.flatMap(t => t.options.flatMap(o => o.values.map(v => ({ ...v, option: o, type: t }))));
  const catName = id => { const c = D.categories.find(x => x.id === id); if (!c) return '—'; const p = D.categories.find(x => x.id === c.parent_id); return p ? `${p.name} › ${c.name}` : c.name; };
  function catOptions(cur, allowEmpty = true, excludeId = null) {
    const tops = D.categories.filter(c => !c.parent_id);
    let h = allowEmpty ? opt('', '— без категории —', cur) : '';
    for (const t of tops) {
      if (t.id === excludeId) continue;
      h += opt(t.id, t.name, cur);
      for (const c of D.categories.filter(x => x.parent_id === t.id)) if (c.id !== excludeId) h += opt(c.id, '   › ' + c.name, cur);
    }
    return h;
  }
  function openModal(html) { $('modalBox').innerHTML = html; $('modal').hidden = false; document.body.style.overflow = 'hidden'; }
  function closeModal() { $('modal').hidden = true; $('modalBox').innerHTML = ''; document.body.style.overflow = ''; }
  $('modal').addEventListener('mousedown', async e => { if (e.target === $('modal') && await ask('Закрыть без сохранения?')) closeModal(); });

  // ---------------- Telegram: кнопка «Назад», цвета ----------------
  if (tg) {
    document.body.classList.add('in-tg');
    try { tg.expand(); tg.setHeaderColor('#1d1b18'); tg.setBackgroundColor('#f5f3ef'); } catch (e) { }
    tg.BackButton.show();
    tg.BackButton.onClick(async () => {
      if (!$('dlg').hidden) return;
      if (!$('modal').hidden) { if (await ask('Закрыть без сохранения?')) closeModal(); return; }
      location.href = '/app/';
    });
  }

  // ---------------- вход ----------------
  function showDenied() {
    $('appRoot').hidden = true; $('login').hidden = false;
    $('login').querySelector('.login-card').innerHTML = '<h1>Нет доступа</h1><p>Этого аккаунта нет в списке админов.</p><a class="btn" href="/app/">Вернуться в витрину</a>';
  }
  async function showLogin() {
    if (tg) return showDenied();          // в Mini App вход не нужен: подпись Telegram уже есть
    $('appRoot').hidden = true; $('login').hidden = false;
    const cfg = await (await fetch('/api/admin/config')).json().catch(() => ({}));
    $('devLogin').hidden = !cfg.dev_login;
    if (cfg.bot_username && !$('tgWidget').children.length) {
      const s = document.createElement('script');
      s.src = 'https://telegram.org/js/telegram-widget.js?22';
      s.dataset.telegramLogin = cfg.bot_username;
      s.dataset.size = 'large';
      s.dataset.radius = '10';
      s.dataset.onauth = 'onTelegramAuth(user)';
      s.dataset.requestAccess = 'write';
      $('tgWidget').appendChild(s);
    } else if (!cfg.bot_username) $('loginErr').textContent = 'Бот не настроен: задайте BOT_TOKEN.';
  }
  window.onTelegramAuth = async user => {
    try {
      const r = await fetch('/api/admin/login/widget', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(user) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail);
      start();
    } catch (e) { $('loginErr').textContent = e.message || 'Не удалось войти'; }
  };
  $('devLogin').onclick = async () => { await fetch('/api/admin/login/dev', { method: 'POST', credentials: 'same-origin' }); start(); };
  $('logout').onclick = async () => {
    if (tg) { location.href = '/app/'; return; }
    const everywhere = await ask('Выйти на всех компьютерах сразу? «Нет» — выйти только здесь.', { ok: 'Везде', cancel: 'Только здесь' });
    try { await api('POST', '/api/admin/logout' + (everywhere ? '?everywhere=true' : '')); } catch (e) { }
    location.reload();
  };

  async function start() {
    if (location.hash.includes('t=')) history.replaceState(null, '', location.pathname);  // старые ссылки с токеном
    try { await reload(); } catch (e) { return; }
    $('login').hidden = true; $('appRoot').hidden = false;
    if (tg) $('logout').textContent = '← В витрину';
  }
  async function reload() {
    D = await api('GET', '/api/admin/data');
    $('logo').textContent = D.settings.shop_name || 'Витрина';
    render();
  }

  // ---------------- перетаскивание (вместо полей «Порядок») ----------------
  const grip = n => `<span class="drag" title="Потяните, чтобы переставить">⠿<b>${n}</b></span>`;
  const itemGrip = item => [...item.querySelectorAll('.drag')].find(g => g.closest('[data-id]') === item);
  const ids = c => [...c.children].filter(x => x.dataset.id).map(x => +x.dataset.id);
  function initSortables() {
    document.querySelectorAll('[data-sortable]').forEach(c => {
      if (c._sortable) return;
      c._sortable = true;
      c.addEventListener('pointerdown', e => startDrag(e, c));
    });
  }
  function startDrag(e, container) {
    const h = e.target.closest('.drag');
    if (!h) return;
    const item = h.closest('[data-id]');
    if (!item || item.parentElement !== container) return;
    e.preventDefault(); e.stopPropagation();
    const before = ids(container).join();
    item.classList.add('dragging'); document.body.classList.add('sorting');
    const move = ev => {
      const y = ev.clientY;
      if (y < 70) window.scrollBy(0, -14); else if (y > innerHeight - 70) window.scrollBy(0, 14);
      const items = [...container.children].filter(x => x.dataset.id && x !== item);
      const target = items.find(x => { const r = x.getBoundingClientRect(); return y < r.top + r.height / 2; });
      if (target) { if (target !== item.nextElementSibling) container.insertBefore(item, target); }
      else if (items.length) { const last = items[items.length - 1]; if (last.nextElementSibling !== item) last.after(item); }
    };
    const up = async () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      item.classList.remove('dragging'); document.body.classList.remove('sorting');
      const order = ids(container);
      [...container.children].filter(x => x.dataset.id).forEach((x, i) => { const g = itemGrip(x); if (g) g.querySelector('b').textContent = i + 1; });
      if (order.join() === before) return;
      if (container.dataset.local) { container.dispatchEvent(new CustomEvent('localorder', { detail: order })); return; }
      try {
        await api('POST', '/api/admin-reorder/' + container.dataset.sortable, { ids: order });
        D = await api('GET', '/api/admin/data');   // данные обновили, экран не перерисовываем — несохранённые правки целы
        if (section === 'categories') drawCatPreview();
        toast('Порядок сохранён');
      } catch (err) { fail(err); }
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  }

  // ---------------- навигация ----------------
  // на телефоне меню — одна прокручиваемая строка: вынимаем разделы из «Ещё» в общий ряд (частые — первыми)
  if (matchMedia('(max-width: 760px)').matches) { const m = document.querySelector('.nav-more'); if (m) { m.querySelectorAll('a').forEach(a => $('nav').appendChild(a)); m.remove(); } }
  $('nav').onclick = async e => {
    const a = e.target.closest('a'); if (!a) return;
    if (section === 'categories' && a.dataset.sec !== 'categories' && catDirty()) {
      if (!await ask('В категориях есть несохранённые изменения. Уйти без сохранения?', { ok: 'Уйти', danger: true })) return;
      CP = { cat: {}, moves: {}, order: null };
    }
    section = a.dataset.sec;
    document.querySelectorAll('#nav a').forEach(x => x.classList.toggle('on', x === a));
    render();
  };
  const SECTIONS = {};
  function render() { $('main').innerHTML = SECTIONS[section](); afterRender[section] && afterRender[section](); initSortables(); }
  const afterRender = {};

  // ---------------- общие действия строк: сохранить / удалить / добавить ----------------
  $('main').addEventListener('click', async e => {
    const b = e.target.closest('[data-save],[data-del],[data-add]');
    if (!b) return;
    const rowEl = b.closest('[data-row]');
    try {
      if (b.dataset.save) {
        const [ent, id] = b.dataset.save.split(':');
        await api('PUT', `/api/admin/${ent}/${id}`, fields(rowEl));
        toast('Сохранено'); await reload();
      } else if (b.dataset.del) {
        const [ent, id] = b.dataset.del.split(':');
        if (!await ask(b.dataset.confirm || 'Удалить?', { ok: 'Удалить', danger: true })) return;
        await api('DELETE', `/api/admin/${ent}/${id}`);
        toast('Удалено'); await reload();
      } else if (b.dataset.add) {
        const body = { ...fields(rowEl), ...(b.dataset.extra ? JSON.parse(b.dataset.extra) : {}) };
        if (b.dataset.add !== 'admins' && 'name' in body && !String(body.name).trim()) return toast('Введите название');
        if (b.dataset.add === 'admins' && !body.username && !body.telegram_id) return toast('Укажите юзернейм или id');
        await api('POST', `/api/admin/${b.dataset.add}`, body);
        toast('Добавлено'); await reload();
      }
    } catch (err) { fail(err); }
  });
  // загрузка картинок в строках (текстуры рамок, картинки акций)
  $('main').addEventListener('change', async e => {
    const inp = e.target.closest('input[type=file][data-upload]');
    if (!inp || !inp.files[0]) return;
    try {
      const rowEl = inp.closest('[data-row]');
      const kindSel = rowEl.querySelector('[data-f=kind]');
      const kind = inp.dataset.upload === 'texture' && kindSel && kindSel.value === 'photo' ? 'frame_photo' : inp.dataset.upload;
      const r = await upload(kind, inp.files[0]);
      if (r.slice_px != null && rowEl.querySelector('[data-f=slice_px]')) rowEl.querySelector('[data-f=slice_px]').value = r.slice_px;
      rowEl.querySelector(`[data-f="${inp.dataset.target}"]`).value = r.key;
      const prev = rowEl.querySelector('[data-preview]');
      if (prev) prev.style.backgroundImage = `url('/media/${r.thumb || r.key}')`;
      toast(inp.dataset.upload === 'avatar' ? 'Загружено — нажмите «Сохранить настройки»' : 'Загружено — не забудьте сохранить');
    } catch (err) { fail(err); }
  });

  window.addEventListener('beforeunload', e => { if (typeof catDirty === 'function' && catDirty()) { e.preventDefault(); e.returnValue = ''; } });

  // =====================================================================
  // ТОВАРЫ
  // =====================================================================
  let productFilter = '';
  SECTIONS.products = () => {
    const q = productFilter.toLowerCase();
    const list = D.products.filter(p => !q || p.title.toLowerCase().includes(q));
    return `<div class="head"><h2>Товары <span class="muted">${D.products.length}</span></h2>
      <input id="pSearch" placeholder="Поиск по названию" value="${esc(productFilter)}" style="width:240px">
      <button class="btn" id="pAdd">+ Добавить товар</button></div>
      ${q ? '<p class="muted">Во время поиска перетаскивание отключено.</p>' : hitsBlock()}
      <table class="t"><thead><tr><th></th><th></th><th>Название</th><th>Категория</th><th>Тип</th><th>Цена от</th><th title="Звёздочка — картина всегда в «Бестселлерах»">Бестселлер</th><th>Метки</th><th></th></tr></thead>
      <tbody ${q ? '' : 'data-sortable="products"'}>
      ${list.filter(p => p.is_active).map((p, i) => pRow(p, i, q)).join('') || (list.length ? '' : '<tr><td colspan="9" class="muted">Товаров пока нет</td></tr>')}
      </tbody>
      ${list.some(p => !p.is_active) ? `<tbody><tr class="sep"><td colspan="9" class="muted">Скрытые — на витрине не показываются</td></tr>
      ${list.filter(p => !p.is_active).map(p => pRow(p, -1, q)).join('')}</tbody>` : ''}
      </table>`;
  };
  function pRow(p, i, q) {
    return `<tr class="${p.is_active ? '' : 'off'}" data-id="${p.id}">
        <td>${q || i < 0 ? '' : grip(i + 1)}</td>
        <td>${p.thumb_url ? `<img class="th" src="${p.thumb_url}">` : ''}</td>
        <td><b>${esc(p.title)}</b>${baseOfType(p.type_id) === 'poster' ? ' <span class="muted">(постер)</span>' : ''}${p.is_active ? '' : ' <span class="pill off">скрыта</span>'}${prevFrameSel(p)}</td>
        <td>${esc(catName(p.category_id))}</td><td>${esc(typeName(p.type_id))}</td>
        <td>${p.min_price ? p.min_price + ' ' + esc(D.settings.currency) : '<span class="muted">нет цен</span>'}</td>
        <td>${hitCell(p)}</td>
        <td>${(p.badges || []).filter(b => b !== 'Новинка').map(b => `<span class="pill">${esc(b)}</span>`).join('')}</td>
        <td class="act"><button class="btn sm sec" data-edit="${p.id}">Изменить</button>
          <button class="btn sm sec" data-ppost="${p.id}" title="Пост в канал">📢</button>
          <button class="btn sm ${p.is_active ? 'sec' : ''}" data-pvis="${p.id}">${p.is_active ? 'Скрыть' : 'Показать'}</button>
          <button class="btn danger" data-del="products:${p.id}" data-confirm="Удалить товар «${esc(p.title)}»?">Удалить</button></td></tr>`;
  }
  const typeName = id => (D.types.find(t => t.id === id) || {}).name || '—';
  // ===== Посты в канал: бот публикует фото + текст + кнопки, сразу или по расписанию =====
  let POSTS = null, POST_CH = '';
  const ST_POST = { attach: 'Ждёт кнопок (решение в боте)', draft: 'Черновик в боте', scheduled: 'Запланирован', sent: 'Опубликован', error: 'Ошибка' };
  const fmtLocal = iso => iso ? new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  SECTIONS.posts = () => `<div class="head"><h2>Посты в канал</h2><button class="btn" id="postNew">+ Новый пост</button></div>
    <p class="muted" style="margin-top:-8px">Бот публикует пост от имени канала: фото, текст и кнопки под ним («Открыть в галерее», «Написать менеджеру»).
      Кнопки ведут сразу в витрину, без чата с ботом. Пост о конкретной картине — кнопка <b>📢</b> в «Товарах».</p>
    <div class="pc-ch"><label>Канал для постов <input id="postCh" placeholder="@woopiksegallery или -100…" value="${esc(POST_CH)}"></label>
      <button class="btn sec" id="postChSave">Сохранить</button><button class="btn sec" id="postChCheck">Проверить</button><span id="postChRes" class="muted"></span>
      <label class="chk pc-auto"><input type="checkbox" id="postAuto" ${D.settings.auto_draft !== false ? 'checked' : ''}> Новая картина → сразу черновик поста в бота</label></div>
    <div id="postList">${POSTS ? postsHtml() : '<p class="muted">Загрузка…</p>'}</div>`;
  function postsHtml() {
    if (!POSTS.length) return '<p class="muted">Постов пока нет.</p>';
    return `<div class="pl">${POSTS.map(p => `<div class="pli">
      ${p.preview ? `<img src="${p.preview}">` : '<div class="pli-np">Aa</div>'}
      <div class="pli-t"><b>${esc((p.text || '').replace(/\*\*|__/g, '').split('\n')[0].slice(0, 80) || 'Без текста')}</b>
        <span class="pill ${p.status === 'error' ? 'off' : ''}">${ST_POST[p.status] || p.status}${p.status === 'scheduled' && p.send_at ? ' на ' + fmtLocal(p.send_at) : p.status === 'sent' ? ' ' + fmtLocal(p.sent_at) : ''}</span>
        ${p.pin ? '<span class="pill">📌 закреплён</span>' : ''}${p.status === 'error' ? `<div class="err">${esc(p.error)}</div>` : ''}</div>
      <div class="pli-a"><button class="btn sm sec" data-pedit="${p.id}">${p.status === 'sent' ? 'Править' : 'Изменить'}</button>
        <button class="btn sm danger" data-pdel="${p.id}">Удалить</button></div></div>`).join('')}</div>`;
  }
  async function loadPosts() {
    try { const r = await api('GET', '/api/admin-posts'); POSTS = r.posts; POST_CH = r.channel; } catch (e) { POSTS = []; }
    if (section === 'posts') render();
  }
  afterRender.posts = () => {
    if (!POSTS) { loadPosts(); return; }
    $('postNew').onclick = () => postEditor(null, null);
    $('postChSave').onclick = async () => {
      try { await api('PUT', '/api/admin-settings', { post_channel: $('postCh').value.trim() }); POST_CH = $('postCh').value.trim(); toast('Канал сохранён'); } catch (e) { fail(e); }
    };
    $('postAuto').onchange = async e => {
      try { await api('PUT', '/api/admin-settings', { auto_draft: e.target.checked }); D.settings.auto_draft = e.target.checked; toast(e.target.checked ? 'Черновики о новых картинах включены' : 'Черновики о новых картинах выключены'); } catch (er) { fail(er); }
    };
    $('postChCheck').onclick = async () => {
      $('postChRes').textContent = 'Проверяю…';
      try { const r = await api('POST', '/api/admin-posts/check'); $('postChRes').textContent = r.text; $('postChRes').className = r.ok ? 'ok' : 'err'; } catch (e) { fail(e); }
    };
    $('main').querySelectorAll('[data-pedit]').forEach(b => b.onclick = () => postEditor(POSTS.find(p => p.id === +b.dataset.pedit), null));
    $('main').querySelectorAll('[data-pdel]').forEach(b => b.onclick = async () => {
      const p = POSTS.find(x => x.id === +b.dataset.pdel); if (!p) return;
      let from = 0;
      if (p.status === 'sent') {
        if (!await ask('Удалить пост и из канала тоже? Вернуть его будет нельзя.', { ok: 'Удалить из канала', danger: true })) return;
        from = 1;
      } else if (!await ask('Удалить этот пост? Он не выйдет.', { ok: 'Удалить', danger: true })) return;
      try { await api('DELETE', `/api/admin-posts/${p.id}?from_channel=${from}`); POSTS = POSTS.filter(x => x.id !== p.id); render(); toast('Пост удалён'); } catch (e) { fail(e); }
    });
  };
  // текст поста о картине — по шаблону постов канала; цены считаются из вариантов товара
  function postTemplate(p) {
    const t = D.types.find(t => t.id === p.type_id), poster = baseOfType(p.type_id) === 'poster';
    const lines = [`**${p.title}**${poster ? ' [POSTER]' : ''}`, ''];
    if (p.description) lines.push(p.description.trim(), '');
    else if (poster) lines.push('• Деревянная рама (чёрная или белая), на задней панели — крепления для подвешивания',
      '• Качественная печать с чёткой детализацией на плотной бумаге', '• Оргстекло (акрил)', '');
    if (t) {
      const combos = Shop.combos(t, p), by = {};
      const opt = t.options.find(o => /разм/i.test(o.name)) && poster ? t.options.find(o => /разм/i.test(o.name)) : t.options.find(o => /верс/i.test(o.name)) || t.options.find(o => /разм/i.test(o.name));
      if (opt) {
        combos.forEach(c => { const v = opt.values.find(v => v.id === c.sel[opt.id]); if (v) by[v.name] = Math.min(by[v.name] || 1e9, c.price); });
        const parts = Object.entries(by).map(([n, pr]) => `${n.replace(/\s*см$/i, '')} — ${poster ? '' : 'от '}${pr} грн`);
        if (parts.length) lines.push(`**${poster ? 'Размеры' : 'Цены'}:** ${parts.join(' · ')}`);
      }
    }
    return lines.join('\n').trim();
  }
  async function draftForProduct(pid) {
    const prod = D.products.find(x => x.id === pid); if (!prod) return;
    try {
      const r = await api('POST', '/api/admin-posts', { product_id: pid, draft: true, text: postTemplate(prod),
        buttons: [{ kind: 'product', text: PB_DEF.product }, { kind: 'manager', text: PB_DEF.manager }] });
      POSTS = null;
      toast(r.status === 'draft' && !r.error ? '📢 Черновик поста отправлен в бота — проверьте и опубликуйте' : 'Черновик не ушёл в бота: ' + (r.error || ''));
    } catch (e) { /* не мешаем сохранению товара */ }
  }
  const PB_DEF = { product: '🖼 Открыть в галерее', app: '🛍 Вся галерея', manager: '💬 Написать менеджеру' };
  async function postEditor(post, product) {
    const sent = post && post.status === 'sent';
    const pid = post ? post.product_id : product && product.id;
    const prod = pid && D.products.find(x => x.id === pid);
    const S = {
      text: post ? post.text : prod ? postTemplate(prod) : '',
      photo: post ? post.photo_key : '', preview: post ? post.preview : null, pin: post ? post.pin : false,
      when: post && post.status === 'draft' ? 'draft' : post && post.status === 'scheduled' && post.send_at ? 'later' : 'now',
      at: post && post.send_at ? new Date(new Date(post.send_at).getTime() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16) : '',
      buttons: post ? post.buttons.map(b => ({ ...b, on: true })) : [
        ...(prod ? [{ kind: 'product', text: PB_DEF.product, on: true }] : []),
        { kind: 'app', text: PB_DEF.app, on: !prod }, { kind: 'manager', text: PB_DEF.manager, on: true }],
    };
    if (post) for (const k of Object.keys(PB_DEF)) if ((k !== 'product' || prod) && !S.buttons.some(b => b.kind === k)) S.buttons.push({ kind: k, text: PB_DEF[k], on: false });
    let photos = [];
    if (prod && !sent) { try { photos = await api('GET', '/api/admin-posts/photos/' + prod.id); } catch (e) { } }
    if (!post && photos.length) { S.photo = photos[0].key; S.preview = photos[0].preview; }
    const drawBtns = () => {
      $('peBtns').innerHTML = S.buttons.map((b, i) => `<div class="pe-b">
        <label class="chk"><input type="checkbox" data-bon="${i}" ${b.on ? 'checked' : ''}></label>
        <span class="pe-k">${{ product: 'Эта картина', app: 'Вся витрина', manager: 'Менеджер', link: 'Ссылка' }[b.kind] || ''}</span>
        <input data-btx="${i}" value="${esc(b.text)}" placeholder="Текст кнопки">
        ${b.kind === 'link' ? `<input data-burl="${i}" value="${esc(b.url || '')}" placeholder="https://…">` : ''}
        ${b.kind === 'link' ? `<button class="btn sm sec" data-bx="${i}">✕</button>` : ''}</div>`).join('');
    };
    const drawPv = () => {
      const lim = S.photo ? 1024 : 4096, n = S.text.replace(/\*\*|__/g, '').length;
      const html = esc(S.text).replace(/\*\*(.+?)\*\*/gs, '<b>$1</b>').replace(/__(.+?)__/gs, '<i>$1</i>');
      $('peCnt').textContent = `${n} / ${lim}`; $('peCnt').className = n > lim ? 'err' : 'muted';
      $('pePv').innerHTML = `<div class="tg-post">${S.preview ? `<img src="${S.preview}">` : ''}<div class="tg-tx">${html || '<span class="muted">Текст поста…</span>'}</div></div>
        <div class="tg-kb">${S.buttons.filter(b => b.on && b.text.trim()).map(b => `<div>${esc(b.text)} ↗</div>`).join('')}</div>`;
      $('peGo').textContent = sent ? 'Сохранить изменения в канале' : S.when === 'later' ? 'Запланировать' : S.when === 'draft' ? (post && post.status === 'draft' ? 'Обновить черновик в боте' : 'Отправить черновик в бота') : 'Опубликовать сейчас';
    };
    const draw = () => { drawBtns(); drawPv(); };
    openModal(`<h3>${sent ? 'Правка поста в канале' : post ? 'Пост' : prod ? 'Пост о картине: ' + esc(prod.title) : 'Новый пост'}</h3>
      <div class="pe">
        <div class="pe-f">
          ${post && post.attached ? '<p class="muted">Это пост, который опубликовали вручную (с премиум-эмодзи). Здесь меняются только кнопки под ним — текст и эмодзи бот не трогает.</p>'
            : sent ? '<p class="muted">У вышедшего поста можно поменять текст и кнопки. Фото останется прежним.</p>' : `<label>Фото
            <select id="pePh">${photos.map(o => `<option value="${esc(o.key)}">${esc(o.label)}</option>`).join('')}
              ${S.photo && !photos.some(o => o.key === S.photo) ? `<option value="${esc(S.photo)}">Своё фото</option>` : ''}
              <option value="">Без фото</option><option value="__up">Загрузить своё фото…</option></select>
            <input type="file" id="peFile" accept="image/*" hidden></label>`}
          <label>Текст <span id="peCnt" class="muted"></span>
            <textarea id="peTx" rows="11" ${post && post.attached ? 'disabled' : ''}>${esc(S.text)}</textarea></label>
          <p class="muted hint">**так** — жирный, __так__ — курсив</p>
          <div class="pe-h">Кнопки под постом</div><div id="peBtns"></div>
          <button class="btn sm sec" id="peAdd">+ Своя кнопка-ссылка</button>
          <label class="chk" style="margin-top:12px"><input type="checkbox" id="pePin" ${S.pin ? 'checked' : ''}> Закрепить в канале</label>
          ${sent ? '' : `<div class="pe-when"><label class="chk"><input type="radio" name="peW" value="now" ${S.when === 'now' ? 'checked' : ''}> Сейчас</label>
            <label class="chk"><input type="radio" name="peW" value="later" ${S.when === 'later' ? 'checked' : ''}> Запланировать</label>
            <label class="chk"><input type="radio" name="peW" value="draft" ${S.when === 'draft' ? 'checked' : ''}> Черновик в бота</label>
            <input type="datetime-local" id="peAt" value="${S.at}" ${S.when === 'later' ? '' : 'hidden'}></div>`}
        </div>
        <div class="pe-v"><div class="pe-h">Так увидят в канале</div><div id="pePv"></div></div>
      </div>
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn sec" id="peX">Отмена</button><button class="btn" id="peGo"></button></div>`);
    if (!sent) { const sel = $('pePh'); sel.value = S.photo; }
    draw();
    $('peTx').oninput = e => { S.text = e.target.value; drawPv(); };
    $('peBtns').oninput = e => {
      const t = e.target;
      if (t.dataset.btx) S.buttons[+t.dataset.btx].text = t.value;
      if (t.dataset.burl) S.buttons[+t.dataset.burl].url = t.value;
      if (t.dataset.bon) S.buttons[+t.dataset.bon].on = t.checked;
      drawPv();   // поля кнопок не перерисовываем — курсор остаётся на месте
    };
    $('peBtns').onclick = e => { const x = e.target.closest('[data-bx]'); if (x) { S.buttons.splice(+x.dataset.bx, 1); draw(); } };
    $('peAdd').onclick = () => { S.buttons.push({ kind: 'link', text: '', url: '', on: true }); draw(); };
    $('pePin').onchange = e => S.pin = e.target.checked;
    if (!sent) {
      $('pePh').onchange = e => {
        if (e.target.value === '__up') { e.target.value = S.photo; $('peFile').click(); return; }
        S.photo = e.target.value; const o = photos.find(o => o.key === S.photo); S.preview = S.photo ? (o ? o.preview : S.preview) : null; drawPv();
      };
      $('peFile').onchange = async e => {
        const f = e.target.files[0]; if (!f) return;
        try { const r = await upload('photo', f); S.photo = r.key; S.preview = '/media/' + r.key;
          const sel = $('pePh'); let o = [...sel.options].find(o => o.value === r.key);
          if (!o) { o = new Option('Своё фото', r.key); sel.insertBefore(o, sel.firstChild); } sel.value = r.key; drawPv(); } catch (er) { fail(er); }
      };
      document.querySelectorAll('[name=peW]').forEach(r => r.onchange = () => { S.when = r.value; $('peAt').hidden = S.when !== 'later'; drawPv(); });
      $('peAt').oninput = e => S.at = e.target.value;
    }
    $('peX').onclick = closeModal;
    $('peGo').onclick = async () => {
      const body = { text: S.text, pin: S.pin, buttons: S.buttons.filter(b => b.on).map(({ kind, text, url }) => ({ kind, text, url })) };
      if (!sent) {
        body.photo_key = S.photo; body.product_id = pid || null;
        if (S.when === 'draft') body.draft = true;
        else if (S.when === 'later') {
          if (!S.at) return toast('Выберите дату и время');
          const d = new Date(S.at); if (d < new Date()) return toast('Это время уже прошло');
          body.send_at = d.toISOString();
        } else body.send_at = null;
      }
      $('peGo').disabled = true;
      try {
        const r = post ? await api('PUT', '/api/admin-posts/' + post.id, body) : await api('POST', '/api/admin-posts', body);
        closeModal();
        toast(r.status === 'error' ? 'Не вышло: ' + r.error : sent ? 'Пост в канале обновлён' : r.status === 'sent' ? 'Опубликовано в канале ✓'
          : r.status === 'draft' ? (r.error ? 'Черновик не ушёл: ' + r.error : '📢 Черновик в боте — опубликовать можно прямо из Telegram') : 'Запланировано на ' + fmtLocal(r.send_at));
        POSTS = null; if (section === 'posts') render(); else loadPosts();
      } catch (e) { $('peGo').disabled = false; fail(e); }
    };
  }
  // постер: какую рамку показывать на превью (чёрная / белая) — выбирается прямо в списке
  function prevFrameSel(p) {
    if (baseOfType(p.type_id) !== 'poster') return '';
    const t = D.types.find(t => t.id === p.type_id), o = t && t.options.find(o => o.kind === 'frame');
    const vals = o ? o.values.filter(v => (p.enabled_values || []).includes(v.id)) : [];
    if (vals.length < 2) return '';
    const cur = vals.find(v => (p.pref_values || []).includes(v.id)) || vals[0];
    return `<div class="pfr">Рамка на превью <select data-pframe="${p.id}">${vals.map(v => `<option value="${v.id}" ${v.id === cur.id ? 'selected' : ''}>${esc((n => n.charAt(0).toUpperCase() + n.slice(1))(v.name.replace(/^рамка\s+/i, '')))}</option>`).join('')}</select></div>`;
  }
  // бестселлеры со звёздочкой — в каком порядке стоят на витрине (перетащить или стрелками)
  function pinnedOrder() {
    const pins = D.products.filter(p => p.hit === 'pin' && p.is_active), ord = D.settings.hits_order || [];
    const at = id => { const i = ord.indexOf(id); return i < 0 ? 1e6 : i; };
    return pins.map((p, i) => [p, i]).sort((a, b) => at(a[0].id) - at(b[0].id) || a[1] - b[1]).map(x => x[0]);
  }
  // порядок правится на месте и сохраняется кнопкой «Сохранить порядок»
  let HO = null;   // несохранённый порядок (id), null — как сохранено
  function hitsBlock() {
    const saved = pinnedOrder(), byId = Object.fromEntries(saved.map(p => [p.id, p]));
    const pins = HO ? [...HO.map(id => byId[id]).filter(Boolean), ...saved.filter(p => !HO.includes(p.id))] : saved;
    if (!pins.length) return '<p class="muted">★ — картина всегда в «Бестселлерах». Отметьте звёздочкой, и здесь можно будет задать их порядок.</p>';
    return `<div class="hits-box" id="hitsBox"><div class="hb-h"><b>Бестселлеры на витрине — по порядку</b><span class="muted">первая — слева. Переставьте стрелками и нажмите «Сохранить порядок». Остальные места занимают самые заказываемые</span></div>
      <div class="hb-list">${pins.map((p, i) => `<div class="hb"><b class="hb-n">${i + 1}</b>
        ${p.thumb_url ? `<img src="${p.thumb_url}">` : ''}<span>${esc(p.title)}</span>
        <button class="btn sm sec" data-hmv="${p.id}:-1" ${i ? '' : 'disabled'}>←</button><button class="btn sm sec" data-hmv="${p.id}:1" ${i < pins.length - 1 ? '' : 'disabled'}>→</button></div>`).join('')}</div>
      <div class="hb-save"><button class="btn" id="hbSave" ${HO ? '' : 'disabled'}>Сохранить порядок</button>${HO ? '<button class="btn sec" id="hbUndo">Отменить</button><span class="muted">есть несохранённые изменения</span>' : '<span class="muted">сохранено</span>'}</div></div>`;
  }
  function bindHits() {
    const box = $('hitsBox'); if (!box) return;
    box.querySelectorAll('[data-hmv]').forEach(b => b.onclick = () => {
      const [id, d] = b.dataset.hmv.split(':').map(Number), ids = HO ? [...HO] : pinnedOrder().map(p => p.id), i = ids.indexOf(id), j = i + d;
      if (i < 0 || j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; HO = ids;
      box.outerHTML = hitsBlock(); bindHits();
    });
    const sv = $('hbSave'); if (sv) sv.onclick = async () => {
      sv.disabled = true;
      try { await api('PUT', '/api/admin-settings', { hits_order: HO || pinnedOrder().map(p => p.id) }); HO = null; await reload(); toast('Порядок бестселлеров сохранён — на витрине уже так'); }
      catch (e) { sv.disabled = false; fail(e); }
    };
    const un = $('hbUndo'); if (un) un.onclick = () => { HO = null; box.outerHTML = hitsBlock(); bindHits(); };
  }
  // хиты: место на витрине и сколько раз картину заказывали (видно только здесь, покупателю — нет)
  function hitCell(p) {
    const n = (D.hit_stats || {})[p.id] || 0, place = (D.hits || []).indexOf(p.id);
    return `<button class="star ${p.hit === 'pin' ? 'on' : ''}" data-star="${p.id}" title="${p.hit === 'pin' ? 'Всегда в бестселлерах — нажмите, чтобы убрать' : 'Добавить в бестселлеры'}">★</button>
      ${place >= 0 ? `<span class="muted">№${place + 1}</span>` : ''} <span class="muted">${n} зак.</span>`;
  }
  afterRender.products = () => {
    $('pSearch').oninput = e => { productFilter = e.target.value; const pos = e.target.selectionStart; render(); $('pSearch').focus(); $('pSearch').setSelectionRange(pos, pos); };
    $('pAdd').onclick = () => editProduct(null);
    bindHits();
    $('main').querySelectorAll('[data-ppost]').forEach(b => b.onclick = () => postEditor(null, D.products.find(x => x.id === +b.dataset.ppost)));
    $('main').querySelectorAll('[data-pframe]').forEach(sel => sel.onchange = async () => {
      const p = D.products.find(x => x.id === +sel.dataset.pframe); if (!p) return;
      try { await api('PUT', '/api/admin/products/' + p.id, { pref_values: [+sel.value] }); p.pref_values = [+sel.value]; toast('На превью — ' + sel.selectedOptions[0].text.toLowerCase() + ' рамка'); } catch (e) { fail(e); }
    });
    $('main').querySelectorAll('[data-pvis]').forEach(b => b.onclick = async () => {
      const p = D.products.find(x => x.id === +b.dataset.pvis); if (!p) return;
      try { await api('PUT', '/api/admin/products/' + p.id, { is_active: !p.is_active }); await reload(); toast(p.is_active ? 'Картина скрыта' : 'Картина снова на витрине'); } catch (e) { fail(e); }
    });
    $('main').querySelectorAll('[data-star]').forEach(b => b.onclick = async () => {
      const p = D.products.find(x => x.id === +b.dataset.star); if (!p) return;
      const hit = p.hit === 'pin' ? 'auto' : 'pin';
      b.classList.toggle('on', hit === 'pin');
      try { await api('PUT', '/api/admin/products/' + p.id, { hit }); toast(hit === 'pin' ? 'В бестселлерах' : 'Убрано из бестселлеров'); await reload(); } catch (e) { fail(e); }
    });
    $('main').querySelectorAll('[data-edit]').forEach(b => b.onclick = () => editProduct(D.products.find(p => p.id === +b.dataset.edit)));
  };

  // ---------- редактор товара ----------
  let E = null, pvSel = {}, pvImg = null, pvTilt = false;
  const BADGES = ['Акция', 'Скидка'];   // «Хит» ставится сам по заказам, «Новинка» (NEW) — сама по дате добавления

  async function editProduct(p) {
    E = p ? JSON.parse(JSON.stringify(p)) : {
      id: null, title: '', description: '', tags: '', type_id: (D.types[0] || {}).id || null, category_id: null,
      badges: [], is_active: true, sort: 0, enabled_values: [], prices: {}, photo_keys: [],
      image_key: null, large_key: null, thumb_key: null, image_w: 0, image_h: 0, large_url: null, crop_x: 0.5, crop_y: 0.5,
    };
    if (!E.hit) E.hit = (E.badges || []).includes('Хит') ? 'pin' : 'auto';   // старая ручная метка → закреплён в хитах
    E.badges = (E.badges || []).filter(b => b !== 'Хит' && b !== 'Новинка');
    if (E.crop_x == null) E.crop_x = 0.5;
    if (E.crop_y == null) E.crop_y = 0.5;
    if (!p) { // новый товар: сразу отмечаем все значения типа (потом можно снять)
      const t = D.types.find(x => x.id === E.type_id);
      if (t) E.enabled_values = t.options.flatMap(o => o.values.map(v => v.id));
    }
    pvSel = {}; pvTilt = false;
    pvImg = E.large_url ? await Mockup.loadImage(E.large_url) : null;
    openModal(`
      <div class="head"><h2>${p ? 'Товар: ' + esc(p.title) : 'Новый товар'}</h2>
        <button class="btn sec" id="peCancel">Отмена</button><button class="btn" id="peSave">Сохранить</button></div>
      <div class="pe">
        <div>
          <div class="drop" id="peDrop">${TOUCH ? 'Нажмите, чтобы выбрать картинку' : 'Перетащите сюда картинку (PNG / JPG)<br><span class="muted">или нажмите, чтобы выбрать файл</span>'}
            <input type="file" id="peFile" accept="image/*" hidden></div>
          <div class="stage" style="margin-top:10px"><canvas id="peCanvas"></canvas>
</div>
          <div class="pv-opts" id="pvOpts"></div>
          <div class="focus-wrap" id="focusWrap" hidden>
            <div class="focus-title">Кадр <span class="muted">— нажмите на главное место картины</span></div>
            <div class="focus" id="focusBox"><img id="focusImg" alt=""><div class="crop-box" id="cropBox"></div><div class="dot" id="focusDot"></div></div>
            <div class="focus-warn" id="focusWarn"></div>
          </div>
          <p class="muted">Превью — так покупатель увидит товар. Переключайте варианты, чтобы проверить все рамки и размеры.</p>
        </div>
        <div>
          <div class="panel quick" id="peQuick"></div>
          <details class="adv"><summary>Ещё настройки <span class="muted">— описание, теги, метки, варианты и цены вручную</span></summary>
          <div class="panel">
            <div class="grid2">
              <label class="f">Название<input id="peTitle" value="${esc(E.title)}" placeholder="Sons of Anarchy №1"></label>
              <label class="f">Фильм / сериал (категория)<select id="peCat"><option value="auto">— по названию картины —</option>${catOptions(E.id ? (E.category_id ?? '') : 'none')}</select></label>
              <label class="f">Тип товара<select id="peType">${D.types.map(t => opt(t.id, t.name, E.type_id)).join('')}</select></label>
              <label class="f">Хиты продаж<select id="peHit">${opt('auto', 'по заказам (сам)', E.hit)}${opt('pin', 'всегда в хитах', E.hit)}${opt('hide', 'никогда не показывать', E.hit)}</select></label>
            </div>
            ${E.id ? `<p class="muted" style="margin:6px 0 0">Заказов за ${D.settings.hits_days || 30} дн.: <b>${(D.hit_stats || {})[E.id] || 0}</b> — видно только в админке.</p>` : ''}
            <label class="f" style="margin-top:10px">Описание<textarea id="peDesc" placeholder="Метод нанесения, материалы…">${esc(E.description)}</textarea></label>
            <label class="f" style="margin-top:10px">Теги для поиска <span class="muted">— фильм/сериал, герои, актёры по-русски, по-украински и по-английски, через запятую</span>
              <textarea id="peTags" rows="2" placeholder="Во все тяжкие, Пуститися берега, Breaking Bad, Уолтер Уайт, Heisenberg">${esc(E.tags || '')}</textarea></label>
            <div class="row" style="margin-top:10px">
              ${BADGES.map(b => `<label class="check"><input type="checkbox" class="peBadge" value="${b}" ${E.badges.includes(b) ? 'checked' : ''}>${b}</label>`).join('')}
              <input id="peBadgeCustom" placeholder="своя метка" style="width:130px" value="${esc(E.badges.filter(b => !BADGES.includes(b)).join(', '))}">
              <label class="check" style="margin-left:auto"><input type="checkbox" id="peActive" ${E.is_active ? 'checked' : ''}>Показывать на витрине</label>
            </div>
          </div>
          <div class="panel"><h3>Варианты — отметьте, что доступно для этой картины</h3><div id="peOpts"></div></div>
          <div class="panel"><h3>Цены</h3><p class="muted" style="margin-top:-6px">Пустая клетка — такой вариант не продаётся.</p><div id="pePrices"></div></div>
          <div class="panel"><h3>Реальные фото товара</h3>
            <div class="photos" id="pePhotos"></div>
            <label class="btn sec sm" style="margin-top:10px;display:inline-block">+ Добавить фото<input type="file" id="pePhotoFile" accept="image/*" multiple hidden></label>
          </div>
          </details>
        </div>
      </div>`);
    quickInit();

    $('peCancel').onclick = closeModal;
    $('peSave').onclick = saveProduct;
    $('peType').onchange = e => {
      if ($('peQuick')) return quickType(+e.target.value);
      E.type_id = +e.target.value;
      const t = D.types.find(x => x.id === E.type_id);
      E.enabled_values = t ? t.options.flatMap(o => o.values.map(v => v.id)) : [];
      E.prices = {}; pvSel = {};
      renderEditorParts();
    };
    const drop = $('peDrop');
    drop.onclick = () => $('peFile').click();
    drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) uploadArtwork(e.dataTransfer.files[0]); };
    $('peFile').onchange = e => e.target.files[0] && uploadArtwork(e.target.files[0]);
    $('pePhotoFile').onchange = async e => {
      for (const f of e.target.files) {
        try { const r = await upload('photo', f); E.photo_keys.push({ key: r.key, thumb: r.thumb }); } catch (err) { fail(err); }
      }
      e.target.value = ''; renderPhotos();
    };
    renderEditorParts();
  }

  async function uploadArtwork(file) {
    $('peDrop').innerHTML = 'Загружаю и обрабатываю…';
    try {
      const r = await upload('artwork', file);
      Object.assign(E, r);
      E.large_url = '/media/' + r.large_key;
      pvImg = await Mockup.loadImage(E.large_url);
      quickAutoSize();
      $('peDrop').innerHTML = `✓ ${esc(file.name)} — ${r.image_w}×${r.image_h}px <span class="muted">(нажмите, чтобы заменить)</span>`;
      E.crop_x = 0.5; E.crop_y = 0.5;
      drawPreview();
    } catch (err) { fail(err); $('peDrop').innerHTML = 'Перетащите сюда картинку (PNG / JPG)'; }
  }

  function renderEditorParts() { renderOptsEditor(); renderPrices(); renderPhotos(); renderPvOpts(); drawPreview(); }

  function renderOptsEditor() {
    const t = D.types.find(x => x.id === E.type_id);
    if (!t) { $('peOpts').innerHTML = '<p class="muted">Сначала создайте тип товара в разделе «Типы и опции».</p>'; return; }
    const en = new Set(E.enabled_values);
    $('peOpts').innerHTML = t.options.map(o => {
      const cond = o.visible_if_value_id ? allValues().find(v => v.id === o.visible_if_value_id) : null;
      return `<div style="margin-bottom:12px"><div style="font-weight:700;margin-bottom:6px">${esc(o.name)}
        ${o.affects_price ? '<span class="pill">влияет на цену</span>' : ''}${cond ? `<span class="muted">только при «${esc(cond.name)}»</span>` : ''}</div>
        <div class="vals">${o.values.map(v => `<label class="check"><input type="checkbox" class="peVal" value="${v.id}" ${en.has(v.id) ? 'checked' : ''}>${esc(v.name)}${!o.affects_price && v.price_delta ? ` <span class="muted">+${v.price_delta}</span>` : ''}</label>`).join('')}
        ${o.kind === 'size' ? `<button class="btn sm sec" data-newsize="${o.id}">+ свой размер</button>` : ''}</div></div>`;
    }).join('') || '<p class="muted">У этого типа нет опций.</p>';
    $('peOpts').querySelectorAll('.peVal').forEach(cb => cb.onchange = () => {
      const id = +cb.value;
      E.enabled_values = cb.checked ? [...new Set([...E.enabled_values, id])] : E.enabled_values.filter(x => x !== id);
      renderPrices(); renderPvOpts(); drawPreview();
    });
    $('peOpts').querySelectorAll('[data-newsize]').forEach(b => b.onclick = async () => {
      const name = await askText('Новый размер в см', 'например: 55×65');
      if (!name) return;
      const nums = name.match(/\d+(?:[.,]\d+)?/g);
      if (!nums || nums.length < 2) return toast('Нужно два числа, например 55×65');
      try {
        const v = await api('POST', '/api/admin/values', { option_id: +b.dataset.newsize, name: name.trim(), width_cm: parseFloat(nums[0].replace(',', '.')), height_cm: parseFloat(nums[1].replace(',', '.')), sort: 100 });
        const o = t.options.find(x => x.id === +b.dataset.newsize);
        o.values.push(v);
        const so2 = t.options.find(x => x.kind === 'size');
        if (so2 && so2.id === o.id && (t.base || 'canvas') !== 'poster') E.enabled_values = E.enabled_values.filter(x => !so2.values.some(sv => sv.id === x));
        E.enabled_values.push(v.id); E.prices = stdPrices(t.id, E.enabled_values);
        renderEditorParts(); if ($('peQuick')) quickRender(); toast('Размер добавлен в общий список');
      } catch (err) { fail(err); }
    });
  }

  function priceCombos() {
    const t = D.types.find(x => x.id === E.type_id);
    if (!t) return [];
    const en = new Set(E.enabled_values);
    const groups = t.options.filter(o => o.affects_price).map(o => o.values.filter(v => en.has(v.id))).filter(g => g.length);
    if (!groups.length) return [];
    let combos = [[]];
    for (const g of groups) combos = combos.flatMap(c => g.map(v => [...c, v]));
    return combos.map(c => ({ key: c.map(v => v.id).sort((a, b) => a - b).join('-'), label: c.map(v => v.name) }));
  }

  function renderPrices() {
    const t = D.types.find(x => x.id === E.type_id);
    const combos = priceCombos();
    if (!combos.length) { $('pePrices').innerHTML = '<p class="muted">Отметьте хотя бы один вариант, влияющий на цену (например, размер).</p>'; return; }
    const heads = t.options.filter(o => o.affects_price && o.values.some(v => E.enabled_values.includes(v.id))).map(o => o.name);
    $('pePrices').innerHTML = `<table class="t prices"><tr>${heads.map(h => `<th>${esc(h)}</th>`).join('')}<th>Цена, ${esc(D.settings.currency)}</th></tr>
      ${combos.map(c => `<tr>${c.label.map(l => `<td>${esc(l)}</td>`).join('')}<td><input type="number" min="0" step="10" data-key="${c.key}" value="${E.prices[c.key] ?? ''}"></td></tr>`).join('')}</table>`;
    $('pePrices').querySelectorAll('input').forEach(i => i.oninput = () => {
      if (i.value === '' || +i.value <= 0) delete E.prices[i.dataset.key]; else E.prices[i.dataset.key] = +i.value;
    });
  }

  function renderPhotos() {
    $('pePhotos').innerHTML = E.photo_keys.map((ph, i) => `<div class="ph"><img src="/media/${ph.thumb || ph.key}"><button data-i="${i}">×</button></div>`).join('') || '<span class="muted">Нет фото. Например, картина на стене или в интерьере.</span>';
    $('pePhotos').querySelectorAll('button').forEach(b => b.onclick = () => { E.photo_keys.splice(+b.dataset.i, 1); renderPhotos(); });
  }

  // превью в редакторе: без учёта цен, просто перебираем отмеченные значения
  function pvVisible() {
    const t = D.types.find(x => x.id === E.type_id);
    if (!t) return [];
    const vis = Shop.visible(t, E, pvSel);
    for (const { option, values } of vis) if (!values.some(v => v.id === pvSel[option.id])) pvSel[option.id] = values[0].id;
    return Shop.visible(t, E, pvSel);
  }
  function renderPvOpts() {
    const vis = pvVisible();
    $('pvOpts').innerHTML = vis.map(({ option, values }) => `<div><span class="muted">${esc(option.name)}:</span>
      <div class="seg">${values.map(v => `<button class="${pvSel[option.id] === v.id ? 'on' : ''}" data-o="${option.id}" data-v="${v.id}">${esc(v.name)}</button>`).join('')}</div></div>`).join('');
    $('pvOpts').querySelectorAll('button').forEach(b => b.onclick = () => { pvSel[+b.dataset.o] = +b.dataset.v; renderPvOpts(); drawPreview(); });
  }
  function drawPreview() {
    const cv = $('peCanvas');
    if (!cv) return;
    const t = D.types.find(x => x.id === E.type_id);
    if (!pvImg || !t) { const c = cv.getContext('2d'); cv.width = cv.clientWidth; cv.height = cv.clientHeight; c.clearRect(0, 0, cv.width, cv.height); return; }
    pvVisible();
    const rp = Shop.renderParams(t, E, pvSel, D.frames);
    let maxCm = 0;
    t.options.forEach(o => o.kind === 'size' && o.values.forEach(v => { if (E.enabled_values.includes(v.id)) maxCm = Math.max(maxCm, v.width_cm || 0, v.height_cm || 0); }));
    Mockup.render(cv, { img: pvImg, ...rp, crop: { x: E.crop_x, y: E.crop_y } });
    updateFocus(rp);
  }

  // ---------- кадр: какая часть картинки попадёт на холст ----------
  function updateFocus(rp) {
    const wrap = $('focusWrap');
    if (!wrap) return;
    if (!pvImg) { wrap.hidden = true; return; }
    wrap.hidden = false;
    const fi = $('focusImg');
    if (fi.src !== pvImg.src) fi.src = pvImg.src;
    const [W, H] = Mockup.orient(rp.size, pvImg);
    const cr = Mockup.cropRect(pvImg.width, pvImg.height, W, H, { x: E.crop_x, y: E.crop_y });
    Object.assign($('cropBox').style, {
      left: cr.sx / pvImg.width * 100 + '%', top: cr.sy / pvImg.height * 100 + '%',
      width: cr.sw / pvImg.width * 100 + '%', height: cr.sh / pvImg.height * 100 + '%',
    });
    Object.assign($('focusDot').style, { left: E.crop_x * 100 + '%', top: E.crop_y * 100 + '%' });
    const cut = 1 - (cr.sw * cr.sh) / (pvImg.width * pvImg.height);
    $('focusWarn').innerHTML = cut > 0.02
      ? `⚠️ Пропорции картинки не совпадают с размером ${rp.size ? esc(rp.size.name) : ''} — обрежется ~${Math.round(cut * 100)}% (затемнено). Так же будет и при печати.`
      : '✓ Картинка ложится на этот размер без обрезки.';
    $('focusBox').onclick = e => {
      const r = $('focusBox').getBoundingClientRect();
      E.crop_x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      E.crop_y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
      drawPreview();
    };
  }

  // =====================================================================
  // БЫСТРОЕ ДОБАВЛЕНИЕ: тип, фильм из справочника, номер — остальное стандартное
  // =====================================================================
  const baseOfType = id => ((D.types.find(t => t.id === id) || {}).base || 'canvas');
  const typeByBase = b => D.types.find(t => (t.base || 'canvas') === b);
  const QN = { w: '', n: '' };
  const splitTitle = t => { const m = /^(.*?)\s*№\s*(\d+)\s*$/.exec(t || ''); return m ? [m[1].trim(), m[2]] : [(t || '').trim(), '']; };
  const workList = () => [...new Set(D.categories.filter(c => !c.parent_id).map(c => c.name))].sort((a, b) => a.localeCompare(b));
  function nextNum(work, typeId) {
    const w = work.trim().toLowerCase(); let mx = 0;
    D.products.forEach(p => { const [pw, pn] = splitTitle(p.title); if (pw.toLowerCase() === w && p.type_id === typeId && p.id !== E.id) mx = Math.max(mx, +pn || 0); });
    return mx + 1;
  }
  // стандартная цена каждого варианта — как у большинства товаров этого типа
  function stdPrices(typeId, enabled) {
    const votes = {};
    D.products.filter(p => p.type_id === typeId).forEach(p => Object.entries(p.prices || {}).forEach(([k, v]) => { (votes[k] = votes[k] || {})[v] = ((votes[k] || {})[v] || 0) + 1; }));
    const mode = k => { const c = votes[k]; if (!c) return null; return +Object.entries(c).sort((a, b) => b[1] - a[1])[0][0]; };
    const saved = E.enabled_values; E.enabled_values = enabled; const combos = priceCombos(); E.enabled_values = saved;
    const out = {};
    combos.forEach(c => {
      let v = mode(c.key);
      if (!v) {   // новый размер без истории — цена как у той же версии на ходовом размере
        const ids = c.key.split('-'), same = Object.keys(votes).filter(k => k.split('-').length === ids.length && ids.filter(x => k.split('-').includes(x)).length === ids.length - 1);
        const vals = same.map(mode).filter(Boolean); if (vals.length) v = Math.max(...vals);
      }
      if (v) out[c.key] = v;
    });
    return out;
  }
  const sizeOpt = t => t && t.options.find(o => o.kind === 'size');
  function stdEnabled(t, sizeIds) {
    const so = sizeOpt(t);
    return t.options.flatMap(o => o === so ? sizeIds : o.values.filter(v => !/без рам/i.test(v.name)).map(v => v.id));
  }
  // размеры по умолчанию: картина — по ориентации (55×65 вертикальная / 70×50 горизонтальная), постер — все ходовые
  function stdSizes(t) {
    const so = sizeOpt(t); if (!so) return [];
    const used = {}; D.products.filter(p => p.type_id === t.id).forEach(p => so.values.forEach(v => { if ((p.enabled_values || []).includes(v.id)) used[v.id] = (used[v.id] || 0) + 1; }));
    const pop = so.values.filter(v => used[v.id]);
    if ((t.base || 'canvas') === 'poster') return (pop.length ? pop : so.values).map(v => v.id);
    // ориентация размера — по записи «55×65» (первое число — ширина)
    const vert = v => { const m = (v.name || '').match(/(\d+)\D+(\d+)/); return m ? +m[1] < +m[2] : false; };
    const tall = E.image_h > E.image_w;
    const pool = pop.length ? pop.slice().sort((a, b) => (used[b.id] || 0) - (used[a.id] || 0)) : so.values;
    const pick = pool.find(v => vert(v) === tall) || pool[0];
    return pick ? [pick.id] : [];
  }
  // товар уже стандартный? тогда старые настройки не раскрываем
  function quickFits() {
    const t = D.types.find(x => x.id === E.type_id); if (!t) return false;
    return !E.description || /^Метод нанесения/.test(E.description);
  }
  function quickInit() {
    const [w, n] = splitTitle(E.title); QN.w = w; QN.n = n; QN.orig = w;
    if (!E.id) { const t = typeByBase('canvas') || D.types[0]; if (t) quickType(t.id, true); }
    quickRender();
  }
  function quickType(typeId, silent) {
    const t = D.types.find(x => x.id === typeId); if (!t) return;
    E.type_id = t.id; pvSel = {};
    const sizes = stdSizes(t);
    E.enabled_values = stdEnabled(t, sizes);
    E.prices = stdPrices(t.id, E.enabled_values);
    if ($('peType')) $('peType').value = t.id;
    if (QN.w && (!QN.n || !silent)) QN.n = String(nextNum(QN.w, t.id));
    if (!silent) { quickRender(); renderEditorParts(); }
  }
  function quickAutoSize() {
    const t = D.types.find(x => x.id === E.type_id);
    if (!t || (t.base || 'canvas') === 'poster' || E.id) return drawPreview();
    E.enabled_values = stdEnabled(t, stdSizes(t)); E.prices = stdPrices(t.id, E.enabled_values);
    quickRender(); renderEditorParts();
  }
  function quickSync() {
    const title = QN.w.trim() ? `${QN.w.trim()}${QN.n ? ' №' + QN.n : ''}` : '';
    $('peTitle').value = title;
    const exists = workList().some(x => x.toLowerCase() === QN.w.trim().toLowerCase());
    // новый товар или сменили фильм — категория по названию (найдётся или создастся)
    if (!E.id || !$('peCat').value || QN.w.trim().toLowerCase() !== (QN.orig || '').toLowerCase()) $('peCat').value = 'auto';
    const hint = $('qHint');
    if (hint) hint.innerHTML = !QN.w.trim() ? '' : exists ? `Категория «${esc(QN.w.trim())}» — уже есть` : `<b>Новый фильм</b> — категория «${esc(QN.w.trim())}» создастся сама`;
    // теги поиска — как у других картин этого фильма, если свои не заданы
    if (!$('peTags').value.trim()) { const twin = D.products.find(p => splitTitle(p.title)[0].toLowerCase() === QN.w.trim().toLowerCase() && p.tags); if (twin) $('peTags').value = twin.tags; }
    if (!E.id && !$('peDesc').value) { const twin = D.products.find(p => p.type_id === E.type_id && p.description); if (twin) $('peDesc').value = twin.description; }
  }
  function quickRender() {
    const t = D.types.find(x => x.id === E.type_id), base = baseOfType(E.type_id), so = sizeOpt(t);
    const en = new Set(E.enabled_values);
    // только ходовые размеры этого типа (+ выбранные); редкие — через «+ свой размер»
    const usedS = new Set(D.products.filter(p => p.type_id === E.type_id).flatMap(p => p.enabled_values || []));
    const sizes = so ? so.values.filter(v => usedS.has(v.id) || en.has(v.id)) : [];
    const pr = Object.entries(E.prices).map(([k, v]) => v).filter(Boolean);
    $('peQuick').innerHTML = `
      <div class="q-row"><span class="q-l">Что это</span><div class="seg q-type">
        ${[['canvas', 'Картина'], ['poster', 'Постер']].filter(([b]) => typeByBase(b)).map(([b, n]) => `<button class="${base === b ? 'on' : ''}" data-qtype="${typeByBase(b).id}">${n}</button>`).join('')}</div></div>
      <div class="q-row"><span class="q-l">Фильм / сериал</span>
        <div class="q-name"><div class="q-ac"><input id="qWork" value="${esc(QN.w)}" placeholder="Начните писать: so…" autocomplete="off"><div class="q-list" id="qList" hidden></div></div>
          <label class="q-num"><span>№</span><input id="qNum" inputmode="numeric" value="${esc(QN.n)}"></label></div></div>
      <div class="q-hint" id="qHint"></div>
      <div class="q-row"><span class="q-l">Размер</span><div class="q-sizes">
        ${sizes.map(v => `<button class="chipb ${en.has(v.id) ? 'on' : ''}" data-qsize="${v.id}">${esc(v.name)}</button>`).join('')}
        ${so ? `<button class="chipb ghost" data-newsize="${so.id}">+ свой размер</button>` : ''}</div></div>
      <p class="muted q-note">${base === 'poster' ? 'Постер: рамка чёрная или белая — покупатель выбирает сам.' : 'Картина: Стандарт и Премиум с рамками — как у всех картин.'}
        Цены стандартные${pr.length ? ': ' + [...new Set(pr)].sort((a, b) => a - b).map(v => v + ' ' + esc(D.settings.currency)).join(' / ') : ''}. ${base === 'poster' ? '' : 'Размер подставляется сам по картинке: вертикальная или горизонтальная.'}</p>`;
    $('peQuick').querySelectorAll('[data-qtype]').forEach(b => b.onclick = () => quickType(+b.dataset.qtype));
    $('peQuick').querySelectorAll('[data-qsize]').forEach(b => b.onclick = () => {
      const id = +b.dataset.qsize, t2 = D.types.find(x => x.id === E.type_id), sid = sizeOpt(t2).values.map(v => v.id);
      let cur = E.enabled_values.filter(v => sid.includes(v));
      cur = base === 'poster' ? (cur.includes(id) ? cur.filter(v => v !== id) : [...cur, id]) : [id];
      if (!cur.length) return toast('Нужен хотя бы один размер');
      E.enabled_values = stdEnabled(t2, cur); E.prices = stdPrices(t2.id, E.enabled_values); pvSel = {};
      quickRender(); renderEditorParts();
    });
    const qn = $('peQuick').querySelector('[data-newsize]');
    if (qn) qn.onclick = () => { const btn = $('peOpts').querySelector(`[data-newsize="${qn.dataset.newsize}"]`); btn && btn.click(); };
    const inp = $('qWork'), list = $('qList');
    const show = () => {
      const q = inp.value.trim().toLowerCase();
      const m = q ? workList().filter(w => w.toLowerCase().includes(q)).sort((a, b) => (a.toLowerCase().startsWith(q) ? 0 : 1) - (b.toLowerCase().startsWith(q) ? 0 : 1)).slice(0, 8) : [];
      list.innerHTML = m.map(w => `<button data-qw="${esc(w)}">${esc(w)} <span class="muted">№${nextNum(w, E.type_id)}</span></button>`).join('');
      list.hidden = !m.length || m.some(w => w.toLowerCase() === q);
    };
    inp.oninput = () => { QN.w = inp.value; const ex = workList().find(w => w.toLowerCase() === QN.w.trim().toLowerCase());
      QN.n = QN.w.trim() ? String(nextNum(ex || QN.w, E.type_id)) : ''; $('qNum').value = QN.n; quickSync(); show(); };
    inp.onfocus = show;
    inp.onblur = () => setTimeout(() => { list.hidden = true; }, 150);
    list.onmousedown = e => e.preventDefault();
    list.onclick = e => { const b = e.target.closest('[data-qw]'); if (!b) return;
      QN.w = b.dataset.qw; inp.value = QN.w; QN.n = String(nextNum(QN.w, E.type_id)); $('qNum').value = QN.n; list.hidden = true; quickSync(); $('qNum').focus(); $('qNum').select(); };
    $('qNum').oninput = e => { QN.n = e.target.value.replace(/\D/g, ''); e.target.value = QN.n; quickSync(); };
    quickSync();
  }

  async function saveProduct() {
    const title = $('peTitle').value.trim();
    if (!title) return toast('Введите название');
    const custom = $('peBadgeCustom').value.split(',').map(s => s.trim()).filter(Boolean);
    const keys = new Set(priceCombos().map(c => c.key));
    const prices = Object.fromEntries(Object.entries(E.prices).filter(([k, v]) => keys.has(k) && v > 0));
    if (!E.image_key && !await ask('Картинка не загружена. Сохранить без неё?')) return;
    if (!Object.keys(prices).length && !await ask('Не указана ни одна цена — товар нельзя будет заказать. Сохранить?')) return;
    const body = {
      title, description: $('peDesc').value, tags: $('peTags').value.trim(), type_id: E.type_id, category_id: $('peCat').value === 'auto' ? 'auto' : $('peCat').value ? +$('peCat').value : null,
      is_active: $('peActive').checked, hit: $('peHit').value,
      badges: [...[...document.querySelectorAll('.peBadge:checked')].map(c => c.value), ...custom],
      enabled_values: E.enabled_values, prices, photo_keys: E.photo_keys,
      image_key: E.image_key, large_key: E.large_key, thumb_key: E.thumb_key, image_w: E.image_w, image_h: E.image_h,
      crop_x: E.crop_x, crop_y: E.crop_y,
    };
    try {
      $('peSave').disabled = true;
      const res = E.id ? await api('PUT', '/api/admin/products/' + E.id, body) : await api('POST', '/api/admin/products', body);
      closeModal(); toast('Товар сохранён'); await reload();
      // новая картина — сразу черновик поста в бота: кент проверит и опубликует прямо из Telegram
      if (!E.id && res && res.id && body.is_active && D.settings.auto_draft !== false) draftForProduct(res.id);
    } catch (err) { fail(err); $('peSave').disabled = false; }
  }

  // =====================================================================
  // КАТЕГОРИИ
  // =====================================================================
  // Категория — это фильм или сериал. Справа — живое превью раскладки плиток, как на главной.
  const TILES = [['sq', 'Квадрат'], ['wide', 'Широкая'], ['tall', 'Высокая'], ['big', 'Большая']];
  const TILE_PX = { sq: [166, 156], wide: [344, 156], tall: [166, 324], big: [344, 324] };
  // ЧЕРНОВИК категорий: правки копятся тут и видны в превью; в бот уходят только по «Сохранить изменения»
  let CP = { cat: {}, moves: {}, order: null };
  const catDirty = () => !!(Object.keys(CP.cat).length || Object.keys(CP.moves).length || CP.order);
  const pcat = p => (p.id in CP.moves ? CP.moves[p.id] : p.category_id);
  const catsV = () => {
    const list = D.categories.map(c => ({ ...c, ...(CP.cat[c.id] || {}) }));
    if (CP.order) list.sort((a, b) => { const i = CP.order.indexOf(a.id), j = CP.order.indexOf(b.id); return (i < 0 ? 1e9 : i) - (j < 0 ? 1e9 : j); });
    return list;
  };
  const catV = id => catsV().find(x => x.id === +id);
  function updateCatBar() {
    const bar = $('catBar'); if (!bar) return;
    const n = Object.keys(CP.cat).length + Object.keys(CP.moves).length + (CP.order ? 1 : 0);
    bar.classList.toggle('on', catDirty());
    bar.querySelector('span').textContent = n ? `Несохранённых изменений: ${n}. В боте пока всё по-старому.` : '';
  }
  const catCount = c => D.products.filter(p => pcat(p) === c.id).length;
  const catCoverSrc = c => {
    if (c.cover_key) return '/media/' + c.cover_key;
    const p = D.products.find(p => p.id === c.cover_product_id) || D.products.find(p => pcat(p) === c.id && p.large_url);
    return p ? p.large_url : '';
  };
  const coverStyle = c => { const x = (c.cover_x ?? .5) * 100, y = (c.cover_y ?? .5) * 100;
    return `object-position:${x}% ${y}%;transform:scale(${c.cover_zoom || 1});transform-origin:${x}% ${y}%`; };
  const ptile = (c, extra = '') => { const src = catCoverSrc(c);
    return `<div class="ptile ${c.tile || 'sq'} ${c.name.length > 13 ? 'long' : ''}" ${extra}>${src ? `<img src="${esc(src)}" style="${coverStyle(c)}" draggable="false">` : ''}
      <div class="pshade"></div><div class="pgl"></div><div class="pcnt">${catCount(c)}</div><div class="plb"><b>${esc(c.name)}</b></div></div>`; };
  const tileSeg = (cur, attr) => `<div class="seg">${TILES.map(([k, n]) => `<button class="${k === cur ? 'on' : ''}" ${attr}="${k}" title="${n}"><i class="sh ${k}"></i>${n}</button>`).join('')}</div>`;
  function catPreview() {
    // пустые категории покажем призраком — видно, куда встанут, но на главной их нет, пока не добавлены картины
    const all = catsV().filter(c => !c.parent_id && c.is_active);
    const list = all.filter(c => c.on_home);
    const empty = list.filter(c => !catCount(c)).length;
    const rest = all.filter(c => catCount(c)).length - list.filter(c => catCount(c)).length;
    return `<div class="phone"><div class="ph-h">Категории</div><div class="pbento">${list.map(c => catCount(c) ? ptile(c)
      : `<div class="ptile ${c.tile || 'sq'} ghost"><div class="plb"><b>${esc(c.name)}</b><span>пусто — на главной не видно</span></div></div>`).join('')}
      ${rest > 0 ? `<div class="ptile sq pother"><div class="pdots"><i></i><i></i><i></i></div><div class="pcnt">${all.filter(c => catCount(c)).length}</div><div class="plb"><b>Другое</b></div></div>` : ''}</div></div>
      <p class="muted" style="margin-top:8px">${empty ? 'Пунктирные плитки — категории без картин: на главной они появятся, когда добавите картины (кнопка «Картины» в строке). ' : ''}Скрытые категории здесь не показаны.</p>`;
  }
  const drawCatPreview = () => { const el = $('catPrev'); if (el) el.innerHTML = catPreview(); };
  SECTIONS.categories = () => {
    const tops = catsV().filter(c => !c.parent_id);
    const rowH = (c, i) => `<div class="cat2 ${c.is_active ? '' : 'off'}" data-row>
      ${grip(i + 1)}
      <button class="cthumb" data-cover="${c.id}" title="Обложка плитки">${ptile(c)}</button>
      <div class="cmain"><input data-f="name" data-cname="${c.id}" value="${esc(c.name)}">
        <div class="row" style="gap:8px;margin-top:6px">${tileSeg(c.tile || 'sq', 'data-ctile')}</div>
        <button class="citems" data-items="${c.id}" title="Какие картины в категории">
          ${D.products.filter(p => pcat(p) === c.id).slice(0, 6).map(p => `<i style="background-image:url('${esc(p.thumb_url || '')}')"></i>`).join('')}
          <span>${catCount(c) ? `Картины: ${catCount(c)} — изменить` : 'Пусто — добавить картины'}</span></button></div>
      <div class="cact"><button class="btn sm sec" data-cover="${c.id}">Обложка</button>
        <label class="check"><input type="checkbox" data-cvis="${c.id}" ${c.is_active ? 'checked' : ''}>видна</label>
        <label class="check"><input type="checkbox" data-chome="${c.id}" ${c.on_home ? 'checked' : ''}>на главной</label>
        <button class="btn danger" data-del="categories:${c.id}" data-confirm="Удалить «${esc(c.name)}»? Картины останутся без категории.">Удалить</button></div></div>`;
    return `<div class="head"><h2>Категории</h2></div>
      <p class="muted" style="margin-top:-8px">Категория — это фильм или сериал. Новая картина сама попадает в категорию по названию
        («Breaking Bad №5» → «Breaking Bad»), если не выбрать другую. Размер плитки и обложка меняются здесь, превью показывает, как это будет на главной.
        Галочка «на главной» — плитка видна на главной; остальные категории открываются через плитку «Другое» (в ней — все категории).</p>
      <div class="cat-wrap"><div>
        <div class="panel" data-row><div class="row">
          <input data-f="name" placeholder="Новая категория, например: Pulp Fiction" style="flex:1;min-width:200px">
          <button class="btn" data-add="categories">Добавить</button></div></div>
        <div class="cat-list" data-sortable="categories" data-local="1">
        ${tops.map((t, i) => `<div class="cat-item" data-id="${t.id}">${rowH(t, i)}</div>`).join('')}</div>
        <p class="muted">Тяните за ⠿, чтобы поменять порядок. Настраивайте как угодно — в бота всё уйдёт по кнопке «Сохранить изменения».</p></div>
        <aside class="cat-prev"><h3>Так на главной</h3><div id="catPrev">${catPreview()}</div></aside></div>
      <div class="savebar" id="catBar"><span></span><button class="btn sec" id="catUndo">Отменить</button><button class="btn" id="catCommit">Сохранить изменения</button></div>`;
  };
  function catSave(id, patch) {
    const base = D.categories.find(x => x.id === +id); if (!base) return;
    const p = { ...(CP.cat[id] || {}), ...patch };
    // правка вернула как было — убираем её из черновика
    Object.keys(p).forEach(k => { if (JSON.stringify(p[k]) === JSON.stringify(base[k])) delete p[k]; });
    if (Object.keys(p).length) CP.cat[id] = p; else delete CP.cat[id];
    drawCatPreview(); updateCatBar();
  }
  async function catCommit() {
    const btn = $('catCommit'); btn.disabled = true; btn.textContent = 'Сохраняю…';
    try {
      const alive = id => D.categories.some(c => c.id === +id);   // категорию могли удалить, пока правили
      for (const [id, patch] of Object.entries(CP.cat)) if (alive(id)) await api('PUT', '/api/admin/categories/' + id, patch);
      if (CP.order) await api('POST', '/api/admin-reorder/categories', { ids: CP.order.filter(id => D.categories.some(c => c.id === id)) });
      for (const [pid, cid] of Object.entries(CP.moves)) if (cid === null || alive(cid)) await api('PUT', '/api/admin/products/' + pid, { category_id: cid });
      CP = { cat: {}, moves: {}, order: null };
      D = await api('GET', '/api/admin/data'); render(); toast('Сохранено — уже в боте');
    } catch (e) { btn.disabled = false; btn.textContent = 'Сохранить изменения'; toast(e.message); }
  }
  afterRender.categories = () => {
    const m = $('main');
    m.onclick = e => {
      const t = e.target.closest('[data-ctile]'), cv = e.target.closest('[data-cover]');
      if (t) { t.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === t));
        catSave(t.closest('.cat-item').dataset.id, { tile: t.dataset.ctile }); }
      else if (cv) openCover(+cv.dataset.cover);
      else if (e.target.closest('[data-items]')) openCatItems(+e.target.closest('[data-items]').dataset.items);
    };
    m.onchange = e => {
      const n = e.target.closest('[data-cname]'), v = e.target.closest('[data-cvis]');
      if (n && n.value.trim()) catSave(n.dataset.cname, { name: n.value.trim() });
      if (v) { v.closest('.cat2').classList.toggle('off', !v.checked); catSave(v.dataset.cvis, { is_active: v.checked }); }
      const hm = e.target.closest('[data-chome]');
      if (hm) catSave(hm.dataset.chome, { on_home: hm.checked });
    };
    const list = m.querySelector('.cat-list');
    list.addEventListener('localorder', e => { const o = e.detail; const cur = D.categories.slice().sort((a, b) => a.sort - b.sort || a.id - b.id).map(c => c.id);
      CP.order = o.join() === cur.filter(id => o.includes(id)).join() ? null : o; drawCatPreview(); updateCatBar(); });
    $('catCommit').onclick = catCommit;
    $('catUndo').onclick = async () => { if (await ask('Отменить все несохранённые изменения в категориях?')) { CP = { cat: {}, moves: {}, order: null }; render(); } };
    updateCatBar();
  };
  // что лежит в категории: картины добавляются и убираются нажатием (картина — только в одной категории)
  function openCatItems(id) {
    const c = catV(id); if (!c) return;
    let q = '';
    const name = cid => (catV(cid) || {}).name;
    const card = (p, inCat) => `<button class="ci ${inCat ? 'in' : ''}" data-ci="${p.id}">
        <i style="background-image:url('${esc(p.thumb_url || '')}')"></i><b>${esc(p.title)}</b>
        <small>${inCat ? 'убрать ✕' : pcat(p) ? 'сейчас: ' + esc(name(pcat(p)) || '—') : 'без категории'}</small><em>${inCat ? '✓' : '+'}</em></button>`;
    const draw = () => {
      const inn = D.products.filter(p => pcat(p) === c.id);
      const out = D.products.filter(p => pcat(p) !== c.id && (!q || p.title.toLowerCase().includes(q)));
      $('ciBody').innerHTML = `<h4>В категории · ${inn.length}</h4>
        <div class="cigrid">${inn.map(p => card(p, true)).join('') || '<p class="muted">Пока пусто — нажмите на картину ниже, чтобы добавить</p>'}</div>
        <h4 style="margin-top:18px">Остальные картины</h4>
        <div class="cigrid">${out.map(p => card(p, false)).join('') || '<p class="muted">Ничего не найдено</p>'}</div>`;
    };
    openModal(`<h3 style="margin-top:0">Картины в «${esc(c.name)}»</h3>
      <p class="muted" style="margin-top:-6px">Нажмите на картину, чтобы добавить её сюда или убрать. Картина бывает только в одной категории — из прежней она уйдёт сама. В бота уйдёт после «Сохранить изменения».</p>
      <input id="ciQ" placeholder="Поиск по названию" style="width:100%;margin:6px 0 4px">
      <div id="ciBody"></div>
      <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn" id="ciDone">Готово</button></div>`);
    draw();
    $('ciQ').oninput = e => { q = e.target.value.trim().toLowerCase(); draw(); };
    $('ciDone').onclick = () => { closeModal(); render(); };
    $('modalBox').onclick = async e => {
      const b = e.target.closest('[data-ci]'); if (!b) return;
      const p = D.products.find(x => x.id === +b.dataset.ci); if (!p) return;
      const to = pcat(p) === c.id ? null : c.id;
      if (to === p.category_id) delete CP.moves[p.id]; else CP.moves[p.id] = to;
      draw();
    };
  }
  function openCover(id) {
    const c = catV(id); if (!c) return;
    const st = { cover_product_id: c.cover_product_id, cover_key: c.cover_key, cover_x: c.cover_x ?? .5, cover_y: c.cover_y ?? .5, cover_zoom: c.cover_zoom || 1, tile: c.tile || 'sq' };
    if (!st.cover_key && !st.cover_product_id) { const p = D.products.find(p => pcat(p) === c.id && p.large_url); if (p) st.cover_product_id = p.id; }
    const view = () => ({ ...c, ...st });
    const own = D.products.filter(p => pcat(p) === c.id && p.thumb_url), other = D.products.filter(p => pcat(p) !== c.id && p.thumb_url);
    const thumbs = list => list.map(p => `<button class="cpick ${!st.cover_key && st.cover_product_id === p.id ? 'on' : ''}" data-pick="${p.id}" title="${esc(p.title)}"
      style="background-image:url('${esc(p.thumb_url)}')"></button>`).join('');
    openModal(`<h3 style="margin-top:0">Обложка «${esc(c.name)}»</h3>
      <div class="cover-ed"><div>
        <div class="muted" style="margin-bottom:6px">Перетаскивайте картину внутри плитки, чтобы выбрать кадр</div>
        <div class="cstage" id="cStage">${ptile(view(), 'id="cTile"')}</div>
        <label class="f" style="margin-top:12px">Приближение<input type="range" id="cZoom" min="1" max="3" step="0.05" value="${st.cover_zoom}"></label>
        <div class="f" style="margin-top:10px">Размер плитки${tileSeg(st.tile, 'data-mtile')}</div></div>
      <div><div class="muted" style="margin-bottom:6px">Картина для обложки</div>
        ${own.length ? `<div class="cpicks">${thumbs(own)}</div>` : '<p class="muted">В этой категории пока нет картин</p>'}
        ${other.length ? `<details style="margin-top:10px"><summary class="muted">Другие картины</summary><div class="cpicks" style="margin-top:8px">${thumbs(other)}</div></details>` : ''}
        <label class="btn sm sec" style="margin-top:12px;display:inline-block">Загрузить своё фото<input type="file" accept="image/*" id="cUp" hidden></label>
      </div></div>
      <div class="row" style="justify-content:flex-end;margin-top:16px">
        <button class="btn sec" id="cReset">Как было</button><button class="btn sec" id="cClose">Отмена</button><button class="btn" id="cSave">Готово</button></div>`);
    const redraw = () => {
      $('cStage').innerHTML = ptile(view(), 'id="cTile"'); bindDrag();
      document.querySelectorAll('[data-pick]').forEach(b => b.classList.toggle('on', !st.cover_key && st.cover_product_id === +b.dataset.pick));
    };
    function bindDrag() {
      const tile = $('cTile'); if (!tile) return;
      tile.onpointerdown = e => {
        e.preventDefault(); tile.setPointerCapture(e.pointerId);
        const r = tile.getBoundingClientRect(); let lx = e.clientX, ly = e.clientY;
        tile.onpointermove = ev => {
          const k = 1.4 / st.cover_zoom;
          st.cover_x = Math.min(1, Math.max(0, st.cover_x - (ev.clientX - lx) / r.width * k));
          st.cover_y = Math.min(1, Math.max(0, st.cover_y - (ev.clientY - ly) / r.height * k));
          lx = ev.clientX; ly = ev.clientY;
          const img = tile.querySelector('img'); if (img) img.style.cssText = coverStyle(view());
        };
        tile.onpointerup = () => { tile.onpointermove = null; };
      };
    }
    bindDrag();
    $('cZoom').oninput = e => { st.cover_zoom = +e.target.value; const img = $('cTile').querySelector('img'); if (img) img.style.cssText = coverStyle(view()); };
    $('modalBox').onclick = e => {
      const pk = e.target.closest('[data-pick]'), mt = e.target.closest('[data-mtile]');
      if (pk) { Object.assign(st, { cover_product_id: +pk.dataset.pick, cover_key: null, cover_x: .5, cover_y: .5, cover_zoom: 1 }); $('cZoom').value = 1; redraw(); }
      if (mt) { st.tile = mt.dataset.mtile; mt.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === mt)); redraw(); }
    };
    $('cUp').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      try { const r = await upload('cover', f); Object.assign(st, { cover_key: r.key, cover_x: .5, cover_y: .5, cover_zoom: 1 }); $('cZoom').value = 1; redraw(); }
      catch (err) { toast(err.message); }
    };
    $('cReset').onclick = () => { Object.assign(st, { cover_x: .5, cover_y: .5, cover_zoom: 1 }); $('cZoom').value = 1; redraw(); };
    $('cClose').onclick = closeModal;
    $('cSave').onclick = async () => {
      catSave(c.id, { ...st }); closeModal(); render();
    };
  }

  // =====================================================================
  // ТИПЫ И ОПЦИИ
  // =====================================================================
  const KIND = { size: 'Размер (см)', choice: 'Выбор (версия и т.п.)', frame: 'Рамка' };
  SECTIONS.types = () => `<div class="head"><h2>Типы товаров и опции</h2></div>
    <p class="muted" style="margin-top:-8px">Тип (Холст, Постер…) → опции (Размер, Версия, Рамка…) → значения. В товаре значения отмечаются галочками,
      а цены задаются на комбинации опций «влияет на цену». Остальные опции могут давать доплату.</p>
    <div data-sortable="types">${D.types.map(typeCard).join('')}</div>
    <div class="panel" data-row><h3>Новый тип товара</h3><div class="row">
      <input data-f="name" placeholder="Например: Модульная картина" style="max-width:260px">
      <select data-f="base" style="max-width:220px">${opt('canvas', 'Основа: холст', 'canvas')}${opt('poster', 'Основа: постер (бумага)', '')}</select>
      <button class="btn" data-add="types">Добавить тип</button></div></div>`;

  function typeCard(t, ti) {
    const typeVals = t.options.flatMap(o => o.values.map(v => ({ ...v, oname: o.name })));
    return `<div class="panel" data-id="${t.id}">
      <div class="type-head">${grip(ti + 1)}<b>${esc(t.name)}</b></div>
      <div class="grid3" data-row>
        <label class="f">Название типа<input data-f="name" value="${esc(t.name)}"></label>
        <label class="f">Как рисовать основу<select data-f="base">${opt('canvas', 'Холст (подрамник, фактура)', t.base)}${opt('poster', 'Постер (бумага)', t.base)}</select></label>
        <label class="f" style="grid-column:span 2">Описание (видно в карточке)<input data-f="description" value="${esc(t.description)}"></label>
        <div class="row"><button class="btn sm" data-save="types:${t.id}">Сохранить тип</button>
          <button class="btn danger" data-del="types:${t.id}" data-confirm="Удалить тип «${esc(t.name)}» со всеми опциями?">Удалить тип</button></div>
      </div>
      <div data-sortable="options">${t.options.map((o, oi) => optionCard(o, typeVals.filter(v => v.option_id !== o.id), oi)).join('')}</div>
      <div class="opt-card" data-row><div class="row">
        <input data-f="name" placeholder="Новая опция, например «Цвет рамки»" style="max-width:280px">
        <select data-f="kind" style="max-width:220px">${Object.entries(KIND).map(([k, l]) => opt(k, l, 'choice')).join('')}</select>
        <label class="check"><input type="checkbox" data-f="affects_price">влияет на цену</label>
        <button class="btn sm" data-add="options" data-extra='{"type_id":${t.id}}'>+ Добавить опцию</button></div></div>
    </div>`;
  }

  function optionCard(o, otherVals, oi) {
    const head = o.kind === 'size' ? '<th>Ширина, см</th><th>Высота, см</th>' : o.kind === 'frame' ? '<th>Рамка</th>' : '<th>Описание для покупателя</th>';
    const cells = v => o.kind === 'size'
      ? `<td data-label="Ширина, см"><input type="number" step="0.1" data-f="width_cm" value="${v.width_cm ?? ''}"></td><td data-label="Высота, см"><input type="number" step="0.1" data-f="height_cm" value="${v.height_cm ?? ''}"></td>`
      : o.kind === 'frame'
        ? `<td><select data-f="frame_id" data-int>${opt('', '— выберите —', v.frame_id)}${D.frames.map(f => opt(f.id, f.name, v.frame_id)).join('')}</select></td>`
        : `<td><input data-f="description" value="${esc(v.description)}"></td>`;
    const delta = !o.affects_price;
    return `<div class="opt-card" data-id="${o.id}">
      <div class="row" data-row>
        ${grip(oi + 1)}
        <input data-f="name" value="${esc(o.name)}" style="max-width:200px">
        <select data-f="kind" style="max-width:200px">${Object.entries(KIND).map(([k, l]) => opt(k, l, o.kind)).join('')}</select>
        <label class="check"><input type="checkbox" data-f="affects_price" ${o.affects_price ? 'checked' : ''}>влияет на цену</label>
        <select data-f="visible_if_value_id" data-int style="max-width:240px" title="Показывать опцию только при выбранном значении">
          ${opt('', 'показывать всегда', o.visible_if_value_id)}${otherVals.map(v => opt(v.id, `только при: ${v.oname} = ${v.name}`, o.visible_if_value_id)).join('')}</select>
        <button class="btn sm sec" data-save="options:${o.id}">Сохранить</button>
        <button class="btn danger" data-del="options:${o.id}" data-confirm="Удалить опцию «${esc(o.name)}» со всеми значениями?">Удалить</button>
      </div>
      <table class="t" style="margin-top:8px"><thead><tr><th style="width:56px"></th><th>Значение</th>${head}${delta ? '<th>Доплата</th>' : ''}<th></th></tr></thead>
        <tbody data-sortable="values">
        ${o.values.map((v, vi) => `<tr data-row data-id="${v.id}"><td>${grip(vi + 1)}</td><td><input data-f="name" value="${esc(v.name)}"></td>${cells(v)}
          ${delta ? `<td data-label="Доплата"><input type="number" data-f="price_delta" value="${v.price_delta || 0}" style="width:90px"></td>` : ''}
          <td class="act"><button class="btn sm sec" data-save="values:${v.id}">Сохранить</button>
            <button class="btn danger" data-del="values:${v.id}" data-confirm="Удалить «${esc(v.name)}»? Оно пропадёт у всех товаров.">×</button></td></tr>`).join('')}
        </tbody><tbody>
        <tr data-row><td></td><td><input data-f="name" placeholder="${o.kind === 'size' ? '50×70' : 'новое значение'}"></td>${cells({})}
          ${delta ? '<td><input type="number" data-f="price_delta" value="0" style="width:90px"></td>' : ''}
          <td class="act"><button class="btn sm" data-add="values" data-extra='{"option_id":${o.id}}'>Добавить</button></td></tr>
      </tbody></table></div>`;
  }

  // =====================================================================
  // РАМКИ
  // =====================================================================
  // рамки картин (Премиум): порядок в этом списке = номер на витрине («Рамка 1, 2, 3…»), код — для заказа у поставщика
  function canvasFrames() {
    const t = D.types.find(t => (t.base || 'canvas') !== 'poster' && t.options.some(o => o.kind === 'frame'));
    const o = t && t.options.find(o => o.kind === 'frame');
    const vals = o ? [...o.values].filter(v => v.frame_id).sort((a, b) => (a.sort || 0) - (b.sort || 0) || a.id - b.id) : [];
    return vals.map(v => D.frames.find(f => f.id === v.frame_id)).filter(Boolean);
  }
  SECTIONS.frames = () => {
    const cf = canvasFrames(), on = cf.filter(f => f.is_active !== false), off = cf.filter(f => f.is_active === false);
    const ids = new Set(cf.map(f => f.id));
    const card = (f, i) => `<div class="cfr ${f.is_active === false ? 'off' : ''}" data-id="${f.id}">
        ${f.is_active === false ? '<span class="drag dis">⠿</span>' : grip(i + 1)}
        <div class="frame-prev"><canvas data-fprev="${f.id}"></canvas></div>
        <div class="cfr-n"><b>${f.is_active === false ? 'Рамка' : 'Рамка ' + (i + 1)}</b>${f.is_active === false ? '<span class="pill off">скрыта</span>' : ''}</div>
        <label class="cfr-code">Код поставщика<input data-code="${f.id}" value="${esc(f.code || '')}" placeholder="101-434"></label>
        <div class="cfr-act">${f.is_active === false ? '' : `<button class="btn sm sec" data-mv="${f.id}:-1" ${i ? '' : 'disabled'}>↑</button><button class="btn sm sec" data-mv="${f.id}:1" ${i < on.length - 1 ? '' : 'disabled'}>↓</button>`}
          <button class="btn sm ${f.is_active === false ? '' : 'sec'}" data-hide="${f.id}">${f.is_active === false ? 'Показать' : 'Скрыть'}</button></div></div>`;
    return `<div class="head"><h2>Рамки для картин <span class="muted">${on.length}</span></h2></div>
    <p class="muted" style="margin-top:-8px">Как стоят здесь — так и нумеруются на витрине: «Рамка 1», «Рамка 2»… Переставляйте за ⠿ или стрелками.<br>
      В заказ приходит номер и <b>код поставщика</b> — по нему рамку и заказывать. Скрытая рамка на витрине не показывается и уходит вниз.</p>
    <div class="cfr-list" data-sortable="cframes" data-local="1">${on.map(card).join('')}</div>
    ${off.length ? `<div class="cfr-list">${off.map(card).join('')}</div>` : ''}
    <details class="adv" style="margin-top:22px"><summary>Другие шаблоны рамок (постеры)</summary>
    <p class="muted"><b>№</b> — номер рамки. <b>Фото рамки</b> — PNG настоящей рамки, снятой ровно спереди, с прозрачным окном внутри.
      Текстура-полоса — горизонтальная полоса рамки. Ширина в см задаёт толщину рамки.</p>
    <table class="t"><thead><tr><th></th><th>Вид</th><th>№</th><th>Название</th><th>Тип</th><th>Цвет / текстура</th><th>Ширина, см</th><th>Паспарту, см</th><th>Стекло</th><th></th></tr></thead>
    <tbody data-sortable="frames">${D.frames.filter(f => !ids.has(f.id)).map((f, i) => frameRow(f, i)).join('')}</tbody>
    <tbody>${frameRow({ id: null, name: '', kind: 'color', color: '#1a1a1a', width_cm: 2, mat_cm: 0, glass: false })}</tbody>
    </table></details>`;
  };
  async function cfSaveOrder(order) {
    try { await api('POST', '/api/admin-frames/order', { ids: order }); await reload(); toast('Порядок сохранён — номера на витрине обновлены'); } catch (e) { fail(e); }
  }
  function frameRow(f, i) {
    const isNew = !f.id;
    return `<tr data-row ${isNew ? '' : `data-id="${f.id}"`}>
      <td>${isNew ? '' : grip(i + 1)}</td>
      <td><div class="frame-prev"><canvas data-fprev="${f.id || 'new'}"></canvas></div></td>
      <td><input type="number" min="1" data-f="number" data-int value="${f.number ?? ''}" title="Номер рамки — так она называется в заказе: «Рамка 3»" style="width:58px"></td>
      <td><input data-f="name" value="${esc(f.name)}" placeholder="${isNew ? 'Новая рамка' : ''}"></td>
      <td><select data-f="kind">${opt('photo', 'Фото рамки (PNG)', f.kind)}${opt('texture', 'Текстура-полоса', f.kind)}${opt('color', 'Цвет', f.kind)}</select></td>
      <td><div class="row" style="flex-wrap:nowrap"><input type="color" data-f="color" value="${esc(f.color || '#1a1a1a')}" style="width:44px;padding:2px">
        <span class="sw" data-preview style="background-image:url('${f.texture_url || ''}')"></span>
        <label class="btn sm sec">Файл<input type="file" accept="image/*" data-upload="texture" data-target="texture_key" hidden></label>
        <input type="hidden" data-f="texture_key" value="${esc(f.texture_key || '')}">
        <input type="hidden" data-f="slice_px" data-int value="${f.slice_px ?? ''}"></div></td>
      <td><input type="number" step="0.1" data-f="width_cm" value="${f.width_cm}" style="width:80px"></td>
      <td><input type="number" step="0.1" data-f="mat_cm" value="${f.mat_cm}" style="width:80px"></td>
      <td><label class="check"><input type="checkbox" data-f="glass" ${f.glass ? 'checked' : ''}>есть</label></td>
      <td class="act">${isNew ? '<button class="btn sm" data-add="frames">Добавить</button>'
        : `<button class="btn sm sec" data-save="frames:${f.id}">Сохранить</button><button class="btn danger" data-del="frames:${f.id}">×</button>`}</td></tr>`;
  }
  let demoImg = null;
  afterRender.frames = async () => {
    const list = document.querySelector('[data-sortable="cframes"]');
    if (list) list.addEventListener('localorder', e => cfSaveOrder(e.detail));
    $('main').querySelectorAll('[data-mv]').forEach(b => b.onclick = () => {
      const [id, d] = b.dataset.mv.split(':').map(Number), order = canvasFrames().filter(f => f.is_active !== false).map(f => f.id);
      const i = order.indexOf(id), j = i + d; if (i < 0 || j < 0 || j >= order.length) return;
      [order[i], order[j]] = [order[j], order[i]]; cfSaveOrder(order);
    });
    $('main').querySelectorAll('[data-hide]').forEach(b => b.onclick = async () => {
      const f = D.frames.find(x => x.id === +b.dataset.hide); if (!f) return;
      try { await api('PUT', '/api/admin-frames/' + f.id, { is_active: f.is_active === false }); await reload();
        toast(f.is_active === false ? 'Рамка снова на витрине' : 'Рамка скрыта'); } catch (e) { fail(e); }
    });
    $('main').querySelectorAll('[data-code]').forEach(inp => inp.onchange = async () => {
      try { await api('PUT', '/api/admin-frames/' + inp.dataset.code, { code: inp.value }); await reload(); toast('Код сохранён'); } catch (e) { fail(e); }
    });
    if (!demoImg) { const p = D.products.find(x => x.large_url); demoImg = p ? await Mockup.loadImage(p.large_url) : null; }
    if (!demoImg) return;
    document.querySelectorAll('[data-fprev]').forEach(cv => {
      const f = D.frames.find(x => String(x.id) === cv.dataset.fprev);
      if (f) Mockup.render(cv, { img: demoImg, base: 'poster', size: { width_cm: 40, height_cm: 30 }, frame: f, maxCm: 40, fit: .86 });
    });
  };

  // =====================================================================
  // СКИДКИ С ТАЙМЕРОМ (плашка SALE)
  // =====================================================================
  // SL — черновик: на витрину уходит только по «Сохранить»
  let SL = null, slQ = '', slKind = '';
  const slDirty = () => SL && JSON.stringify(SL) !== SL0;
  let SL0 = '';
  const slLocal = iso => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16) : ''; };
  const slLoad = () => {
    const s = D.settings.sale || {}, live = new Set(D.products.map(p => p.id));
    SL = { active: !!s.active, ends_at: s.ends_at || '', product_ids: (s.product_ids || []).filter(id => live.has(id)), prices: { ...(s.prices || {}) },
      pics: [0, 1].map(i => live.has((s.pics || [])[i]) ? s.pics[i] : null) };
    SL0 = JSON.stringify(SL);
  };
  // группа цены — как sale_group в app/logic.py: тип, значения без размера, обычная цена
  function slGroups() {
    const g = {};
    for (const p of D.products) {
      const t = D.types.find(x => x.id === p.type_id); if (!t) continue;
      for (const [key, was] of Object.entries(p.prices || {})) {
        if (!(was > 0)) continue;
        const ids = key.split('-'), pick = f => t.options.filter(o => o.affects_price && f(o)).flatMap(o => o.values).filter(v => ids.includes(String(v.id)));
        const ver = pick(o => o.kind !== 'size'), k = `${t.id}:${ver.map(v => v.id).sort((a, b) => a - b).join('-')}:${Math.trunc(was)}`;
        const r = g[k] = g[k] || { k, name: [t.name, ...ver.map(v => v.name)].join(' · '), sizes: new Set(), was: Math.trunc(was), ids: new Set(), sort: t.sort };
        pick(o => o.kind === 'size').forEach(v => r.sizes.add(v.name)); r.ids.add(p.id);
      }
    }
    return Object.values(g).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name) || a.was - b.was);
  }
  const slHas = p => { const own = slGroups().filter(g => g.ids.has(p.id)); return own.some(g => SL.prices[g.k] > 0); };
  function slStatus() {
    const s = D.settings.sale || {}, end = new Date(s.ends_at || 0);
    if (!s.active) return ['off', 'Сейчас скидок на витрине нет'];
    if (end <= new Date()) return ['off', 'Скидка закончилась, на витрине обычные цены'];
    return ['on', `Скидка идёт до ${end.toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}, картин: ${(s.product_ids || []).length}`];
  }
  const slBase = p => ((D.types.find(t => t.id === p.type_id) || {}).base === 'poster' ? 'poster' : 'canvas');
  function slCards() {
    const q = slQ.trim().toLowerCase();
    const list = D.products.filter(p => p.is_active !== false && (!slKind || (slKind === 'on' ? SL.product_ids.includes(p.id) : slBase(p) === slKind)) && (!q || p.title.toLowerCase().includes(q)));
    return list.map(p => `<label class="sl-p ${SL.product_ids.includes(p.id) ? 'on' : ''}"><input type="checkbox" data-slp="${p.id}" ${SL.product_ids.includes(p.id) ? 'checked' : ''}>
      ${p.thumb_url ? `<img src="${esc(p.thumb_url)}" alt="" loading="lazy">` : '<i></i>'}<b>${esc(p.title)}</b><span>${slBase(p) === 'poster' ? 'Постер' : 'Картина'}</span></label>`).join('') || '<p class="muted">Ничего не нашлось</p>';
  }
  // картины на плашке SALE: можно любые, как у 1+1=3
  const slThumb = id => { const p = D.products.find(x => x.id === id); return p && p.thumb_url ? `url('${p.thumb_url}')` : 'none'; };
  const slPic = i => `<div class="sl-pic"><i data-slt="${i}" style="background-image:${slThumb(SL.pics[i])}"></i>
    <label class="f">Картина ${i + 1} на плашке<select data-slpic="${i}">${opt('', '— сама: из тех, что на скидке —', SL.pics[i] ?? '')}${D.products.filter(p => p.is_active !== false || p.id === SL.pics[i])
      .map(p => opt(p.id, p.title + (slBase(p) === 'poster' ? ' · постер' : ''), SL.pics[i])).join('')}</select></label></div>`;
  const slCount = () => `Выбрано: ${SL.product_ids.length}`;
  SECTIONS.sale = () => {
    if (!slDirty()) slLoad();
    const [st, txt] = slStatus(), cur = esc(D.settings.currency || 'грн');
    return `<div class="head"><h2>Скидки с таймером</h2></div>
    <p class="sl-st ${st}">${txt}</p>
    <div class="panel"><h3>1. Когда</h3><div class="row" style="align-items:flex-end;gap:18px">
      <label class="f">Скидка действует до<input type="datetime-local" id="slEnd" value="${slLocal(SL.ends_at)}"></label>
      <label class="check"><input type="checkbox" id="slOn" ${SL.active ? 'checked' : ''}>Скидка включена</label></div>
      <p class="muted" style="margin:10px 0 0">Таймер показывает дни, а в последние 24 часа — часы и минуты. Когда время выйдет, плашка пропадёт и цены вернутся сами.</p></div>
    <div class="panel"><h3>2. Новые цены</h3>
      <table class="t sl-t"><thead><tr><th>Что</th><th>Размеры</th><th>Сейчас, ${cur}</th><th>Со скидкой, ${cur}</th></tr></thead><tbody>
      ${slGroups().map(g => `<tr><td data-label="Что"><b>${esc(g.name)}</b></td><td data-label="Размеры">${esc([...g.sizes].join(', ') || '—')}</td><td data-label="Сейчас">${g.was}</td>
        <td data-label="Со скидкой"><input type="number" min="1" max="${g.was - 1}" data-slg="${g.k}" value="${SL.prices[g.k] ?? ''}" placeholder="без скидки" aria-label="Цена со скидкой: ${esc(g.name)} ${g.was}"></td></tr>`).join('')}</tbody></table>
      <p class="muted" style="margin:10px 0 0">Пустое поле — без скидки. Цены действуют только на картины, выбранные ниже.</p></div>
    <div class="panel"><h3>3. Какие картины <span class="pill" id="slN">${slCount()}</span></h3>
      <div class="row" style="margin-bottom:12px"><input id="slQ" placeholder="Поиск по названию" value="${esc(slQ)}" style="max-width:260px">
        ${[['', 'Все'], ['canvas', 'Картины'], ['poster', 'Постеры'], ['on', 'Выбранные']].map(([k, n]) => `<button class="btn sm ${slKind === k ? '' : 'sec'}" data-slk="${k}">${n}</button>`).join('')}
        <span style="flex:1"></span><button class="btn sm sec" id="slNone">Снять все</button></div>
      <div class="sl-grid" id="slGrid">${slCards()}</div></div>
    <div class="panel"><h3>4. Плашка SALE на главной</h3><div class="sl-pics">${slPic(0)}${slPic(1)}</div>
      <p class="muted" style="margin:10px 0 0">Можно поставить любые картины и постеры. Это только вид плашки: скидка действует на картины из пункта 3.</p></div>
    <div class="sl-save"><span class="muted">Картина со скидкой может участвовать в 1+1=3 по новой цене. Промокоды на неё не действуют.</span><button class="btn" id="slSave">Сохранить</button></div>`;
  };
  afterRender.sale = () => {
    $('slEnd').onchange = e => { SL.ends_at = e.target.value ? new Date(e.target.value).toISOString() : ''; };
    $('slOn').onchange = e => { SL.active = e.target.checked; };
    $('slQ').oninput = e => { slQ = e.target.value; $('slGrid').innerHTML = slCards(); };
    document.querySelectorAll('[data-slg]').forEach(i => i.oninput = () => { if (i.value === '') delete SL.prices[i.dataset.slg]; else SL.prices[i.dataset.slg] = +i.value; });
    document.querySelectorAll('[data-slk]').forEach(b => b.onclick = () => { slKind = b.dataset.slk;
      document.querySelectorAll('[data-slk]').forEach(x => x.classList.toggle('sec', x !== b)); $('slGrid').innerHTML = slCards(); });
    $('slGrid').onchange = e => {
      const id = +e.target.dataset.slp; if (!id) return;
      SL.product_ids = e.target.checked ? [...SL.product_ids, id] : SL.product_ids.filter(x => x !== id);
      e.target.closest('.sl-p').classList.toggle('on', e.target.checked); $('slN').textContent = slCount();
    };
    document.querySelectorAll('[data-slpic]').forEach(el => el.onchange = () => {
      const i = +el.dataset.slpic; SL.pics[i] = +el.value || null;
      document.querySelector(`[data-slt="${i}"]`).style.backgroundImage = slThumb(SL.pics[i]);
    });
    $('slNone').onclick = () => { SL.product_ids = []; $('slGrid').innerHTML = slCards(); $('slN').textContent = slCount(); };
    $('slSave').onclick = async () => {
      const b = $('slSave');
      const used = new Set(slGroups().map(g => g.k));   // правила для цен, которых больше нет, не храним
      SL.prices = Object.fromEntries(Object.entries(SL.prices).filter(([k]) => used.has(k)));
      const none = SL.active ? D.products.filter(p => SL.product_ids.includes(p.id) && !slHas(p)) : [];
      if (none.length && !await ask(`Без скидки останутся: ${none.slice(0, 5).map(p => p.title).join(', ')}${none.length > 5 ? '…' : ''}. Для них не указана новая цена. Сохранить?`, { ok: 'Сохранить' })) return;
      b.disabled = true;
      try { D.settings.sale = await api('PUT', '/api/admin-sale', SL); SL = null; render(); toast('Скидки сохранены'); }
      catch (e) { fail(e); } finally { b.disabled = false; }
    };
  };

  // =====================================================================
  // АКЦИИ
  // =====================================================================
  SECTIONS.promos = () => `<div class="head"><h2>Акции и баннеры</h2><button class="btn" data-promonew>+ Новая акция</button></div>
    <p class="muted" style="margin-top:-8px">«Акция 1+1=3» — большая карточка на главной: покупатель выбирает две картины, третью получает в подарок (картина в версии Стандарт, до 1 500 грн). Картины на плашке можно выбрать.
      Работает одна такая акция; дата конца показывается как «Ещё N дней». «Баннер» — простая полоска с текстом под ней.</p>
    <div data-sortable="promos">${D.promos.map((p, i) => promoCard(p, i)).join('')}</div>
    <div id="promoNew" hidden>${promoCard({ id: null, kind: 'banner', title: '', text: '', image_key: '', link_type: 'none', link_value: '', starts_at: '', ends_at: '', is_active: true })}</div>`;
  function promoCard(p, i) {
    const isNew = !p.id;
    const linkInput = p.link_type === 'category' ? `<select data-f="link_value">${catOptions(p.link_value, false)}</select>`
      : p.link_type === 'product' ? `<select data-f="link_value">${D.products.map(x => opt(x.id, x.title, p.link_value)).join('')}</select>`
        : `<input data-f="link_value" value="${esc(p.link_value)}" placeholder="${p.link_type === 'url' ? 'https://…' : '—'}">`;
    return `<div class="panel" data-row ${isNew ? '' : `data-id="${p.id}"`}><h3 class="type-head">${isNew ? 'Новая акция' : grip(i + 1) + esc(p.title)}</h3>
      <div class="grid3">
        <label class="f">Вид<select data-f="kind">${opt('bundle3', 'Акция 1+1=3', p.kind)}${opt('banner', 'Баннер', p.kind || 'banner')}</select></label>
        <label class="f">Заголовок<input data-f="title" value="${esc(p.title)}" placeholder="1+1=3"></label>
        <label class="f">Текст<input data-f="text" value="${esc(p.text)}" placeholder="Выберите две картины — третья в подарок"></label>
        <label class="f">По нажатию<select data-f="link_type" data-relink>${opt('none', 'ничего', p.link_type)}${opt('category', 'открыть категорию', p.link_type)}${opt('product', 'открыть товар', p.link_type)}${opt('url', 'открыть ссылку', p.link_type)}</select></label>
        <label class="f">Куда${linkInput}</label>
        <label class="f">Фон (необязательно)<div class="row" style="flex-wrap:nowrap"><span class="sw" data-preview style="border-radius:8px;width:60px;background-size:cover;background-image:url('${p.image_url || ''}')"></span>
          <label class="btn sm sec">Загрузить<input type="file" accept="image/*" data-upload="promo" data-target="image_key" hidden></label>
          <input type="hidden" data-f="image_key" value="${esc(p.image_key || '')}"></div></label>
        ${p.kind === 'bundle3' ? [1, 2].map(k => `<label class="f">Картина ${k} на плашке<select data-f="pic${k}_id" data-int>${opt('', '— как сейчас: бестселлеры —', p['pic' + k + '_id'])}${D.products.map(x => opt(x.id, x.title, p['pic' + k + '_id'])).join('')}</select></label>`).join('') : ''}
        <label class="f">Начало<input type="date" data-f="starts_at" value="${esc(p.starts_at)}"></label>
        <label class="f">Конец<input type="date" data-f="ends_at" value="${esc(p.ends_at)}"></label>
      </div>
      <div class="row" style="margin-top:12px"><label class="check"><input type="checkbox" data-f="is_active" ${p.is_active ? 'checked' : ''}>Включена</label>
        <span style="flex:1"></span>${isNew ? '<button class="btn" data-add="promos">Добавить акцию</button>'
        : `<button class="btn danger" data-del="promos:${p.id}">Удалить</button><button class="btn" data-save="promos:${p.id}">Сохранить</button>`}</div></div>`;
  }
  afterRender.promos = () => document.querySelectorAll('[data-relink]').forEach(s => s.onchange = () => {
    // перерисовать поле «Куда» под выбранный тип ссылки, не теряя остальное
    const card = s.closest('[data-row]');
    const tmp = document.createElement('div');
    tmp.innerHTML = promoCard({ ...fields(card), id: 1, link_value: '' });
    card.querySelector('[data-f=link_value]').replaceWith(tmp.querySelector('[data-f=link_value]'));
  });

  // =====================================================================
  // ПРОМОКОДЫ
  // =====================================================================
  // Одноразовые WG-XXXXX генерируются пачкой до 20, свои слова (NEWYEAR) — с лимитом и сроком.
  // Использованные, истёкшие и выключенные — в архиве: какой заказ, кто и когда.
  let codeView = 'active', lastGen = [];
  const CST = { used: 'Использован', expired: 'Срок прошёл', off: 'Выключен' };
  const kindSel = (id, cur) => `<select id="${id}" style="width:auto">${opt('percent', '%', cur)}${opt('fixed', D.settings.currency || 'грн', cur)}</select>`;
  const fmtDay = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const useLine = u => `<div class="cuse">№${u.order_id} · ${esc(u.user || '')} · ${u.at ? new Date(u.at + 'Z').toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}</div>`;
  function codeRow(c, arch) {
    const lim = c.max_uses ? `${c.used_count} из ${c.max_uses}` : `${c.used_count} · без лимита`;
    return `<tr><td data-label="Код"><b class="ccode">${esc(c.code)}</b>${c.note ? `<div class="muted">${esc(c.note)}</div>` : ''}</td>
      <td data-label="Скидка"><span class="pill">${esc(c.label)}</span></td>
      <td data-label="Вид">${c.single ? 'одноразовый' : 'слово'}</td>
      <td data-label="Применён">${c.single ? (c.used_count ? 'да' : 'нет') : lim}${(c.uses || []).map(useLine).join('')}</td>
      <td data-label="Действует до">${c.expires_at ? fmtDay(c.expires_at) : '<span class="muted">без срока</span>'}</td>
      ${arch ? `<td data-label="Статус"><span class="pill ${c.status}">${CST[c.status] || ''}</span></td>` : ''}
      <td class="act"><button class="btn sm sec" data-ccopy="${esc(c.code)}">Копировать</button>
        ${c.status === 'active' ? `<button class="btn sm sec" data-con="${c.id}:0">Выключить</button>` : c.status === 'off' ? `<button class="btn sm sec" data-con="${c.id}:1">Включить</button>` : ''}
        <button class="btn sm danger" data-cdel="${c.id}">Удалить</button></td></tr>`;
  }
  SECTIONS.codes = () => {
    const act = D.codes.filter(c => c.status === 'active'), arch = D.codes.filter(c => c.status !== 'active');
    const list = codeView === 'active' ? act : arch;
    return `<div class="head"><h2>Промокоды</h2></div>
    <p class="muted" style="margin-top:-8px">Покупатель вводит код в корзине, скидка видна сразу; сервер проверяет код ещё раз при оформлении.
      Код не суммируется с акцией 1+1=3: если в корзине сработала акция, код не применяется. Отменили заказ на доске — код снова действует.</p>
    <div class="grid2 codes-top">
      <div class="panel"><h3>Одноразовые коды</h3>
        <p class="muted" style="margin-top:-6px">Каждый код применяется один раз. Удобно раздавать по одному: в сторис, постоянным покупателям.</p>
        <div class="grid3">
          <label class="f">Сколько, шт.<input type="number" min="1" max="20" id="gN" value="5"></label>
          <label class="f">Скидка<span class="row" style="flex-wrap:nowrap;gap:6px"><input type="number" min="1" id="gV" value="10">${kindSel('gK', 'percent')}</span></label>
          <label class="f">Действует до<input type="date" id="gE"></label>
        </div>
        <label class="f" style="margin-top:10px">Пометка (видно только в админке)<input id="gNote" maxlength="200" placeholder="Например: сторис 12 декабря"></label>
        <div class="row" style="margin-top:12px"><span style="flex:1"></span><button class="btn" id="gGo">Создать коды</button></div>
        ${lastGen.length ? `<div class="gen-out"><div class="muted">Готово — новые коды:</div><div class="gen-codes">${lastGen.map(c => `<code>${esc(c)}</code>`).join('')}</div>
          <button class="btn sm sec" id="gCopy">Скопировать все</button></div>` : ''}
      </div>
      <div class="panel"><h3>Свой промокод-слово</h3>
        <p class="muted" style="margin-top:-6px">Один код на всех для акции, например NEWYEAR. Можно ограничить количество применений и срок.</p>
        <div class="grid2">
          <label class="f">Код<input id="nC" maxlength="30" placeholder="NEWYEAR" style="text-transform:uppercase"></label>
          <label class="f">Скидка<span class="row" style="flex-wrap:nowrap;gap:6px"><input type="number" min="1" id="nV" value="10">${kindSel('nK', 'percent')}</span></label>
          <label class="f">Сколько раз можно применить<input type="number" min="1" id="nM" placeholder="без ограничений"></label>
          <label class="f">Действует до<input type="date" id="nE"></label>
        </div>
        <label class="f" style="margin-top:10px">Пометка (видно только в админке)<input id="nNote" maxlength="200" placeholder="Например: новогодняя акция в канале"></label>
        <div class="row" style="margin-top:12px"><span style="flex:1"></span><button class="btn" id="nGo">Создать промокод</button></div>
      </div>
    </div>
    <div class="row" style="margin:4px 0 10px;gap:6px">
      <button class="btn sm ${codeView === 'active' ? '' : 'sec'}" data-cview="active">Активные (${act.length})</button>
      <button class="btn sm ${codeView === 'arch' ? '' : 'sec'}" data-cview="arch">Архив (${arch.length})</button></div>
    ${list.length ? `<table class="t"><thead><tr><th>Код</th><th>Скидка</th><th>Вид</th><th>Применён</th><th>Действует до</th>${codeView === 'arch' ? '<th>Статус</th>' : ''}<th></th></tr></thead>
      <tbody>${list.map(c => codeRow(c, codeView === 'arch')).join('')}</tbody></table>`
      : `<div class="panel muted">${codeView === 'active' ? 'Активных промокодов нет — создайте выше.' : 'В архиве пока пусто: сюда попадают использованные, истёкшие и выключенные коды.'}</div>`}`;
  };
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); toast('Скопировано'); }
    catch (e) { await dialog({ text: 'Скопируйте вручную:', input: t, ok: 'Готово', cancel: 'Закрыть' }); }
  }
  afterRender.codes = () => {
    const m = $('main');
    const reloadCodes = async () => { D = await api('GET', '/api/admin/data'); render(); };
    m.onclick = async e => {
      const t = e.target;
      try {
        if (t.closest('#gGo')) {
          const made = await api('POST', '/api/admin-codes/generate', { count: +$('gN').value, kind: $('gK').value, value: +$('gV').value,
            expires_at: $('gE').value, note: $('gNote').value });
          lastGen = made.map(c => c.code); codeView = 'active'; await reloadCodes(); toast(`Создано кодов: ${made.length}`);
        } else if (t.closest('#nGo')) {
          const c = await api('POST', '/api/admin-codes', { code: $('nC').value, kind: $('nK').value, value: +$('nV').value,
            max_uses: $('nM').value, expires_at: $('nE').value, note: $('nNote').value });
          codeView = 'active'; await reloadCodes(); toast(`Промокод ${c.code} создан`);
        } else if (t.closest('#gCopy')) copyText(lastGen.join('\n'));
        else if (t.closest('[data-ccopy]')) copyText(t.closest('[data-ccopy]').dataset.ccopy);
        else if (t.closest('[data-cview]')) { codeView = t.closest('[data-cview]').dataset.cview; render(); }
        else if (t.closest('[data-con]')) {
          const [id, on] = t.closest('[data-con]').dataset.con.split(':');
          await api('PUT', '/api/admin-codes/' + id, { is_active: on === '1' }); await reloadCodes(); toast(on === '1' ? 'Включён' : 'Выключен — в архиве');
        } else if (t.closest('[data-cdel]')) {
          const c = D.codes.find(x => x.id === +t.closest('[data-cdel]').dataset.cdel);
          if (!c || !await ask(`Удалить промокод ${c.code}? В заказах он останется, применить его больше будет нельзя.`, { ok: 'Удалить', danger: true })) return;
          await api('DELETE', '/api/admin-codes/' + c.id); await reloadCodes(); toast('Удалён');
        }
      } catch (err) { toast(err.message); }
    };
  };

  // =====================================================================
  // ЗАКАЗЫ
  // =====================================================================
  const COLS = [
    { id: 'new', name: 'Новые', next: 'paid', nextName: 'Оплачен' },
    { id: 'paid', name: 'Оплачены', next: 'ready', nextName: 'Готов к отправке' },
    { id: 'ready', name: 'Готовы к отправке', next: 'shipped', nextName: 'Отправлен' },
    { id: 'shipped', name: 'Отправлены' },
  ];
  const ST_NAME = { draft: 'Не отправлен', pending: 'Ждёт решения в боте', skipped: 'Не добавлен', new: 'Новый', paid: 'Оплачен', ready: 'Готов к отправке', shipped: 'Отправлен', cancelled: 'Отменён' };
  const ago = iso => {
    if (!iso) return '';
    const m = Math.round((Date.now() - new Date(iso + 'Z')) / 60000);
    if (m < 1) return 'только что'; if (m < 60) return m + ' мин назад';
    const h = Math.round(m / 60); if (h < 24) return h + ' ч назад';
    return new Date(iso + 'Z').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
  };
  const whoOf = o => { const c = o.customer || {}; return [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Покупатель'; };
  const chatLink = o => { const c = o.customer || {}; return c.username ? `https://t.me/${c.username}` : (c.id ? `tg://user?id=${c.id}` : ''); };
  let showArchive = '';
  function orderCard(o) {
    const col = COLS.find(c => c.id === o.status), c = o.customer || {};
    const items = (o.items || []).map(i => `<li>${esc(i.title)}${i.gift ? ' <span class="pill gift">подарок</span>' : ''}</li>`).join('');
    return `<div class="oc" draggable="${!TOUCH}" data-oid="${o.id}">
      <div class="oc-h"><b>№${o.id}${o.is_test ? ' <span class="pill test" title="Заказ админа или человека из списка «свои»: в бота не отправлялся, в бестселлеры не считается">тест</span>' : ''}</b><span>${ago(o.created_at)}<button class="oc-del" data-odel="${o.id}" title="Удалить заказ" aria-label="Удалить">✕</button></span></div>
      <div class="oc-who">${esc(whoOf(o))}${c.username ? ` · <a href="https://t.me/${esc(c.username)}" target="_blank">@${esc(c.username)}</a>` : ''}</div>
      <ul class="oc-items">${items || `<li>${esc((o.text || '').split('\n')[0])}</li>`}</ul>
      ${o.promo_code ? `<div class="oc-code">Промокод <b>${esc(o.promo_code)}</b> · −${o.discount} ${esc(D.settings.currency || 'грн')}</div>` : ''}
      ${o.note ? `<div class="oc-note">${esc(o.note)}</div>` : ''}
      <div class="oc-f"><b>${o.price} ${esc(D.settings.currency || 'грн')}</b>
        <span class="row" style="gap:6px">
          <button class="btn sm sec" data-omore="${o.id}">Открыть</button>
          ${col && col.next ? `<button class="btn sm" data-onext="${o.id}">→ ${col.nextName}</button>` : ''}
        </span></div></div>`;
  }
  // ---------------- аналитика ----------------
  let AN = null, anDays = 7, anBusy = false;
  async function anLoad() {
    if (anBusy) return; anBusy = true;
    try { AN = await api('GET', `/api/admin/analytics?days=${anDays}`); } catch (e) { fail(e); }
    anBusy = false; if (section === 'analytics') render();
  }
  const pct = (a, b) => b ? Math.round(a * 100 / b) + '%' : '—';
  const bars = (list, key, label, max) => {
    const m = max || Math.max(1, ...list.map(x => x[key]));
    return list.map(x => `<div class="an-bar"><span class="an-l" title="${esc(x[label])}">${esc(x[label])}</span>
      <span class="an-t"><i style="width:${Math.max(2, x[key] * 100 / m)}%"></i></span><b>${x[key]}</b></div>`).join('') || '<p class="muted">Пока пусто</p>';
  };
  SECTIONS.analytics = () => {
    const per = [[1, 'Сегодня'], [7, '7 дней'], [30, '30 дней'], [90, '90 дней']].map(([d, t]) =>
      `<button class="btn sm ${d === anDays ? '' : 'sec'}" data-andays="${d}">${t}</button>`).join('');
    if (!AN || AN.days !== anDays) { anLoad(); return `<div class="head"><h2>Аналитика</h2><div class="row">${per}</div></div><p class="muted">Считаю…</p>`; }
    const T = AN.totals, F = AN.funnel, maxDay = Math.max(1, ...AN.by_day.map(d => d.visitors));
    const maxH = Math.max(1, ...AN.hours);
    const step = AN.by_day.length > 45 ? 10 : AN.by_day.length > 14 ? 5 : 1;
    const days = AN.by_day.length > 1 ? `<div class="panel"><h3>Посетители по дням</h3><div class="an-days">${AN.by_day.map((d, i) =>
      `<div class="an-d" title="${d.day}: ${d.visitors} посет., ${d.sessions} визитов, ${d.orders} заказов"><i style="height:${d.visitors * 100 / maxDay}%">${d.orders ? `<em>${d.orders}</em>` : ''}</i>
        <span>${(AN.by_day.length - 1 - i) % step ? '' : d.day.slice(8) + '.' + d.day.slice(5, 7)}</span></div>`).join('')}</div>
      <p class="muted" style="margin:6px 0 0">Высота — посетители за день, золотая цифра — заказы.</p></div>` : '';
    return `<div class="head"><h2>Аналитика</h2><div class="row">${per}<button class="btn sm sec" data-anreload>Обновить</button></div></div>
    <p class="muted" style="margin-top:-8px">Считаются только покупатели: админы и «свои» из настроек не попадают. Анонимно: у каждого посетителя случайный номер, имён и Telegram-аккаунтов здесь нет. Данные за последние 120 дней, старше — только итоги по дням.</p>
    <div class="an-kpi">
      <div class="panel"><b>${T.visitors}</b><span>посетителей</span><small>новых: ${T.new_visitors}</small></div>
      <div class="panel"><b>${T.sessions}</b><span>визитов</span><small>${T.visitors ? (T.sessions / T.visitors).toFixed(1) : 0} на человека</small></div>
      <div class="panel"><b>${T.views}</b><span>просмотров картин</span><small>${T.sessions ? (T.views / T.sessions).toFixed(1) : 0} за визит</small></div>
      <div class="panel"><b>${T.real_orders}</b><span>заказов</span><small>конверсия ${pct(F[3].n, F[0].n)}</small></div>
    </div>
    ${days}
    <div class="grid2">
      <div class="panel"><h3>Путь к заказу</h3>${F.map((s, i) => `<div class="an-f"><span>${s.step}</span>
        <span class="an-t"><i style="width:${F[0].n ? s.n * 100 / F[0].n : 0}%"></i></span><b>${s.n}</b>
        <small>${i ? pct(s.n, F[i - 1].n) + ' от пред.' : ''}</small></div>`).join('')}
        <p class="muted" style="margin:8px 0 0">Где процент резко падает — там люди отваливаются. Считаются визиты.</p></div>
      <div class="panel"><h3>Когда заходят</h3><div class="an-hours">${AN.hours.map((h, i) =>
        `<div title="${i}:00 — ${h}"><i style="height:${h * 100 / maxH}%"></i>${i % 3 === 0 ? `<span>${i}</span>` : ''}</div>`).join('')}</div>
        <p class="muted" style="margin:6px 0 0">По часам (Киев). Лучшее время для постов — перед пиком.</p></div>
    </div>
    <div class="panel"><h3>Картины</h3>
      <table class="an-tab"><tr><th>Картина</th><th title="Сколько раз открыли">Просмотры</th><th title="В скольких визитах положили в корзину">В корзину</th><th title="Сколько раз заказали (без отменённых)">Заказали</th><th title="Из открывших — положили в корзину">Конверсия</th></tr>
      ${AN.products.map(p => `<tr><td>${esc(p.title)}</td><td>${p.views}</td><td>${p.carts}</td><td>${p.sold}</td><td>${pct(p.carts, p.visits)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Пока пусто</td></tr>'}</table></div>
    <div class="grid2">
      <div class="panel"><h3>Категории</h3>${bars(AN.categories, 'n', 'name')}</div>
      <div class="panel"><h3>Откуда пришли</h3>${bars(AN.sources.map(s => ({ ...s, label: s.name + (s.orders ? ` · заказов: ${s.orders}` : '') })), 'sessions', 'label')}
        <p class="muted" style="margin:8px 0 0">Чтобы видеть, какой пост или реклама привели людей, давайте ссылку с меткой:
        <code>t.me/бот/app?startapp=post_15dec</code> — здесь появится «post_15dec».</p></div>
    </div>
    <div class="grid2">
      <div class="panel"><h3>Что ищут</h3>${AN.searches.length ? `<table class="an-tab"><tr><th>Запрос</th><th>Раз</th><th>Ничего не нашли</th></tr>
        ${AN.searches.map(s => `<tr class="${s.zero && s.zero >= s.n ? 'zero' : ''}"><td>${esc(s.q)}</td><td>${s.n}</td><td>${s.zero || ''}</td></tr>`).join('')}</table>
        <p class="muted" style="margin:8px 0 0">Красным — искали и ни разу ничего не нашли: подсказка, что добавить.</p>` : '<p class="muted">Пока пусто</p>'}</div>
      <div class="panel"><h3>Нажатия</h3>
        <h4>Фильтр</h4>${bars(AN.filters, 'n', 'name')}
        <h4>Вкладки</h4>${bars(AN.tabs, 'n', 'name')}
        <h4>Ссылки в «О нас»</h4>${bars(AN.links, 'n', 'name')}
        <h4>«Ваша картина»</h4>${bars(AN.custom, 'n', 'name')}</div>
    </div>`;
  };
  $('main').addEventListener('click', e => {
    if (e.target.closest('[data-promonew]')) { const n = $('promoNew'); n.hidden = false; n.scrollIntoView({ behavior: 'smooth', block: 'start' }); const f = n.querySelector('[data-f=title]'); f && f.focus(); }
    const d = e.target.closest('[data-andays]');
    if (d) { anDays = +d.dataset.andays; AN = null; render(); }
    if (e.target.closest('[data-anreload]')) { AN = null; render(); }
  });

  SECTIONS.orders = () => {
    const by = st => D.orders.filter(o => (o.status || 'new') === st);
    const biz = D.business && D.business.enabled;
    const drafts = by('draft'), canc = by('cancelled'), pend = by('pending'), skip = by('skipped');
    const arch = { draft: drafts, cancelled: canc, pending: pend, skipped: skip };
    return `<div class="head"><h2>Заказы</h2></div>
    <p class="muted" style="margin-top:-8px">${biz
      ? '✅ Заказ приходит в бота, когда покупатель отправил сообщение менеджеру.'
      : 'Заказ приходит в бота, как только покупатель нажал «Отправить заказ менеджеру».'}
      Под ним кнопки <b>«✅ В панель»</b> и <b>«✖ Не добавлять»</b> — сюда попадает после «В панель». ✕ на карточке — удалить заказ.
      ${TOUCH ? 'Колонки листаются вбок, статус меняется кнопкой со стрелкой.' : 'Перетаскивайте карточки между колонками или жмите кнопку со стрелкой.'}</p>
    <div class="board">${COLS.map(c => { const list = by(c.id); return `<section class="bcol" data-col="${c.id}">
      <div class="bcol-h"><span class="sdot ${c.id}"></span>${c.name}<i>${list.length}</i></div>
      <div class="bcol-b">${list.map(orderCard).join('') || '<div class="bempty">Пусто</div>'}</div></section>`; }).join('')}</div>
    <div class="row" style="margin-top:14px">
      ${canc.length ? `<button class="btn sm sec" data-arch="cancelled">Отменённые (${canc.length})</button>` : ''}
      ${drafts.length ? `<button class="btn sm sec" data-arch="draft">Не отправлены покупателем (${drafts.length})</button>` : ''}
      ${pend.length ? `<button class="btn sm sec" data-arch="pending">Ждут решения в боте (${pend.length})</button>` : ''}
      ${skip.length ? `<button class="btn sm sec" data-arch="skipped">Не добавлены (${skip.length})</button>` : ''}
    </div>
    ${showArchive && arch[showArchive] ? `<div class="board arch">${arch[showArchive].map(orderCard).join('') || '<div class="bempty">Пусто</div>'}</div>` : ''}`;
  };
  async function setStatus(id, status) {
    const o = D.orders.find(x => x.id === +id); if (!o || o.status === status) return;
    const prev = o.status; o.status = status; render();
    try { await api('PUT', '/api/admin/orders/' + id, { status }); toast(`№${id}: ${ST_NAME[status]}`); }
    catch (e) { o.status = prev; render(); toast(e.message); }
  }
  async function delOrder(id) {
    if (!await ask(`Удалить заказ №${id} насовсем? Вернуть его будет нельзя.`, { ok: 'Удалить', danger: true })) return false;
    try { await api('DELETE', '/api/admin/orders/' + id); D.orders = D.orders.filter(o => o.id !== +id); render(); toast(`Заказ №${id} удалён`); return true; }
    catch (e) { toast(e.message); return false; }
  }
  function openOrder(id) {
    const o = D.orders.find(x => x.id === +id); if (!o) return;
    const link = chatLink(o);
    openModal(`<h3 style="margin-top:0">Заказ №${o.id}</h3>
      <p class="muted" style="margin-top:-6px">${new Date(o.created_at + 'Z').toLocaleString('ru-RU')} · ${esc(whoOf(o))}
        ${link ? ` · <a href="${esc(link)}" target="_blank">Написать покупателю</a>` : ''}</p>
      <div class="order-text panel" style="margin:10px 0">${esc(o.text)}</div>
      <label class="f">Статус<select id="oSt">${Object.entries(ST_NAME).filter(([k]) => !['draft', 'pending'].includes(k) || o.status === k)
        .map(([k, v]) => `<option value="${k}" ${k === o.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="f" style="margin-top:10px">Заметка (видно только в админке)<textarea id="oNote" rows="3" placeholder="Например: оплатил на карту, ТТН 2045…">${esc(o.note || '')}</textarea></label>
      <div class="row" style="justify-content:flex-end;margin-top:14px">
        <button class="btn danger" id="oDel" style="margin-right:auto">Удалить заказ</button>
        <button class="btn sec" id="oCancel">Закрыть</button><button class="btn" id="oSave">Сохранить</button></div>`);
    $('oDel').onclick = async () => { if (await delOrder(o.id)) closeModal(); };
    $('oCancel').onclick = closeModal;
    $('oSave').onclick = async () => {
      try {
        const r = await api('PUT', '/api/admin/orders/' + o.id, { status: $('oSt').value, note: $('oNote').value });
        Object.assign(o, { status: r.status, note: r.note }); closeModal(); render(); toast('Сохранено');
      } catch (e) { toast(e.message); }
    };
  }
  afterRender.orders = () => {
    const m = $('main');
    m.onclick = e => {
      const n = e.target.closest('[data-onext]'), mo = e.target.closest('[data-omore]'), ar = e.target.closest('[data-arch]'), dl = e.target.closest('[data-odel]');
      if (dl) delOrder(dl.dataset.odel);
      else if (n) { const o = D.orders.find(x => x.id === +n.dataset.onext), c = COLS.find(c => c.id === o.status); c && c.next && setStatus(o.id, c.next); }
      else if (mo) openOrder(mo.dataset.omore);
      else if (ar) { showArchive = showArchive === ar.dataset.arch ? '' : ar.dataset.arch; render(); }
    };
    // перетаскивание карточек между колонками (на компьютере)
    m.querySelectorAll('.oc[draggable="true"]').forEach(c => {
      c.ondragstart = e => { e.dataTransfer.setData('text/plain', c.dataset.oid); c.classList.add('drag'); };
      c.ondragend = () => c.classList.remove('drag');
    });
    m.querySelectorAll('.bcol').forEach(col => {
      col.ondragover = e => { e.preventDefault(); col.classList.add('over'); };
      col.ondragleave = () => col.classList.remove('over');
      col.ondrop = e => { e.preventDefault(); col.classList.remove('over'); setStatus(e.dataTransfer.getData('text/plain'), col.dataset.col); };
    });
  };

  // =====================================================================
  // НАСТРОЙКИ
  // =====================================================================
  SECTIONS.settings = () => {
    const s = D.settings;
    return `<div class="head"><h2>Настройки</h2></div>
    <div class="panel" id="setPanel" data-row><h3>Магазин</h3>
      <div class="row" style="margin-bottom:14px;gap:14px">
        <span class="sw" data-preview style="width:72px;height:72px;background-size:cover;background-position:center;background-image:url('${esc(s.avatar_url)}')"></span>
        <div><div style="font-weight:700">Аватарка магазина</div>
          <div class="muted">Кружок в шапке витрины. Квадратная картинка, обрежется по центру.</div>
          <div class="row" style="margin-top:6px">
            <label class="btn sm sec">Загрузить<input type="file" accept="image/*" data-upload="avatar" data-target="avatar" hidden></label>
            ${s.avatar ? '<button class="btn sm danger" id="avatarReset">Вернуть стандартную</button>' : ''}</div></div>
        <input type="hidden" data-f="avatar" value="${esc(s.avatar || '')}">
      </div>
      <div class="grid2">
        <label class="f">Название<input data-f="shop_name" value="${esc(s.shop_name)}"></label>
        <label class="f">Подзаголовок<input data-f="tagline" value="${esc(s.tagline)}"></label>
        <label class="f">Менеджер (куда уходят заказы), без @<input data-f="manager" value="${esc(s.manager)}"></label>
        <label class="f">Валюта<input data-f="currency" value="${esc(s.currency)}"></label>
        <label class="f">Сколько картин в «Бестселлерах»<input type="number" min="0" max="20" data-f="hits_count" value="${esc(s.hits_count ?? 6)}"></label>
        <label class="f">Бестселлеры считать по заказам за, дней<input type="number" min="1" max="365" data-f="hits_days" value="${esc(s.hits_days ?? 30)}"></label>
        <label class="f">Метка NEW и место вверху каталога, дней<input type="number" min="1" max="60" data-f="new_days" value="${esc(s.new_days ?? 3)}"></label>
        <label class="check" style="align-self:end"><input type="checkbox" data-f="auto_sort" ${s.auto_sort !== false ? 'checked' : ''}>Умный порядок каталога
          <span class="muted">— раз в сутки картины раскладываются по интересу покупателей (просмотры, корзина, заказы); новинки всегда сверху. Выключите, чтобы порядок был как в списке товаров.</span></label>
      </div>
      <label class="f" style="margin-top:10px">Текст «О нас»<textarea data-f="about">${esc(s.about)}</textarea></label>
      <label class="f" style="margin-top:10px">Свои — не считать (юзернеймы или Telegram-id, через пробел или с новой строки)
        <textarea data-f="no_track" rows="2" placeholder="@woopikse 123456789">${esc(s.no_track || '')}</textarea>
        <span class="muted">Их действия не попадают в аналитику, а заказы — тестовые: не приходят в бота и не влияют на бестселлеры. Админы не считаются всегда, вписывать их не нужно.</span></label>
      <h3 style="margin-top:16px">Ссылки (вкладка «О нас»)</h3>
      <div id="linksBox">${(s.links || []).map(linkRow).join('')}</div>
      <div class="row" style="margin-top:8px"><button class="btn sm sec" id="linkAdd">+ ссылка</button><span style="flex:1"></span><button class="btn" id="setSave">Сохранить настройки</button></div>
    </div>
    <div class="panel"><h3>Бот</h3>
      <p>Адрес витрины для BotFather (Mini App / кнопка меню): <code>${esc(location.origin)}/app/</code></p>
      <p class="muted">Кнопка ниже подключит бота: на /start он ответит кнопкой «Открыть витрину», а в меню чата появится кнопка «Витрина».
        Внимание: если на этом боте уже работает другая программа, её webhook будет заменён.</p>
      <button class="btn" id="botSetup">Подключить бота</button> <span id="botRes" class="muted"></span>
    </div>`;
  };
  const linkRow = l => `<div class="row link-row" style="margin-bottom:6px"><input class="l-title" value="${esc(l.title)}" placeholder="Название" style="max-width:220px"><input class="l-url" value="${esc(l.url)}" placeholder="https://"><button class="btn danger l-del">×</button></div>`;
  afterRender.settings = () => {
    if ($('avatarReset')) $('avatarReset').onclick = () => {
      document.querySelector('[data-f=avatar]').value = '';
      document.querySelector('#setPanel [data-preview]').style.backgroundImage = "url('/app/avatar.jpg')";
      toast('Нажмите «Сохранить настройки»');
    };
    $('linkAdd').onclick = () => $('linksBox').insertAdjacentHTML('beforeend', linkRow({ title: '', url: '' }));
    $('linksBox').onclick = e => e.target.classList.contains('l-del') && e.target.closest('.link-row').remove();
    $('setSave').onclick = async () => {
      const body = fields($('setPanel'));
      body.links = [...document.querySelectorAll('.link-row')].map(r => ({ title: r.querySelector('.l-title').value.trim(), url: r.querySelector('.l-url').value.trim() })).filter(l => l.title && l.url);
      body.manager = body.manager.replace('@', '').trim();
      try { await api('PUT', '/api/admin-settings', body); toast('Сохранено'); await reload(); } catch (e) { fail(e); }
    };
    $('botSetup').onclick = async () => {
      try {
        const r = await api('POST', '/api/admin-bot/setup');
        $('botRes').textContent = `webhook: ${r.webhook.ok ? 'ок' : r.webhook.description}; кнопка меню: ${r.menu_button.ok ? 'ок' : r.menu_button.description}`;
      } catch (e) { fail(e); }
    };
  };

  // =====================================================================
  // АДМИНЫ
  // =====================================================================
  SECTIONS.admins = () => `<div class="head"><h2>Админы</h2></div>
    <p class="muted" style="margin-top:-8px">Вход по Telegram. Достаточно юзернейма — id подставится сам при первом входе.
      «Копии заказов» — бот присылает заказы в личку (нужно один раз нажать /start у бота).</p>
    <table class="t"><tr><th>Юзернейм</th><th>Telegram id</th><th>Имя</th><th>Копии заказов</th><th></th></tr>
    ${D.admins.map(a => `<tr data-row><td><input data-f="username" value="${esc(a.username || '')}"></td>
      <td><input data-f="telegram_id" data-int value="${a.telegram_id || ''}"></td><td><input data-f="name" value="${esc(a.name)}"></td>
      <td><label class="check"><input type="checkbox" data-f="notify" ${a.notify ? 'checked' : ''}>да</label></td>
      <td class="act"><button class="btn sm sec" data-save="admins:${a.id}">Сохранить</button>
        <button class="btn danger" data-del="admins:${a.id}">×</button></td></tr>`).join('')}
    <tr data-row><td><input data-f="username" placeholder="woopikse"></td><td><input data-f="telegram_id" data-int placeholder="необязательно"></td>
      <td><input data-f="name" placeholder="Имя"></td><td><label class="check"><input type="checkbox" data-f="notify" checked>да</label></td>
      <td class="act"><button class="btn sm" data-add="admins">Добавить</button></td></tr></table>`;

  start();
})();
