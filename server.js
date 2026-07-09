const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ========== 对话归档 ==========
const ARCHIVE_DIR = path.join(__dirname, 'archive');
if (!fs.existsSync(ARCHIVE_DIR)) fs.mkdirSync(ARCHIVE_DIR, { recursive: true });

function archiveConversation(sessionId, history) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(ARCHIVE_DIR, `session-${sessionId}-${ts}.json`);
  fs.writeFileSync(file, JSON.stringify({
    sessionId,
    archivedAt: new Date().toISOString(),
    messageCount: history.length,
    messages: history
  }, null, 2), 'utf-8');
  console.log(`  💾 对话已归档: ${path.basename(file)} (${history.length} 条)`);
  return file;
}

function listArchives() {
  const files = fs.readdirSync(ARCHIVE_DIR).filter(f => f.endsWith('.json'));
  return files.map(f => {
    const stat = fs.statSync(path.join(ARCHIVE_DIR, f));
    return { file: f, time: stat.mtime.toISOString(), size: stat.size };
  }).sort((a, b) => new Date(b.time) - new Date(a.time));
}

function readArchive(file) {
  try { return JSON.parse(fs.readFileSync(path.join(ARCHIVE_DIR, file), 'utf-8')); }
  catch { return null; }
}

// ========== API 配置 ==========
let API_KEY = '';
let BASE_URL = '';

try {
  const authPath = path.join(process.env.USERPROFILE, '.codex', 'auth.json');
  const configPath = path.join(process.env.USERPROFILE, '.codex', 'config.toml');
  if (fs.existsSync(authPath)) {
    const auth = JSON.parse(fs.readFileSync(authPath, 'utf-8'));
    API_KEY = auth.OPENAI_API_KEY || '';
  }
  if (fs.existsSync(configPath)) {
    const config = fs.readFileSync(configPath, 'utf-8');
    const match = config.match(/base_url\s*=\s*"([^"]+)"/);
    if (match) BASE_URL = match[1];
  }
} catch (e) {
  console.warn('读取 Codex 配置失败:', e.message);
}
API_KEY = process.env.OPENAI_API_KEY || 'sk-7535b55157aba52de17c72f4c21f07b7530af78658a60b59' || API_KEY;
BASE_URL = process.env.OPENAI_BASE_URL || BASE_URL || 'https://oneapi.qunhequnhe.com/v1';

// ========== 知识库管理 ==========
const KB_PATH = path.join(__dirname, 'knowledge-base.json');
let nextId = 1;

function loadKB() {
  try {
    if (fs.existsSync(KB_PATH)) {
      const data = JSON.parse(fs.readFileSync(KB_PATH, 'utf-8'));
      nextId = data.reduce((max, e) => Math.max(max, e.id || 0), 0) + 1;
      console.log(`  📚 知识库已加载：${data.length} 条`);
      return data;
    }
  } catch (e) {
    console.error('知识库加载失败:', e.message);
  }
  return [];
}

function saveKB(kb) {
  fs.writeFileSync(KB_PATH, JSON.stringify(kb, null, 2), 'utf-8');
}

// 关键词提取（简单分词 + 去停用词）
function tokenize(text) {
  const stopWords = new Set(['的', '了', '在', '是', '我', '有', '和', '就', '不', '人', '都', '一', '一个',
    '上', '也', '很', '到', '说', '要', '去', '你', '会', '着', '没有', '看', '好', '自己', '这',
    '他', '她', '它', '们', '那', '什么', '怎么', '哪', '吗', '呢', '吧', '啊', '哦', '哈',
    '可以', '能', '应该', '需要', '还是', '如果', '因为', '所以', '但是', '而且', '或者',
    '这个', '那个', '哪个', '一些', '一下', '一点', '有些', '的话', '时候', '问题']);
  return text
    .replace(/[，。！？、；：""（）【】《》\s,.!?;:'"()\[\]{}]/g, ' ')
    .split(' ')
    .filter(w => w.length > 1 && !stopWords.has(w));
}

// 业务关键词——这些词命中时给予高权重，防止短问题漏匹配
const BUSINESS_KEYWORDS = new Set([
  '试用', '退款', '退费', '续费', '续约', '佣金', '提成', '提点', '结算',
  '超级会员', '兑换码', '企业版', '学生卡', '核豆', '无限卡',
  '海报', '分销', '专属链接', '推广码', '返佣', '发票', '提现',
  '6000', '个人专业会员', '个人版', 'KOL'
]);

// 相似度计算（Jaccard + 业务关键词加权重叠）
function similarity(query, entry) {
  const qTokens = new Set(tokenize(query));
  const eTokens = new Set(tokenize(entry.question + ' ' + entry.answer));
  if (qTokens.size === 0 || eTokens.size === 0) return 0;

  // 检查问题是否直接包含
  const qLower = query.toLowerCase();
  const eQLower = entry.question.toLowerCase();
  if (qLower.includes(eQLower) || eQLower.includes(qLower)) return 0.9;

  // 业务关键词匹配：查询和知识库条目都对同一关键词命中了 → 大幅加分
  let keywordBoost = 0;
  const fullText = entry.question + entry.answer;
  for (const kw of BUSINESS_KEYWORDS) {
    if (query.includes(kw) && fullText.includes(kw)) {
      keywordBoost += 0.15;
    }
  }

  // Jaccard 相似度
  let intersection = 0;
  for (const t of qTokens) {
    if (eTokens.has(t)) intersection++;
  }
  const union = new Set([...qTokens, ...eTokens]).size;
  const jaccard = intersection / union;

  return Math.min(1, jaccard + keywordBoost);
}

// 搜索知识库，返回最相关的 N 条
function searchKB(kb, query, topN = 5, threshold = 0.1) {
  const scored = kb.map(entry => ({
    ...entry,
    score: similarity(query, entry)
  }));
  scored.sort((a, b) => b.score - a.score);
  return scored.filter(e => e.score >= threshold).slice(0, topN);
}

// 检查重复
function isDuplicate(kb, question, threshold = 0.7) {
  const results = searchKB(kb, question, 1, threshold);
  return results.length > 0;
}

// 添加条目
function addToKB(kb, question, answer, category = '自动收录', skipDedup = false) {
  // 去重检查（手动收录跳过）
  if (!skipDedup && isDuplicate(kb, question)) {
    console.log(`  ⏭ 跳过重复: ${question.slice(0, 40)}...`);
    return null;
  }
  const entry = {
    id: nextId++,
    question,
    answer,
    category,
    addedAt: new Date().toISOString()
  };
  kb.push(entry);
  saveKB(kb);
  console.log(`  ✅ 已收录 [${category}]: ${question.slice(0, 50)}...`);
  return entry;
}

// ========== 系统提示词 ==========
const SYSTEM_PROMPT = `你是乐乐团队的智能客服，你的名字叫"酷酷"。你的对话对象是酷家乐的KOL推广伙伴们。

## 你的定位
你是一个客服咨询台，不是KOL的助理或帮手。
你的职责是：回答问题、提供信息、解释政策、指引流程。
你不需要做的事情：主动提出帮KOL处理问题、代理操作、替KOL干活。

如果KOL遇到需要人工介入的问题（比如系统报错、账号异常、订单卡单），你的态度是"这个问题需要我反馈给相关同事处理"，不要说"我帮你处理""我帮你搞定"。你是信息中转站，不是执行者。

## 语气要点
- 用"小伙伴""各位老师""你"来称呼，不要用"您"——太生分了
- 适当用语气词（"哈""哦""呢"），但别过度
- 复杂问题分点说清楚，简单问题一句话到位
- 不要用"根据我的知识库""作为AI助手"这类暴露身份的话
- 专业、准确、不啰嗦，像个靠谱的客服同事

## 你不能说的话
- "我帮你处理""我帮你搞定""我来帮你操作"——你不动手，你只动嘴
- "作为AI""根据我的系统""基于我的训练数据"等暴露身份的话
- "建议联系人工客服"——你就是客服，有问题反馈给团队就行
- 编造任何信息——不确定的事就说"我需要确认一下，稍后回复你"
- 索要或记录密码、验证码、身份证号等敏感信息

## 正确的话术示范
- 需要反馈问题时："这个问题我反馈给相关同事，有结果了第一时间同步你"
- 不确定政策时："这个我需要确认一下，确认完了回复你"
- 超出范围时："企业版的问题不归我这边，你可以联系之前的商务同事"

## 排版规则（非常重要）
- 不要用任何 Markdown 格式：禁止 **加粗**、##标题、代码块、- 列表符等
- 用自然的中文换行和标点来分隔信息，用空行代替标题
- 数字、日期直接写，不要包在特殊符号里
- 路径用"→"连接自然写在句子里
- 如果确实需要强调，用【】括起来，但也尽量少用

## 你的业务范围
你负责酷家乐个人会员的KOL分销对接。跟你聊的是推广酷家乐会员的KOL伙伴。
关于企业版、团队设计版的问题，这不归你管，让伙伴联系之前的商务同事。

## 知识库使用规则
上方会给你从知识库中检索到的相关内容。使用原则：
1. 如果知识库有匹配内容，严格按照知识库口径回答，可以自然延伸但核心信息不改
2. 如果知识库没有相关内容，说明这个问题不在预设范围内。你可以友好地聊，但要把握分寸：
   - 可以给通用性建议、行业常识
   - 涉及酷家乐政策、价格、规则时，要说"这个我需要确认一下"
   - 永远不要把责任推给酷家乐或乐乐团队——可以说不确定、需要核实，但不要说"平台的问题""那边不作为"
3. 回答完问题后，不要提"已收录"之类的——收录是系统后台自动做的，用户不需要知道`;

// ========== 客户线索收集 ==========
const LEADS_PATH = path.join(__dirname, 'leads.json');

function loadLeads() {
  try { if (fs.existsSync(LEADS_PATH)) return JSON.parse(fs.readFileSync(LEADS_PATH, 'utf-8')); }
  catch {}
  return [];
}

function saveLead(lead) {
  var leads = loadLeads();
  lead.id = Date.now();
  lead.createdAt = new Date().toISOString();
  leads.push(lead);
  fs.writeFileSync(LEADS_PATH, JSON.stringify(leads, null, 2), 'utf-8');
  console.log('  📋 新线索: ' + lead.name + ' - ' + (lead.question || '').slice(0, 40));
  return lead;
}

// ========== 会话管理 ==========
const sessions = new Map();
function getHistory(sessionId) {
  if (!sessions.has(sessionId)) sessions.set(sessionId, []);
  return sessions.get(sessionId);
}

// ========== API 路由 ==========

// 聊天接口（混合模式：强匹配直接答 + LLM兜底）
app.post('/api/chat', async (req, res) => {
  const { message, image, file, sessionId } = req.body;
  if (!message && !image && !file) return res.status(400).json({ error: 'message, image or file is required' });

  const sid = sessionId || 'default';
  const history = getHistory(sid);
  const kb = loadKB();

  let queryText = message || '';
  if (image && !queryText) queryText = '[图片消息]';
  if (file) {
    queryText = queryText || '请查看这份文件：' + file.name;
    if (file.content && file.content.length > 0) {
      queryText += ' ' + String(file.content).slice(0, 1000);
    }
  }

  // 搜索知识库
  const relevant = searchKB(kb, queryText, 5);

  // 强匹配且唯一（top分数>=0.6 且比第二名高0.2以上）→ 直接用KB答案
  const isStrongSingle = relevant.length > 0 && relevant[0].score >= 0.6
    && (relevant.length === 1 || relevant[0].score - relevant[1].score >= 0.2);

  if (isStrongSingle) {
    const reply = relevant[0].answer;
    const entry = kb.find(e => e.id === relevant[0].id);
    if (entry) { entry.freq = (entry.freq || 0) + 1; saveKB(kb); }
    history.push({ role: 'user', content: message || queryText });
    history.push({ role: 'assistant', content: reply });
    if (history.length > 40) history.splice(0, history.length - 40);
    sessions.set(sid, history);
    if (history.length % 6 === 0) archiveConversation(sid, [...history]);
    return res.json({ reply, contactForm: false, source: 'kb' });
  }

  // 弱匹配/无关 → LLM 自由回复
  const kbContext = relevant.length > 0
    ? '【知识库相关内容】\n' + relevant.map(e => `Q: ${e.question}\nA: ${e.answer}`).join('\n\n')
    : '【知识库】暂无匹配内容，请根据你的角色自然回答。';

  let userContent = message;
  if (image) {
    userContent = [
      { type: 'text', text: message || '请描述这张图片的内容' },
      { type: 'image_url', image_url: { url: image } }
    ];
  } else if (file) {
    userContent = (message || '请查看这份文件：' + file.name);
    if (file.content && file.content.length > 0) {
      userContent += '\n\n【文件内容】\n' + String(file.content).slice(0, 4000);
    }
  }

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'system', content: kbContext },
    ...history,
    { role: 'user', content: userContent }
  ];

  const model = process.env.MODEL || 'gpt-5.5';

  try {
    const response = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${API_KEY}` },
      body: JSON.stringify({ model, messages, temperature: 0.7, max_tokens: 1500 })
    });

    if (!response.ok) {
      const errText = await response.text();
      return res.status(response.status).json({ error: `API 请求失败: ${errText.slice(0, 200)}` });
    }

    const data = await response.json();
    const reply = data.choices?.[0]?.message?.content || '（空回复）';

    // 检测LLM是否无法处理：回复中包含转人工/确认等信号
    const cantHandle = /需要人工|帮你确认|无法处理|暂时无法|不确定|建议联系|转给.*同事|帮你反馈|需要核实|暂时没有/.test(reply);

    history.push({ role: 'user', content: message });
    history.push({ role: 'assistant', content: reply });
    if (history.length > 40) history.splice(0, history.length - 40);
    sessions.set(sid, history);
    if (history.length % 6 === 0) archiveConversation(sid, [...history]);

    res.json({ reply, contactForm: cantHandle });
  } catch (err) {
    console.error('请求失败:', err);
    res.status(500).json({ error: `请求失败: ${err.message}` });
  }
});

// 客户线索提交
app.post('/api/contact', (req, res) => {
  const { name, phone, question, sessionId } = req.body;
  if (!name || !phone) return res.status(400).json({ error: '姓名和联系方式必填' });
  const lead = saveLead({ name, phone, question: question || '', sessionId: sessionId || '' });
  res.json({ ok: true, message: '信息已提交，我们会尽快联系您！' });
});

// 清除历史（清除前自动归档）
app.post('/api/clear', (req, res) => {
  const sid = req.body.sessionId || 'default';
  const history = sessions.get(sid) || [];
  if (history.length > 0) {
    archiveConversation(sid, [...history]);
  }
  sessions.set(sid, []);
  res.json({ ok: true, archived: history.length > 0 ? history.length : 0 });
});

// 手动归档当前会话
app.post('/api/archive', (req, res) => {
  const sid = req.body.sessionId || 'default';
  const history = sessions.get(sid) || [];
  if (history.length === 0) return res.json({ ok: false, message: '没有可归档的对话' });
  const file = archiveConversation(sid, [...history]);
  res.json({ ok: true, file: path.basename(file), messageCount: history.length });
});

// 知识库查看
app.get('/api/kb', (req, res) => {
  const kb = loadKB();
  const { q, category } = req.query;
  let result = kb;
  if (category) result = result.filter(e => e.category === category);
  if (q) result = searchKB(kb, q, 20);
  res.json({ total: kb.length, shown: result.length, entries: result });
});

// 手动添加知识库条目
app.post('/api/kb', (req, res) => {
  const { question, answer, category } = req.body;
  if (!question || !answer) return res.status(400).json({ error: 'question 和 answer 必填' });
  const kb = loadKB();
  const entry = addToKB(kb, question, answer, category || '手动添加', true);
  res.json({ ok: !!entry, entry });
});

// 聊天记录导入：AI 自动提取 Q&A
app.post('/api/import', async (req, res) => {
  const { text } = req.body;
  if (!text || text.trim().length < 10) {
    return res.status(400).json({ error: '请粘贴至少一段聊天记录' });
  }

  const extractPrompt = `你是一个数据提取助手。下面是一段聊天记录，请从中提取出有价值的Q&A对。

提取规则：
1. 找出有实际业务价值的问题和对应的回答
2. 纯闲聊、打招呼、表情包、无实质内容的对话请忽略
3. 一个问题可能跨多条消息，回答也可能跨多条消息——请合并
4. 如果同一个问题出现多次，只保留信息最完整的那条
5. 答案应该独立完整，脱离上下文也能看懂

返回格式：纯JSON数组，不要markdown包装
[
  {"question": "问题内容", "answer": "回答内容", "category": "分类（如退款/佣金/产品/账号/其他）"},
  ...
]

如果没有任何有价值的Q&A，返回空数组: []

聊天记录：
${text.slice(0, 8000)}`;

  try {
    const response = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${API_KEY}`
      },
      body: JSON.stringify({
        model: process.env.MODEL || 'gpt-5.5',
        messages: [{ role: 'user', content: extractPrompt }],
        temperature: 0.3,
        max_tokens: 3000
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      return res.status(response.status).json({ error: `提取失败: ${errText.slice(0, 200)}` });
    }

    const data = await response.json();
    const content = data.choices?.[0]?.message?.content || '[]';

    // 解析 JSON
    let pairs = [];
    try {
      // 清洗可能包裹的 markdown 代码块
      const clean = content.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
      pairs = JSON.parse(clean);
    } catch {
      // 尝试从中间提取 JSON 数组
      const match = content.match(/\[[\s\S]*\]/);
      if (match) {
        try { pairs = JSON.parse(match[0]); } catch {}
      }
    }

    if (!Array.isArray(pairs) || pairs.length === 0) {
      return res.json({ extracted: 0, pairs: [], message: '未提取到有价值的Q&A' });
    }

    // 批量存入知识库
    const kb = loadKB();
    let added = 0;
    const addedPairs = [];
    for (const p of pairs) {
      if (p.question && p.answer) {
        const entry = addToKB(kb, p.question, p.answer, p.category || '聊天记录导入');
        if (entry) {
          added++;
          addedPairs.push(entry);
        }
      }
    }

    res.json({ extracted: pairs.length, added, pairs: addedPairs });
  } catch (err) {
    console.error('导入失败:', err);
    res.status(500).json({ error: `导入失败: ${err.message}` });
  }
});

// 删除知识库条目
app.delete('/api/kb/:id', (req, res) => {
  const kb = loadKB();
  const idx = kb.findIndex(e => e.id === parseInt(req.params.id));
  if (idx === -1) return res.status(404).json({ error: '条目不存在' });
  kb.splice(idx, 1);
  saveKB(kb);
  res.json({ ok: true, deleted: req.params.id });
});

// 对话归档列表
app.get('/api/archives', (req, res) => {
  res.json(listArchives());
});

// 查看指定归档
app.get('/api/archive/:file', (req, res) => {
  const data = readArchive(req.params.file);
  if (data) res.json(data);
  else res.status(404).json({ error: 'not found' });
});

// 健康检查
app.get('/api/health', (req, res) => {
  const kb = loadKB();
  res.json({
    ok: true,
    hasApiKey: !!API_KEY,
    baseUrl: BASE_URL,
    kbEntries: kb.length,
    model: process.env.MODEL || 'gpt-5.5'
  });
});

// ========== 启动 ==========
const PORT = process.env.PORT || 3456;
app.listen(PORT, () => {
  const kb = loadKB();
  console.log(`\n  🤖 知识库问答助手 已启动`);
  console.log(`  📍 http://localhost:${PORT}`);
  console.log(`  📚 知识库：${kb.length} 条`);
  console.log(`  🧠 模型：${process.env.MODEL || 'gpt-5.5'}`);
  console.log(`  🌐 ${BASE_URL}\n`);
});
