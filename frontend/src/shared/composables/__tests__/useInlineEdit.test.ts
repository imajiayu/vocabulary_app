import { describe, it, expect, vi } from 'vitest'
import { useInlineEdit } from '../useInlineEdit'

function setup(onSubmit: (value: string) => unknown) {
  const edit = useInlineEdit({ source: () => '旧名称', onSubmit })
  edit.start()
  edit.draft.value = '新名称'
  return edit
}

describe('useInlineEdit', () => {
  it('回车提交还没完成时失焦，不重复提交', async () => {
    let finish!: () => void
    const onSubmit = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    const edit = setup(onSubmit)

    const submits = [edit.submit(), edit.submit()]
    expect(onSubmit).toHaveBeenCalledTimes(1)

    finish()
    await Promise.all(submits)
    expect(edit.isActive.value).toBe(false)
  })

  it('提交失败后保留输入，可以再次提交', async () => {
    const onSubmit = vi.fn().mockRejectedValueOnce(new Error('网络错误')).mockResolvedValueOnce(undefined)
    const edit = setup(onSubmit)

    await edit.submit()
    expect(edit.isActive.value).toBe(true)
    expect(edit.draft.value).toBe('新名称')

    await edit.submit()
    expect(onSubmit).toHaveBeenCalledTimes(2)
    expect(edit.isActive.value).toBe(false)
  })

  it('取消后再失焦不提交', async () => {
    const onSubmit = vi.fn()
    const edit = setup(onSubmit)
    edit.cancel()
    await edit.submit()
    expect(onSubmit).not.toHaveBeenCalled()
  })
})
