const express = require('express');
const multer = require('multer');
const path = require('path');
const db = require('./db');

const app = express();
const PORT = 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ========== 科目 API ==========

app.get('/api/subjects', (req, res) => {
  res.json(db.getAllSubjects());
});

app.post('/api/subjects', (req, res) => {
  const { name, description } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: '科目名称不能为空' });
  try {
    const id = db.createSubject(name.trim(), description || '');
    res.json({ id, success: true });
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(400).json({ error: '科目名称已存在' });
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/subjects/:id', (req, res) => {
  const { name, description } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: '科目名称不能为空' });
  try {
    db.updateSubject(Number(req.params.id), name.trim(), description || '');
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/subjects/:id', (req, res) => {
  db.deleteSubject(Number(req.params.id));
  res.json({ success: true });
});

// ========== 题目 API ==========

app.get('/api/questions', (req, res) => {
  const { subject_id, page = 1, page_size = 20, keyword } = req.query;
  if (keyword) {
    return res.json(db.searchQuestions(keyword, Number(page), Number(page_size)));
  }
  if (subject_id) {
    return res.json(db.getQuestionsBySubject(Number(subject_id), Number(page), Number(page_size)));
  }
  res.json(db.getAllQuestions(Number(page), Number(page_size)));
});

app.get('/api/questions/:id', (req, res) => {
  const q = db.getQuestionById(Number(req.params.id));
  if (!q) return res.status(404).json({ error: '题目不存在' });
  q.options = JSON.parse(q.options);
  res.json(q);
});

app.post('/api/questions', (req, res) => {
  const { subject_id, type, content, options, answer, explanation, keywords, mnemonic } = req.body;
  if (!subject_id || !content || !options || !answer) {
    return res.status(400).json({ error: '缺少必填字段' });
  }
  if (!['single', 'multi', 'essay'].includes(type)) {
    return res.status(400).json({ error: '题目类型必须是 single、multi 或 essay' });
  }
  const id = db.createQuestion(subject_id, type, content, options, answer, explanation || '', keywords || '', mnemonic || '');
  res.json({ id, success: true });
});

app.put('/api/questions/:id', (req, res) => {
  const { subject_id, type, content, options, answer, explanation, keywords, mnemonic } = req.body;
  if (!subject_id || !content || !options || !answer) {
    return res.status(400).json({ error: '缺少必填字段' });
  }
  db.updateQuestion(Number(req.params.id), subject_id, type, content, options, answer, explanation || '', keywords || '', mnemonic || '');
  res.json({ success: true });
});

app.delete('/api/questions/:id', (req, res) => {
  db.deleteQuestion(Number(req.params.id));
  res.json({ success: true });
});

// ========== 批量导入 ==========

const upload = multer({ storage: multer.memoryStorage() });

app.post('/api/questions/import', upload.single('file'), (req, res) => {
  try {
    const content = req.file ? req.file.buffer.toString('utf-8') : req.body.data;
    const defaultSubjectId = req.body.default_subject_id ? Number(req.body.default_subject_id) : null;
    if (!content) return res.status(400).json({ error: '请上传文件或提供数据' });
    
    const questions = parseImportContent(content);
    if (questions.length === 0) return res.status(400).json({ error: '未能解析出有效题目，请检查格式' });
    
    // 解析科目标识，自动创建或查找科目
    for (const q of questions) {
      if (q.subjectName) {
        const sid = resolveSubjectName(q.subjectName);
        if (sid) q.subjectId = sid;
      }
      // 如果题目没有指定科目，使用默认科目
      if (!q.subjectId && defaultSubjectId) {
        q.subjectId = defaultSubjectId;
      }
    }

    // 过滤掉仍未分配科目的题目
    const valid = questions.filter(q => q.subjectId);
    if (valid.length === 0) {
      return res.status(400).json({ error: '所有题目都未指定科目，请选择一个目标科目或在数据中标注"科目: XXX"' });
    }

    const result = db.batchImportQuestions(valid);
    res.json({ total: valid.length, ...result });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * 解析导入文本中的题目
 */
function parseImportContent(content) {
  const lines = content.split('\n').map(l => l.trim()).filter(l => l.length > 0);
  const questions = [];
  let current = null;
  let optionsBuffer = [];

  for (const line of lines) {
    // 题目开始标识: ## 或 题号.
    const qMatch = line.match(/^#{1,2}\s+(.+)/) || line.match(/^\d+[\.\、]\s*(.+)/);
    if (qMatch) {
      if (current) {
        current.options = optionsBuffer;
        if (isQuestionValid(current)) {
          questions.push(current);
        }
        optionsBuffer = [];
      }
      current = {
        subjectId: null,
        subjectName: null,
        type: 'single',
        content: qMatch[1],
        options: [],
        answer: '',
        explanation: '',
        keywords: '',
        mnemonic: ''
      };
      continue;
    }

    if (!current) continue;

    // 选项: A. B. C. D. 或 A) B) 或 A、 B、
    const optMatch = line.match(/^([A-Z])[\.\)、]\s*(.+)/);
    if (optMatch) {
      optionsBuffer.push(optMatch[2]);
      continue;
    }

    // 答案: 答案: X 或 答案：X 或 Answer: X
    const ansMatch = line.match(/^(?:答案|Answer)[：:]\s*(.+)/i);
    if (ansMatch) {
      current.answer = ansMatch[1].toUpperCase();
      continue;
    }

    // 解析/解释: 解析: ... 或 解释: ... 或 Explanation: ...
    const expMatch = line.match(/^(?:解析|解释|Explanation)[：:]\s*(.+)/i);
    if (expMatch) {
      current.explanation = expMatch[1];
      continue;
    }

    // 类型: 单选/多选/简答 或 single/multi/essay
    const typeMatch = line.match(/^(?:类型|Type)[：:]\s*(.+)/i);
    if (typeMatch) {
      const t = typeMatch[1].trim();
      if (t.includes('多') || t.toLowerCase() === 'multi') {
        current.type = 'multi';
      } else if (t.includes('简') || t.toLowerCase() === 'essay') {
        current.type = 'essay';
      } else {
        current.type = 'single';
      }
      continue;
    }

    // 科目: 科目名称
    const subjMatch = line.match(/^(?:科目|Subject)[：:]\s*(.+)/i);
    if (subjMatch) {
      current.subjectName = subjMatch[1].trim();
      continue;
    }

    // 关键词: 词1、词2
    const kwMatch = line.match(/^(?:关键词|关键词|Keyword)[：:]\s*(.+)/i);
    if (kwMatch) {
      current.keywords = kwMatch[1].trim();
      continue;
    }

    // 口诀: 内容
    const mnMatch = line.match(/^(?:口诀|口诀|Mnemonic)[：:]\s*(.+)/i);
    if (mnMatch) {
      current.mnemonic = mnMatch[1].trim();
      continue;
    }
  }

  // 处理最后一题
  if (current) {
    current.options = optionsBuffer;
    if (isQuestionValid(current)) {
      questions.push(current);
    }
  }

  return questions;
}

/**
 * 判断题目解析结果是否有效
 * 选择题需要有选项，简答题不需要选项
 */
function isQuestionValid(q) {
  if (!q.content || !q.answer) return false;
  if (q.type === 'essay') return true; // 简答题不需要选项
  return q.options.length > 0; // 选择题需要至少一个选项
}

/**
 * 根据科目名称查找或自动创建科目
 */
function resolveSubjectName(name) {
  if (!name) return null;
  const existing = db.getDb().prepare('SELECT id FROM subjects WHERE name = ?').get(name);
  if (existing) return existing.id;
  const result = db.getDb().prepare('INSERT INTO subjects (name) VALUES (?)').run(name);
  return result.lastInsertRowid;
}

// ========== 错题 API ==========

app.get('/api/wrong-records', (req, res) => {
  const { subject_id, page = 1, page_size = 20 } = req.query;
  const params = subject_id ? Number(subject_id) : null;
  res.json(db.getWrongRecords(params, Number(page), Number(page_size)));
});

app.post('/api/wrong-records', (req, res) => {
  const { question_id, wrong_answer } = req.body;
  if (!question_id || !wrong_answer) return res.status(400).json({ error: '缺少必填字段' });
  db.addWrongRecord(question_id, wrong_answer);
  res.json({ success: true });
});

app.delete('/api/wrong-records/:id', (req, res) => {
  db.deleteWrongRecord(Number(req.params.id));
  res.json({ success: true });
});

app.delete('/api/wrong-records', (req, res) => {
  const { question_id } = req.query;
  if (question_id) {
    db.deleteWrongRecordByQuestionId(Number(question_id));
  }
  res.json({ success: true });
});

app.post('/api/wrong-records/clear', (req, res) => {
  const { subject_id } = req.body;
  db.clearWrongRecords(subject_id || null);
  res.json({ success: true });
});

app.get('/api/wrong-stats', (req, res) => {
  res.json(db.getWrongStats());
});

app.listen(PORT, () => {
  console.log(`✅ 刷题程序已启动: http://localhost:${PORT}`);
});