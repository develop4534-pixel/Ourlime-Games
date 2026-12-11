'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const { WebSocket, WebSocketServer } = require('ws');

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ROOMS = 500;
const MAX_MESSAGE_BYTES = 30_000;
const MESSAGE_WINDOW_MS = 10_000;
const MAX_MESSAGES_PER_WINDOW = 100;
const MAX_CHAT_LENGTH = 180;
const EMPTY_ROOM_TTL_MS = 60_000;

function parseAllowedOrigins(value) {
  if (Array.isArray(value)) return new Set(value);
  if (typeof value !== 'string' || !value.trim()) return new Set();
  return new Set(value.split(',').map((origin) => origin.trim()).filter(Boolean));
}

function safeName(value) {
  if (typeof value !== 'string') return 'Player';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 20) || 'Player';
}

function createServer(options = {}) {
  const rooms = new Map();
  const clients = new Set();
  const allowedOrigins = parseAllowedOrigins(
    options.allowedOrigins === undefined ? process.env.ALLOWED_ORIGINS : options.allowedOrigins
  );
  const emptyRoomTtlMs = Number.isInteger(options.emptyRoomTtlMs)
    ? options.emptyRoomTtlMs
    : EMPTY_ROOM_TTL_MS;

  const httpServer = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (request.method === 'GET' && (pathname === '/' || pathname === '/health')) {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ ok: true, service: 'rift-flip-server' }));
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
    if (allowedOrigins.size && origin && !allowedOrigins.has(origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      webSocketServer.emit('connection', webSocket, request);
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
      phase: room.phase,
      players: room.players.map((player) => ({
        role: player.role,
        name: player.name,
        connected: player.connected
      }))
    };
  }

  function sendRoom(room) {
    const message = roomView(room);
    room.players.forEach((player) => {
      if (player.connected) send(player.client, message);
    });
  }

  function deleteRoom(room) {
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    rooms.delete(room.code);
    room.players.forEach((player) => {
      if (player.client) player.client.room = null;
    });
  }

  function closeEmptyRoomLater(room) {
    if (room.players.some((player) => player.connected)) {
      if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
      room.cleanupTimer = null;
      return;
    }
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    room.cleanupTimer = setTimeout(() => deleteRoom(room), emptyRoomTtlMs);
    if (room.cleanupTimer.unref) room.cleanupTimer.unref();
  }

  function broadcast(room, message, except) {
    room.players.forEach((player) => {
      if (player.connected && player.client !== except) send(player.client, message);
    });
  }

  function removePlayer(client, notify = true) {
    const room = client.room;
    if (!room) return;
    client.room = null;
    room.players = room.players.filter((player) => player.client !== client);

    if (room.players.length === 0) {
      deleteRoom(room);
      return;
    }

    if (client.role === 'host') {
      broadcast(room, { t: 'roomClosed', message: 'The host left the room.' });
      deleteRoom(room);
      return;
    }

    room.phase = 'lobby';
    room.state = null;
    if (notify) sendRoom(room);
    closeEmptyRoomLater(room);
  }

  function randomCode() {
    for (let attempt = 0; attempt < 40; attempt++) {
      let code = '';
      for (let index = 0; index < 6; index++) {
        code += ROOM_CODE_ALPHABET[crypto.randomInt(ROOM_CODE_ALPHABET.length)];
      }
      if (!rooms.has(code)) return code;
    }
    return null;
  }

  function enterRoom(client, room, role, name) {
    client.room = room;
    client.role = role;
    client.name = safeName(name);
    room.players.push({ client, role, name: client.name, connected: true });
    send(client, {
      t: 'joined',
      code: room.code,
      role,
      players: roomView(room).players
    });
    sendRoom(room);
  }

  function createRoom(client, message) {
    if (rooms.size >= MAX_ROOMS) return sendError(client, 'The room service is full. Try again later.');
    const code = randomCode();
    if (!code) return sendError(client, 'Could not create a room. Try again.');

    const room = {
      code,
      phase: 'lobby',
      players: [],
      state: null,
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
    if (room.phase !== 'lobby') return sendError(client, 'That match has already started.');
    if (room.players.length >= 2) return sendError(client, 'That room is full.');
    enterRoom(client, room, 'guest', message.name);
  }

  function validState(state) {
    if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
    if (!Number.isInteger(state.layout) || state.layout < 0 || state.layout > 1) return false;
    if (!Array.isArray(state.pos) || state.pos.length !== 2 ||
        !state.pos.every((position) => Array.isArray(position) && position.length === 2 &&
          position.every((value) => Number.isInteger(value) && value >= 0 && value <= 6))) return false;
    if (!Array.isArray(state.sparks) || state.sparks.length !== 2 ||
        !state.sparks.every((value) => Number.isInteger(value) && value >= 0 && value <= 20)) return false;
    if (!Array.isArray(state.falls) || state.falls.length !== 2 ||
        !state.falls.every((value) => Number.isInteger(value) && value >= 0 && value <= 1000)) return false;
    if (!Array.isArray(state.moves) || state.moves.length !== 2 ||
        !state.moves.every((value) => Number.isInteger(value) && value >= 0 && value <= 10000)) return false;
    if (!Array.isArray(state.skip) || state.skip.length !== 2 ||
        !state.skip.every((value) => Number.isInteger(value) && value >= 0 && value <= 10)) return false;
    if (!Array.isArray(state.sparkSet) || state.sparkSet.length > 10 ||
        !state.sparkSet.every((value) => typeof value === 'string' && /^[0-6],[0-6]$/.test(value))) return false;
    return Number.isInteger(state.cur) && (state.cur === 0 || state.cur === 1) &&
      Number.isInteger(state.round) && state.round >= 0 && state.round <= 10000 &&
      Number.isInteger(state.time) && state.time >= 0 && state.time <= 90 &&
      typeof state.paused === 'boolean';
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
      if (now - client.lastChatAt < 700) return sendError(client, 'Please wait a moment before sending another message.');
      client.lastChatAt = now;
      room.players.forEach((player) => {
        if (player.connected) send(player.client, { t: 'chat', name: client.name, text });
      });
      return;
    }
    if (message.t === 'voice-signal') {
      if (!message.signal || typeof message.signal !== 'object' ||
          !['hello', 'offer', 'answer', 'ice'].includes(message.signal.type)) return;
      broadcast(room, {
        t: 'voice-signal',
        name: client.name,
        signal: message.signal
      }, client);
      return;
    }
    if (message.t === 'start') {
      if (client.role !== 'host' || room.players.length !== 2 ||
          !['lobby', 'result'].includes(room.phase) || !validState(message.state)) {
        return sendError(client, 'Only the host can start a two-player match with valid game state.');
      }
      room.phase = 'playing';
      room.state = message.state;
      broadcast(room, { t: 'start', state: room.state });
      return;
    }
    if (message.t === 'state') {
      if (client.role !== 'host' || room.phase !== 'playing' || !validState(message.state)) {
        return sendError(client, 'Only the host can update a running match with valid game state.');
      }
      room.state = message.state;
      broadcast(room, { t: 'state', state: room.state });
      return;
    }
    if (message.t === 'move') {
      if (client.role !== 'guest' || room.phase !== 'playing' ||
          !Number.isInteger(message.dr) || !Number.isInteger(message.dc) ||
          Math.abs(message.dr) + Math.abs(message.dc) !== 1) {
        return sendError(client, 'That move is not valid for this room.');
      }
      const host = room.players.find((player) => player.role === 'host' && player.connected);
      if (host) send(host.client, { t: 'move', dr: message.dr, dc: message.dc });
      return;
    }
    if (message.t === 'finish') {
      if (client.role !== 'host' || room.phase !== 'playing' || !validState(message.state) ||
          !['escape', 'time'].includes(message.how) ||
          !(message.winner === -1 || message.winner === 0 || message.winner === 1)) {
        return sendError(client, 'Only the host can finish a match with valid results.');
      }
      room.phase = 'result';
      room.state = message.state;
      broadcast(room, {
        t: 'finish',
        state: room.state,
        how: message.how,
        winner: message.winner
      });
      return;
    }
    sendError(client, 'That room message is not supported.');
  }

  function handleMessage(client, raw) {
    if (!client.rateStart || Date.now() - client.rateStart >= MESSAGE_WINDOW_MS) {
      client.rateStart = Date.now();
      client.messageCount = 0;
    }
    client.messageCount++;
    if (client.messageCount > MAX_MESSAGES_PER_WINDOW) {
      client.ws.close(1008, 'rate limit');
      return;
    }

    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return sendError(client, 'Invalid message.');
    }
    if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.t !== 'string') {
      return sendError(client, 'Invalid message.');
    }

    if (!client.room) {
      if (message.t === 'create') createRoom(client, message);
      else if (message.t === 'join') joinRoom(client, message);
      else sendError(client, 'Create or join a room first.');
      return;
    }
    handleRoomMessage(client, message);
  }

  webSocketServer.on('connection', (ws) => {
    const client = {
      ws,
      room: null,
      role: null,
      name: 'Player',
      lastChatAt: 0,
      messageCount: 0,
      rateStart: 0
    };
    clients.add(client);
    ws.on('message', (raw) => handleMessage(client, raw));
    ws.on('close', () => {
      clients.delete(client);
      removePlayer(client);
    });
    ws.on('error', () => {});
  });

  const heartbeatMs = Number.isInteger(options.heartbeatMs) ? options.heartbeatMs : 30_000;
  const heartbeat = heartbeatMs > 0 ? setInterval(() => {
    clients.forEach((client) => {
      if (client.ws.readyState === WebSocket.OPEN) client.ws.ping();
    });
  }, heartbeatMs) : null;
  if (heartbeat && heartbeat.unref) heartbeat.unref();

  return {
    httpServer,
    webSocketServer,
    rooms,
    listen(port = process.env.PORT || 10000, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        const onError = (error) => {
          httpServer.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          httpServer.off('error', onError);
          resolve(httpServer.address());
        };
        httpServer.once('error', onError);
        httpServer.once('listening', onListening);
        httpServer.listen(port, host);
      });
    },
    close() {
      if (heartbeat) clearInterval(heartbeat);
      clients.forEach((client) => client.ws.close(1001, 'server shutdown'));
      rooms.forEach(deleteRoom);
      return new Promise((resolve) => {
        webSocketServer.close(() => {
          if (httpServer.listening) httpServer.close(() => resolve());
          else resolve();
        });
      });
    }
  };
}

if (require.main === module) {
  const server = createServer();
  const port = Number(process.env.PORT) || 10000;
  server.listen(port, '0.0.0.0').then((address) => {
    process.stdout.write(`Rift Flip server listening on ${address.port}\n`);
  }).catch((error) => {
    process.stderr.write(`Unable to start Rift Flip server: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { createServer };
