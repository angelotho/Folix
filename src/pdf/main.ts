// Entrada da página isolada de exportação para PDF (pdf.html).
// O processo principal carrega esta página numa janela oculta, chama
// window.folixRenderPdf(html) com o HTML já renderizado do documento e, quando
// a promessa resolve (fontes e imagens prontas), gera o PDF com printToPDF.

import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import 'katex/dist/katex.min.css';
import './pdf.css';

declare global {
  interface Window {
    folixRenderPdf?: (html: string) => Promise<void>;
  }
}

const FORBIDDEN_SELECTOR =
  'script, iframe, frame, object, embed, link, meta, style, form, base, button, input:not([type="checkbox"]), textarea, select';

const IMAGE_TIMEOUT_MS = 10_000;

// Defesa extra: o HTML já vem sanitizado pelo rehype-sanitize, mas esta página
// não confia em quem a chama.
function stripUnsafe(root: DocumentFragment): void {
  root.querySelectorAll(FORBIDDEN_SELECTOR).forEach((el) => el.remove());
  root.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
      } else if (
        (name === 'href' || name === 'src' || name === 'xlink:href') &&
        value.startsWith('javascript:')
      ) {
        el.removeAttribute(attr.name);
      }
    }
  });
}

function waitForImage(img: HTMLImageElement): Promise<void> {
  if (img.complete) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => resolve();
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
    window.setTimeout(done, IMAGE_TIMEOUT_MS);
  });
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
  });
}

window.folixRenderPdf = async (html: string) => {
  const container = document.getElementById('folix-pdf-doc');
  if (!container) throw new Error('Contêiner do PDF ausente.');

  const template = document.createElement('template');
  template.innerHTML = typeof html === 'string' ? html : '';
  stripUnsafe(template.content);

  // No PDF todas as imagens precisam carregar antes da impressão.
  template.content.querySelectorAll('img').forEach((img) => {
    img.removeAttribute('loading');
    img.decoding = 'sync';
  });

  // Checkboxes de tarefa: só exibição.
  template.content
    .querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    .forEach((input) => {
      input.disabled = true;
      input.tabIndex = -1;
    });

  container.replaceChildren(template.content);

  // Força o layout para o navegador descobrir as fontes usadas.
  void container.offsetHeight;
  await document.fonts.ready;
  await Promise.all(
    Array.from(container.querySelectorAll('img')).map(waitForImage)
  );
  await nextFrame();
};
