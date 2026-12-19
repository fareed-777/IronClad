require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const initSqlJs = require('sql.js');
const { Pool } = require('pg');

const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-in-production';
const DATABASE_URL = process.env.DATABASE_URL || '';
const ADMIN_USERNAMES = new Set(
  (process.env.ADMIN_USERNAMES || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean)
);
function isAdminUsername(username) {
  return Boolean(username && ADMIN_USERNAMES.has(String(username).trim().toLowerCase()));
}
const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'ironclad.db');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1d' }));

let usePg = Boolean(DATABASE_URL);
let pgPool = null;
let sqliteDb = null;

function persistSqlite() {
  if (!sqliteDb) return;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const data = sqliteDb.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

// converts ? placeholders to $1, $2, ... when running against Postgres
function toPgSql(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

async function queryAll(sql, params = []) {
  if (usePg) {
    const res = await pgPool.query(toPgSql(sql), params);
    return res.rows;
  }
  const stmt = sqliteDb.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

async function queryOne(sql, params = []) {
  const rows = await queryAll(sql, params);
  return rows[0] || null;
}

async function runSql(sql, params = []) {
  if (usePg) {
    await pgPool.query(toPgSql(sql), params);
    return;
  }
  sqliteDb.run(sql, params);
  persistSqlite();
}

async function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing authentication token.' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    await ensureDb();
    const dbUser = await queryOne('SELECT id, username, is_banned FROM users WHERE id = ?', [decoded.id]);
    if (!dbUser) return res.status(401).json({ error: 'Account no longer exists.' });
    if (Number(dbUser.is_banned) === 1) return res.status(403).json({ error: 'This account has been banned.' });
    req.user = { id: dbUser.id, username: dbUser.username };
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Session expired. Please log in again.' });
  }
}

function adminMiddleware(req, res, next) {
  if (!isAdminUsername(req.user?.username)) {
    return res.status(403).json({ error: 'Admin access required.' });
  }
  next();
}

async function initDatabase() {
  const schemaStatements = [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      badge_color TEXT DEFAULT 'bg-blue-500',
      bodyweight REAL DEFAULT 72,
      height_cm REAL DEFAULT 175,
      bmi REAL DEFAULT 23.5,
      gym_experience TEXT DEFAULT '3-6 months',
      training_split TEXT DEFAULT 'Push / Pull / Legs',
      bio TEXT DEFAULT '',
      avatar_url TEXT DEFAULT '',
      onboarding_done INTEGER DEFAULT 0,
      calorie_goal INTEGER DEFAULT 2600,
      protein_goal INTEGER DEFAULT 150,
      water_goal_ml INTEGER DEFAULT 3000,
      is_public INTEGER DEFAULT 1,
      is_banned INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS attendance (
      user_id TEXT NOT NULL,
      date TEXT NOT NULL,
      PRIMARY KEY (user_id, date)
    )`,
    `CREATE TABLE IF NOT EXISTS workouts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      date TEXT NOT NULL,
      exercise TEXT NOT NULL,
      kg REAL NOT NULL,
      reps INTEGER NOT NULL,
      sets INTEGER NOT NULL,
      notes TEXT DEFAULT ''
    )`,
    `CREATE TABLE IF NOT EXISTS meals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      date TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      calories INTEGER DEFAULT 0,
      protein INTEGER DEFAULT 0,
      carbs INTEGER DEFAULT 0,
      fats INTEGER DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS weight_logs (
      user_id TEXT NOT NULL,
      date TEXT NOT NULL,
      kg REAL NOT NULL,
      PRIMARY KEY (user_id, date)
    )`,
    `CREATE TABLE IF NOT EXISTS water_logs (
      user_id TEXT NOT NULL,
      date TEXT NOT NULL,
      ml INTEGER NOT NULL,
      PRIMARY KEY (user_id, date)
    )`,
    `CREATE TABLE IF NOT EXISTS pics (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      date TEXT NOT NULL,
      caption TEXT DEFAULT '',
      tag TEXT DEFAULT 'Pump Check',
      data_url TEXT NOT NULL,
      likes INTEGER DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      text TEXT NOT NULL,
      time TEXT NOT NULL,
      reactions TEXT DEFAULT '{}'
    )`,
    `CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      time TEXT NOT NULL,
      enabled INTEGER DEFAULT 1
    )`
  ];

  if (usePg) {
    pgPool = new Pool({
      connectionString: DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 5,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 8000
    });
    for (const stmt of schemaStatements) {
      await pgPool.query(stmt);
    }
    await pgPool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS is_banned INTEGER DEFAULT 0');
    const idxStatements = [
      'CREATE INDEX IF NOT EXISTS idx_workouts_user_id ON workouts(user_id)',
      'CREATE INDEX IF NOT EXISTS idx_meals_user_id ON meals(user_id)',
      'CREATE INDEX IF NOT EXISTS idx_pics_user_id ON pics(user_id)',
      'CREATE INDEX IF NOT EXISTS idx_reminders_user_id ON reminders(user_id)',
      'CREATE INDEX IF NOT EXISTS idx_attendance_user_id ON attendance(user_id)',
      'CREATE INDEX IF NOT EXISTS idx_weight_logs_user_id ON weight_logs(user_id)'
    ];
    for (const idxSql of idxStatements) {
      await pgPool.query(idxSql);
    }
    console.log('Connected to PostgreSQL cloud database.');
    return;
  }

  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    sqliteDb = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    sqliteDb = new SQL.Database();
  }
  for (const stmt of schemaStatements) {
    sqliteDb.run(stmt);
  }
  // upgrade older local sqlite files if columns are missing
  const cols = (await queryAll('PRAGMA table_info(users)')).map(c => c.name);
  const additions = [
    ['height_cm', 'REAL DEFAULT 175'],
    ['bmi', 'REAL DEFAULT 23.5'],
    ['gym_experience', "TEXT DEFAULT '3-6 months'"],
    ['training_split', "TEXT DEFAULT 'Push / Pull / Legs'"],
    ['bio', "TEXT DEFAULT ''"],
    ['avatar_url', "TEXT DEFAULT ''"],
    ['onboarding_done', 'INTEGER DEFAULT 0'],
    ['is_banned', 'INTEGER DEFAULT 0']
  ];
  for (const [name, def] of additions) {
    if (!cols.includes(name)) sqliteDb.run(`ALTER TABLE users ADD COLUMN ${name} ${def}`);
  }
  persistSqlite();
  console.log('Connected to local SQLite database (data/ironclad.db).');
}

let dbReadyPromise = null;
function ensureDb() {
  if (!dbReadyPromise) dbReadyPromise = initDatabase();
  return dbReadyPromise;
}

app.use('/api', async (req, res, next) => {
  try {
    await ensureDb();
    next();
  } catch (err) {
    res.status(500).json({ error: 'Database connection failed.' });
  }
});

  app.post('/api/auth/register', async (req, res) => {
    try {
      const { username, name, password } = req.body;
      if (!username || !name || !password || password.length < 4) {
        return res.status(400).json({ error: 'Username, name, and password (min 4 chars) are required.' });
      }
      const cleanUser = String(username).trim().toLowerCase();
      const existing = await queryOne('SELECT id FROM users WHERE username = ?', [cleanUser]);
      if (existing) return res.status(409).json({ error: 'That username is already taken.' });

      const id = 'u_' + Date.now();
      const hash = await bcrypt.hash(password, 10);
      await runSql(
        'INSERT INTO users (id, username, name, password_hash, onboarding_done) VALUES (?, ?, ?, ?, 0)',
        [id, cleanUser, String(name).trim(), hash]
      );
      const token = jwt.sign({ id, username: cleanUser }, JWT_SECRET, { expiresIn: '30d' });
      res.status(201).json({ token, userId: id });
    } catch (err) {
      res.status(500).json({ error: 'Registration failed.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      const { username, password } = req.body;
      const cleanUser = String(username || '').trim().toLowerCase();
      const user = await queryOne('SELECT * FROM users WHERE username = ?', [cleanUser]);
      if (!user) return res.status(401).json({ error: 'Invalid username or password.' });
      const ok = await bcrypt.compare(String(password || ''), user.password_hash);
      if (!ok) return res.status(401).json({ error: 'Invalid username or password.' });
      if (Number(user.is_banned) === 1) return res.status(403).json({ error: 'This account has been banned.' });
      const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '30d' });
      res.json({ token, userId: user.id });
    } catch (err) {
      res.status(500).json({ error: 'Login failed.' });
    }
  });

  app.put('/api/profile', authMiddleware, async (req, res) => {
    try {
      const {
        name, badgeColor, bodyweight, heightCm, bmi,
        gymExperience, trainingSplit, bio, avatarUrl,
        calorieGoal, proteinGoal, waterGoalMl
      } = req.body;

      const current = await queryOne('SELECT * FROM users WHERE id = ?', [req.user.id]);
      if (!current) return res.status(404).json({ error: 'User not found.' });

      const bw = Number(bodyweight) || current.bodyweight || 72;
      const ht = Number(heightCm) || current.height_cm || 175;
      const computedBmi = Number(bmi) || Number((bw / ((ht / 100) ** 2)).toFixed(1));

      await runSql(
        `UPDATE users SET
          name = ?, badge_color = ?, bodyweight = ?, height_cm = ?, bmi = ?,
          gym_experience = ?, training_split = ?, bio = ?, avatar_url = ?,
          calorie_goal = ?, protein_goal = ?, water_goal_ml = ?, onboarding_done = 1
         WHERE id = ?`,
        [
          name ? String(name).trim() : current.name,
          badgeColor || current.badge_color,
          bw,
          ht,
          computedBmi,
          gymExperience || current.gym_experience,
          trainingSplit || current.training_split,
          bio !== undefined ? String(bio).trim() : current.bio,
          avatarUrl !== undefined ? (String(avatarUrl).startsWith('data:image/') || avatarUrl === '' ? String(avatarUrl) : current.avatar_url) : current.avatar_url,
          Number(calorieGoal) || current.calorie_goal,
          Number(proteinGoal) || current.protein_goal,
          Number(waterGoalMl) || current.water_goal_ml,
          req.user.id
        ]
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: 'Failed to update profile.' });
    }
  });

  app.get('/api/state', authMiddleware, async (req, res) => {
    try {
      const meId = req.user.id;
      const [
        rawUsers,
        attendanceRows,
        rawWorkouts,
        rawMeals,
        rawWeights,
        rawWaters,
        rawChat,
        rawReminders
      ] = await Promise.all([
        queryAll(`
          SELECT id, username, name, badge_color, bodyweight, height_cm, bmi,
                 gym_experience, training_split, bio, avatar_url, onboarding_done,
                 calorie_goal, protein_goal, water_goal_ml, is_public
          FROM users
          WHERE COALESCE(is_banned, 0) = 0
        `),
        queryAll('SELECT user_id, date FROM attendance'),
        queryAll('SELECT id, user_id, date, exercise, kg, reps, sets, notes FROM workouts'),
        queryAll('SELECT id, user_id, date, name, type, calories, protein, carbs, fats FROM meals'),
        queryAll('SELECT user_id, date, kg FROM weight_logs'),
        queryAll('SELECT user_id, date, ml FROM water_logs WHERE user_id = ?', [meId]),
        queryAll('SELECT id, user_id, text, time, reactions FROM (SELECT id, user_id, text, time, reactions FROM chat_messages ORDER BY id DESC LIMIT 50) recent ORDER BY id ASC'),
        queryAll('SELECT id, user_id, category, title, time, enabled FROM reminders WHERE user_id = ?', [meId])
      ]);

      const publicUserIds = new Set(rawUsers.filter(u => u.is_public === 1 || u.id === meId).map(u => u.id));
      const attendanceMap = {};
      attendanceRows.forEach(a => {
        if (!attendanceMap[a.user_id]) attendanceMap[a.user_id] = [];
        attendanceMap[a.user_id].push(a.date);
      });

      const users = rawUsers.map(u => ({
        id: u.id,
        username: u.username,
        name: u.name,
        emoji: u.badge_color,
        bodyweight: u.bodyweight,
        heightCm: u.height_cm,
        bmi: u.bmi,
        gymExperience: u.gym_experience,
        trainingSplit: u.training_split,
        bio: u.bio,
        avatarUrl: u.avatar_url,
        onboardingDone: u.onboarding_done === 1,
        calorieGoal: u.calorie_goal,
        proteinGoal: u.protein_goal,
        waterGoalMl: u.water_goal_ml,
        isPublic: u.is_public === 1,
        attendanceDays: attendanceMap[u.id] || [],
        baseScore: 0
      }));

      const workouts = rawWorkouts
        .filter(w => publicUserIds.has(w.user_id))
        .map(w => ({ id: w.id, userId: w.user_id, date: w.date, exercise: w.exercise, kg: w.kg, reps: w.reps, sets: w.sets, notes: w.notes }));

      const meals = rawMeals
        .filter(m => publicUserIds.has(m.user_id))
        .map(m => ({ id: m.id, userId: m.user_id, date: m.date, name: m.name, type: m.type, calories: m.calories, protein: m.protein, carbs: m.carbs, fats: m.fats }));

      const weightLogs = {};
      rawWeights.forEach(r => {
        if (publicUserIds.has(r.user_id)) weightLogs[`${r.user_id}_${r.date}`] = r.kg;
      });

      const waterLogs = {};
      rawWaters.forEach(r => {
        waterLogs[`${r.user_id}_${r.date}`] = r.ml;
      });

      const chat = rawChat.map(c => ({
        id: c.id, userId: c.user_id, text: c.text, time: c.time, reactions: JSON.parse(c.reactions || '{}')
      }));

      const reminders = rawReminders.map(r => ({
        id: r.id, userId: r.user_id, category: r.category, title: r.title, time: r.time, enabled: r.enabled === 1
      }));

      res.json({ activeUserId: meId, meIsAdmin: isAdminUsername(req.user.username), users, workouts, meals, weightLogs, waterLogs, chat, reminders });
    } catch (err) {
      res.status(500).json({ error: 'Failed to load state.' });
    }
  });

  app.get('/api/pics', authMiddleware, async (req, res) => {
    try {
      const rows = await queryAll(`
        SELECT p.id, p.user_id, p.date, p.caption, p.tag, p.data_url, p.likes
        FROM pics p
        JOIN users u ON u.id = p.user_id
        WHERE COALESCE(u.is_banned, 0) = 0
        ORDER BY p.id DESC
      `);
      res.json({
        pics: rows.map(p => ({
          id: p.id, userId: p.user_id, date: p.date, caption: p.caption, tag: p.tag, dataUrl: p.data_url, likes: p.likes
        }))
      });
    } catch (err) {
      res.status(500).json({ error: 'Failed to load photos.' });
    }
  });

  app.post('/api/workouts', authMiddleware, async (req, res) => {
    const { date, exercise, kg, reps, sets, notes } = req.body;
    const id = 'w_' + Date.now();
    await runSql('INSERT INTO workouts (id, user_id, date, exercise, kg, reps, sets, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, req.user.id, date, exercise, Number(kg), Number(reps), Number(sets), notes || '']);
    await runSql('INSERT INTO attendance (user_id, date) VALUES (?, ?) ON CONFLICT (user_id, date) DO NOTHING',
      [req.user.id, date]);
    res.status(201).json({ id });
  });

  app.delete('/api/workouts/:id', authMiddleware, async (req, res) => {
    await runSql('DELETE FROM workouts WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    res.json({ ok: true });
  });

  app.post('/api/attendance/checkin', authMiddleware, async (req, res) => {
    const { date } = req.body;
    await runSql('INSERT INTO attendance (user_id, date) VALUES (?, ?) ON CONFLICT (user_id, date) DO NOTHING',
      [req.user.id, date]);
    res.json({ ok: true });
  });

  app.post('/api/meals', authMiddleware, async (req, res) => {
    const { date, name, type, calories, protein, carbs, fats } = req.body;
    const id = 'm_' + Date.now();
    await runSql('INSERT INTO meals (id, user_id, date, name, type, calories, protein, carbs, fats) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, req.user.id, date, name, type, Number(calories) || 0, Number(protein) || 0, Number(carbs) || 0, Number(fats) || 0]);
    res.status(201).json({ id });
  });

  app.delete('/api/meals/:id', authMiddleware, async (req, res) => {
    await runSql('DELETE FROM meals WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    res.json({ ok: true });
  });

  app.post('/api/bodyweight', authMiddleware, async (req, res) => {
    const { date, kg } = req.body;
    await runSql('UPDATE users SET bodyweight = ? WHERE id = ?', [Number(kg), req.user.id]);
    await runSql(
      'INSERT INTO weight_logs (user_id, date, kg) VALUES (?, ?, ?) ON CONFLICT (user_id, date) DO UPDATE SET kg = EXCLUDED.kg',
      [req.user.id, date, Number(kg)]
    );
    res.json({ ok: true });
  });

  app.post('/api/water', authMiddleware, async (req, res) => {
    const { date, ml } = req.body;
    await runSql(
      'INSERT INTO water_logs (user_id, date, ml) VALUES (?, ?, ?) ON CONFLICT (user_id, date) DO UPDATE SET ml = EXCLUDED.ml',
      [req.user.id, date, Number(ml) || 0]
    );
    res.json({ ok: true });
  });

  app.patch('/api/privacy', authMiddleware, async (req, res) => {
    const isPublic = req.body.isPublic ? 1 : 0;
    await runSql('UPDATE users SET is_public = ? WHERE id = ?', [isPublic, req.user.id]);
    res.json({ isPublic: isPublic === 1 });
  });

  app.post('/api/pics', authMiddleware, async (req, res) => {
    const { date, caption, tag, dataUrl } = req.body;
    const cleanUrl = String(dataUrl || '');
    if (!cleanUrl.startsWith('data:image/')) {
      return res.status(400).json({ error: 'Invalid image format.' });
    }
    const id = 'pic_' + Date.now();
    await runSql('INSERT INTO pics (id, user_id, date, caption, tag, data_url, likes) VALUES (?, ?, ?, ?, ?, ?, 0)',
      [id, req.user.id, String(date || '').slice(0, 20), String(caption || '').slice(0, 200), String(tag || 'Pump Check').slice(0, 40), cleanUrl]);
    res.status(201).json({ id });
  });

  app.post('/api/pics/:id/like', authMiddleware, async (req, res) => {
    await runSql('UPDATE pics SET likes = likes + 1 WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  });

  app.delete('/api/pics/:id', authMiddleware, async (req, res) => {
    await runSql('DELETE FROM pics WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    res.json({ ok: true });
  });

  app.post('/api/chat', authMiddleware, async (req, res) => {
    const cleanText = String(req.body.text || '').trim().slice(0, 500);
    if (!cleanText) return res.status(400).json({ error: 'Message cannot be empty.' });
    const cleanTime = String(req.body.time || '').trim().slice(0, 30);
    const id = 'c_' + Date.now();
    await runSql('INSERT INTO chat_messages (id, user_id, text, time, reactions) VALUES (?, ?, ?, ?, ?)',
      [id, req.user.id, cleanText, cleanTime, '{}']);
    res.status(201).json({ id });
  });

  app.post('/api/chat/:id/react', authMiddleware, async (req, res) => {
    const msg = await queryOne('SELECT reactions FROM chat_messages WHERE id = ?', [req.params.id]);
    if (!msg) return res.status(404).json({ error: 'Message not found.' });
    const reactions = JSON.parse(msg.reactions || '{}');
    const em = req.body.emoji;
    reactions[em] = (reactions[em] || 0) + 1;
    await runSql('UPDATE chat_messages SET reactions = ? WHERE id = ?', [JSON.stringify(reactions), req.params.id]);
    res.json({ ok: true });
  });

  app.post('/api/reminders', authMiddleware, async (req, res) => {
    const { category, title, time } = req.body;
    const id = 'r_' + Date.now();
    await runSql('INSERT INTO reminders (id, user_id, category, title, time, enabled) VALUES (?, ?, ?, ?, ?, 1)',
      [id, req.user.id, category, title, time]);
    res.status(201).json({ id });
  });

  app.patch('/api/reminders/:id/toggle', authMiddleware, async (req, res) => {
    const r = await queryOne('SELECT enabled FROM reminders WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!r) return res.status(404).json({ error: 'Reminder not found.' });
    await runSql('UPDATE reminders SET enabled = ? WHERE id = ? AND user_id = ?', [r.enabled ? 0 : 1, req.params.id, req.user.id]);
    res.json({ ok: true });
  });

  app.delete('/api/reminders/:id', authMiddleware, async (req, res) => {
    await runSql('DELETE FROM reminders WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    res.json({ ok: true });
  });


  app.get('/api/admin/users', authMiddleware, adminMiddleware, async (req, res) => {
    try {
      const users = await queryAll(`
        SELECT u.id, u.username, u.name, COALESCE(u.is_banned, 0) AS is_banned, u.is_public, u.created_at,
               (SELECT COUNT(*) FROM workouts w WHERE w.user_id = u.id) AS workout_count,
               (SELECT COUNT(*) FROM pics p WHERE p.user_id = u.id) AS pic_count
        FROM users u
        ORDER BY u.created_at DESC
      `);
      res.json({ users: users.map(u => ({
        id: u.id,
        username: u.username,
        name: u.name,
        isBanned: Number(u.is_banned) === 1,
        isPublic: Number(u.is_public) === 1,
        workoutCount: Number(u.workout_count) || 0,
        picCount: Number(u.pic_count) || 0,
        createdAt: u.created_at
      })) });
    } catch (err) {
      res.status(500).json({ error: 'Failed to load users.' });
    }
  });

  app.post('/api/admin/users/:id/ban', authMiddleware, adminMiddleware, async (req, res) => {
    try {
      const targetId = req.params.id;
      if (targetId === req.user.id) {
        return res.status(400).json({ error: 'You cannot ban your own account.' });
      }
      const targetUser = await queryOne('SELECT id, username FROM users WHERE id = ?', [targetId]);
      if (!targetUser) return res.status(404).json({ error: 'User not found.' });
      if (isAdminUsername(targetUser.username)) {
        return res.status(403).json({ error: 'You cannot ban another admin.' });
      }
      const banned = req.body.banned ? 1 : 0;
      await runSql('UPDATE users SET is_banned = ? WHERE id = ?', [banned, targetId]);
      res.json({ ok: true, isBanned: banned === 1 });
    } catch (err) {
      res.status(500).json({ error: 'Failed to update ban status.' });
    }
  });

  app.delete('/api/admin/users/:id', authMiddleware, adminMiddleware, async (req, res) => {
    try {
      const targetId = req.params.id;
      if (targetId === req.user.id) {
        return res.status(400).json({ error: 'You cannot delete your own account.' });
      }
      const targetUser = await queryOne('SELECT id, username FROM users WHERE id = ?', [targetId]);
      if (!targetUser) return res.status(404).json({ error: 'User not found.' });
      if (isAdminUsername(targetUser.username)) {
        return res.status(403).json({ error: 'You cannot delete another admin.' });
      }
      for (const table of ['attendance', 'workouts', 'meals', 'weight_logs', 'water_logs', 'pics', 'chat_messages', 'reminders']) {
        await runSql(`DELETE FROM ${table} WHERE user_id = ?`, [targetId]);
      }
      await runSql('DELETE FROM users WHERE id = ?', [targetId]);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: 'Failed to delete user.' });
    }
  });

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (require.main === module) {
  ensureDb().then(() => {
    app.listen(PORT, () => {
      console.log(`IRONCLAD server running at http://localhost:${PORT}`);
    });
  });
}

module.exports = app;
