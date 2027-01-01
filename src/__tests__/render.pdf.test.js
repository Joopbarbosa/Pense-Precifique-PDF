// RENDER_TIMEOUT_SECONDS precisa estar setado antes do require de `../index` (routes/render.js
// lê o env var uma vez, no load do módulo) — por isso este teste de timeout vive num arquivo
// isolado, com um valor baixo, em vez de esperar os 30s reais do default.
process.env.RENDER_TIMEOUT_SECONDS = '1';

jest.mock('puppeteer-core', () => ({ launch: jest.fn() }));

const request = require('supertest');
const puppeteer = require('puppeteer-core');
const { PDFDocument } = require('pdf-lib');
const app = require('../index');

// supertest/superagent não tem parser registrado pra `application/pdf` — sem isso, `res.body`
// viria vazio em vez do binário retornado pela rota.
function binaryParser(res, callback) {
  res.setEncoding('binary');
  let data = '';
  res.on('data', (chunk) => {
    data += chunk;
  });
  res.on('end', () => {
    callback(null, Buffer.from(data, 'binary'));
  });
}

async function criarPdfValido(numeroPaginas = 1) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < numeroPaginas; i += 1) {
    doc.addPage([595.28, 841.89]); // A4 em pontos
  }
  return Buffer.from(await doc.save());
}

function mockBrowser(pageOverrides = {}) {
  const pageMock = {
    setContent: jest.fn().mockResolvedValue(undefined),
    pdf: jest.fn().mockResolvedValue(Buffer.from('')),
    close: jest.fn().mockResolvedValue(undefined),
    ...pageOverrides,
  };
  const browserMock = {
    newPage: jest.fn().mockResolvedValue(pageMock),
    close: jest.fn().mockResolvedValue(undefined),
  };
  puppeteer.launch.mockResolvedValue(browserMock);
  return { browserMock, pageMock };
}

const payloadValido = {
  empresa: { nome: 'Studio da Ana', email: 'ana@studio.com', whatsapp: '(11) 99999-1234', logoUrl: null },
  documento: {
    numeroFormatado: '47',
    status: 'Aguardando aprovação',
    nomeCliente: 'Mariana Costa',
    dataEmissao: '10/08/2026',
    dataValidade: '20/08/2026',
    prazoProducao: '15 dias úteis',
    inicioProducao: 'Assim que aprovado',
    metodoPagamento: 'PIX',
    sinalAtivo: true,
    valorSinal: 'R$ 150,00',
    restanteAposSinal: 'R$ 150,00',
    subtotal: 'R$ 320,00',
    desconto: 'R$ 20,00',
    total: 'R$ 300,00',
    observacoes: 'Embalagem para presente incluída.',
    itens: [
      {
        nomeProduto: 'Bolo Vulcão de Chocolate',
        customizacoes: 'Sem glúten, Cobertura extra',
        quantidade: '2',
        precoUnitario: 'R$ 150,00',
        subtotal: 'R$ 300,00',
      },
    ],
  },
};

describe('GET /render/orcamento/:id?format=pdf', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('payload de exemplo retorna 200, Content-Type application/pdf e buffer começa com %PDF-', async () => {
    const pdfBuffer = await criarPdfValido(1);
    const { browserMock } = mockBrowser({ pdf: jest.fn().mockResolvedValue(pdfBuffer) });

    const res = await request(app)
      .get('/render/orcamento/e5f5c3a0-0000-0000-0000-000000000010?format=pdf')
      .send(payloadValido)
      .buffer()
      .parse(binaryParser);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['content-disposition']).toContain('orcamento-47.pdf');
    expect(res.body.slice(0, 5).toString('utf-8')).toBe('%PDF-');
    expect(browserMock.close).toHaveBeenCalledTimes(1);
  });

  test('10 páginas são entregues sem aviso', async () => {
    const pdfBuffer = await criarPdfValido(10);
    const { pageMock } = mockBrowser({ pdf: jest.fn().mockResolvedValue(pdfBuffer) });
    const res = await request(app)
      .get('/render/orcamento/e5f5c3a0-0000-0000-0000-000000000014?format=pdf')
      .send(payloadValido).buffer().parse(binaryParser);
    expect(res.status).toBe(200);
    expect(res.headers['x-pdf-page-count']).toBe('10');
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(pageMock.setContent.mock.calls[0][0]).toContain('break-inside:avoid');
  });

  test('timeout na geração retorna 408 e garante que browser.close() foi chamado', async () => {
    // setContent nunca resolve — força a corrida contra o timeout de RENDER_TIMEOUT_SECONDS=1.
    const { browserMock } = mockBrowser({ setContent: jest.fn(() => new Promise(() => {})) });

    const res = await request(app)
      .get('/render/orcamento/e5f5c3a0-0000-0000-0000-000000000011?format=pdf')
      .send(payloadValido);

    expect(res.status).toBe(408);
    expect(browserMock.close).toHaveBeenCalledTimes(1);
  }, 10000);

  test('informa a contagem e divide 11 páginas sem exceder 10 em cada parte', async () => {
    const pdfBufferGrande = await criarPdfValido(11);
    mockBrowser({ pdf: jest.fn().mockResolvedValue(pdfBufferGrande) });

    const aviso = await request(app)
      .get('/render/orcamento/e5f5c3a0-0000-0000-0000-000000000012?format=pdf')
      .send(payloadValido);
    expect(aviso.status).toBe(409);
    expect(aviso.body.tipo).toBe('AVISO');
    expect(aviso.body.totalPaginas).toBe(11);
    expect(aviso.body.dividirDisponivel).toBe(true);

    const res = await request(app)
      .get('/render/orcamento/e5f5c3a0-0000-0000-0000-000000000012?format=pdf&dividir=true')
      .send(payloadValido);

    expect(res.status).toBe(200);
    expect(res.body.totalPaginas).toBe(11);
    expect(res.body.partes.map((p) => p.totalPaginas)).toEqual([6, 5]);
    expect(res.body.partes.map((p) => p.numeroParte)).toEqual([1, 2]);
    for (const p of res.body.partes) {
      const parte = await PDFDocument.load(Buffer.from(p.pdfBase64, 'base64'));
      expect(parte.getPageCount()).toBeLessThanOrEqual(10);
      expect(parte.getPageCount()).toBe(p.totalPaginas);
    }
  });

  test('documento com 21 páginas é bloqueado com mensagem clara', async () => {
    mockBrowser({ pdf: jest.fn().mockResolvedValue(await criarPdfValido(21)) });
    const res = await request(app)
      .get('/render/orcamento/e5f5c3a0-0000-0000-0000-000000000013?format=pdf')
      .send(payloadValido);
    expect(res.status).toBe(413);
    expect(res.body.tipo).toBe('BLOQUEIO');
    expect(res.body.totalPaginas).toBe(21);
    expect(res.body.message).toContain('mais de 20 páginas');
  });

  test('20 páginas podem ser divididas em 10 e 10', async () => {
    mockBrowser({ pdf: jest.fn().mockResolvedValue(await criarPdfValido(20)) });
    const res = await request(app)
      .get('/render/orcamento/e5f5c3a0-0000-0000-0000-000000000015?format=pdf&dividir=true')
      .send(payloadValido);
    expect(res.status).toBe(200);
    expect(res.body.partes.map((parte) => parte.totalPaginas)).toEqual([10, 10]);
  });
  // PP-693 (RN-NOVA-53, CEN-NOVO-82) — ressalva da QA: complementa os CT 02 e 07 no que o PDF controla.
  test('20 páginas sem pedir a divisão devolvem o aviso e nenhuma parte', async () => {
    mockBrowser({ pdf: jest.fn().mockResolvedValue(await criarPdfValido(20)) });
    const res = await request(app)
      .get('/render/orcamento/e5f5c3a0-0000-0000-0000-000000000016?format=pdf')
      .send(payloadValido);
    expect(res.status).toBe(409);
    expect(res.body.tipo).toBe('AVISO');
    expect(res.body.totalPaginas).toBe(20);
    expect(res.body.dividirDisponivel).toBe(true);
    expect(res.body.partes).toBeUndefined();
  });

  test('21 páginas continuam bloqueadas mesmo com dividir=true (nenhuma parte é gerada)', async () => {
    mockBrowser({ pdf: jest.fn().mockResolvedValue(await criarPdfValido(21)) });
    const res = await request(app)
      .post('/render/orcamento/e5f5c3a0-0000-0000-0000-000000000017?format=pdf&dividir=true')
      .send(payloadValido);
    expect(res.status).toBe(413);
    expect(res.body.tipo).toBe('BLOQUEIO');
    expect(res.body.message).toBe('Este documento tem mais de 20 páginas e não pode ser gerado em até 2 partes.');
    expect(res.body.partes).toBeUndefined();
  });

  test('dividir=true em documento de 10 páginas não divide: devolve o PDF único, sem rodapé de parte', async () => {
    mockBrowser({ pdf: jest.fn().mockResolvedValue(await criarPdfValido(10)) });
    const res = await request(app)
      .get('/render/orcamento/e5f5c3a0-0000-0000-0000-000000000018?format=pdf&dividir=true')
      .send(payloadValido).buffer().parse(binaryParser);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['x-pdf-page-count']).toBe('10');
    expect((await PDFDocument.load(res.body)).getPageCount()).toBe(10);
  });

  test('cada parte leva o rodapé "parte N de 2" em todas as páginas e as partes somam o total, na ordem', async () => {
    const zlib = require('zlib');
    mockBrowser({ pdf: jest.fn().mockResolvedValue(await criarPdfValido(11)) });
    const res = await request(app)
      .get('/render/orcamento/e5f5c3a0-0000-0000-0000-000000000019?format=pdf&dividir=true')
      .send(payloadValido);
    expect(res.status).toBe(200);
    expect(res.body.partes).toHaveLength(2);
    expect(res.body.partes.reduce((soma, p) => soma + p.totalPaginas, 0)).toBe(11);
    for (const p of res.body.partes) {
      const parte = await PDFDocument.load(Buffer.from(p.pdfBase64, 'base64'));
      // pdf-lib grava o texto em hexadecimal no fluxo de conteúdo
      const rodape = Buffer.from(`parte ${p.numeroParte} de 2`, 'latin1').toString('hex');
      const conteudos = parte.getPages().map((pagina) => {
        const fluxos = pagina.node.normalizedEntries().Contents;
        const ref = fluxos.asArray ? fluxos.asArray() : [fluxos];
        return ref.map((r) => {
          const fluxo = parte.context.lookup(r);
          const bruto = Buffer.from(fluxo.getContents());
          try { return zlib.inflateSync(bruto).toString('latin1'); } catch { return bruto.toString('latin1'); }
        }).join('\n');
      });
      expect(conteudos).toHaveLength(p.totalPaginas);
      conteudos.forEach((texto) => expect(texto).toContain(rodape));
    }
  });
});
