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
    yaw: 0, pitch: 0, 
    speed: 250, crouched: false, hp: 100, ammo: 30, reserve: 90, money: 800
  },
  input: { forward: 0, strafe: 0, fire: false, duck: false, walk: false },
  look: { dx: 0, dy: 0 },
  scene: null, 
  faces: [], 
  mapBounds: null,
  clipnodes: null, // Для коллизий
  planes: null,    // Плоскости для clipnodes
  playerClipRoots: [], // Корни деревьев коллизий
  fps: 0, _lastFps: performance.now(), _frames: 0,
};

async function loadScene() {
  const res = await fetch('scene.json?v=12');
  const s = await res.json();
  state.scene = s;

  // Загружаем геометрию для рендера
  state.faces = s.faces.map(f => {
    const pts = f.points;
    let cx = 0, cy = 0, cz = 0;
    for (const p of pts) { cx += p[0]; cy += p[1]; cz += p[2]; }
    const n = pts.length;
    cx /= n; cy /= n; cz /= n;
    return { id: f.id, pts, nx: f.normal[0], ny: f.normal[1], nz: f.normal[2], cx, cy, cz };
  });

  // Загружаем данные для коллизий (BSP)
  state.clipnodes = s.clipnodes || [];
  state.planes = s.planes || [];
  state.playerClipRoots = s.playerClipRoots || [];
  state.mapBounds = s.bounds;

  // СПАВН (как в оригинале)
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
  
  // Ищем высоту пола в точке спавна (через clipnodes)
  state.player.x = spawn.x;
  state.player.y = spawn.y;
  state.player.z = spawn.z + 36; // 36 - высота глаз
  state.player.yaw = 0;
  
  console.log(`Спавн: X=${spawn.x}, Y=${spawn.y}, Z=${state.player.z}`);
}
loadScene().catch(err => console.error(err));

// --- Логика коллизий по clipnodes ---
// В Half-Life clipnodes - это BSP-дерево, где каждый узел имеет плоскость и двух потомков.
// Если мы двигаемся, мы проверяем позицию: если точка "внутри" стены - откатываем.

function getPointContents(x, y, z, headnode) {
  // Если headnode отрицательный, это лист (пустота или стена)
  if (headnode < 0) {
    // В clipnodes листы: -1 = пусто, -2 = стена (обычно)
    return headnode; 
  }
  
  const node = state.clipnodes[headnode];
  if (!node) return -1; // Если узла нет, считаем пустотой

  // node = [planeIndex, child0, child1]
  const planeIdx = node[0];
  const plane = state.planes[planeIdx];
  if (!plane) return -1;

  // Плоскость: normalX, normalY, normalZ, distance
  const nx = plane[0], ny = plane[1], nz = plane[2], d = plane[3];
  
  // Расстояние от точки до плоскости
  const dist = x * nx + y * ny + z * nz - d;
  
  // Если dist > 0, идем в одного потомка, иначе в другого
  if (dist >= 0) {
    return getPointContents(x, y, z, node[1]);
  } else {
    return getPointContents(x, y, z, node[2]);
  }
}

function isSolid(x, y, z) {
  if (!state.playerClipRoots || state.playerClipRoots.length === 0) return false;
  
  // Проверяем все корни (их может быть несколько для разных частей тела)
  for (const root of state.playerClipRoots) {
    const contents = getPointContents(x, y, z, root);
    // В Half-Life: -1 = пусто, -2 = стена, -3 = вода и т.д.
    // Если contents == -2 (стена), значит точка внутри стены
    if (contents === -2) return true;
  }
  return false;
}

// --- Управление ---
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

// Обзор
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

// Кнопки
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
  
  p.yaw = (p.yaw + state.look.dx) % (Math.PI * 2);
  p.pitch = Math.max(-1.45, Math.min(1.45, p.pitch - state.look.dy));
  state.look.dx = 0; state.look.dy = 0;

  const cos = Math.cos(p.yaw), sin = Math.sin(p.yaw);
  let mx = (state.input.strafe * cos - state.input.forward * sin);
  let my = (state.input.strafe * sin + state.input.forward * cos);
  const len = Math.hypot(mx, my);
  if (len > 0) { mx /= len; my /= len; }

  const speed = p.crouched ? 110 : (state.input.walk ? 130 : 250);
  
  // Пробуем шагнуть (сначала X, потом Y, потом Z)
  // Ширина игрока ~ 32 юнита (16 в каждую сторону)
  const radius = 16;
  
  const tryMove = (nx, ny, nz) => {
    if (!state.playerClipRoots.length) return true; // Если нет данных, разрешаем все
    // Проверяем 4 угла + центр
    return !isSolid(nx, ny, nz) &&
           !isSolid(nx + radius, ny, nz) &&
           !isSolid(nx - radius, ny, nz) &&
           !isSolid(nx, ny + radius, nz) &&
           !isSolid(nx, ny - radius, nz);
  };

  // Пробуем двигаться по X
  const nextX = p.x + mx * speed * dt;
  if (tryMove(nextX, p.y, p.z)) {
    p.x = nextX;
  }

  // Пробуем двигаться по Y
  const nextY = p.y + my * speed * dt;
  if (tryMove(p.x, nextY, p.z)) {
    p.y = nextY;
  }

  // Проверка на границы карты
  if (state.mapBounds) {
    const b = state.mapBounds;
    p.x = Math.max(b[0][0] + radius, Math.min(b[1][0] - radius, p.x));
    p.y = Math.max(b[0][1] + radius, Math.min(b[1][1] - radius, p.y));
  }

  // Проверяем пол под игроком (через clipnodes или raycast, но лучше через clipnodes)
  // Упрощенно: ищем пол через проверку на пустоту под ногами
  // Но в реальности нужно использовать getPointContents для поиска высоты
  // Пока просто используем предыдущий getFloorHeight (для визуала)
  // В идеале здесь должен быть полноценный физический движок.
}

const FOV = 90 * Math.PI / 180;
const NEAR = 8;
const FAR = 5000;

function render3D() {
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
    
    // Backface culling (отсекаем обратные стороны)
    if (f.nx * vx + f.ny * vy + f.nz * vz > 0) continue;
    
    // Отсекаем слишком далекие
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

      if (y2 <= NEAR) { ok = false; break; } // Отсекаем то, что за спиной

      // Проверка на фрустум (отсекаем то, что вне экрана)
      const sx = W / 2 + (x1 / y2) * focal;
      const sy = H / 2 - (z2 / y2) * focal;
      
      // Если все точки за пределами экрана, можно не рисовать (упрощенно, но работает)
      // В идеале нужен полноценный AABB тест.
      projected[i] = { x: sx, y: sy };
      if (y2 > maxD) maxD = y2;
    }
    if (!ok) continue;
    visible.push({ proj: projected, depth: maxD, nz: f.nz });
  }

  // Сортируем от дальних к ближним
  visible.sort((a, b) => b.depth - a.depth);

  // Отрисовка
  for (const v of visible) {
    const pts = v.proj;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    
    // Пол светлее, стены темнее
    ctx.fillStyle = v.nz > 0.9 ? '#1a1a1a' : '#141414';
    ctx.fill();
    
    ctx.strokeStyle = '#e8e8e8';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
}

// ... HUD и loop остаются без изменений ...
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
