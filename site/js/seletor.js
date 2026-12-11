// Escolha de cliente + veículo (usado na Entrada e no Orçamento).
// Permite buscar um cliente existente ou cadastrar cliente e veículo na hora.
// const sel = criarSeletorVeiculo(div, { aoMudar: (veiculo, cliente) => ... });
// const { veiculo, cliente } = await sel.confirmar();   // cria o que for novo e devolve os dados

function criarSeletorVeiculo(alvo, { aoMudar = () => {} } = {}) {
  let cliente = null, veiculo = null, modoNovo = false, fvNovo = null, timer = null;
  let clienteSemVeiculo = null; // cliente que já existe, mas ainda sem carro cadastrado (ex.: veio da agenda)
  const camposNovo = {};

  function avisar() { aoMudar(veiculo, cliente); }

  function desenharBusca() {
    const busca = el('input', { type: 'search', placeholder: 'Buscar por nome, telefone ou placa', 'aria-label': 'Buscar cliente' });
    const res = el('div');
    async function buscar() {
      const lista = await API.req('/api/clientes?q=' + encodeURIComponent(busca.value));
      res.replaceChildren(...lista.flatMap(c => (c.veiculos.length ? c.veiculos : [null]).map(v =>
        el('div', { class: 'lista-item', style: 'cursor:pointer', onclick: () => (v ? escolher(c, v) : abrirCliente(c.id)) },
          el('div', {}, el('b', {}, c.nome), el('small', {}, v ? veiculoTexto(v) : 'sem veículo — clique para cadastrar')),
          el('span', { class: 'dica' }, 'escolher →')))));
      if (!lista.length) res.append(el('div', { class: 'vazio' }, 'Nenhum cliente encontrado.'));
    }
    busca.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(buscar, 300); });
    alvo.replaceChildren(
      el('div', { class: 'acoes', style: 'justify-content:space-between;margin-bottom:10px' },
        el('h2', { style: 'margin:0' }, 'Cliente e veículo'),
        el('button', { class: 'botao sec peq', type: 'button', onclick: desenharNovo }, '+ Cliente novo')),
      busca, res);
    buscar();
  }

  function desenharNovo() {
    modoNovo = true; cliente = null; veiculo = null;
    camposNovo.nome = el('input', { maxlength: 80, required: true });
    camposNovo.telefone = el('input', { maxlength: 16, inputmode: 'tel', placeholder: '(41) 9 9999-9999' });
    fvNovo = formVeiculo({});
    const avisarNovo = () => aoMudar({ carroceria: fvNovo.carroceria.value, porte: fvNovo.porte.value }, null);
    fvNovo.carroceria.addEventListener('change', avisarNovo);
    fvNovo.porte.addEventListener('change', avisarNovo);
    alvo.replaceChildren(
      el('div', { class: 'acoes', style: 'justify-content:space-between;margin-bottom:10px' },
        el('h2', { style: 'margin:0' }, 'Cliente novo'),
        el('button', { class: 'botao sec peq', type: 'button', onclick: () => { modoNovo = false; desenharBusca(); avisar(); } }, 'Buscar existente')),
      el('div', { class: 'grade', style: 'margin-bottom:14px' },
        el('label', {}, 'Nome do cliente', camposNovo.nome), el('label', {}, 'WhatsApp', camposNovo.telefone)),
      fvNovo.el);
    avisarNovo();
    aplicarMascara(camposNovo.telefone, formatarTelefone);
  }

  function desenharEscolhido() {
    alvo.replaceChildren(
      el('div', { class: 'acoes', style: 'justify-content:space-between' },
        el('h2', { style: 'margin:0' }, 'Cliente e veículo'),
        el('button', { class: 'botao sec peq', type: 'button', onclick: () => { cliente = veiculo = null; desenharBusca(); avisar(); } }, 'Trocar')),
      el('div', { class: 'lista-item' },
        el('div', {}, el('b', {}, cliente.nome), el('small', {}, cliente.telefone || 'sem telefone'),
          el('small', {}, veiculoTexto(veiculo) + ' · porte ' + veiculo.porte))));
  }

  function escolher(c, v) { modoNovo = false; cliente = c; veiculo = v; desenharEscolhido(); avisar(); }

  async function abrirCliente(id) {
    location.href = 'clientes.html?id=' + id;
  }

  async function preselecionar(clienteId, veiculoId) {
    try {
      const c = await API.req('/api/clientes/' + clienteId);
      const v = c.veiculos.find(x => String(x.id) === String(veiculoId)) || (veiculoId ? null : c.veiculos[0]);
      if (v) return escolher(c, v);
      return desenharVeiculoDoCliente(c);
    } catch { /* cai na busca */ }
    desenharBusca();
  }

  // Cliente existe mas o carro não está cadastrado: cadastra o carro aqui mesmo, sem sair da tela
  function desenharVeiculoDoCliente(c) {
    modoNovo = false; cliente = null; veiculo = null; clienteSemVeiculo = c;
    fvNovo = formVeiculo({});
    const avisarNovo = () => aoMudar({ carroceria: fvNovo.carroceria.value, porte: fvNovo.porte.value }, null);
    fvNovo.carroceria.addEventListener('change', avisarNovo);
    fvNovo.porte.addEventListener('change', avisarNovo);
    const dica = param('veiculo_texto');
    alvo.replaceChildren(...[
      el('div', { class: 'acoes', style: 'justify-content:space-between;margin-bottom:10px' },
        el('h2', { style: 'margin:0' }, 'Cadastrar o veículo'),
        el('button', { class: 'botao sec peq', type: 'button', onclick: () => { clienteSemVeiculo = null; desenharBusca(); avisar(); } }, 'Trocar cliente')),
      el('div', { class: 'lista-item', style: 'margin-bottom:12px' }, el('div', {}, el('b', {}, c.nome), el('small', {}, c.telefone || 'sem telefone'))),
      dica ? el('div', { class: 'alerta-box', style: 'margin-bottom:12px' }, 'Na agenda: ' + dica) : null,
      ...(c.veiculos && c.veiculos.length ? [el('div', { style: 'margin-bottom:12px;display:flex;flex-direction:column;gap:6px' }, el('span', { class: 'dica' }, 'Ou escolha um carro já cadastrado:'),
        ...c.veiculos.map(v => el('div', { class: 'lista-item', style: 'cursor:pointer', onclick: () => { clienteSemVeiculo = null; escolher(c, v); } },
          el('b', {}, veiculoTexto(v)), el('span', { class: 'dica' }, 'escolher →'))))] : []),
      fvNovo.el].filter(Boolean));
    avisarNovo();
  }

  async function confirmar() {
    if (clienteSemVeiculo) {
      const dados = await fvNovo.dados();
      const placa = dados.placa.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
      if (placa) {
        const achados = await API.req('/api/clientes?q=' + encodeURIComponent(placa));
        const dono = achados.find(c => c.veiculos.some(v => v.placa === placa));
        if (dono) throw new Error(`A placa ${placa} já está cadastrada para ${dono.nome}. Clique em "Trocar cliente" e escolha esse cliente.`);
      }
      const c2 = await API.req('/api/clientes/' + clienteSemVeiculo.id + '/veiculos', { metodo: 'POST', corpo: dados });
      clienteSemVeiculo = null;
      escolher(c2, c2.veiculos[c2.veiculos.length - 1]);
      return { cliente, veiculo };
    }
    if (!modoNovo) {
      if (!veiculo) throw new Error('Escolha o cliente e o veículo.');
      return { cliente, veiculo };
    }
    if (!camposNovo.nome.value.trim()) throw new Error('Informe o nome do cliente.');
    // placa repetida: avisa antes de criar o cliente
    const dadosNovo = await fvNovo.dados();
    const placa = dadosNovo.placa.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    if (placa && !camposNovo.criadoId) {
      const achados = await API.req('/api/clientes?q=' + encodeURIComponent(placa));
      const dono = achados.find(c => c.veiculos.some(v => v.placa === placa));
      if (dono) throw new Error(`A placa ${placa} já está cadastrada para ${dono.nome}. Clique em "Buscar existente" e escolha esse cliente.`);
    }
    // se o veículo falhar, não cria o cliente de novo na próxima tentativa
    if (!camposNovo.criadoId) {
      const c = await API.req('/api/clientes', { metodo: 'POST', corpo: { nome: camposNovo.nome.value, telefone: camposNovo.telefone.value } });
      camposNovo.criadoId = c.id;
    }
    const c2 = await API.req('/api/clientes/' + camposNovo.criadoId + '/veiculos', { metodo: 'POST', corpo: dadosNovo });
    escolher(c2, c2.veiculos[c2.veiculos.length - 1]);
    return { cliente, veiculo };
  }

  const pc = param('cliente'), pv = param('veiculo');
  if (pc) preselecionar(pc, pv); else desenharBusca();

  return { confirmar, atual: () => ({ cliente, veiculo, modoNovo: modoNovo || !!clienteSemVeiculo }) };
}
