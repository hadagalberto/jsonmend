# jsonmend

O jsonmend analisa JSON incrementalmente a partir de texto ou de blocos de bytes UTF-8. A biblioteca permite acompanhar resultados parciais, corrigir erros de sintaxe comuns em respostas de LLMs e detectar quando um fluxo já não pode satisfazer um esquema. A biblioteca e a CLI não têm dependências de execução.

[Read in English](README.md)

## Instalação a partir do Git

Use uma versão atualizada do Node.js 22 ou 24 para compilar a partir do código-fonte. No seu projeto, execute `npm install git+https://github.com/hadagalberto/jsonmend.git`. Para fixar uma revisão, adicione `#` e o SHA do commit à URL. O npm compila o pacote durante a instalação.

Para compilar a partir de uma cópia local, execute `git clone https://github.com/hadagalberto/jsonmend.git`, entre no diretório e execute `npm ci` para instalar as dependências de desenvolvimento e compilar. Execute `npm pack` para criar um arquivo do pacote. No seu projeto, execute `npm install` seguido do caminho desse arquivo. Esse método também funciona quando o projeto desativa os scripts de instalação das dependências. O pacote inclui módulos ESM e CommonJS, declarações TypeScript e a CLI para Node.js.

## Leitura incremental

```js
import assert from 'node:assert/strict';
import { createParser } from 'jsonmend';

// A ordem dos elementos segue a ordem do texto JSON, conforme a RFC 8259, seção 5.
// https://www.rfc-editor.org/rfc/rfc8259.html#section-5
const parser = createParser();
parser.write('["exemplo",');
parser.write('true]');
assert.deepEqual(parser.end(), ['exemplo', true]);
```

Use `partial: 'snapshot'` ou `partial: 'patch'` com um callback `onEvent` para acompanhar resultados parciais. Use `framing: 'ndjson'` ou `framing: 'concatenated'` para ler vários registros.

## Extração e reparo

```js
import assert from 'node:assert/strict';
import { extractJson, JsonParseError } from 'jsonmend';

const entrada = 'Resultado: {pronto: True}';
// A RFC 8259 exige aspas nas chaves e define o literal true em minúsculas.
// https://www.rfc-editor.org/rfc/rfc8259.html#section-3
assert.throws(() => extractJson(entrada), JsonParseError);

// O reparo seleciona o objeto, coloca aspas na chave e converte True em true.
const resultado = extractJson(entrada, { mode: 'repair' });
assert.deepEqual(resultado.value, { pronto: true });
assert.deepEqual(
  resultado.diagnostics.map(({ kind }) => kind),
  ['prose', 'unquoted-key', 'literal'],
);
```

## CLI

Após a instalação, execute `npm exec -- jsonmend --help` para consultar as opções. A CLI lê um arquivo ou a entrada padrão. Use `--repair` para aplicar reparos, `--schema` com um arquivo de esquema para validar os registros, `--ndjson` para ler um registro por linha e `--partial` para emitir resultados parciais em linhas JSON. Consulte os [códigos de saída e formatos da CLI](docs/strict-json.md#cli).

## Referências em inglês

- [Referência da API](docs/api.md) para `jsonmend`, `jsonmend/schema` e `jsonmend/llm`.
- [Análise estrita e extração](docs/strict-json.md) descreve limites, eventos e modos de leitura.
- [Regras de reparo](docs/repair.md) e [diferenças em relação ao jsonrepair](docs/divergences.md).
- [Esquemas e validade de prefixos](docs/schemas.md) descreve o subconjunto 2020-12, a rejeição antecipada, a conversão numérica e o Standard Schema.
- [Chamadas de ferramentas em LLMs](docs/llm.md) descreve o OpenAI Chat Completions, o OpenAI Responses e o Anthropic Messages.

A versão ESM funciona em navegadores modernos, Deno e Bun. Consulte os [testes de compatibilidade](docs/api.md#runtime-support), o [limite de 8 KiB em gzip para o módulo principal](docs/benchmarks.md) e o [histórico de alterações](CHANGELOG.md).
