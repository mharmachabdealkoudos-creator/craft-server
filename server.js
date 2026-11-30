'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const bcrypt = require('bcryptjs');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const USERS_FILE = path.join(ROOT, 'users.json');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  maxHttpBufferSize: 1e5,
  pingTimeout: 20000
});

/* ------------------------------------------------------------------ */
/* الحسابات — تُحفظ في ملف محلي (بدون قرص دائم على الخطة المجانية)      */
/* ------------------------------------------------------------------ */
let users = {};
try {
  if (fs.existsSync(USERS_FILE)) {
    users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8') || '{}');
  }
} catch (_) {
  users = {};
}
function saveUsers() {
  try {
    fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
  } catch (_) {}
}

/* تخزين تعديلات البلوكات في الذاكرة لمزامنتها مع الداخلين الجدد */
const worldEdits = new Map(); // key "x,y,z" -> blockType | null

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */
app.disable('x-powered-by');
app.use(express.static(PUBLIC_DIR, { maxAge: '1h', index: false }));
app.use(
  '/vendor/three',
  express.static(path.join(ROOT, 'node_modules', 'three', 'build'), { maxAge: '1d' })
);

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    online: io.engine.clientsCount,
    edits: worldEdits.size,
    accounts: Object.keys(users).length
  });
});

app.get('/', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

/* ------------------------------------------------------------------ */
/* المصادقة عبر Socket.IO                                              */
/* ------------------------------------------------------------------ */
io.use(async (socket, next) => {
  try {
    const { username, password, mode } = socket.handshake.auth || {};

    if (mode === 'guest') {
      socket.data.username =
        typeof username === 'string' && username.trim()
          ? username.trim().slice(0, 16)
          : 'ضيف';
      socket.data.guest = true;
      return next();
    }

    if (typeof username !== 'string' || !/^[a-zA-Z0-9_]{3,16}$/.test(username.trim())) {
      return next(new Error('اسم المستخدم غير صالح'));
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 72) {
      return next(new Error('كلمة المرور غير صالحة'));
    }

    const cleanUser = username.trim();

    if (mode === 'register') {
      if (users[cleanUser]) {
        return next(new Error('اسم المستخدم مسجل مسبقاً'));
      }
      users[cleanUser] = await bcrypt.hash(password, 10);
      saveUsers();
      socket.data.username = cleanUser;
      return next();
    }

    if (mode === 'login') {
      const hash = users[cleanUser];
      if (!hash) return next(new Error('الحساب غير موجود'));
      const ok = await bcrypt.compare(password, hash);
      if (!ok) return next(new Error('كلمة المرور غير صحيحة'));
      socket.data.username = cleanUser;
      return next();
    }

    return next(new Error('وضع دخول غير معروف'));
  } catch (err) {
    return next(new Error('خطأ في التحقق من الحساب'));
  }
});

const players = new Map(); // socket.id -> { name, guest }

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

io.on('connection', (socket) => {
  const name = socket.data.username || 'لاعب';
  players.set(socket.id, { name, guest: !!socket.data.guest });

  socket.emit('game:data', {
    type: 'welcome',
    id: socket.id,
    name,
    players: [...players.entries()].map(([id, p]) => ({ id, name: p.name }))
  });
  socket.broadcast.emit('game:data', { type: 'join', id: socket.id, name });

  let budget = 240;
  const refill = setInterval(() => {
    budget = 240;
  }, 1000);

  socket.on('game:data', (data) => {
    if (!data || typeof data !== 'object') return;
    if (budget-- <= 0) return;

    if (data.type === 'snapshotRequest') {
      const edits = [];
      for (const [k, blockType] of worldEdits.entries()) {
        const [x, y, z] = k.split(',').map(Number);
        edits.push([x, y, z, blockType]);
      }
      socket.emit('game:data', { type: 'snapshot', edits });
      return;
    }

    if (data.type === 'block') {
      const x = num(data.x);
      const y = num(data.y);
      const z = num(data.z);
      if (x === null || y === null || z === null) return;
      if (Math.abs(x) > 128 || Math.abs(z) > 128 || y < 0 || y > 128) return;

      const removing = data.action === 'remove';
      const blockType = removing ? null : cleanText(data.blockType, 16) || 'dirt';
      const k = `${x},${y},${z}`;

      worldEdits.set(k, blockType);
      socket.broadcast.emit('game:data', {
        type: 'block',
        id: socket.id,
        name,
        x,
        y,
        z,
        action: removing ? 'remove' : 'place',
        blockType: blockType || undefined
      });
      return;
    }

    if (data.type === 'pos') {
      const x = Number(data.x);
      const y = Number(data.y);
      const z = Number(data.z);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
      socket.broadcast.emit('game:data', {
        type: 'pos',
        id: socket.id,
        name,
        x,
        y,
        z,
        yaw: Number.isFinite(Number(data.yaw)) ? Number(data.yaw) : 0,
        pitch: Number.isFinite(Number(data.pitch)) ? Number(data.pitch) : 0
      });
      return;
    }

    if (data.type === 'chat') {
      const text = cleanText(data.text, 200);
      if (!text) return;
      io.emit('game:data', { type: 'chat', id: socket.id, name, text });
      return;
    }

    if (data.type === 'hello') {
      io.emit('game:data', { type: 'hello', id: socket.id, name });
    }
  });

  socket.on('disconnect', () => {
    clearInterval(refill);
    players.delete(socket.id);
    io.emit('game:data', { type: 'leave', id: socket.id, name });
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Mukaabati Craft server listening on port ${PORT}`);
});
