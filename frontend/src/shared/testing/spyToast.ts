import { vi } from 'vitest'
import { useToast } from '@/shared/composables/useToast'

/** 单测用：监视全局 toast 单例，返回可断言的桩（不真正弹出） */
export function spyToast() {
  const toast = useToast()
  const spy = (method: keyof typeof toast) => vi.spyOn(toast, method).mockReturnValue('')
  return {
    add: spy('add'),
    remove: spy('remove'),
    success: spy('success'),
    error: spy('error'),
    warning: spy('warning'),
    info: spy('info'),
  }
}
