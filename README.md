# Aetherfall — Spellbound Arena

A stylized Three.js spellcasting arena with screen-drawn runes, spell discovery, a reactive PvE rival, training mode, and an optional WebSocket matchmaking relay.

## Run locally

Requires Node.js 18 or newer.

```sh
npm install
npm run dev
```

Open the local Vite URL (normally `http://localhost:5173`). On the first visit, press **Enter the Sanctum** and follow the three rune lessons. Hold the **right mouse button** while tracing a rune, then release to cast. WASD or arrow keys move; **G** opens the grimoire. On touch devices, hold **Draw** and trace with a finger. Training includes an infinite-mana switch and a resettable echo; Bot duel adds selectable rival intelligence.

Starter runes: circle (Fireball), rising line or cross (Mending Light), and an arc (Aegis). New shapes reveal Frostbound (triangle), Stormcall (zigzag), Veilstep (spiral), Starfall (square), Sanguine Thread (V), and Astral Thread (wave). The grimoire records every discovery.

## Optional multiplayer relay

In another terminal, start the included WebSocket relay:

```sh
npm run server
```

Set `VITE_ARENA_WS=ws://localhost:4174` in a `.env` file before starting Vite. Choose **PvP → Quick Match** to queue with another connected browser. Use **Join / Create** with an empty code to create a private room; share the displayed code, then enter it from another browser. The relay keeps room state, validates spell mana, cooldown, range, movement bounds, shields and HP, and sends snapshots for client interpolation. Without the relay the PvP panel offers the local bot fallback.

## Built-in rendering

Three.js renders a procedural twilight sanctum, rune floor, carved stone and metallic accents, animated procedural mages, brazier lights, floating embers, shader-built sky, layered spell effects, and a restrained bloom pass. No downloaded model or texture assets are required.
