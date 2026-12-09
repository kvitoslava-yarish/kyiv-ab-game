/*
 * kyiv_model.js — ядро порогової моделі «Хто виїде наступним?» (напрям №4).
 *
 * Один і той самий файл працює:
 *   - у Node:    const M = require('./model/kyiv_model.js');
 *   - у браузері: <script src="model/kyiv_model.js"></script>  →  window.KyivModel
 *
 * Модуль НЕ містить жодного числа-параметра. Усі значення приходять із конфігурації,
 * яку будує buildConfig(catalog, demo) з parameter_catalog_v1.json + профілю (parameters_kyiv2026_4f.json).
 *
 * Механізм (Granovetter 1978, адаптовано до НАМІРІВ):
 *   поріг агента  θ_i = t_i + ties_i·δ_ties + support_i·δ_support − k·s_i·stress
 *   t_i = threshold_mean + threshold_sd · z_i,  z_i ~ N(0,1) фіксовані для population_seed
 *   stress = Σ_j w_j · (baseline_j − level_j) / 50   (лише активні фактори; Σw = 1)
 *   θ_i ≤ 0  → початковий намір (без впливу знайомих, раунд 0)
 *   інакше намір, коли  λ·[(1−g)·частка_знайомих + g·частка_всіх] ≥ θ_i
 *   Раунди синхронні; намір незворотний у межах одного прогону (технічне припущення, spec §2.2.4).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KyivModel = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MODEL_VERSION = '0.1.0';

  // ------------------------------------------------------------------ RNG
  function mulberry32(seed) {
    var a = seed | 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // окремий потік для кожної мети, щоб зміна мережі не міняла агентів і навпаки
  function streamSeed(seed, salt) {
    var h = (seed ^ 0x9E3779B9) | 0;
    for (var i = 0; i < salt.length; i++) h = Math.imul(h ^ salt.charCodeAt(i), 0x01000193);
    return h | 0;
  }
  function gaussFactory(rnd) {
    return function () {
      var u = 0, v = 0;
      while (u === 0) u = rnd();
      while (v === 0) v = rnd();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };
  }

  // ------------------------------------------------------- параметри / конфіг
  var USABLE_STATUS = { verified: 1, candidate: 1, assumption: 1 };

  function setPath(obj, path, value) {
    var parts = path.split('.'), o = obj;
    for (var i = 0; i < parts.length - 1; i++) { if (!(parts[i] in o)) o[parts[i]] = {}; o = o[parts[i]]; }
    o[parts[parts.length - 1]] = value;
  }
  function getPath(obj, path) {
    var parts = path.split('.'), o = obj;
    for (var i = 0; i < parts.length; i++) { if (o == null) return undefined; o = o[parts[i]]; }
    return o;
  }

  /**
   * Злиття каталогу і демо-файлу за parameter_id.
   * Каталог перемагає, якщо value != null і статус verified/candidate/assumption.
   * Статус 'excluded' у каталозі вимикає фактор/параметр.
   * Повертає { config, provenance, assumption_flags, source_refs, warnings }.
   */
  function buildConfig(catalog, demo) {
    var byId = {}, order = [], warnings = [];
    function add(p, file) {
      if (!byId[p.parameter_id]) { byId[p.parameter_id] = {}; order.push(p.parameter_id); }
      byId[p.parameter_id][file] = p;
    }
    (demo && demo.parameters || []).forEach(function (p) { add(p, 'demo'); });
    (catalog && catalog.parameters || []).forEach(function (p) { add(p, 'catalog'); });

    var config = { model_version: MODEL_VERSION, factors: {} }, provenance = {}, flags = [], refs = {};
    order.forEach(function (id) {
      var c = byId[id].catalog, d = byId[id].demo, use = null, chosen = null, file = null;
      if (c && c.status === 'excluded') {
        use = c.simulation_use || (d && d.simulation_use);
        if (use && use.indexOf('factors.') === 0) {
          setPath(config, use.split('.').slice(0, 2).join('.') + '.active', false);
        }
        provenance[id] = { file: 'catalog', status: 'excluded', simulation_use: use };
        return;
      }
      if (c && c.value !== null && c.value !== undefined && USABLE_STATUS[c.status]) { chosen = c; file = 'catalog'; }
      else if (d && d.value !== null && d.value !== undefined && USABLE_STATUS[d.status]) { chosen = d; file = 'demo'; }
      use = (c && c.simulation_use) || (d && d.simulation_use);
      if (!chosen || !use) return; // напр. migration_intention (outcome) — у механізмі не використовується
      setPath(config, use, chosen.value);
      provenance[use] = { parameter_id: id, file: file, status: chosen.status, evidence_kind: chosen.evidence_kind,
        source_ids: chosen.source_ids || [], value: chosen.value, scenario_bounds: chosen.scenario_bounds || null };
      if (chosen.status === 'assumption') flags.push(use);
      (chosen.source_ids || []).forEach(function (s) { refs[s] = 1; });
    });
    // фактори: active за замовчуванням true, якщо задано level і weight
    Object.keys(config.factors).forEach(function (f) {
      var F = config.factors[f];
      if (F.active === undefined) F.active = true;
      if (F.active && (typeof F.level !== 'number' || typeof F.weight !== 'number' || typeof F.baseline !== 'number')) {
        warnings.push('Фактор ' + f + ' без level/baseline/weight — вимкнено');
        F.active = false;
      }
    });
    validateConfig(config).forEach(function (w) { warnings.push(w); });
    return { config: config, provenance: provenance, assumption_flags: flags.sort(),
      source_refs: Object.keys(refs).sort(), warnings: warnings };
  }

  var REQUIRED = ['population.n', 'population.threshold_mean', 'population.threshold_sd',
    'population.sensitivity_min', 'population.sensitivity_max', 'conditions.condition_effect',
    'behaviour.peer_strength', 'behaviour.global_share', 'behaviour.round_limit',
    'network.type', 'network.mean_degree', 'seeds.population_seed', 'seeds.network_seed'];
  function validateConfig(cfg) {
    var out = [];
    REQUIRED.forEach(function (p) { if (getPath(cfg, p) === undefined) out.push('Відсутній параметр ' + p); });
    return out;
  }

  /** Глибока копія + перезапис шляхів: override(cfg, {'behaviour.peer_strength': 0}) */
  function override(cfg, changes) {
    var c = JSON.parse(JSON.stringify(cfg));
    Object.keys(changes || {}).forEach(function (k) { setPath(c, k, changes[k]); });
    return c;
  }
  /** Усі активні фактори на один рівень (зручно для сценаріїв «умови загалом»). */
  /**
   * Сценарій = рівні сфер (cfg.scenarios.<назва>.<сфера>). Сфери, яких немає в сценарії, лишаються як є.
   * applyScenario(cfg, 'autumn_2026') → конфігурація з рівнями осені 2026.
   */
  function applyScenario(cfg, name) {
    var S = cfg.scenarios && cfg.scenarios[name];
    if (!S) throw new Error('Невідомий сценарій: ' + name);
    var ch = {};
    Object.keys(S).forEach(function (f) { if (cfg.factors[f]) ch['factors.' + f + '.level'] = S[f]; });
    return override(cfg, ch);
  }

  /**
   * Режим реакції людей (cfg.regimes.<назва>.peer_strength_multiplier): «звичайний» (normal, ×1) чи «панічний» (panic, ×m).
   * Змінює ЛИШЕ силу впливу знайомих λ: у паніці люди сильніше орієнтуються на рішення знайомих. Пороги, умови, k — ті самі.
   * Ідемпотентно: λ рахується від «звичайного» значення, тож applyRegime(applyRegime(c,'panic'),'panic') = applyRegime(c,'panic').
   */
  function applyRegime(cfg, name) {
    var R = cfg.regimes && cfg.regimes[name];
    if (!R && name !== 'normal') throw new Error('Невідомий режим реакції: ' + name);
    var m = R && typeof R.peer_strength_multiplier === 'number' ? R.peer_strength_multiplier : 1;
    if (!(m >= 0) || !isFinite(m)) throw new Error('Множник λ має бути числом ≥ 0: ' + name);
    var lam0 = typeof cfg.behaviour.peer_strength_normal === 'number' ? cfg.behaviour.peer_strength_normal : cfg.behaviour.peer_strength;
    var ch = { 'behaviour.peer_strength_normal': lam0, 'behaviour.peer_strength': lam0 * m, regime: name };
    return override(cfg, ch);
  }

  /** Проміжний стан між «сьогодні» (t = 0) і сценарієм (t = 1); t > 1 — сильніше за сценарій. */
  function interpolateScenario(cfg, name, t) {
    var S = cfg.scenarios && cfg.scenarios[name];
    if (!S) throw new Error('Невідомий сценарій: ' + name);
    var ch = {};
    Object.keys(cfg.factors).forEach(function (f) {
      var b = cfg.factors[f].baseline, target = typeof S[f] === 'number' ? S[f] : b;
      ch['factors.' + f + '.level'] = b + t * (target - b);
    });
    return override(cfg, ch);
  }

  function setAllFactorLevels(cfg, level) {
    var ch = {};
    Object.keys(cfg.factors).forEach(function (f) { ch['factors.' + f + '.level'] = level; });
    return override(cfg, ch);
  }

  // ---------------------------------------------------------------- мережі
  function emptyAdj(n) { var a = new Array(n); for (var i = 0; i < n; i++) a[i] = []; return a; }
  function makeEdgeAdder(adj) {
    var seen = new Set();
    return {
      add: function (a, b) {
        if (a === b) return false;
        var key = a < b ? a * 1e7 + b : b * 1e7 + a;
        if (seen.has(key)) return false;
        seen.add(key); adj[a].push(b); adj[b].push(a); return true;
      },
      has: function (a, b) { return seen.has(a < b ? a * 1e7 + b : b * 1e7 + a); },
      count: function () { return seen.size; }
    };
  }
  function finalize(type, n, adj, extra) {
    // CSR для швидкого прогону
    var deg = new Int32Array(n), off = new Int32Array(n + 1), m2 = 0;
    for (var i = 0; i < n; i++) { deg[i] = adj[i].length; m2 += deg[i]; }
    for (i = 0; i < n; i++) off[i + 1] = off[i] + deg[i];
    var nbr = new Int32Array(m2);
    for (i = 0; i < n; i++) for (var k = 0; k < deg[i]; k++) nbr[off[i] + k] = adj[i][k];
    var net = { type: type, n: n, adj: adj, offsets: off, neighbors: nbr, degree: deg, edges: m2 / 2 };
    for (var key in extra || {}) net[key] = extra[key];
    return net;
  }

  /** Кола/кластери: групи розміру cluster_size; частка between_share зв'язків — між групами. */
  function clusters(n, k, clusterSize, betweenShare, seed) {
    var rnd = mulberry32(streamSeed(seed, 'net-clusters')), adj = emptyAdj(n), E = makeEdgeAdder(adj);
    var g = Math.max(1, Math.round(n / clusterSize)), group = new Int32Array(n);
    for (var i = 0; i < n; i++) group[i] = Math.min(g - 1, Math.floor(i * g / n));
    var target = Math.round(n * k / 2), between = Math.round(target * betweenShare), within = target - between;
    var members = []; for (var q = 0; q < g; q++) members.push([]);
    for (i = 0; i < n; i++) members[group[i]].push(i);
    var guard = 0;
    while (E.count() < within && guard++ < target * 50) {
      var a = Math.floor(rnd() * n), M = members[group[a]];
      E.add(a, M[Math.floor(rnd() * M.length)]);
    }
    guard = 0;
    while (E.count() < target && guard++ < target * 50) {
      var x = Math.floor(rnd() * n), y = Math.floor(rnd() * n);
      if (group[x] !== group[y]) E.add(x, y);
    }
    return finalize('clusters', n, adj, { group: group, groups: g });
  }

  /** Small-world (Watts–Strogatz): кільце з k сусідами, кожне ребро переписується з імовірністю p. */
  function smallWorld(n, k, p, seed) {
    var rnd = mulberry32(streamSeed(seed, 'net-ws')), adj = emptyAdj(n), E = makeEdgeAdder(adj);
    var half = Math.max(1, Math.round(k / 2)), lattice = [];
    for (var i = 0; i < n; i++) for (var j = 1; j <= half; j++) lattice.push([i, (i + j) % n]);
    lattice.forEach(function (e) {
      var a = e[0], b = e[1];
      if (rnd() < p) {
        for (var t = 0; t < 100; t++) { var c = Math.floor(rnd() * n); if (c !== a && !E.has(a, c)) { b = c; break; } }
      }
      if (!E.add(a, b)) E.add(e[0], e[1]);
    });
    return finalize('small_world', n, adj, {});
  }

  /** Випадкова (Erdős–Rényi G(n, M)): рівно M = n·k/2 ребер. */
  function random(n, k, seed) {
    var rnd = mulberry32(streamSeed(seed, 'net-er')), adj = emptyAdj(n), E = makeEdgeAdder(adj);
    var M = Math.round(n * k / 2), guard = 0;
    while (E.count() < M && guard++ < M * 50) E.add(Math.floor(rnd() * n), Math.floor(rnd() * n));
    return finalize('random', n, adj, {});
  }

  /** З хабами (Barabási–Albert): кожен новий вузол приєднується до m = k/2 вузлів пропорційно ступеню. */
  function scaleFree(n, k, seed) {
    var rnd = mulberry32(streamSeed(seed, 'net-ba')), adj = emptyAdj(n), E = makeEdgeAdder(adj);
    var m = Math.max(1, Math.round(k / 2)), pool = [];
    for (var i = 0; i <= m && i < n; i++) for (var j = 0; j < i; j++) { E.add(i, j); pool.push(i, j); }
    for (i = m + 1; i < n; i++) {
      var chosen = new Set(), guard = 0;
      while (chosen.size < m && guard++ < 1000) chosen.add(pool[Math.floor(rnd() * pool.length)]);
      chosen.forEach(function (t) { if (E.add(i, t)) pool.push(i, t); });
    }
    return finalize('scale_free', n, adj, {});
  }

  /** Рандомізація зі збереженням ступенів (double-edge swap) — контроль для H2. */
  function rewireDegreePreserving(net, seed, swapsPerEdge) {
    var rnd = mulberry32(streamSeed(seed, 'net-rewire')), n = net.n, edges = [];
    for (var i = 0; i < n; i++) for (var q = 0; q < net.adj[i].length; q++) { var j = net.adj[i][q]; if (j > i) edges.push([i, j]); }
    var key = function (a, b) { return a < b ? a * 1e7 + b : b * 1e7 + a; };
    var set = new Set(edges.map(function (e) { return key(e[0], e[1]); }));
    var swaps = Math.round((swapsPerEdge || 10) * edges.length);
    for (var s = 0; s < swaps; s++) {
      var x = Math.floor(rnd() * edges.length), y = Math.floor(rnd() * edges.length);
      if (x === y) continue;
      var a = edges[x][0], b = edges[x][1], c = edges[y][0], d = edges[y][1];
      if (rnd() < 0.5) { var tmp = c; c = d; d = tmp; }
      if (a === d || c === b || a === c || b === d) continue;
      if (set.has(key(a, d)) || set.has(key(c, b))) continue;
      set.delete(key(a, b)); set.delete(key(c, d)); set.add(key(a, d)); set.add(key(c, b));
      edges[x] = [a, d]; edges[y] = [c, b];
    }
    var adj = emptyAdj(n);
    edges.forEach(function (e) { adj[e[0]].push(e[1]); adj[e[1]].push(e[0]); });
    return finalize(net.type + '_rewired', n, adj, {});
  }

  function buildNetwork(cfg) {
    var N = cfg.network, n = cfg.population.n, k = N.mean_degree, seed = cfg.seeds.network_seed;
    switch (N.type) {
      case 'clusters': return clusters(n, k, N.cluster_size, N.between_share, seed);
      case 'small_world': return smallWorld(n, k, N.rewire_p, seed);
      case 'random': return random(n, k, seed);
      case 'scale_free': return scaleFree(n, k, seed);
      default: throw new Error('Невідомий тип мережі: ' + N.type);
    }
  }

  /** Метрики мережі для звіту: середній ступінь, макс. ступінь, коефіцієнт кластеризації. */
  function networkStats(net) {
    var n = net.n, sumC = 0, maxDeg = 0;
    for (var i = 0; i < n; i++) {
      var nb = net.adj[i], d = nb.length; if (d > maxDeg) maxDeg = d;
      if (d < 2) continue;
      var s = new Set(nb), links = 0;
      for (var a = 0; a < d; a++) { var na = net.adj[nb[a]]; for (var b = 0; b < na.length; b++) if (s.has(na[b])) links++; }
      sumC += (links / 2) / (d * (d - 1) / 2);
    }
    return { mean_degree: 2 * net.edges / n, max_degree: maxDeg, clustering: sumC / n, edges: net.edges };
  }

  // ------------------------------------------------------------- популяція
  /** Агенти: z_i (ранг порогу), чутливість s_i, наявність близьких за кордоном. Залежить лише від population_seed і n. */
  function buildPopulation(cfg) {
    var P = cfg.population, n = P.n, rnd = mulberry32(streamSeed(cfg.seeds.population_seed, 'pop'));
    var gauss = gaussFactory(rnd), z = new Float64Array(n), sens = new Float64Array(n), ties = new Uint8Array(n);
    var tiesShare = typeof P.ties_share === 'number' ? P.ties_share : 0;
    for (var i = 0; i < n; i++) {
      z[i] = gauss();
      sens[i] = P.sensitivity_min + (P.sensitivity_max - P.sensitivity_min) * rnd();
      ties[i] = rnd() < tiesShare ? 1 : 0;
    }
    // Групи умов (опційно): частини населення з іншими рівнями факторів (напр. орендарі, пошкоджене житло).
    // Окремий RNG-потік → без груп агенти ідентичні попереднім версіям. Розподіл точний за частками.
    var groups = P.exposure_groups, group = null;
    if (Array.isArray(groups) && groups.length) {
      group = new Int16Array(n);
      var order = [], r2 = mulberry32(streamSeed(cfg.seeds.population_seed, 'pop-groups'));
      for (i = 0; i < n; i++) order.push(i);
      for (i = n - 1; i > 0; i--) { var j = Math.floor(r2() * (i + 1)), t = order[i]; order[i] = order[j]; order[j] = t; }
      var tot = groups.reduce(function (a, g) { return a + g.share; }, 0), pos = 0, acc = 0;
      groups.forEach(function (g, gi) {
        acc += g.share / tot;
        var end = gi === groups.length - 1 ? n : Math.round(acc * n);
        for (; pos < end; pos++) group[order[pos]] = gi;
      });
    }
    return { n: n, z: z, sens: sens, ties: ties, group: group, population_seed: cfg.seeds.population_seed };
  }

  /**
   * Індекс стресу. offsets (опційно) — зсуви рівнів факторів для групи умов відносно сценарію.
   * stress = Σ ω_f · (baseline_f − (level_f + offset_f)) / 50
   */
  function stressIndex(cfg, offsets) {
    var sw = 0, s = 0, active = [];
    Object.keys(cfg.factors).forEach(function (f) {
      var F = cfg.factors[f]; if (!F.active) return;
      sw += F.weight; active.push(f);
    });
    if (sw <= 0) return { stress: 0, active: active };
    active.forEach(function (f) {
      var F = cfg.factors[f], off = offsets && typeof offsets[f] === 'number' ? offsets[f] : 0;
      s += (F.weight / sw) * (F.baseline - (F.level + off)) / 50;
    });
    return { stress: s, active: active };
  }

  function thresholds(cfg, pop, supported) {
    var P = cfg.population, k = cfg.conditions.condition_effect;
    var groups = pop.group && P.exposure_groups ? P.exposure_groups : null;
    var stG = groups ? groups.map(function (g) { return stressIndex(cfg, g.offsets).stress; }) : null;
    var st = stressIndex(cfg).stress;
    var dTies = typeof P.ties_threshold_shift === 'number' ? P.ties_threshold_shift : 0;
    var dSup = cfg.behaviour.support_threshold_shift || 0;
    var th = new Float64Array(pop.n);
    for (var i = 0; i < pop.n; i++) {
      var sti = stG ? stG[pop.group[i]] : st;
      th[i] = P.threshold_mean + P.threshold_sd * pop.z[i] + pop.ties[i] * dTies - k * pop.sens[i] * sti
        + (supported && supported.has(i) ? dSup : 0);
    }
    return th;
  }

  /** Частка намірів у кожній групі умов (для калібрування ваг за груповими цілями). */
  function sharesByExposureGroup(res, pop, cfg) {
    var G = cfg.population.exposure_groups || [], cnt = G.map(function () { return 0; }), on = cnt.slice();
    for (var i = 0; i < pop.n; i++) { var g = pop.group[i]; cnt[g]++; if (res.intent_round[i] >= 0) on[g]++; }
    return G.map(function (g, gi) { return { id: g.id, n: cnt[gi], share: cnt[gi] ? on[gi] / cnt[gi] : null }; });
  }

  // ------------------------------------------------------------- симуляція
  /**
   * Низькорівневий прогін на ГОТОВИХ популяції та мережі (для зіставних сценаріїв).
   * opts: { supported:Set, peer_strength:number (перезапис), trace:boolean }
   */
  function simulate(cfg, pop, net, opts) {
    opts = opts || {};
    if (pop.n !== net.n) throw new Error('Популяція і мережа різного розміру');
    var n = pop.n, th = thresholds(cfg, pop, opts.supported);
    var lam = opts.peer_strength !== undefined ? opts.peer_strength : cfg.behaviour.peer_strength;
    var g = cfg.behaviour.global_share, limit = cfg.behaviour.round_limit;
    var act = new Uint8Array(n), round = new Int32Array(n).fill(-1), byRound = [], count = 0;
    for (var i = 0; i < n; i++) if (th[i] <= 0) { act[i] = 1; round[i] = 0; count++; }
    byRound.push(count);
    var initial = count, converged = false, r = 0;
    var off = net.offsets, nb = net.neighbors, add = new Int32Array(n);
    if (lam > 0) {
      while (true) {
        if (r >= limit) break;               // ліміт ≠ рівновага: converged лишається false
        var na = 0, glob = count / n;
        for (i = 0; i < n; i++) {
          if (act[i]) continue;
          var d = off[i + 1] - off[i], c = 0;
          for (var q = off[i]; q < off[i + 1]; q++) c += act[nb[q]];
          var expo = lam * ((1 - g) * (d ? c / d : 0) + g * glob);
          if (expo > 0 && expo >= th[i]) add[na++] = i;
        }
        if (na === 0) { converged = true; break; }
        r++;
        for (q = 0; q < na; q++) { act[add[q]] = 1; round[add[q]] = r; }
        count += na; byRound.push(na);
      }
    } else converged = true;                 // без соцвпливу нових раундів немає за визначенням
    var res = {
      initial_intent_count: initial, initial_intent_share: initial / n,
      new_intents_by_round: byRound.slice(1), rounds: byRound.length - 1,
      final_intent_count: count, final_intent_share: count / n,
      cascade_additional_count: count - initial, converged: converged, round_limit_hit: !converged,
      intent_round: round
    };
    if (opts.trace) {
      res.agent_trace = [];
      for (i = 0; i < n; i++) res.agent_trace.push({
        agent: i, threshold: th[i], ties_abroad: !!pop.ties[i], degree: off[i + 1] - off[i],
        state: round[i] < 0 ? 'no_intent' : round[i] === 0 ? 'initial_conditions' : 'social_round',
        round: round[i] < 0 ? null : round[i],
        rule: round[i] < 0 ? 'поріг не досягнуто' : round[i] === 0 ? 'θ ≤ 0 за заданих умов' : 'вплив знайомих ≥ θ'
      });
    }
    return res;
  }

  function groupShares(res, pop) {
    var y = 0, ny = 0, x = 0, nx = 0;
    for (var i = 0; i < pop.n; i++) {
      var on = res.intent_round[i] >= 0 ? 1 : 0;
      if (pop.ties[i]) { ny++; y += on; } else { nx++; x += on; }
    }
    return { ties_yes: ny ? y / ny : null, ties_no: nx ? x / nx : null, n_ties_yes: ny, n_ties_no: nx };
  }

  /**
   * Повний сценарій за специфікацією §2.3: основний прогін + контроль без соцвпливу + базовий сценарій,
   * усі на ОДНИХ І ТИХ САМИХ популяції та мережі.
   * built: результат buildConfig (для assumption_flags/source_refs) або просто {config}.
   * opts: { supported, trace, baselineConfig, pop, net }
   */
  function runScenario(built, opts) {
    opts = opts || {};
    var cfg = built.config || built;
    var pop = opts.pop || buildPopulation(cfg), net = opts.net || buildNetwork(cfg);
    var main = simulate(cfg, pop, net, { supported: opts.supported, trace: opts.trace });
    var noSocial = simulate(cfg, pop, net, { supported: opts.supported, peer_strength: 0 });
    var baseCfg = opts.baselineConfig || toBaseline(cfg);
    var base = simulate(baseCfg, pop, net, {});
    var out = {
      model_version: MODEL_VERSION,
      initial_intent_count: main.initial_intent_count, initial_intent_share: main.initial_intent_share,
      new_intents_by_round: main.new_intents_by_round,
      final_intent_count: main.final_intent_count, final_intent_share: main.final_intent_share,
      cascade_additional_count: main.cascade_additional_count,
      no_social_counterfactual_share: noSocial.final_intent_share,
      social_amplification_pp: 100 * (main.final_intent_share - noSocial.final_intent_share),
      baseline_final_intent_share: base.final_intent_share,
      baseline_scenario_difference_pp: 100 * (main.final_intent_share - base.final_intent_share),
      converged: main.converged, round_limit_hit: main.round_limit_hit, rounds: main.rounds,
      by_ties_group: groupShares(main, pop),
      network: { type: net.type, seed: cfg.seeds.network_seed, stats: networkStats(net) },
      population_seed: cfg.seeds.population_seed,
      assumption_flags: built.assumption_flags || [], source_refs: built.source_refs || [],
      comparison_note: 'основний, контрольний (λ=0) і базовий прогони — на одній популяції та мережі'
    };
    if (opts.trace) out.agent_trace = main.agent_trace;
    return out;
  }

  /** Базовий сценарій = усі фактори на рівні baseline; решта як у cfg. */
  function toBaseline(cfg) {
    var ch = {};
    Object.keys(cfg.factors).forEach(function (f) { ch['factors.' + f + '.level'] = cfg.factors[f].baseline; });
    return override(cfg, ch);
  }

  return {
    MODEL_VERSION: MODEL_VERSION,
    buildConfig: buildConfig, override: override, setAllFactorLevels: setAllFactorLevels, toBaseline: toBaseline, applyScenario: applyScenario, interpolateScenario: interpolateScenario, applyRegime: applyRegime,
    getPath: getPath, buildPopulation: buildPopulation, buildNetwork: buildNetwork,
    networks: { clusters: clusters, smallWorld: smallWorld, random: random, scaleFree: scaleFree,
      rewireDegreePreserving: rewireDegreePreserving },
    networkStats: networkStats, thresholds: thresholds, stressIndex: stressIndex,
    simulate: simulate, runScenario: runScenario, groupShares: groupShares, sharesByExposureGroup: sharesByExposureGroup, mulberry32: mulberry32
  };
});
