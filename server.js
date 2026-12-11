'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const multer = require('multer');
const { Server } = require('socket.io');
const VanguardEngine = require('./shared/engine');

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const CARDS_FILE = path.join(DATA_DIR, 'cards.json');
const STARTER_DECKS_FILE = path.join(DATA_DIR, 'starter-decks.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const CARDS_IMG_DIR = path.join(PUBLIC_DIR, 'cards');

if (!fs.existsSync(CARDS_IMG_DIR)) {
  fs.mkdirSync(CARDS_IMG_DIR, { recursive: true });
}

const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];

function sanitizeId(raw) {
  return String(raw || '')
    .trim()
    .replace(/[\/\\]+/g, '-')
    .replace(/[^a-zA-Z0-9_-]/g, '');
}

function loadCards() {
  try {
    const raw = fs.readFileSync(CARDS_FILE, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('Failed to read cards.json:', err.message);
    return [];
  }
}

function saveCards(cards) {
  fs.writeFileSync(CARDS_FILE, JSON.stringify(cards, null, 2), 'utf8');
}

function loadStarterDecks() {
  try {
    const raw = fs.readFileSync(STARTER_DECKS_FILE, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('Failed to read starter-decks.json:', err.message);
    return [];
  }
}

function normalizeCardKey(raw) {
  // Matches both V-TD02-001 and Bushiroad official names like VTD02_001EN / VTD02_001JP
  return String(raw || '')
    .toUpperCase()
    .replace(/(EN|JP)$/i, '')
    .replace(/[^A-Z0-9]/g, '');
}

function scanCardImages() {
  const imageMap = {};
  let cardBackUrl = null;
  try {
    const files = fs.readdirSync(CARDS_IMG_DIR);
    for (const file of files) {
      const ext = path.extname(file).toLowerCase();
      if (!IMAGE_EXTS.includes(ext)) continue;
      const stem = path.basename(file, ext);
      const url = `/cards/${encodeURIComponent(file)}`;
      if (stem.toLowerCase() === 'card-back' || stem.toLowerCase() === 'cardback') {
        cardBackUrl = url;
      } else {
        imageMap[stem] = url;
        imageMap[stem.toUpperCase()] = url;
        const norm = normalizeCardKey(stem);
        if (norm) imageMap[norm] = url;
      }
    }
  } catch (err) {
    console.error('Failed to scan public/cards:', err.message);
  }
  return { imageMap, cardBackUrl };
}

function getEnrichedCards() {
  const cards = loadCards();
  const { imageMap, cardBackUrl } = scanCardImages();
  const enriched = cards.map((c) => {
    const safeId = sanitizeId(c.id);
    const normId = normalizeCardKey(c.id);
    const imgUrl = imageMap[c.id] || imageMap[safeId] || imageMap[safeId.toUpperCase()] || imageMap[normId] || null;
    return { ...c, imageUrl: imgUrl };
  });
  return { cards: enriched, cardBackUrl };
}

function buildCardMap() {
  const { cards } = getEnrichedCards();
  const map = {};
  for (const c of cards) map[c.id] = c;
  return map;
}

// Express setup
const app = express();
app.use(express.json({ limit: '10mb' }));
app.use('/shared', express.static(path.join(__dirname, 'shared')));
app.use(express.static(PUBLIC_DIR));

// Multer setup for custom card images
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, CARDS_IMG_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const validExt = IMAGE_EXTS.includes(ext) ? ext : '.png';
    if (req.uploadTargetName) {
      return cb(null, `${req.uploadTargetName}${validExt}`);
    }
    const stem = sanitizeId(path.basename(file.originalname, ext));
    cb(null, `${stem || 'card_' + Date.now()}${validExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 8 * 1024 * 1024 }, // 8MB per card image
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (IMAGE_EXTS.includes(ext)) return cb(null, true);
    cb(new Error('Only .png, .jpg, .jpeg, and .webp images are supported.'));
  },
});

function removeExistingCardImages(stem) {
  for (const ext of IMAGE_EXTS) {
    const p = path.join(CARDS_IMG_DIR, `${stem}${ext}`);
    if (fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch (_) {}
    }
  }
}

// REST API: Cards & Starter Decks
app.get('/api/cards', (_req, res) => {
  res.json(getEnrichedCards());
});

app.get('/api/starter-decks', (_req, res) => {
  res.json({ decks: loadStarterDecks() });
});

app.post('/api/cards', (req, res) => {
  const body = req.body || {};
  const id = sanitizeId(body.id || body.displayId);
  if (!id || !body.name || !body.clan) {
    return res.status(400).json({ error: 'Card ID, Name, and Clan are required.' });
  }
  const cards = loadCards();
  const newCard = {
    id,
    displayId: body.displayId || id,
    name: String(body.name).trim(),
    clan: String(body.clan).trim(),
    race: String(body.race || '').trim(),
    grade: Number(body.grade) || 0,
    power: Number(body.power) || 0,
    shield: Number(body.shield) || 0,
    critical: Number(body.critical) || 1,
    gift: body.gift || null,
    trigger: body.trigger || null,
    sentinel: Boolean(body.sentinel),
    starter: Boolean(body.starter),
    skill: String(body.skill || '').trim(),
  };

  const existingIdx = cards.findIndex((c) => c.id === id);
  if (existingIdx !== -1) {
    cards[existingIdx] = newCard;
  } else {
    cards.push(newCard);
  }
  saveCards(cards);
  res.json({ ok: true, card: newCard, ...getEnrichedCards() });
});

app.delete('/api/cards/:id', (req, res) => {
  const id = sanitizeId(req.params.id);
  const cards = loadCards();
  const filtered = cards.filter((c) => c.id !== id);
  if (filtered.length === cards.length) {
    return res.status(404).json({ error: 'Card not found.' });
  }
  saveCards(filtered);
  res.json({ ok: true, ...getEnrichedCards() });
});

// Upload image for a single card ID
app.post(
  '/api/cards/:id/image',
  (req, _res, next) => {
    const id = sanitizeId(req.params.id);
    removeExistingCardImages(id);
    req.uploadTargetName = id;
    next();
  },
  upload.single('image'),
  (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No image uploaded.' });
    res.json({
      ok: true,
      imageUrl: `/cards/${encodeURIComponent(req.file.filename)}?t=${Date.now()}`,
      ...getEnrichedCards(),
    });
  }
);

// Bulk upload multiple card images (filename stem matches card ID, e.g. V-TD01-001.png)
app.post('/api/cards/bulk-images', upload.array('images', 100), (req, res) => {
  const count = (req.files || []).length;
  res.json({
    ok: true,
    uploaded: count,
    ...getEnrichedCards(),
  });
});

// Upload custom card back / sleeve
app.post(
  '/api/card-back',
  (req, _res, next) => {
    removeExistingCardImages('card-back');
    req.uploadTargetName = 'card-back';
    next();
  },
  upload.single('image'),
  (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No image uploaded.' });
    res.json({
      ok: true,
      cardBackUrl: `/cards/${encodeURIComponent(req.file.filename)}?t=${Date.now()}`,
    });
  }
);

// Multiplayer Rooms & Matchmaking via Socket.IO
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const rooms = new Map(); // roomId -> Room
let randomQueue = []; // [{ socketId, nickname }]

function makeRoomId() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

function publicRoomSummary(room) {
  return {
    id: room.id,
    title: room.title,
    hostName: room.players[0] ? room.players[0].nickname : 'Unknown',
    isPrivate: Boolean(room.password),
    allowSpectatorHands: room.allowSpectatorHands,
    noTimer: room.noTimer,
    playerCount: room.players.filter(Boolean).length,
    spectatorCount: room.spectators.length,
    status: room.game ? 'IN_GAME' : 'WAITING',
    createdAt: room.createdAt,
  };
}

function broadcastLobby() {
  const list = Array.from(rooms.values()).map(publicRoomSummary);
  io.emit('lobby:update', { rooms: list, queueSize: randomQueue.length });
}

function emitRoomState(room) {
  const roomMeta = {
    id: room.id,
    title: room.title,
    isPrivate: Boolean(room.password),
    allowSpectatorHands: room.allowSpectatorHands,
    noTimer: room.noTimer,
    status: room.game ? 'IN_GAME' : 'WAITING',
    players: room.players.map((p) =>
      p
        ? {
            socketId: p.socketId,
            nickname: p.nickname,
            ready: p.ready,
            deckName: p.deck ? p.deck.name : 'No deck selected',
            clan: p.deck ? p.deck.clan : '',
          }
        : null
    ),
    spectatorCount: room.spectators.length,
  };

  // Send personalized state to each player
  room.players.forEach((p, idx) => {
    if (!p) return;
    io.to(p.socketId).emit('room:update', {
      room: roomMeta,
      role: idx,
      gameState: room.game
        ? VanguardEngine.sanitizeStateForViewer(room.game, idx, room.allowSpectatorHands)
        : null,
    });
  });

  // Send spectator state
  room.spectators.forEach((s) => {
    io.to(s.socketId).emit('room:update', {
      room: roomMeta,
      role: -1,
      gameState: room.game
        ? VanguardEngine.sanitizeStateForViewer(room.game, -1, room.allowSpectatorHands)
        : null,
    });
  });
}

function removeSocketFromRooms(socket) {
  randomQueue = randomQueue.filter((q) => q.socketId !== socket.id);
  const roomId = socket.data.roomId;
  if (!roomId || !rooms.has(roomId)) return;
  const room = rooms.get(roomId);
  socket.leave(roomId);
  socket.data.roomId = null;

  const pIdx = room.players.findIndex((p) => p && p.socketId === socket.id);
  if (pIdx !== -1) {
    const leavingName = room.players[pIdx].nickname;
    room.players[pIdx] = null;
    if (room.game && room.game.phase !== 'GAME_OVER') {
      room.game.phase = 'GAME_OVER';
      room.game.winner = 1 - pIdx;
      room.game.winReason = `${leavingName} disconnected.`;
      room.game.log.push({
        id: 'dc_' + Date.now(),
        turn: room.game.turn,
        phase: room.game.phase,
        type: 'win',
        text: `${leavingName} left the room.`,
        ts: Date.now(),
      });
    }
  } else {
    room.spectators = room.spectators.filter((s) => s.socketId !== socket.id);
  }

  const remainingPlayers = room.players.filter(Boolean).length;
  if (remainingPlayers === 0) {
    rooms.delete(roomId);
  } else {
    emitRoomState(room);
  }
  broadcastLobby();
}

io.on('connection', (socket) => {
  socket.emit('lobby:update', {
    rooms: Array.from(rooms.values()).map(publicRoomSummary),
    queueSize: randomQueue.length,
  });

  socket.on('lobby:list', () => {
    socket.emit('lobby:update', {
      rooms: Array.from(rooms.values()).map(publicRoomSummary),
      queueSize: randomQueue.length,
    });
  });

  socket.on('room:create', (payload, cb) => {
    removeSocketFromRooms(socket);
    const id = makeRoomId();
    const nickname = String(payload?.nickname || 'Cardfighter').trim().slice(0, 24) || 'Cardfighter';
    const room = {
      id,
      title: String(payload?.title || 'New Fight').trim().slice(0, 40) || 'New Fight',
      password: payload?.visibility === 'private' ? String(payload?.password || '') : '',
      allowSpectatorHands: Boolean(payload?.allowSpectatorHands),
      noTimer: Boolean(payload?.noTimer),
      players: [{ socketId: socket.id, nickname, ready: false, deck: null }, null],
      spectators: [],
      game: null,
      createdAt: Date.now(),
    };
    rooms.set(id, room);
    socket.join(id);
    socket.data.roomId = id;
    emitRoomState(room);
    broadcastLobby();
    if (cb) cb({ ok: true, roomId: id });
  });

  socket.on('room:join', (payload, cb) => {
    const room = rooms.get(payload?.roomId);
    if (!room) return cb && cb({ ok: false, error: 'Room not found.' });
    if (room.password && room.password !== String(payload?.password || '')) {
      return cb && cb({ ok: false, error: 'Incorrect room password.' });
    }
    removeSocketFromRooms(socket);
    const nickname = String(payload?.nickname || 'Cardfighter').trim().slice(0, 24) || 'Cardfighter';
    const wantSpectate = Boolean(payload?.spectate);

    const openSlot = room.players.findIndex((p) => p === null);
    if (!wantSpectate && openSlot !== -1 && !room.game) {
      room.players[openSlot] = { socketId: socket.id, nickname, ready: false, deck: null };
    } else {
      room.spectators.push({ socketId: socket.id, nickname });
    }
    socket.join(room.id);
    socket.data.roomId = room.id;
    emitRoomState(room);
    broadcastLobby();
    if (cb) cb({ ok: true, roomId: room.id });
  });

  socket.on('matchmaking:toggle', (payload, cb) => {
    const existing = randomQueue.findIndex((q) => q.socketId === socket.id);
    if (existing !== -1) {
      randomQueue.splice(existing, 1);
      broadcastLobby();
      return cb && cb({ ok: true, waiting: false });
    }
    removeSocketFromRooms(socket);
    const nickname = String(payload?.nickname || 'Cardfighter').trim().slice(0, 24) || 'Cardfighter';
    randomQueue.push({ socketId: socket.id, nickname });

    if (randomQueue.length >= 2) {
      const p1 = randomQueue.shift();
      const p2 = randomQueue.shift();
      const s1 = io.sockets.sockets.get(p1.socketId);
      const s2 = io.sockets.sockets.get(p2.socketId);
      if (s1 && s2) {
        const id = makeRoomId();
        const room = {
          id,
          title: `Quick Match #${id}`,
          password: '',
          allowSpectatorHands: false,
          noTimer: false,
          players: [
            { socketId: p1.socketId, nickname: p1.nickname, ready: false, deck: null },
            { socketId: p2.socketId, nickname: p2.nickname, ready: false, deck: null },
          ],
          spectators: [],
          game: null,
          createdAt: Date.now(),
        };
        rooms.set(id, room);
        s1.join(id);
        s2.join(id);
        s1.data.roomId = id;
        s2.data.roomId = id;
        emitRoomState(room);
        broadcastLobby();
        return cb && cb({ ok: true, waiting: false, matched: true, roomId: id });
      }
    }

    broadcastLobby();
    if (cb) cb({ ok: true, waiting: true });
  });

  socket.on('room:ready', (payload, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb && cb({ ok: false, error: 'Not in a room.' });
    const idx = room.players.findIndex((p) => p && p.socketId === socket.id);
    if (idx === -1) return cb && cb({ ok: false, error: 'Spectators cannot ready up.' });

    const cardMap = buildCardMap();
    const deck = payload?.deck;
    if (payload?.ready) {
      const check = VanguardEngine.validateDeck(deck, cardMap);
      if (!check.valid) {
        return cb && cb({ ok: false, error: check.errors[0] });
      }
      room.players[idx].deck = deck;
      room.players[idx].ready = true;
    } else {
      room.players[idx].ready = false;
    }

    if (room.players[0]?.ready && room.players[1]?.ready && !room.game) {
      const firstPlayer = Math.random() < 0.5 ? 0 : 1;
      room.game = VanguardEngine.createGame({
        players: [
          { name: room.players[0].nickname, deck: room.players[0].deck, starterId: room.players[0].deck.starterId },
          { name: room.players[1].nickname, deck: room.players[1].deck, starterId: room.players[1].deck.starterId },
        ],
        cardMap,
        firstPlayer,
      });
    }

    emitRoomState(room);
    broadcastLobby();
    if (cb) cb({ ok: true });
  });

  socket.on('game:action', (action, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room || !room.game) return cb && cb({ ok: false, error: 'No active game.' });
    const idx = room.players.findIndex((p) => p && p.socketId === socket.id);
    if (idx === -1) return cb && cb({ ok: false, error: 'Spectators cannot perform actions.' });

    const result = VanguardEngine.applyAction(room.game, idx, action);
    if (!result.ok) {
      return cb && cb({ ok: false, error: result.error });
    }
    room.game = result.state;
    emitRoomState(room);
    if (cb) cb({ ok: true });
  });

  socket.on('room:rematch', (_payload, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb && cb({ ok: false, error: 'Not in a room.' });
    room.game = null;
    room.players.forEach((p) => { if (p) p.ready = false; });
    emitRoomState(room);
    broadcastLobby();
    if (cb) cb({ ok: true });
  });

  socket.on('room:chat', (payload) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return;
    const text = String(payload?.text || '').trim().slice(0, 240);
    if (!text) return;
    const p = room.players.find((pl) => pl && pl.socketId === socket.id)
      || room.spectators.find((s) => s.socketId === socket.id);
    const sender = p ? p.nickname : 'Guest';
    io.to(room.id).emit('room:chat', { sender, text, ts: Date.now() });
  });

  socket.on('room:leave', () => {
    removeSocketFromRooms(socket);
  });

  socket.on('disconnect', () => {
    removeSocketFromRooms(socket);
  });
});

server.listen(PORT, () => {
  console.log(`FANGUARD V (V-Premium Multiplayer) running at http://localhost:${PORT}`);
});
