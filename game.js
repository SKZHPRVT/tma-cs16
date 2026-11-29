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
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = W * DPR; canvas.height = H * DPR;
  canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  checkOrientation();
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 100));
if (window.visualViewport) window.visualViewport.addEventListener('resize', () => setTimeout(resize, 100));
resize();

const state = {
  player: { 
    x: 0, y: 0, z: 64, 
    vz: 0,
    yaw: 0, pitch: 0, 
    speed: 250, crouched: false, hp: 100, ammo: 30, reserve: 90, money: 800,
    onGround: false
  },
  input: { forward: 0, strafe: 0, fire: false, duck: false, walk: false },
  look: { dx: 0, dy: 0 },
  scene: null, 
  faces: [], 
  mapBounds: null,
  clipnodes: null, planes: null, 
  playerClipRoots: [], duckClipRoots: [],
  // BSP данные
  nodes: [], leaves: [], leafFaces: [],
  spawnPos: { x: 0, y: 0, z: 0 },
  fps: 0, _lastFps: performance.now(), _frames: 0,
  drawDistance: 1500
};

async function loadScene() {
  const res = await fetch('scene.json?v=16');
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
  state.playerClipRoots = s.playerClipRoots || [];
  state.duckClipRoots = s.duckClipRoots || [];
  state.nodes = s.nodes || [];
  state.leaves = s.leaves || [];
  state.leafFaces = s.leafFaces || [];
  state.mapBounds = s.bounds;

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
  state.player.yaw = 0;
}
loadScene().catch(err => console.error(err));

// === BSP ФУНКЦИИ ===

// Найти лист, в котором находится точка (спуск по nodes)
function findLeaf(x, y, z) {
  if (!state.nodes || state.nodes.length === 0) return null;
  let nodeIdx = 0; // root
  let depth = 0;
  
  while (depth < 100) {
    const node = state.nodes[nodeIdx];
    if (!node) break;
    
    // node = [planeIdx, child0, child1]
    const planeIdx = node[0];
    const plane = state.planes[planeIdx];
    if (!plane) break;
    
    // Определяем сторону плоскости
    const dist = x * plane[0] + y * plane[1] + z * plane[2] - plane[3];
    
    // Если dist >= 0, идем в child0, иначе в child1
    const child = dist >= 0 ? node[1] : node[2];
    
    if (child < 0) {
      // Это лист! Индекс листа = -child - 1
      const leafIdx = -child - 1;
      return leafIdx;
    }
    nodeIdx = child;
    depth++;
  }
  return null;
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
  const r = 16;
  const h = isDuck ? 18 : 36;
  const pts = [
    [x-r, y-r, z-h], [x+r, y-r, z-h], [x-r, y+r, z-h], [x+r, y+r, z-h],
    [x-r, y-r, z], [x+r, y-r, z], [x-r, y+r, z], [x+r, y+r, z]
  ];
  for (const pt of pts) {
    if (isSolid(pt[0], pt[1], pt[2], isDuck)) return false;
  }
  return true;
}

function findFloor(x, y, startZ) {
  let z = startZ;
  for (let i = 0; i < 100; i++) {
    if (isSolid(x, y, z - 1, false)) return z;
    z -= 2;
    if (z < -1000) break;
  }
  return startZ;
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
  const groundZ = findFloor(p.x, p.y, p.z);
  const targetZ = groundZ + (p.crouched ? 18 : 36);
  
  if (p.z > targetZ + 2) {
    p.vz -= 800 * dt;
    p.z += p.vz * dt;
    p.onGround = false;
    if (p.z < targetZ) {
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

// === РЕНДЕР С BSP ===
function render3D() {
  const p = state.player;
  const eyeX = p.x, eyeY = p.y, eyeZ = p.z;
  const yaw = p.yaw, pitch = p.pitch;

  ctx.fillStyle = '#0a0a0a';
  ctx.fillRect(0, 0, W, H);
  if (!state.faces.length) return;

  // 1. Находим лист игрока
  const playerLeaf = findLeaf(eyeX, eyeY, eyeZ);
  
  // 2. Собираем список видимых полигонов
  // Если BSP не загружен, рисуем всё (fallback)
  let candidateFaces = [];
  
  if (playerLeaf !== null && state.leafFaces && state.leafFaces[playerLeaf]) {
    // Берем полигоны только из листа игрока
    const faceIds = state.leafFaces[playerLeaf];
    for (const id of faceIds) {
      const f = state.faces.find(face => face.id === id);
      if (f) candidateFaces.push(f);
    }
  } else {
    candidateFaces = state.faces;
  }

  // Если полигонов из листа слишком мало (мы в пустоте), берем все в радиусе
  if (candidateFaces.length < 50) {
    const maxDistSq = state.drawDistance * state.drawDistance;
    candidateFaces = state.faces.filter(f => {
      const vx = f.cx - eyeX, vy = f.cy - eyeY, vz = f.cz - eyeZ;
      return vx*vx + vy*vy + vz*vz < maxDistSq;
    });
  }

  const focal = (H / 2) / Math.tan(FOV / 2);
  const cosY = Math.cos(-yaw), sinY = Math.sin(-yaw);
  const cosP = Math.cos(-pitch), sinP = Math.sin(-pitch);

  const visible = [];
  const maxDistSq = state.drawDistance * state.drawDistance;
  const halfFov = FOV / 2 + 0.2; 
  const cosHalfFov = Math.cos(halfFov);

  for (const f of candidateFaces) {
    const vx = f.cx - eyeX, vy = f.cy - eyeY, vz = f.cz - eyeZ;
    
    const distSq = vx*vx + vy*vy + vz*vz;
    if (distSq > maxDistSq) continue;
    if (f.nx * vx + f.ny * vy + f.nz * vz > 0) continue;

    const dot = (vx * cosY + vy * sinY) / Math.sqrt(distSq || 1);
    if (dot < cosHalfFov) continue;

    const n = f.pts.length;
    const projected = new Array(n);
    let ok = true;
    let maxD = -Infinity;

    for (let i = 0; i < n; i++) {
      const pt = f.pts[i];
      const dx = pt[0] - eyeX;
      const dy = pt[1] - eyeY;
      const dz = pt[2] - eyeZ;
      const x1 = dx * cosY - dy * sinY;
      const y1 = dx * sinY + dy * cosY;
      const z1 = dz;
      const y2 = y1 * cosP - z1 * sinP;
      const z2 = y1 * sinP + z1 * cosP;

      if (y2 <= NEAR) { ok = false; break; }

      const sx = W / 2 + (x1 / y2) * focal;
      const sy = H / 2 - (z2 / y2) * focal;
      projected[i] = { x: sx, y: sy };
      if (y2 > maxD) maxD = y2;
    }
    if (!ok) continue;
    visible.push({ proj: projected, depth: maxD, nz: f.nz });
  }

  visible.sort((a, b) => b.depth - a.depth);

  for (const v of visible) {
    const pts = v.proj;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    
    const fog = Math.max(0, 1 - v.depth / state.drawDistance);
    const baseCol = v.nz > 0.9 ? 26 : 20;
    const c = Math.floor(baseCol * fog);
    
    ctx.fillStyle = `rgb(${c},${c},${c})`;
    ctx.fill();
    
    ctx.strokeStyle = `rgba(232, 232, 232, ${fog})`;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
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
