import path from 'node:path/posix'
import ts from 'typescript'

// Resolve against a virtual filesystem. Neither package.json nor a tsconfig can
// cause a lookup outside the scan, and an edge can only land on a known file.
export function createResolver(files, configs, warnings) {
  const root = '/project'
  const caseSensitive = process.platform !== 'win32'
  const key = (name) => (caseSensitive ? name : name.toLowerCase())
  const sources = new Map(files.map((file) => [key(root + '/' + file.path), file.path]))
  const settings = new Map([...configs].map(([name, content]) => [key(root + '/' + name), content]))
  const host = {
    fileExists: (name) => sources.has(key(name)) || settings.has(key(name)),
    readFile: (name) => settings.get(key(name)),
    getCurrentDirectory: () => root,
    readDirectory: () => [],
    useCaseSensitiveFileNames: caseSensitive,
    onUnRecoverableConfigFileDiagnostic: () => {},
  }

  // Each configuration needs a distinct resolution cache, as the same alias
  // can map to different packages in different parts of a monorepo.
  const contexts = new Map()
  function contextFor(directory) {
    if (contexts.has(directory)) return contexts.get(directory)
    const config = ['tsconfig.json', 'jsconfig.json']
      .map((name) => directory + '/' + name)
      .find((name) => settings.has(key(name)))
    if (!config && directory !== root) {
      const inherited = contextFor(path.dirname(directory))
      contexts.set(directory, inherited)
      return inherited
    }

    let parsed
    if (config) {
      try {
        parsed = ts.getParsedCommandLineOfConfigFile(config, {}, host)
      } catch {
        // Continue to resolve relative imports with default options.
      }
      // We deliberately give TS an empty readDirectory, so "no inputs found"
      // is expected. Options unrelated to resolution are irrelevant here.
      if (!parsed || parsed.errors.some((e) => e.code !== 18003 && e.code !== 18002)) {
        warnings.push(
          `${config.slice(root.length + 1)} 存在配置错误或缺少继承配置，部分别名可能无法解析`
        )
      }
    }
    const options = {
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      ...parsed?.options,
      allowJs: true,
    }
    const context = {
      options,
      cache: ts.createModuleResolutionCache(root, key, options),
      aliases: Object.keys(options.paths ?? {}).filter((name) => name !== '*'),
    }
    contexts.set(directory, context)
    return context
  }

  return (from, specifier) => {
    const containing = root + '/' + from
    const { options, cache, aliases } = contextFor(path.dirname(containing))
    const relative = /^\.{1,2}(?:\/|$)/.test(specifier)
    const absolute = specifier.startsWith('/')
    const local =
      relative ||
      absolute ||
      aliases.some((pattern) => {
        const [prefix, suffix] = pattern.split('*')
        return suffix === undefined
          ? pattern === specifier
          : specifier.startsWith(prefix) && specifier.endsWith(suffix)
      })
    const name = absolute ? root + specifier : specifier
    const resolved = ts.resolveModuleName(name, containing, options, host, cache).resolvedModule
    const target = resolved && sources.get(key(resolved.resolvedFileName))
    if (target) return { target }
    return { missing: local ? 'unresolved' : 'external' }
  }
}
