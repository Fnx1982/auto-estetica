// Formulário de veículo reaproveitado em Clientes e Entrada.
// Marca e modelo vêm da tabela FIPE (API pública gratuita). Se ela falhar, os campos continuam livres para digitar.

const FIPE = 'https://parallelum.com.br/fipe/api/v1/carros';
let fipeMarcas = null;

async function fipeGet(caminho) {
  const chave = 'fipe:' + caminho;
  try { const c = sessionStorage.getItem(chave); if (c) return JSON.parse(c); } catch { /* sem cache */ }
  const r = await fetch(FIPE + caminho);
  if (!r.ok) throw new Error('FIPE indisponível');
  const d = await r.json();
  try { sessionStorage.setItem(chave, JSON.stringify(d)); } catch { /* cache cheio */ }
  return d;
}

let contadorForm = 0;

function formVeiculo(v = {}) {
  const n = ++contadorForm;
  const listaMarcas = el('datalist', { id: 'fipe-marcas-' + n });
  const listaModelos = el('datalist', { id: 'fipe-modelos-' + n });
  const campo = (nome, rotulo, attrs = {}) => {
    const inp = el('input', { name: nome, value: v[nome] ?? '', ...attrs });
    return { inp, label: el('label', {}, rotulo, inp) };
  };
  const marca = campo('marca', 'Marca', { list: listaMarcas.id, autocomplete: 'off', maxlength: 60 });
  const modelo = campo('modelo', 'Modelo', { list: listaModelos.id, autocomplete: 'off', maxlength: 120 });
  const ano = campo('ano', 'Ano', { maxlength: 10, inputmode: 'numeric' });
  const placa = campo('placa', 'Placa', { maxlength: 8, style: 'text-transform:uppercase' });
  const cor = campo('cor', 'Cor', { maxlength: 30 });
  const porte = el('select', { name: 'porte' },
    [['P', 'P — pequeno (hatch compacto)'], ['M', 'M — médio (sedã, hatch médio)'], ['G', 'G — grande (SUV, picape, van)']]
      .map(([val, t]) => el('option', { value: val, selected: (v.porte || 'M') === val }, t)));
  const carroceria = el('select', { name: 'carroceria' },
    CARROCERIAS.map(([val, t]) => el('option', { value: val, selected: (v.carroceria || 'sedan') === val }, t)));
  const aviso = el('span', { class: 'dica' });

  const raiz = el('div', { class: 'grade' },
    marca.label, modelo.label, ano.label, placa.label, cor.label,
    el('label', {}, 'Porte (define o preço)', porte),
    el('label', {}, 'Carroceria (define o desenho do mapa)', carroceria),
    el('div', { class: 'inteiro' }, aviso),
    listaMarcas, listaModelos);

  async function carregarMarcas() {
    try {
      fipeMarcas = fipeMarcas || await fipeGet('/marcas');
      listaMarcas.replaceChildren(...fipeMarcas.map(m => el('option', { value: m.nome })));
    } catch { aviso.textContent = 'Lista FIPE indisponível agora — digite marca e modelo.'; }
  }
  async function carregarModelos() {
    const m = (fipeMarcas || []).find(x => x.nome.toLowerCase() === marca.inp.value.trim().toLowerCase());
    if (!m) { listaModelos.replaceChildren(); return; }
    try {
      const d = await fipeGet('/marcas/' + m.codigo + '/modelos');
      listaModelos.replaceChildren(...d.modelos.map(x => el('option', { value: x.nome })));
    } catch { /* segue livre */ }
  }
  marca.inp.addEventListener('change', carregarModelos);
  carregarMarcas().then(carregarModelos);

  return {
    el: raiz,
    carroceria,
    dados() {
      return {
        marca: marca.inp.value, modelo: modelo.inp.value, ano: ano.inp.value, placa: placa.inp.value,
        cor: cor.inp.value, porte: porte.value, carroceria: carroceria.value
      };
    }
  };
}
