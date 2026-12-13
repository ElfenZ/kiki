import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build, normalizePath, type Plugin, type ResolvedConfig } from 'vite';

const FORMATS = ['pptx', 'docx', 'xlsx'] as const;
type Format = typeof FORMATS[number];
const rendererRoot = fileURLToPath(new URL('../src/components/preview/officeSandbox/', import.meta.url));
const virtualPrefix = 'virtual:office-sandbox/';
const devPrefix = '/assets/office-preview-';

async function sandboxHtml(format: Format, root: string): Promise<string> {
  const result = await build({
    root,
    configFile: false,
    mode: 'production',
    publicDir: false,
    logLevel: 'warn',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic', jsxDev: false },
    resolve: { alias: { '#': fileURLToPath(new URL('../src', import.meta.url)) }, dedupe: ['react', 'react-dom'] },
    build: {
      write: false,
      target: 'es2022',
      assetsInlineLimit: Number.MAX_SAFE_INTEGER,
      cssCodeSplit: false,
      lib: { entry: `${rendererRoot}${format}.tsx`, name: 'KikiOfficePreview', formats: ['iife'] },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((item) => 'output' in item ? item.output : []);
  const chunks = outputs.filter((item) => item.type === 'chunk');
  if (chunks.length !== 1 || !chunks[0]?.isEntry) throw new Error('Expected exactly one Office sandbox entry');
  const safeScript = chunks[0].code.replaceAll(/<[/]script/giu, () => '<\\/script');
  const css = outputs.flatMap((item) => item.type === 'asset' && item.fileName.endsWith('.css') ? [String(item.source)] : [])
    .join('\n').replaceAll('</style', () => '<\\/style');
  const hash = createHash('sha256').update(safeScript).digest('base64');
  const csp = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:; worker-src ${format === 'xlsx' ? 'blob:' : "'none'"}; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><style>${css}</style></head><body><main id="office-root"></main><script>${safeScript}</script></body></html>`;
}

export function officeSandboxPlugin(): Plugin {
  let config: ResolvedConfig;
  const cache = new Map<Format, Promise<string>>();
  function loadRenderer(format: Format) {
    let result = cache.get(format);
    if (result === undefined) {
      result = sandboxHtml(format, config.root).catch((error: unknown) => { cache.delete(format); throw error; });
      cache.set(format, result);
    }
    return result;
  }
  return {
    name: 'kiki-office-sandbox',
    configResolved(resolved) { config = resolved; },
    configureServer(server) {
      server.watcher.on('change', (path) => {
        if (normalizePath(path).includes('/components/preview/office')) cache.clear();
      });
      server.middlewares.use((req, res, next) => {
        const format = FORMATS.find((item) => req.url === `${devPrefix}${item}.html`);
        if (format === undefined) { next(); return; }
        void loadRenderer(format).then((html) => {
          res.setHeader('content-type', 'text/html; charset=utf-8');
          res.setHeader('cache-control', 'no-store');
          res.end(html);
        }).catch((error: unknown) => { next(error); });
      });
    },
    resolveId(id) {
      if (FORMATS.some((item) => id === virtualPrefix + item)) return `\0${id}`;
    },
    async load(id) {
      const format = FORMATS.find((item) => id === `\0${virtualPrefix}${item}`);
      if (format === undefined) return;
      if (config.command === 'serve') return `export default ${JSON.stringify(`${devPrefix}${format}.html`)};`;
      const ref = this.emitFile({ type: 'asset', name: `office-preview-${format}.html`, source: await loadRenderer(format) });
      return `export default import.meta.ROLLUP_FILE_URL_${ref};`;
    },
    resolveFileUrl({ fileName, relativePath }) {
      if (!fileName.endsWith('.html') || !fileName.includes('/office-preview-')) return null;
      return `new URL(${JSON.stringify(relativePath)}, import.meta.url).href`;
    },
  };
}
