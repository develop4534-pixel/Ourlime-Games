# GLITCH GARDEN

A 2D platform adventure (HTML5 Canvas + vanilla JavaScript, no dependencies, no build step).

## Run it
- Double-click `index.html`, or
- `python3 -m http.server` in this folder and open http://localhost:8000, or
- Open `glitch-garden-standalone.html` (everything bundled into one file; rebuild with `python3 tools/build_standalone.py`).
- Run the focused game-rule tests with `node tests/game.test.js`.

## Controls
| Action | Keyboard | Touch |
|---|---|---|
| Move | Arrow keys / A, D | on-screen arrows |
| Jump (hold = higher) | Space / W / Up | orange button |
| Pause | Esc / P | pause button (top right) |
| Menus | Mouse, Tab, Arrow keys, Enter | tap |

## Screens
Welcome, Main Menu (Play, Levels, Characters, How to Play, Settings, Credits), Level Select with locks, Gameplay + HUD, Pause, Victory, Game Over.
Play as Limey, the white-and-blue garden robot, and unlock two free robot styles by completing Sunny Garden and Floating Islands. Stomp Glitch Mites from above to defeat them and earn points; side contact still hurts.
Levels: Sunny Garden, Floating Islands, Glitch Wilderness (unlocked in order; progress and character choice are saved in localStorage). The Ourlime-hosted version also supports private online score rooms: each player runs the same level and compares scores; gameplay is not synchronized live. A deployed WebSocket room server is required.

## Files
- `index.html`, `css/style.css` – screens and the wood-and-vine UI kit
- `js/util.js` – save data (validated), input, helpers
- `js/audio.js` – procedural music and sound effects (Web Audio)
- `js/levels.js` – level data
- `js/game.js` – physics, collisions, items, hazards, camera
- `js/render.js` – responsive canvas rendering, parallax, Limey and enemy animation/effects
- `js/ui.js`, `js/main.js` – screen manager, HUD, state machine, game loop
- `assets/` – Limey illustration, logo and legacy artwork
