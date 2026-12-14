import { rootCertificates } from 'node:tls';
import { Agent } from 'undici';
import isrgRootYr from './isrgRootYr.js';

export const PORTAL_NFE = 'https://www.nfe.fazenda.gov.br/portal/disponibilidade.aspx';

const CACHE_MS = 60_000;
const MAX_IDADE_MS = 15 * 60_000;
// O Portal envia a cadeia curta YR. Completa a cadeia até a raiz X1 de
// confiança do Node sem alterar a validação TLS das outras fontes.
const dispatcher = new Agent({ connect: { ca: [...rootCertificates, isrgRootYr] } });
let cache;
let consultaEmAndamento;

export function lerDisponibilidadeNfe(html) {
    const data = /Verifica[^:<]+:\s*(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}:\d{2}:\d{2})/i.exec(html);
    if (!data) throw new Error('Horário do Portal Nacional ausente');
    const [, dia, mes, ano, hora] = data;
    const verificadoEm = new Date(`${ano}-${mes}-${dia}T${hora}-03:00`).toISOString();
    const statusPorAutorizador = new Map();

    for (const [linha] of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
        const celulas = [...linha.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(celula => celula[1].trim());
        const autorizador = celulas[0];
        if (celulas.length !== 9 || !/^(?:[A-Z]{2}|SVAN|SVRS)$/.test(autorizador)) continue;

        const servicos = [1, 2, 3, 4, 5, 7, 8].map(indice => celulas[indice])
            .filter(celula => celula !== '-' && celula !== '');
        const cores = servicos.map(celula => /\bbola_(verde|amarelo|vermelho)_[a-z]\.png\b/i.exec(celula)?.[1]?.toLowerCase());
        const autorizacao = /\bbola_(verde|amarelo|vermelho)_/i.test(celulas[1]);
        const statusServico = /\bbola_(verde|amarelo|vermelho)_/i.test(celulas[5]);
        if (!autorizacao || !statusServico || !cores.every(Boolean)) continue;

        let status = 'OPERACIONAL';
        if (cores.every(cor => cor === 'vermelho')) status = 'OFFLINE';
        else if (cores.includes('vermelho')) status = 'PARCIAL';
        else if (cores.includes('amarelo')) status = 'DEGRADADO';
        statusPorAutorizador.set(autorizador, status);
    }
    if (!statusPorAutorizador.size) throw new Error('Tabela de disponibilidade do Portal Nacional ausente');
    return { verificadoEm, statusPorAutorizador };
}

async function consultarPortal() {
    const signal = AbortSignal.timeout(3500);
    const opcoes = { redirect: 'manual', signal, dispatcher };
    let resposta = await fetch(PORTAL_NFE, opcoes);
    if (resposta.status === 302) {
        const cookie = resposta.headers.get('set-cookie')?.match(/AspxAutoDetectCookieSupport=[^;,\s]+/)?.[0];
        if (!cookie) throw new Error('Sessão do Portal Nacional indisponível');
        await resposta.body?.cancel();
        resposta = await fetch(`${PORTAL_NFE}?AspxAutoDetectCookieSupport=1`, {
            ...opcoes, headers: { Cookie: cookie }
        });
    }
    if (!resposta.ok) throw new Error(`Portal Nacional respondeu HTTP ${resposta.status}`);
    return lerDisponibilidadeNfe(await resposta.text());
}

export async function obterDisponibilidadeNfe() {
    if (cache && Date.now() < cache.expiraEm) return cache.dados;
    consultaEmAndamento ??= consultarPortal()
        .catch(() => null)
        .then(dados => {
            cache = { dados, expiraEm: Date.now() + CACHE_MS };
            return dados;
        })
        .finally(() => { consultaEmAndamento = undefined; });
    return consultaEmAndamento;
}

export function verificarAutorizadorNfe(dados, autorizador) {
    const idade = dados ? Date.now() - Date.parse(dados.verificadoEm) : Infinity;
    const status = idade >= -60_000 && idade <= MAX_IDADE_MS
        ? dados.statusPorAutorizador.get(autorizador)
        : undefined;
    return { fonte: PORTAL_NFE, autorizador, status: status || 'DESCONHECIDO', verificadoEm: dados?.verificadoEm || null };
}
