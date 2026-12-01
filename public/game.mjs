/**
 * مكعباتي كرافت — عميل اللعبة
 * عالم مكعبات مشترك عبر Socket.IO + three.js
 */
import * as THREE from '/vendor/three/three.module.js';

/* ------------------------------------------------------------------ */
/* إعدادات                                                             */
/* ------------------------------------------------------------------ */
const BLOCK_TYPES = ['grass', 'dirt', 'stone', 'sand', 'wood', 'leaves', 'brick'];
const BLOCK_COLORS = {
  grass: 0x6aa63a,
  dirt: 0x8b5a2b,
  stone: 0x8d8d8d,
  sand: 0xe3d29b,
  wood: 0x7a5230,
  leaves: 0x2f7d32,
  brick: 0xb0503f
};
const BLOCK_LABELS = {
  grass: 'عشب',
  dirt: 'تراب',
  stone: 'حجر',
  sand: 'رمل',
  wood: 'خشب',
  leaves: 'أوراق',
  brick: 'طوب'
};

const WORLD_RADIUS = 24;      // العالم من -24 إلى 23 على المحورين
const MAX_HEIGHT = 22;
const CAPACITY = 26000;       // أقصى عدد بلوكات لكل نوع
const REACH = 7;              // مسافة التكسير/البناء

const HALF_W = 0.3;           // نصف عرض اللاعب
const BODY_H = 1.75;          // طول اللاعب
const EYE_H = 1.62;           // ارتفاع العين
const GRAVITY = 26;
const JUMP_V = 8.4;
const WALK = 4.6;
const RUN = 7.8;
const FLY = 10;

/* ------------------------------------------------------------------ */
/* أدوات                                                              */
/* ------------------------------------------------------------------ */
const fract = (n) => n - Math.floor(n);
const hash2 = (x, z) => fract(Math.sin(x * 127.1 + z * 311.7) * 43758.5453123);

function valueNoise(x, z) {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi);
  const b = hash2(xi + 1, zi);
  const c = hash2(xi, zi + 1);
  const d = hash2(xi + 1, zi + 1);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

function terrainHeight(x, z) {
  let sum = 0;
  let amp = 1;
  let freq = 0.07;
  let norm = 0;
  for (let i = 0; i < 3; i++) {
    sum += valueNoise(x * freq + i * 13.7, z * freq - i * 7.3) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.1;
  }
  return Math.max(1, Math.min(MAX_HEIGHT - 8, Math.floor((sum / norm) * 9) + 1));
}

function hashString(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 100000;
  return h;
}

/* ------------------------------------------------------------------ */
/* عالم المكعبات (InstancedMesh لكل نوع)                                */
/* ------------------------------------------------------------------ */
class VoxelWorld {
  constructor(scene) {
    this.blocks = new Map();      // "x|y|z" -> { type, index }
    this.meshes = new Map();      // type -> InstancedMesh
    this.keysByType = new Map();  // type -> [key]  (index == instanceId)
    this._m = new THREE.Matrix4();

    const geo = new THREE.BoxGeometry(1, 1, 1);
    for (const type of BLOCK_TYPES) {
      const mat = new THREE.MeshLambertMaterial({ color: BLOCK_COLORS[type] });
      const mesh = new THREE.InstancedMesh(geo, mat, CAPACITY);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.userData.type = type;
      scene.add(mesh);
      this.meshes.set(type, mesh);
      this.keysByType.set(type, []);
    }
  }

  static key(x, y, z) {
    return `${x}|${y}|${z}`;
  }

  isSolid(x, y, z) {
    return this.blocks.has(VoxelWorld.key(x, y, z));
  }

  get(x, y, z) {
    const e = this.blocks.get(VoxelWorld.key(x, y, z));
    return e ? e.type : null;
  }

  set(x, y, z, type) {
    if (!type) {
      this.remove(x, y, z);
      return;
    }
    const key = VoxelWorld.key(x, y, z);
    const existing = this.blocks.get(key);
    if (existing) {
      if (existing.type === type) return;
      this.remove(x, y, z);
    }
    const arr = this.keysByType.get(type);
    const mesh = this.meshes.get(type);
    if (!arr || !mesh || arr.length >= CAPACITY) return;

    const index = arr.length;
    arr.push(key);
    this.blocks.set(key, { type, index });
    this._m.makeTranslation(x + 0.5, y + 0.5, z + 0.5);
    mesh.setMatrixAt(index, this._m);
    mesh.count = arr.length;
    mesh.instanceMatrix.needsUpdate = true;
  }

  remove(x, y, z) {
    const key = VoxelWorld.key(x, y, z);
    const entry = this.blocks.get(key);
    if (!entry) return;

    const { type, index } = entry;
    const arr = this.keysByType.get(type);
    const mesh = this.meshes.get(type);
    const last = arr.length - 1;

    if (index !== last) {
      const movedKey = arr[last];
      arr[index] = movedKey;
      const moved = this.blocks.get(movedKey);
      if (moved) moved.index = index;
      mesh.getMatrixAt(last, this._m);
      mesh.setMatrixAt(index, this._m);
    }
    arr.pop();
    this.blocks.delete(key);
    mesh.count = arr.length;
    mesh.instanceMatrix.needsUpdate = true;
  }

  blockAtInstance(mesh, instanceId) {
    const arr = this.keysByType.get(mesh.userData.type);
    const key = arr && arr[instanceId];
    if (!key) return null;
    const [x, y, z] = key.split('|').map(Number);
    return { x, y, z, type: mesh.userData.type };
  }

  allMeshes() {
    return [...this.meshes.values()];
  }
}

/* ------------------------------------------------------------------ */
/* المشهد                                                             */
/* ------------------------------------------------------------------ */
const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8fc7e8);
scene.fog = new THREE.Fog(0x8fc7e8, 40, 95);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 400);
camera.rotation.order = 'YXZ';

scene.add(new THREE.HemisphereLight(0xffffff, 0x556677, 1.15));
const sun = new THREE.DirectionalLight(0xffffff, 1.25);
sun.position.set(30, 60, 20);
scene.add(sun);

const world = new VoxelWorld(scene);

/* تضاريس + أشجار */
(function generateTerrain() {
  const R = WORLD_RADIUS;
  for (let x = -R; x < R; x++) {
    for (let z = -R; z < R; z++) {
      const h = terrainHeight(x, z);
      const sandy = h <= 2;
      for (let y = 0; y <= h; y++) {
        let type;
        if (y === h) type = sandy ? 'sand' : 'grass';
        else if (y >= h - 2) type = sandy ? 'sand' : 'dirt';
        else type = 'stone';
        world.set(x, y, z, type);
      }
    }
  }

  for (let x = -R + 3; x < R - 3; x++) {
    for (let z = -R + 3; z < R - 3; z++) {
      if (hash2(x * 3.1, z * 7.7) < 0.988) continue;
      const h = terrainHeight(x, z);
      if (h <= 3) continue;
      const trunk = 3 + Math.floor(hash2(x, z) * 2);
      for (let i = 1; i <= trunk; i++) world.set(x, h + i, z, 'wood');
      const top = h + trunk;
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          for (let dy = 0; dy <= 2; dy++) {
            if (Math.abs(dx) + Math.abs(dz) + dy > 3) continue;
            if (dx === 0 && dz === 0 && dy === 0) continue;
            const px = x + dx;
            const py = top + dy;
            const pz = z + dz;
            if (!world.get(px, py, pz)) world.set(px, py, pz, 'leaves');
          }
        }
      }
    }
  }
})();

/* إطار تحديد البلوك المستهدف */
const highlight = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004)),
  new THREE.LineBasicMaterial({ color: 0x101010, linewidth: 2 })
);
highlight.visible = false;
scene.add(highlight);

/* ------------------------------------------------------------------ */
/* اللاعب والمدخلات                                                    */
/* ------------------------------------------------------------------ */
const spawnY = terrainHeight(0, 0) + 3;
const player = {
  pos: new THREE.Vector3(0.5, spawnY, 0.5),
  vel: new THREE.Vector3(),
  yaw: 0,
  pitch: 0,
  onGround: false,
  fly: false
};

const keys = new Set();
let selectedType = 'grass';
let pointerLocked = false;
let jumpQueued = false;

/* اكتشاف الجوال: لمس أو شاشة صغيرة */
const IS_TOUCH =
  (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
  'ontouchstart' in window ||
  (navigator.maxTouchPoints || 0) > 0;
const WANT_TOUCH_UI = IS_TOUCH || (window.matchMedia && window.matchMedia('(max-width: 820px)').matches);
const moveInput = { x: 0, y: 0 }; // x: يمين موجب، y: أمام موجب (من عصا التحكم)

const CENTER = new THREE.Vector2(0, 0);
const raycaster = new THREE.Raycaster();
raycaster.far = REACH;

function collides(px, py, pz) {
  const minX = Math.floor(px - HALF_W);
  const maxX = Math.floor(px + HALF_W);
  const minY = Math.floor(py);
  const maxY = Math.floor(py + BODY_H);
  const minZ = Math.floor(pz - HALF_W);
  const maxZ = Math.floor(pz + HALF_W);
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        if (world.isSolid(x, y, z)) return true;
      }
    }
  }
  return false;
}

function moveWithCollision(dx, dy, dz) {
  if (dx) {
    const nx = player.pos.x + dx;
    if (!collides(nx, player.pos.y, player.pos.z)) player.pos.x = nx;
    else player.vel.x = 0;
  }
  if (dz) {
    const nz = player.pos.z + dz;
    if (!collides(player.pos.x, player.pos.y, nz)) player.pos.z = nz;
    else player.vel.z = 0;
  }
  if (dy) {
    const ny = player.pos.y + dy;
    if (!collides(player.pos.x, ny, player.pos.z)) {
      player.pos.y = ny;
      if (dy < 0) player.onGround = false;
    } else {
      if (dy < 0) player.onGround = true;
      player.vel.y = 0;
    }
  }
}

function updatePlayer(dt) {
  const wantJump = keys.has('Space') || jumpQueued;
  jumpQueued = false;
  const speed = player.fly ? FLY : keys.has('ShiftLeft') || keys.has('ShiftRight') ? RUN : WALK;
  const sinY = Math.sin(player.yaw);
  const cosY = Math.cos(player.yaw);

  let mx = 0;
  let mz = 0;
  if (keys.has('KeyW')) { mx -= sinY; mz -= cosY; }
  if (keys.has('KeyS')) { mx += sinY; mz += cosY; }
  if (keys.has('KeyD')) { mx += cosY; mz -= sinY; }
  if (keys.has('KeyA')) { mx -= cosY; mz += sinY; }

  /* عصا التحكم على الجوال */
  if (moveInput.y) { mx -= sinY * moveInput.y; mz -= cosY * moveInput.y; }
  if (moveInput.x) { mx += cosY * moveInput.x; mz -= sinY * moveInput.x; }

  const len = Math.hypot(mx, mz);
  if (len > 0) {
    mx = (mx / len) * speed;
    mz = (mz / len) * speed;
  }

  if (player.fly) {
    let vy = 0;
    if (wantJump) vy += speed;
    if (keys.has('ShiftLeft') || keys.has('ShiftRight')) vy -= speed;
    player.vel.y = 0;
    player.onGround = false;
    moveWithCollision(mx * dt, vy * dt, mz * dt);
  } else {
    if (wantJump && player.onGround) {
      player.vel.y = JUMP_V;
      player.onGround = false;
    }
    player.vel.y -= GRAVITY * dt;
    if (player.vel.y < -60) player.vel.y = -60;
    moveWithCollision(mx * dt, player.vel.y * dt, mz * dt);
    if (player.pos.y < -20) {
      player.pos.set(0.5, spawnY, 0.5);
      player.vel.set(0, 0, 0);
    }
  }

  camera.position.set(player.pos.x, player.pos.y + EYE_H, player.pos.z);
  camera.rotation.y = player.yaw;
  camera.rotation.x = player.pitch;
}

function pick() {
  camera.updateMatrixWorld();
  raycaster.setFromCamera(CENTER, camera);
  raycaster.far = WANT_TOUCH_UI ? REACH + 3 : REACH;
  const hits = raycaster.intersectObjects(world.allMeshes(), false);
  for (const hit of hits) {
    const block = world.blockAtInstance(hit.object, hit.instanceId);
    if (!block) continue;
    const normal = hit.face ? hit.face.normal.clone() : new THREE.Vector3(0, 1, 0);
    return { ...block, normal };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* الشبكة                                                             */
/* ------------------------------------------------------------------ */
const ioFactory = window.io;
let socket = null;
let myId = null;
let myName = 'لاعب';
let connected = false;

const remotes = new Map();

function makeLabel(text) {
  const cnv = document.createElement('canvas');
  cnv.width = 256;
  cnv.height = 64;
  const ctx = cnv.getContext('2d');
  ctx.fillStyle = 'rgba(8,14,22,0.72)';
  ctx.fillRect(0, 0, 256, 64);
  ctx.font = 'bold 34px "Segoe UI", Tahoma, sans-serif';
  ctx.fillStyle = '#eaf3ff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text.slice(0, 14), 128, 34);
  const tex = new THREE.CanvasTexture(cnv);
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false })
  );
  sprite.scale.set(1.9, 0.48, 1);
  sprite.position.y = 2.3;
  return sprite;
}

function ensureRemote(id, name) {
  if (!id || id === myId) return null;
  let r = remotes.get(id);
  if (!r) {
    const group = new THREE.Group();
    const hue = (hashString(id) % 360) / 360;
    const color = new THREE.Color().setHSL(hue, 0.55, 0.55);
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.62, 1.15, 0.4),
      new THREE.MeshLambertMaterial({ color })
    );
    body.position.y = 0.95;
    const head = new THREE.Mesh(
      new THREE.BoxGeometry(0.46, 0.46, 0.46),
      new THREE.MeshLambertMaterial({ color: 0xf0c9a0 })
    );
    head.position.y = 1.78;
    const legs = new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 0.62, 0.36),
      new THREE.MeshLambertMaterial({ color: 0x2b3a4d })
    );
    legs.position.y = 0.31;
    group.add(body, head, legs, makeLabel(name || 'لاعب'));
    group.position.set(0, spawnY + 6, 0);
    scene.add(group);
    r = { group, target: group.position.clone(), yaw: 0 };
    remotes.set(id, r);
  }
  return r;
}

function removeRemote(id) {
  const r = remotes.get(id);
  if (!r) return;
  scene.remove(r.group);
  r.group.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      if (o.material.map) o.material.map.dispose();
      o.material.dispose();
    }
  });
  remotes.delete(id);
}

function updateRemotes(dt) {
  const k = Math.min(1, dt * 10);
  for (const r of remotes.values()) {
    r.group.position.lerp(r.target, k);
    r.group.rotation.y += (r.yaw - r.group.rotation.y) * k;
  }
}

function applyRemoteBlock(msg) {
  if (msg.action === 'remove') world.remove(msg.x, msg.y, msg.z);
  else world.set(msg.x, msg.y, msg.z, msg.blockType || 'dirt');
}

/* ------------------------------------------------------------------ */
/* واجهة اللعب                                                        */
/* ------------------------------------------------------------------ */
const hud = document.getElementById('hud');
const chatLog = document.getElementById('chatLog');
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');
const playerListEl = document.getElementById('playerList');
const hotbarEl = document.getElementById('hotbar');
const lockedEl = document.getElementById('locked');

const knownPlayers = new Map();

function renderPlayers() {
  const names = [...knownPlayers.values()];
  playerListEl.innerHTML = names.length
    ? names.map((n) => `• ${escapeHtml(n)}`).join('<br />')
    : '—';
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function addChat(html, cls) {
  const el = document.createElement('div');
  el.className = `msg${cls ? ' ' + cls : ''}`;
  el.innerHTML = html;
  chatLog.appendChild(el);
  while (chatLog.children.length > 8) chatLog.removeChild(chatLog.firstChild);
}

function buildHotbar() {
  hotbarEl.innerHTML = '';
  BLOCK_TYPES.forEach((type, i) => {
    const slot = document.createElement('div');
    slot.className = `slot${type === selectedType ? ' active' : ''}`;
    slot.dataset.type = type;
    slot.innerHTML = `<div class="sw" style="background:#${BLOCK_COLORS[type].toString(16).padStart(6, '0')}"></div><div>${i + 1}</div>`;
    slot.title = BLOCK_LABELS[type];
    bindTap(slot, () => selectType(type));
    hotbarEl.appendChild(slot);
  });
}

function selectType(type) {
  selectedType = type;
  [...hotbarEl.children].forEach((el) => {
    el.classList.toggle('active', el.dataset.type === type);
  });
}

/* ------------------------------------------------------------------ */
/* تحكم اللمس (الجوال)                                                */
/* ------------------------------------------------------------------ */
const touchEl = document.getElementById('touch');
const stickEl = document.getElementById('stick');
const knobEl = document.getElementById('stickKnob');
const chatBtn = document.getElementById('chatBtn');

if (WANT_TOUCH_UI) document.body.classList.add('touch');

const STICK_RADIUS = 46;
let stickPointer = null;

function stickMax() {
  const r = stickEl.getBoundingClientRect();
  return (r.width || 124) * (STICK_RADIUS / 124);
}

function applyStick(clientX, clientY) {
  const r = stickEl.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const max = stickMax() || 1;
  let dx = clientX - cx;
  let dy = clientY - cy;
  const dist = Math.hypot(dx, dy) || 1;
  if (dist > max) {
    dx = (dx / dist) * max;
    dy = (dy / dist) * max;
  }
  knobEl.style.transform = `translate(${dx}px, ${dy}px)`;
  moveInput.x = Math.max(-1, Math.min(1, dx / max));
  moveInput.y = Math.max(-1, Math.min(1, -dy / max));
}

function resetStick() {
  stickPointer = null;
  knobEl.style.transform = 'translate(0px, 0px)';
  moveInput.x = 0;
  moveInput.y = 0;
}

stickEl.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  stickPointer = e.pointerId;
  if (stickEl.setPointerCapture) stickEl.setPointerCapture(e.pointerId);
  applyStick(e.clientX, e.clientY);
});
stickEl.addEventListener('pointermove', (e) => {
  if (stickPointer !== e.pointerId) return;
  e.preventDefault();
  applyStick(e.clientX, e.clientY);
});
['pointerup', 'pointercancel'].forEach((ev) =>
  stickEl.addEventListener(ev, (e) => {
    if (stickPointer === e.pointerId) resetStick();
  })
);

/* النظر بالسحب على الشاشة (لمس فقط) */
let lookId = null;
let lookX = 0;
let lookY = 0;

canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch' || !connected) return;
  lookId = e.pointerId;
  lookX = e.clientX;
  lookY = e.clientY;
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'touch' || lookId !== e.pointerId) return;
  const dx = e.clientX - lookX;
  const dy = e.clientY - lookY;
  lookX = e.clientX;
  lookY = e.clientY;
  player.yaw -= dx * 0.005;
  player.pitch -= dy * 0.005;
  const limit = Math.PI / 2 - 0.02;
  player.pitch = Math.max(-limit, Math.min(limit, player.pitch));
});
['pointerup', 'pointercancel'].forEach((ev) =>
  canvas.addEventListener(ev, (e) => {
    if (lookId === e.pointerId) lookId = null;
  })
);

/* أزرار اللمس — تعمل باللمس والماوس مع ردّ فعل مرئي فوري */
let lastHintAt = 0;

function reachHint(text) {
  const now = Date.now();
  if (now - lastHintAt < 2200) return;
  lastHintAt = now;
  addChat(text, 'sys');
}

function flashButton(btn, ms) {
  btn.classList.add('on');
  setTimeout(() => btn.classList.remove('on'), ms || 140);
}

function runTouchAction(btn, kind) {
  if (kind !== 'fly') flashButton(btn);
  if (kind === 'jump') {
    jumpQueued = true;
    return;
  }
  if (kind === 'break') return breakBlock();
  if (kind === 'place') return placeBlock();
  if (kind === 'fly') {
    player.fly = !player.fly;
    player.vel.set(0, 0, 0);
    btn.classList.toggle('on', player.fly);
    addChat(player.fly ? 'وضع الطيران مُفعّل' : 'وضع الطيران مُطفأ', 'sys');
  }
}

function bindTap(el, handler) {
  let last = 0;
  const fire = (e) => {
    if (e && e.cancelable) e.preventDefault();
    const now = Date.now();
    if (now - last < 90) return; // نفس اللمسة تصل من أكثر من حدث
    last = now;
    handler();
  };
  el.addEventListener('pointerdown', fire, { passive: false });
  el.addEventListener('touchstart', fire, { passive: false });
  if (!window.PointerEvent) el.addEventListener('click', fire);
}

document.querySelectorAll('#touchPad button').forEach((btn) => {
  const kind = btn.dataset.touch;
  bindTap(btn, () => runTouchAction(btn, kind));
});

if (chatBtn) {
  bindTap(chatBtn, () => {
    flashButton(chatBtn, 120);
    chatForm.classList.add('open');
    chatInput.focus();
  });
}

/* ------------------------------------------------------------------ */
/* المدخلات                                                           */
/* ------------------------------------------------------------------ */
window.addEventListener('keydown', (e) => {
  if (document.activeElement === chatInput) return;

  if (e.code === 'KeyT') {
    e.preventDefault();
    chatForm.classList.add('open');
    chatInput.focus();
    return;
  }
  if (e.code === 'KeyF') {
    player.fly = !player.fly;
    player.vel.set(0, 0, 0);
    addChat(player.fly ? 'وضع الطيران مُفعّل' : 'وضع الطيران مُطفأ', 'sys');
    return;
  }
  if (e.code.startsWith('Digit')) {
    const idx = Number(e.code.slice(5)) - 1;
    if (BLOCK_TYPES[idx]) selectType(BLOCK_TYPES[idx]);
    return;
  }
  keys.add(e.code);
  if (e.code === 'Space') e.preventDefault();
});

window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const text = chatInput.value.trim();
    chatInput.value = '';
    chatForm.classList.remove('open');
    if (text && socket && connected) socket.emit('game:data', { type: 'chat', text });
    canvas.focus();
  } else if (e.key === 'Escape') {
    chatInput.value = '';
    chatForm.classList.remove('open');
  }
});

document.addEventListener('contextmenu', (e) => e.preventDefault());

document.addEventListener('pointerlockchange', () => {
  if (WANT_TOUCH_UI) {
    pointerLocked = false;
    lockedEl.classList.remove('show');
    return;
  }
  pointerLocked = document.pointerLockElement === canvas;
  lockedEl.classList.toggle('show', !pointerLocked && connected);
});

function breakBlock() {
  if (!connected) return;
  const hit = pick();
  if (!hit) {
    reachHint('لا يوجد بلوك أمامك — وجّه المؤشر إلى بلوك قريب ثم اضغط كسر');
    return;
  }
  world.remove(hit.x, hit.y, hit.z);
  socket.emit('game:data', { type: 'block', action: 'remove', x: hit.x, y: hit.y, z: hit.z });
}

function placeBlock() {
  if (!connected) return;
  const hit = pick();
  if (!hit) {
    reachHint('لا يوجد مكان للبناء — وجّه المؤشر إلى بلوك قريب');
    return;
  }
  const tx = hit.x + Math.round(hit.normal.x);
  const ty = hit.y + Math.round(hit.normal.y);
  const tz = hit.z + Math.round(hit.normal.z);
  if (ty < 0 || ty > MAX_HEIGHT) {
    reachHint('لا يمكن البناء خارج حدود العالم');
    return;
  }
  if (world.get(tx, ty, tz)) {
    reachHint('هذا المكان مشغول ببلوك آخر');
    return;
  }
  // لا تبنِ داخل جسم اللاعب
  const px = player.pos.x;
  const py = player.pos.y;
  const pz = player.pos.z;
  const inside =
    tx + 1 > px - HALF_W && tx < px + HALF_W &&
    ty + 1 > py && ty < py + BODY_H &&
    tz + 1 > pz - HALF_W && tz < pz + HALF_W;
  if (inside) return;

  world.set(tx, ty, tz, selectedType);
  socket.emit('game:data', {
    type: 'block',
    action: 'place',
    x: tx,
    y: ty,
    z: tz,
    blockType: selectedType
  });
}

canvas.addEventListener('mousedown', (e) => {
  if (!connected) return;
  if (!pointerLocked && !WANT_TOUCH_UI) {
    canvas.requestPointerLock();
    return;
  }
  if (e.button === 0) breakBlock();
  else if (e.button === 2) placeBlock();
});

canvas.addEventListener('mousemove', (e) => {
  if (!pointerLocked) return;
  player.yaw -= e.movementX * 0.0025;
  player.pitch -= e.movementY * 0.0025;
  const limit = Math.PI / 2 - 0.02;
  player.pitch = Math.max(-limit, Math.min(limit, player.pitch));
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

/* ------------------------------------------------------------------ */
/* الاتصال                                                            */
/* ------------------------------------------------------------------ */
const menu = document.getElementById('menu');
const menuError = document.getElementById('menuError');
const menuStatus = document.getElementById('menuStatus');
const usernameInput = document.getElementById('username');
const passwordInput = document.getElementById('password');

function showError(msg) {
  menuError.textContent = msg || '';
}

document.querySelectorAll('button[data-mode]').forEach((btn) => {
  btn.addEventListener('click', () => startGame(btn.dataset.mode));
});

[usernameInput, passwordInput].forEach((el) => {
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') startGame('login');
  });
});

function startGame(mode) {
  showError('');
  if (!ioFactory) {
    showError('تعذر تحميل مكتبة الاتصال بالسيرفر');
    return;
  }
  const username = usernameInput.value.trim();
  const password = passwordInput.value;

  if (mode !== 'guest') {
    if (!username) return showError('اكتب اسم المستخدم أولاً');
    if (mode === 'register' && password.length < 8) return showError('كلمة المرور 8 أحرف على الأقل');
    if (mode === 'login' && !password) return showError('اكتب كلمة المرور');
  }

  document.querySelectorAll('button[data-mode]').forEach((b) => (b.disabled = true));
  menuStatus.textContent = 'جارٍ الاتصال بالسيرفر…';

  socket = ioFactory({
    auth: { username, password, mode },
    transports: ['websocket', 'polling']
  });

  socket.on('connect', () => {
    connected = true;
    myId = socket.id;
    myName = username || 'ضيف';
    menu.classList.add('hidden');
    hud.classList.remove('hidden');
    menuStatus.textContent = '';
    buildHotbar();
    addChat(`مرحباً <b>${escapeHtml(myName)}</b> — أنت الآن في العالم`, 'sys');
    socket.emit('game:data', { type: 'hello' });
    socket.emit('game:data', { type: 'snapshotRequest' });
    if (WANT_TOUCH_UI) {
      touchEl.classList.remove('hidden');
      lockedEl.classList.remove('show');
    } else {
      canvas.requestPointerLock();
    }
  });

  socket.on('connect_error', (err) => {
    connected = false;
    menuStatus.textContent = '';
    showError(err && err.message ? err.message : 'تعذر الاتصال بالسيرفر');
    document.querySelectorAll('button[data-mode]').forEach((b) => (b.disabled = false));
    if (socket) socket.close();
  });

  socket.on('disconnect', () => {
    connected = false;
    lockedEl.classList.remove('show');
    addChat('انقطع الاتصال بالسيرفر', 'sys');
  });

  socket.on('game:data', (msg) => {
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'welcome': {
        knownPlayers.clear();
        for (const p of msg.players || []) {
          knownPlayers.set(p.id, p.name);
          ensureRemote(p.id, p.name);
        }
        renderPlayers();
        break;
      }
      case 'snapshot': {
        for (const [x, y, z, type] of msg.edits || []) {
          if (type) world.set(x, y, z, type);
          else world.remove(x, y, z);
        }
        break;
      }
      case 'block': {
        applyRemoteBlock(msg);
        break;
      }
      case 'pos': {
        const r = ensureRemote(msg.id, msg.name);
        if (r) {
          r.target.set(msg.x, msg.y, msg.z);
          r.yaw = msg.yaw || 0;
        }
        break;
      }
      case 'join': {
        knownPlayers.set(msg.id, msg.name);
        ensureRemote(msg.id, msg.name);
        renderPlayers();
        addChat(`${escapeHtml(msg.name)} انضم إلى العالم`, 'sys');
        break;
      }
      case 'leave': {
        knownPlayers.delete(msg.id);
        removeRemote(msg.id);
        renderPlayers();
        addChat(`${escapeHtml(msg.name)} خرج من العالم`, 'sys');
        break;
      }
      case 'hello': {
        if (msg.id !== myId) addChat(`${escapeHtml(msg.name)} يحيّيك 👋`, 'sys');
        break;
      }
      case 'chat': {
        addChat(`<b>${escapeHtml(msg.name)}:</b> ${escapeHtml(msg.text)}`);
        break;
      }
      default:
        break;
    }
  });
}

/* ------------------------------------------------------------------ */
/* حلقة الرسم                                                          */
/* ------------------------------------------------------------------ */
let lastTime = performance.now();
let lastSend = 0;
let started = false;

function animate() {
  requestAnimationFrame(animate);
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  if (connected) {
    updatePlayer(dt);
    updateRemotes(dt);

    const hit = pick();
    if (hit) {
      highlight.visible = true;
      highlight.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
    } else {
      highlight.visible = false;
    }

    if (now - lastSend > 90) {
      lastSend = now;
      socket.emit('game:data', {
        type: 'pos',
        x: +player.pos.x.toFixed(3),
        y: +player.pos.y.toFixed(3),
        z: +player.pos.z.toFixed(3),
        yaw: +player.yaw.toFixed(3),
        pitch: +player.pitch.toFixed(3)
      });
    }
  }

  renderer.render(scene, camera);
}

function boot() {
  if (started) return;
  started = true;
  camera.position.set(player.pos.x, player.pos.y + EYE_H, player.pos.z);
  renderer.render(scene, camera);
  animate();
}

boot();

// إتاحة الحالة للتحقق الآلي
window.__mukaabati = {
  get connected() {
    return connected;
  },
  get blocks() {
    return world.blocks.size;
  },
  get players() {
    return remotes.size;
  },
  get position() {
    return { x: player.pos.x, y: player.pos.y, z: player.pos.z };
  },
  get selectedType() {
    return selectedType;
  },
  get touchUI() {
    return WANT_TOUCH_UI;
  },
  get move() {
    return { x: moveInput.x, y: moveInput.y };
  },
  get menuHidden() {
    return menu.classList.contains('hidden');
  },
  selectType,
  breakBlock,
  placeBlock,
  setLook(yaw, pitch) {
    player.yaw = yaw;
    player.pitch = pitch;
  }
};
