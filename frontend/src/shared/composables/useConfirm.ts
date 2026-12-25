import { ref } from 'vue'

export interface ConfirmOptions {
  message: string
  title?: string
  confirmText?: string
  cancelText?: string
  /** 危险操作（如删除）：确认按钮用警示色 */
  danger?: boolean
}

// 模块级单例状态：单一全局 ConfirmDialog 实例消费，故 useConfirm 可在任意上下文
//（组件、composable、纯 .ts）调用，无需 inject。替代原生 window.confirm。
const isOpen = ref(false)
const current = ref<Required<ConfirmOptions>>({
  message: '',
  title: '确认操作',
  confirmText: '确定',
  cancelText: '取消',
  danger: false,
})
let resolver: ((value: boolean) => void) | null = null

/**
 * 弹出确认对话框，返回 Promise<boolean>（确定 → true，取消/关闭 → false）。
 * 用法：`if (!(await confirm('确定删除？'))) return`
 */
export function useConfirm() {
  function confirm(opts: ConfirmOptions | string): Promise<boolean> {
    const o = typeof opts === 'string' ? { message: opts } : opts
    current.value = {
      message: o.message,
      title: o.title ?? '确认操作',
      confirmText: o.confirmText ?? '确定',
      cancelText: o.cancelText ?? '取消',
      danger: o.danger ?? false,
    }
    // 上一个未决的对话框（理论上不该出现）先以 false 收尾，避免悬挂 Promise
    resolver?.(false)
    isOpen.value = true
    return new Promise<boolean>((resolve) => {
      resolver = resolve
    })
  }
  return { confirm }
}

/** 供全局 ConfirmDialog 组件消费的内部状态与应答方法 */
export function useConfirmState() {
  function respond(value: boolean) {
    isOpen.value = false
    resolver?.(value)
    resolver = null
  }
  return { isOpen, current, respond }
}
