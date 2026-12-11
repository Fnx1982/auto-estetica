# Teste da agenda (Worker local na porta 8787, banco criado pelo schema.sql + seed com a empresa "fnx")
import json, sys, datetime, urllib.request
B = 'http://localhost:8787'
urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({})))
falhas, oks = [], 0
def req(metodo, caminho, corpo=None, token=None):
    h = {'Content-Type': 'application/json'}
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

A = req('POST', '/api/login', {'codigo': 'fnx', 'usuario': 'yan', 'senha': '12345678'})[1]['token']
hoje = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=-3))).date()
seg = hoje + datetime.timedelta(days=(7 - hoje.weekday()) % 7 or 7)   # próxima segunda
dom = seg - datetime.timedelta(days=1)
D = seg.isoformat()

st, cfg = req('PUT', '/api/agenda/config', {'inicio': '08:00', 'fim': '12:00', 'intervalo': 30, 'vagas': 1, 'dias': '123456'}, A)
checa(st == 200 and cfg['vagas'] == 1 and cfg['fim'] == '12:00', 'salva horários da agenda')
checa(req('PUT', '/api/agenda/config', {'inicio': '12:00', 'fim': '08:00', 'intervalo': 30, 'vagas': 1, 'dias': '1'}, A)[0] == 400, 'recusa fim antes do início')

st, a1 = req('POST', '/api/agenda', {'cliente_id': 1, 'veiculo_id': 1, 'tipo': 'servico', 'servicos': [1], 'data': D, 'hora': '09:00'}, A)
checa(st == 201 and a1['duracao_min'] == 60 and a1['fim'] == '10:00' and a1['servicos'][0]['nome'] == 'Polimento' and a1['status'] == 'agendado', 'cria agendamento com serviço')
st, j = req('POST', '/api/agenda', {'cliente_id': 1, 'data': D, 'hora': '09:30'}, A)
checa(st == 409 and j.get('codigo') == 'conflito_agenda' and 'lotado' in j['erro'], 'recusa horário lotado (1 vaga)')
st, j = req('POST', '/api/agenda', {'cliente_id': 1, 'data': D, 'hora': '09:30', 'forcar': True}, A)
checa(st == 201, 'forçar encaixe funciona'); encaixe = j['id']
st, j = req('POST', '/api/agenda', {'cliente_id': 1, 'data': dom.isoformat(), 'hora': '09:00'}, A)
checa(st == 409 and 'não abre' in j['erro'], 'recusa domingo (fechado)')
st, j = req('POST', '/api/agenda', {'cliente_id': 1, 'data': D, 'hora': '11:30', 'duracao_min': 60}, A)
checa(st == 409 and 'fora do horário' in j['erro'], 'recusa horário que passa do fechamento')
st, j = req('POST', '/api/agenda', {'cliente_id': 1, 'tipo': 'orcamento', 'data': D, 'hora': '11:00'}, A)
checa(st == 201 and j['duracao_min'] == 30 and j['tipo'] == 'orcamento', 'orçamento sem serviço dura 30 min')

st, h = req('GET', f'/api/agenda/horarios?data={D}&duracao=60', token=A)
livres = {x['hora']: x['livre'] for x in h['horarios']}
checa(h['aberto'] and livres['09:00'] is False and livres['08:00'] is True and livres['10:00'] is False and '11:30' not in livres, 'horários livres calculados')
checa(req('GET', f'/api/agenda/horarios?data={dom.isoformat()}&duracao=60', token=A)[1]['horarios'] == [], 'domingo sem horários')

# colaborador ocupado
req('PUT', '/api/agenda/config', {'inicio': '08:00', 'fim': '18:00', 'intervalo': 30, 'vagas': 3, 'dias': '123456'}, A)
st, c1 = req('POST', '/api/agenda', {'cliente_id': 1, 'data': D, 'hora': '14:00', 'colaborador_id': 2}, A)
st, j = req('POST', '/api/agenda', {'cliente_id': 1, 'data': D, 'hora': '14:30', 'colaborador_id': 2}, A)
checa(st == 409 and 'colaborador' in j['erro'], 'recusa colaborador em dois carros ao mesmo tempo')
st, j = req('POST', '/api/agenda', {'cliente_id': 1, 'data': D, 'hora': '14:30', 'colaborador_id': 1}, A)
checa(st == 201, 'outro colaborador no mesmo horário pode')

# listar
st, l = req('GET', f'/api/agenda?de={D}&ate={(seg + datetime.timedelta(days=6)).isoformat()}', token=A)
checa(st == 200 and len(l['agendamentos']) == 5 and l['agendamentos'][0]['cliente_nome'] == 'Carlos' and l['config']['vagas'] == 3, 'lista a semana')

# status e remarcação
req('POST', f'/api/agenda/{a1["id"]}/status', {'status': 'confirmado'}, A)
st, j = req('PUT', f'/api/agenda/{a1["id"]}', {'cliente_id': 1, 'veiculo_id': 1, 'servicos': [1], 'data': D, 'hora': '08:00'}, A)
checa(st == 200 and j['hora'] == '08:00' and j['status'] == 'agendado', 'remarcar volta para "agendado"')
st, j = req('PUT', f'/api/agenda/{a1["id"]}', {'cliente_id': 1, 'veiculo_id': 1, 'servicos': [1], 'data': D, 'hora': '08:00', 'obs': 'chave na portaria'}, A)
checa(st == 200 and j['obs'] == 'chave na portaria', 'editar no mesmo horário não conflita consigo mesmo')
st, j = req('POST', f'/api/agenda/{a1["id"]}/status', {'status': 'concluido', 'ordem_id': 1}, A)
checa(st == 200 and j['status'] == 'concluido' and j['ordem_id'] == 1, 'concluir ligando à entrada')
checa(req('POST', f'/api/agenda/{a1["id"]}/status', {'status': 'xpto'}, A)[0] == 400, 'status inválido recusado')
checa(req('POST', '/api/agenda', {'cliente_id': 1, 'veiculo_id': 999, 'data': D, 'hora': '15:00'}, A)[0] == 400, 'veículo de outro cliente recusado')

# painel: hoje
st, j = req('POST', '/api/agenda', {'cliente_id': 1, 'data': hoje.isoformat(), 'hora': '07:00', 'forcar': True}, A)
checa(any(x['id'] == j['id'] for x in req('GET', '/api/painel', token=A)[1]['agenda_hoje']), 'agenda de hoje aparece no painel')
checa(req('DELETE', f'/api/agenda/{j["id"]}', token=A)[0] == 200, 'excluir agendamento')

# isolamento: outra empresa
S = req('POST', '/api/super/login', {'usuario': 'yan.dono', 'senha': 'superSenha1'})[1]['token']
req('POST', '/api/super/empresas', {'codigo': 'outra-ag', 'nome_fantasia': 'Outra', 'admin_nome': 'O', 'admin_usuario': 'outro', 'admin_senha': 'senhaOutra1'}, S)
O = req('POST', '/api/login', {'codigo': 'outra-ag', 'usuario': 'outro', 'senha': 'senhaOutra1'})[1]['token']
checa(req('GET', f'/api/agenda?de={D}&ate={D}', token=O)[1]['agendamentos'] == [], 'outra empresa não vê a agenda')
checa(req('GET', f'/api/agenda/horarios?data={D}&duracao=60', token=O)[1]['horarios'][2]['vagas_livres'] == 2, 'ocupação de uma empresa não afeta a outra')
for metodo, rota, corpo in [('PUT', f'/api/agenda/{encaixe}', {'cliente_id': 1, 'data': D, 'hora': '09:00'}), ('DELETE', f'/api/agenda/{encaixe}', None),
                            ('POST', f'/api/agenda/{encaixe}/status', {'status': 'cancelado'}), ('POST', '/api/agenda', {'cliente_id': 1, 'data': D, 'hora': '09:00'}),
                            ('GET', f'/api/agenda/horarios?data={D}&duracao=60&colaborador=2', None)]:
    st, j = req(metodo, rota, corpo, O)
    checa(st in (400, 404), f'outra empresa bloqueada em {metodo} {rota} ({st})')
checa(req('GET', f'/api/agenda?de={D}&ate={D}', token=A)[1]['agendamentos'][1]['status'] == 'agendado', 'agendamento da A intacto')

# LGPD
dados = json.loads(json.dumps(req('GET', '/api/clientes/1/dados', token=A)[1]))
checa(len(dados['agendamentos']) >= 4, 'exportação do cliente inclui agendamentos')
print(f'\n{oks} verificações OK, {len(falhas)} falhas'); sys.exit(1 if falhas else 0)
