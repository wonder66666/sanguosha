'use strict';
/* =====================================================================
 * AI 自训练器（自博弈 + 进化调参）
 * ---------------------------------------------------------------------
 * 采用「自博弈 + (1+1) 进化策略」训练 AI 权重参数 AI.W：
 *   1. 每局以快速模式（G.fast）进行 AI 对 AI 自博弈：跳过全部 UI 渲染
 *      与延时（不渲染），一局仅需数秒；
 *   2. 支持多轮 campaign（如单挑场 100 局 × 10 轮）：每轮结束后输出
 *      「经验总结」并据此优化自身——自适应扰动步长、退化回滚；
 *   3. 适应度 = 主公方（先手方）获胜（先手压制策略的正向信号）；
 *   4. 局内：胜局 → 保留 AI.W 为基准；败局 → 回退基准并随机扰动
 *      （σ 由每轮经验总结自适应调整，概率类参数 clamp 在 0~1）。
 * 无官方公开训练模型可调用，本训练器即项目内的可行训练入口。
 * ===================================================================== */

const TRAIN = {
  running: false,   /* 训练中：main.js/net.js 据此阻止用户开新对局 */
  originW: null,    /* 本次训练活动起始权重（连续退化时整体回滚锚点） */
  baseW: null,      /* 当前轮进化基准（每轮滚动更新为上轮成果） */
  bestW: null,      /* 最近一次胜局的参数（局内进化基准） */
  history: [],      /* 当前轮每局记录 {game, win, rounds} */
  rounds: [],       /* 每轮经验总结 {round, games, wins, rate, avgRound, sigma, action, diff} */
  wins: 0,
  sigma: 0.08,      /* 当前扰动步长（每轮经验总结自适应调整） */
  modeKey: 'duel',
  badRounds: 0,     /* 连续退化轮数（胜率 ≤ 40%） */

  /* 旧入口兼容：单轮 games 局（默认五人场） */
  run(games, modeKey) { return this.runCampaign(1, games, modeKey || 'five'); },

  /* 训练活动：rounds 轮 × 每轮 games 局；每轮结束总结经验并优化自身 */
  async runCampaign(rounds, gamesPerRound, modeKey) {
    if (this.running) return;
    this.running = true;
    this.modeKey = modeKey || 'duel';
    this.originW = JSON.parse(JSON.stringify(AI.W));
    this.rounds = [];
    this.sigma = 0.08;
    this.badRounds = 0;
    const btn = document.getElementById('btn-train');
    console.log(`[AI训练] ══ 训练活动开始：${rounds} 轮 × ${gamesPerRound} 局 · ${MODES[this.modeKey].name} · 快速不渲染 ══`);
    console.log('[AI训练] 初始权重：', JSON.parse(JSON.stringify(AI.W)));
    try {
      for (let r = 1; r <= rounds; r++) {
        this.baseW = { ...AI.W };   /* 每轮以上轮成果为新基准（滚动进化） */
        this.bestW = null;
        this.history = [];
        this.wins = 0;
        let roundSum = 0;
        for (let g = 1; g <= gamesPerRound; g++) {
          if (btn) btn.textContent = `🤖 训练中 第${r}/${rounds}轮 ${g}/${gamesPerRound}（胜${this.wins}）`;
          const st = await this.playOne();
          if (!st.done) {
            if (st.frozen) return;   /* 训练被外部冻结（用户返回选场等）→ 结束活动 */
            console.log(`[AI训练] 第 ${r} 轮第 ${g} 局超时（120s 兜底），跳过该局继续`);
            continue;
          }
          this.history.push({ game: g, win: st.win, rounds: st.rounds });
          if (st.win) {
            this.wins++;
            this.bestW = { ...AI.W };                      /* 胜局：保留当前参数为基准 */
          } else {
            Object.assign(AI.W, this.bestW || this.baseW); /* 败局：回退最近基准 */
            this.perturb(AI.W);                            /* 加随机扰动再试 */
          }
          roundSum += st.rounds;
        }
        this.rounds.push(this.summarize(r, gamesPerRound, roundSum));
      }
    } finally {
      this.running = false;
      G.fast = false;
      if (btn) btn.textContent = '🤖 AI 自训练';
      this.reportCampaign();
    }
  },

  /* 单局训练：全 AI 快速自博弈，返回 { done, frozen, win, rounds, snap } */
  async playOne() {
    G.fast = true;
    G.frozen = true;                    /* 冻结可能残留的旧局（newGame 会解除） */
    const snap = { ...AI.W };           /* 本局使用的权重快照 */
    newGame(this.modeKey, 'random');
    /* newGame 同步返回时 gameLoop 尚停在第一个延时处，先改完全 AI 再让出事件循环 */
    G.players.forEach(p => { p.isHuman = false; });
    UIState.human = null;
    const w = await this.waitOver();
    G.fast = false;
    return {
      done: w.done,
      frozen: w.frozen,
      win: !!(w.done && G.winner && G.winner.side === 'zhu'),   /* 主公方 = 先手方 */
      rounds: w.done ? G.round : 0,
      snap,
    };
  },

  /* 轮询等待本局结束：G.over 且 gameLoop 已退出才算正常结束；
   * 被外部冻结（返回选场）或 120 秒兜底超时均视为未完成 */
  waitOver() {
    return new Promise(resolve => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        const done = G.over && G.loopDone;
        if (done || G.frozen || Date.now() - t0 > 120000) {
          clearInterval(iv);
          resolve({ done, frozen: !done && G.frozen });
        }
      }, 50);
    });
  },

  /* ── 每轮经验总结 + 自我优化 ──
   * 胜率≥60%：先手压制策略有效 → 减小步长精细收敛；
   * 胜率≤40%：先手策略退化 → 重置本轮基准、加大步长扩大探索；
   *   连续 2 轮退化 → 整体回滚到训练起始权重重新出发；
   * 其余：胜率均衡 → 维持步长继续探索。 */
  summarize(round, games, roundSum) {
    const rate = Math.round(100 * this.wins / games);
    const avgRound = (roundSum / games).toFixed(1);
    const diff = this.diffW(this.baseW, AI.W);
    let action;
    if (rate >= 60) {
      this.sigma = Math.max(0.03, this.sigma - 0.01);
      this.badRounds = 0;
      action = `先手压制策略有效（胜 ${this.wins} 局），减小步长精细收敛`;
    } else if (rate <= 40) {
      this.badRounds++;
      Object.assign(AI.W, this.badRounds >= 2 ? this.originW : this.baseW);
      this.sigma = Math.min(0.15, this.sigma + 0.02);
      action = this.badRounds >= 2
        ? '连续 2 轮退化，整体回滚到训练起始权重并加大步长'
        : '先手策略退化，重置本轮基准并加大步长扩大探索';
    } else {
      this.badRounds = 0;
      action = '胜率均衡，维持当前步长继续探索';
    }
    const text = `── 第 ${round} 轮经验总结（${games} 局 · ${MODES[this.modeKey].name}）──
主公方（先手）胜率 ${rate}%；平均回合 ${avgRound}（越短越果断）
权重变化：${diff || '（无变化）'}
优化动作：${action}（扰动步长 σ → ${this.sigma.toFixed(2)}）`;
    console.log('[AI训练] ' + text.replace(/\n/g, '\n[AI训练] '));
    return { round, games, wins: this.wins, rate, avgRound, sigma: this.sigma, action, diff };
  },

  /* (1+1)-ES 扰动：随机挑一个参数施加 ±σ 步长；概率类参数 clamp 在 (0,1] */
  perturb(W) {
    const keys = Object.keys(W);
    const k = keys[Math.floor(Math.random() * keys.length)];
    const isProb = W[k] >= 0 && W[k] <= 1;
    const step = (Math.random() * 2 - 1) * (isProb ? this.sigma : this.sigma * Math.max(1, Math.abs(W[k])));
    const v = W[k] + step;
    W[k] = isProb ? Math.max(0.05, Math.min(1, v)) : Math.max(0.2, v);
  },

  /* 权重变化摘要（用于训练报告） */
  diffW(a, b) {
    const out = [];
    for (const k of Object.keys(b)) {
      if (Math.abs((b[k] || 0) - (a[k] || 0)) > 1e-6) out.push(k + ': ' + a[k] + '→' + b[k].toFixed(2));
    }
    return out.join('、') || '（无变化）';
  },

  /* 训练活动报告：控制台明细 + 弹窗汇总 */
  reportCampaign() {
    if (!this.rounds.length) { alert('AI 训练已中断，未完成任何一轮。'); return; }
    const lines = this.rounds.map(s =>
      `第${s.round}轮：先手胜率 ${s.rate}% · 平均 ${s.avgRound} 回合 · σ=${s.sigma.toFixed(2)} · ${s.action}`);
    console.log('[AI训练] ══ 训练活动完成 ══\n' + lines.join('\n'));
    console.log('[AI训练] 最终权重：', JSON.parse(JSON.stringify(AI.W)));
    alert('AI 自训练完成！\n\n共 ' + this.rounds.length + ' 轮 × ' + this.rounds[0].games + ' 局（' + MODES[this.modeKey].name + '）\n\n' + lines.join('\n') + '\n\n详细过程见控制台（F12）。');
  },
};

window.TRAIN = TRAIN;   /* 供 main.js 守卫与按钮绑定检查（const 声明不挂 window） */
