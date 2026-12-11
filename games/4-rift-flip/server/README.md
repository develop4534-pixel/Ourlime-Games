# Rift Flip room server

This WebSocket server supports Rift Flip private rooms, turn relay, room chat, and voice signaling.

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

Enter the deployed `wss://<your-service-host>/ws` address in Rift Flip's Public WebSocket server field. The invite link includes the address for the other player. GitHub Pages does not run this service.
