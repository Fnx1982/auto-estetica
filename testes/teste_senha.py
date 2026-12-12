# Teste do "Esqueci minha senha" (Worker local na 8787 + Resend falso na 8899 gravando em /tmp/emails.jsonl)
import json, sys, time, re, os, urllib.request
B = 'http://localhost:8787'
urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({})))
falhas, oks = [], 0
def req(metodo, caminho, corpo=None, token=None, origem='http://localhost:8080'):
    h = {'Content-Type': 'application/json', 'Origin': origem}
    if token: h['Authorization'] = 'Bearer ' + token
    r = urllib.request.Request(B + caminho, data=json.dumps(corpo).encode() if corpo is not None else None, method=metodo, headers=h)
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
def emails():
    time.sleep(1.2)
    return [json.loads(l) for l in open('/tmp/emails.jsonl')] if os.path.exists('/tmp/emails.jsonl') else []
def token_do(email): return re.search(r't=([a-f0-9]{48})', email['text']).group(1)

A = req('POST', '/api/login', {'codigo': 'fnx', 'usuario': 'yan', 'senha': '12345678'})[1]['token']
st, j = req('PUT', '/api/usuarios/2', {'email': 'joao@exemplo.com'}, A)
checa(st == 200 and [u for u in j if u['id'] == 2][0]['email'] == 'joao@exemplo.com', 'administrador cadastra e-mail do colaborador')
checa(req('PUT', '/api/usuarios/2', {'email': 'invalido'}, A)[0] == 400, 'e-mail inválido recusado')

n0 = len(emails())
st, j = req('POST', '/api/senha/esqueci', {'codigo': 'fnx', 'usuario': 'joao'})
padrao = j['mensagem']
e = emails()
checa(st == 200 and len(e) == n0 + 1, 'pedido envia um e-mail')
m = e[-1]
checa(m['to'] == ['joao@exemplo.com'] and m['from'] == 'FNX Auto Wash <nao-responda@avisos.fnxholding.com>' and m['_auth'] == 'Bearer re_teste', 'remetente, destinatário e chave corretos')
checa('http://localhost:8080/redefinir.html?t=' in m['text'] and 'Criar senha nova' in m['html'], 'link aponta para o site certo')
tk = token_do(m)

# não revela quem existe
for corpo, nome in [({'codigo': 'fnx', 'usuario': 'naoexiste'}, 'usuário inexistente'), ({'codigo': 'fnx', 'usuario': 'yan'}, 'usuário sem e-mail'),
                    ({'codigo': 'outra-xyz', 'usuario': 'joao'}, 'empresa inexistente')]:
    st, j = req('POST', '/api/senha/esqueci', corpo)
    checa(st == 200 and j['mensagem'] == padrao, f'mesma resposta para {nome}')
checa(len(emails()) == n0 + 1, 'nenhum e-mail para quem não existe ou não tem e-mail')

st, j = req('GET', f'/api/senha/token/{tk}')
checa(st == 200 and j['nome'] == 'João' and j['codigo'] == 'fnx', 'link válido identifica a pessoa')
checa(req('POST', '/api/senha/redefinir', {'token': tk, 'senha': '123'})[0] == 400, 'senha curta recusada')
J = req('POST', '/api/login', {'codigo': 'fnx', 'usuario': 'joao', 'senha': 'abcdefgh'})[1]['token']
st, j = req('POST', '/api/senha/redefinir', {'token': tk, 'senha': 'novaSenha123'})
checa(st == 200 and j['destino'] == 'index.html?e=fnx', 'redefine a senha')
checa(req('POST', '/api/login', {'codigo': 'fnx', 'usuario': 'joao', 'senha': 'abcdefgh'})[0] == 401, 'senha antiga não entra')
checa(req('POST', '/api/login', {'codigo': 'fnx', 'usuario': 'joao', 'senha': 'novaSenha123'})[0] == 200, 'senha nova entra')
checa(req('GET', '/api/clientes', token=J)[0] == 401, 'sessões antigas encerradas')
checa(req('POST', '/api/senha/redefinir', {'token': tk, 'senha': 'outraSenha123'})[0] == 410, 'link não funciona duas vezes')
checa(req('GET', f'/api/senha/token/{tk}')[0] == 410, 'link usado aparece como expirado')
checa(req('GET', '/api/senha/token/' + 'a' * 48)[0] == 410, 'link inventado recusado')

# limite de 3 por hora (já houve 1)
for _ in range(4): req('POST', '/api/senha/esqueci', {'codigo': 'fnx', 'usuario': 'joao'})
checa(len(emails()) == n0 + 3, 'no máximo 3 e-mails por hora para o mesmo usuário')

# empresa bloqueada não recebe
S = req('POST', '/api/super/login', {'usuario': 'yan.dono', 'senha': 'superSenha1'})[1]['token']
lista = req('POST', '/api/super/empresas', {'codigo': 'bloq-x', 'nome_fantasia': 'Bloq', 'admin_nome': 'B', 'admin_usuario': 'bbb', 'admin_email': 'b@exemplo.com', 'admin_senha': 'senhaBbb123'}, S)[1]
idb = [x['id'] for x in lista if x['codigo'] == 'bloq-x'][0]
req('POST', f'/api/super/empresas/{idb}/status', {'status': 'bloqueada'}, S)
k = len(emails()); req('POST', '/api/senha/esqueci', {'codigo': 'bloq-x', 'usuario': 'bbb'})
checa(len(emails()) == k, 'empresa bloqueada não recebe link')

# dono do sistema
checa(req('PUT', '/api/super/admins/1', {'email': 'dono@exemplo.com'}, S)[0] == 200, 'dono cadastra o próprio e-mail')
k = len(emails()); st, j = req('POST', '/api/super/esqueci', {'usuario': 'yan.dono'})
e = emails(); checa(st == 200 and len(e) == k + 1 and e[-1]['to'] == ['dono@exemplo.com'] and e[-1]['from'].startswith('Painel do sistema <'), 'dono recebe link')
st, j = req('POST', '/api/senha/redefinir', {'token': token_do(e[-1]), 'senha': 'superNova123'})
checa(st == 200 and j['destino'] == 'admin.html', 'dono redefine e volta para o painel')
checa(req('POST', '/api/super/login', {'usuario': 'yan.dono', 'senha': 'superNova123'})[0] == 200, 'dono entra com a senha nova')
checa(req('GET', '/api/super/empresas', token=S)[0] == 401, 'sessão antiga do dono encerrada')
print(f'\n{oks} verificações OK, {len(falhas)} falhas'); sys.exit(1 if falhas else 0)
