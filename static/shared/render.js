/* Общий код витрины и админки:
 *  - Shop.*   — выбор опций и расчёт цены (повторяет app/logic.py)
 *  - Mockup.* — живое превью: картина + рамка/подрамник рисуются на canvas прямо в телефоне
 */
(function (global) {
  'use strict';

  // ======================= ЛОГИКА ОПЦИЙ И ЦЕНЫ =======================
  const Shop = {
    /** Опции товара, видимые при текущем выборе: [{option, values}] */
    visible(type, product, sel) {
      const enabled = new Set(product.enabled_values || []);
      const chosen = new Set();
      const out = [];
      for (const o of type.options) {
        const values = o.values.filter(v => enabled.has(v.id));
        if (!values.length) continue;
        if (o.visible_if_value_id && !chosen.has(o.visible_if_value_id)) continue;
        out.push({ option: o, values });
        if (sel[o.id] != null) chosen.add(sel[o.id]);
      }
      return out;
    },

    /** Цена выбранной комбинации или null, если такой вариант не продаётся */
    price(type, product, sel) { return Shop.priceBy(product.prices, type, product, sel); },

    /** Цена по скидке для этой комбинации или null: product.sale = {"2-6": 2799} приходит, только пока скидка действует */
    salePrice(type, product, sel) {
      const was = Shop.price(type, product, sel), now = product.sale ? Shop.priceBy(product.sale, type, product, sel) : null;
      return was && now && now < was ? now : null;
    },

    priceBy(prices, type, product, sel) {
      const keyIds = [];
      let delta = 0;
      for (const { option, values } of Shop.visible(type, product, sel)) {
        const v = values.find(x => x.id === sel[option.id]);
        if (!v) return null;
        if (option.affects_price) keyIds.push(v.id); else delta += v.price_delta || 0;
      }
      const base = (prices || {})[keyIds.sort((a, b) => a - b).join('-')];
      return base ? Number(base) + delta : null;
    },

    /** Все продаваемые комбинации (их немного — перебираем) */
    combos(type, product) {
      const res = [];
      const walk = (i, sel) => {
        const vis = Shop.visible(type, product, sel);
        const next = vis.find(x => sel[x.option.id] == null);
        if (!next) { const p = Shop.price(type, product, sel); if (p) res.push({ sel: { ...sel }, price: p }); return; }
        for (const v of next.values) walk(i + 1, { ...sel, [next.option.id]: v.id });
      };
      walk(0, {});
      return res;
    },

    /** Лучший рабочий вариант: обязательно с `fixed` значениями, максимально похожий на текущий выбор */
    nearest(type, product, current, fixed = {}) {
      let best = null, bestScore = -1;
      for (const c of Shop.combos(type, product)) {
        if (Object.entries(fixed).some(([k, v]) => c.sel[k] !== v)) continue;
        let score = 0;
        for (const [k, v] of Object.entries(current)) if (c.sel[k] === v) score++;
        if (score > bestScore) { best = c; bestScore = score; }
      }
      return best;
    },

    /** Начальный выбор: самый дешёвый вариант */
    initial(type, product) {
      const all = Shop.combos(type, product);
      all.sort((a, b) => a.price - b.price);
      // в админке можно выбрать, что показывать на превью (например белую рамку у постера) — берём самый дешёвый такой вариант
      const pref = product.pref_values || [];
      const want = pref.length && all.find(c => pref.every(v => Object.values(c.sel).includes(v)));
      return want || all[0] || null;
    },

    /** Значение доступно, если есть хоть одна продаваемая комбинация с ним */
    availableValues(type, product) {
      const s = new Set();
      for (const c of Shop.combos(type, product)) Object.values(c.sel).forEach(v => s.add(v));
      return s;
    },

    /** Что рисовать: размер, рамка, основа */
    renderParams(type, product, sel, frames) {
      let size = null, frame = null;
      for (const { option, values } of Shop.visible(type, product, sel)) {
        const v = values.find(x => x.id === sel[option.id]);
        if (!v) continue;
        if (option.kind === 'size' && v.width_cm && v.height_cm) size = v;
        if (option.kind === 'frame' && v.frame_id) frame = frames.find(f => f.id === v.frame_id) || null;
      }
      return { base: type.base || 'canvas', size, frame };
    },
  };

  // ======================= ПРЕВЬЮ =======================
  const texCache = new Map();
  function loadImage(url) {
    if (!url) return Promise.resolve(null);
    if (texCache.has(url)) return texCache.get(url);
    const p = new Promise(res => {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = () => res(im);
      im.onerror = () => res(null);
      im.src = url;
    });
    texCache.set(url, p);
    return p;
  }

  /** Какая часть картинки попадёт на холст: обрезка вокруг главной точки кадра */
  function cropRect(iw, ih, Wcm, Hcm, crop) {
    const target = Wcm / Hcm;
    let sw = iw, sh = ih;
    if (iw / ih > target) sw = ih * target; else sh = iw / target;
    const fx = crop && crop.x != null ? +crop.x : 0.5, fy = crop && crop.y != null ? +crop.y : 0.5;
    const sx = Math.min(Math.max(fx * iw - sw / 2, 0), iw - sw);
    const sy = Math.min(Math.max(fy * ih - sh / 2, 0), ih - sh);
    return { sx, sy, sw, sh };
  }

  /** Качественное уменьшение (по умолчанию браузер делает «быстро», и мелкий узор превращается в кашу) */
  function hq(ctx) { ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; return ctx; }

  /** Уменьшение «лесенкой» по половине — резче, чем одним шагом, в любом браузере (Safari тоже) */
  const stepCache = new Map();
  function stepDown(img, scale) {
    if (scale >= 0.5) return { img, scale: 1 };
    const key = (img.src || img.width + 'x' + img.height) + '|' + Math.round(scale * 1000);
    if (stepCache.has(key)) return stepCache.get(key);
    let cur = img, w = img.width, h = img.height, sc = scale;
    while (sc < 0.5) {
      w = Math.max(1, Math.round(w / 2)); h = Math.max(1, Math.round(h / 2));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      hq(c.getContext('2d')).drawImage(cur, 0, 0, w, h);
      cur = c; sc *= 2;
    }
    const res = { img: cur, scale: cur.width / img.width };
    stepCache.set(key, res);
    return res;
  }

  /** Ориентация: размер «70×50» поворачиваем под картинку */
  function orient(size, img) {
    const a = size ? +size.width_cm : img.width, b = size ? +size.height_cm : img.height;
    const L = Math.max(a, b), S = Math.min(a, b);
    return img.width >= img.height ? [L, S] : [S, L];
  }

  /** Настоящая рамка с фото: 9 кусков. Углы как есть, стороны подгоняются по длине.
   *  Макап рамки повёрнут под ориентацию картины (вертикальный макап на горизонтальной картине — на 90°),
   *  поэтому стороны почти не растягиваются и орнамент остаётся как на фото */
  const ROT = new WeakMap();
  function rotated(img) {
    if (ROT.has(img)) return ROT.get(img);
    const c = document.createElement('canvas'); c.width = img.height; c.height = img.width;
    const x = c.getContext('2d'); x.translate(c.width, 0); x.rotate(Math.PI / 2); x.drawImage(img, 0, 0);
    c.src = (img.src || img.width + 'x' + img.height) + '#rot';   // свой ключ для кэша уменьшенных копий
    ROT.set(img, c); return c;
  }
  function drawPhotoFrame(ctx, OW, OH, fw, tex0, s0) {
    if ((OW > OH) !== (tex0.width > tex0.height) && Math.abs(OW - OH) > 1) tex0 = rotated(tex0);
    s0 = s0 || Math.round(Math.min(tex0.width, tex0.height) * 0.05);
    const st = stepDown(tex0, fw / s0), tex = st.img;
    const W = tex.width, H = tex.height;
    const s = Math.max(1, Math.min(s0 * st.scale, W / 2 - 1, H / 2 - 1));
    const d = (sx, sy, sw, sh, dx, dy, dw, dh) => ctx.drawImage(tex, sx, sy, sw, sh, dx, dy, dw, dh);
    d(0, 0, s, s, 0, 0, fw, fw);
    d(W - s, 0, s, s, OW - fw, 0, fw, fw);
    d(0, H - s, s, s, 0, OH - fw, fw, fw);
    d(W - s, H - s, s, s, OW - fw, OH - fw, fw, fw);
    d(s, 0, W - 2 * s, s, fw, 0, OW - 2 * fw, fw);
    d(s, H - s, W - 2 * s, s, fw, OH - fw, OW - 2 * fw, fw);
    d(0, s, s, H - 2 * s, 0, fw, fw, OH - 2 * fw);
    d(W - s, s, s, H - 2 * s, OW - fw, fw, fw, OH - 2 * fw);
  }

  /** Рамка-заглушка (цвет или полоса-текстура), пока нет фото настоящей */
  function drawSimpleFrame(ctx, OW, OH, fw, f, tex) {
    for (let k = 0; k < 4; k++) {
      const A = k % 2 ? OH : OW, B = k % 2 ? OW : OH;
      ctx.save();
      ctx.translate(OW / 2, OH / 2); ctx.rotate(k * Math.PI / 2);
      ctx.beginPath();
      ctx.moveTo(-A / 2, -B / 2); ctx.lineTo(A / 2, -B / 2);
      ctx.lineTo(A / 2 - fw, -B / 2 + fw); ctx.lineTo(-A / 2 + fw, -B / 2 + fw);
      ctx.closePath(); ctx.clip();
      if (tex) {
        const tw = tex.width * (fw / tex.height);
        for (let x = -A / 2; x < A / 2; x += tw) ctx.drawImage(tex, x, -B / 2, tw + 1, fw);
      } else { ctx.fillStyle = f.color || '#222'; ctx.fillRect(-A / 2, -B / 2, A, fw); }
      ctx.fillStyle = ['rgba(255,255,255,.06)', 'rgba(0,0,0,.06)', 'rgba(0,0,0,.14)', 'rgba(255,255,255,.02)'][k];
      ctx.fillRect(-A / 2, -B / 2, A, fw);
      ctx.restore();
    }
  }

  // стекло поверх постера: рисуется до рамы, рама закрывает его края
  function drawGlass(ctx, x, y, w, h, fw) {
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    // ровный отсвет сверху вниз
    let g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, 'rgba(255,255,255,0.10)'); g.addColorStop(0.4, 'rgba(255,255,255,0.025)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    // диагональный блик: две полосы с чёткими краями — так отражается окно в стекле
    g = ctx.createLinearGradient(x, y, x + w, y + h);
    [[0, 0], [0.19, 0], [0.195, 0.17], [0.27, 0.08], [0.275, 0], [0.31, 0], [0.313, 0.12], [0.34, 0.06], [0.343, 0], [1, 0]]
      .forEach(([t, a]) => g.addColorStop(t, `rgba(255,255,255,${a})`));
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    ctx.globalCompositeOperation = 'source-over';
    // тень от рамы на стекле: стекло утоплено в раму
    const d = Math.max(2, fw * 0.45);
    [[x, y, x, y + d, [x, y, w, d]], [x, y, x + d, y, [x, y, d, h]]].forEach(([x0, y0, x1, y1, r]) => {
      const sg = ctx.createLinearGradient(x0, y0, x1, y1);
      sg.addColorStop(0, 'rgba(0,0,0,0.22)'); sg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sg; ctx.fillRect(...r);
    });
    ctx.restore();
  }

  /**
   * Превью: картина + рамка + одна мягкая тень. Без нарисованных эффектов — чисто, как в мокапе.
   * Картина всегда крупная (размер показывается подписью), рисуется в полном разрешении экрана.
   * opts: {img, base, size, frame, crop}
   */
  async function render(canvas, opts) {
    const img = opts.img;
    if (!img) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    const tex = opts.frame && (opts.frame.kind === 'texture' || opts.frame.kind === 'photo') ? await loadImage(opts.frame.texture_url) : null;

    let [Wcm, Hcm] = orient(opts.size, img);
    const nomW = Wcm, nomH = Hcm;   // подписи на линейках — размер из выбора (50×70), а не расчётный 59,13…
    // постер не обрезаем и не растягиваем: длинная сторона — по размеру, короткая — по пропорции самой картинки,
    // рамка той же толщины просто становится длиннее или короче
    if (opts.base === 'poster' && img.width && img.height) {
      const L = Math.max(Wcm, Hcm), r = img.width / img.height;
      if (r >= 1) { Wcm = L; Hcm = L / r; } else { Hcm = L; Wcm = L * r; }
    }
    const f = opts.frame;
    const fcm = f ? (+f.width_cm || 0) : 0, mcm = f ? (+f.mat_cm || 0) : 0;
    const OWcm = Wcm + 2 * (fcm + mcm), OHcm = Hcm + 2 * (fcm + mcm);
    // по ширине — почти во весь экран, по высоте — с отступами под подпись размера и крестик
    // reserveCm: место под самую широкую рамку — масштаб картины не меняется при смене рамки
    const FWcm = opts.reserveCm != null ? Wcm + 2 * Math.max(opts.reserveCm, fcm + mcm) : OWcm;
    const FHcm = opts.reserveCm != null ? Hcm + 2 * Math.max(opts.reserveCm, fcm + mcm) : OHcm;
    const pxPerCm = (opts.fit ? Math.min(cw * opts.fit / FWcm, ch * opts.fit / FHcm)
                   : opts.thumb ? Math.min(cw * 0.80 / OWcm, ch * 0.80 / OHcm)
                                : Math.min(cw * 0.88 / OWcm, Math.max(ch - 120, ch * .6) / OHcm)) * dpr;   // пикселей экрана на см
    // маленький или ещё не показанный холст: рисовать нечего (раньше отрицательный размер вешал страницу)
    if (!(pxPerCm > 0) || !cw || !ch) return;

    // всё считаем сразу в пикселях экрана — без лишних пересжатий
    canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
    const ctx = hq(canvas.getContext('2d'));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const fw = Math.round(fcm * pxPerCm), mat = Math.round(mcm * pxPerCm);
    const aw = Math.round(Wcm * pxPerCm), ah = Math.round(Hcm * pxPerCm);
    const OW = aw + 2 * (fw + mat), OH = ah + 2 * (fw + mat);
    const X = Math.round((canvas.width - OW) / 2);
    const Y = Math.round(opts.thumb || opts.fit ? (canvas.height - OH) / 2 : (canvas.height - OH) / 2 + 14 * dpr);

    // мягкая тень на стене: плотная у края + широкая рассеянная
    const shadow = (color, blur, dy) => {
      ctx.save();
      ctx.shadowColor = color; ctx.shadowBlur = blur; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = dy;
      ctx.fillStyle = '#000'; ctx.fillRect(X + 2, Y + 2, OW - 4, OH - 4);
      ctx.restore();
    };
    shadow('rgba(30,22,14,0.18)', OW * 0.06, OW * 0.03);
    shadow('rgba(20,14,8,0.30)', Math.max(4, OW * 0.012), Math.max(2, OW * 0.006));

    // картина
    if (mat > 0) { ctx.fillStyle = '#f4f2ec'; ctx.fillRect(X + fw, Y + fw, OW - 2 * fw, OH - 2 * fw); }
    const cr = cropRect(img.width, img.height, Wcm, Hcm, opts.crop);
    const st = stepDown(img, aw / cr.sw), k = st.scale;
    // в раме край картины чуть заходит под багет (как четверть в настоящей раме):
    // так между картиной и рамой не бывает светлой щели, даже если у файла светлый край
    const tuck = f && fw > 0 && mat === 0 ? Math.max(1, Math.round(fw * 0.12)) : 0;
    ctx.drawImage(st.img, cr.sx * k, cr.sy * k, cr.sw * k, cr.sh * k, X + fw + mat - tuck, Y + fw + mat - tuck, aw + 2 * tuck, ah + 2 * tuck);

    // постер — под стеклом: лёгкий отсвет сверху, диагональный блик и тень от рамы на стекле
    // стекло — на всю картину, вместе с краем под багетом: иначе там, где рама на фото чуть тоньше, видна полоска без стекла
    if (opts.base === 'poster' && f && fw > 0) drawGlass(ctx, X + fw - tuck, Y + fw - tuck, OW - 2 * fw + 2 * tuck, OH - 2 * fw + 2 * tuck, fw);

    // рамка
    if (f && fw > 0) {
      ctx.save(); ctx.translate(X, Y);
      if (f.kind === 'photo' && tex) drawPhotoFrame(ctx, OW, OH, fw, tex, f.slice_px);
      else drawSimpleFrame(ctx, OW, OH, fw, f, f.kind === 'texture' ? tex : null);
      ctx.restore();
    }
    // где на холсте оказалась картина (в CSS-пикселях): нужно, чтобы ставить метки и наезжать камерой
    return { x: X / dpr, y: Y / dpr, w: OW / dpr, h: OH / dpr, frame: fw / dpr, wcm: Math.round(nomW), hcm: Math.round(nomH) };
  }

  global.Shop = Shop;
  global.Mockup = { render, loadImage, orient, cropRect };
})(window);
