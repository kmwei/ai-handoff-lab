import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
const req = createRequire(import.meta.url)
export const workerPlugin = {
  name: 'embed-module-worker',
  setup(build) {
    build.onResolve({ filter: /^readback:cmaps$/ }, () => ({ path: 'assets', namespace: 'embedded-pdf' }))
    build.onLoad({ filter: /.*/, namespace: 'embedded-pdf' }, async () => {
      const assets = {}
      const root = req.resolve('pdfjs-dist/package.json').replace(/package\.json$/, '')
      for (const dir of ['cmaps', 'wasm', 'standard_fonts']) {
        for (const file of (await fs.readdir(root + dir)).sort()) {
          if (!/(\.bcmap|\.pfb|\.ttf|^jbig2\.wasm|^openjpeg\.wasm|^qcms_bg\.wasm)$/.test(file)) continue
          assets[file] = await fs.readFile(root + dir + '/' + file, 'base64')
        }
      }
      return { loader: 'js', contents: 'export default ' + JSON.stringify(assets) }
    })
    build.onResolve({ filter: /\.mjs\?url$/ }, (args) => ({
      path: req.resolve(args.path.slice(0, -4)),
      namespace: 'worker-url',
    }))
    build.onLoad({ filter: /.*/, namespace: 'worker-url' }, async ({ path }) => {
      const source = await fs.readFile(path, 'utf8')
      return {
        loader: 'js',
        contents: `export default URL.createObjectURL(new Blob([${JSON.stringify(source)}], {type:"text/javascript"}));`,
      }
    })
  },
}
