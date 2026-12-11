'use strict';

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const WebSocket = require('ws');
const { createServer } = require('./server.js');

class TestPeer {
  constructor(url) {
    this.messages = [];
    this.waiters = [];
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
    this.ws.on('message', (data) => {
      const message = JSON.parse(data.toString());
      const index = this.waiters.findIndex((waiter) => waiter.matches(message));
      if (index >= 0) {
        const [waiter] = this.waiters.splice(index, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      } else {
        this.messages.push(message);
      }
    });
  }

  send(message) {
    this.ws.send(JSON.stringify(message));
  }

  waitFor(type, predicate = () => true) {
    const index = this.messages.findIndex((message) => message.t === type && predicate(message));
    if (index >= 0) return Promise.resolve(this.messages.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = {
        matches: (message) => message.t === type && predicate(message),
        resolve,
        timer: setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), 3000)
      };
      this.waiters.push(waiter);
    });
  }

  close() {
    if (this.ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((resolve) => {
      this.ws.once('close', resolve);
      this.ws.close();
    });
  }
}

let server;
let address;

before(async () => {
  server = createServer({ heartbeatMs: 0 });
  address = await server.listen(0, '127.0.0.1');
});

after(async () => {
  await server.close();
});

async function connect() {
  const peer = new TestPeer(`ws://127.0.0.1:${address.port}/ws`);
  await peer.opened;
  return peer;
}

test('health endpoint responds without creating rooms', async () => {
  const response = await fetch(`http://127.0.0.1:${address.port}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: 'ourlime-online-server' });
  assert.equal(server.rooms.size, 0);
});

test('players can create a private room, exchange events, scores, and chat', async (t) => {
  const host = await connect();
  const guest = await connect();
  t.after(() => Promise.all([host.close(), guest.close()]));

  host.send({ t: 'create', game: '2-lime-link', name: 'Host' });
  const created = await host.waitFor('joined');
  assert.equal(created.role, 'host');
  assert.match(created.code, /^[A-HJ-NP-Z2-9]{6}$/);

  guest.send({ t: 'join', game: '2-lime-link', code: created.code, name: 'Guest' });
  const joined = await guest.waitFor('joined');
  assert.equal(joined.role, 'guest');
  await host.waitFor('room', (room) => room.players.length === 2);

  host.send({ t: 'start', data: { level: 1 } });
  await guest.waitFor('start');
  host.send({ t: 'event', event: 'path-update', data: { path: [1, 2, 3] } });
  assert.deepEqual(await guest.waitFor('event'), {
    t: 'event', id: created.id, event: 'path-update', data: { path: [1, 2, 3] }
  });
  guest.send({ t: 'score', score: 1250, data: { accuracy: 98 } });
  assert.equal((await host.waitFor('score')).score, 1250);
  host.send({ t: 'chat', text: 'Ready?' });
  assert.equal((await guest.waitFor('chat')).text, 'Ready?');
  host.send({ t: 'finish', data: { winner: 'guest' } });
  assert.deepEqual((await guest.waitFor('finish')).data, { winner: 'guest' });
  guest.send({ t: 'score', score: 1300 });
  assert.equal((await host.waitFor('score')).score, 1300);
  guest.send({ t: 'finish', data: { winner: 'guest' } });
  assert.equal((await host.waitFor('finish')).id, joined.id);
  await host.waitFor('room', (room) => room.phase === 'result');
  host.send({ t: 'start', data: { level: 2 } });
  assert.deepEqual((await guest.waitFor('start')).data, { level: 2 });
});

test('Lime Link co-op rooms are limited to two players', async (t) => {
  const host = await connect();
  const guest = await connect();
  const third = await connect();
  t.after(() => Promise.all([host.close(), guest.close(), third.close()]));

  host.send({ t: 'create', game: '2-lime-link', name: 'Host' });
  const created = await host.waitFor('joined');
  guest.send({ t: 'join', game: '2-lime-link', code: created.code, name: 'Guest' });
  await guest.waitFor('joined');
  await host.waitFor('room', (room) => room.players.length === 2);

  third.send({ t: 'join', game: '2-lime-link', code: created.code, name: 'Third' });
  assert.match((await third.waitFor('error')).message, /room is full/i);
});

test('rooms reject other games, late joins, and non-host starts', async (t) => {
  const host = await connect();
  const guest = await connect();
  const other = await connect();
  t.after(() => Promise.all([host.close(), guest.close(), other.close()]));

  host.send({ t: 'create', game: '9-switch-sprint', name: 'Host' });
  const created = await host.waitFor('joined');
  other.send({ t: 'join', game: '8-glitch-garden', code: created.code, name: 'Other' });
  assert.match((await other.waitFor('error')).message, /different game/i);

  guest.send({ t: 'join', game: '9-switch-sprint', code: created.code, name: 'Guest' });
  await guest.waitFor('joined');
  guest.send({ t: 'start', data: {} });
  assert.match((await guest.waitFor('error')).message, /host/i);

  host.send({ t: 'start', data: {} });
  await guest.waitFor('start');
  other.send({ t: 'join', game: '9-switch-sprint', code: created.code, name: 'Late' });
  assert.match((await other.waitFor('error')).message, /already started/i);
});

test('room rejects malformed and oversized game events', async (t) => {
  const host = await connect();
  const guest = await connect();
  t.after(() => Promise.all([host.close(), guest.close()]));

  host.send({ t: 'create', game: '3-bounce-buddie', name: 'Host' });
  const created = await host.waitFor('joined');
  guest.send({ t: 'join', game: '3-bounce-buddie', code: created.code, name: 'Guest' });
  await guest.waitFor('joined');
  host.send({ t: 'start', data: {} });
  await guest.waitFor('start');
  host.send({ t: 'event', event: 'Invalid Event', data: {} });
  assert.match((await host.waitFor('error')).message, /not valid/i);
  host.send({ t: 'event', event: 'state', data: { text: 'x'.repeat(9000) } });
  assert.match((await host.waitFor('error')).message, /not valid/i);
});
