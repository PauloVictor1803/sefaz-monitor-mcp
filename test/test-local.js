import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, afterEach } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as service from '../src/services/sefazService.js';
import { handler } from '../netlify/functions/mcp.js';
import { lerDisponibilidadeNfe, verificarAutorizadorNfe } from '../src/services/portalNfe.js';

// Snapshot público de 30/11/2026. A suíte não depende da rede.
const fixture = JSON.parse(await readFile(new URL('./fixtures/webmania-components-2026-11-30.json', import.meta.url)));
const fetchOriginal = globalThis.fetch;
const dateOriginal = Date.now;
afterEach(() => { globalThis.fetch = fetchOriginal; Date.now = dateOriginal; });
async function preparar(components = fixture, summary = { page: { status: 'UP' } }) {
    globalThis.fetch = async url => {
        if (url.includes('disponibilidade.aspx')) throw new Error('Portal Nacional indisponível (teste)');
        return { ok: true, json: async () => structuredClone(url.includes('summary') ? summary : components) };
    };
    return service.obterDadosWebmania(true);
}

const semaforo = cor => `<td><img src="imagens/bola_${cor}_P.png" /></td>`;
const tabelaNfe = `<span>Última Verificação: 14/12/2026 15:35:13</span>
    <tr><td>BA</td>${semaforo('verde').repeat(5)}<td>-</td>${semaforo('verde').repeat(2)}</tr>
    <tr><td>SP</td>${semaforo('amarelo').repeat(5)}<td>2</td>${semaforo('verde').repeat(2)}</tr>
    <tr><td>MG</td>${semaforo('vermelho').repeat(5)}<td>-</td>${semaforo('verde').repeat(2)}</tr>`;

test('lê semáforos e horário do painel público sem tratar dados antigos como atuais', () => {
    const dados = lerDisponibilidadeNfe(tabelaNfe);
    assert.equal(dados.verificadoEm, '2026-12-14T18:35:13.000Z');
    Date.now = () => Date.parse('2026-12-14T18:36:00Z');
    assert.equal(verificarAutorizadorNfe(dados, 'BA').status, 'OPERACIONAL');
    assert.equal(verificarAutorizadorNfe(dados, 'SP').status, 'DEGRADADO');
    assert.equal(verificarAutorizadorNfe(dados, 'MG').status, 'PARCIAL');
    assert.equal(verificarAutorizadorNfe(dados, 'AM').status, 'DESCONHECIDO');
    Date.now = () => Date.parse('2026-12-14T18:51:00Z');
    assert.equal(verificarAutorizadorNfe(dados, 'BA').status, 'DESCONHECIDO');
    assert.throws(() => lerDisponibilidadeNfe('<html>Erro</html>'), /Horário/);
});

test('divergência da Bahia aparece nas quatro ferramentas MCP sem repetir a recomendação da Webmania', async () => {
    Date.now = () => Date.parse('2026-12-14T18:36:00Z');
    const componentes = structuredClone(fixture);
    componentes.components[0].children.find(c => c.name === 'BA').status = 'MAJOROUTAGE';
    await preparar(componentes, { page: { status: 'ONEMAJOROUTAGE' }, activeIncidents: [{
        name: 'NF-e: Sefaz BA (Offline)',
        status: 'IDENTIFIED',
        impact: 'MAJOROUTAGE',
        started: '2026-12-14T12:35:38.000Z',
        lastUpdate: { message: 'As notas fiscais devem ser emitidas no ambiente de contingência SVC-RS.' }
    }] });
    let consultas = 0;
    globalThis.fetch = async (url, opcoes) => {
        consultas++;
        if (!url.includes('?')) return new Response(null, { status: 302, headers: { 'Set-Cookie': 'AspxAutoDetectCookieSupport=1; path=/' } });
        assert.equal(opcoes.headers.Cookie, 'AspxAutoDetectCookieSupport=1');
        return new Response(tabelaNfe);
    };
    for (const [name, args, validar] of [
        ['consultar_status_geral_sefaz', {}, dados => {
            assert.equal(dados.statusGeral, 'PARCIAL');
            assert.equal(dados.statusFonteOriginal, 'ONEMAJOROUTAGE');
            assert.equal(dados.dadosCompletos, true);
            assert.equal(dados.fontesDivergentes, true);
        }],
        ['consultar_status_uf', { uf: 'BA', tipo_documento: 'NFE' }, dados => {
            assert.equal(dados.operacional, null);
            assert.equal(dados.documentos[0].status, 'OFFLINE');
            assert.equal(dados.documentos[0].portalNfe.status, 'OPERACIONAL');
        }],
        ['consultar_incidentes_sefaz', {}, dados => assert.equal(dados.ativos[0].fontesDivergentes, true)],
        ['listar_todos_estados_sefaz', { tipo_documento: 'NFE' },
            dados => assert.equal(dados.estados.find(c => c.uf === 'BA').fontesDivergentes, true)]
    ]) {
        const res = await handler({ httpMethod: 'POST', path: '/mcp', headers: {}, body: JSON.stringify({
            jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args }
        }) });
        const result = JSON.parse(res.body).result;
        assert(!result.isError);
        validar(JSON.parse(result.content[1].text));
        assert.match(result.content[0].text, /Painel público do Portal Nacional/);
        assert.doesNotMatch(res.body, /devem ser emitidas|SVC-RS/);
    }
    assert.equal((await service.consultarStatusUf('BA', 'NFCE')).totalIncidentesUf, 0);
    assert.equal(consultas, 2);
});

test('reconhece os estados agregados documentados da Instatus', async () => {
    for (const [origem, esperado] of Object.entries({
        HASISSUES: 'DEGRADADO',
        ALLMAJOROUTAGE: 'OFFLINE',
        SOMEMAJOROUTAGE: 'PARCIAL',
        ONEPARTIALOUTAGE: 'PARCIAL',
        SOMEMINOROUTAGE: 'PARCIAL',
        ONEDEGRADEDPERFORMANCE: 'DEGRADADO',
        SOMEUNDERMAINTENANCE: 'MANUTENCAO',
        STATUS_NOVO: 'DESCONHECIDO'
    })) {
        await preparar(fixture, { page: { status: origem } });
        const dados = await service.consultarStatusGeral();
        assert.equal(dados.statusGeral, esperado);
        assert.equal(dados.dadosCompletos, true);
    }
});

test('normaliza os 31 filhos dos quatro grupos e aceita formato plano', () => {
    const flat = service.normalizarComponentes(fixture);
    assert.equal(flat.length, 31);
    assert(flat.every(c => c.group?.name && !c.isParent));
    const mg = flat.find(c => c.name === 'MG' && c.group.name === 'Autorizadores de NF-e');
    assert.equal(mg.id, 'clw6teofu13428bin46j2zwzuh');
    assert.equal(mg.status, 'OPERATIONAL');
    assert.deepEqual(service.normalizarComponentes(flat), flat);
    assert.throws(() => service.normalizarComponentes({ invalid: [] }), /inválido/);
});

test('NF-e resolve 27 estados: MG próprio, RJ/SVRS e MA/SVAN', async () => {
    await preparar();
    const lista = await service.listarTodosEstados('NFE');
    assert.equal(lista.totalEstados, 27);
    assert(lista.estados.every(c => c.componenteId && c.status === 'OPERACIONAL'));
    const autor = uf => lista.estados.find(c => c.uf === uf).autorizador;
    assert.equal(autor('MG'), 'SEFAZ-MG');
    assert.equal(autor('RJ'), 'SVRS');
    assert.equal(autor('MA'), 'SVAN');
});

test('BA distingue NF-e e NFC-e; SP usa próprio', async () => {
    await preparar();
    const ba = await service.consultarStatusUf('BA');
    assert.equal(ba.documentos.find(d => d.documento === 'NFE').autorizador, 'SEFAZ-BA');
    assert.equal(ba.documentos.find(d => d.documento === 'NFCE').autorizador, 'SVRS');
    assert.equal((await service.consultarStatusUf('SP', 'NFCE')).documentos[0].autorizador, 'SEFAZ-SP');
});

test('UF ausente não recebe autorizador arbitrário; MDF-e mantém SVRS', async () => {
    const incompleta = structuredClone(fixture);
    incompleta.components[1].children = incompleta.components[1].children.filter(c => c.name !== 'SVRS');
    incompleta.components[2].children = incompleta.components[2].children.filter(c => c.name !== 'SVRS');
    await preparar(incompleta);
    const sc = await service.consultarStatusUf('SC', 'NFCE');
    assert.equal(sc.documentos[0].status, 'DESCONHECIDO');
    assert.equal(sc.documentos[0].autorizador, 'N/A');
    assert.equal(sc.operacional, null);
    assert.equal(sc.dadosCompletos, false);
    assert.match(sc.resumoTexto, /não é possível confirmar normalidade/);
    assert.equal((await service.consultarStatusUf('AC', 'CTE')).documentos[0].autorizador, 'N/A');
    assert.equal((await service.consultarStatusUf('AC', 'MDFE')).documentos[0].autorizador, 'SVRS');
});

test('cobertura incompleta não vira normalidade no geral nem nos incidentes', async () => {
    const incompleta = structuredClone(fixture);
    incompleta.components[1].children = incompleta.components[1].children.filter(c => c.name !== 'SVRS');
    await preparar(incompleta);
    const geral = await service.consultarStatusGeral();
    assert.equal(geral.statusGeral, 'DESCONHECIDO');
    assert.equal(geral.statusFonte, 'OPERACIONAL');
    assert.equal(geral.dadosCompletos, false);
    assert(geral.coberturaAusente.some(c => c.uf === 'SC' && c.documento === 'NFCE'));
    assert.doesNotMatch(geral.resumoTexto, /Todos os autorizadores.*normalmente/);
    assert.doesNotMatch((await service.consultarIncidentes()).resumoTexto, /Todos os autorizadores estão estáveis/);
});

test('relações oficiais completam SC/NFC-e e CT-e/SVSP sem inventar status', async () => {
    await preparar();
    assert.equal((await service.consultarStatusUf('SC', 'NFCE')).documentos[0].autorizador, 'SVRS');
    for (const uf of ['AP', 'PE', 'RR']) {
        assert.equal((await service.consultarStatusUf(uf, 'CTE')).documentos[0].autorizador, 'SVSP');
    }
    assert.equal((await service.consultarStatusUf('AC', 'CTE')).documentos[0].autorizador, 'SVRS');
    for (const doc of ['NFE', 'NFCE', 'CTE', 'MDFE']) {
        const lista = await service.listarTodosEstados(doc);
        assert.equal(lista.totalEstados, 27);
        assert(lista.estados.every(e => e.componenteId && e.status === 'OPERACIONAL'));
    }
    const geral = await service.consultarStatusGeral();
    assert.equal(geral.statusGeral, 'OPERACIONAL');
    assert.equal(geral.dadosCompletos, true);
    assert.deepEqual(geral.coberturaAusente, []);
    const falha = structuredClone(fixture);
    falha.components[2].children.find(c => c.name === 'SVSP').status = 'MAJOROUTAGE';
    await preparar(falha);
    assert.equal((await service.consultarStatusUf('PE', 'CTE')).operacional, false);
});

test('componentes vazios e status novo não viram operacional', async () => {
    await preparar({ components: [] });
    assert.equal((await service.consultarStatusGeral()).statusGeral, 'DESCONHECIDO');
    assert.equal((await service.consultarStatusUf('MG', 'NFE')).operacional, null);
    assert.equal(service.formatarStatus('NOVO_STATUS').codigo, 'DESCONHECIDO');
});

test('queda em filho é contada mesmo com resumo UP sem incidente', async () => {
    const falha = structuredClone(fixture);
    falha.components[0].children.find(c => c.name === 'MG').status = 'MAJOROUTAGE';
    await preparar(falha);
    const geral = await service.consultarStatusGeral();
    assert.equal(geral.statusGeral, 'DEGRADADO');
    assert.equal(geral.totalComponentesComProblema, 1);
    assert.equal(geral.componentesComProblema[0].nome, 'MG');
    assert.match(geral.resumoTexto, /MG: Fora do Ar/);
    assert.equal((await service.consultarStatusUf('MG', 'NFE')).operacional, false);
    assert.deepEqual((await service.listarTodosEstados('NFE', true)).estados.map(c => c.uf), ['MG']);
});

test('ausência de incidentes não esconde manutenção nem queda global', async () => {
    await preparar(fixture, { page: { status: 'UP' }, activeMaintenances: [{ name: 'Manutenção', start: '2026-11-30T10:00:00Z' }] });
    assert.equal((await service.consultarStatusGeral()).statusGeral, 'DEGRADADO');
    await preparar(fixture, { page: { status: 'DOWN' } });
    assert.equal((await service.consultarStatusGeral()).statusGeral, 'OFFLINE');
});

test('cache preserva coleta e avisa falha ao renovar em todas consultas', async () => {
    const inicial = await preparar();
    assert.equal((await service.consultarStatusGeral()).atualizadoEm, inicial.atualizadoEm);
    Date.now = () => dateOriginal() + 120000;
    globalThis.fetch = async () => { throw new Error('Rede indisponível (teste)'); };
    for (const resultado of [await service.consultarStatusGeral(), await service.consultarStatusUf('MG', 'NFE'), await service.consultarIncidentes(), await service.listarTodosEstados('NFE', true)]) {
        assert.equal(resultado.atualizadoEm, inicial.atualizadoEm);
        assert.equal(resultado.dadosDesatualizados, true);
        assert.match(resultado.resumoTexto, /cache prévio/);
        assert.doesNotMatch(resultado.resumoTexto, /100% dos estados/);
    }
    assert.equal((await service.consultarStatusUf('MG', 'NFE')).operacional, null);
});

test('quatro ferramentas MCP e quatro rotas REST retornam serviço corrigido', async () => {
    await preparar();
    for (const [name, args] of [
        ['consultar_status_geral_sefaz', {}],
        ['consultar_status_uf', { uf: 'MG', tipo_documento: 'NFE' }],
        ['consultar_incidentes_sefaz', { apenas_ativos: true }],
        ['listar_todos_estados_sefaz', { tipo_documento: 'NFE' }]
    ]) {
        const res = await handler({ httpMethod: 'POST', path: '/mcp', headers: {}, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
        assert.equal(res.statusCode, 200);
        const result = JSON.parse(res.body).result;
        assert(!result.isError);
        const dados = JSON.parse(result.content[1].text);
        assert(dados.atualizadoEm);
        if (name === 'consultar_status_uf') assert.equal(dados.documentos[0].autorizador, 'SEFAZ-MG');
        if (name === 'listar_todos_estados_sefaz') assert.equal(dados.estados.length, 27);
    }
    for (const path of ['/api/status', '/api/uf', '/api/incidentes', '/api/estados']) {
        const res = await handler({ httpMethod: 'GET', path, headers: {}, queryStringParameters: path === '/api/uf' ? { uf: 'MG', doc: 'NFE' } : {} });
        assert.equal(res.statusCode, 200);
        assert(JSON.parse(res.body).atualizadoEm);
    }
});

test('painel distingue dados incompletos, manutenção e monitor indisponível', async () => {
    const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
    const funcao = html.slice(html.indexOf('async function carregarDadosIniciais()'), html.indexOf('function renderizarIncidentes(data)'));
    for (const [statusGeral, esperado, dadosCompletos = true, fontesDivergentes = false] of [
        ['OPERACIONAL', 'SEFAZ OPERACIONAL'],
        ['DESCONHECIDO', 'DADOS INCOMPLETOS', false],
        ['DESCONHECIDO', 'STATUS NÃO IDENTIFICADO'],
        ['PARCIAL', 'FONTES DIVERGENTES', true, true],
        ['MANUTENCAO', 'SEFAZ EM MANUTENÇÃO'],
        ['OFFLINE', 'SEFAZ OFFLINE'],
        [null, 'MONITOR INDISPONÍVEL']
    ]) {
        const elementos = {};
        await runInNewContext(funcao + '; carregarDadosIniciais();', {
            document: { getElementById: id => elementos[id] ||= { style: {} } },
            fetch: async () => ({ ok: statusGeral !== null, json: async () => ({
                statusGeral, dadosCompletos, fontesDivergentes, statusGeralRotulo: statusGeral, atualizadoEm: '2026-11-30T12:00:00Z'
            }) }),
            renderizarIncidentes() {}, carregarEstados: async () => {}, console: { error() {} }
        });
        assert.equal(elementos.headerStatusText.innerText, esperado);
    }
});
