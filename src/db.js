'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'classroom.db');

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS teachers (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL UNIQUE,
  pass_hash  TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS classes (
  id         TEXT PRIMARY KEY,
  teacher_id TEXT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  subject    TEXT NOT NULL DEFAULT '',
  grade      TEXT NOT NULL DEFAULT '',
  code       TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS students (
  id         TEXT PRIMARY KEY,
  class_id   TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  pin_hash   TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(class_id, name)
);

CREATE TABLE IF NOT EXISTS questions (
  id         TEXT PRIMARY KEY,
  class_id   TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  closed_at  TEXT
);

CREATE TABLE IF NOT EXISTS answers (
  id          TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  student_id  TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  text        TEXT NOT NULL,
  stars       INTEGER NOT NULL DEFAULT 0,
  review      TEXT NOT NULL DEFAULT 'pending',
  note        TEXT,
  created_at  TEXT NOT NULL,
  reviewed_at TEXT,
  UNIQUE(question_id, student_id)
);

CREATE TABLE IF NOT EXISTS showcase (
  class_id   TEXT PRIMARY KEY REFERENCES classes(id) ON DELETE CASCADE,
  answer_id  TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_id);
CREATE INDEX IF NOT EXISTS idx_questions_class ON questions(class_id, created_at);
CREATE INDEX IF NOT EXISTS idx_answers_question ON answers(question_id, created_at);

CREATE TABLE IF NOT EXISTS ai_summaries (
  class_id   TEXT PRIMARY KEY REFERENCES classes(id) ON DELETE CASCADE,
  payload    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`);

// ترقية تلقائية لقواعد البيانات القديمة
function addColumn(table, column, ddl) {
  const cols = db.prepare('PRAGMA table_info(' + table + ')').all();
  if (!cols.some((c) => c.name === column)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + ddl);
}
addColumn('students', 'avatar', "avatar TEXT NOT NULL DEFAULT ''");
addColumn('students', 'locked', 'locked INTEGER NOT NULL DEFAULT 0');
addColumn('classes', 'locked', 'locked INTEGER NOT NULL DEFAULT 0');
addColumn('classes', 'timer_ends_at', 'timer_ends_at TEXT');
addColumn('answers', 'board', 'board TEXT');
addColumn('answers', 'ai_score', 'ai_score INTEGER');
addColumn('answers', 'ai_note', 'ai_note TEXT');
addColumn('answers', 'ai_verdict', 'ai_verdict TEXT');
addColumn('answers', 'ai_state', "ai_state TEXT NOT NULL DEFAULT ''");

const cache = new Map();
function q(sql) {
  let stmt = cache.get(sql);
  if (!stmt) { stmt = db.prepare(sql); cache.set(sql, stmt); }
  return stmt;
}

function uid(prefix) {
  return prefix + '_' + crypto.randomBytes(9).toString('base64url');
}

module.exports = { db, q, uid, DATA_DIR, DB_PATH };
