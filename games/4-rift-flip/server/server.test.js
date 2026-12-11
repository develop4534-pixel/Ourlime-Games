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

const testState = {
  layout: 0,
  pos: [[0, 0], [0, 6]],
  sparks: [0, 0],
  falls: [0, 0],
  moves: [0, 0],
  skip: [0, 0],
  sparkSet: ['1,1', '2,2', '3,3'],
  cur: 0,
  round: 0,
  time: 90,
  paused: false
};

test('health endpoint responds without creating rooms', async () => {
  const response = await fetch(`http://127.0.0.1:${address.port}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: 'rift-flip-server' });
  assert.equal(server.rooms.size, 0);
});

test('two players can create a room, chat, start and exchange moves and state', async (t) => {
  const host = await connect();
  const guest = await connect();
  t.after(() => Promise.all([host.close(), guest.close()]));

  host.send({ t: 'create', name: 'Host' });
  const created = await host.waitFor('joined');
  assert.equal(created.role, 'host');
  assert.match(created.code, /^[A-HJ-NP-Z2-9]{6}$/);

  guest.send({ t: 'join', code: created.code, name: 'Guest' });
  const joined = await guest.waitFor('joined');
  await host.waitFor('room', (room) => room.players.length === 2);
  assert.equal(joined.role, 'guest');

  host.send({ t: 'chat', text: 'Ready to play?' });
  assert.equal((await guest.waitFor('chat')).text, 'Ready to play?');

  host.send({ t: 'start', state: testState });
  assert.deepEqual((await guest.waitFor('start')).state, testState);

  guest.send({ t: 'move', dr: 1, dc: 0 });
  assert.deepEqual(await host.waitFor('move'), { t: 'move', dr: 1, dc: 0 });

  const nextState = { ...testState, cur: 1, round: 1 };
  host.send({ t: 'state', state: nextState });
  assert.deepEqual((await guest.waitFor('state')).state, nextState);

  host.send({
    t: 'voice-signal',
    name: 'Host',
    signal: { type: 'hello', from: 'host-id', to: 'guest-id' }
  });
  assert.equal((await guest.waitFor('voice-signal')).signal.type, 'hello');
});

test('the room rejects invalid moves and a third player', async (t) => {
  const host = await connect();
  const guest = await connect();
  t.after(() => Promise.all([host.close(), guest.close()]));

  host.send({ t: 'create', name: 'Host' });
  const created = await host.waitFor('joined');
  guest.send({ t: 'join', code: created.code, name: 'Guest' });
  await guest.waitFor('joined');
  await host.waitFor('room', (room) => room.players.length === 2);

  const third = await connect();
  t.after(() => third.close());
  third.send({ t: 'join', code: created.code, name: 'Third' });
  assert.match((await third.waitFor('error')).message, /full/i);

  host.send({ t: 'start', state: testState });
  await guest.waitFor('start');
  guest.send({ t: 'move', dr: 1, dc: 1 });
  assert.match((await guest.waitFor('error')).message, /move is not valid/i);
});

test('the host cannot publish an invalid game state', async (t) => {
  const host = await connect();
  t.after(() => host.close());
  host.send({ t: 'create', name: 'Host' });
  await host.waitFor('joined');
  host.send({ t: 'start', state: { ...testState, layout: 8 } });
  assert.match((await host.waitFor('error')).message, /valid game state/i);
  assert.equal(server.rooms.values().next().value.phase, 'lobby');
});
