// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { graphPageStyles } from '../src/export.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const coreSrc = fs.readFileSync(path.join(root, 'src/graph-core.cjs'), 'utf8')
const appSrc = fs.readFileSync(path.join(root, 'src/client-app.js'), 'utf8')

const css = graphPageStyles() + `
/* Client-only layout adjustments so styles also apply inside DSH shadowless shell */
.cairn-scope .app{height:100%}
.cairn-scope #stage{background-color:var(--bg);background-image:radial-gradient(circle,var(--dot) 1px,transparent 1.2px);cursor:grab;touch-action:none;position:absolute;inset:0;overflow:hidden}
.cairn-scope #world{position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none;will-change:transform}
.cairn-scope #edgesSvg{position:absolute;left:0;top:0;width:2px;height:2px;overflow:visible;pointer-events:none}
.cairn-scope #nodesLayer{position:absolute;left:0;top:0}
`
if (coreSrc.includes('</script') || appSrc.includes('</script')) throw new Error('unexpected </script in client sources')

const bundle = `// SPDX-License-Identifier: LicenseRef-MITNC-1.1\n// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE\nwindow.__ModuleLoader__.load({
  id: "dsh-cairn-blackboard",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    const GraphCore = (() => { const m = { exports: {} }; (function(module, exports){${coreSrc}\n})(m, m.exports); return m.exports; })();
    const SHARED_CSS = ${JSON.stringify(css)};
    const AppExports = (() => {
      const module = { exports: {} };
      ${appSrc}
      return module.exports;
    })();
    const { BlackboardPage, SidebarGraphIcon, PANEL_ID, sharedNav } = AppExports;
    let clientCtxRef = null;
    function HeaderAction(props) {
      const ReactRef = require('react');
      const label = '黑板图';
      return ReactRef.createElement('button', {
        type: 'button',
        onClick: () => sharedNav.request(props.sessionId || '', clientCtxRef?.get?.('layout')),
        title: '打开 Cairn 因果黑板图（可拖动节点、查看连线事实）',
        style: { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 9px', borderRadius: 6, border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.28))', background: 'transparent', cursor: 'pointer', fontSize: 12 },
      },
        ReactRef.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2 }, ReactRef.createElement('circle', { cx: 5, cy: 12, r: 3 }), ReactRef.createElement('circle', { cx: 19, cy: 5, r: 3 }), ReactRef.createElement('circle', { cx: 19, cy: 19, r: 3 }), ReactRef.createElement('path', { d: 'M8 11l7.5-4.5M8 13l7.5 4.5M19 8v8' })),
        label,
      );
    }
    module.exports = {
      name: 'dsh-cairn-blackboard-client',
      inject: ['slots'],
      apply(ctx) {
        clientCtxRef = ctx;
        ctx.effect(() => {
          const styleEl = document.createElement('style');
          styleEl.setAttribute('data-cairn-blackboard', '1');
          styleEl.textContent = SHARED_CSS;
          document.head.appendChild(styleEl);
          return () => styleEl.remove();
        }, 'cairn-blackboard: client styles');
        const safeInject = (slotKey, fn) => {
          try { return ctx.slots.inject(slotKey, fn) } catch (err) { console.warn('[cairn] slot unavailable', slotKey, err); return () => {} }
        };
        ctx.effect(() => {
          const d1 = safeInject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 35, label: () => '黑板图' }, SidebarGraphIcon));
          const d2 = safeInject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, BlackboardPage));
          const d3 = safeInject('conversation.session.header.actions', () => ctx.slots.register({ name: 'conversation.session.header.actions', id: 'cairn-graph-open', order: 30, label: () => '黑板图' }, HeaderAction));
          return () => { try { d1?.() } catch {} try { d2?.() } catch {} try { d3?.() } catch {} };
        }, 'cairn-blackboard: graph slots');
      },
    };
    return module.exports;
  },
});
`
fs.writeFileSync(path.join(root, 'client.js'), bundle, 'utf8')
console.log('built client.js', Buffer.byteLength(bundle), 'bytes')
