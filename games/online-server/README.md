# Ourlime online rooms

This WebSocket service provides private, game-specific rooms for up to four players (two in Lime Link co-op). It relays room presence, chat, game events, scores, and per-player match completion. Room state is in memory, so rooms end when the service restarts.

## Run locally

From this directory:

```powershell
npm install
npm test
npm start
```

The service listens on `PORT` (default `10000`), serves a health check at `/health`, and accepts WebSocket connections at `/ws`.

## Host separately from GitHub Pages

GitHub Pages serves the games but does not run WebSocket servers. To enable online rooms, create a Node.js Web Service with this directory as its root, `npm install` as the build command, and `npm start` as the start command. Set:

```text
ALLOWED_ORIGINS=https://develop4534-pixel.github.io
```

The public connection URL will be `wss://<your-service-host>/ws`. Do not put credentials in the static site. Configure this URL in the browser client when it is integrated into the games.

## Client integration status

The shared room panel and friend invites are connected to Lime Link, Bounce Buddie, Beat Bridge, Tiny Planet Rescue, Glitch Garden, Switch Sprint, and Challenge Caravan. Lime Link synchronizes co-op turns; the other connected games launch the same challenge for each player and compare submitted scores.

Colour Clash Run, Rift Flip, and Doodle Duel still use separate game-specific online flows. This shared service does not replace or configure those backends:

- Colour Clash Run uses its own existing backend.
- Rift Flip's dedicated server source and hosting instructions are in `games/4-rift-flip/server`; the room screen accepts its deployed URL.
- Doodle Duel's dedicated server source is in `games/6-doodle-duel/server`; its `DD_CONFIG.serverUrl` is empty until a server is deployed, or players can enter a URL in Settings / use an invite URL.

Until these services are deployed, players cannot use the new shared rooms from the public site. After deployment, enter the common service's `wss://<your-service-host>/ws` address in the Room server field; copied invite links carry that address to friends. No service has been deployed here.
