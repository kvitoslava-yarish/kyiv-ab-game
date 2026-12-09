/*
 * game_budget.js — ІГРОВИЙ ШАР: бюджет балів і переведення «бал → одиниці моделі».
 *
 * ┌──────────────────────────────────────────────────────────────────────────────┐
 * │ ВСЕ, що стосується обмеження балів і шкали повзунків, живе ТУТ і в          │
 * │ параметрах game.* та factors.*.level_per_point / real_per_level (профіль). │
 * │ Ядро model/kyiv_model.js про бали нічого не знає: воно отримує лише рівні  │
 * │ сфер 0–100. Вільний режим = не викликати applyAllocation.                  │
 * └──────────────────────────────────────────────────────────────────────────────┘
 *
 * ЄДИНА ШКАЛА ГРИ (обидва режими): повзунок 0…S поділок, S = game.scale_max (зараз 10).
 *   1 бал = 1 поділка = level_per_point = 100/S пунктів внутрішньої шкали 0–100.
 *
 * Куди вносити правки:
 *   • розмір бюджету                          → game_budget_total (виводить scale_optimization/budget_size_4f.js)
 *   • кількість поділок шкали                 → game_scale_max (виводить scale_optimization/optimize_scale_4f.js)
 *     і <factor>_level_per_point = 100 / game_scale_max (пише той самий скрипт)
 *   • стеля балів на сферу                    → game_max_points_per_factor (зараз = S, тобто не обмежує)
 *   • точка відліку (звідки рахуються бали)   → game_start_scenario (назва з scenarios.*); без неї — «сьогодні»
 *   • реальні одиниці показника               → <factor>_real_unit_per_level або levelPerPointFromReal()
 *   • правила (цілі бали, заборона мінусу, як рахується витрата, обрізання 0–100)
 *                                             → функція applyAllocation нижче (блок ПРАВИЛА)
 *
 * Ланцюжок одиниць:
 *   бал = поділка ──level_per_point──► пункти шкали 0–100 ──ω_f/50──► індекс стресу ──k·s_i──► зсув порогу θ_i
 *
 * Node:    const Budget = require('./model/game_budget.js');
 * Браузер: <script src="model/kyiv_model.js"></script><script src="model/game_budget.js"></script> → window.KyivGameBudget
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./kyiv_model.js'));
  else root.KyivGameBudget = factory(root.KyivModel);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  /** Нормовані ваги активних факторів ω_f (Σ = 1). */
  function weightShares(cfg) {
    var sw = 0, out = {};
    Object.keys(cfg.factors).forEach(function (f) { if (cfg.factors[f].active) sw += cfg.factors[f].weight; });
    Object.keys(cfg.factors).forEach(function (f) { out[f] = cfg.factors[f].active && sw > 0 ? cfg.factors[f].weight / sw : 0; });
    return out;
  }

  /** Таблиця переведення 1 бала у всі проміжні одиниці — для інтерфейсу й методології. */
  function conversionTable(cfg) {
    var P = cfg.population, k = cfg.conditions.condition_effect, om = weightShares(cfg);
    var sMean = (P.sensitivity_min + P.sensitivity_max) / 2, deg = cfg.network.mean_degree;
    return Object.keys(cfg.factors).map(function (f) {
      var F = cfg.factors[f], lpp = F.level_per_point;
      var dStress = -om[f] * lpp / 50, dTh = -k * sMean * dStress;
      return {
        factor: f, active: !!F.active, weight_share: om[f],
        level_per_point: lpp,                                   // пункти шкали 0–100 за 1 бал
        stress_per_point: dStress,                              // зміна індексу стресу за 1 бал (покращення → мінус)
        threshold_shift_per_point_mean_agent: dTh,              // + до порогу агента із середньою чутливістю
        threshold_shift_per_point_range: [k * P.sensitivity_min * om[f] * lpp / 50, k * P.sensitivity_max * om[f] * lpp / 50],
        contacts_equivalent_per_point: dTh * deg,               // ≈ «додаткових знайомих із наміром» при mean_degree
        real_per_level: F.real_per_level === undefined ? null : F.real_per_level,
        real_per_point: typeof F.real_per_level === 'number' ? F.real_per_level * lpp : null
      };
    });
  }

  /**
   * Маршрут від реальних одиниць (коли №2 дасть показник):
   * шкала 0–100 = [realMin, realMax] реального показника; 1 бал = realStepPerPoint реальних одиниць.
   * Повертає { level_per_point, real_per_level }.
   */
  function levelPerPointFromReal(realStepPerPoint, realMin, realMax) {
    var span = realMax - realMin;
    if (!(span > 0)) throw new Error('realMax має бути більшим за realMin');
    return { level_per_point: 100 * realStepPerPoint / span, real_per_level: span / 100 };
  }

  /**
   * Розподіл балів гравця → конфігурація моделі.
   * allocation: { security_conditions: 3, housing_conditions: 2, ... }
   * opts.allowNegative: дозволити від'ємні бали (погіршення) — для лабораторії.
   * Повертає { ok, errors, config, spent, remaining, levels, clipped }. Якщо ok=false → config=null.
   */
  function applyAllocation(cfg, allocation, opts) {
    opts = opts || {};
    var G = cfg.game || {}, budget = G.budget_total, maxPer = G.max_points_per_factor;
    var errors = [], spent = 0, levels = {}, clipped = [], ch = {};
    if (typeof budget !== 'number') errors.push('Не задано game.budget_total');
    Object.keys(allocation || {}).forEach(function (f) {
      var pts = allocation[f], F = cfg.factors[f];
      // ---------------------------------------------------------------- ПРАВИЛА
      if (!F) { errors.push('Невідомий фактор: ' + f); return; }
      if (!F.active) { errors.push('Фактор вимкнено: ' + f); return; }
      if (!Number.isInteger(pts)) { errors.push('Бали мають бути цілими: ' + f); return; }
      if (pts < 0 && !opts.allowNegative) { errors.push('Від\'ємні бали заборонені в грі: ' + f); return; }
      if (typeof maxPer === 'number' && Math.abs(pts) > maxPer) errors.push('Перевищено максимум на фактор (' + maxPer + '): ' + f);
      if (typeof F.level_per_point !== 'number') { errors.push('Немає level_per_point: ' + f); return; }
      if (pts > usefulPoints(cfg, f)) errors.push('Сфера ' + f + ' досягне 100 раніше: корисних балів не більше ' + usefulPoints(cfg, f));
      spent += Math.abs(pts);                                            // витрата = Σ |балів|
      var raw = startLevel(cfg, f) + pts * F.level_per_point;            // бали рахуються від старту гри
      var lvl = Math.max(0, Math.min(100, raw));                         // обрізання до шкали
      // ------------------------------------------------------------ кінець ПРАВИЛ
      if (lvl !== raw) clipped.push(f);
      levels[f] = lvl; ch['factors.' + f + '.level'] = lvl;
    });
    if (typeof budget === 'number' && spent > budget) errors.push('Перевищено бюджет: ' + spent + ' > ' + budget);
    Object.keys(cfg.factors).forEach(function (f) {
      if (!(f in levels)) { levels[f] = startLevel(cfg, f); ch['factors.' + f + '.level'] = startLevel(cfg, f); }
    });
    var ok = errors.length === 0;
    return { ok: ok, errors: errors, config: ok ? M.override(cfg, ch) : null, spent: spent,
      remaining: typeof budget === 'number' ? budget - spent : null, levels: levels, clipped: clipped };
  }

  /**
   * Рівень фактора на старті гри: сценарій game.start_scenario (по сферах), інакше game.start_level (одне число),
   * інакше база («сьогодні»).
   */
  function startLevel(cfg, f) {
    var G = cfg.game || {};
    var S = G.start_scenario && cfg.scenarios && cfg.scenarios[G.start_scenario];
    if (S && typeof S[f] === 'number') return S[f];
    return typeof G.start_level === 'number' ? G.start_level : cfg.factors[f].baseline;
  }

  /**
   * Єдина шкала гри (обидва режими): 0…S поділок, S = game.scale_max; 1 бал = 1 поділка = 100/S пунктів шкали моделі.
   * Без game.scale_max — 100 (тобто шкала моделі 0–100).
   */
  function scaleMax(cfg) { var S = (cfg.game || {}).scale_max; return typeof S === 'number' && S > 0 ? S : 100; }
  function toUnits(cfg, level) { return level * scaleMax(cfg) / 100; }
  function toLevel(cfg, units) { return units * 100 / scaleMax(cfg); }

  /** Скільки балів у сферу ще мають сенс: останній бал може бути частково «обрізаний» шкалою, наступний — уже ні. */
  function usefulPoints(cfg, f) {
    var F = cfg.factors[f];
    if (!F || typeof F.level_per_point !== 'number' || F.level_per_point <= 0) return 0;
    return Math.max(0, Math.ceil((100 - startLevel(cfg, f)) / F.level_per_point - 1e-9));
  }

  /** Загальний корисний запас балів по всіх активних сферах (чи можна витратити весь бюджет). */
  function capacity(cfg) {
    var out = { per_factor: {}, total: 0 };
    var maxPer = (cfg.game || {}).max_points_per_factor;
    Object.keys(cfg.factors).forEach(function (f) {
      if (!cfg.factors[f].active) return;
      out.per_factor[f] = Math.min(usefulPoints(cfg, f), typeof maxPer === 'number' ? maxPer : Infinity);
      out.total += out.per_factor[f];
    });
    return out;
  }

  /** Конфігурація стартового сценарію гри (0 балів). */
  function startConfig(cfg) { return applyAllocation(cfg, {}).config; }

  /** n балів якомога рівніше між активними сферами (варіант «порівну» для порівняння з розподілом за вагами AUK). */
  function spreadPoints(cfg, n) {
    // по одному балу по колу, пропускаючи сфери, де корисні бали скінчилися
    var fs = Object.keys(cfg.factors).filter(function (f) { return cfg.factors[f].active; }), out = {}, left = n, moved = true;
    fs.forEach(function (f) { out[f] = 0; });
    while (left > 0 && moved) {
      moved = false;
      for (var i = 0; i < fs.length && left > 0; i++) {
        var f = fs[i], cap = Math.min(usefulPoints(cfg, f), typeof (cfg.game || {}).max_points_per_factor === 'number' ? cfg.game.max_points_per_factor : Infinity);
        if (out[f] < cap) { out[f]++; left--; moved = true; }
      }
    }
    Object.keys(out).forEach(function (f) { if (!out[f]) delete out[f]; });
    return out;
  }

  return { applyAllocation: applyAllocation, conversionTable: conversionTable, weightShares: weightShares,
    levelPerPointFromReal: levelPerPointFromReal, spreadPoints: spreadPoints, startLevel: startLevel, startConfig: startConfig,
    usefulPoints: usefulPoints, capacity: capacity, scaleMax: scaleMax, toUnits: toUnits, toLevel: toLevel };
});
