/**
 * Serviço de Monitoramento em Tempo Real dos Servidores da SEFAZ
 * Fonte de dados: Monitor SEFAZ Webmania® (v3 API pública)
 * https://monitorsefaz.webmaniabr.com
 */

import { obterDisponibilidadeNfe, verificarAutorizadorNfe } from './portalNfe.js';

const SUMMARY_URL = 'https://monitorsefaz.webmaniabr.com/v3/summary.json';
const COMPONENTS_URL = 'https://monitorsefaz.webmaniabr.com/v3/components.json';

// Complementa descrições ausentes da Webmania; não fornece status estático.
// Relações oficiais verificadas em 30/11/2026:
// CT-e: https://www.cte.fazenda.gov.br/portal/webServices.aspx
// NFC-e SC: https://www.sef.sc.gov.br/api-portal/Documento/ver/1398?origem=legado
const UFS_VIRTUAIS = {
    NFCE: { SVRS: ['SC'] },
    CTE: {
        SVSP: ['AP', 'PE', 'RR'],
        SVRS: ['AC', 'AL', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'PA', 'PB', 'PI', 'RJ', 'RN', 'RO', 'SC', 'SE', 'TO']
    }
};

// Dicionário dos 27 Estados do Brasil
export const ESTADOS_BRASIL = {
    'AC': { nome: 'Acre', regiao: 'Norte' },
    'AL': { nome: 'Alagoas', regiao: 'Nordeste' },
    'AP': { nome: 'Amapá', regiao: 'Norte' },
    'AM': { nome: 'Amazonas', regiao: 'Norte' },
    'BA': { nome: 'Bahia', regiao: 'Nordeste' },
    'CE': { nome: 'Ceará', regiao: 'Nordeste' },
    'DF': { nome: 'Distrito Federal', regiao: 'Centro-Oeste' },
    'ES': { nome: 'Espírito Santo', regiao: 'Sudeste' },
    'GO': { nome: 'Goiás', regiao: 'Centro-Oeste' },
    'MA': { nome: 'Maranhão', regiao: 'Nordeste' },
    'MT': { nome: 'Mato Grosso', regiao: 'Centro-Oeste' },
    'MS': { nome: 'Mato Grosso do Sul', regiao: 'Centro-Oeste' },
    'MG': { nome: 'Minas Gerais', regiao: 'Sudeste' },
    'PA': { nome: 'Pará', regiao: 'Norte' },
    'PB': { nome: 'Paraíba', regiao: 'Nordeste' },
    'PR': { nome: 'Paraná', regiao: 'Sul' },
    'PE': { nome: 'Pernambuco', regiao: 'Nordeste' },
    'PI': { nome: 'Piauí', regiao: 'Nordeste' },
    'RJ': { nome: 'Rio de Janeiro', regiao: 'Sudeste' },
    'RN': { nome: 'Rio Grande do Norte', regiao: 'Nordeste' },
    'RS': { nome: 'Rio Grande do Sul', regiao: 'Sul' },
    'RO': { nome: 'Rondônia', regiao: 'Norte' },
    'RR': { nome: 'Roraima', regiao: 'Norte' },
    'SC': { nome: 'Santa Catarina', regiao: 'Sul' },
    'SP': { nome: 'São Paulo', regiao: 'Sudeste' },
    'SE': { nome: 'Sergipe', regiao: 'Nordeste' },
    'TO': { nome: 'Tocantins', regiao: 'Norte' }
};

export const TIPOS_DOCUMENTO = {
    'NFE': {
        codigo: 'NFE',
        nome: 'NF-e (Nota Fiscal Eletrônica)',
        grupoWebmania: 'Autorizadores de NF-e'
    },
    'NFCE': {
        codigo: 'NFCE',
        nome: 'NFC-e (Nota de Consumidor Eletrônica)',
        grupoWebmania: 'Autorizadores de NFC-e'
    },
    'CTE': {
        codigo: 'CTE',
        nome: 'CT-e (Conhecimento de Transporte Eletrônico)',
        grupoWebmania: 'Autorizadores de CT-e'
    },
    'MDFE': {
        codigo: 'MDFE',
        nome: 'MDF-e (Manifesto de Documentos Fiscais)',
        grupoWebmania: 'Autorizadores de MDF-e'
    }
};

// Cache em memória (TTL: 60 segundos)
let cacheDados = {
    summary: null,
    components: null,
    timestamp: 0
};
const CACHE_TTL_MS = 60 * 1000;

/**
 * Traduz e formata status em linguagem amigável com emoji
 */
export function formatarStatus(statusRaw) {
    const s = String(statusRaw || '').toUpperCase();
    switch (s) {
        case 'OPERATIONAL':
        case 'UP':
            return { codigo: 'OPERACIONAL', rotulo: 'Operacional', emoji: '🟢', classe: 'up' };
        case 'DEGRADED_PERFORMANCE':
        case 'DEGRADEDPERFORMANCE':
        case 'DEGRADED':
            return { codigo: 'DEGRADADO', rotulo: 'Instabilidade / Lentidão', emoji: '🟡', classe: 'degraded' };
        case 'PARTIAL_OUTAGE':
        case 'PARTIALOUTAGE':
            return { codigo: 'PARCIAL', rotulo: 'Queda Parcial', emoji: '🟠', classe: 'partial' };
        case 'MAJOR_OUTAGE':
        case 'MAJOROUTAGE':
        case 'DOWN':
        case 'OFFLINE':
            return { codigo: 'OFFLINE', rotulo: 'Fora do Ar (Offline)', emoji: '🔴', classe: 'down' };
        case 'UNDER_MAINTENANCE':
        case 'UNDERMAINTENANCE':
        case 'MAINTENANCE':
            return { codigo: 'MANUTENCAO', rotulo: 'Em Manutenção', emoji: '🔵', classe: 'maintenance' };
        default:
            return { codigo: 'DESCONHECIDO', rotulo: 'Não identificado', emoji: '⚪', classe: 'unknown' };
    }
}

// A API v3 usa estados de página diferentes dos estados de cada componente.
// https://monitorsefaz.webmaniabr.com/public-api | https://instatus.com/help/api
const STATUS_PAGINA_INSTATUS = new Map(Object.entries({
    HASISSUES: 'DEGRADED',
    ALLUNDERMAINTENANCE: 'MAINTENANCE',
    SOMEUNDERMAINTENANCE: 'MAINTENANCE',
    ONEUNDERMAINTENANCE: 'MAINTENANCE',
    ALLDEGRADEDPERFORMANCE: 'DEGRADED',
    SOMEDEGRADEDPERFORMANCE: 'DEGRADED',
    ONEDEGRADEDPERFORMANCE: 'DEGRADED',
    ALLPARTIALOUTAGE: 'PARTIALOUTAGE',
    SOMEPARTIALOUTAGE: 'PARTIALOUTAGE',
    ONEPARTIALOUTAGE: 'PARTIALOUTAGE',
    ALLMINOROUTAGE: 'PARTIALOUTAGE',
    SOMEMINOROUTAGE: 'PARTIALOUTAGE',
    ONEMINOROUTAGE: 'PARTIALOUTAGE',
    ALLMAJOROUTAGE: 'MAJOROUTAGE',
    SOMEMAJOROUTAGE: 'PARTIALOUTAGE',
    ONEMAJOROUTAGE: 'PARTIALOUTAGE'
}));

const ORIENTACAO_ALERTA = 'Um alerta da Webmania isolado não confirma indisponibilidade nem indica uso de contingência.';

function autorizadorDoIncidenteNfe(incidente) {
    return /^NF-e:\s*(?:SEFAZ\s+)?(SVRS|SVAN|[A-Z]{2})\b/i.exec(incidente.name || '')?.[1].toUpperCase();
}

function verificarNfe(dadosPortal, autorizador, statusWebmania) {
    const portalNfe = verificarAutorizadorNfe(dadosPortal, autorizador);
    const fontesDivergentes = portalNfe.status !== 'DESCONHECIDO'
        && ['OFFLINE', 'PARCIAL', 'DEGRADADO'].includes(statusWebmania)
        && portalNfe.status !== statusWebmania;
    return { portalNfe, fontesDivergentes };
}

function detalharAlertas(incidentes, dadosPortal) {
    return incidentes.map(({ lastUpdate, ...incidente }) => {
        const autorizador = autorizadorDoIncidenteNfe(incidente);
        return {
            ...incidente,
            fonte: 'Webmania',
            ultimaAtualizacaoEm: lastUpdate?.createdAt || incidente.updatedAt || null,
            ...(autorizador ? verificarNfe(dadosPortal, autorizador, formatarStatus(incidente.impact).codigo) : {})
        };
    });
}

function resumoPortal({ portalNfe, fontesDivergentes }) {
    if (!portalNfe) return '';
    if (portalNfe.status === 'DESCONHECIDO') return 'Painel público do Portal Nacional da NF-e: verificação recente indisponível.';
    const rotulo = {
        OPERACIONAL: 'Operacional',
        DEGRADADO: 'Indicador amarelo',
        PARCIAL: 'Indisponibilidade em parte dos serviços',
        OFFLINE: 'Fora do ar'
    }[portalNfe.status];
    return `Painel público do Portal Nacional da NF-e (${portalNfe.autorizador}): ${rotulo}, verificado em ${formatarDataHora(portalNfe.verificadoEm)}.${fontesDivergentes ? ' Fontes divergentes.' : ''}`;
}

function resumoAlerta(incidente) {
    const detalhes = resumoPortal(incidente);
    return `• Alerta da Webmania: ${incidente.name} (${incidente.status}; início em ${formatarDataHora(incidente.started)}; última atualização em ${formatarDataHora(incidente.ultimaAtualizacaoEm)}).\n${detalhes ? `  ${detalhes}\n` : ''}`;
}

async function detalharDocumentos(documentos, incidentes) {
    const alertasNfe = new Map(incidentes.filter(autorizadorDoIncidenteNfe)
        .map(incidente => [autorizadorDoIncidenteNfe(incidente), formatarStatus(incidente.impact).codigo]));
    const precisaVerificar = doc => doc.documento === 'NFE' && doc.componenteId
        && (['OFFLINE', 'PARCIAL', 'DEGRADADO'].includes(doc.status) || alertasNfe.has(doc.autorizador.replace(/^SEFAZ-/, '')));
    if (!documentos.some(precisaVerificar)) return documentos;
    const dadosPortal = await obterDisponibilidadeNfe();
    return documentos.map(doc => {
        if (!precisaVerificar(doc)) return doc;
        const autorizador = doc.autorizador.replace(/^SEFAZ-/, '');
        const impacto = doc.status === 'OPERACIONAL' ? alertasNfe.get(autorizador) : doc.status;
        return { ...doc, ...verificarNfe(dadosPortal, autorizador, impacto) };
    });
}

/**
 * Formata data ISO para horário e data no fuso de Brasília
 */
export function formatarDataHora(isoString) {
    if (!isoString) return 'Não informado';
    try {
        const data = new Date(isoString);
        return new Intl.DateTimeFormat('pt-BR', {
            timeZone: 'America/Sao_Paulo',
            dateStyle: 'short',
            timeStyle: 'medium'
        }).format(data);
    } catch {
        return isoString;
    }
}

/**
 * Aceita grupos com children e o formato plano com group.
 */
export function normalizarComponentes(dados) {
    const raiz = Array.isArray(dados) ? dados : dados?.components;
    if (!Array.isArray(raiz)) throw new Error('Formato de components.json inválido');
    const resultado = [];
    function visitar(itens, grupo) {
        for (const item of itens) {
            if (!item || typeof item !== 'object') continue;
            if (item.isParent || item.children?.length) {
                visitar(item.children || [], { id: item.id, name: item.name });
            } else {
                resultado.push({ ...item, group: item.group || grupo });
            }
        }
    }
    visitar(raiz);
    return resultado;
}

function metadadosConsulta(dados) {
    return {
        cached: dados.cached,
        atualizadoEm: dados.atualizadoEm,
        idadeCacheSegundos: dados.idadeCacheSegundos,
        dadosDesatualizados: dados.dadosDesatualizados || false,
        ...(dados.aviso ? { aviso: dados.aviso } : {})
    };
}

/** Busca dados da Webmania com cache de 60 segundos. */
export async function obterDadosWebmania(forceRefresh = false) {
    const agora = Date.now();
    if (!forceRefresh && cacheDados.summary && cacheDados.components && (agora - cacheDados.timestamp < CACHE_TTL_MS)) {
        return {
            summary: cacheDados.summary,
            components: cacheDados.components,
            cached: true,
            atualizadoEm: new Date(cacheDados.timestamp).toISOString(),
            idadeCacheSegundos: Math.round((agora - cacheDados.timestamp) / 1000)
        };
    }

    try {
        const headers = {
            'User-Agent': 'Sefaz-Monitor-MCP/1.0 (Open-Source MCP Server; +https://github.com/sefaz-monitor-mcp)',
            'Accept': 'application/json'
        };

        const [resSummary, resComponents] = await Promise.all([
            fetch(SUMMARY_URL, { headers, signal: AbortSignal.timeout(10000) }),
            fetch(COMPONENTS_URL, { headers, signal: AbortSignal.timeout(10000) })
        ]);

        if (!resSummary.ok) throw new Error(`Falha ao obter summary.json: HTTP ${resSummary.status}`);
        if (!resComponents.ok) throw new Error(`Falha ao obter components.json: HTTP ${resComponents.status}`);

        const summary = await resSummary.json();
        const componentsData = await resComponents.json();
        const components = normalizarComponentes(componentsData);

        cacheDados = {
            summary,
            components,
            timestamp: agora
        };

        return {
            summary,
            components,
            cached: false,
            atualizadoEm: new Date(agora).toISOString(),
            idadeCacheSegundos: 0
        };
    } catch (err) {
        // Se houver erro de rede mas tivermos cache antigo, utiliza como fallback
        if (cacheDados.summary && cacheDados.components) {
            console.warn('Aviso: Falha ao renovar dados do monitor Webmania, usando cache prévio:', err.message);
            return {
                summary: cacheDados.summary,
                components: cacheDados.components,
                cached: true,
                atualizadoEm: new Date(cacheDados.timestamp).toISOString(),
                idadeCacheSegundos: Math.round((agora - cacheDados.timestamp) / 1000),
                dadosDesatualizados: true,
                aviso: `Dados em cache prévio devido a falha de conexão: ${err.message}`
            };
        }
        throw new Error(`Não foi possível conectar ao Monitor SEFAZ Webmania: ${err.message}`);
    }
}

/**
 * Mapeia se a UF possui autorizador próprio ou virtual para o tipo de documento
 */
export function mapearUfDocumento(uf, docType, components) {
    const ufUpper = (uf || '').trim().toUpperCase();
    const docUpper = (docType || 'NFE').trim().toUpperCase();
    const configDoc = TIPOS_DOCUMENTO[docUpper] || TIPOS_DOCUMENTO['NFE'];
    const infoEstado = ESTADOS_BRASIL[ufUpper] || { nome: ufUpper, regiao: 'Brasil' };

    const itensDoGrupo = components.filter(c => c.group && c.group.name === configDoc.grupoWebmania);

    // 1. Autorizador Próprio (o nome do componente é a própria sigla da UF)
    const matchDireto = itensDoGrupo.find(c => c.name && c.name.toUpperCase() === ufUpper);
    if (matchDireto) {
        const status = formatarStatus(matchDireto.status);
        return {
            uf: ufUpper,
            estado: infoEstado.nome,
            regiao: infoEstado.regiao,
            documento: configDoc.codigo,
            documentoNome: configDoc.nome,
            tipoAutorizador: 'PROPRIO',
            autorizador: `SEFAZ-${ufUpper}`,
            autorizadorNome: `SEFAZ ${infoEstado.nome} (Autorizador Próprio)`,
            descricao: matchDireto.description || '',
            statusOriginal: matchDireto.status,
            status: status.codigo,
            statusRotulo: status.rotulo,
            emoji: status.emoji,
            componenteId: matchDireto.id
        };
    }

    // 2. Autorizador Virtual (a descrição do componente lista as UFs atendidas)
    const matchVirtual = itensDoGrupo.find(c => {
        if (UFS_VIRTUAIS[docUpper]?.[c.name]?.includes(ufUpper)) return true;
        if (!c.description) return false;
        const ufs = c.description.split(',').map(s => s.trim().toUpperCase());
        return ufs.includes(ufUpper);
    });

    if (matchVirtual) {
        const status = formatarStatus(matchVirtual.status);
        const virtualNome = matchVirtual.name === 'SVRS'
            ? 'SEFAZ Virtual do RS (SVRS)'
            : (matchVirtual.name === 'SVAN' ? 'SEFAZ Virtual Ambiente Nacional (SVAN)'
                : (matchVirtual.name === 'SVSP' ? 'SEFAZ Virtual de São Paulo (SVSP)' : `SEFAZ Virtual (${matchVirtual.name})`));
        const ufsAtendidas = [...new Set([
            ...(matchVirtual.description || '').split(',').map(s => s.trim()).filter(Boolean),
            ...(UFS_VIRTUAIS[docUpper]?.[matchVirtual.name] || [])
        ])];

        return {
            uf: ufUpper,
            estado: infoEstado.nome,
            regiao: infoEstado.regiao,
            documento: configDoc.codigo,
            documentoNome: configDoc.nome,
            tipoAutorizador: 'VIRTUAL',
            autorizador: matchVirtual.name,
            autorizadorNome: virtualNome,
            descricao: `Atende: ${ufsAtendidas.join(', ')}`,
            statusOriginal: matchVirtual.status,
            status: status.codigo,
            statusRotulo: status.rotulo,
            emoji: status.emoji,
            componenteId: matchVirtual.id
        };
    }

    // MDF-e possui ambiente nacional SVRS. Nos demais modelos, não adivinhar
    // o autorizador quando a fonte não informa a UF atendida.
    const fallback = docUpper === 'MDFE' && itensDoGrupo.find(c => c.name === 'SVRS');
    if (fallback) {
        const status = formatarStatus(fallback.status);
        return {
            uf: ufUpper,
            estado: infoEstado.nome,
            regiao: infoEstado.regiao,
            documento: configDoc.codigo,
            documentoNome: configDoc.nome,
            tipoAutorizador: 'VIRTUAL_PADRAO',
            autorizador: fallback.name || 'SVRS',
            autorizadorNome: `SEFAZ Virtual (${fallback.name || 'SVRS'})`,
            descricao: fallback.description || 'Ambiente autorizador integrado',
            statusOriginal: fallback.status,
            status: status.codigo,
            statusRotulo: status.rotulo,
            emoji: status.emoji,
            componenteId: fallback.id
        };
    }

    return {
        uf: ufUpper,
        estado: infoEstado.nome,
        regiao: infoEstado.regiao,
        documento: configDoc.codigo,
        documentoNome: configDoc.nome,
        tipoAutorizador: 'DESCONHECIDO',
        autorizador: 'N/A',
        autorizadorNome: 'Autorizador não localizado',
        descricao: '',
        statusOriginal: 'UNKNOWN',
        status: 'DESCONHECIDO',
        statusRotulo: 'Não identificado',
        emoji: '⚪',
        componenteId: null
    };
}

/**
 * Consulta a Situação Geral dos servidores da SEFAZ
 */
export async function consultarStatusGeral(forceRefresh = false) {
    const dados = await obterDadosWebmania(forceRefresh);
    const { summary, components } = dados;

    const statusFonteOriginal = summary.page?.status || null;
    const statusFonte = formatarStatus(STATUS_PAGINA_INSTATUS.get(statusFonteOriginal) || statusFonteOriginal);
    const alertas = summary.activeIncidents || [];
    const manutencoesAtivas = summary.activeMaintenances || [];
    const incidentesResolvidosRecentes = (summary.recentlyResolvedIncidents || []).slice(0, 5);

    // Contabiliza componentes com problema
    const componentesComProblema = components.filter(c => formatarStatus(c.status).codigo !== 'OPERACIONAL');
    const problemasNfe = componentesComProblema.filter(c => c.group?.name === TIPOS_DOCUMENTO.NFE.grupoWebmania
        && ['OFFLINE', 'PARCIAL', 'DEGRADADO'].includes(formatarStatus(c.status).codigo));
    const dadosPortal = problemasNfe.length || alertas.some(autorizadorDoIncidenteNfe)
        ? await obterDisponibilidadeNfe() : null;
    const incidentesAtivos = detalharAlertas(alertas, dadosPortal);
    const comparacoesNfe = new Map(problemasNfe.map(c => [c.id, verificarNfe(dadosPortal, c.name, formatarStatus(c.status).codigo)]));
    const fontesDivergentes = [...incidentesAtivos, ...comparacoesNfe.values()].some(item => item.fontesDivergentes);
    const coberturaAusente = Object.keys(TIPOS_DOCUMENTO).flatMap(doc =>
        Object.keys(ESTADOS_BRASIL).map(uf => mapearUfDocumento(uf, doc, components))
    ).filter(item => item.status === 'DESCONHECIDO').map(({ uf, documento }) => ({ uf, documento }));
    const dadosCompletos = components.length > 0 && coberturaAusente.length === 0 && !dados.dadosDesatualizados;
    let statusGlobal = statusFonte;
    if (statusFonte.codigo === 'OPERACIONAL') {
        if (componentesComProblema.some(c => formatarStatus(c.status).codigo !== 'DESCONHECIDO') || incidentesAtivos.length || manutencoesAtivas.length) {
            statusGlobal = formatarStatus('DEGRADED');
        } else if (!dadosCompletos) {
            statusGlobal = formatarStatus('UNKNOWN');
        }
    }

    let resumoTexto = `STATUS GERAL DA SEFAZ (TEMPO REAL):\n`;
    resumoTexto += `${statusGlobal.emoji} Status global segundo a Webmania: ${statusGlobal.rotulo}\n`;
    if (fontesDivergentes) resumoTexto += 'Há divergência na NF-e entre a Webmania e o painel público do Portal Nacional.\n';
    resumoTexto += `• Dados consultados em: ${formatarDataHora(dados.atualizadoEm)}\n\n`;
    if (!dadosCompletos) resumoTexto += `Cobertura incompleta ou dados desatualizados. Não é possível confirmar normalidade em todos os estados e documentos.\n\n`;
    if (dados.aviso) resumoTexto += `${dados.aviso}\n\n`;

    if (incidentesAtivos.length > 0) {
        resumoTexto += `Alertas ativos da Webmania: ${incidentesAtivos.length}\n`;
        resumoTexto += incidentesAtivos.map(resumoAlerta).join('');
        resumoTexto += `${ORIENTACAO_ALERTA}\n\n`;
    } else {
        resumoTexto += `Nenhum incidente ativo informado pela fonte.\n\n`;
    }

    if (componentesComProblema.length) {
        resumoTexto += `Autorizadores com alteração ou status indisponível na Webmania:\n`;
        componentesComProblema.forEach(c => {
            resumoTexto += `• ${c.group?.name || 'Geral'} / ${c.name}: ${formatarStatus(c.status).rotulo}\n`;
            const comparacao = comparacoesNfe.get(c.id);
            if (comparacao) resumoTexto += `  ${resumoPortal(comparacao)}\n`;
        });
        resumoTexto += '\n';
    }

    if (manutencoesAtivas.length > 0) {
        resumoTexto += `Manutenções Programadas Ativas:\n`;
        manutencoesAtivas.forEach(m => {
            resumoTexto += `  • ${m.name} (Início: ${formatarDataHora(m.start)}, Duração est.: ${m.duration} min)\n`;
        });
        resumoTexto += `\n`;
    }

    if (incidentesResolvidosRecentes.length > 0) {
        resumoTexto += `Últimas instabilidades resolvidas recentemente:\n`;
        incidentesResolvidosRecentes.slice(0, 3).forEach(inc => {
            resumoTexto += `  • ${inc.name} (Resolvido em: ${formatarDataHora(inc.resolved)})\n`;
        });
    }

    return {
        resumoTexto,
        statusGeral: statusGlobal.codigo,
        statusGeralRotulo: statusGlobal.rotulo,
        emojiGeral: statusGlobal.emoji,
        statusFonte: statusFonte.codigo,
        statusFonteOriginal,
        fontesDivergentes,
        dadosCompletos,
        coberturaAusente,
        totalIncidentesAtivos: incidentesAtivos.length,
        incidentesAtivos,
        totalManutencoesAtivas: manutencoesAtivas.length,
        manutencoesAtivas,
        incidentesResolvidosRecentes,
        totalComponentesComProblema: componentesComProblema.length,
        componentesComProblema: componentesComProblema.map(c => ({
            id: c.id,
            nome: c.name,
            grupo: c.group?.name || 'Geral',
            status: c.status,
            ...comparacoesNfe.get(c.id)
        })),
        fonte: summary.page?.url || 'https://monitorsefaz.webmaniabr.com',
        ...metadadosConsulta(dados)
    };
}

/**
 * Consulta o status da SEFAZ para uma UF específica e tipo de documento
 */
export async function consultarStatusUf(uf, tipoDocumento = 'TODOS', forceRefresh = false) {
    if (!uf) throw new Error('A sigla do estado (UF) é obrigatória (ex: BA, SP, MG, RJ).');
    const ufUpper = uf.trim().toUpperCase();

    if (!ESTADOS_BRASIL[ufUpper]) {
        throw new Error(`UF "${uf}" não é uma sigla válida de estado brasileiro. Exemplos válidos: BA, SP, RJ, MG, PR, RS, etc.`);
    }

    const dados = await obterDadosWebmania(forceRefresh);
    const { summary, components } = dados;
    const infoEstado = ESTADOS_BRASIL[ufUpper];

    const docsDesejados = (tipoDocumento && tipoDocumento !== 'TODOS')
        ? [tipoDocumento.toUpperCase()]
        : ['NFE', 'NFCE', 'CTE', 'MDFE'];

    const documentos = docsDesejados.map(doc => mapearUfDocumento(ufUpper, doc, components));

    // Verifica se algum incidente ativo menciona esta UF ou os autorizadores envolvidos
    const nomesAutorizadores = new Set(documentos.map(r => r.autorizador.toUpperCase()));
    const alertas = (summary.activeIncidents || []).filter(inc => {
        const autorizadorNfe = autorizadorDoIncidenteNfe(inc);
        if (autorizadorNfe) return documentos.some(doc =>
            doc.documento === 'NFE' && doc.autorizador.replace(/^SEFAZ-/, '') === autorizadorNfe);
        const nomeInc = (inc.name || '').toUpperCase();
        if (nomeInc.includes(ufUpper)) return true;
        for (const auth of nomesAutorizadores) {
            if (nomeInc.includes(auth)) return true;
        }
        return false;
    });
    const resultadosDocs = await detalharDocumentos(documentos, alertas);
    const dadosPortal = alertas.some(autorizadorDoIncidenteNfe) ? await obterDisponibilidadeNfe() : null;
    const incidentesRelacionados = detalharAlertas(alertas, dadosPortal);
    const fontesDivergentes = [...resultadosDocs, ...incidentesRelacionados].some(item => item.fontesDivergentes);

    // Monta resposta amigável para chat e agentes LLM
    const temProblema = resultadosDocs.some(r => !['OPERACIONAL', 'DESCONHECIDO'].includes(r.status));
    const dadosCompletos = resultadosDocs.every(r => r.status !== 'DESCONHECIDO') && !dados.dadosDesatualizados;

    let resumoTexto = `STATUS SEFAZ - ${infoEstado.nome.toUpperCase()} (${ufUpper})\n`;
    resumoTexto += `Região: ${infoEstado.regiao} | Consulta em tempo real\n\n`;

    resultadosDocs.forEach(r => {
        resumoTexto += `${r.emoji} ${r.documento} segundo a Webmania: ${r.statusRotulo}\n`;
        resumoTexto += `   Autorizador: ${r.autorizadorNome}\n`;
        if (r.portalNfe) resumoTexto += `   ${resumoPortal(r)}\n`;
    });

    if (incidentesRelacionados.length > 0) {
        resumoTexto += `\nAlertas ativos da Webmania para ${ufUpper}:\n`;
        resumoTexto += incidentesRelacionados.map(resumoAlerta).join('');
        resumoTexto += `${ORIENTACAO_ALERTA}\n`;
    } else {
        resumoTexto += `\nSem incidentes ativos informados pela fonte para ${ufUpper}.`;
    }
    if (!dadosCompletos) resumoTexto += '\nConsulta incompleta ou desatualizada; não é possível confirmar normalidade.';
    if (dados.aviso) resumoTexto += `\n${dados.aviso}`;

    return {
        resumoTexto,
        uf: ufUpper,
        estado: infoEstado.nome,
        regiao: infoEstado.regiao,
        operacional: fontesDivergentes ? null : (temProblema ? false : (dadosCompletos ? true : null)),
        fontesDivergentes,
        dadosCompletos,
        documentos: resultadosDocs,
        incidentesAtivosUf: incidentesRelacionados,
        totalIncidentesUf: incidentesRelacionados.length,
        ...metadadosConsulta(dados)
    };
}

/**
 * Consulta Incidentes e Manutenções
 */
export async function consultarIncidentes(apenasAtivos = true, forceRefresh = false) {
    const dados = await obterDadosWebmania(forceRefresh);
    const { summary } = dados;

    const alertas = summary.activeIncidents || [];
    const dadosPortal = alertas.some(autorizadorDoIncidenteNfe) ? await obterDisponibilidadeNfe() : null;
    const ativos = detalharAlertas(alertas, dadosPortal);
    const manutencoes = summary.activeMaintenances || [];
    const resolvidos = summary.recentlyResolvedIncidents || [];

    let resumoTexto = `MONITOR SEFAZ - INCIDENTES E MANUTENÇÕES:\n\n`;

    if (ativos.length === 0) {
        resumoTexto += `Não há incidente ativo informado pela fonte. Isso não confirma a disponibilidade de cada autorizador.\n\n`;
    } else {
        resumoTexto += `Alertas ativos da Webmania (${ativos.length}):\n`;
        resumoTexto += ativos.map(resumoAlerta).join('');
        resumoTexto += `${ORIENTACAO_ALERTA}\n\n`;
    }

    if (manutencoes.length > 0) {
        resumoTexto += `Manutenções programadas:\n`;
        manutencoes.forEach(m => {
            resumoTexto += `• ${m.name} (Início: ${formatarDataHora(m.start)}, Duração est.: ${m.duration} min)\n`;
        });
        resumoTexto += `\n`;
    }

    if (!apenasAtivos && resolvidos.length > 0) {
        resumoTexto += `Incidentes recentes já resolvidos:\n`;
        resolvidos.forEach(inc => {
            resumoTexto += `• ${inc.name} (Início: ${formatarDataHora(inc.started)} | Fim: ${formatarDataHora(inc.resolved)})\n`;
        });
    }

    if (dados.aviso) resumoTexto += `\n${dados.aviso}`;
    return {
        resumoTexto,
        ativos,
        manutencoes,
        resolvidosRecentes: resolvidos,
        totalAtivos: ativos.length,
        ...metadadosConsulta(dados)
    };
}

/**
 * Lista todos os estados para um determinado tipo de documento
 */
export async function listarTodosEstados(tipoDocumento = 'NFE', apenasComProblemas = false, forceRefresh = false) {
    const dados = await obterDadosWebmania(forceRefresh);
    const { summary, components } = dados;
    const ufs = Object.keys(ESTADOS_BRASIL);

    const documentos = ufs.map(uf => mapearUfDocumento(uf, tipoDocumento, components));
    let lista = await detalharDocumentos(documentos, summary.activeIncidents || []);

    if (apenasComProblemas) {
        lista = lista.filter(item => item.status !== 'OPERACIONAL' || item.portalNfe);
    }

    let resumoTexto = `STATUS SEFAZ - TODOS OS ESTADOS (${tipoDocumento.toUpperCase()}):\n\n`;
    if (lista.length === 0 && apenasComProblemas && !dados.dadosDesatualizados) {
        resumoTexto += `100% dos estados estão com status OPERACIONAL para ${tipoDocumento}.\n`;
    } else {
        lista.forEach(item => {
            resumoTexto += `${item.emoji} [${item.uf}] ${item.estado} segundo a Webmania: ${item.statusRotulo} (${item.autorizador})\n`;
            if (item.portalNfe) resumoTexto += `  ${resumoPortal(item)}\n`;
        });
    }

    if (dados.aviso) resumoTexto += `\n${dados.aviso}`;
    return {
        resumoTexto,
        tipoDocumento: tipoDocumento.toUpperCase(),
        totalEstados: lista.length,
        estados: lista,
        ...metadadosConsulta(dados)
    };
}
