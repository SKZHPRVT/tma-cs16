// Подключение Telegram SDK (если открыто в TMA)
const tg = window.Telegram?.WebApp;
if (tg) { 
  tg.ready(); 
  tg.expand(); 
  tg.lockOrientation?.('landscape'); 
}

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d', { alpha: false }); // alpha: false ускоряет рендер
let W, H, DPR;

function resize() {
  DPR = window.devicePixelRatio || 1;
  W = window.innerWidth; 
  H = window.innerHeight;
  canvas.width = W * DPR; 
  canvas.height = H * DPR;
  canvas.style.width = W + 'px'; 
  canvas.style.height = H + 'px';
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
window.addEventListener('resize', resize);
resize();

// ---------- Состояние игры ----------
const state = {
  player: {
    x: 0, y: 0, z: 64,        // Позиция (Eye). Z - вверх (Half-Life)
    yaw: 0, pitch: 0,         // Поворот
    speed: 250, crouched: false, hp: 100,
    ammo: 30, reserve: 90, money: 800
  },
  input: { forward: 0, strafe: 0, fire: false, duck: false, walk: false },
  look: { dx: 0, dy: 0 },
  scene: null,
  faces: [],
  mapBounds: null,
  fps: 0, 
  _lastFps: performance.now(), 
  _frames: 0,
};

// ---------- Загрузка карты ----------
async function loadScene() {
  console.log('Загрузка scene.json...');
  const res = await fetch('scene.json');
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const s = await res.json();
  state.scene = s;

  // Предрасчет фейсов
  state.faces = s.faces.map(f => {
    const pts = f.points;
    let cx = 0, cy = 0, cz = 0;
    for (const p of pts) { cx += p[0]; cy += p[1]; cz += p[2]; }
    const n = pts.length;
    cx /= n; cy /= n; cz /= n;
    
    // Берем средний цвет текстуры для заливки
    const colors = s.textures[f.texture]?.colors || [0x333333];
    const avgColor = colors.reduce((a, b) => a + b, 0) / colors.length;
    const hex = '#' + Math.floor(avgColor).toString(16).padStart(6, '0');

    return {
      id: f.id, pts,
      nx: f.normal[0], ny: f.normal[1], nz: f.normal[2],
      cx, cy, cz,
      color: hex
    };
  });

  state.mapBounds = s.bounds;
  
  // Ставим игрока в центр карты
  const b = s.bounds;
  state.player.x = (b[0][0] + b[1][0]) / 2;
  state.player.y = (b[0][1] + b[1][1]) / 2;
  state.player.z = 64; // Высота глаз
  state.player.yaw = 0;
  
  console.log(`Загружено ${state.faces.length} фейсов. Игрок в ${state.player.x}, ${state.player.y}`);
}

// Вызов с обработкой ошибок
loadScene().catch(err => {
  console.error('Ошибка загрузки:', err);
  document.body.innerHTML += `<div style="position:fixed;top:0;left:0;right:0;background:red;color:white;padding:20px;z-index:9999;font-family:monospace">Ошибка: ${err.message}</div>`;
});

// ---------- Управление (Джойстик) ----------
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
  // Инвертируем Y, так как экранная ось идет вниз, а нам нужно "вперед"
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

// ---------- Управление (Обзор) ----------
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
  state.look.dx += dx * 0.0024;
  state.look.dy += dy * 0.0024;
});
function lookEnd(e) {
  if (e.pointerId !== lookId) return;
  lookId = null; lookLast = null;
}
canvas.addEventListener('pointerup', lookEnd);
canvas.addEventListener('pointercancel', lookEnd);

// ---------- Кнопки ----------
document.getElementById('fire').addEventListener('pointerdown', e => {
  state.input.fire = true;
  if (state.player.ammo > 0) {
    state.player.ammo--;
    // Визуальный отклик выстрела
    canvas.style.filter = 'brightness(1.3)';
    setTimeout(() => canvas.style.filter = '', 50);
  }
  e.preventDefault();
}, { passive: false });
document.getElementById('fire').addEventListener('pointerup', () => state.input.fire = false);
document.getElementById('fire').addEventListener('pointercancel', () => state.input.fire = false);

document.getElementById('crouch').addEventListener('pointerdown', e => {
  state.input.duck = !state.input.duck;
  state.player.crouched = state.input.duck;
  // Кнопка "залипает"
  e.currentTarget.style.background = state.input.duck ? 'rgba(90,103,216,0.8)' : 'rgba(42,42,42,0.8)';
  e.preventDefault();
}, { passive: false });

document.getElementById('run').addEventListener('pointerdown', e => {
  state.input.walk = !state.input.walk;
  state.player.speed = state.input.walk ? 130 : 250;
  e.currentTarget.style.background = state.input.walk ? 'rgba(90,103,216,0.8)' : 'rgba(42,42,42,0.8)';
  e.preventDefault();
}, { passive: false });

// Меню
const menu = document.getElementById('menu');
document.getElementById('menu-btn').onclick = () => menu.classList.toggle('open');
document.getElementById('close-menu').onclick = () => menu.classList.remove('open');

// ---------- Логика (Движение и физика) ----------
function updatePlayer(dt) {
  const p = state.player;
  
  // Поворот камеры
  p.yaw = (p.yaw + state.look.dx) % (Math.PI * 2);
  // Ограничиваем наклон (pitch), чтобы не переворачивался
  p.pitch = Math.max(-1.45, Math.min(1.45, p.pitch - state.look.dy));
  state.look.dx = 0;
  state.look.dy = 0;

  // Движение
  const cos = Math.cos(p.yaw), sin = Math.sin(p.yaw);
  // В Half-Life: yaw=0 смотрит по оси X (вправо). Вектор направления = (cos, sin).
  // Strafe (вбок) - перпендикулярен. Forward - вдоль.
  let mx = (state.input.strafe * cos - state.input.forward * sin);
  let my = (state.input.strafe * sin + state.input.forward * cos);
  
  const len = Math.hypot(mx, my);
  if (len > 0) { mx /= len; my /= len; }

  const speed = p.crouched ? 110 : (state.input.walk ? 130 : 250);
  p.x += mx * speed * dt;
  p.y += my * speed * dt;

  // Простые коллизии (не выходим за границы карты)
  if (state.mapBounds) {
    const b = state.mapBounds;
    p.x = Math.max(b[0][0] + 16, Math.min(b[1][0] - 16, p.x));
    p.y = Math.max(b[0][1] + 16, Math.min(b[1][1] - 16, p.y));
  }
}

// ---------- 3D-Рендер ----------
const FOV = 90 * Math.PI / 180;
const NEAR = 8;
const FAR = 5000; // Отсекаем очень далекие объекты

function render3D() {
  const p = state.player;
  const eyeX = p.x, eyeY = p.y, eyeZ = p.z;
  const yaw = p.yaw, pitch = p.pitch;

  // Тёмный фон
  ctx.fillStyle = '#1a1a1a';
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

    // Быстрое отсечение по дистанции
    if (vx*vx + vy*vy + vz*vz > FAR*FAR) continue;

    const n = f.pts.length;
    const projected = new Array(n);
    let ok = true;
    let minD = Infinity;
    let maxD = -Infinity;

    for (let i = 0; i < n; i++) {
      const pt = f.pts[i];
      const dx = pt[0] - eyeX;
      const dy = pt[1] - eyeY;
      const dz = pt[2] - eyeZ;

      // Yaw вокруг Z
      const x1 = dx * cosY - dy * sinY;
      const y1 = dx * sinY + dy * cosY;
      const z1 = dz;

      // Pitch вокруг X
      const y2 = y1 * cosP - z1 * sinP;
      const z2 = y1 * sinP + z1 * cosP;

      // В камеру: X - вправо, Y - вперед, Z - вверх
      const camX = x1;
      const camY = y2;
      const camZ = z2;

      // Отсечение близких
      if (camY <= NEAR) { ok = false; break; }

      const sx = W / 2 + (camX / camY) * focal;
      const sy = H / 2 - (camZ / camY) * focal;
      projected[i] = { x: sx, y: sy };
      
      if (camY < minD) minD = camY;
      if (camY > maxD) maxD = camY;
    }
    if (!ok) continue;

    // Важно: сортируем по САМОЙ ДАЛЬНЕЙ точке полигона
    visible.push({ proj: projected, depth: maxD, color: f.color });
  }

  // Сортируем: дальние рисуем первыми
  visible.sort((a, b) => b.depth - a.depth);

  // Отрисовка
  for (const v of visible) {
    const pts = v.proj;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    
    // Заливка
    ctx.fillStyle = v.color;
    ctx.fill();
    
    // Контур (белый, как в AutoCAD)
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

// ---------- HUD ----------
function renderHUD() {
  const p = state.player;
  
  // Прицел (зеленый)
  ctx.strokeStyle = '#00ff00';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(W / 2 - 10, H / 2); ctx.lineTo(W / 2 + 10, H / 2);
  ctx.moveTo(W / 2, H / 2 - 10); ctx.lineTo(W / 2, H / 2 + 10);
  ctx.stroke();

  // Нижняя панель (как на скрине)
  const barH = 70;
  const barY = H - barH - 20;
  const barW = W - 40;

  ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.fillRect(20, barY, barW, barH);
  ctx.strokeStyle = '#444';
  ctx.strokeRect(20, barY, barW, barH);

  // Разделители
  ctx.beginPath();
  ctx.moveTo(200, barY); ctx.lineTo(200, barY + barH);
  ctx.moveTo(400, barY); ctx.lineTo(400, barY + barH);
  ctx.moveTo(W - 250, barY); ctx.lineTo(W - 250, barY + barH);
  ctx.stroke();

  ctx.fillStyle = '#fff';
  ctx.font = '14px ui-monospace, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  
  // Здоровье
  ctx.fillText(`Здоровье: ${p.hp}`, 40, barY + 35);
  
  // Броня (пока 0)
  ctx.fillText(`Броня: 0`, 220, barY + 35);

  // Оружие
  ctx.fillText(`M4A1`, 420, barY + 25);
  ctx.fillText(`Патроны: ${p.ammo} / ${p.reserve}`, 420, barY + 45);

  // Деньги
  ctx.fillText(`Деньги: $${p.money}`, W - 230, barY + 35);

  // Верхняя панель (Счет)
  ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.fillRect(W/2 - 150, 10, 300, 30);
  ctx.strokeStyle = '#444';
  ctx.strokeRect(W/2 - 150, 10, 300, 30);
  ctx.textAlign = 'center';
  ctx.fillText(`T 0 : 0 CT   РАУНД 1   04:38`, W/2, 26);
}

// ---------- Главный цикл ----------
let last = performance.now();
function loop(now) {
  const dt = Math.min((now - last) / 1000, 0.08); // Защита от больших dt
  last = now;

  updatePlayer(dt);
  render3D();
  renderHUD();

  // Счетчик FPS
  state._frames++;
  if (now - state._lastFps > 500) {
    state.fps = state._frames * 1000 / (now - state._lastFps);
    state._frames = 0;
    state._lastFps = now;
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
