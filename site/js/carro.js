// Mapa de avarias com 5 vistas do carro: frente, lateral esquerda, traseira, lateral direita e de cima.
// Gira com as setas, com os pontinhos ou arrastando o desenho para o lado.
// A mesma peça tem o mesmo nome em todas as vistas (ex.: "Porta traseira esq."), então a marcação aparece em todas.
//
// Uso: const mapa = criarMapaCarro(div, { carroceria: 'sedan', aoClicar: (peca) => ... });
//      mapa.desenhar({ marcadas: ['Capô'], selecionada: 'Capô' });
//      mapa.trocarCarroceria('suv');

const CARROCERIAS = [['hatch', 'Hatch'], ['sedan', 'Sedã'], ['suv', 'SUV'], ['picape', 'Picape']];
const VISTAS = [['frente', 'Frente'], ['esq', 'Lateral esquerda'], ['traseira', 'Traseira'], ['dir', 'Lateral direita'], ['cima', 'Vista de cima']];
const PECAS_EXTRAS = ['Bancos', 'Painel', 'Volante', 'Carpete', 'Teto interno', 'Portas (forro)', 'Outro'];

// ---------- Perfil lateral (desenhado com o carro virado para a esquerda) ----------
const PERFIL = {
  sedan: {
    fim: 612, rodas: [130, 500], r: 34, cy: 196, chao: 200,
    topo: [[30, 150], [45, 128], [205, 120], [470, 118], [590, 116], [612, 140]],
    cabine: [[205, 120], [255, 55], [400, 55], [470, 118]],
    segmentos: [['Para-choque dianteiro', 30, 72, 0], ['Paralama dianteiro', 72, 205, 1], ['Porta dianteira', 205, 320, 1], ['Porta traseira', 320, 430, 1], ['Paralama traseiro', 430, 578, 1], ['Para-choque traseiro', 578, 612, 0]],
    vidros: [['Vidro porta dianteira', [[215, 118], [258, 64], [318, 60], [318, 118]]], ['Vidro porta traseira', [[322, 118], [322, 60], [395, 60], [452, 116]]]]
  },
  hatch: {
    fim: 558, rodas: [130, 452], r: 34, cy: 196, chao: 200,
    topo: [[30, 150], [45, 128], [205, 120], [520, 116], [548, 112], [558, 140]],
    cabine: [[205, 120], [255, 55], [462, 52], [540, 112]],
    segmentos: [['Para-choque dianteiro', 30, 72, 0], ['Paralama dianteiro', 72, 205, 1], ['Porta dianteira', 205, 320, 1], ['Porta traseira', 320, 430, 1], ['Paralama traseiro', 430, 530, 1], ['Para-choque traseiro', 530, 558, 0]],
    vidros: [['Vidro porta dianteira', [[215, 118], [258, 64], [318, 60], [318, 118]]], ['Vidro porta traseira', [[322, 118], [322, 60], [426, 58], [426, 118]]], ['Vidro lateral traseiro', [[430, 118], [430, 58], [458, 56], [525, 112]]]]
  },
  suv: {
    fim: 574, rodas: [135, 478], r: 38, cy: 192, chao: 196,
    topo: [[30, 145], [42, 118], [200, 108], [540, 104], [565, 100], [574, 140]],
    cabine: [[200, 108], [248, 40], [520, 36], [560, 100]],
    segmentos: [['Para-choque dianteiro', 30, 68, 0], ['Paralama dianteiro', 68, 200, 1], ['Porta dianteira', 200, 318, 1], ['Porta traseira', 318, 430, 1], ['Paralama traseiro', 430, 548, 1], ['Para-choque traseiro', 548, 574, 0]],
    vidros: [['Vidro porta dianteira', [[210, 106], [252, 46], [316, 44], [316, 106]]], ['Vidro porta traseira', [[320, 106], [320, 44], [428, 42], [428, 104]]], ['Vidro lateral traseiro', [[432, 104], [432, 42], [515, 40], [548, 100]]]]
  },
  picape: {
    fim: 620, rodas: [130, 505], r: 36, cy: 194, chao: 198,
    topo: [[30, 148], [44, 124], [205, 116], [378, 116], [381, 106], [612, 106], [620, 140]],
    cabine: [[205, 116], [255, 50], [370, 50], [378, 116]],
    segmentos: [['Para-choque dianteiro', 30, 72, 0], ['Paralama dianteiro', 72, 205, 1], ['Porta dianteira', 205, 295, 1], ['Porta traseira', 295, 378, 1], ['Lateral da caçamba', 378, 600, 1], ['Para-choque traseiro', 600, 620, 0]],
    vidros: [['Vidro porta dianteira', [[215, 114], [258, 58], [293, 56], [293, 114]]], ['Vidro porta traseira', [[297, 114], [297, 56], [365, 54], [372, 112]]]]
  }
};

// Partes de frente e traseira mudam de altura conforme a carroceria
const ALTURA = { sedan: 0, hatch: 4, suv: 22, picape: 20 };
const NOME_TAMPA = { sedan: 'Porta-malas', hatch: 'Tampa traseira', suv: 'Tampa traseira', picape: 'Tampa da caçamba' };
const NOME_VIDRO_TRAS = { sedan: 'Vidro traseiro', hatch: 'Vidro traseiro', suv: 'Vidro traseiro', picape: 'Vidro da cabine' };

function interp(pts, x) {
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
    if (x >= x1 && x <= x2) return y1 + (y2 - y1) * ((x - x1) / (x2 - x1 || 1));
  }
  return pts[x < pts[0][0] ? 0 : pts.length - 1][1];
}

function baseY(p, x) {
  let y = p.chao;
  const R = p.r + 8;
  for (const cx of p.rodas) {
    const d = x - cx;
    if (Math.abs(d) < R) y = Math.min(y, p.cy - Math.sqrt(R * R - d * d) + 4);
  }
  if (x < 42 || x > p.fim - 12) y = Math.min(y, p.chao - 8);
  return y;
}

function banda(p, x1, x2) {
  const pts = [];
  for (let x = x1; x < x2; x += 6) pts.push([x, interp(p.topo, x)]);
  pts.push([x2, interp(p.topo, x2)]);
  for (let x = x2; x > x1; x -= 3) pts.push([x, baseY(p, x)]);
  pts.push([x1, baseY(p, x1)]);
  return pts;
}

// Monta a lista de formas de uma vista: { nome, pts | circulo, decor }
function formasLateral(tipo, lado) {
  const p = PERFIL[tipo];
  const suf = lado === 'esq' ? ' esq.' : ' dir.';
  const L = lado === 'esq' ? 'E' : 'D';
  const espelho = (pts) => (lado === 'esq' ? pts : pts.map(([x, y]) => [p.fim + 30 - x, y]));
  const ex = (x) => (lado === 'esq' ? x : p.fim + 30 - x);
  const f = [];
  f.push({ decor: true, pts: espelho([[0, p.cy + p.r], [p.fim + 30, p.cy + p.r]]), linha: true });
  f.push({ nome: 'Teto', pts: espelho(p.cabine) });
  for (const [nome, pts] of p.vidros) f.push({ nome: nome + suf, pts: espelho(pts), vidro: true });
  for (const [nome, a, b, lateral] of p.segmentos) f.push({ nome: lateral ? nome + suf : nome, pts: espelho(banda(p, a, b)) });
  const xr = p.cabine[0][0] + 12;
  f.push({ nome: 'Retrovisor' + suf, pts: espelho([[xr - 4, interp(p.topo, xr) - 2], [xr + 20, interp(p.topo, xr) - 14], [xr + 26, interp(p.topo, xr) - 4], [xr + 6, interp(p.topo, xr) + 6]]) });
  p.rodas.forEach((cx, i) => f.push({ nome: `Roda ${i === 0 ? 'D' : 'T'}.${L}.`, circulo: [ex(cx), p.cy, p.r] }));
  return { largura: p.fim + 30, altura: p.cy + p.r + 14, formas: f };
}

function formasFrente(tipo, traseira) {
  const a = ALTURA[tipo];
  const f = [];
  // Na frente, o lado esquerdo do carro fica à direita de quem olha. Na traseira, fica à esquerda.
  const esqX = (xEsq, xDir) => (traseira ? xEsq : xDir);
  const ladoNome = (base, ladoCarro) => base + (ladoCarro === 'esq' ? ' esq.' : ' dir.');
  f.push({ decor: true, linha: true, pts: [[120, 262], [520, 262]] });
  f.push({ nome: 'Teto', pts: [[232, 70 - a], [408, 70 - a], [424, 94 - a], [216, 94 - a]] });
  if (!traseira) {
    f.push({ nome: 'Para-brisa', vidro: true, pts: [[216, 96 - a], [424, 96 - a], [450, 150 - a * 0.6], [190, 150 - a * 0.6]] });
    f.push({ nome: 'Capô', pts: [[190, 152 - a * 0.6], [450, 152 - a * 0.6], [464, 182 - a * 0.3], [176, 182 - a * 0.3]] });
    f.push({ nome: 'Grade', pts: [[250, 184 - a * 0.3], [390, 184 - a * 0.3], [384, 206], [256, 206]] });
    f.push({ nome: ladoNome('Farol', 'dir'), pts: [[178, 184 - a * 0.3], [246, 184 - a * 0.3], [250, 204], [182, 200]] });
    f.push({ nome: ladoNome('Farol', 'esq'), pts: [[394, 184 - a * 0.3], [462, 184 - a * 0.3], [458, 200], [390, 204]] });
    f.push({ nome: 'Para-choque dianteiro', pts: [[172, 208], [468, 208], [470, 236], [460, 246], [180, 246], [170, 236]] });
  } else {
    f.push({ nome: NOME_VIDRO_TRAS[tipo], vidro: true, pts: [[216, 96 - a], [424, 96 - a], [446, 146 - a * 0.6], [194, 146 - a * 0.6]] });
    f.push({ nome: NOME_TAMPA[tipo], pts: [[194, 148 - a * 0.6], [446, 148 - a * 0.6], [452, 196], [188, 196]] });
    f.push({ nome: ladoNome('Lanterna', 'esq'), pts: [[176, 152 - a * 0.6], [222, 152 - a * 0.6], [222, 192], [178, 192]] });
    f.push({ nome: ladoNome('Lanterna', 'dir'), pts: [[418, 152 - a * 0.6], [464, 152 - a * 0.6], [462, 192], [418, 192]] });
    f.push({ nome: 'Para-choque traseiro', pts: [[172, 200], [468, 200], [470, 236], [460, 246], [180, 246], [170, 236]] });
  }
  f.push({ nome: ladoNome('Retrovisor', esqX('esq', 'dir')), pts: [[140, 140 - a * 0.6], [170, 146 - a * 0.6], [170, 160 - a * 0.6], [142, 158 - a * 0.6]] });
  f.push({ nome: ladoNome('Retrovisor', esqX('dir', 'esq')), pts: [[500, 140 - a * 0.6], [470, 146 - a * 0.6], [470, 160 - a * 0.6], [498, 158 - a * 0.6]] });
  const eixo = traseira ? 'T' : 'D';
  f.push({ nome: `Roda ${eixo}.${esqX('E', 'D')}.`, pts: [[182, 246], [230, 246], [230, 262], [182, 262]], pneu: true });
  f.push({ nome: `Roda ${eixo}.${esqX('D', 'E')}.`, pts: [[410, 246], [458, 246], [458, 262], [410, 262]], pneu: true });
  return { largura: 640, altura: 272, formas: f };
}

// ---------- Vista de cima (a mesma de antes) ----------
const CARRO_FRENTE = [
  ['Para-choque dianteiro', 'Para-choque', 40, 14, 220, 34],
  ['Capô', 'Capô', 62, 54, 176, 108],
  ['Paralama dianteiro esq.', 'Paral.', 18, 62, 40, 108],
  ['Paralama dianteiro dir.', 'Paral.', 242, 62, 40, 108],
  ['Para-brisa', 'Para-brisa', 72, 168, 156, 52],
  ['Porta dianteira esq.', 'Porta D.E.', 18, 176, 40, 124],
  ['Porta dianteira dir.', 'Porta D.D.', 242, 176, 40, 124],
  ['Retrovisor esq.', 'R', 0, 184, 16, 30],
  ['Retrovisor dir.', 'R', 284, 184, 16, 30]
];
const CARRO_CIMA = {
  sedan: { altura: 580, pecas: CARRO_FRENTE.concat([
    ['Teto', 'Teto', 78, 226, 144, 146], ['Porta traseira esq.', 'Porta T.E.', 18, 306, 40, 124], ['Porta traseira dir.', 'Porta T.D.', 242, 306, 40, 124],
    ['Vidro traseiro', 'Vidro tras.', 72, 378, 156, 48], ['Porta-malas', 'Porta-malas', 62, 432, 176, 100],
    ['Paralama traseiro esq.', 'Paral.', 18, 436, 40, 98], ['Paralama traseiro dir.', 'Paral.', 242, 436, 40, 98], ['Para-choque traseiro', 'Para-choque', 40, 540, 220, 34]]) },
  hatch: { altura: 545, pecas: CARRO_FRENTE.concat([
    ['Teto', 'Teto', 78, 226, 144, 130], ['Porta traseira esq.', 'Porta T.E.', 18, 306, 40, 110], ['Porta traseira dir.', 'Porta T.D.', 242, 306, 40, 110],
    ['Vidro traseiro', 'Vidro tras.', 72, 362, 156, 42], ['Tampa traseira', 'Tampa tras.', 62, 410, 176, 88],
    ['Paralama traseiro esq.', 'Paral.', 18, 422, 40, 78], ['Paralama traseiro dir.', 'Paral.', 242, 422, 40, 78], ['Para-choque traseiro', 'Para-choque', 40, 506, 220, 34]]) },
  picape: { altura: 610, pecas: CARRO_FRENTE.concat([
    ['Teto', 'Teto', 78, 226, 144, 90], ['Porta traseira esq.', 'Porta T.E.', 18, 306, 40, 80], ['Porta traseira dir.', 'Porta T.D.', 242, 306, 40, 80],
    ['Vidro da cabine', 'Vidro cab.', 72, 322, 156, 28], ['Caçamba', 'Caçamba', 62, 356, 176, 170],
    ['Lateral da caçamba esq.', 'Lateral', 18, 394, 40, 132], ['Lateral da caçamba dir.', 'Lateral', 242, 394, 40, 132],
    ['Tampa da caçamba', 'Tampa', 62, 532, 176, 30], ['Para-choque traseiro', 'Para-choque', 40, 568, 220, 34]]) }
};
CARRO_CIMA.suv = CARRO_CIMA.hatch;

// ---------- Desenho ----------
const SVGNS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs = {}, ...filhos) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  for (const f of filhos) if (f != null) e.append(f);
  return e;
}

function rotulo(nome) {
  const regras = [[/^Porta dianteira/, 'Porta D.'], [/^Porta traseira/, 'Porta T.'], [/^Paralama/, 'Paralama'], [/^Para-choque/, 'Para-choque'],
    [/^Vidro porta|^Vidro lateral/, 'Vidro'], [/^Lateral da caçamba/, 'Caçamba'], [/^Lanterna/, 'Lanterna'], [/^Farol/, 'Farol'],
    [/^Roda|^Retrovisor/, ''], [/^Vidro da cabine/, 'Vidro cab.']];
  for (const [re, t] of regras) if (re.test(nome)) return t;
  return nome;
}

function cores(nome, estado, forma) {
  if (estado.selecionada === nome) return { fill: 'var(--cor)', stroke: '#0F172A', sw: 2.5 };
  if (estado.marcadas.has(nome)) return { fill: '#FDBA74', stroke: '#EA580C', sw: 2.5 };
  if (forma.pneu || forma.circulo) return { fill: '#3A404C', stroke: '#1F232C', sw: 1.5 };
  if (forma.vidro) return { fill: '#DCEAF5', stroke: '#7B8794', sw: 1.5 };
  return { fill: '#E9ECF1', stroke: '#7B8794', sw: 1.5 };
}

function desenharSvg(vista, estado, aoClicar, larguraTela = 620) {
  // escala real do desenho na tela: no celular o texto precisa ser maior em unidades do desenho para continuar legível
  const escala = Math.min(1, Math.min(620, larguraTela) / vista.largura);
  const s = svg('svg', { viewBox: `0 0 ${vista.largura} ${vista.altura}`, width: '100%', role: 'img', 'aria-label': 'Desenho do carro', style: 'max-width:620px;display:block;margin:0 auto;touch-action:pan-y' });
  for (const forma of vista.formas) {
    if (forma.decor) {
      s.append(svg('polyline', { points: forma.pts.map(p => p.join(',')).join(' '), fill: 'none', stroke: '#C6CBD3', 'stroke-width': 2, 'stroke-dasharray': '6 6' }));
      continue;
    }
    const c = cores(forma.nome, estado, forma);
    const comum = { fill: c.fill, stroke: c.stroke, 'stroke-width': c.sw, 'stroke-linejoin': 'round', style: 'cursor:pointer', tabindex: 0, role: 'button', 'aria-label': forma.nome };
    const el1 = forma.circulo
      ? svg('g', {}, svg('circle', { cx: forma.circulo[0], cy: forma.circulo[1], r: forma.circulo[2], ...comum }),
          svg('circle', { cx: forma.circulo[0], cy: forma.circulo[1], r: forma.circulo[2] * 0.5, fill: estado.selecionada === forma.nome || estado.marcadas.has(forma.nome) ? '#fff' : '#9AA3AF', 'pointer-events': 'none' }))
      : svg('polygon', { points: forma.pts.map(p => p.map(n => Math.round(n * 10) / 10).join(',')).join(' '), ...comum });
    el1.append(svg('title', {}, forma.nome));
    const clicar = () => aoClicar(forma.nome);
    el1.addEventListener('click', clicar);
    el1.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); clicar(); } });
    s.append(el1);
    // rótulo no centro das peças grandes
    if (forma.pts && !forma.pneu) {
      const xs = forma.pts.map(p => p[0]), ys = forma.pts.map(p => p[1]);
      const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
      const t = rotulo(forma.nome);
      // tamanho na tela entre 10 e 12 px; só mostra se couber na peça
      const fs = Math.max(h > 22 ? 12 : 10, 10 / escala);
      if (t && t.length * fs * 0.55 < w - 4 && fs * 1.1 < h) {
        // um pouco acima do centro, para não cair em cima da roda nos paralamas
        s.append(svg('text', { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: Math.min(...ys) + h * 0.38 + fs * 0.35, 'text-anchor': 'middle',
          'font-size': Math.round(fs * 10) / 10, 'font-weight': 600, 'font-family': 'Inter, sans-serif', fill: estado.selecionada === forma.nome ? 'var(--cor-texto)' : '#3A404C', 'pointer-events': 'none' }, t));
      }
    }
  }
  return s;
}

function desenharCima(tipo, estado, aoClicar, larguraTela = 600) {
  const geo = CARRO_CIMA[tipo];
  const k = Math.min(1, (larguraTela - 4) / 300); // a vista de cima é desenhada com 300 px de largura
  const mapa = el('div', { class: 'mapa-carro', style: `height:${geo.altura}px;${k < 1 ? `transform:scale(${k.toFixed(3)});transform-origin:top left;margin:0` : ''}` }, el('span', { class: 'frente' }, 'FRENTE ↑'));
  for (const [nome, curto, x, y, w, h] of geo.pecas) {
    const cls = 'peca' + (estado.selecionada === nome ? ' sel' : estado.marcadas.has(nome) ? ' marcada' : '');
    mapa.append(el('button', { type: 'button', class: cls, title: nome, 'aria-label': nome,
      style: `left:${x}px;top:${y}px;width:${w}px;height:${h}px`, onclick: () => aoClicar(nome) }, curto));
  }
  if (k < 1) return el('div', { style: `width:${Math.floor(300 * k)}px;height:${Math.ceil(geo.altura * k)}px;margin:0 auto` }, mapa);
  return mapa;
}

function criarMapaCarro(alvo, { carroceria = 'sedan', aoClicar = () => {} } = {}) {
  let tipo = PERFIL[carroceria] ? carroceria : 'sedan';
  let vistaIdx = 1; // começa na lateral esquerda
  let estado = { marcadas: new Set(), selecionada: null };
  const tem3D = typeof criarCarro3D === 'function' && webglDisponivel();
  // se o 3D já falhou neste aparelho, começa direto nas vistas 2D (dá para tentar o 3D de novo no botão)
  let falhou3D = false;
  try { falhou3D = localStorage.getItem('ae_3d_falhou') === '1'; } catch { /* ok */ }
  let modo = tem3D && !falhou3D ? '3d' : 'vistas';
  let inst3D = null, carregando3D = false;

  const area = el('div', { style: 'min-height:140px;display:flex;align-items:center;justify-content:center;width:100%' });
  const area3D = el('div', { style: 'width:100%;display:none' });
  const titulo = el('b', { style: 'flex:1;min-width:0;text-align:center;font-size:15px' });
  const modos = el('div', { class: 'chips', style: 'justify-content:center' });
  const pontos = el('div', { class: 'chips', style: 'justify-content:center;gap:6px' });
  const extras = el('div', { class: 'chips', style: 'justify-content:center' });
  const ajuda = el('div', { class: 'dica', style: 'text-align:center' });
  const girar = (d) => { vistaIdx = (vistaIdx + d + VISTAS.length) % VISTAS.length; render(); };
  const controles = el('div', { style: 'display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:nowrap;max-width:460px;margin:0 auto;width:100%' },
    el('button', { type: 'button', class: 'botao sec peq', style: 'flex:none', 'aria-label': 'Girar para a esquerda', onclick: () => girar(-1) }, '⟲'),
    titulo,
    el('button', { type: 'button', class: 'botao sec peq', style: 'flex:none', 'aria-label': 'Girar para a direita', onclick: () => girar(1) }, '⟳'));

  // arrastar para o lado também gira (vistas 2D)
  let inicioX = null;
  area.addEventListener('pointerdown', (e) => { inicioX = e.clientX; });
  area.addEventListener('pointerup', (e) => {
    if (inicioX != null && Math.abs(e.clientX - inicioX) > 60) girar(e.clientX < inicioX ? 1 : -1);
    inicioX = null;
  });

  alvo.replaceChildren(el('div', { style: 'display:flex;flex-direction:column;gap:12px;width:100%' },
    modos, controles, pontos, area, area3D, ajuda,
    el('div', { class: 'dica', style: 'text-align:center' }, 'Interior e outros'), extras));

  async function garantir3D() {
    if (inst3D || carregando3D) return;
    carregando3D = true;
    area3D.replaceChildren(el('div', { class: 'vazio', style: 'text-align:center' }, 'Carregando o carro 3D...'));
    const falhar = (e) => {
      if (e) console.error(e);
      try { localStorage.setItem('ae_3d_falhou', '1'); } catch { /* ok */ }
      if (inst3D) { try { inst3D.destruir(); } catch { /* ok */ } }
      inst3D = null; area3D.replaceChildren();
      modo = 'vistas';
      ajuda.textContent = 'O 3D não abriu neste aparelho. Usando as vistas 2D.';
      render();
    };
    try {
      inst3D = await criarCarro3D(area3D, { carroceria: tipo, aoClicar, aoFalhar: () => falhar(new Error('WebGL perdido')) });
      inst3D.desenhar(estado);
      try { localStorage.removeItem('ae_3d_falhou'); } catch { /* ok */ }
    } catch (e) {
      carregando3D = false;
      return falhar(e);
    }
    carregando3D = false;
    render();
  }

  function render() {
    modos.replaceChildren(...(tem3D ? [['3d', 'Carro 3D'], ['vistas', 'Vistas 2D']] : []).map(([v, t]) =>
      el('button', { type: 'button', class: 'chip' + (modo === v ? ' on' : ''), onclick: () => { modo = v; if (v === '3d') ajuda.textContent = ''; render(); } }, t)));
    const [id, nome] = VISTAS[vistaIdx];
    if (modo === '3d') {
      controles.style.display = 'none';
      area.style.display = 'none'; area3D.style.display = '';
      if (!ajuda.textContent.startsWith('O 3D')) ajuda.textContent = 'Arraste para girar · roda do mouse ou dois dedos para aproximar · clique na peça';
      pontos.replaceChildren(...[['livre', 'Inicial'], ...VISTAS].map(([v, n]) => el('button', { type: 'button', class: 'chip',
        style: 'padding:6px 10px;min-height:32px;font-size:12px', onclick: () => inst3D && inst3D.vista(v) }, n.replace('Lateral ', 'Lat. ').replace('Vista de ', ''))));
      if (!inst3D) garantir3D(); else { inst3D.trocarCarroceria(tipo); inst3D.desenhar(estado); }
    } else {
      controles.style.display = '';
      area.style.display = 'flex'; area3D.style.display = 'none';
      ajuda.textContent = ajuda.textContent.startsWith('O 3D') ? ajuda.textContent : 'Use Girar, os botões das vistas ou arraste o desenho para o lado';
      titulo.textContent = nome;
      pontos.replaceChildren(...VISTAS.map(([v, n], i) => el('button', { type: 'button', class: 'chip' + (i === vistaIdx ? ' on' : ''),
        style: 'padding:6px 10px;min-height:32px;font-size:12px', onclick: () => { vistaIdx = i; render(); } }, n.replace('Lateral ', 'Lat. ').replace('Vista de ', ''))));
      let conteudo;
      const larg = area.clientWidth || alvo.clientWidth || 600;
      if (id === 'cima') conteudo = desenharCima(tipo, estado, aoClicar, larg);
      else if (id === 'esq' || id === 'dir') conteudo = desenharSvg(formasLateral(tipo, id), estado, aoClicar, larg);
      else conteudo = desenharSvg(formasFrente(tipo, id === 'traseira'), estado, aoClicar, larg);
      area.replaceChildren(conteudo);
    }
    extras.replaceChildren(...PECAS_EXTRAS.map(n => el('button', { type: 'button', class: 'chip' + (estado.selecionada === n || estado.marcadas.has(n) ? ' on' : ''), onclick: () => aoClicar(n) }, n)));
  }

  function desenhar(novo = {}) {
    if (novo.marcadas) estado.marcadas = new Set(novo.marcadas);
    if ('selecionada' in novo) estado.selecionada = novo.selecionada;
    estado = { ...estado };
    render();
  }

  render();
  // girar o celular/tablet muda a largura: redesenha as vistas 2D no tamanho novo
  let ultimaLarg = alvo.clientWidth;
  if (window.ResizeObserver) new ResizeObserver(() => {
    const w = alvo.clientWidth;
    if (w && Math.abs(w - ultimaLarg) > 16) { ultimaLarg = w; if (modo === 'vistas') render(); }
  }).observe(alvo);
  return {
    desenhar,
    trocarCarroceria(t) { tipo = PERFIL[t] ? t : 'sedan'; render(); }
  };
}

// Abre a foto em tela cheia
function ampliarFoto(src) {
  const z = el('div', { class: 'zoom', onclick: () => z.remove() }, el('img', { src, alt: 'Foto da avaria' }));
  document.body.append(z);
}
