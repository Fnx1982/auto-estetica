// Comunicação com o Worker + utilidades usadas em todas as páginas.
const API = {
  token() {
    try { return localStorage.getItem('ae_token'); } catch { return null; }
  },
  salvarToken(t) {
    try { t ? localStorage.setItem('ae_token', t) : localStorage.removeItem('ae_token'); } catch { /* navegador bloqueou */ }
  },
  // código da empresa (fica lembrado no aparelho para o próximo login)
  codigo() { try { return localStorage.getItem('ae_codigo') || ''; } catch { return ''; } },
  salvarCodigo(c) { try { c ? localStorage.setItem('ae_codigo', c) : localStorage.removeItem('ae_codigo'); } catch { /* ok */ } },
  // painel do dono do sistema (admin.html) usa outro token
  tokenSuper() { try { return localStorage.getItem('ae_super'); } catch { return null; } },
  salvarTokenSuper(t) { try { t ? localStorage.setItem('ae_super', t) : localStorage.removeItem('ae_super'); } catch { /* ok */ } },

  async req(caminho, { metodo = 'GET', corpo, arquivo } = {}) {
    const headers = {};
    const ehSuper = caminho.startsWith('/api/super/');
    const t = ehSuper ? API.tokenSuper() : API.token();
    if (t) headers.Authorization = 'Bearer ' + t;
    let body;
    if (arquivo) { headers['Content-Type'] = arquivo.type; body = arquivo; }
    else if (corpo !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(corpo); }

    let r;
    try {
      r = await fetch(window.API_URL + caminho, { method: metodo, headers, body });
    } catch {
      throw new Error('Sem conexão com o servidor. Confira a internet e o endereço em js/config.js.');
    }
    const dados = await r.json().catch(() => ({}));
    if (ehSuper && r.status === 401 && caminho !== '/api/super/login') {
      API.salvarTokenSuper(null);
      location.href = 'admin.html';
      throw new Error(dados.erro || 'Sessão expirada.');
    }
    if (!ehSuper && caminho.indexOf('/api/publico/') !== 0 && caminho.indexOf('/api/senha/') !== 0 && caminho !== '/api/login' && (r.status === 401 || r.status === 423)) {
      API.salvarToken(null);
      try { sessionStorage.setItem('ae_aviso', dados.erro || 'Sessão expirada. Entre de novo.'); } catch { /* ok */ }
      location.href = 'index.html';
      throw new Error(dados.erro || 'Sessão expirada.');
    }
    if (!r.ok) { const e = new Error(dados.erro || 'Erro ' + r.status); e.status = r.status; e.codigo = dados.codigo; e.historico = dados.historico; throw e; }
    return dados;
  },

  arquivoUrl(key) {
    return key ? window.API_URL + '/api/arquivos/' + key.split('/').map(encodeURIComponent).join('/') : '';
  }
};

// Cria elemento com segurança (texto nunca vira HTML).
function el(tag, attrs = {}, ...filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const f of filhos.flat()) if (f != null) e.append(f instanceof Node ? f : document.createTextNode(String(f)));
  return e;
}

function mostrarMsg(alvo, texto, tipo = 'erro') {
  alvo.textContent = texto;
  alvo.className = 'msg ' + tipo;
}

function limparMsg(alvo) {
  alvo.textContent = '';
  alvo.className = 'msg';
}

// Escolhe texto preto ou branco conforme a cor principal.
function aplicarCor(hex) {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex || '')) return;
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  document.documentElement.style.setProperty('--cor', hex);
  document.documentElement.style.setProperty('--cor-texto', lum > 0.6 ? '#04121C' : '#FFFFFF');
}

function iniciais(nome) {
  return String(nome || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0].toUpperCase()).join('');
}

// ---------- Formatação ----------
function moeda(v) {
  return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

// Datas do banco vêm em UTC ("2026-11-25 23:10:00")
function dataHora(s) {
  if (!s) return '';
  const d = new Date(s.replace(' ', 'T') + 'Z');
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

// "2026-12-02" -> "02/12/2026"
function dataBR(s) {
  return s ? String(s).slice(0, 10).split('-').reverse().join('/') : '';
}

function veiculoTexto(v) {
  return [v.marca, v.modelo, v.ano].filter(Boolean).join(' ') + (v.placa ? ' · ' + v.placa : '');
}

// Telefone brasileiro -> número para wa.me (55 + DDD + número)
function foneWhats(tel) {
  let d = String(tel || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length <= 11) d = '55' + d;
  return d;
}

function linkWhats(tel, msg) {
  const n = foneWhats(tel);
  return 'https://wa.me/' + n + '?text=' + encodeURIComponent(msg);
}

// ---------- Máscaras ----------
// (41) 9 9999-9999 para celular; (41) 3333-4444 para fixo
function formatarTelefone(v) {
  const d = String(v || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '').slice(0, 11);
  if (d.length <= 2) return d ? '(' + d : '';
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 3)} ${d.slice(3, 7)}-${d.slice(7)}`;
}

// 100000 -> 100.000
function formatarKm(v) {
  const d = String(v || '').replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 7);
  return d.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function aplicarMascara(input, formatar) {
  if (!input) return;
  const aplicar = () => { input.value = formatar(input.value); };
  input.addEventListener('input', aplicar);
  aplicar();
}

function param(nome) {
  return new URLSearchParams(location.search).get(nome);
}

// ---------- Imagens ----------
// Fotos exigem login, então são baixadas com o token e mostradas como blob.
async function imagemProtegida(caminho) {
  const r = await fetch(window.API_URL + caminho, { headers: { Authorization: 'Bearer ' + API.token() } });
  if (!r.ok) throw new Error('Não foi possível carregar a foto.');
  return URL.createObjectURL(await r.blob());
}

// Reduz a foto do celular (até 1600 px, JPG) antes de enviar.
function comprimirImagem(arquivo, max = 1600, qualidade = 0.82) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(arquivo);
    const img = new Image();
    img.onload = () => {
      const escala = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * escala);
      c.height = Math.round(img.height * escala);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob(b => (b ? resolve(b) : reject(new Error('Falha ao processar a foto.'))), 'image/jpeg', qualidade);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Arquivo de imagem inválido.')); };
    img.src = url;
  });
}

function logoEl(empresa) {
  const box = el('div', { class: 'marca-logo' });
  if (empresa.logo_key) box.append(el('img', { src: API.arquivoUrl(empresa.logo_key), alt: empresa.nome_fantasia }));
  else box.textContent = iniciais(empresa.nome_fantasia);
  return box;
}

// ---------- Janela de confirmação (no lugar do confirm() do navegador) ----------
// if (!(await confirmar('Excluir este veículo?'))) return;
function confirmar(mensagem, { titulo, botao, perigo } = {}) {
  const verbo = (String(mensagem).match(/^(Excluir|Remover|Apagar|Desativar|Recusar|Cancelar|Lançar)/) || [])[1];
  const PADRAO = {
    Excluir: ['Confirmar exclusão', 'Sim, excluir', true], Remover: ['Confirmar remoção', 'Sim, remover', true],
    Apagar: ['Confirmar remoção', 'Sim, apagar', true], Desativar: ['Desativar acesso', 'Sim, desativar', true],
    Recusar: ['Recusar orçamento', 'Sim, recusar', true], Cancelar: ['Cancelar entrada', 'Sim, cancelar', true],
    Lançar: ['Confirmar lançamento', 'Sim, lançar', false]
  };
  const [t, b, p] = PADRAO[verbo] || ['Confirmar', 'Confirmar', false];
  titulo = titulo || t; botao = botao || b; perigo = perigo ?? p;

  return new Promise((resolve) => {
    const ok = el('button', { type: 'button', class: 'botao' + (perigo ? ' perigo' : '') }, botao);
    const voltar = el('button', { type: 'button', class: 'botao sec' }, 'Voltar');
    const icone = el('div', { class: 'janela-icone' + (perigo ? ' perigo' : ''), 'aria-hidden': 'true' }, perigo ? '!' : '?');
    const dlg = el('dialog', { class: 'janela', 'aria-labelledby': 'janela-titulo' },
      el('div', { class: 'janela-corpo' }, icone,
        el('div', {}, el('h2', { id: 'janela-titulo' }, titulo), el('p', {}, mensagem))),
      el('div', { class: 'janela-acoes' }, voltar, ok));
    let feito = false;
    const fechar = (v) => { if (feito) return; feito = true; dlg.close(); dlg.remove(); resolve(v); };
    ok.addEventListener('click', () => fechar(true));
    voltar.addEventListener('click', () => fechar(false));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); fechar(false); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) fechar(false); }); // clique fora
    document.body.append(dlg);
    dlg.showModal();
    (perigo ? voltar : ok).focus();
  });
}

// Janela simples só com informação (ex.: link para copiar)
function avisar(titulo, conteudo) {
  return new Promise((resolve) => {
    const fechar = el('button', { type: 'button', class: 'botao' }, 'Fechar');
    const dlg = el('dialog', { class: 'janela', 'aria-labelledby': 'janela-titulo' },
      el('div', { class: 'janela-corpo' }, el('div', {}, el('h2', { id: 'janela-titulo' }, titulo), conteudo instanceof Node ? conteudo : el('p', {}, conteudo))),
      el('div', { class: 'janela-acoes' }, fechar));
    const sair = () => { dlg.close(); dlg.remove(); resolve(); };
    fechar.addEventListener('click', sair);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); sair(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) sair(); });
    document.body.append(dlg);
    dlg.showModal();
    fechar.focus();
  });
}

// Abre um arquivo que exige login (comprovante): imagem em tela cheia, PDF em outra aba
async function abrirArquivoProtegido(caminho) {
  const r = await fetch(window.API_URL + caminho, { headers: { Authorization: 'Bearer ' + API.token() } });
  if (!r.ok) throw new Error('Não foi possível abrir o arquivo.');
  const blob = await r.blob();
  const url = URL.createObjectURL(blob);
  if (blob.type === 'application/pdf') { window.open(url, '_blank', 'noopener'); return; }
  const z = el('div', { class: 'zoom', onclick: () => { z.remove(); URL.revokeObjectURL(url); } }, el('img', { src: url, alt: 'Comprovante' }));
  document.body.append(z);
}

// Soma dias a uma data AAAA-MM-DD (para vencimentos)
function somarMeses(data, meses) {
  const [a, m, d] = data.split('-').map(Number);
  const alvo = new Date(a, m - 1 + meses, 1);
  const ultimo = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate();
  alvo.setDate(Math.min(d, ultimo));
  return alvo.toLocaleDateString('en-CA');
}
function hojeISO() { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }); }

// ---------- Crédito do desenvolvedor (aparece no menu e nas páginas públicas) ----------
const CREDITO = { texto: 'Created by @yanszaida', link: 'https://instagram.com/yanszaida' };
function linkPolitica(codigo, texto = 'Política de privacidade') {
  return el('a', { href: 'politica.html' + (codigo ? '?e=' + encodeURIComponent(codigo) : ''), target: '_blank' }, texto);
}
function creditoEl(extra) {
  const c = CREDITO.link ? el('a', { href: CREDITO.link, target: '_blank', rel: 'noopener' }, CREDITO.texto) : el('span', {}, CREDITO.texto);
  return el('div', { class: 'credito' }, extra || null, extra ? ' · ' : null, c);
}

// Baixa um arquivo que exige login (backup, dados do cliente)
async function baixarProtegido(caminho, nome) {
  const r = await fetch(window.API_URL + caminho, { headers: { Authorization: 'Bearer ' + API.token() } });
  if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.erro || 'Não foi possível baixar o arquivo.'); }
  salvarBlob(await r.blob(), nome);
}
function salvarBlob(blob, nome) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: nome });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
// Planilha CSV (abre no Excel com acentos e ; como separador)
function baixarCSV(nome, linhas) {
  const esc = (v) => { const s = v == null ? '' : typeof v === 'number' ? String(v).replace('.', ',') : String(v); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  salvarBlob(new Blob(['﻿' + linhas.map(l => l.map(esc).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), nome);
}

// ---------- Tabelas no celular ----------
// No celular cada linha da tabela vira um cartão; o nome de cada coluna vem do cabeçalho (data-label).
function rotularTabelas(raiz = document) {
  raiz.querySelectorAll('table').forEach(t => {
    const ths = [...t.querySelectorAll('thead th')].map(th => th.textContent.trim());
    if (!ths.length) return;
    t.querySelectorAll('tbody tr, tfoot tr').forEach(tr => {
      let i = 0;
      for (const td of tr.children) {
        if (!td.hasAttribute('data-label')) td.setAttribute('data-label', td.colSpan > 1 ? '' : (ths[i] || ''));
        i += td.colSpan || 1;
      }
    });
  });
}
if (typeof MutationObserver === 'function') {
  let agendado = false;
  new MutationObserver(() => {
    if (agendado) return;
    agendado = true;
    requestAnimationFrame(() => { agendado = false; rotularTabelas(); });
  }).observe(document.documentElement, { childList: true, subtree: true });
}
