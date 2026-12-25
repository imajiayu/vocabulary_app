import { ref } from 'vue'

export interface ToastOptions {
  type?: 'success' | 'error' | 'warning' | 'info'
  message: string
  dismissible?: boolean
  duration?: number
}

export interface Toast extends Required<ToastOptions> {
  id: string
}

type ToastShortcut = (message: string, options?: Partial<ToastOptions>) => string

export interface ToastApi {
  add: (options: ToastOptions) => string
  remove: (id: string) => void
  success: ToastShortcut
  error: ToastShortcut
  warning: ToastShortcut
  info: ToastShortcut
}

// 模块级单例：由 App 里唯一的 ToastContainer 渲染，
// 故 useToast 可在任意上下文（组件、Pinia store、纯 .ts）调用，无需 inject
const toasts = ref<Toast[]>([])

const remove = (id: string) => {
  toasts.value = toasts.value.filter(t => t.id !== id)
}

const add = (options: ToastOptions) => {
  const toast: Toast = {
    id: Math.random().toString(36).slice(2),
    type: options.type ?? 'info',
    message: options.message,
    dismissible: options.dismissible ?? true,
    duration: options.duration ?? 3000,
  }
  toasts.value.push(toast)
  if (toast.duration > 0) setTimeout(() => remove(toast.id), toast.duration)
  return toast.id
}

const shortcut = (type: Toast['type']): ToastShortcut =>
  (message, options) => add({ ...options, type, message })

const toastApi: ToastApi = {
  add,
  remove,
  success: shortcut('success'),
  error: shortcut('error'),
  warning: shortcut('warning'),
  info: shortcut('info'),
}

/** 用法：`const toast = useToast(); toast.error('操作失败')` */
export function useToast(): ToastApi {
  return toastApi
}

/** 供全局 ToastContainer 渲染的内部状态 */
export function useToastState() {
  return { toasts, remove }
}
