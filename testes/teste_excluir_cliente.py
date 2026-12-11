# Teste de excluir cliente com histórico (modos "manter" e "tudo"). Worker local na 8787, banco do schema.sql + seed "fnx".
import json, sys, subprocess, urllib.request
B = 'http://localhost:8787'
urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({})))
falhas, oks = [], 0
def req(metodo, caminho, corpo=None, token=None, bruto=None, tipo=None):
    h = {}
    if token: h['Authorization'] = 'Bearer ' + token
    dados = None
    if bruto is not None: dados = bruto; h['Content-Type'] = tipo
    elif corpo is not None: dados = json.dumps(corpo).encode(); h['Content-Type'] = 'application/json'
    r = urllib.request.Request(B + caminho, data=dados, method=metodo, headers=h)
    try:
        with urllib.request.urlopen(r) as resp: return resp.status, json.loads(resp.read())
    except urllib.error.HTTPError as e:
        t = e.read()
        try: return e.code, json.loads(t)
        except Exception: return e.code, t
def checa(c, n):
    global oks
    if c: oks += 1
    else: falhas.append(n); print('FALHOU:', n)
def sql(q):
    out = subprocess.run(['npx', 'wrangler', 'd1', 'execute', 'teste-db', '--local', '--json', '--command', q], cwd='/home/claude/teste', capture_output=True, text=True).stdout
    return json.loads(out)[0]['results']
def r2_existe(key):
    r = subprocess.run(['npx', 'wrangler', 'r2', 'object', 'get', 'teste/' + key, '--local', '--file', '/tmp/r2teste.bin'], cwd='/home/claude/teste', capture_output=True, text=True)
    return r.returncode == 0 and 'not found' not in (r.stdout + r.stderr).lower()
img = open('/home/claude/teste/real.jpg', 'rb').read()
A = req('POST', '/api/login', {'codigo': 'fnx', 'usuario': 'yan', 'senha': '12345678'})[1]['token']
J = req('POST', '/api/login', {'codigo': 'fnx', 'usuario': 'joao', 'senha': 'abcdefgh'})[1]['token']
mes = sql("SELECT strftime('%Y-%m','now','-3 hours') m")[0]['m']

# Carlos (id 1): entrada 1 com pagamento, foto e comprovante
pg = req('POST', '/api/ordens/1/receber', {'valor': 650, 'forma_pagamento': 'pix'}, A)[1]['lancamento_id']
req('POST', f'/api/lancamentos/{pg}/comprovante', token=A, bruto=img, tipo='image/jpeg')
av = req('POST', '/api/ordens/1/avarias', {'peca': 'Capô'}, A)[1]['id']
req('POST', f'/api/avarias/{av}/fotos', token=A, bruto=img, tipo='image/jpeg')
req('POST', '/api/agenda', {'cliente_id': 1, 'data': '2030-01-07', 'hora': '09:00', 'forcar': True}, A)
# cliente de teste com entrada, pagamento e comprovante
t = req('POST', '/api/clientes', {'nome': 'Teste Apagar'}, A)[1]
v = req('POST', f'/api/clientes/{t["id"]}/veiculos', {'modelo': 'Gol', 'placa': 'TST1A11'}, A)[1]['veiculos'][0]
o = req('POST', '/api/ordens', {'veiculo_id': v['id'], 'colaborador_id': 2}, A)[1]['ordem']
lt = req('POST', f'/api/ordens/{o["id"]}/receber', {'valor': 100, 'forma_pagamento': 'pix'}, A)[1]['lancamento_id']
req('POST', f'/api/lancamentos/{lt}/comprovante', token=A, bruto=img, tipo='image/jpeg')
avt = req('POST', f'/api/ordens/{o["id"]}/avarias', {'peca': 'Porta'}, A)[1]['id']
req('POST', f'/api/avarias/{avt}/fotos', token=A, bruto=img, tipo='image/jpeg')
req('POST', '/api/orcamentos', {'veiculo_id': v['id'], 'ordem_id': o['id'], 'itens': [{'nome': 'Lavagem', 'preco': 100}]}, A)
chaves_t = [x['k'] for x in sql(f"SELECT f.arquivo_key k FROM fotos f WHERE f.avaria_id={avt} UNION ALL SELECT comprovante_key FROM lancamentos WHERE id={lt}")]
checa(len(chaves_t) == 2 and all(r2_existe(k) for k in chaves_t), 'cliente de teste tem foto e comprovante no R2')
fin0 = req('GET', f'/api/financeiro?mes={mes}', token=A)[1]
com0 = {u['nome']: u['comissao_devida'] for u in fin0['equipe']}

# sem modo: pergunta
st, j = req('DELETE', '/api/clientes/1', token=A)
checa(st == 409 and j['codigo'] == 'cliente_com_historico' and j['historico']['entradas'] == 1 and j['historico']['valor'] == 650, 'cliente com histórico pede escolha e mostra o resumo')
checa(req('DELETE', '/api/clientes/1?modo=tudo', token=J)[0] == 403, 'colaborador não exclui')

# modo manter (Carlos)
st, j = req('DELETE', '/api/clientes/1?modo=manter', token=A)
checa(st == 200 and j['modo'] == 'manter', 'excluir mantendo os valores')
checa(all(c['id'] != 1 for c in req('GET', '/api/clientes', token=A)[1]) and req('GET', '/api/clientes?q=Carlos', token=A)[1] == [], 'some da lista e da busca')
fin1 = req('GET', f'/api/financeiro?mes={mes}', token=A)[1]
checa(fin1['totais']['entradas'] == fin0['totais']['entradas'], 'financeiro mantém os valores')
checa({u['nome']: u['comissao_devida'] for u in fin1['equipe']} == com0, 'comissões não mudam')
checa(all('Carlos' not in (l['descricao'] or '') and 'ABC1D23' not in (l['descricao'] or '') for l in fin1['lancamentos']), 'descrições sem nome e sem placa')
checa(sql('SELECT COUNT(*) n FROM fotos WHERE avaria_id = %d' % av)[0]['n'] == 0, 'fotos do cliente apagadas')
checa(req('POST', '/api/agenda', {'cliente_id': 1, 'data': '2030-01-08', 'hora': '09:00', 'forcar': True}, A)[0] == 400, 'não agenda cliente excluído')
checa(req('GET', '/api/ordens/1', token=A)[0] == 200, 'entrada antiga continua aberta (anonimizada)')

# modo tudo (cliente de teste)
st, j = req('DELETE', f'/api/clientes/{t["id"]}', token=A)
checa(st == 409, 'teste também pede escolha')
st, j = req('DELETE', f'/api/clientes/{t["id"]}?modo=tudo', token=A)
checa(st == 200 and j['modo'] == 'tudo', 'apagar tudo')
restos = sql(f"""SELECT (SELECT COUNT(*) FROM clientes WHERE id={t['id']}) c, (SELECT COUNT(*) FROM veiculos WHERE cliente_id={t['id']}) v,
  (SELECT COUNT(*) FROM ordens WHERE cliente_id={t['id']}) o, (SELECT COUNT(*) FROM orcamentos WHERE cliente_id={t['id']}) q,
  (SELECT COUNT(*) FROM lancamentos WHERE id={lt}) l, (SELECT COUNT(*) FROM avarias WHERE id={avt}) a, (SELECT COUNT(*) FROM fotos WHERE avaria_id={avt}) f""")[0]
checa(sum(restos.values()) == 0, f'nada do cliente de teste sobrou {restos}')
checa(not any(r2_existe(k) for k in chaves_t), 'foto e comprovante apagados do R2')
fin2 = req('GET', f'/api/financeiro?mes={mes}', token=A)[1]
checa(round(fin2['totais']['entradas'], 2) == round(fin0['totais']['entradas'] - 100, 2), 'financeiro perdeu só os 100 do cliente de teste')
checa(req('GET', '/api/ordens/1', token=A)[0] == 200 and sql('SELECT COUNT(*) n FROM lancamentos WHERE id=%d' % pg)[0]['n'] == 1, 'dados do outro cliente intactos')

# sem histórico: apaga direto
n = req('POST', '/api/clientes', {'nome': 'Sem Historico'}, A)[1]
checa(req('DELETE', f'/api/clientes/{n["id"]}', token=A)[1].get('modo') == 'apagado', 'cliente sem histórico apaga direto')

# outra empresa
S = req('POST', '/api/super/login', {'usuario': 'yan.dono', 'senha': 'superSenha1'})[1]['token']
req('POST', '/api/super/empresas', {'codigo': 'outra-cli', 'nome_fantasia': 'Outra', 'admin_nome': 'O', 'admin_usuario': 'outro', 'admin_senha': 'senhaOutra1'}, S)
O = req('POST', '/api/login', {'codigo': 'outra-cli', 'usuario': 'outro', 'senha': 'senhaOutra1'})[1]['token']
x = req('POST', '/api/clientes', {'nome': 'Da Fnx'}, A)[1]
for modo in ['', '?modo=manter', '?modo=tudo']:
    checa(req('DELETE', f'/api/clientes/{x["id"]}{modo}', token=O)[0] == 404, f'outra empresa não exclui ({modo or "sem modo"})')
checa(req('GET', f'/api/clientes/{x["id"]}', token=A)[0] == 200, 'cliente continua na empresa dona')
print(f'\n{oks} verificações OK, {len(falhas)} falhas'); sys.exit(1 if falhas else 0)
