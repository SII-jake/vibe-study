// 手机端只做竖屏（用户 2026-12-01）：真机反馈"斜一斜就转横屏"，横屏下布局不是为它设计的。
// 方向锁定在壳侧（AndroidManifest）声明，前端 JS 无法可靠阻止——
// Web Screen Orientation API 只读、且要全屏才生效，所以红线钉在清单里。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = readFileSync(join(repoRoot, 'android/app/src/main/AndroidManifest.xml'), 'utf8')

/** 取出指定 activity 的标签文本，便于按 activity 断言而不是全文搜索 */
const activityBlock = (name) => {
  const start = manifest.indexOf(`android:name="${name}"`)
  expect(start, `清单里要有 ${name}`).toBeGreaterThan(-1)
  const open = manifest.lastIndexOf('<activity', start)
  const close = manifest.indexOf('>', start)
  return manifest.slice(open, close + 1)
}

describe('AndroidManifest：锁定竖屏', () => {
  it('主界面声明 screenOrientation="portrait"', () => {
    expect(activityBlock('.MainActivity')).toContain('android:screenOrientation="portrait"')
  })

  it('壳内网页预览同样锁竖屏（它也是全屏页面，横过来读不了正文）', () => {
    expect(activityBlock('.LinkPreviewActivity')).toContain('android:screenOrientation="portrait"')
  })

  it('没有留下允许横屏/跟随传感器的写法', () => {
    expect(manifest).not.toContain('android:screenOrientation="sensor"')
    expect(manifest).not.toContain('android:screenOrientation="landscape"')
    expect(manifest).not.toContain('android:screenOrientation="unspecified"')
  })
})
