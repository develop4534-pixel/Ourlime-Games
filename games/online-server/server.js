'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const { WebSocket, WebSocketServer } = require('ws');

const GAMES = new Set([
  '1-colour-clash-run',
  '2-lime-link',
  '3-bounce-buddie',
  '4-rift-flip',
  '5-beat-bridge',
  '6-doodle-duel',
  '7-tiny-planet-rescue',
  '8-glitch-garden',
  '9-switch-sprint',
  '10-challenge-caravan'
]);
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ROOMS = 500;
const MAX_PLAYERS = 4;
const TWO_PLAYER_GAMES = new Set(['2-lime-link']);
const MAX_MESSAGE_BYTES = 16_000;
const MAX_DATA_BYTES = 8_000;
const RATE_WINDOW_MS = 10_000;
const MAX_MESSAGES_PER_WINDOW = 100;
const ROOM_TTL_MS = 60_000;
const MAX_CHAT_LENGTH = 180;

function parseAllowedOrigins(value) {
  if (Array.isArray(value)) return new Set(value);
  if (typeof value !== 'string' || !value.trim()) return new Set();
  return new Set(value.split(',').map((origin) => origin.trim()).filter(Boolean));
}

function safeName(value) {
  if (typeof value !== 'string') return 'Player';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 20) || 'Player';
}

function validData(value) {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8') <= MAX_DATA_BYTES;
  } catch {
    return false;
  }
}

function createServer(options = {}) {
  const rooms = new Map();
  const clients = new Set();
  const allowedOrigins = parseAllowedOrigins(
    options.allowedOrigins === undefined ? process.env.ALLOWED_ORIGINS : options.allowedOrigins
  );
  const roomTtlMs = Number.isInteger(options.roomTtlMs) ? options.roomTtlMs : ROOM_TTL_MS;

  const httpServer = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (request.method === 'GET' && (pathname === '/' || pathname === '/health')) {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ ok: true, service: 'ourlime-online-server' }));
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'Not found' }));
  });

  const webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES
  });

  httpServer.on('upgrade', (request, socket, head) => {
    let pathname;
    try {
      pathname = new URL(request.url, 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const origin = request.headers.origin;
    if (allowedOrigins.size && (!origin || !allowedOrigins.has(origin))) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (ws) => {
      webSocketServer.emit('connection', ws);
    });
  });

  function send(client, message) {
    if (client && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify(message));
    }
  }

  function sendError(client, message) {
    send(client, { t: 'error', message });
  }

  function roomView(room) {
    return {
      t: 'room',
      code: room.code,
      game: room.game,
      phase: room.phase,
      players: room.players.map((player) => ({
        id: player.id,
        name: player.name,
        role: player.role,
        finished: room.finished.has(player.id)
      }))
    };
  }

  function sendRoom(room) {
    const view = roomView(room);
    room.players.forEach((player) => send(player, view));
  }

  function broadcast(room, message, except) {
    room.players.forEach((player) => {
      if (player !== except) send(player, message);
    });
  }

  function deleteRoom(room) {
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    rooms.delete(room.code);
    room.players.forEach((player) => {
      player.room = null;
    });
  }

  function closeEmptyRoomLater(room) {
    if (room.players.length) {
      if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
      room.cleanupTimer = null;
      return;
    }
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    room.cleanupTimer = setTimeout(() => deleteRoom(room), roomTtlMs);
    if (room.cleanupTimer.unref) room.cleanupTimer.unref();
  }

  function removePlayer(client, notify = true) {
    const room = client.room;
    if (!room) return;
    client.room = null;
    room.players = room.players.filter((player) => player !== client);
    if (!room.players.length) {
      deleteRoom(room);
      return;
    }
    if (client.role === 'host') {
      broadcast(room, { t: 'roomClosed', message: 'The host left the room.' });
      deleteRoom(room);
      return;
    }
    room.finished.delete(client.id);
    if (room.phase === 'playing' && room.players.length &&
        room.players.every((player) => room.finished.has(player.id))) {
      room.phase = 'result';
    }
    if (notify) sendRoom(room);
    closeEmptyRoomLater(room);
  }

  function randomCode() {
    for (let attempt = 0; attempt < 40; attempt++) {
      let code = '';
      for (let index = 0; index < 6; index++) {
        code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
      }
      if (!rooms.has(code)) return code;
    }
    return null;
  }

  function enterRoom(client, room, role, name) {
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
    client.room = room;
    client.role = role;
    client.name = safeName(name);
    client.id = crypto.randomUUID();
    room.players.push(client);
    send(client, {
      t: 'joined',
      code: room.code,
      game: room.game,
      role,
      id: client.id,
      players: roomView(room).players
    });
    sendRoom(room);
  }

  function createRoom(client, message) {
    if (!GAMES.has(message.game)) return sendError(client, 'Choose a supported game.');
    if (rooms.size >= MAX_ROOMS) return sendError(client, 'The room service is full. Try again later.');
    const code = randomCode();
    if (!code) return sendError(client, 'Could not create a room. Try again.');
    const room = {
      code,
      game: message.game,
      phase: 'lobby',
      players: [],
      finished: new Set(),
      cleanupTimer: null
    };
    rooms.set(code, room);
    enterRoom(client, room, 'host', message.name);
  }

  function joinRoom(client, message) {
    const code = typeof message.code === 'string' ? message.code.trim().toUpperCase() : '';
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) return sendError(client, 'Enter a valid six-character room code.');
    const room = rooms.get(code);
    if (!room) return sendError(client, 'That room does not exist or has expired.');
    if (message.game !== room.game) return sendError(client, 'That invite is for a different game.');
    if (room.phase !== 'lobby') return sendError(client, 'That match has already started.');
    const playerLimit = TWO_PLAYER_GAMES.has(room.game) ? 2 : MAX_PLAYERS;
    if (room.players.length >= playerLimit) return sendError(client, 'That room is full.');
    enterRoom(client, room, room.players.length ? 'guest' : 'host', message.name);
  }

  function handleRoomMessage(client, message) {
    const room = client.room;
    if (!room) return;
    if (message.t === 'leave') {
      removePlayer(client);
      return;
    }
    if (message.t === 'chat') {
      const text = typeof message.text === 'string'
        ? message.text.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_CHAT_LENGTH)
        : '';
      if (!text) return;
      const now = Date.now();
      if (now - client.lastChatAt < 700) {
        return sendError(client, 'Please wait a moment before sending another message.');
      }
      client.lastChatAt = now;
      broadcast(room, { t: 'chat', id: client.id, name: client.name, text });
      return;
    }
    if (message.t === 'start') {
      if (client.role !== 'host' || !['lobby', 'result'].includes(room.phase) ||
          room.players.length < 2 || !validData(message.data)) {
        return sendError(client, 'The host can start only a valid room with at least two players.');
      }
      room.phase = 'playing';
      room.finished.clear();
      broadcast(room, { t: 'start', id: client.id, data: message.data });
      sendRoom(room);
      return;
    }
    if (message.t === 'event') {
      if (room.phase !== 'playing' || typeof message.event !== 'string' ||
          room.finished.has(client.id) || !/^[a-z][a-z0-9-]{0,31}$/.test(message.event) ||
          !validData(message.data)) {
        return sendError(client, 'That game event is not valid for this room.');
      }
      broadcast(room, {
        t: 'event',
        id: client.id,
        event: message.event,
        data: message.data || {}
      }, client);
      return;
    }
    if (message.t === 'score') {
      if (room.phase !== 'playing' || typeof message.score !== 'number' ||
          room.finished.has(client.id) || !Number.isFinite(message.score) ||
          message.score < 0 || message.score > 100_000_000 ||
          !validData(message.data)) {
        return sendError(client, 'That score is not valid for this room.');
      }
      broadcast(room, {
        t: 'score',
        id: client.id,
        name: client.name,
        score: message.score,
        data: message.data || {}
      }, client);
      return;
    }
    if (message.t === 'finish') {
      if (room.phase !== 'playing' || room.finished.has(client.id) || !validData(message.data)) {
        return sendError(client, 'There is no active match to finish with valid results.');
      }
      room.finished.add(client.id);
      broadcast(room, { t: 'finish', id: client.id, data: message.data || {} }, client);
      if (room.players.every((player) => room.finished.has(player.id))) {
        room.phase = 'result';
        sendRoom(room);
      }
    }
  }

  webSocketServer.on('connection', (ws) => {
    const client = {
      ws,
      room: null,
      role: '',
      id: '',
      name: '',
      windowStart: Date.now(),
      messageCount: 0,
      lastChatAt: 0,
      alive: true
    };
    clients.add(client);
    ws.on('pong', () => { client.alive = true; });
    ws.on('message', (raw) => {
      if (raw.length > MAX_MESSAGE_BYTES) return ws.close(1009, 'Message too large');
      const now = Date.now();
      if (now - client.windowStart >= RATE_WINDOW_MS) {
        client.windowStart = now;
        client.messageCount = 0;
      }
      client.messageCount++;
      if (client.messageCount > MAX_MESSAGES_PER_WINDOW) {
        sendError(client, 'Too many messages. Please slow down.');
        return;
      }
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return sendError(client, 'Send a valid JSON message.');
      }
      if (!message || typeof message !== 'object' || Array.isArray(message) ||
          typeof message.t !== 'string') {
        return sendError(client, 'Send a valid room message.');
      }
      if (message.t === 'create' && !client.room) return createRoom(client, message);
      if (message.t === 'join' && !client.room) return joinRoom(client, message);
      if (message.t === 'ping') return send(client, { t: 'pong' });
      if (!client.room) return sendError(client, 'Create or join a room first.');
      handleRoomMessage(client, message);
    });
    ws.on('close', () => {
      clients.delete(client);
      removePlayer(client);
    });
    ws.on('error', () => {});
  });

  const heartbeat = setInterval(() => {
    clients.forEach((client) => {
      if (!client.alive) {
        client.ws.terminate();
        return;
      }
      client.alive = false;
      client.ws.ping();
    });
  }, options.heartbeatMs === 0 ? 0x7fffffff : (options.heartbeatMs || 30_000));
  if (options.heartbeatMs === 0) clearInterval(heartbeat);
  if (heartbeat.unref) heartbeat.unref();

  return {
    rooms,
    listen(port = Number(process.env.PORT) || 10000, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          httpServer.removeListener('error', reject);
          resolve(httpServer.address());
        });
      });
    },
    close() {
      clearInterval(heartbeat);
      rooms.forEach((room) => deleteRoom(room));
      clients.forEach((client) => client.ws.close(1001, 'Server shutting down'));
      return new Promise((resolve, reject) => {
        webSocketServer.close((wsError) => {
          httpServer.close((httpError) => {
            if (wsError || httpError) reject(wsError || httpError);
            else resolve();
          });
        });
      });
    }
  };
}

if (require.main === module) {
  const server = createServer();
  server.listen().then(({ port }) => {
    console.log(`Ourlime multiplayer server listening on port ${port}`);
  }).catch((error) => {
    console.error('Could not start Ourlime multiplayer server:', error);
    process.exitCode = 1;
  });
}

module.exports = { createServer };
