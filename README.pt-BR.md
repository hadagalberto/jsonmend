# jsonmend

O jsonmend analisa JSON estrito de forma incremental a partir de texto ou bytes UTF-8. Ele pode emitir resultados parciais durante a leitura e preservar a representação original dos números.

Clone o repositório, execute `npm ci` e depois `npm run build` com uma versão atual do Node.js 22 ou 24. Para usar a biblioteca em outro projeto, instale-a a partir da cópia local depois de compilar.

```js
import assert from 'node:assert/strict';
import { createParser } from 'jsonmend';

const parser = createParser();
parser.write('["exemplo",');
parser.write('true]');

assert.deepEqual(parser.end(), ['exemplo', true]);
```

Ative o modo de reparo com createParser({ mode: 'repair' }) ou jsonmend --repair. Os diagnósticos indicam a posição de cada alteração no texto original. Consulte a [referência do modo de reparo](docs/repair.md) para conhecer as correções e políticas de literais.

O comando `jsonmend` lê um arquivo ou a entrada padrão. Use `--ndjson` para ler um valor por linha e `--partial` para emitir resultados parciais. A função `extractJson` extrai dados JSON de respostas com texto ou blocos Markdown. Consulte a [referência do parser estrito](docs/strict-json.md) para conhecer os limites, os eventos, os modos de leitura e os códigos de erro.

[Read in English](README.md)
