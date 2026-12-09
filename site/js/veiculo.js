// Formulário de veículo reaproveitado em Clientes, Entrada e Orçamento.
// Um campo só para marca + modelo: digite qualquer parte ("civic si", "toro volcano", "onix plus")
// e escolha na lista. A lista vem de dados/veiculos.json (Tabela FIPE com todas as marcas e modelos do Brasil).
// Se o carro não estiver na lista, é só deixar o texto digitado.

let catalogoPromessa = null;
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function carregarCatalogo() {
  catalogoPromessa ||= fetch('dados/veiculos.json')
    .then(r => { if (!r.ok) throw new Error('catálogo'); return r.json(); })
    .then(d => {
      const itens = [];
      for (const [marca, modelos] of Object.entries(d.marcas)) {
        const curta = marca.replace(/^(VW|GM) - /i, '');
        for (const modelo of modelos) itens.push({ marca, modelo, chave: semAcento(curta + ' ' + modelo + ' ' + marca) });
      }
      return { itens, marcas: Object.keys(d.marcas) };
    })
    .catch(e => { catalogoPromessa = null; throw e; });
  return catalogoPromessa;
}

// Tipo de carroceria e porte pelo nome do modelo (sugestão; o usuário pode trocar)
const RE_PICAPE = /\b(strada|toro|titano|hilux|s10|s-10|ranger|saveiro|montana|amarok|frontier|l200|triton|oroch|maverick|rampage|dakota|1500|2500|3500|f-?250|f-?1000|silverado|gladiator|tacoma|poer|shark|tunland|pick-?up|picape|pik-up|cab\.?\s?(dupla|simples|est)|\bcd\b|\bcs\b)\b/i;
const RE_VAN = /\b(kombi|ducato|sprinter|master|daily|boxer|jumper|trafic|topic|hr\b|bongo|van|furg[aã]o|minibus|transit|expert|scudo|jumpy|delivery|towner|besta|h-?1\b|h100|spin|doblo|carnival|sienna|odyssey|grand caravan|town & country|sharan|zafira|livina|meriva|idea\b)/i;
const RE_SUV = /\b(compass|renegade|commander|avenger|tracker|creta|hr-?v|kicks|t-?cross|nivus|taos|tera|tiguan|touareg|duster|captur|kardian|sw4|rav4|corolla cross|yaris cross|pajero|outlander|eclipse cross|asx|sportage|sorento|seltos|tucson|santa fe|ix35|pulse|fastback|2008|3008|5008|c4 cactus|aircross|basalt|ecosport|territory|bronco|edge|equinox|trailblazer|blazer|captiva|wrangler|cherokee|x1|x2|x3|x4|x5|x6|x7|q2|q3|q5|q7|q8|gla|glb|glc|gle|gls|evoque|velar|discovery|defender|range rover|xc40|xc60|xc90|ex30|tiggo|haval|h6|h7|h9|tank|jolion|song|yuan|tan|sealion|atto 3|wr-?v|zr-?v|cr-?v|pilot|cx-?3|cx-?5|cx-?9|forester|xv|outback|vitara|jimny|grand vitara|tivoli|korando|rexton|kyron|macan|cayenne|urus|dbx|cullinan|stelvio|levante|bz4x|ioniq 5|ev9|ev6|kona|venue|countryman|ex5|gs3|gs4|uni-t|cs55|cs75|b10|c10|t1|t2|s06|s08|5x|7x|001|jaecoo|omoda|suv)\b/i;
const RE_SEDAN = /\b(sedan|sed\.|sedã|virtus|voyage|jetta|passat|bora|santana|polo sedan|corolla(?! cross)|civic(?! hatch)|city(?! hatch)|accord|cronos|grand siena|siena|linea|logan|versa|sentra|altima|hb20s|onix plus|prisma|cobalt|cruze(?! sport)|vectra|astra sedan|yaris sedan|camry|fusion|focus sedan|fiesta sedan|ka sedan|elantra|azera|sonata|cerato|optima|k5|arrizo|a3 sedan|a4|a5|a6|a8|s[ée]rie 3|320i|328i|330i|520i|530i|c ?180|c ?200|c ?300|e ?250|e ?300|s ?500|lancer|jetta|king|seal|han|dolphin ev)\b/i;

function sugerirCarroceria(modelo) {
  if (RE_PICAPE.test(modelo)) return { carroceria: 'picape', porte: 'G' };
  if (RE_VAN.test(modelo)) return { carroceria: 'suv', porte: 'G' };
  if (RE_SUV.test(modelo)) return { carroceria: 'suv', porte: 'G' };
  if (/\bhatch\b/i.test(modelo)) return { carroceria: 'hatch', porte: 'M' };
  if (RE_SEDAN.test(modelo)) return { carroceria: 'sedan', porte: 'M' };
  return { carroceria: 'hatch', porte: 'P' };
}

function formVeiculo(v = {}) {
  const opcao = (valor, texto, sel) => el('option', { value: valor, selected: !!sel }, texto);
  let escolhido = v.modelo ? { marca: v.marca || '', modelo: v.modelo } : null;
  let mexeuTipo = !!v.id;   // veículo já salvo: não sobrescreve a escolha
  let resultados = [], ativo = -1;

  const busca = el('input', {
    value: [v.marca, v.modelo].filter(Boolean).join(' '), autocomplete: 'off', maxlength: 160,
    placeholder: 'Digite marca ou modelo — ex.: civic si, toro, onix plus', 'aria-label': 'Veículo (marca e modelo)',
    role: 'combobox', 'aria-expanded': 'false'
  });
  const lista = el('div', { role: 'listbox', style: 'display:none;position:absolute;left:0;right:0;top:100%;z-index:20;background:#fff;border:1px solid #D4D8DF;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.12);max-height:320px;overflow-y:auto;margin-top:4px' });
  const caixa = el('div', { style: 'position:relative' }, busca, lista);

  const anoAtual = new Date().getFullYear();
  const listaAnos = el('datalist', { id: 'anos-' + Math.random().toString(36).slice(2) }, ...Array.from({ length: anoAtual + 2 - 1950 }, (_, i) => el('option', { value: String(anoAtual + 1 - i) })));
  const ano = el('input', { name: 'ano', value: v.ano || '', inputmode: 'numeric', maxlength: 4, placeholder: String(anoAtual), list: listaAnos.id });
  ano.addEventListener('input', () => { ano.value = ano.value.replace(/\D/g, '').slice(0, 4); });
  const placa = el('input', { name: 'placa', value: v.placa || '', maxlength: 8, style: 'text-transform:uppercase', placeholder: 'ABC1D23' });
  const cor = el('input', { name: 'cor', value: v.cor || '', maxlength: 30 });
  const porte = el('select', { name: 'porte' },
    [['P', 'P — pequeno (hatch compacto)'], ['M', 'M — médio (sedã, hatch médio)'], ['G', 'G — grande (SUV, picape, van)']]
      .map(([val, t]) => opcao(val, t, (v.porte || 'M') === val)));
  const carroceria = el('select', { name: 'carroceria' }, CARROCERIAS.map(([val, t]) => opcao(val, t, (v.carroceria || 'sedan') === val)));
  const aviso = el('span', { class: 'dica' });
  porte.addEventListener('change', () => { mexeuTipo = true; });
  carroceria.addEventListener('change', (e) => { if (e.isTrusted) mexeuTipo = true; });

  function fechar() { lista.style.display = 'none'; busca.setAttribute('aria-expanded', 'false'); ativo = -1; }

  function escolher(item) {
    escolhido = { marca: item.marca, modelo: item.modelo };
    busca.value = item.marca.replace(/^(VW|GM) - /i, '') + ' ' + item.modelo;
    fechar();
    if (!mexeuTipo) {
      const s = sugerirCarroceria(item.modelo);
      porte.value = s.porte; carroceria.value = s.carroceria;
      carroceria.dispatchEvent(new Event('change'));
      porte.dispatchEvent(new Event('change'));
      mexeuTipo = false;
      aviso.textContent = 'Carroceria e porte preenchidos pelo modelo — confira e troque se precisar.';
    }
    ano.focus();
  }

  function desenharLista() {
    lista.replaceChildren(...resultados.map((r, i) => el('div', {
      role: 'option', 'aria-selected': i === ativo ? 'true' : 'false',
      style: `padding:10px 12px;cursor:pointer;font-size:14px;border-top:${i ? '1px solid #F0F1F3' : '0'};background:${i === ativo ? '#F0F9FF' : '#fff'}`,
      onmousedown: (e) => { e.preventDefault(); escolher(r); }
    }, el('b', {}, r.modelo), el('span', { class: 'dica', style: 'display:block' }, r.marca))));
    if (!resultados.length) lista.append(el('div', { class: 'dica', style: 'padding:10px 12px' }, 'Nenhum modelo encontrado. Pode deixar o texto digitado.'));
    lista.style.display = ''; busca.setAttribute('aria-expanded', 'true');
  }

  let timer = null;
  busca.addEventListener('input', () => {
    escolhido = null;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const termos = semAcento(busca.value).split(/\s+/).filter(Boolean);
      if (!termos.length) { fechar(); return; }
      try {
        const { itens } = await carregarCatalogo();
        const achados = itens.filter(i => termos.every(t => i.chave.includes(t)));
        const t0 = termos[0];
        achados.sort((a, b) => (semAcento(b.modelo).startsWith(t0) - semAcento(a.modelo).startsWith(t0)) || a.modelo.length - b.modelo.length);
        resultados = achados.slice(0, 40); ativo = -1;
        desenharLista();
      } catch { aviso.textContent = 'Não consegui abrir a lista de modelos. Digite marca e modelo.'; }
    }, 150);
  });
  busca.addEventListener('keydown', (e) => {
    if (lista.style.display === 'none') return;
    if (e.key === 'ArrowDown') { e.preventDefault(); ativo = Math.min(ativo + 1, resultados.length - 1); desenharLista(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); ativo = Math.max(ativo - 1, 0); desenharLista(); }
    else if (e.key === 'Enter' && ativo >= 0) { e.preventDefault(); escolher(resultados[ativo]); }
    else if (e.key === 'Escape') fechar();
  });
  busca.addEventListener('blur', () => setTimeout(fechar, 150));
  carregarCatalogo().catch(() => {});

  // Texto digitado sem escolher da lista: tenta separar a marca do começo
  function marcaModelo() {
    if (escolhido) return escolhido;
    const texto = busca.value.trim();
    return { marca: '', modelo: texto, texto };
  }

  const raiz = el('div', { class: 'grade' },
    el('label', { class: 'inteiro' }, 'Veículo (marca e modelo)', caixa),
    el('label', {}, 'Ano', ano, listaAnos),
    el('label', {}, 'Placa', placa),
    el('label', {}, 'Cor', cor),
    el('label', {}, 'Porte (define o preço)', porte),
    el('label', {}, 'Carroceria (define o desenho)', carroceria),
    el('div', { class: 'inteiro' }, aviso));

  return {
    el: raiz,
    carroceria,
    porte,
    async dados() {
      let { marca, modelo, texto } = marcaModelo();
      if (texto) {
        // "Fiat Toro" digitado sem escolher: separa a marca se ela estiver no começo
        try {
          const { marcas } = await carregarCatalogo();
          const t = semAcento(texto);
          const m = marcas.find(x => { const c = semAcento(x.replace(/^(VW|GM) - /i, '')); return t === c || t.startsWith(c + ' '); });
          if (m) { marca = m; modelo = texto.slice(m.replace(/^(VW|GM) - /i, '').length).trim() || texto; }
        } catch { /* fica como digitado */ }
      }
      return { marca, modelo, ano: ano.value, placa: placa.value, cor: cor.value, porte: porte.value, carroceria: carroceria.value };
    }
  };
}
