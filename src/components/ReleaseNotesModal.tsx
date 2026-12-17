import { useEffect, useRef } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import { ArrowLeft, History, Sparkles, X } from 'lucide-react';
import {
  CURRENT_VERSION,
  RELEASE_NOTES,
  getReleaseNote,
  type ReleaseNote,
} from '../utils/releaseNotes';

export type ReleaseNotesView = 'whats-new' | 'history';

interface ReleaseNotesModalProps {
  view: ReleaseNotesView | null;
  onChangeView: (view: ReleaseNotesView) => void;
  onClose: () => void;
}

// Só formatação em linha: as notas vêm do README embutido no build, mas
// imagens e links não fazem sentido aqui e ficam como texto simples.
const noteComponents: Components = {
  ul: ({ children }) => <ul className="space-y-2.5">{children}</ul>,
  li: ({ children }) => (
    <li className="relative pl-4 text-pretty before:absolute before:left-0 before:top-[0.62em] before:h-[5px] before:w-[5px] before:rounded-full before:bg-folix-accent before:opacity-70">
      {children}
    </li>
  ),
  p: ({ children }) => <p>{children}</p>,
  strong: ({ children }) => (
    <strong className="font-semibold text-folix-text">{children}</strong>
  ),
  code: ({ children }) => (
    <code className="rounded-[5px] border border-folix-border-subtle bg-folix-bg px-1 py-px font-mono text-[0.86em] text-folix-text">
      {children}
    </code>
  ),
  a: ({ children }) => <span>{children}</span>,
  img: () => null,
};

function NoteBody({ note }: { note: ReleaseNote }) {
  return (
    <div className="text-[13.5px] leading-relaxed text-folix-text-secondary">
      <ReactMarkdown components={noteComponents}>{note.body}</ReactMarkdown>
    </div>
  );
}

export function ReleaseNotesModal({
  view,
  onChangeView,
  onClose,
}: ReleaseNotesModalProps) {
  const primaryRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!view) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [view, onClose]);

  useEffect(() => {
    if (!view) return;
    primaryRef.current?.focus({ preventScroll: true });
    scrollRef.current?.scrollTo({ top: 0 });
  }, [view]);

  if (!view) return null;

  const currentNote = getReleaseNote(CURRENT_VERSION);
  const isHistory = view === 'history' || !currentNote;

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-[var(--folix-modal-backdrop)] p-4 backdrop-blur-sm animate-fade-in"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="folix-release-notes-title"
    >
      <div
        className="flex max-h-[min(640px,calc(100vh-64px))] w-full max-w-[520px] flex-col overflow-hidden rounded-2xl border border-folix-border bg-folix-surface shadow-folix-lg animate-scale-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-folix-border px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-folix-accent-soft text-folix-accent">
              {isHistory ? <History size={19} /> : <Sparkles size={19} />}
            </div>
            <div>
              <h2
                id="folix-release-notes-title"
                className="text-[15.5px] font-semibold text-folix-text"
              >
                {isHistory ? 'Histórico de versões' : 'Novidades desta versão'}
              </h2>
              <p className="mt-0.5 text-[12px] tabular-nums text-folix-text-secondary">
                {isHistory
                  ? `Você está usando o Folix ${CURRENT_VERSION}`
                  : `O Folix foi atualizado para a versão ${CURRENT_VERSION}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-folix-text-muted transition-colors hover:bg-[var(--folix-surface-hover)] hover:text-folix-text"
            aria-label="Fechar"
          >
            <X size={16} />
          </button>
        </div>

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {isHistory ? (
            RELEASE_NOTES.length === 0 ? (
              <p className="text-[13.5px] text-folix-text-secondary">
                Nenhuma nota de versão disponível.
              </p>
            ) : (
              <ol className="space-y-6">
                {RELEASE_NOTES.map((note) => (
                  <li key={note.version}>
                    <div className="mb-2.5 flex items-center gap-2">
                      <h3 className="text-[13px] font-semibold tabular-nums text-folix-text">
                        v{note.version}
                      </h3>
                      {note.version === CURRENT_VERSION && (
                        <span className="rounded-full bg-folix-accent-soft px-2 py-px text-[11px] font-medium text-folix-accent">
                          Atual
                        </span>
                      )}
                    </div>
                    <NoteBody note={note} />
                  </li>
                ))}
              </ol>
            )
          ) : (
            <NoteBody note={currentNote} />
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-folix-border bg-folix-surface-elevated px-6 py-3.5">
          {isHistory ? (
            currentNote && view === 'history' ? (
              <button
                type="button"
                onClick={() => onChangeView('whats-new')}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-[12.5px] font-medium text-folix-text-secondary transition-colors hover:bg-[var(--folix-surface-hover)] hover:text-folix-text"
              >
                <ArrowLeft size={13.5} />
                <span>Só a versão atual</span>
              </button>
            ) : (
              <span />
            )
          ) : (
            <button
              type="button"
              onClick={() => onChangeView('history')}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-[12.5px] font-medium text-folix-text-secondary transition-colors hover:bg-[var(--folix-surface-hover)] hover:text-folix-text"
            >
              <History size={13.5} />
              <span>Versões anteriores</span>
            </button>
          )}
          <button
            ref={primaryRef}
            type="button"
            onClick={onClose}
            className="inline-flex h-9 items-center rounded-xl bg-folix-accent px-4 text-[12.5px] font-semibold text-white shadow-folix-sm transition-[background-color,transform] duration-150 hover:bg-folix-accent-hover active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--folix-accent-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-folix-surface-elevated"
          >
            {isHistory ? 'Fechar' : 'Entendi'}
          </button>
        </div>
      </div>
    </div>
  );
}
