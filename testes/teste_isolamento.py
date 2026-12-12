# Teste de isolamento entre empresas (roda contra o Worker local: wrangler dev na porta 8787)
# Empresa A = "principal" (dados migrados). Empresa B tenta ler/alterar/apagar tudo da A pelos IDs.
import json, sys, urllib.request
B = 'http://localhost:8787'
falhas, oks = [], 0
def req(metodo, caminho, corpo=None, token=None, bruto=None, tipo=None):
    h = {}
    if token: h['Authorization'] = 'Bearer ' + token
    dados = None
    if bruto is not None: dados = bruto; h['Content-Type'] = tipo
    elif corpo is not None: dados = json.dumps(corpo).encode(); h['Content-Type'] = 'application/json'
    r = urllib.request.Request(B + caminho, data=dados, method=metodo, headers=h)
    try:
        with urllib.request.urlopen(r) as resp: txt = resp.read(); st = resp.status
    except urllib.error.HTTPError as e: txt = e.read(); st = e.code
    try: j = json.loads(txt)
    except Exception: j = None
    return st, j, txt
def checa(cond, nome):
    global oks
    if cond: oks += 1
    else: falhas.append(nome); print('FALHOU:', nome)

urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({})))
# 1. dono do sistema
st, j, _ = req('POST', '/api/super/setup', {'chave': 'errada', 'nome': 'Yan', 'usuario': 'yan.dono', 'senha': 'superSenha1'})
checa(st == 403, 'setup com chave errada é recusado')
st, j, _ = req('POST', '/api/super/setup', {'chave': 'chave123', 'nome': 'Yan', 'usuario': 'yan.dono', 'senha': 'superSenha1'})
checa(st == 201, 'cria dono do sistema')
st, j, _ = req('POST', '/api/super/setup', {'chave': 'chave123', 'nome': 'X', 'usuario': 'outro', 'senha': 'superSenha1'})
checa(st == 409, 'segundo setup é recusado')
S = req('POST', '/api/super/login', {'usuario': 'yan.dono', 'senha': 'superSenha1'})[1]['token']

# 2. empresa A (migrada) continua funcionando
st, j, _ = req('POST', '/api/login', {'usuario': 'yan', 'senha': '12345678'})
checa(st == 400, 'login sem código da empresa é recusado')
st, j, _ = req('POST', '/api/login', {'codigo': 'principal', 'usuario': 'yan', 'senha': '12345678'})
checa(st == 200, 'login da empresa migrada com código "principal"'); A = j['token']
o1 = req('GET', '/api/ordens/1', token=A)[1]
checa(o1 and o1['recebido'] == 650 and o1['avarias'] and o1['avarias'][0]['fotos'], 'dados antigos da empresa A intactos (pagamento, avaria, foto)')
foto_a = o1['avarias'][0]['fotos'][0]; avaria_a = o1['avarias'][0]['id']
lanc_a = o1['pagamentos'][0]['id']
orc_a = req('GET', '/api/orcamentos', token=A)[1][0]
checa(req('GET', '/api/super/empresas', token=A)[0] == 401, 'token de empresa não abre o painel do dono')

# 3. dono cria empresa B
st, j, _ = req('POST', '/api/super/empresas', {'codigo': 'lavajato-ze', 'nome_fantasia': 'Lava Jato do Zé', 'admin_nome': 'Zé', 'admin_usuario': 'yan', 'admin_senha': 'senhaDoZe1'}, S)
checa(st == 200 and len(j) == 2, 'dono cria empresa B (usuário "yan" pode repetir em outra empresa)')
emp_b = [e for e in j if e['codigo'] == 'lavajato-ze'][0]['id']
st, j, _ = req('POST', '/api/super/empresas', {'codigo': 'lavajato-ze', 'nome_fantasia': 'X', 'admin_nome': 'X', 'admin_usuario': 'xx1', 'admin_senha': 'senhaDoZe1'}, S)
checa(st == 409, 'código de empresa repetido é recusado')
st, j, _ = req('POST', '/api/login', {'codigo': 'lavajato-ze', 'usuario': 'yan', 'senha': '12345678'})
checa(st == 401, 'senha da empresa A não entra na empresa B')
Bt = req('POST', '/api/login', {'codigo': 'lavajato-ze', 'usuario': 'yan', 'senha': 'senhaDoZe1'})[1]['token']

# 4. listas da B vazias
for rota, chave in [('/api/clientes', None), ('/api/ordens?status=todas', None), ('/api/orcamentos', None), ('/api/produtos', None), ('/api/servicos', None)]:
    j = req('GET', rota, token=Bt)[1]
    checa(j == [], f'B não vê nada em {rota}')
checa([u['nome'] for u in req('GET', '/api/usuarios', token=Bt)[1]] == ['Zé'], 'B só vê o próprio usuário')
checa([u['nome'] for u in req('GET', '/api/colaboradores', token=Bt)[1]] == ['Zé'], 'B só vê os próprios colaboradores')
fin = req('GET', '/api/financeiro?mes=' + o1['pagamentos'][0]['data'][:7], token=Bt)[1]
checa(fin['lancamentos'] == [] and fin['totais']['entradas'] == 0, 'financeiro da B vazio')
pn = req('GET', '/api/painel', token=Bt)[1]
checa(pn['fila'] + pn['execucao'] + pn['pronto'] == 0 and pn['comprar'] == [], 'painel da B vazio')
rel = req('GET', '/api/relatorios/empresa?de=2020-01-01&ate=2030-12-31', token=Bt)[1]
checa(rel['entradas'] == 0 and rel['servicos'] == [], 'relatório da B vazio')
checa(req('GET', '/api/relatorios/clientes?de=2020-01-01&ate=2030-12-31', token=Bt)[1]['clientes'] == [], 'relatório de clientes da B vazio')
checa([f['nome'] for f in req('GET', '/api/relatorios/funcionarios?de=2020-01-01&ate=2030-12-31', token=Bt)[1]['funcionarios']] == ['Zé'], 'relatório de funcionários da B só com o Zé')
bk = json.loads(req('GET', '/api/backup', token=Bt)[2])
checa(all(bk[t] == [] for t in ['clientes', 'veiculos', 'ordens', 'lancamentos', 'orcamentos', 'fotos']) and bk['empresa']['codigo'] == 'lavajato-ze', 'backup da B só com dados da B')
checa(req('GET', '/api/me', token=Bt)[1]['empresa']['nome_fantasia'] == 'Lava Jato do Zé', 'B vê a própria empresa')
checa(req('GET', '/api/clientes?q=Carlos', token=Bt)[1] == [] and req('GET', '/api/clientes?q=ABC1D23', token=Bt)[1] == [], 'busca da B não acha cliente/placa da A')

# 5. B tenta os IDs da A em todas as rotas
tentativas = [
    ('GET', '/api/clientes/1'), ('PUT', '/api/clientes/1', {'nome': 'HACK'}), ('DELETE', '/api/clientes/1'),
    ('POST', '/api/clientes/1/veiculos', {'modelo': 'X'}), ('PUT', '/api/veiculos/1', {'modelo': 'HACK'}), ('DELETE', '/api/veiculos/1'),
    ('GET', '/api/ordens/1'), ('PUT', '/api/ordens/1', {'status': 'cancelado'}), ('DELETE', '/api/ordens/1'),
    ('POST', '/api/ordens/1/avarias', {'peca': 'X'}), ('POST', '/api/ordens/1/receber', {'valor': 1}), ('POST', '/api/ordens/1/parcelar', {'parcelas': [{'valor': 1}]}),
    ('PUT', '/api/ordens/1/checklist', {'itens': [{'item': 'x', 'ok': True}]}),
    ('DELETE', f'/api/avarias/{avaria_a}'), ('GET', f'/api/fotos/{foto_a}'), ('DELETE', f'/api/fotos/{foto_a}'),
    ('GET', f'/api/orcamentos/{orc_a["id"]}'), ('PUT', f'/api/orcamentos/{orc_a["id"]}', {'itens': [{'nome': 'x', 'preco': 1}]}),
    ('DELETE', f'/api/orcamentos/{orc_a["id"]}'), ('POST', f'/api/orcamentos/{orc_a["id"]}/enviado', {}),
    ('POST', '/api/orcamentos', {'veiculo_id': 1, 'itens': [{'nome': 'x', 'preco': 1}]}),
    ('POST', '/api/ordens', {'veiculo_id': 1}),
    ('PUT', '/api/servicos/1', {'nome': 'HACK', 'preco_p': 1, 'preco_m': 1, 'preco_g': 1}), ('DELETE', '/api/servicos/1'), ('POST', '/api/servicos/1/ativo', {'ativo': False}),
    ('PUT', '/api/produtos/1', {'nome': 'HACK'}), ('POST', '/api/produtos/1/movimentos', {'tipo': 'saida', 'quantidade': 1}),
    ('DELETE', f'/api/lancamentos/{lanc_a}'), ('POST', f'/api/lancamentos/{lanc_a}/baixar', {}), ('GET', f'/api/lancamentos/{lanc_a}/comprovante'),
    ('PUT', '/api/usuarios/1', {'senha': 'invadido123'}), ('DELETE', '/api/usuarios/2'), ('PUT', '/api/usuarios/2', {'papel': 'admin'}),
    ('GET', '/api/relatorios/clientes/1'), ('GET', '/api/relatorios/funcionarios/2'), ('GET', '/api/clientes/1/dados'), ('POST', '/api/clientes/1/anonimizar', {}),
    ('POST', '/api/financeiro/pagar', {'colaborador_id': 2, 'tipo': 'comissao', 'mes': '2026-12'}),
    ('POST', '/api/lancamentos', {'tipo': 'saida', 'categoria': 'comissao', 'descricao': 'teste', 'valor': 1, 'colaborador_id': 2}),
    ('GET', '/api/fotos-entrega/1'), ('DELETE', '/api/fotos-entrega/1'),
]
for t in tentativas:
    st, j, _ = req(t[0], t[1], t[2] if len(t) > 2 else None, Bt)
    checa(st in (400, 404), f'B bloqueada em {t[0]} {t[1]} (veio {st} {j})')
st, _, _ = req('POST', f'/api/avarias/{avaria_a}/fotos', token=Bt, bruto=open('/home/claude/teste/real.jpg', 'rb').read(), tipo='image/jpeg')
checa(st == 404, 'B não envia foto para avaria da A')
st, _, _ = req('POST', f'/api/lancamentos/{lanc_a}/comprovante', token=Bt, bruto=open('/home/claude/teste/real.jpg', 'rb').read(), tipo='image/jpeg')
checa(st == 404, 'B não troca comprovante da A')

# 6. B cadastra a mesma placa (permitido: são empresas diferentes) e não consegue usar colaborador da A
cli = req('POST', '/api/clientes', {'nome': 'Cliente do Zé'}, Bt)[1]
st, v, _ = req('POST', f'/api/clientes/{cli["id"]}/veiculos', {'modelo': 'Gol', 'placa': 'ABC1D23'}, Bt)
checa(st == 200, 'B pode ter a mesma placa que a A')
st, j, _ = req('POST', '/api/ordens', {'veiculo_id': v['veiculos'][0]['id'], 'colaborador_id': 2}, Bt)
checa(st == 400, 'B não consegue ligar entrada a colaborador da A')

# 7. A continua intacta
o1b = req('GET', '/api/ordens/1', token=A)[1]
checa(o1b['status'] == o1['status'] and o1b['recebido'] == 650 and len(o1b['avarias']) == len(o1['avarias']) and o1b['pagamentos'] == o1['pagamentos'], 'entrada da A sem alteração')
checa(req('GET', '/api/clientes/1', token=A)[1]['nome'] == 'Carlos', 'cliente da A sem alteração')
checa(req('GET', f'/api/fotos/{foto_a}', token=A)[0] == 200, 'foto da A continua lá')
checa(req('GET', '/api/produtos', token=A)[1][0]['quantidade'] == 5, 'estoque da A sem alteração')
checa(len(req('GET', '/api/servicos', token=A)[1]) == 1 and req('GET', '/api/servicos', token=A)[1][0]['nome'] == 'Polimento', 'serviço da A sem alteração')
checa(req('POST', '/api/login', {'codigo': 'principal', 'usuario': 'joao', 'senha': 'abcdefgh'})[0] == 200, 'senha do colaborador da A não foi trocada')
checa(req('GET', '/api/clientes', token=A)[1][0]['nome'] == 'Carlos' and len(req('GET', '/api/clientes', token=A)[1]) == 1, 'A não vê cliente da B')
checa(req('GET', f'/api/publico/orcamentos/{orc_a["token"]}')[0] == 200, 'link público do orçamento da A funciona')

# 8. bloqueio
st, j, _ = req('POST', f'/api/super/empresas/{emp_b}/status', {'status': 'bloqueada', 'motivo': 'mensalidade em atraso'}, S)
checa(st == 200, 'dono bloqueia a B')
st, j, _ = req('GET', '/api/clientes', token=Bt)
checa(st in (401, 423), 'sessão da B cai ao bloquear')
st, j, _ = req('POST', '/api/login', {'codigo': 'lavajato-ze', 'usuario': 'yan', 'senha': 'senhaDoZe1'})
checa(st == 423 and 'mensalidade' in j['erro'], 'login da B bloqueado com motivo')
checa(req('GET', '/api/clientes', token=A)[0] == 200, 'bloquear a B não afeta a A')
req('POST', f'/api/super/empresas/{emp_b}/status', {'status': 'ativa'}, S)
st, j, _ = req('POST', '/api/login', {'codigo': 'lavajato-ze', 'usuario': 'yan', 'senha': 'senhaDoZe1'})
checa(st == 200, 'desbloqueio libera a B')

# 9. redefinir senha pelo dono
admB = req('GET', f'/api/super/empresas/{emp_b}/usuarios', token=S)[1][0]
checa(set(admB.keys()) == {'id', 'nome', 'login', 'email', 'papel', 'ativo'}, 'painel do dono vê só dados básicos dos usuários')
st, _, _ = req('POST', f'/api/super/empresas/{emp_b}/senha', {'usuario_id': 1, 'senha': 'roubada123'}, S)
checa(st == 404, 'dono não redefine senha de usuário de outra empresa por engano (id da A na B)')
req('POST', f'/api/super/empresas/{emp_b}/senha', {'usuario_id': admB['id'], 'senha': 'novaSenha99'}, S)
checa(req('POST', '/api/login', {'codigo': 'lavajato-ze', 'usuario': 'yan', 'senha': 'senhaDoZe1'})[0] == 401, 'senha antiga da B não funciona mais')
checa(req('POST', '/api/login', {'codigo': 'lavajato-ze', 'usuario': 'yan', 'senha': 'novaSenha99'})[0] == 200, 'senha nova da B funciona')

# 10. suporte com registro
st, j, _ = req('POST', f'/api/super/empresas/1/suporte', {'motivo': ''}, S)
checa(st == 400, 'suporte exige motivo')
st, j, _ = req('POST', f'/api/super/empresas/1/suporte', {'motivo': 'Cliente pediu ajuda no financeiro'}, S)
Sup = j['token']
me = req('GET', '/api/me', token=Sup)[1]
checa(me['suporte'] and me['suporte']['nome'] == 'Yan' and me['empresa']['codigo'] == 'principal', 'acesso de suporte identificado')
ac = req('GET', '/api/suporte/acessos', token=A)[1]
checa(len(ac) == 1 and 'financeiro' in ac[0]['motivo'], 'empresa A vê o registro do acesso de suporte')
checa(req('GET', '/api/suporte/acessos', token=req('POST', '/api/login', {'codigo': 'lavajato-ze', 'usuario': 'yan', 'senha': 'novaSenha99'})[1]['token'])[1] == [], 'empresa B não vê acessos da A')
lst = req('GET', '/api/super/empresas', token=S)[1]
checa(all('telefone' not in json.dumps(e) and 'Carlos' not in json.dumps(e) for e in lst), 'lista do dono não traz dados de clientes')
checa('obs_interna' not in req('GET', '/api/me', token=A)[1]['empresa'], 'empresa não vê as anotações internas do dono')

print(f'\n{oks} verificações OK, {len(falhas)} falhas')
sys.exit(1 if falhas else 0)
