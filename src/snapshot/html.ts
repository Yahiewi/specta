import { SimplifiedOutputArea } from '@jupyterlab/outputarea';

import type { SpectaCellOutput } from '../specta_cell_output';
import { collectWidgetState } from './capture';
import {
  IWidgetManagerState,
  WIDGET_STATE_MIMETYPE,
  WIDGET_VIEW_MIMETYPE
} from './format';

/**
 * The scripts ipywidgets' "Embed widgets" uses to render widgets from their
 * state without a kernel.
 */
const REQUIREJS_URL =
  'https://cdnjs.cloudflare.com/ajax/libs/require.js/2.3.4/require.min.js';
const EMBED_DIR =
  'https://cdn.jsdelivr.net/npm/@jupyter-widgets/html-manager@^1.0.1/dist/';

/**
 * Turn a rendered Specta view into an HTML page.
 *
 * Widgets and HTML outputs are put back as their source, so they are rendered
 * again when the page loads, like in static rendering.
 */
export async function renderHtml(options: {
  node: HTMLElement;
  outputs: SpectaCellOutput[];
  title: string;
}): Promise<string> {
  const { node, outputs, title } = options;
  const clone = node.cloneNode(true) as HTMLElement;

  // Cloning a canvas does not copy what is drawn on it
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

  const rendered = Array.from(node.querySelectorAll('.jp-OutputArea-output'));
  const cloned = clone.querySelectorAll('.jp-OutputArea-output');
  let widgetState: IWidgetManagerState | null = null;
  for (const el of outputs) {
    if (el.info.cellModel?.cell_type !== 'code') {
      continue;
    }
    const area = el.cellOutput as SimplifiedOutputArea;
    const outputModels = area.model.toJSON();
    outputModels.forEach((output, index) => {
      const data = (output.data as Record<string, any>) ?? {};
      const renderer = area.widgets[index]?.node.querySelector(
        '.jp-OutputArea-output'
      );
      const target = renderer && cloned[rendered.indexOf(renderer)];
      if (!target) {
        return;
      }
      if (data[WIDGET_VIEW_MIMETYPE]) {
        target.replaceChildren(
          Private.script(WIDGET_VIEW_MIMETYPE, data[WIDGET_VIEW_MIMETYPE])
        );
      } else if (
        area.rendermime.preferredMimeType(data, 'any') === 'text/html'
      ) {
        const html = data['text/html'];
        target.innerHTML = Array.isArray(html) ? html.join('') : html;
      }
    });
    if (!widgetState) {
      widgetState = await collectWidgetState(area, outputModels);
    }
  }

  const rules: CSSRule[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      rules.push(...Array.from(sheet.cssRules));
    } catch (e) {
      // Cross-origin stylesheet
    }
  }
  // `@import` rules are ignored after other rules, e.g. the theme fonts
  rules.sort(
    (a, b) =>
      Number(b instanceof CSSImportRule) - Number(a instanceof CSSImportRule)
  );
  const css = rules.map(rule => rule.cssText).join('\n');

  // An absolute baseUrl, as the embed script fails on a blob: page URL (JupyterLab's HTML viewer)
  const widgetScripts = widgetState
    ? `<script src="${REQUIREJS_URL}"></script>
<script>require.config({ baseUrl: '${EMBED_DIR}' });</script>
<script src="${EMBED_DIR}embed-amd.js"></script>
${Private.script(WIDGET_STATE_MIMETYPE, widgetState).outerHTML}
`
    : '';

  // JupyterLab's HTML viewer drops the <html> attributes, theme variables included
  const rootStyle = document.documentElement.style.cssText;

  return `<!DOCTYPE html>
<html${Private.attributes(document.documentElement)}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${Private.escape(title)}</title>
<style>
${css}
:root { ${rootStyle} }
html, body { height: auto; overflow: auto; }
body { background: ${Private.background(node)} !important; }
</style>
${widgetScripts}</head>
<body${Private.attributes(document.body)}>
${clone.outerHTML}
</body>
</html>
`;
}

namespace Private {
  export function escape(text: string): string {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  export function attributes(element: Element): string {
    return Array.from(element.attributes)
      .map(
        attr => ` ${attr.name}="${escape(attr.value).replace(/"/g, '&quot;')}"`
      )
      .join('');
  }

  /**
   * The background of the view, which comes from one of its parents.
   */
  export function background(node: Element): string {
    for (let el: Element | null = node; el; el = el.parentElement) {
      const color = getComputedStyle(el).backgroundColor;
      if (color !== 'rgba(0, 0, 0, 0)') {
        return color;
      }
    }
    return 'none';
  }

  /**
   * A JSON script tag, as read by the ipywidgets HTML manager.
   */
  export function script(type: string, data: unknown): HTMLScriptElement {
    const script = document.createElement('script');
    script.type = type;
    // `</` would close the script tag early
    script.textContent = JSON.stringify(data).replace(/<\//g, '<\\/');
    return script;
  }
}
