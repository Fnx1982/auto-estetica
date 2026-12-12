// ============================================================
// Auto Estética — API (Cloudflare Worker) — várias empresas
// Cada empresa só enxerga os próprios dados: TODA consulta filtra por empresa_id.
// O painel do dono do sistema (/api/super/...) gerencia as empresas, mas não lista dados de clientes.
// Vínculos (Settings > Bindings):
//   DB        -> banco D1 "auto-estetica-db"            (obrigatório)
//   ARQUIVOS  -> bucket R2 "auto-estetica-arquivos"     (logo, fotos, comprovantes)
// Variáveis (Settings > Variables and Secrets):
//   ALLOWED_ORIGIN    -> endereço(s) do site, separados por vírgula (ex.: https://estetica.fnxholding.com,https://auto-estetica.pages.dev)
//   CHAVE_INSTALACAO  -> (Secret) senha usada só para criar o primeiro dono do sistema
//   RESEND_API_KEY    -> (Secret) chave do Resend, para o "Esqueci minha senha"
//   EMAIL_REMETENTE   -> endereço que envia os e-mails (ex.: nao-responda@avisos.fnxholding.com)
// ============================================================

const MAX_TENTATIVAS = 5;      // erros de senha antes de bloquear
const BLOQUEIO_MIN = 15;       // minutos de bloqueio
const SESSAO_DIAS = 7;         // validade do login
const SUPORTE_HORAS = 2;       // validade do acesso de suporte
const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const PBKDF2_ITER = 100000;    // máximo aceito pelo Workers
const LINK_SENHA_MIN = 30;     // validade do link de redefinir senha
const LINKS_SENHA_POR_HORA = 3; // pedidos por usuário por hora

const CAMPOS_EMPRESA = [
  'nome_fantasia', 'razao_social', 'documento', 'inscricao_municipal', 'whatsapp',
  'instagram', 'endereco', 'horario', 'chave_pix', 'rodape_orcamento', 'cor_principal', 'email_privacidade'
];

export default {
  async fetch(req, env, ctx) {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res;
    try {
      if (!env.DB) throw erro(500, 'Banco D1 não vinculado ao Worker (binding DB).');
      res = await rotear(req, env, ctx);
    } catch (e) {
      if (e && e.status) {
        res = json({ erro: e.message, codigo: e.codigo || undefined, historico: e.historico || undefined }, e.status);
      } else if (String(e && e.message).includes('no such table') || String(e && e.message).includes('no such column')) {
        console.error(e);
        res = json({ erro: 'Banco de dados desatualizado: rode os arquivos da pasta banco no Console do D1.' }, 500);
      } else {
        console.error(e);
        res = json({ erro: 'Erro interno no servidor.' }, 500);
      }
    }
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  }
};

// "env" com a empresa da requisição. Todas as funções usam env.E nas consultas.
function comEmpresa(env, empresaId) {
  if (!Number.isInteger(empresaId) || empresaId <= 0) throw erro(500, 'Empresa inválida.');
  const e = Object.create(env);
  e.E = empresaId;
  return e;
}

// ---------------- Rotas ----------------
async function rotear(req, env, ctx) {
  const url = new URL(req.url);
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const m = req.method;

  if (p === '/api/status' && m === 'GET') return status(env, url.searchParams.get('e'));
  if (p === '/api/login' && m === 'POST') return login(req, env);
  if (p.startsWith('/api/arquivos/') && m === 'GET') return arquivo(p, env);

  // Esqueci minha senha (público)
  if (p === '/api/senha/esqueci' && m === 'POST') return esqueciSenha(req, env, ctx, 'usuario');
  if (p === '/api/super/esqueci' && m === 'POST') return esqueciSenha(req, env, ctx, 'super');
  const ts = p.match(/^\/api\/senha\/token\/([a-f0-9]{48})$/);
  if (ts && m === 'GET') return conferirLinkSenha(env, ts[1]);
  if (p === '/api/senha/redefinir' && m === 'POST') return redefinirSenha(req, env);

  // Painel do dono do sistema
  if (p.startsWith('/api/super/')) return rotasSuper(req, env, p, m);

  // página pública do orçamento (cliente abre pelo link do WhatsApp, sem login)
  const pub = p.match(/^\/api\/publico\/orcamentos\/([a-f0-9]{48})(?:\/(resposta|fotos\/(\d+)))?$/);
  if (pub) {
    if (!pub[2] && m === 'GET') return orcamentoPublico(env, pub[1]);
    if (pub[2] === 'resposta' && m === 'POST') return responderOrcamento(req, env, pub[1]);
    if (pub[3] && m === 'GET') return fotoPublica(env, pub[1], Number(pub[3]));
  }

  const ent = p.match(/^\/api\/publico\/entregas\/([a-f0-9]{48})(?:\/(confirmar|fotos\/(\d+)|avarias\/(\d+)))?$/);
  if (ent) {
    if (!ent[2] && m === 'GET') return entregaPublica(env, ent[1]);
    if (ent[2] === 'confirmar' && m === 'POST') return confirmarEntrega(env, ent[1]);
    if (ent[3] && m === 'GET') return fotoEntregaPublica(env, ent[1], Number(ent[3]));
    if (ent[4] && m === 'GET') return fotoAvariaEntregaPublica(env, ent[1], Number(ent[4]));
  }

  const eu = await autenticar(req, env);
  const envE = comEmpresa(env, eu.empresa_id);
  const r = await rotasGestao(req, envE, eu, p, m);
  if (r) return r;

  if (p === '/api/logout' && m === 'POST') return logout(eu, envE);
  if (p === '/api/me' && m === 'GET') {
    return json({ usuario: publico(eu), empresa: await lerEmpresa(envE), suporte: eu.suporte_por ? { nome: eu.suporte_nome } : null });
  }

  if (p === '/api/empresa' && m === 'GET') return json(await lerEmpresa(envE));
  if (p === '/api/empresa' && m === 'PUT') { exigirAdmin(eu); return salvarEmpresa(req, envE); }
  if (p === '/api/empresa/logo' && m === 'POST') { exigirAdmin(eu); return enviarLogo(req, envE); }
  if (p === '/api/empresa/logo' && m === 'DELETE') { exigirAdmin(eu); return removerLogo(envE); }
  if (p === '/api/suporte/acessos' && m === 'GET') { exigirAdmin(eu); return acessosDaEmpresa(envE); }

  if (p === '/api/usuarios' && m === 'GET') { exigirAdmin(eu); return listarUsuarios(envE); }
  if (p === '/api/usuarios' && m === 'POST') { exigirAdmin(eu); return criarUsuario(req, envE); }
  const mu = p.match(/^\/api\/usuarios\/(\d+)$/);
  if (mu && m === 'DELETE') { exigirAdmin(eu); return excluirUsuario(envE, eu, Number(mu[1])); }
  if (mu && m === 'PUT') { exigirAdmin(eu); return editarUsuario(req, envE, eu, Number(mu[1])); }

  throw erro(404, 'Rota não encontrada.');
}

// ---------------- Status (tela de login) ----------------
async function status(env, codigo) {
  const [sup, emp] = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(*) AS n FROM superadmins /*todas-empresas*/'),
    env.DB.prepare('SELECT COUNT(*) AS n FROM empresa /*todas-empresas*/')
  ]);
  let empresa = null;
  const cod = normalizarCodigo(codigo, false);
  if (cod) {
    const e = await env.DB.prepare('SELECT * FROM empresa WHERE codigo = ? /*todas-empresas: só a marca pública*/').bind(cod).first();
    if (e) empresa = { codigo: e.codigo, nome_fantasia: e.nome_fantasia, cor_principal: e.cor_principal, logo_key: e.logo_key, razao_social: e.razao_social,
      documento: e.documento, endereco: e.endereco, whatsapp: e.whatsapp, email_privacidade: e.email_privacidade };
  }
  return json({ configurado: sup.results[0].n > 0, tem_empresas: emp.results[0].n > 0, empresa });
}

// ---------------- Login / sessão das empresas ----------------
async function verificarBloqueioLogin(env, chave) {
  const t = await env.DB.prepare('SELECT falhas, bloqueado_ate FROM tentativas_login WHERE usuario = ?').bind(chave).first();
  const agora = Date.now();
  if (t && t.bloqueado_ate > agora) {
    const min = Math.ceil((t.bloqueado_ate - agora) / 60000);
    throw erro(429, `Muitas tentativas. Tente novamente em ${min} minuto(s).`);
  }
  return t;
}

async function registrarFalha(env, chave, t) {
  const anteriores = t && t.bloqueado_ate === 0 ? t.falhas : 0;
  const falhas = anteriores + 1;
  const bloqueia = falhas >= MAX_TENTATIVAS;
  await env.DB.prepare(
    `INSERT INTO tentativas_login (usuario, falhas, bloqueado_ate) VALUES (?, ?, ?)
     ON CONFLICT(usuario) DO UPDATE SET falhas = excluded.falhas, bloqueado_ate = excluded.bloqueado_ate`
  ).bind(chave, bloqueia ? 0 : falhas, bloqueia ? Date.now() + BLOQUEIO_MIN * 60000 : 0).run();
  if (bloqueia) throw erro(429, `Muitas tentativas. Login bloqueado por ${BLOQUEIO_MIN} minutos.`);
  return MAX_TENTATIVAS - falhas;
}

async function login(req, env) {
  const b = await corpo(req);
  const codigo = normalizarCodigo(b.codigo, false);
  const usuario = String(b.usuario || '').trim().toLowerCase();
  const senha = String(b.senha || '');
  if (!codigo) throw erro(400, 'Informe o código da empresa.');
  if (!usuario || !senha) throw erro(400, 'Informe usuário e senha.');
  const chave = `${codigo}:${usuario}`;
  const t = await verificarBloqueioLogin(env, chave);

  const emp = await env.DB.prepare('SELECT id, status, motivo_bloqueio, inativa_em FROM empresa WHERE codigo = ? /*todas-empresas: login*/').bind(codigo).first();
  const u = emp ? await env.DB.prepare('SELECT * FROM usuarios WHERE usuario = ? AND empresa_id = ?').bind(`${emp.id}:${usuario}`, emp.id).first() : null;
  // mesmo sem usuário, calcula um hash para não revelar quem existe pelo tempo de resposta
  const ok = u ? await verificarSenha(senha, u.senha_hash) : (await gerarHash(senha), false);

  if (!ok || !u.ativo) {
    const restam = await registrarFalha(env, chave, t);
    if (ok && !u.ativo) throw erro(403, 'Usuário desativado. Fale com o administrador da empresa.');
    throw erro(401, `Código da empresa, usuário ou senha inválidos. Restam ${restam} tentativa(s).`);
  }
  if (emp.status !== 'ativa') throw bloqueada(emp.motivo_bloqueio, emp.inativa_em);

  const token = tokenAleatorio();
  const agora = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM tentativas_login WHERE usuario = ?').bind(chave),
    env.DB.prepare('DELETE FROM sessoes WHERE expira_em < ?').bind(agora),
    env.DB.prepare('INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES (?, ?, ?)')
      .bind(await sha256hex(token), u.id, agora + SESSAO_DIAS * 86400000)
  ]);
  return json({ token, usuario: publico(u), codigo });
}

function bloqueada(motivo, inativa) {
  const e = erro(423, inativa ? 'Esta conta está inativa. Fale com o suporte do sistema para reativar.'
    : 'O acesso desta empresa está suspenso' + (motivo ? `: ${String(motivo).replace(/[.!]+$/, '')}.` : '.') + ' Fale com o suporte do sistema.');
  e.codigo = 'empresa_bloqueada';
  return e;
}

async function logout(eu, env) {
  await env.DB.prepare('DELETE FROM sessoes WHERE token_hash = ?').bind(eu.token_hash).run();
  return json({ ok: true });
}

function tokenDoCabecalho(req) {
  const h = req.headers.get('Authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

async function autenticar(req, env) {
  const token = tokenDoCabecalho(req);
  if (!token) throw erro(401, 'Faça login para continuar.');
  const th = await sha256hex(token);
  const s = await env.DB.prepare(
    `SELECT u.id, u.nome, u.login, u.papel, u.ativo, u.empresa_id, s.expira_em, s.suporte_por,
       e.codigo, e.status AS empresa_status, e.motivo_bloqueio, e.inativa_em, sa.nome AS suporte_nome
     FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id JOIN empresa e ON e.id = u.empresa_id
     LEFT JOIN superadmins sa ON sa.id = s.suporte_por
     WHERE s.token_hash = ? /*todas-empresas: a sessão define a empresa*/`
  ).bind(th).first();
  if (!s || s.expira_em < Date.now() || !s.ativo) throw erro(401, 'Sessão expirada. Faça login novamente.');
  if (s.empresa_status !== 'ativa' && !s.suporte_por) throw bloqueada(s.motivo_bloqueio, s.inativa_em);
  return { ...s, token_hash: th };
}

function exigirAdmin(eu) {
  if (eu.papel !== 'admin') throw erro(403, 'Apenas o administrador pode fazer isso.');
}

// ---------------- Empresa ----------------
async function lerEmpresa(env) {
  const e = await env.DB.prepare('SELECT * FROM empresa WHERE id = ?').bind(env.E).first();
  if (!e) throw erro(404, 'Empresa não encontrada.');
  const { obs_interna, responsavel, contato, motivo_bloqueio, inativa_em, ...pub } = e; // dados internos do dono do sistema não vão para a empresa
  return pub;
}

async function salvarEmpresa(req, env) {
  const b = await corpo(req);
  const sets = [], vals = [];
  for (const c of CAMPOS_EMPRESA) {
    if (!(c in b)) continue;
    let v = b[c] == null ? '' : String(b[c]).trim();
    if (v.length > 300) throw erro(400, `Campo ${c} muito longo.`);
    if (c === 'nome_fantasia' && !v) throw erro(400, 'Nome fantasia é obrigatório.');
    if (c === 'cor_principal' && !/^#[0-9a-fA-F]{6}$/.test(v)) throw erro(400, 'Cor inválida (use #RRGGBB).');
    sets.push(`${c} = ?`);
    vals.push(v || null);
  }
  if (!sets.length) throw erro(400, 'Nada para salvar.');
  await env.DB.prepare(`UPDATE empresa SET ${sets.join(', ')}, atualizado_em = datetime('now') WHERE id = ?`).bind(...vals, env.E).run();
  return json(await lerEmpresa(env));
}

async function enviarLogo(req, env) {
  if (!env.ARQUIVOS) throw erro(500, 'Bucket R2 não vinculado ao Worker (binding ARQUIVOS).');
  const tipos = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
  const tipo = (req.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!tipos[tipo]) throw erro(400, 'Envie a logo em PNG, JPG ou WEBP.');
  const dados = await req.arrayBuffer();
  if (!dados.byteLength) throw erro(400, 'Arquivo vazio.');
  if (dados.byteLength > LOGO_MAX_BYTES) throw erro(400, 'Logo maior que 2 MB.');

  const atual = await lerEmpresa(env);
  const key = `empresa-${env.E}/logo-${Date.now()}.${tipos[tipo]}`;
  await env.ARQUIVOS.put(key, dados, { httpMetadata: { contentType: tipo } });
  await env.DB.prepare("UPDATE empresa SET logo_key = ?, atualizado_em = datetime('now') WHERE id = ?").bind(key, env.E).run();
  if (atual.logo_key) await env.ARQUIVOS.delete(atual.logo_key);
  return json(await lerEmpresa(env));
}

async function removerLogo(env) {
  const atual = await lerEmpresa(env);
  if (atual.logo_key && env.ARQUIVOS) await env.ARQUIVOS.delete(atual.logo_key);
  await env.DB.prepare("UPDATE empresa SET logo_key = NULL, atualizado_em = datetime('now') WHERE id = ?").bind(env.E).run();
  return json(await lerEmpresa(env));
}

// Logos são públicas (aparecem no login e nos links do cliente). Fotos e comprovantes NÃO passam por aqui.
async function arquivo(p, env) {
  if (!env.ARQUIVOS) throw erro(404, 'Arquivo não encontrado.');
  const key = decodeURIComponent(p.slice('/api/arquivos/'.length));
  if (!/^empresa(-\d+)?\/logo-[\w.-]+$/.test(key)) throw erro(404, 'Arquivo não encontrado.');
  const obj = await env.ARQUIVOS.get(key);
  if (!obj) throw erro(404, 'Arquivo não encontrado.');
  return new Response(obj.body, {
    headers: {
      'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

async function acessosDaEmpresa(env) {
  const r = await env.DB.prepare(`SELECT a.criado_em, a.motivo, s.nome FROM acessos_suporte a JOIN superadmins s ON s.id = a.super_id
    WHERE a.empresa_id = ? ORDER BY a.id DESC LIMIT 50`).bind(env.E).all();
  return json(r.results);
}

// ---------------- Usuários da empresa ----------------
async function listarUsuarios(env) {
  const r = await env.DB.prepare(`SELECT id, nome, login AS usuario, email, papel, ativo, criado_em, salario, comissao_tipo, comissao_valor
    FROM usuarios WHERE empresa_id = ? AND excluido = 0 ORDER BY ativo DESC, nome`).bind(env.E).all();
  return json(r.results);
}

async function criarUsuario(req, env) {
  const b = await corpo(req);
  const nome = texto(b.nome, 80, 'Nome');
  const login = validarUsuario(b.usuario);
  validarSenha(b.senha);
  const papel = b.papel === 'admin' ? 'admin' : 'colaborador';
  const pg = dadosPagamento(b);
  await inserirUsuario(env, { nome, login, senha: b.senha, papel, email: validarEmail(b.email), ...pg });
  return listarUsuarios(env);
}

async function inserirUsuario(env, u) {
  try {
    const r = await env.DB.prepare(`INSERT INTO usuarios (empresa_id, nome, usuario, login, email, senha_hash, papel, salario, comissao_tipo, comissao_valor)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(env.E, u.nome, `${env.E}:${u.login}`, u.login, u.email || null, await gerarHash(u.senha), u.papel, u.salario || 0, u.comissao_tipo || 'percentual', u.comissao_valor || 0).run();
    return r.meta.last_row_id;
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw erro(409, 'Já existe alguém com esse usuário nesta empresa.');
    throw e;
  }
}

async function editarUsuario(req, env, eu, id) {
  const b = await corpo(req);
  const alvo = await env.DB.prepare('SELECT * FROM usuarios WHERE id = ? AND empresa_id = ? AND excluido = 0').bind(id, env.E).first();
  if (!alvo) throw erro(404, 'Usuário não encontrado.');
  const proprio = alvo.id === eu.id;

  const sets = [], vals = [];
  let derrubarSessoes = false;
  if ('nome' in b) { sets.push('nome = ?'); vals.push(texto(b.nome, 80, 'Nome')); }
  if ('email' in b) { sets.push('email = ?'); vals.push(validarEmail(b.email)); }
  if ('papel' in b) {
    const papel = b.papel === 'admin' ? 'admin' : 'colaborador';
    if (proprio && papel !== 'admin') throw erro(400, 'Você não pode tirar o seu próprio acesso de administrador.');
    sets.push('papel = ?'); vals.push(papel);
  }
  if ('ativo' in b) {
    const ativo = b.ativo ? 1 : 0;
    if (proprio && !ativo) throw erro(400, 'Você não pode desativar o seu próprio usuário.');
    sets.push('ativo = ?'); vals.push(ativo);
    if (!ativo) derrubarSessoes = true;
  }
  if (b.senha) {
    validarSenha(b.senha);
    sets.push('senha_hash = ?'); vals.push(await gerarHash(b.senha));
    derrubarSessoes = !proprio;
  }
  if ('salario' in b || 'comissao_tipo' in b || 'comissao_valor' in b) {
    const pg = dadosPagamento({ ...alvo, ...b });
    sets.push('salario = ?', 'comissao_tipo = ?', 'comissao_valor = ?'); vals.push(pg.salario, pg.comissao_tipo, pg.comissao_valor);
  }
  if (!sets.length) throw erro(400, 'Nada para salvar.');

  const ops = [env.DB.prepare(`UPDATE usuarios SET ${sets.join(', ')} WHERE id = ? AND empresa_id = ?`).bind(...vals, id, env.E)];
  if (derrubarSessoes) ops.push(env.DB.prepare('DELETE FROM sessoes WHERE usuario_id = ? AND suporte_por IS NULL').bind(id));
  if (b.senha) ops.push(env.DB.prepare('DELETE FROM tentativas_login WHERE usuario = ?').bind(`${eu.codigo}:${alvo.login}`));
  await env.DB.batch(ops);
  return listarUsuarios(env);
}

function dadosPagamento(b) {
  const salario = Number(b.salario || 0), valor = Number(b.comissao_valor || 0);
  if (!Number.isFinite(salario) || salario < 0 || salario > 1e6) throw erro(400, 'Salário inválido.');
  const tipo = b.comissao_tipo === 'fixo' ? 'fixo' : 'percentual';
  if (!Number.isFinite(valor) || valor < 0 || (tipo === 'percentual' && valor > 100) || valor > 1e5) throw erro(400, 'Comissão inválida.');
  return { salario: r2(salario), comissao_tipo: tipo, comissao_valor: r2(valor) };
}

// Excluir colaborador: some da lista e perde o acesso, mas o histórico (entradas, comissões) continua com o nome dele
async function excluirUsuario(env, eu, id) {
  if (id === eu.id) throw erro(400, 'Você não pode excluir o seu próprio usuário.');
  const u = await env.DB.prepare('SELECT usuario FROM usuarios WHERE id = ? AND empresa_id = ? AND excluido = 0').bind(id, env.E).first();
  if (!u) throw erro(404, 'Usuário não encontrado.');
  await env.DB.batch([
    env.DB.prepare('UPDATE usuarios SET excluido = 1, ativo = 0, usuario = ? WHERE id = ? AND empresa_id = ?').bind(`${u.usuario}#excluido${id}`, id, env.E),
    env.DB.prepare('DELETE FROM sessoes WHERE usuario_id = ?').bind(id)
  ]);
  return listarUsuarios(env);
}

// Garante que um colaborador informado pertence à empresa (evita ligar dados a usuário de outra empresa)
async function colabDaEmpresa(env, v) {
  if (v === undefined || v === null || v === '') return null;
  const u = await env.DB.prepare('SELECT id FROM usuarios WHERE id = ? AND empresa_id = ?').bind(Number(v), env.E).first();
  if (!u) throw erro(400, 'Colaborador inválido.');
  return u.id;
}

// ============================================================
// PAINEL DO DONO DO SISTEMA (super admin)
// Gerencia empresas (criar, bloquear, redefinir senha, suporte). Não lista clientes/financeiro de ninguém.
// Consultas aqui atravessam empresas de propósito e são marcadas com /*todas-empresas*/.
// ============================================================
async function rotasSuper(req, env, p, m) {
  if (p === '/api/super/status' && m === 'GET') {
    const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM superadmins /*todas-empresas*/').first();
    return json({ configurado: r.n > 0 });
  }
  if (p === '/api/super/setup' && m === 'POST') return superSetup(req, env);
  if (p === '/api/super/login' && m === 'POST') return superLogin(req, env);

  const sa = await autenticarSuper(req, env);
  let x;
  if (p === '/api/super/me' && m === 'GET') return json({ id: sa.id, nome: sa.nome, usuario: sa.usuario, email: sa.email });
  if (p === '/api/super/logout' && m === 'POST') {
    await env.DB.prepare('DELETE FROM sessoes_super WHERE token_hash = ?').bind(sa.token_hash).run();
    return json({ ok: true });
  }
  if (p === '/api/super/empresas' && m === 'GET') return superListarEmpresas(env);
  if (p === '/api/super/empresas' && m === 'POST') return superCriarEmpresa(req, env);
  if ((x = p.match(/^\/api\/super\/empresas\/(\d+)$/)) && m === 'PUT') return superEditarEmpresa(req, env, Number(x[1]));
  if ((x = p.match(/^\/api\/super\/empresas\/(\d+)\/status$/)) && m === 'POST') return superStatusEmpresa(req, env, Number(x[1]));
  if ((x = p.match(/^\/api\/super\/empresas\/(\d+)\/usuarios$/)) && m === 'GET') return superUsuariosEmpresa(env, Number(x[1]));
  if ((x = p.match(/^\/api\/super\/empresas\/(\d+)\/backup$/)) && m === 'GET') return superBackupEmpresa(env, sa, Number(x[1]));
  if ((x = p.match(/^\/api\/super\/empresas\/(\d+)$/)) && m === 'DELETE') return superExcluirEmpresa(req, env, sa, Number(x[1]));
  if ((x = p.match(/^\/api\/super\/empresas\/(\d+)\/senha$/)) && m === 'POST') return superRedefinirSenha(req, env, Number(x[1]));
  if ((x = p.match(/^\/api\/super\/empresas\/(\d+)\/suporte$/)) && m === 'POST') return superSuporte(req, env, sa, Number(x[1]));
  if (p === '/api/super/acessos' && m === 'GET') {
    const r = await env.DB.prepare(`SELECT a.criado_em, a.motivo, s.nome AS quem, e.nome_fantasia AS empresa, e.codigo FROM acessos_suporte a
      JOIN superadmins s ON s.id = a.super_id LEFT JOIN empresa e ON e.id = a.empresa_id ORDER BY a.id DESC LIMIT 200 /*todas-empresas*/`).all();
    r.results.forEach(x => { if (!x.empresa) x.empresa = 'Empresa excluída'; });
    return json(r.results);
  }
  if (p === '/api/super/admins' && m === 'GET') return superListarAdmins(env);
  if (p === '/api/super/admins' && m === 'POST') return superCriarAdmin(req, env);
  if ((x = p.match(/^\/api\/super\/admins\/(\d+)$/)) && m === 'PUT') return superEditarAdmin(req, env, sa, Number(x[1]));
  throw erro(404, 'Rota não encontrada.');
}

async function superSetup(req, env) {
  const b = await corpo(req);
  if (!env.CHAVE_INSTALACAO) throw erro(500, 'Configure o secret CHAVE_INSTALACAO no Worker antes do primeiro acesso.');
  if (!iguais(String(b.chave || ''), env.CHAVE_INSTALACAO)) throw erro(403, 'Chave de instalação incorreta.');
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM superadmins /*todas-empresas*/').first();
  if (r.n > 0) throw erro(409, 'O dono do sistema já foi criado. Entre com o login dele.');
  const nome = texto(b.nome, 80, 'Nome');
  const usuario = validarUsuario(b.usuario);
  validarSenha(b.senha);
  await env.DB.prepare('INSERT INTO superadmins (nome, usuario, senha_hash) VALUES (?, ?, ?) /*todas-empresas*/').bind(nome, usuario, await gerarHash(b.senha)).run();
  return json({ ok: true }, 201);
}

async function superLogin(req, env) {
  const b = await corpo(req);
  const usuario = String(b.usuario || '').trim().toLowerCase();
  const senha = String(b.senha || '');
  if (!usuario || !senha) throw erro(400, 'Informe usuário e senha.');
  const chave = `#super:${usuario}`;
  const t = await verificarBloqueioLogin(env, chave);
  const s = await env.DB.prepare('SELECT * FROM superadmins WHERE usuario = ? /*todas-empresas*/').bind(usuario).first();
  const ok = s ? await verificarSenha(senha, s.senha_hash) : (await gerarHash(senha), false);
  if (!ok || !s.ativo) {
    const restam = await registrarFalha(env, chave, t);
    throw erro(401, `Usuário ou senha inválidos. Restam ${restam} tentativa(s).`);
  }
  const token = tokenAleatorio();
  const agora = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM tentativas_login WHERE usuario = ?').bind(chave),
    env.DB.prepare('DELETE FROM sessoes_super WHERE expira_em < ?').bind(agora),
    env.DB.prepare('INSERT INTO sessoes_super (token_hash, super_id, expira_em) VALUES (?, ?, ?)').bind(await sha256hex(token), s.id, agora + 86400000) // 1 dia
  ]);
  return json({ token, nome: s.nome });
}

async function autenticarSuper(req, env) {
  const token = tokenDoCabecalho(req);
  if (!token) throw erro(401, 'Faça login no painel do sistema.');
  const th = await sha256hex(token);
  const s = await env.DB.prepare(`SELECT sa.id, sa.nome, sa.usuario, sa.email, sa.ativo, ss.expira_em FROM sessoes_super ss JOIN superadmins sa ON sa.id = ss.super_id
    WHERE ss.token_hash = ? /*todas-empresas*/`).bind(th).first();
  if (!s || s.expira_em < Date.now() || !s.ativo) throw erro(401, 'Sessão expirada. Faça login no painel do sistema.');
  return { ...s, token_hash: th };
}

function normalizarCodigo(v, exigir = true) {
  const c = String(v || '').trim().toLowerCase();
  if (!c) { if (exigir) throw erro(400, 'Informe o código da empresa.'); return ''; }
  if (!/^[a-z0-9-]{3,30}$/.test(c)) { if (exigir) throw erro(400, 'Código da empresa: 3 a 30 caracteres, só letras minúsculas, números e hífen (ex.: lavajato-ze).'); return ''; }
  return c;
}

async function superListarEmpresas(env) {
  const r = await env.DB.prepare(`SELECT e.id, e.codigo, e.nome_fantasia, e.status, e.motivo_bloqueio, e.inativa_em, e.responsavel, e.contato, e.obs_interna, e.criado_em,
      (SELECT COUNT(*) FROM usuarios u WHERE u.empresa_id = e.id AND u.excluido = 0 AND u.ativo = 1) AS usuarios,
      (SELECT COUNT(*) FROM clientes c WHERE c.empresa_id = e.id) AS clientes,
      (SELECT COUNT(*) FROM ordens o WHERE o.empresa_id = e.id AND o.entrada_em >= datetime('now', '-30 days')) AS entradas_30d,
      (SELECT MAX(o.entrada_em) FROM ordens o WHERE o.empresa_id = e.id) AS ultima_entrada
    FROM empresa e ORDER BY e.inativa_em IS NOT NULL, e.status, e.nome_fantasia /*todas-empresas: só contagens, sem dados pessoais*/`).all();
  return json(r.results);
}

async function superCriarEmpresa(req, env) {
  const b = await corpo(req);
  const codigo = normalizarCodigo(b.codigo);
  const nome = texto(b.nome_fantasia, 80, 'Nome da empresa');
  const adminNome = texto(b.admin_nome, 80, 'Nome do administrador');
  const login = validarUsuario(b.admin_usuario);
  validarSenha(b.admin_senha);
  const adminEmail = validarEmail(b.admin_email);
  let id;
  try {
    const r = await env.DB.prepare(`INSERT INTO empresa (codigo, nome_fantasia, responsavel, contato, obs_interna) VALUES (?, ?, ?, ?, ?) /*todas-empresas*/`)
      .bind(codigo, nome, String(b.responsavel || '').trim().slice(0, 80) || null, String(b.contato || '').trim().slice(0, 120) || null,
        String(b.obs_interna || '').trim().slice(0, 500) || null).run();
    id = r.meta.last_row_id;
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw erro(409, `Já existe uma empresa com o código "${codigo}".`);
    throw e;
  }
  const envE = comEmpresa(env, id);
  try {
    await env.DB.prepare('INSERT INTO config (empresa_id) VALUES (?)').bind(id).run();
    await inserirUsuario(envE, { nome: adminNome, login, senha: b.admin_senha, papel: 'admin', email: adminEmail });
  } catch (e) {
    // desfaz a empresa pela metade
    await env.DB.batch([
      env.DB.prepare('DELETE FROM usuarios WHERE empresa_id = ?').bind(id),
      env.DB.prepare('DELETE FROM config WHERE empresa_id = ?').bind(id),
      env.DB.prepare('DELETE FROM empresa WHERE id = ? /*todas-empresas*/').bind(id)
    ]);
    throw e;
  }
  return superListarEmpresas(env);
}

async function superEditarEmpresa(req, env, id) {
  const b = await corpo(req);
  const sets = [], vals = [];
  if ('codigo' in b) { sets.push('codigo = ?'); vals.push(normalizarCodigo(b.codigo)); }
  if ('nome_fantasia' in b) { sets.push('nome_fantasia = ?'); vals.push(texto(b.nome_fantasia, 80, 'Nome da empresa')); }
  for (const c of ['responsavel', 'contato', 'obs_interna']) {
    if (c in b) { sets.push(`${c} = ?`); vals.push(String(b[c] || '').trim().slice(0, c === 'obs_interna' ? 500 : 120) || null); }
  }
  if (!sets.length) throw erro(400, 'Nada para salvar.');
  try {
    const r = await env.DB.prepare(`UPDATE empresa SET ${sets.join(', ')} WHERE id = ? /*todas-empresas*/`).bind(...vals, id).run();
    if (!r.meta.changes) throw erro(404, 'Empresa não encontrada.');
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw erro(409, 'Já existe uma empresa com esse código.');
    throw e;
  }
  return superListarEmpresas(env);
}

// ativa: acesso normal · bloqueada: suspensa (ex.: mensalidade) · inativa: contrato encerrado (pode ser excluída depois)
async function superStatusEmpresa(req, env, id) {
  const b = await corpo(req);
  const st = ['ativa', 'bloqueada', 'inativa'].includes(b.status) ? b.status : 'ativa';
  const motivo = st === 'ativa' ? null : (String(b.motivo || '').trim().slice(0, 200) || null);
  const ops = [st === 'inativa'
    ? env.DB.prepare("UPDATE empresa SET status = 'bloqueada', motivo_bloqueio = ?, inativa_em = datetime('now') WHERE id = ? /*todas-empresas*/").bind(motivo, id)
    : env.DB.prepare('UPDATE empresa SET status = ?, motivo_bloqueio = ?, inativa_em = NULL WHERE id = ? /*todas-empresas*/').bind(st, motivo, id)];
  if (st !== 'ativa') ops.push(env.DB.prepare('DELETE FROM sessoes WHERE usuario_id IN (SELECT id FROM usuarios WHERE empresa_id = ?)').bind(id));
  const r = await env.DB.batch(ops);
  if (!r[0].meta.changes) throw erro(404, 'Empresa não encontrada.');
  return superListarEmpresas(env);
}

// Backup completo de uma empresa (para devolver os dados a ela ao encerrar o contrato). Fica registrado para a empresa.
async function superBackupEmpresa(env, sa, id) {
  const e = await env.DB.prepare('SELECT id FROM empresa WHERE id = ? /*todas-empresas*/').bind(id).first();
  if (!e) throw erro(404, 'Empresa não encontrada.');
  await env.DB.prepare('INSERT INTO acessos_suporte (super_id, empresa_id, motivo) VALUES (?, ?, ?) /*todas-empresas*/')
    .bind(sa.id, id, 'Backup completo baixado pelo dono do sistema').run();
  return backup(comEmpresa(env, id));
}

// Excluir de vez: só empresa inativa, e confirmando o código. Apaga banco e arquivos (fotos, comprovantes, logo).
async function superExcluirEmpresa(req, env, sa, id) {
  const b = await corpo(req);
  const e = await env.DB.prepare('SELECT id, codigo, nome_fantasia, inativa_em, logo_key FROM empresa WHERE id = ? /*todas-empresas*/').bind(id).first();
  if (!e) throw erro(404, 'Empresa não encontrada.');
  if (!e.inativa_em) throw erro(409, 'Inative a empresa antes de excluir.');
  if (String(b.confirmar || '').trim().toLowerCase() !== e.codigo) throw erro(400, `Para confirmar, digite exatamente o código: ${e.codigo}`);

  // 1) arquivos no R2: os caminhos guardados no banco + tudo que estiver nas pastas da empresa
  if (env.ARQUIVOS) {
    const [f, fe, l] = await env.DB.batch([
      env.DB.prepare('SELECT arquivo_key AS k FROM fotos WHERE empresa_id = ?').bind(id),
      env.DB.prepare('SELECT arquivo_key AS k FROM fotos_entrega WHERE empresa_id = ?').bind(id),
      env.DB.prepare('SELECT comprovante_key AS k FROM lancamentos WHERE empresa_id = ? AND comprovante_key IS NOT NULL').bind(id)
    ]);
    const chaves = new Set([...f.results, ...fe.results, ...l.results].map(x => x.k));
    if (e.logo_key) chaves.add(e.logo_key);
    for (const prefixo of [`e${id}/`, `empresa-${id}/`]) {
      let cursor;
      do {
        const lista = await env.ARQUIVOS.list({ prefix: prefixo, cursor });
        lista.objects.forEach(o => chaves.add(o.key));
        cursor = lista.truncated ? lista.cursor : undefined;
      } while (cursor);
    }
    const todas = [...chaves];
    for (let i = 0; i < todas.length; i += 1000) await env.ARQUIVOS.delete(todas.slice(i, i + 1000));
  }

  // 2) banco: das tabelas "filhas" para as "mães" (por causa das chaves estrangeiras)
  const tabelas = ['agendamentos', 'fotos', 'fotos_entrega', 'avarias', 'orcamento_itens', 'lancamentos', 'orcamentos', 'ordens',
    'movimentos_estoque', 'produtos', 'veiculos', 'clientes', 'servicos'];
  await env.DB.batch([
    ...tabelas.map(t => env.DB.prepare(`DELETE FROM ${t} WHERE empresa_id = ?`).bind(id)),
    env.DB.prepare('DELETE FROM sessoes WHERE usuario_id IN (SELECT id FROM usuarios WHERE empresa_id = ?)').bind(id),
    env.DB.prepare("DELETE FROM tentativas_login WHERE usuario LIKE ? /*todas-empresas*/").bind(e.codigo + ':%'),
    env.DB.prepare('DELETE FROM usuarios WHERE empresa_id = ?').bind(id),
    env.DB.prepare('DELETE FROM config WHERE empresa_id = ?').bind(id),
    env.DB.prepare('INSERT INTO acessos_suporte (super_id, empresa_id, motivo) VALUES (?, ?, ?) /*todas-empresas*/')
      .bind(sa.id, id, `Empresa excluída: ${e.nome_fantasia} (${e.codigo})`),
    env.DB.prepare('DELETE FROM empresa WHERE id = ? /*todas-empresas*/').bind(id)
  ]);
  return superListarEmpresas(env);
}

async function superUsuariosEmpresa(env, id) {
  const r = await env.DB.prepare(`SELECT id, nome, login, email, papel, ativo FROM usuarios WHERE empresa_id = ? AND excluido = 0 ORDER BY papel, nome`).bind(id).all();
  return json(r.results);
}

async function superRedefinirSenha(req, env, empresaId) {
  const b = await corpo(req);
  validarSenha(b.senha);
  const u = await env.DB.prepare('SELECT u.id, u.login, e.codigo FROM usuarios u JOIN empresa e ON e.id = u.empresa_id WHERE u.id = ? AND u.empresa_id = ? AND u.excluido = 0')
    .bind(Number(b.usuario_id), empresaId).first();
  if (!u) throw erro(404, 'Usuário não encontrado nesta empresa.');
  await env.DB.batch([
    env.DB.prepare('UPDATE usuarios SET senha_hash = ?, ativo = 1 WHERE id = ? AND empresa_id = ?').bind(await gerarHash(b.senha), u.id, empresaId),
    env.DB.prepare('DELETE FROM sessoes WHERE usuario_id = ?').bind(u.id),
    env.DB.prepare('DELETE FROM tentativas_login WHERE usuario = ?').bind(`${u.codigo}:${u.login}`)
  ]);
  return json({ ok: true });
}

// Entrar como suporte: abre uma sessão curta como administrador da empresa e deixa registrado (a empresa vê o registro)
async function superSuporte(req, env, sa, empresaId) {
  const b = await corpo(req);
  const motivo = String(b.motivo || '').trim().slice(0, 200);
  if (motivo.length < 3) throw erro(400, 'Escreva o motivo do acesso (fica registrado e a empresa vê).');
  const adm = await env.DB.prepare("SELECT id FROM usuarios WHERE empresa_id = ? AND papel = 'admin' AND ativo = 1 AND excluido = 0 ORDER BY id LIMIT 1").bind(empresaId).first();
  if (!adm) throw erro(409, 'Esta empresa não tem administrador ativo. Redefina a senha de um usuário primeiro.');
  const e = await env.DB.prepare('SELECT codigo FROM empresa WHERE id = ? /*todas-empresas*/').bind(empresaId).first();
  const token = tokenAleatorio();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sessoes (token_hash, usuario_id, expira_em, suporte_por) VALUES (?, ?, ?, ?)')
      .bind(await sha256hex(token), adm.id, Date.now() + SUPORTE_HORAS * 3600000, sa.id),
    env.DB.prepare('INSERT INTO acessos_suporte (super_id, empresa_id, motivo) VALUES (?, ?, ?) /*todas-empresas*/').bind(sa.id, empresaId, motivo)
  ]);
  return json({ token, codigo: e.codigo, horas: SUPORTE_HORAS });
}

async function superListarAdmins(env) {
  const r = await env.DB.prepare('SELECT id, nome, usuario, email, ativo, criado_em FROM superadmins ORDER BY nome /*todas-empresas*/').all();
  return json(r.results);
}

async function superCriarAdmin(req, env) {
  const b = await corpo(req);
  const nome = texto(b.nome, 80, 'Nome');
  const usuario = validarUsuario(b.usuario);
  validarSenha(b.senha);
  try {
    await env.DB.prepare('INSERT INTO superadmins (nome, usuario, email, senha_hash) VALUES (?, ?, ?, ?) /*todas-empresas*/').bind(nome, usuario, validarEmail(b.email), await gerarHash(b.senha)).run();
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw erro(409, 'Já existe alguém com esse usuário.');
    throw e;
  }
  return superListarAdmins(env);
}

async function superEditarAdmin(req, env, sa, id) {
  const b = await corpo(req);
  const sets = [], vals = [];
  if ('ativo' in b) {
    if (id === sa.id && !b.ativo) throw erro(400, 'Você não pode desativar o seu próprio acesso.');
    sets.push('ativo = ?'); vals.push(b.ativo ? 1 : 0);
  }
  if (b.senha) { validarSenha(b.senha); sets.push('senha_hash = ?'); vals.push(await gerarHash(b.senha)); }
  if ('email' in b) { sets.push('email = ?'); vals.push(validarEmail(b.email)); }
  if (!sets.length) throw erro(400, 'Nada para salvar.');
  const ops = [env.DB.prepare(`UPDATE superadmins SET ${sets.join(', ')} WHERE id = ? /*todas-empresas*/`).bind(...vals, id)];
  if (('ativo' in b && !b.ativo) || (b.senha && id !== sa.id)) ops.push(env.DB.prepare('DELETE FROM sessoes_super WHERE super_id = ?').bind(id));
  const r = await env.DB.batch(ops);
  if (!r[0].meta.changes) throw erro(404, 'Usuário não encontrado.');
  return superListarAdmins(env);
}

// ============================================================
// OPERAÇÃO DO LAVA-CAR (sempre dentro da empresa do usuário: env.E)
// ============================================================
const FOTO_MAX_BYTES = 5 * 1024 * 1024;
const FORMAS_PAGAMENTO = ['pix', 'dinheiro', 'debito', 'credito'];
const STATUS_ORDEM = ['fila', 'execucao', 'pronto', 'entregue', 'cancelado'];

async function rotasGestao(req, env, eu, p, m) {
  let x;
  // Configuração de descontos
  if (p === '/api/config' && m === 'GET') return json(await lerConfig(env));
  if (p === '/api/config' && m === 'PUT') { exigirAdmin(eu); return salvarConfig(req, env); }

  // Serviços
  if (p === '/api/servicos' && m === 'GET') return listarServicos(env);
  if (p === '/api/servicos' && m === 'POST') { exigirAdmin(eu); return salvarServico(req, env, null); }
  if ((x = p.match(/^\/api\/servicos\/(\d+)$/)) && m === 'PUT') { exigirAdmin(eu); return salvarServico(req, env, Number(x[1])); }
  if ((x = p.match(/^\/api\/servicos\/(\d+)$/)) && m === 'DELETE') {
    exigirAdmin(eu);
    const r = await env.DB.prepare('DELETE FROM servicos WHERE id = ? AND empresa_id = ?').bind(Number(x[1]), env.E).run();
    if (!r.meta.changes) throw erro(404, 'Serviço não encontrado.');
    return listarServicos(env);
  }
  if ((x = p.match(/^\/api\/servicos\/(\d+)\/ativo$/)) && m === 'POST') {
    exigirAdmin(eu);
    const b = await corpo(req);
    const r = await env.DB.prepare('UPDATE servicos SET ativo = ? WHERE id = ? AND empresa_id = ?').bind(b.ativo ? 1 : 0, Number(x[1]), env.E).run();
    if (!r.meta.changes) throw erro(404, 'Serviço não encontrado.');
    return listarServicos(env);
  }

  // Colaboradores (lista simples para selects)
  if (p === '/api/colaboradores' && m === 'GET') {
    const r = await env.DB.prepare('SELECT id, nome FROM usuarios WHERE empresa_id = ? AND ativo = 1 AND excluido = 0 ORDER BY nome').bind(env.E).all();
    return json(r.results);
  }

  // Clientes e veículos
  if (p === '/api/clientes' && m === 'GET') return listarClientes(env, new URL(req.url).searchParams.get('q') || '');
  if (p === '/api/clientes' && m === 'POST') return salvarCliente(req, env, null);
  if ((x = p.match(/^\/api\/clientes\/(\d+)$/))) {
    if (m === 'DELETE') { exigirAdmin(eu); return excluirCliente(env, Number(x[1]), new URL(req.url).searchParams.get('modo')); }
    if (m === 'GET') return detalheCliente(env, Number(x[1]));
    if (m === 'PUT') return salvarCliente(req, env, Number(x[1]));
  }
  if ((x = p.match(/^\/api\/clientes\/(\d+)\/veiculos$/)) && m === 'POST') return salvarVeiculo(req, env, Number(x[1]), null);
  if ((x = p.match(/^\/api\/veiculos\/(\d+)$/)) && m === 'PUT') return salvarVeiculo(req, env, null, Number(x[1]));
  if ((x = p.match(/^\/api\/veiculos\/(\d+)$/)) && m === 'DELETE') { exigirAdmin(eu); return excluirVeiculo(env, Number(x[1])); }

  // Ordens (entrada de veículo / pátio)
  if (p === '/api/ordens' && m === 'GET') return listarOrdens(env, new URL(req.url).searchParams.get('status') || 'abertas');
  if (p === '/api/ordens' && m === 'POST') return criarOrdem(req, env, eu);
  if ((x = p.match(/^\/api\/ordens\/(\d+)$/))) {
    if (m === 'DELETE') { exigirAdmin(eu); return excluirOrdem(env, Number(x[1])); }
    if (m === 'GET') return json(await detalheOrdem(env, Number(x[1])));
    if (m === 'PUT') return editarOrdem(req, env, Number(x[1]));
  }
  if ((x = p.match(/^\/api\/ordens\/(\d+)\/avarias$/)) && m === 'POST') return criarAvaria(req, env, Number(x[1]));
  if ((x = p.match(/^\/api\/ordens\/(\d+)\/receber$/)) && m === 'POST') return receberOrdem(req, env, eu, Number(x[1]));
  if ((x = p.match(/^\/api\/ordens\/(\d+)\/parcelar$/)) && m === 'POST') return parcelarOrdem(req, env, eu, Number(x[1]));
  if ((x = p.match(/^\/api\/ordens\/(\d+)\/checklist$/)) && m === 'PUT') return salvarChecklist(req, env, eu, Number(x[1]));
  if ((x = p.match(/^\/api\/ordens\/(\d+)\/fotos-entrega$/)) && m === 'POST') return enviarFotoEntrega(req, env, Number(x[1]));
  if ((x = p.match(/^\/api\/fotos-entrega\/(\d+)$/))) {
    if (m === 'GET') return servirFotoEntrega(env, Number(x[1]));
    if (m === 'DELETE') return excluirFotoEntrega(env, Number(x[1]));
  }
  // Relatórios, backup e LGPD (só administrador)
  if (p.startsWith('/api/relatorios/') || p === '/api/backup' || /^\/api\/clientes\/\d+\/(dados|anonimizar)$/.test(p)) {
    exigirAdmin(eu);
    const q = new URL(req.url).searchParams;
    const de = q.get('de') || hojeSP().data.slice(0, 8) + '01', ate = q.get('ate') || hojeSP().data;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) throw erro(400, 'Período inválido.');
    if (p === '/api/relatorios/empresa' && m === 'GET') return relatorioEmpresa(env, de, ate);
    if (p === '/api/relatorios/clientes' && m === 'GET') return relatorioClientes(env, de, ate);
    if ((x = p.match(/^\/api\/relatorios\/clientes\/(\d+)$/)) && m === 'GET') return relatorioCliente(env, Number(x[1]));
    if (p === '/api/relatorios/funcionarios' && m === 'GET') return relatorioFuncionarios(env, de, ate);
    if ((x = p.match(/^\/api\/relatorios\/funcionarios\/(\d+)$/)) && m === 'GET') return relacaoPagamento(env, Number(x[1]), q.get('mes') || hojeSP().data.slice(0, 7));
    if (p === '/api/backup' && m === 'GET') return backup(env);
    if ((x = p.match(/^\/api\/clientes\/(\d+)\/dados$/)) && m === 'GET') return dadosDoCliente(env, Number(x[1]));
    if ((x = p.match(/^\/api\/clientes\/(\d+)\/anonimizar$/)) && m === 'POST') return anonimizarCliente(env, Number(x[1]));
  }
  if ((x = p.match(/^\/api\/avarias\/(\d+)$/)) && m === 'DELETE') return excluirAvaria(env, Number(x[1]));
  if ((x = p.match(/^\/api\/avarias\/(\d+)\/fotos$/)) && m === 'POST') return enviarFoto(req, env, Number(x[1]));
  if ((x = p.match(/^\/api\/fotos\/(\d+)$/))) {
    if (m === 'GET') return servirFoto(env, Number(x[1]));
    if (m === 'DELETE') return excluirFoto(env, Number(x[1]));
  }

  // Orçamentos
  if (p === '/api/orcamentos' && m === 'GET') return listarOrcamentos(env, new URL(req.url).searchParams.get('status') || '');
  if (p === '/api/orcamentos/simular' && m === 'POST') return simularOrcamento(req, env, eu);
  if (p === '/api/orcamentos' && m === 'POST') return criarOrcamento(req, env, eu);
  if ((x = p.match(/^\/api\/orcamentos\/(\d+)$/))) {
    if (m === 'GET') return json(await detalheOrcamento(env, 'o.id = ?', Number(x[1])));
    if (m === 'PUT') return editarOrcamento(req, env, eu, Number(x[1]));
    if (m === 'DELETE') return excluirOrcamento(env, Number(x[1]));
  }
  if ((x = p.match(/^\/api\/orcamentos\/(\d+)\/enviado$/)) && m === 'POST') {
    await env.DB.prepare("UPDATE orcamentos SET status = 'enviado' WHERE id = ? AND empresa_id = ? AND status = 'rascunho'").bind(Number(x[1]), env.E).run();
    return json(await detalheOrcamento(env, 'o.id = ?', Number(x[1])));
  }

  // Estoque
  if (p === '/api/produtos' && m === 'GET') return listarProdutos(env);
  if (p === '/api/produtos' && m === 'POST') { exigirAdmin(eu); return salvarProduto(req, env, null); }
  if ((x = p.match(/^\/api\/produtos\/(\d+)$/)) && m === 'PUT') { exigirAdmin(eu); return salvarProduto(req, env, Number(x[1])); }
  if ((x = p.match(/^\/api\/produtos\/(\d+)\/movimentos$/)) && m === 'POST') return movimentarEstoque(req, env, eu, Number(x[1]));

  // Agenda (hora marcada para lavagem/serviço ou para orçamento)
  if (p === '/api/agenda' && m === 'GET') { const q = new URL(req.url).searchParams; return listarAgenda(env, q.get('de'), q.get('ate')); }
  if (p === '/api/agenda' && m === 'POST') return salvarAgendamento(req, env, eu, null);
  if (p === '/api/agenda/horarios' && m === 'GET') { const q = new URL(req.url).searchParams; return horariosLivres(env, q.get('data'), Number(q.get('duracao')) || 60, q.get('colaborador'), Number(q.get('ignorar')) || 0); }
  if (p === '/api/agenda/config' && m === 'PUT') { exigirAdmin(eu); return salvarConfigAgenda(req, env); }
  if ((x = p.match(/^\/api\/agenda\/(\d+)$/))) {
    if (m === 'PUT') return salvarAgendamento(req, env, eu, Number(x[1]));
    if (m === 'DELETE') return excluirAgendamento(env, Number(x[1]));
  }
  if ((x = p.match(/^\/api\/agenda\/(\d+)\/status$/)) && m === 'POST') return statusAgendamento(req, env, Number(x[1]));

  // Painel
  if (p === '/api/painel' && m === 'GET') return painel(env, eu);

  // Financeiro (só administrador)
  if (p === '/api/financeiro' && m === 'GET') { exigirAdmin(eu); return financeiro(env, new URL(req.url).searchParams.get('mes') || hojeSP().data.slice(0, 7)); }
  if (p === '/api/lancamentos' && m === 'POST') { exigirAdmin(eu); return criarLancamento(req, env, eu); }
  if ((x = p.match(/^\/api\/lancamentos\/(\d+)$/)) && m === 'DELETE') { exigirAdmin(eu); return excluirLancamento(env, Number(x[1])); }
  if ((x = p.match(/^\/api\/lancamentos\/(\d+)\/baixar$/)) && m === 'POST') return baixarParcela(req, env, Number(x[1]));
  if ((x = p.match(/^\/api\/lancamentos\/(\d+)\/comprovante$/))) {
    if (m === 'POST') return enviarComprovante(req, env, Number(x[1]));
    if (m === 'GET') return servirComprovante(env, Number(x[1]));
  }
  if (p === '/api/financeiro/pagar' && m === 'POST') { exigirAdmin(eu); return pagarColaborador(req, env, eu); }

  return null;
}

// ---------------- Datas (horário de Brasília) ----------------
function hojeSP(somaDias = 0) {
  const d = new Date(Date.now() + somaDias * 86400000);
  const data = d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    .indexOf(d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/Sao_Paulo' }));
  return { data, dow };
}

// ---------------- Configuração ----------------
const CHECKLIST_PADRAO = ['Lataria limpa e seca', 'Vidros limpos por dentro e por fora', 'Interior aspirado', 'Painel e plásticos limpos',
  'Rodas e pneus limpos', 'Pretinho nos pneus', 'Tapetes limpos e no lugar', 'Porta-malas limpo', 'Objetos do cliente no lugar', 'Nenhuma avaria nova'];

async function lerConfig(env) {
  let c = await env.DB.prepare('SELECT * FROM config WHERE empresa_id = ?').bind(env.E).first();
  if (!c) {
    await env.DB.prepare('INSERT OR IGNORE INTO config (empresa_id) VALUES (?)').bind(env.E).run();
    c = await env.DB.prepare('SELECT * FROM config WHERE empresa_id = ?').bind(env.E).first();
  }
  let lista = null;
  try { lista = c.checklist_padrao ? JSON.parse(c.checklist_padrao) : null; } catch { lista = null; }
  return { ...c, checklist_padrao: Array.isArray(lista) && lista.length ? lista : CHECKLIST_PADRAO };
}

async function salvarConfig(req, env) {
  const b = await corpo(req);
  await lerConfig(env); // garante a linha da empresa
  const campos = ['desconto_pix', 'desconto_dinheiro', 'desconto_debito', 'desconto_credito', 'desconto_max_colab', 'validade_dias', 'promo_acumula'];
  const sets = [], vals = [];
  for (const c of campos) {
    if (!(c in b)) continue;
    let v = Number(b[c]);
    if (c === 'promo_acumula') v = b[c] ? 1 : 0;
    else if (!Number.isFinite(v) || v < 0 || v > (c === 'validade_dias' ? 90 : 100)) throw erro(400, `Valor inválido em ${c}.`);
    sets.push(`${c} = ?`); vals.push(c === 'validade_dias' ? Math.round(v) : v);
  }
  if (Array.isArray(b.checklist_padrao)) {
    const lista = b.checklist_padrao.map(x => String(x || '').trim().slice(0, 120)).filter(Boolean).slice(0, 40);
    sets.push('checklist_padrao = ?'); vals.push(lista.length ? JSON.stringify(lista) : null);
  }
  if (!sets.length) throw erro(400, 'Nada para salvar.');
  await env.DB.prepare(`UPDATE config SET ${sets.join(', ')} WHERE empresa_id = ?`).bind(...vals, env.E).run();
  return json(await lerConfig(env));
}

// ---------------- Serviços ----------------
function promoHoje(s, hoje) {
  if (!s.promo_ativa || !(s.promo_percentual > 0)) return false;
  if (s.promo_inicio && hoje.data < s.promo_inicio) return false;
  if (s.promo_fim && hoje.data > s.promo_fim) return false;
  if (s.promo_dias && !String(s.promo_dias).includes(String(hoje.dow))) return false;
  return true;
}

async function listarServicos(env) {
  const r = await env.DB.prepare('SELECT * FROM servicos WHERE empresa_id = ? ORDER BY ativo DESC, nome').bind(env.E).all();
  const hoje = hojeSP();
  return json(r.results.map(s => ({ ...s, promo_hoje: promoHoje(s, hoje) })));
}

async function salvarServico(req, env, id) {
  const b = await corpo(req);
  const preco = (v, n) => {
    const x = Number(v);
    if (!Number.isFinite(x) || x < 0 || x > 1e6) throw erro(400, `Preço ${n} inválido.`);
    return Math.round(x * 100) / 100;
  };
  const data = (v) => {
    if (!v) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw erro(400, 'Data inválida.');
    return v;
  };
  const pct = Number(b.promo_percentual || 0);
  if (!Number.isFinite(pct) || pct < 0 || pct >= 100) throw erro(400, 'Desconto da promoção deve ficar entre 0 e 99%.');
  const dias = String(b.promo_dias || '').replace(/[^0-6]/g, '').split('').filter((c, i, a) => a.indexOf(c) === i).join('');
  const vals = [
    texto(b.nome, 80, 'Nome do serviço'),
    String(b.descricao || '').trim().slice(0, 200) || null,
    b.duracao_min ? Math.max(0, Math.round(Number(b.duracao_min)) || 0) : null,
    preco(b.preco_p, 'P'), preco(b.preco_m, 'M'), preco(b.preco_g, 'G'),
    b.ativo === false || b.ativo === 0 ? 0 : 1,
    b.promo_ativa ? 1 : 0, pct, data(b.promo_inicio), data(b.promo_fim), dias || null,
    String(b.promo_rotulo || '').trim().slice(0, 60) || null
  ];
  if (id) {
    const r = await env.DB.prepare(
      `UPDATE servicos SET nome = ?, descricao = ?, duracao_min = ?, preco_p = ?, preco_m = ?, preco_g = ?, ativo = ?,
       promo_ativa = ?, promo_percentual = ?, promo_inicio = ?, promo_fim = ?, promo_dias = ?, promo_rotulo = ? WHERE id = ? AND empresa_id = ?`
    ).bind(...vals, id, env.E).run();
    if (!r.meta.changes) throw erro(404, 'Serviço não encontrado.');
  } else {
    await env.DB.prepare(
      `INSERT INTO servicos (empresa_id, nome, descricao, duracao_min, preco_p, preco_m, preco_g, ativo, promo_ativa, promo_percentual,
       promo_inicio, promo_fim, promo_dias, promo_rotulo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(env.E, ...vals).run();
  }
  return listarServicos(env);
}

// ---------------- Clientes e veículos ----------------
async function listarClientes(env, q) {
  q = q.trim();
  let r;
  if (q) {
    const like = `%${q.replace(/[%_]/g, '')}%`;
    const placa = `%${q.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()}%`;
    const fone = q.replace(/\D/g, '');
    r = await env.DB.prepare(
      `SELECT DISTINCT c.id, c.nome, c.telefone FROM clientes c LEFT JOIN veiculos v ON v.cliente_id = c.id AND v.empresa_id = c.empresa_id
       WHERE c.empresa_id = ? AND c.excluido = 0 AND (c.nome LIKE ? OR v.placa LIKE ? OR (? <> '' AND REPLACE(REPLACE(REPLACE(REPLACE(c.telefone,'(',''),')',''),'-',''),' ','') LIKE ?))
       ORDER BY c.nome LIMIT 50`
    ).bind(env.E, like, placa, fone, `%${fone}%`).all();
  } else {
    r = await env.DB.prepare('SELECT id, nome, telefone FROM clientes WHERE empresa_id = ? AND excluido = 0 ORDER BY id DESC LIMIT 50').bind(env.E).all();
  }
  const ids = r.results.map(c => c.id);
  const veic = ids.length
    ? (await env.DB.prepare(`SELECT * FROM veiculos WHERE empresa_id = ? AND cliente_id IN (${ids.map(() => '?').join(',')})`).bind(env.E, ...ids).all()).results
    : [];
  return json(r.results.map(c => ({ ...c, veiculos: veic.filter(v => v.cliente_id === c.id) })));
}

async function detalheCliente(env, id) {
  const c = await env.DB.prepare('SELECT * FROM clientes WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!c) throw erro(404, 'Cliente não encontrado.');
  const v = await env.DB.prepare('SELECT * FROM veiculos WHERE cliente_id = ? AND empresa_id = ? ORDER BY id').bind(id, env.E).all();
  const o = await env.DB.prepare(
    `SELECT o.id, o.status, o.entrada_em, v.modelo, v.placa FROM ordens o JOIN veiculos v ON v.id = o.veiculo_id
     WHERE o.cliente_id = ? AND o.empresa_id = ? ORDER BY o.id DESC LIMIT 20`
  ).bind(id, env.E).all();
  return json({ ...c, veiculos: v.results, ordens: o.results });
}

async function salvarCliente(req, env, id) {
  const b = await corpo(req);
  const vals = [
    texto(b.nome, 80, 'Nome'),
    String(b.telefone || '').trim().slice(0, 20) || null,
    String(b.email || '').trim().slice(0, 120) || null,
    String(b.observacoes || '').trim().slice(0, 500) || null
  ];
  let novoId = id;
  if (id) {
    const r = await env.DB.prepare('UPDATE clientes SET nome = ?, telefone = ?, email = ?, observacoes = ? WHERE id = ? AND empresa_id = ?').bind(...vals, id, env.E).run();
    if (!r.meta.changes) throw erro(404, 'Cliente não encontrado.');
  } else {
    const r = await env.DB.prepare('INSERT INTO clientes (empresa_id, nome, telefone, email, observacoes) VALUES (?, ?, ?, ?, ?)').bind(env.E, ...vals).run();
    novoId = r.meta.last_row_id;
  }
  return detalheCliente(env, novoId);
}

function dadosVeiculo(b) {
  const porte = ['P', 'M', 'G'].includes(b.porte) ? b.porte : 'M';
  const carroceria = ['hatch', 'sedan', 'suv', 'picape'].includes(b.carroceria) ? b.carroceria : 'sedan';
  const placa = String(b.placa || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 7) || null;
  const marca = String(b.marca || '').trim().slice(0, 60) || null;
  const modelo = String(b.modelo || '').trim().slice(0, 120) || null;
  if (!modelo && !placa) throw erro(400, 'Informe ao menos o modelo ou a placa do veículo.');
  return [marca, modelo, String(b.ano || '').trim().slice(0, 10) || null, placa, String(b.cor || '').trim().slice(0, 30) || null, porte, carroceria];
}

async function salvarVeiculo(req, env, clienteId, id) {
  const b = await corpo(req);
  const vals = dadosVeiculo(b);
  const placa = vals[3];
  if (placa) {
    const dup = await env.DB.prepare(
      'SELECT v.id, c.nome FROM veiculos v JOIN clientes c ON c.id = v.cliente_id WHERE v.empresa_id = ? AND v.placa = ? AND v.id <> ?'
    ).bind(env.E, placa, id || 0).first();
    if (dup) throw erro(409, `A placa ${placa} já está cadastrada para ${dup.nome}. Busque esse cliente em vez de cadastrar de novo.`);
  }
  if (id) {
    const v = await env.DB.prepare('SELECT cliente_id FROM veiculos WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
    if (!v) throw erro(404, 'Veículo não encontrado.');
    await env.DB.prepare('UPDATE veiculos SET marca = ?, modelo = ?, ano = ?, placa = ?, cor = ?, porte = ?, carroceria = ? WHERE id = ? AND empresa_id = ?').bind(...vals, id, env.E).run();
    return detalheCliente(env, v.cliente_id);
  }
  const c = await env.DB.prepare('SELECT id FROM clientes WHERE id = ? AND empresa_id = ?').bind(clienteId, env.E).first();
  if (!c) throw erro(404, 'Cliente não encontrado.');
  await env.DB.prepare('INSERT INTO veiculos (empresa_id, cliente_id, marca, modelo, ano, placa, cor, porte, carroceria) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(env.E, clienteId, ...vals).run();
  return detalheCliente(env, clienteId);
}

// ---------------- Ordens / pátio ----------------
// Usado sempre com "WHERE o.empresa_id = ? ..." (as subconsultas são da própria ordem)
const SQL_ORDEM = `SELECT o.*, c.nome AS cliente_nome, c.telefone AS cliente_telefone,
  v.marca, v.modelo, v.ano, v.placa, v.cor, v.porte, v.carroceria, u.nome AS colaborador_nome,
  (SELECT COUNT(*) FROM avarias a WHERE a.ordem_id = o.id) AS qtd_avarias,
  (SELECT COALESCE(SUM(l.valor), 0) FROM lancamentos l WHERE l.ordem_id = o.id AND l.tipo = 'entrada' AND l.status = 'pago') AS recebido,
  (SELECT COALESCE(SUM(l.valor), 0) FROM lancamentos l WHERE l.ordem_id = o.id AND l.tipo = 'entrada' AND l.status = 'pendente') AS a_receber
  FROM ordens o JOIN clientes c ON c.id = o.cliente_id JOIN veiculos v ON v.id = o.veiculo_id
  LEFT JOIN usuarios u ON u.id = o.colaborador_id /*filtro-no-uso*/`;

async function listarOrdens(env, status) {
  let r;
  if (status === 'abertas') {
    r = await env.DB.prepare(`${SQL_ORDEM} WHERE o.empresa_id = ? AND o.status IN ('fila','execucao','pronto') ORDER BY o.id`).bind(env.E).all();
  } else if (STATUS_ORDEM.includes(status)) {
    r = await env.DB.prepare(`${SQL_ORDEM} WHERE o.empresa_id = ? AND o.status = ? ORDER BY o.id DESC LIMIT 100`).bind(env.E, status).all();
  } else {
    r = await env.DB.prepare(`${SQL_ORDEM} WHERE o.empresa_id = ? ORDER BY o.id DESC LIMIT 100`).bind(env.E).all();
  }
  return json(r.results);
}

async function detalheOrdem(env, id) {
  const o = await env.DB.prepare(`${SQL_ORDEM} WHERE o.id = ? AND o.empresa_id = ?`).bind(id, env.E).first();
  if (!o) throw erro(404, 'Entrada não encontrada.');
  const [av, fotos, orc, pag, fe] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM avarias WHERE ordem_id = ? AND empresa_id = ? ORDER BY id').bind(id, env.E),
    env.DB.prepare('SELECT f.id, f.avaria_id FROM fotos f JOIN avarias a ON a.id = f.avaria_id WHERE a.ordem_id = ? AND f.empresa_id = ? ORDER BY f.id').bind(id, env.E),
    env.DB.prepare('SELECT id, status, total, criado_em FROM orcamentos WHERE ordem_id = ? AND empresa_id = ? ORDER BY id DESC').bind(id, env.E),
    env.DB.prepare(`SELECT id, valor, forma_pagamento, data, descricao, status, parcela, comprovante_key IS NOT NULL AS tem_comprovante
      FROM lancamentos WHERE ordem_id = ? AND empresa_id = ? AND tipo = 'entrada' ORDER BY status = 'pendente', data, id`).bind(id, env.E),
    env.DB.prepare('SELECT id FROM fotos_entrega WHERE ordem_id = ? AND empresa_id = ? ORDER BY id').bind(id, env.E)
  ]);
  const aprovado = orc.results.find(x => x.status === 'aprovado');
  let checklist = null;
  try { checklist = o.checklist ? JSON.parse(o.checklist) : null; } catch { checklist = null; }
  let sugerido = null;
  if (!checklist) {
    const servicos = aprovado ? (await env.DB.prepare('SELECT nome FROM orcamento_itens WHERE orcamento_id = ? AND empresa_id = ? ORDER BY id').bind(aprovado.id, env.E).all()).results.map(i => 'Serviço realizado: ' + i.nome) : [];
    sugerido = [...servicos, ...(await lerConfig(env)).checklist_padrao].map(item => ({ item, ok: null, obs: '' }));
  }
  return {
    ...o,
    checklist: checklist || sugerido, checklist_salvo: !!checklist,
    fotos_entrega: fe.results.map(f => f.id),
    pagamentos: pag.results,
    valor_sugerido: aprovado ? aprovado.total : (orc.results[0] ? orc.results[0].total : null),
    valor_total: o.valor_combinado ?? (aprovado ? aprovado.total : (orc.results[0] ? orc.results[0].total : null)),
    avarias: av.results.map(a => ({ ...a, fotos: fotos.results.filter(f => f.avaria_id === a.id).map(f => f.id) })),
    orcamentos: orc.results
  };
}

async function criarOrdem(req, env, eu) {
  const b = await corpo(req);
  const v = await env.DB.prepare('SELECT id, cliente_id FROM veiculos WHERE id = ? AND empresa_id = ?').bind(Number(b.veiculo_id), env.E).first();
  if (!v) throw erro(400, 'Escolha o veículo.');
  const colab = await colabDaEmpresa(env, b.colaborador_id);
  const r = await env.DB.prepare(
    'INSERT INTO ordens (empresa_id, cliente_id, veiculo_id, colaborador_id, km, objetos, observacoes, criado_por) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(
    env.E, v.cliente_id, v.id, colab,
    String(b.km || '').trim().slice(0, 20) || null,
    String(b.objetos || '').trim().slice(0, 300) || null,
    String(b.observacoes || '').trim().slice(0, 500) || null,
    eu.id
  ).run();
  const ordemId = r.meta.last_row_id;
  // um lote só (o plano grátis do D1 aceita poucas consultas por requisição)
  const avarias = Array.isArray(b.avarias) ? b.avarias.slice(0, 80) : [];
  const criadas = [];
  if (avarias.length) {
    const res = await env.DB.batch(avarias.map(a => env.DB.prepare('INSERT INTO avarias (empresa_id, ordem_id, peca, descricao) VALUES (?, ?, ?, ?)')
      .bind(env.E, ordemId, texto(a.peca, 60, 'Peça'), String(a.descricao || '').trim().slice(0, 200) || null)));
    avarias.forEach((a, i) => criadas.push({ ref: a.ref ?? null, id: res[i].meta.last_row_id }));
  }
  return json({ ordem: await detalheOrdem(env, ordemId), avarias_criadas: criadas }, 201);
}

async function editarOrdem(req, env, id) {
  const b = await corpo(req);
  const sets = [], vals = [];
  if ('status' in b) {
    if (!STATUS_ORDEM.includes(b.status)) throw erro(400, 'Status inválido.');
    sets.push('status = ?'); vals.push(b.status);
    sets.push(b.status === 'entregue' ? "saida_em = datetime('now')" : 'saida_em = NULL');
  }
  if ('colaborador_id' in b) { sets.push('colaborador_id = ?'); vals.push(await colabDaEmpresa(env, b.colaborador_id)); }
  if ('valor_combinado' in b) {
    const v = b.valor_combinado === '' || b.valor_combinado == null ? null : r2(Number(b.valor_combinado));
    if (v !== null && (!Number.isFinite(v) || v < 0 || v > 1e6)) throw erro(400, 'Valor total inválido.');
    sets.push('valor_combinado = ?'); vals.push(v);
  }
  for (const c of ['km', 'objetos', 'observacoes']) {
    if (c in b) { sets.push(`${c} = ?`); vals.push(String(b[c] || '').trim().slice(0, 500) || null); }
  }
  if (!sets.length) throw erro(400, 'Nada para salvar.');
  const r = await env.DB.prepare(`UPDATE ordens SET ${sets.join(', ')} WHERE id = ? AND empresa_id = ?`).bind(...vals, id, env.E).run();
  if (!r.meta.changes) throw erro(404, 'Entrada não encontrada.');
  return json(await detalheOrdem(env, id));
}

async function criarAvaria(req, env, ordemId) {
  const b = await corpo(req);
  const o = await env.DB.prepare('SELECT id FROM ordens WHERE id = ? AND empresa_id = ?').bind(ordemId, env.E).first();
  if (!o) throw erro(404, 'Entrada não encontrada.');
  const r = await env.DB.prepare('INSERT INTO avarias (empresa_id, ordem_id, peca, descricao) VALUES (?, ?, ?, ?)')
    .bind(env.E, ordemId, texto(b.peca, 60, 'Peça'), String(b.descricao || '').trim().slice(0, 200) || null).run();
  return json({ id: r.meta.last_row_id, ordem: await detalheOrdem(env, ordemId) }, 201);
}

async function excluirAvaria(env, id) {
  const a = await env.DB.prepare('SELECT ordem_id FROM avarias WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!a) throw erro(404, 'Avaria não encontrada.');
  const fotos = await env.DB.prepare('SELECT arquivo_key FROM fotos WHERE avaria_id = ? AND empresa_id = ?').bind(id, env.E).all();
  if (env.ARQUIVOS) for (const f of fotos.results) await env.ARQUIVOS.delete(f.arquivo_key);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM fotos WHERE avaria_id = ? AND empresa_id = ?').bind(id, env.E),
    env.DB.prepare('DELETE FROM avarias WHERE id = ? AND empresa_id = ?').bind(id, env.E)
  ]);
  return json(await detalheOrdem(env, a.ordem_id));
}

function tipoImagem(req, aceitarPdf = false) {
  const tipos = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  if (aceitarPdf) tipos['application/pdf'] = 'pdf';
  const tipo = (req.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!tipos[tipo]) throw erro(400, aceitarPdf ? 'Envie o comprovante em JPG, PNG, WEBP ou PDF.' : 'Envie a foto em JPG, PNG ou WEBP.');
  return { tipo, ext: tipos[tipo] };
}

async function enviarFoto(req, env, avariaId) {
  if (!env.ARQUIVOS) throw erro(500, 'Bucket R2 não vinculado ao Worker (binding ARQUIVOS).');
  const a = await env.DB.prepare('SELECT ordem_id FROM avarias WHERE id = ? AND empresa_id = ?').bind(avariaId, env.E).first();
  if (!a) throw erro(404, 'Avaria não encontrada.');
  const { tipo, ext } = tipoImagem(req);
  const dados = await req.arrayBuffer();
  if (!dados.byteLength) throw erro(400, 'Arquivo vazio.');
  if (dados.byteLength > FOTO_MAX_BYTES) throw erro(400, 'Foto maior que 5 MB.');
  const key = `e${env.E}/fotos/ordem-${a.ordem_id}/${tokenAleatorio().slice(0, 16)}.${ext}`;
  await env.ARQUIVOS.put(key, dados, { httpMetadata: { contentType: tipo } });
  const r = await env.DB.prepare('INSERT INTO fotos (empresa_id, avaria_id, arquivo_key) VALUES (?, ?, ?)').bind(env.E, avariaId, key).run();
  return json({ id: r.meta.last_row_id }, 201);
}

async function respostaArquivo(env, key) {
  const obj = env.ARQUIVOS ? await env.ARQUIVOS.get(key) : null;
  if (!obj) throw erro(404, 'Foto não encontrada.');
  return new Response(obj.body, {
    headers: {
      'Content-Type': obj.httpMetadata?.contentType || 'image/jpeg',
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

async function servirFoto(env, id) {
  const f = await env.DB.prepare('SELECT arquivo_key FROM fotos WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  return respostaArquivo(env, f.arquivo_key);
}

async function excluirFoto(env, id) {
  const f = await env.DB.prepare('SELECT arquivo_key FROM fotos WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  if (env.ARQUIVOS) await env.ARQUIVOS.delete(f.arquivo_key);
  await env.DB.prepare('DELETE FROM fotos WHERE id = ? AND empresa_id = ?').bind(id, env.E).run();
  return json({ ok: true });
}

// ---------------- Orçamentos ----------------
const r2 = (v) => Math.round(v * 100) / 100;

async function calcularOrcamento(env, eu, b) {
  const cfg = await lerConfig(env);
  // itens: { servico_id, preco?, justificativa? } ou avulso { nome, preco, justificativa? }
  let entrada = Array.isArray(b.itens) ? b.itens : (Array.isArray(b.servicos) ? b.servicos.map(id => ({ servico_id: id })) : []);
  entrada = entrada.slice(0, 40);
  if (!entrada.length) throw erro(400, 'Adicione pelo menos um serviço ou um item avulso.');
  const porte = ['P', 'M', 'G'].includes(b.porte) ? b.porte : 'M';
  const forma = FORMAS_PAGAMENTO.includes(b.forma_pagamento) ? b.forma_pagamento : 'pix';
  const extraPct = Math.max(0, Number(b.desconto_extra_pct) || 0);
  if (extraPct > 100) throw erro(400, 'Desconto extra inválido.');
  if (eu.papel !== 'admin' && extraPct > cfg.desconto_max_colab) {
    throw erro(403, `Colaborador pode dar no máximo ${cfg.desconto_max_colab}% de desconto extra.`);
  }
  const ids = [...new Set(entrada.map(i => Number(i.servico_id)).filter(Boolean))];
  const rows = ids.length
    ? (await env.DB.prepare(`SELECT * FROM servicos WHERE empresa_id = ? AND ativo = 1 AND id IN (${ids.map(() => '?').join(',')})`).bind(env.E, ...ids).all()).results
    : [];
  const hoje = hojeSP();
  const itens = entrada.map(it => {
    let base;
    if (it.servico_id) {
      const s = rows.find(r => r.id === Number(it.servico_id));
      if (!s) throw erro(400, 'Algum serviço escolhido não existe ou está desativado.');
      const cheio = s['preco_' + porte.toLowerCase()];
      const promo = promoHoje(s, hoje);
      base = { servico_id: s.id, nome: s.nome, preco_cheio: cheio, promo: promo ? 1 : 0, promo_rotulo: promo ? (s.promo_rotulo || 'Promoção') : null,
        preco_tabela: promo ? r2(cheio * (1 - s.promo_percentual / 100)) : cheio };
    } else {
      const nome = texto(it.nome, 80, 'Descrição do item avulso');
      const v = r2(Number(it.preco));
      if (!Number.isFinite(v) || v < 0 || v > 1e6) throw erro(400, `Valor inválido em "${nome}".`);
      base = { servico_id: null, nome, preco_cheio: v, promo: 0, promo_rotulo: null, preco_tabela: v, avulso: true };
    }
    let final = base.preco_tabela, justificativa = null;
    const temPreco = !base.avulso && it.preco !== undefined && it.preco !== null && it.preco !== '';
    if (temPreco) {
      const v = r2(Number(it.preco));
      if (!Number.isFinite(v) || v < 0 || v > 1e6) throw erro(400, `Preço inválido em "${base.nome}".`);
      if (Math.abs(v - base.preco_tabela) >= 0.005) {
        justificativa = String(it.justificativa || '').trim().slice(0, 200);
        if (justificativa.length < 3) throw erro(400, `Escreva a justificativa da mudança de preço em "${base.nome}".`);
        const minimo = base.preco_tabela * (1 - cfg.desconto_max_colab / 100);
        if (eu.papel !== 'admin' && v < minimo - 0.005) {
          throw erro(403, `Colaborador pode reduzir no máximo ${cfg.desconto_max_colab}% em "${base.nome}". Peça para o administrador.`);
        }
        final = v;
      }
    }
    if (base.avulso) justificativa = String(it.justificativa || '').trim().slice(0, 200) || null;
    return { ...base, preco_final: final, ajustado: Math.abs(final - base.preco_tabela) >= 0.005, justificativa };
  });
  const pagPct = cfg['desconto_' + forma] || 0;
  const subtotal = r2(itens.reduce((a, i) => a + i.preco_cheio, 0));
  const descPromo = r2(itens.reduce((a, i) => a + (i.preco_cheio - i.preco_tabela), 0));
  const ajuste = r2(itens.reduce((a, i) => a + (i.preco_tabela - i.preco_final), 0)); // positivo = desconto, negativo = acréscimo
  const basePag = itens.filter(i => !i.promo || cfg.promo_acumula).reduce((a, i) => a + i.preco_final, 0);
  const descPag = r2(basePag * pagPct / 100);
  const apos = subtotal - descPromo - ajuste - descPag;
  const descExtra = r2(apos * extraPct / 100);
  return {
    itens, porte, forma_pagamento: forma, desconto_pagamento_pct: pagPct,
    subtotal, desconto_promo: descPromo, ajuste, desconto_pagamento: descPag,
    desconto_extra_pct: extraPct, desconto_extra: descExtra, total: r2(apos - descExtra),
    validade: hojeSP(cfg.validade_dias).data
  };
}

async function simularOrcamento(req, env, eu) {
  return json(await calcularOrcamento(env, eu, await corpo(req)));
}

function inserirItens(env, id, itens) {
  return itens.map(i =>
    env.DB.prepare('INSERT INTO orcamento_itens (empresa_id, orcamento_id, servico_id, nome, preco_cheio, preco_tabela, preco_final, promo, justificativa) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(env.E, id, i.servico_id, i.nome, i.preco_cheio, i.preco_tabela, i.preco_final, i.promo, i.justificativa));
}

async function criarOrcamento(req, env, eu) {
  const b = await corpo(req);
  const v = await env.DB.prepare('SELECT * FROM veiculos WHERE id = ? AND empresa_id = ?').bind(Number(b.veiculo_id), env.E).first();
  if (!v) throw erro(400, 'Escolha o veículo.');
  let ordemId = null;
  if (b.ordem_id) {
    const o = await env.DB.prepare('SELECT id, veiculo_id FROM ordens WHERE id = ? AND empresa_id = ?').bind(Number(b.ordem_id), env.E).first();
    if (!o || o.veiculo_id !== v.id) throw erro(400, 'Entrada não corresponde ao veículo.');
    ordemId = o.id;
  }
  const c = await calcularOrcamento(env, eu, { ...b, porte: v.porte });
  const token = tokenAleatorio().slice(0, 48);
  const r = await env.DB.prepare(
    `INSERT INTO orcamentos (empresa_id, token, cliente_id, veiculo_id, ordem_id, porte, forma_pagamento, subtotal, desconto_promo,
     desconto_pagamento, desconto_extra_pct, desconto_extra, total, validade, criado_por)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(env.E, token, v.cliente_id, v.id, ordemId, c.porte, c.forma_pagamento, c.subtotal, c.desconto_promo,
    c.desconto_pagamento, c.desconto_extra_pct, c.desconto_extra, c.total, c.validade, eu.id).run();
  const id = r.meta.last_row_id;
  await env.DB.batch(inserirItens(env, id, c.itens));
  return json(await detalheOrcamento(env, 'o.id = ?', id), 201);
}

// Editar orçamento ainda não respondido: troca os itens e recalcula (o link do cliente continua o mesmo)
async function editarOrcamento(req, env, eu, id) {
  const b = await corpo(req);
  const atual = await env.DB.prepare('SELECT o.*, v.porte AS porte_veiculo FROM orcamentos o JOIN veiculos v ON v.id = o.veiculo_id WHERE o.id = ? AND o.empresa_id = ?').bind(id, env.E).first();
  if (!atual) throw erro(404, 'Orçamento não encontrado.');
  if (atual.status === 'aprovado' || atual.status === 'recusado') throw erro(400, 'Orçamento já respondido pelo cliente não pode ser alterado. Crie um novo.');
  const c = await calcularOrcamento(env, eu, { ...b, porte: atual.porte_veiculo });
  await env.DB.batch([
    env.DB.prepare(`UPDATE orcamentos SET porte = ?, forma_pagamento = ?, subtotal = ?, desconto_promo = ?, desconto_pagamento = ?,
      desconto_extra_pct = ?, desconto_extra = ?, total = ?, validade = ? WHERE id = ? AND empresa_id = ?`)
      .bind(c.porte, c.forma_pagamento, c.subtotal, c.desconto_promo, c.desconto_pagamento, c.desconto_extra_pct, c.desconto_extra, c.total, c.validade, id, env.E),
    env.DB.prepare('DELETE FROM orcamento_itens WHERE orcamento_id = ? AND empresa_id = ?').bind(id, env.E),
    ...inserirItens(env, id, c.itens)
  ]);
  return json(await detalheOrcamento(env, 'o.id = ?', id));
}

// "onde" é sempre um texto fixo do código ('o.id = ?'), nunca vem do usuário
async function detalheOrcamento(env, onde, valor) {
  const o = await env.DB.prepare(
    `SELECT o.*, c.nome AS cliente_nome, c.telefone AS cliente_telefone, v.marca, v.modelo, v.ano, v.placa, v.cor, v.carroceria
     FROM orcamentos o JOIN clientes c ON c.id = o.cliente_id JOIN veiculos v ON v.id = o.veiculo_id WHERE o.empresa_id = ? AND ${onde}`
  ).bind(env.E, valor).first();
  if (!o) throw erro(404, 'Orçamento não encontrado.');
  const itens = await env.DB.prepare('SELECT servico_id, nome, preco_cheio, preco_tabela, preco_final, promo, justificativa FROM orcamento_itens WHERE orcamento_id = ? AND empresa_id = ? ORDER BY id').bind(o.id, env.E).all();
  o.itens = itens.results.map(i => ({ ...i, preco_tabela: i.preco_tabela ?? i.preco_final, avulso: !i.servico_id }));
  o.ajuste = r2(o.itens.reduce((a, i) => a + ((i.preco_tabela ?? i.preco_final) - i.preco_final), 0));
  o.vencido = o.validade < hojeSP().data;
  return o;
}

async function listarOrcamentos(env, status) {
  const base = `SELECT o.id, o.status, o.total, o.validade, o.criado_em, o.token, c.nome AS cliente_nome, c.telefone AS cliente_telefone,
    v.modelo, v.placa FROM orcamentos o JOIN clientes c ON c.id = o.cliente_id JOIN veiculos v ON v.id = o.veiculo_id WHERE o.empresa_id = ?`;
  const r = ['rascunho', 'enviado', 'aprovado', 'recusado'].includes(status)
    ? await env.DB.prepare(`${base} AND o.status = ? ORDER BY o.id DESC LIMIT 100`).bind(env.E, status).all()
    : await env.DB.prepare(`${base} ORDER BY o.id DESC LIMIT 100`).bind(env.E).all();
  return json(r.results);
}

async function excluirOrcamento(env, id) {
  const o = await env.DB.prepare('SELECT status FROM orcamentos WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!o) throw erro(404, 'Orçamento não encontrado.');
  if (o.status === 'aprovado') throw erro(400, 'Orçamento aprovado não pode ser excluído.');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM orcamento_itens WHERE orcamento_id = ? AND empresa_id = ?').bind(id, env.E),
    env.DB.prepare('DELETE FROM orcamentos WHERE id = ? AND empresa_id = ?').bind(id, env.E)
  ]);
  return json({ ok: true });
}

// Público (sem login): o token do link define a empresa
async function envDoOrcamento(env, token) {
  const r = await env.DB.prepare('SELECT id, empresa_id FROM orcamentos WHERE token = ? /*todas-empresas: o token é a chave*/').bind(token).first();
  if (!r) throw erro(404, 'Orçamento não encontrado.');
  return { envE: comEmpresa(env, r.empresa_id), id: r.id };
}

function marcaPublica(e) {
  return { codigo: e.codigo, nome_fantasia: e.nome_fantasia, cor_principal: e.cor_principal, logo_key: e.logo_key, whatsapp: e.whatsapp,
    endereco: e.endereco, horario: e.horario };
}

async function orcamentoPublico(env, token) {
  const { envE, id } = await envDoOrcamento(env, token);
  const o = await detalheOrcamento(envE, 'o.id = ?', id);
  const e = await lerEmpresa(envE);
  let avarias = [];
  if (o.ordem_id) avarias = (await detalheOrdem(envE, o.ordem_id)).avarias.map(a => ({ peca: a.peca, descricao: a.descricao, fotos: a.fotos }));
  return json({
    empresa: { ...marcaPublica(e), chave_pix: e.chave_pix, rodape_orcamento: e.rodape_orcamento },
    orcamento: {
      numero: o.id, status: o.status, vencido: o.vencido, validade: o.validade, criado_em: o.criado_em,
      cliente: String(o.cliente_nome).split(' ')[0],
      veiculo: [o.marca, o.modelo, o.ano].filter(Boolean).join(' '), placa: o.placa,
      forma_pagamento: o.forma_pagamento, itens: o.itens.map(i => ({ nome: i.nome, preco_cheio: i.preco_cheio, preco_final: i.preco_final, promo: i.promo })),
      subtotal: o.subtotal, desconto_promo: o.desconto_promo, ajuste: o.ajuste,
      desconto_pagamento: o.desconto_pagamento, desconto_extra: o.desconto_extra, total: o.total
    },
    avarias
  });
}

async function responderOrcamento(req, env, token) {
  const b = await corpo(req);
  const { envE, id } = await envDoOrcamento(env, token);
  const o = await detalheOrcamento(envE, 'o.id = ?', id);
  if (o.status === 'aprovado' || o.status === 'recusado') throw erro(409, 'Este orçamento já foi respondido.');
  if (o.vencido) throw erro(410, 'Este orçamento venceu. Peça um novo para a empresa.');
  await env.DB.prepare("UPDATE orcamentos SET status = ?, respondido_em = datetime('now') WHERE id = ? AND empresa_id = ?")
    .bind(b.aprovar ? 'aprovado' : 'recusado', o.id, envE.E).run();
  return orcamentoPublico(env, token);
}

async function fotoPublica(env, token, fotoId) {
  const f = await env.DB.prepare(
    `SELECT f.arquivo_key FROM fotos f JOIN avarias a ON a.id = f.avaria_id JOIN orcamentos o ON o.ordem_id = a.ordem_id AND o.empresa_id = f.empresa_id
     WHERE f.id = ? AND o.token = ? /*todas-empresas: o token é a chave*/`
  ).bind(fotoId, token).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  return respostaArquivo(env, f.arquivo_key);
}

// ---------------- Estoque ----------------
async function listarProdutos(env) {
  const r = await env.DB.prepare('SELECT * FROM produtos WHERE empresa_id = ? ORDER BY ativo DESC, nome').bind(env.E).all();
  return json(r.results.map(x => ({ ...x, comprar: x.ativo && x.quantidade <= x.minimo, sugestao: Math.max(0, r2(x.ideal - x.quantidade)) })));
}

async function salvarProduto(req, env, id) {
  const b = await corpo(req);
  const num = (v, n) => {
    const x = Number(v || 0);
    if (!Number.isFinite(x) || x < 0 || x > 1e7) throw erro(400, `${n} inválido.`);
    return r2(x);
  };
  const vals = [
    texto(b.nome, 80, 'Nome do produto'),
    String(b.categoria || '').trim().slice(0, 40) || null,
    String(b.unidade || '').trim().slice(0, 30) || null,
    num(b.minimo, 'Mínimo'), num(b.ideal, 'Quantidade ideal'),
    b.custo === '' || b.custo == null ? null : num(b.custo, 'Custo'),
    b.ativo === false || b.ativo === 0 ? 0 : 1
  ];
  if (id) {
    const r = await env.DB.prepare('UPDATE produtos SET nome = ?, categoria = ?, unidade = ?, minimo = ?, ideal = ?, custo = ?, ativo = ? WHERE id = ? AND empresa_id = ?')
      .bind(...vals, id, env.E).run();
    if (!r.meta.changes) throw erro(404, 'Produto não encontrado.');
  } else {
    await env.DB.prepare('INSERT INTO produtos (empresa_id, nome, categoria, unidade, minimo, ideal, custo, ativo, quantidade) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(env.E, ...vals, num(b.quantidade, 'Quantidade inicial')).run();
  }
  return listarProdutos(env);
}

async function movimentarEstoque(req, env, eu, id) {
  const b = await corpo(req);
  if (!['entrada', 'saida'].includes(b.tipo)) throw erro(400, 'Tipo de movimento inválido.');
  const q = Number(b.quantidade);
  if (!Number.isFinite(q) || q <= 0 || q > 1e6) throw erro(400, 'Quantidade inválida.');
  const p = await env.DB.prepare('SELECT quantidade FROM produtos WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!p) throw erro(404, 'Produto não encontrado.');
  if (b.tipo === 'saida' && q > p.quantidade) throw erro(400, `Só há ${p.quantidade} em estoque.`);
  await env.DB.batch([
    env.DB.prepare(`UPDATE produtos SET quantidade = quantidade ${b.tipo === 'entrada' ? '+' : '-'} ? WHERE id = ? AND empresa_id = ?`).bind(q, id, env.E),
    env.DB.prepare('INSERT INTO movimentos_estoque (empresa_id, produto_id, tipo, quantidade, obs, usuario_id) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(env.E, id, b.tipo, q, String(b.obs || '').trim().slice(0, 200) || null, eu.id)
  ]);
  return listarProdutos(env);
}

// ---------------- Painel ----------------
async function painel(env, eu) {
  const hoje = hojeSP().data;
  const [st, orc, comp, caixa, ag] = await env.DB.batch([
    env.DB.prepare("SELECT status, COUNT(*) AS n FROM ordens WHERE empresa_id = ? AND status IN ('fila','execucao','pronto') GROUP BY status").bind(env.E),
    env.DB.prepare("SELECT COUNT(*) AS n FROM orcamentos WHERE empresa_id = ? AND status = 'enviado' AND validade >= ?").bind(env.E, hoje),
    env.DB.prepare('SELECT nome, quantidade, minimo, unidade FROM produtos WHERE empresa_id = ? AND ativo = 1 AND quantidade <= minimo ORDER BY nome').bind(env.E),
    env.DB.prepare("SELECT tipo, COALESCE(SUM(valor), 0) AS total FROM lancamentos WHERE empresa_id = ? AND data = ? AND status = 'pago' GROUP BY tipo").bind(env.E, hoje),
    env.DB.prepare(`SELECT a.id, a.hora, a.tipo, a.status, a.veiculo_texto, c.nome AS cliente_nome, v.modelo, v.placa FROM agendamentos a
      JOIN clientes c ON c.id = a.cliente_id LEFT JOIN veiculos v ON v.id = a.veiculo_id
      WHERE a.empresa_id = ? AND a.data = ? AND a.status IN ('agendado','confirmado','chegou') ORDER BY a.hora`).bind(env.E, hoje)
  ]);
  const por = Object.fromEntries(st.results.map(r => [r.status, r.n]));
  const cx = Object.fromEntries(caixa.results.map(r => [r.tipo, r.total]));
  return json({
    fila: por.fila || 0, execucao: por.execucao || 0, pronto: por.pronto || 0,
    orcamentos_aguardando: orc.results[0].n, comprar: comp.results, agenda_hoje: ag.results,
    caixa_hoje: eu.papel === 'admin' ? { entradas: cx.entrada || 0, saidas: cx.saida || 0 } : null
  });
}

// ---------------- Exclusões (só sem histórico) ----------------
// Excluir cliente:
//  - sem histórico: apaga direto;
//  - com histórico, modo "manter": apaga os dados pessoais e as fotos, esconde da lista e mantém os valores no financeiro (comissões não mudam);
//  - com histórico, modo "tudo": apaga entradas, orçamentos, pagamentos, comprovantes e fotos (para dados de teste).
async function excluirCliente(env, id, modo) {
  const E = env.E;
  const c = await env.DB.prepare('SELECT id, nome FROM clientes WHERE id = ? AND empresa_id = ?').bind(id, E).first();
  if (!c) throw erro(404, 'Cliente não encontrado.');
  const [o, q, l] = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(*) AS n FROM ordens WHERE cliente_id = ? AND empresa_id = ?').bind(id, E),
    env.DB.prepare('SELECT COUNT(*) AS n FROM orcamentos WHERE cliente_id = ? AND empresa_id = ?').bind(id, E),
    env.DB.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(valor), 0) AS total FROM lancamentos WHERE empresa_id = ?
      AND (ordem_id IN (SELECT id FROM ordens WHERE cliente_id = ? AND empresa_id = ?) OR orcamento_id IN (SELECT id FROM orcamentos WHERE cliente_id = ? AND empresa_id = ?))`).bind(E, id, E, id, E)
  ]);
  const historico = { entradas: o.results[0].n, orcamentos: q.results[0].n, pagamentos: l.results[0].n, valor: r2(l.results[0].total) };
  const temHistorico = historico.entradas || historico.orcamentos;

  if (!temHistorico) {
    const r = await env.DB.batch([
      env.DB.prepare('DELETE FROM agendamentos WHERE cliente_id = ? AND empresa_id = ?').bind(id, E),
      env.DB.prepare('DELETE FROM veiculos WHERE cliente_id = ? AND empresa_id = ?').bind(id, E),
      env.DB.prepare('DELETE FROM clientes WHERE id = ? AND empresa_id = ?').bind(id, E)
    ]);
    if (!r[2].meta.changes) throw erro(404, 'Cliente não encontrado.');
    return json({ ok: true, modo: 'apagado' });
  }
  if (modo === 'manter') {
    await anonimizarCliente(env, id);
    await env.DB.prepare('UPDATE clientes SET excluido = 1 WHERE id = ? AND empresa_id = ?').bind(id, E).run();
    return json({ ok: true, modo: 'manter' });
  }
  if (modo !== 'tudo') {
    const e = erro(409, 'Este cliente tem histórico. Escolha como excluir.');
    e.codigo = 'cliente_com_historico';
    e.historico = historico;
    throw e;
  }

  // Apagar tudo: primeiro os arquivos, depois o banco (das tabelas "filhas" para as "mães")
  const ORD = 'SELECT id FROM ordens WHERE cliente_id = ? AND empresa_id = ?';
  const ORC = 'SELECT id FROM orcamentos WHERE cliente_id = ? AND empresa_id = ?';
  const arquivos = await env.DB.prepare(`SELECT f.arquivo_key AS k FROM fotos f JOIN avarias a ON a.id = f.avaria_id WHERE f.empresa_id = ? AND a.ordem_id IN (${ORD})
    UNION ALL SELECT arquivo_key FROM fotos_entrega WHERE empresa_id = ? AND ordem_id IN (${ORD})
    UNION ALL SELECT comprovante_key FROM lancamentos WHERE empresa_id = ? AND comprovante_key IS NOT NULL AND (ordem_id IN (${ORD}) OR orcamento_id IN (${ORC}))`)
    .bind(E, id, E, E, id, E, E, id, E, id, E).all();
  if (env.ARQUIVOS && arquivos.results.length) {
    const chaves = arquivos.results.map(x => x.k);
    for (let i = 0; i < chaves.length; i += 1000) await env.ARQUIVOS.delete(chaves.slice(i, i + 1000));
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM agendamentos WHERE cliente_id = ? AND empresa_id = ?').bind(id, E),
    env.DB.prepare(`DELETE FROM fotos WHERE empresa_id = ? AND avaria_id IN (SELECT id FROM avarias WHERE empresa_id = ? AND ordem_id IN (${ORD}))`).bind(E, E, id, E),
    env.DB.prepare(`DELETE FROM fotos_entrega WHERE empresa_id = ? AND ordem_id IN (${ORD})`).bind(E, id, E),
    env.DB.prepare(`DELETE FROM avarias WHERE empresa_id = ? AND ordem_id IN (${ORD})`).bind(E, id, E),
    env.DB.prepare(`DELETE FROM lancamentos WHERE empresa_id = ? AND (ordem_id IN (${ORD}) OR orcamento_id IN (${ORC}))`).bind(E, id, E, id, E),
    env.DB.prepare(`DELETE FROM orcamento_itens WHERE empresa_id = ? AND orcamento_id IN (${ORC})`).bind(E, id, E),
    env.DB.prepare('DELETE FROM orcamentos WHERE cliente_id = ? AND empresa_id = ?').bind(id, E),
    env.DB.prepare('DELETE FROM ordens WHERE cliente_id = ? AND empresa_id = ?').bind(id, E),
    env.DB.prepare('DELETE FROM veiculos WHERE cliente_id = ? AND empresa_id = ?').bind(id, E),
    env.DB.prepare('DELETE FROM clientes WHERE id = ? AND empresa_id = ?').bind(id, E)
  ]);
  return json({ ok: true, modo: 'tudo', apagado: historico });
}

async function excluirVeiculo(env, id) {
  const v = await env.DB.prepare('SELECT cliente_id FROM veiculos WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!v) throw erro(404, 'Veículo não encontrado.');
  const [o, q] = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(*) AS n FROM ordens WHERE veiculo_id = ? AND empresa_id = ?').bind(id, env.E),
    env.DB.prepare('SELECT COUNT(*) AS n FROM orcamentos WHERE veiculo_id = ? AND empresa_id = ?').bind(id, env.E)
  ]);
  if (o.results[0].n || q.results[0].n) throw erro(409, 'Este veículo tem entradas ou orçamentos registrados e não pode ser excluído. Você pode editar os dados dele.');
  await env.DB.batch([
    env.DB.prepare('UPDATE agendamentos SET veiculo_id = NULL WHERE veiculo_id = ? AND empresa_id = ?').bind(id, env.E),
    env.DB.prepare('DELETE FROM veiculos WHERE id = ? AND empresa_id = ?').bind(id, env.E)
  ]);
  return detalheCliente(env, v.cliente_id);
}

async function excluirOrdem(env, id) {
  const o = await env.DB.prepare('SELECT id FROM ordens WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!o) throw erro(404, 'Entrada não encontrada.');
  const pagos = await env.DB.prepare('SELECT COUNT(*) AS n FROM lancamentos WHERE ordem_id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (pagos.n) throw erro(409, 'Esta entrada já tem pagamento lançado no financeiro. Exclua o lançamento primeiro, ou marque a entrada como cancelada.');
  const fotos = await env.DB.prepare(`SELECT f.arquivo_key FROM fotos f JOIN avarias a ON a.id = f.avaria_id WHERE a.ordem_id = ? AND f.empresa_id = ?
    UNION ALL SELECT arquivo_key FROM fotos_entrega WHERE ordem_id = ? AND empresa_id = ?`).bind(id, env.E, id, env.E).all();
  if (env.ARQUIVOS) for (const f of fotos.results) await env.ARQUIVOS.delete(f.arquivo_key);
  const r = await env.DB.batch([
    env.DB.prepare('DELETE FROM fotos WHERE empresa_id = ? AND avaria_id IN (SELECT id FROM avarias WHERE ordem_id = ?)').bind(env.E, id),
    env.DB.prepare('DELETE FROM fotos_entrega WHERE ordem_id = ? AND empresa_id = ?').bind(id, env.E),
    env.DB.prepare('DELETE FROM avarias WHERE ordem_id = ? AND empresa_id = ?').bind(id, env.E),
    env.DB.prepare('UPDATE orcamentos SET ordem_id = NULL WHERE ordem_id = ? AND empresa_id = ?').bind(id, env.E),
    env.DB.prepare("UPDATE agendamentos SET ordem_id = NULL, status = CASE WHEN status = 'concluido' THEN 'chegou' ELSE status END WHERE ordem_id = ? AND empresa_id = ?").bind(id, env.E),
    env.DB.prepare('DELETE FROM ordens WHERE id = ? AND empresa_id = ?').bind(id, env.E)
  ]);
  if (!r[5].meta.changes) throw erro(404, 'Entrada não encontrada.');
  return json({ ok: true });
}

// ---------------- Financeiro ----------------
const CATEGORIAS = {
  entrada: { servico: 'Serviços', venda: 'Venda de produtos', outros_entrada: 'Outras entradas' },
  saida: { salario: 'Salários', comissao: 'Comissões', produtos: 'Compra de produtos', manutencao: 'Manutenção / equipamentos',
    aluguel: 'Aluguel', contas: 'Água, luz, internet', impostos: 'Impostos e taxas', quebra: 'Quebra / dano', marketing: 'Marketing',
    retirada: 'Retirada do dono', outros_saida: 'Outras saídas' }
};

function validarData(v) {
  const d = String(v || '').trim() || hojeSP().data;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw erro(400, 'Data inválida.');
  return d;
}

const TIPOS_PAGAMENTO = { avista: 'Pagamento', entrada: 'Entrada (sinal)', parcela: 'Parcela', saldo: 'Saldo final' };

async function orcamentoAprovado(env, ordemId) {
  return env.DB.prepare("SELECT id FROM orcamentos WHERE ordem_id = ? AND empresa_id = ? AND status = 'aprovado' ORDER BY id DESC").bind(ordemId, env.E).first();
}

async function receberOrdem(req, env, eu, id) {
  const b = await corpo(req);
  const o = await detalheOrdem(env, id);
  const valor = r2(Number(b.valor));
  if (!Number.isFinite(valor) || valor <= 0 || valor > 1e6) throw erro(400, 'Informe o valor recebido.');
  const forma = FORMAS_PAGAMENTO.includes(b.forma_pagamento) ? b.forma_pagamento : 'pix';
  const tipo = TIPOS_PAGAMENTO[b.tipo_pagamento] ? b.tipo_pagamento : 'avista';
  const vezes = forma === 'credito' ? Math.min(24, Math.max(1, Math.round(Number(b.parcelas_cartao) || 1))) : 1;
  const aprovado = await orcamentoAprovado(env, id);
  const desc = `${TIPOS_PAGAMENTO[tipo]} · entrada #${id} · ${[o.modelo, o.placa].filter(Boolean).join(' · ')} · ${o.cliente_nome}` + (vezes > 1 ? ` · cartão em ${vezes}x` : '');
  const r = await env.DB.prepare(`INSERT INTO lancamentos (empresa_id, tipo, categoria, descricao, valor, data, forma_pagamento, colaborador_id, ordem_id, orcamento_id, criado_por, status, parcela)
    VALUES (?, 'entrada', 'servico', ?, ?, ?, ?, ?, ?, ?, ?, 'pago', ?)`)
    .bind(env.E, desc, valor, validarData(b.data), forma, o.colaborador_id, id, aprovado ? aprovado.id : null, eu.id, vezes > 1 ? `${vezes}x cartão` : null).run();
  return json({ ...(await detalheOrdem(env, id)), lancamento_id: r.meta.last_row_id });
}

// Parcelar o saldo: cria parcelas "a receber" com vencimento
async function parcelarOrdem(req, env, eu, id) {
  const b = await corpo(req);
  const o = await detalheOrdem(env, id);
  const lista = Array.isArray(b.parcelas) ? b.parcelas.slice(0, 24) : [];
  if (!lista.length) throw erro(400, 'Informe as parcelas.');
  const forma = FORMAS_PAGAMENTO.includes(b.forma_pagamento) ? b.forma_pagamento : null;
  const aprovado = await orcamentoAprovado(env, id);
  const base = `entrada #${id} · ${[o.modelo, o.placa].filter(Boolean).join(' · ')} · ${o.cliente_nome}`;
  const ops = lista.map((p, n) => {
    const v = r2(Number(p.valor));
    if (!Number.isFinite(v) || v <= 0) throw erro(400, `Valor inválido na parcela ${n + 1}.`);
    const rotulo = `${n + 1}/${lista.length}`;
    return env.DB.prepare(`INSERT INTO lancamentos (empresa_id, tipo, categoria, descricao, valor, data, forma_pagamento, colaborador_id, ordem_id, orcamento_id, criado_por, status, parcela)
      VALUES (?, 'entrada', 'servico', ?, ?, ?, ?, ?, ?, ?, ?, 'pendente', ?)`)
      .bind(env.E, `Parcela ${rotulo} · ${base}`, v, validarData(p.data), forma, o.colaborador_id, id, aprovado ? aprovado.id : null, eu.id, rotulo);
  });
  await env.DB.batch(ops);
  return json(await detalheOrdem(env, id));
}

// Dar baixa numa parcela a receber (o cliente pagou)
async function baixarParcela(req, env, id) {
  const b = await corpo(req);
  const l = await env.DB.prepare("SELECT * FROM lancamentos WHERE id = ? AND empresa_id = ? AND status = 'pendente'").bind(id, env.E).first();
  if (!l) throw erro(404, 'Parcela não encontrada ou já recebida.');
  const forma = FORMAS_PAGAMENTO.includes(b.forma_pagamento) ? b.forma_pagamento : (l.forma_pagamento || 'pix');
  const valor = b.valor !== undefined && b.valor !== '' ? r2(Number(b.valor)) : l.valor;
  if (!Number.isFinite(valor) || valor <= 0) throw erro(400, 'Valor inválido.');
  await env.DB.prepare("UPDATE lancamentos SET status = 'pago', data = ?, forma_pagamento = ?, valor = ? WHERE id = ? AND empresa_id = ?").bind(validarData(b.data), forma, valor, id, env.E).run();
  return l.ordem_id ? json(await detalheOrdem(env, l.ordem_id)) : json({ ok: true });
}

async function enviarComprovante(req, env, id) {
  if (!env.ARQUIVOS) throw erro(500, 'Bucket R2 não vinculado ao Worker (binding ARQUIVOS).');
  const l = await env.DB.prepare('SELECT id, ordem_id, comprovante_key FROM lancamentos WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!l) throw erro(404, 'Lançamento não encontrado.');
  const { tipo, ext } = tipoImagem(req, true);
  const dados = await req.arrayBuffer();
  if (!dados.byteLength) throw erro(400, 'Arquivo vazio.');
  if (dados.byteLength > FOTO_MAX_BYTES) throw erro(400, 'Comprovante maior que 5 MB.');
  const key = `e${env.E}/comprovantes/${l.ordem_id ? 'ordem-' + l.ordem_id : 'geral'}/${id}-${tokenAleatorio().slice(0, 12)}.${ext}`;
  await env.ARQUIVOS.put(key, dados, { httpMetadata: { contentType: tipo } });
  await env.DB.prepare('UPDATE lancamentos SET comprovante_key = ? WHERE id = ? AND empresa_id = ?').bind(key, id, env.E).run();
  if (l.comprovante_key) await env.ARQUIVOS.delete(l.comprovante_key);
  return l.ordem_id ? json(await detalheOrdem(env, l.ordem_id)) : json({ ok: true });
}

async function servirComprovante(env, id) {
  const l = await env.DB.prepare('SELECT comprovante_key FROM lancamentos WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!l || !l.comprovante_key) throw erro(404, 'Comprovante não encontrado.');
  return respostaArquivo(env, l.comprovante_key);
}

async function criarLancamento(req, env, eu) {
  const b = await corpo(req);
  const tipo = b.tipo === 'entrada' ? 'entrada' : 'saida';
  if (!CATEGORIAS[tipo][b.categoria]) throw erro(400, 'Escolha a categoria.');
  const valor = r2(Number(b.valor));
  if (!Number.isFinite(valor) || valor <= 0 || valor > 1e7) throw erro(400, 'Informe um valor maior que zero.');
  const descricao = String(b.descricao || '').trim().slice(0, 200);
  if (descricao.length < 3) throw erro(400, 'Escreva uma descrição (ex.: conta de luz de novembro).');
  const colab = await colabDaEmpresa(env, b.colaborador_id);
  await env.DB.prepare(`INSERT INTO lancamentos (empresa_id, tipo, categoria, descricao, valor, data, forma_pagamento, colaborador_id, referencia, criado_por)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(env.E, tipo, b.categoria, descricao, valor, validarData(b.data), FORMAS_PAGAMENTO.includes(b.forma_pagamento) ? b.forma_pagamento : null,
      colab, String(b.referencia || '').slice(0, 7) || null, eu.id).run();
  return json({ ok: true }, 201);
}

async function excluirLancamento(env, id) {
  const l = await env.DB.prepare('SELECT comprovante_key FROM lancamentos WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!l) throw erro(404, 'Lançamento não encontrado.');
  if (l.comprovante_key && env.ARQUIVOS) await env.ARQUIVOS.delete(l.comprovante_key);
  await env.DB.prepare('DELETE FROM lancamentos WHERE id = ? AND empresa_id = ?').bind(id, env.E).run();
  return json({ ok: true });
}

async function equipeDoMes(env, mes) {
  const inicio = mes + '-01', fim = mes + '-31';
  const [us, fat, pagos] = await env.DB.batch([
    env.DB.prepare('SELECT id, nome, salario, comissao_tipo, comissao_valor, excluido, ativo FROM usuarios WHERE empresa_id = ? ORDER BY nome').bind(env.E),
    env.DB.prepare(`SELECT colaborador_id, COUNT(DISTINCT ordem_id) AS carros, COALESCE(SUM(valor), 0) AS faturado
      FROM lancamentos WHERE empresa_id = ? AND tipo = 'entrada' AND categoria = 'servico' AND status = 'pago' AND data BETWEEN ? AND ? AND colaborador_id IS NOT NULL GROUP BY colaborador_id`).bind(env.E, inicio, fim),
    env.DB.prepare(`SELECT colaborador_id, categoria, COALESCE(SUM(valor), 0) AS pago FROM lancamentos
      WHERE empresa_id = ? AND tipo = 'saida' AND categoria IN ('salario', 'comissao') AND referencia = ? GROUP BY colaborador_id, categoria`).bind(env.E, mes)
  ]);
  return us.results.map(u => {
    const f = fat.results.find(x => x.colaborador_id === u.id) || { carros: 0, faturado: 0 };
    const pagoCom = (pagos.results.find(x => x.colaborador_id === u.id && x.categoria === 'comissao') || {}).pago || 0;
    const pagoSal = (pagos.results.find(x => x.colaborador_id === u.id && x.categoria === 'salario') || {}).pago || 0;
    const comissao = r2(u.comissao_tipo === 'fixo' ? f.carros * u.comissao_valor : f.faturado * u.comissao_valor / 100);
    return { id: u.id, nome: u.nome, excluido: !!u.excluido, ativo: !!u.ativo, salario: u.salario, comissao_tipo: u.comissao_tipo, comissao_valor: u.comissao_valor,
      carros: f.carros, faturado: r2(f.faturado), comissao_devida: comissao, comissao_paga: r2(pagoCom), salario_pago: r2(pagoSal) };
  }).filter(u => !u.excluido || u.carros || u.comissao_paga || u.salario_pago);
}

async function financeiro(env, mes) {
  if (!/^\d{4}-\d{2}$/.test(mes)) throw erro(400, 'Mês inválido.');
  const inicio = mes + '-01', fim = mes + '-31';
  const lanc = await env.DB.prepare(`SELECT l.*, u.nome AS colaborador_nome FROM lancamentos l LEFT JOIN usuarios u ON u.id = l.colaborador_id
    WHERE l.empresa_id = ? AND l.data BETWEEN ? AND ? ORDER BY l.data DESC, l.id DESC`).bind(env.E, inicio, fim).all();
  const pagos = lanc.results.filter(l => l.status !== 'pendente');
  const entradas = r2(pagos.filter(l => l.tipo === 'entrada').reduce((a, l) => a + l.valor, 0));
  const saidas = r2(pagos.filter(l => l.tipo === 'saida').reduce((a, l) => a + l.valor, 0));
  const aReceber = await env.DB.prepare(`SELECT l.id, l.valor, l.data, l.descricao, l.parcela, l.ordem_id, l.forma_pagamento FROM lancamentos l
    WHERE l.empresa_id = ? AND l.status = 'pendente' ORDER BY l.data, l.id LIMIT 200`).bind(env.E).all();
  const porCategoria = {};
  for (const l of pagos) {
    const k = l.tipo + ':' + l.categoria;
    porCategoria[k] = r2((porCategoria[k] || 0) + l.valor);
  }
  return json({
    mes, categorias: CATEGORIAS, lancamentos: pagos.map(l => ({ ...l, tem_comprovante: !!l.comprovante_key, comprovante_key: undefined })),
    a_receber: aReceber.results, hoje: hojeSP().data,
    totais: { entradas, saidas, resultado: r2(entradas - saidas),
      a_receber_mes: r2(lanc.results.filter(l => l.status === 'pendente').reduce((a, l) => a + l.valor, 0)) },
    por_categoria: Object.entries(porCategoria).map(([k, total]) => { const [tipo, categoria] = k.split(':'); return { tipo, categoria, nome: CATEGORIAS[tipo][categoria] || categoria, total }; })
      .sort((a, b) => b.total - a.total),
    equipe: await equipeDoMes(env, mes)
  });
}

async function pagarColaborador(req, env, eu) {
  const b = await corpo(req);
  const mes = String(b.mes || '');
  if (!/^\d{4}-\d{2}$/.test(mes)) throw erro(400, 'Mês inválido.');
  const tipo = b.tipo === 'salario' ? 'salario' : 'comissao';
  const u = (await equipeDoMes(env, mes)).find(x => x.id === Number(b.colaborador_id));
  if (!u) throw erro(404, 'Colaborador não encontrado.');
  const falta = tipo === 'salario' ? r2(u.salario - u.salario_pago) : r2(u.comissao_devida - u.comissao_paga);
  const valor = b.valor !== undefined && b.valor !== '' ? r2(Number(b.valor)) : falta;
  if (!Number.isFinite(valor) || valor <= 0) throw erro(400, tipo === 'salario' ? 'Nada a pagar de salário (cadastre o salário em Colaboradores).' : 'Nada a pagar de comissão neste mês.');
  const [ano, m] = mes.split('-');
  await env.DB.prepare(`INSERT INTO lancamentos (empresa_id, tipo, categoria, descricao, valor, data, colaborador_id, referencia, criado_por)
    VALUES (?, 'saida', ?, ?, ?, ?, ?, ?, ?)`)
    .bind(env.E, tipo, `${tipo === 'salario' ? 'Salário' : 'Comissão'} ${m}/${ano} · ${u.nome}`, valor, hojeSP().data, u.id, mes, eu.id).run();
  return financeiro(env, mes);
}


// ============================================================
// AGENDA — hora marcada para lavagem/serviço ou para orçamento
// ============================================================
const STATUS_AGENDA = ['agendado', 'confirmado', 'chegou', 'concluido', 'cancelado', 'faltou'];
const ATIVOS_AGENDA = ['agendado', 'confirmado', 'chegou'];
const minutos = (h) => { const [a, b] = String(h).split(':').map(Number); return a * 60 + b; };
const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const validaHora = (h) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(h || ''));
const validaDia = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const diaSemana = (d) => new Date(d + 'T12:00:00Z').getUTCDay(); // 0 = domingo

function cfgAgenda(c) {
  return {
    inicio: validaHora(c.agenda_inicio) ? c.agenda_inicio : '08:00',
    fim: validaHora(c.agenda_fim) ? c.agenda_fim : '18:00',
    intervalo: [15, 20, 30, 45, 60].includes(Number(c.agenda_intervalo)) ? Number(c.agenda_intervalo) : 30,
    vagas: Math.min(20, Math.max(1, Number(c.agenda_vagas) || 1)),
    dias: /^[0-6]{0,7}$/.test(String(c.agenda_dias ?? '')) ? String(c.agenda_dias ?? '123456') : '123456'
  };
}

async function salvarConfigAgenda(req, env) {
  const b = await corpo(req);
  await lerConfig(env);
  if (!validaHora(b.inicio) || !validaHora(b.fim) || minutos(b.fim) <= minutos(b.inicio)) throw erro(400, 'Horário de funcionamento inválido (o fim precisa ser depois do início).');
  const intervalo = Number(b.intervalo), vagas = Number(b.vagas);
  if (![15, 20, 30, 45, 60].includes(intervalo)) throw erro(400, 'Intervalo inválido.');
  if (!Number.isInteger(vagas) || vagas < 1 || vagas > 20) throw erro(400, 'Vagas por horário: de 1 a 20.');
  const dias = String(b.dias || '').replace(/[^0-6]/g, '').split('').filter((c, i, a) => a.indexOf(c) === i).sort().join('');
  if (!dias) throw erro(400, 'Marque pelo menos um dia de funcionamento.');
  await env.DB.prepare('UPDATE config SET agenda_inicio = ?, agenda_fim = ?, agenda_intervalo = ?, agenda_vagas = ?, agenda_dias = ? WHERE empresa_id = ?')
    .bind(b.inicio, b.fim, intervalo, vagas, dias, env.E).run();
  return json(cfgAgenda(await lerConfig(env)));
}

const SQL_AGENDA = `SELECT a.*, c.nome AS cliente_nome, c.telefone AS cliente_telefone, v.marca, v.modelo, v.placa, v.porte, u.nome AS colaborador_nome
  FROM agendamentos a JOIN clientes c ON c.id = a.cliente_id LEFT JOIN veiculos v ON v.id = a.veiculo_id LEFT JOIN usuarios u ON u.id = a.colaborador_id /*filtro-no-uso*/`;
// SQL_AGENDA é sempre usado com "WHERE a.empresa_id = ? ..."

function agendamentoSaida(a) {
  let servicos = [];
  try { servicos = a.servicos ? JSON.parse(a.servicos) : []; } catch { servicos = []; }
  return { ...a, servicos, fim: hhmm(minutos(a.hora) + a.duracao_min) };
}

async function listarAgenda(env, de, ate) {
  const hoje = hojeSP().data;
  de = validaDia(de) ? de : hoje;
  ate = validaDia(ate) ? ate : de;
  if (ate < de) [de, ate] = [ate, de];
  const r = await env.DB.prepare(`${SQL_AGENDA} WHERE a.empresa_id = ? AND a.data BETWEEN ? AND ? ORDER BY a.data, a.hora, a.id LIMIT 1000`).bind(env.E, de, ate).all();
  return json({ de, ate, hoje, config: cfgAgenda(await lerConfig(env)), agendamentos: r.results.map(agendamentoSaida) });
}

// Ocupação de um dia: lista de [inicio, fim, colaborador_id] dos agendamentos ativos
async function ocupacaoDoDia(env, data, ignorarId) {
  const r = await env.DB.prepare(`SELECT id, hora, duracao_min, colaborador_id FROM agendamentos
    WHERE empresa_id = ? AND data = ? AND status IN ('agendado','confirmado','chegou') AND id <> ?`).bind(env.E, data, ignorarId || 0).all();
  return r.results.map(a => [minutos(a.hora), minutos(a.hora) + a.duracao_min, a.colaborador_id]);
}

// Maior número de agendamentos ao mesmo tempo dentro do intervalo [ini, fim)
function picoNoIntervalo(ocup, ini, fim) {
  const pontos = [ini, ...ocup.map(o => o[0]).filter(t => t > ini && t < fim)];
  return Math.max(0, ...pontos.map(t => ocup.filter(o => o[0] <= t && o[1] > t).length));
}

function problemasDoHorario(cfg, ocup, data, hora, duracao, colaboradorId) {
  const ini = minutos(hora), fim = ini + duracao, lista = [];
  if (!cfg.dias.includes(String(diaSemana(data)))) lista.push('a empresa não abre neste dia');
  else if (ini < minutos(cfg.inicio) || fim > minutos(cfg.fim)) lista.push(`fora do horário de funcionamento (${cfg.inicio} às ${cfg.fim})`);
  if (picoNoIntervalo(ocup, ini, fim) >= cfg.vagas) lista.push(`horário lotado (${cfg.vagas} vaga${cfg.vagas > 1 ? 's' : ''} por horário)`);
  if (colaboradorId && ocup.some(o => o[2] === colaboradorId && o[0] < fim && o[1] > ini)) lista.push('o colaborador já tem outro agendamento nesse horário');
  return lista;
}

async function horariosLivres(env, data, duracao, colaborador, ignorar) {
  if (!validaDia(data)) throw erro(400, 'Data inválida.');
  duracao = Math.min(600, Math.max(15, Math.round(duracao)));
  const cfg = cfgAgenda(await lerConfig(env));
  const colab = colaborador ? await colabDaEmpresa(env, colaborador) : null;
  const ocup = await ocupacaoDoDia(env, data, ignorar);
  const aberto = cfg.dias.includes(String(diaSemana(data)));
  const horarios = [];
  for (let t = minutos(cfg.inicio); t + duracao <= minutos(cfg.fim); t += cfg.intervalo) {
    const pico = picoNoIntervalo(ocup, t, t + duracao);
    const colabOcupado = !!(colab && ocup.some(o => o[2] === colab && o[0] < t + duracao && o[1] > t));
    horarios.push({ hora: hhmm(t), vagas_livres: Math.max(0, cfg.vagas - pico), livre: pico < cfg.vagas && !colabOcupado, colaborador_ocupado: colabOcupado });
  }
  return json({ data, aberto, config: cfg, horarios: aberto ? horarios : [] });
}

async function salvarAgendamento(req, env, eu, id) {
  const b = await corpo(req);
  let atual = null;
  if (id) {
    atual = await env.DB.prepare('SELECT * FROM agendamentos WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
    if (!atual) throw erro(404, 'Agendamento não encontrado.');
  }
  const c = await env.DB.prepare('SELECT id FROM clientes WHERE id = ? AND empresa_id = ? AND excluido = 0').bind(Number(b.cliente_id ?? atual?.cliente_id), env.E).first();
  if (!c) throw erro(400, 'Escolha o cliente.');
  let veiculoId = null;
  if (b.veiculo_id) {
    const v = await env.DB.prepare('SELECT id FROM veiculos WHERE id = ? AND cliente_id = ? AND empresa_id = ?').bind(Number(b.veiculo_id), c.id, env.E).first();
    if (!v) throw erro(400, 'Veículo não pertence a este cliente.');
    veiculoId = v.id;
  }
  const data = String(b.data || ''), hora = String(b.hora || '');
  if (!validaDia(data)) throw erro(400, 'Escolha a data.');
  if (!validaHora(hora)) throw erro(400, 'Escolha o horário.');
  const tipo = b.tipo === 'orcamento' ? 'orcamento' : 'servico';
  const colab = await colabDaEmpresa(env, b.colaborador_id);
  // serviços escolhidos (só os da empresa); a duração vem deles se não for informada
  const ids = [...new Set((Array.isArray(b.servicos) ? b.servicos : []).map(Number).filter(Boolean))].slice(0, 20);
  const servs = ids.length ? (await env.DB.prepare(`SELECT id, nome, duracao_min FROM servicos WHERE empresa_id = ? AND id IN (${ids.map(() => '?').join(',')})`).bind(env.E, ...ids).all()).results : [];
  let duracao = Math.round(Number(b.duracao_min));
  if (!Number.isFinite(duracao) || duracao <= 0) duracao = servs.reduce((a, x) => a + (x.duracao_min || 0), 0) || (tipo === 'orcamento' ? 30 : 60);
  if (duracao < 10 || duracao > 600) throw erro(400, 'Duração entre 10 minutos e 10 horas.');

  if (!b.forcar) {
    const cfg = cfgAgenda(await lerConfig(env));
    const probs = problemasDoHorario(cfg, await ocupacaoDoDia(env, data, id), data, hora, duracao, colab);
    if (probs.length) { const e = erro(409, 'Não dá para agendar: ' + probs.join('; ') + '.'); e.codigo = 'conflito_agenda'; throw e; }
  }
  const vals = [c.id, veiculoId, String(b.veiculo_texto || '').trim().slice(0, 80) || null, tipo, JSON.stringify(servs.map(x => ({ id: x.id, nome: x.nome }))),
    data, hora, duracao, colab, String(b.obs || '').trim().slice(0, 300) || null];
  if (id) {
    // remarcar volta para "agendado" (a confirmação era para o horário antigo)
    const remarcou = atual.data !== data || atual.hora !== hora;
    await env.DB.prepare(`UPDATE agendamentos SET cliente_id = ?, veiculo_id = ?, veiculo_texto = ?, tipo = ?, servicos = ?, data = ?, hora = ?, duracao_min = ?,
      colaborador_id = ?, obs = ?${remarcou && atual.status === 'confirmado' ? ", status = 'agendado'" : ''} WHERE id = ? AND empresa_id = ?`).bind(...vals, id, env.E).run();
  } else {
    const r = await env.DB.prepare(`INSERT INTO agendamentos (empresa_id, cliente_id, veiculo_id, veiculo_texto, tipo, servicos, data, hora, duracao_min, colaborador_id, obs, criado_por)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(env.E, ...vals, eu.id).run();
    id = r.meta.last_row_id;
  }
  return json(agendamentoSaida(await env.DB.prepare(`${SQL_AGENDA} WHERE a.id = ? AND a.empresa_id = ?`).bind(id, env.E).first()), atual ? 200 : 201);
}

async function statusAgendamento(req, env, id) {
  const b = await corpo(req);
  if (!STATUS_AGENDA.includes(b.status)) throw erro(400, 'Situação inválida.');
  let ordemId = null;
  if (b.ordem_id) {
    const o = await env.DB.prepare('SELECT id FROM ordens WHERE id = ? AND empresa_id = ?').bind(Number(b.ordem_id), env.E).first();
    if (!o) throw erro(400, 'Entrada inválida.');
    ordemId = o.id;
  }
  const r = await env.DB.prepare(`UPDATE agendamentos SET status = ?${ordemId ? ', ordem_id = ?' : ''} WHERE id = ? AND empresa_id = ?`)
    .bind(...(ordemId ? [b.status, ordemId] : [b.status]), id, env.E).run();
  if (!r.meta.changes) throw erro(404, 'Agendamento não encontrado.');
  return json(agendamentoSaida(await env.DB.prepare(`${SQL_AGENDA} WHERE a.id = ? AND a.empresa_id = ?`).bind(id, env.E).first()));
}

async function excluirAgendamento(env, id) {
  const r = await env.DB.prepare('DELETE FROM agendamentos WHERE id = ? AND empresa_id = ?').bind(id, env.E).run();
  if (!r.meta.changes) throw erro(404, 'Agendamento não encontrado.');
  return json({ ok: true });
}

// ============================================================
// Checklist de entrega, relatórios, backup e LGPD
// ============================================================

// ---------------- Checklist de entrega ----------------
async function salvarChecklist(req, env, eu, id) {
  const b = await corpo(req);
  const o = await env.DB.prepare('SELECT id, entrega_token FROM ordens WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!o) throw erro(404, 'Entrada não encontrada.');
  const itens = (Array.isArray(b.itens) ? b.itens : []).slice(0, 40).map(i => ({
    item: String(i.item || '').trim().slice(0, 120),
    ok: i.ok === true ? true : i.ok === false ? false : null,
    obs: String(i.obs || '').trim().slice(0, 200)
  })).filter(i => i.item);
  if (!itens.length) throw erro(400, 'O checklist precisa de pelo menos um item.');
  const token = o.entrega_token || tokenAleatorio().slice(0, 48);
  await env.DB.prepare("UPDATE ordens SET checklist = ?, checklist_obs = ?, checklist_em = datetime('now'), checklist_por = ?, entrega_token = ? WHERE id = ? AND empresa_id = ?")
    .bind(JSON.stringify(itens), String(b.obs || '').trim().slice(0, 500) || null, eu.id, token, id, env.E).run();
  return json(await detalheOrdem(env, id));
}

async function enviarFotoEntrega(req, env, ordemId) {
  if (!env.ARQUIVOS) throw erro(500, 'Bucket R2 não vinculado ao Worker (binding ARQUIVOS).');
  const o = await env.DB.prepare('SELECT id FROM ordens WHERE id = ? AND empresa_id = ?').bind(ordemId, env.E).first();
  if (!o) throw erro(404, 'Entrada não encontrada.');
  const { tipo, ext } = tipoImagem(req);
  const dados = await req.arrayBuffer();
  if (!dados.byteLength || dados.byteLength > FOTO_MAX_BYTES) throw erro(400, 'Foto vazia ou maior que 5 MB.');
  const key = `e${env.E}/fotos/ordem-${ordemId}/entrega-${tokenAleatorio().slice(0, 16)}.${ext}`;
  await env.ARQUIVOS.put(key, dados, { httpMetadata: { contentType: tipo } });
  const r = await env.DB.prepare('INSERT INTO fotos_entrega (empresa_id, ordem_id, arquivo_key) VALUES (?, ?, ?)').bind(env.E, ordemId, key).run();
  return json({ id: r.meta.last_row_id }, 201);
}

async function servirFotoEntrega(env, id) {
  const f = await env.DB.prepare('SELECT arquivo_key FROM fotos_entrega WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  return respostaArquivo(env, f.arquivo_key);
}

async function excluirFotoEntrega(env, id) {
  const f = await env.DB.prepare('SELECT arquivo_key FROM fotos_entrega WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  if (env.ARQUIVOS) await env.ARQUIVOS.delete(f.arquivo_key);
  await env.DB.prepare('DELETE FROM fotos_entrega WHERE id = ? AND empresa_id = ?').bind(id, env.E).run();
  return json({ ok: true });
}

async function envDaEntrega(env, token) {
  const o = await env.DB.prepare('SELECT id, empresa_id, entrega_confirmada_em FROM ordens WHERE entrega_token = ? /*todas-empresas: o token é a chave*/').bind(token).first();
  if (!o) throw erro(404, 'Relatório de entrega não encontrado.');
  return { envE: comEmpresa(env, o.empresa_id), o };
}

async function entregaPublica(env, token) {
  const { envE, o } = await envDaEntrega(env, token);
  const d = await detalheOrdem(envE, o.id);
  const e = await lerEmpresa(envE);
  return json({
    empresa: marcaPublica(e),
    entrega: {
      numero: d.id, cliente: String(d.cliente_nome).split(' ')[0], veiculo: [d.marca, d.modelo, d.ano].filter(Boolean).join(' '), placa: d.placa,
      entrada_em: d.entrada_em, checklist_em: d.checklist_em, confirmada_em: d.entrega_confirmada_em, status: d.status,
      checklist: d.checklist_salvo ? d.checklist : [], obs: d.checklist_obs, fotos: d.fotos_entrega,
      avarias: d.avarias.map(a => ({ peca: a.peca, descricao: a.descricao, fotos: a.fotos }))
    }
  });
}

async function confirmarEntrega(env, token) {
  const { envE, o } = await envDaEntrega(env, token);
  if (!o.entrega_confirmada_em) await env.DB.prepare("UPDATE ordens SET entrega_confirmada_em = datetime('now') WHERE id = ? AND empresa_id = ?").bind(o.id, envE.E).run();
  return entregaPublica(env, token);
}

async function fotoEntregaPublica(env, token, fotoId) {
  const f = await env.DB.prepare(`SELECT f.arquivo_key FROM fotos_entrega f JOIN ordens o ON o.id = f.ordem_id AND o.empresa_id = f.empresa_id
    WHERE f.id = ? AND o.entrega_token = ? /*todas-empresas: o token é a chave*/`).bind(fotoId, token).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  return respostaArquivo(env, f.arquivo_key);
}

async function fotoAvariaEntregaPublica(env, token, fotoId) {
  const f = await env.DB.prepare(`SELECT f.arquivo_key FROM fotos f JOIN avarias a ON a.id = f.avaria_id JOIN ordens o ON o.id = a.ordem_id AND o.empresa_id = f.empresa_id
    WHERE f.id = ? AND o.entrega_token = ? /*todas-empresas: o token é a chave*/`).bind(fotoId, token).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  return respostaArquivo(env, f.arquivo_key);
}

// ---------------- Relatórios ----------------
async function relatorioEmpresa(env, de, ate) {
  const E = env.E;
  const [lanc, formas, carros, ordensPer, servicos, receber] = await env.DB.batch([
    env.DB.prepare("SELECT tipo, categoria, COALESCE(SUM(valor),0) AS total, COUNT(*) AS n FROM lancamentos WHERE empresa_id = ? AND status = 'pago' AND data BETWEEN ? AND ? GROUP BY tipo, categoria").bind(E, de, ate),
    env.DB.prepare("SELECT forma_pagamento, COALESCE(SUM(valor),0) AS total FROM lancamentos WHERE empresa_id = ? AND status = 'pago' AND tipo = 'entrada' AND data BETWEEN ? AND ? GROUP BY forma_pagamento").bind(E, de, ate),
    env.DB.prepare("SELECT COUNT(DISTINCT ordem_id) AS n, COALESCE(SUM(valor),0) AS total FROM lancamentos WHERE empresa_id = ? AND status = 'pago' AND tipo = 'entrada' AND categoria = 'servico' AND ordem_id IS NOT NULL AND data BETWEEN ? AND ?").bind(E, de, ate),
    env.DB.prepare("SELECT status, COUNT(*) AS n FROM ordens WHERE empresa_id = ? AND date(entrada_em) BETWEEN ? AND ? GROUP BY status").bind(E, de, ate),
    env.DB.prepare(`SELECT i.nome, COUNT(*) AS n, COALESCE(SUM(i.preco_final),0) AS total FROM orcamento_itens i JOIN orcamentos o ON o.id = i.orcamento_id
      WHERE o.empresa_id = ? AND o.status = 'aprovado' AND date(COALESCE(o.respondido_em, o.criado_em)) BETWEEN ? AND ? GROUP BY i.nome ORDER BY total DESC LIMIT 15`).bind(E, de, ate),
    env.DB.prepare("SELECT COALESCE(SUM(valor),0) AS total, COALESCE(SUM(CASE WHEN data < ? THEN valor ELSE 0 END),0) AS vencido, COUNT(*) AS n FROM lancamentos WHERE empresa_id = ? AND status = 'pendente'").bind(hojeSP().data, E)
  ]);
  const entradas = r2(lanc.results.filter(l => l.tipo === 'entrada').reduce((a, l) => a + l.total, 0));
  const saidas = r2(lanc.results.filter(l => l.tipo === 'saida').reduce((a, l) => a + l.total, 0));
  const c = carros.results[0];
  return json({
    de, ate, entradas, saidas, resultado: r2(entradas - saidas),
    por_categoria: lanc.results.map(l => ({ ...l, nome: CATEGORIAS[l.tipo][l.categoria] || l.categoria, total: r2(l.total) })).sort((a, b) => b.total - a.total),
    por_forma: formas.results.map(f => ({ forma: f.forma_pagamento || 'outros', total: r2(f.total) })),
    carros_pagos: c.n, ticket_medio: c.n ? r2(c.total / c.n) : 0,
    entradas_veiculos: ordensPer.results, servicos: servicos.results.map(x => ({ ...x, total: r2(x.total) })),
    a_receber: { total: r2(receber.results[0].total), vencido: r2(receber.results[0].vencido), parcelas: receber.results[0].n }
  });
}

async function relatorioClientes(env, de, ate) {
  const r = await env.DB.prepare(`SELECT c.id, c.nome, c.telefone,
      (SELECT COUNT(*) FROM ordens o WHERE o.cliente_id = c.id AND date(o.entrada_em) BETWEEN ?1 AND ?2) AS visitas,
      (SELECT COALESCE(SUM(l.valor),0) FROM lancamentos l JOIN ordens o ON o.id = l.ordem_id WHERE o.cliente_id = c.id AND l.tipo = 'entrada' AND l.status = 'pago' AND l.data BETWEEN ?1 AND ?2) AS pago,
      (SELECT COALESCE(SUM(l.valor),0) FROM lancamentos l JOIN ordens o ON o.id = l.ordem_id WHERE o.cliente_id = c.id AND l.tipo = 'entrada' AND l.status = 'pendente') AS a_receber,
      (SELECT MAX(o.entrada_em) FROM ordens o WHERE o.cliente_id = c.id) AS ultima_visita
    FROM clientes c WHERE c.empresa_id = ?3 ORDER BY pago DESC, visitas DESC, c.nome LIMIT 500`).bind(de, ate, env.E).all();
  return json({ de, ate, clientes: r.results.filter(c => c.visitas || c.pago || c.a_receber).map(c => ({ ...c, pago: r2(c.pago), a_receber: r2(c.a_receber) })) });
}

async function relatorioCliente(env, id) {
  const c = await env.DB.prepare('SELECT * FROM clientes WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!c) throw erro(404, 'Cliente não encontrado.');
  const [veic, ordens, lanc, orc] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM veiculos WHERE cliente_id = ? AND empresa_id = ?').bind(id, env.E),
    env.DB.prepare(`SELECT o.id, o.status, o.entrada_em, o.saida_em, o.valor_combinado, v.modelo, v.placa,
      (SELECT total FROM orcamentos q WHERE q.ordem_id = o.id AND q.status = 'aprovado' ORDER BY q.id DESC LIMIT 1) AS orcado
      FROM ordens o JOIN veiculos v ON v.id = o.veiculo_id WHERE o.cliente_id = ? AND o.empresa_id = ? ORDER BY o.id DESC`).bind(id, env.E),
    env.DB.prepare(`SELECT l.id, l.valor, l.data, l.status, l.forma_pagamento, l.parcela, l.ordem_id, l.descricao, l.comprovante_key IS NOT NULL AS tem_comprovante
      FROM lancamentos l JOIN ordens o ON o.id = l.ordem_id WHERE o.cliente_id = ? AND l.empresa_id = ? AND l.tipo = 'entrada' ORDER BY l.data DESC, l.id DESC`).bind(id, env.E),
    env.DB.prepare('SELECT id, status, total, criado_em FROM orcamentos WHERE cliente_id = ? AND empresa_id = ? ORDER BY id DESC').bind(id, env.E)
  ]);
  const pago = r2(lanc.results.filter(l => l.status === 'pago').reduce((a, l) => a + l.valor, 0));
  const aReceber = r2(lanc.results.filter(l => l.status === 'pendente').reduce((a, l) => a + l.valor, 0));
  return json({ cliente: c, veiculos: veic.results, ordens: ordens.results, lancamentos: lanc.results, orcamentos: orc.results,
    totais: { visitas: ordens.results.length, pago, a_receber: aReceber, ticket_medio: ordens.results.length ? r2(pago / ordens.results.length) : 0 } });
}

async function comissoesPorCarro(env, colaboradorId, de, ate) {
  const u = await env.DB.prepare('SELECT id, nome, salario, comissao_tipo, comissao_valor, excluido FROM usuarios WHERE id = ? AND empresa_id = ?').bind(colaboradorId, env.E).first();
  if (!u) throw erro(404, 'Funcionário não encontrado.');
  const r = await env.DB.prepare(`SELECT l.ordem_id, MIN(l.data) AS data, COALESCE(SUM(l.valor),0) AS recebido, v.modelo, v.placa, c.nome AS cliente
    FROM lancamentos l LEFT JOIN ordens o ON o.id = l.ordem_id LEFT JOIN veiculos v ON v.id = o.veiculo_id LEFT JOIN clientes c ON c.id = o.cliente_id
    WHERE l.empresa_id = ? AND l.colaborador_id = ? AND l.tipo = 'entrada' AND l.categoria = 'servico' AND l.status = 'pago' AND l.data BETWEEN ? AND ?
    GROUP BY l.ordem_id ORDER BY data`).bind(env.E, colaboradorId, de, ate).all();
  const fixo = u.comissao_tipo === 'fixo';
  const carros = r.results.map(x => ({ ...x, recebido: r2(x.recebido),
    comissao: r2(fixo ? (x.ordem_id ? u.comissao_valor : 0) : x.recebido * u.comissao_valor / 100) }));
  const faturado = r2(carros.reduce((a, x) => a + x.recebido, 0));
  // mesmo cálculo do Financeiro (equipeDoMes), para os dois baterem centavo a centavo
  const comissao = r2(fixo ? carros.filter(x => x.ordem_id).length * u.comissao_valor : faturado * u.comissao_valor / 100);
  return { u, carros, faturado, comissao };
}

async function relatorioFuncionarios(env, de, ate) {
  const us = await env.DB.prepare('SELECT id FROM usuarios WHERE empresa_id = ? ORDER BY nome').bind(env.E).all();
  const pagos = await env.DB.prepare(`SELECT colaborador_id, categoria, COALESCE(SUM(valor),0) AS total FROM lancamentos
    WHERE empresa_id = ? AND tipo = 'saida' AND categoria IN ('salario','comissao') AND status = 'pago' AND data BETWEEN ? AND ? GROUP BY colaborador_id, categoria`).bind(env.E, de, ate).all();
  const lista = [];
  for (const { id } of us.results) {
    const c = await comissoesPorCarro(env, id, de, ate);
    const pg = (cat) => r2((pagos.results.find(x => x.colaborador_id === id && x.categoria === cat) || {}).total || 0);
    if (c.u.excluido && !c.carros.length && !pg('salario') && !pg('comissao')) continue;
    lista.push({ id, nome: c.u.nome, excluido: !!c.u.excluido, carros: c.carros.length, faturado: c.faturado, comissao: c.comissao,
      salario: c.u.salario, salario_pago: pg('salario'), comissao_paga: pg('comissao') });
  }
  return json({ de, ate, funcionarios: lista });
}

// Relação de pagamento (tipo holerite) do mês
async function relacaoPagamento(env, id, mes) {
  if (!/^\d{4}-\d{2}$/.test(mes)) throw erro(400, 'Mês inválido.');
  const c = await comissoesPorCarro(env, id, mes + '-01', mes + '-31');
  const pg = await env.DB.prepare(`SELECT id, categoria, valor, data, descricao, forma_pagamento, comprovante_key IS NOT NULL AS tem_comprovante FROM lancamentos
    WHERE empresa_id = ? AND tipo = 'saida' AND categoria IN ('salario','comissao') AND colaborador_id = ? AND referencia = ? ORDER BY data, id`).bind(env.E, id, mes).all();
  const pagoSal = r2(pg.results.filter(x => x.categoria === 'salario').reduce((a, x) => a + x.valor, 0));
  const pagoCom = r2(pg.results.filter(x => x.categoria === 'comissao').reduce((a, x) => a + x.valor, 0));
  const devido = r2(c.u.salario + c.comissao);
  return json({
    mes, funcionario: { id: c.u.id, nome: c.u.nome, salario: c.u.salario, comissao_tipo: c.u.comissao_tipo, comissao_valor: c.u.comissao_valor },
    carros: c.carros, faturado: c.faturado, comissao: c.comissao, salario: c.u.salario, total_devido: devido,
    pagamentos: pg.results, total_pago: r2(pagoSal + pagoCom), saldo: r2(devido - pagoSal - pagoCom)
  });
}

// ---------------- Backup e LGPD ----------------
// Só os dados da própria empresa
async function backup(env) {
  const tabelas = ['servicos', 'clientes', 'veiculos', 'ordens', 'avarias', 'fotos', 'fotos_entrega', 'orcamentos', 'orcamento_itens',
    'produtos', 'movimentos_estoque', 'lancamentos', 'agendamentos'];
  const out = { gerado_em: new Date().toISOString(), aviso: 'Backup dos dados da empresa. As fotos e comprovantes ficam no armazenamento de arquivos (R2); aqui vão os caminhos deles.' };
  out.empresa = await lerEmpresa(env);
  out.config = await env.DB.prepare('SELECT * FROM config WHERE empresa_id = ?').bind(env.E).first();
  out.usuarios = (await env.DB.prepare('SELECT id, nome, login, papel, ativo, excluido, salario, comissao_tipo, comissao_valor, criado_em FROM usuarios WHERE empresa_id = ?').bind(env.E).all()).results;
  for (const t of tabelas) out[t] = (await env.DB.prepare(`SELECT * FROM ${t} WHERE empresa_id = ?`).bind(env.E).all()).results;
  return new Response(JSON.stringify(out, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="backup-${hojeSP().data}.json"` } });
}

async function dadosDoCliente(env, id) {
  const c = await env.DB.prepare('SELECT * FROM clientes WHERE id = ? AND empresa_id = ?').bind(id, env.E).first();
  if (!c) throw erro(404, 'Cliente não encontrado.');
  const [v, o, a, q, l, ag] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM veiculos WHERE cliente_id = ? AND empresa_id = ?').bind(id, env.E),
    env.DB.prepare('SELECT id, status, km, objetos, observacoes, entrada_em, saida_em, checklist, checklist_obs, entrega_confirmada_em FROM ordens WHERE cliente_id = ? AND empresa_id = ?').bind(id, env.E),
    env.DB.prepare('SELECT a.* FROM avarias a JOIN ordens o ON o.id = a.ordem_id WHERE o.cliente_id = ? AND a.empresa_id = ?').bind(id, env.E),
    env.DB.prepare('SELECT * FROM orcamentos WHERE cliente_id = ? AND empresa_id = ?').bind(id, env.E),
    env.DB.prepare("SELECT l.id, l.valor, l.data, l.status, l.forma_pagamento, l.descricao FROM lancamentos l JOIN ordens o ON o.id = l.ordem_id WHERE o.cliente_id = ? AND l.empresa_id = ? AND l.tipo = 'entrada'").bind(id, env.E),
    env.DB.prepare('SELECT id, data, hora, tipo, status, servicos, veiculo_texto, obs FROM agendamentos WHERE cliente_id = ? AND empresa_id = ?').bind(id, env.E)
  ]);
  const dados = { exportado_em: new Date().toISOString(), cliente: c, veiculos: v.results, atendimentos: o.results, avarias: a.results, orcamentos: q.results, pagamentos: l.results, agendamentos: ag.results };
  return new Response(JSON.stringify(dados, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="dados-cliente-${id}.json"` } });
}

// Anonimizar: apaga os dados pessoais e as fotos, mas mantém os valores do financeiro (obrigação contábil)
async function anonimizarCliente(env, id) {
  const E = env.E;
  const c = await env.DB.prepare('SELECT nome FROM clientes WHERE id = ? AND empresa_id = ?').bind(id, E).first();
  if (!c) throw erro(404, 'Cliente não encontrado.');
  const novo = `Cliente anonimizado #${id}`;
  const placas = (await env.DB.prepare("SELECT DISTINCT placa FROM veiculos WHERE cliente_id = ? AND empresa_id = ? AND placa IS NOT NULL AND placa <> ''").bind(id, E).all()).results.map(v => v.placa);
  const fotos = await env.DB.prepare(`SELECT f.arquivo_key FROM fotos f JOIN avarias a ON a.id = f.avaria_id JOIN ordens o ON o.id = a.ordem_id WHERE o.cliente_id = ? AND f.empresa_id = ?
    UNION ALL SELECT fe.arquivo_key FROM fotos_entrega fe JOIN ordens o ON o.id = fe.ordem_id WHERE o.cliente_id = ? AND fe.empresa_id = ?`).bind(id, E, id, E).all();
  if (env.ARQUIVOS) for (const f of fotos.results) await env.ARQUIVOS.delete(f.arquivo_key);
  const ordensDoCliente = 'SELECT id FROM ordens WHERE cliente_id = ? AND empresa_id = ?';
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM fotos WHERE empresa_id = ? AND avaria_id IN (SELECT id FROM avarias WHERE ordem_id IN (${ordensDoCliente}))`).bind(E, id, E),
    env.DB.prepare(`DELETE FROM fotos_entrega WHERE empresa_id = ? AND ordem_id IN (${ordensDoCliente})`).bind(E, id, E),
    env.DB.prepare('UPDATE clientes SET nome = ?, telefone = NULL, email = NULL, observacoes = NULL WHERE id = ? AND empresa_id = ?').bind(novo, id, E),
    env.DB.prepare('UPDATE veiculos SET placa = NULL, cor = NULL WHERE cliente_id = ? AND empresa_id = ?').bind(id, E),
    env.DB.prepare('UPDATE agendamentos SET obs = NULL, veiculo_texto = NULL WHERE cliente_id = ? AND empresa_id = ?').bind(id, E),
    env.DB.prepare('UPDATE ordens SET objetos = NULL, observacoes = NULL, checklist_obs = NULL, entrega_token = NULL WHERE cliente_id = ? AND empresa_id = ?').bind(id, E),
    env.DB.prepare("UPDATE orcamentos SET token = 'anonimizado-' || id WHERE cliente_id = ? AND empresa_id = ?").bind(id, E),
    env.DB.prepare(`UPDATE lancamentos SET descricao = REPLACE(descricao, ?, ?) WHERE empresa_id = ? AND ordem_id IN (${ordensDoCliente})`).bind(c.nome, novo, E, id, E),
    ...placas.map(pl => env.DB.prepare(`UPDATE lancamentos SET descricao = REPLACE(descricao, ?, 'placa removida') WHERE empresa_id = ? AND ordem_id IN (${ordensDoCliente})`).bind(pl, E, id, E))
  ]);
  return json({ ok: true, nome: novo });
}


// ============================================================
// ESQUECI MINHA SENHA (e-mail pelo Resend)
// - resposta sempre igual, exista ou não o usuário (não dá para descobrir quem tem conta)
// - link de uso único, vale 30 minutos; no banco fica só o hash do token
// ============================================================
function origemDoSite(req, env) {
  const permitidas = String(env.ALLOWED_ORIGIN || '').split(',').map(x => x.trim()).filter(Boolean);
  const o = req.headers.get('Origin') || '';
  return permitidas.includes(o) ? o : (permitidas[0] || o);
}

async function esqueciSenha(req, env, ctx, tipo) {
  const b = await corpo(req);
  const resposta = json({ ok: true, mensagem: 'Se o usuário existir e tiver e-mail cadastrado, enviamos um link para redefinir a senha. Ele vale 30 minutos.' });
  const usuario = String(b.usuario || '').trim().toLowerCase();
  if (!usuario) throw erro(400, 'Informe o usuário.');
  let alvo = null, empresaNome = 'Painel do sistema';
  if (tipo === 'super') {
    alvo = await env.DB.prepare('SELECT id, nome, email, ativo FROM superadmins WHERE usuario = ? /*todas-empresas*/').bind(usuario).first();
  } else {
    const codigo = normalizarCodigo(b.codigo);
    const emp = await env.DB.prepare('SELECT id, nome_fantasia, status FROM empresa WHERE codigo = ? /*todas-empresas: recuperar senha*/').bind(codigo).first();
    if (emp && emp.status === 'ativa') {
      alvo = await env.DB.prepare('SELECT id, nome, email, ativo FROM usuarios WHERE usuario = ? AND empresa_id = ? AND excluido = 0').bind(`${emp.id}:${usuario}`, emp.id).first();
      empresaNome = emp.nome_fantasia;
    }
  }
  if (!alvo || !alvo.ativo || !alvo.email) return resposta;

  const agora = Date.now();
  const recentes = await env.DB.prepare('SELECT COUNT(*) AS n FROM redefinicoes_senha WHERE tipo = ? AND alvo_id = ? AND criado_em > ?').bind(tipo, alvo.id, agora - 3600000).first();
  if (recentes.n >= LINKS_SENHA_POR_HORA) return resposta;

  const token = tokenAleatorio().slice(0, 48);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM redefinicoes_senha WHERE expira_em < ?').bind(agora - 86400000),
    env.DB.prepare('INSERT INTO redefinicoes_senha (token_hash, tipo, alvo_id, expira_em, criado_em) VALUES (?, ?, ?, ?, ?)')
      .bind(await sha256hex(token), tipo, alvo.id, agora + LINK_SENHA_MIN * 60000, agora)
  ]);
  const link = `${origemDoSite(req, env)}/redefinir.html?t=${token}`;
  const envio = enviarEmailSenha(env, { para: alvo.email, nome: alvo.nome, empresa: empresaNome, link });
  // envia em segundo plano: a resposta sai no mesmo tempo, com ou sem usuário
  if (ctx && ctx.waitUntil) ctx.waitUntil(envio.catch(e => console.error('Resend', e))); else await envio.catch(e => console.error('Resend', e));
  return resposta;
}

async function enviarEmailSenha(env, { para, nome, empresa, link }) {
  if (!env.RESEND_API_KEY || !env.EMAIL_REMETENTE) throw new Error('RESEND_API_KEY ou EMAIL_REMETENTE não configurados no Worker.');
  const esc = (t) => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const remetente = `${String(empresa).replace(/[<>"\r\n]/g, '').slice(0, 60)} <${env.EMAIL_REMETENTE}>`;
  const primeiro = String(nome).split(' ')[0];
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;color:#14161B">
    <h2 style="margin:0 0 12px">Redefinir sua senha</h2>
    <p>Olá, ${esc(primeiro)}! Recebemos um pedido para redefinir a sua senha em <b>${esc(empresa)}</b>.</p>
    <p style="margin:24px 0"><a href="${esc(link)}" style="background:#0EA5E9;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:bold">Criar senha nova</a></p>
    <p style="font-size:13px;color:#5B6270">O link vale ${LINK_SENHA_MIN} minutos e só pode ser usado uma vez. Se não foi você que pediu, ignore este e-mail: a sua senha continua a mesma.</p>
    <p style="font-size:12px;color:#8A92A3;word-break:break-all">Se o botão não abrir, copie este endereço: ${esc(link)}</p></div>`;
  const texto = `Olá, ${primeiro}! Recebemos um pedido para redefinir a sua senha em ${empresa}.\n\nCrie a senha nova neste link (vale ${LINK_SENHA_MIN} minutos e só funciona uma vez):\n${link}\n\nSe não foi você que pediu, ignore este e-mail.`;
  const r = await fetch(env.RESEND_URL || 'https://api.resend.com/emails', { // RESEND_URL só existe nos testes locais
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: remetente, to: [para], subject: `Redefinir senha · ${String(empresa).slice(0, 60)}`, html, text: texto })
  });
  if (!r.ok) throw new Error(`Resend respondeu ${r.status}: ${(await r.text()).slice(0, 300)}`);
}

async function linkValido(env, token) {
  const l = await env.DB.prepare('SELECT * FROM redefinicoes_senha WHERE token_hash = ?').bind(await sha256hex(token)).first();
  if (!l || l.usado_em || l.expira_em < Date.now()) throw erro(410, 'Este link expirou ou já foi usado. Peça um novo em "Esqueci minha senha".');
  return l;
}

async function conferirLinkSenha(env, token) {
  const l = await linkValido(env, token);
  const alvo = l.tipo === 'super'
    ? await env.DB.prepare('SELECT nome FROM superadmins WHERE id = ? /*todas-empresas: o token define*/').bind(l.alvo_id).first()
    : await env.DB.prepare('SELECT u.nome, e.codigo FROM usuarios u JOIN empresa e ON e.id = u.empresa_id WHERE u.id = ? /*todas-empresas: o token define*/').bind(l.alvo_id).first();
  if (!alvo) throw erro(410, 'Este link não vale mais.');
  return json({ ok: true, tipo: l.tipo, nome: String(alvo.nome).split(' ')[0], codigo: alvo.codigo || null });
}

async function redefinirSenha(req, env) {
  const b = await corpo(req);
  const token = String(b.token || '');
  if (!/^[a-f0-9]{48}$/.test(token)) throw erro(400, 'Link inválido.');
  validarSenha(b.senha);
  const l = await linkValido(env, token);
  const hash = await gerarHash(b.senha);
  const ops = [env.DB.prepare('UPDATE redefinicoes_senha SET usado_em = ? WHERE token_hash = ? AND usado_em IS NULL').bind(Date.now(), l.token_hash)];
  let destino = 'admin.html';
  if (l.tipo === 'super') {
    const s = await env.DB.prepare('SELECT usuario FROM superadmins WHERE id = ? /*todas-empresas: o token define*/').bind(l.alvo_id).first();
    if (!s) throw erro(410, 'Este link não vale mais.');
    ops.push(env.DB.prepare('UPDATE superadmins SET senha_hash = ? WHERE id = ? /*todas-empresas: o token define*/').bind(hash, l.alvo_id),
      env.DB.prepare('DELETE FROM sessoes_super WHERE super_id = ?').bind(l.alvo_id),
      env.DB.prepare('DELETE FROM tentativas_login WHERE usuario = ?').bind(`#super:${s.usuario}`));
  } else {
    const u = await env.DB.prepare('SELECT u.id, u.empresa_id, u.login, e.codigo FROM usuarios u JOIN empresa e ON e.id = u.empresa_id WHERE u.id = ? /*todas-empresas: o token define*/').bind(l.alvo_id).first();
    if (!u) throw erro(410, 'Este link não vale mais.');
    ops.push(env.DB.prepare('UPDATE usuarios SET senha_hash = ? WHERE id = ? AND empresa_id = ?').bind(hash, u.id, u.empresa_id),
      env.DB.prepare('DELETE FROM sessoes WHERE usuario_id = ?').bind(u.id),
      env.DB.prepare('DELETE FROM tentativas_login WHERE usuario = ?').bind(`${u.codigo}:${u.login}`));
    destino = `index.html?e=${encodeURIComponent(u.codigo)}`;
  }
  const r = await env.DB.batch(ops);
  if (!r[0].meta.changes) throw erro(410, 'Este link já foi usado.');
  return json({ ok: true, destino });
}

// ---------------- Senhas e tokens ----------------
async function gerarHash(senha) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await pbkdf2(senha, salt, PBKDF2_ITER);
  return `pbkdf2$${PBKDF2_ITER}$${b64(salt)}$${b64(bits)}`;
}

async function verificarSenha(senha, guardado) {
  const [alg, iter, saltB64, hashB64] = String(guardado).split('$');
  if (alg !== 'pbkdf2') return false;
  const bits = await pbkdf2(senha, deB64(saltB64), Number(iter));
  return iguais(b64(bits), hashB64);
}

async function pbkdf2(senha, salt, iter) {
  const chave = await crypto.subtle.importKey('raw', new TextEncoder().encode(senha), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, chave, 256));
}

function tokenAleatorio() {
  return [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join('');
}

async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join('');
}

function iguais(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const b64 = (u8) => btoa(String.fromCharCode(...u8));
const deB64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

// ---------------- Utilitários ----------------
function validarUsuario(v) {
  const u = String(v || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(u)) throw erro(400, 'Usuário deve ter 3 a 30 caracteres: letras, números, ponto, hífen ou _.');
  return u;
}

function validarEmail(v) {
  const e = String(v || '').trim().toLowerCase();
  if (!e) return null;
  if (e.length > 120 || !/^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/.test(e)) throw erro(400, 'E-mail inválido.');
  return e;
}

function validarSenha(v) {
  if (typeof v !== 'string' || v.length < 8) throw erro(400, 'A senha precisa ter pelo menos 8 caracteres.');
  if (v.length > 128) throw erro(400, 'Senha longa demais.');
}

function texto(v, max, nome) {
  const s = String(v ?? '').trim();
  if (!s) throw erro(400, `${nome} é obrigatório.`);
  if (s.length > max) throw erro(400, `${nome} muito longo.`);
  return s;
}

function publico(u) {
  return { id: u.id, nome: u.nome, usuario: u.login, papel: u.papel };
}

async function corpo(req) {
  try { return await req.json(); } catch { throw erro(400, 'Dados inválidos.'); }
}

function erro(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function json(dados, status = 200) {
  return new Response(JSON.stringify(dados), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function corsHeaders(req, env) {
  const origem = req.headers.get('Origin') || '';
  const permitidas = String(env.ALLOWED_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
  // aceita também os endereços de pré-visualização do Pages (xxxx.auto-estetica.pages.dev)
  const ok = !permitidas.length || permitidas.some(p => origem === p || (p.endsWith('.pages.dev') && origem.endsWith('.' + p.replace(/^https?:\/\//, ''))));
  return {
    'Access-Control-Allow-Origin': ok ? (origem || '*') : permitidas[0],
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}
