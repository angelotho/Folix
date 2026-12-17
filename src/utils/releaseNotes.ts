// O texto das notas vem da seção "Notas da Versão" do README.md, embutida no
// bundle durante o build (import `?raw`): não há leitura de disco nem rede.
import readme from '../../README.md?raw';
import pkg from '../../package.json';

export interface ReleaseNote {
  version: string;
  /** Corpo em Markdown (lista de itens) da versão. */
  body: string;
}

const LAST_SEEN_VERSION_KEY = 'folix.release-notes.last-seen.v1';
const SETTINGS_KEY = 'folix.reader.settings.v1';
const SECTION_HEADING = /^##\s+Notas da Vers[ãa]o\s*$/m;

export const CURRENT_VERSION: string = pkg.version;

function parseReleaseNotes(markdown: string): ReleaseNote[] {
  const text = markdown.replace(/\r\n?/g, '\n');
  const start = text.search(SECTION_HEADING);
  if (start === -1) return [];

  const afterHeading = text.slice(start).replace(SECTION_HEADING, '');
  const nextSection = afterHeading.search(/^##\s/m);
  const section =
    nextSection === -1 ? afterHeading : afterHeading.slice(0, nextSection);

  const notes: ReleaseNote[] = [];
  const parts = section.split(/^###\s+/m).slice(1);
  for (const part of parts) {
    const newline = part.indexOf('\n');
    const heading = (newline === -1 ? part : part.slice(0, newline)).trim();
    const match = heading.match(/^v?(\d+\.\d+\.\d+)/);
    if (!match) continue;
    const body = (newline === -1 ? '' : part.slice(newline + 1)).trim();
    if (body) notes.push({ version: match[1], body });
  }
  return notes;
}

export const RELEASE_NOTES: ReleaseNote[] = parseReleaseNotes(readme);

export function getReleaseNote(version: string): ReleaseNote | undefined {
  return RELEASE_NOTES.find((note) => note.version === version);
}

function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Diz se as novidades da versão atual devem aparecer ao abrir o app.
 * - Instalação nova (nenhum dado salvo): não mostra, só registra a versão.
 * - Usuário vindo de uma versão anterior a este recurso (tem configurações,
 *   mas nunca registrou versão vista): mostra.
 * - Versão atual mais nova que a última vista: mostra.
 */
export function shouldShowWhatsNew(): boolean {
  if (!getReleaseNote(CURRENT_VERSION)) return false;
  try {
    const lastSeen = localStorage.getItem(LAST_SEEN_VERSION_KEY);
    if (!lastSeen) {
      const isExistingUser = localStorage.getItem(SETTINGS_KEY) !== null;
      if (!isExistingUser) markCurrentVersionSeen();
      return isExistingUser;
    }
    return compareVersions(CURRENT_VERSION, lastSeen) > 0;
  } catch {
    return false;
  }
}

export function markCurrentVersionSeen(): void {
  try {
    localStorage.setItem(LAST_SEEN_VERSION_KEY, CURRENT_VERSION);
  } catch {
    // Armazenamento indisponível: o aviso pode reaparecer, sem outros efeitos.
  }
}
