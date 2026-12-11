// Verifica que TODA consulta SQL do Worker que mexe em dados de empresa filtra por empresa_id.
// Uso: node testes/verificar-isolamento.js   (sai com erro se achar alguma consulta sem filtro)
const fs = require('fs');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'worker', 'worker.js'), 'utf8');
const TABELAS = ['usuarios', 'servicos', 'clientes', 'veiculos', 'ordens', 'avarias', 'fotos', 'fotos_entrega', 'orcamentos',
  'orcamento_itens', 'produtos', 'movimentos_estoque', 'lancamentos', 'config', 'empresa', 'acessos_suporte', 'agendamentos'];
const re = /(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g; // literais de texto
const problemas = [];
let m, n = 0;
while ((m = re.exec(src))) {
  const t = m[2];
  if (!/\b(SELECT|UPDATE|DELETE\s+FROM|INSERT\s+INTO)\b/.test(t)) continue;
  const usa = TABELAS.filter(tb => new RegExp(`\\b(FROM|JOIN|UPDATE|INTO)\\s+${tb}\\b`, 'i').test(t));
  if (!usa.length) continue;
  n++;
  if (t.includes('/*todas-empresas') || t.includes('/*filtro-no-uso*/')) continue;
  if (/\bempresa_id\b/.test(t)) continue;
  if (usa.length === 1 && usa[0] === 'empresa' && /WHERE id = \?/.test(t)) continue;
  const linha = src.slice(0, m.index).split('\n').length;
  problemas.push(`linha ${linha}: ${t.replace(/\s+/g, ' ').slice(0, 110)}`);
}
console.log(`${n} consultas em tabelas de empresa verificadas.`);
if (problemas.length) { console.log('SEM FILTRO DE EMPRESA:\n' + problemas.join('\n')); process.exit(1); }
console.log('OK: todas filtram por empresa (ou estão marcadas como de propósito).');
