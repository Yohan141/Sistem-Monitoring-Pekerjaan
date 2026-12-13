require('dotenv').config();
const express = require('express');
const session = require('express-session');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const { db, ROLE_SEEDS, absoluteDbFile } = require('./src/db');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_SECRET = process.env.SESSION_SECRET || 'development-only-change-this-session-secret';

const VALID_UNIT_TYPES = ['Protector', 'Motor', 'Pompa'];
const PRESERVED_CLOSE_STATUSES = new Set([
  'RETURNED_FOR_CORRECTION',
  'RETURNED_TO_MANAGEMENT',
  'REJECTED_REWORK'
]);

const uploadDir = process.env.VERCEL
  ? path.join('/tmp', 'uploads')
  : path.join(__dirname, 'public', 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
const uploadPdf = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => {
      const safeBase = path
        .basename(file.originalname, path.extname(file.originalname))
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 60) || 'document';
      cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safeBase}.pdf`);
    }
  }),
  limits: { fileSize: 10 * 1024 * 1024 }, // Maksimal 10 MB
  fileFilter: (_req, file, cb) => {
    const isPdfMime = file.mimetype === 'application/pdf';
    const isPdfExt = path.extname(file.originalname).toLowerCase() === '.pdf';
    if (!isPdfMime && !isPdfExt) {
      return cb(httpError(400, 'Dokumen yang diunggah harus berformat PDF (.pdf).'));
    }
    cb(null, true);
  }
});

app.disable('x-powered-by');
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      styleSrcAttr: ["'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'self'"],
      upgradeInsecureRequests: null
    }
  }
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));

class SQLiteSessionStore extends session.Store {
  constructor(database) {
    super();
    this.getStmt = database.prepare('SELECT sess, expires FROM sessions WHERE sid = ?');
    this.setStmt = database.prepare(`INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET sess=excluded.sess, expires=excluded.expires`);
    this.destroyStmt = database.prepare('DELETE FROM sessions WHERE sid = ?');
    this.touchStmt = database.prepare('UPDATE sessions SET expires = ? WHERE sid = ?');
    this.pruneStmt = database.prepare('DELETE FROM sessions WHERE expires <= ?');
  }
  get(sid, callback) {
    try {
      const row = this.getStmt.get(sid);
      if (!row) return callback(null, null);
      if (row.expires <= Date.now()) { this.destroyStmt.run(sid); return callback(null, null); }
      callback(null, JSON.parse(row.sess));
    } catch (error) { callback(error); }
  }
  set(sid, sess, callback = () => {}) {
    try {
      const expires = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 8 * 60 * 60 * 1000;
      this.setStmt.run(sid, JSON.stringify(sess), expires);
      callback(null);
    } catch (error) { callback(error); }
  }
  destroy(sid, callback = () => {}) {
    try { this.destroyStmt.run(sid); callback(null); } catch (error) { callback(error); }
  }
  touch(sid, sess, callback = () => {}) {
    try {
      const expires = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 8 * 60 * 60 * 1000;
      this.touchStmt.run(expires, sid); callback(null);
    } catch (error) { callback(error); }
  }
}

app.use(session({
  name: 'ums.sid', secret: SESSION_SECRET, store: new SQLiteSessionStore(db),
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 8 * 60 * 60 * 1000 }
}));

function csrfProtection(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.originalUrl.startsWith('/api/auth/login')) return next();
  if (!req.session.user) return res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
  const supplied = String(req.get('x-csrf-token') || '');
  const expected = String(req.session.csrfToken || '');
  const valid = supplied.length === expected.length && expected.length > 0 && crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
  if (!valid) return res.status(403).json({ error: 'Token keamanan tidak valid. Muat ulang halaman dan coba kembali.' });
  next();
}
app.use('/api', csrfProtection);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 50,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak percobaan login. Coba kembali beberapa saat lagi.' }
});

const STAGE_LABELS = {
  unit_masuk: 'Unit Masuk', management: 'Management', diva: 'DIVA', dismantling: 'Dismantling', preparations: 'Preparations',
  assembly: 'Assembly', final_test: 'Final Test', shipping: 'Shipping', finished: 'Finished'
};
const INITIAL_STATUS = {
  management: 'WAITING_MANAGEMENT', diva: 'WAITING_DIVA', dismantling: 'WAITING_DISMANTLING_RECEIPT',
  preparations: 'COLLECTING_PARTS', assembly: 'WAITING_QC_BEFORE', final_test: 'WAITING_QC_BEFORE', shipping: 'WAITING_QC_BEFORE'
};
const NEXT_STAGE = { management: 'diva', diva: 'dismantling', dismantling: 'preparations', preparations: 'assembly', assembly: 'final_test', final_test: 'shipping', shipping: 'finished' };
const PREVIOUS_STAGE = { dismantling: 'diva', preparations: 'dismantling', assembly: 'preparations', final_test: 'assembly', shipping: 'final_test' };
const QC_STAGES = ['dismantling', 'assembly', 'final_test', 'shipping'];
const ROLE_LABELS = Object.fromEntries(ROLE_SEEDS.map(([username, fullName, role, department]) => [role === 'operator' || role === 'supervisor' ? `${role}_${department}` : role, fullName]));

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
  const account = db.prepare('SELECT is_active FROM users WHERE id=?').get(req.session.user.id);
  if (!account || !account.is_active) return req.session.destroy(() => res.status(401).json({ error: 'Akun tidak aktif. Hubungi Administrator.' }));
  next();
}
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.session.user || !roles.includes(req.session.user.roleKey)) {
      return res.status(403).json({ error: 'Akun Anda tidak memiliki hak akses untuk tindakan ini.' });
    }
    next();
  };
}
function userSummary(row) {
  const roleKey = row.role === 'operator' || row.role === 'supervisor' ? `${row.role}_${row.department}` : row.role;
  return {
    id: row.id, username: row.username, fullName: row.full_name, role: row.role, roleKey,
    roleLabel: ROLE_LABELS[roleKey] || roleKey, department: row.department, isActive: !!row.is_active
  };
}
function currentUser(req) { return req.session.user; }
function getUnit(id) { return db.prepare('SELECT * FROM units WHERE id = ?').get(id); }
function getCurrentRun(unitId) { return db.prepare('SELECT * FROM stage_runs WHERE unit_id = ? ORDER BY id DESC LIMIT 1').get(unitId); }
function generateUniqueUnitCode(jenisUnit) {
  const prefixMap = { Protector: 'PRT', Motor: 'MTR', Pompa: 'PMP' };
  const prefix = prefixMap[jenisUnit] || 'UNIT';
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const checkStmt = db.prepare('SELECT 1 FROM units WHERE unit_code = ?');
  for (let i = 0; i < 10; i += 1) {
    const randPart = crypto.randomBytes(2).toString('hex').toUpperCase();
    const candidate = `${prefix}-${datePart}-${randPart}`;
    if (!checkStmt.get(candidate)) return candidate;
  }
  return `${prefix}-${Date.now()}`;
}
function recordEvent(unitId, runId, actorId, type, description, doc = null) {
  const docPath = doc && doc.path ? doc.path : null;
  const docName = doc && doc.name ? doc.name : null;
  db.prepare(`INSERT INTO unit_events (unit_id, stage_run_id, actor_id, event_type, description, document_path, document_name)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(unitId, runId || null, actorId || null, type, description, docPath, docName);
}
function updateStatus(unit, status) {
  db.prepare('UPDATE units SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(status, unit.id);
  const run = getCurrentRun(unit.id);
  if (run) db.prepare('UPDATE stage_runs SET status = ? WHERE id = ?').run(status, run.id);
}
function enterStage(unitId, stage, status, actorId, eventType, description, closeStatus = 'COMPLETED', doc = null) {
  const oldRun = getCurrentRun(unitId);
  if (oldRun) {
    const finalStatus = PRESERVED_CLOSE_STATUSES.has(oldRun.status) ? oldRun.status : closeStatus;
    db.prepare(`UPDATE stage_runs SET status = ?, completed_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(finalStatus, oldRun.id);
  }
  const cycle = db.prepare('SELECT COALESCE(MAX(cycle_no), 0) AS n FROM stage_runs WHERE unit_id = ? AND stage = ?').get(unitId, stage).n + 1;
  db.prepare('INSERT INTO stage_runs (unit_id, stage, cycle_no, status, started_by) VALUES (?, ?, ?, ?, ?)')
    .run(unitId, stage, cycle, status, actorId);
  db.prepare('UPDATE units SET current_stage = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(stage, status, unitId);
  const newRun = getCurrentRun(unitId);
  recordEvent(unitId, newRun.id, actorId, eventType, description, doc);
  return newRun;
}
function setFinished(unitId, actorId, description, doc = null) {
  const run = getCurrentRun(unitId);
  if (run) db.prepare(`UPDATE stage_runs SET status='COMPLETED', completed_at=CURRENT_TIMESTAMP WHERE id=?`).run(run.id);
  db.prepare(`UPDATE units SET current_stage='finished', status='FINISHED', updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(unitId);
  recordEvent(unitId, run && run.id, actorId, 'WORKFLOW_FINISHED', description, doc);
}
function requireStage(unit, stage, status) {
  if (!unit || unit.current_stage !== stage || (status && unit.status !== status)) {
    throw httpError(409, 'Tahap atau status unit sudah berubah. Muat ulang halaman dan periksa status terbaru.');
  }
}
function requireDepartmentUser(user, kind, stage) {
  if (user.role !== kind || user.department !== stage) {
    throw httpError(403, 'Akun tidak sesuai dengan divisi atau kewenangan tindakan ini.');
  }
}
function addHold(unit, user, source, reason, resumeStatus, doc = null) {
  if (unit.status === 'HOLD') throw httpError(409, 'Unit sudah berada dalam status HOLD.');
  const run = getCurrentRun(unit.id);
  db.prepare(`INSERT INTO holds (unit_id, stage_run_id, source, reason, resume_status, reported_by)
    VALUES (?, ?, ?, ?, ?, ?)`).run(unit.id, run.id, source, reason, resumeStatus, user.id);
  updateStatus(unit, 'HOLD');
  recordEvent(unit.id, run.id, user.id, 'HOLD_CREATED', `${source}: ${reason}`, doc);
}
function canViewUnit(user, unit) {
  if (['admin', 'management'].includes(user.role)) return true;
  if (user.role === 'unit_entry') return unit.created_by === user.id;
  if (user.role === 'diva') return unit.current_stage === 'diva' || !!db.prepare('SELECT 1 AS ok FROM stage_runs WHERE unit_id=? AND stage=? LIMIT 1').get(unit.id, 'diva');
  if (user.role === 'qc') return true;
  if (user.role === 'operator' || user.role === 'supervisor') return unit.current_stage === user.department || !!db.prepare('SELECT 1 AS ok FROM stage_runs WHERE unit_id=? AND stage=? LIMIT 1').get(unit.id, user.department);
  return false;
}
function assertUnitAccess(req, unit) {
  if (!unit) throw httpError(404, 'Unit tidak ditemukan.');
  if (!canViewUnit(currentUser(req), unit)) throw httpError(403, 'Anda tidak memiliki akses ke unit ini.');
}
function transaction(fn) { return db.transaction(fn)(); }

app.post('/api/auth/login', loginLimiter, (req, res, next) => {
  try {
    const username = String(req.body.username || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!username || !password) throw httpError(400, 'Username dan password wajib diisi.');
    const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!row || !row.is_active || !bcrypt.compareSync(password, row.password_hash)) throw httpError(401, 'Username atau password tidak benar.');
    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.user = userSummary(row);
      req.session.csrfToken = crypto.randomBytes(32).toString('hex');
      req.session.save((saveErr) => {
        if (saveErr) return next(saveErr);
        res.json({ user: req.session.user, csrfToken: req.session.csrfToken });
      });
    });
  } catch (error) { next(error); }
});
app.post('/api/auth/logout', requireAuth, (req, res, next) => req.session.destroy(err => err ? next(err) : res.json({ ok: true })));
app.get('/api/auth/me', requireAuth, (req, res) => {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  res.json({ user: currentUser(req), csrfToken: req.session.csrfToken });
});

app.get('/api/dashboard', requireAuth, (req, res) => {
  const user = currentUser(req);
  const units = db.prepare('SELECT * FROM units ORDER BY updated_at DESC').all().filter(u => canViewUnit(user, u));
  const count = (predicate) => units.filter(predicate).length;
  res.json({
    summary: {
      total: units.length,
      inProgress: count(u => ['IN_PROGRESS', 'WAITING_QC_BEFORE', 'WAITING_QC_AFTER', 'WAITING_SUPERVISOR', 'COLLECTING_PARTS', 'WAITING_QC_PARTS', 'WAITING_DISMANTLING_RECEIPT'].includes(u.status)),
      hold: count(u => u.status === 'HOLD'),
      finished: count(u => u.status === 'FINISHED'),
      pending: count(u => u.status.startsWith('WAITING_'))
    },
    stages: Object.entries(STAGE_LABELS).filter(([key]) => key !== 'finished').map(([key, label]) => ({
      stage: key, label, count: units.filter(u => u.current_stage === key).length
    }))
  });
});

app.get('/api/units', requireAuth, (req, res) => {
  const user = currentUser(req);
  const q = String(req.query.q || '').trim().toLowerCase();
  const rows = db.prepare(`SELECT u.*, creator.full_name AS creator_name FROM units u
    LEFT JOIN users creator ON creator.id = u.created_by ORDER BY u.updated_at DESC`).all()
    .filter(u => canViewUnit(user, u))
    .filter(u => !q || [u.unit_code, u.jenis_unit, u.serial_number, u.series_unit, u.type_unit, u.customer, u.model].some(v => String(v ?? '').toLowerCase().includes(q)));
  res.json({ units: rows.map(u => ({ ...u, stageLabel: STAGE_LABELS[u.current_stage] || u.current_stage })) });
});

app.post('/api/units', requireAuth, requireRole('unit_entry', 'admin'), uploadPdf.single('document'), (req, res, next) => {
  try {
    const body = req.body || {};
    const jenisUnit = String(body.jenisUnit || '').trim();
    const serial = String(body.serialNumber || '').trim();
    const seriesUnit = String(body.seriesUnit || '').trim();
    const typeUnit = String(body.typeUnit || '').trim();
    const customer = String(body.customer || '').trim();

    if (!VALID_UNIT_TYPES.includes(jenisUnit)) {
      throw httpError(400, 'Jenis Unit harus dipilih antara Protector, Motor, atau Pompa.');
    }
    if (!serial || !seriesUnit || !typeUnit || !customer) {
      throw httpError(400, 'Serial Number, Series Unit, Type Unit, dan Customer wajib diisi.');
    }

    const unitCode = generateUniqueUnitCode(jenisUnit);
    const documentPath = req.file ? `/uploads/${req.file.filename}` : null;
    const documentName = req.file ? req.file.originalname : null;
    const uploadedDoc = documentPath ? { path: documentPath, name: documentName } : null;
    const actor = currentUser(req);

    transaction(() => {
      const result = db.prepare(`INSERT INTO units
        (unit_code, jenis_unit, serial_number, series_unit, type_unit, customer, model, document_path, document_name, current_stage, status, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'management', 'WAITING_MANAGEMENT', ?)`)
        .run(unitCode, jenisUnit, serial, seriesUnit, typeUnit, customer, typeUnit, documentPath, documentName, actor.id);
      const unitId = Number(result.lastInsertRowid);
      db.prepare(`INSERT INTO stage_runs (unit_id, stage, cycle_no, status, started_by) VALUES (?, 'management', 1, 'WAITING_MANAGEMENT', ?)`)
        .run(unitId, actor.id);
      const run = getCurrentRun(unitId);
      const docNote = documentName ? ` · Dokumen PDF: ${documentName}` : '';
      recordEvent(
        unitId,
        run.id,
        actor.id,
        'UNIT_REGISTERED',
        `Unit didaftarkan pada Unit Masuk (${jenisUnit} · SN: ${serial} · Series: ${seriesUnit} · Type: ${typeUnit} · Customer: ${customer}${docNote}).`,
        uploadedDoc
      );
    });

    res.status(201).json({ ok: true, message: 'Unit berhasil didaftarkan dan menunggu verifikasi Management.' });
  } catch (error) {
    if (req.file) fs.unlink(req.file.path, () => {});
    next(error);
  }
});

app.get('/api/units/:id', requireAuth, (req, res, next) => {
  try {
    const unit = db.prepare(`SELECT u.*, creator.full_name AS creator_name FROM units u LEFT JOIN users creator ON creator.id=u.created_by WHERE u.id=?`).get(req.params.id);
    assertUnitAccess(req, unit);
    const runs = db.prepare('SELECT * FROM stage_runs WHERE unit_id=? ORDER BY id ASC').all(unit.id);
    const inspections = db.prepare(`SELECT i.*, usr.full_name AS inspector_name, sr.stage, sr.cycle_no FROM inspections i
      JOIN users usr ON usr.id=i.inspector_id JOIN stage_runs sr ON sr.id=i.stage_run_id WHERE i.unit_id=? ORDER BY i.id DESC`).all(unit.id);
    const parts = db.prepare(`SELECT p.*, sr.cycle_no FROM preparation_parts p JOIN stage_runs sr ON sr.id=p.stage_run_id WHERE p.unit_id=? ORDER BY p.id DESC`).all(unit.id);
    const holds = db.prepare(`SELECT h.*, reporter.full_name AS reporter_name, decider.full_name AS decider_name FROM holds h
      JOIN users reporter ON reporter.id=h.reported_by LEFT JOIN users decider ON decider.id=h.decided_by WHERE h.unit_id=? ORDER BY h.id DESC`).all(unit.id);
    const approvals = db.prepare(`SELECT a.*, usr.full_name AS supervisor_name, sr.stage, sr.cycle_no FROM approvals a
      JOIN users usr ON usr.id=a.supervisor_id JOIN stage_runs sr ON sr.id=a.stage_run_id WHERE a.unit_id=? ORDER BY a.id DESC`).all(unit.id);
    const events = db.prepare(`SELECT e.*, usr.full_name AS actor_name FROM unit_events e LEFT JOIN users usr ON usr.id=e.actor_id WHERE e.unit_id=? ORDER BY e.id DESC`).all(unit.id);
    const currentRun = getCurrentRun(unit.id);
    res.json({ unit, currentRun, runs, inspections, parts, holds, approvals, events, stageLabels: STAGE_LABELS });
  } catch (error) { next(error); }
});

app.post('/api/units/:id/actions', requireAuth, uploadPdf.single('document'), (req, res, next) => {
  try {
    const unit = getUnit(req.params.id);
    assertUnitAccess(req, unit);
    const user = currentUser(req);
    const body = req.body || {};
    const action = String(body.action || '');
    const notes = String(body.notes || '').trim();
    const uploadedDoc = req.file ? { path: `/uploads/${req.file.filename}`, name: req.file.originalname } : null;

    transaction(() => {
      let run = getCurrentRun(unit.id);
      if (action === 'management_approve') {
        if (user.role !== 'management') throw httpError(403, 'Hanya Management yang dapat memverifikasi penerimaan awal.');
        requireStage(unit, 'management', 'WAITING_MANAGEMENT');
        enterStage(unit.id, 'diva', INITIAL_STATUS.diva, user.id, 'MANAGEMENT_APPROVED', `Management menyetujui penerimaan unit. ${notes}`.trim(), 'COMPLETED', uploadedDoc);
      } else if (action === 'management_return') {
        if (user.role !== 'management') throw httpError(403, 'Hanya Management yang dapat mengembalikan data penerimaan.');
        requireStage(unit, 'management', 'WAITING_MANAGEMENT');
        const reason = String(body.reason || '').trim();
        if (!reason) throw httpError(400, 'Alasan pengembalian wajib diisi.');
        updateStatus(unit, 'RETURNED_FOR_CORRECTION');
        recordEvent(unit.id, run.id, user.id, 'MANAGEMENT_RETURNED', reason, uploadedDoc);
      } else if (action === 'unit_entry_resubmit') {
        if (user.role !== 'unit_entry') throw httpError(403, 'Hanya Petugas Unit Masuk yang dapat mengirim ulang data.');
        if (unit.status !== 'RETURNED_FOR_CORRECTION' || unit.created_by !== user.id) throw httpError(409, 'Unit tidak sedang menunggu koreksi dari akun Anda.');
        const jenisUnit = String(body.jenisUnit || unit.jenis_unit || '').trim();
        const serial = String(body.serialNumber || unit.serial_number || '').trim();
        const seriesUnit = String(body.seriesUnit || unit.series_unit || '').trim();
        const typeUnit = String(body.typeUnit || unit.type_unit || '').trim();
        const customer = String(body.customer || unit.customer || '').trim();
        if (!VALID_UNIT_TYPES.includes(jenisUnit)) throw httpError(400, 'Jenis Unit harus dipilih antara Protector, Motor, atau Pompa.');
        if (!serial || !seriesUnit || !typeUnit || !customer) throw httpError(400, 'Serial Number, Series Unit, Type Unit, dan Customer wajib diisi.');

        const documentPath = uploadedDoc ? uploadedDoc.path : unit.document_path;
        const documentName = uploadedDoc ? uploadedDoc.name : unit.document_name;

        db.prepare(`UPDATE units
          SET jenis_unit=?, serial_number=?, series_unit=?, type_unit=?, customer=?, model=?, document_path=?, document_name=?, status='WAITING_MANAGEMENT', updated_at=CURRENT_TIMESTAMP
          WHERE id=?`)
          .run(jenisUnit, serial, seriesUnit, typeUnit, customer, typeUnit, documentPath, documentName, unit.id);
        run = enterStage(unit.id, 'management', 'WAITING_MANAGEMENT', user.id, 'UNIT_RESUBMITTED', `Data unit dikirim ulang setelah koreksi. ${notes}`.trim(), 'RETURNED_FOR_CORRECTION', uploadedDoc);
      } else if (action === 'diva_approve') {
        if (user.role !== 'diva') throw httpError(403, 'Hanya DIVA yang dapat memverifikasi kesiapan Dismantling.');
        requireStage(unit, 'diva', 'WAITING_DIVA');
        enterStage(unit.id, 'dismantling', INITIAL_STATUS.dismantling, user.id, 'DIVA_APPROVED', `DIVA menyatakan unit siap untuk Dismantling. ${notes}`.trim(), 'COMPLETED', uploadedDoc);
      } else if (action === 'diva_return') {
        if (user.role !== 'diva') throw httpError(403, 'Hanya DIVA yang dapat mengembalikan unit ke Management.');
        requireStage(unit, 'diva', 'WAITING_DIVA');
        const reason = String(body.reason || '').trim();
        if (!reason) throw httpError(400, 'Alasan pengembalian wajib diisi.');
        enterStage(unit.id, 'management', 'WAITING_MANAGEMENT', user.id, 'DIVA_RETURNED', `DIVA mengembalikan unit ke Management: ${reason}`, 'RETURNED_TO_MANAGEMENT', uploadedDoc);
      } else if (action === 'confirm_dismantling_receipt') {
        requireDepartmentUser(user, 'operator', 'dismantling');
        requireStage(unit, 'dismantling', 'WAITING_DISMANTLING_RECEIPT');
        updateStatus(unit, 'WAITING_QC_BEFORE');
        recordEvent(unit.id, run.id, user.id, 'DISMANTLING_RECEIVED', `Dismantling mengonfirmasi unit telah diterima. ${notes}`.trim(), uploadedDoc);
      } else if (action === 'qc_before' || action === 'qc_after' || action === 'qc_parts') {
        if (user.role !== 'qc') throw httpError(403, 'Hanya akun Quality Check yang dapat melakukan verifikasi QC.');
        const type = action === 'qc_before' ? 'BEFORE' : action === 'qc_after' ? 'AFTER' : 'PARTS';
        if (type === 'PARTS') requireStage(unit, 'preparations', 'WAITING_QC_PARTS');
        else {
          if (!QC_STAGES.includes(unit.current_stage)) throw httpError(409, 'QC Before/After tidak berlaku untuk tahap ini.');
          requireStage(unit, unit.current_stage, type === 'BEFORE' ? 'WAITING_QC_BEFORE' : 'WAITING_QC_AFTER');
        }
        const result = String(body.result || '');
        const findings = String(body.findings || '').trim();
        if (!['PASS', 'ISSUE_FOUND'].includes(result)) throw httpError(400, 'Hasil pemeriksaan tidak valid.');
        if (result === 'ISSUE_FOUND' && !findings) throw httpError(400, 'Temuan QC wajib dijelaskan.');
        if (type === 'PARTS' && result === 'PASS') {
          const missing = db.prepare(`SELECT COUNT(*) AS n FROM preparation_parts WHERE stage_run_id=? AND is_required=1 AND part_status='NOT_AVAILABLE'`).get(run.id).n;
          if (missing > 0) throw httpError(409, `Masih ada ${missing} part wajib berstatus Tidak Ada. QC tidak dapat memberi PASS.`);
        }
        db.prepare(`INSERT INTO inspections (unit_id, stage_run_id, inspection_type, result, findings, inspector_id)
          VALUES (?, ?, ?, ?, ?, ?)`).run(unit.id, run.id, type, result, findings, user.id);
        recordEvent(unit.id, run.id, user.id, `QC_${type}`, `QC ${type}: ${result}. ${findings}`.trim(), uploadedDoc);
        if (result === 'ISSUE_FOUND') {
          const resume = type === 'BEFORE' ? 'IN_PROGRESS' : 'WAITING_SUPERVISOR';
          addHold(unit, user, `QC_${type}`, findings, resume, null);
        } else if (type === 'BEFORE') updateStatus(unit, 'IN_PROGRESS');
        else updateStatus(unit, 'WAITING_SUPERVISOR');
      } else if (action === 'complete_work') {
        requireDepartmentUser(user, 'operator', unit.current_stage);
        if (!QC_STAGES.includes(unit.current_stage)) throw httpError(409, 'Tahap ini tidak menggunakan penyelesaian pekerjaan standar.');
        requireStage(unit, unit.current_stage, 'IN_PROGRESS');
        updateStatus(unit, 'WAITING_QC_AFTER');
        recordEvent(unit.id, run.id, user.id, 'WORK_COMPLETED', `Operator ${STAGE_LABELS[unit.current_stage]} menyatakan pekerjaan selesai dan mengajukan QC After. ${notes}`.trim(), uploadedDoc);
      } else if (action === 'report_hold') {
        if (user.role !== 'operator' || user.department !== unit.current_stage) throw httpError(403, 'Hanya operator divisi aktif yang dapat melaporkan HOLD.');
        if (!['WAITING_DISMANTLING_RECEIPT', 'WAITING_QC_BEFORE', 'IN_PROGRESS', 'WAITING_QC_AFTER', 'COLLECTING_PARTS', 'WAITING_QC_PARTS'].includes(unit.status)) {
          throw httpError(409, 'HOLD tidak dapat dibuat pada status ini.');
        }
        const reason = String(body.reason || '').trim();
        if (!reason) throw httpError(400, 'Alasan HOLD wajib diisi.');
        addHold(unit, user, 'OPERATOR', reason, unit.status, uploadedDoc);
      } else if (action === 'save_parts') {
        requireDepartmentUser(user, 'operator', 'preparations');
        requireStage(unit, 'preparations', 'COLLECTING_PARTS');
        let rawParts = body.parts;
        if (typeof rawParts === 'string') {
          try { rawParts = JSON.parse(rawParts); } catch { rawParts = []; }
        }
        const parts = Array.isArray(rawParts) ? rawParts : [];
        if (!parts.length) throw httpError(400, 'Masukkan minimal satu part.');
        const insertPart = db.prepare(`INSERT INTO preparation_parts (unit_id, stage_run_id, part_name, part_status, is_required, quantity, notes)
          VALUES (?, ?, ?, ?, ?, ?, ?)`);
        for (const p of parts) {
          const name = String(p.name || '').trim();
          const status = String(p.status || '');
          const quantity = Number(p.quantity || 1);
          if (!name || !['REBUILD', 'NOT_AVAILABLE', 'NEW'].includes(status)) throw httpError(400, 'Nama dan status setiap part wajib valid.');
          if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000) throw httpError(400, 'Jumlah part harus bilangan bulat positif.');
          insertPart.run(unit.id, run.id, name, status, p.required === false ? 0 : 1, quantity, String(p.notes || '').trim());
        }
        updateStatus(unit, 'WAITING_QC_PARTS');
        recordEvent(unit.id, run.id, user.id, 'PREPARATION_PARTS_SUBMITTED', `${parts.length} item part dikirim untuk pemeriksaan QC.`, uploadedDoc);
      } else if (action === 'supervisor_approve') {
        requireDepartmentUser(user, 'supervisor', unit.current_stage);
        requireStage(unit, unit.current_stage, 'WAITING_SUPERVISOR');
        const expectedInspection = unit.current_stage === 'preparations' ? 'PARTS' : 'AFTER';
        const latest = db.prepare(`SELECT * FROM inspections WHERE stage_run_id=? AND inspection_type=? ORDER BY id DESC LIMIT 1`).get(run.id, expectedInspection);
        if (!latest || latest.result !== 'PASS') throw httpError(409, `Tahap belum memiliki QC ${expectedInspection} PASS.`);
        db.prepare(`INSERT INTO approvals (unit_id, stage_run_id, supervisor_id, decision, notes) VALUES (?, ?, ?, 'APPROVED', ?)`)
          .run(unit.id, run.id, user.id, notes);
        recordEvent(unit.id, run.id, user.id, 'SUPERVISOR_APPROVED', `Supervisor ${STAGE_LABELS[unit.current_stage]} menyetujui tahap. ${notes}`.trim(), uploadedDoc);
        const next = NEXT_STAGE[unit.current_stage];
        if (next === 'finished') setFinished(unit.id, user.id, 'Supervisor Shipping menyetujui unit. Unit berstatus Finished.', null);
        else enterStage(unit.id, next, INITIAL_STATUS[next], user.id, 'STAGE_ADVANCED', `Unit berpindah ke ${STAGE_LABELS[next]}.`);
      } else if (action === 'hold_approve' || action === 'hold_reject') {
        requireDepartmentUser(user, 'supervisor', unit.current_stage);
        requireStage(unit, unit.current_stage, 'HOLD');
        const hold = db.prepare(`SELECT * FROM holds WHERE unit_id=? AND status='OPEN' ORDER BY id DESC LIMIT 1`).get(unit.id);
        if (!hold) throw httpError(409, 'Tidak ada HOLD terbuka.');
        db.prepare(`UPDATE holds SET status='CLOSED', decided_by=?, decision=?, decision_notes=?, decided_at=CURRENT_TIMESTAMP WHERE id=?`)
          .run(user.id, action === 'hold_approve' ? 'APPROVED' : 'REJECTED', notes, hold.id);
        if (action === 'hold_approve') {
          if (['QC_AFTER', 'QC_PARTS'].includes(hold.source)) {
            db.prepare(`INSERT INTO approvals (unit_id, stage_run_id, supervisor_id, decision, notes) VALUES (?, ?, ?, 'APPROVED_WITH_EXCEPTION', ?)`)
              .run(unit.id, run.id, user.id, notes || `HOLD ${hold.source} disetujui supervisor.`);
            recordEvent(unit.id, run.id, user.id, 'HOLD_APPROVED_WITH_EXCEPTION', `Supervisor menerima unit dan mengizinkan proses berlanjut. ${notes}`.trim(), uploadedDoc);
            const next = NEXT_STAGE[unit.current_stage];
            if (next === 'finished') setFinished(unit.id, user.id, 'Supervisor menerima unit melalui keputusan HOLD dan menyelesaikan Shipping.');
            else enterStage(unit.id, next, INITIAL_STATUS[next], user.id, 'STAGE_ADVANCED_AFTER_HOLD', `Unit berpindah ke ${STAGE_LABELS[next]} setelah HOLD disetujui.`);
          } else {
            const resume = hold.resume_status || 'IN_PROGRESS';
            updateStatus(unit, resume);
            recordEvent(unit.id, run.id, user.id, 'HOLD_APPROVED', `Supervisor menyatakan unit masih dapat digunakan. ${notes}`.trim(), uploadedDoc);
          }
        } else {
          const previous = PREVIOUS_STAGE[unit.current_stage];
          if (!previous) throw httpError(409, 'Tidak ada divisi sebelumnya yang dapat menerima pengembalian otomatis.');
          enterStage(unit.id, previous, INITIAL_STATUS[previous], user.id, 'HOLD_REJECTED_REWORK', `Supervisor menolak kelanjutan tahap. Unit dikembalikan ke ${STAGE_LABELS[previous]}. ${notes}`.trim(), 'REJECTED_REWORK', uploadedDoc);
        }
      } else {
        throw httpError(400, 'Aksi tidak dikenal.');
      }
    });

    res.json({ ok: true, message: 'Tindakan berhasil disimpan.' });
  } catch (error) {
    if (req.file) fs.unlink(req.file.path, () => {});
    next(error);
  }
});

app.get('/api/users', requireAuth, requireRole('admin'), (req, res) => {
  const rows = db.prepare('SELECT id, username, full_name, role, department, is_active, created_at FROM users ORDER BY id').all();
  res.json({
    users: rows.map(r => ({
      ...r,
      isActive: !!r.is_active,
      roleLabel: ROLE_LABELS[r.role === 'operator' || r.role === 'supervisor' ? `${r.role}_${r.department}` : r.role] || r.role
    }))
  });
});
app.post('/api/users', requireAuth, requireRole('admin'), (req, res, next) => {
  try {
    const username = String(req.body.username || '').trim().toLowerCase();
    const fullName = String(req.body.fullName || '').trim();
    const password = String(req.body.password || '');
    const roleKey = String(req.body.roleKey || '');
    const roleDef = ROLE_SEEDS.find(([_usernameSeed, _full, type, dept]) => {
      const key = type === 'operator' || type === 'supervisor' ? `${type}_${dept}` : type;
      return key === roleKey;
    });
    if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw httpError(400, 'Username 3–40 karakter: huruf kecil, angka, titik, garis bawah atau minus.');
    if (!fullName) throw httpError(400, 'Nama lengkap wajib diisi.');
    if (password.length < 10) throw httpError(400, 'Password akun baru minimal 10 karakter.');
    if (!roleDef) throw httpError(400, 'Role tidak valid.');
    const [, , role, department] = roleDef;
    const hash = bcrypt.hashSync(password, 12);
    db.prepare('INSERT INTO users (username, full_name, password_hash, role, department) VALUES (?, ?, ?, ?, ?)')
      .run(username, fullName, hash, role, department);
    res.status(201).json({ ok: true, message: 'Akun berhasil dibuat.' });
  } catch (error) { next(error); }
});
app.patch('/api/users/:id/active', requireAuth, requireRole('admin'), (req, res, next) => {
  try {
    const active = req.body.active ? 1 : 0;
    const target = db.prepare('SELECT id FROM users WHERE id=?').get(req.params.id);
    if (!target) throw httpError(404, 'Akun tidak ditemukan.');
    if (target.id === currentUser(req).id && !active) throw httpError(400, 'Admin tidak dapat menonaktifkan akunnya sendiri.');
    db.prepare('UPDATE users SET is_active=? WHERE id=?').run(active, target.id);
    res.json({ ok: true });
  } catch (error) { next(error); }
});
app.post('/api/auth/change-password', requireAuth, (req, res, next) => {
  try {
    const oldPassword = String(req.body.oldPassword || '');
    const newPassword = String(req.body.newPassword || '');
    if (newPassword.length < 10) throw httpError(400, 'Password baru minimal 10 karakter.');
    const row = db.prepare('SELECT * FROM users WHERE id=?').get(currentUser(req).id);
    if (!bcrypt.compareSync(oldPassword, row.password_hash)) throw httpError(400, 'Password lama tidak benar.');
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(newPassword, 12), row.id);
    res.json({ ok: true, message: 'Password berhasil diubah.' });
  } catch (error) { next(error); }
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Endpoint API tidak ditemukan.' }));
app.use('/uploads', express.static(uploadDir));
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof multer.MulterError) {
    const msg = error.code === 'LIMIT_FILE_SIZE'
      ? 'Ukuran file PDF maksimal 10 MB.'
      : `Gagal mengunggah file: ${error.message}`;
    return res.status(400).json({ error: msg });
  }
  const status = error.status || 500;
  if (status >= 500) console.error(error);
  res.status(status).json({ error: status >= 500 ? 'Terjadi kesalahan server. Periksa terminal server untuk detail.' : error.message });
});

setInterval(() => {
  try { db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now()); } catch (e) { console.error('Session cleanup:', e.message); }
}, 60 * 60 * 1000).unref();
if (!process.env.VERCEL) {
  app.listen(PORT, HOST, () => {
    console.log(`Unit Monitoring System berjalan di http://localhost:${PORT}`);
    console.log(`Database: ${absoluteDbFile}`);
    console.log('Akun demo awal tersedia dengan password: demo123');
  });
}

module.exports = app;