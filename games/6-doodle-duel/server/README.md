# Doodle Duel room server

This WebSocket server runs Doodle Duel's drawing, guessing, scoring, reconnect, and private-room logic. It is separate from the shared score-race room service.

## Run locally

From this directory:

```powershell
npm install
npm test
npm start
```

The service listens on `PORT` (default `10000`), serves `/health`, and accepts WebSocket connections at `/ws`.

## Host separately from GitHub Pages

Create a Node.js Web Service with this directory as its root, `npm install` as the build command, and `npm start` as the start command. Set:

```text
ALLOWED_ORIGINS=https://develop4534-pixel.github.io
```

After deployment, set `window.DD_CONFIG.serverUrl` in `config.js` to `wss://<your-service-host>/ws`, or enter the URL in the game's Settings. GitHub Pages does not run this service.
