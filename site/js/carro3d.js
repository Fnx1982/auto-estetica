// Carro em 3D (estilizado, não realista) montado peça por peça, para hatch, sedã, SUV e picape.
// Arraste para girar, use a roda do mouse ou dois dedos para aproximar, clique numa peça para selecionar.
// Os nomes das peças são os mesmos do mapa 2D (ex.: "Porta traseira esq."), então as marcações aparecem nos dois.
// Usa o three.js guardado no próprio site (js/vendor/three.module.min.js).

let THREE_PROMESSA = null;
function carregarThree() {
  THREE_PROMESSA ||= import(new URL('js/vendor/three.module.min.js', location.href).href);
  return THREE_PROMESSA;
}

// O three.js atual só funciona com WebGL2 (celulares e tablets muito antigos só têm WebGL1: esses ficam com as vistas 2D)
function webglDisponivel() {
  try { const c = document.createElement('canvas'); return !!c.getContext('webgl2'); } catch { return false; }
}

// Medidas em metros. O carro aponta para +X; o lado esquerdo fica em -Z.
const MEDIDAS_3D = {
  sedan: { F: 2.3, R: -2.3, W: 1.8, chao: 0.3, cintura: 0.95, teto: 1.42, brisa: 0.95, tetoF: 0.35, tetoT: -0.75, vidroT: -1.25,
    rodas: [1.45, -1.4], r: 0.32, paralamaD: [1.1, 2.12], portaD: [0.15, 1.1], portaT: [-0.95, 0.15], paralamaT: [-2.12, -0.95], tampa: 'mala' },
  hatch: { F: 2.0, R: -2.0, W: 1.75, chao: 0.3, cintura: 0.95, teto: 1.45, brisa: 0.85, tetoF: 0.3, tetoT: -1.5, vidroT: -1.88,
    rodas: [1.3, -1.25], r: 0.31, paralamaD: [1.0, 1.82], portaD: [0.15, 1.0], portaT: [-0.95, 0.15], paralamaT: [-1.82, -0.95], tampa: 'vertical' },
  suv: { F: 2.25, R: -2.25, W: 1.88, chao: 0.42, cintura: 1.1, teto: 1.72, brisa: 1.0, tetoF: 0.45, tetoT: -1.95, vidroT: -2.12,
    rodas: [1.45, -1.4], r: 0.36, paralamaD: [1.15, 2.07], portaD: [0.15, 1.15], portaT: [-0.95, 0.15], paralamaT: [-2.07, -0.95], tampa: 'vertical' },
  picape: { F: 2.6, R: -2.6, W: 1.88, chao: 0.42, cintura: 1.08, teto: 1.75, brisa: 1.25, tetoF: 0.7, tetoT: -0.4, vidroT: -0.5,
    rodas: [1.75, -1.65], r: 0.36, paralamaD: [1.3, 2.42], portaD: [0.35, 1.3], portaT: [-0.5, 0.35], paralamaT: [-2.42, -0.5], tampa: 'cacamba' }
};

// Recorta um polígono (lista de [x,y]) entre x1 e x2
function recortarX(poli, x1, x2) {
  const corta = (pts, dentro, cruza) => {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const ia = dentro(a), ib = dentro(b);
      if (ia) out.push(a);
      if (ia !== ib) out.push(cruza(a, b));
    }
    return out;
  };
  const em = (x) => (a, b) => [x, a[1] + (b[1] - a[1]) * ((x - a[0]) / (b[0] - a[0]))];
  let p = corta(poli, (q) => q[0] >= x1, em(x1));
  p = corta(p, (q) => q[0] <= x2, em(x2));
  return p;
}

async function criarCarro3D(alvo, { carroceria = 'sedan', aoClicar = () => {}, aoFalhar = () => {} } = {}) {
  const THREE = await carregarThree();
  const largura = () => Math.max(240, alvo.clientWidth || 600);
  // altura acompanha a largura: no celular o quadro fica mais baixo para sobrar tela
  const altura = () => Math.round(Math.min(380, Math.max(250, largura() * 0.78)));

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  if (!renderer.getContext() || renderer.getContext().isContextLost()) throw new Error('WebGL indisponível');
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(largura(), altura());
  const canvas = renderer.domElement;
  // touch-action pan-y: arrastar para cima/baixo rola a página; para os lados gira o carro
  const estiloCanvas = () => 'display:block;width:100%;height:' + altura() + 'px;touch-action:pan-y;cursor:grab;border-radius:12px;background:linear-gradient(#F8FAFC,#E9EDF2)';
  canvas.style.cssText = estiloCanvas();
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); aoFalhar(); });
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Carro em 3D: arraste para girar e clique numa peça');
  const dica = el('div', { style: 'position:absolute;left:12px;top:10px;font:600 13px Inter,sans-serif;color:#3A404C;background:rgba(255,255,255,.85);padding:6px 10px;border-radius:8px;pointer-events:none;display:none' });
  const caixa = el('div', { style: 'position:relative;width:100%' }, canvas, dica);
  alvo.replaceChildren(caixa);

  const cena = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, largura() / altura(), 0.1, 100);
  cena.add(new THREE.AmbientLight(0xffffff, 1.6));
  const sol = new THREE.DirectionalLight(0xffffff, 1.6); sol.position.set(4, 8, -5); cena.add(sol);
  const sol2 = new THREE.DirectionalLight(0xffffff, 0.6); sol2.position.set(-5, 4, 6); cena.add(sol2);
  const chao = new THREE.Mesh(new THREE.CircleGeometry(3.6, 48), new THREE.MeshBasicMaterial({ color: 0xDCE1E8 }));
  chao.rotation.x = -Math.PI / 2; chao.position.y = -0.002; cena.add(chao);

  const grupo = new THREE.Group(); cena.add(grupo);
  let pecas = [];   // meshes clicáveis (userData.nome)
  let estado = { marcadas: new Set(), selecionada: null };
  let hover = null;
  const corTema = () => getComputedStyle(document.documentElement).getPropertyValue('--cor').trim() || '#0EA5E9';

  const CORES = { lataria: 0xE4E8EE, vidro: 0x9EBBD3, pneu: 0x2B2F36, farol: 0xF4F1DE, lanterna: 0xD9534F, grade: 0x4B5563, interno: 0xC9D0D9, cacamba: 0xB8C0CB };
  const linhaMat = new THREE.LineBasicMaterial({ color: 0x6B7280 });

  function addMesh(geo, nome, tipoCor, pos, rot) {
    const mat = new THREE.MeshStandardMaterial({ color: CORES[tipoCor], roughness: 0.6, metalness: 0.05, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    const m = new THREE.Mesh(geo, mat);
    if (pos) m.position.set(...pos);
    if (rot) m.rotation.set(...rot);
    m.userData = { nome, corBase: CORES[tipoCor] };
    const borda = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), linhaMat);
    m.add(borda);
    grupo.add(m);
    if (nome) pecas.push(m);
    return m;
  }
  const caixaGeo = (sx, sy, sz) => new THREE.BoxGeometry(sx, sy, sz);
  function placaXY(pontos, z, nome, tipoCor) {
    const s = new THREE.Shape(pontos.map(([x, y]) => new THREE.Vector2(x, y)));
    return addMesh(new THREE.ShapeGeometry(s), nome, tipoCor, [0, 0, z]);
  }
  function quad(a, b, c, d, nome, tipoCor) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c, ...a, ...c, ...d], 3));
    g.computeVertexNormals();
    return addMesh(g, nome, tipoCor);
  }

  function montar(tipo) {
    for (const o of [...grupo.children]) { grupo.remove(o); o.traverse(x => { x.geometry?.dispose(); x.material?.dispose?.(); }); }
    pecas = [];
    const M = MEDIDAS_3D[tipo] || MEDIDAS_3D.sedan;
    const { F, R, W, chao: c, cintura: cin, teto } = M;
    const zl = -W / 2, zr = W / 2;           // esquerda / direita
    const lados = [['esq.', zl, -1], ['dir.', zr, 1]];
    const baseLat = c + 0.1;

    // miolo da carroceria (não clicável)
    addMesh(caixaGeo(F - R - 0.3, cin - c - 0.05, W - 0.08), null, 'interno', [(F + R) / 2, (cin + c) / 2, 0]);

    // laterais: paralamas, portas e (picape) lateral da caçamba
    for (const [suf, z, s] of lados) {
      const seg = [['Paralama dianteiro', M.paralamaD], ['Porta dianteira', M.portaD], ['Porta traseira', M.portaT],
        [M.tampa === 'cacamba' ? 'Lateral da caçamba' : 'Paralama traseiro', M.paralamaT]];
      for (const [nome, [x1, x2]] of seg) {
        const alto = M.tampa === 'cacamba' && nome === 'Lateral da caçamba' ? cin + 0.25 : cin;
        addMesh(caixaGeo(x2 - x1 - 0.01, alto - baseLat, 0.05), `${nome} ${suf}`, 'lataria', [(x1 + x2) / 2, (alto + baseLat) / 2, z + s * 0.025]);
      }
      // retrovisor
      addMesh(caixaGeo(0.16, 0.1, 0.14), `Retrovisor ${suf}`, 'lataria', [M.brisa - 0.12, cin + 0.08, z + s * 0.1]);
      // rodas
      M.rodas.forEach((x, i) => {
        const roda = addMesh(new THREE.CylinderGeometry(M.r, M.r, 0.22, 28), `Roda ${i === 0 ? 'D' : 'T'}.${suf === 'esq.' ? 'E' : 'D'}.`, 'pneu',
          [x, M.r, z + s * 0.02], [Math.PI / 2, 0, 0]);
        roda.userData.corBase = CORES.pneu;
      });
    }

    // frente: para-choque, grade, faróis, capô
    addMesh(caixaGeo(0.2, 0.36, W + 0.04), 'Para-choque dianteiro', 'lataria', [F - 0.08, c + 0.18, 0]);
    addMesh(caixaGeo(0.05, 0.2, W * 0.42), 'Grade', 'grade', [F + 0.005, c + 0.5, 0]);
    addMesh(caixaGeo(0.06, 0.13, W * 0.22), 'Farol esq.', 'farol', [F + 0.01, cin - 0.14, zl + W * 0.16]);
    addMesh(caixaGeo(0.06, 0.13, W * 0.22), 'Farol dir.', 'farol', [F + 0.01, cin - 0.14, zr - W * 0.16]);
    quad([M.brisa, cin + 0.01, zl + 0.02], [F - 0.05, cin - 0.07, zl + 0.02], [F - 0.05, cin - 0.07, zr - 0.02], [M.brisa, cin + 0.01, zr - 0.02], 'Capô', 'lataria');

    // cabine: para-brisa, teto, vidros
    const zc = W / 2 - 0.12;
    const perfil = M.tampa === 'cacamba'
      ? [[M.brisa, cin], [M.tetoF, teto], [M.tetoT, teto], [M.vidroT, teto - 0.04], [M.vidroT, cin]]
      : [[M.brisa, cin], [M.tetoF, teto], [M.tetoT, teto], [M.vidroT, cin]];
    quad([M.brisa, cin, -zc], [M.tetoF, teto, -zc], [M.tetoF, teto, zc], [M.brisa, cin, zc], 'Para-brisa', 'vidro');
    addMesh(caixaGeo(M.tetoF - M.tetoT, 0.03, zc * 2), 'Teto', 'lataria', [(M.tetoF + M.tetoT) / 2, teto + 0.015, 0]);
    const nomeVidroT = M.tampa === 'cacamba' ? 'Vidro da cabine' : 'Vidro traseiro';
    const ultimo = perfil.length - 1;
    quad([perfil[ultimo - 1][0], perfil[ultimo - 1][1], -zc], [perfil[ultimo][0], perfil[ultimo][1], -zc], [perfil[ultimo][0], perfil[ultimo][1], zc], [perfil[ultimo - 1][0], perfil[ultimo - 1][1], zc], nomeVidroT, 'vidro');
    for (const [suf, , s] of lados) {
      const z = s * (zc + 0.004);
      const janelas = [['Vidro porta dianteira', M.portaD[0] + 0.03, Math.min(M.portaD[1], M.brisa) - 0.02], ['Vidro porta traseira', M.portaT[0] + 0.03, M.portaT[1] - 0.03]];
      if (M.tampa === 'vertical') janelas.push(['Vidro lateral traseiro', M.vidroT + 0.05, M.portaT[0] - 0.03]);
      for (const [nome, x1, x2] of janelas) {
        const poli = recortarX(perfil, x1, x2).map(([x, y]) => [x, Math.min(y, teto - 0.04)]).map(([x, y]) => [x, Math.max(y, cin + 0.03)]);
        if (poli.length >= 3) placaXY(poli, z, `${nome} ${suf}`, 'vidro');
      }
      // colunas (não clicáveis): o resto da lateral da cabine
      placaXY(perfil, s * zc, null, 'interno');
    }

    // traseira
    if (M.tampa === 'mala') {
      quad([M.vidroT, cin, zl + 0.02], [R + 0.08, cin - 0.02, zl + 0.02], [R + 0.08, cin - 0.02, zr - 0.02], [M.vidroT, cin, zr - 0.02], 'Porta-malas', 'lataria');
      addMesh(caixaGeo(0.05, cin - c - 0.45, W * 0.6), 'Porta-malas', 'lataria', [R + 0.03, (cin + c + 0.4) / 2, 0]);
    } else if (M.tampa === 'vertical') {
      addMesh(caixaGeo(0.05, cin - c - 0.38, W * 0.62), 'Tampa traseira', 'lataria', [R + 0.03, (cin + c + 0.34) / 2, 0]);
    } else {
      addMesh(caixaGeo(-0.55 - R - 0.1, 0.03, W - 0.14), 'Caçamba', 'cacamba', [(R - 0.55) / 2 + 0.04, cin - 0.05, 0]);
      addMesh(caixaGeo(0.05, cin + 0.25 - c - 0.38, W - 0.12), 'Tampa da caçamba', 'lataria', [R + 0.03, (cin + 0.25 + c + 0.34) / 2, 0]);
    }
    addMesh(caixaGeo(0.06, 0.16, W * 0.16), 'Lanterna esq.', 'lanterna', [R - 0.005, cin - 0.12, zl + W * 0.1]);
    addMesh(caixaGeo(0.06, 0.16, W * 0.16), 'Lanterna dir.', 'lanterna', [R - 0.005, cin - 0.12, zr - W * 0.1]);
    addMesh(caixaGeo(0.2, 0.36, W + 0.04), 'Para-choque traseiro', 'lataria', [R + 0.08, c + 0.18, 0]);
    pintar();
  }

  // ---------- câmera (gira em volta do carro) ----------
  // a distância se ajusta à proporção da tela, para o carro inteiro caber também em tela estreita (celular em pé)
  let az = -0.75, elev = 0.32, zoom = 1;
  function distBase() {
    const meiaV = (camera.fov * Math.PI / 180) / 2;
    const meiaH = Math.atan(Math.tan(meiaV) * camera.aspect);
    return Math.max(9.2, (3.05 / Math.tan(meiaH)) * 1.04);
  }
  function posicionar() {
    const dist = distBase() * zoom;
    camera.position.set(dist * Math.cos(elev) * Math.cos(az), 0.8 + dist * Math.sin(elev), dist * Math.cos(elev) * Math.sin(az));
    camera.lookAt(0, 0.75, 0);
    renderer.render(cena, camera);
  }

  function pintar() {
    const sel = new THREE.Color(corTema());
    for (const m of pecas) {
      const n = m.userData.nome;
      let cor = new THREE.Color(m.userData.corBase);
      if (estado.selecionada === n) cor = sel;
      else if (estado.marcadas.has(n)) cor = new THREE.Color(0xFB923C);
      else if (hover === n) cor = cor.clone().lerp(new THREE.Color(0xffffff), 0.45);
      m.material.color.copy(cor);
      m.material.emissive = new THREE.Color(estado.selecionada === n ? 0x111111 : 0x000000);
    }
    posicionar();
  }

  // ---------- interação ----------
  const ray = new THREE.Raycaster();
  const ponto = new THREE.Vector2();
  function pegar(ev) {
    const r = canvas.getBoundingClientRect();
    ponto.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ponto, camera);
    const hit = ray.intersectObjects(pecas, false)[0];
    return hit ? hit.object.userData.nome : null;
  }
  let arrasto = null, ponteiros = new Map(), pinca = null;
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    ponteiros.set(e.pointerId, { x: e.clientX, y: e.clientY });
    arrasto = { x: e.clientX, y: e.clientY, az, elev, moveu: false, toque: e.pointerType === 'touch' };
    canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointermove', (e) => {
    if (ponteiros.has(e.pointerId)) ponteiros.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ponteiros.size === 2) {
      const [a, b] = [...ponteiros.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinca) { zoom = Math.min(1.5, Math.max(0.5, zoom * (pinca / d))); posicionar(); }
      pinca = d; if (arrasto) arrasto.moveu = true; return;
    }
    if (arrasto) {
      const dx = e.clientX - arrasto.x, dy = e.clientY - arrasto.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) arrasto.moveu = true;
      az = arrasto.az + dx * 0.01;
      // no toque, o movimento vertical é da página (rolagem); a altura da câmera muda pelos botões das vistas
      if (!arrasto.toque) elev = Math.min(1.35, Math.max(0.02, arrasto.elev + dy * 0.008));
      posicionar();
      return;
    }
    const n = pegar(e);
    if (n !== hover) { hover = n; dica.style.display = n ? '' : 'none'; dica.textContent = n || ''; canvas.style.cursor = n ? 'pointer' : 'grab'; pintar(); }
  });
  const soltar = (e) => {
    ponteiros.delete(e.pointerId); if (ponteiros.size < 2) pinca = null;
    if (arrasto && !arrasto.moveu && e.type === 'pointerup') { const n = pegar(e); if (n) aoClicar(n); }
    arrasto = null; canvas.style.cursor = 'grab';
  };
  canvas.addEventListener('pointerup', soltar);
  canvas.addEventListener('pointercancel', soltar);
  canvas.addEventListener('pointerleave', () => { if (hover) { hover = null; dica.style.display = 'none'; pintar(); } });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom = Math.min(1.5, Math.max(0.5, zoom + Math.sign(e.deltaY) * 0.065)); posicionar(); }, { passive: false });

  const aoRedimensionar = () => {
    if (!alvo.clientWidth) return; // escondido (modo 2D)
    renderer.setSize(largura(), altura()); canvas.style.cssText = estiloCanvas();
    camera.aspect = largura() / altura(); camera.updateProjectionMatrix(); posicionar();
  };
  const obs = new ResizeObserver(aoRedimensionar); obs.observe(alvo);

  let tipoAtual = null;
  function trocar(tipo) { if (tipo !== tipoAtual) { tipoAtual = tipo; montar(tipo); } }
  trocar(carroceria);

  const VISTA = { frente: [0, 0.2], esq: [-Math.PI / 2, 0.15], traseira: [Math.PI, 0.2], dir: [Math.PI / 2, 0.15], cima: [-Math.PI / 2, 1.3], livre: [-0.75, 0.32] };
  return {
    elemento: caixa,
    desenhar(novo) { estado = novo; pintar(); },
    trocarCarroceria: trocar,
    vista(nome) { [az, elev] = VISTA[nome] || VISTA.livre; zoom = 1; posicionar(); },
    destruir() { obs.disconnect(); renderer.dispose(); }
  };
}
