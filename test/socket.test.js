'use strict';

/**
 * فحص وظيفي لسيرفر مكعباتي كرافت:
 * انضمام لاعبين، مزامنة تعديلات البلوكات، الدردشة، والمصادقة.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { io } = require('socket.io-client');

const PORT = 3457;
const BASE = `http://127.0.0.1:${PORT}`;
let child;

function startServer() {
  return new Promise((resolve, reject) => {
    child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: { ...process.env, PORT: String(PORT) },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const timer = setTimeout(() => reject(new Error('server start timeout')), 15000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('listening on port')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (chunk) => {
      clearTimeout(timer);
      reject(new Error(`server error: ${chunk}`));
    });
  });
}

function connect(auth) {
  return new Promise((resolve, reject) => {
    const socket = io(BASE, { auth, transports: ['websocket'], reconnection: false });
    // تجميع كل الرسائل من لحظة الاتصال لتفادي سباق وصول welcome قبل المستمع
    socket.received = [];
    socket.on('game:data', (data) => socket.received.push(data));
    const timer = setTimeout(() => reject(new Error('connect timeout')), 8000);
    socket.on('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.on('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

/** ينتظر أول رسالة game:data تحقق الشرط (يفحص ما وصل مسبقاً أولاً). */
function waitFor(socket, predicate, label, timeout = 6000) {
  const bufferedIndex = socket.received.findIndex(predicate);
  if (bufferedIndex !== -1) {
    const [found] = socket.received.splice(bufferedIndex, 1);
    return Promise.resolve(found);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('game:data', handler);
      reject(new Error(`timeout waiting for ${label}`));
    }, timeout);
    function handler(data) {
      if (!predicate(data)) return;
      clearTimeout(timer);
      socket.off('game:data', handler);
      resolve(data);
    }
    socket.on('game:data', handler);
  });
}

const closeAll = (sockets) => sockets.forEach((s) => s.connected && s.close());

before(startServer);

after(() => {
  if (child) child.kill('SIGKILL');
});

test('لاعب ضيف ينضم ويستقبل welcome مع قائمة اللاعبين', async () => {
  const a = await connect({ username: 'Tester1', mode: 'guest' });
  try {
    const welcome = await waitFor(a, (d) => d.type === 'welcome', 'welcome');
    assert.equal(welcome.name, 'Tester1');
    assert.ok(Array.isArray(welcome.players), 'players should be an array');
    assert.ok(welcome.players.some((p) => p.name === 'Tester1'));
  } finally {
    closeAll([a]);
  }
});

test('لاعب ثانٍ يرى الأول في قائمة اللاعبين ويستقبل تعديل البلوك', async () => {
  const a = await connect({ username: 'Builder_A', mode: 'guest' });
  const b = await connect({ username: 'Builder_B', mode: 'guest' });
  try {
    await waitFor(a, (d) => d.type === 'welcome', 'welcome A');
    const welcomeB = await waitFor(b, (d) => d.type === 'welcome', 'welcome B');
    assert.ok(
      welcomeB.players.some((p) => p.name === 'Builder_A'),
      'اللاعب الثاني يجب أن يرى الأول في قائمة اللاعبين'
    );
    const joinB = await waitFor(a, (d) => d.type === 'join' && d.name === 'Builder_B', 'join B');
    assert.equal(joinB.name, 'Builder_B');

    const placed = waitFor(b, (d) => d.type === 'block' && d.y === 42, 'block broadcast');
    a.emit('game:data', { type: 'block', x: 3, y: 42, z: -7, action: 'place', blockType: 'stone' });
    const block = await placed;
    assert.equal(block.x, 3);
    assert.equal(block.z, -7);
    assert.equal(block.action, 'place');
    assert.equal(block.blockType, 'stone');

    // الدخول الجديد يستقبل التعديل عبر snapshot
    const c = await connect({ username: 'Late_Joiner', mode: 'guest' });
    try {
      const snap = waitFor(c, (d) => d.type === 'snapshot', 'snapshot');
      c.emit('game:data', { type: 'snapshotRequest' });
      const { edits } = await snap;
      assert.ok(
        edits.some(([x, y, z, type]) => x === 3 && y === 42 && z === -7 && type === 'stone'),
        'snapshot should contain the placed block'
      );
    } finally {
      closeAll([c]);
    }
  } finally {
    closeAll([a, b]);
  }
});

test('تكسير البلوك يُبَث كإزالة، والدردشة تصل للجميع', async () => {
  const a = await connect({ username: 'Chat_A', mode: 'guest' });
  const b = await connect({ username: 'Chat_B', mode: 'guest' });
  try {
    const removed = waitFor(b, (d) => d.type === 'block' && d.action === 'remove', 'remove broadcast');
    a.emit('game:data', { type: 'block', x: 3, y: 42, z: -7, action: 'remove' });
    const block = await removed;
    assert.equal(block.action, 'remove');
    assert.equal(block.blockType, undefined);

    const chatOnA = waitFor(a, (d) => d.type === 'chat' && d.text === 'مرحبا بالجميع', 'chat A');
    const chatOnB = waitFor(b, (d) => d.type === 'chat' && d.text === 'مرحبا بالجميع', 'chat B');
    a.emit('game:data', { type: 'chat', text: 'مرحبا بالجميع' });
    const [onA, onB] = await Promise.all([chatOnA, chatOnB]);
    assert.equal(onA.name, 'Chat_A');
    assert.equal(onB.name, 'Chat_A');
  } finally {
    closeAll([a, b]);
  }
});

test('رفض اسم مستخدم غير صالح في وضع الدخول', async () => {
  await assert.rejects(
    () => connect({ username: 'a b', password: '12345678', mode: 'login' }),
    /اسم المستخدم غير صالح/
  );
});

test('إنشاء حساب ثم دخول بكلمة المرور الصحيحة ورفض الخاطئة', async () => {
  const user = `Player${Date.now() % 100000}`;
  const reg = await connect({ username: user, password: 'secret12345', mode: 'register' });
  closeAll([reg]);

  const login = await connect({ username: user, password: 'secret12345', mode: 'login' });
  try {
    const welcome = await waitFor(login, (d) => d.type === 'welcome', 'welcome login');
    assert.equal(welcome.name, user);
  } finally {
    closeAll([login]);
  }

  await assert.rejects(
    () => connect({ username: user, password: 'wrongpass123', mode: 'login' }),
    /كلمة المرور غير صحيحة/
  );
});
