/* Shared online room UI and transport for Games Ourlime. */
(function () {
  'use strict';

  var path = location.pathname.split('/').filter(Boolean);
  var gamesIndex = path.lastIndexOf('games');
  var gameId = gamesIndex >= 0 ? path[gamesIndex + 1] : '';
  var menuSelectors = {
    '2-lime-link': '#ov [data-a="play"]',
    '3-bounce-buddie': '#menu.on',
    '5-beat-bridge': '#menu.on',
    '8-glitch-garden': '#menu.active',
    '9-switch-sprint': '#app[data-state="menu"]',
    '10-challenge-caravan': '#menu.active'
  };
  var menuButtonTargets = {
    '2-lime-link': { container: '#ov .panel', after: '#ov [data-a="play"]' },
    '3-bounce-buddie': { container: '#menu .card', after: '#seg' },
    '5-beat-bridge': { container: '#menu', after: '#bParty' },
    '8-glitch-garden': { container: '#menu .stack', after: '#mPlay' },
    '9-switch-sprint': { container: '#menu .menu-actions', after: '#btn-start' },
    '10-challenge-caravan': { container: '#menu .menu-grid' }
  };
  var useMultiplayerLabel = [
    '2-lime-link',
    '3-bounce-buddie',
    '7-tiny-planet-rescue',
    '8-glitch-garden',
    '9-switch-sprint'
  ].indexOf(gameId) !== -1;
  var CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
  var room = null;
  var socket = null;
  var role = '';
  var members = [];
  var scores = new Map();
  var handlers = Object.create(null);
  var pendingJoin = null;
  var closeByUser = false;
  var panel;
  var button;
  var errorNode;
  var roomNode;
  var membersNode;
  var inviteNode;
  var startButton;
  var chatNode;
  var scoresNode;
  var serverInput;
  var nameInput;
  var codeInput;

  function validServerUrl(value) {
    try {
      var url = new URL(value.trim());
      if (url.protocol === 'wss:') return true;
      return url.protocol === 'ws:' &&
        /^(localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[a-z0-9-]+\.local)$/i.test(url.hostname);
    } catch (error) {
      return false;
    }
  }

  function emit(type, detail) {
    (handlers[type] || []).slice().forEach(function (handler) {
      try {
        handler(detail);
      } catch (error) {
        console.error('Online room listener failed:', error);
      }
    });
    window.dispatchEvent(new CustomEvent('ourlime:mp:' + type, { detail: detail }));
  }

  function setError(message) {
    if (errorNode) errorNode.textContent = message || '';
  }

  function send(message) {
    if (!socket || socket.readyState !== WebSocket.OPEN || !room) return false;
    socket.send(JSON.stringify(message));
    return true;
  }

  function refreshRoomView() {
    if (!roomNode || !room) return;
    roomNode.hidden = false;
    panel.querySelector('[data-mp-setup]').hidden = true;
    panel.querySelector('[data-mp-code]').textContent = room.code;
    panel.querySelector('[data-mp-phase]').textContent = room.phase === 'playing'
      ? 'Match in progress'
      : room.phase === 'result' ? 'Match complete' : 'Waiting for players';
    membersNode.replaceChildren();
    members.forEach(function (member) {
      var item = document.createElement('li');
      item.textContent = member.name + (member.role === 'host' ? ' (host)' : '') +
        (member.finished ? ' - finished' : '');
      membersNode.appendChild(item);
    });
    renderScores();
    startButton.hidden = role !== 'host';
    startButton.disabled = members.length < 2 || room.phase === 'playing';
  }

  function handleMessage(message) {
    if (message.t === 'joined') {
      room = { code: message.code, game: message.game, phase: 'lobby' };
      role = message.role;
      members = message.players || [];
      if (pendingJoin) {
        pendingJoin.resolve(message);
        pendingJoin = null;
      }
      updateInvite();
      refreshRoomView();
      emit('joined', message);
      return;
    }
    if (message.t === 'room') {
      room = { code: message.code, game: message.game, phase: message.phase };
      members = message.players || [];
      refreshRoomView();
      emit('room', message);
      return;
    }
    if (message.t === 'error') {
      setError(message.message || 'The room request failed.');
      if (pendingJoin) {
        pendingJoin.reject(new Error(message.message || 'The room request failed.'));
        pendingJoin = null;
      }
      emit('error', message);
      return;
    }
    if (message.t === 'roomClosed') {
      setError(message.message || 'The host left the room.');
      leave(false);
      emit('roomClosed', message);
      return;
    }
    if (message.t === 'disconnect') {
      setError(message.message || 'The room connection was lost.');
      emit('disconnect', message);
      return;
    }
    if (message.t === 'chat') appendChat(message.name, message.text);
    if (message.t === 'start') {
      room.phase = 'playing';
      refreshRoomView();
    }
    if (message.t === 'finish') {
      emit('playerFinish', message);
    }
    if (message.t === 'score') {
      scores.set(message.id, { id: message.id, name: message.name, score: message.score });
      renderScores();
      emit('score', message);
    }
    if (message.t === 'event') emit('gameEvent', message);
    emit(message.t, message);
  }

  function connect(intent) {
    if (socket) leave(false);
    var endpoint = serverInput.value.trim();
    if (!validServerUrl(endpoint)) {
      return Promise.reject(new Error('Enter the secure wss:// room-server address shared by both players.'));
    }
    closeByUser = false;
    return new Promise(function (resolve, reject) {
      var settled = false;
      pendingJoin = {
        resolve: function (message) {
          settled = true;
          clearTimeout(timer);
          resolve(message);
        },
        reject: function (error) {
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
      };
      var timer = setTimeout(function () {
        if (settled) return;
        pendingJoin = null;
        closeByUser = true;
        if (socket) socket.close();
        reject(new Error('The room server took too long to wake up. A free server may need over a minute after inactivity. Check its address and try again.'));
      }, 75000);
      try {
        socket = new WebSocket(endpoint);
      } catch (error) {
        clearTimeout(timer);
        pendingJoin = null;
        reject(new Error('Could not open the multiplayer connection.'));
        return;
      }
      socket.addEventListener('open', function () {
        socket.send(JSON.stringify(intent));
      });
      socket.addEventListener('message', function (event) {
        if (typeof event.data !== 'string' || event.data.length > 20000) return;
        try {
          var message = JSON.parse(event.data);
          if (message && typeof message.t === 'string') handleMessage(message);
        } catch (error) {
          console.error('The room server sent an invalid message:', error);
        }
      });
      socket.addEventListener('error', function () {
        if (!settled && pendingJoin) {
          pendingJoin.reject(new Error('Could not reach the multiplayer server.'));
        }
      });
      socket.addEventListener('close', function () {
        if (pendingJoin) pendingJoin.reject(new Error('The server closed before joining the room.'));
        if (!closeByUser && room) {
          emit('disconnect', { message: 'The room connection was closed.' });
        }
        socket = null;
        room = null;
        members = [];
        scores.clear();
        refreshRoomView();
      });
    });
  }

  function updateInvite() {
    if (!inviteNode || !room) return;
    var invite = new URL(location.href);
    invite.searchParams.set('friendRoom', room.code);
    invite.searchParams.set('friendGame', gameId);
    invite.searchParams.set('friendServer', serverInput.value.trim());
    inviteNode.value = invite.href;
  }

  function appendChat(name, text) {
    var line = document.createElement('div');
    var author = document.createElement('strong');
    author.textContent = (name || 'Player') + ': ';
    line.append(author, document.createTextNode(text || ''));
    chatNode.appendChild(line);
    while (chatNode.children.length > 30) chatNode.firstElementChild.remove();
    chatNode.scrollTop = chatNode.scrollHeight;
  }

  function renderScores() {
    if (!scoresNode) return;
    scoresNode.replaceChildren();
    scores.forEach(function (result) {
      var line = document.createElement('li');
      line.textContent = result.name + ': ' + result.score;
      scoresNode.appendChild(line);
    });
  }

  function leave(updateUi) {
    var wasConnected = !!room;
    closeByUser = true;
    if (socket) {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: 'leave' }));
      socket.close(1000, 'Left room');
    }
    socket = null;
    room = null;
    role = '';
    members = [];
    scores.clear();
    if (roomNode) roomNode.hidden = true;
    if (panel) panel.querySelector('[data-mp-setup]').hidden = false;
    if (updateUi !== false) setError('');
    if (wasConnected) emit('left', {});
  }

  function createRoom() {
    setError('Connecting to room server... A free server may need up to a minute to wake after inactivity.');
    connect({ t: 'create', game: gameId, name: nameInput.value.trim() })
      .then(function () { setError('Room created. Share the invite link with friends.'); })
      .catch(function (error) { setError(error.message); });
  }

  function joinRoom(code) {
    var roomCode = (code || codeInput.value).trim().toUpperCase();
    if (!CODE_RE.test(roomCode)) {
      setError('Enter the six-character room code.');
      return;
    }
    setError('Connecting to room server... A free server may need up to a minute to wake after inactivity.');
    connect({ t: 'join', game: gameId, code: roomCode, name: nameInput.value.trim() })
      .then(function () { setError('Joined the room.'); })
      .catch(function (error) { setError(error.message); });
  }

  function createUi() {
    var style = document.createElement('style');
    style.textContent = [
      '.ourlime-mp-button{position:fixed;right:max(14px,env(safe-area-inset-right,0px));bottom:max(14px,env(safe-area-inset-bottom,0px));z-index:9998;box-sizing:border-box;min-height:48px;border:1px solid #45e6d2;border-radius:12px;padding:12px 16px;background:#102533;color:#9ffbed;font:700 14px system-ui;box-shadow:0 6px 24px #0008;cursor:pointer;touch-action:manipulation}',
      '.ourlime-mp-button[hidden]{display:none}',
      '.ourlime-mp-button--menu[hidden]{display:none!important}',
      '.ourlime-mp-button--menu{position:relative!important;inset:auto!important;left:auto!important;right:auto!important;top:auto!important;bottom:auto!important;transform:none!important;display:inline-flex!important;width:100%!important;max-width:100%!important;min-height:48px!important;justify-content:center!important;margin:10px 0 0!important;flex:0 0 auto!important;grid-column:1/-1}',
      '.ourlime-mp-panel{position:fixed;inset:0;z-index:9999;box-sizing:border-box;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:16px;padding:max(12px,env(safe-area-inset-top,0px)) max(12px,env(safe-area-inset-right,0px)) max(12px,env(safe-area-inset-bottom,0px)) max(12px,env(safe-area-inset-left,0px));overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;background:#030916cc;color:#f5fbff;font:15px system-ui}',
      '.ourlime-mp-panel[hidden],.ourlime-mp-room[hidden]{display:none}',
      '.ourlime-mp-card{box-sizing:border-box;width:min(100%,440px);max-height:90vh;max-height:min(90dvh,760px);overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;border:1px solid #49d9c8;border-radius:18px;padding:20px;background:#101b2c;box-shadow:0 18px 70px #000b}',
      '.ourlime-mp-card h2{margin:0 0 12px}.ourlime-mp-card p{line-height:1.45}.ourlime-mp-card label{display:block;margin:10px 0 4px}',
      '.ourlime-mp-card input,.ourlime-mp-card button{box-sizing:border-box;width:100%;min-height:48px;border-radius:9px;font:inherit;touch-action:manipulation}',
      '.ourlime-mp-card input{min-width:0;border:1px solid #536a7c;padding:9px;background:#08121f;color:#fff;font-size:16px}',
      '.ourlime-mp-card button{margin-top:8px;border:1px solid #43ddca;background:#173846;color:#bdfff6;font-weight:700;cursor:pointer}',
      '.ourlime-mp-card button:disabled{opacity:.5;cursor:not-allowed}.ourlime-mp-card button[data-mp-close]{border-color:#536a7c;background:#202b3c;color:#fff}',
      '.ourlime-mp-card [role=status]{min-height:1.4em;color:#ffe08c}.ourlime-mp-card ol{padding-left:22px}',
      '.ourlime-mp-howto{margin:12px 0;padding:10px 12px;border:1px solid #536a7c;border-radius:10px;background:#08121f}',
      '.ourlime-mp-howto strong{display:block;color:#9ffbed}.ourlime-mp-howto ol{margin:8px 0;padding-left:22px;line-height:1.45}',
      '.ourlime-mp-howto li+li{margin-top:5px}.ourlime-mp-howto p{margin:8px 0 0;color:#c4cada;font-size:13px}',
      '.ourlime-mp-card button:focus-visible,.ourlime-mp-card input:focus-visible,.ourlime-mp-button:focus-visible{outline:3px solid #ffe08c;outline-offset:2px}',
      '.ourlime-mp-invite-row{display:flex;gap:6px;min-width:0}.ourlime-mp-invite-row button{width:auto;min-width:100px;margin:0}',
      '.ourlime-mp-invite-row input{min-width:0}.ourlime-mp-chat{max-height:110px;overflow:auto;padding:8px;background:#08121f;border-radius:8px}'
    ].join('');
    document.head.appendChild(style);

    button = gameId === '3-bounce-buddie'
      ? document.getElementById('multiplayerButton')
      : null;
    if (!button) {
      button = document.createElement('button');
      button.className = 'ourlime-mp-button';
    }
    button.type = 'button';
    button.textContent = useMultiplayerLabel ? 'Multiplayer' : 'Play with friends';
    button.hidden = true;
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', function () {
      panel.hidden = false;
      panel.querySelector('[data-mp-close]').focus();
    });
    if (!button.parentElement) document.body.appendChild(button);

    panel = document.createElement('section');
    panel.className = 'ourlime-mp-panel';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', useMultiplayerLabel ? 'Multiplayer' : 'Play online with friends');
    panel.innerHTML = '<div class="ourlime-mp-card"><h2>' +
      (useMultiplayerLabel ? 'Multiplayer' : 'Play with friends') + '</h2>' +
      '<div data-mp-setup><div class="ourlime-mp-howto"><strong>How to connect</strong><ol>' +
      '<li>Host: enter the room server and your player name, then tap <b>Create room</b>.</li>' +
      '<li>Share the invite link or six-character room code with your friend.</li>' +
      '<li>Friend: open the invite link, or enter the same server and code. Tap <b>Join room</b> to send a request.</li>' +
      '<li>When the friend appears in the room, the host taps <b>Start match</b>.</li></ol>' +
      '<p>A public secure room server is required. Both players need the same game and wss:// address; invite links include it.</p></div>' +
      '<label for="ourlime-mp-server">Room server</label><input id="ourlime-mp-server" type="url" autocomplete="url" placeholder="wss://your-server.example/ws">' +
      '<label for="ourlime-mp-name">Player name</label><input id="ourlime-mp-name" maxlength="20" autocomplete="nickname" value="Player">' +
      '<button type="button" data-mp-create>Create room</button><label for="ourlime-mp-code">Friend’s room code</label>' +
      '<input id="ourlime-mp-code" maxlength="6" autocomplete="off" autocapitalize="characters" placeholder="ABC234">' +
      '<button type="button" data-mp-join>Join room</button></div>' +
      '<div class="ourlime-mp-room" data-mp-room hidden><p>Room <strong data-mp-code></strong> · <span data-mp-phase></span></p>' +
      '<ol data-mp-members></ol><h3>Scores</h3><ol data-mp-scores></ol><label for="ourlime-mp-invite">Invite link</label>' +
      '<div class="ourlime-mp-invite-row"><input id="ourlime-mp-invite" data-mp-invite readonly><button type="button" data-mp-copy>Copy</button></div>' +
      '<button type="button" data-mp-start hidden>Start match</button><h3>Room chat</h3>' +
      '<div class="ourlime-mp-chat" data-mp-chat aria-live="polite"></div><label for="ourlime-mp-chat-input">Message</label>' +
      '<input id="ourlime-mp-chat-input" maxlength="180"><button type="button" data-mp-send>Send</button>' +
      '<button type="button" data-mp-leave>Leave room</button></div>' +
      '<p data-mp-error role="status" aria-live="polite"></p><button type="button" data-mp-close>Close</button></div>';
    document.body.appendChild(panel);

    errorNode = panel.querySelector('[data-mp-error]');
    roomNode = panel.querySelector('[data-mp-room]');
    membersNode = panel.querySelector('[data-mp-members]');
    scoresNode = panel.querySelector('[data-mp-scores]');
    inviteNode = panel.querySelector('[data-mp-invite]');
    startButton = panel.querySelector('[data-mp-start]');
    chatNode = panel.querySelector('[data-mp-chat]');
    serverInput = panel.querySelector('#ourlime-mp-server');
    nameInput = panel.querySelector('#ourlime-mp-name');
    codeInput = panel.querySelector('#ourlime-mp-code');
    serverInput.value = window.OURLIME_ROOM_SERVER_URL ||
      new URLSearchParams(location.search).get('friendServer') ||
      'wss://ourlime-bounce-rooms.onrender.com/ws';

    var closePanel = function () {
      panel.hidden = true;
      button.focus();
    };
    panel.querySelector('[data-mp-create]').addEventListener('click', createRoom);
    panel.querySelector('[data-mp-join]').addEventListener('click', function () { joinRoom(); });
    panel.querySelector('[data-mp-close]').addEventListener('click', closePanel);
    panel.addEventListener('click', function (event) {
      if (event.target === panel) closePanel();
    });
    panel.querySelector('[data-mp-leave]').addEventListener('click', function () { leave(true); });
    panel.querySelector('[data-mp-copy]').addEventListener('click', function () {
      inviteNode.select();
      if (!navigator.clipboard || !navigator.clipboard.writeText) {
        setError('Copy the selected invite link.');
        return;
      }
      navigator.clipboard.writeText(inviteNode.value)
        .then(function () { setError('Invite link copied.'); })
        .catch(function () { setError('Copy the invite link from the field above.'); });
    });
    startButton.addEventListener('click', function () {
      var data = typeof window.ourlimeMultiplayerStartData === 'function'
        ? window.ourlimeMultiplayerStartData()
        : {};
      if (!api.start(data)) {
        setError('Could not start the match.');
        return;
      }
      scores.clear();
      renderScores();
      room.phase = 'playing';
      refreshRoomView();
      emit('start', { id: null, data: data });
    });
    panel.querySelector('[data-mp-send]').addEventListener('click', function () {
      var input = panel.querySelector('#ourlime-mp-chat-input');
      var text = input.value.trim();
      if (text && send({ t: 'chat', text: text })) input.value = '';
    });
    panel.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') closePanel();
      if (event.key === 'Enter' && event.target === codeInput) joinRoom();
    });
    var params = new URLSearchParams(location.search);
    var invitationCode = params.get('friendRoom');
    if (invitationCode && params.get('friendGame') === gameId) {
      panel.hidden = false;
      codeInput.value = invitationCode;
      joinRoom(invitationCode);
    }

    var isVisible = function (element) {
      if (!element || element.closest('[hidden], [aria-hidden="true"]')) return false;
      var style = window.getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
    };
    var isMenuVisible = function () {
      if (gameId === '7-tiny-planet-rescue') {
        var game = window.__gamesOurlimeTinyPlanetRescueGame;
        return Boolean(game && game.scene && game.scene.isActive('Menu'));
      }
      var selector = menuSelectors[gameId];
      return selector
        ? Array.from(document.querySelectorAll(selector)).some(isVisible)
        : false;
    };
    var placeButtonInMenu = function () {
      var target = menuButtonTargets[gameId];
      if (!target) return false;
      var container = document.querySelector(target.container);
      if (!container) return false;
      button.classList.add('ourlime-mp-button--menu');
      var anchor = target.after ? document.querySelector(target.after) : null;
      var next = anchor && anchor.parentElement === container ? anchor.nextSibling : container.firstChild;
      if (button.parentElement !== container || button !== next) {
        container.insertBefore(button, next);
      }
      return true;
    };
    var updateButtonVisibility = function () {
      var menuVisible = isMenuVisible();
      if (menuVisible) placeButtonInMenu();
      button.hidden = !menuVisible;
    };
    var menuSceneEvents = null;
    var menuStartPoll = null;
    var handleMenuStart = function () { window.setTimeout(updateButtonVisibility, 0); };
    var handleMenuShutdown = function () { button.hidden = true; };
    var bindMenuSceneEvents = function () {
      var game = window.__gamesOurlimeTinyPlanetRescueGame;
      var scene = game && game.scene && game.scene.getScene('Menu');
      if (!scene || !scene.events) return false;
      menuSceneEvents = scene.events;
      menuSceneEvents.on('start', handleMenuStart);
      menuSceneEvents.on('shutdown', handleMenuShutdown);
      updateButtonVisibility();
      return true;
    };
    if (gameId === '7-tiny-planet-rescue' && !bindMenuSceneEvents()) {
      var attempts = 0;
      menuStartPoll = window.setInterval(function () {
        attempts += 1;
        if (bindMenuSceneEvents() || attempts >= 100) {
          window.clearInterval(menuStartPoll);
          menuStartPoll = null;
        }
      }, 100);
    } else {
      updateButtonVisibility();
    }
    var menuObserver = new MutationObserver(updateButtonVisibility);
    menuObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-state', 'hidden'],
      subtree: true
    });
    var menuContentObserver = null;
    if (gameId === '2-lime-link') {
      var menuContent = document.getElementById('ov');
      if (menuContent) {
        menuContentObserver = new MutationObserver(updateButtonVisibility);
        menuContentObserver.observe(menuContent, {
          attributes: true,
          attributeFilter: ['style'],
          childList: true,
          subtree: true
        });
      }
    }
    window.addEventListener('resize', updateButtonVisibility);
    window.addEventListener('pagehide', function () {
      if (menuStartPoll !== null) window.clearInterval(menuStartPoll);
      menuObserver.disconnect();
      if (menuContentObserver) menuContentObserver.disconnect();
      if (menuSceneEvents) {
        menuSceneEvents.off('start', handleMenuStart);
        menuSceneEvents.off('shutdown', handleMenuShutdown);
      }
    }, { once: true });
  }

  var api = {
    get room() { return room; },
    get role() { return role; },
    get members() { return members.slice(); },
    on: function (type, handler) {
      (handlers[type] || (handlers[type] = [])).push(handler);
      return function () {
        handlers[type] = (handlers[type] || []).filter(function (item) { return item !== handler; });
      };
    },
    start: function (data) { return send({ t: 'start', data: data || {} }); },
    sendEvent: function (event, data) { return send({ t: 'event', event: event, data: data || {} }); },
    reportScore: function (score, data) {
      if (!room || typeof score !== 'number' || !Number.isFinite(score) || score < 0) return false;
      scores.set('local', { id: 'local', name: nameInput.value.trim() || 'You', score: score });
      renderScores();
      return send({ t: 'score', score: score, data: data || {} });
    },
    finish: function (data) { return send({ t: 'finish', data: data || {} }); },
    leave: function () { leave(true); }
  };
  window.OurlimeMultiplayer = api;

  if (!gameId || !window.WebSocket || !document.body) return;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', createUi, { once: true });
  } else {
    createUi();
  }
  window.addEventListener('pagehide', function () { leave(false); }, { once: true });
})();
