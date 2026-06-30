/**
 * CLUB NOIR — Plataforma de Conteúdo Exclusivo
 * ──────────────────────────────────────────────
 * Backend single-file  |  Express + Mongoose + JWT
 * v2.0 — hierarquia cumulativa, texto, admin CRUD, rate-limit, logs
 */

require('dotenv').config();

const express  = require('express');
const mongoose = require('mongoose');
const cors     = require('cors');
const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const multer   = require('multer');
const path     = require('path');
const fs       = require('fs');

const app = express();

// ════════════════════════════════════════════════════════════════════
// 1. CONFIGURAÇÃO BASE
// ════════════════════════════════════════════════════════════════════

const PORT           = process.env.PORT             || 3000;
const JWT_SECRET     = process.env.JWT_SECRET       || 'clubnoir-secret-change-me';
const ADMIN_EMAIL    = process.env.ADMIN_EMAIL      || 'admin@clubnoir.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD   || 'admin123';
const PAGAMENTO_NUM  = process.env.PAGAMENTO_NUMERO || '871631824';
const IS_VERCEL      = !!process.env.VERCEL;

/** Acesso CUMULATIVO por plano — a correção mais importante */
const PLANO_ACESSO = {
  basico: ['basico'],
  medio:  ['basico', 'medio'],
  pro:    ['basico', 'medio', 'pro'],
};

const PLANOS_DEFAULT = {
  basico: { nome: 'Básico', valor: 99  },
  medio:  { nome: 'Médio',  valor: 199 },
  pro:    { nome: 'Pro',    valor: 399 },
};

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// ════════════════════════════════════════════════════════════════════
// 2. BASE DE DADOS
// ════════════════════════════════════════════════════════════════════

let dbPromise = null;
function connectDB() {
  if (!process.env.MONGODB_URI) return Promise.reject(new Error('MONGODB_URI não definida'));
  if (!dbPromise) {
    mongoose.set('strictQuery', true);
    dbPromise = mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 })
      .then(c => { console.log('✅ MongoDB conectado'); return c; })
      .catch(err => { dbPromise = null; throw err; });
  }
  return dbPromise;
}

app.use('/api', async (req, res, next) => {
  try { await connectDB(); next(); }
  catch { res.status(503).json({ erro: 'Base de dados indisponível.' }); }
});

// ════════════════════════════════════════════════════════════════════
// 3. MODELOS
// ════════════════════════════════════════════════════════════════════

const { Schema } = mongoose;

// ── Utilizador ───────────────────────────────────────────────────────
const UserSchema = new Schema({
  email:         { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash:  { type: String, required: true },
  nome:          { type: String, required: true, trim: true },
  plano:         { type: String, enum: ['basico', 'medio', 'pro', null], default: null },
  assinaturaAte: { type: Date, default: null },
  suspenso:      { type: Boolean, default: false },
  criadoEm:     { type: Date, default: Date.now },
});
const User = mongoose.models.User || mongoose.model('User', UserSchema);

// ── Pagamento ────────────────────────────────────────────────────────
const PagamentoSchema = new Schema({
  utilizador:  { type: Schema.Types.ObjectId, ref: 'User', required: true },
  plano:       { type: String, enum: ['basico', 'medio', 'pro'], required: true },
  txId:        { type: String, required: true, unique: true },
  valor:       { type: Number, required: true },
  telefoneRem: { type: String, default: '' },
  smsOriginal: { type: String, required: true },
  status:      { type: String, enum: ['aprovado', 'rejeitado'], default: 'aprovado' },
  criadoEm:   { type: Date, default: Date.now },
});
const Pagamento = mongoose.models.Pagamento || mongoose.model('Pagamento', PagamentoSchema);

// ── Conteúdo ─────────────────────────────────────────────────────────
const ConteudoSchema = new Schema({
  janela:        { type: String, enum: ['basico', 'medio', 'pro'], required: true },
  tipo:          { type: String, enum: ['foto', 'video', 'texto'], required: true },
  dados:         { type: Buffer, default: () => Buffer.alloc(0) },
  mimeType:      { type: String, default: 'text/plain' },
  tamanho:       { type: Number, default: 0 },
  legenda:       { type: String, default: '' },
  texto:         { type: String, default: '' },          // apenas para tipo 'texto'
  destacado:     { type: Boolean, default: false },
  visualizacoes: { type: Number, default: 0 },
  reacoes:       { type: Map, of: Number, default: {} },
  criadoEm:     { type: Date, default: Date.now },
});
const Conteudo = mongoose.models.Conteudo || mongoose.model('Conteudo', ConteudoSchema);

// ── Admin ────────────────────────────────────────────────────────────
const AdminSchema = new Schema({
  email:        { type: String, unique: true, lowercase: true },
  passwordHash: { type: String },
});
const Admin = mongoose.models.Admin || mongoose.model('Admin', AdminSchema);

// ── Log Administrativo ───────────────────────────────────────────────
const AdminLogSchema = new Schema({
  acao:     { type: String, required: true },
  detalhes: { type: Object, default: {} },
  criadoEm:{ type: Date, default: Date.now },
});
const AdminLog = mongoose.models.AdminLog || mongoose.model('AdminLog', AdminLogSchema);

// ── Configurações ────────────────────────────────────────────────────
const SettingsSchema = new Schema({
  key:          { type: String, unique: true, required: true },
  value:        { type: Schema.Types.Mixed },
  atualizadoEm:{ type: Date, default: Date.now },
});
const Settings = mongoose.models.Settings || mongoose.model('Settings', SettingsSchema);

// ── Pedido de redefinição de senha ─────────────────────────────────────
const PasswordRequestSchema = new Schema({
  utilizador: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  canal:      { type: String, enum: ['telefone', 'email'], required: true },
  contacto:   { type: String, required: true },
  status:     { type: String, enum: ['pendente', 'enviado'], default: 'pendente' },
  criadoEm:  { type: Date, default: Date.now },
  resolvidoEm: { type: Date, default: null },
});
const PasswordRequest = mongoose.models.PasswordRequest || mongoose.model('PasswordRequest', PasswordRequestSchema);

// ════════════════════════════════════════════════════════════════════
// 4. UTILITÁRIOS
// ════════════════════════════════════════════════════════════════════

// ── JWT ──────────────────────────────────────────────────────────────
function gerarToken(payload, expiresIn = '7d') {
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
}
function verificarToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

// ── Auth middlewares ─────────────────────────────────────────────────
function userAuth(req, res, next) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return res.status(401).json({ erro: 'Não autenticado.' });
  try {
    req.user = verificarToken(h.slice(7));
    if (!req.user.userId) throw new Error();
    next();
  } catch { res.status(401).json({ erro: 'Token inválido ou expirado.' }); }
}

function adminAuth(req, res, next) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return res.status(401).json({ erro: 'Não autenticado.' });
  try {
    const payload = verificarToken(h.slice(7));
    // aceita token de admin directo OU token de utilizador com isAdmin:true
    if (!payload.adminId && !payload.isAdmin) throw new Error();
    req.admin = payload;
    next();
  } catch { res.status(401).json({ erro: 'Token de admin inválido.' }); }
}

// ── Rate Limiter (login) ─────────────────────────────────────────────
const loginMap = new Map(); // ip → { count, blockedUntil }

function rateLimitLogin(req, res, next) {
  const ip  = req.ip || req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  const d   = loginMap.get(ip) || { count: 0, blockedUntil: 0 };
  if (d.blockedUntil > now) {
    const s = Math.ceil((d.blockedUntil - now) / 1000);
    return res.status(429).json({ erro: `Demasiadas tentativas. Tenta novamente em ${s}s.` });
  }
  req._loginIp = ip;
  next();
}
function falhaLogin(ip) {
  const d = loginMap.get(ip) || { count: 0, blockedUntil: 0 };
  d.count++;
  if (d.count >= 5) { d.blockedUntil = Date.now() + 15 * 60 * 1000; d.count = 0; }
  loginMap.set(ip, d);
}
function sucessoLogin(ip) { loginMap.delete(ip); }

// ── Parser de SMS ────────────────────────────────────────────────────
function parseSMS(sms) {
  if (!sms || typeof sms !== 'string') return null;
  const s = sms.trim();
  let txId = null;
  for (const rx of [
    /\bID da transac[aã]o[:\s]*([A-Z0-9.]{6,40}?)\.?\s/i,
    /\bID[:\s#]*([A-Z0-9]{6,30})/i,
    /\bRef[:\s#]*([A-Z0-9]{6,30})/i,
    /\bTransac[aã]o[:\s#]*([A-Z0-9]{6,30})/i,
    /\bConfirmado\s+([A-Z0-9]{8,20})/i,
    /\b(MP\d{6,}[A-Z0-9]+)/i,
    /\b(EM\d{10,})/i,
  ]) { const m = s.match(rx); if (m) { txId = m[1].toUpperCase().replace(/\.$/, ''); break; } }

  let valor = null;
  for (const rx of [
    /Transferiu\s+([\d,.]+)\s*MT/i,
    /Transferiste\s+([\d,.]+)\s*MT/i,
    /montante[:\s]*([\d,.]+)\s*MT/i,
    /Valor[:\s]*([\d,.]+)\s*MT/i,
    /([\d,.]+)\s*MT/i,
  ]) { const m = s.match(rx); if (m) { valor = parseFloat(m[1].replace(',', '.')); break; } }

  let destinatario = null;
  for (const rx of [
    /para[:\s+]*\+?(258)?(\d{9})/i,
    /Para[:\s]*\+?(258)?(\d{9})/i,
    /para\s+\+?(\d{9,12})/i,
    /MPESA\s+(\d{9})/i,
    /M-?PESA\s+(\d{9})/i,
  ]) {
    const m = s.match(rx);
    if (m) { destinatario = (m[2] || m[1]).replace(/^258/, ''); break; }
  }
  return { txId, valor, destinatario };
}

// ── Multer (memória — Vercel-compatible) ─────────────────────────────
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter(req, file, cb) {
    if (/^(image|video)\//.test(file.mimetype)) cb(null, true);
    else cb(new Error('Apenas imagens e vídeos são aceites.'));
  },
});

// ── Helpers ──────────────────────────────────────────────────────────
function perfilPublico(user) {
  const isAdmin = user.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase();
  return {
    _id:           user._id,
    email:         user.email,
    nome:          user.nome,
    plano:         isAdmin ? 'pro' : user.plano,
    assinaturaAte: isAdmin ? new Date('2099-12-31') : user.assinaturaAte,
    suspenso:      user.suspenso,
    criadoEm:     user.criadoEm,
    isAdmin,
  };
}

function semDados(c) {
  const obj = c.toObject ? c.toObject() : { ...c };
  delete obj.dados;
  return obj;
}

async function getSettings() {
  const items = await Settings.find().lean();
  const s = {
    pagamento_numero: PAGAMENTO_NUM,
    preco_basico: PLANOS_DEFAULT.basico.valor,
    preco_medio:  PLANOS_DEFAULT.medio.valor,
    preco_pro:    PLANOS_DEFAULT.pro.valor,
    dias_assinatura: 7,
  };
  items.forEach(i => { s[i.key] = i.value; });
  return s;
}

function planosLive(s) {
  return {
    basico: { nome: 'Básico', valor: Number(s.preco_basico) },
    medio:  { nome: 'Médio',  valor: Number(s.preco_medio)  },
    pro:    { nome: 'Pro',    valor: Number(s.preco_pro)    },
  };
}

async function log(acao, detalhes = {}) {
  try { await AdminLog.create({ acao, detalhes }); } catch (_) {}
}

// ── Seed Admin ───────────────────────────────────────────────────────
async function seedAdmin() {
  const hash  = await bcrypt.hash(ADMIN_PASSWORD, 12);
  const existe = await Admin.findOne({ email: ADMIN_EMAIL });
  if (!existe) {
    await Admin.create({ email: ADMIN_EMAIL, passwordHash: hash });
    console.log(`✅ Admin criado: ${ADMIN_EMAIL}`);
  } else {
    await Admin.updateOne({ email: ADMIN_EMAIL }, { $set: { passwordHash: hash } });
    console.log(`🔄 Admin actualizado: ${ADMIN_EMAIL}`);
  }
}

// ════════════════════════════════════════════════════════════════════
// 5. ROTAS PÚBLICAS / AUTH
// ════════════════════════════════════════════════════════════════════

app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password, nome } = req.body;
    if (!email || !password || !nome)
      return res.status(400).json({ erro: 'Email, password e nome são obrigatórios.' });
    if (password.length < 6)
      return res.status(400).json({ erro: 'Password deve ter pelo menos 6 caracteres.' });
    if (await User.findOne({ email: email.toLowerCase() }))
      return res.status(409).json({ erro: 'Este email já está registado.' });

    const hash = await bcrypt.hash(password, 12);
    const user = await User.create({ email, passwordHash: hash, nome });
    const isAdmin = user.email === ADMIN_EMAIL.toLowerCase();
    const token   = gerarToken({ userId: user._id, isAdmin });
    res.status(201).json({ ok: true, token, user: perfilPublico(user) });
  } catch { res.status(500).json({ erro: 'Erro ao registar.' }); }
});

app.post('/api/auth/login', rateLimitLogin, async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email: email?.toLowerCase() });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      falhaLogin(req._loginIp);
      return res.status(401).json({ erro: 'Credenciais inválidas.' });
    }
    if (user.suspenso)
      return res.status(403).json({ erro: 'Conta suspensa. Contacte o suporte.' });

    sucessoLogin(req._loginIp);
    const isAdmin = user.email === ADMIN_EMAIL.toLowerCase();
    const token   = gerarToken({ userId: user._id, isAdmin });
    res.json({ ok: true, token, user: perfilPublico(user) });
  } catch { res.status(500).json({ erro: 'Erro ao fazer login.' }); }
});

// ── Esqueci a senha: criar pedido (utilizador escolhe canal de contacto) ──
app.post('/api/auth/esqueci-senha', async (req, res) => {
  try {
    const { email, canal, contacto } = req.body;
    if (!email || !canal || !contacto)
      return res.status(400).json({ erro: 'Email, canal e contacto são obrigatórios.' });
    if (!['telefone', 'email'].includes(canal))
      return res.status(400).json({ erro: 'Canal inválido.' });

    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user) return res.status(404).json({ erro: 'Não existe conta com este email.' });

    await PasswordRequest.create({ utilizador: user._id, canal, contacto: contacto.trim() });
    await log('pedido_senha', { email: user.email, canal });
    res.status(201).json({ ok: true, mensagem: 'Pedido enviado. A equipa vai entrar em contacto contigo em breve.' });
  } catch { res.status(500).json({ erro: 'Erro ao registar pedido.' }); }
});

app.get('/api/me', userAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user.userId).lean();
    if (!user) return res.status(404).json({ erro: 'Utilizador não encontrado.' });
    res.json({ user: perfilPublico(user) });
  } catch { res.status(500).json({ erro: 'Erro ao carregar perfil.' }); }
});

// ── Info de pagamento (número + planos dinâmicos) ────────────────────
app.get('/api/pagamento/info', async (req, res) => {
  try {
    const s = await getSettings();
    res.json({ numero: s.pagamento_numero, planos: planosLive(s) });
  } catch { res.json({ numero: PAGAMENTO_NUM, planos: PLANOS_DEFAULT }); }
});

// ── Validar pagamento ────────────────────────────────────────────────
app.post('/api/pagamento/validar', userAuth, async (req, res) => {
  try {
    const { plano, sms } = req.body;
    const s    = await getSettings();
    const PLIV = planosLive(s);
    if (!PLIV[plano]) return res.status(400).json({ erro: 'Plano inválido.' });
    if (!sms || sms.trim().length < 20)
      return res.status(400).json({ erro: 'SMS inválido ou muito curto.' });

    const parsed = parseSMS(sms);
    if (!parsed?.txId || parsed.valor === null)
      return res.status(422).json({ erro: 'Não foi possível extrair dados da mensagem. Cola o SMS completo.' });

    if (await Pagamento.findOne({ txId: parsed.txId }))
      return res.status(409).json({ erro: 'Este comprovante já foi utilizado.' });

    if (parsed.valor !== PLIV[plano].valor)
      return res.status(422).json({
        erro: `Valor incorreto. ${PLIV[plano].nome} custa ${PLIV[plano].valor} MT, mas o SMS indica ${parsed.valor} MT.`,
      });

    const numEsp = s.pagamento_numero.replace(/^(258|\+258)/, '').replace(/\D/g, '');
    if (parsed.destinatario && parsed.destinatario.replace(/\D/g, '') !== numEsp)
      return res.status(422).json({ erro: 'A transferência não foi para o número oficial do Club Noir.' });

    const dias = parseInt(s.dias_assinatura) || 7;
    await Pagamento.create({
      utilizador: req.user.userId, plano, txId: parsed.txId,
      valor: parsed.valor, telefoneRem: parsed.destinatario || '', smsOriginal: sms,
    });

    const ate  = new Date(Date.now() + dias * 86400000);
    const user = await User.findByIdAndUpdate(req.user.userId, { plano, assinaturaAte: ate }, { new: true }).lean();
    res.json({
      ok: true,
      mensagem: `Acesso ao plano ${PLIV[plano].nome} activado! Válido até ${ate.toLocaleDateString('pt-MZ')}.`,
      user: perfilPublico(user),
    });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ erro: 'Comprovante já utilizado.' });
    console.error(err);
    res.status(500).json({ erro: 'Erro ao processar pagamento.' });
  }
});

// ── Migração de plano ────────────────────────────────────────────────
app.post('/api/pagamento/migrar', userAuth, async (req, res) => {
  try {
    const { plano, sms } = req.body;
    const s    = await getSettings();
    const PLIV = planosLive(s);
    if (!PLIV[plano]) return res.status(400).json({ erro: 'Plano inválido.' });

    const userAtual = await User.findById(req.user.userId).lean();
    if (!userAtual?.plano || !userAtual?.assinaturaAte || new Date(userAtual.assinaturaAte) < new Date())
      return res.status(400).json({ erro: 'Sem assinatura activa para migrar.' });
    if (userAtual.plano === plano)
      return res.status(400).json({ erro: 'Já está neste plano.' });

    const parsed = parseSMS(sms);
    if (!parsed?.txId || parsed.valor === null)
      return res.status(422).json({ erro: 'SMS inválida ou incompleta.' });
    if (await Pagamento.findOne({ txId: parsed.txId }))
      return res.status(409).json({ erro: 'Comprovante já utilizado.' });
    if (parsed.valor !== PLIV[plano].valor)
      return res.status(422).json({ erro: `Valor incorreto para o plano ${PLIV[plano].nome} (${PLIV[plano].valor} MT).` });

    const numEsp = s.pagamento_numero.replace(/^(258|\+258)/, '').replace(/\D/g, '');
    if (parsed.destinatario && parsed.destinatario.replace(/\D/g, '') !== numEsp)
      return res.status(422).json({ erro: 'Número de destino incorrecto.' });

    const dias = parseInt(s.dias_assinatura) || 7;
    await Pagamento.create({
      utilizador: req.user.userId, plano, txId: parsed.txId,
      valor: parsed.valor, telefoneRem: parsed.destinatario || '', smsOriginal: sms,
    });

    const ate  = new Date(Date.now() + dias * 86400000);
    const user = await User.findByIdAndUpdate(req.user.userId, { plano, assinaturaAte: ate }, { new: true }).lean();
    res.json({
      ok: true,
      mensagem: `Plano actualizado para ${PLIV[plano].nome}! Novo acesso válido por ${dias} dias.`,
      user: perfilPublico(user),
    });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ erro: 'Comprovante já utilizado.' });
    res.status(500).json({ erro: 'Erro ao migrar plano.' });
  }
});

// ── Histórico de pagamentos do membro ────────────────────────────────
app.get('/api/me/pagamentos', userAuth, async (req, res) => {
  try {
    const pagamentos = await Pagamento.find({ utilizador: req.user.userId })
      .sort({ criadoEm: -1 }).lean();
    res.json({ pagamentos });
  } catch { res.status(500).json({ erro: 'Erro ao carregar histórico.' }); }
});

// ════════════════════════════════════════════════════════════════════
// 6. ROTAS DE CONTEÚDO (feed + media + reacções)
// ════════════════════════════════════════════════════════════════════

app.get('/api/feed', userAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user.userId).lean();
    if (!user) return res.status(404).json({ erro: 'Utilizador não encontrado.' });

    const isAdmin = user.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase();

    if (!isAdmin && user.suspenso)
      return res.status(403).json({ erro: 'Conta suspensa. Contacta o suporte.' });
    if (!isAdmin && (!user.plano || !user.assinaturaAte || new Date(user.assinaturaAte) < new Date()))
      return res.status(403).json({ erro: 'Sem assinatura activa. Subscreve um plano para aceder ao conteúdo.' });

    // ← HIERARQUIA CUMULATIVA
    const janelas   = isAdmin ? ['basico', 'medio', 'pro'] : (PLANO_ACESSO[user.plano] || [user.plano]);
    const conteudos = await Conteudo.find({ janela: { $in: janelas } })
      .select('-dados')
      .sort({ destacado: -1, criadoEm: -1 })
      .lean();

    res.json({ janela: isAdmin ? 'pro' : user.plano, conteudos });
  } catch { res.status(500).json({ erro: 'Erro ao carregar feed.' }); }
});

app.get('/api/conteudo/:id/media', userAuth, async (req, res) => {
  try {
    const user    = await User.findById(req.user.userId).lean();
    const isAdmin = user?.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase();

    if (!isAdmin && (!user?.plano || !user?.assinaturaAte || new Date(user.assinaturaAte) < new Date()))
      return res.status(403).json({ erro: 'Sem assinatura activa.' });

    const janelas = isAdmin ? ['basico','medio','pro'] : (PLANO_ACESSO[user.plano] || [user.plano]);
    const c = await Conteudo.findOne({ _id: req.params.id, janela: { $in: janelas } });
    if (!c) return res.status(404).json({ erro: 'Conteúdo não encontrado.' });

    // Registar visualização (sem bloquear resposta)
    Conteudo.updateOne({ _id: c._id }, { $inc: { visualizacoes: 1 } }).catch(() => {});

    res.set('Content-Type', c.mimeType);
    res.set('Cache-Control', 'private, max-age=3600');
    res.send(c.dados);
  } catch { res.status(500).json({ erro: 'Erro ao servir media.' }); }
});

app.post('/api/conteudo/:id/reagir', userAuth, async (req, res) => {
  try {
    const user    = await User.findById(req.user.userId).lean();
    const isAdmin = user?.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase();

    if (!isAdmin && (!user?.plano || !user?.assinaturaAte || new Date(user.assinaturaAte) < new Date()))
      return res.status(403).json({ erro: 'Sem assinatura activa.' });

    const { emoji } = req.body;
    const EMOJIS_OK = ['🍆','🍼','🔥','😍','🍑','🥵','👎🏾'];
    if (!EMOJIS_OK.includes(emoji)) return res.status(400).json({ erro: 'Emoji inválido.' });

    const janelas = isAdmin ? ['basico','medio','pro'] : (PLANO_ACESSO[user.plano] || [user.plano]);
    const c = await Conteudo.findOne({ _id: req.params.id, janela: { $in: janelas } });
    if (!c) return res.status(404).json({ erro: 'Conteúdo não encontrado.' });

    c.reacoes.set(emoji, (c.reacoes.get(emoji) || 0) + 1);
    await c.save();
    res.json({ ok: true, reacoes: Object.fromEntries(c.reacoes) });
  } catch { res.status(500).json({ erro: 'Erro ao registar reacção.' }); }
});

// ════════════════════════════════════════════════════════════════════
// 7. ROTAS DE ADMIN
// ════════════════════════════════════════════════════════════════════

// ── Login Admin ──────────────────────────────────────────────────────
app.post('/api/admin/login', rateLimitLogin, async (req, res) => {
  try {
    const { email, password } = req.body;
    const admin = await Admin.findOne({ email: email?.toLowerCase() });
    if (!admin || !(await bcrypt.compare(password, admin.passwordHash))) {
      falhaLogin(req._loginIp);
      return res.status(401).json({ erro: 'Credenciais de admin inválidas.' });
    }
    sucessoLogin(req._loginIp);
    const token = gerarToken({ adminId: admin._id }, '12h');
    await log('admin_login', { email });
    res.json({ ok: true, token });
  } catch { res.status(500).json({ erro: 'Erro no login de admin.' }); }
});

// ── Dashboard ─────────────────────────────────────────────────────────
app.get('/api/admin/dashboard', adminAuth, async (req, res) => {
  try {
    const agora = new Date();
    const [totalUsers, totalSuspensos, pagamentos, conteudos, ativosAgg, expiradosAgg, receitaAgg] = await Promise.all([
      User.countDocuments(),
      User.countDocuments({ suspenso: true }),
      Pagamento.find().sort({ criadoEm: -1 }).limit(20).populate('utilizador','nome email').lean(),
      Conteudo.aggregate([{ $group: { _id: { janela: '$janela', tipo: '$tipo' }, count: { $sum: 1 } } }]),
      User.aggregate([
        { $match: { assinaturaAte: { $gte: agora }, plano: { $ne: null }, suspenso: { $ne: true } } },
        { $group: { _id: '$plano', count: { $sum: 1 } } },
      ]),
      User.aggregate([
        { $match: { $or: [{ assinaturaAte: { $lt: agora } }, { plano: null }] } },
        { $group: { _id: '$plano', count: { $sum: 1 } } },
      ]),
      Pagamento.aggregate([{ $group: { _id: '$plano', total: { $sum: '$valor' }, count: { $sum: 1 } } }]),
    ]);

    const receitaTotal = receitaAgg.reduce((a, b) => a + b.total, 0);
    res.json({ totalUsers, totalSuspensos, pagamentos, conteudos, ativosAgg, expiradosAgg, receitaAgg, receitaTotal });
  } catch (err) {
    console.error(err);
    res.status(500).json({ erro: 'Erro ao carregar dashboard.' });
  }
});

// ── Conteúdo: publicar ────────────────────────────────────────────────
app.post('/api/admin/conteudo', adminAuth, upload.single('ficheiro'), async (req, res) => {
  try {
    const { janela, legenda, tipo, texto } = req.body;
    if (!['basico','medio','pro'].includes(janela))
      return res.status(400).json({ erro: 'Janela inválida.' });

    if (tipo === 'texto') {
      if (!texto?.trim()) return res.status(400).json({ erro: 'O campo texto é obrigatório.' });
      const c = await Conteudo.create({
        janela, tipo: 'texto', dados: Buffer.alloc(0),
        mimeType: 'text/plain', tamanho: 0, legenda: legenda || '', texto: texto.trim(),
      });
      await log('publicar_texto', { janela, legenda });
      return res.status(201).json({ ok: true, conteudo: semDados(c) });
    }

    if (!req.file) return res.status(400).json({ erro: 'Nenhum ficheiro enviado.' });
    const tipoReal = req.file.mimetype.startsWith('video/') ? 'video' : 'foto';
    const c = await Conteudo.create({
      janela, tipo: tipoReal,
      dados: req.file.buffer, mimeType: req.file.mimetype,
      tamanho: req.file.size, legenda: legenda || '',
    });
    await log('publicar_' + tipoReal, { janela, tamanho: req.file.size });
    res.status(201).json({ ok: true, conteudo: semDados(c) });
  } catch { res.status(500).json({ erro: 'Erro ao guardar conteúdo.' }); }
});

// ── Conteúdo: listar (com filtros) ───────────────────────────────────
app.get('/api/admin/conteudo', adminAuth, async (req, res) => {
  try {
    const { janela, tipo, q, destacado } = req.query;
    const filtro = {};
    if (janela)            filtro.janela    = janela;
    if (tipo)              filtro.tipo      = tipo;
    if (destacado === 'true') filtro.destacado = true;
    if (q)                 filtro.legenda   = { $regex: q, $options: 'i' };

    const conteudos = await Conteudo.find(filtro)
      .select('-dados')
      .sort({ destacado: -1, criadoEm: -1 })
      .lean();
    res.json({ conteudos });
  } catch { res.status(500).json({ erro: 'Erro ao listar conteúdos.' }); }
});

// ── Conteúdo: editar (legenda, janela, destacado, texto) ─────────────
app.patch('/api/admin/conteudo/:id', adminAuth, async (req, res) => {
  try {
    const { legenda, janela, destacado, texto } = req.body;
    const upd = {};
    if (legenda !== undefined)                              upd.legenda   = legenda;
    if (janela && ['basico','medio','pro'].includes(janela)) upd.janela   = janela;
    if (destacado !== undefined)                            upd.destacado = Boolean(destacado);
    if (texto !== undefined)                                upd.texto     = texto;

    const c = await Conteudo.findByIdAndUpdate(req.params.id, { $set: upd }, { new: true }).select('-dados');
    if (!c) return res.status(404).json({ erro: 'Conteúdo não encontrado.' });
    await log('editar_conteudo', { id: req.params.id, ...upd });
    res.json({ ok: true, conteudo: c });
  } catch { res.status(500).json({ erro: 'Erro ao editar conteúdo.' }); }
});

// ── Conteúdo: apagar ─────────────────────────────────────────────────
app.delete('/api/admin/conteudo/:id', adminAuth, async (req, res) => {
  try {
    const c = await Conteudo.findByIdAndDelete(req.params.id);
    if (!c) return res.status(404).json({ erro: 'Conteúdo não encontrado.' });
    await log('apagar_conteudo', { id: req.params.id, tipo: c.tipo, janela: c.janela });
    res.json({ ok: true });
  } catch { res.status(500).json({ erro: 'Erro ao apagar conteúdo.' }); }
});

// ── Utilizadores: listar (com filtros) ───────────────────────────────
app.get('/api/admin/users', adminAuth, async (req, res) => {
  try {
    const { q, plano, status } = req.query;
    const filtro = {};
    if (q)     filtro.$or   = [{ nome: { $regex: q, $options: 'i' } }, { email: { $regex: q, $options: 'i' } }];
    if (plano && ['basico','medio','pro'].includes(plano)) filtro.plano = plano;
    if (status === 'ativo')    filtro.assinaturaAte = { $gte: new Date() };
    if (status === 'suspenso') filtro.suspenso       = true;

    const users = await User.find(filtro).select('-passwordHash').sort({ criadoEm: -1 }).lean();

    // Anexar o número de telefone do último pagamento de cada utilizador
    const ultimosPagamentos = await Pagamento.aggregate([
      { $sort: { criadoEm: -1 } },
      { $group: { _id: '$utilizador', telefoneRem: { $first: '$telefoneRem' } } },
    ]);
    const telefonePorUser = new Map(ultimosPagamentos.map(p => [String(p._id), p.telefoneRem]));
    users.forEach(u => { u.telefoneRem = telefonePorUser.get(String(u._id)) || ''; });

    res.json({ users });
  } catch { res.status(500).json({ erro: 'Erro ao listar utilizadores.' }); }
});

// ── Utilizadores: revogar assinatura ─────────────────────────────────
app.patch('/api/admin/users/:id/revogar', adminAuth, async (req, res) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.params.id, { plano: null, assinaturaAte: null }, { new: true }
    ).select('-passwordHash');
    if (!user) return res.status(404).json({ erro: 'Utilizador não encontrado.' });
    await log('revogar_assinatura', { userId: req.params.id, email: user.email });
    res.json({ ok: true, user });
  } catch { res.status(500).json({ erro: 'Erro ao revogar assinatura.' }); }
});

// ── Utilizadores: alterar plano ───────────────────────────────────────
app.patch('/api/admin/users/:id/plano', adminAuth, async (req, res) => {
  try {
    const { plano, dias } = req.body;
    if (plano && !['basico','medio','pro'].includes(plano))
      return res.status(400).json({ erro: 'Plano inválido.' });

    const diasVal = parseInt(dias) || 7;
    const ate     = plano ? new Date(Date.now() + diasVal * 86400000) : null;
    const user    = await User.findByIdAndUpdate(
      req.params.id, { plano: plano || null, assinaturaAte: ate }, { new: true }
    ).select('-passwordHash');
    if (!user) return res.status(404).json({ erro: 'Utilizador não encontrado.' });
    await log('alterar_plano', { userId: req.params.id, plano, dias: diasVal });
    res.json({ ok: true, user });
  } catch { res.status(500).json({ erro: 'Erro ao alterar plano.' }); }
});

// ── Utilizadores: suspender / reativar ────────────────────────────────
app.patch('/api/admin/users/:id/suspender', adminAuth, async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ erro: 'Utilizador não encontrado.' });
    user.suspenso = !user.suspenso;
    await user.save();
    await log(user.suspenso ? 'suspender_user' : 'reativar_user', { userId: req.params.id, email: user.email });
    res.json({ ok: true, suspenso: user.suspenso });
  } catch { res.status(500).json({ erro: 'Erro ao suspender utilizador.' }); }
});

// ── Utilizadores: remover ─────────────────────────────────────────────
app.delete('/api/admin/users/:id', adminAuth, async (req, res) => {
  try {
    const user = await User.findByIdAndDelete(req.params.id);
    if (!user) return res.status(404).json({ erro: 'Utilizador não encontrado.' });
    await log('remover_user', { email: user.email });
    res.json({ ok: true });
  } catch { res.status(500).json({ erro: 'Erro ao remover utilizador.' }); }
});

// ── Utilizadores: redefinir password ─────────────────────────────────
app.post('/api/admin/users/:id/reset-password', adminAuth, async (req, res) => {
  try {
    const { novaPassword } = req.body;
    let pass   = novaPassword?.trim();
    let gerada = false;

    if (!pass) {
      // Gerar password temporária aleatória
      pass   = Math.random().toString(36).slice(-6) + Math.random().toString(36).toUpperCase().slice(-4) + '!';
      gerada = true;
    }
    if (pass.length < 6) return res.status(400).json({ erro: 'Password deve ter pelo menos 6 caracteres.' });

    const hash = await bcrypt.hash(pass, 12);
    const user = await User.findByIdAndUpdate(req.params.id, { passwordHash: hash }, { new: true }).select('-passwordHash');
    if (!user) return res.status(404).json({ erro: 'Utilizador não encontrado.' });
    await log('reset_password', { userId: req.params.id, gerada });
    res.json({ ok: true, novaPassword: gerada ? pass : undefined, gerada });
  } catch { res.status(500).json({ erro: 'Erro ao redefinir password.' }); }
});

// ── Pagamentos (admin) ────────────────────────────────────────────────
app.get('/api/admin/pagamentos', adminAuth, async (req, res) => {
  try {
    const { plano, page = 1 } = req.query;
    const filtro = {};
    if (plano && ['basico','medio','pro'].includes(plano)) filtro.plano = plano;

    const limit = 50;
    const skip  = (parseInt(page) - 1) * limit;
    const [pagamentos, total, porPlano] = await Promise.all([
      Pagamento.find(filtro).sort({ criadoEm: -1 }).limit(limit).skip(skip)
        .populate('utilizador','nome email').lean(),
      Pagamento.countDocuments(filtro),
      Pagamento.aggregate([{ $group: { _id: '$plano', total: { $sum: '$valor' }, count: { $sum: 1 } } }]),
    ]);
    const receitaTotal = porPlano.reduce((a, b) => a + b.total, 0);
    res.json({ pagamentos, total, porPlano, receitaTotal, pages: Math.ceil(total / limit) });
  } catch { res.status(500).json({ erro: 'Erro ao carregar pagamentos.' }); }
});

// ── Configurações ─────────────────────────────────────────────────────
app.get('/api/admin/settings', adminAuth, async (req, res) => {
  try {
    const s = await getSettings();
    res.json({ settings: s });
  } catch { res.status(500).json({ erro: 'Erro ao carregar configurações.' }); }
});

app.patch('/api/admin/settings', adminAuth, async (req, res) => {
  try {
    const chaves = ['pagamento_numero','preco_basico','preco_medio','preco_pro','dias_assinatura'];
    await Promise.all(
      chaves
        .filter(k => req.body[k] !== undefined)
        .map(k => Settings.updateOne(
          { key: k },
          { $set: { value: req.body[k], atualizadoEm: new Date() } },
          { upsert: true }
        ))
    );
    await log('alterar_settings', req.body);
    res.json({ ok: true });
  } catch { res.status(500).json({ erro: 'Erro ao guardar configurações.' }); }
});

// ── Logs administrativos ──────────────────────────────────────────────
app.get('/api/admin/logs', adminAuth, async (req, res) => {
  try {
    const logs = await AdminLog.find().sort({ criadoEm: -1 }).limit(200).lean();
    res.json({ logs });
  } catch { res.status(500).json({ erro: 'Erro ao carregar logs.' }); }
});

// ── Pedidos de senha ("Esqueci a senha") ──────────────────────────────
app.get('/api/admin/pedidos-senha', adminAuth, async (req, res) => {
  try {
    const { status } = req.query;
    const filtro = {};
    if (status && ['pendente','enviado'].includes(status)) filtro.status = status;
    const pedidos = await PasswordRequest.find(filtro)
      .sort({ criadoEm: -1 })
      .populate('utilizador', 'nome email')
      .lean();
    res.json({ pedidos });
  } catch { res.status(500).json({ erro: 'Erro ao listar pedidos de senha.' }); }
});

app.patch('/api/admin/pedidos-senha/:id/resolver', adminAuth, async (req, res) => {
  try {
    const pedido = await PasswordRequest.findByIdAndUpdate(
      req.params.id, { status: 'enviado', resolvidoEm: new Date() }, { new: true }
    ).populate('utilizador', 'nome email');
    if (!pedido) return res.status(404).json({ erro: 'Pedido não encontrado.' });
    await log('pedido_senha_resolvido', { id: req.params.id, email: pedido.utilizador?.email });
    res.json({ ok: true, pedido });
  } catch { res.status(500).json({ erro: 'Erro ao marcar pedido como enviado.' }); }
});

// ════════════════════════════════════════════════════════════════════
// 8. FRONTEND ESTÁTICO + SPA FALLBACK
// ════════════════════════════════════════════════════════════════════

app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => {
  const p = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(p)) res.sendFile(p);
  else res.status(404).json({ erro: 'Frontend não encontrado.' });
});

app.use((err, req, res, _next) => {
  if (err?.code === 'LIMIT_FILE_SIZE')
    return res.status(400).json({ erro: 'Ficheiro demasiado grande (máx. 50MB).' });
  console.error(err?.stack || err);
  res.status(500).json({ erro: err?.message || 'Erro interno.' });
});

// ════════════════════════════════════════════════════════════════════
// ARRANQUE
// ════════════════════════════════════════════════════════════════════
if (!IS_VERCEL && require.main === module) {
  connectDB()
    .then(async () => {
      await seedAdmin();
      app.listen(PORT, () => console.log(`🖤  Club Noir a correr em http://localhost:${PORT}`));
    })
    .catch(err => { console.error('❌ MongoDB:', err.message); process.exit(1); });
}

module.exports = app;