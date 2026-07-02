const { DatabaseSync } = require('node:sqlite');
const path = require('path');

const DB_PATH = path.join(__dirname, 'exam.db');

let db;

function getDb() {
  if (!db) {
    db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON');
    initTables();
    addColumns(); // 兼容旧数据库
  }
  return db;
}

function initTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS subjects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subject_id INTEGER NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('single', 'multi', 'essay')),
      content TEXT NOT NULL,
      options TEXT DEFAULT '[]',
      answer TEXT NOT NULL,
      explanation TEXT DEFAULT '',
      keywords TEXT DEFAULT '',
      mnemonic TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS wrong_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question_id INTEGER NOT NULL,
      wrong_answer TEXT NOT NULL,
      count INTEGER DEFAULT 1,
      last_wrong_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_questions_subject ON questions(subject_id);
    CREATE INDEX IF NOT EXISTS idx_wrong_records_question ON wrong_records(question_id);
  `);
}

function addColumns() {
  try { db.exec('ALTER TABLE questions ADD COLUMN keywords TEXT DEFAULT \'\''); } catch(e) {}
  try { db.exec('ALTER TABLE questions ADD COLUMN mnemonic TEXT DEFAULT \'\''); } catch(e) {}
}

// ========== 科目管理 ==========

function getAllSubjects() {
  const db = getDb();
  return db.prepare(`
    SELECT s.*, (SELECT COUNT(*) FROM questions WHERE subject_id = s.id) AS question_count
    FROM subjects s ORDER BY s.created_at DESC
  `).all();
}

function createSubject(name, description = '') {
  const db = getDb();
  const stmt = db.prepare('INSERT INTO subjects (name, description) VALUES (?, ?)');
  const result = stmt.run(name, description);
  return Number(result.lastInsertRowid);
}

function updateSubject(id, name, description) {
  const db = getDb();
  db.prepare('UPDATE subjects SET name = ?, description = ? WHERE id = ?').run(name, description, id);
}

function deleteSubject(id) {
  const db = getDb();
  db.prepare('DELETE FROM subjects WHERE id = ?').run(id);
}

// ========== 题目管理 ==========

function getQuestionsBySubject(subjectId, page = 1, pageSize = 20) {
  const db = getDb();
  const offset = (page - 1) * pageSize;
  const total = db.prepare('SELECT COUNT(*) as count FROM questions WHERE subject_id = ?').get(subjectId).count;
  const list = db.prepare('SELECT * FROM questions WHERE subject_id = ? ORDER BY id DESC LIMIT ? OFFSET ?').all(subjectId, pageSize, offset);
  return { total, page, pageSize, list };
}

function getAllQuestions(page = 1, pageSize = 20) {
  const db = getDb();
  const offset = (page - 1) * pageSize;
  const total = db.prepare('SELECT COUNT(*) as count FROM questions').get().count;
  const list = db.prepare(`
    SELECT q.*, s.name AS subject_name FROM questions q
    LEFT JOIN subjects s ON q.subject_id = s.id
    ORDER BY q.id DESC LIMIT ? OFFSET ?
  `).all(pageSize, offset);
  return { total, page, pageSize, list };
}

function getQuestionById(id) {
  const db = getDb();
  return db.prepare(`
    SELECT q.*, s.name AS subject_name FROM questions q
    LEFT JOIN subjects s ON q.subject_id = s.id WHERE q.id = ?
  `).get(id);
}

function createQuestion(subjectId, type, content, options, answer, explanation = '', keywords = '', mnemonic = '') {
  const db = getDb();
  const stmt = db.prepare('INSERT INTO questions (subject_id, type, content, options, answer, explanation, keywords, mnemonic) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const result = stmt.run(subjectId, type, content, JSON.stringify(options || []), answer, explanation, keywords || '', mnemonic || '');
  return Number(result.lastInsertRowid);
}

function updateQuestion(id, subjectId, type, content, options, answer, explanation, keywords, mnemonic) {
  const db = getDb();
  db.prepare('UPDATE questions SET subject_id = ?, type = ?, content = ?, options = ?, answer = ?, explanation = ?, keywords = ?, mnemonic = ? WHERE id = ?')
    .run(subjectId, type, content, JSON.stringify(options || []), answer, explanation, keywords || '', mnemonic || '', id);
}

function deleteQuestion(id) {
  const db = getDb();
  db.prepare('DELETE FROM questions WHERE id = ?').run(id);
}

function searchQuestions(keyword, page = 1, pageSize = 20) {
  const db = getDb();
  const offset = (page - 1) * pageSize;
  const like = `%${keyword}%`;
  const total = db.prepare('SELECT COUNT(*) as count FROM questions WHERE content LIKE ?').get(like).count;
  const list = db.prepare(`
    SELECT q.*, s.name AS subject_name FROM questions q
    LEFT JOIN subjects s ON q.subject_id = s.id
    WHERE q.content LIKE ? ORDER BY q.id DESC LIMIT ? OFFSET ?
  `).all(like, pageSize, offset);
  return { total, page, pageSize, list };
}

// ========== 批量导入 ==========

function batchImportQuestions(questions) {
  const db = getDb();
  const insert = db.prepare('INSERT INTO questions (subject_id, type, content, options, answer, explanation, keywords, mnemonic) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  let success = 0;
  let fail = 0;
  for (const item of questions) {
    try {
      insert.run(item.subjectId, item.type, item.content, JSON.stringify(item.options || []), item.answer, item.explanation || '', item.keywords || '', item.mnemonic || '');
      success++;
    } catch (e) {
      fail++;
    }
  }
  return { success, fail };
}

// ========== 错题记录 ==========

function getWrongRecords(subjectId = null, page = 1, pageSize = 20) {
  const db = getDb();
  const offset = (page - 1) * pageSize;
  let countSql = `
    SELECT COUNT(*) as count FROM wrong_records wr
    JOIN questions q ON wr.question_id = q.id
  `;
  let listSql = `
    SELECT wr.*, q.content, q.options, q.answer, q.explanation, q.keywords, q.mnemonic, q.type, q.subject_id, s.name AS subject_name
    FROM wrong_records wr
    JOIN questions q ON wr.question_id = q.id
    LEFT JOIN subjects s ON q.subject_id = s.id
  `;
  const params = [];
  if (subjectId) {
    const filter = ' WHERE q.subject_id = ?';
    countSql += filter;
    listSql += filter;
    params.push(subjectId);
  }
  listSql += ' ORDER BY wr.last_wrong_at DESC LIMIT ? OFFSET ?';

  const total = db.prepare(countSql).get(...params).count;
  const list = db.prepare(listSql).all(...params, pageSize, offset);
  return { total, page, pageSize, list };
}

function addWrongRecord(questionId, wrongAnswer) {
  const db = getDb();
  const existing = db.prepare('SELECT id, count FROM wrong_records WHERE question_id = ? AND wrong_answer = ?').get(questionId, wrongAnswer);
  if (existing) {
    db.prepare('UPDATE wrong_records SET count = count + 1, last_wrong_at = CURRENT_TIMESTAMP WHERE id = ?').run(existing.id);
  } else {
    db.prepare('INSERT INTO wrong_records (question_id, wrong_answer) VALUES (?, ?)').run(questionId, wrongAnswer);
  }
}

function deleteWrongRecord(id) {
  const db = getDb();
  db.prepare('DELETE FROM wrong_records WHERE id = ?').run(id);
}

function deleteWrongRecordByQuestionId(questionId) {
  const db = getDb();
  db.prepare('DELETE FROM wrong_records WHERE question_id = ?').run(questionId);
}

function clearWrongRecords(subjectId = null) {
  const db = getDb();
  if (subjectId) {
    db.prepare('DELETE FROM wrong_records WHERE question_id IN (SELECT id FROM questions WHERE subject_id = ?)').run(subjectId);
  } else {
    db.prepare('DELETE FROM wrong_records').run();
  }
}

function getWrongStats() {
  const db = getDb();
  return db.prepare(`
    SELECT s.id, s.name, COUNT(wr.id) AS wrong_count
    FROM subjects s
    LEFT JOIN questions q ON q.subject_id = s.id
    LEFT JOIN wrong_records wr ON wr.question_id = q.id
    GROUP BY s.id
    ORDER BY wrong_count DESC
  `).all();
}

module.exports = {
  getDb,
  getAllSubjects,
  createSubject,
  updateSubject,
  deleteSubject,
  getQuestionsBySubject,
  getAllQuestions,
  getQuestionById,
  createQuestion,
  updateQuestion,
  deleteQuestion,
  searchQuestions,
  batchImportQuestions,
  getWrongRecords,
  addWrongRecord,
  deleteWrongRecord,
  deleteWrongRecordByQuestionId,
  clearWrongRecords,
  getWrongStats,
};