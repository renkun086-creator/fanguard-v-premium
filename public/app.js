(function () {
  'use strict';

  const LS_DECKS_KEY = 'fanguard_v_decks_v1';
  const LS_NICK_KEY = 'fanguard_v_nick_v1';

  const app = {
    cards: [],
    cardMap: {},
    cardBackUrl: null,
    starterDecks: [],
    decks: [],
    socket: null,
    mode: null, // 'single' | 'multi'
    room: null,
    role: 0, // 0 = P1, 1 = P2, -1 = Spectator
    perspective: 0, // which player is at bottom of board
    gameState: null,
    waitingRandom: false,
    sfxEnabled: true,
    sfxVolume: 0.5,
    audioCtx: null,

    // Board interaction state
    mulliganSelected: new Set(),
    selectedHandUid: null,
    selectedCircle: null, // { side: 'self'|'opp', circle: 'VC'|'FL'|... }
    useBoost: true,
    pendingSentinelUid: null,
    lastBannerTs: 0,

    // Deck Builder state
    editingDeck: null,
  };

  // --- DOM Helpers ---
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function toast(msg, ms = 2600) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function playSfx(type = 'click') {
    if (!app.sfxEnabled) return;
    try {
      if (!app.audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        app.audioCtx = new AC();
      }
      const ctx = app.audioCtx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      const now = ctx.currentTime;
      const vol = Math.max(0.02, app.sfxVolume * 0.16);
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

      if (type === 'trigger') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(520, now);
        osc.frequency.exponentialRampToValueAtTime(980, now + 0.12);
      } else if (type === 'attack') {
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.exponentialRampToValueAtTime(110, now + 0.12);
      } else {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(440, now);
        osc.frequency.exponentialRampToValueAtTime(600, now + 0.08);
      }
      osc.start(now);
      osc.stop(now + 0.15);
    } catch (_) {}
  }

  function clanClass(clan) {
    return 'clan-' + String(clan || '').replace(/[^a-zA-Z0-9]/g, '');
  }

  function getCardImageUrl(cardId) {
    const def = app.cardMap[cardId];
    return def && def.imageUrl ? def.imageUrl : null;
  }

  // --- Data Loading ---
  async function loadServerData() {
    const [cardsRes, decksRes] = await Promise.all([
      fetch('/api/cards').then((r) => r.json()),
      fetch('/api/starter-decks').then((r) => r.json()),
    ]);
    applyCardsPayload(cardsRes);
    app.starterDecks = decksRes.decks || [];
    loadLocalDecks();
    populateDeckSelects();
    renderDeckBuilder();
    renderCardStudio();
  }

  function applyCardsPayload(payload) {
    app.cards = payload.cards || [];
    app.cardMap = {};
    for (const c of app.cards) app.cardMap[c.id] = c;
    if (payload.cardBackUrl !== undefined) {
      app.cardBackUrl = payload.cardBackUrl;
      updateCardBackPreview();
    }
    populateClanFilter();
  }

  function updateCardBackPreview() {
    const el = $('#inspector-card-back');
    if (!el) return;
    if (app.cardBackUrl) {
      el.innerHTML = `<img src="${app.cardBackUrl}" alt="Card Back" style="width:100%;height:100%;object-fit:cover;" />`;
    } else {
      el.innerHTML = `<span>VANGUARD<br />V-PREMIUM</span>`;
    }
  }

  function loadLocalDecks() {
    let saved = [];
    try {
      saved = JSON.parse(localStorage.getItem(LS_DECKS_KEY) || '[]');
    } catch (_) {
      saved = [];
    }
    if (!Array.isArray(saved) || saved.length === 0) {
      saved = JSON.parse(JSON.stringify(app.starterDecks));
      localStorage.setItem(LS_DECKS_KEY, JSON.stringify(saved));
    }
    app.decks = saved;
    if (!app.editingDeck && app.decks.length > 0) {
      app.editingDeck = JSON.parse(JSON.stringify(app.decks[0]));
    }
  }

  function saveLocalDecks() {
    localStorage.setItem(LS_DECKS_KEY, JSON.stringify(app.decks));
    populateDeckSelects();
  }

  function populateDeckSelects() {
    const selects = ['#single-p1-deck', '#single-p2-deck', '#rw-deck-select', '#db-deck-select'];
    for (const sel of selects) {
      const el = $(sel);
      if (!el) continue;
      const prev = el.value;
      el.innerHTML = '';
      app.decks.forEach((d, idx) => {
        const opt = document.createElement('option');
        opt.value = d.id || String(idx);
        opt.textContent = `${d.name} (${d.clan || 'V-Premium'})`;
        el.appendChild(opt);
      });
      if (prev && Array.from(el.options).some((o) => o.value === prev)) {
        el.value = prev;
      } else if (sel === '#single-p2-deck' && el.options.length > 1) {
        el.selectedIndex = 1;
      }
    }
  }

  function getDeckById(id) {
    return app.decks.find((d) => d.id === id) || app.decks[0];
  }

  // --- Navigation & Views ---
  function switchTab(tabName) {
    $$('.nav-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
    if (tabName === 'fight') {
      if (app.gameState) showView('view-board');
      else if (app.room) showView('view-room-wait');
      else showView('view-home');
    } else if (tabName === 'deckbuilder') {
      showView('view-deckbuilder');
      renderDeckBuilder();
    } else if (tabName === 'cards') {
      showView('view-cards');
      renderCardStudio();
    }
  }

  function showView(viewId) {
    $$('.view').forEach((v) => v.classList.add('hidden'));
    const target = $('#' + viewId);
    if (target) target.classList.remove('hidden');
  }

  // --- Card Inspector (Right Sidebar) ---
  function inspectCard(cardObj) {
    if (!cardObj || cardObj.hidden) return;
    const def = app.cardMap[cardObj.cardId || cardObj.id] || cardObj;
    const imgUrl = getCardImageUrl(def.id || cardObj.cardId);
    const artWrap = $('#inspector-art-wrap');
    if (imgUrl) {
      artWrap.innerHTML = `<img src="${imgUrl}" alt="${def.name}" />`;
    } else {
      artWrap.innerHTML = `
        <div class="vg-card ${clanClass(def.clan)}" style="width:100%;height:100%;border-radius:0;">
          <div class="vg-card-overlay-top"><span>G${def.grade}</span><span>${def.displayId || def.id}</span></div>
          <div class="vg-card-name-fallback" style="font-size:15px;padding:10px;">${def.name}</div>
          <div class="vg-card-overlay-bot"><span class="pwr-badge">PWR ${def.power}</span><span>SHD ${def.shield}</span></div>
        </div>`;
    }

    const pills = [
      `<span class="meta-pill">G${def.grade}</span>`,
      `<span class="meta-pill">PWR ${Number(def.power).toLocaleString()}</span>`,
      `<span class="meta-pill">SHD ${Number(def.shield).toLocaleString()}</span>`,
      `<span class="meta-pill">${def.clan}${def.race ? ' · ' + def.race : ''}</span>`,
    ];
    if (def.gift) pills.push(`<span class="meta-pill gift-${def.gift}">Gift: ${def.gift}</span>`);
    if (def.trigger) pills.push(`<span class="meta-pill trigger">${def.trigger} Trigger</span>`);
    if (def.sentinel) pills.push(`<span class="meta-pill trigger">Sentinel</span>`);

    $('#inspector-info').innerHTML = `
      <h3 class="inspector-title">${def.name}</h3>
      <div class="muted">${def.displayId || def.id}</div>
      <div class="inspector-meta">${pills.join('')}</div>
      <div class="inspector-skill">${def.skill || 'No card text.'}</div>
    `;
  }

  // --- Card Element Builder ---
  function createCardEl(card, opts = {}) {
    const el = document.createElement('div');
    const def = app.cardMap[card.cardId || card.id] || card;
    const imgUrl = !card.faceDown && !card.hidden ? getCardImageUrl(def.id || card.cardId) : null;

    el.className = `vg-card ${card.isProtectMarker ? 'protect-marker' : clanClass(def.clan)}`;
    if (card.rested) el.classList.add('rested');
    if (opts.selected) el.classList.add('selected-card');

    if (card.faceDown || card.hidden) {
      el.style.background = app.cardBackUrl
        ? `url("${app.cardBackUrl}") center/cover`
        : 'radial-gradient(circle, #1d3a5c, #081320)';
      el.innerHTML = app.cardBackUrl ? '' : `<div class="vg-card-name-fallback" style="margin:auto;color:#67e8f9;">VG</div>`;
    } else {
      const displayPower = opts.effectivePower !== undefined ? opts.effectivePower : def.power;
      const displayCrit = opts.effectiveCrit !== undefined ? opts.effectiveCrit : (def.critical || 1);
      el.innerHTML = `
        ${imgUrl ? `<img class="vg-card-img" src="${imgUrl}" alt="${def.name}" loading="lazy" />` : ''}
        <div class="vg-card-overlay-top">
          <span>G${def.grade}</span>
          <span>${def.gift ? def.gift[0] : (def.trigger ? def.trigger[0] : '')}</span>
        </div>
        ${!imgUrl ? `<div class="vg-card-name-fallback">${def.name}</div>` : ''}
        <div class="vg-card-overlay-bot">
          <span class="pwr-badge">${displayPower >= 1000 ? (displayPower / 1000) + 'k' : displayPower}</span>
          ${displayCrit > 1 ? `<span class="crit-badge">★${displayCrit}</span>` : (def.shield > 0 ? `<span style="color:#93c5fd">🛡${def.shield / 1000}k</span>` : '')}
        </div>
      `;
      el.addEventListener('mouseenter', () => inspectCard(def));
      let pressTimer = null;
      el.addEventListener('touchstart', () => {
        pressTimer = setTimeout(() => {
          inspectCard(def);
          if (window.innerWidth <= 1024) openMobileDrawer();
        }, 420);
      }, { passive: true });
      el.addEventListener('touchend', () => clearTimeout(pressTimer));
      el.addEventListener('touchmove', () => clearTimeout(pressTimer));
    }
    return el;
  }

  // --- Socket.IO Multiplayer ---
  function initSocket() {
    app.socket = io();
    const badge = $('#conn-badge');

    app.socket.on('connect', () => {
      badge.textContent = '● Online';
      badge.classList.remove('offline');
      $('#lobby-status-text').textContent = 'Connected';
    });

    app.socket.on('disconnect', () => {
      badge.textContent = '● Offline';
      badge.classList.add('offline');
      $('#lobby-status-text').textContent = 'Disconnected — reconnecting...';
    });

    app.socket.on('lobby:update', ({ rooms, queueSize }) => {
      renderLobbyRooms(rooms, queueSize);
    });

    app.socket.on('room:update', ({ room, role, gameState }) => {
      app.mode = 'multi';
      app.room = room;
      app.role = role;
      app.perspective = role === 1 ? 1 : 0;
      app.gameState = gameState;

      if (gameState) {
        showView('view-board');
        renderBoard();
      } else {
        showView('view-room-wait');
        renderRoomWait();
      }
    });

    app.socket.on('room:chat', ({ sender, text }) => {
      const log = $('#rw-chat-log');
      if (!log) return;
      const line = document.createElement('div');
      line.innerHTML = `<strong style="color:var(--cyan)">${escapeHtml(sender)}:</strong> ${escapeHtml(text)}`;
      log.appendChild(line);
      log.scrollTop = log.scrollHeight;
    });
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function renderLobbyRooms(rooms, queueSize) {
    const list = $('#lobby-rooms-list');
    const q = ($('#lobby-search').value || '').toLowerCase();
    const filtered = (rooms || []).filter((r) =>
      r.title.toLowerCase().includes(q) || r.hostName.toLowerCase().includes(q)
    );
    $('#lobby-status-text').textContent = `Connected · ${rooms.length} room(s) · ${queueSize} in queue`;

    if (filtered.length === 0) {
      list.innerHTML = `<div class="empty-state">No rooms are open yet. Create the first one.</div>`;
      return;
    }

    list.innerHTML = '';
    for (const r of filtered) {
      const row = document.createElement('div');
      row.className = 'room-item';
      const canJoin = r.status === 'WAITING' && r.playerCount < 2;
      row.innerHTML = `
        <div>
          <strong>${escapeHtml(r.title)}</strong>
          ${r.isPrivate ? '<span class="meta-pill">🔒 Private</span>' : ''}
          <span class="meta-pill">${r.status === 'IN_GAME' ? 'In Fight' : 'Waiting'}</span>
          <div class="muted">Host: ${escapeHtml(r.hostName)} · Players: ${r.playerCount}/2 · Spectators: ${r.spectatorCount}</div>
        </div>
        <div class="btn-row" style="margin:0;">
          ${canJoin ? `<button class="btn-cyan-pill small" data-join="${r.id}" data-priv="${r.isPrivate}">Join</button>` : ''}
          <button class="btn-outline small" data-spec="${r.id}" data-priv="${r.isPrivate}">Spectate</button>
        </div>
      `;
      list.appendChild(row);
    }

    list.querySelectorAll('[data-join]').forEach((btn) => {
      btn.addEventListener('click', () => joinRoomPrompt(btn.dataset.join, btn.dataset.priv === 'true', false));
    });
    list.querySelectorAll('[data-spec]').forEach((btn) => {
      btn.addEventListener('click', () => joinRoomPrompt(btn.dataset.spec, btn.dataset.priv === 'true', true));
    });
  }

  function getNickname() {
    const val = ($('#lobby-nickname').value || '').trim() || localStorage.getItem(LS_NICK_KEY) || 'Cardfighter';
    localStorage.setItem(LS_NICK_KEY, val);
    return val;
  }

  function joinRoomPrompt(roomId, isPrivate, spectate) {
    let password = '';
    if (isPrivate) {
      password = window.prompt('Enter room password:') || '';
    }
    app.socket.emit('room:join', { roomId, password, nickname: getNickname(), spectate }, (res) => {
      if (!res || !res.ok) toast(res?.error || 'Could not join room.');
    });
  }

  function renderRoomWait() {
    const r = app.room;
    if (!r) return;
    $('#rw-title').textContent = r.title;
    $('#rw-code').textContent = `Room ID: ${r.id} · ${r.isPrivate ? 'Private' : 'Public'} · Spectators: ${r.spectatorCount}`;

    [0, 1].forEach((i) => {
      const p = r.players[i];
      $(`#rw-p${i}-name`).textContent = p ? p.nickname : 'Waiting for opponent...';
      $(`#rw-p${i}-deck`).textContent = p ? p.deckName : '—';
      const st = $(`#rw-p${i}-ready`);
      st.textContent = p ? (p.ready ? '✓ READY' : 'Not Ready') : 'Empty Seat';
      st.classList.toggle('ready', Boolean(p && p.ready));
    });

    const isPlayer = app.role === 0 || app.role === 1;
    $('#rw-deck-bar').classList.toggle('hidden', !isPlayer);
    if (isPlayer) {
      const me = r.players[app.role];
      $('#btn-room-ready').textContent = me && me.ready ? 'Cancel Ready' : 'Ready up';
    }
  }

  // --- Action Dispatcher (Works identically for Single-Player & Online Multiplayer!) ---
  function dispatchGameAction(action, overridePlayerIndex) {
    if (!app.gameState) return;
    const actingPlayer = overridePlayerIndex !== undefined ? overridePlayerIndex : app.perspective;

    if (app.mode === 'single') {
      const res = window.VanguardEngine.applyAction(app.gameState, actingPlayer, action);
      if (!res.ok) {
        toast(res.error);
        return;
      }
      app.gameState = res.state;
      // Auto-switch perspective in "Play both sides" when the other player must act!
      if (app.gameState.phase === 'MULLIGAN') {
        if (app.gameState.players[0].mulliganDone && !app.gameState.players[1].mulliganDone) {
          app.perspective = 1;
        }
      } else if (app.gameState.pendingPrompt) {
        app.perspective = app.gameState.pendingPrompt.playerIndex;
      } else if (app.gameState.battle && app.gameState.battle.step === 'GUARD') {
        app.perspective = 1 - app.gameState.activePlayer;
      } else if (app.gameState.phase !== 'GAME_OVER') {
        app.perspective = app.gameState.activePlayer;
      }
      renderBoard();
    } else if (app.mode === 'multi') {
      app.socket.emit('game:action', action, (res) => {
        if (res && !res.ok) toast(res.error);
      });
    }
  }

  // --- Game Board Renderer ---
  function renderBoard() {
    const s = app.gameState;
    if (!s) return;

    const selfIdx = app.perspective;
    const oppIdx = 1 - selfIdx;
    const selfP = s.players[selfIdx];
    const oppP = s.players[oppIdx];
    const isMyTurn = s.activePlayer === selfIdx;
    const canControl = app.mode === 'single' || app.role === selfIdx;

    // Show switch view button only in single-player mode
    $('#btn-switch-perspective').classList.toggle('hidden', app.mode !== 'single');

    // Animated banner
    if (s.banner && s.banner.ts !== app.lastBannerTs) {
      app.lastBannerTs = s.banner.ts;
      const bannerEl = $('#board-banner');
      bannerEl.textContent = s.banner.text;
      bannerEl.classList.remove('hidden');
      playSfx('trigger');
      clearTimeout(bannerEl._t);
      bannerEl._t = setTimeout(() => bannerEl.classList.add('hidden'), 1800);
    }

    // Turn & Phase Rail
    $('#hud-turn').textContent = `TURN ${s.turn}`;
    $('#hud-turn-player').textContent = `${s.players[s.activePlayer].name} · ${s.phase}`;
    $$('.phase-step').forEach((st) => {
      st.classList.toggle('active', st.dataset.phase === s.phase);
    });

    // Primary Phase Button
    const phaseBtn = $('#btn-primary-phase');
    if (s.phase === 'MULLIGAN') {
      phaseBtn.textContent = selfP.mulliganDone ? 'Waiting...' : 'Confirm Mulligan';
      phaseBtn.disabled = !canControl || selfP.mulliganDone;
    } else if (s.battle && s.battle.step === 'GUARD') {
      const isDefender = selfIdx === 1 - s.activePlayer;
      phaseBtn.textContent = isDefender ? (s.guardianCircle.length ? 'Confirm Guard' : 'No Guard') : 'Opponent Guarding...';
      phaseBtn.disabled = !canControl || !isDefender;
    } else if (s.phase === 'RIDE') {
      phaseBtn.textContent = 'Skip Ride → Main';
      phaseBtn.disabled = !canControl || !isMyTurn;
    } else if (s.phase === 'MAIN') {
      phaseBtn.textContent = s.turn === 1 ? 'End Turn (T1)' : 'Go to Battle →';
      phaseBtn.disabled = !canControl || !isMyTurn;
    } else if (s.phase === 'BATTLE') {
      phaseBtn.textContent = 'End Turn →';
      phaseBtn.disabled = !canControl || !isMyTurn || Boolean(s.battle);
    } else {
      phaseBtn.textContent = 'Game Over';
      phaseBtn.disabled = true;
    }

    // Opponent Hand
    $('#opp-info-tag').textContent = `${oppP.name} (${oppP.clan}) · HAND ${oppP.hand.length}`;
    const oppHandEl = $('#opp-hand-cards');
    oppHandEl.innerHTML = '';
    oppP.hand.forEach((c) => {
      const pip = document.createElement('div');
      pip.className = 'opp-card-mini';
      if (c.hidden) {
        if (app.cardBackUrl) pip.style.backgroundImage = `url("${app.cardBackUrl}")`;
      } else {
        const img = getCardImageUrl(c.cardId);
        if (img) pip.style.backgroundImage = `url("${img}")`;
        pip.addEventListener('mouseenter', () => inspectCard(c));
      }
      oppHandEl.appendChild(pip);
    });

    // Zones counts
    $('#opp-deck-count').textContent = oppP.deckCount !== undefined ? oppP.deckCount : oppP.deck.length;
    $('#opp-drop-count').textContent = oppP.drop.length;
    $('#opp-bind-count').textContent = oppP.bind.length;
    $('#opp-damage-count').textContent = oppP.damage.length;
    $('#opp-gift-status').textContent = oppP.giftChoice ? `${oppP.giftChoice.type} ${oppP.giftChoice.variant === 1 ? 'I' : 'II'}` : '—';

    $('#self-deck-count').textContent = selfP.deckCount !== undefined ? selfP.deckCount : selfP.deck.length;
    $('#self-drop-count').textContent = selfP.drop.length;
    $('#self-bind-count').textContent = selfP.bind.length;
    $('#self-damage-count').textContent = selfP.damage.length;
    $('#self-gift-status').textContent = selfP.giftChoice ? `${selfP.giftChoice.type} ${selfP.giftChoice.variant === 1 ? 'I' : 'II'}` : '—';

    // Trigger Zones
    renderTriggerSlot('#opp-trigger-slot', oppP.triggerZone);
    renderTriggerSlot('#self-trigger-slot', selfP.triggerZone);

    // Damage Zones
    renderDamageZone('#opp-damage-cards', oppP.damage, false);
    renderDamageZone('#self-damage-cards', selfP.damage, canControl);

    // Dynamic Accel Circles
    syncAccelCircles('#opp-front-row', oppP, 'opp');
    syncAccelCircles('#self-front-row', selfP, 'self');

    // Render all circles
    $$('.circle-slot').forEach((slot) => {
      const side = slot.dataset.side;
      const cKey = slot.dataset.circle;
      const pIdx = side === 'self' ? selfIdx : oppIdx;
      const pObj = s.players[pIdx];
      const unit = pObj.circles[cKey];
      const markers = pObj.giftMarkers[cKey] || [];

      slot.innerHTML = `<span class="c-mark">${cKey === 'VC' ? 'V' : (cKey.startsWith('ACCEL_') ? 'A' : 'R')}</span>`;
      slot.classList.remove('selectable', 'selected');

      if (app.selectedCircle && app.selectedCircle.side === side && app.selectedCircle.circle === cKey) {
        slot.classList.add('selected');
      }

      // Highlight selectable targets
      if (canControl) {
        if (s.pendingPrompt && s.pendingPrompt.type === 'PLACE_GIFT_MARKER' && s.pendingPrompt.playerIndex === selfIdx && side === 'self' && s.pendingPrompt.validCircles.includes(cKey)) {
          slot.classList.add('selectable');
        } else if (s.phase === 'MAIN' && isMyTurn && side === 'self' && app.selectedHandUid && cKey !== 'VC') {
          slot.classList.add('selectable');
        } else if (s.phase === 'BATTLE' && isMyTurn && !s.battle && side === 'opp' && app.selectedCircle && app.selectedCircle.side === 'self' && unit && (cKey === 'VC' || cKey === 'FL' || cKey === 'FR' || cKey.startsWith('ACCEL_'))) {
          slot.classList.add('selectable');
        }
      }

      if (unit) {
        const effPwr = window.VanguardEngine.getUnitPower(s, pIdx, cKey);
        const effCrit = window.VanguardEngine.getUnitCritical(s, pIdx, cKey);
        const cardEl = createCardEl(unit, { effectivePower: effPwr, effectiveCrit: effCrit });
        slot.appendChild(cardEl);
      }

      if (cKey === 'VC') {
        const soulBadge = document.createElement('div');
        soulBadge.className = 'soul-badge';
        soulBadge.textContent = `SOUL ${pObj.soul.length}`;
        slot.appendChild(soulBadge);
      }

      if (markers.length > 0) {
        const gm = document.createElement('div');
        gm.className = 'gift-marker-pill';
        gm.textContent = markers.length > 1 ? `${markers[0]} ×${markers.length}` : markers[0];
        slot.appendChild(gm);
      }
    });

    // Guardian Circle & Battle HUD
    const gCards = $('#guardian-cards');
    gCards.innerHTML = '';
    s.guardianCircle.forEach((g) => gCards.appendChild(createCardEl(g)));

    const bHud = $('#battle-hud');
    if (s.battle) {
      const atkIdx = s.activePlayer;
      const defIdx = 1 - atkIdx;
      const atkPwr = window.VanguardEngine.getUnitPower(s, atkIdx, s.battle.attackerCircle)
        + (s.battle.boosterCircle ? window.VanguardEngine.getUnitPower(s, atkIdx, s.battle.boosterCircle) : 0);
      const defPwr = window.VanguardEngine.getUnitPower(s, defIdx, s.battle.targetCircle) + s.battle.guardShield;
      bHud.textContent = s.battle.perfectGuarded
        ? `⚔ ${atkPwr.toLocaleString()} vs PERFECT GUARD!`
        : `⚔ ${atkPwr.toLocaleString()} vs 🛡 ${defPwr.toLocaleString()} (${s.battle.step})`;
      bHud.classList.remove('hidden');
    } else {
      bHud.classList.add('hidden');
    }

    // Active Player Hand
    const handEl = $('#self-hand-cards');
    handEl.innerHTML = '';
    selfP.hand.forEach((c) => {
      const isSel = s.phase === 'MULLIGAN'
        ? app.mulliganSelected.has(c.uid)
        : (app.selectedHandUid === c.uid || app.pendingSentinelUid === c.uid);
      const cardEl = createCardEl(c, { selected: isSel });
      cardEl.addEventListener('click', () => handleHandCardClick(c));
      handEl.appendChild(cardEl);
    });

    // Contextual Hand Action Buttons & Prompt Toast
    renderContextControls(s, selfIdx, isMyTurn, canControl);

    // Fight Log
    renderFightLog(s.log);

    // Pending Prompt Modals (Imaginary Gift / Trigger Target / Game Over)
    handlePendingModals(s, selfIdx, canControl);
  }

  function renderTriggerSlot(selector, card) {
    const el = $(selector);
    el.innerHTML = '';
    if (card) {
      const c = createCardEl(card);
      c.style.width = '48px';
      c.style.height = '64px';
      el.appendChild(c);
    }
  }

  function renderDamageZone(selector, cards, interactive) {
    const el = $(selector);
    el.innerHTML = '';
    cards.forEach((c, idx) => {
      const pip = document.createElement('div');
      pip.className = `dmg-card-pip ${c.faceDown ? 'face-down' : ''}`;
      const img = getCardImageUrl(c.cardId);
      if (img && !c.faceDown) pip.style.backgroundImage = `url("${img}")`;
      else pip.textContent = c.faceDown ? 'CB' : `G${c.grade}`;
      pip.title = interactive ? `${c.name} — Click to Counter Blast / Charge` : c.name;
      pip.addEventListener('mouseenter', () => inspectCard(c));
      if (interactive) {
        pip.addEventListener('click', () => {
          dispatchGameAction({ type: 'MANUAL_ACTION', subType: 'TOGGLE_DAMAGE_FLIP', damageIndex: idx });
        });
      }
      el.appendChild(pip);
    });
  }

  function syncAccelCircles(rowSelector, player, side) {
    const row = $(rowSelector);
    row.querySelectorAll('.accel-circle').forEach((n) => n.remove());
    player.accelCircles.forEach((accelKey) => {
      const slot = document.createElement('div');
      slot.className = `circle-slot ${side}-circle accel-circle`;
      slot.dataset.side = side;
      slot.dataset.circle = accelKey;
      slot.addEventListener('click', () => handleCircleClick(side, accelKey));
      row.appendChild(slot);
    });
  }

  function renderContextControls(s, selfIdx, isMyTurn, canControl) {
    const actionsEl = $('#hand-context-actions');
    const promptEl = $('#prompt-toast');
    actionsEl.innerHTML = '';

    if (s.phase === 'MULLIGAN') {
      promptEl.textContent = s.players[selfIdx].mulliganDone
        ? 'Waiting for opponent to confirm mulligan...'
        : 'Click any cards in your hand to mulligan, then click Confirm Mulligan.';
      promptEl.classList.remove('hidden');
      if (canControl && !s.players[selfIdx].mulliganDone) {
        actionsEl.innerHTML = `<button class="btn-gold small" id="ctx-mulligan">Confirm Mulligan (${app.mulliganSelected.size})</button>`;
        $('#ctx-mulligan').onclick = confirmMulligan;
      }
      return;
    }

    if (s.battle && s.battle.step === 'GUARD') {
      const isDef = selfIdx === 1 - s.activePlayer;
      promptEl.textContent = isDef
        ? (app.pendingSentinelUid
            ? 'Select 1 card from hand to discard for your Perfect Guard!'
            : 'GUARD STEP: Click cards in hand to Guard, click a Grade 2 front-row R to Intercept, or click Confirm/No Guard.')
        : 'Waiting for opponent to Guard...';
      promptEl.classList.remove('hidden');
      if (canControl && isDef) {
        actionsEl.innerHTML = `<button class="btn-gold small" id="ctx-guard-done">${s.guardianCircle.length ? 'Confirm Guard' : 'No Guard'}</button>`;
        $('#ctx-guard-done').onclick = () => {
          app.pendingSentinelUid = null;
          dispatchGameAction({ type: 'GUARD_DONE' });
        };
      }
      return;
    }

    if (s.pendingPrompt && s.pendingPrompt.type === 'PLACE_GIFT_MARKER' && s.pendingPrompt.playerIndex === selfIdx) {
      promptEl.textContent = s.pendingPrompt.message;
      promptEl.classList.remove('hidden');
      return;
    }

    if (canControl && isMyTurn) {
      if (s.phase === 'RIDE') {
        promptEl.textContent = 'RIDE PHASE: Click a card of equal or +1 Grade in your hand to Ride, or skip to Main Phase.';
        promptEl.classList.remove('hidden');
        if (app.selectedHandUid) {
          actionsEl.innerHTML = `<button class="btn-cyan-pill small" id="ctx-ride">Ride Selected</button>`;
          $('#ctx-ride').onclick = () => {
            dispatchGameAction({ type: 'RIDE', cardUid: app.selectedHandUid });
            app.selectedHandUid = null;
            playSfx('trigger');
          };
        }
        return;
      }
      if (s.phase === 'MAIN') {
        promptEl.textContent = app.selectedHandUid
          ? 'Click any highlighted Rear-guard (R) circle to Call the selected unit.'
          : 'MAIN PHASE: Click a card in hand to Call to (R), or click Go to Battle.';
        promptEl.classList.remove('hidden');
        if (app.selectedHandUid) {
          actionsEl.innerHTML = `<button class="btn-outline danger tiny" id="ctx-discard">Discard Selected</button>`;
          $('#ctx-discard').onclick = () => {
            dispatchGameAction({ type: 'MANUAL_ACTION', subType: 'DISCARD', cardUid: app.selectedHandUid });
            app.selectedHandUid = null;
          };
        }
        return;
      }
      if (s.phase === 'BATTLE' && !s.battle) {
        promptEl.textContent = app.selectedCircle
          ? 'Now click an opponent front-row unit (V or R) to attack!'
          : 'BATTLE PHASE: Click one of your standing front-row units to declare an attack.';
        promptEl.classList.remove('hidden');
        if (app.selectedCircle && app.selectedCircle.side === 'self') {
          const backKey = window.VanguardEngine.COLUMN_PAIRS[app.selectedCircle.circle];
          const booster = backKey && s.players[selfIdx].circles[backKey];
          if (booster && !booster.rested && booster.grade <= 1) {
            actionsEl.innerHTML = `
              <label class="checkbox-label" style="font-size:12px;">
                <input type="checkbox" id="ctx-boost" ${app.useBoost ? 'checked' : ''} />
                Boost (+${window.VanguardEngine.getUnitPower(s, selfIdx, backKey).toLocaleString()})
              </label>`;
            $('#ctx-boost').onchange = (e) => { app.useBoost = e.target.checked; };
          }
        }
        return;
      }
    }

    promptEl.classList.add('hidden');
  }

  function handleHandCardClick(card) {
    const s = app.gameState;
    if (!s || card.hidden) return;
    const selfIdx = app.perspective;
    if (app.mode === 'multi' && app.role !== selfIdx) return;

    playSfx('click');

    if (s.phase === 'MULLIGAN') {
      if (s.players[selfIdx].mulliganDone) return;
      if (app.mulliganSelected.has(card.uid)) app.mulliganSelected.delete(card.uid);
      else app.mulliganSelected.add(card.uid);
      renderBoard();
      return;
    }

    if (s.battle && s.battle.step === 'GUARD' && selfIdx === 1 - s.activePlayer) {
      if (app.pendingSentinelUid) {
        if (card.uid === app.pendingSentinelUid) {
          app.pendingSentinelUid = null;
          renderBoard();
          return;
        }
        dispatchGameAction({ type: 'GUARD_ADD', cardUid: app.pendingSentinelUid, discardUid: card.uid });
        app.pendingSentinelUid = null;
        return;
      }
      if (card.sentinel) {
        if (s.players[selfIdx].hand.length <= 1) {
          dispatchGameAction({ type: 'GUARD_ADD', cardUid: card.uid });
        } else {
          app.pendingSentinelUid = card.uid;
          toast('Select 1 card in hand to discard for Perfect Guard.');
          renderBoard();
        }
        return;
      }
      dispatchGameAction({ type: 'GUARD_ADD', cardUid: card.uid });
      return;
    }

    app.selectedHandUid = app.selectedHandUid === card.uid ? null : card.uid;
    app.selectedCircle = null;
    renderBoard();
  }

  function handleCircleClick(side, circleKey) {
    const s = app.gameState;
    if (!s) return;
    const selfIdx = app.perspective;
    const canControl = app.mode === 'single' || app.role === selfIdx;
    if (!canControl) return;

    playSfx('click');

    // Placing Force / Protect II marker
    if (s.pendingPrompt && s.pendingPrompt.type === 'PLACE_GIFT_MARKER' && s.pendingPrompt.playerIndex === selfIdx) {
      if (side === 'self' && s.pendingPrompt.validCircles.includes(circleKey)) {
        dispatchGameAction({ type: 'PLACE_GIFT_MARKER', circleKey });
      }
      return;
    }

    // Intercept during Guard Step
    if (s.battle && s.battle.step === 'GUARD' && selfIdx === 1 - s.activePlayer && side === 'self') {
      const unit = s.players[selfIdx].circles[circleKey];
      if (unit && unit.grade === 2 && circleKey !== 'VC') {
        dispatchGameAction({ type: 'INTERCEPT', circleKey });
        return;
      }
    }

    // Call from hand during Main Phase
    if (s.phase === 'MAIN' && s.activePlayer === selfIdx && side === 'self' && app.selectedHandUid && circleKey !== 'VC') {
      dispatchGameAction({ type: 'CALL', cardUid: app.selectedHandUid, circleKey });
      app.selectedHandUid = null;
      return;
    }

    // Column swap during Main Phase
    if (s.phase === 'MAIN' && s.activePlayer === selfIdx && side === 'self' && app.selectedCircle && app.selectedCircle.side === 'self') {
      if (window.VanguardEngine.COLUMN_PAIRS[app.selectedCircle.circle] === circleKey && circleKey !== 'VC' && app.selectedCircle.circle !== 'VC') {
        dispatchGameAction({ type: 'MOVE_COLUMN', fromCircle: app.selectedCircle.circle, toCircle: circleKey });
        app.selectedCircle = null;
        return;
      }
    }

    // Declare Attack during Battle Phase
    if (s.phase === 'BATTLE' && s.activePlayer === selfIdx && !s.battle) {
      if (side === 'opp' && app.selectedCircle && app.selectedCircle.side === 'self') {
        const atkCircle = app.selectedCircle.circle;
        const backKey = window.VanguardEngine.COLUMN_PAIRS[atkCircle];
        const booster = backKey && s.players[selfIdx].circles[backKey];
        const boosterCircle = app.useBoost && booster && !booster.rested && booster.grade <= 1 ? backKey : null;
        playSfx('attack');
        dispatchGameAction({ type: 'DECLARE_ATTACK', attackerCircle: atkCircle, targetCircle: circleKey, boosterCircle });
        app.selectedCircle = null;
        return;
      }
    }

    // Toggle circle selection
    if (app.selectedCircle && app.selectedCircle.side === side && app.selectedCircle.circle === circleKey) {
      app.selectedCircle = null;
    } else {
      app.selectedCircle = { side, circle: circleKey };
      app.selectedHandUid = null;
    }
    renderBoard();
  }

  function confirmMulligan() {
    const uids = Array.from(app.mulliganSelected);
    app.mulliganSelected.clear();
    dispatchGameAction({ type: 'MULLIGAN', cardUids: uids });
  }

  function handlePendingModals(s, selfIdx, canControl) {
    if (s.phase === 'GAME_OVER') {
      const winnerName = s.winner !== null ? s.players[s.winner].name : 'Draw';
      openModal('Match Finished', `
        <div style="text-align:center;padding:12px;">
          <h2 style="color:var(--cyan);margin-bottom:8px;">🏆 ${escapeHtml(winnerName)} Wins!</h2>
          <p class="muted" style="font-size:14px;margin-bottom:16px;">${escapeHtml(s.winReason || '')}</p>
          <div class="btn-row" style="justify-content:center;">
            ${app.mode === 'multi' ? '<button class="btn-cyan-pill" id="btn-modal-rematch">Back to Room (Rematch)</button>' : ''}
            <button class="btn-outline" id="btn-modal-exit">Exit to Menu</button>
          </div>
        </div>
      `);
      const rematchBtn = $('#btn-modal-rematch');
      if (rematchBtn) rematchBtn.onclick = () => { closeModal(); app.socket.emit('room:rematch'); };
      $('#btn-modal-exit').onclick = () => { closeModal(); exitMatch(); };
      return;
    }

    if (!s.pendingPrompt || !canControl || s.pendingPrompt.playerIndex !== selfIdx) return;

    if (s.pendingPrompt.type === 'CHOOSE_GIFT_TYPE') {
      const gt = s.pendingPrompt.giftType;
      const desc = {
        Force: ['Force I: +10,000 Power on circle during your turn (stackable)', 'Force II: Original Critical on circle becomes 2'],
        Accel: ['Accel I: Extra front-row (R) with +10,000 Power on your turn', 'Accel II: Extra front-row (R) with +5,000 Power + Draw 1 card'],
        Protect: ['Protect I: Add a Perfect Guard Sentinel marker to your hand', 'Protect II: Place on (R) for +5,000 Power & +10,000 Intercept Shield'],
      }[gt] || ['Type I', 'Type II'];

      openModal(`Imaginary Gift: ${gt}`, `
        <p>${escapeHtml(s.pendingPrompt.message)}</p>
        <div class="btn-row" style="flex-direction:column;">
          <button class="btn-cyan-pill full" id="pick-gift-1">${desc[0]}</button>
          <button class="btn-gold full" id="pick-gift-2">${desc[1]}</button>
        </div>
      `);
      $('#pick-gift-1').onclick = () => { closeModal(); dispatchGameAction({ type: 'CHOOSE_GIFT_TYPE', variant: 1 }); };
      $('#pick-gift-2').onclick = () => { closeModal(); dispatchGameAction({ type: 'CHOOSE_GIFT_TYPE', variant: 2 }); };
    } else if (s.pendingPrompt.type === 'RESOLVE_TRIGGER') {
      const p = s.players[selfIdx];
      const optsHtml = s.pendingPrompt.validCircles.map((ck) => {
        const u = p.circles[ck];
        return `<option value="${ck}">(${ck}) ${escapeHtml(u ? u.name : ck)}</option>`;
      }).join('');
      const isCrit = s.pendingPrompt.triggerType === 'Critical';
      openModal(`${s.pendingPrompt.triggerType} Trigger!`, `
        <p>${escapeHtml(s.pendingPrompt.message)}</p>
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
          +10,000 Power Target
          <select id="trig-pwr-target">${optsHtml}</select>
        </label>
        ${isCrit ? `
          <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
            +1 Critical Target
            <select id="trig-crit-target">${optsHtml}</select>
          </label>` : ''}
        <button class="btn-gold" id="btn-confirm-trig">Apply Trigger</button>
      `);
      $('#btn-confirm-trig').onclick = () => {
        const powerTargetCircle = $('#trig-pwr-target').value;
        const critTargetCircle = isCrit ? $('#trig-crit-target').value : powerTargetCircle;
        closeModal();
        dispatchGameAction({ type: 'RESOLVE_TRIGGER', powerTargetCircle, critTargetCircle });
      };
    }
  }

  function renderFightLog(entries) {
    const body = $('#fight-log-body');
    if (!entries || entries.length === 0) {
      body.innerHTML = `<div class="log-entry muted">No fight log entries yet.</div>`;
      return;
    }
    body.innerHTML = entries.map((e) => `<div class="log-entry ${e.type}">[T${e.turn}] ${escapeHtml(e.text)}</div>`).join('');
    body.scrollTop = body.scrollHeight;
  }

  function openZoneModal(title, cards, actionLabel, onPick) {
    const grid = document.createElement('div');
    grid.className = 'modal-cards-grid';
    if (!cards || cards.length === 0) {
      grid.innerHTML = `<div class="muted">No cards in this zone.</div>`;
    } else {
      cards.forEach((c) => {
        const wrap = document.createElement('div');
        wrap.style.display = 'flex';
        wrap.style.flexDirection = 'column';
        wrap.style.alignItems = 'center';
        wrap.style.gap = '4px';
        wrap.appendChild(createCardEl(c));
        if (actionLabel && onPick) {
          const btn = document.createElement('button');
          btn.className = 'btn-outline tiny';
          btn.textContent = actionLabel;
          btn.onclick = () => { closeModal(); onPick(c); };
          wrap.appendChild(btn);
        }
        grid.appendChild(wrap);
      });
    }
    openModal(title, '');
    $('#modal-body').appendChild(grid);
  }

  function openModal(title, html) {
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = html;
    $('#modal-backdrop').classList.remove('hidden');
  }

  function closeModal() {
    $('#modal-backdrop').classList.add('hidden');
  }

  function exitMatch() {
    if (app.mode === 'multi') {
      app.socket.emit('room:leave');
    }
    app.mode = null;
    app.room = null;
    app.gameState = null;
    app.selectedHandUid = null;
    app.selectedCircle = null;
    app.mulliganSelected.clear();
    showView('view-home');
  }

  // --- DECK BUILDER ---
  function populateClanFilter() {
    const sel = $('#db-filter-clan');
    if (!sel) return;
    const prev = sel.value;
    const clans = Array.from(new Set(app.cards.map((c) => c.clan))).sort();
    sel.innerHTML = '<option value="">All clans</option>' + clans.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    sel.value = prev;
  }

  function renderDeckBuilder() {
    if (!app.editingDeck) return;
    const deck = app.editingDeck;
    $('#db-deck-name').value = deck.name || '';

    const check = window.VanguardEngine.validateDeck(deck, app.cardMap);
    $('#db-count-total').textContent = `${check.stats.total} / 50`;
    $('#db-clan-label').textContent = check.stats.clan;
    const starterDef = app.cardMap[deck.starterId];
    $('#db-starter-label').textContent = starterDef ? starterDef.name : 'Auto (G0)';
    $('#db-trigger-total').textContent = check.stats.triggers;

    // Grade & Trigger breakdown
    const gradeCounts = { 3: 0, 2: 0, 1: 0, 0: 0 };
    const trigCounts = { Critical: 0, Draw: 0, Front: 0, Heal: 0 };
    for (const [id, qty] of Object.entries(deck.cards || {})) {
      const c = app.cardMap[id];
      if (!c) continue;
      gradeCounts[c.grade] = (gradeCounts[c.grade] || 0) + qty;
      if (c.trigger) trigCounts[c.trigger] = (trigCounts[c.trigger] || 0) + qty;
    }

    $('#db-grade-bars').innerHTML = [3, 2, 1, 0]
      .map((g) => `<div class="stat-line"><span>Grade ${g}</span><strong>${gradeCounts[g]}</strong></div>`)
      .join('');

    $('#db-trigger-strip').innerHTML = Object.entries(trigCounts)
      .map(([t, n]) => `<div class="trig-pill"><span>${t}</span><strong>${n}</strong></div>`)
      .join('');

    const valBox = $('#db-validation-box');
    valBox.className = `db-validation-box ${check.valid ? 'valid' : 'invalid'}`;
    valBox.innerHTML = check.valid
      ? '✓ Legal V-Premium Deck (50 cards, 16 triggers)'
      : check.errors.map((e) => `• ${escapeHtml(e)}`).join('<br />');

    // Center: Deck Grid
    const grid = $('#db-deck-grid');
    grid.innerHTML = '';
    const entries = Object.entries(deck.cards || {})
      .map(([id, qty]) => ({ card: app.cardMap[id], qty }))
      .filter((e) => e.card && e.qty > 0)
      .sort((a, b) => b.card.grade - a.card.grade || a.card.name.localeCompare(b.card.name));

    entries.forEach(({ card, qty }) => {
      const el = createCardEl(card);
      const qBadge = document.createElement('div');
      qBadge.className = 'qty-badge';
      qBadge.textContent = `×${qty}`;
      el.appendChild(qBadge);
      if (deck.starterId === card.id) {
        const sBadge = document.createElement('div');
        sBadge.className = 'starter-badge';
        sBadge.textContent = 'FV';
        el.appendChild(sBadge);
      }
      el.addEventListener('click', () => {
        deck.cards[card.id] -= 1;
        if (deck.cards[card.id] <= 0) delete deck.cards[card.id];
        renderDeckBuilder();
      });
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (card.grade === 0) {
          deck.starterId = card.id;
          toast(`Set ${card.name} as First Vanguard (Starter).`);
          renderDeckBuilder();
        }
      });
      grid.appendChild(el);
    });

    // Right: Pool
    renderDeckPool();
  }

  function renderDeckPool() {
    const q = ($('#db-search').value || '').toLowerCase();
    const clan = $('#db-filter-clan').value;
    const grade = $('#db-filter-grade').value;
    const trig = $('#db-filter-trigger').value;

    const filtered = app.cards.filter((c) => {
      if (clan && c.clan !== clan) return false;
      if (grade !== '' && String(c.grade) !== grade) return false;
      if (trig === 'normal' && c.trigger) return false;
      if (trig && trig !== 'normal' && c.trigger !== trig) return false;
      if (q) {
        const hay = `${c.name} ${c.clan} ${c.race} ${c.id} ${c.displayId} ${c.skill}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    $('#db-pool-count').textContent = `${filtered.length} card(s)`;
    const pool = $('#db-pool-grid');
    pool.innerHTML = '';

    filtered.forEach((c) => {
      const el = createCardEl(c);
      el.addEventListener('click', () => {
        const cur = app.editingDeck.cards[c.id] || 0;
        if (cur >= 4) return toast('Max 4 copies per card in V-Premium.');
        app.editingDeck.cards[c.id] = cur + 1;
        if (!app.editingDeck.clan) app.editingDeck.clan = c.clan;
        if (c.starter && !app.editingDeck.starterId) app.editingDeck.starterId = c.id;
        renderDeckBuilder();
      });
      pool.appendChild(el);
    });
  }

  // --- CARDS & ORIGINAL IMAGE STUDIO ---
  function renderCardStudio() {
    const q = ($('#studio-search').value || '').toLowerCase();
    const withImg = app.cards.filter((c) => Boolean(c.imageUrl)).length;
    $('#studio-img-progress').textContent = `${withImg} / ${app.cards.length} original images uploaded`;

    const filtered = app.cards.filter((c) => {
      if (!q) return true;
      return `${c.name} ${c.clan} ${c.id} ${c.displayId}`.toLowerCase().includes(q);
    });

    const grid = $('#studio-cards-grid');
    grid.innerHTML = '';

    filtered.forEach((c) => {
      const tile = document.createElement('div');
      tile.className = 'studio-card-tile';
      tile.appendChild(createCardEl(c));

      const meta = document.createElement('div');
      meta.innerHTML = `<div class="studio-card-id">${escapeHtml(c.id)}</div><div class="studio-card-name">${escapeHtml(c.name)}</div><div class="muted">${escapeHtml(c.clan)}</div>`;
      tile.appendChild(meta);

      const btns = document.createElement('div');
      btns.className = 'studio-tile-btns';
      btns.innerHTML = `
        <label class="btn-outline cyan tiny file-btn">
          ${c.imageUrl ? 'Replace Img' : 'Upload Img'}
          <input type="file" accept=".png,.jpg,.jpeg,.webp" hidden />
        </label>
        <button class="btn-outline tiny" data-edit="${c.id}">Edit</button>
      `;

      const fileInput = btns.querySelector('input[type="file"]');
      fileInput.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const fd = new FormData();
        fd.append('image', file);
        const res = await fetch(`/api/cards/${encodeURIComponent(c.id)}/image`, { method: 'POST', body: fd }).then((r) => r.json());
        if (res.ok) {
          applyCardsPayload(res);
          renderCardStudio();
          renderDeckBuilder();
          toast(`Uploaded image for ${c.name}!`);
        } else {
          toast(res.error || 'Upload failed.');
        }
      });

      btns.querySelector('[data-edit]').addEventListener('click', () => {
        $('#cc-id').value = c.id;
        $('#cc-name').value = c.name;
        $('#cc-clan').value = c.clan;
        $('#cc-race').value = c.race || '';
        $('#cc-grade').value = String(c.grade);
        $('#cc-power').value = c.power;
        $('#cc-shield').value = c.shield;
        $('#cc-gift').value = c.gift || '';
        $('#cc-trigger').value = c.trigger || '';
        $('#cc-sentinel').checked = Boolean(c.sentinel);
        $('#cc-starter').checked = Boolean(c.starter);
        $('#cc-skill').value = c.skill || '';
        toast(`Loaded ${c.name} into editor.`);
      });

      tile.appendChild(btns);
      grid.appendChild(tile);
    });
  }

  // --- Wire UI Events ---
  function bindEvents() {
    // Top Navigation
    $('#btn-brand').onclick = () => switchTab('fight');
    $$('.nav-tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

    // Settings
    $('#btn-settings').onclick = () => $('#settings-popover').classList.toggle('hidden');
    $('#btn-sfx-toggle').onclick = (e) => {
      app.sfxEnabled = !app.sfxEnabled;
      e.target.textContent = app.sfxEnabled ? '♪ SFX ON' : '♪ SFX OFF';
    };
    $('#sfx-volume').oninput = (e) => { app.sfxVolume = Number(e.target.value); };
    $('#chk-sandbox').onchange = (e) => { $('#sandbox-bar').classList.toggle('hidden', !e.target.checked); };
    $('#btn-reconnect').onclick = () => { if (app.socket) { app.socket.disconnect(); app.socket.connect(); toast('Reconnecting...'); } };

    // Home Menu
    $('#btn-open-single').onclick = () => {
      $('#home-menu-main').classList.add('hidden');
      $('#home-menu-single').classList.remove('hidden');
    };
    $('#btn-single-back').onclick = () => {
      $('#home-menu-single').classList.add('hidden');
      $('#single-setup-box').classList.add('hidden');
      $('#home-menu-main').classList.remove('hidden');
    };
    $('#btn-setup-both-sides').onclick = () => $('#single-setup-box').classList.toggle('hidden');
    $('#btn-start-single').onclick = () => {
      const d1 = getDeckById($('#single-p1-deck').value);
      const d2 = getDeckById($('#single-p2-deck').value);
      app.mode = 'single';
      app.role = 0;
      app.perspective = 0;
      app.mulliganSelected.clear();
      app.gameState = window.VanguardEngine.createGame({
        players: [
          { name: 'Player 1', deck: d1, starterId: d1.starterId },
          { name: 'Player 2', deck: d2, starterId: d2.starterId },
        ],
        cardMap: app.cardMap,
        firstPlayer: 0,
      });
      showView('view-board');
      renderBoard();
    };

    $('#btn-open-multi').onclick = () => {
      $('#lobby-nickname').value = localStorage.getItem(LS_NICK_KEY) || '';
      showView('view-lobby');
      app.socket.emit('lobby:list');
    };
    $('#btn-quick-images').onclick = () => switchTab('cards');

    // Lobby
    $('#btn-lobby-back').onclick = () => showView('view-home');
    $('#lobby-search').oninput = () => app.socket.emit('lobby:list');
    $('#btn-open-create-room').onclick = () => $('#create-room-panel').classList.toggle('hidden');
    $('#btn-create-room-cancel').onclick = () => $('#create-room-panel').classList.add('hidden');
    $('#cr-visibility').onchange = (e) => $('#cr-pass-wrap').classList.toggle('hidden', e.target.value !== 'private');

    $('#btn-create-room-submit').onclick = () => {
      app.socket.emit('room:create', {
        nickname: getNickname(),
        title: $('#cr-title').value,
        visibility: $('#cr-visibility').value,
        password: $('#cr-password').value,
        allowSpectatorHands: $('#cr-spec-hands').checked,
        noTimer: $('#cr-no-timer').checked,
      }, (res) => {
        if (!res || !res.ok) toast(res?.error || 'Could not create room.');
        else $('#create-room-panel').classList.add('hidden');
      });
    };

    $('#btn-random-match').onclick = (e) => {
      app.socket.emit('matchmaking:toggle', { nickname: getNickname() }, (res) => {
        if (!res || !res.ok) return;
        app.waitingRandom = res.waiting;
        e.target.textContent = res.waiting ? 'Cancel matchmaking...' : 'Wait for random match';
        toast(res.waiting ? 'Searching for a V-Premium opponent...' : 'Matchmaking cancelled.');
      });
    };

    // Room Waiting
    $('#btn-room-leave').onclick = () => {
      app.socket.emit('room:leave');
      app.room = null;
      showView('view-lobby');
    };
    $('#btn-room-ready').onclick = () => {
      const me = app.room && app.room.players[app.role];
      const nextReady = !(me && me.ready);
      const deck = getDeckById($('#rw-deck-select').value);
      app.socket.emit('room:ready', { ready: nextReady, deck }, (res) => {
        if (res && !res.ok) toast(res.error);
      });
    };
    $('#rw-chat-form').onsubmit = (e) => {
      e.preventDefault();
      const input = $('#rw-chat-input');
      if (!input.value.trim()) return;
      app.socket.emit('room:chat', { text: input.value.trim() });
      input.value = '';
    };

    // Board Controls
    $('#btn-switch-perspective').onclick = () => {
      app.perspective = 1 - app.perspective;
      app.selectedHandUid = null;
      app.selectedCircle = null;
      renderBoard();
    };
    $('#btn-concede').onclick = () => {
      if (window.confirm('Exit / Concede this match?')) {
        if (app.gameState && app.gameState.phase !== 'GAME_OVER' && app.mode === 'multi' && app.role !== -1) {
          dispatchGameAction({ type: 'CONCEDE' });
        } else {
          exitMatch();
        }
      }
    };
    $('#btn-primary-phase').onclick = () => {
      const s = app.gameState;
      if (!s) return;
      if (s.phase === 'MULLIGAN') return confirmMulligan();
      if (s.battle && s.battle.step === 'GUARD') return dispatchGameAction({ type: 'GUARD_DONE' });
      dispatchGameAction({ type: 'NEXT_PHASE' });
    };

    // Static Circles click listeners
    $$('.circle-slot').forEach((slot) => {
      slot.addEventListener('click', () => handleCircleClick(slot.dataset.side, slot.dataset.circle));
    });

    // Zone modals (Search Deck / View Drop)
    $('#self-deck-zone').onclick = () => {
      const s = app.gameState;
      if (!s) return;
      const p = s.players[app.perspective];
      openZoneModal(`Your Deck (${p.deck.length}) — Pick card to search`, p.deck, 'Add to Hand', (card) => {
        dispatchGameAction({ type: 'MANUAL_ACTION', subType: 'SEARCH_DECK', cardUid: card.uid, dest: 'hand' });
      });
    };
    $('#self-drop-zone').onclick = () => {
      const s = app.gameState;
      if (!s) return;
      const p = s.players[app.perspective];
      openZoneModal(`Your Drop Zone (${p.drop.length})`, p.drop, 'Return to Hand', (card) => {
        dispatchGameAction({ type: 'MANUAL_ACTION', subType: 'RECOVER_DROP', cardUid: card.uid });
      });
    };
    $('#opp-drop-zone').onclick = () => {
      const s = app.gameState;
      if (!s) return;
      const opp = s.players[1 - app.perspective];
      openZoneModal(`${opp.name}'s Drop Zone (${opp.drop.length})`, opp.drop);
    };

    // Sandbox Bar actions
    $$('[data-sb]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sb = btn.dataset.sb;
        if (sb === 'SEARCH_DECK') return $('#self-deck-zone').click();
        if (sb === 'POWER_PLUS') {
          if (!app.selectedCircle || app.selectedCircle.side !== 'self') return toast('Select one of your circles first.');
          return dispatchGameAction({ type: 'MANUAL_ACTION', subType: 'ADJUST_POWER', circleKey: app.selectedCircle.circle, delta: 5000 });
        }
        if (sb === 'CRIT_PLUS') {
          if (!app.selectedCircle || app.selectedCircle.side !== 'self') return toast('Select one of your circles first.');
          return dispatchGameAction({ type: 'MANUAL_ACTION', subType: 'ADJUST_CRIT', circleKey: app.selectedCircle.circle, delta: 1 });
        }
        if (sb === 'TOGGLE_REST') {
          if (!app.selectedCircle || app.selectedCircle.side !== 'self') return toast('Select one of your circles first.');
          return dispatchGameAction({ type: 'MANUAL_ACTION', subType: 'TOGGLE_REST', circleKey: app.selectedCircle.circle });
        }
        if (sb === 'RETIRE_OPP') {
          if (!app.selectedCircle || app.selectedCircle.side !== 'opp') return toast('Select an opponent rear-guard circle first.');
          return dispatchGameAction({ type: 'MANUAL_ACTION', subType: 'RETIRE_OPP', circleKey: app.selectedCircle.circle });
        }
        dispatchGameAction({ type: 'MANUAL_ACTION', subType: sb });
      });
    });

    // Deck Builder events
    $('#db-deck-select').onchange = (e) => {
      const found = getDeckById(e.target.value);
      if (found) {
        app.editingDeck = JSON.parse(JSON.stringify(found));
        renderDeckBuilder();
      }
    };
    $('#db-save').onclick = () => {
      app.editingDeck.name = ($('#db-deck-name').value || 'Untitled V-Premium Deck').trim();
      const check = window.VanguardEngine.validateDeck(app.editingDeck, app.cardMap);
      app.editingDeck.clan = check.stats.clan;
      if (!app.editingDeck.id) app.editingDeck.id = 'deck_' + Date.now();
      const idx = app.decks.findIndex((d) => d.id === app.editingDeck.id);
      if (idx !== -1) app.decks[idx] = JSON.parse(JSON.stringify(app.editingDeck));
      else app.decks.push(JSON.parse(JSON.stringify(app.editingDeck)));
      saveLocalDecks();
      toast(`Saved "${app.editingDeck.name}"!`);
    };
    $('#db-delete').onclick = () => {
      if (app.decks.length <= 1) return toast('Keep at least one deck.');
      app.decks = app.decks.filter((d) => d.id !== app.editingDeck.id);
      app.editingDeck = JSON.parse(JSON.stringify(app.decks[0]));
      saveLocalDecks();
      renderDeckBuilder();
      toast('Deck deleted.');
    };
    $('#db-new').onclick = () => {
      app.editingDeck = { id: 'deck_' + Date.now(), name: 'New V-Premium Deck', clan: '', starterId: null, cards: {} };
      renderDeckBuilder();
    };
    $('#db-check').onclick = () => {
      const check = window.VanguardEngine.validateDeck(app.editingDeck, app.cardMap);
      toast(check.valid ? 'Deck is 100% legal for V-Premium!' : check.errors[0]);
    };
    $('#db-export').onclick = () => {
      const blob = new Blob([JSON.stringify(app.editingDeck, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${(app.editingDeck.name || 'deck').replace(/[^a-z0-9_-]/gi, '_')}.json`;
      a.click();
    };
    $('#db-import').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        if (!parsed.cards) throw new Error('Invalid deck JSON');
        parsed.id = 'deck_' + Date.now();
        app.editingDeck = parsed;
        renderDeckBuilder();
        toast('Imported deck! Click Save deck to keep it.');
      } catch (err) {
        toast('Could not import deck JSON.');
      }
      e.target.value = '';
    };
    ['#db-search', '#db-filter-clan', '#db-filter-grade', '#db-filter-trigger'].forEach((sel) => {
      $(sel).addEventListener('input', renderDeckPool);
      $(sel).addEventListener('change', renderDeckPool);
    });

    // Card & Image Studio events
    $('#studio-search').oninput = renderCardStudio;
    $('#card-creator-form').onsubmit = async (e) => {
      e.preventDefault();
      const payload = {
        id: $('#cc-id').value.trim(),
        displayId: $('#cc-id').value.trim(),
        name: $('#cc-name').value.trim(),
        clan: $('#cc-clan').value.trim(),
        race: $('#cc-race').value.trim(),
        grade: Number($('#cc-grade').value),
        power: Number($('#cc-power').value),
        shield: Number($('#cc-shield').value),
        gift: $('#cc-gift').value || null,
        trigger: $('#cc-trigger').value || null,
        sentinel: $('#cc-sentinel').checked,
        starter: $('#cc-starter').checked,
        skill: $('#cc-skill').value.trim(),
      };
      const res = await fetch('/api/cards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).then((r) => r.json());
      if (res.ok) {
        applyCardsPayload(res);
        renderCardStudio();
        renderDeckBuilder();
        toast(`Saved card: ${payload.name} (${payload.id})`);
      } else {
        toast(res.error || 'Could not save card.');
      }
    };

    $('#bulk-image-input').onchange = async (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length === 0) return;
      const fd = new FormData();
      files.forEach((f) => fd.append('images', f));
      const res = await fetch('/api/cards/bulk-images', { method: 'POST', body: fd }).then((r) => r.json());
      if (res.ok) {
        applyCardsPayload(res);
        renderCardStudio();
        renderDeckBuilder();
        toast(`Uploaded ${res.uploaded} card image(s)!`);
      } else {
        toast('Bulk upload failed.');
      }
      e.target.value = '';
    };

    $('#card-back-input').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const fd = new FormData();
      fd.append('image', file);
      const res = await fetch('/api/card-back', { method: 'POST', body: fd }).then((r) => r.json());
      if (res.ok) {
        app.cardBackUrl = res.cardBackUrl;
        updateCardBackPreview();
        toast('Custom card back updated!');
      }
      e.target.value = '';
    };

    // Fight Log buttons & Modal close
    $('#btn-log-clear').onclick = () => { $('#fight-log-body').innerHTML = ''; };
    $('#btn-log-save').onclick = () => {
      const text = (app.gameState?.log || []).map((e) => `[T${e.turn}][${e.phase}] ${e.text}`).join('\n');
      const blob = new Blob([text || 'Empty log'], { type: 'text/plain' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `fanguard-v-log-${Date.now()}.txt`;
      a.click();
    };
    $('#modal-close').onclick = closeModal;

    // Mobile Inspector/Log Drawer & Inspect Selected button
    const drawerBtn = $('#btn-mobile-drawer');
    const closeDrawerBtn = $('#btn-close-drawer');
    if (drawerBtn) drawerBtn.onclick = () => $('#right-sidebar').classList.toggle('drawer-open');
    if (closeDrawerBtn) closeDrawerBtn.onclick = closeMobileDrawer;

    const inspectBtn = $('#btn-inspect-selected');
    if (inspectBtn) {
      inspectBtn.onclick = () => {
        const s = app.gameState;
        if (!s) return;
        let card = null;
        if (app.selectedHandUid) {
          card = s.players[app.perspective].hand.find((c) => c.uid === app.selectedHandUid);
        } else if (app.selectedCircle) {
          const pIdx = app.selectedCircle.side === 'self' ? app.perspective : 1 - app.perspective;
          card = s.players[pIdx].circles[app.selectedCircle.circle];
        }
        if (card) {
          inspectCard(card);
          if (window.innerWidth <= 1024) openMobileDrawer();
        } else {
          toast('Tap a card in hand or on a circle first, or long-press any card.');
        }
      };
    }
  }

  function openMobileDrawer() {
    $('#right-sidebar').classList.add('drawer-open');
  }
  function closeMobileDrawer() {
    $('#right-sidebar').classList.remove('drawer-open');
  }

  // Boot
  bindEvents();
  initSocket();
  loadServerData().catch((err) => {
    console.error(err);
    toast('Failed to load card data from server.');
  });
})();
