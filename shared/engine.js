(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.VanguardEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FRONT_CIRCLES = ['FL', 'VC', 'FR'];
  const BACK_CIRCLES = ['BL', 'BC', 'BR'];
  const STANDARD_RC = ['FL', 'FR', 'BL', 'BC', 'BR'];
  const COLUMN_PAIRS = {
    FL: 'BL',
    BL: 'FL',
    VC: 'BC',
    BC: 'VC',
    FR: 'BR',
    BR: 'FR',
  };

  let uidCounter = 1;
  function nextUid(prefix = 'c') {
    uidCounter += 1;
    return `${prefix}_${Date.now().toString(36)}_${uidCounter}`;
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = a[i];
      a[i] = a[j];
      a[j] = tmp;
    }
    return a;
  }

  function cloneState(state) {
    return JSON.parse(JSON.stringify(state));
  }

  function makeCardInstance(cardDef, owner) {
    return {
      uid: nextUid('card'),
      cardId: cardDef.id,
      displayId: cardDef.displayId || cardDef.id,
      name: cardDef.name,
      clan: cardDef.clan,
      race: cardDef.race || '',
      grade: Number(cardDef.grade) || 0,
      power: Number(cardDef.power) || 0,
      shield: Number(cardDef.shield) || 0,
      critical: Number(cardDef.critical) || 1,
      gift: cardDef.gift || null,
      trigger: cardDef.trigger || null,
      sentinel: Boolean(cardDef.sentinel),
      starter: Boolean(cardDef.starter),
      skill: cardDef.skill || '',
      owner,
      rested: false,
      faceDown: false,
      powerBonusTurn: 0,
      powerBonusBattle: 0,
      critBonusTurn: 0,
      critBonusBattle: 0,
      isProtectMarker: false,
    };
  }

  function makeProtectMarker(owner) {
    return {
      uid: nextUid('prot'),
      cardId: 'GIFT-PROTECT-1',
      displayId: 'GIFT/PROTECT I',
      name: 'Imaginary Gift: Protect I',
      clan: 'Gift Marker',
      race: 'Imaginary Gift',
      grade: 0,
      power: 0,
      shield: 0,
      critical: 0,
      gift: 'Protect',
      trigger: null,
      sentinel: true,
      starter: false,
      skill: '[CONT]: Sentinel\n[AUTO](GC): When placed, COST [discard a card from your hand], and one of your units cannot be hit until end of that battle. (Removed from game after battle.)',
      owner,
      rested: false,
      faceDown: false,
      powerBonusTurn: 0,
      powerBonusBattle: 0,
      critBonusTurn: 0,
      critBonusBattle: 0,
      isProtectMarker: true,
    };
  }

  function addLog(state, text, type = 'info') {
    state.log.push({
      id: nextUid('log'),
      turn: state.turn,
      phase: state.phase,
      type,
      text,
      ts: Date.now(),
    });
    if (state.log.length > 300) {
      state.log = state.log.slice(-300);
    }
  }

  function isFrontCircle(circleKey) {
    return FRONT_CIRCLES.includes(circleKey) || circleKey.startsWith('ACCEL_');
  }

  function getAllCircles(player) {
    return ['VC', ...STANDARD_RC, ...player.accelCircles];
  }

  function getUnitPower(state, playerIndex, circleKey) {
    const p = state.players[playerIndex];
    const unit = p.circles[circleKey];
    if (!unit) return 0;
    let total = unit.power + (unit.powerBonusTurn || 0) + (unit.powerBonusBattle || 0);
    const markers = p.giftMarkers[circleKey] || [];
    const isMyTurn = state.activePlayer === playerIndex;
    for (const m of markers) {
      if (m === 'Force I' && isMyTurn) total += 10000;
      if (m === 'Accel I' && isMyTurn) total += 10000;
      if (m === 'Accel II' && isMyTurn) total += 5000;
      if (m === 'Protect II') total += 5000;
    }
    return Math.max(0, total);
  }

  function getUnitCritical(state, playerIndex, circleKey) {
    const p = state.players[playerIndex];
    const unit = p.circles[circleKey];
    if (!unit) return 1;
    const markers = p.giftMarkers[circleKey] || [];
    const baseCrit = markers.includes('Force II') ? 2 : (unit.critical || 1);
    return Math.max(1, baseCrit + (unit.critBonusTurn || 0) + (unit.critBonusBattle || 0));
  }

  function getInterceptShield(state, playerIndex, circleKey) {
    const p = state.players[playerIndex];
    const unit = p.circles[circleKey];
    if (!unit) return 0;
    let shield = unit.shield || 0;
    const markers = p.giftMarkers[circleKey] || [];
    for (const m of markers) {
      if (m === 'Protect II') shield += 10000;
    }
    return shield;
  }

  function expandDeckCardIds(deckObj) {
    if (Array.isArray(deckObj)) return deckObj.slice();
    const out = [];
    if (deckObj && deckObj.cards && typeof deckObj.cards === 'object') {
      for (const [id, count] of Object.entries(deckObj.cards)) {
        for (let i = 0; i < Number(count); i += 1) out.push(id);
      }
    }
    return out;
  }

  function validateDeck(deckObj, cardMap) {
    const ids = expandDeckCardIds(deckObj);
    const errors = [];
    if (ids.length !== 50) {
      errors.push(`Main deck must have exactly 50 cards (currently ${ids.length}).`);
    }
    const counts = {};
    const clans = new Set();
    let triggerCount = 0;
    let healCount = 0;
    let sentinelCount = 0;
    let g0Count = 0;

    for (const id of ids) {
      const card = cardMap[id];
      if (!card) {
        errors.push(`Unknown card ID: ${id}`);
        continue;
      }
      counts[id] = (counts[id] || 0) + 1;
      if (counts[id] > 4) {
        errors.push(`Max 4 copies allowed for ${card.name} (has ${counts[id]}).`);
      }
      if (card.clan) clans.add(card.clan);
      if (card.trigger) triggerCount += 1;
      if (card.trigger === 'Heal') healCount += 1;
      if (card.sentinel) sentinelCount += 1;
      if (Number(card.grade) === 0) g0Count += 1;
    }

    if (clans.size > 1) {
      errors.push(`V-Premium decks must be single-clan (found: ${Array.from(clans).join(', ')}).`);
    }
    if (triggerCount !== 16) {
      errors.push(`Deck must contain exactly 16 Triggers (currently ${triggerCount}).`);
    }
    if (healCount > 4) {
      errors.push(`Max 4 Heal Triggers allowed (currently ${healCount}).`);
    }
    if (sentinelCount > 4) {
      errors.push(`Max 4 Sentinels allowed (currently ${sentinelCount}).`);
    }
    if (g0Count < 1) {
      errors.push('Deck must contain at least one Grade 0 starting vanguard.');
    }

    return {
      valid: errors.length === 0,
      errors: Array.from(new Set(errors)),
      stats: {
        total: ids.length,
        triggers: triggerCount,
        heals: healCount,
        sentinels: sentinelCount,
        clan: clans.size === 1 ? Array.from(clans)[0] : 'Mixed',
      },
    };
  }

  function createPlayerState(playerInput, index, cardMap) {
    const rawIds = expandDeckCardIds(playerInput.deck);
    let starterId = playerInput.starterId || (playerInput.deck && playerInput.deck.starterId);
    const instances = rawIds
      .map((id) => cardMap[id])
      .filter(Boolean)
      .map((def) => makeCardInstance(def, index));

    let starterIdx = instances.findIndex((c) => c.cardId === starterId);
    if (starterIdx === -1) {
      starterIdx = instances.findIndex((c) => c.starter);
    }
    if (starterIdx === -1) {
      starterIdx = instances.findIndex((c) => c.grade === 0 && !c.trigger);
    }
    if (starterIdx === -1) {
      starterIdx = 0;
    }

    const [starterCard] = instances.splice(starterIdx, 1);
    starterCard.faceDown = true;

    const shuffledDeck = shuffle(instances);
    const hand = shuffledDeck.splice(0, 5);

    return {
      index,
      name: playerInput.name || `Player ${index + 1}`,
      deckName: (playerInput.deck && playerInput.deck.name) || 'Custom Deck',
      clan: starterCard ? starterCard.clan : 'Unknown',
      deck: shuffledDeck,
      hand,
      soul: [],
      damage: [],
      drop: [],
      bind: [],
      triggerZone: null,
      circles: {
        VC: starterCard,
        FL: null,
        FR: null,
        BL: null,
        BC: null,
        BR: null,
      },
      accelCircles: [],
      giftChoice: null, // { type: 'Force'|'Accel'|'Protect', variant: 1|2 }
      giftMarkers: {
        VC: [],
        FL: [],
        FR: [],
        BL: [],
        BC: [],
        BR: [],
      },
      mulliganDone: false,
    };
  }

  function createGame({ players, cardMap, firstPlayer = 0 }) {
    const p0 = createPlayerState(players[0], 0, cardMap);
    const p1 = createPlayerState(players[1], 1, cardMap);

    const state = {
      id: nextUid('game'),
      format: 'V-PREMIUM',
      turn: 1,
      activePlayer: firstPlayer,
      phase: 'MULLIGAN', // MULLIGAN, RIDE, MAIN, BATTLE, END, GAME_OVER
      players: [p0, p1],
      guardianCircle: [],
      battle: null,
      pendingPrompt: null,
      winner: null,
      winReason: null,
      banner: null,
      log: [],
    };

    addLog(state, `Match started: ${p0.name} (${p0.clan}) vs ${p1.name} (${p1.clan}).`, 'system');
    addLog(state, `${state.players[firstPlayer].name} goes first. Both players decide mulligan.`, 'phase');
    return state;
  }

  function drawCards(state, playerIndex, count = 1, silent = false) {
    const p = state.players[playerIndex];
    const drawn = [];
    for (let i = 0; i < count; i += 1) {
      if (p.deck.length === 0) {
        state.phase = 'GAME_OVER';
        state.winner = 1 - playerIndex;
        state.winReason = `${p.name} decked out!`;
        addLog(state, `${p.name} has 0 cards in deck and loses!`, 'win');
        break;
      }
      const card = p.deck.shift();
      card.faceDown = false;
      card.rested = false;
      p.hand.push(card);
      drawn.push(card);
    }
    if (!silent && drawn.length > 0) {
      addLog(state, `${p.name} drew ${drawn.length} card${drawn.length > 1 ? 's' : ''}.`, 'action');
    }
    return drawn;
  }

  function clearBattleBonuses(state) {
    for (const p of state.players) {
      for (const key of getAllCircles(p)) {
        const u = p.circles[key];
        if (u) {
          u.powerBonusBattle = 0;
          u.critBonusBattle = 0;
        }
      }
    }
  }

  function clearTurnBonuses(state) {
    for (const p of state.players) {
      for (const key of getAllCircles(p)) {
        const u = p.circles[key];
        if (u) {
          u.powerBonusTurn = 0;
          u.powerBonusBattle = 0;
          u.critBonusTurn = 0;
          u.critBonusBattle = 0;
        }
      }
    }
  }

  function beginTurn(state) {
    const p = state.players[state.activePlayer];
    for (const key of getAllCircles(p)) {
      if (p.circles[key]) p.circles[key].rested = false;
    }
    addLog(state, `--- Turn ${state.turn}: ${p.name}'s Turn ---`, 'phase');
    addLog(state, `${p.name} stands all units.`, 'phase');
    drawCards(state, state.activePlayer, 1);
    if (state.phase !== 'GAME_OVER') {
      state.phase = 'RIDE';
    }
  }

  function awardImaginaryGift(state, playerIndex, giftType) {
    const p = state.players[playerIndex];
    if (!p.giftChoice) {
      state.pendingPrompt = {
        type: 'CHOOSE_GIFT_TYPE',
        playerIndex,
        giftType,
        message: `Imaginary Gift: ${giftType}! Choose Type I or Type II (locked for the rest of the match).`,
      };
      return;
    }
    executeGiftVariant(state, playerIndex, p.giftChoice.type, p.giftChoice.variant);
  }

  function executeGiftVariant(state, playerIndex, giftType, variant) {
    const p = state.players[playerIndex];
    const label = `${giftType} ${variant === 1 ? 'I' : 'II'}`;
    state.banner = { text: `IMAGINARY GIFT: ${label.toUpperCase()}!`, ts: Date.now() };
    addLog(state, `${p.name} acquires Imaginary Gift: ${label}!`, 'gift');

    if (giftType === 'Accel') {
      const accelKey = `ACCEL_${p.accelCircles.length + 1}`;
      p.accelCircles.push(accelKey);
      p.circles[accelKey] = null;
      p.giftMarkers[accelKey] = [label];
      if (variant === 2) {
        drawCards(state, playerIndex, 1);
      }
      state.pendingPrompt = null;
    } else if (giftType === 'Protect' && variant === 1) {
      p.hand.push(makeProtectMarker(playerIndex));
      addLog(state, `${p.name} added a Protect I Sentinel marker to hand.`, 'gift');
      state.pendingPrompt = null;
    } else {
      // Force I, Force II, or Protect II require choosing a circle
      const validCircles = giftType === 'Protect'
        ? [...STANDARD_RC, ...p.accelCircles]
        : getAllCircles(p);
      state.pendingPrompt = {
        type: 'PLACE_GIFT_MARKER',
        playerIndex,
        markerLabel: label,
        validCircles,
        message: `Select a circle to place your ${label} marker.`,
      };
    }
  }

  function finishBattleCleanup(state) {
    const defenderIndex = 1 - state.activePlayer;
    const defPlayer = state.players[defenderIndex];
    for (const g of state.guardianCircle) {
      if (!g.isProtectMarker) {
        g.rested = false;
        defPlayer.drop.push(g);
      }
    }
    state.guardianCircle = [];
    clearBattleBonuses(state);
    state.battle = null;
  }

  function startNextDriveOrDamage(state) {
    const b = state.battle;
    if (!b) return;
    const atkIdx = state.activePlayer;
    const defIdx = 1 - atkIdx;
    const atkPlayer = state.players[atkIdx];
    const defPlayer = state.players[defIdx];

    // 1. Remaining Drive Checks
    if (b.step === 'DRIVE_CHECK') {
      if (b.drivesRemaining > 0) {
        if (atkPlayer.deck.length === 0) {
          state.phase = 'GAME_OVER';
          state.winner = defIdx;
          state.winReason = `${atkPlayer.name} decked out during Drive Check!`;
          addLog(state, state.winReason, 'win');
          return;
        }
        const revealed = atkPlayer.deck.shift();
        revealed.faceDown = false;
        atkPlayer.triggerZone = revealed;
        b.drivesRemaining -= 1;
        addLog(state, `${atkPlayer.name} Drive Checks: ${revealed.name}${revealed.trigger ? ` [${revealed.trigger} Trigger!]` : ''}.`, 'check');

        if (revealed.trigger) {
          handleTriggerRevealed(state, atkIdx, revealed, 'DRIVE');
          return;
        }
        // No trigger -> move to hand and continue
        atkPlayer.hand.push(revealed);
        atkPlayer.triggerZone = null;
        startNextDriveOrDamage(state);
        return;
      }

      // All drive checks complete -> resolve hit/miss!
      resolveAttackComparison(state);
      return;
    }

    // 2. Remaining Damage Checks
    if (b.step === 'DAMAGE_CHECK') {
      if (b.damageRemaining > 0) {
        if (defPlayer.deck.length === 0) {
          state.phase = 'GAME_OVER';
          state.winner = atkIdx;
          state.winReason = `${defPlayer.name} decked out during Damage Check!`;
          addLog(state, state.winReason, 'win');
          return;
        }
        const revealed = defPlayer.deck.shift();
        revealed.faceDown = false;
        defPlayer.triggerZone = revealed;
        b.damageRemaining -= 1;
        addLog(state, `${defPlayer.name} Damage Checks: ${revealed.name}${revealed.trigger ? ` [${revealed.trigger} Trigger!]` : ''}.`, 'check');

        if (revealed.trigger) {
          handleTriggerRevealed(state, defIdx, revealed, 'DAMAGE');
          return;
        }
        defPlayer.damage.push(revealed);
        defPlayer.triggerZone = null;
        if (defPlayer.damage.length >= 6) {
          state.phase = 'GAME_OVER';
          state.winner = atkIdx;
          state.winReason = `${defPlayer.name} reached 6 Damage!`;
          addLog(state, `${defPlayer.name} takes 6th damage — ${atkPlayer.name} wins!`, 'win');
          finishBattleCleanup(state);
          return;
        }
        startNextDriveOrDamage(state);
        return;
      }

      finishBattleCleanup(state);
    }
  }

  function handleTriggerRevealed(state, playerIndex, card, context) {
    const p = state.players[playerIndex];
    const opp = state.players[1 - playerIndex];
    const trig = card.trigger;

    // Auto-apply Draw / Heal / Front non-targeted effects immediately, then prompt for power/crit target if needed
    if (trig === 'Front') {
      for (const cKey of getAllCircles(p)) {
        if (isFrontCircle(cKey) && p.circles[cKey]) {
          p.circles[cKey].powerBonusTurn = (p.circles[cKey].powerBonusTurn || 0) + 10000;
        }
      }
      addLog(state, `Front Trigger! All of ${p.name}'s front-row units gain +10,000 Power!`, 'trigger');
      completeTriggerMoveCard(state, playerIndex, context);
      return;
    }

    if (trig === 'Draw') {
      drawCards(state, playerIndex, 1);
      if (state.phase === 'GAME_OVER') return;
    }

    if (trig === 'Heal') {
      if (p.damage.length >= opp.damage.length && p.damage.length > 0) {
        const healed = p.damage.pop();
        healed.faceDown = false;
        p.drop.push(healed);
        addLog(state, `Heal Trigger! ${p.name} heals 1 damage (${healed.name} to Drop).`, 'trigger');
      } else {
        addLog(state, `Heal Trigger! (${p.name} does not meet damage condition to heal.)`, 'trigger');
      }
    }

    const occupied = getAllCircles(p).filter((k) => Boolean(p.circles[k]));
    if (occupied.length <= 1) {
      const target = occupied[0] || 'VC';
      if (p.circles[target]) {
        p.circles[target].powerBonusTurn = (p.circles[target].powerBonusTurn || 0) + 10000;
        if (trig === 'Critical') {
          p.circles[target].critBonusTurn = (p.circles[target].critBonusTurn || 0) + 1;
        }
        addLog(
          state,
          `${trig} Trigger! ${p.circles[target].name} gets +10,000 Power${trig === 'Critical' ? ' and +1 Critical' : ''}.`,
          'trigger'
        );
      }
      completeTriggerMoveCard(state, playerIndex, context);
      return;
    }

    state.pendingPrompt = {
      type: 'RESOLVE_TRIGGER',
      playerIndex,
      triggerType: trig,
      context,
      cardName: card.name,
      validCircles: occupied,
      message: `${trig} Trigger (${card.name})! Choose a unit to receive +10,000 Power${trig === 'Critical' ? ' and +1 Critical' : ''}.`,
    };
  }

  function completeTriggerMoveCard(state, playerIndex, context) {
    const p = state.players[playerIndex];
    const card = p.triggerZone;
    p.triggerZone = null;
    if (card) {
      if (context === 'DRIVE') {
        p.hand.push(card);
      } else {
        p.damage.push(card);
        if (p.damage.length >= 6) {
          state.phase = 'GAME_OVER';
          state.winner = 1 - playerIndex;
          state.winReason = `${p.name} reached 6 Damage!`;
          addLog(state, `${p.name} takes 6th damage — ${state.players[1 - playerIndex].name} wins!`, 'win');
          finishBattleCleanup(state);
          return;
        }
      }
    }
    state.pendingPrompt = null;
    startNextDriveOrDamage(state);
  }

  function resolveAttackComparison(state) {
    const b = state.battle;
    if (!b) return;
    const atkIdx = state.activePlayer;
    const defIdx = 1 - atkIdx;
    const atkPlayer = state.players[atkIdx];
    const defPlayer = state.players[defIdx];

    const atkPower = getUnitPower(state, atkIdx, b.attackerCircle)
      + (b.boosterCircle ? getUnitPower(state, atkIdx, b.boosterCircle) : 0);
    const atkCrit = getUnitCritical(state, atkIdx, b.attackerCircle);
    const defBase = getUnitPower(state, defIdx, b.targetCircle);
    const defPower = defBase + b.guardShield;

    const hits = !b.perfectGuarded && atkPower >= defPower;

    if (b.perfectGuarded) {
      addLog(state, `Attack nullified by Sentinel / Perfect Guard!`, 'battle');
      finishBattleCleanup(state);
      return;
    }

    if (!hits) {
      addLog(state, `Attack guarded! (${atkPower.toLocaleString()} vs ${defPower.toLocaleString()})`, 'battle');
      finishBattleCleanup(state);
      return;
    }

    addLog(state, `Attack HITS! (${atkPower.toLocaleString()} vs ${defPower.toLocaleString()})`, 'battle');

    if (b.targetCircle === 'VC') {
      b.step = 'DAMAGE_CHECK';
      b.damageRemaining = atkCrit;
      startNextDriveOrDamage(state);
    } else {
      const retired = defPlayer.circles[b.targetCircle];
      if (retired) {
        retired.rested = false;
        defPlayer.drop.push(retired);
        defPlayer.circles[b.targetCircle] = null;
        addLog(state, `${defPlayer.name}'s ${retired.name} on (${b.targetCircle}) is retired!`, 'battle');
      }
      finishBattleCleanup(state);
    }
  }

  function applyAction(rawState, playerIndex, action) {
    const state = cloneState(rawState);
    if (!action || !action.type) {
      return { ok: false, error: 'Missing action type.' };
    }

    if (state.phase === 'GAME_OVER') {
      return { ok: false, error: 'Game is already over.' };
    }

    const p = state.players[playerIndex];
    const opp = state.players[1 - playerIndex];

    if (action.type === 'CONCEDE') {
      state.phase = 'GAME_OVER';
      state.winner = 1 - playerIndex;
      state.winReason = `${p.name} conceded.`;
      addLog(state, `${p.name} conceded the match.`, 'win');
      return { ok: true, state };
    }

    // Pending prompt resolution takes precedence
    if (state.pendingPrompt) {
      if (state.pendingPrompt.playerIndex !== playerIndex) {
        return { ok: false, error: 'Waiting for opponent to resolve prompt.' };
      }

      if (state.pendingPrompt.type === 'CHOOSE_GIFT_TYPE' && action.type === 'CHOOSE_GIFT_TYPE') {
        const variant = action.variant === 2 ? 2 : 1;
        const giftType = state.pendingPrompt.giftType;
        p.giftChoice = { type: giftType, variant };
        executeGiftVariant(state, playerIndex, giftType, variant);
        return { ok: true, state };
      }

      if (state.pendingPrompt.type === 'PLACE_GIFT_MARKER' && action.type === 'PLACE_GIFT_MARKER') {
        const { circleKey } = action;
        if (!state.pendingPrompt.validCircles.includes(circleKey)) {
          return { ok: false, error: 'Invalid circle for Imaginary Gift marker.' };
        }
        p.giftMarkers[circleKey] = p.giftMarkers[circleKey] || [];
        p.giftMarkers[circleKey].push(state.pendingPrompt.markerLabel);
        addLog(state, `${p.name} placed ${state.pendingPrompt.markerLabel} on (${circleKey}).`, 'gift');
        state.pendingPrompt = null;
        return { ok: true, state };
      }

      if (state.pendingPrompt.type === 'RESOLVE_TRIGGER' && action.type === 'RESOLVE_TRIGGER') {
        const { powerTargetCircle, critTargetCircle } = action;
        const pCircle = powerTargetCircle || state.pendingPrompt.validCircles[0];
        const cCircle = critTargetCircle || pCircle;
        if (!p.circles[pCircle]) {
          return { ok: false, error: 'Selected power target circle has no unit.' };
        }
        p.circles[pCircle].powerBonusTurn = (p.circles[pCircle].powerBonusTurn || 0) + 10000;
        if (state.pendingPrompt.triggerType === 'Critical' && p.circles[cCircle]) {
          p.circles[cCircle].critBonusTurn = (p.circles[cCircle].critBonusTurn || 0) + 1;
        }
        addLog(
          state,
          `${state.pendingPrompt.triggerType} Trigger: ${p.circles[pCircle].name} +10,000 Power${
            state.pendingPrompt.triggerType === 'Critical' && p.circles[cCircle]
              ? `, ${p.circles[cCircle].name} +1 Critical`
              : ''
          }.`,
          'trigger'
        );
        completeTriggerMoveCard(state, playerIndex, state.pendingPrompt.context);
        return { ok: true, state };
      }

      return { ok: false, error: `Please resolve active prompt: ${state.pendingPrompt.type}` };
    }

    // MULLIGAN
    if (state.phase === 'MULLIGAN') {
      if (action.type !== 'MULLIGAN') {
        return { ok: false, error: 'Currently in Mulligan phase.' };
      }
      if (p.mulliganDone) {
        return { ok: false, error: 'You already confirmed your mulligan.' };
      }
      const uids = Array.isArray(action.cardUids) ? action.cardUids : [];
      const toReturn = [];
      p.hand = p.hand.filter((c) => {
        if (uids.includes(c.uid)) {
          toReturn.push(c);
          return false;
        }
        return true;
      });
      if (toReturn.length > 0) {
        p.deck.push(...toReturn);
        p.deck = shuffle(p.deck);
        drawCards(state, playerIndex, toReturn.length, true);
        addLog(state, `${p.name} mulliganed ${toReturn.length} card(s).`, 'action');
      } else {
        addLog(state, `${p.name} kept their opening hand.`, 'action');
      }
      p.mulliganDone = true;

      if (state.players[0].mulliganDone && state.players[1].mulliganDone) {
        state.players[0].circles.VC.faceDown = false;
        state.players[1].circles.VC.faceDown = false;
        state.banner = { text: 'STAND UP, VANGUARD!', ts: Date.now() };
        addLog(
          state,
          `STAND UP, VANGUARD! ${state.players[0].circles.VC.name} vs ${state.players[1].circles.VC.name}!`,
          'system'
        );
        beginTurn(state);
      }
      return { ok: true, state };
    }

    // MANUAL SANDBOX ACTIONS (allowed during player's turn or anytime for resource/custom skill play)
    if (action.type === 'MANUAL_ACTION') {
      const sub = action.subType;
      if (sub === 'DRAW') {
        drawCards(state, playerIndex, 1);
      } else if (sub === 'SHUFFLE') {
        p.deck = shuffle(p.deck);
        addLog(state, `${p.name} shuffled their deck.`, 'manual');
      } else if (sub === 'SOUL_CHARGE') {
        if (p.deck.length > 0) {
          const c = p.deck.shift();
          c.faceDown = false;
          p.soul.push(c);
          addLog(state, `${p.name} Soul Charged (${c.name}).`, 'manual');
        }
      } else if (sub === 'SOUL_BLAST') {
        if (p.soul.length > 0) {
          const c = p.soul.pop();
          p.drop.push(c);
          addLog(state, `${p.name} Soul Blasted ${c.name}.`, 'manual');
        }
      } else if (sub === 'TOGGLE_DAMAGE_FLIP') {
        const dmg = p.damage[action.damageIndex];
        if (dmg) {
          dmg.faceDown = !dmg.faceDown;
          addLog(state, `${p.name} ${dmg.faceDown ? 'Counter Blasted' : 'Counter Charged'} (${dmg.name}).`, 'manual');
        }
      } else if (sub === 'TOGGLE_REST') {
        const u = p.circles[action.circleKey];
        if (u) {
          u.rested = !u.rested;
          addLog(state, `${p.name} ${u.rested ? 'rested' : 'stood'} ${u.name} on (${action.circleKey}).`, 'manual');
        }
      } else if (sub === 'ADJUST_POWER') {
        const u = p.circles[action.circleKey];
        const delta = Number(action.delta) || 0;
        if (u && delta !== 0) {
          u.powerBonusTurn = (u.powerBonusTurn || 0) + delta;
          addLog(state, `${p.name} gave ${u.name} ${delta > 0 ? '+' : ''}${delta.toLocaleString()} Power.`, 'manual');
        }
      } else if (sub === 'ADJUST_CRIT') {
        const u = p.circles[action.circleKey];
        const delta = Number(action.delta) || 1;
        if (u) {
          u.critBonusTurn = (u.critBonusTurn || 0) + delta;
          addLog(state, `${p.name} gave ${u.name} ${delta > 0 ? '+' : ''}${delta} Critical.`, 'manual');
        }
      } else if (sub === 'DISCARD') {
        const idx = p.hand.findIndex((c) => c.uid === action.cardUid);
        if (idx !== -1) {
          const [c] = p.hand.splice(idx, 1);
          if (!c.isProtectMarker) p.drop.push(c);
          addLog(state, `${p.name} discarded ${c.name}.`, 'manual');
        }
      } else if (sub === 'RETIRE_OWN') {
        const u = p.circles[action.circleKey];
        if (u && action.circleKey !== 'VC') {
          u.rested = false;
          p.drop.push(u);
          p.circles[action.circleKey] = null;
          addLog(state, `${p.name} retired ${u.name} from (${action.circleKey}).`, 'manual');
        }
      } else if (sub === 'RETIRE_OPP') {
        const u = opp.circles[action.circleKey];
        if (u && action.circleKey !== 'VC') {
          u.rested = false;
          opp.drop.push(u);
          opp.circles[action.circleKey] = null;
          addLog(state, `${p.name} retired opponent's ${u.name} from (${action.circleKey}).`, 'manual');
        }
      } else if (sub === 'PUT_TO_SOUL') {
        const u = p.circles[action.circleKey];
        if (u && action.circleKey !== 'VC') {
          u.rested = false;
          p.soul.push(u);
          p.circles[action.circleKey] = null;
          addLog(state, `${p.name} put ${u.name} into Soul.`, 'manual');
        }
      } else if (sub === 'SEARCH_DECK') {
        const idx = p.deck.findIndex((c) => c.uid === action.cardUid);
        if (idx !== -1) {
          const [c] = p.deck.splice(idx, 1);
          c.faceDown = false;
          if (action.dest === 'circle' && action.circleKey && action.circleKey !== 'VC') {
            const existing = p.circles[action.circleKey];
            if (existing) p.drop.push(existing);
            p.circles[action.circleKey] = c;
            addLog(state, `${p.name} searched ${c.name} and called it to (${action.circleKey}).`, 'manual');
          } else {
            p.hand.push(c);
            addLog(state, `${p.name} searched ${c.name} to hand.`, 'manual');
          }
          p.deck = shuffle(p.deck);
        }
      } else if (sub === 'RECOVER_DROP') {
        const idx = p.drop.findIndex((c) => c.uid === action.cardUid);
        if (idx !== -1) {
          const [c] = p.drop.splice(idx, 1);
          p.hand.push(c);
          addLog(state, `${p.name} returned ${c.name} from Drop to hand.`, 'manual');
        }
      }
      return { ok: true, state };
    }

    // BATTLE GUARD STEP (Defending player acts!)
    if (state.battle && state.battle.step === 'GUARD') {
      const defIdx = 1 - state.activePlayer;
      if (playerIndex !== defIdx) {
        return { ok: false, error: 'Waiting for opponent to finish guarding.' };
      }

      if (action.type === 'GUARD_ADD') {
        const idx = p.hand.findIndex((c) => c.uid === action.cardUid);
        if (idx === -1) return { ok: false, error: 'Card not found in hand.' };
        const guardCard = p.hand[idx];

        if (guardCard.sentinel) {
          // Sentinel / Protect I requires discarding 1 other card from hand if available
          const discardIdx = action.discardUid
            ? p.hand.findIndex((c) => c.uid === action.discardUid && c.uid !== guardCard.uid)
            : p.hand.findIndex((c) => c.uid !== guardCard.uid);

          if (p.hand.length > 1 && discardIdx === -1) {
            return { ok: false, error: 'Select a card to discard for Perfect Guard.' };
          }

          p.hand.splice(idx, 1);
          if (discardIdx !== -1) {
            const adjustedIdx = discardIdx > idx ? discardIdx - 1 : discardIdx;
            const [discarded] = p.hand.splice(adjustedIdx, 1);
            if (!discarded.isProtectMarker) p.drop.push(discarded);
            addLog(state, `${p.name} guarded with Sentinel ${guardCard.name} (discarded ${discarded.name}) — PERFECT GUARD!`, 'battle');
          } else {
            addLog(state, `${p.name} guarded with Sentinel ${guardCard.name} — PERFECT GUARD!`, 'battle');
          }
          state.guardianCircle.push(guardCard);
          state.battle.perfectGuarded = true;
          return { ok: true, state };
        }

        if (guardCard.shield <= 0) {
          return { ok: false, error: `${guardCard.name} has 0 Shield and cannot guard.` };
        }

        p.hand.splice(idx, 1);
        state.guardianCircle.push(guardCard);
        state.battle.guardShield += guardCard.shield;
        addLog(state, `${p.name} guarded with ${guardCard.name} (+${guardCard.shield.toLocaleString()} Shield).`, 'battle');
        return { ok: true, state };
      }

      if (action.type === 'INTERCEPT') {
        const { circleKey } = action;
        if (!isFrontCircle(circleKey) || circleKey === 'VC') {
          return { ok: false, error: 'Only front-row rear-guards can intercept.' };
        }
        const u = p.circles[circleKey];
        if (!u || u.grade !== 2) {
          return { ok: false, error: 'Only Grade 2 front-row rear-guards can intercept.' };
        }
        const shield = getInterceptShield(state, playerIndex, circleKey);
        p.circles[circleKey] = null;
        u.rested = false;
        state.guardianCircle.push(u);
        state.battle.guardShield += shield;
        addLog(state, `${p.name} intercepted with ${u.name} (+${shield.toLocaleString()} Shield).`, 'battle');
        return { ok: true, state };
      }

      if (action.type === 'GUARD_DONE') {
        if (state.battle.attackerCircle === 'VC') {
          const vg = state.players[state.activePlayer].circles.VC;
          const drives = vg && vg.grade >= 3 ? 2 : 1;
          state.battle.step = 'DRIVE_CHECK';
          state.battle.drivesRemaining = drives;
          startNextDriveOrDamage(state);
        } else {
          resolveAttackComparison(state);
        }
        return { ok: true, state };
      }

      return { ok: false, error: 'Invalid action during Guard step.' };
    }

    // Active-turn actions
    if (playerIndex !== state.activePlayer) {
      return { ok: false, error: 'It is not your turn.' };
    }

    if (state.phase === 'RIDE') {
      if (action.type === 'RIDE') {
        const idx = p.hand.findIndex((c) => c.uid === action.cardUid);
        if (idx === -1) return { ok: false, error: 'Card not found in hand.' };
        const candidate = p.hand[idx];
        const currentVG = p.circles.VC;
        if (candidate.isProtectMarker) {
          return { ok: false, error: 'Cannot ride a Protect marker.' };
        }
        if (candidate.grade !== currentVG.grade && candidate.grade !== currentVG.grade + 1) {
          return { ok: false, error: `You can only ride Grade ${currentVG.grade} or Grade ${currentVG.grade + 1}.` };
        }
        p.hand.splice(idx, 1);
        const oldVG = p.circles.VC;
        oldVG.rested = false;
        p.soul.push(oldVG);
        p.circles.VC = candidate;
        addLog(state, `${p.name} rode ${candidate.name} (Grade ${candidate.grade})!`, 'ride');

        // V-Premium Starter skill: When rode upon, draw a card
        if (oldVG.starter) {
          addLog(state, `${oldVG.name}'s starter skill activates: Draw 1 card.`, 'skill');
          drawCards(state, playerIndex, 1);
        }

        state.phase = 'MAIN';
        if (candidate.grade >= 3 && candidate.gift) {
          awardImaginaryGift(state, playerIndex, candidate.gift);
        }
        return { ok: true, state };
      }

      if (action.type === 'SKIP_RIDE' || action.type === 'NEXT_PHASE') {
        addLog(state, `${p.name} skipped Ride Phase.`, 'phase');
        state.phase = 'MAIN';
        return { ok: true, state };
      }

      return { ok: false, error: 'Ride a unit or skip Ride Phase first.' };
    }

    if (state.phase === 'MAIN') {
      if (action.type === 'CALL') {
        const { cardUid, circleKey } = action;
        if (circleKey === 'VC' || !getAllCircles(p).includes(circleKey)) {
          return { ok: false, error: 'Invalid Rear-guard circle.' };
        }
        const idx = p.hand.findIndex((c) => c.uid === cardUid);
        if (idx === -1) return { ok: false, error: 'Card not found in hand.' };
        const card = p.hand[idx];
        if (card.isProtectMarker) {
          return { ok: false, error: 'Protect I markers can only be used to Guard.' };
        }
        const vgGrade = p.circles.VC ? p.circles.VC.grade : 0;
        if (card.grade > vgGrade) {
          return { ok: false, error: `Cannot call Grade ${card.grade} while Vanguard is Grade ${vgGrade}.` };
        }
        p.hand.splice(idx, 1);
        const existing = p.circles[circleKey];
        if (existing) {
          existing.rested = false;
          p.drop.push(existing);
        }
        p.circles[circleKey] = card;
        addLog(state, `${p.name} called ${card.name} to (${circleKey}).`, 'action');
        return { ok: true, state };
      }

      if (action.type === 'MOVE_COLUMN') {
        const { fromCircle, toCircle } = action;
        if (COLUMN_PAIRS[fromCircle] !== toCircle || fromCircle === 'VC' || toCircle === 'VC') {
          return { ok: false, error: 'Can only swap Rear-guards in the same column.' };
        }
        const tmp = p.circles[fromCircle];
        p.circles[fromCircle] = p.circles[toCircle];
        p.circles[toCircle] = tmp;
        addLog(state, `${p.name} swapped units between (${fromCircle}) and (${toCircle}).`, 'action');
        return { ok: true, state };
      }

      if (action.type === 'NEXT_PHASE') {
        if (state.turn === 1) {
          addLog(state, `Turn 1 cannot attack — ending turn.`, 'phase');
          clearTurnBonuses(state);
          state.activePlayer = 1 - state.activePlayer;
          state.turn += 1;
          beginTurn(state);
        } else {
          state.phase = 'BATTLE';
          addLog(state, `${p.name} enters Battle Phase.`, 'phase');
        }
        return { ok: true, state };
      }

      return { ok: false, error: 'Invalid action in Main Phase.' };
    }

    if (state.phase === 'BATTLE') {
      if (action.type === 'DECLARE_ATTACK') {
        const { attackerCircle, targetCircle, boosterCircle } = action;
        if (!isFrontCircle(attackerCircle)) {
          return { ok: false, error: 'Only front-row units can attack.' };
        }
        const attacker = p.circles[attackerCircle];
        if (!attacker || attacker.rested) {
          return { ok: false, error: 'Attacker must be a standing front-row unit.' };
        }
        if (!isFrontCircle(targetCircle) || !opp.circles[targetCircle]) {
          return { ok: false, error: 'Target must be an opponent front-row unit.' };
        }

        let validBooster = null;
        if (boosterCircle) {
          const expectedBack = COLUMN_PAIRS[attackerCircle];
          const booster = p.circles[boosterCircle];
          if (boosterCircle === expectedBack && booster && !booster.rested && booster.grade <= 1) {
            validBooster = boosterCircle;
            booster.rested = true;
          }
        }

        attacker.rested = true;
        const atkPower = getUnitPower(state, playerIndex, attackerCircle)
          + (validBooster ? getUnitPower(state, playerIndex, validBooster) : 0);

        state.battle = {
          attackerCircle,
          boosterCircle: validBooster,
          targetCircle,
          guardShield: 0,
          perfectGuarded: false,
          step: 'GUARD',
          drivesRemaining: 0,
          damageRemaining: 0,
        };

        addLog(
          state,
          `${p.name}'s ${attacker.name} (${atkPower.toLocaleString()})${validBooster ? ` boosted by ${p.circles[validBooster].name}` : ''} attacks ${opp.circles[targetCircle].name}!`,
          'battle'
        );
        return { ok: true, state };
      }

      if (action.type === 'NEXT_PHASE') {
        clearTurnBonuses(state);
        state.activePlayer = 1 - state.activePlayer;
        state.turn += 1;
        beginTurn(state);
        return { ok: true, state };
      }

      return { ok: false, error: 'Invalid action in Battle Phase.' };
    }

    return { ok: false, error: 'Unsupported action.' };
  }

  function sanitizeStateForViewer(state, viewerIndex, allowSpectatorHands = false) {
    const copy = cloneState(state);
    for (let i = 0; i < copy.players.length; i += 1) {
      const p = copy.players[i];
      const canSeeHand = viewerIndex === i || (viewerIndex === -1 && allowSpectatorHands);
      if (!canSeeHand) {
        p.hand = p.hand.map((c) => ({ uid: c.uid, hidden: true }));
      }
      // Never leak deck order to opponent/spectator; active owner gets deckCount + deck list only when searching
      p.deckCount = p.deck.length;
      if (viewerIndex !== i) {
        p.deck = [];
      }
    }
    return copy;
  }

  return {
    createGame,
    applyAction,
    validateDeck,
    expandDeckCardIds,
    getUnitPower,
    getUnitCritical,
    getInterceptShield,
    sanitizeStateForViewer,
    FRONT_CIRCLES,
    BACK_CIRCLES,
    STANDARD_RC,
    COLUMN_PAIRS,
  };
});
