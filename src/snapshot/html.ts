import { SimplifiedOutputArea } from '@jupyterlab/outputarea';

import type { SpectaCellOutput } from '../specta_cell_output';
import { collectWidgetState } from './capture';
import {
  IWidgetManagerState,
  WIDGET_STATE_MIMETYPE,
  WIDGET_VIEW_MIMETYPE
} from './format';

// The scripts ipywidgets' "Embed widgets" uses
const REQUIREJS_URL =
  'https://cdnjs.cloudflare.com/ajax/libs/require.js/2.3.4/require.min.js';
const EMBED_DIR =
  'https://cdn.jsdelivr.net/npm/@jupyter-widgets/html-manager@^1.0.1/dist/';

/**
 * Turn a rendered Specta view into an HTML page.
 */
export async function renderHtml(options: {
  node: HTMLElement;
  outputs: SpectaCellOutput[];
  title: string;
}): Promise<string> {
  const { node, outputs, title } = options;
  const clone = node.cloneNode(true) as HTMLElement;
  Private.copyCanvases(node, clone);
  const widgetState = await Private.restoreOutputs(node, clone, outputs);

  const head = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${Private.escape(title)}</title>`,
    `<style>\n${Private.css(node)}\n</style>`
  ];
  if (widgetState) {
    head.push(
      `<script src="${REQUIREJS_URL}"></script>`,
      // The base can't be the page URL in JupyterLab's HTML viewer (blob:)
      `<script>require.config({ baseUrl: '${EMBED_DIR}' });</script>`,
      `<script src="${EMBED_DIR}embed-amd.js"></script>`,
      Private.script(WIDGET_STATE_MIMETYPE, widgetState)
    );
  }

  return [
    '<!DOCTYPE html>',
    `<html${Private.attributes(document.documentElement)}>`,
    '<head>',
    ...head,
    '</head>',
    `<body${Private.attributes(document.body)}>`,
    clone.outerHTML,
    '</body>',
    '</html>'
  ].join('\n');
}

namespace Private {
  // A copied canvas is blank, so the copy gets an image of it
  export function copyCanvases(node: Element, clone: Element): void {
    const canvases = node.querySelectorAll('canvas');
    clone.querySelectorAll('canvas').forEach((canvas, index) => {
      const image = document.createElement('img');
      try {
        image.src = canvases[index].toDataURL();
      } catch (e) {
        return;
      }
      image.className = canvas.className;
      image.style.cssText = canvas.style.cssText;
      canvas.replaceWith(image);
    });
  }

  // Widgets and HTML outputs are put back as their source, to render again
  export async function restoreOutputs(
    node: Element,
    clone: Element,
    outputs: SpectaCellOutput[]
  ): Promise<IWidgetManagerState | null> {
    const rendered = Array.from(node.querySelectorAll('.jp-OutputArea-output'));
    const copies = clone.querySelectorAll('.jp-OutputArea-output');
    let widgetState: IWidgetManagerState | null = null;

    for (const el of outputs) {
      if (el.info.cellModel?.cell_type !== 'code') {
        continue;
      }
      const area = el.cellOutput as SimplifiedOutputArea;
      const outputModels = area.model.toJSON();
      outputModels.forEach((output, index) => {
        const renderer = area.widgets[index]?.node.querySelector(
          '.jp-OutputArea-output'
        );
        const copy = renderer && copies[rendered.indexOf(renderer)];
        if (!copy) {
          return;
        }
        const data = (output.data as Record<string, any>) ?? {};
        if (data[WIDGET_VIEW_MIMETYPE]) {
          copy.innerHTML = script(
            WIDGET_VIEW_MIMETYPE,
            data[WIDGET_VIEW_MIMETYPE]
          );
        } else if (
          area.rendermime.preferredMimeType(data, 'any') === 'text/html'
        ) {
          const html = data['text/html'];
          copy.innerHTML = Array.isArray(html) ? html.join('') : html;
        }
      });

      if (!widgetState) {
        widgetState = await collectWidgetState(area, outputModels);
      }
    }
    return widgetState;
  }

  export function css(node: Element): string {
    const rules: CSSRule[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        rules.push(...Array.from(sheet.cssRules));
      } catch (e) {
        // Cross-origin stylesheet
      }
    }
    // @import rules (the theme fonts) are ignored unless first
    rules.sort(
      (a, b) =>
        Number(b instanceof CSSImportRule) - Number(a instanceof CSSImportRule)
    );

    return [
      ...rules.map(rule => rule.cssText),
      // JupyterLab's HTML viewer drops the <html> style: the theme variables
      `:root { ${document.documentElement.style.cssText} }`,
      'html, body { height: auto; overflow: auto; }',
      `body { background: ${background(node)} !important; }`
    ].join('\n');
  }

  export function background(node: Element): string {
    for (let el: Element | null = node; el; el = el.parentElement) {
      const color = getComputedStyle(el).backgroundColor;
      if (color !== 'rgba(0, 0, 0, 0)') {
        return color;
      }
    }
    return 'none';
  }

  export function attributes(element: Element): string {
    return Array.from(element.attributes)
      .map(attr => ` ${attr.name}="${escape(attr.value)}"`)
      .join('');
  }

  export function escape(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  export function script(type: string, data: unknown): string {
    // `</` would close the script tag early
    const json = JSON.stringify(data).replace(/<\//g, '<\\/');
    return `<script type="${type}">${json}</script>`;
  }
}
