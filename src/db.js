const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

const projectRoot = path.join(__dirname, '..');
const defaultDb = process.env.VERCEL ? '/tmp/unit-monitoring.sqlite' : './data/unit-monitoring.sqlite';
const dbFile = process.env.DB_FILE || defaultDb;
const absoluteDbFile = path.isAbsolute(dbFile) ? dbFile : path.join(projectRoot, dbFile);
fs.mkdirSync(path.dirname(absoluteDbFile), { recursive: true });

const db = new Database(absoluteDbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  department TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS units (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_code TEXT NOT NULL UNIQUE,
  jenis_unit TEXT NOT NULL DEFAULT 'Pompa' CHECK(jenis_unit IN ('Protector', 'Motor', 'Pompa')),
  serial_number TEXT NOT NULL,
  series_unit TEXT NOT NULL DEFAULT '',
  type_unit TEXT NOT NULL DEFAULT '',
  customer TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  condition_note TEXT DEFAULT '',
  document_path TEXT DEFAULT NULL,
  document_name TEXT DEFAULT NULL,
  current_stage TEXT NOT NULL,
  status TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS stage_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES units(id),
  stage TEXT NOT NULL,
  cycle_no INTEGER NOT NULL,
  status TEXT NOT NULL,
  started_by INTEGER REFERENCES users(id),
  started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT,
  UNIQUE(unit_id, stage, cycle_no)
);

CREATE TABLE IF NOT EXISTS inspections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES units(id),
  stage_run_id INTEGER NOT NULL REFERENCES stage_runs(id),
  inspection_type TEXT NOT NULL,
  result TEXT NOT NULL,
  findings TEXT DEFAULT '',
  inspector_id INTEGER NOT NULL REFERENCES users(id),
  inspected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS preparation_parts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES units(id),
  stage_run_id INTEGER NOT NULL REFERENCES stage_runs(id),
  part_name TEXT NOT NULL,
  part_status TEXT NOT NULL CHECK(part_status IN ('REBUILD','NOT_AVAILABLE','NEW')),
  is_required INTEGER NOT NULL DEFAULT 1,
  quantity INTEGER NOT NULL DEFAULT 1,
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS holds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES units(id),
  stage_run_id INTEGER NOT NULL REFERENCES stage_runs(id),
  source TEXT NOT NULL,
  reason TEXT NOT NULL,
  resume_status TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  reported_by INTEGER NOT NULL REFERENCES users(id),
  decided_by INTEGER REFERENCES users(id),
  decision TEXT,
  decision_notes TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES units(id),
  stage_run_id INTEGER NOT NULL REFERENCES stage_runs(id),
  supervisor_id INTEGER NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL,
  notes TEXT DEFAULT '',
  decided_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS unit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES units(id),
  stage_run_id INTEGER REFERENCES stage_runs(id),
  actor_id INTEGER REFERENCES users(id),
  event_type TEXT NOT NULL,
  description TEXT NOT NULL,
  document_path TEXT DEFAULT NULL,
  document_name TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  sess TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_units_stage_status ON units(current_stage, status);
CREATE INDEX IF NOT EXISTS idx_stage_runs_unit ON stage_runs(unit_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_events_unit ON unit_events(unit_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_inspections_run ON inspections(stage_run_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_holds_unit ON holds(unit_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires);
`);

function runMigrations() {
  const unitCols = new Set(
    db.prepare('PRAGMA table_info(units)').all().map((col) => col.name)
  );
  const unitMigrations = [
    ['jenis_unit', "TEXT NOT NULL DEFAULT 'Pompa'"],
    ['series_unit', "TEXT NOT NULL DEFAULT ''"],
    ['type_unit', "TEXT NOT NULL DEFAULT ''"],
    ['customer', "TEXT NOT NULL DEFAULT ''"],
    ['document_path', 'TEXT DEFAULT NULL'],
    ['document_name', 'TEXT DEFAULT NULL']
  ];
  for (const [colName, colDef] of unitMigrations) {
    if (!unitCols.has(colName)) {
      db.exec(`ALTER TABLE units ADD COLUMN ${colName} ${colDef}`);
    }
  }

  const eventCols = new Set(
    db.prepare('PRAGMA table_info(unit_events)').all().map((col) => col.name)
  );
  const eventMigrations = [
    ['document_path', 'TEXT DEFAULT NULL'],
    ['document_name', 'TEXT DEFAULT NULL']
  ];
  for (const [colName, colDef] of eventMigrations) {
    if (!eventCols.has(colName)) {
      db.exec(`ALTER TABLE unit_events ADD COLUMN ${colName} ${colDef}`);
    }
  }

  db.exec(`
    UPDATE stage_runs
    SET status = 'RETURNED_FOR_CORRECTION'
    WHERE status = 'COMPLETED'
      AND id IN (
        SELECT stage_run_id FROM unit_events
        WHERE event_type = 'MANAGEMENT_RETURNED' AND stage_run_id IS NOT NULL
      );

    UPDATE stage_runs
    SET status = 'RETURNED_TO_MANAGEMENT'
    WHERE status = 'COMPLETED'
      AND id IN (
        SELECT stage_run_id FROM unit_events
        WHERE event_type = 'DIVA_RETURNED' AND stage_run_id IS NOT NULL
      );

    UPDATE stage_runs
    SET status = 'REJECTED_REWORK'
    WHERE status = 'COMPLETED'
      AND id IN (
        SELECT stage_run_id FROM unit_events
        WHERE event_type = 'HOLD_REJECTED_REWORK' AND stage_run_id IS NOT NULL
      );
  `);
}

runMigrations();

const ROLE_SEEDS = [
  ['admin', 'Administrator', 'admin', null],
  ['management', 'Management', 'management', null],
  ['unit_entry', 'Petugas Unit Masuk', 'unit_entry', null],
  ['diva', 'DIVA', 'diva', null],
  ['op_dismantling', 'Operator Dismantling', 'operator', 'dismantling'],
  ['sup_dismantling', 'Supervisor Dismantling', 'supervisor', 'dismantling'],
  ['op_preparations', 'Operator Preparations', 'operator', 'preparations'],
  ['sup_preparations', 'Supervisor Preparations', 'supervisor', 'preparations'],
  ['op_assembly', 'Operator Assembly', 'operator', 'assembly'],
  ['sup_assembly', 'Supervisor Assembly', 'supervisor', 'assembly'],
  ['op_final_test', 'Operator Final Test', 'operator', 'final_test'],
  ['sup_final_test', 'Supervisor Final Test', 'supervisor', 'final_test'],
  ['op_shipping', 'Operator Shipping', 'operator', 'shipping'],
  ['sup_shipping', 'Supervisor Shipping', 'supervisor', 'shipping'],
  ['qc', 'Quality Check', 'qc', null]
];

function seedUsers() {
  const count = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (count > 0) return;
  const insert = db.prepare(`INSERT INTO users (username, full_name, password_hash, role, department)
    VALUES (?, ?, ?, ?, ?)`);
  const hash = bcrypt.hashSync('demo123', 12);
  const tx = db.transaction(() => {
    for (const [username, fullName, role, department] of ROLE_SEEDS) {
      insert.run(username, fullName, hash, role, department);
    }
  });
  tx();
}

seedUsers();

module.exports = { db, ROLE_SEEDS, absoluteDbFile };