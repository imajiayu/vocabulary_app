import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'
import { buildDefinitionIndex } from './definitionIndex'

const FILE_NAME = 'uk/definitions.json'

/**
 * 生成 /uk/definitions.json：vite dev 时按请求即时计算，vite build 时写入产物。
 *
 * 做成 Vite 插件而不是独立脚本，是因为线上部署直接调用 `npx vite build`，不经过 npm scripts；
 * 产物也因此不入库，新增课时后不会过期。
 */
export function courseDefinitions(): Plugin {
  let lessonDir = ''

  const generate = () => {
    const lessons = readdirSync(lessonDir)
      .filter(name => name.endsWith('.json'))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .map(name => JSON.parse(readFileSync(join(lessonDir, name), 'utf8')))
    return JSON.stringify(buildDefinitionIndex(lessons, 'uk'))
  }

  return {
    name: 'course-definitions',
    configResolved(config) {
      lessonDir = join(config.publicDir, 'uk')
    },
    configureServer(server) {
      server.middlewares.use(`/${FILE_NAME}`, (_req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.end(generate())
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: FILE_NAME, source: generate() })
    },
  }
}
