# Corretor ortográfico PT-BR no modo de edição

## Objetivo

Oferecer correção ortográfica em português do Brasil no editor (modos **Edição** e **Dividido**). Palavras erradas ganham um sublinhado ondulado enquanto o usuário digita. O usuário pode ver sugestões, trocar a palavra com um clique ou atalho e ensinar palavras novas ao dicionário. Tudo funciona 100% offline.

## Contexto

- O editor é CodeMirror 6 ([src/components/MarkdownEditor.tsx](../../../src/components/MarkdownEditor.tsx)). Hoje não tem `spellcheck` ligado nem menu de contexto próprio. O clique direito mostra o menu padrão do Chromium, que no Electron vem vazio.
- O Folix é offline por regra do projeto. Nada pode depender de CDN. Isso vale também para os dicionários do Chromium, que por padrão são baixados de um CDN do Google.
- O Electron 33 já traz um corretor ortográfico (Hunspell/Chromium e, no Windows, a API nativa de ortografia do sistema). Ele expõe:
  - no processo principal: `session.setSpellCheckerLanguages`, `addWordToSpellCheckerDictionary`, `removeWordFromSpellCheckerDictionary`, `listWordsInSpellCheckerDictionary` e o evento `webContents 'context-menu'` com `misspelledWord` e `dictionarySuggestions`;
  - no preload (permitido com `sandbox: true`): `webFrame.isWordMisspelled(word)` e `webFrame.getWordSuggestions(word)`.

### Decisão de arquitetura (recomendada)

| Opção | Prós | Contras |
| --- | --- | --- |
| **A. Corretor nativo do Electron + dicionário `pt-BR` embarcado (recomendada)** | Sem dependência nova no bundle. Roda em C++ e não pesa na thread de UI. O sublinhado e o dicionário pessoal persistente já vêm prontos. | Não dá para ler diretamente as posições dos erros no texto; é preciso consultar palavra por palavra via `webFrame`. |
| B. `nspell` + `dictionary-pt` no renderer | Controle total das marcações | O afixo pt_BR no `nspell` leva vários segundos para carregar e ocupa centenas de MB de memória. Acrescenta cerca de 4 MB ao bundle e trava a UI sem um Worker. |
| C. Hunspell em WASM num Web Worker | Bom desempenho e controle total | Muita infraestrutura (worker, WASM, protocolo de mensagens) para pouco ganho sobre a opção A. |

**Adotar a opção A.** A ortografia vem do Chromium. A UI (menu de sugestões e configurações) é do Folix.

## Regras de Negócio

1. **RN01 – Idioma:** o idioma do corretor é sempre `pt-BR`. Não há seleção de idioma nesta entrega.
2. **RN02 – Offline obrigatório:** o dicionário `pt-BR` vai embarcado no app. O app não pode fazer requisição de rede para baixar dicionário, nem na primeira execução.
3. **RN03 – Escopo:** o corretor só fica ativo no editor (modos Edição e Dividido). O modo Leitura, a barra de busca (`SearchBar`), o filtro do sumário e os modais **não** recebem sublinhado.
4. **RN04 – Liga/desliga:** a nova configuração `spellcheck: boolean` (padrão `true`) fica nas Configurações, seção "Edição", com o rótulo "Verificar ortografia (português do Brasil)". Ao desligar, os sublinhados somem na hora, sem recriar o `EditorState`. O histórico de desfazer, o cursor e a rolagem ficam como estão.
5. **RN05 – Trechos ignorados** (não podem ser marcados como erro):
   - código inline (`` `x` ``) e blocos de código cercados ou indentados;
   - URLs, autolinks, destino de links e imagens (`[texto](destino)`: só `texto` é verificado), referências de link;
   - HTML bruto (tags e atributos);
   - fórmulas LaTeX (`$...$`, `$$...$$`);
   - front matter YAML, se houver;
   - marcações Markdown (`#`, `*`, `_`, `>`, `-`, `|`, `[ ]`).
6. **RN06 – Correção não destrutiva:** trocar uma palavra é **uma única transação** do CodeMirror. Entra no histórico (`Ctrl+Z` volta à palavra original), marca a aba como modificada e respeita o fluxo de salvamento atômico, a codificação e as quebras de linha já existentes.
7. **RN07 – Dicionário pessoal:** "Adicionar ao dicionário" grava a palavra no dicionário pessoal do Chromium, que fica persistido em `userData`. A palavra deixa de ser marcada em todas as abas e nas próximas sessões. Nas Configurações, o usuário vê a lista e pode remover palavras.
8. **RN08 – Ignorar nesta sessão:** "Ignorar" guarda a palavra numa lista em memória do renderer. Ela deixa de ser marcada até o app fechar e não vai para o dicionário persistente.
9. **RN09 – Sugestões:** são mostradas no máximo 5 sugestões, na ordem que o motor devolver. Se não houver nenhuma, aparece o texto "Nenhuma sugestão".
10. **RN10 – Capitalização:** ao trocar a palavra, a capitalização original é mantida (`Excessão` → `Exceção`; `EXCESSÃO` → `EXCEÇÃO`).
11. **RN11 – Segurança:** nenhuma configuração de segurança muda (`contextIsolation`, `sandbox` e `nodeIntegration` ficam como estão). O main valida todo dado recebido via IPC: a palavra precisa ser string, ter de 1 a 64 caracteres, sem espaços nem caracteres de controle.

## Descrição Detalhada da Implementação

### 1. Dicionário embarcado (processo principal)

- Adicionar `resources/dictionaries/pt-BR-3-0.bdic` ao repositório. É o formato binário do Chromium e vem de `chromium/deps/hunspell_dictionaries`, base VERO/LibreOffice (licença LGPLv3/MPL). Adicionar também `resources/dictionaries/LICENSE-pt-BR.txt`.
- `electron-builder.yml`: incluir
  ```yaml
  extraResources:
    - from: resources/dictionaries
      to: dictionaries
  ```
- Em [electron/main.ts](../../../electron/main.ts), **antes** de criar a janela (dentro de `app.whenReady`):
  1. Copiar `pt-BR-3-0.bdic` de `process.resourcesPath/dictionaries` (ou de `resources/dictionaries` em dev) para `path.join(app.getPath('userData'), 'Dictionaries')`. Só copiar se o arquivo não existir ou se o tamanho for diferente. Com o arquivo já nesse lugar, o Chromium o usa e não tenta baixar.
  2. `session.defaultSession.setSpellCheckerLanguages(['pt-BR'])`.
  3. `session.defaultSession.setSpellCheckerEnabled(true)`.
  4. Registrar `spellcheck-dictionary-download-begin` e `spellcheck-dictionary-download-failure` só para `console.warn`. Se aparecer em produção, o embarque falhou.
- `webPreferences`: adicionar `spellcheck: true`. Nenhuma outra flag muda.
- **Nunca** chamar `setSpellCheckerDictionaryDownloadURL` com uma URL remota.

### 2. Novos canais IPC (`main.ts` → `preload.ts` → `src/types/folix.ts`)

| Canal | Entrada | Saída | Observação |
| --- | --- | --- | --- |
| `spellcheck:add-word` | `word: string` | `boolean` | `addWordToSpellCheckerDictionary`; valida conforme RN11 |
| `spellcheck:remove-word` | `word: string` | `boolean` | `removeWordFromSpellCheckerDictionary` |
| `spellcheck:list-words` | — | `string[]` | `listWordsInSpellCheckerDictionary`, em ordem alfabética `pt-BR` |
| `spellcheck:set-enabled` | `enabled: boolean` | `void` | `setSpellCheckerEnabled` |

Métodos síncronos no preload, sem IPC:

```ts
spellcheck: {
  isMisspelled: (word: string) => webFrame.isWordMisspelled(word),
  getSuggestions: (word: string) => webFrame.getWordSuggestions(word).slice(0, 5),
  addWord, removeWord, listWords, setEnabled, // via ipcRenderer.invoke
}
```

- O menu de contexto **não** usa o evento `context-menu` do main nem `Menu` nativo, para manter o visual Folix e funcionar com o teclado. O main não precisa tratar esse evento. O renderer chama `preventDefault()` no `contextmenu` só dentro do editor.

### 3. Editor (CodeMirror) – nova extensão `src/utils/spellcheck.ts`

- **Compartment** `spellcheckCompartment` dentro de `buildExtensions()`. Para ligar ou desligar, usar `view.dispatch({ effects: spellcheckCompartment.reconfigure(...) })` em todos os estados guardados em `editorStatesMap`. Assim as abas inativas já ficam certas quando forem abertas.
- Extensão ligada:
  - `EditorView.contentAttributes.of({ spellcheck: 'true', lang: 'pt-BR', autocorrect: 'off', autocapitalize: 'off' })`.
  - `ViewPlugin` que percorre `syntaxTree` **somente no `view.visibleRanges`** e aplica `Decoration.mark({ attributes: { spellcheck: 'false' } })` nos nós da RN05 (`InlineCode`, `FencedCode`, `CodeBlock`, `URL`, `Autolink`, `LinkMark`, `HTMLTag`, `HTMLBlock`, `CommentBlock`, `LinkReference` e os nós de destino de `Link`/`Image`, mais os intervalos de fórmula detectados com a mesma regra de [src/utils/markdownMath.ts](../../../src/utils/markdownMath.ts)). Recalcular em `docChanged`, `viewportChanged` e quando a árvore sintática mudar.
  - Extensão desligada: `contentAttributes.of({ spellcheck: 'false' })`.
- **Validar no build real** que o Chromium respeita `spellcheck="false"` em `<span>` filho de um `contenteditable` com `spellcheck="true"` (comportamento esperado). Se não respeitar, usar o plano B: desligar o atributo no `contentDOM` e aplicar `Decoration.mark({ class: 'cm-misspelled' })` calculado via `isMisspelled` palavra a palavra, só nas faixas visíveis e com debounce de 250 ms.

### 4. Menu de sugestões – novo componente `src/components/SpellSuggestionMenu.tsx`

- **Abertura:**
  - clique direito sobre uma palavra no editor: `view.posAtCoords` → `state.wordAt(pos)`, com regex de palavra que aceita acentos e hífen interno (`/[\p{L}\p{M}]+(?:-[\p{L}\p{M}]+)*/u`);
  - atalho **`Ctrl+.`** no editor: abre o menu para a palavra sob o cursor, ancorado em `view.coordsAtPos`.
- **Conteúdo, quando a palavra está errada** (`isMisspelled` e fora de trecho ignorado):
  1. até 5 sugestões, cada uma como item clicável (fonte da UI, peso 600 na primeira);
  2. separador;
  3. "Ignorar" (RN08);
  4. "Adicionar ao dicionário" (RN07).
- **Quando a palavra está correta ou não há palavra:** mostrar as ações de edição (Recortar `Ctrl+X`, Copiar `Ctrl+C`, Colar `Ctrl+V`, Selecionar tudo `Ctrl+A`), já que hoje o clique direito do editor não mostra nada. Recortar e Copiar ficam desabilitados sem seleção.
- **Aplicar sugestão:** `view.dispatch({ changes: { from, to, insert: comCapitalizacao(sugestao) }, selection: { anchor: from + insert.length }, userEvent: 'input.spellcheck' })` e devolver o foco ao editor.
- **Acessibilidade:** `role="menu"`, itens com `role="menuitem"`; `↑`/`↓` navegam, `Enter` aplica, `Esc` fecha e devolve o foco ao editor; foco inicial na primeira sugestão. Fecha ao clicar fora, rolar o editor, trocar de aba ou trocar de modo.
- **Visual:** tokens `folix-*` (`bg-folix-surface`, `shadow-folix-md`, borda `folix-border`) e raio igual ao `AppearancePopover`. Entrada com fade + escala de 0,98 em 120 ms, sem animação com `prefers-reduced-motion`. O menu é reposicionado para não sair da janela. Ícones `lucide-react` (`SpellCheck`, `BookPlus`, `EyeOff`).
- **Sublinhado:** usa o estilo nativo do Chromium (ondulado vermelho). Conferir o contraste nos temas *Alabaster Editorial* e *Obsidian Carbon*.

### 5. Configurações e persistência

- `ReaderSettings` ([src/types/folix.ts](../../../src/types/folix.ts)): novo campo `spellcheck: boolean`.
- [src/utils/storage.ts](../../../src/utils/storage.ts): `DEFAULT_SETTINGS.spellcheck = true`, com validação `typeof === 'boolean'` como em `checkUpdates`. Configurações antigas sem o campo assumem `true`.
- [src/components/SettingsModal.tsx](../../../src/components/SettingsModal.tsx): nova seção "Edição" com:
  - interruptor "Verificar ortografia (português do Brasil)", mesmo componente visual do `checkUpdates`;
  - "Dicionário pessoal (N palavras)" com um botão que expande uma lista (`listWords`). Cada linha tem um botão de remover (`aria-label="Remover <palavra> do dicionário"`). Lista vazia mostra "Nenhuma palavra adicionada.". A lista tem rolagem própria a partir de 8 itens.
  - "Restaurar padrões" volta `spellcheck` para `true`, mas **não** apaga o dicionário pessoal.
- `App.tsx`: ao mudar `settings.spellcheck`, chamar `folixAPI.spellcheck.setEnabled` e repassar a prop `spellcheck` ao `MarkdownEditor`, que reconfigura o compartment.

### 6. Barra de status do editor

- Indicador discreto na barra de status, onde hoje ficam as estatísticas: ícone `SpellCheck` mais "PT-BR", com opacidade reduzida quando desligado. Clicar alterna a configuração. `title`: "Corretor ortográfico: ligado/desligado".

## Critérios de Aceitação

1. Com o app **sem internet** e o `userData` limpo (primeira execução), digitar "excessão" no editor sublinha a palavra em até 1 segundo depois que a digitação para.
2. O clique direito em "excessão" mostra "exceção" entre as sugestões. Clicar na sugestão troca a palavra, e `Ctrl+Z` volta para "excessão" num único passo.
3. `Ctrl+.` com o cursor numa palavra errada abre o mesmo menu, e ele pode ser usado só com o teclado.
4. Palavras dentro de código inline, blocos de código, URLs, destinos de link, HTML e fórmulas `$...$` **não** são sublinhadas.
5. "Adicionar ao dicionário" remove o sublinhado em todas as abas abertas e o mantém removido depois de reiniciar o app. A palavra aparece nas Configurações e pode ser removida de lá.
6. "Ignorar" remove o sublinhado até o app fechar e não aparece na lista do dicionário pessoal.
7. Desligar o corretor nas Configurações ou na barra de status remove todos os sublinhados na hora, sem perder o histórico de desfazer, o cursor ou a rolagem de nenhuma aba. A preferência persiste entre sessões.
8. O modo Leitura, a busca `Ctrl+F` e os campos dos modais não mostram sublinhado ortográfico.
9. Abrir um documento de 10.000 linhas no modo Edição não cria atraso perceptível ao digitar (sem frame acima de 50 ms causado pela extensão no DevTools Performance).
10. Nenhuma requisição de rede é feita para dicionários (conferir no DevTools Network e pela ausência de `spellcheck-dictionary-download-begin` no log).
11. `npm.cmd run build` e `npm.cmd run dist` passam. O instalador e o portátil incluem `resources/dictionaries/pt-BR-3-0.bdic`, e o corretor funciona nos dois.
12. Toda a interface nova está em português brasileiro.

## Casos de Teste Sugeridos

| # | Cenário | Resultado esperado |
| --- | --- | --- |
| 1 | Digitar "Eu vou na escola amanhan" | "amanhan" sublinhada. Sugestão "amanhã" |
| 2 | Palavras acentuadas corretas: "ação, pôr, órgão, pública" | Nenhuma marcação |
| 3 | Palavra com hífen: "guarda-chuva", "bem-vindo" | Não marcadas |
| 4 | `` `consoleLog` `` e um bloco ```` ```ts ```` com identificadores | Não marcados |
| 5 | `[documentaçao](./docs/arquivo-tecnico.md)` | Só "documentaçao" é marcada. O caminho não |
| 6 | `https://exemplo.com/caminhu` solto no texto | Não marcado |
| 7 | `$\frac{a}{b}$` e `<span class="destaq">` | Não marcados |
| 8 | Trocar "EXCESSÃO" pela sugestão | Vira "EXCEÇÃO" |
| 9 | Adicionar "Folix" ao dicionário, reiniciar o app | "Folix" sem sublinhado. Aparece na lista |
| 10 | Remover "Folix" do dicionário nas Configurações | Volta a ser sublinhado |
| 11 | Desligar o corretor no modo Dividido com uma aba longa rolada no meio | Sublinhados somem. Rolagem e cursor iguais |
| 12 | Clique direito numa palavra correta com texto selecionado | Menu de edição (Recortar/Copiar/Colar/Selecionar tudo) |
| 13 | Menu aberto perto da borda inferior/direita da janela | Menu reposicionado e totalmente visível |
| 14 | Placa de rede desabilitada, `userData\Dictionaries` apagado, abrir o app | Corretor funciona. Sem download |
| 15 | Versão portátil (`Folix-X.Y.Z.exe`) | Mesmo comportamento do instalado |
| 16 | `prefers-reduced-motion` ativo | Menu aparece sem animação |
| 17 | Salvar documento UTF-16LE com CRLF depois de corrigir uma palavra | Codificação e quebras de linha mantidas |

## Observações Importantes

- **Fora do escopo:** correção **gramatical** ou de concordância (ex.: "nós vai"). Ela exige motores como LanguageTool, que precisam de Java ou de um servidor. Fica como evolução futura e deve ser avaliada à parte por peso e funcionamento offline.
- **Fora do escopo:** autocorreção automática enquanto se digita (troca sem confirmação). A troca sempre exige uma ação do usuário, para não mexer em termos técnicos sem querer.
- **Fora do escopo:** um segundo idioma (ex.: inglês técnico). Pode virar uma seleção de idiomas no futuro (`setSpellCheckerLanguages(['pt-BR','en-US'])`), embarcando o `en-US-10-1.bdic`.
- No Windows 10/11 o Chromium pode usar a API nativa de ortografia do sistema quando o pacote de idioma pt-BR está instalado. O dicionário embarcado garante o funcionamento quando ele não está. Os dois caminhos são offline.
- Como a marcação é nativa, não existe "ir para o próximo erro" (`F7`) nesta entrega. Para isso seria preciso varrer o documento com `isMisspelled`. Isso fica para uma próxima versão.
- Registrar a licença do dicionário (VERO/LibreOffice) no `README.md`, na seção de créditos ou licenças.
- A extensão de decoração só pode trabalhar sobre `visibleRanges`. Nunca percorrer o documento inteiro a cada tecla.

## Impactos e Dependências

| Área | Arquivo | Impacto |
| --- | --- | --- |
| Processo principal | `electron/main.ts` | Cópia do `.bdic`, configuração da `session`, `spellcheck: true` no `webPreferences`, 4 handlers IPC com validação |
| Preload | `electron/preload.ts` | Namespace `spellcheck` (com `webFrame`) |
| Tipos | `src/types/folix.ts` | `ReaderSettings.spellcheck` e a interface `FolixAPI['spellcheck']` |
| Editor | `src/components/MarkdownEditor.tsx` | Compartment, `contextmenu`, atalho `Ctrl+.`, nova prop `spellcheck` |
| Novo utilitário | `src/utils/spellcheck.ts` | Extensão CodeMirror (atributos, decorações de exclusão, captura de palavra, capitalização) |
| Novo componente | `src/components/SpellSuggestionMenu.tsx` | Menu de sugestões e edição |
| Configurações | `SettingsModal.tsx`, `storage.ts`, `App.tsx` | Seção "Edição", persistência, propagação |
| Empacotamento | `electron-builder.yml`, `resources/dictionaries/` | `extraResources`, cerca de 1 a 2 MB a mais no instalador |
| Documentação | `README.md` | Funcionalidade nas notas da versão e crédito da licença do dicionário |

Sem novas dependências npm.

## Ajustes feitos na implementação

- **Menu de sugestões via evento `context-menu` do processo principal** (e não via `webFrame`). No Electron 33, `webFrame.isWordMisspelled`/`getWordSuggestions` devolveram sempre `false`/vazio, mesmo com o sublinhado nativo funcionando. Fluxo atual: o Chromium identifica a palavra errada no clique direito → `main.ts` repassa `misspelledWord` e `dictionarySuggestions` por `spellcheck:context-menu` → o renderer desenha o `SpellSuggestionMenu`. O `Ctrl+.` chama `spellcheck:open-at`, que simula um clique direito no ponto do cursor com `sendInputEvent` (coordenadas validadas no main).
- **Corretor nativo do Windows desligado** (`disable-features=WinUseBrowserSpellChecker`): o Chromium usa sempre o Hunspell com o dicionário embarcado. O resultado é o mesmo em qualquer máquina.
- **Dicionário:** `resources/dictionaries/pt-BR.bdic` (VERO, LGPL 2.1; ver `LICENSE-pt-BR.txt`). Na inicialização ele é copiado como `pt-BR-3-0.bdic` e `pt-BR-3-1.bdic` para `<userData>/Dictionaries`.
- **Palavras toda em maiúsculas** ("EXCESSÃO") não são sublinhadas pelo Chromium, assim como no padrão do Word. O caso de teste 8 vale para "Excessão" → "Exceção".
