// Formulário de veículo reaproveitado em Clientes e Entrada.
// Marca → Modelo → Ano vêm da tabela FIPE (todos os carros vendidos no Brasil), buscada pela nossa API.
// Se a FIPE não responder, ou o carro não estiver na lista, dá para digitar à mão.

const fipeCache = {};
function fipe(caminho) {
  return (fipeCache[caminho] ||= API.req('/api/fipe' + caminho).catch((e) => { delete fipeCache[caminho]; throw e; }));
}

// Sugere a carroceria e o porte pelo nome do modelo (o usuário pode trocar)
const PALAVRAS_PICAPE = /\b(strada|toro|hilux|s10|s-10|ranger|saveiro|montana|amarok|frontier|l200|triton|oroch|maverick|rampage|tacoma|f-?250|ram|silverado|gladiator|cab\.?\s?(dupla|simples|est)|pick-?up|picape)\b/i;
const PALAVRAS_SUV = /\b(compass|renegade|commander|tracker|creta|hr-?v|kicks|t-?cross|nivus|taos|tiguan|duster|captur|sw4|pajero|outlander|eclipse cross|asx|sportage|sorento|tucson|santa fe|corolla cross|rav4|pulse|fastback|2008|3008|5008|c4 cactus|aircross|ecosport|territory|bronco|equinox|trailblazer|wrangler|cherokee|x1|x3|x5|q3|q5|q7|gla|glc|gle|evoque|discovery|defender|xc40|xc60|xc90|tiggo|haval|h6|jolion|song|yuan|wr-?v|zr-?v|cr-?v|suv)\b/i;
const PALAVRAS_SEDAN = /\b(sedan|sedã|virtus|voyage|jetta|passat|corolla|civic|city|cronos|grand siena|siena|logan|versa|sentra|hb20s|onix plus|prisma|cobalt|cruze|yaris sedan|accord|camry|a4|a3 sedan|c180|c200|c300|320i|330i|série 3|elantra|cerato|optima)\b/i;

function sugerirCarroceria(modelo) {
  if (PALAVRAS_PICAPE.test(modelo)) return { carroceria: 'picape', porte: 'G' };
  if (PALAVRAS_SUV.test(modelo)) return { carroceria: 'suv', porte: 'G' };
  if (/\bhatch\b/i.test(modelo)) return { carroceria: 'hatch', porte: 'M' };
  if (PALAVRAS_SEDAN.test(modelo)) return { carroceria: 'sedan', porte: 'M' };
  return { carroceria: 'hatch', porte: 'P' };
}

function formVeiculo(v = {}) {
  const OUTRO = '__outro';
  const opcao = (valor, texto, sel) => el('option', { value: valor, selected: !!sel }, texto);

  // Campos: cada um tem a lista (select) e um campo livre para "não encontrei"
  const marcaSel = el('select', { 'aria-label': 'Marca' }, opcao('', 'Carregando marcas...'));
  const marcaTxt = el('input', { maxlength: 60, placeholder: 'Digite a marca', style: 'display:none' });
  const filtro = el('input', { type: 'search', placeholder: 'Filtrar modelo (ex.: Civic)', style: 'display:none', 'aria-label': 'Filtrar modelo' });
  const modeloSel = el('select', { 'aria-label': 'Modelo', disabled: true }, opcao('', 'Escolha a marca primeiro'));
  const modeloTxt = el('input', { maxlength: 120, placeholder: 'Digite o modelo', style: 'display:none' });
  const anoSel = el('select', { 'aria-label': 'Ano', disabled: true }, opcao('', 'Escolha o modelo primeiro'));
  const anoTxt = el('input', { maxlength: 10, inputmode: 'numeric', placeholder: 'Ex.: 2020', style: 'display:none' });
  const placa = el('input', { name: 'placa', value: v.placa || '', maxlength: 8, style: 'text-transform:uppercase', placeholder: 'ABC1D23' });
  const cor = el('input', { name: 'cor', value: v.cor || '', maxlength: 30 });
  const porte = el('select', { name: 'porte' },
    [['P', 'P — pequeno (hatch compacto)'], ['M', 'M — médio (sedã, hatch médio)'], ['G', 'G — grande (SUV, picape, van)']]
      .map(([val, t]) => opcao(val, t, (v.porte || 'M') === val)));
  const carroceria = el('select', { name: 'carroceria' }, CARROCERIAS.map(([val, t]) => opcao(val, t, (v.carroceria || 'sedan') === val)));
  const aviso = el('span', { class: 'dica' });
  let mexeuTipo = !!v.id;   // veículo já salvo: não sobrescreve a escolha
  porte.addEventListener('change', () => { mexeuTipo = true; });
  carroceria.addEventListener('change', () => { mexeuTipo = true; });

  let modelos = [];
  const manual = (sel, txt, ligado) => { txt.style.display = ligado ? '' : 'none'; if (ligado) txt.focus(); };

  function preencherModelos(lista) {
    const f = filtro.value.trim().toLowerCase();
    const vis = f ? lista.filter(m => m.nome.toLowerCase().includes(f)) : lista;
    modeloSel.replaceChildren(opcao('', vis.length ? `Escolha o modelo (${vis.length})` : 'Nenhum modelo com esse filtro'),
      ...vis.slice(0, 400).map(m => opcao(m.codigo, m.nome, m.nome === v.modelo)), opcao(OUTRO, 'Não encontrei — digitar'));
  }

  async function aoEscolherMarca() {
    manual(marcaSel, marcaTxt, marcaSel.value === OUTRO);
    anoSel.disabled = true; anoSel.replaceChildren(opcao('', 'Escolha o modelo primeiro'));
    if (!marcaSel.value || marcaSel.value === OUTRO) {
      modeloSel.disabled = marcaSel.value !== OUTRO;
      filtro.style.display = 'none';
      modeloSel.replaceChildren(marcaSel.value === OUTRO ? opcao(OUTRO, 'Digitar modelo', true) : opcao('', 'Escolha a marca primeiro'));
      manual(modeloSel, modeloTxt, marcaSel.value === OUTRO);
      return;
    }
    modeloSel.disabled = true; modeloSel.replaceChildren(opcao('', 'Carregando modelos...'));
    try {
      modelos = await fipe(`/marcas/${marcaSel.value}/modelos`);
      modeloSel.disabled = false; filtro.style.display = '';
      preencherModelos(modelos);
      if (modeloSel.value) aoEscolherModelo();
    } catch (e) {
      aviso.textContent = e.message;
      modeloSel.replaceChildren(opcao(OUTRO, 'Digitar modelo', true)); modeloSel.disabled = false; manual(modeloSel, modeloTxt, true);
    }
  }

  async function aoEscolherModelo() {
    manual(modeloSel, modeloTxt, modeloSel.value === OUTRO);
    const nome = textoModelo();
    if (nome && !mexeuTipo) {
      const s = sugerirCarroceria(nome);
      carroceria.value = s.carroceria; porte.value = s.porte;
      carroceria.dispatchEvent(new Event('change'));
      mexeuTipo = false;
      aviso.textContent = 'Carroceria e porte sugeridos pelo modelo — confira e troque se precisar.';
    }
    if (!modeloSel.value || modeloSel.value === OUTRO) { anoSel.replaceChildren(opcao(OUTRO, 'Digitar ano', true)); anoSel.disabled = false; manual(anoSel, anoTxt, true); return; }
    anoSel.disabled = true; anoSel.replaceChildren(opcao('', 'Carregando anos...'));
    try {
      const anos = await fipe(`/marcas/${marcaSel.value}/modelos/${modeloSel.value}/anos`);
      const lista = [...new Set(anos.map(a => a.nome.split(' ')[0]))];   // "2020 Gasolina" -> "2020"
      anoSel.replaceChildren(opcao('', 'Escolha o ano'), ...lista.map(a => opcao(a, a === '32000' ? 'Zero km' : a, a === v.ano)), opcao(OUTRO, 'Outro — digitar'));
      anoSel.disabled = false;
    } catch { anoSel.replaceChildren(opcao(OUTRO, 'Digitar ano', true)); anoSel.disabled = false; manual(anoSel, anoTxt, true); }
  }

  marcaSel.addEventListener('change', () => { mexeuTipo = false; aoEscolherMarca(); });
  modeloSel.addEventListener('change', aoEscolherModelo);
  anoSel.addEventListener('change', () => manual(anoSel, anoTxt, anoSel.value === OUTRO));
  filtro.addEventListener('input', () => preencherModelos(modelos));

  const textoMarca = () => (marcaSel.value === OUTRO || !marcaSel.value ? marcaTxt.value : marcaSel.selectedOptions[0].textContent);
  const textoModelo = () => (modeloSel.value === OUTRO || !modeloSel.value ? modeloTxt.value : modeloSel.selectedOptions[0].textContent);
  const textoAno = () => (anoSel.value === OUTRO || !anoSel.value ? anoTxt.value : (anoSel.value === '32000' ? String(new Date().getFullYear()) : anoSel.value));

  (async () => {
    try {
      const marcas = await fipe('/marcas');
      marcaSel.replaceChildren(opcao('', `Escolha a marca (${marcas.length})`),
        ...marcas.map(m => opcao(m.codigo, m.nome, v.marca && m.nome.toLowerCase() === v.marca.toLowerCase())), opcao(OUTRO, 'Não encontrei — digitar'));
      if (v.marca && !marcaSel.value) { marcaSel.value = OUTRO; marcaTxt.value = v.marca; }
      if (marcaSel.value && marcaSel.value !== OUTRO) {
        await aoEscolherMarca();
        if (v.modelo && !modeloSel.value) { modeloSel.value = OUTRO; modeloTxt.value = v.modelo; manual(modeloSel, modeloTxt, true); }
        if (v.ano && !anoSel.value) { anoSel.replaceChildren(opcao(OUTRO, 'Digitar ano', true)); anoSel.disabled = false; anoTxt.value = v.ano; manual(anoSel, anoTxt, true); }
      } else if (marcaSel.value === OUTRO) {
        marcaTxt.style.display = ''; modeloSel.replaceChildren(opcao(OUTRO, 'Digitar modelo', true)); modeloSel.disabled = false;
        modeloTxt.value = v.modelo || ''; modeloTxt.style.display = '';
        anoSel.replaceChildren(opcao(OUTRO, 'Digitar ano', true)); anoSel.disabled = false; anoTxt.value = v.ano || ''; anoTxt.style.display = '';
      }
    } catch (e) {
      // FIPE fora do ar: tudo digitado
      aviso.textContent = e.message;
      for (const [s, t, val, rot] of [[marcaSel, marcaTxt, v.marca, 'Digitar marca'], [modeloSel, modeloTxt, v.modelo, 'Digitar modelo'], [anoSel, anoTxt, v.ano, 'Digitar ano']]) {
        s.replaceChildren(opcao(OUTRO, rot, true)); s.disabled = false; t.value = val || ''; t.style.display = '';
      }
    }
  })();

  const raiz = el('div', { class: 'grade' },
    el('label', {}, 'Marca', marcaSel, marcaTxt),
    el('label', {}, 'Modelo', filtro, modeloSel, modeloTxt),
    el('label', {}, 'Ano', anoSel, anoTxt),
    el('label', {}, 'Placa', placa),
    el('label', {}, 'Cor', cor),
    el('label', {}, 'Porte (define o preço)', porte),
    el('label', {}, 'Carroceria (define o desenho)', carroceria),
    el('div', { class: 'inteiro' }, aviso));

  return {
    el: raiz,
    carroceria,
    porte,
    dados() {
      return { marca: textoMarca(), modelo: textoModelo(), ano: textoAno(), placa: placa.value, cor: cor.value, porte: porte.value, carroceria: carroceria.value };
    }
  };
}
