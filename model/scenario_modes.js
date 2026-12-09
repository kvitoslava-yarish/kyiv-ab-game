/*
 * scenario_modes.js — два режими задання умов сценарію. Один двигун, один результат (runScenario).
 *
 *   ОБИДВА режими стартують з ОДНІЄЇ точки відліку: сценарію game.start_scenario (за замовчуванням «осінь 2026»)
 *   або «сьогодні» (opts.start = 'today'). Різниця лише в обмеженні:
 *   ЄДИНА ШКАЛА: повзунок кожної сфери 0…S поділок (S = game.scale_max, зараз 10); 1 бал = 1 поділка.
 *   'budget'  Обмежені ресурси: ті самі повзунки, але кожна поділка вгору коштує 1 бал, а балів — game.budget_total.
 *   'free'    Вільне моделювання: будь-яке положення кожного повзунка 0…S без бюджету (хоч усе на максимум).
 *             Показує, скільки балів ця комбінація «коштувала б» від тієї самої точки відліку.
 *
 * Куди вносити правки:
 *   • правила бюджету                → model/game_budget.js
 *   • тексти перемикача й підказок   → MODE_INFO нижче (UI бере їх звідси, щоб не дублювати)
 *   • точка відліку (спільна)        → game_start_scenario у профілі або opts.start ('today' | назва сценарію)
 *
 * Node:    const Modes = require('./model/scenario_modes.js');
 * Браузер: kyiv_model.js → game_budget.js → scenario_modes.js  → window.KyivScenarioModes
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./kyiv_model.js'), require('./game_budget.js'));
  else root.KyivScenarioModes = factory(root.KyivModel, root.KyivGameBudget);
})(typeof self !== 'undefined' ? self : this, function (M, Budget) {
  'use strict';

  var MODE_INFO = {
    budget: {
      id: 'budget',
      label: 'Обмежені ресурси',
      tooltip: 'Ресурси міста скінченні: у вас є фіксований бюджет балів, і покращити все одразу неможливо. ' +
        'Кожна поділка повзунка вгору коштує 1 бал. Тут видно, як вибір між сферами впливає на поширення намірів. ' +
        'Бал — умовна одиниця, не реальні гривні.',
      input: 'allocation',
    },
    free: {
      id: 'free',
      label: 'Вільне моделювання',
      tooltip: 'Та сама точка відліку й та сама шкала, але без бюджету: будь-яке положення повзунків, хоч усе на максимум. ' +
        'Це лабораторія «а що, якби…» — щоб побачити ' +
        'межі моделі, точки перелому й роль знайомих. Такі комбінації можуть бути недосяжними в реальності; ' +
        'поруч показано, скільки балів бюджету це «коштувало б».',
      input: 'levels',
    },
  };

  /**
   * Режими реакції людей (другий перемикач, незалежний від budget/free). Числа — у профілі (regimes.<id>), тут лише тексти для UI.
   */
  var REGIME_INFO = {
    normal: {
      id: 'normal',
      label: 'Базовий сценарій',
      tooltip: 'Люди зважають на рішення знайомих так, як у середньому під час минулих криз (енергетична зима 2022, зима 2025/26). ' +
        'Відкалібровано так, щоб осінь 2026 давала близько 7% з наміром.',
    },
    panic: {
      id: 'panic',
      label: 'Гострий сценарій',
      tooltip: 'Гостра ситуація: люди значно сильніше орієнтуються на те, що вирішили знайомі (паніка). Умови ті самі — змінюється лише сила «зараження» наміром. ' +
        'Сила підібрана за верхньою межею того, що спостерігали в схожі кризи (≈10% з наміром), а не взята довільно.',
    },
  };

  /**
   * Точка відліку для обох режимів. start: 'today' — рівні «сьогодні»; назва сценарію — його рівні;
   * не задано — game.start_scenario з профілю. Повертає конфігурацію, у якій game.start_scenario вже виставлено.
   */
  function withStart(cfg, start) {
    if (start === undefined || start === null) return cfg;
    if (start === 'today') return M.override(cfg, { 'game.start_scenario': null, 'game.start_level': null });
    if (!cfg.scenarios || !cfg.scenarios[start]) throw new Error('Невідома точка відліку: ' + start);
    return M.override(cfg, { 'game.start_scenario': start });
  }

  /** Варіанти точки відліку для UI: «сьогодні» + усі сценарії профілю. */
  function startOptions(cfg) {
    return ['today'].concat(Object.keys(cfg.scenarios || {}));
  }

  /** Рівні 0–100 → положення повзунків у поділках єдиної шкали (до сотих). */
  function unitsOf(cfg, levels) {
    var out = {};
    Object.keys(levels).forEach(function (f) { out[f] = Math.round(Budget.toUnits(cfg, levels[f]) * 100) / 100; });
    return out;
  }

  /** Початкові рівні сфер — ОДНАКОВІ для обох режимів: точка відліку (mode лишено для сумісності). */
  function initialLevels(cfg, mode) {
    var out = {};
    Object.keys(cfg.factors).forEach(function (f) { out[f] = Budget.startLevel(cfg, f); });
    return out;
  }

  /**
   * Скільки балів бюджету «коштував би» набір рівнів, рахуючи від старту гри (лише покращення; погіршення — 0).
   * Дробові бали округлюються вгору на кожен фактор. within_budget: чи вмістилось би в бюджет і стелю.
   */
  function equivalentPoints(cfg, levels) {
    var G = cfg.game || {}, total = 0, perFactor = {}, overCap = [];
    Object.keys(cfg.factors).forEach(function (f) {
      var F = cfg.factors[f];
      if (!F.active || typeof F.level_per_point !== 'number') return;
      var gain = Math.max(0, (levels[f] !== undefined ? levels[f] : F.baseline) - Budget.startLevel(cfg, f));
      var pts = Math.ceil(gain / F.level_per_point - 1e-9);
      perFactor[f] = pts; total += pts;
      if (typeof G.max_points_per_factor === 'number' && pts > G.max_points_per_factor) overCap.push(f);
    });
    return { total: total, per_factor: perFactor, over_cap: overCap,
      within_budget: typeof G.budget_total === 'number' ? total <= G.budget_total && overCap.length === 0 : null };
  }

  /**
   * Перетворити вхід режиму на конфігурацію моделі.
   *   mode 'budget': input = { security_conditions: 2, ... }   (бали)
   *   mode 'free':   input = { security_conditions: 4, ... }   (положення повзунка 0…S; не вказані — точка відліку)
   *   Повертає також units — положення всіх повзунків у поділках (однаково для обох режимів).
   *   opts.start:  'today' | назва сценарію — точка відліку для обох режимів (за замовчуванням game.start_scenario)
   * Повертає { ok, errors, mode, config, levels, budget: {spent, remaining} | null, equivalent_points }.
   */
  function applyMode(cfg, mode, input, opts) {
    // opts.regime: 'normal' | 'panic' — режим реакції (λ); застосовується до конфігурації перед бюджетом/рівнями
    if (opts && opts.start !== undefined) {
      try { cfg = withStart(cfg, opts.start); } catch (e) { return { ok: false, errors: [e.message], mode: mode, config: null }; }
    }
    if (opts && opts.regime) {
      if (!REGIME_INFO[opts.regime]) return { ok: false, errors: ['Невідомий режим реакції: ' + opts.regime], mode: mode, config: null };
      cfg = M.applyRegime(cfg, opts.regime);
    }
    if (!MODE_INFO[mode]) return { ok: false, errors: ['Невідомий режим: ' + mode], mode: mode, config: null };
    if (mode === 'budget') {
      var a = Budget.applyAllocation(cfg, input || {}, opts);
      return { ok: a.ok, errors: a.errors, mode: mode, config: a.config, levels: a.levels, units: a.levels ? unitsOf(cfg, a.levels) : null, clipped: a.clipped,
        budget: { spent: a.spent, remaining: a.remaining }, equivalent_points: a.ok ? equivalentPoints(cfg, a.levels) : null };
    }
    var errors = [], levels = initialLevels(cfg, 'free'), ch = {}, S = Budget.scaleMax(cfg);
    Object.keys(input || {}).forEach(function (f) {
      var v = input[f];
      if (!cfg.factors[f]) { errors.push('Невідомий фактор: ' + f); return; }
      if (!cfg.factors[f].active) { errors.push('Фактор вимкнено: ' + f); return; }
      if (typeof v !== 'number' || !isFinite(v) || v < 0 || v > S) { errors.push('Положення повзунка має бути числом 0–' + S + ': ' + f); return; }
      levels[f] = Budget.toLevel(cfg, v);
    });
    Object.keys(levels).forEach(function (f) { ch['factors.' + f + '.level'] = levels[f]; });
    var ok = errors.length === 0;
    return { ok: ok, errors: errors, mode: mode, config: ok ? M.override(cfg, ch) : null, levels: levels, units: unitsOf(cfg, levels), clipped: [],
      budget: null, equivalent_points: ok ? equivalentPoints(cfg, levels) : null };
  }

  return { MODES: Object.keys(MODE_INFO), MODE_INFO: MODE_INFO, REGIMES: Object.keys(REGIME_INFO), REGIME_INFO: REGIME_INFO, applyMode: applyMode,
    initialLevels: initialLevels, equivalentPoints: equivalentPoints, withStart: withStart, startOptions: startOptions, unitsOf: unitsOf };
});
