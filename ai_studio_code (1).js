const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const bcrypt = require('bcryptjs');

const PORT = Number(process.env.PORT) || 3000;
const USERS_FILE = path.join(__dirname, 'users.json');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

// تحميل وحفظ الحسابات (مؤقت على الاستضافات المجانية بدون قرص دائم)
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

// تخزين تعديلات البلوكات في الذاكرة لمزامنتها مع الداخلين الجدد
const worldEdits = new Map(); // key "x,y,z" -> blockType | null

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  next();
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    online: io.engine.clientsCount
  });
});

app.get('/', (req, res) => {
  const gamePath = path.join(__dirname, 'game.html');
  if (fs.existsSync(gamePath)) {
    res.sendFile(gamePath);
  } else {
    res.send('Mukaabati Craft Server is running.');
  }
});

io.use(async (socket, next) => {
  try {
    const { username, password, mode } = socket.handshake.auth || {};
    if (mode === 'guest') {
      socket.data.username = (typeof username === 'string' && username.trim()) ? username.trim().slice(0, 16) : 'ضيف';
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

io.on('connection', (socket) => {
  socket.on('game:data', (data) => {
    if (!data || typeof data !== 'object') return;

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
      const x = Number(data.x), y = Number(data.y), z = Number(data.z);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        const k = `${x},${y},${z}`;
        worldEdits.set(k, data.action === 'remove' ? null : (data.blockType || 'dirt'));
      }
    }

    if (data.type === 'pos' || data.type === 'block' || data.type === 'chat' || data.type === 'hello') {
      socket.broadcast.emit('game:data', {
        ...data,
        id: socket.id,
        name: socket.data.username || data.name || 'لاعب'
      });
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Mukaabati server listening on port ${PORT}`);
});