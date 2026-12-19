# RUNE DUEL — Architecture Contract (v1, authoritative)

Every module author MUST follow this document exactly. If you need something another module does not
provide, do NOT edit their files: implement a local fallback inside your module and note it in your report.

## 0. The 10-line contract
1. Client = `index.html` + native ES modules under `js/` and `shared/`; Three.js r170 is vendored at `vendor/three.module.js` and imported as `'three'` via an importmap (`"three/addons/": "./vendor/addons/"`). No build step, no other runtime dependencies.
2. `shared/` is pure JS (no DOM, no three) and runs in browser and Node: constants, math, arena layout, spell table, simulation, bot AI.
3. Coordinates: Y up, meters, arena centred at origin, floor at y=0, yaw 0 looks down -Z, forward=(-sin yaw,0,-cos yaw), right=(cos yaw,0,-sin yaw), pitch>0 looks up, camera `rotation.order='YXZ'`.
4. One `World` (shared/sim.js) owns all gameplay state; offline modes step it locally, multiplayer mirrors the server's authoritative World.
5. Every gameplay happening is a plain-object **sim event**; the session emits each one on the bus as `bus.emit('sim', ev)` and VFX/Audio/UI/modes react.
6. Spells are DATA in `shared/spells.js` (`SPELLS`), linked to runes by `spell.rune`; adding a spell = add a row + a rune template + a VFX recipe.
7. Rendering: one `Gfx` owns renderer/scene/camera/lights/post; models come from factories in `js/models/`, materials ONLY from `gfx.mats` (toon ramp + rim + emissive), magic is HDR (>1) so threshold bloom makes it glow.
8. Fixed `POINT_LIGHTS` pooled point lights (never add/remove lights at runtime), pooled particles, shared geometries, merged statics — zero per-frame allocations in hot loops.
9. Event bus names, InputFrame, PlayerState, sim events and service APIs below are frozen interfaces.
10. Performance budget: ≤220 draw calls, ≤600k tris, ≤6000 particles, 60 FPS mid phone / 120 desktop; adaptive quality (resolution → bloom → shadows) with hysteresis.

## 1. File ownership
| Path | Owner |
|---|---|
| `shared/constants.js`, `shared/math.js`, `shared/arena-layout.js`, `js/core/bus.js`, `js/core/storage.js`, `js/core/device.js`, `tools/*` | ARCHITECT (read-only for others) |
| `js/gfx/renderer.js`, `js/gfx/materials.js`, `js/gfx/post.js`, `js/gfx/sky.js`, `js/gfx/quality.js`, `js/gfx/textures.js` | GFX+PERF |
| `js/models/geo.js`, `js/models/fp-rig.js`, `js/models/wizard.js`, `js/models/dummy.js`, `js/models/arena.js`, `js/models/guide-orb.js` | MODEL |
| `js/vfx/*.js` | VFX |
| `js/gesture/recognizer.js`, `js/gesture/templates.js`, `js/gesture/overlay.js`, `tools/test-recognizer.mjs` | GESTURE |
| `shared/spells.js`, `shared/sim.js`, `tools/test-sim.mjs` | SPELL/SIM |
| `shared/bot.js`, `tools/test-bots.mjs` | AI |
| `server.js`, `js/net/client.js`, `tools/test-net.mjs` | NET |
| `index.html`, `js/ui/*.js` (ui, hud, menus, grimoire, settings, input, touch, fullscreen) | UI |
| `js/audio/audio.js` | AUDIO |
| `js/modes/tutorial.js`, `js/modes/training.js` | TUTORIAL |
| `js/main.js`, `js/game/*.js`, `js/modes/botmatch.js`, `js/modes/multiplayer.js` | ENGINE (integrator) |
| `README.md`, `package.json` | ARCHITECT |

Sandbox/test pages for your module go in `tools/sandbox/<yourmodule>*.html` (import map paths `../../vendor/...`).
Verify visuals headlessly: `node tools/shot.mjs /tools/sandbox/x.html --wait 3000 --out x` then Read `tools/shots/x.png`.
Do not run `git commit`. Do not modify files you do not own.

## 2. Shared foundations (already written, import them)
- `shared/constants.js`: `TICK, PLAYER, DUMMY, MATCH, DRAW, TEAM_COLORS, WIZARD_COLORS, PALETTE, QUALITY, POINT_LIGHTS, BUDGET, NET, STORAGE_KEY, VERSION`
- `shared/math.js`: `clamp, lerp, smoothstep, damp, wrapAngle, len2, len3, makeRng(seed), dirFromYawPitch(yaw,pitch,out), yawPitchFromDir(x,y,z,out)`
- `shared/arena-layout.js`: `ARENA, PROPS, COLLIDERS, SPAWNS, spawnOrder(n), TRAINING, DECOR_SEED`
  - collider `{type:'cyl', x,z,r,h}` or `{type:'box', x,z,hw,hd,rot,h}` (local X axis = (cos rot,0,-sin rot), local Z = (sin rot,0,cos rot)); both span y∈[0,h].
  - prop kinds: `runeCircle, pillar, brokenPillar, arch (span, legR), coverWall (hw,hd), brazier, statue, lanternPost, crystal (pink), stairs`. `rot` for ring props is the polar angle (the prop's local +Z points away from the centre).
- `js/core/bus.js`: `EventBus {on(name,fn)→unsub, once, off, emit(name,payload), listenerCount}`, `Disposer {add(fn), listen(target,type,fn,opts), dispose()}`
- `js/core/storage.js`: `Profile {load(), save(), settings, setSetting(k,v), isDiscovered(id), discover(id)→bool new, tutorialDone, setTutorialDone(v), addStats(delta), resetProgress(), persistent}`, `DEFAULT_SETTINGS`
- `js/core/device.js`: `DEVICE {isMobile,isTouch,isIOS,hasPointerLock,hasFullscreen,hasVibrate,cores,memory}`, `haptic(pattern)`

Settings keys: `sensitivity (0.2..3), fov (60..100), masterVolume, musicVolume, sfxVolume (0..1), muted, quality ('auto'|'low'|'med'|'high'), showFps, leftHanded, invertY, haptics, playerName`.

## 3. Bus events (name → payload)
| name | payload | emitted by |
|---|---|---|
| `sim` | a sim event (§5) | ENGINE session (offline) / NET client (multiplayer) |
| `spell:recognized` | `{rune, spellId, score, top:[{rune,score}]}` | ENGINE after a successful recognition |
| `spell:fizzle` | `{reason:'unknown'|'mana'|'cooldown'|'locked', top}` | ENGINE |
| `spell:discovered` | `{spellId}` | ENGINE (first cast of a hidden spell) |
| `spell:hint` | `{text}` | ENGINE (after 5 fails in a row) |
| `draw:begin` / `draw:end` | `{}` | ENGINE |
| `ui:action` | `{action, ...params}` (§8) | UI |
| `ui:click` / `ui:hover` | `{}` | UI (audio listens) |
| `settings:changed` | `{key, value, settings}` | UI |
| `quality:changed` | `{tier, setting}` | GFX |
| `input:castStart` `input:castMove` | `{x,y}` CSS px | UI Input |
| `input:strokeEnd` `input:castEnd` `input:castCancel` | `{}` | UI Input |
| `input:grimoire` `input:pause` `input:fps` `input:fullscreen` | `{}` | UI Input |
| `input:hotbar` | `{index}` | UI Input |
| `game:start` | `{mode}` | ENGINE |
| `game:end` | `{mode, victory, stats}` | ENGINE |
| `game:exit` | `{}` | ENGINE |
| `net:status` | `{state:'connecting'|'connected'|'disconnected'|'error', message}` | NET |
| `net:room` | `{room}` (§7) | NET |
| `net:matchStart` | `{localId, rules, seed, players:[{id,name,team,isBot,colorIndex}]}` | NET |
| `net:matchEnd` | `{winner, standings}` | NET |
| `net:error` | `{message}` | NET |
| `tutorial:step` | `{index, id}` | TUTORIAL |

## 4. Spells (SPELL/SIM) — `shared/spells.js`
```js
export const SPELLS = [ /* in Grimoire order */ {
  id: 'fireball', name: 'Fireball', rune: 'circle',
  color: 0xff7a2a, color2: 0xffd36b,            // primary + accent, used for VFX/UI colour language
  starter: true,                                // starters are discovered from the start
  kind: 'projectile',                           // 'projectile'|'self'|'shield'|'wall'|'hitscan'|'blink'|'targetAoe'|'beam'|'nova'|'cone'|'reflect'
  manaCost: 14, cooldown: 1.1,
  damage: 20, speed: 34, radius: 0.35, range: 60, lifetime: 2.2,
  dot: { dps: 4, duration: 3, type: 'burn' },    // optional
  heal: null, absorb: 0, duration: 0, knockback: 0, delay: 0, aoeRadius: 0, slow: null,
  camera: { shake: 0.15, kick: 2.5 },           // local-caster camera juice
  desc: 'A roaring ball of flame that sets foes alight.',
  hint: 'Close the loop and the flame is born.',  // cryptic hint text
} ]
export const SPELL_BY_ID, SPELL_BY_RUNE, SPELL_ORDER (ids), RUNE_IDS
```
Spell ids & runes (fixed): `fireball/circle, heal/plus, shield/line` (starters) and hidden `icewall/zigzag, lightning/lightning, blink/arrow, meteor/triangle, lifedrain/spiral, poisonnova/star, windpush/swirl, mirror/v`.
Colour language (fixed): fireball orange `0xff7a2a`, heal leaf-green `0x6dff9a`, shield sky-cyan `0x5ad8ff`, icewall pale ice `0xaef4ff`, lightning electric yellow `0xffe75a`, blink violet `0xc77dff`, meteor deep red `0xff3b1f`, lifedrain crimson `0xff2d6a`, poisonnova toxic purple `0xa64dff` (accent lime `0xb6ff3a`), windpush white-teal `0xd8fff4`, mirror silver-gold `0xfff2b0`.
Required behaviours: Fireball 20 dmg + burn; Heal 30 HP over 1.5 s; Shield absorbs 40 for 3 s; Ice Wall blocks movement and projectiles; Lightning hitscan + slow; Blink teleport ~9 m along aim (clamped by colliders/arena); Meteor delayed AoE at aim point with warning circle; Life Drain channelled beam that heals caster; Poison Nova radial burst + poison DoT; Wind Push cone knockback that also deflects projectiles; Mirror Reflect sends projectiles back to their owner.

## 5. Simulation (SPELL/SIM) — `shared/sim.js`
```js
export function createInputFrame() // { seq:0, moveX:0, moveZ:0, yaw:0, pitch:0, jump:false, cast:null, fizzle:false }
// moveX: strafe (-1 left .. 1 right), moveZ: forward (-1 back .. 1 forward). cast: { spellId, ax, ay, az } (aim point, world),
// optional cast.rewind (seconds, server only, lag compensation). jump/cast/fizzle are one-shot: consumed on the next step.
export function stepPlayerMovement(player, input, dt, world) // shared movement/collision used by sim AND client prediction
export class World {
  constructor({ seed = 1, rules = {} })
  rules   // { respawn:false, rounds:false, roundsToWin:2, teams:false, friendlyFire:false, infiniteMana:false,
          //   noCooldowns:false, countdown:3, keepHistory:false, timeScale:1 }
  time; tick
  players: Map<id, PlayerState>; projectiles: Projectile[]; walls: Wall[]; zones: Zone[]; beams: Beam[]
  match   // { state:'idle'|'countdown'|'fight'|'roundEnd'|'matchEnd', round, t, wins:{[key]:n}, winner }
  addPlayer({ id, name, team = -1, kind = 'wizard', isBot = false, colorIndex = 0, spawn /* {x,z,yaw} optional */,
              dummy /* { behavior:'static'|'moving'|'shielding'|'attacker', damageScale=0.5, fireInterval=2.5, targetId=null, maxHp } */ }) → PlayerState
  removePlayer(id); hasPlayer(id)
  setInput(id, frame)       // keeps latest move/look; one-shot fields queued
  step(dt)                  // any dt; internal substeps ≤ 1/60; obeys rules.timeScale
  drainEvents() → Event[]
  canCast(id, spellId) → { ok, reason: null|'mana'|'cooldown'|'gcd'|'dead'|'state'|'unknown' }
  raycast(ox,oy,oz, dx,dy,dz, maxDist, ignoreId, out) → out { hit, dist, x,y,z, playerId, kind:'player'|'collider'|'wall'|'floor'|'none' }
  staffOrigin(player, out) → out {x,y,z}   // projectile origin from eye + PLAYER.STAFF_OFFSET rotated by yaw/pitch
  eyePos(player, out)
  startMatch()              // rules.rounds: reset all wizards to spawns, round 1 countdown
  resetPlayers()            // full hp/mana, spawns, clear statuses/projectiles/walls/zones/beams
  getState() → JSON-safe object;  setState(state)   // full state for networking/mirroring
}
```
**PlayerState** (flat, JSON-safe): `id, name, team, kind ('wizard'|'dummy'), isBot, colorIndex, x,y,z (feet), vx,vy,vz, yaw, pitch, onGround, hp, maxHp, mana, maxMana, alive, respawnT, cooldowns {spellId:sec}, gcd, shield (absorb left), shieldT, reflectT, burnT, burnDps, poisonT, poisonDps, regenT, regenHps, slowT, slowFactor, channel (null | {spellId,targetId,t}), lastInputSeq, lastDamagedBy, stats {casts, hits, damage, kills, deaths, healing}, dummy (null | {...})`.
**Projectile**: `id, spellId, ownerId, team, x,y,z, vx,vy,vz, r, t, life, reflected`.
**Wall**: `id, ownerId, x, z, rot, hw, hd, h, hp, t, life`. **Zone**: `id, kind:'meteor'|'poison', ownerId, x, z, r, t, delay, life`. **Beam**: `id, spellId, ownerId, targetId, t, life`.

**Sim events** (exact `type` strings and fields):
```
cast        {pid, spellId, x,y,z, ax,ay,az}            origin + aim point
castFail    {pid, spellId, reason}
fizzle      {pid, x,y,z}
proj        {id, spellId, ownerId, x,y,z, vx,vy,vz}
projEnd     {id, spellId, ownerId, x,y,z, reason:'hit'|'collider'|'wall'|'floor'|'expire'|'shield'|'deflect'|'reflect', targetId}
explode     {spellId, ownerId, x,y,z, r}
damage      {targetId, sourceId, spellId, amount, absorbed, hp, x,y,z, dot}
heal        {targetId, sourceId, spellId, amount, hp, hot}
shieldUp    {pid, absorb, duration}      shieldHit {pid, amount, x,y,z}      shieldDown {pid, broken}
reflectUp   {pid, duration}              reflect {pid, projId, spellId, x,y,z}  reflectDown {pid}
status      {pid, status:'burn'|'poison'|'slow'|'regen', on}
blink       {pid, fx,fy,fz, tx,ty,tz}
wallUp      {id, ownerId, x,z,rot,hw,hd,h,life}     wallHit {id, x,y,z, amount}     wallDown {id, broken}
meteorWarn  {id, ownerId, x,z,r, delay}             meteorImpact {id, ownerId, x,z,r}
lightning   {pid, targetId, x,y,z, tx,ty,tz}
beamStart   {id, pid, targetId, spellId}            beamEnd {id}
nova        {pid, spellId, x,y,z, r}
gust        {pid, x,y,z, dx,dz, range, angle}
knockback   {pid, sourceId, vx,vy,vz}
death       {pid, killerId, spellId}
respawn     {pid, x,y,z}
round       {state, round, t, winner, wins}
```
Dummies (kind 'dummy') are driven inside the sim by `dummy.behavior`; `attacker` dummies cast practice fireballs (scaled by `damageScale`) at `targetId` (or the nearest wizard) every `fireInterval` s; `shielding` dummies raise Shield whenever a projectile approaches; `moving` dummies strafe. Dummies never count for round victory.

## 6. Bots (AI) — `shared/bot.js`
```js
export const DIFFICULTY = { tutorial, easy, medium, hard }   // parameter objects
export class BotBrain {
  constructor(world, playerId, difficulty /* 'tutorial'|'easy'|'medium'|'hard' */, seed)
  update(dt) → InputFrame     // read-only access to world + world.canCast/raycast; caller does world.setInput(id, frame)
  reset()
}
```
Bots obey exactly the same mana, cooldown and spell rules (they only produce InputFrames). Hard: dodge, cover, shield incoming projectiles, lead shots, heal when low, hidden spells.

## 7. Networking (NET) — `server.js`, `js/net/client.js`
Server: Node + Socket.IO 4.8, serves the static client from the repo root, runs one authoritative `World` per room at 30 Hz with `BotBrain`s for bot fill, validates everything, rate-limits, lag-compensates hitscan via `cast.rewind`.
```js
export class NetClient {
  constructor(bus, profile)
  async connect(url = location.origin) // loads `${url}/socket.io/socket.io.js`; rejects with Error(friendly message) after 5 s
  connected; id; room; ping
  quickMatch(); createRoom({ teamMode:'ffa'|'teams', botFill:true, maxPlayers:10 }); joinRoom(code); setReady(bool); setTeam(t)
  startMatch(); leaveRoom(); disconnect()
  sendInput(frame)                 // client throttles to TICK.INPUT_HZ, casts sent immediately
  update(dt, world, localId)       // interpolates remote players into the mirror world (INTERP_DELAY), predicts+reconciles the local player
                                   // with stepPlayerMovement, emits received sim events on the bus as 'sim'
  dispose()
}
```
Room: `{ code, hostId, state:'lobby'|'playing', teamMode, botFill, maxPlayers, players:[{id,name,ready,team,isBot,connected,colorIndex}] }`.

## 8. UI (UI) — `index.html`, `js/ui/*.js`
`index.html` contains: importmap (`three` → `./vendor/three.module.js`, `three/addons/` → `./vendor/addons/`), `<canvas id="game-canvas">`, `<canvas id="gesture-canvas">`, `<div id="ui-root">`, all CSS, an instant inline boot splash, a boot-error fallback, and `<script type="module" src="./js/main.js">`.
```js
// js/ui/ui.js
export class UI {
  constructor(root, bus, profile, { isMobile })
  showScreen(name, data)  // 'loading'|'menu'|'play'|'lobby'|'settings'|'grimoire'|'pause'|'results'|'none'
  screen                  // current screen name
  setLoading(p01, text)
  hud    // HUD: show(bool), update(player, world, spellIds /* hotbar */) (per frame, internally diffed/throttled),
         //   killFeed(killerName, victimName, spellId), hitMarker(isKill), damageNumber(x, y, amount, colorHex, kind:'dmg'|'heal'|'block'),
         //   damageDirection(angleRad /* 0 = in front, +clockwise */), countdown(textOrNull), banner(title, sub, ms),
         //   setRound({round, wins, names}), setFps(fps|null), setModeLabel(text), flashSpell(spellId)
  guide  // { say(text, { button, onButton, mood }), hide() }   tutorial speech bubble near the guide orb
  training // { show(bool), setGuesses(top3 [{rune, spellId, name, score}]), setToggles({infiniteMana, noCooldowns, revealAll}) }
  grimoire // { open(), close(), toggle(), isOpen, refresh() }  reads Profile + SPELLS; revealAll via grimoire.setRevealAll(bool)
  lobby    // { setRoom(room, localId), setStatus(text) }
  toast(text, ms); results({ victory, title, stats:{spellsCast, accuracy, damage, kills, deaths, discovered, rounds} })
  dispose()
}
// js/ui/input.js
export class Input {
  constructor(canvas, root, bus, profile, { isMobile })
  enabled; setEnabled(bool)        // gameplay input on/off (menus off)
  move { x, y }                    // x strafe right +, y forward +  (WASD / arrows / joystick)
  consumeLook() → { dx, dy }       // radians to add to yaw/pitch (sensitivity + invertY applied; touch look included)
  consumeJump() → bool
  castHeld; pointerLocked
  requestPointerLock(); exitPointerLock()
  showTouchControls(bool); dispose()
}
// js/ui/fullscreen.js
export function requestFullscreen(); export function exitFullscreen(); export function toggleFullscreen(); export function isFullscreen()  // + landscape lock attempt on mobile
```
Cast controls: hold RMB or Q (PC) / hold the Cast button (touch) → `input:castStart {x,y}`; brush moves → `input:castMove`; release → `input:castEnd`. With pointer lock the brush starts at screen centre and is moved by mouse deltas (camera look is NOT applied while drawing). On touch, while Cast is held, any other finger draws; lifting it emits `input:strokeEnd` (multi-stroke). Esc / pause button → `input:pause`. B → `input:grimoire`. 1–9 → `input:hotbar`. F → `input:fullscreen`. F3 → `input:fps`. LMB while not drawing does nothing (casting is rune-only).
`ui:action` actions: `startTutorial, startTraining, startBots {bots:1..4, difficulty, teams:false}, mpQuick, mpCreate {teamMode, botFill}, mpJoin {code}, mpReady {ready}, mpTeam {team}, mpStart, mpLeave, resume, exitToMenu, rematch, skipTutorial, resetTraining, trainingToggle {key:'infiniteMana'|'noCooldowns'|'revealAll', value}, spawnDummy {behavior}, fullscreen, replayTutorial, resetProgress`.

## 9. GFX — `js/gfx/*`
```js
export class Gfx {
  constructor(canvas, bus, profile)
  renderer; scene; camera /* PerspectiveCamera, rotation.order 'YXZ', added to scene */; mats /* Materials */
  tier /* 'low'|'med'|'high' */; setting
  fx: { shake(amount01, duration), kick(fovDeg), chroma(amount01), flash(colorHex, strength01), lowHp(level01), drawMode(bool) }
      // applied additively to the camera inside render() and removed afterwards; decays automatically
  lights: { acquire(colorHex, intensity, distance) → handle|null }   // handle: { light, setPosition(x,y,z), setColor(hex), setIntensity(v), release() }
  async init(onProgress)   // sky, post pipeline, lights
  setQuality(setting)      // 'auto' enables adaptive quality
  update(dt)               // advances mats.uniforms.uTime, adaptive quality, fx decay
  render(dt)
  async warmup(objects)    // compiles every material/shader with lights active; renders offscreen once
  resize()
  stats { fps, frameMs, drawCalls, triangles }
  dispose()
}
// js/gfx/materials.js
export class Materials {
  uniforms { uTime:{value}, uWind:{value} }
  toon({ color, vertexColors=false, emissive=0, emissiveIntensity=1, rim=0.35, rimColor=0xbcd0ff, sway=0, swayHeight=2,
         transparent=false, opacity=1, side, flat=false, map=null }) → Material   // cached by options
  glow({ color, intensity=2, opacity=1, additive=true, map=null, side }) → Material   // HDR unlit magic (blooms)
  crystal({ color, intensity=1.5 }) → Material
  rune({ color, intensity=2 }) → Material      // animated rune circle (uv-based, transparent, additive)
  water({ color }) ; lava({ color })
  textures { soft, spark, smoke, ring, hex, rune }   // canvas-generated, cached
}
```

## 10. MODELS — `js/models/*` (all return objects whose `.object` is a `THREE.Object3D`; geometry shared/cached between instances)
```js
// fp-rig.js
export class FirstPersonRig { constructor(mats); object /* add to camera */; update(dt, { move01, drawing, drawX, drawY /* NDC -1..1 */, time });
  castRecoil(strength01, colorHex); hit(); setCrystalColor(hex); getCrystalWorldPosition(outV3); setVisible(bool); dispose() }
// wizard.js
export function createWizard(mats, { robe, trim, hat }) → { object /* feet at origin, faces -Z */,
  update(dt, { speed, casting, alive, hp01 }), playCast(colorHex), playHit(), playDeath(), playRespawn(), getStaffTip(outV3), setTeamColor(hexOrNull), dispose() }
// dummy.js
export function createDummy(mats, { behavior }) → { object, update(dt, { alive, hp01 }), playHit(dx, dz), playDeath(), playRespawn(), getStaffTip(outV3), dispose() }
// arena.js
export function buildArena(mats, tier /* QUALITY entry */) → { object, update(dt, time), lights: [{x,y,z,color,intensity,distance}] /* up to 2 static warm lights */,
  brazierTops: [{x,y,z}], lanternPositions: [{x,y,z}], crystalPositions: [{x,y,z,color}], setQuality(tier), dispose() }
// guide-orb.js
export function createGuideOrb(mats) → { object, update(dt, time), pulse(), setTarget(x,y,z), dispose() }
```

## 11. VFX — `js/vfx/*`
```js
export class Vfx {
  constructor(gfx, bus)          // uses gfx.scene, gfx.mats, gfx.lights; subscribes to bus 'sim' itself
  async init()                   // allocate pools
  setArena({ brazierTops, lanternPositions, crystalPositions })   // ambient emitters: embers, fireflies, pollen, rune glow
  setContext({ localId, getStaffTip(pid, outV3) → bool, getEyePos(pid, outV3) → bool })
  sync(world)                    // per frame: projectile visuals keyed by id, shield/reflect bubbles, ice walls, meteor warnings, beams, status auras
  update(dt, time)
  fizzle(x,y,z); discoverBurst(colorHex); castFlash(pid, spellId)
  clear()                        // remove all transient effects
  getWarmupObjects() → Object3D[]
  setQuality(tier)
  dispose()
}
```

## 12. GESTURE — `js/gesture/*`
```js
// recognizer.js (pure; works in Node)
export class Recognizer { constructor(templates = RUNE_TEMPLATES);
  recognize(strokes /* Array<Array<{x,y}>> CSS px */) → { rune|null, score 0..1, top:[{rune,score}] /*3*/, length, tooShort } }
// templates.js
export const RUNE_IDS; export const RUNE_TEMPLATES /* [{rune, strokes}] several variants per rune */;
export function runeGuidePath(rune) → Array<Array<{x,y}>>  // normalised 0..1, drawing order (ghost trails, diagrams)
export function drawRuneDiagram(ctx2d, rune, x, y, size, { color='#fff', lineWidth=4, progress=1, glow=true })
// overlay.js
export class GestureOverlay { constructor(canvas, bus); active; begin(x,y); addPoint(x,y); endStroke(); finish() → strokes; cancel();
  showResult({ rune, name, colorHex, ok }); playGhost(rune, colorHex, { loop=true, x, y, size }); stopGhost(); update(dt); resize(); dispose() }
```

## 13. AUDIO — `js/audio/audio.js`
```js
export class AudioEngine { constructor(bus, profile); unlock(); applySettings(settings);
  setListener(x,y,z,yaw); setIntensity(0..1); music('menu'|'battle'|'tutorial'|'victory'|'defeat'|'off');
  play(name, { x,y,z, volume=1, rate=1 }); heartbeat(level01); dispose() }
```
Self-subscribes to `sim`, `spell:*`, `draw:*`, `ui:click`, `ui:hover`, `game:*`, `settings:changed`.
One-shot names: `click, hover, open, close, countdown, fight, victory, defeat, discover, fizzle, hit, hitmarker, kill, death, step, jump, land, drawStart, drawEnd`, plus per-spell `cast:<spellId>`, `impact:<spellId>`.

## 14. ENGINE — `js/main.js`, `js/game/*`
`main.js` boots: Profile.load → Gfx → Materials → arena/models → Vfx → Audio → UI → Input → GestureOverlay → Recognizer → NetClient → warmup → menu (animated arena backdrop with orbiting camera). First tap/click: `audio.unlock()` + fullscreen request (mobile) / pointer lock (PC when in game). Query param `?autostart=tutorial|training|bots` (for tests) skips the menu.
```js
// js/game/session.js
export class GameSession {
  constructor(app, { mode: 'tutorial'|'training'|'bots'|'multiplayer', options })
  app; bus; world; localId; timeScale /* extra time scale modes may set */; allowedSpells /* Set|null */; revealAll
  start(); update(realDt); dispose()
  spawnDummy({ x, z, yaw, behavior, name, damageScale, fireInterval, maxHp }) → id
  spawnBot({ difficulty, name, team, spawn }) → id
  removeEntity(id); setLocalSpawn(x, z, yaw); respawnLocal(); setRules(partial); resetArena()
  createGuideOrb() → guide orb model (added to scene, disposed with session)
  lookAt(x, y, z)                // turn the local camera
  end({ victory, title, stats }) // results screen
  exitToMenu()
}
// Mode controllers (TUTORIAL owns tutorial.js & training.js; ENGINE owns botmatch.js & multiplayer.js):
export class XxxMode { constructor(session); start(); update(dt); onSimEvent(ev); onCastResult(res /* {ok, rune, spellId, score, top, reason} */); dispose() }
```
Session casting flow: `input:castEnd` → `overlay.finish()` → `recognizer.recognize()` → tooShort: silently cancel; rune null or score < 0.75: fizzle (InputFrame.fizzle, smoke, `spell:fizzle`, fail streak → hint after 5); spell not allowed by mode: kind toast; `canCast` fails: toast + `spell:fizzle {reason}`; else InputFrame.cast with aim = camera-centre raycast (`world.raycast`, fallback 60 m), discovery via `Profile.discover` → `spell:discovered`, `spell:recognized`, overlay result, FP rig recoil, camera juice from `spell.camera`.
