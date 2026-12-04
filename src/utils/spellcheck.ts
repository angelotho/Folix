import { syntaxTree } from '@codemirror/language';
import {
  Compartment,
  StateEffect,
  type EditorState,
  type Extension,
  type Range,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';

/*
 * Corretor ortográfico pt-BR do editor.
 *
 * Quem sublinha e sugere é o corretor nativo do Chromium/Electron (dicionário
 * pt-BR embarcado, ver electron/main.ts). Esta extensão:
 *   - liga o atributo `spellcheck` no contentDOM do CodeMirror;
 *   - marca com `spellcheck="false"` os trechos que não são texto (código,
 *     URLs, HTML, fórmulas) e as palavras ignoradas nesta sessão;
 *   - oferece utilitários para o menu de sugestões (localizar a palavra que
 *     o Chromium apontou, ponto de clique do Ctrl+. e capitalização).
 * Só as faixas visíveis são processadas, nunca o documento inteiro.
 */

export const spellcheckCompartment = new Compartment();

/** Força o recálculo das decorações (ex.: depois de "Ignorar"). */
export const refreshSpellcheckEffect = StateEffect.define<null>();

/** Palavras ignoradas até o app fechar (minúsculas, NFC). */
const sessionIgnoredWords = new Set<string>();

export function normalizeWordKey(word: string): string {
  return word.normalize('NFC').toLocaleLowerCase('pt-BR');
}

export function ignoreWordForSession(word: string): void {
  sessionIgnoredWords.add(normalizeWordKey(word));
}

export function isWordIgnoredForSession(word: string): boolean {
  return sessionIgnoredWords.has(normalizeWordKey(word));
}

/** Nós do Markdown que não são texto corrido e não devem ser verificados. */
const EXCLUDED_NODE_NAMES = new Set([
  'InlineCode',
  'FencedCode',
  'CodeBlock',
  'URL',
  'Autolink',
  'HTMLTag',
  'HTMLBlock',
  'CommentBlock',
  'Comment',
  'ProcessingInstruction',
  'LinkReference',
  'LinkLabel',
  'Entity',
  'Escape',
]);

/** Palavra: letras (com acentos) e apóstrofo/hífen internos. */
const WORD_PATTERN = /[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu;
const PART_PATTERN = /[\p{L}\p{M}]+/gu;

interface TextRange {
  from: number;
  to: number;
}

// ---------------------------------------------------------------------------
// Fórmulas LaTeX ($...$ e $$...$$), com as mesmas regras de markdownMath.ts
// ---------------------------------------------------------------------------

const CURRENCY_BEFORE = /(?:^|[^\p{L}\p{N}])(?:R|US|U|A|C|NZ|HK|S)$/u;

function isBlank(ch: string | undefined): boolean {
  return ch === undefined || /\s/.test(ch);
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function inlineMathRanges(text: string, offset: number, out: TextRange[]): void {
  if (!text.includes('$')) return;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch !== '$') {
      i += 1;
      continue;
    }
    if (text[i + 1] === '$') {
      const close = text.indexOf('$$', i + 2);
      if (close === -1) return;
      out.push({ from: offset + i, to: offset + close + 2 });
      i = close + 2;
      continue;
    }
    const isCurrency =
      CURRENCY_BEFORE.test(text.slice(Math.max(0, i - 3), i)) &&
      /^\s*\d/.test(text.slice(i + 1));
    if (isCurrency || isBlank(text[i + 1])) {
      i += 1;
      continue;
    }
    let closeAt = -1;
    for (let j = i + 1; j < text.length; j += 1) {
      const c = text[j];
      if (c === '\\') {
        j += 1;
        continue;
      }
      if (c === '`') break;
      if (c !== '$') continue;
      if (text[j + 1] === '$') break;
      if (!isBlank(text[j - 1]) && !isDigit(text[j + 1])) {
        closeAt = j;
        break;
      }
    }
    if (closeAt === -1) {
      i += 1;
      continue;
    }
    out.push({ from: offset + i, to: offset + closeAt + 1 });
    i = closeAt + 1;
  }
}

/**
 * Blocos `$$` que ocupam várias linhas. Calculado uma vez por versão do
 * documento (é uma varredura simples de linhas) e reaproveitado pelas consultas.
 */
const displayMathCache = new WeakMap<EditorState['doc'], TextRange[]>();

function displayMathBlocks(state: EditorState): TextRange[] {
  const doc = state.doc;
  const cached = displayMathCache.get(doc);
  if (cached) return cached;

  const blocks: TextRange[] = [];
  let openFrom = -1;
  let pos = 0;
  const iter = doc.iterLines();
  while (!iter.next().done) {
    const line = iter.value;
    const trimmed = line.trim();
    if (openFrom === -1) {
      // Abre só quando a linha começa com `$$` e não fecha na mesma linha.
      if (
        trimmed.startsWith('$$') &&
        !(trimmed.length >= 4 && trimmed.endsWith('$$'))
      ) {
        openFrom = pos;
      }
    } else if (trimmed.endsWith('$$')) {
      blocks.push({ from: openFrom, to: pos + line.length });
      openFrom = -1;
    }
    pos += line.length + 1;
  }
  displayMathCache.set(doc, blocks);
  return blocks;
}

// ---------------------------------------------------------------------------
// Faixas excluídas
// ---------------------------------------------------------------------------

/** Trechos entre `from` e `to` que não devem ser verificados. */
export function collectExcludedRanges(
  state: EditorState,
  from: number,
  to: number
): TextRange[] {
  const ranges: TextRange[] = [];

  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (EXCLUDED_NODE_NAMES.has(node.name)) {
        ranges.push({ from: node.from, to: node.to });
        return false;
      }
      return undefined;
    },
  });

  for (const block of displayMathBlocks(state)) {
    if (block.to < from || block.from > to) continue;
    ranges.push({ from: block.from, to: block.to });
  }

  const firstLine = state.doc.lineAt(from);
  const lastLine = state.doc.lineAt(to);
  for (let n = firstLine.number; n <= lastLine.number; n += 1) {
    const line = state.doc.line(n);
    inlineMathRanges(line.text, line.from, ranges);
  }

  return ranges;
}

// ---------------------------------------------------------------------------
// Decorações
// ---------------------------------------------------------------------------

const noSpellcheckMark = Decoration.mark({
  attributes: { spellcheck: 'false' },
});

function buildDecorations(view: EditorView): DecorationSet {
  const marks: Range<Decoration>[] = [];
  const hasIgnored = sessionIgnoredWords.size > 0;

  for (const { from, to } of view.visibleRanges) {
    const excluded = collectExcludedRanges(view.state, from, to);
    for (const range of excluded) {
      const a = Math.max(range.from, from);
      const b = Math.min(range.to, to);
      if (b > a) marks.push(noSpellcheckMark.range(a, b));
    }

    if (hasIgnored) {
      const text = view.state.doc.sliceString(from, to);
      for (const match of text.matchAll(WORD_PATTERN)) {
        const word = match[0];
        const start = from + (match.index ?? 0);
        if (isWordIgnoredForSession(word)) {
          marks.push(noSpellcheckMark.range(start, start + word.length));
          continue;
        }
        if (!word.includes('-')) continue;
        for (const part of word.matchAll(PART_PATTERN)) {
          if (isWordIgnoredForSession(part[0])) {
            const partStart = start + (part.index ?? 0);
            marks.push(noSpellcheckMark.range(partStart, partStart + part[0].length));
          }
        }
      }
    }
  }

  return Decoration.set(marks, true);
}

const spellcheckExclusionPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }

    update(update: ViewUpdate) {
      const forced = update.transactions.some((tr) =>
        tr.effects.some((e) => e.is(refreshSpellcheckEffect))
      );
      if (
        forced ||
        update.docChanged ||
        update.viewportChanged ||
        syntaxTree(update.state) !== syntaxTree(update.startState)
      ) {
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations }
);

const enabledExtension: Extension = [
  EditorView.contentAttributes.of({
    spellcheck: 'true',
    lang: 'pt-BR',
    autocorrect: 'off',
    autocapitalize: 'off',
  }),
  spellcheckExclusionPlugin,
];

const disabledExtension: Extension = EditorView.contentAttributes.of({
  spellcheck: 'false',
});

export function spellcheckExtension(enabled: boolean): Extension {
  return enabled ? enabledExtension : disabledExtension;
}

export function isSpellcheckEnabledIn(state: EditorState): boolean {
  return spellcheckCompartment.get(state) === enabledExtension;
}

// ---------------------------------------------------------------------------
// Utilitários do menu de sugestões
// ---------------------------------------------------------------------------

export interface SpellTarget {
  word: string;
  from: number;
  to: number;
}

/** Palavra (com hífen/apóstrofo internos) que contém a posição `pos`, ou `null`. */
export function wordAtPosition(state: EditorState, pos: number): SpellTarget | null {
  const line = state.doc.lineAt(pos);
  const offset = pos - line.from;
  for (const match of line.text.matchAll(WORD_PATTERN)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (offset >= start && offset <= end) {
      return { word: match[0], from: line.from + start, to: line.from + end };
    }
    if (start > offset) break;
  }
  return null;
}

/**
 * Localiza no documento a palavra errada informada pelo Chromium no menu de
 * contexto. Ao clicar com o botão direito sobre um erro o Chromium costuma
 * selecionar a palavra; senão, procura a ocorrência que contém `pos`.
 */
export function resolveMisspelledRange(
  state: EditorState,
  pos: number,
  word: string
): SpellTarget | null {
  if (!word) return null;
  const selection = state.selection.main;
  if (!selection.empty && state.sliceDoc(selection.from, selection.to) === word) {
    return { word, from: selection.from, to: selection.to };
  }

  const line = state.doc.lineAt(pos);
  const offset = pos - line.from;
  let best: SpellTarget | null = null;
  let bestDistance = Infinity;
  let index = line.text.indexOf(word);
  while (index !== -1) {
    const end = index + word.length;
    const distance =
      offset < index ? index - offset : offset > end ? offset - end : 0;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { word, from: line.from + index, to: line.from + end };
    }
    index = line.text.indexOf(word, index + 1);
  }
  // Aceita só a ocorrência sob o clique (ou colada a ele)
  return best && bestDistance <= 1 ? best : null;
}

/**
 * Ponto (coordenadas da janela) sobre a palavra no cursor, usado pelo atalho
 * Ctrl+. para abrir o mesmo menu do clique direito.
 */
export function spellProbePoint(view: EditorView): { x: number; y: number } | null {
  const { state } = view;
  const head = state.selection.main.head;
  const target = wordAtPosition(state, head);
  if (!target) return null;
  const charPos = Math.min(Math.max(head, target.from), target.to - 1);
  const rect = view.coordsForChar(charPos);
  if (!rect) return null;
  return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
}

/** Ajusta a capitalização, remove repetições e limita a 5 sugestões. */
export function adjustSuggestions(word: string, suggestions: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of suggestions) {
    const adjusted = matchCapitalization(word, raw);
    if (adjusted === word || seen.has(adjusted)) continue;
    seen.add(adjusted);
    result.push(adjusted);
    if (result.length === 5) break;
  }
  return result;
}

/** Mantém o padrão de maiúsculas da palavra original na sugestão. */
export function matchCapitalization(original: string, suggestion: string): string {
  const letters = original.replace(/[^\p{L}]/gu, '');
  if (letters.length > 1 && letters === letters.toLocaleUpperCase('pt-BR')) {
    return suggestion.toLocaleUpperCase('pt-BR');
  }
  const first = original.charAt(0);
  if (first && first === first.toLocaleUpperCase('pt-BR') && first !== first.toLocaleLowerCase('pt-BR')) {
    return suggestion.charAt(0).toLocaleUpperCase('pt-BR') + suggestion.slice(1);
  }
  return suggestion;
}
