'use strict';
/* =====================================================================
 * 多人联机（P2P）· 房间号制
 * ---------------------------------------------------------------------
 * 网络：PeerJS（WebRTC 数据通道，本地脚本 + 公共信令服务器），无需自建后端。
 * 架构：房主（host）权威 —— host 运行完整引擎；加入者（client）不跑引擎，
 *       只渲染 host 广播的状态快照（本人手牌/身份明文，其余人手牌数），并把
 *       本地选择（出牌/响应/弃牌/选牌）回传 host 校验执行。
 * 消息协议（JSON）：
 *   client→host : hello{name} / leave / ans{qid,value}
 *   host→client : welcome{roomId} / lobby{members,modeKey,youId} /
 *                 start{modeKey,yourSeat,identity} / snap{...} / log{msg,cls} /
 *                 ask{qid,kind,...} / toast{text} / gameover{...} /
 *                 back-room / room-closed / room-full
 * 座次：单挑/排位 —— 房主 1 号位，按加入顺序；身份场 —— 随机分配座次，
 *       主公一定是 1 号位（随机一名成员为主公，固定 1 号位，其余洗座）。
 * ===================================================================== */

const NET_PREFIX = 'sgs-room-v1-';

/* 卡牌网络摘要（渲染所需字段的最小集） */
function cardNetDef(c) {
  return { uid: c.uid, name: c.name, suit: c.suit, rank: c.rank, cat: c.cat,
    nature: c.nature || 'normal', equipSub: c.equipSub || null, range: c.range || null };
}

const Net = {
  /* ---------- 连接状态 ---------- */
  peer: null,
  hostConn: null,        /* client：与房主的唯一连接 */
  conns: {},             /* host：memberId → DataConnection */
  hosting: false,        /* 我是房主 */
  clientMode: false,     /* 我是加入者 */
  joined: false,         /* 已在房间内 */
  inGame: false,         /* 联机对局进行中 */
  roomId: '',
  myName: '',
  members: [],           /* host：[{id,name,host}]（members[0] 恒为房主）；client：镜像 */
  modeKey: 'five',       /* 房间内选定的模式 */
  _youId: null,          /* client：我在成员列表中的 id */
  _qid: 0,
  _pending: {},          /* host：qid → {resolve, memberId} */
  _pendingPlay: null,    /* host：出牌阶段等待 {conn, resolve} */
  _playQid: null,        /* client：出牌阶段 ask 的 qid */
  _snapTimer: null,
  _boardReady: false,
  _startIdentity: null,

  get supported() { return typeof Peer !== 'undefined'; },

  /* ---------- 基础收发 ---------- */
  send(msg) { if (this.hostConn && this.hostConn.open) this.hostConn.send(msg); },
  sendAll(msg) {
    for (const mid of Object.keys(this.conns)) {
      const c = this.conns[mid];
      if (c && c.open) c.send(msg);
    }
  },
  cleanupPeer() { if (this.peer) { try { this.peer.destroy(); } catch (e) {} this.peer = null; } },
  reset() {
    this.cleanupPeer();
    this.hostConn = null; this.conns = {};
    this.hosting = false; this.clientMode = false; this.joined = false; this.inGame = false;
    this.members = []; this.roomId = ''; this._youId = null;
    this._pending = {}; this._pendingPlay = null; this._playQid = null;
    if (this._snapTimer) { clearTimeout(this._snapTimer); this._snapTimer = null; }
    if (this._playTimeout) { clearTimeout(this._playTimeout); this._playTimeout = null; }
    this._boardReady = false;
    this._heroPicks = null; this._pickTaken = null; this._startHeroId = null;
  },

  /* ---------- 界面切换 ---------- */
  showScreen(id) {
    ['screen-mode', 'screen-lobby', 'screen-room', 'screen-game']
      .forEach(s => document.getElementById(s).classList.toggle('hidden', s !== id));
  },

  /* ============================ 大厅与房间 ============================ */
  openLobby() {
    if (window.TRAIN && TRAIN.running) { alert('AI 正在训练中，请稍后再试。'); return; }
    if (!this.supported) { alert('联机组件（peerjs.min.js）加载失败，请确认文件完整后刷新页面。'); return; }
    const nameInput = document.getElementById('lobby-name');
    nameInput.value = localStorage.getItem('sgs-name') || '';
    document.getElementById('lobby-status').textContent = '';
    this.showScreen('screen-lobby');
  },

  createRoom() {
    if (window.TRAIN && TRAIN.running) { alert('AI 正在训练中，请稍后再试。'); return; }
    this.myName = (document.getElementById('lobby-name').value || '').trim() || '玩家';
    localStorage.setItem('sgs-name', this.myName);
    this._tryCreate(document.getElementById('lobby-status'), 3);
  },
  _tryCreate(status, retries) {
    this.roomId = String(Math.floor(10000 + Math.random() * 90000));
    status.textContent = '正在创建房间 ' + this.roomId + ' …';
    this.cleanupPeer();
    this.hosting = true; this.clientMode = false;
    this.members = [{ id: 'host', name: this.myName, host: true }];
    this.peer = new Peer(NET_PREFIX + this.roomId, { debug: 0 });
    this.peer.on('open', () => {
      this.joined = true;
      this.modeKey = 'five';
      this.showScreen('screen-room');
      this.renderRoom();
    });
    this.peer.on('connection', conn => this.onIncomingConn(conn));
    this.peer.on('error', err => {
      if (err.type === 'unavailable-id' && retries > 0) { this._tryCreate(status, retries - 1); return; }
      status.textContent = '创建失败：' + (err.type || '网络错误');
      this.hosting = false;
    });
    this.peer.on('disconnected', () => { try { this.peer.reconnect(); } catch (e) {} });
  },

  joinRoom(rid) {
    if (window.TRAIN && TRAIN.running) { alert('AI 正在训练中，请稍后再试。'); return; }
    this.myName = (document.getElementById('lobby-name').value || '').trim() || '玩家';
    localStorage.setItem('sgs-name', this.myName);
    const status = document.getElementById('lobby-status');
    status.textContent = '正在加入房间 ' + rid + ' …';
    this.cleanupPeer();
    this.hosting = false; this.clientMode = true;
    this.roomId = rid;
    this.peer = new Peer({ debug: 0 });
    this.peer.on('open', () => {
      const conn = this.peer.connect(NET_PREFIX + rid, { reliable: true });
      this.hostConn = conn;
      conn.on('open', () => conn.send({ t: 'hello', name: this.myName }));
      conn.on('data', msg => this.onClientData(msg));
      conn.on('close', () => this.onHostLost());
      conn.on('error', () => {});
    });
    this.peer.on('error', err => {
      if (err.type === 'peer-unavailable') status.textContent = '加入失败：房间不存在';
      else status.textContent = '加入失败：' + (err.type || '网络错误');
      this.clientMode = false;
    });
    this.peer.on('disconnected', () => { try { this.peer.reconnect(); } catch (e) {} });
  },

  leaveRoom() {
    if (this.hosting) {
      this.sendAll({ t: 'room-closed' });
    } else if (this.hostConn) {
      this.send({ t: 'leave' });
    }
    const wasHosting = this.hosting;
    /* 先解除本端身份再销毁连接：peer.destroy 引发的 conn close 不应再走「与房主断开」提示 */
    this.hosting = false; this.clientMode = false;
    this.reset();
    if (wasHosting) setTimeout(() => this.cleanupPeer(), 300);
    this.showScreen('screen-mode');
  },

  /* ---------- host：成员接入 ---------- */
  onIncomingConn(conn) {
    conn.on('data', msg => this.onHostData(conn, msg));
    conn.on('close', () => this.onHostConnClose(conn));
    conn.on('error', () => {});
  },
  onHostData(conn, msg) {
    if (msg.t === 'hello') {
      if (this.members.length >= 8) { conn.send({ t: 'room-full' }); return; }
      if (!this.inGame) {
        const mid = 'm' + Math.random().toString(36).slice(2, 9);
        conn._memberId = mid;
        this.conns[mid] = conn;
        this.members.push({ id: mid, name: (msg.name || '玩家').slice(0, 8), host: false });
        conn.send({ t: 'welcome', roomId: this.roomId, modeKey: this.modeKey });
        this.broadcastLobby(); this.renderRoom();
      }
    } else if (msg.t === 'ans') {
      this.onAns(msg.qid, msg.value);
    } else if (msg.t === 'leave') {
      if (conn._memberId) this.onHostConnClose(conn);
    } else if (msg.t === 'sortHand') {
      /* 远程成员请求整理手牌：host 代为排序并快照同步回本端 */
      const p = G.players && G.players.find(q => q.memberId === conn._memberId);
      if (p && p.remote) sortHandCards(p);
    } else if (msg.t === 'pickHero') {
      this.onPickHeroMsg(conn, msg);
    }
  },
  onAns(qid, value) {
    if (qid === -1 && this._pendingPlay) {
      /* 出牌阶段回复（qid 恒为 -1）：走 _pendingPlay 通道，否则远程玩家操作被静默丢弃导致双端死锁 */
      const r = this._pendingPlay.resolve; this._pendingPlay = null; r(value);
      return;
    }
    const pd = this._pending[qid];
    if (pd) { delete this._pending[qid]; pd.resolve(value); }
  },
  onHostConnClose(conn) {
    const mid = conn._memberId;
    if (!mid || !this.conns[mid]) return;
    const m = this.members.find(x => x.id === mid);
    delete this.conns[mid];
    if (!this.inGame || !m) {
      this.members = this.members.filter(x => x.id !== mid);
      this.broadcastLobby(); this.renderRoom();
      return;
    }
    /* 对局中掉线：座位转 AI 托管 */
    const p = G.players.find(q => q.memberId === mid);
    this.members = this.members.filter(x => x.id !== mid);
    if (p && p.remote) {
      p.remote = false; p.isHuman = false; p.memberId = null;
      log(`${m.name} 掉线，${pName(p)} 转为 AI 托管。`, 'sys');
    }
    if (this._pendingPlay && this._pendingPlay.conn === conn) {
      const r = this._pendingPlay.resolve; this._pendingPlay = null; r({ end: true });
    }
    for (const qid of Object.keys(this._pending)) {
      if (this._pending[qid].memberId === mid) {
        const pd = this._pending[qid]; delete this._pending[qid]; pd.resolve(null);
      }
    }
  },

  /* ---------- host：房间广播 ---------- */
  broadcastLobby() {
    if (!this.hosting) return;
    for (const mid of Object.keys(this.conns)) {
      const c = this.conns[mid];
      if (c && c.open) c.send({
        t: 'lobby',
        members: this.members.map(x => ({ id: x.id, name: x.name, host: x.host })),
        modeKey: this.modeKey,
        youId: mid,
      });
    }
  },

  renderRoom() {
    document.getElementById('room-title').textContent = `房间 ${this.roomId}`;
    const list = document.getElementById('room-members');
    list.innerHTML = this.members.map((m, i) => {
      const me = this.hosting ? m.host : m.id === this._youId;
      return `<div class="room-member">
        <span class="rm-seat">${i + 1}号位</span>
        <span class="rm-name">${m.name}${m.host ? '（房主）' : ''}${me ? '（我）' : ''}</span>
      </div>`;
    }).join('');
    const mode = MODES[this.modeKey];
    const sel = document.getElementById('room-mode-sel');
    if (this.hosting) {
      sel.innerHTML = '<div class="room-mode-title">选择模式（房主）</div>' +
        Object.values(MODES).map(m =>
          `<button class="room-mode-btn${m.key === this.modeKey ? ' on' : ''}" data-k="${m.key}">${m.name}（${m.players} 人）</button>`).join('');
      sel.querySelectorAll('.room-mode-btn').forEach(b => b.addEventListener('click', () => {
        this.modeKey = b.dataset.k;
        this.broadcastLobby(); this.renderRoom();
      }));
    } else {
      sel.innerHTML = `<div class="room-mode-title">模式（由房主选择）</div>
        <div class="room-mode-cur">${mode ? mode.name : ''}（${mode ? mode.players : '?'} 人）</div>`;
    }
    const need = mode ? mode.players : 0;
    const startBtn = document.getElementById('btn-room-start');
    startBtn.classList.toggle('hidden', !this.hosting);
    startBtn.disabled = !this.hosting || this.members.length !== need;
    startBtn.textContent = `开始对局（${this.members.length}/${need}）`;
    const waiting = document.getElementById('room-waiting');
    waiting.classList.toggle('hidden', this.hosting);
    waiting.textContent = `等待房主开始（${this.members.length}/${need} 人）…`;
  },

  /* ============================ 开局（host） ============================ */
  async startNetGame() {
    const mode = MODES[this.modeKey];
    const ms = this.members.slice();   /* members[0] 恒为房主 */
    if (!mode || ms.length !== mode.players) { alert('当前人数与所选模式不符。'); return; }
    let ids, seats;
    if (mode.kind === 'identity') {
      /* 身份场：随机分配座次，主公一定是 1 号位（随机一名成员当主公，其余洗座） */
      const zhuM = ms[Math.floor(Math.random() * ms.length)];
      seats = [zhuM, ...shuffleArr(ms.filter(m => m !== zhuM))];
      const bag = mode.bag.slice();
      bag.splice(bag.indexOf('zhu'), 1);
      ids = ['zhu', ...shuffleArr(bag)];
    } else if (mode.kind === 'team') {
      /* 排位：自行确定座次（房主 1 号位，按加入顺序） */
      seats = ms.slice();
      ids = ['zhong', 'fan', 'fan', 'zhong'];
    } else {
      seats = ms.slice();
      ids = ['zhu', 'fan'];
    }

    /* ---------- 武将选择阶段：全员互斥选将（变灰同步） ---------- */
    this._heroPicks = { seats, picks: new Array(seats.length).fill(null), taken: [] };
    this.sendAll({ t: 'pick-hero', taken: [] });
    const hostSeat = seats.findIndex(m => m.host);
    const hostPick = await uiPickHeroDialog(this._heroPicks.taken);
    if (hostPick) {
      this._heroPicks.picks[hostSeat] = hostPick;
      this._heroPicks.taken.push(hostPick);
      this.sendAll({ t: 'hero-taken', heroId: hostPick, seat: hostSeat });
    }
    /* 等待全员选将：掉线者随机分配，90s 超时兜底 */
    const randomAvail = () => {
      const pool = HEROES.filter(h => h.ready && !this._heroPicks.taken.includes(h.id));
      return pool.length ? pool[Math.floor(Math.random() * pool.length)].id : null;
    };
    const deadline = Date.now() + 90000;
    while (this._heroPicks.picks.some(x => !x) && Date.now() < deadline) {
      seats.forEach((m, i) => {
        if (!m.host && !this._heroPicks.picks[i]) {
          const conn = this.conns[m.id];
          if (!conn || !conn.open) {
            const id = randomAvail();
            if (id) {
              this._heroPicks.picks[i] = id;
              this._heroPicks.taken.push(id);
              this.sendAll({ t: 'hero-taken', heroId: id, seat: i });
            }
          }
        }
      });
      await delay(300);
    }
    this._heroPicks.picks.forEach((x, i) => {
      if (!x) {
        const id = randomAvail();
        if (id) {
          this._heroPicks.picks[i] = id;
          this._heroPicks.taken.push(id);
          this.sendAll({ t: 'hero-taken', heroId: id, seat: i });
        }
      }
    });
    const heroIds = this._heroPicks.picks.slice();
    this._heroPicks = null;

    /* 下发开局信息（含各自真实身份与武将） */
    seats.forEach((m, i) => {
      if (m.host) { this._myStart = { seat: i, identity: ids[i], heroId: heroIds[i] }; return; }
      const c = this.conns[m.id];
      if (c && c.open) c.send({ t: 'start', modeKey: this.modeKey, yourSeat: i, identity: ids[i], heroId: heroIds[i] });
    });
    this.inGame = true;
    const netSeats = seats.map((m, i) => ({
      name: m.name, memberId: m.host ? null : m.id, remote: !m.host, identity: ids[i], heroId: heroIds[i],
    }));
    this.showScreen('screen-game');
    wuguHide();   /* 清理上一局可能残留的亮牌区 */
    clearDiscardLog();   /* 清空弃牌记录区 */
    document.getElementById('log-list').innerHTML = '';
    const jd = document.getElementById('judge-display'); if (jd) jd.innerHTML = '';
    const jp = document.getElementById('judge-panel'); if (jp) { jp.classList.add('hidden'); jp.innerHTML = ''; }   /* 清理右侧判定牌面板 */
    const pb = document.getElementById('phase-banner'); if (pb) pb.textContent = '';
    UIState.busy = false; UIState.human = null; UIState.endResolve = null;
    resetSelection(); closeModal();
    newGame(this.modeKey, null, netSeats);
    if (this._myStart) {
      Bridge.appendLog(`你的座位：${this._myStart.seat + 1}号位，你的身份：${IDENTITY[this._myStart.identity].name}。`, 'sys');
      if (this._myStart.heroId && heroById(this._myStart.heroId)) Bridge.appendLog(`你的武将：${heroById(this._myStart.heroId).name}（体力 ${heroById(this._myStart.heroId).hp}）。`, 'sys');
      this._myStart = null;
    }
    buildBoard();
  },

  /* ---------- host：成员选将回传 ---------- */
  onPickHeroMsg(conn, msg) {
    const hp = this._heroPicks;
    const h = msg.heroId ? heroById(msg.heroId) : null;
    const seat = hp ? hp.seats.findIndex(m => m.id === conn._memberId) : -1;
    if (!hp || !h || !h.ready || seat < 0) {
      if (conn.open) conn.send({ t: 'toast', text: '选将无效，请重试' });
      return;
    }
    if (hp.picks[seat]) {
      if (conn.open) conn.send({ t: 'toast', text: '你已选择过武将' });
      return;
    }
    if (hp.taken.includes(msg.heroId)) {
      /* 并发抢占：先广播最新灰名单，再令其重选 */
      this.sendAll({ t: 'hero-taken', heroId: msg.heroId, seat: -1 });
      if (conn.open) conn.send({ t: 'pick-reject', heroId: msg.heroId });
      return;
    }
    hp.picks[seat] = msg.heroId;
    hp.taken.push(msg.heroId);
    this.sendAll({ t: 'hero-taken', heroId: msg.heroId, seat });
  },

  /* ---------- client：选将阶段 ---------- */
  onPickHeroStart(msg) {
    this._pickTaken = msg.taken || [];
    closeModal();
    uiPickHeroDialog(this._pickTaken).then(heroId => {
      if (heroId) {
        this.send({ t: 'pickHero', heroId });
        toastMsg('已选择，等待其他玩家选择武将…');
      } else {
        this.onPickHeroStart(msg);   /* 联机选将必须完成：取消后重新弹出选将窗 */
      }
    });
  },
  onHeroTaken(msg) {
    if (this._pickTaken && !this._pickTaken.includes(msg.heroId)) {
      this._pickTaken.push(msg.heroId);
      window.dispatchEvent(new Event('sgs-heroes-update'));   /* 选将窗监听自动重绘灰名单 */
    }
  },
  onPickReject(msg) {
    const nm = heroById(msg.heroId);
    toastMsg(`${nm ? nm.name : '该武将'} 已被其他玩家选择，请重新选择。`);
    this.onPickHeroStart({ taken: this._pickTaken || [] });
  },

  /* ---------- host：状态快照 ---------- */
  snapFor(youIdx) {
    return {
      t: 'snap',
      modeKey: G.mode.key,
      phase: G.phase, round: G.round, turnIdx: G.turnIdx,
      deck: G.deck.length, discard: G.discard.length,
      you: youIdx,
      players: G.players.map(p => ({
        idx: p.idx, name: p.name, hp: p.hp, maxHp: p.maxHp, alive: p.alive,
        revealed: p.revealed, chained: p.chained, facedown: !!p.facedown,
        buqu: Array.isArray(p.buqu) ? p.buqu : [],
        shenSuSkip: !!p.shenSuSkip, shenSuDiscard: !!p.shenSuDiscard,
        identity: (p.revealed || p.idx === youIdx) ? p.identity : null,
        heroId: p.heroId || null,
        handCount: p.hand.length,
        hand: p.idx === youIdx ? p.hand.map(cardNetDef) : [],
        /* 主动技 used 标记：客户端镜像的 activeSkillsOf 依赖它计算按钮可用性 */
        zhiHengUsed: !!p.zhiHengUsed, qingNangUsed: !!p.qingNangUsed,
        jieYinUsed: !!p.jieYinUsed, liJianUsed: !!p.liJianUsed, fanJianUsed: !!p.fanJianUsed,
        rendeCount: p.rendeCount || 0, rendeHealed: !!p.rendeHealed,
        judgments: p.judgments.map(cardNetDef),
        equips: {
          weapon: p.equips.weapon ? cardNetDef(p.equips.weapon) : null,
          armor: p.equips.armor ? cardNetDef(p.equips.armor) : null,
          horseP: p.equips.horseP ? cardNetDef(p.equips.horseP) : null,
          horseM: p.equips.horseM ? cardNetDef(p.equips.horseM) : null,
        },
      })),
    };
  },
  broadcastSnap() {
    if (!this.hosting || !this.inGame || G.fast) return;
    if (this._snapTimer) return;
    this._snapTimer = setTimeout(() => {
      this._snapTimer = null;
      for (const m of this.members) {
        if (m.host) continue;
        const c = this.conns[m.id];
        if (c && c.open) {
          const p = G.players.find(q => q.memberId === m.id);
          if (p) c.send(this.snapFor(p.idx));
        }
      }
    }, 30);
  },
  pushLog(msg, cls) { this.sendAll({ t: 'log', msg, cls }); },
  pushWuGu(action, pool, picks) {
    /* 五谷丰登亮牌区广播：client 复用同一渲染（pool 为 cardNetDef 序列化） */
    this.sendAll({
      t: 'wugu', action,
      pool: pool ? pool.map(cardNetDef) : undefined,
      picks: picks || [],
    });
  },
  pushDiscard(card, tag, by) {
    /* 弃牌/判定记录广播：byName 用中立名字（不带本地视角「（你）」后缀） */
    this.sendAll({ t: 'discard', card: cardNetDef(card), tag: tag || null, byName: by ? by.name : null });
  },
  broadcastGameOver() {
    this.sendAll({
      t: 'gameover',
      winner: G.winner ? { side: G.winner.side, text: G.winner.text } : null,
      players: G.players.map(p => ({ name: p.name, identity: p.identity, alive: p.alive })),
    });
  },

  /* ---------- host：远程决策询问 ---------- */
  askRemote(p, payload) {
    const conn = this.conns[p.memberId];
    if (!conn || !conn.open) return Promise.resolve(null);
    const qid = ++this._qid;
    return new Promise(resolve => {
      this._pending[qid] = { resolve, memberId: p.memberId };
      conn.send({ t: 'ask', qid, ...payload });
      setTimeout(() => {
        if (this._pending[qid]) {
          delete this._pending[qid];
          /* 同步关闭远程端挂着的弹窗，避免其后续点击被静默丢弃而无所适从 */
          if (conn.open) {
            conn.send({ t: 'close-modal' });
            conn.send({ t: 'toast', text: '响应超时，已自动放弃。' });
          }
          resolve(null);
        }
      }, 60000);   /* 远程弹窗 60s 无响应兜底（选牌/弃牌需阅读思考） */
    });
  },
  askRemoteWuxie(p, ctx) {
    const promise = this.askRemote(p, {
      kind: 'wuxie',
      userIdx: ctx.user ? ctx.user.idx : null,
      trickName: ctx.trickName || (ctx.trick ? ctx.trick.name : ''),   /* 转化技后的显示名（奇袭黑牌当拆桥），远程客户端弹窗用 */
      targetIdx: ctx.target ? ctx.target.idx : null,
      countering: !!ctx.countering,
    }).then(uid => uid == null ? null : (p.hand.find(c => c.uid === uid) || null));
    return { promise, cancel() {} };
  },

  /* ---------- host：远程出牌阶段（逐操作回传，host 校验执行） ---------- */
  remotePlayPhase(p) {
    const conn = this.conns[p.memberId];
    if (!conn) return Promise.resolve();
    const self = this;
    return (async () => {
      while (p.alive && !G.over && !G.frozen && conn.open && p.remote) {
        self.broadcastSnap();   /* 关键：把 phase=出牌阶段同步给 client，解锁其操作 UI，否则双端互等死锁 */
        const act = await new Promise(resolve => {
          self._pendingPlay = { conn, resolve };
          conn.send({ t: 'ask', kind: 'play', qid: -1 });
          /* 兜底：远程端长时间无响应（页面卡死等）时自动结束出牌阶段，避免 host 死等 */
          self._playTimeout = setTimeout(() => {
            if (self._pendingPlay && self._pendingPlay.resolve === resolve) {
              self._pendingPlay = null; resolve({ end: true });
            }
          }, 90000);
        });
        if (self._playTimeout) { clearTimeout(self._playTimeout); self._playTimeout = null; }
        self._pendingPlay = null;
        if (!act || act.end) break;
        if (act.sheMao) { await self.execSheMaoAct(p, act, conn); continue; }
        if (act.skill) {
          const ended = await self.execSkillAct(p, act, conn);   /* 远程主动技请求；神速选项二返回 true = 跳过出牌阶段 */
          if (ended) break;
          continue;
        }
        /* 手牌或装备区（奇袭：装备区黑色牌当拆桥）中查找该 uid */
        const card = p.hand.find(c => c.uid === act.card)
          || [p.equips.weapon, p.equips.armor, p.equips.horseP, p.equips.horseM].find(c => c && c.uid === act.card);
        if (!card) { conn.send({ t: 'toast', text: '牌已变化，请重新选择' }); continue; }
        const pb = playability(p, card);
        if (!pb.ok) { conn.send({ t: 'toast', text: pb.why }); continue; }
        let targets = [];
        if (pb.mode === 'targets') {
          if (pb.borrow) {
            const A = G.players[act.targets && act.targets[0]];
            const B = G.players[act.targets && act.targets[1]];
            if (!A || !pb.candidates.includes(A) || !B || B === A || !B.alive || !inShaRange(A, B)) {
              conn.send({ t: 'toast', text: '借刀目标不合法' }); continue;
            }
            targets = [A, B];
          } else {
            const sel = (act.targets || []).map(i => G.players[i]).filter(Boolean);
            const okN = sel.length >= pb.min && sel.length <= pb.max &&
              sel.every(t => pb.candidates.includes(t) && t.alive);
            if (!okN) { conn.send({ t: 'toast', text: '目标不合法，请重新选择' }); continue; }
            targets = sel;
          }
        } else if (pb.mode === 'tiesuo') {
          const sel = (act.targets || []).map(i => G.players[i]).filter(Boolean);
          if ((act.extra || {}).tiesuoMode !== 'recast' &&
            (sel.length < 1 || sel.length > 2 || !sel.every(t => t.alive))) {
            conn.send({ t: 'toast', text: '连环目标不合法' }); continue;
          }
          targets = sel;
        }
        await playCard(p, card, targets, act.extra || {});
      }
    })();
  },
  async execSheMaoAct(p, act, conn) {
    if (!p.equips.weapon || p.equips.weapon.name !== '丈八蛇矛') return;
    if (p.equips.weapon.name !== '诸葛连弩' && p.shaUsed >= 1) return;
    const costs = (act.sheMao || []).map(uid => p.hand.find(c => c.uid === uid)).filter(Boolean);
    const ts = (act.targets || []).map(i => G.players[i]).filter(t => t && t.alive && t !== p && inShaRange(p, t));   /* 不能指定自己 */
    if (costs.length !== 2 || costs[0] === costs[1] || ts.length !== 1) {
      if (conn) conn.send({ t: 'toast', text: '【丈八蛇矛】使用条件不满足' });
      return;
    }
    const [c1, c2] = costs;
    [c1, c2].forEach(c => { removeCard(p, c); toDiscard(c); });
    const virt = { ...c1, name: '杀', nature: 'normal', cat: 'basic', equipSub: null };
    log(`${pName(p)} 发动【丈八蛇矛】：将两张手牌当【杀】使用。`, 'weapon');
    p.shaUsed++;
    await useSha(p, virt, ts, { drunk: p.drunk });
  },

  /* 远程主动技：客户端请求发动，host 校验后执行引擎技能函数——
   * 内部的选牌/选目标经远程询问桥（askRemote）回到客户端弹窗，结算后快照同步 */
  async execSkillAct(p, act, conn) {
    const name = act.skill;
    const fn = { '制衡': doZhiHeng, '苦肉': doKuRou, '青囊': doQingNang, '结姻': doJieYin,
      '离间': doLiJian, '反间': doFanJian, '仁德': doRenDe,
      '神速': doShenSu, '蛊惑': doGuHuo }[name];
    if (!fn || !activeSkillsOf(p).includes(name)) {   /* activeSkillsOf 校验 used/手牌/目标条件，防连点与伪造请求 */
      if (conn && conn.open) conn.send({ t: 'toast', text: `【${name}】当前不可发动` });
      return false;
    }
    const ended = await fn(p);
    this.broadcastSnap();   /* 立即同步 used 标记/手牌变化，避免客户端按钮状态滞后 */
    return ended === true;   /* 神速选项二返回 true：host 结束该玩家的出牌阶段 */
  },

  /* ============================ client：加入与镜像 ============================ */
  onClientData(msg) {
    switch (msg.t) {
      case 'welcome':
        this.joined = true;
        this.showScreen('screen-room');
        break;
      case 'lobby':
        this.members = msg.members;
        this._youId = msg.youId;
        this.modeKey = msg.modeKey;
        if (this.joined && !this.inGame) this.renderRoom();
        break;
      case 'room-full': alert('房间已满（最多 8 人）。'); this.leaveRoom(); break;
      case 'start': this.onStart(msg); break;
      case 'snap': this.applySnap(msg); break;
      case 'pick-hero': this.onPickHeroStart(msg); break;
      case 'hero-taken': this.onHeroTaken(msg); break;
      case 'pick-reject': this.onPickReject(msg); break;
      case 'log': if (this.inGame && !G.frozen) Bridge.appendLog(String(msg.msg).replace(/（你）/g, ''), msg.cls); break;
      case 'ask': this.handleAsk(msg); break;
      case 'toast': toastMsg(msg.text); break;
      case 'close-modal':
        closeModal();
        /* host 侧超时放弃时同步撤销手牌区点选与亮牌区点选态 */
        if (UIState.pick && UIState.pick._resolve) {
          const rp = UIState.pick._resolve;
          UIState.pick = null;
          showPickHint('');
          rp(null);
        }
        if (this._poolWait) { this._poolWait = null; renderWuguBoard(); }
        break;
      case 'wugu':
        if (msg.action === 'show') wuguShow(msg.pool || [], msg.picks || []);
        else if (msg.action === 'update') wuguUpdate(msg.picks || []);
        else wuguHide();
        break;
      case 'discard':
        /* host 广播的弃牌/判定记录（card 为 cardNetDef，可直接渲染） */
        appendDiscardLog(msg.card, msg.tag, msg.byName || null);
        break;
      case 'gameover': this.onGameOver(msg); break;
      case 'back-room': this.backToRoomLocal(); break;
      case 'room-closed': alert('房主已解散房间。'); this.leaveRoom(); break;
    }
  },
  onHostLost() {
    if (!this.clientMode) return;
    const wasGame = this.inGame;
    this.reset();
    G.frozen = true;
    closeModal();   /* 选将窗等残留弹窗清理 */
    alert(wasGame ? '与房主的连接断开，本局结束。' : '与房主的连接断开。');
    this.showScreen('screen-mode');
  },

  onStart(msg) {
    this.clientMode = true; this.inGame = true;
    this._startIdentity = msg.identity || null;
    this._startHeroId = msg.heroId || null;
    this._boardReady = false;
    this._playQid = null;
    G.frozen = true;   /* 冻结本地可能残留的单机局 */
    closeModal(); resetSelection();
    UIState.busy = false; UIState.human = null; UIState.endResolve = null;
    const gr = document.getElementById('gameover-root'); if (gr) gr.classList.add('hidden');
    const rb = document.getElementById('btn-restart'); if (rb) rb.disabled = false;   /* 终局面板会禁用重开，新局必须恢复，否则 client 第二局无法退出 */
    wuguHide();   /* 清理上一局可能残留的亮牌区 */
    clearDiscardLog();   /* 清空弃牌记录区 */
    document.getElementById('log-list').innerHTML = '';
    const jd = document.getElementById('judge-display'); if (jd) jd.innerHTML = '';
    const jp2 = document.getElementById('judge-panel'); if (jp2) { jp2.classList.add('hidden'); jp2.innerHTML = ''; }   /* 清理右侧判定牌面板 */
    const pb2 = document.getElementById('phase-banner'); if (pb2) pb2.textContent = '';
    this.showScreen('screen-game');
  },

  applySnap(snap) {
    if (!this.clientMode || !this.inGame) return;
    const first = !this._boardReady;
    G.mode = MODES[snap.modeKey] || G.mode;
    G.phase = snap.phase; G.round = snap.round; G.turnIdx = snap.turnIdx;
    G.deck = { length: snap.deck };      /* 镜像端只读 length（顶栏计数） */
    G.discard = { length: snap.discard };
    /* 就地更新玩家镜像：保持对象引用稳定——buildBoard 绑定的座位监听器与目标选择闭包
     * 持有旧引用，若每次整体重建新对象，candidates.includes(p) 等比较恒 false，目标点选失效 */
    const prev = Array.isArray(G.players) && G.players.length === snap.players.length ? G.players : null;
    G.players = snap.players.map((pd, i) => {
      const old = prev && prev[i] && prev[i].idx === pd.idx ? prev[i] : null;
      const q = old || {
        idx: pd.idx, name: pd.name, heroId: pd.heroId || null,
        judgments: [], chained: false, facedown: false, buqu: [],
        shenSuSkip: false, shenSuDiscard: false, hand: [],
        equips: { weapon: null, armor: null, horseP: null, horseM: null },
        shaUsed: 0, drunk: false, drunkUsed: false,
        skipDraw: false, skipPlay: false, firstDrawDone: false,
      };
      q.idx = pd.idx; q.name = pd.name;
      q.heroId = pd.heroId || null;   /* 武将名（座位框/日志以武将名称呼） */
      q.identity = pd.identity; q.revealed = pd.revealed;
      q.maxHp = pd.maxHp; q.hp = pd.hp; q.alive = pd.alive; q.chained = pd.chained;
      q.facedown = !!pd.facedown; q.buqu = Array.isArray(pd.buqu) ? pd.buqu : [];
      q.shenSuSkip = !!pd.shenSuSkip; q.shenSuDiscard = !!pd.shenSuDiscard;
      q.handCount = pd.handCount;
      q.hand = (pd.hand || []).map(d => ({ ...d }));
      q.judgments = pd.judgments.map(d => ({ ...d }));
      q.equips = {
        weapon: pd.equips.weapon ? { ...pd.equips.weapon } : null,
        armor: pd.equips.armor ? { ...pd.equips.armor } : null,
        horseP: pd.equips.horseP ? { ...pd.equips.horseP } : null,
        horseM: pd.equips.horseM ? { ...pd.equips.horseM } : null,
      };
      q.isHuman = pd.idx === snap.you;
      /* 主动技 used 标记随快照同步（回合开始由 host 重置后自动恢复按钮） */
      q.zhiHengUsed = !!pd.zhiHengUsed; q.qingNangUsed = !!pd.qingNangUsed;
      q.jieYinUsed = !!pd.jieYinUsed; q.liJianUsed = !!pd.liJianUsed; q.fanJianUsed = !!pd.fanJianUsed;
      q.rendeCount = pd.rendeCount || 0; q.rendeHealed = !!pd.rendeHealed;
      return q;
    });
    UIState.human = G.players[snap.you] || null;
    G.frozen = false;
    UIState.busy = false;
    /* 进行中的目标选择/手牌区点选随快照重置 */
    if (UIState.targeting && UIState.targeting._resolve) {
      const r = UIState.targeting._resolve;
      UIState.targeting = null; r(null);
    }
    if (UIState.pick && UIState.pick._resolve) {
      const r = UIState.pick._resolve;
      UIState.pick = null;
      showPickHint('');
      r(null);
    }
    resetSelection();
    if (first) {
      this._boardReady = true;
      buildBoard();
      if (this._startIdentity) {
        Bridge.appendLog(`【${G.mode.name}】联机对局开始！（房主运行引擎，你通过快照同步）`, 'sys');
        Bridge.appendLog(`你的座位：${snap.you + 1}号位，你的身份：${IDENTITY[this._startIdentity].name}。`, 'sys');
        if (this._startHeroId && heroById(this._startHeroId)) Bridge.appendLog(`你的武将：${heroById(this._startHeroId).name}（体力 ${heroById(this._startHeroId).hp}）。`, 'sys');
        this._startIdentity = null;
        this._startHeroId = null;
      }
    }
    updateAll();
  },

  /* ---------- client：决策询问 → 本地弹窗 → 回传 ---------- */
  handleAsk(msg) {
    const { qid, kind } = msg;
    if (kind === 'play') {
      this._playQid = qid;
      /* 兜底：出牌询问到达时强制镜像 phase，防止快照滞后导致手牌/结束按钮不解锁 */
      G.phase = '出牌阶段';
      UIState.busy = false;
      updateAll();
      return;
    }
    /* host 视角的「（你）」对远程玩家无意义，弹窗文本统一去除 */
    if (msg.prompt) msg.prompt = String(msg.prompt).replace(/（你）/g, '');
    if (msg.targetName) msg.targetName = String(msg.targetName).replace(/（你）/g, '');
    (async () => {
      let value = null;
      try {
        switch (kind) {
          case 'bool': value = await this.uiAskBool(msg); break;
          case 'save': value = await this.uiAskSave(msg); break;
          case 'wuxie': value = await this.uiAskWuxie(msg); break;
          case 'playOutSha': value = await this.uiAskPlayOutSha(msg); break;
          case 'shaFollow': value = await this.uiAskShaFollow(msg); break;
          case 'hand1': value = await this.uiChooseHandCard(msg); break;
          case 'handN': value = await this.uiChooseHandCards(msg); break;
          case 'region': value = await this.uiChooseRegion(msg); break;
          case 'pool': value = await this.uiChoosePool(msg); break;
          case 'target': value = await this.uiAskTarget(msg); break;
          case 'suit': value = await this.uiAskSuit(msg); break;
          case 'choices': value = await this.uiAskChoices(msg); break;
          case 'guanxing': value = await this.uiGuanXing(msg); break;
        }
      } catch (e) { console.error(e); value = null; }
      this.send({ t: 'ans', qid, value });
    })();
  },

  async uiAskBool(msg) {
    const labels = {
      dodge: { title: '是否使用【闪】？', yes: '使用【闪】', no: '不闪' },
      bagua: { title: '是否发动【八卦阵】判定？', yes: '发动判定', no: '不发动' },
      guanshifu: { title: '【贯石斧】', yes: '弃两张牌，强制命中', no: '放弃' },
      hanbing: { title: '【寒冰剑】', yes: '防止伤害，改为弃置其两张牌', no: '正常造成伤害' },
      cixiong: { title: '【雌雄双股剑】', yes: '发动（令其弃牌或你摸牌）', no: '不发动' },
      'cixiong-drop': { title: '【雌雄双股剑】', yes: '弃置一张手牌', no: '令对方摸一张牌' },
      yiji: { title: '【遗计】', yes: '发动（观牌堆顶两张并分配）', no: '不发动' },
      ganglie: { title: '【刚烈】', yes: '发动判定（非红桃则其弃两张牌或受 1 点伤害）', no: '不发动' },
      'ganglie-drop': { title: '【刚烈】', yes: '弃置两张手牌', no: '受到 1 点伤害' },
      jianxiong: { title: '【奸雄】', yes: '获得造成伤害的牌', no: '放弃' },
      kurou: { title: '【苦肉】', yes: '失去 1 点体力，摸两张牌', no: '不发动' },
      hujia: { title: '【护驾】', yes: '打出【闪】护驾', no: '不打出' },
      jijiang: { title: '【激将】', yes: '打出【杀】激将', no: '不打出' },
      'hujia-self': { title: '【护驾】（主公技）', yes: '请求魏势力角色代打【闪】', no: '不发动' },
      'jijiang-self': { title: '【激将】（主公技）', yes: '请求蜀势力角色代打【杀】', no: '不发动' },
      yaowu: { title: '【耀武】', yes: '回复 1 点体力', no: '改为摸一张牌' },
      wangzun: { title: '【妄尊】', yes: '摸一张牌（主公手牌上限-1）', no: '不发动' },
      tuxi: { title: '【突袭】', yes: '放弃摸牌，改为获得手牌', no: '正常摸牌' },
      liuli: { title: '【流离】', yes: '弃牌转移【杀】', no: '不转移' },
      biyue: { title: '【闭月】', yes: '摸一张牌', no: '不发动' },
      tianxiang: { title: '【天香】', yes: '弃红桃手牌，转移伤害', no: '不发动' },
      leiji: { title: '【雷击】', yes: '发动（令一名其他角色判定）', no: '不发动' },
      guidao: { title: '【鬼道】', yes: '打出黑色手牌代替判定牌', no: '不发动' },
      jushou: { title: '【据守】', yes: '摸三张牌并翻面（下回合跳过）', no: '不发动' },
      'shensu-draw': { title: '【神速】', yes: '跳过摸牌阶段，视为使用【杀】', no: '正常摸牌' },
      'shensu-discard': { title: '【神速】', yes: '弃装备牌并跳过出牌阶段', no: '不发动' },
      'guhuo-query': { title: '【蛊惑】质疑', yes: '质疑（亮出扣置牌）', no: '不质疑' },
    };
    const l = labels[msg.type] || { title: msg.prompt, yes: '确认', no: '取消' };
    return await showModal({
      title: l.title, prompt: msg.prompt,
      buttons: [{ label: l.yes, value: true, primary: true }, { label: l.no, value: false }],
    }) === true;
  },
  /* 远程目标点选（青囊/结姻/离间/反间/仁德等）：候选发 idx 列表，本端座位点选后回传 idx 数组 */
  async uiAskTarget(msg) {
    const cands = (msg.cands || []).map(i => G.players[i]).filter(q => q && q.alive);
    if (!cands.length) return null;
    const ts = await pickTargetsInteractive({
      candidates: cands, min: 1, max: msg.multi || 1,
      hint: msg.prompt || '请点击座位选择目标',
    });
    if (!ts || !ts.length) return null;
    return ts.map(x => x.idx);
  },

  /* 远程花色选择（反间目标）：与本地弹窗同文案 */
  async uiAskSuit(msg) {
    return await showModal({
      title: '【反间】：选择花色',
      prompt: msg.prompt || '',
      buttons: [
        { label: '♠ 黑桃', value: 'spade', primary: true },
        { label: '♥ 红桃', value: 'heart' },
        { label: '♣ 梅花', value: 'club' },
        { label: '♦ 方块', value: 'diamond' },
      ],
    });
  },

  /* 通用多选弹窗（蛊惑声明等）：host 下发 options，本端 showModal 后回传 value */
  async uiAskChoices(msg) {
    const buttons = (msg.options || []).map(o => ({ label: o.label, value: o.value }));
    return await showModal({
      title: msg.title || '请选择', prompt: msg.prompt || '',
      buttons,
    });
  },

  async uiAskSave(msg) {
    const buttons = [];
    if (msg.peach) buttons.push({ label: '使用【桃】救 ' + msg.targetName, value: 'peach', primary: true });
    if (msg.jiu) buttons.push({ label: '使用【酒】自救', value: 'jiu', primary: true });
    buttons.push({ label: '不救', value: null });
    return await showModal({
      title: msg.self ? '你处于濒死状态！' : `${msg.targetName} 处于濒死状态！`,
      prompt: msg.self ? '是否使用【桃】/【酒】回复 1 点体力？' : '是否对其使用【桃】？',
      buttons,
    });
  },
  async uiAskWuxie(msg) {
    const me = UIState.human;
    if (!me || !me.hand.some(c => c.name === '无懈可击')) return null;
    const ctx = {
      user: G.players[msg.userIdx] || { name: '？', idx: -1 },
      trick: { name: msg.trickName },
      target: msg.targetIdx != null ? G.players[msg.targetIdx] : null,
      countering: msg.countering,
    };
    const { promise } = askWuxieDialog(me, ctx);
    const card = await promise;
    return card ? card.uid : null;
  },
  async uiAskPlayOutSha(msg) {
    let title = msg.prompt;
    if (msg.type === 'duel') title = `【决斗】：是否打出一张【杀】回应 ${msg.otherName}？`;
    else if (msg.type === 'aoe') title = `【${msg.need === '杀' ? '南蛮入侵' : '万箭齐发'}】：是否打出一张【${msg.need}】？`;
    else if (msg.type === 'jiedao') title = `【借刀杀人】：是否对 ${msg.targetName} 使用一张【杀】？否则将武器交给 ${msg.userName}`;
    return await showModal({
      title, prompt: '',
      buttons: [{ label: '打出', value: true, primary: true }, { label: '不打出', value: false }],
    }) === true;
  },
  async uiAskShaFollow(msg) {
    return await showModal({
      title: '【青龙偃月刀】', prompt: msg.prompt,
      buttons: [{ label: '再使用一张【杀】', value: true, primary: true }, { label: '取消', value: false }],
    }) === true;
  },
  async uiChooseHandCard(msg) {
    /* 手牌区点选：msg.cards 的 uid 匹配本端镜像手牌，点击后回传 uid（火攻展示不可取消） */
    const me = UIState.human;
    if (!me) return null;
    const cands = (msg.cards || []).map(d => me.hand.find(c => c.uid === d.uid)).filter(Boolean);
    if (!cands.length) return null;
    const titles = {
      'huogong-show': '【火攻】：请点击展示一张手牌',
      'huogong-discard': '【火攻】：请点击弃置一张同花色手牌',
      'guicai-pick': '【鬼才】：请点击一张手牌替换判定',
      'cixiong-discard': '【雌雄双股剑】：请点击弃置一张手牌',
      'qingnang-cost': '【青囊】：请点击弃置一张手牌',
      'fanjian-give': '【反间】：请点击选择给予的手牌',
    };
    const r = await pickHandCards({
      cards: cands, min: 1, max: 1,
      prompt: titles[msg.type] || msg.prompt || '请选择一张手牌',
      allowCancel: msg.type !== 'huogong-show',
    });
    return r && r.length ? r[0].uid : null;
  },
  async uiChooseHandCards(msg) {
    /* 手牌区点选：need 张选满自动确认；min 任意张语义需点确认；discard-phase 无取消 */
    const me = UIState.human;
    if (!me) return null;
    const cands = (msg.cards || []).map(d => me.hand.find(c => c.uid === d.uid)).filter(Boolean);
    if (!cands.length) return null;
    const min = msg.min != null ? msg.min : msg.need;
    const r = await pickHandCards({
      cards: cands,
      min: min != null ? min : 1,
      max: msg.need != null ? msg.need : cands.length,
      prompt: msg.prompt || '请选择手牌',
      allowCancel: msg.cancel !== false,
    });
    return r ? r.map(c => c.uid) : null;
  },
  async uiChooseRegion(msg) {
    const items = msg.items || [];
    if (!items.length) return null;
    /* 自己的区域（手牌+装备区，无背面牌）：手牌区点选；他人的牌（背面）/判定区保留弹窗 */
    const me = UIState.human;
    if (!msg.ownerName && me && items.every(it => !it.hidden && it.def)) {
      const handCands = [], eqCands = [];
      items.forEach(it => {
        const card = me.hand.find(c => c.uid === it.def.uid);
        if (card) { handCands.push(card); return; }
        const eq = [me.equips.weapon, me.equips.armor, me.equips.horseP, me.equips.horseM].find(c => c && c.uid === it.def.uid);
        if (eq) eqCands.push(eq);
      });
      const need = msg.need || 1;
      if (handCands.length + eqCands.length === items.length) {
        const r = await pickHandCards({
          cards: handCands, equips: eqCands, min: need, max: need,
          prompt: msg.prompt || '请点击选择要弃置的牌',
          allowCancel: true,
        });
        if (!r) return null;
        return r.map(c => items.findIndex(it => it.def && it.def.uid === c.uid)).filter(i => i >= 0);
      }
    }
    const r2 = await showModal({
      title: msg.type === 'takeFrom' ? '获得一张牌' : '选择要弃置的牌',
      prompt: msg.prompt + (msg.ownerName ? `（目标：${msg.ownerName}）` : ''),
      cards: items.map((it, i) => ({ card: it.def, hidden: it.hidden, label: it.label, _i: i })),
      multiSelect: msg.need > 1,
      need: msg.need,
      buttons: msg.type === 'discard2'
        ? [{ label: '确认（选满后可用）', value: '__pick', primary: true, disabled: true }, { label: '取消', value: null }]
        : [{ label: '确认（选满后可用）', value: '__pick', primary: true, disabled: true }],
    });
    if (!r2) return null;
    return Array.isArray(r2) ? r2.map(x => x._i) : r2._i;
  },
  async uiChoosePool(msg) {
    /* 首选中央亮牌区点选（wugu 广播已先渲染全部候选牌）；亮牌区缺失时兜底弹窗 */
    if (wuguCtx && wuguCtx.pool.length && (msg.pool || []).every(d => wuguCtx.pool.some(c => c.uid === d.uid))) {
      return await new Promise(resolve => {
        this._poolWait = resolve;
        renderWuguBoard();
      });
    }
    const r = await showModal({
      title: '【五谷丰登】', prompt: msg.prompt,
      cards: (msg.pool || []).map(d => ({ card: d })),
      buttons: [],
    });
    return r && r.card ? r.card.uid : null;
  },
  async uiGuanXing(msg) {
    /* 观星（诸葛亮）：同款官方风弹窗（摘要牌直接渲染），点击切换顶/底，30s 自动提交；
     * 回传 {top:[uids], bottom:[uids]}，host 端按 uid 映射回实体牌 */
    const cards = msg.cards || [];
    if (!cards.length) return null;
    const r = await openGuanXingDialog(cards, 30);
    return { top: r.top.map(c => c.uid), bottom: r.bottom.map(c => c.uid) };
  },

  onGameOver(msg) {
    if (!this.clientMode) return;
    G.winner = msg.winner ? { side: msg.winner.side, text: msg.winner.text } : null;
    G.over = true;
    (msg.players || []).forEach((pd, i) => {
      const mp = G.players[i];
      if (mp) { mp.identity = pd.identity; mp.revealed = true; mp.alive = pd.alive; }
    });
    showGameOverOverlay();
  },
  backToRoomLocal() {
    this.inGame = false;
    this._boardReady = false;
    this._playQid = null;
    wuguHide();
    clearDiscardLog();   /* 清空弃牌记录区 */
    G.frozen = true;
    closeModal(); resetSelection();
    UIState.busy = false; UIState.human = null; UIState.endResolve = null;
    this.showScreen('screen-room');
    this.renderRoom();
  },
  backToRoom() {
    if (this.hosting) {
      G.frozen = true;
      this.inGame = false;
      this._boardReady = false;
      this._playQid = null;
      closeModal(); resetSelection();
      UIState.busy = false; UIState.human = null; UIState.endResolve = null;
      this.sendAll({ t: 'back-room' });
      this.showScreen('screen-room');
      this.renderRoom();
    } else {
      /* 加入者没有下发的对局，等同本地回房 */
      this.backToRoomLocal();
    }
  },
};

/* 大厅 / 房间界面事件绑定（script 位于 body 尾，DOM 已就绪） */
(function initNetUI() {
  const $ = id => document.getElementById(id);
  const nameInput = $('lobby-name');
  const status = $('lobby-status');
  if (!$('btn-create-room')) return;
  $('btn-create-room').addEventListener('click', () => Net.createRoom());
  $('btn-join-room').addEventListener('click', () => {
    const rid = ($('join-room-id').value || '').trim();
    if (!/^\d{4,8}$/.test(rid)) { status.textContent = '请输入 4-8 位数字房间号'; return; }
    Net.joinRoom(rid);
  });
  $('btn-lobby-back').addEventListener('click', () => Net.showScreen('screen-mode'));
  $('btn-room-start').addEventListener('click', () => Net.startNetGame());
  $('btn-room-leave').addEventListener('click', () => Net.leaveRoom());
  nameInput.addEventListener('keydown', e => { if (e.key === 'Enter') Net.createRoom(); });
})();

window.Net = Net;
