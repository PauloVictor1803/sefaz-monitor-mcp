import assert from 'node:assert/strict';
import { handler } from '../netlify/functions/mcp.js';

// Sem argumento: handler Netlify local com a Webmania real.
// Com URL: valida também o transporte HTTP do deploy.
const base = process.argv[2]?.replace(/\/$/, '');
async function rpc(method, params = {}) {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
    let payload;
    if (base) {
        const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body, signal: AbortSignal.timeout(25000) });
        assert.equal(res.status, 200);
        payload = await res.json();
    } else {
        const res = await handler({ httpMethod: 'POST', path: '/mcp', headers: {}, body });
        assert.equal(res.statusCode, 200);
        payload = JSON.parse(res.body);
    }
    assert(!payload.error, JSON.stringify(payload.error));
    assert(!payload.result.isError, JSON.stringify(payload.result));
    return payload.result;
}
async function tool(name, args = {}) {
    const result = await rpc('tools/call', { name, arguments: args });
    const data = JSON.parse(result.content[1].text);
    assert(data.atualizadoEm, 'Deploy ainda não contém a correção');
    assert(!data.dadosDesatualizados, 'Dados desatualizados');
    return data;
}

await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'sefaz-live-test', version: '1.0' } });
assert.equal((await rpc('tools/list')).tools.length, 4);
const geral = await tool('consultar_status_geral_sefaz');
assert.doesNotMatch(geral.resumoTexto, /Todos os autorizadores.*normalmente/);
const mg = await tool('consultar_status_uf', { uf: 'MG', tipo_documento: 'NFE' });
assert.equal(mg.documentos[0].autorizador, 'SEFAZ-MG');
assert(mg.documentos[0].componenteId);
const ba = await tool('consultar_status_uf', { uf: 'BA', tipo_documento: 'TODOS' });
assert.equal(ba.documentos.find(d => d.documento === 'NFE').autorizador, 'SEFAZ-BA');
assert.equal(ba.documentos.find(d => d.documento === 'NFCE').autorizador, 'SVRS');
const inc = await tool('consultar_incidentes_sefaz', { apenas_ativos: true });
assert(Array.isArray(inc.ativos));
const identificados = {};
for (const tipo_documento of ['NFE', 'NFCE', 'CTE', 'MDFE']) {
    const estados = await tool('listar_todos_estados_sefaz', { tipo_documento });
    assert.equal(estados.estados.length, 27);
    assert(estados.estados.every(e => e.componenteId && e.status !== 'DESCONHECIDO'));
    identificados[tipo_documento] = estados.estados.length;
}
console.log(JSON.stringify({ alvo: base || 'handler local + Webmania real', ferramentas: 4, identificados, mg: mg.documentos[0].autorizador, baNfe: 'SEFAZ-BA', baNfce: 'SVRS', statusGeral: geral.statusGeral, coberturaAusente: geral.coberturaAusente, incidentesAtivos: inc.ativos.length }, null, 2));
