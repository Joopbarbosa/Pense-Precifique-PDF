# Pense & Precifique: PDF

Microsserviço que gera os PDFs do Pense & Precifique (orçamentos, compras e outros documentos). Não tem banco nem tela: o [backend](https://github.com/Joopbarbosa/Pense-Precifique-BackEnd) envia os dados prontos no pedido e ele devolve o arquivo.

README do projeto: `../README.md`, na pasta local do Pense & Precifique. Documentação: [Docs-PensePrecifique](https://github.com/Joopbarbosa/Docs-PensePrecifique).

## Tecnologia e rota

Node, Express, React (montado no servidor) e Puppeteer. Porta 3001, aberta só dentro da rede do Docker.

- `POST /render/:tipo/:id?format=` gera o documento, com os dados no corpo do pedido
- `GET /health` diz se o serviço está no ar

## Como rodar

Com o sistema inteiro, pelo `docker-compose.yml` da pasta do projeto. Sozinho, em desenvolvimento:

```
npm ci
npm run dev
```

## Como testar

```
npm test
```
