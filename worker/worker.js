// ============================================================
// Auto Estética — API (Cloudflare Worker) — etapa 2
// Login, empresa, colaboradores, serviços/promoções, clientes/veículos,
// entrada de veículo com avarias e fotos, pátio, orçamentos e estoque.
// Vínculos (Settings > Bindings):
//   DB        -> banco D1 "auto-estetica-db"            (obrigatório)
//   ARQUIVOS  -> bucket R2 "auto-estetica-arquivos"     (para a logo)
// Variáveis (Settings > Variables and Secrets):
//   ALLOWED_ORIGIN    -> endereço do site (ex.: https://auto-estetica.pages.dev)
//   CHAVE_INSTALACAO  -> (Secret) senha usada só no primeiro acesso
// ============================================================

const MAX_TENTATIVAS = 5;      // erros de senha antes de bloquear
const BLOQUEIO_MIN = 15;       // minutos de bloqueio
const SESSAO_DIAS = 7;         // validade do login
const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const PBKDF2_ITER = 100000;    // máximo aceito pelo Workers

const CAMPOS_EMPRESA = [
  'nome_fantasia', 'razao_social', 'documento', 'inscricao_municipal', 'whatsapp',
  'instagram', 'endereco', 'horario', 'chave_pix', 'rodape_orcamento', 'cor_principal', 'email_privacidade'
];

export default {
  async fetch(req, env) {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res;
    try {
      if (!env.DB) throw erro(500, 'Banco D1 não vinculado ao Worker (binding DB).');
      res = await rotear(req, env);
    } catch (e) {
      if (e && e.status) {
        res = json({ erro: e.message }, e.status);
      } else if (String(e && e.message).includes('no such table') || String(e && e.message).includes('no such column')) {
        console.error(e);
        res = json({ erro: 'Banco de dados desatualizado: rode o arquivo banco/schema.sql no Console do D1.' }, 500);
      } else {
        console.error(e);
        res = json({ erro: 'Erro interno no servidor.' }, 500);
      }
    }
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  }
};

// ---------------- Rotas ----------------
async function rotear(req, env) {
  const url = new URL(req.url);
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const m = req.method;

  if (p === '/api/status' && m === 'GET') return status(env);
  if (p === '/api/setup' && m === 'POST') return setup(req, env);
  if (p === '/api/login' && m === 'POST') return login(req, env);
  if (p.startsWith('/api/arquivos/') && m === 'GET') return arquivo(p, env);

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
  const r = await rotasGestao(req, env, eu, p, m);
  if (r) return r;

  if (p === '/api/logout' && m === 'POST') return logout(eu, env);
  if (p === '/api/me' && m === 'GET') return json({ usuario: publico(eu), empresa: await lerEmpresa(env) });

  if (p === '/api/empresa' && m === 'GET') return json(await lerEmpresa(env));
  if (p === '/api/empresa' && m === 'PUT') { exigirAdmin(eu); return salvarEmpresa(req, env); }
  if (p === '/api/empresa/logo' && m === 'POST') { exigirAdmin(eu); return enviarLogo(req, env); }
  if (p === '/api/empresa/logo' && m === 'DELETE') { exigirAdmin(eu); return removerLogo(env); }

  if (p === '/api/usuarios' && m === 'GET') { exigirAdmin(eu); return listarUsuarios(env); }
  if (p === '/api/usuarios' && m === 'POST') { exigirAdmin(eu); return criarUsuario(req, env); }
  const mx = p.match(/^\/api\/usuarios\/(\d+)$/);
  if (mx && m === 'DELETE') { exigirAdmin(eu); return excluirUsuario(env, eu, Number(mx[1])); }
  const mu = p.match(/^\/api\/usuarios\/(\d+)$/);
  if (mu && m === 'PUT') { exigirAdmin(eu); return editarUsuario(req, env, eu, Number(mu[1])); }

  throw erro(404, 'Rota não encontrada.');
}

// ---------------- Instalação / status ----------------
async function status(env) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM usuarios WHERE papel = 'admin'").first();
  const e = await lerEmpresa(env);
  return json({
    configurado: r.n > 0,
    empresa: { nome_fantasia: e.nome_fantasia, cor_principal: e.cor_principal, logo_key: e.logo_key, razao_social: e.razao_social,
      documento: e.documento, endereco: e.endereco, whatsapp: e.whatsapp, email_privacidade: e.email_privacidade }
  });
}

async function setup(req, env) {
  const b = await corpo(req);
  if (!env.CHAVE_INSTALACAO) throw erro(500, 'Configure o secret CHAVE_INSTALACAO no Worker antes do primeiro acesso.');
  if (!iguais(String(b.chave || ''), env.CHAVE_INSTALACAO)) throw erro(403, 'Chave de instalação incorreta.');
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM usuarios').first();
  if (r.n > 0) throw erro(409, 'O sistema já foi configurado.');

  const nome = texto(b.nome, 80, 'Nome');
  const usuario = validarUsuario(b.usuario);
  validarSenha(b.senha);
  const empresaNome = texto(b.empresa_nome, 80, 'Nome da empresa');

  await env.DB.batch([
    env.DB.prepare("UPDATE empresa SET nome_fantasia = ?, atualizado_em = datetime('now') WHERE id = 1").bind(empresaNome),
    env.DB.prepare("INSERT INTO usuarios (nome, usuario, senha_hash, papel) VALUES (?, ?, ?, 'admin')")
      .bind(nome, usuario, await gerarHash(b.senha))
  ]);
  return json({ ok: true }, 201);
}

// ---------------- Login / sessão ----------------
async function login(req, env) {
  const b = await corpo(req);
  const usuario = String(b.usuario || '').trim().toLowerCase();
  const senha = String(b.senha || '');
  if (!usuario || !senha) throw erro(400, 'Informe usuário e senha.');

  const agora = Date.now();
  const t = await env.DB.prepare('SELECT falhas, bloqueado_ate FROM tentativas_login WHERE usuario = ?').bind(usuario).first();
  if (t && t.bloqueado_ate > agora) {
    const min = Math.ceil((t.bloqueado_ate - agora) / 60000);
    throw erro(429, `Muitas tentativas. Tente novamente em ${min} minuto(s).`);
  }

  const u = await env.DB.prepare('SELECT * FROM usuarios WHERE usuario = ?').bind(usuario).first();
  // mesmo sem usuário, calcula um hash para não revelar quem existe pelo tempo de resposta
  const ok = u ? await verificarSenha(senha, u.senha_hash) : (await gerarHash(senha), false);

  if (!ok || !u.ativo) {
    const anteriores = t && t.bloqueado_ate === 0 ? t.falhas : 0;
    const falhas = anteriores + 1;
    const bloqueia = falhas >= MAX_TENTATIVAS;
    await env.DB.prepare(
      `INSERT INTO tentativas_login (usuario, falhas, bloqueado_ate) VALUES (?, ?, ?)
       ON CONFLICT(usuario) DO UPDATE SET falhas = excluded.falhas, bloqueado_ate = excluded.bloqueado_ate`
    ).bind(usuario, bloqueia ? 0 : falhas, bloqueia ? agora + BLOQUEIO_MIN * 60000 : 0).run();
    if (bloqueia) throw erro(429, `Muitas tentativas. Login bloqueado por ${BLOQUEIO_MIN} minutos.`);
    if (ok && !u.ativo) throw erro(403, 'Usuário desativado. Fale com o administrador.');
    throw erro(401, `Usuário ou senha inválidos. Restam ${MAX_TENTATIVAS - falhas} tentativa(s).`);
  }

  const token = tokenAleatorio();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM tentativas_login WHERE usuario = ?').bind(usuario),
    env.DB.prepare('DELETE FROM sessoes WHERE expira_em < ?').bind(agora),
    env.DB.prepare('INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES (?, ?, ?)')
      .bind(await sha256hex(token), u.id, agora + SESSAO_DIAS * 86400000)
  ]);
  return json({ token, usuario: publico(u) });
}

async function logout(eu, env) {
  await env.DB.prepare('DELETE FROM sessoes WHERE token_hash = ?').bind(eu.token_hash).run();
  return json({ ok: true });
}

async function autenticar(req, env) {
  const h = req.headers.get('Authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!token) throw erro(401, 'Faça login para continuar.');
  const th = await sha256hex(token);
  const s = await env.DB.prepare(
    `SELECT u.id, u.nome, u.usuario, u.papel, u.ativo, s.expira_em
     FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id WHERE s.token_hash = ?`
  ).bind(th).first();
  if (!s || s.expira_em < Date.now() || !s.ativo) throw erro(401, 'Sessão expirada. Faça login novamente.');
  return { ...s, token_hash: th };
}

function exigirAdmin(eu) {
  if (eu.papel !== 'admin') throw erro(403, 'Apenas o administrador pode fazer isso.');
}

// ---------------- Empresa ----------------
async function lerEmpresa(env) {
  return await env.DB.prepare('SELECT * FROM empresa WHERE id = 1').first();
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
  await env.DB.prepare(`UPDATE empresa SET ${sets.join(', ')}, atualizado_em = datetime('now') WHERE id = 1`).bind(...vals).run();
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
  const key = `empresa/logo-${Date.now()}.${tipos[tipo]}`;
  await env.ARQUIVOS.put(key, dados, { httpMetadata: { contentType: tipo } });
  await env.DB.prepare("UPDATE empresa SET logo_key = ?, atualizado_em = datetime('now') WHERE id = 1").bind(key).run();
  if (atual.logo_key) await env.ARQUIVOS.delete(atual.logo_key);
  return json(await lerEmpresa(env));
}

async function removerLogo(env) {
  const atual = await lerEmpresa(env);
  if (atual.logo_key && env.ARQUIVOS) await env.ARQUIVOS.delete(atual.logo_key);
  await env.DB.prepare("UPDATE empresa SET logo_key = NULL, atualizado_em = datetime('now') WHERE id = 1").run();
  return json(await lerEmpresa(env));
}

async function arquivo(p, env) {
  if (!env.ARQUIVOS) throw erro(404, 'Arquivo não encontrado.');
  const key = decodeURIComponent(p.slice('/api/arquivos/'.length));
  // por enquanto só a pasta da empresa (logo) é pública
  if (!key.startsWith('empresa/') || key.includes('..')) throw erro(404, 'Arquivo não encontrado.');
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

// ---------------- Usuários ----------------
async function listarUsuarios(env) {
  const r = await env.DB.prepare('SELECT id, nome, usuario, papel, ativo, criado_em, salario, comissao_tipo, comissao_valor FROM usuarios WHERE excluido = 0 ORDER BY ativo DESC, nome').all();
  return json(r.results);
}

async function criarUsuario(req, env) {
  const b = await corpo(req);
  const nome = texto(b.nome, 80, 'Nome');
  const usuario = validarUsuario(b.usuario);
  validarSenha(b.senha);
  const papel = b.papel === 'admin' ? 'admin' : 'colaborador';
  const pg = dadosPagamento(b);
  try {
    await env.DB.prepare('INSERT INTO usuarios (nome, usuario, senha_hash, papel, salario, comissao_tipo, comissao_valor) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(nome, usuario, await gerarHash(b.senha), papel, pg.salario, pg.comissao_tipo, pg.comissao_valor).run();
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw erro(409, 'Já existe alguém com esse usuário.');
    throw e;
  }
  return listarUsuarios(env);
}

async function editarUsuario(req, env, eu, id) {
  const b = await corpo(req);
  const alvo = await env.DB.prepare('SELECT * FROM usuarios WHERE id = ?').bind(id).first();
  if (!alvo) throw erro(404, 'Usuário não encontrado.');
  const proprio = alvo.id === eu.id;

  const sets = [], vals = [];
  let derrubarSessoes = false;
  if ('nome' in b) { sets.push('nome = ?'); vals.push(texto(b.nome, 80, 'Nome')); }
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

  const ops = [env.DB.prepare(`UPDATE usuarios SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id)];
  if (derrubarSessoes) ops.push(env.DB.prepare('DELETE FROM sessoes WHERE usuario_id = ?').bind(id));
  if (b.senha) ops.push(env.DB.prepare('DELETE FROM tentativas_login WHERE usuario = ?').bind(alvo.usuario));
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
  const u = await env.DB.prepare('SELECT usuario FROM usuarios WHERE id = ? AND excluido = 0').bind(id).first();
  if (!u) throw erro(404, 'Usuário não encontrado.');
  await env.DB.batch([
    env.DB.prepare("UPDATE usuarios SET excluido = 1, ativo = 0, usuario = ? WHERE id = ?").bind(`${u.usuario}#excluido${id}`, id),
    env.DB.prepare('DELETE FROM sessoes WHERE usuario_id = ?').bind(id)
  ]);
  return listarUsuarios(env);
}

// ============================================================
// ETAPA 2 — operação do lava-car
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
    const r = await env.DB.prepare('DELETE FROM servicos WHERE id = ?').bind(Number(x[1])).run();
    if (!r.meta.changes) throw erro(404, 'Serviço não encontrado.');
    return listarServicos(env);
  }
  if ((x = p.match(/^\/api\/servicos\/(\d+)\/ativo$/)) && m === 'POST') {
    exigirAdmin(eu);
    const b = await corpo(req);
    const r = await env.DB.prepare('UPDATE servicos SET ativo = ? WHERE id = ?').bind(b.ativo ? 1 : 0, Number(x[1])).run();
    if (!r.meta.changes) throw erro(404, 'Serviço não encontrado.');
    return listarServicos(env);
  }

  // Colaboradores (lista simples para selects)
  if (p === '/api/colaboradores' && m === 'GET') {
    const r = await env.DB.prepare('SELECT id, nome FROM usuarios WHERE ativo = 1 AND excluido = 0 ORDER BY nome').all();
    return json(r.results);
  }

  // Clientes e veículos
  if (p === '/api/clientes' && m === 'GET') return listarClientes(env, new URL(req.url).searchParams.get('q') || '');
  if (p === '/api/clientes' && m === 'POST') return salvarCliente(req, env, null);
  if ((x = p.match(/^\/api\/clientes\/(\d+)$/))) {
    if (m === 'DELETE') { exigirAdmin(eu); return excluirCliente(env, Number(x[1])); }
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
    await env.DB.prepare("UPDATE orcamentos SET status = 'enviado' WHERE id = ? AND status = 'rascunho'").bind(Number(x[1])).run();
    return json(await detalheOrcamento(env, 'o.id = ?', Number(x[1])));
  }

  // Estoque
  if (p === '/api/produtos' && m === 'GET') return listarProdutos(env);
  if (p === '/api/produtos' && m === 'POST') { exigirAdmin(eu); return salvarProduto(req, env, null); }
  if ((x = p.match(/^\/api\/produtos\/(\d+)$/)) && m === 'PUT') { exigirAdmin(eu); return salvarProduto(req, env, Number(x[1])); }
  if ((x = p.match(/^\/api\/produtos\/(\d+)\/movimentos$/)) && m === 'POST') return movimentarEstoque(req, env, eu, Number(x[1]));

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
  const c = await env.DB.prepare('SELECT * FROM config WHERE id = 1').first();
  let lista = null;
  try { lista = c.checklist_padrao ? JSON.parse(c.checklist_padrao) : null; } catch { lista = null; }
  return { ...c, checklist_padrao: Array.isArray(lista) && lista.length ? lista : CHECKLIST_PADRAO };
}

async function salvarConfig(req, env) {
  const b = await corpo(req);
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
  await env.DB.prepare(`UPDATE config SET ${sets.join(', ')} WHERE id = 1`).bind(...vals).run();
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
  const r = await env.DB.prepare('SELECT * FROM servicos ORDER BY ativo DESC, nome').all();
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
       promo_ativa = ?, promo_percentual = ?, promo_inicio = ?, promo_fim = ?, promo_dias = ?, promo_rotulo = ? WHERE id = ?`
    ).bind(...vals, id).run();
    if (!r.meta.changes) throw erro(404, 'Serviço não encontrado.');
  } else {
    await env.DB.prepare(
      `INSERT INTO servicos (nome, descricao, duracao_min, preco_p, preco_m, preco_g, ativo, promo_ativa, promo_percentual,
       promo_inicio, promo_fim, promo_dias, promo_rotulo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(...vals).run();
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
      `SELECT DISTINCT c.id, c.nome, c.telefone FROM clientes c LEFT JOIN veiculos v ON v.cliente_id = c.id
       WHERE c.nome LIKE ? OR v.placa LIKE ? OR (? <> '' AND REPLACE(REPLACE(REPLACE(REPLACE(c.telefone,'(',''),')',''),'-',''),' ','') LIKE ?)
       ORDER BY c.nome LIMIT 50`
    ).bind(like, placa, fone, `%${fone}%`).all();
  } else {
    r = await env.DB.prepare('SELECT id, nome, telefone FROM clientes ORDER BY id DESC LIMIT 50').all();
  }
  const ids = r.results.map(c => c.id);
  const veic = ids.length
    ? (await env.DB.prepare(`SELECT * FROM veiculos WHERE cliente_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results
    : [];
  return json(r.results.map(c => ({ ...c, veiculos: veic.filter(v => v.cliente_id === c.id) })));
}

async function detalheCliente(env, id) {
  const c = await env.DB.prepare('SELECT * FROM clientes WHERE id = ?').bind(id).first();
  if (!c) throw erro(404, 'Cliente não encontrado.');
  const v = await env.DB.prepare('SELECT * FROM veiculos WHERE cliente_id = ? ORDER BY id').bind(id).all();
  const o = await env.DB.prepare(
    `SELECT o.id, o.status, o.entrada_em, v.modelo, v.placa FROM ordens o JOIN veiculos v ON v.id = o.veiculo_id
     WHERE o.cliente_id = ? ORDER BY o.id DESC LIMIT 20`
  ).bind(id).all();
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
    const r = await env.DB.prepare('UPDATE clientes SET nome = ?, telefone = ?, email = ?, observacoes = ? WHERE id = ?').bind(...vals, id).run();
    if (!r.meta.changes) throw erro(404, 'Cliente não encontrado.');
  } else {
    const r = await env.DB.prepare('INSERT INTO clientes (nome, telefone, email, observacoes) VALUES (?, ?, ?, ?)').bind(...vals).run();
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
      'SELECT v.id, c.nome FROM veiculos v JOIN clientes c ON c.id = v.cliente_id WHERE v.placa = ? AND v.id <> ?'
    ).bind(placa, id || 0).first();
    if (dup) throw erro(409, `A placa ${placa} já está cadastrada para ${dup.nome}. Busque esse cliente em vez de cadastrar de novo.`);
  }
  if (id) {
    const v = await env.DB.prepare('SELECT cliente_id FROM veiculos WHERE id = ?').bind(id).first();
    if (!v) throw erro(404, 'Veículo não encontrado.');
    await env.DB.prepare('UPDATE veiculos SET marca = ?, modelo = ?, ano = ?, placa = ?, cor = ?, porte = ?, carroceria = ? WHERE id = ?').bind(...vals, id).run();
    return detalheCliente(env, v.cliente_id);
  }
  const c = await env.DB.prepare('SELECT id FROM clientes WHERE id = ?').bind(clienteId).first();
  if (!c) throw erro(404, 'Cliente não encontrado.');
  await env.DB.prepare('INSERT INTO veiculos (cliente_id, marca, modelo, ano, placa, cor, porte, carroceria) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(clienteId, ...vals).run();
  return detalheCliente(env, clienteId);
}

// ---------------- Ordens / pátio ----------------
const SQL_ORDEM = `SELECT o.*, c.nome AS cliente_nome, c.telefone AS cliente_telefone,
  v.marca, v.modelo, v.ano, v.placa, v.cor, v.porte, v.carroceria, u.nome AS colaborador_nome,
  (SELECT COUNT(*) FROM avarias a WHERE a.ordem_id = o.id) AS qtd_avarias,
  (SELECT COALESCE(SUM(l.valor), 0) FROM lancamentos l WHERE l.ordem_id = o.id AND l.tipo = 'entrada' AND l.status = 'pago') AS recebido,
  (SELECT COALESCE(SUM(l.valor), 0) FROM lancamentos l WHERE l.ordem_id = o.id AND l.tipo = 'entrada' AND l.status = 'pendente') AS a_receber
  FROM ordens o JOIN clientes c ON c.id = o.cliente_id JOIN veiculos v ON v.id = o.veiculo_id
  LEFT JOIN usuarios u ON u.id = o.colaborador_id`;

async function listarOrdens(env, status) {
  let r;
  if (status === 'abertas') {
    r = await env.DB.prepare(`${SQL_ORDEM} WHERE o.status IN ('fila','execucao','pronto') ORDER BY o.id`).all();
  } else if (STATUS_ORDEM.includes(status)) {
    r = await env.DB.prepare(`${SQL_ORDEM} WHERE o.status = ? ORDER BY o.id DESC LIMIT 100`).bind(status).all();
  } else {
    r = await env.DB.prepare(`${SQL_ORDEM} ORDER BY o.id DESC LIMIT 100`).all();
  }
  return json(r.results);
}

async function detalheOrdem(env, id) {
  const o = await env.DB.prepare(`${SQL_ORDEM} WHERE o.id = ?`).bind(id).first();
  if (!o) throw erro(404, 'Entrada não encontrada.');
  const av = await env.DB.prepare('SELECT * FROM avarias WHERE ordem_id = ? ORDER BY id').bind(id).all();
  const fotos = await env.DB.prepare(
    'SELECT f.id, f.avaria_id FROM fotos f JOIN avarias a ON a.id = f.avaria_id WHERE a.ordem_id = ? ORDER BY f.id'
  ).bind(id).all();
  const orc = await env.DB.prepare('SELECT id, status, total, criado_em FROM orcamentos WHERE ordem_id = ? ORDER BY id DESC').bind(id).all();
  const pag = await env.DB.prepare(`SELECT id, valor, forma_pagamento, data, descricao, status, parcela, comprovante_key IS NOT NULL AS tem_comprovante
    FROM lancamentos WHERE ordem_id = ? AND tipo = 'entrada' ORDER BY status = 'pendente', data, id`).bind(id).all();
  const aprovado = orc.results.find(x => x.status === 'aprovado');
  const fe = await env.DB.prepare('SELECT id FROM fotos_entrega WHERE ordem_id = ? ORDER BY id').bind(id).all();
  let checklist = null;
  try { checklist = o.checklist ? JSON.parse(o.checklist) : null; } catch { checklist = null; }
  let sugerido = null;
  if (!checklist) {
    const servicos = aprovado ? (await env.DB.prepare('SELECT nome FROM orcamento_itens WHERE orcamento_id = ? ORDER BY id').bind(aprovado.id).all()).results.map(i => 'Serviço realizado: ' + i.nome) : [];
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
  const v = await env.DB.prepare('SELECT id, cliente_id FROM veiculos WHERE id = ?').bind(Number(b.veiculo_id)).first();
  if (!v) throw erro(400, 'Escolha o veículo.');
  const colab = b.colaborador_id ? Number(b.colaborador_id) : null;
  const r = await env.DB.prepare(
    'INSERT INTO ordens (cliente_id, veiculo_id, colaborador_id, km, objetos, observacoes, criado_por) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).bind(
    v.cliente_id, v.id, colab,
    String(b.km || '').trim().slice(0, 20) || null,
    String(b.objetos || '').trim().slice(0, 300) || null,
    String(b.observacoes || '').trim().slice(0, 500) || null,
    eu.id
  ).run();
  const ordemId = r.meta.last_row_id;
  const avarias = Array.isArray(b.avarias) ? b.avarias.slice(0, 60) : [];
  const criadas = [];
  for (const a of avarias) {
    const ra = await env.DB.prepare('INSERT INTO avarias (ordem_id, peca, descricao) VALUES (?, ?, ?)')
      .bind(ordemId, texto(a.peca, 60, 'Peça'), String(a.descricao || '').trim().slice(0, 200) || null).run();
    criadas.push({ ref: a.ref ?? null, id: ra.meta.last_row_id });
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
  if ('colaborador_id' in b) { sets.push('colaborador_id = ?'); vals.push(b.colaborador_id ? Number(b.colaborador_id) : null); }
  if ('valor_combinado' in b) {
    const v = b.valor_combinado === '' || b.valor_combinado == null ? null : r2(Number(b.valor_combinado));
    if (v !== null && (!Number.isFinite(v) || v < 0 || v > 1e6)) throw erro(400, 'Valor total inválido.');
    sets.push('valor_combinado = ?'); vals.push(v);
  }
  for (const c of ['km', 'objetos', 'observacoes']) {
    if (c in b) { sets.push(`${c} = ?`); vals.push(String(b[c] || '').trim().slice(0, 500) || null); }
  }
  if (!sets.length) throw erro(400, 'Nada para salvar.');
  const r = await env.DB.prepare(`UPDATE ordens SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
  if (!r.meta.changes) throw erro(404, 'Entrada não encontrada.');
  return json(await detalheOrdem(env, id));
}

async function criarAvaria(req, env, ordemId) {
  const b = await corpo(req);
  const o = await env.DB.prepare('SELECT id FROM ordens WHERE id = ?').bind(ordemId).first();
  if (!o) throw erro(404, 'Entrada não encontrada.');
  const r = await env.DB.prepare('INSERT INTO avarias (ordem_id, peca, descricao) VALUES (?, ?, ?)')
    .bind(ordemId, texto(b.peca, 60, 'Peça'), String(b.descricao || '').trim().slice(0, 200) || null).run();
  return json({ id: r.meta.last_row_id, ordem: await detalheOrdem(env, ordemId) }, 201);
}

async function excluirAvaria(env, id) {
  const a = await env.DB.prepare('SELECT ordem_id FROM avarias WHERE id = ?').bind(id).first();
  if (!a) throw erro(404, 'Avaria não encontrada.');
  const fotos = await env.DB.prepare('SELECT arquivo_key FROM fotos WHERE avaria_id = ?').bind(id).all();
  if (env.ARQUIVOS) for (const f of fotos.results) await env.ARQUIVOS.delete(f.arquivo_key);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM fotos WHERE avaria_id = ?').bind(id),
    env.DB.prepare('DELETE FROM avarias WHERE id = ?').bind(id)
  ]);
  return json(await detalheOrdem(env, a.ordem_id));
}

async function enviarFoto(req, env, avariaId) {
  if (!env.ARQUIVOS) throw erro(500, 'Bucket R2 não vinculado ao Worker (binding ARQUIVOS).');
  const a = await env.DB.prepare('SELECT ordem_id FROM avarias WHERE id = ?').bind(avariaId).first();
  if (!a) throw erro(404, 'Avaria não encontrada.');
  const tipos = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  const tipo = (req.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!tipos[tipo]) throw erro(400, 'Envie a foto em JPG, PNG ou WEBP.');
  const dados = await req.arrayBuffer();
  if (!dados.byteLength) throw erro(400, 'Arquivo vazio.');
  if (dados.byteLength > FOTO_MAX_BYTES) throw erro(400, 'Foto maior que 5 MB.');
  const key = `fotos/ordem-${a.ordem_id}/${tokenAleatorio().slice(0, 16)}.${tipos[tipo]}`;
  await env.ARQUIVOS.put(key, dados, { httpMetadata: { contentType: tipo } });
  const r = await env.DB.prepare('INSERT INTO fotos (avaria_id, arquivo_key) VALUES (?, ?)').bind(avariaId, key).run();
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
  const f = await env.DB.prepare('SELECT arquivo_key FROM fotos WHERE id = ?').bind(id).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  return respostaArquivo(env, f.arquivo_key);
}

async function excluirFoto(env, id) {
  const f = await env.DB.prepare('SELECT arquivo_key FROM fotos WHERE id = ?').bind(id).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  if (env.ARQUIVOS) await env.ARQUIVOS.delete(f.arquivo_key);
  await env.DB.prepare('DELETE FROM fotos WHERE id = ?').bind(id).run();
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
    ? (await env.DB.prepare(`SELECT * FROM servicos WHERE ativo = 1 AND id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results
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
    env.DB.prepare('INSERT INTO orcamento_itens (orcamento_id, servico_id, nome, preco_cheio, preco_tabela, preco_final, promo, justificativa) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, i.servico_id, i.nome, i.preco_cheio, i.preco_tabela, i.preco_final, i.promo, i.justificativa));
}

async function criarOrcamento(req, env, eu) {
  const b = await corpo(req);
  const v = await env.DB.prepare('SELECT * FROM veiculos WHERE id = ?').bind(Number(b.veiculo_id)).first();
  if (!v) throw erro(400, 'Escolha o veículo.');
  let ordemId = null;
  if (b.ordem_id) {
    const o = await env.DB.prepare('SELECT id, veiculo_id FROM ordens WHERE id = ?').bind(Number(b.ordem_id)).first();
    if (!o || o.veiculo_id !== v.id) throw erro(400, 'Entrada não corresponde ao veículo.');
    ordemId = o.id;
  }
  const c = await calcularOrcamento(env, eu, { ...b, porte: v.porte });
  const token = tokenAleatorio().slice(0, 48);
  const r = await env.DB.prepare(
    `INSERT INTO orcamentos (token, cliente_id, veiculo_id, ordem_id, porte, forma_pagamento, subtotal, desconto_promo,
     desconto_pagamento, desconto_extra_pct, desconto_extra, total, validade, criado_por)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(token, v.cliente_id, v.id, ordemId, c.porte, c.forma_pagamento, c.subtotal, c.desconto_promo,
    c.desconto_pagamento, c.desconto_extra_pct, c.desconto_extra, c.total, c.validade, eu.id).run();
  const id = r.meta.last_row_id;
  await env.DB.batch(inserirItens(env, id, c.itens));
  return json(await detalheOrcamento(env, 'o.id = ?', id), 201);
}

// Editar orçamento ainda não respondido: troca os itens e recalcula (o link do cliente continua o mesmo)
async function editarOrcamento(req, env, eu, id) {
  const b = await corpo(req);
  const atual = await env.DB.prepare('SELECT o.*, v.porte AS porte_veiculo FROM orcamentos o JOIN veiculos v ON v.id = o.veiculo_id WHERE o.id = ?').bind(id).first();
  if (!atual) throw erro(404, 'Orçamento não encontrado.');
  if (atual.status === 'aprovado' || atual.status === 'recusado') throw erro(400, 'Orçamento já respondido pelo cliente não pode ser alterado. Crie um novo.');
  const c = await calcularOrcamento(env, eu, { ...b, porte: atual.porte_veiculo });
  await env.DB.batch([
    env.DB.prepare(`UPDATE orcamentos SET porte = ?, forma_pagamento = ?, subtotal = ?, desconto_promo = ?, desconto_pagamento = ?,
      desconto_extra_pct = ?, desconto_extra = ?, total = ?, validade = ? WHERE id = ?`)
      .bind(c.porte, c.forma_pagamento, c.subtotal, c.desconto_promo, c.desconto_pagamento, c.desconto_extra_pct, c.desconto_extra, c.total, c.validade, id),
    env.DB.prepare('DELETE FROM orcamento_itens WHERE orcamento_id = ?').bind(id),
    ...inserirItens(env, id, c.itens)
  ]);
  return json(await detalheOrcamento(env, 'o.id = ?', id));
}

async function detalheOrcamento(env, onde, valor) {
  const o = await env.DB.prepare(
    `SELECT o.*, c.nome AS cliente_nome, c.telefone AS cliente_telefone, v.marca, v.modelo, v.ano, v.placa, v.cor, v.carroceria
     FROM orcamentos o JOIN clientes c ON c.id = o.cliente_id JOIN veiculos v ON v.id = o.veiculo_id WHERE ${onde}`
  ).bind(valor).first();
  if (!o) throw erro(404, 'Orçamento não encontrado.');
  const itens = await env.DB.prepare('SELECT servico_id, nome, preco_cheio, preco_tabela, preco_final, promo, justificativa FROM orcamento_itens WHERE orcamento_id = ? ORDER BY id').bind(o.id).all();
  o.itens = itens.results.map(i => ({ ...i, preco_tabela: i.preco_tabela ?? i.preco_final, avulso: !i.servico_id }));
  o.ajuste = r2(o.itens.reduce((a, i) => a + ((i.preco_tabela ?? i.preco_final) - i.preco_final), 0));
  o.vencido = o.validade < hojeSP().data;
  return o;
}

async function listarOrcamentos(env, status) {
  const base = `SELECT o.id, o.status, o.total, o.validade, o.criado_em, o.token, c.nome AS cliente_nome, c.telefone AS cliente_telefone,
    v.modelo, v.placa FROM orcamentos o JOIN clientes c ON c.id = o.cliente_id JOIN veiculos v ON v.id = o.veiculo_id`;
  const r = ['rascunho', 'enviado', 'aprovado', 'recusado'].includes(status)
    ? await env.DB.prepare(`${base} WHERE o.status = ? ORDER BY o.id DESC LIMIT 100`).bind(status).all()
    : await env.DB.prepare(`${base} ORDER BY o.id DESC LIMIT 100`).all();
  return json(r.results);
}

async function excluirOrcamento(env, id) {
  const o = await env.DB.prepare('SELECT status FROM orcamentos WHERE id = ?').bind(id).first();
  if (!o) throw erro(404, 'Orçamento não encontrado.');
  if (o.status === 'aprovado') throw erro(400, 'Orçamento aprovado não pode ser excluído.');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM orcamento_itens WHERE orcamento_id = ?').bind(id),
    env.DB.prepare('DELETE FROM orcamentos WHERE id = ?').bind(id)
  ]);
  return json({ ok: true });
}

// Público (sem login): só o que o cliente precisa ver
async function orcamentoPublico(env, token) {
  const o = await detalheOrcamento(env, 'o.token = ?', token);
  const e = await lerEmpresa(env);
  let avarias = [];
  if (o.ordem_id) avarias = (await detalheOrdem(env, o.ordem_id)).avarias.map(a => ({ peca: a.peca, descricao: a.descricao, fotos: a.fotos }));
  return json({
    empresa: {
      nome_fantasia: e.nome_fantasia, cor_principal: e.cor_principal, logo_key: e.logo_key, whatsapp: e.whatsapp,
      endereco: e.endereco, horario: e.horario, chave_pix: e.chave_pix, rodape_orcamento: e.rodape_orcamento
    },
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
  const o = await detalheOrcamento(env, 'o.token = ?', token);
  if (o.status === 'aprovado' || o.status === 'recusado') throw erro(409, 'Este orçamento já foi respondido.');
  if (o.vencido) throw erro(410, 'Este orçamento venceu. Peça um novo para a empresa.');
  await env.DB.prepare("UPDATE orcamentos SET status = ?, respondido_em = datetime('now') WHERE id = ?")
    .bind(b.aprovar ? 'aprovado' : 'recusado', o.id).run();
  return orcamentoPublico(env, token);
}

async function fotoPublica(env, token, fotoId) {
  const f = await env.DB.prepare(
    `SELECT f.arquivo_key FROM fotos f JOIN avarias a ON a.id = f.avaria_id JOIN orcamentos o ON o.ordem_id = a.ordem_id
     WHERE f.id = ? AND o.token = ?`
  ).bind(fotoId, token).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  return respostaArquivo(env, f.arquivo_key);
}

// ---------------- Estoque ----------------
async function listarProdutos(env) {
  const r = await env.DB.prepare('SELECT * FROM produtos ORDER BY ativo DESC, nome').all();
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
    const r = await env.DB.prepare('UPDATE produtos SET nome = ?, categoria = ?, unidade = ?, minimo = ?, ideal = ?, custo = ?, ativo = ? WHERE id = ?')
      .bind(...vals, id).run();
    if (!r.meta.changes) throw erro(404, 'Produto não encontrado.');
  } else {
    await env.DB.prepare('INSERT INTO produtos (nome, categoria, unidade, minimo, ideal, custo, ativo, quantidade) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(...vals, num(b.quantidade, 'Quantidade inicial')).run();
  }
  return listarProdutos(env);
}

async function movimentarEstoque(req, env, eu, id) {
  const b = await corpo(req);
  if (!['entrada', 'saida'].includes(b.tipo)) throw erro(400, 'Tipo de movimento inválido.');
  const q = Number(b.quantidade);
  if (!Number.isFinite(q) || q <= 0 || q > 1e6) throw erro(400, 'Quantidade inválida.');
  const p = await env.DB.prepare('SELECT quantidade FROM produtos WHERE id = ?').bind(id).first();
  if (!p) throw erro(404, 'Produto não encontrado.');
  if (b.tipo === 'saida' && q > p.quantidade) throw erro(400, `Só há ${p.quantidade} em estoque.`);
  await env.DB.batch([
    env.DB.prepare(`UPDATE produtos SET quantidade = quantidade ${b.tipo === 'entrada' ? '+' : '-'} ? WHERE id = ?`).bind(q, id),
    env.DB.prepare('INSERT INTO movimentos_estoque (produto_id, tipo, quantidade, obs, usuario_id) VALUES (?, ?, ?, ?, ?)')
      .bind(id, b.tipo, q, String(b.obs || '').trim().slice(0, 200) || null, eu.id)
  ]);
  return listarProdutos(env);
}

// ---------------- Painel ----------------
async function painel(env, eu) {
  const hoje = hojeSP().data;
  const [st, orc, comp, caixa] = await env.DB.batch([
    env.DB.prepare("SELECT status, COUNT(*) AS n FROM ordens WHERE status IN ('fila','execucao','pronto') GROUP BY status"),
    env.DB.prepare("SELECT COUNT(*) AS n FROM orcamentos WHERE status = 'enviado' AND validade >= ?").bind(hoje),
    env.DB.prepare('SELECT nome, quantidade, minimo, unidade FROM produtos WHERE ativo = 1 AND quantidade <= minimo ORDER BY nome'),
    env.DB.prepare("SELECT tipo, COALESCE(SUM(valor), 0) AS total FROM lancamentos WHERE data = ? AND status = 'pago' GROUP BY tipo").bind(hoje)
  ]);
  const por = Object.fromEntries(st.results.map(r => [r.status, r.n]));
  const cx = Object.fromEntries(caixa.results.map(r => [r.tipo, r.total]));
  return json({
    fila: por.fila || 0, execucao: por.execucao || 0, pronto: por.pronto || 0,
    orcamentos_aguardando: orc.results[0].n, comprar: comp.results,
    caixa_hoje: eu.papel === 'admin' ? { entradas: cx.entrada || 0, saidas: cx.saida || 0 } : null
  });
}

// ---------------- Exclusões (só sem histórico) ----------------
async function excluirCliente(env, id) {
  const [o, q] = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(*) AS n FROM ordens WHERE cliente_id = ?').bind(id),
    env.DB.prepare('SELECT COUNT(*) AS n FROM orcamentos WHERE cliente_id = ?').bind(id)
  ]);
  if (o.results[0].n || q.results[0].n) throw erro(409, 'Este cliente tem entradas ou orçamentos registrados e não pode ser excluído. Você pode editar os dados dele.');
  const r = await env.DB.batch([
    env.DB.prepare('DELETE FROM veiculos WHERE cliente_id = ?').bind(id),
    env.DB.prepare('DELETE FROM clientes WHERE id = ?').bind(id)
  ]);
  if (!r[1].meta.changes) throw erro(404, 'Cliente não encontrado.');
  return json({ ok: true });
}

async function excluirVeiculo(env, id) {
  const v = await env.DB.prepare('SELECT cliente_id FROM veiculos WHERE id = ?').bind(id).first();
  if (!v) throw erro(404, 'Veículo não encontrado.');
  const [o, q] = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(*) AS n FROM ordens WHERE veiculo_id = ?').bind(id),
    env.DB.prepare('SELECT COUNT(*) AS n FROM orcamentos WHERE veiculo_id = ?').bind(id)
  ]);
  if (o.results[0].n || q.results[0].n) throw erro(409, 'Este veículo tem entradas ou orçamentos registrados e não pode ser excluído. Você pode editar os dados dele.');
  await env.DB.prepare('DELETE FROM veiculos WHERE id = ?').bind(id).run();
  return detalheCliente(env, v.cliente_id);
}

async function excluirOrdem(env, id) {
  const pagos = await env.DB.prepare('SELECT COUNT(*) AS n FROM lancamentos WHERE ordem_id = ?').bind(id).first();
  if (pagos.n) throw erro(409, 'Esta entrada já tem pagamento lançado no financeiro. Exclua o lançamento primeiro, ou marque a entrada como cancelada.');
  const fotos = await env.DB.prepare('SELECT f.arquivo_key FROM fotos f JOIN avarias a ON a.id = f.avaria_id WHERE a.ordem_id = ?').bind(id).all();
  if (env.ARQUIVOS) for (const f of fotos.results) await env.ARQUIVOS.delete(f.arquivo_key);
  const r = await env.DB.batch([
    env.DB.prepare('DELETE FROM fotos WHERE avaria_id IN (SELECT id FROM avarias WHERE ordem_id = ?)').bind(id),
    env.DB.prepare('DELETE FROM avarias WHERE ordem_id = ?').bind(id),
    env.DB.prepare('UPDATE orcamentos SET ordem_id = NULL WHERE ordem_id = ?').bind(id),
    env.DB.prepare('DELETE FROM ordens WHERE id = ?').bind(id)
  ]);
  if (!r[3].meta.changes) throw erro(404, 'Entrada não encontrada.');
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

async function receberOrdem(req, env, eu, id) {
  const b = await corpo(req);
  const o = await detalheOrdem(env, id);
  const valor = r2(Number(b.valor));
  if (!Number.isFinite(valor) || valor <= 0 || valor > 1e6) throw erro(400, 'Informe o valor recebido.');
  const forma = FORMAS_PAGAMENTO.includes(b.forma_pagamento) ? b.forma_pagamento : 'pix';
  const tipo = TIPOS_PAGAMENTO[b.tipo_pagamento] ? b.tipo_pagamento : 'avista';
  const vezes = forma === 'credito' ? Math.min(24, Math.max(1, Math.round(Number(b.parcelas_cartao) || 1))) : 1;
  const aprovado = await env.DB.prepare("SELECT id FROM orcamentos WHERE ordem_id = ? AND status = 'aprovado' ORDER BY id DESC").bind(id).first();
  const desc = `${TIPOS_PAGAMENTO[tipo]} · entrada #${id} · ${[o.modelo, o.placa].filter(Boolean).join(' · ')} · ${o.cliente_nome}` + (vezes > 1 ? ` · cartão em ${vezes}x` : '');
  const r = await env.DB.prepare(`INSERT INTO lancamentos (tipo, categoria, descricao, valor, data, forma_pagamento, colaborador_id, ordem_id, orcamento_id, criado_por, status, parcela)
    VALUES ('entrada', 'servico', ?, ?, ?, ?, ?, ?, ?, ?, 'pago', ?)`)
    .bind(desc, valor, validarData(b.data), forma, o.colaborador_id, id, aprovado ? aprovado.id : null, eu.id, vezes > 1 ? `${vezes}x cartão` : null).run();
  return json({ ...(await detalheOrdem(env, id)), lancamento_id: r.meta.last_row_id });
}

// Parcelar o saldo: cria parcelas "a receber" com vencimento
async function parcelarOrdem(req, env, eu, id) {
  const b = await corpo(req);
  const o = await detalheOrdem(env, id);
  const lista = Array.isArray(b.parcelas) ? b.parcelas.slice(0, 24) : [];
  if (!lista.length) throw erro(400, 'Informe as parcelas.');
  const forma = FORMAS_PAGAMENTO.includes(b.forma_pagamento) ? b.forma_pagamento : null;
  const aprovado = await env.DB.prepare("SELECT id FROM orcamentos WHERE ordem_id = ? AND status = 'aprovado' ORDER BY id DESC").bind(id).first();
  const base = `entrada #${id} · ${[o.modelo, o.placa].filter(Boolean).join(' · ')} · ${o.cliente_nome}`;
  const ops = lista.map((p, n) => {
    const v = r2(Number(p.valor));
    if (!Number.isFinite(v) || v <= 0) throw erro(400, `Valor inválido na parcela ${n + 1}.`);
    const rotulo = `${n + 1}/${lista.length}`;
    return env.DB.prepare(`INSERT INTO lancamentos (tipo, categoria, descricao, valor, data, forma_pagamento, colaborador_id, ordem_id, orcamento_id, criado_por, status, parcela)
      VALUES ('entrada', 'servico', ?, ?, ?, ?, ?, ?, ?, ?, 'pendente', ?)`)
      .bind(`Parcela ${rotulo} · ${base}`, v, validarData(p.data), forma, o.colaborador_id, id, aprovado ? aprovado.id : null, eu.id, rotulo);
  });
  await env.DB.batch(ops);
  return json(await detalheOrdem(env, id));
}

// Dar baixa numa parcela a receber (o cliente pagou)
async function baixarParcela(req, env, id) {
  const b = await corpo(req);
  const l = await env.DB.prepare("SELECT * FROM lancamentos WHERE id = ? AND status = 'pendente'").bind(id).first();
  if (!l) throw erro(404, 'Parcela não encontrada ou já recebida.');
  const forma = FORMAS_PAGAMENTO.includes(b.forma_pagamento) ? b.forma_pagamento : (l.forma_pagamento || 'pix');
  const valor = b.valor !== undefined && b.valor !== '' ? r2(Number(b.valor)) : l.valor;
  if (!Number.isFinite(valor) || valor <= 0) throw erro(400, 'Valor inválido.');
  await env.DB.prepare("UPDATE lancamentos SET status = 'pago', data = ?, forma_pagamento = ?, valor = ? WHERE id = ?").bind(validarData(b.data), forma, valor, id).run();
  return l.ordem_id ? json(await detalheOrdem(env, l.ordem_id)) : json({ ok: true });
}

async function enviarComprovante(req, env, id) {
  if (!env.ARQUIVOS) throw erro(500, 'Bucket R2 não vinculado ao Worker (binding ARQUIVOS).');
  const l = await env.DB.prepare('SELECT id, ordem_id, comprovante_key FROM lancamentos WHERE id = ?').bind(id).first();
  if (!l) throw erro(404, 'Lançamento não encontrado.');
  const tipos = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
  const tipo = (req.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!tipos[tipo]) throw erro(400, 'Envie o comprovante em JPG, PNG, WEBP ou PDF.');
  const dados = await req.arrayBuffer();
  if (!dados.byteLength) throw erro(400, 'Arquivo vazio.');
  if (dados.byteLength > FOTO_MAX_BYTES) throw erro(400, 'Comprovante maior que 5 MB.');
  const key = `comprovantes/${l.ordem_id ? 'ordem-' + l.ordem_id : 'geral'}/${id}-${tokenAleatorio().slice(0, 12)}.${tipos[tipo]}`;
  await env.ARQUIVOS.put(key, dados, { httpMetadata: { contentType: tipo } });
  await env.DB.prepare('UPDATE lancamentos SET comprovante_key = ? WHERE id = ?').bind(key, id).run();
  if (l.comprovante_key) await env.ARQUIVOS.delete(l.comprovante_key);
  return l.ordem_id ? json(await detalheOrdem(env, l.ordem_id)) : json({ ok: true });
}

async function servirComprovante(env, id) {
  const l = await env.DB.prepare('SELECT comprovante_key FROM lancamentos WHERE id = ?').bind(id).first();
  if (!l || !l.comprovante_key) throw erro(404, 'Comprovante não encontrado.');
  return respostaArquivo(env, l.comprovante_key);
}

function moedaTxt(v) { return 'R$ ' + Number(v || 0).toFixed(2).replace('.', ','); }

async function criarLancamento(req, env, eu) {
  const b = await corpo(req);
  const tipo = b.tipo === 'entrada' ? 'entrada' : 'saida';
  if (!CATEGORIAS[tipo][b.categoria]) throw erro(400, 'Escolha a categoria.');
  const valor = r2(Number(b.valor));
  if (!Number.isFinite(valor) || valor <= 0 || valor > 1e7) throw erro(400, 'Informe um valor maior que zero.');
  const descricao = String(b.descricao || '').trim().slice(0, 200);
  if (descricao.length < 3) throw erro(400, 'Escreva uma descrição (ex.: conta de luz de novembro).');
  await env.DB.prepare(`INSERT INTO lancamentos (tipo, categoria, descricao, valor, data, forma_pagamento, colaborador_id, referencia, criado_por)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(tipo, b.categoria, descricao, valor, validarData(b.data), FORMAS_PAGAMENTO.includes(b.forma_pagamento) ? b.forma_pagamento : null,
      b.colaborador_id ? Number(b.colaborador_id) : null, String(b.referencia || '').slice(0, 7) || null, eu.id).run();
  return json({ ok: true }, 201);
}

async function excluirLancamento(env, id) {
  const l = await env.DB.prepare('SELECT comprovante_key FROM lancamentos WHERE id = ?').bind(id).first();
  if (l && l.comprovante_key && env.ARQUIVOS) await env.ARQUIVOS.delete(l.comprovante_key);
  const r = await env.DB.prepare('DELETE FROM lancamentos WHERE id = ?').bind(id).run();
  if (!r.meta.changes) throw erro(404, 'Lançamento não encontrado.');
  return json({ ok: true });
}

async function equipeDoMes(env, mes) {
  const inicio = mes + '-01', fim = mes + '-31';
  const [us, fat, pagos] = await env.DB.batch([
    env.DB.prepare('SELECT id, nome, salario, comissao_tipo, comissao_valor, excluido, ativo FROM usuarios ORDER BY nome'),
    env.DB.prepare(`SELECT colaborador_id, COUNT(DISTINCT ordem_id) AS carros, COALESCE(SUM(valor), 0) AS faturado
      FROM lancamentos WHERE tipo = 'entrada' AND categoria = 'servico' AND status = 'pago' AND data BETWEEN ? AND ? AND colaborador_id IS NOT NULL GROUP BY colaborador_id`).bind(inicio, fim),
    env.DB.prepare(`SELECT colaborador_id, categoria, COALESCE(SUM(valor), 0) AS pago FROM lancamentos
      WHERE tipo = 'saida' AND categoria IN ('salario', 'comissao') AND referencia = ? GROUP BY colaborador_id, categoria`).bind(mes)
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
    WHERE l.data BETWEEN ? AND ? ORDER BY l.data DESC, l.id DESC`).bind(inicio, fim).all();
  const pagos = lanc.results.filter(l => l.status !== 'pendente');
  const entradas = r2(pagos.filter(l => l.tipo === 'entrada').reduce((a, l) => a + l.valor, 0));
  const saidas = r2(pagos.filter(l => l.tipo === 'saida').reduce((a, l) => a + l.valor, 0));
  const aReceber = await env.DB.prepare(`SELECT l.id, l.valor, l.data, l.descricao, l.parcela, l.ordem_id, l.forma_pagamento FROM lancamentos l
    WHERE l.status = 'pendente' ORDER BY l.data, l.id LIMIT 200`).all();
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
  await env.DB.prepare(`INSERT INTO lancamentos (tipo, categoria, descricao, valor, data, colaborador_id, referencia, criado_por)
    VALUES ('saida', ?, ?, ?, ?, ?, ?, ?)`)
    .bind(tipo, `${tipo === 'salario' ? 'Salário' : 'Comissão'} ${m}/${ano} · ${u.nome}`, valor, hojeSP().data, u.id, mes, eu.id).run();
  return financeiro(env, mes);
}

// ============================================================
// ETAPA 5 — checklist de entrega, relatórios, backup e LGPD
// ============================================================

// ---------------- Checklist de entrega ----------------
async function salvarChecklist(req, env, eu, id) {
  const b = await corpo(req);
  const o = await env.DB.prepare('SELECT id, entrega_token FROM ordens WHERE id = ?').bind(id).first();
  if (!o) throw erro(404, 'Entrada não encontrada.');
  const itens = (Array.isArray(b.itens) ? b.itens : []).slice(0, 40).map(i => ({
    item: String(i.item || '').trim().slice(0, 120),
    ok: i.ok === true ? true : i.ok === false ? false : null,
    obs: String(i.obs || '').trim().slice(0, 200)
  })).filter(i => i.item);
  if (!itens.length) throw erro(400, 'O checklist precisa de pelo menos um item.');
  const token = o.entrega_token || tokenAleatorio().slice(0, 48);
  await env.DB.prepare("UPDATE ordens SET checklist = ?, checklist_obs = ?, checklist_em = datetime('now'), checklist_por = ?, entrega_token = ? WHERE id = ?")
    .bind(JSON.stringify(itens), String(b.obs || '').trim().slice(0, 500) || null, eu.id, token, id).run();
  return json(await detalheOrdem(env, id));
}

async function enviarFotoEntrega(req, env, ordemId) {
  if (!env.ARQUIVOS) throw erro(500, 'Bucket R2 não vinculado ao Worker (binding ARQUIVOS).');
  const o = await env.DB.prepare('SELECT id FROM ordens WHERE id = ?').bind(ordemId).first();
  if (!o) throw erro(404, 'Entrada não encontrada.');
  const tipos = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  const tipo = (req.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!tipos[tipo]) throw erro(400, 'Envie a foto em JPG, PNG ou WEBP.');
  const dados = await req.arrayBuffer();
  if (!dados.byteLength || dados.byteLength > FOTO_MAX_BYTES) throw erro(400, 'Foto vazia ou maior que 5 MB.');
  const key = `fotos/ordem-${ordemId}/entrega-${tokenAleatorio().slice(0, 16)}.${tipos[tipo]}`;
  await env.ARQUIVOS.put(key, dados, { httpMetadata: { contentType: tipo } });
  const r = await env.DB.prepare('INSERT INTO fotos_entrega (ordem_id, arquivo_key) VALUES (?, ?)').bind(ordemId, key).run();
  return json({ id: r.meta.last_row_id }, 201);
}

async function servirFotoEntrega(env, id) {
  const f = await env.DB.prepare('SELECT arquivo_key FROM fotos_entrega WHERE id = ?').bind(id).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  return respostaArquivo(env, f.arquivo_key);
}

async function excluirFotoEntrega(env, id) {
  const f = await env.DB.prepare('SELECT arquivo_key FROM fotos_entrega WHERE id = ?').bind(id).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  if (env.ARQUIVOS) await env.ARQUIVOS.delete(f.arquivo_key);
  await env.DB.prepare('DELETE FROM fotos_entrega WHERE id = ?').bind(id).run();
  return json({ ok: true });
}

async function entregaPublica(env, token) {
  const o = await env.DB.prepare('SELECT id FROM ordens WHERE entrega_token = ?').bind(token).first();
  if (!o) throw erro(404, 'Relatório de entrega não encontrado.');
  const d = await detalheOrdem(env, o.id);
  const e = await lerEmpresa(env);
  return json({
    empresa: { nome_fantasia: e.nome_fantasia, cor_principal: e.cor_principal, logo_key: e.logo_key, whatsapp: e.whatsapp, endereco: e.endereco, horario: e.horario },
    entrega: {
      numero: d.id, cliente: String(d.cliente_nome).split(' ')[0], veiculo: [d.marca, d.modelo, d.ano].filter(Boolean).join(' '), placa: d.placa,
      entrada_em: d.entrada_em, checklist_em: d.checklist_em, confirmada_em: d.entrega_confirmada_em, status: d.status,
      checklist: d.checklist_salvo ? d.checklist : [], obs: d.checklist_obs, fotos: d.fotos_entrega,
      avarias: d.avarias.map(a => ({ peca: a.peca, descricao: a.descricao, fotos: a.fotos }))
    }
  });
}

async function confirmarEntrega(env, token) {
  const o = await env.DB.prepare('SELECT id, entrega_confirmada_em FROM ordens WHERE entrega_token = ?').bind(token).first();
  if (!o) throw erro(404, 'Relatório de entrega não encontrado.');
  if (!o.entrega_confirmada_em) await env.DB.prepare("UPDATE ordens SET entrega_confirmada_em = datetime('now') WHERE id = ?").bind(o.id).run();
  return entregaPublica(env, token);
}

async function fotoEntregaPublica(env, token, fotoId) {
  const f = await env.DB.prepare('SELECT f.arquivo_key FROM fotos_entrega f JOIN ordens o ON o.id = f.ordem_id WHERE f.id = ? AND o.entrega_token = ?').bind(fotoId, token).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  return respostaArquivo(env, f.arquivo_key);
}

async function fotoAvariaEntregaPublica(env, token, fotoId) {
  const f = await env.DB.prepare(`SELECT f.arquivo_key FROM fotos f JOIN avarias a ON a.id = f.avaria_id JOIN ordens o ON o.id = a.ordem_id
    WHERE f.id = ? AND o.entrega_token = ?`).bind(fotoId, token).first();
  if (!f) throw erro(404, 'Foto não encontrada.');
  return respostaArquivo(env, f.arquivo_key);
}

// ---------------- Relatórios ----------------
async function relatorioEmpresa(env, de, ate) {
  const [lanc, formas, carros, ordensPer, servicos, receber] = await env.DB.batch([
    env.DB.prepare("SELECT tipo, categoria, COALESCE(SUM(valor),0) AS total, COUNT(*) AS n FROM lancamentos WHERE status = 'pago' AND data BETWEEN ? AND ? GROUP BY tipo, categoria").bind(de, ate),
    env.DB.prepare("SELECT forma_pagamento, COALESCE(SUM(valor),0) AS total FROM lancamentos WHERE status = 'pago' AND tipo = 'entrada' AND data BETWEEN ? AND ? GROUP BY forma_pagamento").bind(de, ate),
    env.DB.prepare("SELECT COUNT(DISTINCT ordem_id) AS n, COALESCE(SUM(valor),0) AS total FROM lancamentos WHERE status = 'pago' AND tipo = 'entrada' AND categoria = 'servico' AND ordem_id IS NOT NULL AND data BETWEEN ? AND ?").bind(de, ate),
    env.DB.prepare("SELECT status, COUNT(*) AS n FROM ordens WHERE date(entrada_em) BETWEEN ? AND ? GROUP BY status").bind(de, ate),
    env.DB.prepare(`SELECT i.nome, COUNT(*) AS n, COALESCE(SUM(i.preco_final),0) AS total FROM orcamento_itens i JOIN orcamentos o ON o.id = i.orcamento_id
      WHERE o.status = 'aprovado' AND date(COALESCE(o.respondido_em, o.criado_em)) BETWEEN ? AND ? GROUP BY i.nome ORDER BY total DESC LIMIT 15`).bind(de, ate),
    env.DB.prepare("SELECT COALESCE(SUM(valor),0) AS total, COALESCE(SUM(CASE WHEN data < ? THEN valor ELSE 0 END),0) AS vencido, COUNT(*) AS n FROM lancamentos WHERE status = 'pendente'").bind(hojeSP().data)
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
    FROM clientes c ORDER BY pago DESC, visitas DESC, c.nome LIMIT 500`).bind(de, ate).all();
  return json({ de, ate, clientes: r.results.filter(c => c.visitas || c.pago || c.a_receber).map(c => ({ ...c, pago: r2(c.pago), a_receber: r2(c.a_receber) })) });
}

async function relatorioCliente(env, id) {
  const c = await env.DB.prepare('SELECT * FROM clientes WHERE id = ?').bind(id).first();
  if (!c) throw erro(404, 'Cliente não encontrado.');
  const [veic, ordens, lanc, orc] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM veiculos WHERE cliente_id = ?').bind(id),
    env.DB.prepare(`SELECT o.id, o.status, o.entrada_em, o.saida_em, o.valor_combinado, v.modelo, v.placa,
      (SELECT total FROM orcamentos q WHERE q.ordem_id = o.id AND q.status = 'aprovado' ORDER BY q.id DESC LIMIT 1) AS orcado
      FROM ordens o JOIN veiculos v ON v.id = o.veiculo_id WHERE o.cliente_id = ? ORDER BY o.id DESC`).bind(id),
    env.DB.prepare(`SELECT l.id, l.valor, l.data, l.status, l.forma_pagamento, l.parcela, l.ordem_id, l.descricao, l.comprovante_key IS NOT NULL AS tem_comprovante
      FROM lancamentos l JOIN ordens o ON o.id = l.ordem_id WHERE o.cliente_id = ? AND l.tipo = 'entrada' ORDER BY l.data DESC, l.id DESC`).bind(id),
    env.DB.prepare('SELECT id, status, total, criado_em FROM orcamentos WHERE cliente_id = ? ORDER BY id DESC').bind(id)
  ]);
  const pago = r2(lanc.results.filter(l => l.status === 'pago').reduce((a, l) => a + l.valor, 0));
  const aReceber = r2(lanc.results.filter(l => l.status === 'pendente').reduce((a, l) => a + l.valor, 0));
  return json({ cliente: c, veiculos: veic.results, ordens: ordens.results, lancamentos: lanc.results, orcamentos: orc.results,
    totais: { visitas: ordens.results.length, pago, a_receber: aReceber, ticket_medio: ordens.results.length ? r2(pago / ordens.results.length) : 0 } });
}

async function comissoesPorCarro(env, colaboradorId, de, ate) {
  const u = await env.DB.prepare('SELECT id, nome, salario, comissao_tipo, comissao_valor, excluido FROM usuarios WHERE id = ?').bind(colaboradorId).first();
  if (!u) throw erro(404, 'Funcionário não encontrado.');
  const r = await env.DB.prepare(`SELECT l.ordem_id, MIN(l.data) AS data, COALESCE(SUM(l.valor),0) AS recebido, v.modelo, v.placa, c.nome AS cliente
    FROM lancamentos l LEFT JOIN ordens o ON o.id = l.ordem_id LEFT JOIN veiculos v ON v.id = o.veiculo_id LEFT JOIN clientes c ON c.id = o.cliente_id
    WHERE l.colaborador_id = ? AND l.tipo = 'entrada' AND l.categoria = 'servico' AND l.status = 'pago' AND l.data BETWEEN ? AND ?
    GROUP BY l.ordem_id ORDER BY data`).bind(colaboradorId, de, ate).all();
  const fixo = u.comissao_tipo === 'fixo';
  const carros = r.results.map(x => ({ ...x, recebido: r2(x.recebido),
    comissao: r2(fixo ? (x.ordem_id ? u.comissao_valor : 0) : x.recebido * u.comissao_valor / 100) }));
  const faturado = r2(carros.reduce((a, x) => a + x.recebido, 0));
  // mesmo cálculo do Financeiro (equipeDoMes), para os dois baterem centavo a centavo
  const comissao = r2(fixo ? carros.filter(x => x.ordem_id).length * u.comissao_valor : faturado * u.comissao_valor / 100);
  return { u, carros, faturado, comissao };
}

async function relatorioFuncionarios(env, de, ate) {
  const us = await env.DB.prepare('SELECT id FROM usuarios ORDER BY nome').all();
  const pagos = await env.DB.prepare(`SELECT colaborador_id, categoria, COALESCE(SUM(valor),0) AS total FROM lancamentos
    WHERE tipo = 'saida' AND categoria IN ('salario','comissao') AND status = 'pago' AND data BETWEEN ? AND ? GROUP BY colaborador_id, categoria`).bind(de, ate).all();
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
    WHERE tipo = 'saida' AND categoria IN ('salario','comissao') AND colaborador_id = ? AND referencia = ? ORDER BY data, id`).bind(id, mes).all();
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
async function backup(env) {
  const tabelas = ['empresa', 'config', 'servicos', 'clientes', 'veiculos', 'ordens', 'avarias', 'fotos', 'fotos_entrega', 'orcamentos', 'orcamento_itens',
    'produtos', 'movimentos_estoque', 'lancamentos'];
  const out = { gerado_em: new Date().toISOString(), aviso: 'Backup dos dados. As fotos e comprovantes ficam no armazenamento de arquivos (R2); aqui vão os caminhos deles.' };
  out.usuarios = (await env.DB.prepare('SELECT id, nome, usuario, papel, ativo, excluido, salario, comissao_tipo, comissao_valor, criado_em FROM usuarios').all()).results;
  for (const t of tabelas) out[t] = (await env.DB.prepare(`SELECT * FROM ${t}`).all()).results;
  return new Response(JSON.stringify(out, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="backup-${hojeSP().data}.json"` } });
}

async function dadosDoCliente(env, id) {
  const c = await env.DB.prepare('SELECT * FROM clientes WHERE id = ?').bind(id).first();
  if (!c) throw erro(404, 'Cliente não encontrado.');
  const [v, o, a, q, l] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM veiculos WHERE cliente_id = ?').bind(id),
    env.DB.prepare('SELECT id, status, km, objetos, observacoes, entrada_em, saida_em, checklist, checklist_obs, entrega_confirmada_em FROM ordens WHERE cliente_id = ?').bind(id),
    env.DB.prepare('SELECT a.* FROM avarias a JOIN ordens o ON o.id = a.ordem_id WHERE o.cliente_id = ?').bind(id),
    env.DB.prepare('SELECT * FROM orcamentos WHERE cliente_id = ?').bind(id),
    env.DB.prepare("SELECT l.id, l.valor, l.data, l.status, l.forma_pagamento, l.descricao FROM lancamentos l JOIN ordens o ON o.id = l.ordem_id WHERE o.cliente_id = ? AND l.tipo = 'entrada'").bind(id)
  ]);
  const dados = { exportado_em: new Date().toISOString(), cliente: c, veiculos: v.results, atendimentos: o.results, avarias: a.results, orcamentos: q.results, pagamentos: l.results };
  return new Response(JSON.stringify(dados, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="dados-cliente-${id}.json"` } });
}

// Anonimizar: apaga os dados pessoais e as fotos, mas mantém os valores do financeiro (obrigação contábil)
async function anonimizarCliente(env, id) {
  const c = await env.DB.prepare('SELECT nome FROM clientes WHERE id = ?').bind(id).first();
  if (!c) throw erro(404, 'Cliente não encontrado.');
  const novo = `Cliente anonimizado #${id}`;
  const placas = (await env.DB.prepare("SELECT DISTINCT placa FROM veiculos WHERE cliente_id = ? AND placa IS NOT NULL AND placa <> ''").bind(id).all()).results.map(v => v.placa);
  const fotos = await env.DB.prepare(`SELECT f.arquivo_key FROM fotos f JOIN avarias a ON a.id = f.avaria_id JOIN ordens o ON o.id = a.ordem_id WHERE o.cliente_id = ?
    UNION ALL SELECT fe.arquivo_key FROM fotos_entrega fe JOIN ordens o ON o.id = fe.ordem_id WHERE o.cliente_id = ?`).bind(id, id).all();
  if (env.ARQUIVOS) for (const f of fotos.results) await env.ARQUIVOS.delete(f.arquivo_key);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM fotos WHERE avaria_id IN (SELECT a.id FROM avarias a JOIN ordens o ON o.id = a.ordem_id WHERE o.cliente_id = ?)').bind(id),
    env.DB.prepare('DELETE FROM fotos_entrega WHERE ordem_id IN (SELECT id FROM ordens WHERE cliente_id = ?)').bind(id),
    env.DB.prepare('UPDATE clientes SET nome = ?, telefone = NULL, email = NULL, observacoes = NULL WHERE id = ?').bind(novo, id),
    env.DB.prepare('UPDATE veiculos SET placa = NULL, cor = NULL WHERE cliente_id = ?').bind(id),
    env.DB.prepare('UPDATE ordens SET objetos = NULL, observacoes = NULL, checklist_obs = NULL, entrega_token = NULL WHERE cliente_id = ?').bind(id),
    env.DB.prepare('UPDATE orcamentos SET token = ? || id WHERE cliente_id = ?').bind('anonimizado-', id),
    env.DB.prepare(`UPDATE lancamentos SET descricao = REPLACE(descricao, ?, ?) WHERE ordem_id IN (SELECT id FROM ordens WHERE cliente_id = ?)`).bind(c.nome, novo, id),
    ...placas.map(pl => env.DB.prepare(`UPDATE lancamentos SET descricao = REPLACE(descricao, ?, 'placa removida') WHERE ordem_id IN (SELECT id FROM ordens WHERE cliente_id = ?)`).bind(pl, id))
  ]);
  return json({ ok: true, nome: novo });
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
  return { id: u.id, nome: u.nome, usuario: u.usuario, papel: u.papel };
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
