#!/usr/bin/env node
// Build a self-contained static /demo bundle suitable for subpath static hosting (such as GitHub Pages).
// Usage: node scripts/build-static-demo.mjs [--out <dir>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');

const STATIC_DEMO_FILES = [
  'index.html',
  'app.js',
  'demo-data.js',
  'i18n.js',
  'wb-body.js',
  'style.css',
  'wb-tokens.css',
  'demo-preview.html',
  'demo-preview.css',
  'icon.svg',
  'icon-180.png',
  'icon-192.png',
  'icon-512.png',
  'manifest.webmanifest',
  'design-system/tokens.css',
  'design-system/components.css',
  'design-system/ds.js',
];

export const STATIC_DEMO_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-src 'self'",
].join('; ');

const CSP_NONCE_META_RE = /^[ \t]*<meta\s+name="csp-nonce"\s+content="__CSP_NONCE__">\r?\n?/m;

function rewriteRootPaths(html) {
  return html.replace(/\b(href|src)="\/(?!\/)([^"]*)"/g, '$1="./$2"');
}

function transformIndexHtml(rawHtml) {
  if (!CSP_NONCE_META_RE.test(rawHtml)) {
    throw new Error('public/index.html is missing required csp-nonce meta placeholder');
  }
  const injected = [
    '  <meta name="openboard-static-demo" content="1">',
    `  <meta http-equiv="Content-Security-Policy" content="${STATIC_DEMO_CSP}">`,
  ].join('\n');

  let out = rawHtml.replace(CSP_NONCE_META_RE, `${injected}\n`);
  out = rewriteRootPaths(out);

  if (out.includes('__CSP_NONCE__')) {
    throw new Error('static demo index.html still contains __CSP_NONCE__');
  }
  if (/\b(?:href|src)="\/(?!\/)/.test(out)) {
    throw new Error('static demo index.html still contains root-relative asset paths');
  }
  if (/frame-ancestors/i.test(out) || /unsafe-inline/i.test(out)) {
    throw new Error('static demo index.html CSP contains disallowed directives');
  }
  if (!out.includes('<meta name="openboard-static-demo" content="1">')) {
    throw new Error('static demo index.html is missing openboard-static-demo meta tag');
  }
  return out;
}

function transformDemoPreviewHtml(rawHtml) {
  const out = rewriteRootPaths(rawHtml);
  if (/\b(?:href|src)="\/(?!\/)/.test(out)) {
    throw new Error('static demo demo-preview.html still contains root-relative asset paths');
  }
  return out;
}

function transformManifest(rawJson) {
  const manifest = JSON.parse(rawJson);
  manifest.start_url = './';
  if (typeof manifest.scope === 'string' && manifest.scope.startsWith('/')) {
    manifest.scope = `./${manifest.scope.slice(1)}`;
  }
  if (Array.isArray(manifest.icons)) {
    manifest.icons = manifest.icons.map((icon) => {
      if (icon && typeof icon.src === 'string' && icon.src.startsWith('/')) {
        return { ...icon, src: `./${icon.src.slice(1)}` };
      }
      return icon;
    });
  }
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

const transforms = new Map([
  ['index.html', transformIndexHtml],
  ['demo-preview.html', transformDemoPreviewHtml],
  ['manifest.webmanifest', transformManifest],
]);

function ensureDirectory(dir) {
  let current = path.parse(dir).root;
  for (const part of dir.slice(current.length).split(path.sep)) {
    current = path.join(current, part);
    let entry = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!entry) {
      fs.mkdirSync(current);
      entry = fs.lstatSync(current);
    }
    if (!entry.isDirectory()) {
      throw new Error(`Expected a directory, not a file or symbolic link: ${current}`);
    }
  }
}

function outputPath(target) {
  // macOS exposes temporary directories through these two system aliases.
  if (process.platform === 'darwin') {
    for (const alias of ['/var', '/tmp']) {
      if (target.startsWith(alias + '/') && fs.realpathSync.native(alias) === '/private' + alias) {
        return '/private' + target;
      }
    }
  }
  return target;
}

export function buildStaticDemo(outDir = path.join(ROOT, 'dist-demo')) {
  const targetDir = path.resolve(outDir);
  const output = outputPath(targetDir);
  ensureDirectory(output);
  const real = fs.realpathSync.native(output);
  if (real === path.parse(real).root ||
      [ROOT, process.cwd()].some(dir => dir === real || dir.startsWith(real + path.sep))) {
    throw new Error(`Refusing to build in a protected directory: ${targetDir}`);
  }
  if (fs.readdirSync(output).length) {
    throw new Error(`Static demo output must be a new or empty directory: ${targetDir}`);
  }

  for (const rel of STATIC_DEMO_FILES) {
    const srcPath = path.join(PUBLIC_DIR, rel);
    const dstPath = path.join(output, rel);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Missing required static demo asset: public/${rel}`);
    }
    const transform = transforms.get(rel);
    const text = transform && transform(fs.readFileSync(srcPath, 'utf8'));
    ensureDirectory(path.dirname(dstPath));
    if (transform) {
      fs.writeFileSync(dstPath, text, { flag: 'wx' });
    } else {
      fs.copyFileSync(srcPath, dstPath, fs.constants.COPYFILE_EXCL);
    }
  }
  return { outDir: targetDir, files: [...STATIC_DEMO_FILES] };
}

function parseCliArgs(argv) {
  let outDir = path.join(ROOT, 'dist-demo');
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --out');
      }
      outDir = path.resolve(process.cwd(), next);
      i += 1;
    } else if (arg.startsWith('--out=')) {
      const val = arg.slice('--out='.length);
      if (!val) throw new Error('Missing value for --out');
      outDir = path.resolve(process.cwd(), val);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { outDir };
}

if (process.argv[1] && fs.existsSync(process.argv[1])
    && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1])) {
  try {
    const { outDir } = parseCliArgs(process.argv.slice(2));
    const res = buildStaticDemo(outDir);
    process.stdout.write(`static-demo: built ${res.files.length} files into ${res.outDir}\n`);
  } catch (err) {
    process.stderr.write(`static-demo: ${err.message}\n`);
    process.exit(1);
  }
}
