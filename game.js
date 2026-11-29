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
    vz: 0, // Вертикальная скорость (для гравитации)
    yaw: 0, pitch: 0, 
    speed: 250, crouched: false, hp: 100, ammo: 30, reserve: 90, money: 800,
    onGround: false
  },
  input: { forward: 0, strafe: 0, fire: false, duck: false, walk: false },
  look: { dx: 0, dy: 0 },
  scene: null, 
  faces: [], 
  mapBounds: null,
  clipnodes: null,
  planes: null,
  playerClipRoots: [],
  fps: 0, _lastFps: performance.now(), _frames: 0,
};

async function loadScene() {
  const res = await fetch('scene.json?v=13');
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
  
  state.player.x = spawn.x;
  state.player.y = spawn.y;
  state.player.z = spawn.z + 36; 
  state.player.yaw = 0;
}
loadScene().catch(err => console.error(err));

// --- Коллизии ---
function getPointContents(x, y, z, headnode) {
  if (headnode < 0) return headnode; 
  const node = state.clipnodes[headnode];
  if (!node) return -1;
  const plane = state.planes[node[0]];
  if (!plane) return -1;
  const dist = x * plane[0] + y * plane[1] + z * plane[2] - plane[3];
  return getPointContents(x, y, z, dist >= 0 ? node[1] : node[2]);
}

function isSolid(x, y, z) {
  if (!state.playerClipRoots || state.playerClipRoots.length === 0) return false;
  for (const root of state.playerClipRoots) {
    if (getPointContents(x, y, z, root) === -2) return true;
  }
  return false;
}

// Проверка, может ли игрок встать в точку (с учётом радиуса)
function canStandAt(x, y, z) {
  const r = 16; // Радиус игрока
  return !isSolid(x, y, z) &&
         !isSolid(x + r, y, z) && !isSolid(x - r, y, z) &&
         !isSolid(x, y + r, z) && !isSolid(x, y - r, z);
}

// --- Управление ---
// ... (джойстик, обзор, кнопки остаются как были) ...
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


// === ФИЗИКА С STEP-UP ===
function updatePlayer(dt) {
  const p = state.player;
  
  p.yaw = (p.yaw + state.look.dx) % (Math.PI * 2);
  p.pitch = Math.max(-1.45, Math.min(1.45, p.pitch - state.look.dy));
  state.look.dx = 0; state.look.dy = 0;

  const cos = Math.cos(p.yaw), sin = Math.sin(p.yaw);
  let mx = (state.input.strafe * cos - state.input.forward * sin);
  let my = (state.input.strafe * sin + state.input.forward * cos);
  const len = Math.hypot(mx, my);
  if (len > 0) { mx /= len; my /= len; }

  const speed = p.crouched ? 110 : (state.input.walk ? 130 : 250);
  const stepSize = 18; // Максимальная высота ступеньки (18 юнитов в CS)

  // Функция попытки движения по оси с шагом (Step Up)
  function moveAxis(dx, dy) {
    const nx = p.x + dx;
    const ny = p.y + dy;
    
    // Если на текущей высоте свободно — просто идём
    if (canStandAt(nx, ny, p.z)) {
      p.x = nx; p.y = ny;
      return true;
    }
    
    // Если упёрлись, пробуем подняться на stepSize
    for (let step = 2; step <= stepSize; step += 2) {
      if (canStandAt(nx, ny, p.z + step)) {
        p.x = nx; p.y = ny; p.z += step;
        return true;
      }
    }
    return false;
  }

  // Пробуем двигаться по X, затем по Y
  if (Math.abs(mx) > 0) moveAxis(mx * speed * dt, 0);
  if (Math.abs(my) > 0) moveAxis(0, my * speed * dt);

  // Гравитация (если под ногами пусто — падаем)
  // Высота глаз = 36. Значит, ноги на высоте p.z - 36.
  const feetZ = p.z - 36;
  
  // Проверяем, есть ли пол под ногами
  if (!isSolid(p.x, p.y, feetZ - 2)) {
    // Если под ногами пусто, падаем
    p.vz -= 800 * dt; // Гравитация 800 юнитов/с^2
    p.z += p.vz * dt;
    
    // Если упали в бездну (за границы карты) — возвращаем на спавн
    if (p.z < -1000) {
      p.x = spawn.x; p.y = spawn.y; p.z = spawn.z + 36;
      p.vz = 0;
    }
  } else {
    // Мы на земле
    p.vz = 0;
    p.onGround = true;
    
    // Плавно поднимаем/опускаем камеру под высоту пола
    // Для этого ищем пол под нами
    // (Упрощенно: если мы на земле, но камера чуть выше/ниже, корректируем)
    for (let drop = 0; drop <= 4; drop++) {
      if (isSolid(p.x, p.y, feetZ - drop)) {
        p.z = p.z - drop + 36;
        break;
      }
    }
  }
}

const FOV = 90 * Math.PI / 180;
const NEAR = 8;
const FAR = 5000;

function render3D() {
  // ... (рендер остаётся как был) ...
  const p = state.player;
  const eyeX = p.x, eyeY = p.y, eyeZ = p.z;
  const yaw = p.yaw, pitch = p.pitch;

  ctx.fillStyle = '#0a0a0a';
  ctx.fillRect(0, 0, W, H);
  if (!state.faces.length) return;

  const focal = (H / 2) / Math.tan(FOV / 2);
  const cosY = Math.cos(-yaw), sinY = Math.sin(-yaw);
  const cosP = Math.cos(-pitch), sinP = Math.sin(-pitch);

  const visible = [];
  for (const f of state.faces) {
    const vx = f.cx - eyeX, vy = f.cy - eyeY, vz = f.cz - eyeZ;
    if (f.nx * vx + f.ny * vy + f.nz * vz > 0) continue;
    if (vx*vx + vy*vy + vz*vz > FAR*FAR) continue;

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
    
    ctx.fillStyle = v.nz > 0.9 ? '#1a1a1a' : '#141414';
    ctx.fill();
    
    ctx.strokeStyle = '#e8e8e8';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
}

// ... HUD и loop без изменений ...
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
