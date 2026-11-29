// Mapa do carro visto de cima. Cada peça é um botão; a avaria guarda o nome da peça.
// Uso: const mapa = criarMapaCarro(div, { carroceria: 'sedan', aoClicar: (peca) => ... });
//      mapa.desenhar({ marcadas: ['Capô'], selecionada: 'Capô' });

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

const CARRO_GEOMETRIA = {
  sedan: { altura: 580, pecas: CARRO_FRENTE.concat([
    ['Teto', 'Teto', 78, 226, 144, 146],
    ['Porta traseira esq.', 'Porta T.E.', 18, 306, 40, 124],
    ['Porta traseira dir.', 'Porta T.D.', 242, 306, 40, 124],
    ['Vidro traseiro', 'Vidro tras.', 72, 378, 156, 48],
    ['Porta-malas', 'Porta-malas', 62, 432, 176, 100],
    ['Paralama traseiro esq.', 'Paral.', 18, 436, 40, 98],
    ['Paralama traseiro dir.', 'Paral.', 242, 436, 40, 98],
    ['Para-choque traseiro', 'Para-choque', 40, 540, 220, 34]
  ]) },
  hatch: { altura: 545, pecas: CARRO_FRENTE.concat([
    ['Teto', 'Teto', 78, 226, 144, 130],
    ['Porta traseira esq.', 'Porta T.E.', 18, 306, 40, 110],
    ['Porta traseira dir.', 'Porta T.D.', 242, 306, 40, 110],
    ['Vidro traseiro', 'Vidro tras.', 72, 362, 156, 42],
    ['Tampa traseira', 'Tampa tras.', 62, 410, 176, 88],
    ['Paralama traseiro esq.', 'Paral.', 18, 422, 40, 78],
    ['Paralama traseiro dir.', 'Paral.', 242, 422, 40, 78],
    ['Para-choque traseiro', 'Para-choque', 40, 506, 220, 34]
  ]) },
  picape: { altura: 610, pecas: CARRO_FRENTE.concat([
    ['Teto', 'Teto', 78, 226, 144, 90],
    ['Porta traseira esq.', 'Porta T.E.', 18, 306, 40, 80],
    ['Porta traseira dir.', 'Porta T.D.', 242, 306, 40, 80],
    ['Vidro da cabine', 'Vidro cab.', 72, 322, 156, 28],
    ['Caçamba', 'Caçamba', 62, 356, 176, 170],
    ['Lateral da caçamba esq.', 'Lateral', 18, 394, 40, 132],
    ['Lateral da caçamba dir.', 'Lateral', 242, 394, 40, 132],
    ['Tampa da caçamba', 'Tampa', 62, 532, 176, 30],
    ['Para-choque traseiro', 'Para-choque', 40, 568, 220, 34]
  ]) }
};
CARRO_GEOMETRIA.suv = CARRO_GEOMETRIA.hatch;

const PECAS_EXTRAS = ['Roda D.E.', 'Roda D.D.', 'Roda T.E.', 'Roda T.D.', 'Faróis', 'Lanternas', 'Bancos', 'Painel', 'Carpete', 'Teto interno', 'Outro'];

const CARROCERIAS = [['hatch', 'Hatch'], ['sedan', 'Sedã'], ['suv', 'SUV'], ['picape', 'Picape']];

function criarMapaCarro(alvo, { carroceria = 'sedan', aoClicar = () => {} } = {}) {
  let tipo = CARRO_GEOMETRIA[carroceria] ? carroceria : 'sedan';
  let estado = { marcadas: [], selecionada: null };

  function desenhar(novo = {}) {
    estado = { ...estado, ...novo };
    const geo = CARRO_GEOMETRIA[tipo];
    const marcadas = new Set(estado.marcadas);
    const mapa = el('div', { class: 'mapa-carro', style: `height:${geo.altura}px` }, el('span', { class: 'frente' }, 'FRENTE ↑'));
    for (const [nome, curto, x, y, w, h] of geo.pecas) {
      const cls = 'peca' + (estado.selecionada === nome ? ' sel' : marcadas.has(nome) ? ' marcada' : '');
      mapa.append(el('button', {
        type: 'button', class: cls, title: nome, 'aria-label': nome,
        style: `left:${x}px;top:${y}px;width:${w}px;height:${h}px`, onclick: () => aoClicar(nome)
      }, curto));
    }
    const extras = el('div', { class: 'chips', style: 'margin-top:12px;justify-content:center' },
      PECAS_EXTRAS.map(nome => el('button', {
        type: 'button', class: 'chip' + (estado.selecionada === nome || marcadas.has(nome) ? ' on' : ''), onclick: () => aoClicar(nome)
      }, nome)));
    alvo.replaceChildren(mapa, extras);
  }

  return {
    desenhar,
    trocarCarroceria(t) { tipo = CARRO_GEOMETRIA[t] ? t : 'sedan'; desenhar(); }
  };
}

// Abre a foto em tela cheia
function ampliarFoto(src) {
  const z = el('div', { class: 'zoom', onclick: () => z.remove() }, el('img', { src, alt: 'Foto da avaria' }));
  document.body.append(z);
}
