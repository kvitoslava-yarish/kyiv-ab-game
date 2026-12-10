/*
 * Анкета A/B-тесту (тексти — 6_players/questionnaire.md v0.8, слово в слово).
 * Порядок: згода → частина A → [історія → вільна гра — index.html] → частина B → надсилання → розкриття.
 * Відповіді: POST JSON на KYIV_SURVEY_CONFIG.endpoint (Google Apps Script → закрита таблиця), див. apps_script/.
 * Частина A надсилається у фоні перед грою (видно відсів); частина B надсилає все разом, рядок оновлюється за session_id.
 * Проміжні відповіді — у localStorage (не губляться при перезавантаженні). Одна людина — одне проходження.
 */
(function () {
  'use strict';
  const CFG = window.KYIV_SURVEY_CONFIG || {};
  const KEY = 'kyiv_ab_survey', DONE = 'kyiv_ab_done', TEST = 'kyiv_ab_test_payloads';
  let api = null, st = null, root = null;

  // ---------- сховище
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  };
  const save = () => store.set(KEY, st);
  const now = () => new Date().toISOString();
  function rid(n) {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    return Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => abc[x % abc.length]).join('');
  }
  function shuffle(a) {
    const r = crypto.getRandomValues(new Uint32Array(a.length));
    for (let i = a.length - 1; i > 0; i--) { const j = r[i] % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- питання
  const SITUATIONS = {
    safety: 'Повітряні тривоги щодня і щоночі, разом близько 8 годин на добу',
    light: 'Світло за графіком є лише 4–5 годин на добу',
    money: 'Ваш дохід зменшився приблизно вдвічі, а ціни лишилися такими ж',
    housing: 'Ваше житло постраждало і стало непридатним для проживання',
  };
  const NA = ['na', 'Не стосується (я не живу в Києві)'], REF = ['refuse', 'Не хочу відповідати'];
  const YN = [['yes', 'так'], ['no', 'ні'], ['dont_know', 'не знаю']];

  // A1–A3, A5, блок T, S — однакові до і після гри (sfx = pre / post)
  const common = (sfx) => [
    { id: 'est_summer_' + sfx, type: 'num', min: 0, max: 1000, unit: 'з 1000',
      q: 'Уявіть <b>1000 дорослих мешканців Києва влітку 2026 року</b>. Скільки з них, на вашу думку, <b>розглядали можливість виїхати з Києва протягом найближчих 3 місяців</b> (в інше місто України чи за кордон)?' },
    { id: 'est_autumn_' + sfx, type: 'num', min: 0, max: 1000, unit: 'з 1000',
      q: 'Восени 2026 року в Києві стало значно важче: повітряні тривоги тривали в середньому <b>понад 6 годин на добу</b>, а світло за графіком вимикали в середньому на <b>8 годин на добу</b>. Скільки з тих самих 1000 людей, на вашу думку, <b>восени</b> розглядали можливість виїхати протягом 3 місяців?' },
    { id: 'mech_' + sfx, type: 'choice', q: 'Рішення людини виїхати з Києва більше залежить від…',
      opts: [['conditions', 'умов життя в місті (безпека, світло, гроші, житло)'], ['peers', 'того, що вирішують її знайомі та близькі'], ['both', 'приблизно однаково від обох'], ['dont_know', 'важко сказати']] },
    { id: 'own_threshold_' + sfx, type: 'cells', from: 0, to: 10, note: 'Необов\'язково.',
      q: 'Скільки з <b>10</b> ваших найближчих людей мали б вирішити виїхати, щоб <b>ви</b> теж серйозно задумалися про виїзд?',
      extra: [['never', 'Не задумався(-лась) би, навіть якби виїхали всі'], REF] },
    { type: 'intro', text: 'Два питання про вас особисто.' },
    { id: 'anxiety_' + sfx, type: 'cells', from: 1, to: 5, ends: ['зовсім не турбує', 'дуже турбує'],
      q: 'Наскільки вас <b>зараз</b> турбує думка про те, щоб виїхати з Києва?', extra: [NA, REF] },
    { id: 'own_prob_' + sfx, type: 'num', min: 0, max: 100, unit: '%',
      q: 'Як ви оцінюєте ймовірність, що ви <b>самі</b> розглядатимете можливість виїхати з Києва протягом найближчих 3 місяців?', extra: [NA, REF] },
    { id: 'rank_' + sfx, sfx, type: 'rank',
      q: 'Уявіть, що в Києві сталася <b>одна</b> з цих ситуацій, а все інше лишилося як зараз. Розставте їх від тієї, що <b>найсильніше</b> змусила б <b>вас</b> задуматися про виїзд (1), до тієї, що найслабше (4).',
      note: 'Торкайтеся ситуацій по черзі: перша отримає 1, друга — 2 і так далі.' },
  ];
  const PART_A = common('pre');
  const PART_B = [
    ...common('post'),
    { id: 'manip_check', type: 'cells', from: 1, to: 5, ends: ['зовсім не впливали', 'дуже сильно'],
      q: 'Наскільки сильно у грі рішення одних людей впливали на рішення їхніх знайомих?' },
    { type: 'intro', text: 'Так чи ні?' },
    { id: 'und_forecast', type: 'choice', row: true, q: 'Гра показує, скільки киян насправді виїде.', opts: YN },
    { id: 'und_intent', type: 'choice', row: true, q: 'Якщо людина має намір виїхати, вона обов\'язково переїде.', opts: YN },
    { id: 'clarity', type: 'cells', from: 1, to: 5, ends: ['зовсім незрозуміла', 'повністю зрозуміла'], q: 'Наскільки зрозумілою була гра?' },
    { id: 'trust', type: 'cells', from: 1, to: 5, ends: ['зовсім не довіряю', 'повністю довіряю'], q: 'Наскільки ви довіряєте цифрам у грі?' },
    { id: 'open_txt', type: 'text', note: 'Необов\'язково.', q: 'Що в грі було незрозумілим, неправдоподібним або вас зачепило?' },
    { type: 'intro', text: 'Про вас. Усе необов\'язкове.' },
    { id: 'age_group', type: 'choice', row: true, q: 'Вік',
      opts: [['18-19', '18–19'], ['20-21', '20–21'], ['22-24', '22–24'], ['25-34', '25–34'], ['35-44', '35–44'], ['45-59', '45–59'], ['60+', '60+'], REF] },
    { id: 'sex', type: 'choice', row: true, q: 'Стать',
      opts: [['male', 'чоловіча'], ['female', 'жіноча'], ['other', 'інше'], REF] },
    { id: 'lives_kyiv', type: 'choice', q: 'Де ви зараз живете?',
      opts: [['kyiv', 'у Києві'], ['lived_after_2022', 'не в Києві, але жив(ла) там після лютого 2022'], ['not_kyiv', 'не в Києві'], REF] },
    { id: 'ties_left', type: 'multi', note: 'Можна кілька.', q: 'Чи виїхав хтось із ваших близьких або знайомих після лютого 2022 року?',
      opts: [['abroad', 'так, за кордон'], ['ukraine', 'так, в іншу місцевість України'], ['no', 'ні'], ['dont_know', 'не знаю'], REF] },
    { id: 'consider_autumn', type: 'choice', q: 'Чи розглядали ви за останні 3 місяці (з вересня по листопад 2026 року) можливість виїхати з Києва?',
      opts: [['no', 'ні'], ['not_serious', 'думав(ла) про це, але не всерйоз'], ['serious', 'так, серйозно розглядав(ла)'], ['plan', 'мав(ла) конкретний план'], ['not_in_kyiv', 'у цей час я не жив(ла) в Києві'], REF] },
  ];

  // ---------- розмітка питань
  const radio = (name, v, label, cls) => `<label class="${cls}"><input type="radio" name="${name}" value="${esc(v)}"${st.answers[name] === v ? ' checked' : ''}><span>${label}</span></label>`;
  const extraOpts = (q) => q.extra ? `<div class="opts extra">${q.extra.map(([v, l]) => radio(q.id, v, l, 'opt')).join('')}</div>` : '';
  function qHTML(q, i) {
    if (q.type === 'intro') return `<p class="q-intro">${q.text}</p>`;
    const head = `<legend>${q.q}</legend>${q.note ? `<p class="note">${q.note}</p>` : ''}`;
    let ctl = '';
    if (q.type === 'num') {
      const v = st.answers[q.id], isNum = typeof v === 'number';
      ctl = `<div class="num"><input type="text" inputmode="numeric" autocomplete="off" pattern="[0-9]*" maxlength="4" id="${q.id}" data-num="${q.id}" data-min="${q.min}" data-max="${q.max}" value="${isNum ? v : ''}" aria-label="Число від ${q.min} до ${q.max}"><span>${q.unit}</span></div>
        <p class="err hidden" id="${q.id}_err">Введіть ціле число від ${q.min} до ${q.max}.</p>${extraOpts(q)}`;
    } else if (q.type === 'cells') {
      const cells = [];
      for (let k = q.from; k <= q.to; k++) cells.push(radio(q.id, String(k), String(k), 'cellopt'));
      ctl = `<div class="cellrow" style="--n:${q.to - q.from + 1}">${cells.join('')}</div>${q.ends ? `<div class="ends" aria-hidden="true"><span>${q.ends[0]}</span><span>${q.ends[1]}</span></div>` : ''}${extraOpts(q)}`;
    } else if (q.type === 'choice') {
      ctl = `<div class="opts${q.row ? ' row' : ''}">${q.opts.map(([v, l]) => radio(q.id, v, l, 'opt')).join('')}</div>`;
    } else if (q.type === 'multi') {
      const cur = st.answers[q.id] || [];
      ctl = `<div class="opts">${q.opts.map(([v, l]) => `<label class="opt"><input type="checkbox" name="${q.id}" value="${v}"${cur.includes(v) ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>`;
    } else if (q.type === 'text') {
      ctl = `<textarea id="${q.id}" data-text="${q.id}" maxlength="2000" rows="4">${esc(st.answers[q.id] || '')}</textarea>`;
    } else if (q.type === 'rank') {
      ctl = `<div class="rank" data-rank="${q.sfx}">${st.s_order.map((k) => `<button type="button" data-k="${k}"><i></i><span>${SITUATIONS[k]}</span></button>`).join('')}</div>
        <button type="button" class="linkbtn" data-reset="${q.sfx}">Скинути</button>`;
    }
    return `<fieldset class="q" id="q_${q.id}">${head}<div class="ctl">${ctl}</div></fieldset>`;
  }
  function paintRank(form, sfx) {
    form.querySelectorAll(`[data-rank="${sfx}"] button`).forEach((b) => {
      const r = st.answers[`rank_${b.dataset.k}_${sfx}`];
      b.classList.toggle('on', !!r); b.querySelector('i').textContent = r || '';
      b.setAttribute('aria-label', `${SITUATIONS[b.dataset.k]}${r ? `, місце ${r}` : ''}`);
    });
  }
  function bind(form) {
    form.addEventListener('change', (e) => {
      const t = e.target;
      if (t.type === 'radio') {
        st.answers[t.name] = t.value;
        const num = form.querySelector(`[data-num="${t.name}"]`);
        if (num) { num.value = ''; $err(t.name, false); }
      } else if (t.type === 'checkbox') {
        st.answers[t.name] = Array.from(form.querySelectorAll(`input[name="${t.name}"]:checked`), (x) => x.value);
      }
      save();
    });
    form.addEventListener('input', (e) => {
      const t = e.target;
      if (t.dataset.num) {
        const id = t.dataset.num, raw = t.value.trim();
        if (raw === '') { delete st.answers[id]; $err(id, false); save(); return; }
        const v = Number(raw), ok = /^\d+$/.test(raw) && v >= Number(t.dataset.min) && v <= Number(t.dataset.max);
        $err(id, !ok);
        if (ok) { st.answers[id] = v; form.querySelectorAll(`input[type="radio"][name="${id}"]`).forEach((r) => { r.checked = false; }); }
        else delete st.answers[id];
        save();
      } else if (t.dataset.text) { st.answers[t.dataset.text] = t.value.slice(0, 2000); save(); }
    });
    form.addEventListener('click', (e) => {
      const b = e.target.closest('[data-rank] button'), reset = e.target.closest('[data-reset]');
      if (b) {
        const sfx = b.closest('[data-rank]').dataset.rank, key = `rank_${b.dataset.k}_${sfx}`;
        if (st.answers[key]) return;
        st.answers[key] = Object.keys(SITUATIONS).filter((k) => st.answers[`rank_${k}_${sfx}`]).length + 1;
        save(); paintRank(form, sfx);
      } else if (reset) {
        Object.keys(SITUATIONS).forEach((k) => delete st.answers[`rank_${k}_${reset.dataset.reset}`]);
        save(); paintRank(form, reset.dataset.reset);
      }
    });
    function $err(id, on) {
      const el = form.querySelector('#' + id + '_err'); if (el) el.classList.toggle('hidden', !on);
      const inp = form.querySelector('#' + id); if (inp) inp.setAttribute('aria-invalid', on ? 'true' : 'false');
    }
  }

  // ---------- екрани
  function page(html) {
    document.body.classList.add('surveying');
    root.classList.remove('hidden');
    root.innerHTML = html;
    window.scrollTo(0, 0);
    const h = root.querySelector('h1'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
  }
  function leave() { document.body.classList.remove('surveying'); root.classList.add('hidden'); root.innerHTML = ''; window.scrollTo(0, 0); }

  function showConsent() {
    page(`<h1>Хто виїде наступним?</h1>
      <div class="prose">
        <p class="lede">Навчальна гра про те, як люди вирішують виїхати з міста.</p>
        <p>Ми студенти, які проходять курс «Соціологія» в КШЕ, і це наш навчальний проєкт. Ми хочемо перевірити, чи зрозуміла наша гра і як вона змінює уявлення людей.</p>
        <p><b>Що буде:</b> кілька коротких питань, коротка історія в грі (≈2 хвилини), можна самим змінювати умови в місті, потім ще кілька питань. Разом ≈10–12 хвилин.</p>
        <p><b>Добровільність:</b> будь-яке питання можна пропустити, а участь можна припинити будь-коли, просто закривши сторінку.</p>
        <p><b>Анонімність:</b> ми не питаємо імені, e-mail чи контактів і не зберігаємо IP-адресу. Відповіді бачить лише команда проєкту; у звіті будуть лише узагальнені результати.</p>
        <p><b>Тема:</b> у грі й питаннях йдеться про війну, повітряні тривоги та виїзд людей. Якщо стане неприємно, просто закрийте сторінку.</p>
        <p><b>Про гру:</b> у грі є кілька варіантів моделі. Який варіант ви грали, ми розкажемо наприкінці.</p>
        <p><b>Хто ми:</b> ${esc(CFG.authors || '')} — студенти Київської школи економіки. Гра й дослідження — груповий проєкт курсу «Соціологія» (викладач — ${esc(CFG.teacher || '')}).</p>
        <p><b>Контакти:</b> <a href="mailto:${esc(CFG.team_contact || '')}">${esc(CFG.team_contact || '')}</a></p>
      </div>
      <label class="consent"><input type="checkbox" id="agree"><span>Мені виповнилося 18 років, і я погоджуюся взяти участь.</span></label>
      <div class="submit"><button class="btn main" id="goA" disabled>Почати</button></div>`);
    const agree = document.getElementById('agree'), go = document.getElementById('goA');
    agree.onchange = () => { go.disabled = !agree.checked; };
    go.onclick = () => {
      st.consent = true; st.ts_start = st.ts_start || now(); st.stage = 'A'; save();
      api.log('consent'); showPart('A');
    };
  }

  function showPart(part) {
    const qs = part === 'A' ? PART_A : PART_B;
    const intro = part === 'A'
      ? 'Спершу кілька коротких питань, потім коротка історія в грі (≈2 хвилини), після неї можна самим змінювати умови в місті, а наприкінці ще кілька питань. Правильних чи неправильних відповідей тут немає: нас цікавить саме ваша думка. Будь-яке питання можна пропустити.'
      : 'Дякуємо за гру! Ще кілька питань. Деякі з них ви вже бачили: відповідайте так, як думаєте <b>зараз</b>, не намагаючись згадати попередню відповідь.';
    page(`<p class="part">Питання, частина ${part === 'A' ? '1' : '2'} з 2</p>
      <h1>${part === 'A' ? 'Перед грою' : 'Після гри'}</h1>
      <p class="lede">${intro}</p>
      <form id="qform" novalidate>${qs.map(qHTML).join('')}
        <div class="submit">
          <p class="err hidden" id="sendErr" role="alert"></p>
          <button type="submit" class="btn main" id="sendBtn">${part === 'A' ? 'Перейти до гри' : 'Надіслати відповіді'}</button>
          ${part === 'A' ? '<p class="note">Повернутися до цих питань після початку гри не можна.</p>' : ''}
        </div>
      </form>`);
    const form = document.getElementById('qform');
    bind(form); paintRank(form, part === 'A' ? 'pre' : 'post');
    form.onsubmit = (e) => { e.preventDefault(); part === 'A' ? finishA() : finishB(); };
  }

  function finishA() {
    st.stage = 'game'; st.ts_game_start = now(); save();
    api.log('part_a_done');
    send('A').catch(() => {});   // у фоні: якщо не вдалося, усе піде разом із частиною B
    leave(); api.playStory();
  }

  function onPlayEnd() {
    const ev = api.SESSION.events, tOf = (name) => (ev.find((x) => x.e === name) || {}).t;
    const story = tOf('summary'), playStart = tOf('play');
    const moves = ev.filter((x) => x.e.startsWith('play_set'));
    if (story) st.ts_story_end = new Date(story).toISOString();
    st.ts_game_end = now();
    if (playStart) st.play_seconds = Math.round((Date.now() - playStart) / 1000);
    st.play_moves = moves.length;
    if (moves.length) st.play_last = moves[moves.length - 1].e.slice('play_set '.length);
    st.stage = 'B'; save();
    showPart('B');
  }

  async function finishB() {
    const btn = document.getElementById('sendBtn'), err = document.getElementById('sendErr');
    btn.disabled = true; btn.textContent = 'Надсилаємо…'; err.classList.add('hidden');
    st.ts_submit = now(); st.completed_b = 'yes'; save();
    try {
      await send('B');
      st.stage = 'done'; save(); store.set(DONE, { at: st.ts_submit });
      api.log('part_b_sent'); showReveal();
    } catch (e) {
      st.completed_b = ''; save();
      btn.disabled = false; btn.textContent = 'Спробувати ще раз';
      err.textContent = 'Не вдалося надіслати відповіді. Перевірте інтернет і натисніть «Спробувати ще раз»: усі відповіді збережено на цьому пристрої.';
      err.classList.remove('hidden');
    }
  }

  function showReveal() {
    const arms = api.versions.arms, mine = arms[api.ARM], other = arms[api.ARM === 'A' ? 'B' : 'A'];
    const per1000 = (a) => Math.round(a.autumn_pct * 10);
    page(`<h1>Дякуємо!</h1>
      <div class="prose">
        <p>Влітку 2026 року, за опитуванням IOM, переїзд протягом 3 місяців розглядали <b>30 з 1000</b> киян (серед ВПО — 70 з 1000). Даних за осінь ще немає.</p>
        <p>У грі є дві версії міста. Ви грали версію <b>«${esc(mine.label)}»</b>. У вашій версії восени виїзд розглядали <b>${per1000(mine)} з 1000</b>, в іншій було б <b>${per1000(other)} з 1000</b>. Ми не знаємо, яка з них ближча до правди: саме це й досліджуємо. Гра — модель, а не прогноз.</p>
        <p>Якщо гра чи питання викликали тривогу, можна безкоштовно поговорити з психологом:</p>
        ${CFG.support_html || ''}
        <p>Питання про дослідження: <a href="mailto:${esc(CFG.team_contact || '')}">${esc(CFG.team_contact || '')}</a>.</p>
        <p class="credits">Гру й дослідження зроблено в межах групового проєкту курсу «Соціологія» в Київській школі економіки (викладач — ${esc(CFG.teacher || '')}). Автори: ${esc(CFG.authors || '')}.</p>
      </div>
      ${CFG.endpoint ? '' : '<p class="testmode">Тестовий режим: адресу для відповідей не задано (survey_config.js), відповіді лишилися в цьому браузері.</p>'}`);
  }

  // ---------- надсилання
  function payload(part) {
    const p = {
      session_id: st.sid, version: CFG.questionnaire_version || '', part,
      arm: api.ARM, seed: api.versions.seed, s_order: st.s_order.join(','),
      completed_b: st.completed_b || 'no',
      ts_start: st.ts_start || '', ts_game_start: st.ts_game_start || '', ts_story_end: st.ts_story_end || '',
      ts_game_end: st.ts_game_end || '', ts_submit: st.ts_submit || '',
      play_seconds: st.play_seconds ?? '', play_moves: st.play_moves ?? '', play_last: st.play_last || '',
    };
    for (const [k, v] of Object.entries(st.answers)) p[k] = Array.isArray(v) ? v.join(';') : v;
    return p;
  }
  async function send(part) {
    const body = payload(part);
    if (!CFG.endpoint) {   // тестовий режим
      const all = store.get(TEST) || []; all.push(body); store.set(TEST, all);
      console.info('[анкета, тестовий режим] частина', part, body);
      return { ok: true, test: true };
    }
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 20000);
    try {
      // text/plain — «простий» запит без CORS preflight, який Apps Script не підтримує
      const res = await fetch(CFG.endpoint, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), signal: ctl.signal });
      const out = await res.json();
      if (!out || !out.ok) throw new Error((out && out.error) || 'bad response');
      if (part === 'A') { st.sent_a = true; save(); }
      return out;
    } finally { clearTimeout(timer); }
  }

  // ---------- запуск
  // Повертає true, якщо анкета взяла керування першим екраном.
  function init(a) {
    api = a; root = document.getElementById('survey');
    const p = a.params;
    if (a.DEBUG && p.get('reset') === '1') { store.del(KEY); store.del(DONE); store.del(TEST); }
    if (p.get('survey') === '0' || (a.DEBUG && p.get('at'))) return false;
    if (store.get(DONE)) return false;   // уже взяв(ла) участь: лише гра, без анкети
    st = store.get(KEY);
    if (!st || st.arm !== a.ARM) {
      st = { sid: rid(12), arm: a.ARM, stage: 'consent', answers: {}, s_order: shuffle(Object.keys(SITUATIONS)) };
      save();
    }
    window.KYIV_AB_HOOKS = Object.assign(window.KYIV_AB_HOOKS || {}, { onPlayEnd });
    if (st.stage === 'consent') showConsent();
    else if (st.stage === 'A') showPart('A');
    else if (st.stage === 'game') { leave(); return false; }   // перезавантаження під час гри: гра спочатку, без частини A
    else if (st.stage === 'B') showPart('B');
    return true;
  }

  window.KyivSurvey = { init, testPayloads: () => store.get(TEST) || [] };
})();
