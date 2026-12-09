# Teste de inativar / backup / excluir empresa (wrangler dev local na 8787, banco criado pelo schema.sql + seed com empresa "fnx")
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
        with urllib.request.urlopen(r) as resp: txt = resp.read(); st = resp.status
    except urllib.error.HTTPError as e: txt = e.read(); st = e.code
    try: j = json.loads(txt)
    except Exception: j = None
    return st, j, txt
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

S = req('POST', '/api/super/login', {'usuario': 'yan.dono', 'senha': 'superSenha1'})[1]['token']
A = req('POST', '/api/login', {'codigo': 'fnx', 'usuario': 'yan', 'senha': '12345678'})[1]['token']
img = open('/home/claude/teste/real.jpg', 'rb').read()

# empresa B com dados, foto, comprovante e logo
lista = req('POST', '/api/super/empresas', {'codigo': 'cliente-sai', 'nome_fantasia': 'Cliente que Sai', 'admin_nome': 'Ana', 'admin_usuario': 'ana', 'admin_senha': 'senhaAna123'}, S)[1]
idB = [e for e in lista if e['codigo'] == 'cliente-sai'][0]['id']
T = req('POST', '/api/login', {'codigo': 'cliente-sai', 'usuario': 'ana', 'senha': 'senhaAna123'})[1]['token']
req('POST', '/api/usuarios', {'nome': 'Beto', 'usuario': 'beto', 'senha': 'abcdefgh'}, T)
req('POST', '/api/servicos', {'nome': 'Lavagem', 'preco_p': 50, 'preco_m': 60, 'preco_g': 70}, T)
c = req('POST', '/api/clientes', {'nome': 'Maria'}, T)[1]
v = req('POST', f'/api/clientes/{c["id"]}/veiculos', {'modelo': 'Onix', 'placa': 'XYZ9A99'}, T)[1]['veiculos'][0]
o = req('POST', '/api/ordens', {'veiculo_id': v['id']}, T)[1]['ordem']
av = req('POST', f'/api/ordens/{o["id"]}/avarias', {'peca': 'Porta'}, T)[1]['id']
req('POST', f'/api/avarias/{av}/fotos', token=T, bruto=img, tipo='image/jpeg')
req('POST', f'/api/ordens/{o["id"]}/fotos-entrega', token=T, bruto=img, tipo='image/jpeg')
orc = req('POST', '/api/orcamentos', {'veiculo_id': v['id'], 'ordem_id': o['id'], 'itens': [{'servico_id': 1}]}, T)
orc = req('POST', '/api/orcamentos', {'veiculo_id': v['id'], 'ordem_id': o['id'], 'itens': [{'nome': 'Lavagem', 'preco': 60}]}, T)[1]
lid = req('POST', f'/api/ordens/{o["id"]}/receber', {'valor': 60}, T)[1]['lancamento_id']
req('POST', f'/api/lancamentos/{lid}/comprovante', token=T, bruto=img, tipo='image/jpeg')
req('POST', '/api/empresa/logo', token=T, bruto=img, tipo='image/jpeg')
req('PUT', f'/api/ordens/{o["id"]}/checklist', {'itens': [{'item': 'ok', 'ok': True}]}, T)
req('POST', '/api/produtos', {'nome': 'Cera', 'quantidade': 3}, T)
req('POST', '/api/produtos/' + str(sql(f'SELECT id FROM produtos WHERE empresa_id = {idB}')[0]['id']) + '/movimentos', {'tipo': 'saida', 'quantidade': 1}, T)
entrega_token = sql(f'SELECT entrega_token FROM ordens WHERE empresa_id = {idB}')[0]['entrega_token']
chaves = [x['k'] for x in sql(f"SELECT arquivo_key k FROM fotos WHERE empresa_id={idB} UNION ALL SELECT arquivo_key FROM fotos_entrega WHERE empresa_id={idB} UNION ALL SELECT comprovante_key FROM lancamentos WHERE empresa_id={idB} AND comprovante_key IS NOT NULL UNION ALL SELECT logo_key FROM empresa WHERE id={idB}")]
checa(len(chaves) == 4 and all(r2_existe(k) for k in chaves), 'B tem foto, foto de entrega, comprovante e logo no R2')

# não exclui sem inativar
st, j, _ = req('DELETE', f'/api/super/empresas/{idB}', {'confirmar': 'cliente-sai'}, S)
checa(st == 409, 'não exclui empresa ativa')

# inativar
st, j, _ = req('POST', f'/api/super/empresas/{idB}/status', {'status': 'inativa', 'motivo': 'contrato encerrado'}, S)
e = [x for x in j if x['id'] == idB][0]
checa(st == 200 and e['inativa_em'] and e['status'] == 'bloqueada', 'empresa inativada')
checa(req('GET', '/api/clientes', token=T)[0] in (401, 423), 'sessão da empresa inativa cai')
st, j, _ = req('POST', '/api/login', {'codigo': 'cliente-sai', 'usuario': 'ana', 'senha': 'senhaAna123'})
checa(st == 423 and 'inativa' in j['erro'], 'login mostra "conta inativa"')
checa(req('GET', '/api/clientes', token=A)[0] == 200, 'inativar B não afeta A')
checa('inativa_em' not in json.dumps(req('GET', '/api/me', token=A)[1]['empresa']), 'empresa não vê campo interno inativa_em')

# backup pelo dono
st, j, txt = req('GET', f'/api/super/empresas/{idB}/backup', token=S)
bk = json.loads(txt)
checa(st == 200 and len(bk['clientes']) == 1 and bk['clientes'][0]['nome'] == 'Maria' and bk['empresa']['codigo'] == 'cliente-sai', 'backup da empresa inativa pelo dono')
checa(all(x['empresa_id'] == idB for t in ['clientes', 'ordens', 'lancamentos', 'fotos'] for x in bk[t]), 'backup só com dados da B')
checa(req('GET', f'/api/super/empresas/{idB}/backup', token=A)[0] == 401, 'empresa não baixa backup pelo painel do dono')

# reativar e inativar de novo
req('POST', f'/api/super/empresas/{idB}/status', {'status': 'ativa'}, S)
checa(req('POST', '/api/login', {'codigo': 'cliente-sai', 'usuario': 'ana', 'senha': 'senhaAna123'})[0] == 200, 'reativar libera o login')
req('POST', f'/api/super/empresas/{idB}/status', {'status': 'inativa'}, S)

# confirmação errada
checa(req('DELETE', f'/api/super/empresas/{idB}', {'confirmar': 'fnx'}, S)[0] == 400, 'código errado não exclui')
checa(req('DELETE', f'/api/super/empresas/{idB}', {'confirmar': 'cliente-sai'}, A)[0] == 401, 'token de empresa não exclui')

# excluir
st, j, _ = req('DELETE', f'/api/super/empresas/{idB}', {'confirmar': 'CLIENTE-SAI'}, S)
checa(st == 200 and all(x['id'] != idB for x in j), 'empresa excluída some da lista')
restos = {t: sql(f'SELECT COUNT(*) n FROM {t} WHERE empresa_id = {idB}')[0]['n'] for t in
  ['usuarios', 'servicos', 'clientes', 'veiculos', 'ordens', 'avarias', 'fotos', 'fotos_entrega', 'orcamentos', 'orcamento_itens', 'produtos', 'movimentos_estoque', 'lancamentos', 'config']}
checa(sum(restos.values()) == 0, f'nada da B sobrou no banco {restos}')
checa(sql(f'SELECT COUNT(*) n FROM empresa WHERE id = {idB}')[0]['n'] == 0, 'linha da empresa apagada')
checa(not any(r2_existe(k) for k in chaves), 'fotos, comprovante e logo apagados do R2')
checa(req('GET', f'/api/publico/orcamentos/{orc["token"]}')[0] == 404 and req('GET', f'/api/publico/entregas/{entrega_token}')[0] == 404, 'links públicos da B param de funcionar')
checa(req('POST', '/api/login', {'codigo': 'cliente-sai', 'usuario': 'ana', 'senha': 'senhaAna123'})[0] == 401, 'login da B não existe mais')
ac = req('GET', '/api/super/acessos', token=S)[1]
checa(any('Empresa excluída: Cliente que Sai' in (x['motivo'] or '') for x in ac) and any('Backup completo' in (x['motivo'] or '') for x in ac), 'exclusão e backup ficam no registro do painel')

# A intacta
o1 = req('GET', '/api/ordens/1', token=A)
checa(o1[0] == 200 and o1[1]['cliente_nome'] == 'Carlos', 'empresa A intacta')
checa(len(req('GET', '/api/usuarios', token=A)[1]) == 2 and req('GET', '/api/servicos', token=A)[1][0]['nome'] == 'Polimento', 'usuários e serviços da A intactos')
print(f'\n{oks} verificações OK, {len(falhas)} falhas'); sys.exit(1 if falhas else 0)
