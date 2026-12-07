const tg = window.Telegram?.WebApp;

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d', { alpha: false });
const overlay = document.getElementById('rotate-overlay');
let W, H, DPR;

function checkOrientation() {
  if (window.innerHeight > window.innerWidth) overlay.style.display = 'flex';
  else overlay.style.display = 'none';
}

function resize() {
  DPR = window.devicePixelRatio || 1;
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = W * DPR;
  canvas.height = H * DPR;
  canvas.style.width = W + "px";
  canvas.style.height = H + "px";
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  checkOrientation();
}
function forceResize() {
  setTimeout(resize, 100);
}
window.addEventListener("resize", forceResize);
window.addEventListener("orientationchange", forceResize);
if (window.visualViewport) window.visualViewport.addEventListener("resize", forceResize);
resize();

const state = {
  player: { 
    x: 0, y: 0, z: 64, 
    vz: 0,
    yaw: 0, pitch: 0, 
    speed: 250, crouched: false, hp: 100, ammo: 30, reserve: 90, money: 800,
    onGround: false
  },
  input: { forward: 0, strafe: 0, fire: false, duck: false, walk: false, jump: false },
  look: { dx: 0, dy: 0 },
  scene: null, 
  faces: [], 
  mapBounds: null,
  clipnodes: null, planes: null, nodes: null, leaves: null, leafFaces: null, visibility: null,
  playerClipRoots: [], duckClipRoots: [],
  faceCapacity: 0, root: 0,
  spawnPos: { x: 0, y: 0, z: 0 },
  fps: 0, _lastFps: performance.now(), _frames: 0,
  drawDistance: 8000
};

async function loadScene() {
  const res = await fetch('scene.json?v=17');
  const s = await res.json();
  state.scene = s;

  state.faces = s.faces.map(f => {
    const pts = f.points;
    let cx = 0, cy = 0, cz = 0;
    for (const p of pts) { cx += p[0]; cy += p[1]; cz += p[2]; }
    const n = pts.length;
    cx /= n; cy /= n; cz /= n;
    return { id: f.id, pts, nx: f.normal[0], ny: f.normal[1], nz: f.normal[2], cx, cy, cz };
  });

  state.clipnodes = s.clipnodes || [];
  state.planes = s.planes || [];
  state.nodes = s.nodes || [];
  state.leaves = s.leaves || [];
  state.leafFaces = s.leafFaces || [];
  state.visibility = (s.visibility || []).map(b64 => {
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  });
  state.playerClipRoots = s.playerClipRoots || [];
  state.duckClipRoots = s.duckClipRoots || [];
  state.mapBounds = s.bounds;
  state.root = s.root || 0;
  state.faceCapacity = s.faces.length;

  // Привязываем каждый полигон ко всем BSP-листьям вокруг его вершин и центра,
  // чтобы браш-энтити (ящики, краны) полностью входили в PVS своей комнаты
  const leafSets = state.leafFaces.map(arr => new Set(arr || []));
  const offsets = [
    {x:0,y:0,z:0},
    {x:8,y:0,z:0}, {x:-8,y:0,z:0},
    {x:0,y:8,z:0}, {x:0,y:-8,z:0},
    {x:0,y:0,z:8}, {x:0,y:0,z:-8}
  ];
  for (let i = 0; i < state.faces.length; i++) {
    const f = state.faces[i];
    const samplePts = [[f.cx, f.cy, f.cz], ...f.pts];
    for (let p = 0; p < samplePts.length; p++) {
      const sp = samplePts[p];
      for (let o = 0; o < offsets.length; o++) {
        const off = offsets[o];
        const l = getLeaf([
          sp.at(0) + f.nx * 8 + off.x,
          sp.at(1) + f.ny * 8 + off.y,
          sp.at(2) + f.nz * 8 + off.z
        ]);
        if (l > 0 && leafSets[l]) {
          leafSets[l].add(f.id);
        }
      }
    }
  }
  state.leafFaces = leafSets.map(set => Array.from(set));

  // Находим полигоны браш-энтити (коробки, краны), которых нет в leafFaces, и привязываем их к BSP-листьям
  const inWorld = new Set();
  for (const lf of state.leafFaces) {
    if (lf) for (const id of lf) inWorld.add(id);
  }
  state.entityFaces = [];
  for (const f of state.faces) {
    if (!inWorld.has(f.id)) {
      const leaf = getLeaf([f.cx, f.cy, f.cz]);
      if (leaf > 0) state.entityFaces.push({ face: f, leaf });
    }
  }

  let spawn = { x: 0, y: 0, z: 0 };
  if (s.entities) {
    const ent = s.entities.find(e => e.classname === 'info_player_start') || 
                s.entities.find(e => e.classname === 'info_player_deathmatch');
    if (ent && ent.origin) {
      const parts = ent.origin.trim().split(/\s+/).map(Number);
      if (parts.length >= 3) {
        spawn.x = parts[0]; spawn.y = parts[1]; spawn.z = parts[2];
      }
    }
  }
  
  state.spawnPos = spawn;
  state.player.x = spawn.x;
  state.player.y = spawn.y;
  state.player.z = spawn.z + 36; 
  state.player.yaw = Math.PI;
}
loadScene().catch(err => console.error(err));

// === BSP ФУНКЦИИ ===

function planeDistance(p, planeIdx) {
  const plane = state.planes[planeIdx];
  if (!plane) return 0;
  return p[0] * plane[0] + p[1] * plane[1] + p[2] * plane[2] - plane[3];
}

function getLeaf(p) {
  let num = state.root;
  let depth = 0;
  while (num >= 0 && depth < 1000) {
    const node = state.nodes[num];
    if (!node) break;
    num = node[planeDistance(p, node[0]) >= 0 ? 1 : 2];
    depth++;
  }
  return -num - 1;
}

let _cachedLeaf = -999;
let _cachedFaces = null;

function visibleFaces(eye) {
  const leafIdx = getLeaf(eye);
  if (leafIdx === _cachedLeaf && _cachedFaces) {
    return _cachedFaces;
  }

  const allowed = new Set();
  if (!state.leafFaces[leafIdx] || leafIdx === 0) {
    _cachedLeaf = leafIdx;
    _cachedFaces = state.faces;
    return state.faces;
  }

  const pvs = state.visibility[leafIdx];
  if (!pvs) {
    _cachedLeaf = leafIdx;
    _cachedFaces = state.faces;
    return state.faces;
  }

  const mark = (l) => {
    const ids = state.leafFaces[l];
    if (ids) for (let i = 0; i < ids.length; i++) allowed.add(ids[i]);
  };

  mark(leafIdx);
  for (let j = 1; j < state.leafFaces.length; j++) {
    if (j > pvs.length * 8) break;
    const byteIdx = (j - 1) >> 3;
    const bitIdx = (j - 1) & 7;
    if ((pvs[byteIdx] & (1 << bitIdx)) !== 0) {
      mark(j);
    }
  }

  const res = state.faces.filter(f => allowed.has(f.id));
  _cachedLeaf = leafIdx;
  _cachedFaces = res;
  return res;
}

// === ФИЗИКА ===
function getPointContents(x, y, z, headnode) {
  if (headnode < 0) return headnode; 
  const node = state.clipnodes[headnode];
  if (!node) return -1;
  const plane = state.planes[node[0]];
  if (!plane) return -1;
  const dist = x * plane[0] + y * plane[1] + z * plane[2] - plane[3];
  return getPointContents(x, y, z, dist >= 0 ? node[1] : node[2]);
}

function isSolid(x, y, z, isDuck) {
  const roots = isDuck ? state.duckClipRoots : state.playerClipRoots;
  if (!roots || roots.length === 0) return false;
  for (const root of roots) {
    if (getPointContents(x, y, z, root) === -2) return true;
  }
  return false;
}

function canStandAt(x, y, z, isDuck) {
  return !isSolid(x, y, z, isDuck);
}

function findFloor(x, y, startZ, isDuck) {
  let z = startZ;
  // Если чуть провалились в ступеньку/пол — сначала аккуратно выходим вверх (не выше 18 юнитов)
  let up = 0;
  while (isSolid(x, y, z, isDuck) && up < 20) {
    z += 2;
    up += 2;
  }
  // Ищем поверхность пола вниз до 2000 юнитов (чтобы при прыжке с высоты не подбрасывало вверх)
  for (let i = 0; i < 1000; i++) {
    if (isSolid(x, y, z - 2, isDuck)) return z;
    z -= 2;
    if (z < -2000) break;
  }
  return z;
}

// === УПРАВЛЕНИЕ ===
const joyEl = document.getElementById('joystick');
const stickEl = document.getElementById('stick');
let joyId = null, joyCenter = null;

joyEl.addEventListener('pointerdown', e => {
  joyId = e.pointerId;
  const r = joyEl.getBoundingClientRect();
  joyCenter = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  joyEl.setPointerCapture(e.pointerId);
  e.preventDefault();
}, { passive: false });

joyEl.addEventListener('pointermove', e => {
  if (e.pointerId !== joyId) return;
  let dx = e.clientX - joyCenter.x;
  let dy = e.clientY - joyCenter.y;
  const max = 40, len = Math.hypot(dx, dy);
  if (len > max) { dx = dx / len * max; dy = dy / len * max; }
  stickEl.style.transform = `translate(${dx}px, ${dy}px)`;
  state.input.strafe = dx / max;
  state.input.forward = -dy / max;
  e.preventDefault();
}, { passive: false });

function joyEnd(e) {
  if (e.pointerId !== joyId) return;
  joyId = null;
  stickEl.style.transform = '';
  state.input.forward = 0;
  state.input.strafe = 0;
}
joyEl.addEventListener('pointerup', joyEnd);
joyEl.addEventListener('pointercancel', joyEnd);

let lookId = null, lookLast = null;
canvas.addEventListener('pointerdown', e => {
  if (e.pointerId === joyId) return;
  lookId = e.pointerId;
  lookLast = { x: e.clientX, y: e.clientY };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', e => {
  if (e.pointerId !== lookId || !lookLast) return;
  const dx = e.clientX - lookLast.x;
  const dy = e.clientY - lookLast.y;
  lookLast = { x: e.clientX, y: e.clientY };
  state.look.dx -= dx * 0.0024; 
  state.look.dy += dy * 0.0024;
});
function lookEnd(e) {
  if (e.pointerId !== lookId) return;
  lookId = null; lookLast = null;
}
canvas.addEventListener('pointerup', lookEnd);
canvas.addEventListener('pointercancel', lookEnd);

document.getElementById('fire').addEventListener('pointerdown', e => {
  state.input.fire = true;
  if (state.player.ammo > 0) {
    state.player.ammo--;
    canvas.style.filter = 'brightness(1.5)';
    setTimeout(() => canvas.style.filter = '', 50);
  }
  e.preventDefault();
}, { passive: false });
document.getElementById('fire').addEventListener('pointerup', () => state.input.fire = false);
document.getElementById('crouch').addEventListener('pointerdown', e => {
  state.input.duck = !state.input.duck;
  state.player.crouched = state.input.duck;
  e.currentTarget.style.background = state.input.duck ? 'rgba(90,103,216,0.8)' : 'rgba(34,34,34,0.85)';
  e.preventDefault();
}, { passive: false });
document.getElementById("jump").addEventListener("pointerdown", e => {
  if (state.player.onGround) {
    state.player.vz = 290;
    state.player.onGround = false;
    state.player.z += 4;
  }
  e.preventDefault();
}, { passive: false });
window.addEventListener("keydown", e => {
  if (e.code === "Space" && state.player.onGround) {
    state.player.vz = 290;
    state.player.onGround = false;
    state.player.z += 4;
  }
});

document.getElementById('run').addEventListener('pointerdown', e => {
  state.input.walk = !state.input.walk;
  state.player.speed = state.input.walk ? 130 : 250;
  e.currentTarget.style.background = state.input.walk ? 'rgba(90,103,216,0.8)' : 'rgba(34,34,34,0.85)';
  e.preventDefault();
}, { passive: false });

const menu = document.getElementById('menu');
document.getElementById('menu-btn').onclick = () => menu.classList.toggle('open');
document.getElementById('close-menu').onclick = () => menu.classList.remove('open');

function updatePlayer(dt) {
  const p = state.player;
  dt = Math.min(dt, 0.08);
  
  p.yaw = (p.yaw + state.look.dx) % (Math.PI * 2);
  p.pitch = Math.max(-1.45, Math.min(1.45, p.pitch - state.look.dy));
  state.look.dx = 0; state.look.dy = 0;

  if (state.input.duck !== p.crouched) {
    if (canStandAt(p.x, p.y, p.z, state.input.duck)) {
      p.crouched = state.input.duck;
    }
  }

  const cos = Math.cos(p.yaw), sin = Math.sin(p.yaw);
  let mx = (state.input.strafe * cos - state.input.forward * sin);
  let my = (state.input.strafe * sin + state.input.forward * cos);
  const len = Math.hypot(mx, my);
  if (len > 0) { mx /= len; my /= len; }

  const speed = p.crouched ? 110 : (state.input.walk ? 130 : 250);
  const stepSize = 18;

  function tryMove(nx, ny) {
    if (canStandAt(nx, ny, p.z, p.crouched)) {
      p.x = nx; p.y = ny;
      return true;
    }
    for (let step = 2; step <= stepSize; step += 2) {
      if (canStandAt(nx, ny, p.z + step, p.crouched)) {
        p.x = nx; p.y = ny; p.z += step;
        return true;
      }
    }
    return false;
  }

  const nextX = p.x + mx * speed * dt;
  const nextY = p.y + my * speed * dt;
  
  if (!tryMove(nextX, nextY)) {
    tryMove(nextX, p.y);
    tryMove(p.x, nextY);
  }

  const feetZ = p.z - (p.crouched ? 18 : 36);
  const groundZ = findFloor(p.x, p.y, p.z, p.crouched);
  const targetZ = groundZ;
  
  if (!p.onGround || p.vz > 0 || p.z > targetZ + 2) {
    p.vz -= 800 * dt;
    const nextZ = p.z + p.vz * dt;
    if (p.vz > 0 && isSolid(p.x, p.y, nextZ, p.crouched)) {
      p.vz = 0;
    } else {
      p.z = nextZ;
    }
    p.onGround = false;
    if (p.vz <= 0 && p.z <= targetZ) {
      p.z = targetZ;
      p.vz = 0;
      p.onGround = true;
    }
  } else {
    p.z = p.z + (targetZ - p.z) * 0.3;
    p.vz = 0;
    p.onGround = true;
  }
}

const FOV = 90 * Math.PI / 180;
const NEAR = 8;
const FAR = 5000;

function clipNear(camPts) {
  const out = [];
  const n = camPts.length;
  for (let i = 0; i < n; i++) {
    const a = camPts[i];
    const b = camPts[(i + 1) % n];
    const aIn = a.y >= NEAR;
    const bIn = b.y >= NEAR;
    if (aIn && bIn) {
      out.push(b);
    } else if (aIn && !bIn) {
      const t = (NEAR - a.y) / (b.y - a.y);
      out.push({ x: a.x + (b.x - a.x) * t, y: NEAR, z: a.z + (b.z - a.z) * t });
    } else if (!aIn && bIn) {
      const t = (NEAR - a.y) / (b.y - a.y);
      out.push({ x: a.x + (b.x - a.x) * t, y: NEAR, z: a.z + (b.z - a.z) * t });
      out.push(b);
    }
  }
  return out;
}

function render3D() {
  ctx.fillStyle = '#ff0000';
  ctx.font = 'bold 20px monospace';
  ctx.textAlign = 'left';
  ctx.fillText('DEBUG: render3D works', 10, 30);

  const p = state.player;
  const eyeX = p.x, eyeY = p.y, eyeZ = p.z + (p.crouched ? 12 : 28);
  const yaw = p.yaw, pitch = p.pitch;

  ctx.fillStyle = "#0a0a0a";
  ctx.fillRect(0, 0, W, H);
  if (!state.faces.length) return;

  const candidates = visibleFaces([eyeX, eyeY, eyeZ]);

  const focal = (H / 2) / Math.tan(FOV / 2);
  const cosY = Math.cos(-yaw), sinY = Math.sin(-yaw);
  const cosP = Math.cos(-pitch), sinP = Math.sin(-pitch);

  const visible = [];

  for (let idx = 0; idx < candidates.length; idx++) {
    const f = candidates[idx];
    // Не рисуем дно ящиков/коробок, когда камера находится выше их уровня
    if (f.nz < -0.9 && eyeZ >= f.cz - 2) continue;

    const vx = f.cx - eyeX, vy = f.cy - eyeY, vz = f.cz - eyeZ;
    if (f.nx * vx + f.ny * vy + f.nz * vz > 0) continue;

    const n = f.pts.length;
    const camPts = new Array(n);
    let inFront = false;
    let sumD = 0;
    let minD = Infinity;

    for (let i = 0; i < n; i++) {
      const pt = f.pts[i];
      const dx = pt.at(0) - eyeX;
      const dy = pt.at(1) - eyeY;
      const dz = pt.at(2) - eyeZ;
      const x1 = dx * cosY - dy * sinY;
      const y1 = dx * sinY + dy * cosY;
      const y2 = y1 * cosP - dz * sinP;
      const z2 = y1 * sinP + dz * cosP;
      if (y2 > NEAR) inFront = true;
      if (y2 < minD) minD = y2;
      camPts[i] = { x: x1, y: y2, z: z2 };
      sumD += y2;
    }
    if (!inFront) continue;

    const clipped = clipNear(camPts);
    if (clipped.length < 3) continue;

    const avgD = Math.max(NEAR, sumD / n);
    if (avgD >= state.drawDistance) continue;

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const projected = new Array(clipped.length);
    for (let i = 0; i < clipped.length; i++) {
      const cp = clipped[i];
      const sx = W / 2 + (cp.x / cp.y) * focal;
      const sy = H / 2 - (cp.z / cp.y) * focal;
      projected[i] = { x: sx, y: sy };
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
    }
    // Frustum culling: отбрасываем всё, что целиком за экраном (резкий прирост FPS)
    if (maxX < 0 || minX > W || maxY < 0 || minY > H) continue;

    // Приоритет для вертикальных/мелких граней над полом, чтобы пол не перекрывал низ коробок
    const sortDepth = f.nz > 0.9 ? avgD + 12 : (avgD * 0.7 + Math.max(NEAR, minD) * 0.3);
    visible.push({ proj: projected, depth: avgD, sortDepth, nz: f.nz });
  }

  visible.sort((a, b) => b.sortDepth - a.sortDepth);

  for (let idx = 0; idx < visible.length; idx++) {
    const v = visible[idx];
    const pts = v.proj;
    ctx.beginPath();
    ctx.moveTo(pts.at(0).x, pts.at(0).y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();

    const fog = Math.max(0, 1 - v.depth / state.drawDistance);
    const baseCol = v.nz > 0.9 ? 26 : 20;
    const c = Math.floor(baseCol * fog);

    ctx.fillStyle = "rgb(" + c + "," + c + "," + c + ")";
    ctx.fill();

    ctx.strokeStyle = "rgba(232, 232, 232, " + fog + ")";
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  drawWeaponSkin();
}

function renderHUD() {
  const p = state.player;
  ctx.strokeStyle = '#00ff00';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(W / 2 - 10, H / 2); ctx.lineTo(W / 2 + 10, H / 2);
  ctx.moveTo(W / 2, H / 2 - 10); ctx.lineTo(W / 2, H / 2 + 10);
  ctx.stroke();

  const barH = 70;
  const barY = H - barH - 20;
  const barW = W - 40;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.fillRect(20, barY, barW, barH);
  ctx.strokeStyle = '#555';
  ctx.strokeRect(20, barY, barW, barH);

  ctx.fillStyle = '#fff';
  ctx.font = '14px ui-monospace, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  ctx.fillText(`Здоровье: ${p.hp}`, 40, barY + 35);
  ctx.fillText(`Броня: 0`, 220, barY + 35);
  ctx.fillText(`M4A1`, 420, barY + 25);
  ctx.fillText(`Патроны: ${p.ammo} / ${p.reserve}`, 420, barY + 45);
  ctx.fillText(`Деньги: $${p.money}`, W - 230, barY + 35);

  ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.fillRect(W/2 - 150, 10, 300, 30);
  ctx.strokeStyle = '#555';
  ctx.strokeRect(W/2 - 150, 10, 300, 30);
  ctx.textAlign = 'center';
  ctx.fillText(`T 0 : 0 CT   РАУНД 1   04:38`, W/2, 26);
}

let last = performance.now();
function loop(now) {
  const dt = Math.min((now - last) / 1000, 0.08);
  last = now;

  updatePlayer(dt);
  render3D();
  renderHUD();

  state._frames++;
  if (now - state._lastFps > 500) {
    state.fps = state._frames * 1000 / (now - state._lastFps);
    state._frames = 0;
    state._lastFps = now;
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// === СКИНЫ ОРУЖИЯ ===
let weaponSprites = null;
async function loadWeaponSprites() {
  try {
    const res = await fetch('weapons.json');
    weaponSprites = await res.json();
    console.log('Weapon sprites loaded:', Object.keys(weaponSprites.weapons).length);
    console.log('m4a1 idle len:', weaponSprites.weapons.m4a1?.idle?.length);
  } catch (e) {
    console.warn('Failed to load weapon sprites:', e);
  }
}
loadWeaponSprites();

function drawWeaponSkin() {
  ctx.fillStyle = '#ff0000';
  ctx.font = 'bold 20px monospace';
  ctx.fillText('DEBUG: drawWeaponSkin called', 10, 60);
  ctx.fillText('weaponSprites: ' + (weaponSprites ? 'loaded' : 'NULL'), 10, 90);
  if (weaponSprites && weaponSprites.weapons) {
    ctx.fillText('m4a1: ' + (weaponSprites.weapons.m4a1 ? 'exists' : 'MISSING'), 10, 120);
  }

  if (!weaponSprites || !weaponSprites.weapons) return;
  
  const p = state.player;
  let w = weaponSprites.weapons[p.weapon] || weaponSprites.weapons['ak47'] || weaponSprites.weapons['glock'];
  if (!w) return;
  
  const isShooting = state.time - p.lastShot < 0.1;
  const frame = isShooting ? (w.fire || w.shoot || w.idle) : w.idle;  // fire, не shoot!
  if (!frame || !Array.isArray(frame)) return;
  
  // Рисуем В ЦЕНТРЕ ЭКРАНА, большой (для теста)
  const scale = 2.0;
  const spriteW = 256 * scale;
  const spriteH = 144 * scale;
  const offsetX = (W - spriteW) / 2;
  const offsetY = (H - spriteH) / 2;
  
  for (const px of frame) {
    if (!px || px.length < 5) continue;
    const [x, y, pw, ph, color] = px;
    if (typeof color !== 'number') continue;
    ctx.fillStyle = '#' + color.toString(16).padStart(6, '0');
    ctx.fillRect(offsetX + x * scale, offsetY + y * scale, pw * scale, ph * scale);
  }
  
  // Отладочный текст
  ctx.fillStyle = '#ff0';
  ctx.font = '16px monospace';
  ctx.fillText('SKIN: ' + p.weapon + ' (' + frame.length + ' px)', 20, 20);
}
}
}
